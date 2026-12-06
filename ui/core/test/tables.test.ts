// A table's filter and sort (docs/extensions.md, step 7 item 1) and its
// totals per group (item 3): the fixture package (fixtures/tables.json)
// through the checker, what's refused or left out, and the rows a table
// shows as the user filters, sorts and groups them, and the values per row
// asked for the rows shown.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { checkDefinition } from '../src/ext.ts';
import { allBlocks, type Block, type Item, pluginPageChecks, type PluginPage, type Row } from '../src/plugin-page.ts';
import {
	AS_LISTED, cellText, choiceWith, LONG_CELL, longColumns, cycleSort, GROUP_COUNT, groupRows, NOTHING_MATCHES, nextSort, PluginPageData, pluginTile, rowKeys, rowSeverity, sortChoices, sortOf, sortValue, tableColumns, tableShown, tableStart, tableView,
} from '../src/views/plugin-page.ts';
import { stampReply } from '../src/format-value.ts';
import { lookedField } from '../src/lookup.ts';
import { type FakeCall, endpoint } from './router.ts';
import { leftOut, menuPage, refused } from './ext-helpers.ts';

const TEXT = readFileSync(new URL('./fixtures/tables.json', import.meta.url), 'utf8');
const page = () => menuPage('tables.json', TEXT);
type Table = Extract<Block, { type: 'table' }>;
const tables = (p: PluginPage) => allBlocks(p.blocks).filter((b): b is Table => b.type === 'table');
// the fixture with its first table (or another) changed
const withTable = (f: (t: Record<string, unknown>) => void, n = 0) => {
	const d = JSON.parse(TEXT);
	f(d.contribute[0].blocks[n]);
	return d;
};

const LOG = [
	{ level: 'debug', msg: 'started' },
	{ level: 'err', msg: 'disk full' },
	{ level: 'info', msg: 'link up' },
	{ level: 'warn', msg: 'Link flapping' },
	{ level: 'oops', msg: 'odd one' },
];
const HOSTS = [
	{ name: 'printer', bytes: '200' },
	{ name: 'Laptop', bytes: '5000' },
	{ name: 'nas', bytes: '' },
	{ name: 'phone10', bytes: '5000' },
	{ name: 'phone9', bytes: '30' },
];

const FLOWS = [
	{ host: 'laptop', mac: 'aa', port: '443', proto: 'tcp', sent: '1000', rate: '0.1' },
	{ host: 'phone', mac: 'bb', port: '53', proto: 'udp', sent: '50', rate: '0.2' },
	{ host: 'laptop', mac: 'aa', port: '80', proto: 'tcp', sent: '3000', rate: '0.2' },
	{ host: 'laptop', mac: 'cc', port: '22', proto: 'tcp', sent: '', rate: 'x' },
	{ host: 'nas', mac: 'dd', port: '445', proto: 'tcp', sent: '', rate: '' },
];

test('the fixture: filter, sort and least as checked', () => {
	const [log, hosts] = tables(page());
	assert.deepEqual(log.filter, { placeholder: 'message or level' });
	assert.equal(log.sort, undefined);
	assert.deepEqual(log.least, {
		field: 'level', label: 'Severity', default: 'debug',
		values: [['debug', 'All'], ['notice', 'Notices and worse'], ['warn', 'Warnings and worse'], ['err', 'Errors and worse']],
	});
	assert.deepEqual(hosts.filter, {});
	assert.deepEqual(hosts.sort, { field: 'bytes', descending: true });
	// false: none; true: on, as listed at first
	const off = menuPage('tables.json', withTable(t => Object.assign(t, { filter: false, sort: true })));
	assert.equal(tables(off)[0].filter, undefined);
	assert.deepEqual(tables(off)[0].sort, {});
	// (older definitions: none of them)
	const plain = menuPage('tables.json', withTable(t => {
		delete t.filter;
		delete t.least;
	}));
	assert.deepEqual(Object.keys(tables(plain)[0]).filter(k => ['filter', 'sort', 'least'].includes(k)), []);
});

test('the checker: bad filter, sort and least refused, naming the place; unknown keys left out', () => {
	refused('tables.json', withTable(t => t.filter = 'yes'), /blocks\[0\]\.filter: neither true, false nor an object/);
	refused('tables.json', withTable(t => t.filter = { placeholder: '' }), /blocks\[0\]\.filter\.placeholder: empty/);
	refused('tables.json', withTable(t => t.sort = { field: 'nope' }), /blocks\[0\]\.sort\.field: “nope” isn't one of the table's columns/);
	refused('tables.json', withTable(t => t.sort = { descending: true }), /blocks\[0\]\.sort: descending without a field/);
	refused('tables.json', withTable(t => t.sort = { field: 'msg', descending: 'yes' }), /sort\.descending: not true or false/);
	refused('tables.json', withTable(t => (t.least as { values: unknown[] }).values = [['debug', 'All']]), /least\.values: fewer than 2/);
	refused('tables.json', withTable(t => (t.least as { values: unknown[] }).values.push(['err', 'Again'])), /least\.values: a value twice/);
	refused('tables.json', withTable(t => (t.least as { default: string }).default = 'crit'), /least\.default: not one of its values/);
	refused('tables.json', withTable(t => delete (t.least as { label?: string }).label), /least: “label” is missing/);
	refused('tables.json', withTable(t => (t.least as { field: string }).field = '__proto__'), /least\.field: not a valid name/);
	leftOut('tables.json', withTable(t => t.sort = { field: 'msg', nulls: 'last' }), /sort: unknown key “nulls”/);
	leftOut('tables.json', withTable(t => t.group = 'level'), /unknown key “group”/);
});

