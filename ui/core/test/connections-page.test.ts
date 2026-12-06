// Connections as sewr's own definition (docs/extensions.md, step 8 item 9;
// core/src/built-in-defs.ts CONNECTIONS): what the code page it replaced
// was tested for (its loader's calls, the counts, where traffic goes from
// two polls by service and by uplink, per host, the list's cells, the
// filter, names from the DHCP leases, why not), now through the definition
// as the shells show it (PluginPageData, pluginFlow, tableOf: as both
// clients draw it), sewr-monitor's conntrack reply read by conntrackRows,
// the leases by odhcpdLeaseRows and leaseFileRows (joined: odhcpd's name
// first, as the code page's parseLeases kept it), the uplinks by
// uplinkRows.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey, type Result } from '../src/client.ts';
import { BUILT_IN_DEFINITIONS, builtInChecks, builtInPolled, checkBuiltIns, conntrackRows, leaseFileRows, odhcpdLeaseRows, uplinkRows } from '../src/built-in-defs.ts';
import { parseLeases } from '../src/leases.ts';
import { connectionsNeeds } from '../src/page-access.ts';
import { PAGES } from '../src/pages.ts';
import { type Block, pluginPageChecks, type Row } from '../src/plugin-page.ts';
import { cellText, GROUP_COUNT, PluginPageData, pluginFlow, RATES_NEXT_POLL, SAID_ABOVE, slotRowKeys, slottedTable, sourceErrorText } from '../src/views/plugin-page.ts';
import { denied, endpoint, notFound } from './router.ts';
import { unkeyed } from './ext-helpers.ts';

type Table = Extract<Block, { type: 'table' }>;
type Values = Extract<Block, { type: 'values' }>;
type Flow = Extract<Block, { type: 'flow' }>;
const built = () => checkBuiltIns().find(b => b.info.path === '/connections')!;
const flush = async () => {
	for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};

// a conntrack line: src:sport → dst:dport, out and in its bytes (none:
// no accounting), nat the address it was masqueraded to, fwd a port
// forward's LAN host
interface Line { proto?: string; state?: string; src: string; dst: string; sport?: number; dport?: number; out?: number; in?: number; nat?: string; fwd?: string; unreplied?: boolean; v6?: boolean }
const line = (c: Line) => {
	const proto = c.proto ?? 'tcp', num = proto === 'udp' ? 17 : 6;
	const ports = (a?: number, b?: number) => (a === undefined ? '' : ` sport=${a} dport=${b}`);
	const acct = (n?: number) => (n === undefined ? '' : ` packets=1 bytes=${n}`);
	return [`${c.v6 ? 'ipv6 10' : 'ipv4 2'} ${proto} ${num} 100`, c.state ?? (proto === 'tcp' ? 'ESTABLISHED' : ''),
		`src=${c.src} dst=${c.dst}${ports(c.sport, c.dport)}${acct(c.out)}`, c.unreplied ? '[UNREPLIED]' : '',
		`src=${c.fwd ?? c.dst} dst=${c.nat ?? c.src}${ports(c.dport, c.sport)}${acct(c.in)}`, 'mark=0 zone=0 use=2'].filter(Boolean).join(' ');
};
// the laptop's https out through wan, growing (3× back); its dns not
// masqueraded; the printer's ssh not moving; an IPv6 one; a port forward
// to the printer (no reply yet, no accounting)
const LINES = (g: number): Line[] => [
	{ src: '192.168.1.100', sport: 5000, dst: '1.1.1.1', dport: 443, out: 1000 + g, in: 4000 + 3 * g, nat: '203.0.113.5' },
	{ proto: 'udp', src: '192.168.1.100', sport: 6000, dst: '9.9.9.9', dport: 53, out: 100 + g / 10, in: 0 },
	{ src: '192.168.1.20', sport: 7000, dst: '203.0.113.9', dport: 22, out: 50, in: 50, nat: '203.0.113.5' },
	{ v6: true, src: 'fd00::50', sport: 51000, dst: '2001:db8::80', dport: 443, out: 500, in: 9000 },
	{ state: 'SYN_SENT', src: '198.51.100.66', sport: 33333, dst: '203.0.113.5', dport: 2222, fwd: '192.168.1.20', unreplied: true },
];
const conntrack = (lines: Line[], x: Record<string, unknown> = {}) => ({ text: lines.map(line).join('\n') + '\n', count: lines.length, limit: 16384, truncated: false, max: 262144, ...x });
// odhcpd names the laptop; dnsmasq's file names it twice (the last
// later), the printer, and an address with no name (*)
const ODHCPD = { device: { 'br-lan': { leases: [{ mac: 'aabbcc000001', hostname: 'laptop', address: '192.168.1.100', valid: 3600 }] } } };
const FILE = { data: '0 aa:bb:cc:00:00:01 192.168.1.100 stale *\n0 aa:bb:cc:00:00:01 192.168.1.100 laptop-file *\n0 aa:bb:cc:00:00:02 192.168.1.20 printer *\n0 aa:bb:cc:00:00:03 192.168.1.50 * *\n' };
const DUMP = { interface: [
	{ interface: 'loopback', 'ipv4-address': [{ address: '127.0.0.1', mask: 8 }] },
	{ interface: 'wan', 'ipv4-address': [{ address: '203.0.113.5', mask: 24 }] },
	{ interface: 'lan', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }] },
] };

