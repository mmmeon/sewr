// The status.card slot (docs/extensions.md): a fixture package
// (fixtures/card.json) and speedtest-monitor's own definition, what a card
// may say, where it goes among the built-in cards, the Overview's request
// (its own calls, the check on a load and never on a poll), and what the
// controller asks and when: one request for all the cards, polls that
// stop and come back, a source that fails or is refused.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey, type Json, UbusError } from '../src/client.ts';
import { extGuardsNeeds, extListNeeds } from '../src/access.ts';
import { checkDefinition, checkExtensions, type Contribution, slotContributions } from '../src/ext.ts';
import { OverviewLoader } from '../src/overview.ts';
import { tableRows } from '../src/plugin-page.ts';
import { cellText, valuesRow } from '../src/views/plugin-page.ts';
import { type CardBlock, statusSlot, type StatusCard } from '../src/status-slot.ts';
import type { Timers } from '../src/poll-chains.ts';
import { BUILT_IN_CARDS, type ExtShared, hasStatusCards, HeldList, SlotCheck, type SlotList, STATUS_SLOT } from '../src/views/ext-recheck.ts';
import { loadExtList } from '../src/views/ext-list.ts';
import { StatusCards } from '../src/views/status-cards.ts';
import { pluginCallError, sourceErrorText } from '../src/views/plugin-page.ts';
import { denied, endpoint, type FakeCall, router } from './router.ts';

const CARD = readFileSync(new URL('./fixtures/card.json', import.meta.url), 'utf8');
const SPEEDTEST = readFileSync(new URL('../../../packages/sewr-def-speedtest-monitor/root/usr/share/sewr/ext.d/speedtest-monitor.json', import.meta.url), 'utf8');
// as speedtest-monitor's `latest` prints it: the history's header, from
// COLS in /usr/bin/speedtest-monitor, then a method's newest run a line,
// by the method's first run
const LATEST = [
	'# ts method trigger server status family device dl_bps ul_bps ping_ms jitter_ms ping_dl_ms ping_ul_ms bytes bg_bytes cpu_pct sqm duration streams retrans run_s ip isp name',
	'1791230000\tiperf3\tmanual\tiperf.example.net:5202\tok\t6\twan\t310000000\t120000000\t8.40\t\t20.00\t25.50\t512000000\t0\t91\toff\t10\t1\t17\t25\t\t\t',
	'1791243200\tlibrespeed\tmanual\t\tno_server\t\twan\t\t\t\t\t\t\t0\t\t3\toff\t10\t1\t\t4\t\t\t',
	'',
].join('\n');

const def = (cards: object[], more: object = {}) => ({
	sewr: 2, id: 'x',
	sources: { s: { object: 'tool', method: 'status', parse: { as: 'json' } }, ...((more as { sources?: object }).sources) },
	...Object.fromEntries(Object.entries(more).filter(([k]) => k !== 'sources')),
	contribute: cards.map(c => ({ slot: 'status.card', ...c })),
});
const card = (over: object = {}) => ({ id: 'c', title: 'C', blocks: [{ type: 'values', source: 's', items: [{ label: 'A', field: 'a' }] }], ...over });
const oneOf = (d: unknown): Contribution => {
	const r = checkDefinition('x.json', d);
	if (!r.ok) assert.fail(r.error);
	return r.def.contributions[0];
};
const refused = (c: object, why: RegExp) => {
	const r = checkDefinition('x.json', def([card(c)]));
	assert.equal(r.ok, false, JSON.stringify(c));
	assert.match((r as { error: string }).error, why);
};
const left = (c: object, why: RegExp) => assert.match(oneOf(def([card(c)])).left ?? '', why);

test('a card: its key, its order (a built-in\'s when it says none), its blocks, its table\'s limit', () => {
	const c = oneOf(def([card()]));
	assert.equal(c.key, 'x.json/c');
	assert.equal(c.left, undefined);
	const v = c.value as StatusCard;
	assert.deepEqual([v.id, v.title, v.order], ['c', 'C', 50]);
	const t = oneOf(def([card({ order: 7, blocks: [{ type: 'table', source: 's', columns: [{ label: 'A', field: 'a' }] }] })])).value as StatusCard;
	assert.equal(t.order, 7);
	assert.equal((t.blocks[0] as Extract<CardBlock, { type: 'table' }>).limit, 10);
	const own = oneOf(def([card({ blocks: [{ type: 'table', source: 's', limit: 3, columns: [{ label: 'A', field: 'a' }] }] })])).value as StatusCard;
	assert.equal((own.blocks[0] as Extract<CardBlock, { type: 'table' }>).limit, 3);
	assert.equal(oneOf(def([card({ title: { text: 'Label', key: 'x.label' } })])).left, undefined);
});

test('a card: faults refuse its definition; what it can\'t have or this client doesn\'t know leaves it out, said', () => {
	refused({ id: 'Bad' }, /id: not a valid name/);
	refused({ id: 'a'.repeat(33) }, /id: not a valid name/);
	refused({ order: 100 }, /order: not a whole number/);
	refused({ order: 'first' }, /order: not a whole number/);
	refused({ title: 'A\u001b[2J' }, /control characters/);
	refused({ title: 'x'.repeat(49) }, /longer than 48/);
	refused({ blocks: [] }, /fewer than 1/);
	refused({ blocks: Array.from({ length: 5 }, () => ({ type: 'text', text: 'x' })) }, /more than 4/);
	refused({ blocks: [{ type: 'table', source: 'nope', columns: [{ label: 'A', field: 'a' }] }] }, /no source “nope”/);
	refused({ blocks: [{ type: 'text', text: 'x\u0007' }] }, /control characters/);
	const dup = checkDefinition('x.json', def([card(), card()]));
	assert.match((dup as { error: string }).error, /a second status\.card contribution of the same key/);
	for (const missing of ['id', 'title', 'blocks']) {
		const { [missing as 'id']: _, ...rest } = card();
		const r = checkDefinition('x.json', def([rest]));
		assert.match((r as { error: string }).error, new RegExp(`“${missing}” is missing`));
	}
	left({ blocks: [{ type: 'input', input: 'x' }] }, /a card has no input block/);
	left({ blocks: [{ type: 'actions', actions: ['x'] }] }, /a card has no actions block/);
	left({ blocks: [{ type: 'form' }] }, /a card has no form block/);
	left({ blocks: [{ type: 'gauge', text: 'x' }] }, /unknown widget “gauge”/);
	for (const type of ['tabs', 'log', 'download', 'qr', 'file']) left({ blocks: [{ type }] }, new RegExp(`a card has no ${type} block`));
	left({ intro: 'x' }, /unknown key “intro”/);
	left({ blocks: [{ type: 'text', text: 'x', extra: 1 }] }, /unknown key “extra”/);
	// a key that isn't plain text isn't repeated in what's said
	const c = oneOf(def([card({ '\u001b[2J': 1 })]));
	assert.ok(c.left);
	assert.doesNotMatch(c.left!, /\u001b/);
	// a source the client doesn't know something of leaves the card out, as a page
	const u = def([card()], { sources: { s: { object: 'tool', method: 'status', parse: { as: 'json' }, later: 1 } } });
	assert.match(oneOf(u).left ?? '', /unknown key “later”/);
});

