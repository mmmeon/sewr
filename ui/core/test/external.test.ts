// Outside tools' pending rollbacks (docs/external-tools.md, A: "Showing
// it"): what sewr pending's external part is read as, what the bar and the
// terminal's notice line say of each state, when applying is blocked, and
// how often the router is asked (external.ts), counted over simulated
// time. The replies are what the router's sewr answers (api/ubus/sewr.json,
// external), hostile labels included as far as its checks let them through.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UserActivity } from '../src/activity.ts';
import { Uci } from '../src/client.ts';
import { Changes } from '../src/changes.ts';
import {
	clampExternal, ENDED_SHOW_S, type External, externalBlocked, externalLines, ExternalRollbacks, externalTick, parseExternal, sayExternal, spokenLeft,
} from '../src/external.ts';
import { formatClock, formatWhen } from '../src/format.ts';
import { Notices } from '../src/notices.ts';
import { uciRouter } from './router.ts';

// a rollback entry as the router lists it
const rb = (o: Record<string, unknown> = {}) => ({
	tool: 'deploy', label: 'Deploy tool', id: '20261201-1205', state: 'waiting', age: 5, remaining: 42, remaining_max: 900, blocks: true,
	configs: ['firewall', 'network'], ...o,
});
const part = (entries: unknown[], more: Record<string, unknown> = {}): External => parseExternal({ pending: false, external: entries, ...more })!;
const texts = (x: External, elapsed = 0, now?: number) => externalLines(x, elapsed, now).map(l => l.text);

test('parse: a router whose sewr predates outside rollbacks (no external member) has none', () => {
	assert.equal(parseExternal({ pending: false }), undefined);
	assert.equal(parseExternal({ pending: true, own: true, remaining: 30, holdoff: 4, token: 't' }), undefined);
	assert.equal(parseExternal({ pending: false, external_unnamed: 3 }), undefined);
	assert.equal(parseExternal(null), undefined);
	assert.equal(parseExternal('x'), undefined);
});

test('parse: entries, counts and the untrusted directory; a field that isn\'t right is left out, a tool name that isn\'t one counted, never named', () => {
	const x = parseExternal({
		pending: false,
		external: [
			rb({ label: 'x'.repeat(49), configs: ['firewall', 'bad name', 7], other_files: 2, extra: 1 }),
			{ tool: 'Bad/Name', error: 'invalid', blocks: true },
			{ tool: 'other', error: 'stale', blocks: false },
			{ tool: 'odd', error: 'what', blocks: 'yes' },
			rb({ tool: 'third', state: 'exploded' }),
		],
		external_more: 3, external_unnamed: 2,
	})!;
	assert.deepEqual(x.entries[0], {
		tool: 'deploy', id: '20261201-1205', state: 'waiting', age: 5, remaining: 42, remainingMax: 900, blocks: true, configs: ['firewall'], otherFiles: 2,
	});
	assert.deepEqual(x.entries.slice(1), [
		{ tool: 'other', error: 'stale', blocks: false },
		{ tool: 'odd', error: 'invalid', blocks: false },
		// (a state it doesn't know: unreadable, as blocking as the router says)
		{ tool: 'third', error: 'invalid', blocks: true },
	]);
	assert.equal(x.more, 4);
	assert.equal(x.untrusted, false);
	assert.deepEqual(parseExternal({ pending: false, external_error: 'not_trusted' }), { entries: [], more: 0, untrusted: true });
});

test('waiting with a deadline: the countdown, counting down from the reply; the terminal\'s line leads with it; no Confirm or Undo', () => {
	const x = part([rb()]);
	const [l] = externalLines(x, 0);
	assert.equal(l.tone, 'warn');
	assert.equal(l.key, 'deploy:20261201-1205');
	assert.equal(l.text, 'Deploy tool will roll back firewall and network in 0:42 unless it confirms. sewr can\'t confirm or undo it.');
	assert.equal(l.lead, '0:42');
	assert.equal(l.rest, 'Deploy tool will roll back firewall and network unless it confirms. sewr can\'t confirm or undo it.');
	assert.equal(l.ticks, true);
	assert.match(l.spoken, /in about 50 seconds unless/);
	assert.equal(texts(x, 12)[0], 'Deploy tool will roll back firewall and network in 0:30 unless it confirms. sewr can\'t confirm or undo it.');
	// at zero: due, no countdown claimed past it
	assert.equal(texts(x, 42)[0], 'Deploy tool\'s rollback of firewall and network is due now, unless it has confirmed. sewr can\'t confirm or undo it.');
	assert.equal(externalLines(x, 50)[0].ticks, undefined);
	// armed: the same; an hour and more as h:mm:ss
	assert.equal(texts(part([rb({ state: 'armed', remaining: 3725 })]))[0], 'Deploy tool will roll back firewall and network in 1:02:05 unless it confirms. sewr can\'t confirm or undo it.');
});