interface Replies { conntrack?: (n: number) => object; odhcpd?: object; file?: object; dump?: object }
function pageData(replies: Replies = {}, access?: Map<string, boolean>) {
	const { page } = built();
	let n = 0, now = 1000;
	const r = endpoint(c => {
		if (c.object === 'sewr-monitor' && c.method === 'conntrack') {
			const k = n++;
			return replies.conntrack?.(k) ?? { result: [0, conntrack(LINES(k ? 2000 : 0))] };
		}
		if (c.object === 'dhcp' && c.method === 'ipv4leases') return replies.odhcpd ?? { result: [0, ODHCPD] };
		if (c.object === 'file' && c.method === 'read' && c.params.path === '/tmp/dhcp.leases') return replies.file ?? { result: [0, FILE] };
		if (c.object === 'network.interface' && c.method === 'dump') return replies.dump ?? { result: [0, DUMP] };
		return undefined;
	});
	let expired = 0;
	const d = new PluginPageData(r.ubus, page, access ?? new Map(pluginPageChecks(page).map(c => [accessKey(c), true])), undefined, { now: () => now });
	d.on = { ...d.on, expired: () => void expired++ };
	const tables = page.blocks.filter((b): b is Table => b.type === 'table');
	const values = page.blocks.find((b): b is Values => b.type === 'values')!;
	const flow = page.blocks.find((b): b is Flow => b.type === 'flow')!;
	// two polls 20 s apart
	const twice = async () => {
		await d.load();
		now += 20;
		await d.load(['connections']);
	};
	return { page, d, r, hosts: tables[0], list: tables[1], values, flow, twice, expired: () => expired };
}
const col = (t: Table, label: string) => t.columns.find(c => c.label === label)!;
const shown = (d: PluginPageData, t: Table) => d.tableOf(t, d.rows('connections')!).rows;
const cells = (t: Table, rows: Row[], label: string) => rows.map(x => cellText(col(t, label), x));
const mains = (t: Table, rows: Row[], label: string) => cells(t, rows, label).map(c => c.main);

