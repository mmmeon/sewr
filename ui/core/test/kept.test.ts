// A window of polls kept in the client (docs/extensions.md, step 7 item
// 6): the fixture package (fixtures/kept.json) through the checker, what's
// refused or left out, a counter's rate (none at first, after a reset or
// a wrap, or across a gap; per line with splitBy), the window (stamped
// with when the answer came or the row's own x, trimmed to its span and
// its counts, started over for another call), and the page's and a
// card's windows as their polls fill them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { extGuardsNeeds, extListNeeds } from '../src/access.ts';
import { checkDefinition } from '../src/ext.ts';
import { KEEP_PER_POLL, KEEP_POLL_ROWS, KEEP_ROWS, keepSpec, monotonicNow, PollWindow } from '../src/kept.ts';
import { allBlocks, type Block, chartSeries, pluginPageChecks, type Row } from '../src/plugin-page.ts';
import { NOTHING_KEPT_YET, NOTHING_TO_CHART, pluginChart, PluginPageData, pluginTile } from '../src/views/plugin-page.ts';
import { loadExtList } from '../src/views/ext-list.ts';
import { StatusCards } from '../src/views/status-cards.ts';
import type { StatusCard } from '../src/status-slot.ts';
import { endpoint } from './router.ts';
import { leftOut, menuPage, refused } from './ext-helpers.ts';

const TEXT = readFileSync(new URL('./fixtures/kept.json', import.meta.url), 'utf8');
type Chart = Extract<Block, { type: 'chart' }>;
type Tile = Extract<Block, { type: 'tile' }>;
const blocks = () => {
	const [received, queue, tile] = allBlocks(menuPage('kept.json', TEXT).blocks);
	return { received: received as Chart, queue: queue as Chart, tile: tile as Tile };
};
const change = (f: (d: any) => void) => {
	const d = JSON.parse(TEXT);
	f(d);
	return d;
};
const flush = async () => {
	for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};

test('the fixture: windows kept, rates and their scale as checked', () => {
	const { received, queue, tile } = blocks();
	assert.equal(received.keep, true);
	assert.deepEqual(received.series, [{ field: 'rx_bytes', label: 'In', rate: true, scale: 8 }]);
	assert.equal(queue.keep, true);
	assert.deepEqual(queue.series, [{ field: 'length', label: 'Waiting' }]);
	assert.deepEqual(tile.trend, { source: 'wan', x: 't', field: 'rx_bytes', span: 600, keep: true, rate: true, scale: 8 });
	const r = checkDefinition('kept.json', JSON.parse(TEXT));
	assert.ok(r.ok);
	const card = r.def.contributions.find(c => c.slot === 'status.card')!;
	assert.equal(card.left, undefined);
	assert.equal(((card.value as StatusCard).blocks[0] as Tile).trend?.keep, true);
	// the window's span: the chart's, ten minutes by default, an input's largest choice
	const inputs = new Map([['range', { choices: [['300', '5 min'], ['1800', '30 min']] as [string, string][] }]]);
	assert.equal(keepSpec(received, inputs)?.span, 300);
	assert.equal(keepSpec(queue, inputs)?.span, 600);
	assert.equal(keepSpec({ ...queue, span: { input: 'range' } }, inputs)?.span, 1800);
	assert.deepEqual(keepSpec(received, inputs), { source: 'counters', x: 't', fields: ['rx_bytes'], splitBy: 'ifname', span: 300 });
	assert.equal(keepSpec({ ...received, keep: undefined }, inputs), undefined);
});