test('a card takes an input\'s default: its source\'s call and only that call asked of rpcd', () => {
	const r = checkDefinition('card.json', JSON.parse(CARD));
	if (!r.ok) assert.fail(r.error);
	const [first, second] = r.def.contributions;
	const v = second.value as StatusCard;
	assert.deepEqual(v.inputs, { span: '86400' });
	assert.deepEqual([...v.sources.keys()], ['log']);
	// the other choice isn't needed: a card has no way to take it
	assert.ok(second.checks.some(c => c.object === '/usr/bin/tool history 86400'));
	assert.ok(!second.checks.some(c => c.object === '/usr/bin/tool history 3600'));
	// a source's then comes along; what nothing names doesn't
	assert.deepEqual([...(first.value as StatusCard).sources.keys()].sort(), ['log', 'state']);
	assert.deepEqual(first.guards, [{ kind: 'file', value: '/usr/bin/tool' }]);
});

test('the slot\'s order: by order around the built-in (50), equals after it, in the index\'s order, then the file\'s', () => {
	const f = (name: string, cards: object[]) => ({ name, key: '1', text: JSON.stringify({ sewr: 2, id: name.slice(0, -5), contribute: cards.map(c => ({ slot: STATUS_SLOT, title: 'T', blocks: [{ type: 'text', text: 'x' }], ...c })) }) });
	const ext = checkExtensions([f('a.json', [{ id: 'late', order: 90 }, { id: 'equal' }, { id: 'equal2', order: 50 }]), f('b.json', [{ id: 'early', order: 10 }, { id: 'equal' }])]);
	const parts = slotContributions<StatusCard>(STATUS_SLOT, ext, new Map(), [{ key: BUILT_IN_CARDS[0], value: { id: 'B', title: '', order: 50, blocks: [], sources: new Map(), inputs: {} } }]);
	assert.deepEqual(parts.shown.map(s => `${s.file ?? ''}:${s.value.id}`), ['b.json:early', ':B', 'a.json:equal', 'a.json:equal2', 'b.json:equal', 'a.json:late']);
	assert.deepEqual(statusSlot.builtIns, BUILT_IN_CARDS);
	// the keys are the files' and ids': another file's card of one id isn't a clash
	assert.equal(parts.left.length, 0);
});

test('speedtest-monitor\'s card: in the page\'s definition, on the program\'s `latest`, guarded by the program', () => {
	const r = checkDefinition('speedtest-monitor.json', JSON.parse(SPEEDTEST));
	if (!r.ok) assert.fail(r.error);
	const c = r.def.contributions.find(x => x.slot === STATUS_SLOT)!;
	assert.equal(c.left, undefined);
	assert.deepEqual(c.guards, [{ kind: 'file', value: '/usr/bin/speedtest-monitor' }]);
	const v = c.value as StatusCard;
	assert.equal(v.order, 60);
	assert.deepEqual([...v.sources.keys()], ['latest']);
	assert.deepEqual(v.sources.get('latest')!.params, { command: '/usr/bin/speedtest-monitor', params: ['latest'] });
	assert.deepEqual(v.inputs, {});
	assert.ok(c.checks.some(x => x.object === '/usr/bin/speedtest-monitor latest' && x.function === 'exec'));
	// the page keeps its own: a source it doesn't name isn't its
	const page = r.def.contributions.find(x => x.slot === 'menu')!.value as { sources: Map<string, unknown> };
	assert.ok(!page.sources.has('latest'));
});

test('the ACL grants the card\'s call exactly, and the page keeps its own; the definition asks for the backend that has it', () => {
	const acl = JSON.parse(readFileSync(new URL('../../../packages/sewr-def-speedtest-monitor/root/usr/share/rpcd/acl.d/speedtest-monitor-sewr.json', import.meta.url), 'utf8'));
	const files = acl['speedtest-monitor-sewr'].read.file;
	assert.deepEqual(files['/usr/bin/speedtest-monitor latest'], ['exec']);
	assert.deepEqual(files['/usr/bin/speedtest-monitor history *'], ['exec']);
	const mk = readFileSync(new URL('../../../packages/sewr-def-speedtest-monitor/Makefile', import.meta.url), 'utf8');
	assert.match(mk, /speedtest-monitor \(>=1\.1\.0\)/);
	// speedtest-monitor is another feed's package: checked against its
	// Makefile only when this repository is checked out inside that feed
	// (as its sewr/ submodule), the package beside it
	const backend = new URL('../../../../speedtest-monitor/Makefile', import.meta.url);
	if (existsSync(backend)) assert.match(readFileSync(backend, 'utf8'), /PKG_VERSION:=1\.1\.0/);
});

test('speedtest-monitor\'s card over `latest`: a line a method, a failed run as what failed', async () => {
	const e = endpoint(c => (c.object === 'file' ? { result: [0, { code: 0, stdout: LATEST }] } : undefined));
	const s = await shown(e, [{ name: 'speedtest-monitor.json', key: '1', text: SPEEDTEST }]);
	const [v] = s.view('after');
	assert.equal(v.title, 'Speed test');
	const b = v.blocks[0];
	assert.equal(b.block.type, 'table');
	if (b.block.type !== 'table') return;
	const rows = tableRows(b.state!.rows!, b.block);
	assert.deepEqual(rows.map(r => [r.method, r.status]), [['iperf3', 'ok'], ['librespeed', 'no_server']]);
	const [method, result, download, upload, latency] = b.block.columns;
	assert.equal(cellText(method, rows[0]).main, 'iperf3');
	assert.equal(cellText(result, rows[1]).main, 'No server reachable');
	assert.equal(cellText(download, rows[0]).main, '310 Mbit/s');
	assert.equal(cellText(upload, rows[0]).main, '120 Mbit/s');
	assert.equal(cellText(latency, rows[0]).main, '8.4 ms');
	// a failed run has no speeds
	assert.equal(cellText(download, rows[1]).main, undefined);
	s.stop();
});

