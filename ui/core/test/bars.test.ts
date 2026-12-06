// Bars by category (docs/extensions.md, step 7 item 4): the fixture package
// (fixtures/bars.json) through the checker, what's refused or left out
// (an older client's case too: a block it doesn't know), and the layout
// both clients draw: rows of one category summed, the top kept by value
// and the rest as Other, as the source has them or by value, stacked or
// side by side, values as text; and a card's.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { barsLayout } from '../src/bars.ts';
import { FLOW_OTHER } from '../src/flow.ts';
import { checkDefinition } from '../src/ext.ts';
import { NOT_PLAIN } from '../src/format-value.ts';
import { allBlocks, type Block, type Row } from '../src/plugin-page.ts';
import { pluginBars } from '../src/views/plugin-page.ts';
import type { StatusCard } from '../src/status-slot.ts';
import { leftOut, menuPage, refused } from './ext-helpers.ts';

const TEXT = readFileSync(new URL('./fixtures/bars.json', import.meta.url), 'utf8');
type Bars = Extract<Block, { type: 'bars' }>;
const blocks = () => allBlocks(menuPage('bars.json', TEXT).blocks) as Bars[];
// the fixture with its first block changed
const withBlock = (f: (b: Record<string, unknown>) => void, n = 0) => {
	const d = JSON.parse(TEXT);
	f(d.contribute[0].blocks[n]);
	return d;
};

const MOUNTS: Row[] = [
	{ mount: '/overlay', used: '42.5' },
	{ mount: '/tmp', used: '3' },
	{ mount: '/mnt/usb', used: '88' },
	{ mount: '/rom', used: 'n/a' },
];
const TRAFFIC: Row[] = [
	{ host: 'laptop', rx: '5000', tx: '1000' },
	{ host: 'phone', rx: '2000', tx: '500' },
	{ host: 'tv', rx: '9000', tx: '100' },
	{ host: 'laptop', rx: '1000', tx: '0' },
	{ host: 'printer', rx: '10', tx: '20' },
	{ host: '', rx: '300', tx: '' },
	{ host: 'evil\u001b[2J', rx: '1', tx: '1' },
];

test('the fixture: bars as checked, with their defaults', () => {
	const [storage, channels, traffic, both] = blocks();
	assert.deepEqual(storage, {
		type: 'bars', title: 'Storage', source: 'mounts', category: 'mount', series: [{ field: 'used', label: 'Used' }], format: 'percent', top: 10,
	});
	assert.equal(channels.order, 'source');
	assert.equal(channels.top, 24);
	assert.equal(channels.format, 'number');
	assert.equal(traffic.shape, 'parts');
	assert.deepEqual({ ...traffic.labels }, { '': 'Unknown' });
	assert.equal(both.shape, undefined);
	const r = checkDefinition('bars.json', JSON.parse(TEXT));
	assert.ok(r.ok);
	const card = r.def.contributions.find(c => c.slot === 'status.card')!;
	assert.equal(card.left, undefined);
	assert.equal((card.value as StatusCard).blocks[0].type, 'bars');
});

