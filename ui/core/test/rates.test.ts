// Rates across polls (docs/extensions.md, step 8 item 6): a table
// column's and a flow's rate, a counter's growth since the poll before,
// rows matched by the block's rateBy; per second by the replies' times, or
// over another counter's growth (per: %CPU); none at first, for a new row,
// after a reset, across another call. A row state's atLeast, the
// threshold a rate's state needs. The checker's faults, what a card or an
// older client leaves out.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey, Ubus } from '../src/client.ts';
import { checkDefinition } from '../src/ext.ts';
import { replyAt, stampReply } from '../src/format-value.ts';
import { allBlocks, type Block, pluginPageChecks, type PluginPage, type Row } from '../src/plugin-page.ts';
import { keptRates, type Polled, rateBetween, ratedRows, ratedSince } from '../src/rates.ts';
import { cellText, PluginPageData, pluginFlow, RATES_NEXT_POLL, RATES_NONE, rowKeys, rowSeverity, severityOf, tableColumns } from '../src/views/plugin-page.ts';
import { endpoint, type FakeCall } from './router.ts';
import { leftOut, menuPage, refused } from './ext-helpers.ts';

type Table = Extract<Block, { type: 'table' }>;
type Flow = Extract<Block, { type: 'flow' }>;

const flush = async () => {
	for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};
const rows = (...list: Record<string, string>[]): Row[] => list.map(r => Object.assign(Object.create(null), r) as Row);
const poll = (at: number, ...list: Record<string, string>[]): Polled<Row> => ({ rows: stampReply(rows(...list), at), at });

// --- the rows

test('ratedRows: per second by the two polls\' times, scaled; none at first, for a new row, a reset, a key two rows have', () => {
	const by = ['id'], rates = [{ field: 'bps', rate: { of: 'bytes', scale: 8 } }];
	const first = poll(1000, { id: 'a', bytes: '1000', bps: 'from the source' }, { id: 'b', bytes: '50' }, { id: 'd', bytes: '1' }, { id: 'd', bytes: '2' });
	// at first: none, the source's own value of the field taken out too
	const r0 = ratedRows(first, undefined, by, rates);
	assert.deepEqual(r0.map(r => r.bps), [undefined, undefined, undefined, undefined]);
	assert.ok(r0.every(r => !('bps' in r)));
	assert.equal(replyAt(r0[0]), 1000);
	assert.equal(ratedSince(r0), false);
	// 5 s on: a 4000 bytes' growth is 800 bytes a second, 6400 bits
	const next = poll(6000, { id: 'a', bytes: '5000' }, { id: 'b', bytes: '10' }, { id: 'c', bytes: '9' }, { id: 'd', bytes: '9' }, { id: 'd', bytes: '9' });
	const r1 = ratedRows(next, first, by, rates);
	assert.deepEqual(r1.map(r => r.bps), ['6400', undefined, undefined, undefined, undefined]);
	assert.equal(ratedSince(r1), true);
	// (b went back: a reset or a wrap; c is new; d is two rows: none can be told apart)
	// the rows are copies, each with its reply's time; the source's unchanged
	assert.equal(replyAt(r1[0]), 6000);
	assert.equal(next.rows[0].bps, undefined);
	// no rate: the rows as they are
	assert.equal(ratedRows(next, first, by, []), next.rows);
});

test('ratedRows: fromZero, a row whose key the poll before hadn\'t at all from 0 (not one two rows had, nor at first)', () => {
	const by = ['id'], rates = [{ field: 'rate', rate: { of: 'bytes', fromZero: true as const } }];
	const first = poll(0, { id: 'a', bytes: '100' }, { id: 'd', bytes: '1' }, { id: 'd', bytes: '2' });
	assert.deepEqual(ratedRows(first, undefined, by, rates).map(r => r.rate), [undefined, undefined, undefined]);
	// 20 s on: a grew 200 bytes (10 a second); c began since and carried 500 (25 a second); d was two rows: none; e two rows now: none
	const next = poll(20_000, { id: 'a', bytes: '300' }, { id: 'c', bytes: '500' }, { id: 'd', bytes: '9' }, { id: 'e', bytes: '1' }, { id: 'e', bytes: '2' });
	assert.deepEqual(ratedRows(next, first, by, rates).map(r => r.rate), ['10', '25', undefined, undefined, undefined]);
	// without fromZero, c none (as %CPU's new process)
	assert.deepEqual(ratedRows(next, first, by, [{ field: 'rate', rate: { of: 'bytes' } }]).map(r => r.rate), ['10', undefined, undefined, undefined, undefined]);
});