test('no history yet (the program prints nothing): the card\'s own words, not an error', async () => {
	const e = endpoint(c => (c.object === 'file' ? { result: [0, { code: 0 }] } : undefined));
	const s = await shown(e, [{ name: 'speedtest-monitor.json', key: '1', text: SPEEDTEST }]);
	const b = s.view('after')[0].blocks[0];
	assert.deepEqual([b.state?.rows, b.state?.error], [[], undefined]);
	s.stop();
});

// --- the sign-in's answers and the controller

const yes = (over: (c: FakeCall) => object | undefined = () => undefined, deny: (c: { object: string }) => boolean = () => false) => (c: FakeCall) => {
	if (c.object === 'session' && c.method === 'access') return { result: [0, { access: !deny(c.params) }] };
	if (c.object === 'sewr-ext' && c.method === 'guards') return { result: [0, { answers: c.params.guards.map(() => true) }] };
	return over(c);
};

async function listOf(e: ReturnType<typeof endpoint>, files: object[], deny?: (c: { object: string }) => boolean): Promise<SlotList> {
	const base = e.override;
	e.override = yes(c => base?.(c), deny);
	const startup = new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true]));
	const list = await loadExtList(e.ubus, { files, version: 'dev' }, startup, { reserved: [], newer: 'newer' });
	e.override = base;
	return list;
}

const flush = async () => {
	for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0));
};

// a timer per chain, fired by hand
function handTimers() {
	const pending = new Map<number, { fn: () => void; ms: number }>();
	let n = 0;
	const timers: Timers = {
		set: (fn, ms) => {
			pending.set(++n, { fn, ms });
			return n;
		},
		clear: t => void pending.delete(t as number),
	};
	return {
		timers, pending, fire: async () => {
			const all = [...pending.values()];
			pending.clear();
			all.forEach(t => t.fn());
			await flush();
		},
	};
}

async function shown(e: ReturnType<typeof endpoint>, files: object[], opts: ConstructorParameters<typeof StatusCards>[1] = {}, deny?: (c: { object: string }) => boolean) {
	const list = await listOf(e, files, deny);
	e.requests.length = 0;
	const s = new StatusCards(e.ubus, opts);
	s.start();
	await s.take(list, 'newer');
	await flush();
	return s;
}

// a shell's reachability, set by hand
function reachSource() {
	const subs = new Set<(s: { reachable: boolean }) => void>();
	let reachable = true;
	return {
		getState: () => ({ reachable }),
		subscribe: (fn: (s: { reachable: boolean }) => void) => {
			subs.add(fn);
			return () => {
				subs.delete(fn);
			};
		},
		set(to: boolean) {
			reachable = to;
			subs.forEach(f => f({ reachable }));
		},
	};
}

const fixture = [{ name: 'card.json', key: '1', text: CARD }];
const toolReply = (over: (c: FakeCall) => object | undefined = () => undefined) => (c: FakeCall) => over(c)
	?? (c.object === 'tool' ? { result: [0, { state: 'running' }] } : c.object === 'file' ? { result: [0, { code: 0, stdout: '100\tone\t1\n' }] } : undefined);

test('sign-in asks a card\'s calls with the pages\' (the Overview opens before those answers), and only the default\'s', async () => {
	const e = endpoint(toolReply());
	const list = await listOf(e, fixture);
	assert.equal(hasStatusCards(list), true);
	assert.equal(hasStatusCards(null), false);
	assert.equal(list.access.get(accessKey({ scope: 'file', object: '/usr/bin/tool history 86400', function: 'exec' })), true);
	assert.equal(list.access.has(accessKey({ scope: 'file', object: '/usr/bin/tool history 3600', function: 'exec' })), false);
});

test('all the cards\' sources in one request, each once; placed by order, with the default in the call', async () => {
	const e = endpoint(toolReply());
	const s = await shown(e, fixture, { timers: handTimers().timers });
	assert.deepEqual(e.requests, [['tool.status', 'file.exec']]);
	assert.deepEqual(s.view('before').map(c => c.title), ['Tool']);
	assert.deepEqual(s.view('after').map(c => c.title), ['Tool\'s log']);
	const exec = e.bodies[e.bodies.length - 1].find((x: { params: string[] }) => x.params[1] === 'file');
	assert.deepEqual(exec.params[3].params, ['history', '86400']);
	const [text, values] = s.view('before')[0].blocks;
	assert.equal(text.block.type, 'text');
	assert.equal(text.state, undefined);
	if (values.block.type !== 'values') assert.fail();
	assert.equal(cellText(values.block.items[0], valuesRow(values.block, values.state!.rows!)!).main, 'running');
	s.stop();
});

test('a poll: its own interval, never oftener than the Overview\'s, one request an interval, its `then` only on a change; stopped, nothing more', async () => {
	let state = 'running';
	const e = endpoint(toolReply(c => (c.object === 'tool' ? { result: [0, { state }] } : undefined)));
	const h = handTimers();
	const s = await shown(e, fixture, { timers: h.timers });
	e.requests.length = 0;
	assert.deepEqual([...h.pending.values()].map(t => t.ms), [10_000]);
	await h.fire();
	assert.deepEqual(e.requests, [['tool.status']]);
	state = 'idle';
	await h.fire();
	assert.deepEqual(e.requests.slice(1), [['tool.status'], ['file.exec']]);
	s.stop();
	assert.equal(h.pending.size, 0);
	// a poll under 5 s waits for the Overview's
	const fast = JSON.parse(CARD);
	fast.sources.state.poll = 3;
	const h2 = handTimers();
	const s2 = await shown(endpoint(toolReply()), [{ name: 'card.json', key: '1', text: JSON.stringify(fast) }], { timers: h2.timers });
	assert.deepEqual([...h2.pending.values()].map(t => t.ms), [5000]);
	s2.stop();
});

