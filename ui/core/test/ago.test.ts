// The format ago (docs/extensions.md, step 8 item 3): a number of seconds
// before the reply its row came in, drawn as a time on this client's
// clock, when that reply came less the seconds, as the Kernel log's times.
// The reply's time is the row's (replyRows stamps it), so a row keeps its
// time however often it's drawn; a copy of a row (a value looked up, a
// group's row) keeps it; the sort is by the time shown and the filter
// matches its text.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatValue, keyedRows, replyAt } from '../src/format-value.ts';
import { lookedField, lookedUp } from '../src/lookup.ts';
import { agoFields, allBlocks, type Block, replyRows, type Row, type Source } from '../src/plugin-page.ts';
import { cellText, groupRows, pluginTile, rowKeys, tableShown, tableStart } from '../src/views/plugin-page.ts';
import { menuPage } from './ext-helpers.ts';

const AT = new Date(2027, 0, 15, 12, 0, 0).getTime(); // when the reply came (ms): local noon, so a few minutes either way is its day
// a time as it is drawn: of day on the reply's day (AT's), else date and time
const time = (ms: number) => (new Date(ms).toDateString() === new Date(AT).toDateString() ? new Date(ms).toLocaleTimeString() : new Date(ms).toLocaleString());

const PAGE = menuPage('ago.json', {
	sewr: 2, id: 'ago',
	sources: {
		seen: { object: 'ago-sewr', method: 'get_seen', parse: { as: 'json', path: ['hosts'] }, poll: 10 },
		names: { object: 'ago-sewr', method: 'get_names', parse: { as: 'json', path: ['names'] } },
	},
	contribute: [{
		slot: 'menu', title: 'Seen',
		blocks: [
			{
				type: 'table', source: 'seen',
				columns: [
					{ label: 'Host', field: 'host', lookup: { source: 'names', key: 'host', value: 'name' } },
					{ label: 'Seen', field: 'ago', format: 'ago', sub: { field: 'ago', format: 'seconds', prefix: 'ago' } },
					{ label: 'Bytes', field: 'bytes', format: 'bytes' },
					{ label: 'Group', field: 'group' },
				],
				filter: true, sort: true, groupBy: { field: 'group', label: 'Per group', sum: ['bytes'] },
			},
			{ type: 'tile', title: 'Last', source: 'seen', value: { field: 'ago', format: 'ago' } },
		],
	}],
});
type Table = Extract<Block, { type: 'table' }>;
type Tile = Extract<Block, { type: 'tile' }>;
const [table, tile] = allBlocks(PAGE.blocks) as [Table, Tile];
const seen = PAGE.sources.get('seen') as Source;
const HOSTS = [
	{ host: 'laptop', ago: 5, bytes: 100, group: 'a' },
	{ host: 'phone', ago: 120.5, bytes: 200, group: 'b' },
	{ host: 'tv', ago: 0, bytes: 300, group: 'a' },
	{ host: 'nas', ago: 'soon', bytes: 400, group: 'b' },
];
const rows = (at = AT) => replyRows(seen, { hosts: HOSTS }, at);
const main = (r: Row) => cellText(table.columns[1], r).main;

test('ago: the reply\'s time less the seconds, on this client\'s clock, as a time is shown', () => {
	const rs = rows();
	assert.ok(rs.every(r => replyAt(r) === AT));
	assert.deepEqual(rs.map(main), [time(AT - 5000), time(AT - 120_500), time(AT), 'soon']);
	// its second line, the seconds as they came
	assert.equal(cellText(table.columns[1], rs[0]).sub, 'ago 5s');
	// no reply's time (a row made otherwise): the value as it is
	assert.equal(formatValue('5', 'ago'), '5');
	assert.equal(main(Object.assign(Object.create(null), { ago: '5' })), '5');
});

test('ago: a row keeps its time across redraws, whatever the clock says now; the next reply has its own', () => {
	const rs = rows();
	const first = rs.map(main);
	assert.deepEqual(first.slice(0, 3), [time(AT - 5000), time(AT - 120_500), time(AT)]);
	assert.deepEqual(rs.map(main), first);
	assert.deepEqual(tableShown(rs, table, tableStart(table)).map(main), first);
	// (a reply ten minutes on, the same seconds: ten minutes later)
	assert.deepEqual(rows(AT + 600_000).map(main).slice(0, 3), [time(AT + 595_000), time(AT + 479_500), time(AT + 600_000)]);
});

