// A value looked up from another source (docs/extensions.md, step 7 item
// 2): the fixture package (fixtures/lookups.json) through the checker,
// what's refused or left out, the rows with the names found (none: the
// value as it is), a table's filter, sort and groups over them, the page
// loading the source with its others (none for a session that may not
// call it), and a card's.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { extGuardsNeeds, extListNeeds } from '../src/access.ts';
import { lookedField, lookedUp, lookupMap } from '../src/lookup.ts';
import { allBlocks, type Block, type Item, type Looking, pluginPageChecks, type PluginPage, type Row } from '../src/plugin-page.ts';
import { cellText, groupRows, PluginPageData, tableColumns, tableStart, tableView } from '../src/views/plugin-page.ts';
import { loadExtList } from '../src/views/ext-list.ts';
import { StatusCards } from '../src/views/status-cards.ts';
import { endpoint, type FakeCall } from './router.ts';
import { leftOut, menuPage, refused } from './ext-helpers.ts';

const TEXT = readFileSync(new URL('./fixtures/lookups.json', import.meta.url), 'utf8');
const page = () => menuPage('lookups.json', TEXT);
type Table = Extract<Block, { type: 'table' }>;
type Values = Extract<Block, { type: 'values' }>;
const blocks = (p: PluginPage) => {
	const [values, table] = allBlocks(p.blocks);
	return { values: values as Values, table: table as Table };
};
// the fixture with its table's first column (or the values' first item) changed
const withColumn = (f: (c: Record<string, unknown>) => void, values = false) => {
	const d = JSON.parse(TEXT);
	const b = d.contribute[0].blocks[values ? 0 : 1];
	f((values ? b.items : b.columns)[0]);
	return d;
};

const LEASES: Row[] = [
	{ ip: '192.168.1.10', hostname: 'laptop' },
	{ ip: '192.168.1.20', hostname: 'phone' },
	// a second lease for an address: the first wins
	{ ip: '192.168.1.10', hostname: 'old-laptop' },
	// no name, or one that isn't plain text: not taken
	{ ip: '192.168.1.30', hostname: '' },
	{ ip: '192.168.1.40', hostname: 'evil\u001b[2J' },
	{ ip: '192.168.1.40', hostname: 'tv' },
];
const FLOWS: Row[] = [
	{ src: '192.168.1.10', dst: '1.1.1.1', port: '443', sent: '1000' },
	{ src: '192.168.1.20', dst: '192.168.1.10', port: '22', sent: '50' },
	{ src: '192.168.1.10', dst: '9.9.9.9', port: '53', sent: '3000' },
	{ src: '192.168.1.30', dst: '1.1.1.1', port: '443', sent: '7' },
	{ src: '192.168.1.40', dst: '1.1.1.1', port: '443', sent: '9' },
];

test('the fixture: lookups as checked, their source one of the page\'s, asked with its calls', () => {
	const p = page();
	const { values, table } = blocks(p);
	const leases = { source: 'leases', key: 'ip', value: 'hostname' };
	assert.deepEqual(values.items[0].lookup, leases);
	assert.equal(values.items[1].lookup, undefined);
	assert.deepEqual(table.columns.map(c => c.lookup), [leases, leases, undefined, undefined]);
	assert.ok(p.sources.has('leases'));
	assert.ok(pluginPageChecks(p).some(c => c.function === 'get_leases'));
	// (older definitions: none)
	const plain = menuPage('lookups.json', withColumn(c => delete c.lookup));
	assert.equal(blocks(plain).table.columns[0].lookup, undefined);
});

