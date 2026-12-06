// A lookup on a flow's column (docs/extensions.md, step 8 item 7): the
// name found is the path step's label in place of the value, as the
// built-in Connections names its flows' hosts, so the top kept and Other
// are by name and two values of one name are one node; none found, the
// value. A lookup's source reloading leaves the flow's rates and its
// poll as they were. The checker's faults.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { allBlocks, type Block, pluginPageChecks, type PluginPage } from '../src/plugin-page.ts';
import { ratedSince } from '../src/rates.ts';
import { PluginPageData, pluginFlow, RATES_NEXT_POLL, RATES_NONE } from '../src/views/plugin-page.ts';
import { endpoint } from './router.ts';
import { leftOut, menuPage, refused } from './ext-helpers.ts';

type Flow = Extract<Block, { type: 'flow' }>;

const flush = async () => {
	for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};

const NAMES = { source: 'names', key: 'ip', value: 'name' };
const DEF = {
	sewr: 2, id: 'flowlook',
	sources: {
		conns: { object: 'flowlook-sewr', method: 'get_conns', parse: { as: 'json', path: ['conns'] }, poll: 5 },
		// (no poll: a lookup's source needs none)
		names: { object: 'flowlook-sewr', method: 'get_names', parse: { as: 'json', path: ['names'] }, optional: true },
	},
	contribute: [{
		slot: 'menu', title: 'Flows',
		blocks: [{
			type: 'flow', source: 'conns', value: 'bps', format: 'bytes-rate', rate: { of: 'bytes' }, rateBy: ['src', 'dst'], top: 2,
			views: [
				{ label: 'By host', columns: [{ field: 'src', label: 'From', lookup: NAMES }, { field: 'dst', label: 'To' }] },
				{ label: 'By MAC', columns: [{ field: 'mac', label: 'Device', lookup: { ...NAMES, key: 'mac', type: 'mac' } }, { field: 'dst', label: 'To' }] },
			],
		}],
	}],
};

// bytes a second each, up to the second poll (1005; twice that after it): two addresses of one name (box), each less than
// the busiest unnamed one but more than it together, one named past the
// top, one with dnsmasq's * for no name
const PER_S: [string, string, number][] = [['10.0.0.1', 'AA:00:00:00:00:01', 10], ['10.0.0.2', 'aa:00:00:00:00:02', 10], ['10.0.0.3', '', 15], ['10.0.0.4', '', 12], ['10.0.0.5', '', 1]];
const LEASES = [
	{ ip: '10.0.0.1', mac: 'aa:00:00:00:00:01', name: 'box' }, { ip: '10.0.0.2', mac: 'AA:00:00:00:00:02', name: 'box' },
	{ ip: '10.0.0.4', name: 'tv' }, { ip: '10.0.0.5', name: '*' },
];

function pageOf(clock: { s: number }, leases: { now: object[] | undefined }, bytes = true) {
	const p: PluginPage = menuPage('flowlook.json', DEF);
	const r = endpoint(c => {
		if (c.method === 'get_conns') return { result: [0, { conns: PER_S.map(([src, mac, n]) => ({ src, mac, dst: 'cdn', ...(bytes ? { bytes: n * Math.min(clock.s, 1005) + 2 * n * Math.max(0, clock.s - 1005) } : {}) })) }] };
		if (c.method === 'get_names') return leases.now ? { result: [0, { names: leases.now }] } : { result: [4] };
		return undefined;
	});
	const d = new PluginPageData(r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])), undefined, { now: () => clock.s });
	const [f] = allBlocks(p.blocks).filter((b): b is Flow => b.type === 'flow');
	return { d, f, r, flows: (view = 0) => pluginFlow(f, d.looked(f, d.rows('conns')!), view) };
}