test('Connections: sewr\'s own definition, the rule 4 fixture at the built-in page\'s place, title and access', () => {
	const b = built();
	const info = PAGES.find(x => x.path === '/connections')!;
	assert.equal(b.info, info);
	assert.deepEqual([b.page.id, b.page.title, b.page.group, b.page.path], ['sewr-connections', 'Connections', 'Status', '/connections']);
	assert.equal(info.needs, connectionsNeeds, 'the code page\'s access: conntrack to read');
	assert.deepEqual(builtInChecks([b]).map(c => `${c.object} ${c.function}`),
		['sewr-monitor conntrack', 'dhcp ipv4leases', 'file read', '/tmp/dhcp.leases read', 'network.interface dump']);
	const def = BUILT_IN_DEFINITIONS.find(x => x.path === '/connections')!;
	assert.deepEqual(def.rows, { connections: conntrackRows, leases: odhcpdLeaseRows, lease_file: leaseFileRows, interfaces: uplinkRows });
	assert.deepEqual(def.joined, { leases: ['lease_file'] });
	// the fixture's flow and per host but for the leases' key (sewr's own
	// adapters' ip, not luci-rpc's ipaddr), the uplinks named and the note;
	// its list but for IPv6 said only where it is, the states' words, the filter's fields and the slot
	const fixture = JSON.parse(readFileSync(new URL('./fixtures/rule4-connections.json', import.meta.url), 'utf8'));
	const json = unkeyed(def.definition);
	const ours = (x: unknown) => JSON.parse(JSON.stringify(x).replaceAll('"key":"ipaddr"', '"key":"ip"'));
	const [counts, note, flow, hosts, list] = fixture.contribute[0].blocks;
	// the counts from their row (there with no connection too), the cut a code the map words; the note without "every 20 s" (-i changes it)
	assert.deepEqual(json.contribute[0].blocks[0], { ...counts, source: 'connections', where: { kind: ['counts'] }, items: [...counts.items.slice(0, 2), { ...counts.items[2], sub: { field: 'cut', format: 'bytes', prefix: 'first' } }] });
	assert.deepEqual(json.contribute[0].blocks[1], { ...note, text: note.text.replace('Every 20 s. ', '') });
	// (the flow and the tables: the connections' rows, not the counts')
	const conns = { kind: ['connection'] };
	const f = { ...ours(flow), where: conns };
	f.views[1].columns[1].lookup = { source: 'interfaces', key: 'address', value: 'interface' };
	// (a connection not masqueraded has no uplink in sewr's rows: the column says it)
	f.views[1].columns[1].empty = 'not translated';
	f.note += ' The uplink is the interface a connection is masqueraded through.';
	assert.deepEqual(json.contribute[0].blocks[2], f);
	assert.deepEqual(json.contribute[0].blocks[3], { ...ours(hosts), where: conns });
	const l = { ...ours(list), where: conns };
	l.columns[0].sub = { field: 'ipv6' };
	// (sewr's rows have the kernel's states, which the map words)
	l.columns[5].map = json.contribute[0].blocks[4].columns[5].map;
	l.columns[5].sub = { field: 'unreplied', map: { 1: '(no reply)' } };
	assert.equal(l.columns[5].map.TIME_WAIT, 'time wait');
	l.filter.fields = ['proto', 'src', 'dst', 'dport', 'nat_dst', 'state', 'unreplied'];
	l.slot = { name: 'connections.column', keys: { source: 'src', destination: 'dst' } };
	assert.deepEqual(json.contribute[0].blocks[4], l);
	// every 20 s as the code page polled, the names and uplinks loaded again
	// after it, in one request (its then; optional: the list shows without them)
	assert.equal(b.page.sources.get('connections')!.poll, 20);
	assert.deepEqual(b.page.sources.get('connections')!.then, ['leases', 'lease_file', 'interfaces']);
	for (const id of ['leases', 'lease_file', 'interfaces']) assert.equal(b.page.sources.get(id)!.poll, undefined, id);
	assert.deepEqual(['leases', 'lease_file', 'interfaces'].map(id => b.page.sources.get(id)!.optional), [true, true, true]);
	assert.equal(b.page.sources.get('connections')!.optional, false);
	assert.deepEqual(b.page.sources.get('leases')!.joined, ['lease_file']);
	// the packages' connections.column on the list
	assert.equal(b.page.blocks.find((x): x is Table => x.type === 'table' && !!x.slot)!.title, 'Connections');
});

test('Connections: polled every 20 s, or at the client\'s interval when that is longer (the terminal\'s -i)', () => {
	const { page } = built();
	assert.equal(builtInPolled(page, 5000), page);
	const slow = builtInPolled(page, 60_000);
	assert.deepEqual([...slow.sources.values()].map(s => s.poll), [60, undefined, undefined, undefined]);
});