test('ratedRows: per, a part of a whole\'s growth (%CPU), at most all of it; several key fields', () => {
	const by = ['pid', 'start'], rates = [{ field: 'cpu', rate: { of: 'ticks', per: 'total', scale: 100 } }];
	const a = poll(0, { pid: '1', start: '10', ticks: '100', total: '1000' }, { pid: '2', start: '20', ticks: '0', total: '1000' }, { pid: '3', start: '30', ticks: '0', total: '1000' });
	// pid 3 is a new process with the pid reused (another start): new
	const b = poll(0, { pid: '1', start: '10', ticks: '150', total: '1200' }, { pid: '2', start: '20', ticks: '300', total: '1200' }, { pid: '3', start: '31', ticks: '5', total: '1200' });
	assert.deepEqual(ratedRows(b, a, by, rates).map(r => r.cpu), ['25', '100', undefined]);
	// the whole didn't grow: none (the time between the polls doesn't matter to a part of a whole)
	assert.equal(rateBetween(b.rows[0], { ...b.rows[0], ticks: '100' }, rates[0].rate, 5), undefined);
	// not a number: none
	assert.equal(rateBetween({ ...b.rows[0], ticks: 'x' }, a.rows[0], rates[0].rate, 5), undefined);
	// none before: none (a part's whole before isn't the row's)
	assert.equal(rateBetween(b.rows[0], undefined, rates[0].rate, 5), undefined);
});

test('ratedRows: per second needs time between the polls', () => {
	const rate = { of: 'n' };
	const [p] = rows({ n: '1' }), [r] = rows({ n: '3' });
	assert.equal(rateBetween(r, p, rate, 0), undefined);
	assert.equal(rateBetween(r, p, rate, -1), undefined);
	assert.equal(rateBetween(r, p, rate, 2), 1);
	assert.equal(ratedRows(poll(5000, { k: 'a', n: '3' }), poll(5000, { k: 'a', n: '1' }), ['k'], [{ field: 'r', rate }])[0].r, undefined);
});

test('keptRates: rows with another poll\'s rates by key, none for a key it hadn\'t', () => {
	const by = ['id'], rates = [{ field: 'r', rate: { of: 'n' } }];
	const rated = ratedRows(poll(5000, { id: 'a', n: '10' }, { id: 'b', n: '4' }), poll(0, { id: 'a', n: '0' }, { id: 'b', n: '9' }), by, rates);
	const out = keptRates(rows({ id: 'a', n: '11', r: 'x' }, { id: 'b', n: '5' }, { id: 'c', n: '1' }), rated, by, rates);
	assert.deepEqual(out.map(r => [r.n, r.r]), [['11', '2'], ['5', undefined], ['1', undefined]]);
	assert.equal(ratedSince(out), true);
});

test('a row state\'s atLeast: a number at least problem a problem, at least warning a warning, anything else in none', () => {
	const s = { field: 'cpu', atLeast: { warning: 50, problem: 90 } };
	assert.deepEqual(['10', '50', '89.9', '90', '100', '', 'x', undefined].map(v => severityOf(s, v)), [undefined, 'warning', 'warning', 'problem', 'problem', undefined, undefined, undefined]);
	assert.equal(severityOf({ field: 'cpu', atLeast: { warning: 50 } }, '99'), 'warning');
	assert.equal(severityOf({ field: 'cpu', atLeast: { problem: 0 } }, '0'), 'problem');
});

// --- a page with rates: a table's (by pid and start, %CPU and bytes a second) and a flow's

const DEF = {
	sewr: 2, id: 'rates',
	inputs: { scope: { label: 'Scope', choices: [['all', 'All'], ['lan', 'LAN']], default: 'all' } },
	sources: {
		procs: { object: 'rates-sewr', method: 'get_procs', params: { scope: { input: 'scope' } }, parse: { as: 'json', path: ['procs'] }, poll: 5 },
		conns: { object: 'rates-sewr', method: 'get_conns', parse: { as: 'json', path: ['conns'] }, poll: 5 },
	},
	contribute: [{
		slot: 'menu', title: 'Rates',
		blocks: [
			{ type: 'input', input: 'scope' },
			{
				type: 'table', source: 'procs', rateBy: ['pid', 'start'],
				columns: [
					{ label: 'PID', field: 'pid', format: 'number' },
					{ label: 'Host', field: 'host' },
					{ label: 'CPU', field: 'cpu', format: 'percent', rate: { of: 'ticks', per: 'total', scale: 100 } },
					{ label: 'Read', field: 'read', format: 'bytes-rate', rate: { of: 'io' } },
				],
				sort: { field: 'cpu', descending: true }, filter: true,
				state: { field: 'cpu', atLeast: { warning: 50, problem: 90 } },
				groupBy: { field: 'host', label: 'Per host', sum: ['read'] },
			},
			{
				type: 'flow', source: 'conns', value: 'bps', format: 'bps', rate: { of: 'bytes', scale: 8 }, rateBy: ['src', 'dst'],
				views: [{ label: 'By host', columns: [{ field: 'src', label: 'From' }, { field: 'dst', label: 'To' }] }],
			},
		],
	}],
};

