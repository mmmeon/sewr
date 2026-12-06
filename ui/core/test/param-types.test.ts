// What JSON type a plugin receives (docs/extensions.md, What a plugin
// receives): every placeholder's value a string, unless the call's
// "types" marks its param "int": then a 32-bit integer, from a table's
// row, a list's saved row, a panel's field or an input; a value that isn't
// one never sent, the call not made and why said. The checker's refusals
// of a bad "types". And a failed call for a row's values said once a page.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { checkDefinition } from '../src/ext.ts';
import { int32 } from '../src/format-value.ts';
import { pluginPageChecks, type PluginPage } from '../src/plugin-page.ts';
import { callWith, notSent } from '../src/reply.ts';
import { Panels } from '../src/views/panels.ts';
import { PluginPageData, rowCall, rowButtonsView, rowValuesView } from '../src/views/plugin-page.ts';
import { leftOut, menuPage, refused, v2 } from './ext-helpers.ts';
import { endpoint, type FakeCall } from './router.ts';

const flush = async () => {
	for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};
const allowAll = (p: PluginPage) => new Map(pluginPageChecks(p).map(c => [accessKey(c), true]));
const NOT_INT = /^pid “n\/a” isn't a whole number from -2147483648 to 2147483647: not sent$/;

test('int32: a 32-bit integer exactly as JSON writes it, else none', () => {
	for (const [v, want] of [['443', 443], ['0', 0], ['-3', -3], ['2147483647', 2147483647], ['-2147483648', -2147483648]] as const) assert.equal(int32(v), want, v);
	// past int32 (an int64 no declaration takes), a fraction, leading zeros or +, -0,
	// an exponent, hex, spaces, empty, not a number at all, not a string
	for (const v of ['2147483648', '-2147483649', '5000000000', '1.5', '007', '+1', '-0', '1e3', '0x10', ' 1', '1 ', '', 'n/a', 'NaN', 443, ['1']]) assert.equal(int32(v), undefined, String(v));
});