test('Connections: the first load one request, as the code page\'s; a poll two (the conntrack, then the names and uplinks); the counts', async () => {
	const { d, r, values } = pageData();
	d.start();
	await flush();
	const sorted = () => r.requests.map(x => [...x].sort());
	assert.deepEqual(sorted(), [['dhcp.ipv4leases', 'file.read', 'network.interface.dump', 'sewr-monitor.conntrack']]);
	const counts = d.valuesRow(values, d.rows('connections')!)!;
	assert.deepEqual(values.items.map(i => [i.label, cellText(i, counts).main, cellText(i, counts).sub]), [['Tracked', '5', undefined], ['At most', '16384', undefined], ['Listed', '5', undefined]]);
	// a poll (the connections changed: they do with every poll, their timeouts): the three after it, together
	await d.load(['connections']);
	assert.deepEqual(sorted().slice(1), [['sewr-monitor.conntrack'], ['dhcp.ipv4leases', 'file.read', 'network.interface.dump']]);
	d.stop();
	// the timers: the conntrack alone polls
	const t = pageData(), timers: { fn: () => void; ms: number }[] = [];
	const polled = new PluginPageData(t.r.ubus, t.page, new Map(pluginPageChecks(t.page).map(c => [accessKey(c), true])), undefined,
		{ timers: { set: (fn: () => void, ms: number) => (timers.push({ fn, ms }), timers.length), clear: () => {} } });
	polled.start();
	await flush();
	assert.deepEqual(timers.map(x => x.ms), [20_000]);
	polled.stop();
	t.d.stop();
	const cut = pageData({ conntrack: () => ({ result: [0, conntrack(LINES(0), { truncated: true, count: 4123, max: 65536 })] }) });
	await cut.d.load();
	const c = cut.d.valuesRow(cut.values, cut.d.rows('connections')!)!;
	assert.deepEqual(cut.values.items.map(i => cellText(i, c).main), ['4123', '16384', '5']);
	assert.equal(cellText(cut.values.items[2], c).sub, 'first 64.0 KiB', 'the limit the router reports');
	cut.d.stop();
});