// a router whose counters grow with the page's clock, each by its step a
// second (as read: a call takes lag s of the clock before and after it's
// read, if set)
function router(step: { ticks: number[]; io: number[]; total: number; bytes: number[] }, clock: { s: number }) {
	const asked: FakeCall[] = [];
	const lag = { s: 0 };
	const r = endpoint(c => {
		asked.push(c);
		clock.s += lag.s;
		const t = clock.s;
		if (c.method === 'get_procs') {
			return {
				result: [0, {
					procs: [
						{ pid: 1, start: '10', host: 'a', ticks: t * step.ticks[0], io: t * step.io[0], total: t * step.total },
						{ pid: 2, start: '20', host: 'a', ticks: t * step.ticks[1], io: t * step.io[1], total: t * step.total },
						{ pid: 3, start: '30', host: 'b', ticks: t * step.ticks[2], io: t * step.io[2], total: t * step.total },
					],
				}],
			};
		}
		if (c.method === 'get_conns') return { result: [0, { conns: [{ src: 'laptop', dst: 'cdn', bytes: t * step.bytes[0] }, { src: 'nas', dst: 'backup', bytes: t * step.bytes[1] }] }] };
		return undefined;
	});
	r.onCall = () => {
		clock.s += lag.s;
	};
	return Object.assign(r, { asked, lag });
}

function pageOf(step: Parameters<typeof router>[0], clock: { s: number }, def: object = DEF) {
	const p: PluginPage = menuPage('rates.json', def);
	const r = router(step, clock);
	const d = new PluginPageData(r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])), undefined, { now: () => clock.s });
	const [t] = allBlocks(p.blocks).filter((b): b is Table => b.type === 'table');
	const [f] = allBlocks(p.blocks).filter((b): b is Flow => b.type === 'flow');
	return { p, d, r, t, f };
}

// a second
const STEP = { ticks: [6, 2, 0.5], io: [500, 0, 10], total: 10, bytes: [100, 25] };

test('a page: none at first; the next poll\'s rates by the page\'s clock, sorted, its state by the threshold, grouped summed', async () => {
	const clock = { s: 1000 };
	const { d, t, f, r } = pageOf(STEP, clock);
	d.start();
	await flush();
	// (both sources in one request)
	assert.deepEqual(r.requests.map(x => [...x].sort()), [['rates-sewr.get_conns', 'rates-sewr.get_procs']]);
	const shown = () => d.tableOf(t, d.rows('procs')!).rows;
	const cpu = () => shown().map(x => [x.pid, cellText(t.columns[2], x).main]);
	// the first poll: none (drawn –), listed as they came
	assert.deepEqual(cpu(), [['1', undefined], ['2', undefined], ['3', undefined]]);
	assert.deepEqual(shown().map(x => rowSeverity(t, x)), [undefined, undefined, undefined]);
	const fl = pluginFlow(f, d.rated(f, d.rows('conns')!));
	assert.deepEqual([fl.flows.length, fl.empty], [0, RATES_NEXT_POLL()]);
	// 10 s on, by the page's clock (whatever the wall clock did)
	clock.s += 10;
	await d.load();
	assert.deepEqual(cpu(), [['1', '60%'], ['2', '20%'], ['3', '5%']]);
	assert.deepEqual(shown().map(x => rowSeverity(t, x)), ['warning', undefined, undefined]);
	assert.deepEqual(shown().map(x => x.read), ['500', '0', '10']);
	assert.deepEqual(cellText(t.columns[3], shown()[0]).main, '500 B/s');
	// the filter matches the rate as drawn
	d.chooseTable(t, { text: '60%' });
	assert.deepEqual(shown().map(x => x.pid), ['1']);
	d.chooseTable(t, { text: '' });
	// smallest first
	d.chooseTable(t, { sort: { column: 2, descending: false } });
	assert.deepEqual(shown().map(x => x.pid), ['3', '2', '1']);
	// grouped: the rates summed, a group's CPU the one its rows share (none)
	d.chooseTable(t, { grouped: true, sort: undefined });
	const g = shown();
	const gc = tableColumns(t, d.tableChoice(t));
	assert.deepEqual(g.map(x => [x.host, x.read, x.cpu]), [['a', '500', undefined], ['b', '10', '5']]);
	assert.deepEqual(g.map(x => cellText(gc[3], x).main), ['500 B/s', '10 B/s']);
	// the flow: bits a second since the poll before
	const fl2 = pluginFlow(f, d.rated(f, d.rows('conns')!));
	assert.deepEqual(fl2.flows.map(x => [x.path, x.value]), [[['laptop', 'cdn'], 800], [['nas', 'backup'], 200]]);
	// the same rows give the same list back (the table's lookups and keys keep)
	assert.equal(d.rated(t, d.rows('procs')!), d.rated(t, d.rows('procs')!));
	// rows not the source's as last loaded: none
	assert.ok(d.rated(t, [...d.rows('procs')!]).every(x => x.cpu === undefined));
	d.stop();
});