test('the checker: bad lookups refused, naming the place; where a value isn\'t looked up, left out', () => {
	const at = /blocks\[1\]\.columns\[0\]\.lookup/;
	refused('lookups.json', withColumn(c => (c.lookup as Record<string, unknown>).source = 'nope'), /blocks\[1\]\.columns\[0\]\.lookup: no source “nope”/);
	refused('lookups.json', withColumn(c => delete (c.lookup as Record<string, unknown>).key), /columns\[0\]\.lookup: “key” is missing/);
	refused('lookups.json', withColumn(c => (c.lookup as Record<string, unknown>).value = 'a b'), /columns\[0\]\.lookup\.value/);
	refused('lookups.json', withColumn(c => c.lookup = 'leases'), at);
	refused('lookups.json', withColumn(c => c.format = 'number'), /columns\[0\]\.lookup: only a value of format text without a map is looked up/);
	refused('lookups.json', withColumn(c => c.map = { a: 'A' }), /columns\[0\]\.lookup: only a value of format text/);
	refused('lookups.json', withColumn(c => (c.lookup as Record<string, unknown>).source = 'leases2', true), /blocks\[0\]\.items\[0\]\.lookup: no source/);
	// a source that isn't rows, or is made for a row or a form's value
	const withSource = (s: object, extra: object = {}) => {
		const d = withColumn(c => (c.lookup as Record<string, unknown>).source = 'other');
		d.sources.other = s;
		Object.assign(d, extra);
		return d;
	};
	refused('lookups.json', withSource({ object: 'lookups-sewr', method: 'get_job', parse: { as: 'job' } }), /lookup: source other reads a job, not rows/);
	refused('lookups.json', withSource({ object: 'lookups-sewr', method: 'read', parse: { as: 'file' } }), /lookup: source other reads a file, not rows/);
	refused('lookups.json', withSource({ object: 'lookups-sewr', method: 'get_host', params: { ip: { row: 'src' } }, parse: { as: 'json' } }), /lookup: source other takes a row's or form's value/);
	// a type a lookup doesn't know: left out
	leftOut('lookups.json', withColumn(c => (c.lookup as Record<string, unknown>).type = 'ip'), /unknown type “ip”/);
	// a key a lookup doesn't have; a lookup on a second line, a value per row: keys this client doesn't know there
	leftOut('lookups.json', withColumn(c => (c.lookup as Record<string, unknown>).fold = true), /unknown key “fold”/);
	leftOut('lookups.json', withColumn(c => c.sub = { field: 'mac', lookup: { source: 'leases', key: 'ip', value: 'hostname' } }), /unknown key “lookup”/);
	const perRow = JSON.parse(TEXT);
	perRow.sources.host = { object: 'lookups-sewr', method: 'get_host', params: { ip: { row: 'src' } }, parse: { as: 'json' } };
	perRow.contribute[0].blocks[1].rowValues = [{ source: 'host', label: 'Seen', field: 'seen', lookup: { source: 'leases', key: 'ip', value: 'hostname' } }];
	leftOut('lookups.json', perRow, /unknown key “lookup”/);
});

test('lookupMap: the first row of each key, rows without a plain key and value skipped', () => {
	const m = lookupMap(LEASES, 'ip', 'hostname');
	assert.deepEqual([...m], [['192.168.1.10', 'laptop'], ['192.168.1.20', 'phone'], ['192.168.1.40', 'tv']]);
	// the same rows: the same map
	assert.equal(lookupMap(LEASES, 'ip', 'hostname'), m);
});

test('lookupMap: keys and names of spaces only, and the name * (dnsmasq\'s for none), skipped', () => {
	const rows: Row[] = [
		{ ip: ' ', hostname: 'blank-key' }, { ip: '192.168.1.1', hostname: '  ' }, { ip: '192.168.1.2', hostname: '*' },
		{ ip: '192.168.1.2', hostname: 'two' }, { ip: '192.168.1.3', hostname: 'three' },
	];
	assert.deepEqual([...lookupMap(rows, 'ip', 'hostname')], [['192.168.1.2', 'two'], ['192.168.1.3', 'three']]);
});

test('lookup type mac: the key compared without case; checked, and the schema says so', () => {
	const rows: Row[] = [{ mac: 'AA:BB:CC:00:00:01', hostname: 'laptop' }, { mac: 'aa:bb:cc:00:00:01', hostname: 'second' }];
	assert.deepEqual([...lookupMap(rows, 'mac', 'hostname', 'mac')], [['aa:bb:cc:00:00:01', 'laptop']]);
	// (not typed: exactly)
	assert.deepEqual([...lookupMap(rows, 'mac', 'hostname')].map(([k]) => k), ['AA:BB:CC:00:00:01', 'aa:bb:cc:00:00:01']);
	const d = withColumn(c => ((c.lookup as Record<string, unknown>).type = 'mac'));
	const col = (blocks(menuPage('lookups.json', d)).table.columns[0]);
	assert.deepEqual(col.lookup, { source: 'leases', key: 'ip', value: 'hostname', type: 'mac' });
	const item: Item = { label: 'M', field: 'm', format: 'text', lookup: { source: 'leases', key: 'mac', value: 'hostname', type: 'mac' } };
	const [r] = lookedUp([{ m: 'Aa:Bb:Cc:00:00:01' }], [item], () => rows);
	assert.deepEqual(cellText(item, r), { main: 'laptop', sub: 'Aa:Bb:Cc:00:00:01' });
	assert.ok(JSON.stringify(JSON.parse(readFileSync(new URL('../../../api/ext/format-2.json', import.meta.url), 'utf8'))).includes('"type":{"enum":["mac"]'));
});