test('the checker: bad bars refused, naming the place; what a newer client may know left out', () => {
	refused('bars.json', withBlock(b => delete b.category), /blocks\[0\]: “category” is missing/);
	refused('bars.json', withBlock(b => delete b.series), /blocks\[0\]: “series” is missing/);
	refused('bars.json', withBlock(b => b.series = []), /blocks\[0\]\.series/);
	refused('bars.json', withBlock(b => b.category = 'a b'), /blocks\[0\]\.category/);
	refused('bars.json', withBlock(b => b.source = 'nope'), /blocks\[0\]/);
	refused('bars.json', withBlock(b => b.top = 0), /blocks\[0\]\.top/);
	refused('bars.json', withBlock(b => b.top = 25), /blocks\[0\]\.top/);
	refused('bars.json', withBlock(b => b.series = [{ field: 'used', label: 'A' }, { field: 'used', label: 'B' }]), /blocks\[0\]\.series: a field twice/);
	refused('bars.json', withBlock(b => b.series = [{ field: 'mount', label: 'A' }]), /blocks\[0\]\.series: the category's field mount is no series/);
	refused('bars.json', withBlock(b => b.series = Array.from({ length: 7 }, (_, i) => ({ field: `f${i}`, label: 'x' }))), /blocks\[0\]\.series/);
	for (const f of ['text', 'time', 'state', 'signal', 'url']) refused('bars.json', withBlock(b => b.format = f), /blocks\[0\]\.format: bars are of an amount/);
	refused('bars.json', withBlock(b => b.labels = { a: 1 }), /blocks\[0\]\.labels/);
	// what this client doesn't know: a key, a shape, an order, a format
	leftOut('bars.json', withBlock(b => b.stack = true), /blocks\[0\].*unknown key “stack”/);
	leftOut('bars.json', withBlock(b => b.shape = 'pair'), /blocks\[0\]\.shape/);
	leftOut('bars.json', withBlock(b => b.order = 'name'), /blocks\[0\]\.order/);
	leftOut('bars.json', withBlock(b => b.format = 'kelvin'), /blocks\[0\]\.format/);
	// a chart's keys are no bars' (an x over time is a chart)
	leftOut('bars.json', withBlock(b => b.x = 'ts'), /unknown key “x”/);
});

test('an older client: a block type it doesn\'t know leaves the contribution out, never misdraws', () => {
	const d = JSON.parse(TEXT);
	d.contribute[0].blocks[0].type = 'bars2';
	leftOut('bars.json', d, /blocks\[0\]\.type/);
	// the existing chart unchanged: x is still a field over time
	const c = JSON.parse(TEXT);
	c.sources.history = { object: 'bars-sewr', method: 'get_history', parse: { as: 'json', path: ['h'] } };
	c.contribute[0].blocks.push({ type: 'chart', source: 'history', x: 'ts', series: [{ field: 'v', label: 'V' }] });
	const chart = allBlocks(menuPage('bars.json', c).blocks).find(b => b.type === 'chart');
	assert.equal(chart?.type === 'chart' && chart.x, 'ts');
});

test('a percent: bars of 100, by value, a value that isn\'t a number left out', () => {
	const [storage] = blocks();
	const l = pluginBars(storage, MOUNTS);
	assert.equal(l.most, 100);
	assert.deepEqual(l.bars.map(b => [b.label, b.text]), [['/mnt/usb', '88%'], ['/overlay', '43%'], ['/tmp', '3%']]);
	assert.equal(l.bars[0].said, '/mnt/usb: 88%');
	assert.equal(l.stacked, false);
	// over 100: the longest is the whole
	assert.equal(pluginBars(storage, [{ mount: '/', used: '150' }]).most, 150);
	// none: nothing to draw
	assert.deepEqual(pluginBars(storage, []).bars, []);
	assert.deepEqual(pluginBars(storage, [{ mount: '/', used: '-1' }]).bars, []);
});

test('as the source has them: the order kept, a 0 a bar of nothing', () => {
	const [, channels] = blocks();
	const l = pluginBars(channels, [{ channel: '1', networks: '4' }, { channel: '6', networks: '0' }, { channel: '11', networks: '7' }]);
	assert.deepEqual(l.bars.map(b => [b.label, b.values[0], b.text]), [['1', 4, '4'], ['6', 0, '0'], ['11', 7, '7']]);
	assert.equal(l.most, 7);
});

test('stacked parts: a category\'s rows summed, the top kept, the rest as Other last, labels and plain text', () => {
	const [, , traffic] = blocks();
	const l = pluginBars(traffic, TRAFFIC);
	assert.ok(l.stacked);
	assert.deepEqual(l.series, [{ label: 'Down', slot: 1 }, { label: 'Up', slot: 2 }]);
	assert.deepEqual(l.bars.map(b => [b.label, b.values]), [
		['tv', [9000, 100]], ['laptop', [6000, 1000]], ['phone', [2000, 500]],
		// printer, Unknown (no host: its label) and one that isn't plain text
		[FLOW_OTHER(), [311, 21]],
	]);
	assert.equal(l.more, 0);
	assert.equal(l.most, 9100);
	assert.equal(l.bars[1].text, 'Down 5.86 KiB · Up 1000 B');
	assert.equal(l.bars[1].said, 'laptop: Down 5.86 KiB, Up 1000 B, 6.84 KiB in all');
	const all = pluginBars({ ...traffic, top: 24 }, TRAFFIC);
	assert.deepEqual(all.bars.map(b => b.label).slice(-3), ['Unknown', 'printer', NOT_PLAIN()]);
});

test('side by side: the longest single value is the whole; a value missing is none', () => {
	const [, , , both] = blocks();
	const l = pluginBars(both, TRAFFIC);
	assert.equal(l.stacked, false);
	assert.equal(l.most, 9000);
	const all = pluginBars({ ...both, top: 24 }, TRAFFIC);
	const unknown = all.bars.find(b => b.label === 'Unknown')!;
	assert.deepEqual(unknown.values, [300, undefined]);
	assert.equal(unknown.text, 'Down 300 B');
	// without labels: an empty host drawn as –
	assert.ok(pluginBars({ ...both, labels: undefined, top: 24 }, TRAFFIC).bars.some(b => b.label === '–'));
});

test('the layout: a category called Other folds into Other; one series by its value alone', () => {
	const l = barsLayout([{ key: 'a', label: 'a', values: [5] }, { key: 'Other', label: 'Other', values: [1] }, { key: 'b', label: 'b', values: [3] }], ['N'], { top: 1, summed: true, format: String });
	assert.deepEqual(l.bars.map(b => [b.label, b.values[0], b.text]), [['a', 5, '5'], [FLOW_OTHER(), 4, '4']]);
	// a parts shape of one series isn't stacked
	assert.equal(barsLayout([{ key: 'a', label: 'a', values: [1] }], ['N'], { shape: 'parts', summed: true, format: String }).stacked, false);
});

const row = (key: string, label: string, ...values: (number | undefined)[]) => ({ key, label, values });

test('a format not summed (percent, ms): a repeated category takes its last row; what is past top is left out, said as a count, never an Other of summed percents', () => {
	const [storage] = blocks();
	// six mounts at 80 %, top 4: four bars of the whole scale, 2 more, no Other
	const six = pluginBars({ ...storage, top: 4 }, ['a', 'b', 'c', 'd', 'e', 'f'].map(mount => ({ mount, used: '80' })));
	assert.deepEqual(six.bars.map(b => b.label), ['a', 'b', 'c', 'd']);
	assert.equal(six.more, 2);
	assert.equal(six.most, 100);
	assert.ok(six.bars.every(b => b.text === '80%'));
	// the same category twice: the last row's value
	const twice = pluginBars(storage, [{ mount: '/', used: '60' }, { mount: '/', used: '70' }]);
	assert.deepEqual(twice.bars.map(b => [b.label, b.values[0], b.text]), [['/', 70, '70%']]);
	assert.equal(twice.more, 0);
	// a row without the value leaves the earlier one; a category called Other is a category
	assert.deepEqual(barsLayout([row('o', 'Other', 5), row('o', 'Other', undefined)], ['N'], { summed: false, format: String }).bars.map(b => [b.label, b.values[0]]), [['Other', 5]]);
	// ms the same
	const ms = pluginBars({ ...storage, format: 'ms', top: 1 }, [{ mount: 'a', used: '5' }, { mount: 'b', used: '7' }, { mount: 'a', used: '3' }]);
	assert.deepEqual(ms.bars.map(b => [b.label, b.values[0]]), [['b', 7]]);
	assert.equal(ms.more, 1);
	// a summed format still adds up and folds into Other
	const sum = pluginBars({ ...storage, format: 'number', top: 1 }, [{ mount: 'a', used: '5' }, { mount: 'b', used: '7' }, { mount: 'a', used: '3' }, { mount: 'c', used: '1' }]);
	assert.deepEqual(sum.bars.map(b => [b.label, b.values[0]]), [['a', 8], [FLOW_OTHER(), 8]]);
	assert.equal(sum.more, 0);
});

test('a raw – is not an empty category; a total too large for a number is none', () => {
	const [storage] = blocks();
	const l = pluginBars(storage, [{ mount: '–', used: '10' }, { mount: '', used: '20' }]);
	assert.deepEqual(l.bars.map(b => [b.label, b.values[0]]), [['–', 20], ['–', 10]]);
	// 1e308 twice (summed): no value, never Infinity or NaN
	const big = pluginBars({ ...storage, format: 'number' }, [{ mount: 'a', used: '1e308' }, { mount: 'a', used: '1e308' }, { mount: 'b', used: '5' }]);
	assert.deepEqual(big.bars.map(b => [b.label, b.values[0], b.text]), [['b', 5, '5'], ['a', undefined, '–']]);
	assert.equal(big.most, 5);
	// stacked: parts that are fine, their total not: no "in all"
	const [, , traffic] = blocks();
	const st = pluginBars({ ...traffic, format: 'number', top: 24 }, [{ host: 'x', rx: '1e308', tx: '1e308' }]);
	assert.ok(Number.isFinite(st.most));
	assert.equal(st.bars[0].said, 'x: Down 1e+308, Up 1e+308');
	assert.doesNotMatch(JSON.stringify(st), /Infinity|NaN/);
});
