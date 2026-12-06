import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Drift, DRIFT_OFF, DRIFT_START_ASK, DRIFT_STOPPED, DRIFT_WATCHING, DriftCheck, driftSetting, driftView, parseDrift } from '../src/drift.ts';
import { denied, endpoint, notFound } from './router.ts';

const watching = (part: Partial<Extract<Drift, { watching: true }>> = {}): Drift => ({
	watching: true, since: 1791239158, key: 'a'.repeat(32), added: [], changed: [], removed: [], unsure: [], unreadable: [], ...part,
});
const texts = (v: ReturnType<typeof driftView>) => v?.lines.map(l => l.text);

test('drift\'s view: never watched says nothing, or offers to start where the session may', () => {
	assert.equal(driftView({ drift: { watching: false } }, false), undefined);
	const v = driftView({ drift: { watching: false } }, true);
	assert.deepEqual(texts(v), ['sewr isn\'t watching the configs for changes made outside its Apply.']);
	assert.equal(v?.action, 'start');
	assert.deepEqual(v?.short, [{ label: 'Configs', value: 'not watched' }]);
	// not loaded, or an older sewr: nothing
	assert.equal(driftView({}, true), undefined);
});

test('drift\'s view: a watch that stopped is said to everyone; Start watching where the session may', () => {
	const v = driftView({ drift: { watching: false, stopped: true } }, false);
	assert.match(texts(v)![0], /^sewr stopped watching the configs: it couldn't keep its record of them up to date/);
	assert.equal(v?.action, undefined);
	assert.equal(driftView({ drift: { watching: false, stopped: true } }, true)?.action, 'start');
	assert.deepEqual(parseDrift({ watching: false, stopped: true }), { watching: false, stopped: true });
});

test('drift\'s view: nothing changed says nothing', () => {
	assert.equal(driftView({ drift: watching() }, true), undefined);
});

test('drift\'s view: outside sewr\'s Apply only where no apply through sewr may have done it; the rest maybe by it; removed first, then by name', () => {
	const v = driftView({ drift: watching({ changed: ['firewall', 'network', 'config10', 'config2'], added: ['zz'], removed: ['ddns'], unsure: ['network'] }) }, true);
	assert.deepEqual(texts(v), [
		'Changed outside sewr\'s Apply: ddns (removed), config2, config10, firewall, zz (new)',
		'LuCI, the command line, a package or a restored backup can do this.',
		'Changed, maybe by sewr\'s Apply: network',
		'sewr applied, or tried to apply, changes to this one that it couldn\'t check afterwards, so it can\'t tell what changed it.',
	]);
	assert.deepEqual(v?.lines.map(l => l.tone), ['warn', 'muted', 'warn', 'muted']);
	assert.deepEqual(v?.lines[0].names, ['ddns (removed)', 'config2', 'config10', 'firewall', 'zz (new)']);
	assert.equal(v?.lines[0].label, 'Changed outside sewr\'s Apply');
	assert.equal(v?.action, 'seen');
	assert.deepEqual(v?.short, [{ label: 'Configs changed', value: '5 outside sewr\'s Apply, 1 maybe by it' }]);
	assert.deepEqual(driftView({ drift: watching({ changed: ['a'], unsure: ['a'], unreadable: ['b'] }) }, true)?.short, [{ label: 'Configs changed', value: '1 maybe by sewr\'s Apply, 1 unreadable' }]);
	// only unsure ones: never "outside"
	const u = texts(driftView({ drift: watching({ changed: ['a', 'b'], unsure: ['a', 'b'] }) }, true));
	assert.equal(u?.[0], 'Changed, maybe by sewr\'s Apply: a, b');
	assert.match(u![1], /changes to these that it couldn't check afterwards, so it can't tell what changed them\./);
});

test('drift\'s view: while an apply waits, Seen isn\'t offered', () => {
	assert.equal(driftView({ drift: watching({ changed: ['a'] }) }, true, true)?.action, undefined);
	assert.equal(driftView({ drift: { watching: false } }, true, true)?.action, undefined);
});

test('drift\'s view: unreadable configs said apart, and why Seen isn\'t offered; Seen only where the session may, with a key', () => {
	const v = driftView({ drift: watching({ changed: ['a'], unreadable: ['big'] }) }, true);
	assert.deepEqual(texts(v)?.slice(2), ['sewr couldn\'t read: big', 'Mark as seen isn\'t offered while a config can\'t be read.']);
	assert.equal(v?.action, undefined);
	assert.equal(driftView({ drift: watching({ changed: ['a'] }) }, false)?.action, undefined);
	assert.equal(driftView({ drift: watching({ changed: ['a'], key: null }) }, true)?.action, undefined);
});

test('drift\'s reply read strictly: anything else is no answer', () => {
	assert.deepEqual(parseDrift({ watching: false }), { watching: false });
	assert.deepEqual(parseDrift(watching({ changed: ['a'] })), watching({ changed: ['a'] }));
	assert.equal(parseDrift({ watching: true }), undefined);
	assert.equal(parseDrift({ ...watching(), changed: ['../x'] }), undefined);
	assert.equal(parseDrift(null), undefined);
});

function routerWith(reply: object, seen?: (p: any) => object) {
	return endpoint(c => (c.object === 'sewr' && c.method === 'drift' ? reply
		: c.object === 'sewr' && c.method === 'drift_seen' && seen ? seen(c.params) : undefined));
}

test('DriftCheck: one request of one call, on load only (not polled)', async () => {
	const r = routerWith({ result: [0, watching({ changed: ['firewall'] })] });
	const c = new DriftCheck(r.ubus, { expired: () => assert.fail('expired') });
	c.start();
	await c.load();
	assert.deepEqual(r.requests, [['sewr.drift']]);
	assert.deepEqual(c.state.drift, watching({ changed: ['firewall'] }));
	c.stop();
});

test('DriftCheck: an older sewr (no such method) says nothing; another failure is said; a gone session signs out', async () => {
	let c = new DriftCheck(routerWith(notFound).ubus, { expired: () => assert.fail('expired') });
	await c.load();
	assert.deepEqual(c.state, { absent: true });
	assert.equal(driftView(c.state, true), undefined, 'the Overview: nothing');
	assert.equal(driftSetting(c.state, true).absent, true, 'sewr settings: no section (not "Checking…" for ever)');
	c = new DriftCheck(routerWith({ result: [9] }).ubus, { expired: () => assert.fail('expired') });
	await c.load();
	assert.equal(c.state.drift, undefined);
	assert.match(c.state.error ?? '', /couldn't be read/);
	assert.equal(driftView(c.state, true)?.error, c.state.error);
	let gone = false;
	c = new DriftCheck(routerWith(denied).ubus, { expired: () => { gone = true; } });
	await c.load();
	assert.equal(gone, true);
});

test('DriftCheck: Seen sends the key shown, shows what the router answers, and says it was done', async () => {
	const sent: any[] = [];
	const r = routerWith({ result: [0, watching({ changed: ['firewall'] })] }, p => {
		sent.push(p);
		return { result: [0, watching({ key: 'b'.repeat(32) })] };
	});
	const c = new DriftCheck(r.ubus, { expired: () => assert.fail('expired') });
	await c.load();
	await c.seen();
	assert.deepEqual(sent, [{ key: 'a'.repeat(32) }]);
	assert.deepEqual(c.state.drift, watching({ key: 'b'.repeat(32) }));
	assert.deepEqual(driftView(c.state, true), { lines: [], action: undefined, note: 'Marked as seen.', error: undefined, busy: false, short: [] });
	// start watching: key ''
	const s = routerWith({ result: [0, { watching: false, stopped: true }] }, p => {
		sent.push(p);
		return { result: [0, watching()] };
	});
	const d = new DriftCheck(s.ubus, { expired: () => assert.fail('expired') });
	await d.load();
	await d.seen();
	assert.deepEqual(sent.at(-1), { key: '' });
	assert.equal(d.state.drift?.watching, true);
	assert.equal(d.state.note, 'sewr now watches the configs.');
});

test('DriftCheck: Seen refused: a conflict shows it again, read anew (or says nothing is left); pending and busy say so and leave it', async () => {
	let n = 0;
	const r = routerWith({ result: [0, watching({ changed: ['firewall'] })] }, () => ({ result: [0, { refused: ['conflict', 'pending', 'busy', 'conflict'][n++], what: 'queue' }] }));
	r.override = c => (c.method === 'drift' && n === 1 ? { result: [0, watching({ changed: ['firewall', 'dhcp'], key: 'c'.repeat(32) })] }
		: c.method === 'drift' && n === 4 ? { result: [0, watching({ key: 'd'.repeat(32) })] } : undefined);
	const c = new DriftCheck(r.ubus, { expired: () => assert.fail('expired') });
	await c.load();
	await c.seen();
	assert.deepEqual(r.requests, [['sewr.drift'], ['sewr.drift_seen'], ['sewr.drift']]);
	assert.deepEqual(c.state.drift, watching({ changed: ['firewall', 'dhcp'], key: 'c'.repeat(32) }));
	assert.equal(c.state.note, 'It changed since it was shown: here it is as it is now.');
	await c.seen();
	assert.equal(c.state.note, 'An apply is waiting to be kept or undone: mark them seen once it has ended.');
	await c.seen();
	assert.equal(c.state.note, 'The router is busy: try again.');
	assert.deepEqual(c.state.drift, watching({ changed: ['firewall', 'dhcp'], key: 'c'.repeat(32) }));
	assert.equal(driftView(c.state, true)?.note, 'The router is busy: try again.');
	// a conflict, and nothing left once read again
	await c.seen();
	assert.equal(c.state.note, 'It changed since it was shown: nothing is left to mark seen.');
});

test('DriftCheck: busy while Seen runs; a second Seen meanwhile sends nothing', async () => {
	const r = routerWith({ result: [0, watching({ changed: ['a'] })] }, () => ({ result: [0, watching()] }));
	const c = new DriftCheck(r.ubus, { expired: () => assert.fail('expired') });
	await c.load();
	const first = c.seen();
	assert.equal(c.state.busy, true);
	assert.equal(driftView(c.state, true)?.busy, true);
	await c.seen();
	await first;
	assert.ok(!c.state.busy);
	assert.equal(r.calls.filter(k => k === 'sewr.drift_seen').length, 1);
});

test('drift\'s view: only unreadable configs: the short fact says just "Configs", nothing "changed"', () => {
	const v = driftView({ drift: watching({ unreadable: ['big'] }) }, true);
	assert.deepEqual(v?.short, [{ label: 'Configs', value: '1 unreadable' }]);
});

test('drift\'s words: Start watching says what won\'t be listed; why Mark as seen isn\'t offered; a stopped watch says changes until it starts again won\'t be listed', () => {
	assert.match(DRIFT_START_ASK(), /Changes made before now, or while the watch was stopped, won't be listed\./);
	assert.deepEqual(driftView({ drift: watching({ changed: ['a'], unreadable: ['big'] }) }, true)?.lines.at(-1)?.text, 'Mark as seen isn\'t offered while a config can\'t be read.');
	assert.match(driftView({ drift: { watching: false, stopped: true } }, false)!.lines[0].text, /changes made until it starts again won't be listed\.$/);
});

test('drift: a watch never started left to the settings page where the Overview doesn\'t offer it; one that stopped still said', () => {
	assert.equal(driftView({ drift: { watching: false } }, true, false, false), undefined);
	const stopped = driftView({ drift: { watching: false, stopped: true } }, true, false, false);
	assert.deepEqual(stopped?.lines.map(l => l.text), [DRIFT_STOPPED()]);
	assert.equal(stopped?.action, 'start');
	assert.equal(driftView({ drift: { watching: false } }, true)?.action, 'start', 'the terminal: offered there');
});

test('drift: the settings page says whether sewr watches; Start watching where the session may and no apply waits', () => {
	assert.deepEqual(driftSetting({}, true), { text: undefined, action: undefined, note: undefined, error: undefined, busy: false, absent: false });
	assert.deepEqual(driftSetting({ drift: { watching: false } }, true), { text: DRIFT_OFF(), action: 'start', note: undefined, error: undefined, busy: false, absent: false });
	assert.equal(driftSetting({ drift: { watching: false } }, false).action, undefined);
	assert.equal(driftSetting({ drift: { watching: false } }, true, true).action, undefined);
	assert.equal(driftSetting({ drift: { watching: false, stopped: true } }, true).text, DRIFT_STOPPED());
	const w = driftSetting({ drift: { watching: true, since: 1, key: null, added: [], changed: ['network'], removed: [], unsure: [], unreadable: [] } }, true);
	assert.equal(w.text, DRIFT_WATCHING());
	assert.equal(w.action, undefined);
});

test('DriftCheck: Seen refused while an outside tool\'s rollback blocks: says so; an older sewr\'s plain pending as before', async () => {
	let n = 0;
	const r = routerWith({ result: [0, watching({ changed: ['firewall'] })] }, () => ({ result: [0, [{ refused: 'pending', external: 'deploy' }, { refused: 'pending' }, { refused: 'pending', external: ['x'] }][n++]] }));
	const c = new DriftCheck(r.ubus, { expired: () => assert.fail('expired') });
	await c.load();
	await c.seen();
	assert.equal(c.state.note, 'An outside tool\'s rollback is pending (deploy), which sewr can\'t confirm or undo: mark them seen once it has ended.');
	await c.seen();
	assert.equal(c.state.note, 'An apply is waiting to be kept or undone: mark them seen once it has ended.');
	// (one that isn't a tool's name: not named)
	await c.seen();
	assert.equal(c.state.note, 'An outside tool\'s rollback is pending, which sewr can\'t confirm or undo: mark them seen once it has ended.');
});