test('the checker: bad windows and rates refused, naming the place; what a newer client may know left out', () => {
	refused('kept.json', change(d => delete d.sources.counters.poll), /blocks\[0\]\.keep: source counters has no poll/);
	refused('kept.json', change(d => delete d.sources.wan.poll), /blocks\[2\]\.trend\.keep: source wan has no poll/);
	refused('kept.json', change(d => d.contribute[0].blocks[0].span = 3601), /blocks\[0\]\.span: a window kept in the client is at most 3600 s/);
	refused('kept.json', change(d => {
		d.inputs = { range: { label: 'Range', choices: [['600', '10 min'], ['7200', '2 hours']], default: '600' } };
		d.contribute[0].blocks[0].span = { input: 'range' };
	}), /blocks\[0\]\.span: a window kept in the client is at most 3600 s/);
	refused('kept.json', change(d => d.contribute[0].blocks[0].keep = 'yes'), /blocks\[0\]\.keep: not true or false/);
	refused('kept.json', change(d => d.contribute[0].blocks[0].series[0].rate = 1), /blocks\[0\]\.series\[0\]\.rate: not true or false/);
	refused('kept.json', change(d => delete d.contribute[0].blocks[0].series[0].rate), /blocks\[0\]\.series\[0\]\.scale: only a rate is scaled/);
	refused('kept.json', change(d => d.contribute[0].blocks[0].series[0].rate = false), /blocks\[0\]\.series\[0\]\.scale: only a rate is scaled/);
	for (const scale of [0, -8, 2e6, '8']) refused('kept.json', change(d => d.contribute[0].blocks[0].series[0].scale = scale), /blocks\[0\]\.series\[0\]\.scale: not a number over 0/);
	refused('kept.json', change(d => d.contribute[0].blocks[2].trend.field = 'tx_bytes'), /blocks\[2\]\.trend\.rate: a tile's rate is of its value's field \(rx_bytes\)/);
	refused('kept.json', change(d => delete d.contribute[0].blocks[2].trend.rate), /blocks\[2\]\.trend\.scale: only a rate is scaled/);
	// a tile showing a rate shows the number: no map of its text
	refused('kept.json', change(d => d.contribute[0].blocks[2].value.map = { 1: 'On' }), /blocks\[2\]\.value\.map: a tile whose trend is a rate/);
	// false: as left out
	assert.equal((allBlocks(menuPage('kept.json', change(d => d.contribute[0].blocks[1].keep = false)).blocks)[1] as Chart).keep, undefined);
	// a rate without a window: a source's own history of counters
	assert.equal((allBlocks(menuPage('kept.json', change(d => delete d.contribute[0].blocks[0].keep)).blocks)[0] as Chart).series[0].rate, true);
	// a bars block's series is no rate (a key it doesn't know)
	leftOut('kept.json', change(d => d.contribute[0].blocks.push({ type: 'bars', source: 'counters', category: 'ifname', series: [{ field: 'rx_bytes', label: 'In', rate: true }] })),
		/unknown key “rate”/);
	leftOut('kept.json', change(d => d.contribute[0].blocks[0].series[0].smooth = true), /blocks\[0\]\.series\[0\].*unknown key “smooth”/);
});

test('a rate: none for the first sample, a counter that went back (a reset, a wrap) or across a gap; per line', () => {
	const { received } = blocks();
	const rows: Row[] = [
		{ t: '100', ifname: 'wan', rx_bytes: '1000' },
		{ t: '100', ifname: 'lan', rx_bytes: '50' },
		{ t: '105', ifname: 'wan', rx_bytes: '6000' },
		{ t: '105', ifname: 'lan', rx_bytes: '100' },
		// reset: back to near 0
		{ t: '110', ifname: 'wan', rx_bytes: '200' },
		{ t: '115', ifname: 'wan', rx_bytes: '700' },
		// a 32-bit wrap: back too, no point rather than a guess
		{ t: '120', ifname: 'wan', rx_bytes: '4294967000' },
		{ t: '125', ifname: 'wan', rx_bytes: '100' },
		// past the gap (15 s): no point
		{ t: '200', ifname: 'wan', rx_bytes: '1100' },
		{ t: '205', ifname: 'wan', rx_bytes: '1600' },
	];
	const s = chartSeries(received, rows, 15);
	assert.deepEqual(s.map(l => [l.label, l.points]), [
		// bytes per second, times 8
		['In (wan)', [[105, 8000], [115, 800], [120, (4294967000 - 700) / 5 * 8], [205, 800]]],
		['In (lan)', [[105, 80]]],
	]);
	// a line with only its first sample: none
	assert.deepEqual(chartSeries(received, rows.slice(0, 2), 15), []);
	// without a gap (a source's own history): across any time
	assert.deepEqual(chartSeries(received, rows.slice(8).concat({ t: '1000', ifname: 'wan', rx_bytes: '2600' })).map(l => l.points), [[[205, 800], [1000, 1000 / 795 * 8]]]);
	// rows of one time: no rate between them
	assert.deepEqual(chartSeries(received, [{ t: '1', ifname: 'a', rx_bytes: '1' }, { t: '1', ifname: 'a', rx_bytes: '5' }], 15), []);
});