test('a page: the rate of a process a poll begins with; a counter reset; a reused pid', async () => {
	const clock = { s: 0 };
	const p: PluginPage = menuPage('rates.json', DEF);
	const replies = [
		[{ pid: 1, start: '10', ticks: 100, io: 0, total: 1000 }, { pid: 2, start: '20', ticks: 500, io: 0, total: 1000 }],
		[{ pid: 1, start: '10', ticks: 150, io: 0, total: 1100 }, { pid: 2, start: '21', ticks: 510, io: 0, total: 1100 }, { pid: 4, start: '40', ticks: 1, io: 0, total: 1100 }],
		[{ pid: 1, start: '10', ticks: 3, io: 0, total: 1200 }, { pid: 2, start: '21', ticks: 520, io: 0, total: 1200 }, { pid: 4, start: '40', ticks: 11, io: 0, total: 1200 }],
	];
	let n = 0;
	const r = endpoint(c => (c.method === 'get_procs' ? { result: [0, { procs: replies[Math.min(n++, 2)] }] } : { result: [0, { conns: [] }] }));
	const d = new PluginPageData(r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])), undefined, { now: () => clock.s });
	const [t] = allBlocks(p.blocks).filter((b): b is Table => b.type === 'table');
	const cpu = () => Object.fromEntries(d.rated(t, d.rows('procs')!).map(x => [x.pid, x.cpu]));
	d.start();
	await flush();
	clock.s += 5;
	await d.load(['procs']);
	// pid 2 started again (another start): new, as pid 4
	assert.deepEqual(cpu(), { 1: '50', 2: undefined, 4: undefined });
	clock.s += 5;
	await d.load(['procs']);
	// pid 1's ticks went back: none; the others from the poll before
	assert.deepEqual(cpu(), { 1: undefined, 2: '10', 4: '10' });
	d.stop();
});

test('a page: another call (an input changed) has no rate across the two queries; the next poll of it has', async () => {
	const clock = { s: 0 };
	const { d, t, r } = pageOf(STEP, clock);
	d.start();
	await flush();
	clock.s += 5;
	await d.load();
	assert.equal(d.rated(t, d.rows('procs')!)[0].cpu, '60');
	clock.s += 5;
	d.setInput('scope', 'lan');
	await flush();
	assert.deepEqual(r.asked.filter(c => c.method === 'get_procs').map(c => c.params), [{ scope: 'all' }, { scope: 'all' }, { scope: 'lan' }]);
	assert.ok(d.rated(t, d.rows('procs')!).every(x => x.cpu === undefined && x.read === undefined));
	clock.s += 5;
	await d.load(['procs']);
	assert.equal(d.rated(t, d.rows('procs')!)[0].cpu, '60');
	// and back: the window of that query begun again too
	d.setInput('scope', 'all');
	await flush();
	assert.ok(d.rated(t, d.rows('procs')!).every(x => x.cpu === undefined));
	d.stop();
});

test('a page: a rate\'s time is halfway through its request (the page\'s clock), so a batched poll and one alone agree within half the other calls\' time', async () => {
	const clock = { s: 100 };
	const { d, t, r } = pageOf({ ...STEP, io: [1000, 0, 0] }, clock);
	// each call takes 2 s of the page's clock, its counters read halfway
	r.lag.s = 1;
	d.start();
	await flush();
	// (the first load batches both: out at 100, back at 104; procs read at 101, or 103 if second)
	assert.equal(r.requests.length, 1);
	const procsAt = r.requests[0][0] === 'rates-sewr.get_procs' ? 101 : 103;
	// an ago's time is still when the reply came
	assert.equal(replyAt(d.rows('procs')![0]), 104_000);
	clock.s += 6;
	// a poll of the source alone: out at 110, read at 111, back at 112; its time 111, the batch's 102
	await d.load(['procs']);
	assert.equal(replyAt(d.rows('procs')![0]), 112_000);
	const read = Number(d.rated(t, d.rows('procs')!)[0].read);
	assert.ok(Math.abs(read - ((111 - procsAt) * 1000) / 9) < 1e-6, String(read));
	// (the exact check above: its time is halfway through its own request, the batch's halfway through the batch's, so the rate is 1000 a second times (111 - procsAt) over 9 s, off by the other call's half, 1 s, over the 9)
	// alone both times: right
	clock.s += 4;
	await d.load(['procs']);
	assert.equal(d.rated(t, d.rows('procs')!)[0].read, '1000');
	d.stop();
});

test('a page: a load under half the poll after the poll kept (a refresh, a then, r) is too soon for a rate: the poll stays, its rates shown on the new rows; the next poll\'s over the time since the poll kept', async () => {
	const clock = { s: 0 };
	const p: PluginPage = menuPage('rates.json', DEF);
	// pid 1's io at 0, 5, 6, 7 and 10 s: 1000 in the first 5 s, 1000 in the 5 after
	const io = [0, 1000, 1100, 1300, 2000];
	let n = 0;
	const r = endpoint(c => (c.method === 'get_procs'
		? { result: [0, { procs: [{ pid: 1, start: '10', io: io[Math.min(n, 4)], ticks: 0, total: 0 }, ...(n++ >= 2 ? [{ pid: 5, start: '50', io: 7, ticks: 0, total: 0 }] : [])] }] }
		: { result: [0, { conns: [] }] }));
	const d = new PluginPageData(r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])), undefined, { now: () => clock.s });
	const [t] = allBlocks(p.blocks).filter((b): b is Table => b.type === 'table');
	const rated = () => d.rated(t, d.rows('procs')!).map(x => [x.pid, x.io, x.read]);
	d.start();
	await flush();
	clock.s += 5;
	await d.load(['procs']);
	assert.deepEqual(rated(), [['1', '1000', '200']]);
	// 1 s on (under 2.5): the new rows, the poll's rate (not 100 over that second); a row new since, none
	clock.s += 1;
	await d.load(['procs']);
	assert.deepEqual(rated(), [['1', '1100', '200'], ['5', '7', undefined]]);
	// and again 1 s on: still against the poll kept (2 s: under half)
	clock.s += 1;
	await d.load(['procs']);
	assert.deepEqual(rated(), [['1', '1300', '200'], ['5', '7', undefined]]);
	// the next poll, 5 s after the poll kept: 1000 over those 5 s
	clock.s += 3;
	await d.load(['procs']);
	assert.deepEqual(rated(), [['1', '2000', '200'], ['5', '7', undefined]]);
	// the clock gone back: no rate across it, and the polls go on from there
	clock.s -= 60;
	await d.load(['procs']);
	assert.deepEqual(rated(), [['1', '2000', undefined], ['5', '7', undefined]]);
	clock.s += 5;
	await d.load(['procs']);
	assert.deepEqual(rated(), [['1', '2000', '0'], ['5', '7', '0']]);
	d.stop();
});