test('a table\'s filter with an item\'s own second line: the value is matched, though the line shows the other', () => {
	const { table } = blocks(page());
	const own: Item = { ...table.columns[0], sub: { field: 'port', format: 'text' } };
	const t: Table = { ...table, columns: [own, ...table.columns.slice(1)] };
	const rows = lookedUp(FLOWS, t.columns, () => LEASES);
	assert.deepEqual(cellText(own, rows[1]), { main: 'phone', sub: '22' });
	const shown = (text: string) => tableView(rows, t, { ...tableStart(t), text }).rows.map(r => r.port);
	assert.deepEqual(shown('192.168.1.20'), ['22']);
	assert.deepEqual(shown('phone'), ['22']);
	assert.deepEqual(shown('22'), ['22']);
});

test('groupRows: a column named like an Object.prototype key whose rows disagree reads nothing, not the prototype', () => {
	const { table } = blocks(page());
	const t: Table = { ...table, columns: [{ label: 'C', field: 'constructor', format: 'text' }, ...table.columns] };
	const rows: Row[] = [{ src: 'a', constructor: 'x', sent: '1' }, { src: 'a', constructor: 'y', sent: '2' }];
	const [g] = groupRows(rows, t);
	assert.equal(g.constructor, undefined);
	const cols = tableColumns(t, { ...tableStart(t), grouped: true });
	assert.deepEqual(cellText(cols[0], g), {});
	for (const f of ['toString', 'valueOf']) {
		const u: Table = { ...table, columns: [{ label: 'C', field: f, format: 'text' }, ...table.columns] };
		assert.deepEqual(cellText(tableColumns(u, { ...tableStart(u), grouped: true })[0], groupRows([{ src: 'a', [f]: 'x' }, { src: 'a', [f]: 'y' }], u)[0]), {});
	}
});

test('cellText: the name found, the value its second line (or the item\'s own); none found, the value as it is', () => {
	const { table } = blocks(page());
	const [from, to] = table.columns;
	const rows = lookedUp(FLOWS, table.columns, s => (s === 'leases' ? LEASES : undefined));
	// the same rows and lookups: the same rows back
	assert.equal(lookedUp(FLOWS, table.columns, s => (s === 'leases' ? LEASES : undefined)), rows);
	assert.deepEqual(cellText(from, rows[0]), { main: 'laptop', sub: '192.168.1.10' });
	assert.deepEqual(cellText(to, rows[0]), { main: '1.1.1.1', sub: undefined });
	assert.deepEqual(cellText(to, rows[1]), { main: 'laptop', sub: '192.168.1.10' });
	assert.deepEqual(cellText(from, rows[3]), { main: '192.168.1.30', sub: undefined });
	assert.deepEqual(cellText(from, rows[4]), { main: 'tv', sub: '192.168.1.40' });
	// the source not loaded (loading, failed, not the session's): as it is, the rows as they came
	assert.equal(lookedUp(FLOWS, table.columns, () => undefined)[0], FLOWS[0]);
	assert.deepEqual(cellText(from, FLOWS[0]), { main: '192.168.1.10', sub: undefined });
	// rows without a name found are the source's own
	assert.equal(rows[3], FLOWS[3]);
	// no lookups: the rows as they came
	assert.equal(lookedUp(FLOWS, [table.columns[2]], () => LEASES), FLOWS);
	// a second line of its own: kept, the value not shown
	const withSub: Item = { ...from, sub: { field: 'port', format: 'text' } };
	const [r] = lookedUp([FLOWS[0]], [withSub], () => LEASES);
	assert.deepEqual(cellText(withSub, r), { main: 'laptop', sub: '443' });
	// the value prefixed as the item says, on its line
	const pre: Item = { ...from, prefix: '@' };
	assert.deepEqual(cellText(pre, lookedUp([FLOWS[0]], [pre], () => LEASES)[0]), { main: 'laptop', sub: '@ 192.168.1.10' });
	// (where a name's kept: never a source's field)
	assert.ok(lookedField(from).startsWith('#'));
});

