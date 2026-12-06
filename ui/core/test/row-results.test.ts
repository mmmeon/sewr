// What a table's row button said, and what a failing or missing source
// says, when blocks share a row button or a source (docs/extensions.md,
// step 8 item 9: Processes, Connections).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { checkBuiltIns } from '../src/built-in-defs.ts';
import { pluginPageChecks } from '../src/plugin-page.ts';
import { PluginPageData, rowButtonsView, rowNotes } from '../src/views/plugin-page.ts';
import { menuPage, v2 } from './ext-helpers.ts';
import { endpoint } from './router.ts';

const allowAll = (p: Parameters<typeof pluginPageChecks>[0]) => new Map(pluginPageChecks(p).map(c => [accessKey(c), true]));
const ROWS = { rows: [{ pid: '1', kind: 'a', name: 'raw' }, { pid: '2', kind: 'b', name: 'raw' }] };
const demo = (blocks: unknown[], extra: Record<string, unknown> = {}, actions: Record<string, unknown> = {}) => menuPage('demo.json', v2({
	sewr: 1, id: 'demo', title: 'Demo',
	sources: { list: { object: 'demo', method: 'list', parse: { as: 'json', path: ['rows'] } } },
	actions: { end: { label: 'End', call: { object: 'demo-sewr', method: 'end', params: { pid: { row: 'pid' } } } }, ...actions },
	blocks, ...extra,
}));
const router = () => endpoint(c => (c.object === 'demo' && c.method === 'list' ? { result: [0, ROWS] }
	: c.object === 'demo-sewr' && c.method === 'end' ? { result: [4] } : undefined));
const table = (title: string, kind: string, extra: object = {}) => ({ type: 'table', title, source: 'list', where: { kind: [kind] }, columns: [{ label: 'PID', field: 'pid' }], rowActions: ['end'], filter: {}, ...extra });

test('a row button two tables share: the row says it where it is drawn, else under the first table only', async () => {
	const page = demo([table('A', 'a'), table('B', 'b')]);
	const d = new PluginPageData(router().ubus, page, allowAll(page));
	await d.load();
	const [A, B] = page.blocks as any[];
	await d.runRow('end', { values: d.rows('list')![0] }, [], A.columns);
	// drawn on A's row: said there, not under either table
	assert.equal(rowButtonsView(d, A.rowActions, { values: d.rows('list')![0] }, A.columns).said?.ok, false);
	assert.deepEqual([d.tableSaid(A), d.tableSaid(B)], [undefined, undefined]);
	// A's filter hides the row: no table draws it, said under A only
	d.chooseTable(A, { text: 'zzz' });
	assert.deepEqual([d.tableSaid(A)?.ok, d.tableSaid(B)], [false, undefined]);
	d.stop();
});

test('a row button a table and a form list share: the list\'s row says it', async () => {
	const page = demo([table('A', 'a'), { type: 'form' }], {
		form: { config: 'demo', sections: [{ type: 'item', title: 'Items', rowTitle: { option: 'pid', fallback: 'Item' }, rowActions: ['end'], fields: [{ option: 'pid', label: 'PID', type: 'text' }] }] },
	});
	const d = new PluginPageData(router().ubus, page, allowAll(page));
	await d.load();
	const A = page.blocks[0] as any;
	const row = { values: d.rows('list')![0] };
	await d.runRow('end', row, [], A.columns);
	d.chooseTable(A, { text: 'zzz' });
	assert.ok(d.tableSaid(A));
	await d.formRows(0, [row as never]);
	assert.equal(d.tableSaid(A), undefined);
	// the list's row gone: under the table again
	await d.formRows(0, []);
	assert.ok(d.tableSaid(A));
	d.stop();
});