test('spoken: steps coarser the further off, hours too', () => {
	assert.deepEqual([42, 100, 121, 590, 601, 3600, 3601, 5400, 5401, 86400].map(spokenLeft), [
		'about 50 seconds', 'about 120 seconds', 'about 3 minutes', 'about 10 minutes', 'about 15 minutes', 'about 60 minutes',
		'about 1 hour 30 minutes', 'about 1 hour 30 minutes', 'about 2 hours', 'about 24 hours',
	]);
});

test('the deadline not known yet: "after its apply finishes", by this client\'s clock time; none without remaining_max', () => {
	const x = part([rb({ remaining: undefined, after: 90, remaining_max: 600 })]);
	const now = Date.UTC(2026, 11, 1, 12, 0, 0);
	const at = formatClock(now / 1000 + 600);
	assert.equal(texts(x, 0, now)[0], `Deploy tool will roll back firewall and network 90 s after its apply finishes, by ${at} at the latest, unless it confirms. sewr can't confirm or undo it.`);
	// the time from the reply, not from now
	assert.equal(texts(x, 60, now + 60_000)[0], texts(x, 0, now)[0]);
	assert.equal(externalLines(x, 0, now)[0].ticks, undefined);
	// minutes for a longer wait; nothing about the latest once it's past, or without a clock
	assert.match(texts(part([rb({ remaining: undefined, after: 300, remaining_max: 10 })]), 20, now)[0], /^Deploy tool will roll back firewall and network 5 min after its apply finishes, unless it confirms\./);
	assert.match(texts(part([rb({ remaining: undefined, after: 90, remaining_max: 600 })]))[0], /90 s after its apply finishes, unless it confirms\./);
	// on another day than today (the time carries none): the day too
	const late = new Date(2026, 11, 1, 23, 50, 0).getTime();
	const at2 = late / 1000 + 600;
	assert.equal(texts(x, 0, late)[0].replace(/^.*, by (.*) at the latest.*$/, '$1'), formatWhen(at2));
	assert.match(texts(x, 0, new Date(2026, 11, 1, 10, 0, 0).getTime())[0], /, by \d\d?:\d\d( [AP]M)? at the latest/);
	// neither the deadline nor after: unless it confirms, by the latest
	assert.equal(texts(part([rb({ remaining: undefined, remaining_max: 75 })]), 0, now)[0],
		`Deploy tool will roll back firewall and network unless it confirms, by ${formatClock(now / 1000 + 75)} at the latest. sewr can't confirm or undo it.`);
});

test('a countdown never rises between replies of the same run in the same state; a new run or state takes the new one', () => {
	const first = part([rb({ remaining: 42, remaining_max: 900 })]);
	// 10 s later the router says 33 (a reply's rounding, its time on the way): 32 shown
	const late = clampExternal(first, 10, part([rb({ remaining: 33, remaining_max: 895 })]))!;
	assert.deepEqual([late.entries[0]].map(e => 'remaining' in e && [e.remaining, e.remainingMax]), [[32, 890]]);
	// lower: taken
	assert.equal((clampExternal(first, 10, part([rb({ remaining: 20 })]))!.entries[0] as { remaining: number }).remaining, 20);
	// another run, another state: as said
	assert.equal((clampExternal(first, 10, part([rb({ id: 'run2', remaining: 60 })]))!.entries[0] as { remaining: number }).remaining, 60);
	assert.equal((clampExternal(first, 10, part([rb({ state: 'armed', remaining: 60 })]))!.entries[0] as { remaining: number }).remaining, 60);
	// a whole second or two over what the last one predicts: jitter, held down
	assert.equal((clampExternal(first, 10, part([rb({ remaining: 34 })]))!.entries[0] as { remaining: number }).remaining, 32);
	// more than a few seconds over: the tool gave it more time, taken
	assert.equal((clampExternal(first, 10, part([rb({ remaining: 300, remaining_max: 1200 })]))!.entries[0] as { remaining: number; remainingMax: number }).remaining, 300);
	assert.equal((clampExternal(first, 10, part([rb({ remaining: 33, remaining_max: 1200 })]))!.entries[0] as { remaining: number; remainingMax: number }).remainingMax, 1200);
});