test('a page: a flow says it\'s shown from the next poll only while there\'s been none; after one with no rate, that none has one', async () => {
	const clock = { s: 0 };
	// the connections' bytes not counted (conntrack's accounting off): none a number
	const p: PluginPage = menuPage('rates.json', DEF);
	const r = endpoint(c => (c.method === 'get_conns' ? { result: [0, { conns: [{ src: 'laptop', dst: 'cdn' }] }] } : { result: [0, { procs: [] }] }));
	const d = new PluginPageData(r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])), undefined, { now: () => clock.s });
	const [f] = allBlocks(p.blocks).filter((b): b is Flow => b.type === 'flow');
	const empty = () => pluginFlow(f, d.rated(f, d.rows('conns')!)).empty;
	d.start();
	await flush();
	assert.equal(empty(), RATES_NEXT_POLL());
	assert.equal(ratedSince(d.rated(f, d.rows('conns')!)), false);
	clock.s += 5;
	await d.load(['conns']);
	assert.equal(empty(), RATES_NONE());
	assert.equal(ratedSince(d.rated(f, d.rows('conns')!)), true);
	// (an off-cycle load after it: still the poll before's)
	clock.s += 1;
	await d.load(['conns']);
	assert.equal(empty(), RATES_NONE());
	d.stop();
});

// a page of one table with a fromZero rate of `io`, its rows (as a router
// answers now) set by the test
function fromZeroPage(clock: { s: number }) {
	const def = structuredClone(DEF) as any;
	def.contribute[0].blocks[1] = {
		type: 'table', source: 'procs', rateBy: ['pid'],
		columns: [{ label: 'PID', field: 'pid', format: 'number' }, { label: 'Read', field: 'read', format: 'bytes-rate', rate: { of: 'io', fromZero: true } }],
	};
	def.contribute[0].blocks.pop();
	const p: PluginPage = menuPage('rates.json', def);
	const now = { procs: [] as Record<string, unknown>[] };
	const r = endpoint(c => (c.method === 'get_procs' ? { result: [0, { procs: now.procs }] } : { result: [0, { conns: [] }] }));
	const d = new PluginPageData(r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])), undefined, { now: () => clock.s });
	const [t] = allBlocks(p.blocks).filter((b): b is Table => b.type === 'table');
	const read = () => Object.fromEntries(d.rated(t, d.rows('procs')!).map(x => [x.pid, x.read]));
	return { d, now, read };
}

test('a page: an off-cycle load straight after the first poll shows no rates, and the flow says it is shown from the next poll', async () => {
	const clock = { s: 1000 };
	const { d, t, f } = pageOf(STEP, clock);
	d.start();
	await flush();
	// 1 s on (under half the 5 s poll)
	clock.s += 1;
	await d.load();
	assert.ok(d.rated(t, d.rows('procs')!).every(x => x.cpu === undefined && x.read === undefined));
	const fl = pluginFlow(f, d.rated(f, d.rows('conns')!));
	assert.deepEqual([fl.flows.length, fl.empty], [0, RATES_NEXT_POLL()]);
	assert.equal(ratedSince(d.rated(f, d.rows('conns')!)), false);
	d.stop();
});

test('a page: an off-cycle load straight after an input change shows no rates', async () => {
	const clock = { s: 1000 };
	const { d, t } = pageOf(STEP, clock);
	d.start();
	await flush();
	clock.s += 5;
	await d.load();
	assert.equal(d.rated(t, d.rows('procs')!)[0].cpu, '60');
	d.setInput('scope', 'lan');
	await flush();
	clock.s += 1;
	await d.load(['procs']);
	assert.ok(d.rated(t, d.rows('procs')!).every(x => x.cpu === undefined && x.read === undefined));
	d.stop();
});

test('a page: fromZero counts a row new since the poll before from 0; after a call change a row gets none', async () => {
	const clock = { s: 0 };
	const { d, now, read } = fromZeroPage(clock);
	now.procs = [{ pid: 1, io: 100 }];
	d.start();
	await flush();
	assert.deepEqual(read(), { 1: undefined });
	// 10 s on: pid 1 grew 200 (20 a second); pid 2 began since and carried 500 (50 a second)
	clock.s += 10;
	now.procs = [{ pid: 1, io: 300 }, { pid: 2, io: 500 }];
	await d.load(['procs']);
	assert.deepEqual(read(), { 1: '20', 2: '50' });
	// another call: the first answer to it has none, a new row neither
	d.setInput('scope', 'lan');
	await flush();
	assert.deepEqual(read(), { 1: undefined, 2: undefined });
	clock.s += 10;
	now.procs = [{ pid: 1, io: 400 }, { pid: 2, io: 600 }, { pid: 3, io: 90 }];
	d.setInput('scope', 'all');
	await flush();
	assert.deepEqual(read(), { 1: undefined, 2: undefined, 3: undefined });
	d.stop();
});