test('the window: stamped when the answer came or by its own x, a line\'s old rows left out, trimmed to its span', () => {
	const w = new PollWindow({ source: 's', x: 't', splitBy: 'ifname', fields: ['rx'], where: { up: ['1'] }, span: 60 });
	// only the fields the chart reads (and where's), stamped with when it came
	assert.equal(w.add([{ ifname: 'wan', rx: '10', up: '1', junk: 'x' }, { ifname: 'lan', rx: '1', up: '0' }], 1000.5), true);
	assert.deepEqual(w.rows, [{ t: '1000.5', ifname: 'wan', rx: '10', up: '1' }]);
	// a row's own x is its time; one no newer than its line's last adds nothing
	assert.equal(w.add([{ t: '990', ifname: 'wan', rx: '5', up: '1' }], 1003), false);
	w.add([{ t: '1004', ifname: 'wan', rx: '20', up: '1' }, { t: '1001', ifname: 'eth1', rx: '7', up: '1' }], 1005);
	assert.deepEqual(w.rows.map(r => [r.t, r.ifname]), [['1000.5', 'wan'], ['1001', 'eth1'], ['1004', 'wan']]);
	// a plugin's history given on every poll: only what's new
	w.add([{ t: '1001', ifname: 'eth1', rx: '7', up: '1' }, { t: '1006', ifname: 'eth1', rx: '9', up: '1' }], 1007);
	assert.deepEqual(w.rows.map(r => r.t), ['1000.5', '1001', '1004', '1006']);
	// the span before the newest
	w.add([{ ifname: 'wan', rx: '30', up: '1' }], 1062);
	assert.deepEqual(w.rows.map(r => r.t), ['1004', '1006', '1062']);
	// the clock went back past the span: starts over
	w.add([{ t: '500', ifname: 'wan', rx: '1', up: '1' }], 1065);
	assert.deepEqual(w.rows.map(r => r.t), ['500']);
	// another call (an input changed): starts over
	w.add([{ ifname: 'wan', rx: '2', up: '1' }], 1070, 'a');
	w.add([{ ifname: 'wan', rx: '3', up: '1' }], 1073, 'b');
	assert.deepEqual(w.rows.map(r => r.rx), ['3']);
});

test('the window: at most KEEP_PER_POLL rows a poll of a line, KEEP_POLL_ROWS of all (the newest), KEEP_ROWS in all', () => {
	const w = new PollWindow({ source: 's', x: 't', splitBy: 'k', fields: ['v'], span: 3600 });
	w.add(Array.from({ length: KEEP_POLL_ROWS + 10 }, (_, n) => ({ k: String(n), v: '1' })), 1);
	assert.equal(w.rows.length, KEEP_POLL_ROWS);
	assert.equal(w.rows[0].k, '10');
	const polls = Math.ceil(KEEP_ROWS / KEEP_PER_POLL) + 3;
	for (let i = 2; i <= polls; i++) w.add(Array.from({ length: KEEP_PER_POLL }, (_, n) => ({ k: String(n), v: String(i) })), i);
	assert.equal(w.rows.length, KEEP_ROWS);
	assert.equal(w.rows.at(-1)!.t, String(polls));
});