test('a source that was unavailable and then fails: the error and the note once, by the first block; the others not drawn', async () => {
	const { page } = checkBuiltIns().find(b => b.info.path === '/connections')!;
	let down = false;
	const r = endpoint(c => (c.object === 'sewr-monitor' ? { result: [0, { missing: true }] } : undefined));
	const ubus = new Proxy(r.ubus, { get(t: any, k) {
		if (k === 'batch') return (...a: any[]) => (down ? Promise.reject(new Error('net down')) : t.batch(...a));
		const v = t[k];
		return typeof v === 'function' ? v.bind(t) : v;
	} });
	const d = new PluginPageData(ubus, page, allowAll(page));
	await d.load();
	const blocks = (page.blocks as any[]).filter(b => b.source === 'connections');
	down = true;
	await d.load(['connections']);
	const st = d.state.data.connections;
	assert.ok(st.unavailable && st.error);
	const [first, ...rest] = blocks.map(b => d.blockSource(b));
	assert.equal(first?.error, st.error);
	assert.match(first?.note ?? '', /^Not shown: /);
	assert.deepEqual(rest, rest.map(() => undefined));
	d.stop();
});

test('a row button\'s confirm field as the column draws it names the row in what it said, as the question does', async () => {
	const page = demo([{ type: 'table', title: 'A', source: 'list', columns: [{ label: 'Name', field: 'name', format: 'text', map: { raw: 'Pretty' } }, { label: 'PID', field: 'pid' }], rowActions: ['end'] }], {},
		{ end: { label: 'End', confirm: { text: 'End it?', key: 'end.confirm', field: 'name' }, call: { object: 'demo-sewr', method: 'end', params: { pid: { row: 'pid' } } } } });
	const d = new PluginPageData(router().ubus, page, allowAll(page));
	await d.load();
	const A = page.blocks[0] as any;
	const row = { values: d.rows('list')![0] };
	await d.runRow('end', row, [], A.columns);
	assert.equal(d.state.rowResult?.named, 'Pretty');
	d.stop();
});

test('a row button\'s result with no field naming the row says the button first, once; its unmet need is said once for the table, not per row', async () => {
	const page = menuPage('demo.json', v2({
		sewr: 1, id: 'demo', title: 'Demo',
		sources: { list: { object: 'demo', method: 'list', parse: { as: 'json', path: ['rows'] } }, none: { object: 'demo', method: 'list', parse: { as: 'json', path: ['none'] } } },
		blocks: [{ ...table('A', 'a'), rowActions: ['end', 'wait'] }], actions: {
		end: { label: 'End', call: { object: 'demo-sewr', method: 'end', params: { pid: { row: 'pid' } } }, done: 'TERM sent.' },
		wait: { label: 'Wait', needs: ['none'], unavailable: 'Nothing is running.', call: { object: 'demo-sewr', method: 'wait', params: { pid: { row: 'pid' } } } },
	} }));
	const d = new PluginPageData(endpoint(c => (c.object === 'demo' ? { result: [0, { ...ROWS, none: [] }] } : c.object === 'demo-sewr' && c.method === 'end' ? { result: [0, {}] } : undefined)).ubus, page, allowAll(page));
	await d.load();
	const A = page.blocks[0] as any;
	// the rows' reasons carry only what is the row's own; the table says the rest once
	const v = rowButtonsView(d, A.rowActions, { values: d.rows('list')![0] }, A.columns);
	assert.equal(v.buttons.find(b => b.id === 'wait')?.disabled, true);
	assert.deepEqual([v.unavailable, v.buttons.map(b => b.unavailable)], [[], [undefined, undefined]]);
	assert.deepEqual(rowNotes(d, A.rowActions), ['Nothing is running.']);
	// the row's result under the table: the label first
	d.chooseTable(A, { text: 'zzz' });
	await d.runRow('end', { values: d.rows('list')![0] }, [], A.columns);
	assert.equal(d.tableSaid(A)?.text, 'End: TERM sent.');
	(d as any).set({ rowResult: { ...d.state.rowResult!, message: 'End: Failed' } });
	assert.equal(d.tableSaid(A)?.text, 'End: Failed');
	d.stop();
});

test('a page button that asks or uses a reply clears what a row button said', async () => {
	const page = demo([table('A', 'a'), { type: 'actions', actions: ['save'] }], {}, { save: { label: 'Save', reply: 'show', call: { object: 'demo-sewr', method: 'save' } } });
	const d = new PluginPageData(router().ubus, page, allowAll(page));
	await d.load();
	await d.runRow('end', { values: d.rows('list')![0] });
	assert.ok(d.state.rowResult);
	await d.run('save');
	assert.equal(d.state.rowResult, undefined);
	d.stop();
});