test('ago: the time of day on the reply\'s local day, date and time on the day before or after', () => {
	const H = 3600; // (the reply is at noon: 13 h is the day before, -13 h the day after)
	assert.equal(formatValue('5', 'ago', undefined, AT), new Date(AT - 5000).toLocaleTimeString());
	assert.equal(formatValue(String(11 * H), 'ago', undefined, AT), new Date(AT - 11 * H * 1000).toLocaleTimeString());
	assert.equal(formatValue(String(13 * H), 'ago', undefined, AT), new Date(AT - 13 * H * 1000).toLocaleString());
	assert.equal(formatValue(String(-11 * H), 'ago', undefined, AT), new Date(AT + 11 * H * 1000).toLocaleTimeString());
	assert.equal(formatValue(String(-13 * H), 'ago', undefined, AT), new Date(AT + 13 * H * 1000).toLocaleString());
	// the day before is not the time of day
	assert.notEqual(formatValue(String(13 * H), 'ago', undefined, AT), new Date(AT - 13 * H * 1000).toLocaleTimeString());
	assert.notEqual(formatValue(String(-13 * H), 'ago', undefined, AT), new Date(AT + 13 * H * 1000).toLocaleTimeString());
});

test('ago: an age too big for a date is shown as it is', () => {
	assert.equal(formatValue('1e300', 'ago', undefined, AT), '1e300');
	assert.equal(formatValue('-1e300', 'ago', undefined, AT), '-1e300');
});

test('ago: rows are keyed by the time shown, not the age: a poll on with ages grown by the time between keys the same; a line whose time changed differently, not', () => {
	const ago = new Set(agoFields(PAGE.blocks).get('seen'));
	assert.deepEqual([...ago], ['ago']);
	const polled = (at: number, grown: number) => replyRows(seen, { hosts: HOSTS.map(h => (typeof h.ago === 'number' ? { ...h, ago: h.ago + grown } : h)) }, at);
	const keys = (rs: Row[]) => rowKeys(rs, undefined, undefined, ago);
	assert.deepEqual(keys(polled(AT + 10_000, 10)), keys(polled(AT, 0)));
	assert.equal(JSON.stringify(keyedRows(polled(AT + 10_000, 10), ago)), JSON.stringify(keyedRows(polled(AT, 0), ago)));
	// without the fields, the ages themselves: every row new
	assert.notDeepEqual(rowKeys(polled(AT + 10_000, 10)), rowKeys(polled(AT, 0)));
	// a line's time really changed (its age grew by more than the time between)
	const later = polled(AT + 10_000, 10);
	const other = replyRows(seen, { hosts: HOSTS.map((h, i) => (i === 0 ? { ...h, ago: 30 } : { ...h, ago: typeof h.ago === 'number' ? h.ago + 10 : h.ago })) }, AT + 10_000);
	const [a, b] = [keys(later), keys(other)];
	assert.notEqual(a[0], b[0]);
	assert.deepEqual(a.slice(1), b.slice(1));
	assert.notEqual(JSON.stringify(keyedRows(later, ago)), JSON.stringify(keyedRows(other, ago)));
});

test('ago: sorted by the time shown (newest first at first), not by the seconds; the filter matches its text', () => {
	const rs = rows();
	const hosts = (sort: { column: number; descending: boolean }) => tableShown(rs, table, { text: '', sort }).map(r => r.host);
	assert.deepEqual(hosts({ column: 1, descending: true }), ['tv', 'laptop', 'phone', 'nas']);
	assert.deepEqual(hosts({ column: 1, descending: false }), ['phone', 'laptop', 'tv', 'nas']);
	const shown = time(AT - 120_500);
	assert.deepEqual(tableShown(rs, table, { text: shown.toUpperCase() }).map(r => r.host), ['phone']);
});

test('ago: a value looked up and a group\'s row keep their row\'s reply time', () => {
	const rs = rows();
	const names = replyRows(PAGE.sources.get('names')!, { names: [{ host: 'laptop', name: 'Work laptop' }] }, AT - 3_600_000);
	const looked = lookedUp(rs, table.columns, s => (s === 'names' ? names : undefined));
	assert.equal(looked[0][lookedField(table.columns[0])], 'Work laptop');
	assert.notEqual(looked[0], rs[0]);
	// (the row's own reply's, not the names')
	assert.equal(main(looked[0]), time(AT - 5000));
	// grouped: the ago the group's rows share (none where they differ), with their reply's time
	assert.deepEqual(groupRows(rs, table).map(g => [replyAt(g), main(g)]), [[AT, undefined], [AT, undefined]]);
	assert.equal(main(groupRows([rs[0]], table)[0]), time(AT - 5000));
});

test('ago: a tile\'s value, the row\'s reply time less it', () => {
	assert.equal(pluginTile(tile, rows(), [], {}).value, 'soon');
	assert.equal(pluginTile(tile, rows().slice(0, 1), [], {}).value, time(AT - 5000));
});