test('the window: the newest rows of each line kept, not the first of the reply', () => {
	// a history newest first, a row more each poll: the newest stays the newest
	const w = new PollWindow({ source: 's', x: 't', fields: ['v'], span: 3600 });
	const history = (to: number) => Array.from({ length: 100 }, (_, n) => ({ t: String(to - n), v: '1' }));
	w.add(history(99), 1000);
	assert.equal(w.rows.length, KEEP_PER_POLL);
	assert.equal(w.rows.at(-1)!.t, '99');
	w.add(history(100), 1005);
	assert.equal(w.rows.at(-1)!.t, '100');
	assert.equal(w.rows.length, KEEP_PER_POLL + 1);
	// lines a, b, c of 40 rows each, grouped: every line survives
	const g = new PollWindow({ source: 's', x: 't', splitBy: 'k', fields: ['v'], span: 3600 });
	g.add(['a', 'b', 'c'].flatMap(k => Array.from({ length: 40 }, (_, n) => ({ k, t: String(n + 1), v: '1' }))), 1000);
	assert.deepEqual([...new Set(g.rows.map(r => r.k))], ['a', 'b', 'c']);
	assert.equal(g.rows.length, 120);
	// a line has at most KEEP_PER_POLL of its newest
	const one = new PollWindow({ source: 's', x: 't', splitBy: 'k', fields: ['v'], span: 3600 });
	one.add([...Array.from({ length: 100 }, (_, n) => ({ k: 'a', t: String(n + 1), v: '1' })), { k: 'b', t: '1', v: '1' }], 1000);
	assert.equal(one.rows.filter(r => r.k === 'a').length, KEEP_PER_POLL);
	assert.equal(one.rows.filter(r => r.k === 'a')[0].t, '37');
	assert.equal(one.rows.filter(r => r.k === 'b').length, 1);
});

test('the window: its gap is three polls, or of the rows\' own spacing where that is slower', () => {
	const w = new PollWindow({ source: 's', x: 't', fields: ['v'], span: 3600 });
	const block = { type: 'chart', title: 'C', source: 's', x: 't', series: [{ field: 'v', label: 'V' }], format: 'number' } as Chart;
	// a plugin sampling every 30 s, polled every 5 s: the same row again adds nothing
	for (let poll = 0; poll < 13; poll++) w.add([{ t: String(1000 + Math.floor(poll / 6) * 30), v: String(poll) }], 2000 + poll * 5, '', 5);
	assert.deepEqual(w.rows.map(r => r.t), ['1000', '1030', '1060']);
	assert.equal(w.gap(5), 90);
	assert.deepEqual(chartSeries(block, w.rows, w.gap(5)).map(s => s.points.length), [3]);
	// rows stamped as they come (no x of their own): three polls
	const stamped = new PollWindow({ source: 's', x: 't', fields: ['v'], span: 3600 });
	stamped.add([{ v: '1' }], 100, '', 5);
	stamped.add([{ v: '2' }], 105, '', 5);
	assert.equal(stamped.gap(5), 15);
	// a faster history than the poll: the poll's
	const fast = new PollWindow({ source: 's', x: 't', fields: ['v'], span: 3600 });
	fast.add([{ t: '1' }, { t: '2' }, { t: '3' }].map(r => ({ ...r, v: '1' })), 10, '', 5);
	assert.equal(fast.gap(5), 15);
});

test('the window: a sample stamped when it came, within half a poll of its line\'s last, is skipped (no spike)', () => {
	const { received } = blocks();
	const w = new PollWindow(keepSpec(received, new Map())!);
	assert.equal(w.add([{ ifname: 'wan', rx_bytes: '0' }], 100, '', 5), true);
	// a refresh right after the poll: 0.05 s later, a kilobyte more
	assert.equal(w.add([{ ifname: 'wan', rx_bytes: '1000' }], 100.05, '', 5), false);
	assert.equal(w.rows.length, 1);
	assert.deepEqual(chartSeries(received, w.rows, 15), []);
	// another line's isn't a line's last
	assert.equal(w.add([{ ifname: 'lan', rx_bytes: '1' }], 100.05, '', 5), true);
	// the next poll
	assert.equal(w.add([{ ifname: 'wan', rx_bytes: '5000' }], 105, '', 5), true);
	assert.deepEqual(chartSeries(received, w.rows, 15).find(s => s.label === 'In (wan)')!.points, [[105, 8000]]);
	// a row's own x isn't held to it
	assert.equal(w.add([{ t: '105.01', ifname: 'wan', rx_bytes: '5001' }], 105.02, '', 5), true);
});