test('a table: the filter matches the name, the sort orders by the text shown, groups by the value show its name', () => {
	const { table } = blocks(page());
	const rows = lookedUp(FLOWS, table.columns, () => LEASES);
	const start = tableStart(table);
	// by name, and by address
	assert.deepEqual(tableView(rows, table, { ...start, text: 'LAPTOP' }).rows.map(r => r.port), ['443', '22', '53']);
	assert.deepEqual(tableView(rows, table, { ...start, text: '.30' }).rows.map(r => r.port), ['443']);
	// From, A to Z: by the name found, else the address
	const sorted = tableView(rows, table, { ...start, sort: { column: 0, descending: false } }).rows;
	assert.deepEqual(sorted.map(r => cellText(table.columns[0], r).main), ['192.168.1.30', 'laptop', 'laptop', 'phone', 'tv']);
	// grouped by the address: a row each, named
	const grouped = { ...start, grouped: true };
	const v = tableView(rows, table, grouped);
	const cols = tableColumns(table, grouped);
	assert.deepEqual(v.rows.map(r => cellText(cols[0], r)), [
		{ main: 'laptop', sub: '192.168.1.10' }, { main: 'phone', sub: '192.168.1.20' }, { main: '192.168.1.30', sub: undefined }, { main: 'tv', sub: '192.168.1.40' },
	]);
	assert.equal(v.rows[0].sent, '4000');
	// To: the group's rows disagree, nothing; agree, the name
	assert.deepEqual(cellText(cols[1], v.rows[0]), {});
	assert.deepEqual(cellText(cols[1], v.rows[1]), { main: 'laptop', sub: '192.168.1.10' });
	assert.equal(groupRows(rows, table).length, 4);
});

const flush = async () => {
	for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};
const reply = (fail?: string) => (c: FakeCall) => {
	if (c.method === fail) return { result: [4] };
	if (c.method === 'get_leases') return { result: [0, { leases: LEASES }] };
	if (c.method === 'get_flows') return { result: [0, { flows: FLOWS }] };
	if (c.method === 'get_status') return { result: [0, { gateway: '192.168.1.20', uplink: 'wan' }] };
	return undefined;
};

function pageData(opts: { deny?: string; fail?: string } = {}) {
	const p = page();
	const r = endpoint(reply(opts.fail));
	const answers = new Map(pluginPageChecks(p).map(c => [accessKey(c), c.function !== opts.deny]));
	return { p, r, d: new PluginPageData(r.ubus, p, answers) };
}

test('the page\'s data: the lookup\'s source loads with the others, in one request; its names in the rows shown', async () => {
	const { p, r, d } = pageData();
	d.start();
	await flush();
	assert.deepEqual(r.requests.map(x => [...x].sort()), [['lookups-sewr.get_flows', 'lookups-sewr.get_leases', 'lookups-sewr.get_status']]);
	const { values, table } = blocks(p);
	const [row] = d.looked(values, d.rows('status')!);
	assert.deepEqual(cellText(values.items[0], row), { main: 'phone', sub: '192.168.1.20' });
	assert.deepEqual(cellText(values.items[1], row), { main: 'wan', sub: undefined });
	const v = d.tableOf(table, d.looked(table, d.rows('flows')!));
	assert.equal(cellText(table.columns[0], v.rows[0]).main, 'laptop');
	d.stop();
});

test('the page\'s data: the lookup\'s source not the session\'s, or failing: the values as they are, the rest shown', async () => {
	for (const opts of [{ deny: 'get_leases' }, { fail: 'get_leases' }]) {
		const { p, r, d } = pageData(opts);
		d.start();
		await flush();
		assert.equal(r.calls.includes('lookups-sewr.get_leases'), !opts.deny, JSON.stringify(opts));
		const { table } = blocks(p);
		const rows = d.looked(table, d.rows('flows')!);
		assert.equal(rows, d.rows('flows'));
		assert.deepEqual(cellText(table.columns[0], rows[0]), { main: '192.168.1.10', sub: undefined });
		d.stop();
	}
});