test('Connections: names from the leases, the code page\'s winner (odhcpd\'s over dnsmasq\'s file, the file\'s last line of an address)', async () => {
	const names = async (replies: Replies) => {
		const { d, list } = pageData(replies);
		await d.load();
		const rows = d.looked(list, d.rows('connections')!);
		d.stop();
		return Object.fromEntries(['192.168.1.100', '192.168.1.20', '198.51.100.66'].map(a => [a, cellText(col(list, 'From'), rows.find(x => x.src === a)!)]));
	};
	// the code page's names: leaseNames(parseLeases([file, dhcp]))
	const code = (file: Result, dhcp: Result) => {
		const s = parseLeases([file, dhcp], 0);
		return new Map(s.status === 'ok' ? s.data.filter(x => x.hostname).map(x => [x.ip, x.hostname!]) : []);
	};
	const ok = (data: object): Result => ({ ok: true, data } as Result);
	const no = { ok: false, error: { notFound: true } } as unknown as Result;
	// both: odhcpd's name for the laptop; the printer from the file
	const both = await names({});
	assert.deepEqual(both['192.168.1.100'], { main: 'laptop', sub: '192.168.1.100' });
	assert.deepEqual(both['192.168.1.20'], { main: 'printer', sub: '192.168.1.20' });
	assert.deepEqual(both['198.51.100.66'], { main: '198.51.100.66', sub: undefined });
	assert.equal(code(ok(FILE), ok(ODHCPD)).get('192.168.1.100'), 'laptop');
	// no odhcpd (most routers: dnsmasq does DHCP): the file's last line for the laptop
	const file = await names({ odhcpd: notFound });
	assert.equal(file['192.168.1.100'].main, 'laptop-file');
	assert.equal(code(ok(FILE), no).get('192.168.1.100'), 'laptop-file');
	// odhcpd alone
	const odhcpd = await names({ file: notFound });
	assert.deepEqual([odhcpd['192.168.1.100'].main, odhcpd['192.168.1.20'].main], ['laptop', '192.168.1.20']);
	assert.equal(code(no, ok(ODHCPD)).get('192.168.1.100'), 'laptop');
	assert.equal(code(no, ok(ODHCPD)).get('192.168.1.20'), undefined);
	// odhcpd leasing one address twice: its last, as the code page's byIP kept it
	const twice = { device: { 'br-lan': { leases: [ODHCPD.device['br-lan'].leases[0], { mac: 'aabbcc000009', hostname: 'laptop-new', address: '192.168.1.100', valid: 60 }] } } };
	assert.equal((await names({ odhcpd: { result: [0, twice] }, file: notFound }))['192.168.1.100'].main, 'laptop-new');
	assert.equal(code(no, ok(twice)).get('192.168.1.100'), 'laptop-new');
	// neither: the addresses as they are
	const none = await names({ file: notFound, odhcpd: notFound });
	assert.deepEqual(none['192.168.1.100'], { main: '192.168.1.100', sub: undefined });
	// (a difference: odhcpd leasing an address without a name, the file's
	// name shows, where the code page's merged lease had none)
	const unnamed = { result: [0, { device: { 'br-lan': { leases: [{ mac: 'aabbcc000002', hostname: '', address: '192.168.1.20', valid: 60 }] } } }] };
	assert.equal((await names({ odhcpd: unnamed }))['192.168.1.20'].main, 'printer');
	assert.equal(code(ok(FILE), ok(unnamed.result[1] as object)).get('192.168.1.20'), undefined);
	// the adapters: an address once, its last
	assert.deepEqual(leaseFileRows(FILE).map(x => [x.ip, x.hostname]), [['192.168.1.100', 'laptop-file'], ['192.168.1.20', 'printer'], ['192.168.1.50', undefined]]);
	assert.deepEqual(odhcpdLeaseRows(ODHCPD).map(x => [x.ip, x.hostname, x.mac]), [['192.168.1.100', 'laptop', 'aa:bb:cc:00:00:01']]);
	assert.deepEqual(odhcpdLeaseRows({}), []);
	assert.deepEqual(uplinkRows(DUMP).map(x => [x.address, x.interface]), [['203.0.113.5', 'wan'], ['192.168.1.1', 'lan']]);
});

test('Connections: names without the leases\' grant, the list as it is', async () => {
	const { page } = built();
	const access = new Map(pluginPageChecks(page).map(c => [accessKey(c), c.object !== 'dhcp' && c.object !== 'file' && c.object !== '/tmp/dhcp.leases']));
	const { d, r, list } = pageData({}, access);
	await d.load();
	assert.deepEqual([...r.requests[0]].sort(), ['network.interface.dump', 'sewr-monitor.conntrack']);
	assert.deepEqual(mains(list, d.looked(list, d.rows('connections')!), 'From').slice(0, 2), ['192.168.1.100', '192.168.1.100']);
	d.stop();
});