test('the window: rows older than the span aren\'t added again (a trimmed line\'s stale rows sent every poll)', () => {
	const w = new PollWindow({ source: 's', x: 't', splitBy: 'k', fields: ['v'], span: 60 });
	assert.equal(w.add([{ k: 'a', t: '1000', v: '1' }, { k: 'b', t: '1000', v: '1' }], 1000), true);
	assert.equal(w.add([{ k: 'b', t: '1100', v: '1' }], 1100), true);
	assert.deepEqual(w.rows.map(r => r.k), ['b']);
	const stale = [{ k: 'a', t: '1000', v: '1' }, { k: 'b', t: '1100', v: '1' }];
	assert.equal(w.add(stale, 1105), false);
	assert.equal(w.add(stale, 1110), false);
	assert.deepEqual(w.rows.map(r => r.k), ['b']);
});

test('the window: the rows handed out before aren\'t changed by the next poll', () => {
	const w = new PollWindow({ source: 's', x: 't', fields: ['v'], span: 3600 });
	w.add([{ v: '1' }], 100);
	const before = w.rows;
	w.add([{ v: '2' }], 200);
	assert.equal(before.length, 1);
	assert.equal(w.rows.length, 2);
	assert.notEqual(w.rows, before);
	// nothing new: the same list
	const now = w.rows;
	assert.equal(w.add([], 300), false);
	assert.equal(w.rows, now);
});

function pageData(replies: { counters?: () => object; wan?: () => object; queue?: () => object | undefined }) {
	const p = menuPage('kept.json', TEXT);
	const r = endpoint(c => {
		if (c.object !== 'kept-sewr') return undefined;
		if (c.method === 'get_counters') return { result: [0, replies.counters?.() ?? { interfaces: [] }] };
		if (c.method === 'get_wan') return { result: [0, replies.wan?.() ?? {}] };
		if (c.method === 'get_queue') {
			const q = replies.queue?.();
			return q === undefined ? { result: [5] } : { result: [0, q] };
		}
		return undefined;
	});
	let now = 1000;
	const d = new PluginPageData(r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])), undefined, { now: () => now });
	return { d, p, at: (t: number) => (now = t) };
}

