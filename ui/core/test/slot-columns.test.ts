// Packages' columns on a table of sewr's own (docs/extensions.md, step 8
// item 8): a built-in definition's table names the public LIST.column
// slot it carries (connections.column), with each of the list's keys as
// the row's field that holds it, so the packages that add columns to the
// built-in Connections list keep them once it's a definition. A test
// built-in Connections page (sewr-monitor conntrack through its rows
// adapter) and a package adding columns to connections.column, checked
// through the real slot path (checkExtensions, ListExtras): the columns'
// values in the table's rows, matched as the code page matches them.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { checkBuiltIns, conntrackRows } from '../src/built-in-defs.ts';
import { parseConntrack } from '../src/conntrack.ts';
import { checkDefinition, checkExtensions, type Contribution } from '../src/ext.ts';
import { type Block, pluginPageChecks } from '../src/plugin-page.ts';
import type { SlotList } from '../src/views/ext-recheck.ts';
import { ListExtras } from '../src/views/list-extras.ts';
import { PluginPageData, slotColumnsOn, slotRowKeys, slottedTable } from '../src/views/plugin-page.ts';
import { endpoint } from './router.ts';
import * as proc from './proc.ts';

type Table = Extract<Block, { type: 'table' }>;
const SLOT = { name: 'connections.column', keys: { source: 'src', destination: 'dst' } };

// the built-in Connections as a definition: per host (grouped, no slot)
// and the list, which carries connections.column
function connections(slot: unknown = SLOT): Record<string, unknown> {
	return {
		sewr: 2, id: 'sewr-connections',
		sources: {
			conns: { object: 'sewr-monitor', method: 'conntrack', parse: { as: 'json', path: [] }, poll: 20 },
			leases: { object: 'luci-rpc', method: 'getDHCPLeases', params: { family: 4 }, parse: { as: 'json', path: ['dhcp_leases'] }, optional: true },
		},
		contribute: [{
			slot: 'menu', title: 'Connections', group: 'Status',
			blocks: [
				{
					type: 'table', title: 'Per host', source: 'conns', where: { kind: 'connection' }, columns: [{ label: 'Host', field: 'src' }, { label: 'Total', field: 'bytes', format: 'bytes' }],
					groupBy: { field: 'src', label: 'Per host', sum: ['bytes'], count: 'Connections', grouped: true },
				},
				{
					type: 'table', title: 'Connections', source: 'conns', where: { kind: 'connection' }, limit: 300,
					columns: [
						{ label: 'Protocol', field: 'proto' },
						{ label: 'From', field: 'src', lookup: { source: 'leases', key: 'ipaddr', value: 'hostname' } },
						{ label: 'To', field: 'dst' },
						{ label: 'Port', field: 'dport', format: 'number' },
						{ label: 'Total', field: 'bytes', format: 'bytes' },
					],
					filter: {}, sort: true,
					groupBy: { field: 'src', label: 'Per host', sum: ['bytes'], count: 'Connections', grouped: false },
					...(slot === null ? {} : { slot }),
				},
			],
		}],
	};
}
const built = (d = connections()) => checkBuiltIns([{ path: '/connections', definition: d, rows: { conns: conntrackRows } }]);

// a package adding two columns to the built-in Connections list, as it does today
const PACKAGE = {
	sewr: 2, id: 'owners',
	sources: { owners: { object: 'owners-sewr', method: 'get_owners', parse: { as: 'json', path: ['owners'] } } },
	contribute: [
		{ slot: 'connections.column', id: 'owner', source: 'owners', match: 'source', by: 'ip', label: 'Owner', field: 'name', empty: 'nobody' },
		{ slot: 'connections.column', id: 'remote', source: 'owners', match: 'destination', by: 'ip', label: 'Remote', field: 'name' },
	],
};
const OWNERS = { owners: [{ ip: '192.168.1.50', name: 'alice' }, { ip: '192.168.1.51', name: 'bob' }, { ip: '198.51.100.10', name: 'cdn' }] };