test('two definitions\' polls of one interval share a request; a source without a poll is made once', async () => {
	const a = JSON.parse(CARD), b = JSON.parse(CARD);
	b.id = 'other';
	const e = endpoint(toolReply());
	const h = handTimers();
	const s = await shown(e, [{ name: 'card.json', key: '1', text: JSON.stringify(a) }, { name: 'other.json', key: '1', text: JSON.stringify(b) }], { timers: h.timers });
	assert.deepEqual(e.requests, [['tool.status', 'file.exec', 'tool.status', 'file.exec']]);
	e.requests.length = 0;
	assert.equal(h.pending.size, 1);
	await h.fire();
	assert.deepEqual(e.requests, [['tool.status', 'tool.status']]);
	s.stop();
});

test('a hidden tab: nothing asked, not even the first load; shown, everything at once, then the polls', async () => {
	let visible = false;
	const subs = new Set<() => void>();
	const visibility = { visible: () => visible, subscribe: (fn: () => void) => {
		subs.add(fn);
		return () => void subs.delete(fn);
	} };
	const e = endpoint(toolReply());
	const h = handTimers();
	const s = await shown(e, fixture, { visibility, timers: h.timers });
	assert.deepEqual(e.requests, []);
	assert.equal(h.pending.size, 0);
	visible = true;
	subs.forEach(f => f());
	await flush();
	assert.deepEqual(e.requests, [['tool.status', 'file.exec']]);
	assert.equal(h.pending.size, 1);
	visible = false;
	subs.forEach(f => f());
	assert.equal(h.pending.size, 0);
	e.requests.length = 0;
	visible = true;
	subs.forEach(f => f());
	await flush();
	// the polled ones
	assert.deepEqual(e.requests, [['tool.status']]);
	s.stop();
});

test('a slow router: never two of a chain at once', async () => {
	let open: ((v?: unknown) => void) | undefined;
	let hold: Promise<unknown> | undefined;
	const e = endpoint(toolReply());
	const made = e.ubus.with.bind(e.ubus);
	e.ubus.with = o => {
		const u = made(o), batch = u.batch.bind(u);
		u.batch = (async (c: Parameters<typeof batch>[0]) => {
			await hold;
			return batch(c);
		}) as typeof u.batch;
		return u;
	};
	const h = handTimers();
	const s = await shown(e, fixture, { timers: h.timers });
	hold = new Promise(r => (open = r));
	e.requests.length = 0;
	await h.fire();
	assert.equal(h.pending.size, 0, 'the next waits for this one\'s end');
	open!();
	await flush();
	assert.equal(h.pending.size, 1);
	s.stop();
});

test('no access: a source\'s block gone, a card with nothing left gone, no call made, a text-only card stays', async () => {
	const e = endpoint(toolReply());
	const noLog = (c: { object: string }) => c.object.startsWith('/usr/bin/tool');
	const s = await shown(e, fixture, { timers: handTimers().timers }, noLog);
	assert.deepEqual(e.requests, [['tool.status']]);
	assert.deepEqual(s.view('after'), []);
	assert.equal(s.view('before').length, 1);
	s.stop();
	const none = await shown(e, fixture, { timers: handTimers().timers }, c => c.object === 'tool' || c.object === 'file');
	assert.deepEqual(none.view('before'), []);
	assert.deepEqual(none.view('after'), []);
	none.stop();
	const text = { name: 'plain.json', key: '1', text: JSON.stringify({ sewr: 2, id: 'plain', contribute: [{ slot: STATUS_SLOT, id: 'c', title: 'Plain', blocks: [{ type: 'text', text: 'Hi' }] }] }) };
	e.requests.length = 0;
	const t = await shown(e, [text], {}, () => true);
	assert.deepEqual(t.view('after').map(c => c.title), ['Plain']);
	assert.deepEqual(e.requests, []);
	t.stop();
});