test('the page: each poll added to its window; rates per interface; a gap breaks the line', async () => {
	let rx = { wan: 0, lan: 0 };
	const { d, at } = pageData({ counters: () => ({ interfaces: Object.entries(rx).map(([ifname, b]) => ({ ifname, rx_bytes: b })) }), wan: () => ({ rx_bytes: rx.wan }), queue: () => ({ length: 3 }) });
	const { received } = blocks();
	const b = allBlocks(d.page.blocks) as [Chart, Chart, Tile];
	await d.load();
	// the first sample: nothing yet, said so
	const c0 = pluginChart(b[0], d.rows('counters')!, {}, 1000, d.kept(b[0]));
	assert.deepEqual(c0.series, []);
	assert.equal(c0.empty, NOTHING_KEPT_YET());
	assert.equal(pluginChart(received, [], {}, 1000).empty, NOTHING_TO_CHART());
	assert.equal(pluginTile(b[2], d.rows('wan')!, d.rows('wan')!, {}, 1000, d.kept(b[2])).value, '–');
	// polls: the gap is three of the source's polls
	assert.equal(d.kept(b[0])!.gap, 15);
	assert.equal(d.kept(b[1])!.gap, 9);
	assert.equal(d.kept({ ...b[0] }), undefined);
	for (const t of [1005, 1010]) {
		at(t);
		rx = { wan: rx.wan + 5000, lan: rx.lan + 500 };
		await d.load(['counters', 'wan', 'queue']);
	}
	const c = pluginChart(b[0], d.rows('counters')!, {}, 1010, d.kept(b[0]));
	assert.deepEqual(c.series.map(s => [s.label, s.points]), [['In (wan)', [[1005, 8000], [1010, 8000]]], ['In (lan)', [[1005, 800], [1010, 800]]]]);
	assert.equal(c.gap, 15);
	assert.equal(c.span, 300);
	// a value kept as it is, over the default span
	const q = pluginChart(b[1], d.rows('queue')!, {}, 1010, d.kept(b[1]));
	assert.deepEqual(q.series[0].points, [[1000, 3], [1005, 3], [1010, 3]]);
	assert.equal(q.span, 600);
	// the tile: the rate now, in its format
	assert.equal(pluginTile(b[2], d.rows('wan')!, d.rows('wan')!, {}, 1010, d.kept(b[2])).value, '8.00 kbit/s');
	// hidden a minute (no polls): no rate across it; the next one is
	at(1070);
	rx = { wan: rx.wan + 99999, lan: rx.lan };
	await d.load(['counters', 'wan']);
	assert.equal(pluginTile(b[2], d.rows('wan')!, d.rows('wan')!, {}, 1070, d.kept(b[2])).value, '–');
	at(1075);
	rx = { wan: rx.wan + 1000, lan: rx.lan };
	await d.load(['counters', 'wan']);
	const after = pluginChart(b[0], d.rows('counters')!, {}, 1075, d.kept(b[0]));
	assert.deepEqual(after.series[0].points, [[1005, 8000], [1010, 8000], [1075, 1600]]);
	// a counter reset: no point, and the tile says none
	at(1080);
	rx = { wan: 10, lan: rx.lan };
	await d.load(['counters', 'wan']);
	assert.deepEqual(pluginChart(b[0], d.rows('counters')!, {}, 1080, d.kept(b[0])).series[0].points.at(-1), [1075, 1600]);
	assert.equal(pluginTile(b[2], d.rows('wan')!, d.rows('wan')!, {}, 1080, d.kept(b[2])).value, '–');
	d.stop();
});

test('the page: a failed poll adds nothing; leaving the page drops the window', async () => {
	let fail = false, n = 0;
	const { d, at } = pageData({ queue: () => (fail ? undefined : { length: ++n }) });
	const b = allBlocks(d.page.blocks)[1];
	await d.load(['queue']);
	at(1003);
	await d.load(['queue']);
	assert.equal(d.kept(b)!.rows.length, 2);
	fail = true;
	at(1006);
	await d.load(['queue']);
	assert.ok(d.state.data.queue.error);
	assert.equal(d.kept(b)!.rows.length, 2);
	d.stop();
	// a new visit: a new page's data, a new window
	const again = pageData({ queue: () => ({ length: 1 }) });
	assert.equal(again.d.kept(allBlocks(again.d.page.blocks)[1])!.rows.length, 0);
});