test('a flow\'s column looked up: the name in place of the address; two addresses of one name one node; the top kept by name, as the built-in', async () => {
	const clock = { s: 1000 }, leases = { now: LEASES as object[] | undefined };
	const { d, r, flows } = pageOf(clock, leases);
	d.start();
	await flush();
	// the lookup's source loads with the page, in its request
	assert.deepEqual(r.requests.map(x => [...x].sort()), [['flowlook-sewr.get_conns', 'flowlook-sewr.get_names']]);
	assert.deepEqual([flows().flows, flows().empty], [[], RATES_NEXT_POLL()]);
	clock.s += 5;
	await d.load(['conns']);
	// box (10 + 10) and 10.0.0.3 (15) kept, tv (12) and 10.0.0.5 (1, its * no name) Other: by address, tv would have been kept and box Other
	const f = flows();
	assert.deepEqual(f.flows.map(x => [x.path, x.value]), [[['box', 'cdn'], 20], [['10.0.0.3', 'cdn'], 15], [['Other', 'cdn'], 13]]);
	assert.deepEqual(f.nodes.filter(n => n.column === 0).map(n => [n.label, n.value]), [['box', 20], ['10.0.0.3', 15], ['Other', 13]]);
	// by MAC, its case folded (the rows without one: –)
	assert.deepEqual(flows(1).flows.map(x => [x.path[0], x.value]), [['–', 28], ['box', 20]]);
	d.stop();
});

test('a flow\'s column looked up: its source reloaded keeps the rates and the poll; never loaded, the addresses', async () => {
	const clock = { s: 1000 }, leases = { now: undefined as object[] | undefined };
	const { d, f, flows } = pageOf(clock, leases);
	d.start();
	await flush();
	clock.s += 5;
	await d.load(['conns']);
	// the leases failed: the addresses, rated
	assert.deepEqual(flows().flows.map(x => [x.path[0], x.value]), [['Other', 21], ['10.0.0.3', 15], ['10.0.0.4', 12]]);
	// they load (a second on: too soon for the flow's own source to move its poll, were it loaded)
	clock.s += 1;
	leases.now = LEASES;
	const before = d.rated(f, d.rows('conns')!);
	await d.load(['names']);
	assert.equal(d.rated(f, d.rows('conns')!), before, 'the flow\'s rows and poll are the same objects');
	assert.deepEqual(flows().flows.map(x => [x.path[0], x.value]), [['box', 20], ['10.0.0.3', 15], ['Other', 13]]);
	// renamed and reloaded again: the same rates under the new name
	leases.now = LEASES.map(l => (l.name === 'box' ? { ...l, name: 'server' } : l));
	await d.load(['names']);
	assert.deepEqual(flows().flows.map(x => [x.path[0], x.value]), [['server', 20], ['10.0.0.3', 15], ['Other', 13]]);
	// the next poll rated against the poll before the reloads, over its whole interval (5 s: the rates doubled, so 4 s would give 50, 37.5, 32.5)
	clock.s += 4;
	await d.load(['conns']);
	assert.deepEqual(flows().flows.map(x => [x.path[0], x.value]), [['server', 40], ['10.0.0.3', 30], ['Other', 26]]);
	d.stop();
});

test('a flow\'s column looked up: names found, no rate since the poll before says so (not the next poll)', async () => {
	const clock = { s: 1000 }, leases = { now: LEASES as object[] | undefined };
	const { d, f, flows } = pageOf(clock, leases, false);
	d.start();
	await flush();
	assert.equal(flows().empty, RATES_NEXT_POLL());
	clock.s += 5;
	await d.load(['conns']);
	assert.ok(d.looked(f, d.rows('conns')!) !== d.rated(f, d.rows('conns')!), 'the names make a copy');
	assert.equal(ratedSince(d.looked(f, d.rows('conns')!)), true);
	assert.equal(flows().empty, RATES_NONE());
	d.stop();
});

test('the checker: a flow\'s column lookup as a table column\'s; not on its rate; an older client\'s key left out', () => {
	const withColumn = (c: object) => {
		const d = structuredClone(DEF) as any;
		d.contribute[0].blocks[0].views[0].columns[0] = { field: 'src', label: 'From', ...c };
		return d;
	};
	refused('flowlook.json', withColumn({ lookup: { ...NAMES, source: 'nope' } }), /views\[0\]\.columns\[0\]\.lookup: no source “nope”/);
	refused('flowlook.json', withColumn({ lookup: { source: 'names', key: 'ip' } }), /lookup/);
	refused('flowlook.json', withColumn({ field: 'bps', lookup: NAMES }), /columns\[0\]\.lookup: “bps” is a rate, and a lookup is of text/);
	leftOut('flowlook.json', withColumn({ lookup: { ...NAMES, fold: true } }), /fold/);
	leftOut('flowlook.json', withColumn({ lookup: { ...NAMES, type: 'ip' } }), /type/);
});