test('a page: fromZero, a new row in an off-cycle load gets none, then its rate counted from 0 at the next on-cycle poll', async () => {
	const clock = { s: 0 };
	const { d, now, read } = fromZeroPage(clock);
	now.procs = [{ pid: 1, io: 0 }];
	d.start();
	await flush();
	clock.s += 5;
	now.procs = [{ pid: 1, io: 500 }];
	await d.load(['procs']);
	assert.deepEqual(read(), { 1: '100' });
	// 1 s on (off-cycle): pid 2 is new, none yet; pid 1 keeps the poll kept's rate
	clock.s += 1;
	now.procs = [{ pid: 1, io: 600 }, { pid: 2, io: 60 }];
	await d.load(['procs']);
	assert.deepEqual(read(), { 1: '100', 2: undefined });
	// the next poll, 5 s after the poll kept: pid 2 from 0 over the whole 5 s
	clock.s += 4;
	now.procs = [{ pid: 1, io: 1000 }, { pid: 2, io: 250 }];
	await d.load(['procs']);
	assert.deepEqual(read(), { 1: '100', 2: '50' });
	d.stop();
});

test('a page: a stale reply (an earlier load answered after a later one) does not move the poll kept', async () => {
	const clock = { s: 0 };
	const p: PluginPage = menuPage('rates.json', DEF);
	const r = router(STEP, clock);
	// replies held (answered after the router handled them) while hold is set
	const held: (() => void)[] = [];
	let hold = false;
	const fetch = async (u: string, i: RequestInit) => {
		const res = await r.fetch(u, i);
		if (hold) await new Promise<void>(go => held.push(go));
		return res;
	};
	const d = new PluginPageData(new Ubus({ url: '/ubus', fetch }), p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])), undefined, { now: () => clock.s });
	const [t] = allBlocks(p.blocks).filter((b): b is Table => b.type === 'table');
	d.start();
	await flush();
	// an earlier load, read at 5 s, whose answer is held
	clock.s += 5;
	hold = true;
	const slow = d.load(['procs']);
	await flush();
	// a later one, read at 10 s, answered first
	clock.s += 5;
	hold = false;
	await d.load(['procs']);
	assert.equal(d.rated(t, d.rows('procs')!)[0].read, '500');
	const later = d.rows('procs');
	// the earlier answer comes now: not shown, not kept
	for (const go of held.splice(0)) go();
	await slow;
	assert.equal(d.rows('procs'), later);
	assert.equal(d.rated(t, d.rows('procs')!)[0].read, '500');
	// the next poll is rated against the one at 10 s (5 s: 2500 over it), not the stale one's
	clock.s += 5;
	await d.load(['procs']);
	assert.equal(d.rated(t, d.rows('procs')!)[0].read, '500');
	assert.equal(d.rated(t, d.rows('procs')!)[0].cpu, '60');
	d.stop();
});

test('a page: a failed poll keeps the poll before; the next rate is over the whole interval', async () => {
	const clock = { s: 0 };
	const { d, t, r } = pageOf(STEP, clock);
	d.start();
	await flush();
	clock.s += 5;
	r.override = c => (c.method === 'get_procs' ? { result: [5] } : undefined);
	await d.load(['procs']);
	assert.ok(d.state.data.procs.error);
	r.override = undefined;
	clock.s += 5;
	await d.load(['procs']);
	// (500 a second over the 10 s since the poll before the failed one)
	assert.equal(d.rated(t, d.rows('procs')!)[0].read, '500');
	d.stop();
});

test('a table with rates keys its rows by rateBy: a row keeps its element as its counters grow', () => {
	const a = rows({ pid: '1', start: '10', cpu: '5' }), b = rows({ pid: '1', start: '10', cpu: '7' });
	assert.deepEqual(rowKeys(a, undefined, undefined, undefined, ['pid', 'start']), rowKeys(b, undefined, undefined, undefined, ['pid', 'start']));
	assert.notDeepEqual(rowKeys(a), rowKeys(b));
});

// --- the checker

const withTable = (t: object, def: Record<string, any> = DEF) => {
	const d = structuredClone(def);
	Object.assign(d.contribute[0].blocks[1], t);
	return d;
};
const withFlow = (f: object) => {
	const d = structuredClone(DEF) as any;
	Object.assign(d.contribute[0].blocks[2], f);
	return d;
};
const column = (c: object) => withTable({ columns: [{ label: 'PID', field: 'pid' }, { label: 'Host', field: 'host' }, { label: 'CPU', field: 'cpu', format: 'percent', rate: { of: 'ticks', per: 'total', scale: 100 }, ...c }], groupBy: undefined, state: undefined, sort: undefined });