test('a source that fails: said at its block, the rows last loaded kept, gone once it answers', async () => {
	let fail = false;
	const e = endpoint(toolReply(c => (fail && c.object === 'file' ? { result: [2] } : undefined)));
	const s = await shown(e, fixture, { timers: handTimers().timers });
	const log = () => s.view('after')[0].blocks[0].state!;
	assert.equal(log().rows?.length, 1);
	fail = true;
	await s.reload();
	assert.equal(log().rows?.length, 1);
	assert.match(sourceErrorText(log().error!), /^Can't load this: /);
	fail = false;
	await s.reload();
	assert.equal(log().error, undefined);
	s.stop();
});

const oneSource = (source: object) => [{ name: 'one.json', key: '1', text: JSON.stringify({
	sewr: 2, id: 'one', sources: { s: source },
	contribute: [{ slot: STATUS_SLOT, id: 'c', title: 'One', blocks: [{ type: 'values', source: 's', items: [{ label: 'A', field: 'a' }], empty: 'Nothing.' }] }],
}) }];
const oneState = async (source: object, reply: object) => {
	const e = endpoint(c => (c.object === 'tool' ? reply : undefined));
	const s = await shown(e, oneSource(source), { timers: handTimers().timers });
	const st = s.view('after')[0].blocks[0].state!;
	s.stop();
	return st;
};
const jsonOut = { as: 'json', from: 'stdout' };

test('an optional source that fails is no data, not an error; a required one says so', async () => {
	const failed = { result: [4] };
	const opt = await oneState({ object: 'tool', method: 'status', parse: { as: 'json' }, optional: true }, failed);
	assert.deepEqual([opt.rows, opt.error], [[], undefined]);
	const req = await oneState({ object: 'tool', method: 'status', parse: { as: 'json' } }, failed);
	assert.equal(req.rows, undefined);
	assert.ok(req.error);
});

test('a reply that doesn\'t parse: said by what\'s wrong with it, or no data when optional', async () => {
	const garbage = { result: [0, { stdout: 'not json' }] };
	const req = await oneState({ object: 'tool', method: 'status', parse: jsonOut }, garbage);
	assert.equal(req.rows, undefined);
	assert.match(req.error!, /the reply's stdout isn't JSON/);
	const opt = await oneState({ object: 'tool', method: 'status', parse: jsonOut, optional: true }, garbage);
	assert.deepEqual([opt.rows, opt.error], [[], undefined]);
});

test('text that isn\'t plain in an error is never said as it came', () => {
	assert.equal(sourceErrorText('a\u001b[2Jb'), 'Can\'t load this: (not plain text)');
	assert.equal(sourceErrorText('fine'), 'Can\'t load this: fine');
	assert.equal(pluginCallError(new UbusError('rpc', -1, 'x\u001b]0;owned\u0007')), '(not plain text)');
});

test('what\'s said of a card left out is held to plain text, whatever it came from', async () => {
	const e = endpoint(toolReply());
	const list = await listOf(e, fixture);
	list.ext.definitions[0].contributions[0].left = 'evil \u001b[2J';
	const s = new StatusCards(e.ubus, { timers: handTimers().timers });
	s.start();
	await s.take(list, 'newer');
	assert.deepEqual(s.state.notes, ['An addition isn\'t shown: what\'s said of it isn\'t plain text.']);
	s.stop();
});

test('a list that changes only how a source is read, whether it\'s optional or what it names in `then` starts over', async () => {
	for (const change of [(d: Json) => void (d.sources.state.parse = { as: 'json', path: ['x'] }), (d: Json) => void (d.sources.state.optional = true), (d: Json) => void (d.sources.state.then = [])]) {
		const e = endpoint(toolReply());
		const s = await shown(e, fixture, { timers: handTimers().timers });
		const other = JSON.parse(CARD);
		change(other);
		const list = await listOf(e, [{ name: 'card.json', key: '2', text: JSON.stringify(other) }]);
		e.requests.length = 0;
		await s.take(list, 'newer');
		await flush();
		assert.deepEqual(e.requests, [['tool.status', 'file.exec']]);
		s.stop();
	}
});

test('rpcd refuses a call after all (status 6): the block goes, nobody signed out, and polls don\'t ask again', async () => {
	const e = endpoint(toolReply());
	const h = handTimers();
	const s = await shown(e, fixture, { timers: h.timers });
	e.override = c => (c.object === 'tool' ? { result: [6] } : undefined);
	e.requests.length = 0;
	await h.fire();
	assert.deepEqual(s.view('before'), []);
	await h.fire();
	assert.deepEqual(e.requests, [['tool.status']]);
	s.stop();
});

const refusedThenBack = async (back: (s: StatusCards, e: ReturnType<typeof endpoint>) => Promise<void>, opts: ConstructorParameters<typeof StatusCards>[1] = {}) => {
	const e = endpoint(toolReply());
	const h = handTimers();
	const s = await shown(e, fixture, { timers: h.timers, ...opts });
	e.override = c => (c.object === 'tool' ? { result: [6] } : undefined);
	await h.fire();
	assert.deepEqual(s.view('before'), []);
	e.override = undefined;
	await back(s, e);
	await flush();
	assert.equal(s.view('before').length, 1, 'the block is back');
	s.stop();
};

test('a real refusal is cleared by a reload (r)', () => refusedThenBack(s => s.reload()));

test('a real refusal is cleared by a list taken, the same one too', async () => {
	const e0 = endpoint(toolReply());
	const list = await listOf(e0, fixture);
	await refusedThenBack((s, e) => {
		void e;
		return s.take(list, 'newer');
	}, undefined);
});

test('a real refusal is cleared on coming back', async () => {
	const subs = new Set<(s: { reachable: boolean }) => void>();
	let reachable = true;
	const r = { getState: () => ({ reachable }), subscribe: (fn: (s: { reachable: boolean }) => void) => {
		subs.add(fn);
		return () => {
			subs.delete(fn);
		};
	} };
	await refusedThenBack(async () => {
		reachable = false;
		subs.forEach(f => f({ reachable }));
		reachable = true;
		subs.forEach(f => f({ reachable }));
	}, { reachable: r });
});

test('a session that ended (-32002) marks nothing refused: the block stays, and coming back with a new session loads it', async () => {
	const e = endpoint(toolReply());
	const subs = new Set<(s: { reachable: boolean }) => void>();
	let reachable = true;
	const r = { getState: () => ({ reachable }), subscribe: (fn: (s: { reachable: boolean }) => void) => {
		subs.add(fn);
		return () => {
			subs.delete(fn);
		};
	} };
	const h = handTimers();
	const s = await shown(e, fixture, { timers: h.timers, reachable: r });
	e.override = () => denied;
	await h.fire();
	const st = () => s.view('before')[0]?.blocks[1]?.state;
	assert.ok(st(), 'not gone');
	assert.equal(st()!.denied, undefined);
	assert.equal(st()!.rows?.length, 1, 'the rows last loaded stay');
	// the shell stops the pages while it asks for the password, and lets them go again
	reachable = false;
	subs.forEach(f => f({ reachable }));
	e.override = undefined;
	e.requests.length = 0;
	reachable = true;
	subs.forEach(f => f({ reachable }));
	await flush();
	assert.deepEqual(e.requests[0], ['tool.status']);
	assert.equal(st()!.error, undefined);
	s.stop();
});

test('a card\'s request that gets no answer doesn\'t tell the shell the router is away: only the Overview\'s own polls say so', async () => {
	const e = endpoint(toolReply());
	const said: boolean[] = [];
	e.ubus.watch(r => void said.push(r));
	const s = await shown(e, fixture, { timers: handTimers().timers });
	said.length = 0;
	e.down = true;
	await s.reload();
	assert.deepEqual(said, []);
	assert.ok(s.view('after')[0].blocks[0].state?.error);
	e.down = false;
	await s.reload();
	assert.deepEqual(said, [], 'nor that it answers');
	// the client's own requests still do
	await e.ubus.batch([{ object: 'tool', method: 'status' }]);
	assert.deepEqual(said, [true]);
	s.stop();
});

test('while the router is away (the shell says) a card asks nothing, not its polls nor r; back, it does', async () => {
	const e = endpoint(toolReply());
	const r = reachSource();
	const h = handTimers();
	const s = await shown(e, fixture, { timers: h.timers, reachable: r });
	assert.equal(h.pending.size, 1);
	r.set(false);
	assert.equal(h.pending.size, 0, 'its polls stopped');
	e.requests.length = 0;
	await s.reload();
	await flush();
	assert.deepEqual(e.requests, []);
	r.set(true);
	await flush();
	assert.deepEqual(e.requests, [['tool.status']]);
	assert.equal(h.pending.size, 1, 'polling again');
	s.stop();
});

test('in a hidden tab r asks nothing either', async () => {
	let visible = true;
	const subs = new Set<() => void>();
	const visibility = { visible: () => visible, subscribe: (fn: () => void) => {
		subs.add(fn);
		return () => void subs.delete(fn);
	} };
	const e = endpoint(toolReply());
	const s = await shown(e, fixture, { visibility, timers: handTimers().timers });
	visible = false;
	subs.forEach(f => f());
	e.requests.length = 0;
	await s.reload();
	await flush();
	assert.deepEqual(e.requests, []);
	s.stop();
});

test('a source without a poll that rpcd refused is asked again on coming back', async () => {
	const e = endpoint(toolReply());
	const r = reachSource();
	const s = await shown(e, fixture, { timers: handTimers().timers, reachable: r });
	e.override = c => (c.object === 'file' ? { result: [6] } : undefined);
	await s.reload();
	assert.equal(s.view('after').length, 0);
	e.override = undefined;
	r.set(false);
	e.requests.length = 0;
	r.set(true);
	await flush();
	assert.ok(e.requests.flat().includes('file.exec'));
	assert.equal(s.view('after').length, 1);
	s.stop();
});

test('a refusal, then a failure of another kind: the block\'s back, saying what\'s wrong', async () => {
	for (const fail of [(e: ReturnType<typeof endpoint>) => void (e.override = c => (c.object === 'file' ? { result: [2] } : undefined)),
		(e: ReturnType<typeof endpoint>) => void (e.override = c => (c.object === 'file' ? denied : undefined)),
		(e: ReturnType<typeof endpoint>) => void (e.down = true)]) {
		const e = endpoint(toolReply());
		const s = await shown(e, fixture, { timers: handTimers().timers });
		e.override = c => (c.object === 'file' ? { result: [6] } : undefined);
		await s.reload();
		assert.equal(s.view('after').length, 0);
		e.override = undefined;
		fail(e);
		await s.reload();
		const st = s.view('after')[0]?.blocks[0].state;
		assert.ok(st?.error, 'said');
		assert.equal(st?.denied, undefined);
		s.stop();
	}
});

test('the router away: said at the block, loaded again once it answers', async () => {
	const e = endpoint(toolReply());
	const subs = new Set<(s: { reachable: boolean }) => void>();
	let reachable = true;
	const r = { getState: () => ({ reachable }), subscribe: (fn: (s: { reachable: boolean }) => void) => {
		subs.add(fn);
		return () => {
			subs.delete(fn);
		};
	} };
	const h = handTimers();
	const s = await shown(e, fixture, { timers: h.timers, reachable: r });
	e.down = true;
	await s.reload();
	assert.ok(s.view('after')[0].blocks[0].state?.error);
	assert.ok(s.view('after')[0].blocks[0].state?.rows);
	reachable = false;
	subs.forEach(f => f({ reachable }));
	e.down = false;
	e.requests.length = 0;
	reachable = true;
	subs.forEach(f => f({ reachable }));
	await flush();
	assert.deepEqual(e.requests[0].sort(), ['file.exec', 'tool.status']);
	assert.equal(s.view('after')[0].blocks[0].state?.error, undefined);
	s.stop();
});

test('the same list again changes nothing and drops nothing; a list that changes what\'s called starts over; none: no cards', async () => {
	const e = endpoint(toolReply());
	const list = await listOf(e, fixture);
	e.requests.length = 0;
	const s = new StatusCards(e.ubus, { timers: handTimers().timers });
	s.start();
	const first = s.take(list, 'newer');
	await first;
	// a second take while the load is out
	await s.take({ ...list }, 'newer');
	await flush();
	assert.deepEqual(e.requests, [['tool.status', 'file.exec']]);
	assert.equal(s.view('after')[0].blocks[0].state?.rows?.length, 1);
	const other = JSON.parse(CARD);
	other.inputs.span.default = '3600';
	const list2 = await listOf(e, [{ name: 'card.json', key: '2', text: JSON.stringify(other) }]);
	e.requests.length = 0;
	await s.take(list2, 'newer');
	await flush();
	assert.deepEqual(e.requests, [['tool.status', 'file.exec']]);
	await s.take(null, 'newer');
	assert.deepEqual(s.view('after'), []);
	s.stop();
});

test('what the client doesn\'t know: a line, not a card; a guard absent: not a word', async () => {
	const later = { name: 'later.json', key: '1', text: JSON.stringify({ sewr: 2, id: 'later', contribute: [{ slot: STATUS_SLOT, id: 'c', title: 'L', blocks: [{ type: 'gauge', text: 'x' }] }] }) };
	const e = endpoint(toolReply());
	const s = await shown(e, [...fixture, later], { timers: handTimers().timers });
	assert.equal(s.state.notes.length, 1);
	assert.match(s.state.notes[0], /An addition from \/usr\/share\/sewr\/ext\.d\/later\.json isn't shown: .*unknown widget “gauge”: newer/);
	s.stop();
	const e2 = endpoint(toolReply());
	const base = await listOf(e2, fixture);
	const absent: SlotList = { ...base, guards: new Map([['file:/usr/bin/tool', false]]) };
	const s2 = new StatusCards(e2.ubus);
	s2.start();
	await s2.take(absent, 'newer');
	assert.deepEqual([s2.view('before'), s2.view('after'), s2.state.notes], [[], [], []]);
	s2.stop();
});

// --- the Overview's request

const shared = (list: SlotList | null | undefined): ExtShared => ({ list, files: new Map(), access: new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true])), newer: 'newer' });
const OVERVIEW_CALLS = ['system.board', 'system.info', 'network.interface.dump'];