test('restoring, then the ends while the router shows them; failed until gone; overdue', () => {
	assert.deepEqual(externalLines(part([rb({ state: 'restoring', remaining: undefined, remaining_max: 30 })]), 0).map(l => [l.tone, l.text]),
		[['running', 'Deploy tool is rolling back firewall and network.']]);
	const ended = (state: string, age = 10) => part([rb({ state, age, remaining: undefined, remaining_max: undefined, blocks: false })]);
	assert.deepEqual(externalLines(ended('confirmed'), 0).map(l => [l.tone, l.text]), [['info', 'Deploy tool kept its changes.']]);
	assert.deepEqual(texts(ended('restored')), ['Deploy tool rolled back its changes to firewall and network.']);
	assert.deepEqual(texts(ended('cleared')), ['Deploy tool\'s rollback was dropped by hand.']);
	// shown up to ENDED_SHOW old, as the router does (ignored past it), counted from the reply's age
	assert.equal(texts(ended('confirmed'), ENDED_SHOW_S - 10).length, 1);
	assert.equal(texts(ended('confirmed'), ENDED_SHOW_S - 9).length, 0);
	assert.equal(texts(part([rb({ state: 'confirmed', age: 700, ignored: 'ended', blocks: false })])).length, 0);
	// failed: bad, however old
	assert.deepEqual(externalLines(ended('failed', 100_000), 0).map(l => [l.tone, l.text]),
		[['bad', 'Deploy tool\'s rollback failed: firewall and network may be half restored. Check with the tool.']]);
	// overdue: a warning, blocking still; ignored once past OVERDUE_MAX: not shown
	assert.deepEqual(externalLines(part([rb({ remaining: 0, remaining_max: 0, overdue: true })]), 0).map(l => [l.tone, l.text]),
		[['warn', 'Deploy tool\'s rollback is overdue: it was due over a minute ago, and the tool hasn\'t said how it ended. sewr can\'t confirm or undo it.']]);
	assert.deepEqual(texts(part([rb({ remaining_max: 0, overdue: true, ignored: 'overdue', blocks: false })])), []);
});

test('what it restores: configs, other files, many names, none', () => {
	assert.equal(texts(part([rb({ state: 'restoring', configs: ['a', 'b', 'c', 'd', 'e', 'f'] })]))[0], 'Deploy tool is rolling back a, b, c and 3 more configs.');
	assert.equal(texts(part([rb({ state: 'restoring', configs: ['dhcp'], other_files: 1 })]))[0], 'Deploy tool is rolling back dhcp and 1 other file.');
	assert.equal(texts(part([rb({ state: 'restoring', configs: [], other_files: 3 })]))[0], 'Deploy tool is rolling back 3 files outside /etc/config.');
	assert.equal(texts(part([rb({ state: 'restoring', configs: [] })]))[0], 'Deploy tool is rolling back its changes.');
	assert.equal(texts(part([rb({ state: 'restored', configs: [], blocks: false })]))[0], 'Deploy tool rolled back its changes.');
});

test('stale, unreadable and ignored: not shown unless they block; an unreadable one that blocks says so; more and the untrusted directory', () => {
	const x = part([
		{ tool: 'broken', error: 'invalid', blocks: true },
		{ tool: 'old', error: 'stale', blocks: false },
		{ tool: 'big', error: 'too_big', blocks: false },
		{ tool: 'planted', error: 'not_trusted', blocks: false },
	], { external_more: 2, external_unnamed: 5 });
	assert.deepEqual(externalLines(x, 0).map(l => [l.tone, l.text]), [
		['warn', 'An outside tool (broken) has a rollback pending that sewr can\'t read; it blocks sewr\'s applies until it has ended.'],
		['info', '2 more outside rollbacks aren\'t listed.'],
	]);
	assert.deepEqual(externalLines(part([], { external_error: 'not_trusted' }), 0).map(l => [l.tone, l.text]), [
		['warn', 'The router\'s folder for outside tools\' rollbacks can be written by others than root, so sewr ignores it: a tool\'s rollback may be pending unseen.'],
	]);
	assert.deepEqual(texts(part([], { external_unnamed: 3 })), []);
});