test('a card: the lookup\'s source loaded with its own, the names in its rows', async () => {
	const e = endpoint(c => {
		if (c.object === 'session' && c.method === 'access') return { result: [0, { access: true }] };
		if (c.object === 'sewr-ext' && c.method === 'guards') return { result: [0, { answers: c.params.guards.map(() => true) }] };
		return reply()(c);
	});
	const startup = new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true]));
	const list = await loadExtList(e.ubus, { files: [{ name: 'lookups.json', key: '1', text: TEXT }], version: 'dev' }, startup, { reserved: [], newer: 'newer' });
	e.requests.length = 0;
	const s = new StatusCards(e.ubus);
	s.start();
	await s.take(list, 'newer');
	for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0));
	assert.deepEqual(e.requests.map(x => [...x].sort()), [['lookups-sewr.get_flows', 'lookups-sewr.get_leases']]);
	const [card] = s.view('after');
	const [b] = card.blocks;
	assert.equal(b.block.type, 'table');
	const t = b.block as Table;
	assert.deepEqual(cellText(t.columns[0], b.state!.rows![0]), { main: 'laptop', sub: '192.168.1.10' });
	// the same data: the same rows
	assert.equal(s.view('after')[0].blocks[0].state!.rows, b.state!.rows);
	s.stop();
});

test('a table\'s values per row: rows a lookup source\'s reload moves into the first 32 are asked', async () => {
	const d0 = JSON.parse(TEXT);
	d0.sources.host = { object: 'lookups-sewr', method: 'get_host', params: { ip: { row: 'src' } }, parse: { as: 'json', path: [] } };
	d0.contribute[0].blocks[1].rowValues = [{ source: 'host', label: 'Seen', field: 'seen' }];
	const p = menuPage('lookups.json', d0);
	const N = 40, pad = (n: number) => String(n).padStart(2, '0');
	const flows = Array.from({ length: N }, (_, n) => ({ src: `10.0.0.${n}`, dst: '1.1.1.1', port: '1', sent: '1' }));
	let flip = false;
	const leases = () => flows.map((f, n) => ({ ip: f.src, hostname: `h${pad(flip ? N - 1 - n : n)}` }));
	const asked: string[] = [];
	const r = endpoint(c => {
		if (c.method === 'get_host') {
			asked.push((c.params as { ip: string }).ip);
			return { result: [0, { seen: 'yes' }] };
		}
		if (c.method === 'get_leases') return { result: [0, { leases: leases() }] };
		if (c.method === 'get_flows') return { result: [0, { flows }] };
		if (c.method === 'get_status') return { result: [0, { gateway: '10.0.0.1', uplink: 'wan' }] };
		return undefined;
	});
	const d = new PluginPageData(r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])));
	d.start();
	await flush();
	const { table } = blocks(p);
	// sorted by the name found, A to Z: the first 32 are the first 32 hosts
	d.chooseTable(table, { sort: { column: 0, descending: false } });
	await flush();
	assert.equal(asked.length, 32);
	// only the lookup's source loads again, its names the other way round: the last 8 hosts now lead
	flip = true;
	await d.load(['leases']);
	await flush();
	// (a reload asks the shown rows again: those the names moved in too)
	const later = asked.slice(32);
	for (const f of flows.slice(32)) assert.ok(later.includes(f.src), f.src);
	d.stop();
});

test('lookedUp: five blocks of one source, drawn twice: the same rows back for each', () => {
	const blocksOf = [0, 1, 2, 3, 4].map(() => [{ field: 'src', lookup: { source: 'leases', key: 'ip', value: 'name' } }] as Looking[]);
	const rowsOf = (s: string) => (s === 'leases' ? LEASES : undefined);
	const first = blocksOf.map(b => lookedUp(FLOWS, b, rowsOf));
	const second = blocksOf.map(b => lookedUp(FLOWS, b, rowsOf));
	second.forEach((r, n) => assert.equal(r, first[n]));
});