test('the Overview\'s own request: its calls with the list, guards and access on opening; never a card\'s source; polls carry none of it', async () => {
	const r = router({
		'sewr-ext.list': { result: [0, { files: [{ name: 'card.json', key: '1', text: CARD }], version: 'dev' }] },
		'sewr-ext.guards': (p: { guards: unknown[] }) => ({ result: [0, { answers: p.guards.map(() => true) }] }),
		'session.access': { result: [0, { access: true }] },
	});
	const list = await listOf(r as unknown as ReturnType<typeof endpoint>, fixture);
	const check = new SlotCheck(r.ubus, [STATUS_SLOT], shared(list));
	const loader = new OverviewLoader(r.ubus, { extra: check });
	r.requests.length = 0;
	const first = await loader.load();
	assert.equal(first.wireless.status, 'ok');
	assert.equal(first.interfaces.status, 'ok');
	const q = r.requests[0];
	assert.deepEqual(q.slice(0, 3), OVERVIEW_CALLS);
	assert.ok(q.includes('sewr-ext.list') && q.includes('sewr-ext.guards') && q.includes('session.access'));
	assert.ok(!q.includes('tool.status') && !q.includes('file.exec'));
	// the wireless details, its second request, aren't mixed up with the check's replies
	assert.deepEqual(r.requests[1].filter(c => c.startsWith('iwinfo')).length, 4);
	r.requests.length = 0;
	await loader.load();
	assert.ok(r.requests.flat().every(c => !c.startsWith('sewr-ext') && c !== 'session.access'));
	// a reload checks again
	loader.again();
	r.requests.length = 0;
	await loader.load();
	assert.ok(r.requests[0].includes('sewr-ext.list'));
});

