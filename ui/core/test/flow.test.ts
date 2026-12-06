// Flows: each column's top labels kept, the rest as Other; colours by the
// first column; bands stacked where they leave and arrive; the tree the
// terminal lists; a flow block's views.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FLOW_GAP, FLOW_OTHER, flowLayout, foldFlows } from '../src/flow.ts';
import { checkDefinition } from '../src/ext.ts';
import { pluginFlow } from '../src/views/plugin-page.ts';

const rows = [
	{ path: ['laptop', 'https', 'a.example'], value: 60 },
	{ path: ['phone', 'https', 'a.example'], value: 20 },
	{ path: ['phone', 'dns', 'resolver'], value: 10 },
	{ path: ['tv', 'https', 'b.example'], value: 10 },
];

test('flows: each column past its top as Other, rows of none left out, the same path once', () => {
	const f = foldFlows([...rows, { path: ['x', 'y', 'z'], value: 0 }], 2);
	assert.deepEqual(f, [
		{ path: ['laptop', 'https', 'a.example'], value: 60 },
		{ path: ['phone', 'https', 'a.example'], value: 20 },
		{ path: ['phone', 'dns', 'resolver'], value: 10 },
		{ path: [FLOW_OTHER(), 'https', FLOW_OTHER()], value: 10 },
	]);
});

test('flows laid out: nodes by value with gaps, colours by the first column, bands stacked, the tree', () => {
	const l = flowLayout(rows);
	assert.equal(l.columns, 3);
	assert.equal(l.total, 100);
	const node = (c: number, label: string) => l.nodes.find(n => n.column === c && n.label === label)!;
	assert.deepEqual(l.nodes.filter(n => n.column === 0).map(n => [n.label, n.slot]), [['laptop', 1], ['phone', 2], ['tv', 3]]);
	// a node further on takes the colour of what flows through it most
	assert.equal(node(1, 'https').slot, 1);
	assert.equal(node(1, 'dns').slot, 2);
	const scale = (1 - FLOW_GAP * 2) / 100;
	assert.ok(Math.abs(node(0, 'phone').y0 - (60 * scale + FLOW_GAP)) < 1e-9);
	// https's bands arrive in the first column's order: laptop's, phone's, tv's
	const into = l.links.filter(k => k.column === 0 && k.to === 'https').sort((a, b) => a.ty0 - b.ty0).map(k => k.from);
	assert.deepEqual(into, ['laptop', 'phone', 'tv']);
	// from https on, a band for each host: phone's to a.example after laptop's
	const toA = l.links.filter(k => k.column === 1 && k.to === 'a.example').sort((a, b) => a.ty0 - b.ty0).map(k => [k.slot, k.value]);
	assert.deepEqual(toA, [[1, 60], [2, 20]]);
	assert.deepEqual(l.tree.map(b => [b.label, b.value, b.children.map(c => c.label)]), [['laptop', 60, ['https']], ['phone', 30, ['https', 'dns']], ['tv', 10, ['https']]]);
	assert.equal(l.tree[1].children[1].slot, 2);
	assert.deepEqual(flowLayout([]), { columns: 0, total: 0, nodes: [], links: [], tree: [], flows: [] });
});

const def = (flow: object) => ({
	sewr: 2, id: 'demo', sources: { s: { object: 'demo-sewr', method: 'status', parse: { as: 'json', path: ['rows', '*'] } } },
	contribute: [{ slot: 'menu', title: 'Demo', blocks: [{ type: 'flow', source: 's', value: 'bytes', format: 'bytes', ...flow }] }],
});
const views = [
	{ label: 'By host', columns: [{ field: 'host', label: 'Host' }, { field: 'app', label: 'App' }] },
	{ label: 'By app', columns: [{ field: 'app', label: 'App' }, { field: 'host', label: 'Host' }] },
];

test('a flow block: its views and columns, the view chosen; a value that isn\'t a number left out', () => {
	const r = checkDefinition('demo.json', def({ views, top: 3 }));
	assert.ok(r.ok);
	const page = r.def.contributions[0].value as { blocks: unknown[] };
	const b = page.blocks[0] as Parameters<typeof pluginFlow>[0];
	assert.equal(b.top, 3);
	const data = [{ host: 'a', app: 'web', bytes: '30' }, { host: 'b', app: 'web', bytes: '10' }, { host: 'b', app: 'mail', bytes: 'x' }];
	const f = pluginFlow(b, data, 1);
	assert.deepEqual(f.headers, ['App', 'Host']);
	assert.deepEqual(f.flows.map(x => x.path), [['web', 'a'], ['web', 'b']]);
	assert.equal(f.format(2048), '2.00 KiB');
	assert.ok(!checkDefinition('demo.json', def({ views: [{ label: 'One', columns: [{ field: 'host', label: 'Host' }] }] })).ok, 'a view of one column');
	assert.ok(!checkDefinition('demo.json', def({ views, top: 8 })).ok, 'top past 7');
});