test('a card\'s table has no filter or sort: left out', () => {
	const card = (more: object) => ({
		sewr: 2, id: 'tables',
		sources: { log: { object: 'tables-sewr', method: 'get_log', parse: { as: 'json' } } },
		contribute: [{ slot: 'status.card', id: 'log', title: 'Log', blocks: [{ type: 'table', source: 'log', columns: [{ label: 'M', field: 'msg' }], ...more }] }],
	});
	const left = (more: object) => {
		const r = checkDefinition('tables.json', card(more));
		return r.ok ? r.def.contributions[0].left : r.error;
	};
	assert.equal(left({}), undefined);
	// false: as left out
	assert.equal(left({ filter: false, sort: false }), undefined);
	for (const k of [{ filter: true }, { sort: true }, { filter: {} }, { sort: { field: 'msg' } }, { least: { field: 'l', label: 'L', values: [['a', 'A'], ['b', 'B']] } }])
		assert.match(String(left(k)), /a card's table has no filter or sort/);
});

test('least: at least the value chosen; a value not among them counts as the least', () => {
	const [log] = tables(page());
	const shown = (least: string) => tableShown(LOG, log, { text: '', least }).map(r => r.msg);
	// newestFirst first, as before
	assert.deepEqual(shown('debug'), ['odd one', 'Link flapping', 'link up', 'disk full', 'started']);
	assert.deepEqual(shown('notice'), ['Link flapping', 'disk full']);
	assert.deepEqual(shown('err'), ['disk full']);
	assert.deepEqual(tableStart(log), { text: '', least: 'debug' });
});

test('the filter: the text the columns show, any case, value or map\'s label; none without the key', () => {
	const [log, hosts] = tables(page());
	const shown = (text: string, least = 'debug') => tableShown(LOG, log, { text, least }).map(r => r.msg);
	assert.deepEqual(shown('link'), ['Link flapping', 'link up']);
	assert.deepEqual(shown('  ERROR '), ['disk full']);  // the map's label, as shown
	assert.deepEqual(shown('err'), ['disk full']);       // within "error"
	assert.deepEqual(shown('link', 'warn'), ['Link flapping']);
	// a bytes column: as it's shown
	assert.deepEqual(tableShown(HOSTS, hosts, { text: 'KiB' }).map(r => r.name), ['Laptop', 'phone10']);
	// typed text without a filter does nothing
	const { filter: _, ...noFilter } = log;
	assert.equal(tableShown(LOG, noFilter, { text: 'link' }).length, 5);
});

test('the filter\'s fields: only what the columns draw of those, a second line or a name looked up as drawn', () => {
	const lookup = { source: 'leases', key: 'ip', value: 'host' };
	const t = {
		type: 'table', source: 's', columns: [
			{ label: 'Host', field: 'name', format: 'text', sub: { field: 'ip', format: 'text' } },
			{ label: 'Via', field: 'gw', format: 'text', lookup },
			{ label: 'Bytes', field: 'bytes', format: 'bytes' },
		],
	} as unknown as Table;
	const rows: Row[] = [
		{ name: 'nas', ip: '10.0.0.2', gw: '10.0.0.1', [lookedField({ field: 'gw', lookup })]: 'router', bytes: '200' },
		{ name: 'phone', ip: '10.0.0.3', gw: '10.0.0.9', bytes: '5000' },
	];
	const shown = (text: string, fields?: string[]) => tableShown(rows, { ...t, filter: fields ? { fields } : {} }, { text }).map(r => r.name);
	assert.deepEqual(shown('10.0.0.3'), ['phone']);
	assert.deepEqual(shown('KiB'), ['phone']);
	// the value's field: not its second line's
	assert.deepEqual(shown('nas', ['name']), ['nas']);
	assert.deepEqual(shown('10.0.0', ['name']), []);
	// the second line's field: not the value's
	assert.deepEqual(shown('10.0.0.3', ['ip']), ['phone']);
	assert.deepEqual(shown('nas', ['ip']), []);
	// a name looked up, and the value it was found for
	assert.deepEqual(shown('ROUTER', ['gw']), ['nas']);
	assert.deepEqual(shown('10.0.0.9', ['gw']), ['phone']);
	assert.deepEqual(shown('router', ['name', 'ip']), []);
	// as drawn: a byte count formatted
	assert.deepEqual(shown('KiB', ['bytes']), ['phone']);
	assert.deepEqual(shown('KiB', ['name']), []);
});

test('the filter\'s fields: an ago second line keeps its reply\'s time', () => {
	const AT = new Date(2027, 0, 15, 12, 0, 0).getTime(); // local noon
	const t = { type: 'table', source: 's', columns: [{ label: 'Host', field: 'name', format: 'text', sub: { field: 'age', format: 'ago' } }] } as unknown as Table;
	const rows = stampReply([{ name: 'nas', age: '5' }, { name: 'phone', age: '3600' }], AT);
	const shown = (text: string, fields?: string[]) => tableShown(rows, { ...t, filter: fields ? { fields } : {} }, { text }).map(r => r.name);
	const drawn = new Date(AT - 5000).toLocaleTimeString();
	assert.deepEqual(shown(drawn, ['age']), ['nas']);
	assert.deepEqual(shown(drawn, ['name']), []);
	assert.deepEqual(shown('phone', ['age']), []);
});

test('the filter\'s fields: a rate drawn matches, a row with none doesn\'t', () => {
	const t = { type: 'table', source: 's', columns: [{ label: 'Name', field: 'name', format: 'text' }, { label: 'Rate', field: 'rx', format: 'bytes-rate', rate: { of: 'rxb' } }] } as unknown as Table;
	const rows: Row[] = [{ name: 'alpha', rx: '2048' }, { name: 'beta' }];
	const shown = (text: string, fields?: string[]) => tableShown(rows, { ...t, filter: fields ? { fields } : {} }, { text }).map(r => r.name);
	assert.deepEqual(shown('/s', ['rx']), ['alpha']);
	assert.deepEqual(shown('kib', ['rx']), ['alpha']);
	assert.deepEqual(shown('beta', ['rx']), []);
	assert.deepEqual(shown('beta', ['name']), ['beta']);
});

test('the filter\'s fields: a lookup column with its own second line, the value listed and not the second line', () => {
	const lookup = { source: 'leases', key: 'ip', value: 'host' };
	const t = { type: 'table', source: 's', columns: [{ label: 'Via', field: 'gw', format: 'text', lookup, sub: { field: 'note', format: 'text' } }] } as unknown as Table;
	const rows: Row[] = [
		{ gw: '10.0.0.1', note: 'uplink', [lookedField({ field: 'gw', lookup })]: 'router' },
		{ gw: '10.0.0.9', note: 'spare' },
	];
	const shown = (text: string, fields: string[]) => tableShown(rows, { ...t, filter: { fields } }, { text }).map(r => r.gw);
	assert.deepEqual(shown('router', ['gw']), ['10.0.0.1']);
	assert.deepEqual(shown('10.0.0.9', ['gw']), ['10.0.0.9']);
	assert.deepEqual(shown('uplink', ['gw']), []);
	assert.deepEqual(shown('uplink', ['note']), ['10.0.0.1']);
});

test('the filter\'s fields: a grouped table filters the rows before it groups them', () => {
	const [, , flows] = tables(page());
	const b = { ...flows, filter: { fields: ['host'] } } as Table;
	const grouped = tableShown(FLOWS, b, { text: 'LAP', grouped: true });
	assert.deepEqual(grouped.map(r => [r.host, r[GROUP_COUNT]]), [['laptop', '3']]);
	// a field not listed isn't matched, grouped or not
	assert.deepEqual(tableShown(FLOWS, b, { text: 'tcp', grouped: true }), []);
	assert.deepEqual(tableShown(FLOWS, { ...b, filter: { fields: ['proto'] } } as Table, { text: 'udp', grouped: true }).map(r => r.host), ['phone']);
});

test('the filter\'s fields: each one a column or its second line draws, each once; an older client\'s key left out', () => {
	refused('tables.json', withTable(t => t.filter = { fields: ['nope'] }), /filter\.fields\[0\]: “nope” isn't drawn by any of the table's columns/);
	refused('tables.json', withTable(t => t.filter = { fields: [] }), /filter\.fields/);
	const [log] = tables(page());
	const field = log.columns[0].field;
	refused('tables.json', withTable(t => t.filter = { fields: [field, field] }), /filter\.fields: a field twice/);
	assert.deepEqual(tables(menuPage('tables.json', JSON.stringify(withTable(t => t.filter = { placeholder: 'Find', fields: [field] }))))[0].filter, { placeholder: 'Find', fields: [field] });
	leftOut('tables.json', withTable(t => t.filter = { fields: [field], regex: true }), /filter: unknown key “regex”/);
});

test('the sort: numbers by value largest first, text as shown A to Z with digits in order; empty last; ties as listed', () => {
	const [, hosts] = tables(page());
	const by = (sort: { column: number; descending: boolean } | undefined) => tableShown(HOSTS, hosts, { text: '', sort }).map(r => r.name);
	assert.deepEqual(tableStart(hosts), { text: '', sort: { column: 1, descending: true } });
	assert.deepEqual(by({ column: 1, descending: true }), ['Laptop', 'phone10', 'printer', 'phone9', 'nas']);
	assert.deepEqual(by({ column: 1, descending: false }), ['phone9', 'printer', 'Laptop', 'phone10', 'nas']);
	assert.deepEqual(by({ column: 0, descending: false }), ['Laptop', 'nas', 'phone9', 'phone10', 'printer']);
	assert.deepEqual(by({ column: 0, descending: true }), ['printer', 'phone10', 'phone9', 'nas', 'Laptop']);
	assert.deepEqual(by(undefined), HOSTS.map(h => h.name));
	// a click: its first way, the other, as listed; another column starts over
	const c = (sort?: { column: number; descending: boolean }) => ({ text: '', sort });
	assert.deepEqual(nextSort(hosts, c(), 0), { column: 0, descending: false });
	assert.deepEqual(nextSort(hosts, c({ column: 0, descending: false }), 0), { column: 0, descending: true });
	assert.equal(nextSort(hosts, c({ column: 0, descending: true }), 0), undefined);
	assert.deepEqual(nextSort(hosts, c({ column: 0, descending: true }), 1), { column: 1, descending: true });
	assert.equal(nextSort(hosts, c({ column: 1, descending: false }), 1), undefined);
	// the terminal's key: each column in turn, then as listed
	assert.deepEqual(cycleSort(hosts, c()), { column: 0, descending: false });
	assert.deepEqual(cycleSort(hosts, c({ column: 0, descending: true })), { column: 1, descending: true });
	assert.equal(cycleSort(hosts, c({ column: 1, descending: true })), undefined);
	// the select where the headings don't show
	assert.deepEqual(sortChoices(hosts, c()), [['', AS_LISTED()], ['0+', 'Name, A to Z'], ['0-', 'Name, Z to A'], ['1+', 'Bytes, smallest first'], ['1-', 'Bytes, largest first']]);
	assert.deepEqual(sortOf(hosts, sortValue({ column: 1, descending: true }), c()), { column: 1, descending: true });
	assert.equal(sortOf(hosts, '2+', c()), undefined);
	assert.equal(sortOf(hosts, '', c()), undefined);
});

test('the sort: no value last either way, however the column says it (a signal of 0, an empty text)', () => {
	const table = (column: object) => ({ type: 'table', source: 's', columns: [column], sort: {}, limit: 10 }) as unknown as Table;
	const order = (b: Table, rows: object[], descending: boolean, field: string) =>
		tableShown(rows as never, b, { text: '', sort: { column: 0, descending } }).map(r => r[field]);
	const sig = table({ label: 'Signal', field: 'dbm', format: 'signal' });
	const readings = [{ dbm: '-40' }, { dbm: '0' }, { dbm: '-70' }, { dbm: '' }];
	assert.deepEqual(order(sig, readings, true, 'dbm'), ['-40', '-70', '0', '']);
	assert.deepEqual(order(sig, readings, false, 'dbm'), ['-70', '-40', '0', '']);
	const never = table({ label: 'Seen', field: 'n', empty: 'never' });
	const seen = [{ n: 'b' }, { n: '' }, { n: 'a' }];
	assert.deepEqual(order(never, seen, false, 'n'), ['a', 'b', '']);
	assert.deepEqual(order(never, seen, true, 'n'), ['b', 'a', '']);
});

test('the sort: numbers shown the same are ties, in the source\'s order however their values differ (a rate\'s 0.2% and 0.4%), so a poll doesn\'t swap them', () => {
	const b = { type: 'table', source: 's', columns: [{ label: 'CPU', field: 'cpu', format: 'percent' }], sort: {}, limit: 10 } as unknown as Table;
	const order = (rows: object[], descending: boolean) => tableShown(rows as never, b, { text: '', sort: { column: 0, descending } }).map(r => r.pid);
	const poll1 = [{ pid: '1', cpu: '0.2' }, { pid: '2', cpu: '0.4' }, { pid: '3', cpu: '3' }, { pid: '4', cpu: '0.1' }];
	const poll2 = [{ pid: '1', cpu: '0.4' }, { pid: '2', cpu: '0.1' }, { pid: '3', cpu: '2.6' }, { pid: '4', cpu: '0.3' }];
	assert.deepEqual(order(poll1, true), ['3', '1', '2', '4']);
	assert.deepEqual(order(poll2, true), ['3', '1', '2', '4']);
	assert.deepEqual(order(poll1, false), ['1', '2', '4', '3']);
	// shown apart: by value
	assert.deepEqual(order([{ pid: '1', cpu: '0.4' }, { pid: '2', cpu: '0.6' }], true), ['2', '1']);
	// a number whole as it is, a priority by severity, a time by its second: no shown text needed
	const col = (format: string, extra: object = {}) => ({ type: 'table', source: 's', columns: [{ label: 'C', field: 'c', format, ...extra }], sort: {}, limit: 10 }) as unknown as Table;
	const by = (t: Table, vals: string[], descending = false) => tableShown(vals.map((c, i) => ({ pid: String(i), c })) as never, t, { text: '', sort: { column: 0, descending } }).map(r => r.c);
	assert.deepEqual(by(col('number'), ['0.4', '0.2', '0.3']), ['0.2', '0.3', '0.4']);
	assert.deepEqual(by(col('time'), ['1700000000.9', '1700000000.1', '1700000001']), ['1700000000.9', '1700000000.1', '1700000001']);
	assert.deepEqual(by(col('time-ms'), ['1700000000900', '1700000000100', '1700000002000']), ['1700000000900', '1700000000100', '1700000002000']);
	// where a map names a value, or it shows as no text, shown-equal isn't a tie (it wouldn't be one order)
	const off = col('number', { map: { 0: 'Off', 2: 'Off' } });
	assert.deepEqual(by(off, ['2', '1', '0']), by(off, ['2', '0', '1']));
	const mapped = col('percent', { map: { 0: 'Off', 2: 'Off' } });
	assert.deepEqual(by(mapped, ['2', '1', '0']), by(mapped, ['2', '0', '1']));
	assert.deepEqual(by(mapped, ['2', '1', '0']), ['0', '1', '2']);
	// a value that shows as no plain text (each alike): by value
	assert.deepEqual(by(col('percent'), ['2\n', '0\n', '1\n']), ['0\n', '1\n', '2\n']);
	// a mapped value between two shown the same (0.6 and 1.4, both "1%"):
	// by value, whatever the source's order, one order either way
	const one = col('percent', { map: { 1: 'One' } });
	for (const vals of [['1.4', '1', '0.6'], ['0.6', '1.4', '1'], ['1', '0.6', '1.4'], ['1.4', '0.6', '1']]) {
		assert.deepEqual(by(one, vals), ['0.6', '1', '1.4'], vals.join());
		assert.deepEqual(by(one, vals, true), ['1.4', '1', '0.6'], vals.join());
	}
	// next to each other, shown the same: the source's order still
	assert.deepEqual(by(one, ['1.4', '1', '0.8', '0.6']), ['0.8', '0.6', '1', '1.4']);
});

test('rowKeys: a row\'s own, with its place among the same', () => {
	const rows = [{ a: '1' }, { a: '2' }, { a: '1' }];
	const keys = rowKeys(rows);
	assert.equal(new Set(keys).size, 3);
	// the other row keeps its key when the rows change order or one goes
	assert.equal(rowKeys([rows[1]])[0], keys[1]);
	assert.equal(rowKeys([rows[1], rows[0]])[1], keys[0]);
});

test('the view: what\'s said of a filter that leaves rows out, or all of them', () => {
	const [log, hosts] = tables(page());
	const v = tableView(LOG, log, { text: 'link', least: 'debug' });
	assert.equal(v.summary, '2 of 5 rows');
	assert.equal(v.none, undefined);
	assert.deepEqual(v.least, { label: 'Severity', choices: log.least!.values });
	const none = tableView(LOG, log, { text: 'nothing like it', least: 'debug' });
	assert.equal(none.none, NOTHING_MATCHES());
	assert.equal(tableView(LOG, log, { text: '', least: 'debug' }).summary, undefined);
	assert.equal(tableView([], log, { text: 'x' }).none, undefined); // no rows at all: the block's empty
	const h = tableView(HOSTS, hosts, tableStart(hosts));
	assert.equal(h.sorted(1), 'descending');
	assert.equal(h.sorted(0), undefined);
});

// --- totals per group

test('groupBy: as checked; older definitions without it', () => {
	const [log, , flows] = tables(page());
	assert.deepEqual(flows.groupBy, { field: 'host', label: 'Per host', sum: ['sent', 'rate'], count: 'Flows', grouped: true });
	assert.equal(log.groupBy, undefined);
	assert.equal(tableStart(log).grouped, undefined);
	assert.equal(tableStart(flows).grouped, true);
	// off at first unless grouped
	const off = menuPage('tables.json', withTable(t => (t.groupBy = { field: 'host', label: 'Per host', count: 'Flows' }), 2));
	assert.deepEqual(tables(off)[2].groupBy, { field: 'host', label: 'Per host', sum: [], count: 'Flows', grouped: false });
});

test('the checker: a bad groupBy refused, naming the place; a card\'s left out', () => {
	const g = (groupBy: unknown) => withTable(t => (t.groupBy = groupBy), 2);
	refused('tables.json', g('host'), /blocks\[2\]\.groupBy: not an object/);
	refused('tables.json', g({ field: 'nope', label: 'L', count: 'N' }), /blocks\[2\]\.groupBy\.field: “nope” isn't one of the table's columns/);
	refused('tables.json', g({ field: 'host', count: 'N' }), /blocks\[2\]\.groupBy: “label” is missing/);
	refused('tables.json', g({ field: 'host', label: 'L' }), /blocks\[2\]\.groupBy: nothing to total \(neither sum nor count\)/);
	refused('tables.json', g({ field: 'host', label: 'L', sum: [] }), /blocks\[2\]\.groupBy\.sum: fewer than 1/);
	refused('tables.json', g({ field: 'host', label: 'L', sum: ['proto'] }), /groupBy\.sum\[0\]: “proto” is a column of a format not summed/);
	refused('tables.json', g({ field: 'host', label: 'L', sum: ['mac'] }), /groupBy\.sum\[0\]: “mac” isn't one of the table's columns/);
	refused('tables.json', g({ field: 'port', label: 'L', sum: ['port'] }), /groupBy\.sum\[0\]: “port” is the field grouped by/);
	refused('tables.json', g({ field: 'host', label: 'L', sum: ['sent', 'sent'] }), /groupBy\.sum: a field twice/);
	refused('tables.json', g({ field: 'host', label: 'L', count: 'N', grouped: 'yes' }), /groupBy\.grouped: not true or false/);
	leftOut('tables.json', g({ field: 'host', label: 'L', count: 'N', top: 5 }), /groupBy: unknown key “top”/);
	// a summed field that's a column's second line: of a summed format too
	const subOf = (sub: object) => withTable(t => {
		(t.columns as { sub?: object }[])[2].sub = sub;
		t.groupBy = { field: 'host', label: 'L', sum: ['sent'], count: 'N' };
	}, 2);
	refused('tables.json', subOf({ field: 'sent' }), /groupBy\.sum\[0\]: “sent” is also a column's second line of a format not summed/);
	refused('tables.json', subOf({ field: 'sent', format: 'bytes', map: { 1: 'one' } }), /“sent” is also a column's second line of a format not summed/);
	assert.ok(checkDefinition('tables.json', subOf({ field: 'sent', format: 'bytes' })).ok);
	// a mapped number names something: not summed
	const mapped = withTable(t => {
		(t.columns as { map?: object }[])[3].map = { 0: 'none' };
		t.groupBy = { field: 'host', label: 'L', sum: ['sent'] };
	}, 2);
	refused('tables.json', mapped, /“sent” is a column of a format not summed/);
	const r = checkDefinition('tables.json', {
		sewr: 2, id: 'tables',
		sources: { log: { object: 'tables-sewr', method: 'get_log', parse: { as: 'json' } } },
		contribute: [{ slot: 'status.card', id: 'log', title: 'Log', blocks: [{ type: 'table', source: 'log', columns: [{ label: 'M', field: 'msg' }], groupBy: { field: 'msg', label: 'L', count: 'N' } }] }],
	});
	assert.match(String(r.ok ? r.def.contributions[0].left : r.error), /a card's table has no totals per group/);
});

test('groupRows: a row per value, as first seen; the sum\'s fields summed, others the value all share, the count', () => {
	const [, , flows] = tables(page());
	// (rows with no prototype: a field named like Object.prototype's keys is never read from it)
	assert.deepEqual(groupRows(FLOWS, flows).map(r => ({ ...r })), [
		// (the mac differs: none; the port too; a rate not a number left out of the sum)
		{ host: 'laptop', proto: 'tcp', sent: '4000', rate: '0.3', [GROUP_COUNT]: '3' },
		{ host: 'phone', mac: 'bb', port: '53', proto: 'udp', sent: '50', rate: '0.2', [GROUP_COUNT]: '1' },
		// (no number to sum: none)
		{ host: 'nas', mac: 'dd', port: '445', proto: 'tcp', [GROUP_COUNT]: '1' },
	]);
	// only the columns' fields
	assert.deepEqual(Object.keys(groupRows([{ host: 'a', other: 'x' }], flows)[0]).sort(), [GROUP_COUNT, 'host'].sort());
	// rows without the field: one group of them
	assert.deepEqual(groupRows([{ sent: '1' }, { host: '', sent: '2' }], flows).map(r => [r.host, r.sent]), [[undefined, '3']]);
	// no groupBy: as they are
	const [log] = tables(page());
	assert.equal(groupRows(LOG, log), LOG);
});

test('grouped: after the least and the filter (the totals of the rows that match), then sorted, the count a column', () => {
	const [, , flows] = tables(page());
	const c = tableStart(flows);
	assert.deepEqual(tableColumns(flows, c).map(x => x.label), ['Host', 'Port', 'Proto', 'Sent', 'Rate', 'Flows']);
	assert.deepEqual(tableColumns(flows, { ...c, grouped: false }).map(x => x.label), ['Host', 'Port', 'Proto', 'Sent', 'Rate']);
	// sent, largest first; no sum last
	assert.deepEqual(tableShown(FLOWS, flows, c).map(r => r.host), ['laptop', 'phone', 'nas']);
	// the filter first: laptop's tcp flows on 443 and 80 only ("4" in 443 and 445, "80")
	const f = tableShown(FLOWS, flows, { ...c, text: '4' });
	assert.deepEqual(f.map(r => [r.host, r.sent, r[GROUP_COUNT]]), [['laptop', '1000', '1'], ['nas', undefined, '1']]);
	// by the count, largest first
	const byCount = { ...c, sort: { column: 5, descending: true } };
	assert.deepEqual(tableShown(FLOWS, flows, byCount).map(r => r.host), ['laptop', 'phone', 'nas']);
	assert.deepEqual(sortChoices(flows, c).at(-1), ['5-', 'Flows, largest first']);
	assert.deepEqual(sortOf(flows, '5-', c), { column: 5, descending: true });
	assert.equal(sortOf(flows, '5-', { ...c, grouped: false }), undefined);
	assert.deepEqual(cycleSort(flows, { ...c, sort: { column: 4, descending: true } }), { column: 5, descending: true });
	assert.equal(cycleSort(flows, { ...c, grouped: false, sort: { column: 4, descending: true } }), undefined);
	assert.deepEqual(nextSort(flows, c, 5), { column: 5, descending: true });
	// not grouped: the sort by the count dropped; another kept
	const { sort: _, ...unsorted } = c;
	assert.deepEqual(choiceWith(flows, byCount, { grouped: false }), { ...unsorted, grouped: false });
	assert.deepEqual(choiceWith(flows, c, { grouped: false }), { ...c, grouped: false });
	// the view: groups shown, rows counted in what's said
	const v = tableView(FLOWS, flows, { ...c, text: '4' });
	assert.equal(v.rows.length, 2);
	assert.equal(v.summary, '2 of 5 rows');
	// rows counted, not groups
	const tcp = tableView(FLOWS, flows, { ...c, text: 'tcp' });
	assert.equal(tcp.rows.length, 2);
	assert.equal(tcp.summary, '4 of 5 rows');
	assert.deepEqual(v.group, { label: 'Per host', on: true });
	assert.equal(v.columns.at(-1)!.field, GROUP_COUNT);
	assert.equal(v.sorted(3), 'descending');
	const plain = tableView(FLOWS, flows, { ...c, grouped: false });
	assert.equal(plain.rows.length, 5);
	assert.deepEqual(plain.group, { label: 'Per host', on: false });
	assert.equal(plain.columns.length, 5);
});

// --- the page's data: the choice kept by table, values per row for the rows shown

const flush = async () => {
	for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};
function pageData(hosts: object[]) {
	const p = page();
	const calls: FakeCall[] = [];
	const r = endpoint(c => {
		calls.push(c);
		if (c.method === 'get_log') return { result: [0, { lines: LOG }] };
		if (c.method === 'get_hosts') return { result: [0, { hosts }] };
		if (c.method === 'get_host') return { result: [0, { seen: `seen ${(c.params as { name: string }).name}` }] };
		if (c.method === 'get_flows') return { result: [0, { flows: FLOWS }] };
		if (c.method === 'get_flow') return { result: [0, { app: `app ${(c.params as { port: string }).port}` }] };
		return undefined;
	});
	const d = new PluginPageData(r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])));
	return { p, d, calls };
}

test('the page\'s data: a choice per table; values per row asked for the rows shown, the first 32, as sorted and filtered', async () => {
	const many = Array.from({ length: 40 }, (_, i) => ({ name: `h${i}`, bytes: String(i) }));
	const { p, d, calls } = pageData(many);
	d.start();
	await flush();
	const [log, hosts] = tables(p);
	const asked = () => calls.filter(c => c.method === 'get_host').map(c => (c.params as { name: string }).name);
	// largest first: h39 … h8 asked, not h0 … h7
	assert.equal(asked().length, 32);
	assert.ok(asked().includes('h39') && !asked().includes('h7'));
	assert.deepEqual(d.tableChoice(hosts), tableStart(hosts));
	assert.deepEqual(d.tableChoice(log), tableStart(log));
	d.chooseTable(hosts, { text: 'h1' });
	await flush();
	// h1, h10 … h19: those not asked yet are now (h1 only)
	assert.deepEqual(asked().slice(32), ['h1']);
	assert.equal(d.tableChoice(hosts).text, 'h1');
	assert.deepEqual(d.tableChoice(hosts).sort, { column: 1, descending: true });
	assert.equal(d.tableChoice(log).text, '');
	assert.deepEqual(d.tableOf(hosts, d.rows('hosts')!).rows.map(r => r.name), ['h19', 'h18', 'h17', 'h16', 'h15', 'h14', 'h13', 'h12', 'h11', 'h10', 'h1']);
	// as listed: h0 … h7 asked
	d.chooseTable(hosts, { text: '', sort: undefined });
	await flush();
	assert.deepEqual(asked().slice(33).sort(), ['h0', 'h2', 'h3', 'h4', 'h5', 'h6', 'h7'].sort());
	d.stop();
});

test('the page\'s data: two choices in a row don\'t ask a row twice', async () => {
	const many = Array.from({ length: 40 }, (_, i) => ({ name: `h${i}`, bytes: String(i) }));
	const { p, d, calls } = pageData(many);
	d.start();
	await flush();
	const [, hosts] = tables(p);
	const asked = () => calls.filter(c => c.method === 'get_host').map(c => (c.params as { name: string }).name);
	assert.equal(asked().length, 32);
	// as listed: h0 … h7 are new, then a filter keeping them while they're on their way
	d.chooseTable(hosts, { sort: undefined });
	d.chooseTable(hosts, { text: 'h' });
	await flush();
	assert.equal(asked().length, 40);
	assert.equal(new Set(asked()).size, 40);
	d.stop();
});

test('the page\'s data: a group\'s rows have no values asked; ungrouped, the rows\' are', async () => {
	const { p, d, calls } = pageData([]);
	d.start();
	await flush();
	const [, , flows] = tables(p);
	const asked = () => calls.filter(c => c.method === 'get_flow').map(c => (c.params as { port: string }).port);
	assert.deepEqual(asked(), []);
	assert.deepEqual(d.tableOf(flows, d.rows('flows')!).rows.map(r => r.host), ['laptop', 'phone', 'nas']);
	d.chooseTable(flows, { grouped: false });
	await flush();
	assert.deepEqual(asked().sort(), FLOWS.map(f => f.port).sort());
	assert.equal(d.tableOf(flows, d.rows('flows')!).rows.length, 5);
	// a sort by the count, then not grouped: dropped
	d.chooseTable(flows, { grouped: true, sort: { column: 5, descending: true } });
	d.chooseTable(flows, { grouped: false });
	assert.equal(d.tableChoice(flows).sort, undefined);
	d.stop();
});

// a flows table with a port and its protocol as a second line
const portTable = (extra: object = {}) => ({
	type: 'table', source: 's', newestFirst: false, limit: 50, columns: [{ label: 'Host', field: 'host', format: 'text' }, { label: 'Port', field: 'port', format: 'text', sub: { field: 'proto', format: 'text' }, ...extra }],
	groupBy: { field: 'host', label: 'G', sum: [], count: 'N', grouped: true },
}) as unknown as Table;

test('grouped: a column the group\'s rows disagree on shows nothing, not its second line or empty text', () => {
	for (const extra of [{}, { empty: 'any' }]) {
		const b = portTable(extra);
		const c = tableStart(b);
		const [g] = groupRows([{ host: 'a', port: '443', proto: 'tcp' }, { host: 'a', port: '80', proto: 'tcp' }], b);
		assert.deepEqual(cellText(tableColumns(b, c)[1], g), {});
		// not grouped: the fallbacks stay
		assert.deepEqual(cellText(tableColumns(b, { ...c, grouped: false })[1], { proto: 'tcp' }), { main: 'tcp' });
	}
	// the rows agree: shown
	const b = portTable();
	const [g] = groupRows([{ host: 'a', port: '80', proto: 'tcp' }, { host: 'a', port: '80', proto: 'tcp' }], b);
	assert.deepEqual(cellText(tableColumns(b, tableStart(b))[1], g), { main: '80', sub: 'tcp' });
});

test('groupRows: sums without fractions of large integers or of rates', () => {
	const [, , flows] = tables(page());
	const sum = (...xs: string[]) => groupRows(xs.map(sent => ({ host: 'a', sent })), flows)[0].sent;
	assert.equal(sum('700000000000', '613217439350'), '1313217439350');
	assert.equal(sum('0.1', '0.2'), '0.3');
});

test('rowKeys: grouped, a group\'s value, the same as its sums change', () => {
	const a = rowKeys([{ host: 'a', sent: '1' }, { host: 'b', sent: '2' }], 'host');
	const b = rowKeys([{ host: 'b', sent: '5' }, { host: 'a', sent: '9' }], 'host');
	assert.equal(a[0], b[1]);
	assert.equal(a[1], b[0]);
	assert.notEqual(a[0], a[1]);
});

test('the page\'s data: grouping turned off asks the rows\' values again', async () => {
	const { p, d, calls } = pageData([]);
	d.start();
	await flush();
	const [, , flows] = tables(p);
	const asked = () => calls.filter(c => c.method === 'get_flow').length;
	d.chooseTable(flows, { grouped: false });
	await flush();
	assert.equal(asked(), 5);
	d.chooseTable(flows, { grouped: true });
	await flush();
	assert.equal(asked(), 5);
	d.chooseTable(flows, { grouped: false });
	await flush();
	assert.equal(asked(), 10);
	// a filter, not a change of grouping: only what's new
	d.chooseTable(flows, { text: 'tcp' });
	await flush();
	assert.equal(asked(), 10);
	d.stop();
});

// step 8 item 2: a row's state, as a tile's
test('a row\'s state: as a tile\'s (problem, warning, any value not in ok), on a card too; a map refused as a key the client doesn\'t know', () => {
	const t = (state: object) => tables(menuPage('tables.json', JSON.stringify(withTable(x => x.state = state))))[0];
	const log = t({ field: 'level', problem: ['err'], warning: ['warn'] });
	assert.deepEqual(log.state, { field: 'level', problem: ['err'], warning: ['warn'] });
	assert.deepEqual(LOG.map(r => rowSeverity(log, r)), [undefined, 'problem', undefined, 'warning', undefined]);
	// with ok: any other value a warning; no value none
	const ok = t({ field: 'level', ok: ['debug', 'info'], problem: ['err'] });
	assert.deepEqual([...LOG, { msg: 'no level' }].map(r => rowSeverity(ok, r)), [undefined, 'problem', undefined, 'warning', 'warning', undefined]);
	// the same row the same severity as a tile's state on it (pluginTile)
	const tileOf = (state: NonNullable<Table['state']>, r: Row) => pluginTile({ type: 'tile', title: 'T', source: 's', row: 'first', value: { field: 'level' }, state } as Extract<Block, { type: 'tile' }>, [r], [], {}).state?.severity;
	for (const r of [...LOG, { msg: 'no level' }]) assert.equal(rowSeverity(ok, r), tileOf(ok.state!, r));
	for (const r of LOG) assert.equal(rowSeverity(log, r), tileOf(log.state!, r));
	// a value in both problem and warning: the problem
	const both = t({ field: 'level', problem: ['err'], warning: ['err', 'warn'] });
	assert.equal(rowSeverity(both, LOG[1]), 'problem');
	assert.equal(rowSeverity(both, LOG[3]), 'warning');
	assert.equal(tileOf(both.state!, LOG[1]), 'problem');
	// none: no state
	assert.equal(rowSeverity(tables(page())[0], LOG[1]), undefined);
	const bad = (state: unknown) => withTable(x => x.state = state);
	refused('tables.json', bad({ problem: ['err'] }), /state/);
	refused('tables.json', bad({ field: 'level', problem: 'err' }), /state\.problem: not a list/);
	leftOut('tables.json', bad({ field: 'level', problem: ['err'], map: { err: 'Error' } }), /state/);
	const card = checkDefinition('tables.json', {
		sewr: 2, id: 'tables',
		sources: { log: { object: 'tables-sewr', method: 'get_log', parse: { as: 'json' } } },
		contribute: [{ slot: 'status.card', id: 'log', title: 'Log', blocks: [{ type: 'table', source: 'log', columns: [{ label: 'M', field: 'msg' }], state: { field: 'level', problem: ['err'] } }] }],
	});
	assert.ok(card.ok && card.def.contributions[0].left === undefined);
});

test('a row\'s state grouped: the group\'s when the field is a column all its rows agree on, else none', () => {
	const [, , flows] = tables(page());
	const marked = { ...flows, state: { field: 'proto', warning: ['udp'] } };
	const rows: Row[] = [{ host: 'a', proto: 'udp', sent: '1' }, { host: 'a', proto: 'udp', sent: '2' }, { host: 'b', proto: 'udp' }, { host: 'b', proto: 'tcp' }];
	assert.deepEqual(groupRows(rows, marked).map(r => rowSeverity(marked, r)), ['warning', undefined]);
	// a field no column has: never on a group's row
	const other = { ...flows, state: { field: 'kind', warning: ['x'] } };
	assert.deepEqual(groupRows(rows.map(r => ({ ...r, kind: 'x' })), other).map(r => rowSeverity(other, r)), [undefined, undefined]);
});

test('a table\'s long columns: those whose values (or second lines) run past LONG_CELL in the rows shown; the rest kept whole', () => {
	const columns: Item[] = [{ label: 'Time', field: 'time', format: 'text' }, { label: 'Level', field: 'level', format: 'text' }, { label: 'Message', field: 'msg', format: 'text', sub: { field: 'note', format: 'text' } }, { label: 'PID', field: 'pid', format: 'number' }];
	const rows = [
		{ time: '2:41:04 PM', level: 'daemon.info', msg: 'short', pid: '1001' },
		{ time: '2:41:05 PM', level: 'kern.debug', msg: 'ok', note: 'a second line longer than the limit', pid: '2' },
	] as Row[];
	assert.deepEqual(longColumns(columns, rows), [false, false, true, false]);
	assert.deepEqual(longColumns(columns, [{ ...rows[0], msg: 'x'.repeat(LONG_CELL) } as Row]), [false, false, false, false]);
	assert.deepEqual(longColumns(columns, []), [false, false, false, false]);
});