test('before the sign-in\'s answers, or with no definition at all: the Overview\'s request as it was, and nothing more than the list', async () => {
	const r = router({ 'sewr-ext.list': { result: [0, { files: [], version: 'dev' }] } });
	const plain = new OverviewLoader(r.ubus);
	await plain.load();
	const asked = r.requests[0];
	r.requests.length = 0;
	const waiting = new OverviewLoader(r.ubus, { extra: new SlotCheck(r.ubus, [STATUS_SLOT], shared(undefined)) });
	await waiting.load();
	assert.deepEqual(r.requests[0], asked);
	r.requests.length = 0;
	const none = new OverviewLoader(r.ubus, { extra: new SlotCheck(r.ubus, [STATUS_SLOT], shared(null)) });
	await none.load();
	assert.deepEqual(r.requests[0], [...asked, 'sewr-ext.list']);
});

test('a card added since sign-in (over SSH) is found by the Overview\'s own check, new text\'s guards and calls asked', async () => {
	const r = router({
		'sewr-ext.list': { result: [0, { files: [{ name: 'card.json', key: '1', text: CARD }], version: 'dev' }] },
		'sewr-ext.guards': (p: { guards: unknown[] }) => ({ result: [0, { answers: p.guards.map(() => true) }] }),
		'session.access': { result: [0, { access: true }] },
	});
	const check = new SlotCheck(r.ubus, [STATUS_SLOT], shared(null));
	await new OverviewLoader(r.ubus, { extra: check }).load();
	await flush();
	assert.equal(hasStatusCards(check.state.list), true);
	assert.equal(check.may([check.state.list!.ext.definitions[0].contributions[0].checks]), true);
});

test('a list that\'s refused leaves the Overview\'s own data', async () => {
	const r = router({ 'sewr-ext.list': denied });
	const o = await new OverviewLoader(r.ubus, { extra: new SlotCheck(r.ubus, [STATUS_SLOT], shared(null)) }).load();
	assert.equal(o.interfaces.status, 'ok');
});

const emptyList = { 'sewr-ext.list': { result: [0, { files: [], version: 'dev' }] } };
const carried = (r: ReturnType<typeof router>) => r.requests.flat().includes('sewr-ext.list');

test('a check that wedges the batch: the load fails, one more carries it, then it\'s dropped and the built-in cards load; again() starts over', async () => {
	const r = router(emptyList);
	const loader = new OverviewLoader(r.ubus, { extra: new SlotCheck(r.ubus, [STATUS_SLOT], shared(null)) });
	r.drop = c => c.object === 'sewr-ext';
	await assert.rejects(loader.load());
	await assert.rejects(loader.load());
	const o = await loader.load();
	assert.equal(o.interfaces.status, 'ok');
	r.requests.length = 0;
	await loader.load();
	assert.equal(carried(r), false);
	loader.again();
	await assert.rejects(loader.load());
	await assert.rejects(loader.load());
	assert.equal((await loader.load()).interfaces.status, 'ok');
});

test('a load lost to the link: the next carries the check, and polls after it don\'t', async () => {
	const r = router(emptyList);
	const loader = new OverviewLoader(r.ubus, { extra: new SlotCheck(r.ubus, [STATUS_SLOT], shared(null)) });
	r.down = true;
	await assert.rejects(loader.load());
	r.down = false;
	r.requests.length = 0;
	assert.equal((await loader.load()).interfaces.status, 'ok');
	assert.equal(carried(r), true, 'the open\'s check isn\'t lost');
	r.requests.length = 0;
	await loader.load();
	assert.equal(carried(r), false);
});

test('again() during a load that carries a check isn\'t swallowed by its end', async () => {
	const r = router(emptyList);
	const loader = new OverviewLoader(r.ubus, { extra: new SlotCheck(r.ubus, [STATUS_SLOT], shared(null)) });
	r.onCall = c => {
		if (c.object === 'sewr-ext') {
			r.onCall = undefined;
			loader.again();
		}
	};
	await loader.load();
	r.requests.length = 0;
	await loader.load();
	assert.equal(carried(r), true);
});

test('a follow-up request that fails counts as a failed load, within the same bound; a refused list isn\'t asked again', async () => {
	const r = router({
		'sewr-ext.list': { result: [0, { files: [{ name: 'card.json', key: '1', text: CARD }], version: 'dev' }] },
		'sewr-ext.guards': (p: { guards: unknown[] }) => ({ result: [0, { answers: p.guards.map(() => true) }] }),
		'session.access': { result: [0, { access: true }] },
	});
	const loader = new OverviewLoader(r.ubus, { extra: new SlotCheck(r.ubus, [STATUS_SLOT], shared(null)) });
	r.drop = c => c.object === 'sewr-ext' && c.method === 'guards';
	await loader.load();
	await flush();
	r.requests.length = 0;
	await loader.load();
	assert.equal(carried(r), true, 'one more');
	await flush();
	r.requests.length = 0;
	await loader.load();
	await flush();
	assert.equal(carried(r), false, 'then dropped');
	const no = router({ 'sewr-ext.list': denied });
	const l2 = new OverviewLoader(no.ubus, { extra: new SlotCheck(no.ubus, [STATUS_SLOT], shared(null)) });
	await l2.load();
	no.requests.length = 0;
	await l2.load();
	assert.equal(carried(no), false);
});

const withCard = () => router({
	'sewr-ext.list': { result: [0, { files: [{ name: 'card.json', key: '1', text: CARD }], version: 'dev' }] },
	'sewr-ext.guards': (p: { guards: unknown[] }) => ({ result: [0, { answers: p.guards.map(() => true) }] }),
	'session.access': { result: [0, { access: true }] },
});