test('without types: every placeholder\'s value a string, whatever it looks like', () => {
	const spec: Parameters<typeof callWith>[0] = { object: 'o', method: 'm', params: { a: { field: 'a' }, b: { row: 'b' }, c: { parent: 'c' }, d: 5 } };
	const c = callWith(spec, { fields: { a: '1' }, row: { b: '2' }, parent: { c: '3' } });
	assert.deepEqual(c.params, { a: '1', b: '2', c: '3', d: 5 });
	assert.equal(notSent(spec, c), undefined);
	// with: the one it marks, an int where it is one; notSent says one that isn't
	const typed = { ...spec, types: { b: 'int' as const } };
	assert.deepEqual(callWith(typed, { fields: { a: '1' }, row: { b: '2' }, parent: { c: '3' } }).params, { a: '1', b: 2, c: '3', d: 5 });
	const bad = callWith(typed, { row: { b: '5000000000' } });
	assert.equal(bad.params!.b, '5000000000');
	assert.match(notSent(typed, bad)!, /^b “5000000000” isn't a whole number/);
});

// a page: a table of rows, a value per row and a button per row taking pid
// as an int (the types), name and start strings
const ROWS = { rows: [{ pid: '1503', name: 'dnsmasq', start: '3000000000' }, { pid: 'n/a', name: '42', start: '1' }] };
const demo = (extra: object = {}, types: object | null = { pid: 'int' }) => menuPage('demo.json', v2({
	sewr: 1, id: 'demo', title: 'Demo',
	sources: {
		list: { object: 'demo-sewr', method: 'get_list', parse: { as: 'json', path: ['rows'] } },
		one: { object: 'demo-sewr', method: 'get_one', params: { pid: { row: 'pid' }, name: { row: 'name' } }, ...(types ? { types } : {}), parse: { as: 'json', path: [] } },
	},
	actions: { end: { label: 'End', call: { object: 'demo-sewr', method: 'end', params: { pid: { row: 'pid' }, name: { row: 'name' }, start: { row: 'start' } }, ...(types ? { types } : {}) } } },
	blocks: [{
		type: 'table', title: 'A', source: 'list', columns: [{ label: 'PID', field: 'pid', format: 'number' }, { label: 'Name', field: 'name' }],
		rowValues: [{ source: 'one', label: 'Seen', field: 'seen' }, { source: 'one', label: 'Note', field: 'note' }], rowActions: ['end'],
	}],
	...extra,
}));
function pageData(page = demo(), one: (c: FakeCall) => object = () => ({ result: [0, { seen: 'yes' }] })) {
	const calls: FakeCall[] = [];
	const r = endpoint(c => {
		calls.push(c);
		if (c.method === 'get_list') return { result: [0, ROWS] };
		if (c.method === 'get_one') return one(c);
		if (c.method === 'end') return { result: [0, {}] };
		return undefined;
	});
	return { d: new PluginPageData(r.ubus, page, allowAll(page)), calls, page };
}

test('a table\'s row: pid an int as its types say, name and start strings; "n/a" never sent, said', async () => {
	const { d, calls, page } = pageData();
	d.start();
	await flush();
	// the second row's value: not asked
	assert.deepEqual(calls.filter(c => c.method === 'get_one').map(c => c.params), [{ pid: 1503, name: 'dnsmasq' }]);
	const A = page.blocks[0] as any, [ok, bad] = d.rows('list')!;
	// its cells: – with why, the failure said once under the table
	assert.equal(rowValuesView(d, A.rowValues, { values: bad })[0].main, '–');
	assert.match(d.state.rowData[rowCallKeyOf(page, bad)].error!, NOT_INT);
	assert.deepEqual(d.rowValuesFailed(A).map(l => l.replace(/^Seen, Note: Can't load this: /, '')).map(l => NOT_INT.test(l)), [true]);
	// its button: start a string (as rpcd takes kill's), pid an int
	await d.runRow('end', { values: ok }, A.rowValues, A.columns);
	assert.deepEqual(calls.filter(c => c.method === 'end').map(c => c.params), [{ pid: 1503, name: 'dnsmasq', start: '3000000000' }]);
	// on the "n/a" row: not made, said on its row
	await d.runRow('end', { values: bad }, A.rowValues, A.columns);
	assert.equal(calls.filter(c => c.method === 'end').length, 1);
	const said = rowButtonsView(d, A.rowActions, { values: bad }, A.columns).said!;
	assert.equal(said.ok, false);
	assert.match(said.text, /^End: pid “n\/a” isn't a whole number/);
	d.stop();
});
const rowCallKeyOf = (page: PluginPage, row: Record<string, string>) => JSON.stringify(['demo-sewr', 'get_one', rowCall(page.sources.get('one')!, { values: row })!.params]);

test('a row\'s button whose typed value isn\'t an int32: offered off with why, no question; its said text not doubled', async () => {
	const page = demo({}, { pid: 'int' });
	(page.actions.get('end') as any).confirm = 'End it?';
	// (a second button taking the same pid)
	page.actions.set('kill', { ...page.actions.get('end')!, label: 'Kill' });
	(page.blocks[0] as any).rowActions = ['end', 'kill'];
	const { d } = pageData(page);
	d.start();
	await flush();
	const A = page.blocks[0] as any, [ok, bad] = d.rows('list')!;
	const good = rowButtonsView(d, A.rowActions, { values: ok }, A.columns).buttons[0];
	assert.equal(good.disabled, false);
	assert.equal(good.unavailable, undefined);
	const off = rowButtonsView(d, A.rowActions, { values: bad }, A.columns).buttons[0];
	assert.equal(off.disabled, true);
	assert.match(off.unavailable!, NOT_INT);
	assert.equal(off.question, undefined);
	// why, once for the row however many buttons it holds off
	assert.deepEqual(rowButtonsView(d, A.rowActions, { values: ok }, A.columns).unavailable, []);
	const row = rowButtonsView(d, A.rowActions, { values: bad }, A.columns);
	assert.deepEqual(row.buttons.map(x => x.disabled), [true, true]);
	assert.equal(row.unavailable.length, 1);
	assert.match(row.unavailable[0], NOT_INT);
	// at the table, the button and the row first, the label not said twice
	(d as any).set({ rowResult: { key: 'none', ok: false, message: 'End: pid “n/a” isn\'t a whole number: not sent', action: 'end', named: 'dnsmasq' } });
	assert.equal(d.tableSaid(A)!.text, 'End dnsmasq: pid “n/a” isn\'t a whole number: not sent');
	(d as any).set({ rowResult: { key: 'none', ok: false, message: 'Failed', action: 'end', named: 'dnsmasq' } });
	assert.equal(d.tableSaid(A)!.text, 'End dnsmasq: Failed');
	d.stop();
});

test('without types: the same page sends every value as a string, "n/a" too', async () => {
	const { d, calls } = pageData(demo({}, null));
	d.start();
	await flush();
	assert.deepEqual(calls.filter(c => c.method === 'get_one').map(c => c.params), [{ pid: '1503', name: 'dnsmasq' }, { pid: 'n/a', name: '42' }]);
	d.stop();
});

test('a list\'s saved row: an option its types mark int an int, the rest strings', async () => {
	const page = demo({ form: { config: 'demo', sections: [{ type: 'item', title: 'Items', rowTitle: { option: 'pid', fallback: 'Item' }, rowValues: [{ source: 'one', label: 'Seen', field: 'seen' }], fields: [{ option: 'pid', label: 'PID', type: 'text' }, { option: 'name', label: 'Name', type: 'text' }] }] } });
	const { d, calls } = pageData(page);
	await d.formRows(0, [{ values: { pid: '7', name: '8' }, name: 'cfg01' }]);
	assert.deepEqual(calls.filter(c => c.method === 'get_one').map(c => c.params), [{ pid: 7, name: '8' }]);
	d.stop();
});

test('a panel\'s field: an int where its types say, the rest strings; one that isn\'t: said, not called', async () => {
	const calls: FakeCall[] = [];
	const r = endpoint(c => (calls.push(c), { result: [0, {}] }));
	const panels = new Panels(r.ubus, '', () => {});
	const action = {
		id: 'probe', label: 'Probe', secret: false, exit: {}, refresh: [],
		fields: [{ name: 'port', label: 'Port', type: 'text' }, { name: 'host', label: 'Host', type: 'text' }],
		call: { object: 'demo-sewr', method: 'probe', params: { port: { field: 'port' }, host: { field: 'host' } }, types: { port: 'int' } },
	} as const;
	panels.open('p', action as never, { there: () => true, values: fields => ({ fields }) });
	panels.type('p', 'port', '443');
	panels.type('p', 'host', '10');
	await panels.run('p');
	assert.deepEqual(calls.map(c => c.params), [{ port: 443, host: '10' }]);
	panels.open('q', action as never, { there: () => true, values: fields => ({ fields }) });
	panels.type('q', 'port', '99999999999');
	panels.type('q', 'host', 'x');
	await panels.run('q');
	assert.equal(calls.length, 1);
	assert.match(panels.state.panels.q!.said[0].text, /^port “99999999999” isn't a whole number/);
});

// a text input and a select a source sends as ints
const INPUTS = JSON.parse(readFileSync(new URL('./fixtures/inputs.json', import.meta.url), 'utf8'));
const inputs = (f: (d: any) => void = () => {}) => {
	const d = structuredClone(INPUTS);
	d.inputs.count = { label: 'Count', type: 'text', validate: 'uciname', default: '5' };
	delete d.inputs.port;
	d.contribute[0].blocks[2].input = 'count';
	d.sources.probe.params = { count: { input: 'count' } };
	d.sources.probe.types = { count: 'int' };
	d.sources.routes.types = { family: 'int' };
	f(d);
	return d;
};

test('a panel\'s optional int field left empty: its param left out; a required one stays required', async () => {
	const calls: FakeCall[] = [];
	const r = endpoint(c => (calls.push(c), { result: [0, {}] }));
	const panels = new Panels(r.ubus, '', () => {});
	const action = (required: boolean) => ({
		id: 'probe', label: 'Probe', secret: false, exit: {}, refresh: [],
		fields: [{ name: 'port', label: 'Port', type: 'text', required }, { name: 'host', label: 'Host', type: 'text' }],
		call: { object: 'demo-sewr', method: 'probe', params: { port: { field: 'port' }, host: { field: 'host' } }, types: { port: 'int' } },
	}) as never;
	panels.open('p', action(false), { there: () => true, values: fields => ({ fields }) });
	panels.type('p', 'host', 'h');
	await panels.run('p');
	assert.deepEqual(calls.map(c => c.params), [{ host: 'h' }]);
	panels.open('q', action(true), { there: () => true, values: fields => ({ fields }) });
	await panels.run('q');
	assert.equal(calls.length, 1);
	assert.equal(panels.state.panels.q.errors.port, 'Required');
});

test('an input: an int where its source\'s types say (a text\'s once it is one, a select\'s choice); a text that isn\'t one waits, said', async () => {
	const p = menuPage('inputs.json', inputs());
	assert.equal(p.inputs.get('count')!.int, true);
	assert.equal(p.inputs.get('host')!.int, undefined);
	const asked: string[] = [];
	const r = endpoint(c => {
		asked.push(`${c.method} ${JSON.stringify(c.params)}`);
		return { result: [0, { routes: [] }] };
	});
	const timers = new Map<number, () => void>();
	let n = 0;
	const d = new PluginPageData(r.ubus, p, allowAll(p), undefined, { timers: { set: (fn: () => void) => (timers.set(++n, fn), n), clear: (t: unknown) => void timers.delete(t as number) } });
	d.start();
	await flush();
	assert.ok(asked.includes('get_probe {"count":5}'), asked.join('; '));
	assert.ok(asked.includes('get_routes {"family":4}'), asked.join('; '));
	// a text its validator passes but no int32 is: said, and nothing asked with it
	asked.length = 0;
	d.setInput('count', 'abc');
	[...timers.values()].forEach(f => f());
	await flush();
	assert.equal(d.inputError('count'), 'Not a whole number from -2147483648 to 2147483647');
	assert.ok(!asked.some(a => a.startsWith('get_probe')), asked.join('; '));
	d.stop();
});

test('the checker: a bad types refused, naming the place; a type it doesn\'t know left out (rule 7)', () => {
	const types = (t: unknown, params?: object) => v2({
		sewr: 1, id: 'demo', title: 'Demo',
		sources: { one: { object: 'demo-sewr', method: 'get_one', params: params ?? { pid: { input: 'n' }, fixed: '5' }, types: t, parse: { as: 'json', path: [] } } },
		inputs: { n: { label: 'N', choices: [['1', 'One'], ['2', 'Two']] } },
		blocks: [{ type: 'table', source: 'one', columns: [{ label: 'X', field: 'x' }] }],
	});
	assert.ok(menuPage('demo.json', types({ pid: 'int' })));
	refused('demo.json', types('int'), /sources\.one\.types: not an object/);
	refused('demo.json', types({ nope: 'int' }), /sources\.one\.types\.nope: no parameter “nope”/);
	refused('demo.json', types({ fixed: 'int' }), /sources\.one\.types\.fixed: not a row's, a parent's, a field's or an input's value/);
	refused('demo.json', types({ pid: 5 }), /sources\.one\.types\.pid: not one of int/);
	// (at the top only, as rpcd types a plugin's arguments)
	refused('demo.json', types({ nested: 'int' }, { nested: { a: { input: 'n' } } }), /types\.nested: not a row's/);
	leftOut('demo.json', types({ pid: 'double' }), /unknown param type “double”/);
	// a select's choices, a text's default: each an int32
	const select = (choices: string[][]) => v2({
		sewr: 1, id: 'demo', title: 'Demo',
		inputs: { n: { label: 'N', choices } },
		sources: { one: { object: 'demo-sewr', method: 'get_one', params: { n: { input: 'n' } }, types: { n: 'int' }, parse: { as: 'json', path: [] } } },
		blocks: [{ type: 'input', input: 'n' }, { type: 'table', source: 'one', columns: [{ label: 'X', field: 'x' }] }],
	});
	refused('demo.json', select([['1', 'One'], ['all', 'All']]), /sources\.one\.types\.n: input n's choice “all” isn't a whole number/);
	refused('inputs.json', inputs(d => d.inputs.count.default = 'five'), /inputs\.count\.default: isn't a whole number/);
	// a button's too, and the panel field it names
	refused('demo.json', v2({
		sewr: 1, id: 'demo', title: 'Demo',
		actions: { go: { label: 'Go', call: { object: 'demo-sewr', method: 'go', params: { host: { host: true } }, types: { host: 'int' } } } },
		blocks: [{ type: 'actions', actions: ['go'] }],
	}), /actions\.go\.call\.types\.host: not a row's/);
});

test('a type this client doesn\'t know: the contribution left out, not read as int, another page\'s input unchanged', () => {
	const mk = (inputs: object, types: object) => v2({
		sewr: 1, id: 'demo', title: 'Demo', inputs,
		sources: { one: { object: 'demo-sewr', method: 'get_one', params: { n: { input: 'n' } }, types, parse: { as: 'json', path: [] } } },
		blocks: [{ type: 'input', input: 'n' }, { type: 'table', source: 'one', columns: [{ label: 'X', field: 'x' }] }],
	});
	// a select's choice that is no int32, a text default past int32: neither refuses the definition
	leftOut('demo.json', mk({ n: { label: 'N', choices: [['0.5', 'Half'], ['1', 'One']] } }, { n: 'double' }), /unknown param type “double”/);
	leftOut('demo.json', mk({ n: { label: 'N', type: 'text', validate: 'uciname', default: '5000000000' } }, { n: 'int64' }), /unknown param type “int64”/);
	// a page using the same input through a source without types keeps it as it was
	const r = checkDefinition('demo.json', {
		sewr: 2, id: 'demo',
		inputs: { n: { label: 'N', type: 'text', validate: 'host' } },
		sources: {
			one: { object: 'demo-sewr', method: 'get_one', params: { n: { input: 'n' } }, types: { n: 'double' }, parse: { as: 'json', path: [] } },
			two: { object: 'demo-sewr', method: 'get_two', params: { n: { input: 'n' } }, parse: { as: 'json', path: [] } },
		},
		contribute: ['one', 'two'].map(s => ({ slot: 'menu', sub: s, title: s, blocks: [{ type: 'input', input: 'n' }, { type: 'table', source: s, columns: [{ label: 'X', field: 'x' }] }] })),
	}) as any;
	assert.ok(r.ok, JSON.stringify(r).slice(0, 200));
	const [a, b] = r.def.contributions;
	assert.match(a.left, /unknown param type “double”/);
	assert.equal(b.left, undefined);
	assert.equal(b.value.inputs.get('n').int, undefined);
});

test('a row\'s values that fail (rpcd refusing a type): said once a page, by the first table, each source once', async () => {
	// two tables and a list taking one source's values: INVALID_ARGUMENT for every row
	const raw = JSON.parse(JSON.stringify(v2({
		sewr: 1, id: 'demo', title: 'Demo',
		sources: {
			list: { object: 'demo-sewr', method: 'get_list', parse: { as: 'json', path: ['rows'] } },
			one: { object: 'demo-sewr', method: 'get_one', params: { pid: { row: 'pid' } }, parse: { as: 'json', path: [] } },
		},
		blocks: ['A', 'B'].map(title => ({ type: 'table', title, source: 'list', columns: [{ label: 'PID', field: 'pid', format: 'number' }], rowValues: [{ source: 'one', label: 'Seen', field: 'seen' }, { source: 'one', label: 'Note', field: 'note' }] })),
		form: { config: 'demo', sections: [{ type: 'item', title: 'Items', rowTitle: { option: 'pid', fallback: 'Item' }, rowValues: [{ source: 'one', label: 'Seen', field: 'seen' }], fields: [{ option: 'pid', label: 'PID', type: 'text' }] }] },
	})));
	raw.contribute[0].blocks.push({ type: 'form' });
	const page = menuPage('demo.json', raw);
	let fail = true;
	const { d } = pageData(page, () => (fail ? { result: [2] } : { result: [0, { seen: 'yes' }] }));
	d.start();
	await flush();
	await d.formRows(0, [{ values: { pid: '7' }, name: 'cfg01' }]);
	const [A, B] = page.blocks as any[];
	const said = d.rowValuesFailed(A);
	assert.equal(said.length, 1);
	assert.match(said[0], /^Seen, Note: Can't load this: ./);
	// the other table and the list: said above
	assert.deepEqual([d.rowValuesFailed(B), d.rowValuesFailed(0)], [[], []]);
	// the cells: – with why
	assert.equal(rowValuesView(d, A.rowValues, { values: d.rows('list')![0] })[0].main, '–');
	// answered again: nothing said
	fail = false;
	await d.load();
	await flush();
	assert.deepEqual(d.rowValuesFailed(A), []);
	d.stop();
});

test('a row\'s values failing only for a list: said by the list', async () => {
	const page = demo({ form: { config: 'demo', sections: [{ type: 'item', title: 'Items', rowTitle: { option: 'pid', fallback: 'Item' }, rowValues: [{ source: 'one', label: 'Seen', field: 'seen' }], fields: [{ option: 'pid', label: 'PID', type: 'text' }, { option: 'name', label: 'Name', type: 'text' }] }] } }, null);
	const { d } = pageData(page, c => ((c.params as { pid: unknown }).pid === 'bad' ? { result: [2] } : { result: [0, { seen: 'yes' }] }));
	d.start();
	await flush();
	await d.formRows(0, [{ values: { pid: 'bad', name: 'x' }, name: 'cfg01' }]);
	assert.deepEqual(d.rowValuesFailed(page.blocks[0] as any), []);
	assert.equal(d.rowValuesFailed(0).length, 1);
	assert.match(d.rowValuesFailed(0)[0], /^Seen: Can't load this: /);
	d.stop();
});