test('Connections: where traffic goes, from two polls: by service, by uplink, hosts named; a new connection all it carried; nothing before the second', async () => {
	const { d, flow } = pageData();
	await d.load();
	const first = pluginFlow(flow, d.looked(flow, d.rows('connections')!), 0);
	assert.deepEqual([first.flows, first.empty], [[], RATES_NEXT_POLL()]);
	d.stop();
	const two = pageData();
	await two.twice();
	const f = pluginFlow(two.flow, two.d.looked(two.flow, two.d.rows('connections')!), 0);
	assert.deepEqual(f.headers, ['Host', 'Service', 'Destination']);
	// 2000 out and 6000 in over 20 s; dns 200 over 20 s; the printer's ssh and the rest didn't move
	assert.deepEqual(f.flows.map(x => [x.path, x.value]), [[['laptop', 'https', '1.1.1.1'], 400], [['laptop', 'dns', '9.9.9.9'], 10]]);
	const u = pluginFlow(two.flow, two.d.looked(two.flow, two.d.rows('connections')!), 1);
	assert.deepEqual(u.headers, ['Host', 'Uplink', 'Service']);
	assert.deepEqual(u.flows.map(x => x.path), [['laptop', 'wan', 'https'], ['laptop', 'not translated', 'dns']]);
	two.d.stop();
	// a connection new since the poll before: all it carried (fromZero), as the code page counted it
	let n = 0;
	const added = pageData({ conntrack: () => ({ result: [0, conntrack(n++ ? [...LINES(0), { src: '192.168.1.20', sport: 7100, dst: '1.0.0.1', dport: 443, out: 1000, in: 1000, nat: '203.0.113.5' }] : LINES(0))] }) });
	await added.twice();
	const g = pluginFlow(added.flow, added.d.looked(added.flow, added.d.rows('connections')!), 0);
	assert.deepEqual(g.flows.map(x => [x.path, x.value]), [[['printer', 'https', '1.0.0.1'], 100]]);
	assert.equal(added.flow.format, 'bytes-rate');
	added.d.stop();
});

test('Connections: per host, grouped at first: the traffic summed, the connections counted, most first, named', async () => {
	const { d, hosts } = pageData();
	await d.load();
	assert.equal(d.tableOf(hosts, d.rows('connections')!).group?.on, true);
	const v = d.tableOf(hosts, d.rows('connections')!);
	assert.deepEqual(v.rows.map(x => [cellText(col(hosts, 'Host'), x).main, x.sent, x.received, x.bytes, x[GROUP_COUNT]]), [
		['fd00::50', '500', '9000', '9500', '1'],
		['laptop', '1100', '4000', '5100', '2'],
		['printer', '50', '50', '100', '1'],
		['198.51.100.66', undefined, undefined, undefined, '1'],
	]);
	assert.equal(v.columns.at(-1)!.label, 'Connections');
	assert.equal(hosts.limit, 25);
	d.stop();
});

test('Connections: the list as the code page drew it: protocol and IPv6, the ends named, the port, the forward, the state, sent and received', async () => {
	const { d, list } = pageData();
	await d.load();
	const rows = shown(d, list);
	assert.deepEqual(cells(list, rows, 'Protocol'), [{ main: 'tcp', sub: undefined }, { main: 'udp', sub: undefined }, { main: 'tcp', sub: undefined }, { main: 'tcp', sub: 'IPv6' }, { main: 'tcp', sub: undefined }]);
	assert.deepEqual(mains(list, rows, 'From'), ['laptop', 'laptop', 'printer', 'fd00::50', '198.51.100.66']);
	assert.deepEqual(mains(list, rows, 'To'), ['1.1.1.1', '9.9.9.9', '203.0.113.9', '2001:db8::80', '203.0.113.5']);
	assert.deepEqual(mains(list, rows, 'Port'), ['443', '53', '22', '443', '2222']);
	assert.deepEqual(cells(list, rows, 'Forwarded')[4], { main: 'printer', sub: '192.168.1.20' });
	assert.deepEqual(mains(list, rows, 'State'), ['established', undefined, 'established', 'established', 'syn sent']);
	assert.equal(cellText(list.columns.find(c => c.label === 'State')!, rows.at(-1)!).sub, '(no reply)');
	assert.deepEqual(mains(list, rows, 'Sent'), ['1000 B', '100 B', '50 B', '500 B', undefined]);
	assert.deepEqual(mains(list, rows, 'Received').slice(0, 2), ['3.91 KiB', '0 B']);
	assert.equal(list.limit, 300);
	assert.equal(list.empty, 'No connections.');
	// the packages' columns' table, keyed as the code page's rows
	assert.equal(slottedTable(d)?.table, list);
	assert.deepEqual(slottedTable(d)?.slots, { column: 'connections.column' });
	assert.deepEqual(slotRowKeys(list, rows[0]), { source: '192.168.1.100', destination: '1.1.1.1' });
	d.stop();
});