test('the checker: rates as checked', () => {
	const p = menuPage('rates.json', DEF);
	const [t] = allBlocks(p.blocks).filter((b): b is Table => b.type === 'table');
	const [f] = allBlocks(p.blocks).filter((b): b is Flow => b.type === 'flow');
	assert.deepEqual(t.rateBy, ['pid', 'start']);
	assert.deepEqual(t.columns[2].rate, { of: 'ticks', per: 'total', scale: 100 });
	assert.deepEqual(t.state, { field: 'cpu', atLeast: { warning: 50, problem: 90 } });
	assert.deepEqual([f.rate, f.rateBy], [{ of: 'bytes', scale: 8 }, ['src', 'dst']]);
	// fromZero; bytes a second as bytes-rate; bytes only a ratio's
	const [z] = allBlocks(menuPage('rates.json', column({ format: 'bytes-rate', rate: { of: 'ticks', fromZero: true } })).blocks).filter((b): b is Table => b.type === 'table');
	assert.deepEqual(z.columns[2].rate, { of: 'ticks', fromZero: true });
	const [y] = allBlocks(menuPage('rates.json', column({ format: 'bytes' })).blocks).filter((b): b is Table => b.type === 'table');
	assert.equal(y.columns[2].format, 'bytes');
	const [g] = allBlocks(menuPage('rates.json', withFlow({ format: 'bytes-rate', rate: { of: 'bytes', fromZero: true } })).blocks).filter((b): b is Flow => b.type === 'flow');
	assert.deepEqual([g.format, g.rate], ['bytes-rate', { of: 'bytes', fromZero: true }]);
	assert.equal(pluginFlow(g, []).format(1258291.2), '1.20 MiB/s');
});