test('a follow-up that fails and a retry that goes through: the card is in', async () => {
	const r = withCard();
	const check = new SlotCheck(r.ubus, [STATUS_SLOT], shared(null));
	const loader = new OverviewLoader(r.ubus, { extra: check });
	r.drop = c => c.object === 'sewr-ext' && c.method === 'guards';
	await loader.load();
	await flush();
	assert.equal(hasStatusCards(check.state.list), false);
	r.drop = undefined;
	await loader.load();
	await flush();
	assert.equal(hasStatusCards(check.state.list), true);
	assert.equal(check.may([check.state.list!.ext.definitions[0].contributions[0].checks]), true);
	r.requests.length = 0;
	await loader.load();
	assert.equal(carried(r), false, 'settled: polls carry nothing');
});

test('again() during a load that fails: that load isn\'t a try of the new reload, which has both its own', async () => {
	const r = router(emptyList);
	const loader = new OverviewLoader(r.ubus, { extra: new SlotCheck(r.ubus, [STATUS_SLOT], shared(null)) });
	let once = true;
	r.drop = c => {
		if (once) {
			once = false;
			loader.again();
		}
		return c.object === 'sewr-ext';
	};
	await assert.rejects(loader.load());
	await assert.rejects(loader.load(), 'the reload\'s first try');
	await assert.rejects(loader.load(), 'its second');
	assert.equal((await loader.load()).interfaces.status, 'ok');
});

test('again() during a follow-up that fails: it isn\'t a try of the new reload', async () => {
	const r = withCard();
	const loader = new OverviewLoader(r.ubus, { extra: new SlotCheck(r.ubus, [STATUS_SLOT], shared(null)) });
	let once = true;
	r.drop = c => {
		if (c.object !== 'sewr-ext' || c.method !== 'guards') return false;
		if (once) {
			once = false;
			loader.again();
		}
		return true;
	};
	await loader.load();
	await flush();
	await loader.load(); // the reload's first try
	await flush();
	r.requests.length = 0;
	await loader.load(); // its second
	await flush();
	assert.equal(carried(r), true);
	r.requests.length = 0;
	await loader.load();
	assert.equal(carried(r), false);
});

test('a check that went through, then a poll that fails: that isn\'t a try, the next poll carries nothing', async () => {
	const r = router(emptyList);
	const loader = new OverviewLoader(r.ubus, { extra: new SlotCheck(r.ubus, [STATUS_SLOT], shared(null)) });
	await loader.load();
	r.down = true;
	await assert.rejects(loader.load());
	r.down = false;
	r.requests.length = 0;
	await loader.load();
	assert.equal(carried(r), false);
});

test('a load that carries no calls isn\'t a try: failing before the sign-in\'s answers leaves the check for when they\'re in', async () => {
	const r = router(emptyList);
	const check = new SlotCheck(r.ubus, [STATUS_SLOT], shared(undefined));
	const loader = new OverviewLoader(r.ubus, { extra: check });
	r.down = true;
	await assert.rejects(loader.load());
	await assert.rejects(loader.load());
	r.down = false;
	check.shell(shared(null));
	r.requests.length = 0;
	await loader.load();
	assert.equal(carried(r), true);
});

test('a load goes through while its follow-up is out: polls carry nothing meanwhile, and what the follow-up says then counts', async () => {
	const r = router();
	const open: ((ok: boolean) => void)[] = [];
	const extra = { ask: () => ({ calls: [{ object: 'sewr-ext', method: 'list' }], take: () => new Promise<boolean>(res => void open.push(res)) }) };
	const asked = () => r.requests.flat().includes('sewr-ext.list');
	const loader = new OverviewLoader(r.ubus, { extra });
	assert.equal((await loader.load()).interfaces.status, 'ok');
	assert.equal(open.length, 1);
	r.requests.length = 0;
	await loader.load();
	assert.equal(asked(), false);
	open[0](false);
	await flush();
	await loader.load();
	assert.equal(asked(), true, 'it failed: one more');
	open[1](true);
	await flush();
	r.requests.length = 0;
	await loader.load();
	assert.equal(asked(), false, 'it went through');
});

test('the session ends with the check carried: that load fails as the session\'s, and the check is still to come', async () => {
	const r = router(emptyList);
	const loader = new OverviewLoader(r.ubus, { extra: new SlotCheck(r.ubus, [STATUS_SLOT], shared(null)) });
	r.expired = true;
	await assert.rejects(loader.load(), (e: UbusError) => e.accessDenied);
	r.expired = false;
	r.requests.length = 0;
	assert.equal((await loader.load()).interfaces.status, 'ok');
	assert.equal(carried(r), true);
});

test('a new list waits while a page has edits: the latest of them, once they end; none after the same list again', () => {
	const h = new HeldList<string>();
	assert.equal(h.offer('a', false), false);
	assert.equal(h.release(), undefined);
	assert.equal(h.offer('a', true), true);
	assert.equal(h.offer('b', true), true);
	assert.equal(h.release(), 'b');
	assert.equal(h.release(), undefined);
	h.offer('c', true);
	h.drop();
	assert.equal(h.release(), undefined);
});

test('a card\'s ago: a poll whose reply is as before but whose time shown moved takes the new rows and their stamp; one that shows the same keeps its rows', async () => {
	const d = def([card({ blocks: [{ type: 'values', source: 's', items: [{ label: 'Seen', field: 'ago', format: 'ago' }] }] })], { sources: { s: { object: 'tool', method: 'status', parse: { as: 'json' }, poll: 10 } } });
	const e = endpoint(toolReply(c => (c.object === 'tool' ? { result: [0, { ago: 5 }] } : undefined)));
	const h = handTimers();
	const AT = new Date(2027, 0, 15, 12, 0, 0).getTime() / 1000; // s: local noon
	let clock = AT;
	const s = await shown(e, [{ name: 'x.json', key: '1', text: JSON.stringify(d) }], { timers: h.timers, now: () => clock });
	const item = (s.view('after')[0].blocks[0].block as Extract<CardBlock, { type: 'values' }>).items[0];
	const at = (sec: number) => new Date(sec * 1000).toLocaleTimeString();
	const shownNow = () => cellText(item, s.rows('x.json', 's')![0]).main;
	assert.equal(shownNow(), at(AT - 5));
	// the same reply, the same time: the rows kept
	const first = s.rows('x.json', 's');
	await h.fire();
	assert.equal(s.rows('x.json', 's'), first);
	// ten seconds on, the same age: a later time, the new rows and their stamp
	clock = AT + 10;
	await h.fire();
	assert.notEqual(s.rows('x.json', 's'), first);
	assert.equal(shownNow(), at(AT + 5));
	s.stop();
});