test('labels: shown as the router gives them (text, never markup); one the router\'s check would refuse, the tool\'s name instead', () => {
	const html = '<img src=x onerror=alert(1)>&amp;"\'';
	assert.match(texts(part([rb({ label: html, state: 'restoring' })]))[0], /^<img src=x onerror=alert\(1\)>&amp;"' is rolling back/);
	// 48 bytes of UTF-8 (16 three-byte characters) is the most
	assert.match(texts(part([rb({ label: '界'.repeat(16), state: 'restoring' })]))[0], /^界{16} is rolling back/);
	assert.match(texts(part([rb({ label: '界'.repeat(17), state: 'restoring' })]))[0], /^deploy is rolling back/);
	for (const label of ['a\u001b[31mb', 'a\u202eb', 'a\nb', 'a\tb', 'a\u0085b', 'a\u2028b', 'a\u2029b', 'a\u200cb', 'a\u200db', 'a\u200bb', '', 7])
		assert.match(texts(part([rb({ label, state: 'restoring' })]))[0], /^deploy is rolling back/, JSON.stringify(label));
});

test('blocked: by the first that blocks, and how many more; nothing when none does', () => {
	assert.equal(externalBlocked(part([rb()])), 'Applying is blocked: Deploy tool\'s rollback is pending, which sewr can\'t confirm or undo.');
	assert.equal(externalBlocked(part([rb(), rb({ tool: 'b', label: undefined }), rb({ tool: 'c', blocks: false, state: 'confirmed' })])),
		'Applying is blocked: Deploy tool\'s rollback and 1 more are pending, which sewr can\'t confirm or undo.');
	assert.equal(externalBlocked(part([{ tool: 'broken', error: 'invalid', blocks: true }])), 'Applying is blocked: an outside tool\'s rollback (broken) is pending, which sewr can\'t confirm or undo.');
	assert.equal(externalBlocked(part([rb({ blocks: false, state: 'failed' })])), undefined);
	assert.equal(externalBlocked(undefined), undefined);
});

test('ticking: every second only while a countdown shows, or an end may go', () => {
	assert.equal(externalTick(part([rb()]), 0), true);
	assert.equal(externalTick(part([rb({ state: 'failed', blocks: false })]), 0), false);
	assert.equal(externalTick(part([rb({ state: 'confirmed', blocks: false })]), 0), true);
	assert.equal(externalTick(part([rb({ remaining: undefined, after: 90 })]), 0), false);
});

test('the terminal\'s notices: countdown first, by tool and run, the first raise\'s time kept (not above what\'s newer), gone with them', () => {
	let t = 1000;
	const n = new Notices(undefined, () => t);
	n.raise({ id: 'reach', tone: 'warn', title: 'Can\'t reach the router.' });
	t = 2000;
	sayExternal(n, part([rb(), rb({ tool: 'b', label: undefined, id: 'r9', state: 'failed', blocks: false })]), 0, t);
	assert.deepEqual(n.state.notices.map(x => [x.id, x.tone, x.title]), [
		['external:b:r9', 'bad', 'b\'s rollback failed: firewall and network may be half restored. Check with the tool.'],
		['external:deploy:20261201-1205', 'warn', '0:42  Deploy tool will roll back firewall and network unless it confirms. sewr can\'t confirm or undo it.'],
		['reach', 'warn', 'Can\'t reach the router.'],
	]);
	// later: what's raised since comes first, the countdown keeps its place
	t = 3000;
	n.raise({ id: 'reach', tone: 'warn', title: 'Can\'t reach the router, still.' });
	sayExternal(n, part([rb()]), 1, t);
	assert.deepEqual(n.state.notices.map(x => [x.id, x.title]), [
		['reach', 'Can\'t reach the router, still.'],
		['external:deploy:20261201-1205', '0:41  Deploy tool will roll back firewall and network unless it confirms. sewr can\'t confirm or undo it.'],
	]);
	sayExternal(n, undefined, 0, t);
	assert.deepEqual(n.state.notices.map(x => x.id), ['reach']);
});

test('the terminal\'s notices: one dismissed goes with its run; the next run shows', () => {
	const n = new Notices();
	sayExternal(n, part([rb()]), 0);
	n.dismiss('external:deploy:20261201-1205');
	sayExternal(n, part([rb()]), 1);
	assert.equal(n.state.notices.length, 0);
	// the run ends, then a new run with a new id
	sayExternal(n, part([rb({ state: 'confirmed', blocks: false, remaining: undefined })]), 0);
	sayExternal(n, undefined, 0);
	sayExternal(n, part([rb({ id: 'run2' })]), 0);
	assert.deepEqual(n.state.notices.map(x => x.id), ['external:deploy:run2']);
	// even the same run id again, once it had gone
	sayExternal(n, part([rb()]), 0);
	n.dismiss('external:deploy:20261201-1205');
	sayExternal(n, undefined, 0);
	sayExternal(n, part([rb()]), 0);
	assert.deepEqual(n.state.notices.map(x => x.id), ['external:deploy:20261201-1205']);
});

// --- the store, on simulated time: sewr pending's calls counted

const flush = async () => {
	for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
};
function fakeTime() {
	let t = 1_000_000, n = 0;
	const q: { at: number; fn: () => void; id: number }[] = [];
	return {
		now: () => t,
		timer: (fn: () => void, ms: number) => {
			const e = { at: t + ms, fn, id: n++ };
			q.push(e);
			return () => void (q.includes(e) && q.splice(q.indexOf(e), 1));
		},
		// runs what's due within ms, the router's answers in between; each: at every whole minute
		async run(ms: number, each?: () => void) {
			const end = t + ms;
			let minute = t + 60_000;
			await flush();
			for (;;) {
				q.sort((a, b) => a.at - b.at || a.id - b.id);
				const next = Math.min(q[0]?.at ?? Infinity, each ? minute : Infinity);
				if (next > end) break;
				t = next;
				if (each && next === minute) {
					minute += 60_000;
					each();
				} else q.shift()!.fn();
				await flush();
			}
			t = end;
		},
	};
}

function store(external: Record<string, unknown> | null, o: { start?: boolean } = {}) {
	const r = uciRouter();
	r.external = external;
	const time = fakeTime();
	const s = new ExternalRollbacks(r.ubus, new UserActivity(3_600_000, time.now), { expired: () => assert.fail('expired'), now: time.now, timer: time.timer });
	if (o.start !== false) s.start();
	const asked = () => r.calls.filter(c => c === 'sewr.pending').length;
	return { r, s, time, asked };
}
const TEN_MIN = 600_000;

test('calls: no tool: asked once, then never', async () => {
	const { s, time, asked } = store(null);
	await time.run(TEN_MIN);
	assert.equal(asked(), 1);
	assert.equal(s.state.x, undefined);
});

test('calls: an ignored entry left behind, sewr notices each minute: never asked', async () => {
	const ignored = [rb({ state: 'confirmed', age: 4000, ignored: 'ended', blocks: false, remaining: undefined })];
	const { s, time, asked } = store({ external: ignored }, { start: false });
	await time.run(TEN_MIN, () => s.fromNotices(ignored));
	assert.equal(asked(), 0);
});

test('calls: a failed entry: once when sewr notices first shows it, then its minute alone; without notices, once a minute', async () => {
	const failed = [rb({ state: 'failed', blocks: false, remaining: undefined })];
	const a = store({ external: failed }, { start: false });
	await a.time.run(TEN_MIN, () => a.s.fromNotices(failed));
	assert.equal(a.asked(), 1);
	assert.equal(texts(a.s.state.x!)[0], 'Deploy tool\'s rollback failed: firewall and network may be half restored. Check with the tool.');
	const b = store({ external: failed });
	await b.time.run(TEN_MIN);
	assert.equal(b.asked(), 11);
	// the untrusted directory likewise: once
	const c = store({ external_error: 'not_trusted' }, { start: false });
	await c.time.run(TEN_MIN, () => c.s.fromNotices(null));
	assert.equal(c.asked(), 1);
});

test('calls: a rollback an hour off: every 15 s, the countdown running here, never rising; every 2 s in its last 30 s and while restoring', async () => {
	const { r, s, time, asked } = store(null, { start: false });
	// the router counts down for real: each reply is what's left then
	const t0 = time.now();
	Object.defineProperty(r, 'external', {
		get: () => {
			const gone = Math.round((time.now() - t0) / 1000);
			return { external: [rb({ remaining: 3600 - gone, remaining_max: 3700 - gone })] };
		},
		set: () => {},
		configurable: true,
	});
	s.start();
	await time.run(TEN_MIN);
	assert.equal(asked(), 1 + TEN_MIN / 15_000);
	assert.equal(externalLines(s.state.x, s.elapsed())[0].lead, '50:00');
	Object.defineProperty(r, 'external', { value: { external: [rb({ id: 'run2', remaining: 25 })] }, writable: true, configurable: true });
	await time.run(15_000);
	const n = asked();
	await time.run(20_000);
	assert.equal(asked(), n + 10);
	r.external = { external: [rb({ state: 'restoring', remaining: undefined, remaining_max: 500 })] };
	await time.run(2000);
	const m = asked();
	await time.run(20_000);
	assert.equal(asked(), m + 10);
});

test('calls: a router failing while one is pending: backing off up to 15 s, then fast again once it answers', async () => {
	const { r, time, asked } = store({ external: [rb({ remaining: 20 })] });
	await time.run(10_000);
	assert.equal(asked(), 6);
	r.override = c => (c.method === 'pending' ? { result: [9] } : undefined);
	await time.run(60_000);
	// 2, then 3, 6, 12, 15, 15 s: a handful, not 30
	assert.ok(asked() - 6 <= 7, String(asked() - 6));
	r.override = undefined;
	r.external = { external: [rb({ id: 'run2', remaining: 20 })] };
	await time.run(20_000);
	const n = asked();
	await time.run(10_000);
	assert.equal(asked(), n + 5);
});

test('calls: the first ask failing, without sewr notices: asked again later (backing off), not never', async () => {
	const { r, s, time, asked } = store({ external: [rb()] }, { start: false });
	r.override = c => (c.method === 'pending' ? { result: [9] } : undefined);
	s.start();
	await time.run(5000);
	assert.equal(asked(), 1);
	r.override = undefined;
	await time.run(120_000);
	assert.ok(asked() >= 2, String(asked()));
	assert.equal(externalBlocked(s.state.x), 'Applying is blocked: Deploy tool\'s rollback is pending, which sewr can\'t confirm or undo.');
});

test('store: not asked while the user is away; asked again when back', async () => {
	const r = uciRouter();
	r.external = { external: [rb()] };
	const time = fakeTime();
	const activity = new UserActivity(3_600_000, time.now);
	const s = new ExternalRollbacks(r.ubus, activity, { expired: () => {}, now: time.now, timer: time.timer });
	const asked = () => r.calls.filter(c => c === 'sewr.pending').length;
	s.start();
	await time.run(5000);
	activity.focus(false);
	const n = asked();
	await time.run(60_000);
	assert.ok(asked() <= n + 1);
	const m = asked();
	activity.focus(true);
	await flush();
	assert.equal(asked(), m + 1);
});

test('store: sewr notices\' part asks pending only when it shows other than what\'s shown; missing (older sewr, no grant) asks nothing', async () => {
	const { r, s, asked } = store({ external: [rb()] }, { start: false });
	s.fromNotices(undefined);
	s.fromNotices([]);
	await flush();
	assert.equal(asked(), 0);
	s.fromNotices([rb()]);
	await flush();
	assert.equal(asked(), 1);
	// the same again (its countdown aside): nothing more
	s.fromNotices([rb({ remaining: 10 })]);
	await flush();
	assert.equal(asked(), 1);
	// gone there: asked
	r.external = null;
	s.fromNotices([]);
	await flush();
	assert.equal(asked(), 2);
	assert.equal(s.state.x, undefined);
});

test('store: an apply refused for an outside tool asks pending at once (the bar shows the tool)', async () => {
	const r = uciRouter();
	r.external = { external: [rb()] };
	r.externalBlocks = 'deploy';
	await new Uci(r.ubus).set('system', 'cfg01e48a', { hostname: 'x' });
	const changes = new Changes(new Uci(r.ubus), { timeout: 30 });
	const time = fakeTime();
	const s = new ExternalRollbacks(r.ubus, new UserActivity(60_000), { expired: () => {}, changes, now: time.now, timer: time.timer });
	await changes.apply();
	await flush();
	assert.equal(r.calls.filter(c => c === 'sewr.pending').length, 1);
	assert.equal(externalBlocked(s.state.x), 'Applying is blocked: Deploy tool\'s rollback is pending, which sewr can\'t confirm or undo.');
	s.stop();
	changes.stop();
});

test('store: the session gone ends it (expired), once', async () => {
	const r = uciRouter();
	r.external = { external: [rb()] };
	const time = fakeTime();
	let expired = 0;
	const s = new ExternalRollbacks(r.ubus, new UserActivity(3_600_000, time.now), { expired: () => expired++, now: time.now, timer: time.timer });
	s.start();
	await time.run(1000);
	r.expired = true;
	await time.run(60_000);
	assert.equal(expired, 1);
});