function slotList(d: object = PACKAGE): SlotList {
	const ext = checkExtensions([{ name: 'owners.json', key: '1', text: JSON.stringify(d) }]);
	const access = new Map(ext.definitions[0].contributions.flatMap((c: Contribution) => c.checks).map(c => [accessKey(c), true]));
	return { ext, guards: new Map(), access, key: 'k', visible: new Set() };
}
const tick = () => new Promise(r => setTimeout(r, 5));

test('the key: a built-in\'s table names the slot and its keys; a package\'s naming one is refused', () => {
	const [c] = built();
	const t = c.page.blocks[1] as Table;
	assert.deepEqual(t.slot, SLOT);
	assert.equal((c.page.blocks[0] as Table).slot, undefined);
	// a package's: a fault, the same JSON as its own (a slot is sewr's)
	const pkg = connections();
	pkg.id = 'conns';
	(pkg.sources as any).conns = { object: 'conns-sewr', method: 'get_connections', parse: { as: 'json', path: ['connections'] } };
	delete (pkg.sources as any).leases;
	(pkg.contribute as any)[0].blocks[1].columns[1] = { label: 'From', field: 'src' };
	const r = checkDefinition('conns.json', pkg);
	assert.ok(!r.ok);
	assert.match(r.error, /a table carries a slot only in sewr's own definitions/);
	delete (pkg.contribute as any)[0].blocks[1].slot;
	assert.ok(checkDefinition('conns.json', pkg).ok);
});

test('a built-in that names a slot without exactly what it promises is sewr\'s fault: it throws', () => {
	const fails = (slot: unknown, why: RegExp) => assert.throws(() => built(connections(slot)), why);
	fails({ name: 'connections.action', keys: SLOT.keys }, /no list's column slot connections\.action/);
	fails({ name: 'nowhere.column', keys: SLOT.keys }, /no list's column slot nowhere\.column/);
	fails({ name: 'dhcp.leases.column', keys: SLOT.keys }, /names destination, source, where the slot promises ip, mac/);
	fails({ name: 'connections.column', keys: { source: 'src' } }, /names source, where the slot promises destination, source/);
	fails({ name: 'connections.column', keys: { ...SLOT.keys, port: 'dport' } }, /names destination, port, source/);
	// a field the rows may not hand: one the table draws
	fails({ name: 'connections.column', keys: { source: 'src', destination: 'nat_dst' } }, /destination's field nat_dst isn't a column's/);
	fails({ name: 'connections.column' }, /“keys” is missing/);
	fails({ name: 'connections.column', keys: SLOT.keys, also: 1 }, /unknown key “also”/);
	fails({ name: 'Connections', keys: SLOT.keys }, /slot\.name/);
	// (a name that's a property of every object isn't a list)
	fails({ name: 'constructor.column', keys: SLOT.keys }, /no list's column slot constructor\.column/);
	// a field a column draws as its second line counts as drawn
	const sub = connections({ name: 'connections.column', keys: { source: 'src', destination: 'nat_dst' } });
	(sub.contribute as any)[0].blocks[1].columns[2] = { label: 'To', field: 'dst', sub: { field: 'nat_dst' } };
	assert.doesNotThrow(() => built(sub));
	// one table a page carries one
	const two = connections();
	(two.contribute as any)[0].blocks[0].slot = SLOT;
	assert.throws(() => built(two), /more than one table carries a slot/);
	// one page a slot: a package's column would show twice
	const procs = connections();
	(procs.contribute as any)[0].title = 'Processes';
	procs.id = 'sewr-processes';
	assert.throws(() => checkBuiltIns([
		{ path: '/connections', definition: connections(), rows: { conns: conntrackRows } }, { path: '/processes', definition: procs, rows: { conns: conntrackRows } },
	]), /connections\.column is carried by \/connections too/);
});

test('rows match the slot\'s contract: the keys a definition\'s rows give are the code page\'s rows\' (its connectionKeys: the parsed source and destination)', () => {
	const [c] = built();
	const t = c.page.blocks[1] as Table;
	const rows = conntrackRows({ text: proc.conntrack, count: 8, limit: 15360, max: 262144 }).filter(r => r.kind === 'connection');
	const code = parseConntrack(proc.conntrack).map(x => ({ source: x.src, destination: x.dst }));
	assert.deepEqual(rows.map(r => slotRowKeys(t, r)), code);
	assert.ok(code.some(k => k.source.includes(':')));
});

test('a package\'s connections.column on the built-in\'s table: its values in the table\'s rows, through the real slot path', async () => {
	const [c] = built();
	const t = c.page.blocks[1] as Table;
	const r = endpoint(x => (x.object === 'sewr-monitor' && x.method === 'conntrack' ? { result: [0, { text: proc.conntrack, count: 8, limit: 15360, max: 262144 }] }
		: x.object === 'luci-rpc' ? { result: [0, { dhcp_leases: [{ ipaddr: '192.168.1.50', hostname: 'laptop' }] }] }
			: x.object === 'owners-sewr' ? { result: [0, OWNERS] } : undefined));
	const d = new PluginPageData(r.ubus, c.page, new Map(pluginPageChecks(c.page).map(k => [accessKey(k), true])));
	const s = slottedTable(d)!;
	assert.equal(s.table, t);
	assert.deepEqual(s.slots, { column: 'connections.column' });
	const x = new ListExtras(r.ubus, s.slots, { host: 'h' });
	try {
		await d.load();
		x.start();
		await x.take(slotList(), 'newer');
		await tick();
		assert.deepEqual(x.columns().map(k => k.header), ['Owner', 'Remote']);
		const cells = () => d.tableOf(t, d.rows('conns')!).rows.map(row => {
			const got = x.cells(slotRowKeys(t, row));
			return [row.src, ...x.columns().map(k => got[k.key])];
		});
		const all = cells();
		assert.deepEqual(all[0], ['192.168.1.50', 'alice', 'cdn']);
		// (a row the package has none for: its empty, else –)
		assert.deepEqual(all[1], ['192.168.1.51', 'bob', '–']);
		assert.deepEqual(all[3], ['192.168.1.77', 'nobody', '–']);
		assert.equal(all.length, 8);
		// a name looked up is a field of its own: the key is the address as handed
		assert.equal(d.tableOf(t, d.rows('conns')!).rows[0]['src'], '192.168.1.50');
		// filtered and sorted, each row keeps its own; the filter matches the
		// table's own columns, not a package's (as the code page's filter)
		d.chooseTable(t, { text: 'bob' });
		assert.deepEqual(cells(), []);
		d.chooseTable(t, { text: '198.51.100.20' });
		assert.deepEqual(cells(), [['192.168.1.51', 'bob', '–']]);
		d.chooseTable(t, { text: '', sort: { column: 4, descending: true } });
		assert.deepEqual(cells()[0], ['192.168.1.50', 'alice', 'cdn']);
		// grouped: no package's column (a group's row is many of the list's)
		assert.equal(slotColumnsOn(t, d.tableChoice(t)), true);
		d.chooseTable(t, { grouped: true });
		assert.equal(slotColumnsOn(t, d.tableChoice(t)), false);
		// the table without a slot never has them
		assert.equal(slotColumnsOn(c.page.blocks[0] as Table, d.tableChoice(c.page.blocks[0] as Table)), false);
	} finally {
		x.stop();
		d.stop();
	}
});

test('a table not shown has no slotted table (so nothing is asked for it); a page without a slot has none', () => {
	const [c] = built();
	const none = new PluginPageData(endpoint(() => undefined).ubus, c.page, new Map(pluginPageChecks(c.page).map(k => [accessKey(k), false])));
	assert.equal(slottedTable(none), undefined);
	const [plain] = built(connections(null));
	const d = new PluginPageData(endpoint(() => undefined).ubus, plain.page, new Map(pluginPageChecks(plain.page).map(k => [accessKey(k), true])));
	assert.equal(slottedTable(d), undefined);
});

test('rule 7: a package\'s connections.column contributions are still checked, without a fault', () => {
	const ext = checkExtensions([{ name: 'owners.json', key: '1', text: JSON.stringify(PACKAGE) }]);
	assert.deepEqual(ext.definitions[0].contributions.map(c => [c.slot, c.left]), [['connections.column', undefined], ['connections.column', undefined]]);
});