test('Connections: the filter: an address, a name, a port, a forward\'s host, the protocol, the state', async () => {
	const { d, list } = pageData();
	await d.load();
	const froms = (text: string) => {
		d.chooseTable(list, { text });
		return shown(d, list).map(x => `${x.src}>${x.dst}`);
	};
	assert.deepEqual(froms('laptop'), ['192.168.1.100>1.1.1.1', '192.168.1.100>9.9.9.9']);
	assert.deepEqual(froms('printer'), ['192.168.1.20>203.0.113.9', '198.51.100.66>203.0.113.5'], 'the port forward to it too, as the code page');
	assert.deepEqual(froms('2222'), ['198.51.100.66>203.0.113.5']);
	assert.deepEqual(froms('9.9.9'), ['192.168.1.100>9.9.9.9']);
	assert.deepEqual(froms('UDP'), ['192.168.1.100>9.9.9.9']);
	assert.deepEqual(froms('no reply'), ['198.51.100.66>203.0.113.5']);
	assert.equal(d.tableOf(list, d.rows('connections')!).summary, '1 of 5 rows');
	d.stop();
});

test('Connections: none, the counts still; why not; the session gone', async () => {
	const none = pageData({ conntrack: () => ({ result: [0, conntrack([], { count: 1 })] }) });
	await none.d.load();
	assert.deepEqual(none.d.tableOf(none.list, none.d.rows('connections')!).all, 0);
	assert.deepEqual(none.d.tableOf(none.hosts, none.d.rows('connections')!).all, 0);
	assert.deepEqual(pluginFlow(none.flow, none.d.looked(none.flow, none.d.rows('connections')!)).flows, []);
	assert.equal(none.list.empty, 'No connections.');
	const c = none.d.valuesRow(none.values, none.d.rows('connections')!)!;
	assert.deepEqual(none.values.items.map(i => cellText(i, c).main), ['1', '16384', '0']);
	none.d.stop();
	// no nf_conntrack (the dev container): said once, muted, as the code page did; nothing else drawn of it
	const missing = pageData({ conntrack: () => ({ result: [0, { missing: true }] }) });
	await missing.d.load();
	assert.deepEqual(missing.d.state.data.connections, { rows: [], key: '[]', unavailable: 'no connection tracking (nf_conntrack) on this router' });
	assert.deepEqual(missing.d.blockSource(missing.values), { note: 'Not shown: no connection tracking (nf_conntrack) on this router.' });
	assert.deepEqual([missing.flow, missing.hosts, missing.list].map(b => missing.d.blockSource(b)), [undefined, undefined, undefined]);
	missing.d.stop();
	const why = async (answer: object, text: RegExp) => {
		const x = pageData({ conntrack: () => answer });
		await x.d.load();
		const e = x.d.state.data.connections.error ?? '';
		assert.match(e, text);
		assert.match(sourceErrorText(e), /^Can't load this: /);
		// said once, by the counts (the page's first block of it); the others: see above
		assert.equal(x.d.blockSource(x.values)?.error, e);
		assert.deepEqual([x.flow, x.hosts, x.list].map(b => x.d.blockSource(b)), [{ note: SAID_ABOVE() }, { note: SAID_ABOVE() }, { note: SAID_ABOVE() }]);
		x.d.stop();
	};
	await why({ result: [0, { refused: 'busy', what: 'limit' }] }, /busy/);
	await why({ result: [0, { error: 'failed', detail: 'no /proc' }] }, /^the router can't read it \(/);
	// the leases or the interfaces failing: the list, unnamed
	const bare = pageData({ odhcpd: notFound, file: { result: [2] }, dump: { result: [5] } });
	await bare.d.load();
	assert.equal(bare.d.tableOf(bare.list, bare.d.rows('connections')!).all, 5);
	assert.deepEqual(mains(bare.list, bare.d.looked(bare.list, bare.d.rows('connections')!), 'From')[0], '192.168.1.100');
	assert.equal(bare.d.state.data.leases.error, undefined);
	bare.d.stop();
	const gone = pageData({ conntrack: () => denied });
	await gone.d.load();
	assert.equal(gone.expired(), 1);
	gone.d.stop();
});