test('a card: its tile\'s window filled by the Overview\'s polls of its source', async () => {
	let rx = 0;
	const e = endpoint(c => {
		if (c.object === 'session' && c.method === 'access') return { result: [0, { access: true }] };
		if (c.object === 'sewr-ext' && c.method === 'guards') return { result: [0, { answers: c.params.guards.map(() => true) }] };
		if (c.object === 'kept-sewr' && c.method === 'get_wan') return { result: [0, { rx_bytes: rx }] };
		return undefined;
	});
	const startup = new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true]));
	const list = await loadExtList(e.ubus, { files: [{ name: 'kept.json', key: '1', text: TEXT }], version: 'dev' }, startup, { reserved: [], newer: 'newer' });
	let now = 2000;
	const s = new StatusCards(e.ubus, { now: () => now });
	s.start();
	try {
		await s.take(list, 'newer');
		await flush();
		const tileOf = () => {
			const [card] = s.view('after');
			const v = card.blocks[0];
			return { v, tile: pluginTile(v.block as Tile, v.state!.rows!, v.trend!.rows!, card.inputs, now, v.kept) };
		};
		assert.equal(tileOf().v.kept!.rows.length, 1);
		// (polled at the Overview's 5 s at least)
		assert.equal(tileOf().v.kept!.gap, 15);
		assert.equal(tileOf().tile.value, '–');
		now = 2005;
		rx = 10000;
		await s.reload();
		await flush();
		const { v, tile } = tileOf();
		assert.equal(v.kept!.rows.length, 2);
		assert.equal(tile.value, '16.0 kbit/s');
		assert.deepEqual(tile.chart?.series[0].points, [[2005, 16000]]);
		// the same counter again: a new sample, drawn again though the rows are the same
		now = 2010;
		const before = s.view('after')[0].blocks[0].kept!.rows;
		await s.reload();
		await flush();
		assert.equal(tileOf().v.kept!.rows.length, 3);
		assert.equal(tileOf().tile.value, '0 bit/s');
		assert.notEqual(s.view('after')[0].blocks[0].kept!.rows, before);
	} finally {
		s.stop();
	}
});

test('a card: its window starts over when its source\'s call changed, though the block is the same', async () => {
	const withInput = (which: string) => JSON.stringify(change(d => {
		d.inputs = { which: { label: 'Which', choices: [['a', 'A'], ['b', 'B']], default: which } };
		d.sources.wan.params = { iface: { input: 'which' } };
	}));
	let rx = 0;
	const e = endpoint(c => {
		if (c.object === 'session' && c.method === 'access') return { result: [0, { access: true }] };
		if (c.object === 'sewr-ext' && c.method === 'guards') return { result: [0, { answers: c.params.guards.map(() => true) }] };
		if (c.object === 'kept-sewr' && c.method === 'get_wan') return { result: [0, { rx_bytes: rx }] };
		return undefined;
	});
	const startup = new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true]));
	const list = (which: string) => loadExtList(e.ubus, { files: [{ name: 'kept.json', key: which, text: withInput(which) }], version: 'dev' }, startup, { reserved: [], newer: 'newer' });
	let now = 2000;
	const s = new StatusCards(e.ubus, { now: () => now });
	s.start();
	try {
		await s.take(await list('a'), 'newer');
		await flush();
		now = 2005;
		await s.reload();
		await flush();
		assert.equal(s.view('after')[0].blocks[0].kept!.rows.length, 2);
		// the input's default is now b: the same block, another call
		now = 2010;
		await s.take(await list('b'), 'newer');
		await flush();
		assert.deepEqual(s.view('after')[0].blocks[0].kept!.rows.map(r => r.t), ['2010']);
	} finally {
		s.stop();
	}
});

test('a kept chart is drawn to the clock its rows are stamped by: the client\'s for those it stamps, the wall clock for rows with their own x; an explicit end wins', () => {
	const { received } = blocks();
	const spec = { source: 's', x: 't', fields: ['rx'], span: 60 };
	const stamped = new PollWindow(spec), own = new PollWindow(spec);
	const wall = Date.now() / 1000;
	stamped.add([{ rx: '1' }], monotonicNow());
	own.add([{ t: String(wall), rx: '1' }], monotonicNow());
	assert.equal(stamped.ownX, false);
	assert.equal(own.ownX, true);
	const of = (w: PollWindow) => ({ rows: w.rows, gap: 15, own: w.ownX });
	assert.ok(Math.abs(pluginChart(received, [], {}, undefined, of(stamped)).end - monotonicNow()) < 5);
	assert.ok(Math.abs(pluginChart(received, [], {}, undefined, of(own)).end - Date.now() / 1000) < 5);
	// (the two clocks are apart: the performance clock's origin isn't the wall clock's second)
	assert.equal(pluginChart(received, [], {}, 1234, of(own)).end, 1234);
	own.clear();
	assert.equal(own.ownX, false);
});