test('the checker: rates\' faults refused, naming the place', () => {
	refused('rates.json', withTable({ rateBy: undefined }), /rateBy: a rate needs the fields/);
	refused('rates.json', column({ rate: undefined }), /rateBy: no rate to match rows for/);
	refused('rates.json', withTable({ rateBy: [] }), /rateBy/);
	refused('rates.json', withTable({ rateBy: ['pid', 'pid'] }), /rateBy: a field twice/);
	refused('rates.json', withTable({ rateBy: ['pid', 'cpu'] }), /“cpu” is where a rate goes/);
	refused('rates.json', withTable({ rateBy: Array.from({ length: 9 }, (_, i) => `f${i}`) }), /rateBy/);
	refused('rates.json', column({ format: 'text' }), /drawn as an amount/);
	refused('rates.json', column({ format: 'time' }), /drawn as an amount/);
	refused('rates.json', column({ format: undefined }), /drawn as an amount/);
	refused('rates.json', column({ map: { 0: 'idle' } }), /not a mapped text/);
	refused('rates.json', column({ rate: { of: 'cpu' } }), /where the rate goes/);
	refused('rates.json', column({ rate: { of: 'ticks', per: 'ticks' } }), /per: the counter itself/);
	refused('rates.json', column({ rate: { of: 'ticks', scale: 0 } }), /scale: not a number over 0/);
	refused('rates.json', column({ rate: { of: 'ticks', scale: 2e6 } }), /scale/);
	refused('rates.json', column({ rate: {} }), /“of” is missing/);
	refused('rates.json', column({ format: 'bytes', rate: { of: 'ticks' } }), /rate: a rate a second in bytes is drawn as bytes-rate/);
	refused('rates.json', withFlow({ format: 'bytes' }), /blocks\[2\]\.rate: a rate a second in bytes/);
	refused('rates.json', column({ rate: { of: 'ticks', per: 'total', fromZero: true } }), /fromZero: a rate a second's only/);
	refused('rates.json', column({ format: 'number', rate: { of: 'ticks', fromZero: false } }), /fromZero: only true/);
	refused('rates.json', column({ lookup: { source: 'conns', key: 'src', value: 'dst' } }), /only a value of format text/);
	refused('rates.json', withTable({ where: { cpu: '5' } }), /where: “cpu” is a rate/);
	refused('rates.json', withTable({ latestBy: 'cpu' }), /latestBy: “cpu” is a rate/);
	refused('rates.json', withTable({ least: { field: 'cpu', label: 'CPU', values: [['0', 'All'], ['50', 'Busy']] } }), /least\.field: “cpu” is a rate/);
	refused('rates.json', withTable({ groupBy: { field: 'cpu', label: 'Per CPU', count: 'Rows' } }), /groupBy\.field: “cpu” is a rate/);
	refused('rates.json', withTable({ state: { field: 'cpu', warning: ['50'] } }), /state\.field: “cpu” is a rate/);
	refused('rates.json', withTable({ columns: [{ label: 'A', field: 'cpu', format: 'percent', rate: { of: 'ticks' } }, { label: 'B', field: 'cpu', format: 'percent', rate: { of: 'io' } }], groupBy: undefined }), /“cpu” is two rates/);
	refused('rates.json', withTable({ columns: [{ label: 'A', field: 'a', format: 'number', rate: { of: 'ticks' } }, { label: 'B', field: 'b', format: 'number', rate: { of: 'a' } }], groupBy: undefined, sort: undefined, state: undefined }), /“a” is a rate, and a counter/);
	// a source without a poll
	const nopoll = structuredClone(DEF) as any;
	delete nopoll.sources.procs.poll;
	refused('rates.json', nopoll, /rateBy: source procs has no poll/);
	// poll: 0 is no poll (a poll is 3 s or more)
	const zero = structuredClone(DEF) as any;
	zero.sources.procs.poll = 0;
	refused('rates.json', zero, /poll/);
	// the flow's source without a poll, or with poll 0
	const flowNoPoll = structuredClone(DEF) as any;
	delete flowNoPoll.sources.conns.poll;
	refused('rates.json', flowNoPoll, /blocks\[2\]\.rateBy: source conns has no poll/);
	flowNoPoll.sources.conns.poll = 0;
	refused('rates.json', flowNoPoll, /poll/);
	// the flow's
	refused('rates.json', withFlow({ rateBy: undefined }), /blocks\[2\]\.rateBy: a rate needs/);
	refused('rates.json', withFlow({ rate: undefined }), /blocks\[2\]\.rateBy: no rate/);
	refused('rates.json', withFlow({ format: 'time' }), /blocks\[2\]\.rate: a rate is drawn as an amount/);
	refused('rates.json', withFlow({ rate: { of: 'bps' } }), /where the rate goes/);
	refused('rates.json', withFlow({ where: { bps: '0' } }), /where: “bps” is a rate/);
	// a state's atLeast
	refused('rates.json', withTable({ state: { field: 'cpu', atLeast: {} } }), /atLeast: neither warning nor problem/);
	refused('rates.json', withTable({ state: { field: 'cpu', atLeast: { warning: 90, problem: 50 } } }), /atLeast: problem under warning/);
	refused('rates.json', withTable({ state: { field: 'cpu', atLeast: { warning: '50' } } }), /atLeast\.warning: not a number/);
	refused('rates.json', withTable({ state: { field: 'cpu', atLeast: { warning: 1e16 } } }), /atLeast\.warning: not a number/);
	refused('rates.json', withTable({ state: { field: 'host', atLeast: { warning: 1 }, problem: ['x'] } }), /state\.problem: a state is matched by values or by atLeast/);
	refused('rates.json', withTable({ columns: [{ label: 'Level', field: 'priority', format: 'priority' }, { label: 'CPU', field: 'cpu', format: 'percent', rate: { of: 'ticks' } }], groupBy: undefined, state: { field: 'priority', atLeast: { warning: 4 } } }), /atLeast: “priority” is drawn as a priority/);
});

test('the checker: what a newer client may know left out; a card has no rates; atLeast on a table that has none', () => {
	leftOut('rates.json', column({ rate: { of: 'ticks', unit: 'x' } }), /unknown key “unit”/);
	leftOut('rates.json', column({ format: 'rate' }), /format/);
	leftOut('rates.json', withTable({ state: { field: 'cpu', atLeast: { warning: 50, extreme: 99 } } }), /unknown key “extreme”/);
	// a values item has no rate (only a table's column)
	leftOut('rates.json', withTable({ type: 'values', items: [{ label: 'CPU', field: 'cpu', format: 'percent', rate: { of: 'ticks' } }], columns: undefined, rateBy: undefined, state: undefined, sort: undefined, filter: undefined, groupBy: undefined }), /unknown key “rate”/);
	// a tile's state has no atLeast
	const tile = structuredClone(DEF) as any;
	tile.contribute[0].blocks.push({ type: 'tile', title: 'Load', source: 'procs', value: { field: 'ticks', format: 'number' }, state: { field: 'ticks', atLeast: { warning: 1 } } });
	leftOut('rates.json', tile, /unknown key “atLeast”/);
	// a card's table: no rates (left out), a state's atLeast yes
	const card = (t: object) => ({
		sewr: 2, id: 'rates', sources: DEF.sources, inputs: DEF.inputs,
		contribute: [{ slot: 'status.card', id: 'procs', title: 'Procs', blocks: [{ type: 'table', source: 'procs', columns: [{ label: 'PID', field: 'pid' }, { label: 'Load', field: 'load', format: 'number' }], ...t }] }],
	});
	const c1 = checkDefinition('rates.json', card({ rateBy: ['pid'], columns: [{ label: 'CPU', field: 'cpu', format: 'percent', rate: { of: 'ticks' } }] }));
	assert.ok(c1.ok);
	assert.match(c1.def.contributions[0].left ?? '', /a card's table has no rates/);
	const c2 = checkDefinition('rates.json', card({ state: { field: 'load', atLeast: { warning: 2 } } }));
	assert.ok(c2.ok);
	assert.equal(c2.def.contributions[0].left, undefined);
	// a page's table without rates may have a threshold too
	const p = menuPage('rates.json', withTable({ rateBy: undefined, columns: [{ label: 'Host', field: 'host' }, { label: 'Load', field: 'load', format: 'number' }], sort: undefined, groupBy: undefined, state: { field: 'load', atLeast: { problem: 4 } } }));
	const [t] = allBlocks(p.blocks).filter((b): b is Table => b.type === 'table');
	assert.equal(rowSeverity(t, { host: 'a', load: '4.5' }), 'problem');
});
