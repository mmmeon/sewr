// The tests of rule 4 (docs/extensions.md): pages written as definitions
// (fixtures/rule4-*.json), as close as the format comes, each passing the
// checker and the schema, its page loading and showing the rows as the
// built-in page would, as far as the doc says. The first (Rule 4 test as
// built): System log, Kernel log, Processes and Connections, calling
// nothing of sewr's own. The second (Second rule 4 test as built):
// Routing, DHCP leases, Startup, Cron, Diagnostics and Channel scan, a
// stand-in plugin for each call of sewr's. What they can't say is listed
// there, not here.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { checkDefinition } from '../src/ext.ts';
import { allBlocks, type Block, pluginPageChecks, type PluginPage, type Row } from '../src/plugin-page.ts';
import { actionsView, cellText, PluginPageData, pluginBars, pluginFlow, rowButtonsView, rowSeverity, tableColumns } from '../src/views/plugin-page.ts';
import { validate } from '../../tools/json-schema.ts';
import { endpoint, type FakeCall } from './router.ts';
import { menuPage } from './ext-helpers.ts';

const FILES = ['rule4-syslog', 'rule4-kernel-log', 'rule4-processes', 'rule4-connections'];
const text = (f: string) => readFileSync(new URL(`./fixtures/${f}.json`, import.meta.url), 'utf8');
const page = (f: string) => menuPage(`${f}.json`, text(f));
const schema = JSON.parse(readFileSync(new URL('../../../api/ext/format-2.json', import.meta.url), 'utf8'));
type Table = Extract<Block, { type: 'table' }>;
const tables = (p: PluginPage) => allBlocks(p.blocks).filter((b): b is Table => b.type === 'table');

test('the four pages: each passes the checker and the schema, nothing left out', () => {
	for (const f of FILES) {
		const json = JSON.parse(text(f));
		const r = checkDefinition(`${f}.json`, json);
		assert.ok(r.ok, `${f}: ${!r.ok && r.error}`);
		assert.deepEqual(r.def.contributions.map(c => c.left), [undefined], f);
		assert.deepEqual(validate(schema, json), [], f);
	}
});

test('rule 6: no page calls sewr\'s objects; a plugin\'s calls only its own, luci-rpc a stand-in for the plugin reading the leases', () => {
	const objects = Object.fromEntries(FILES.map(f => [f, [...new Set(pluginPageChecks(page(f)).map(c => c.object))].sort()]));
	assert.deepEqual(objects, {
		'rule4-syslog': ['log'],
		'rule4-kernel-log': ['rule4-kernel-log-sewr'],
		'rule4-processes': ['rule4-processes-sewr'],
		'rule4-connections': ['luci-rpc', 'rule4-connections-sewr'],
	});
	for (const os of Object.values(objects)) for (const o of os) assert.ok(o !== 'sewr' && !o.startsWith('sewr-'), o);
});

const flush = async () => {
	for (let i = 0; i < 10; i++) await new Promise(r => setImmediate(r));
};
function pageData(f: string, reply: (c: FakeCall) => object | undefined, now?: () => number) {
	const p = page(f);
	const r = endpoint(reply);
	const d = new PluginPageData(r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), true])), undefined, now ? { now } : {});
	return { p, d, r };
}
const mains = (t: Table, rows: Row[], n: number) => rows.map(r => cellText(t.columns[n], r).main);

// --- System log: logd's own reply, as the built-in page reads it

const LOG = [
	{ id: 1, time: 1791239000123, priority: 30, source: 1, msg: 'dnsmasq[1]: started' },
	{ id: 2, time: 1791239001456, priority: 3, source: 0, msg: 'kernel: oops' },
	{ id: 3, time: 1791239002789, priority: 84, source: 1, msg: 'dropbear[9]: Bad password attempt' },
	{ id: 4, time: 1791239003000, priority: 46, source: 1, msg: 'syslogd: restarted' },
	{ id: 5, time: 1791239004000, priority: 75, source: 1, msg: 'crond[7]: \x1b[31mfailed\u202e\nretrying' },
	{ id: 6, time: 1791239005000, priority: 101, source: 1, msg: 'ntpd: stepped' },
];

test('System log: logd\'s log read, newest first, its time in ms, the level as logread prints it, the message with control characters as �', async () => {
	const { p, d, r } = pageData('rule4-syslog', c => (c.object === 'log' && c.method === 'read' ? { result: [0, { log: LOG }] } : undefined));
	d.start();
	await flush();
	assert.deepEqual(r.requests.map(x => [...x]), [['log.read']]);
	const [t] = tables(p);
	assert.equal(d.tableChoice(t).least, 'debug');
	const v = d.tableOf(t, d.rows('log')!);
	assert.deepEqual(mains(t, v.rows, 0), LOG.map(e => new Date(e.time).toLocaleString()).reverse());
	// every facility by name (12 to 15 have none: the number), as logread
	assert.deepEqual(mains(t, v.rows, 1), ['12.notice', 'cron.err', 'syslog.info', 'authpriv.warn', 'kern.err', 'daemon.info']);
	// a control character and a bidi override each a �, the line break a space (not "(not plain text)")
	assert.deepEqual(mains(t, v.rows, 2), ['ntpd: stepped', 'crond[7]: \ufffd[31mfailed\ufffd retrying', 'syslogd: restarted', 'dropbear[9]: Bad password attempt', 'kernel: oops', 'dnsmasq[1]: started']);
	d.chooseTable(t, { text: 'kern.' });
	assert.deepEqual(mains(t, d.tableOf(t, d.rows('log')!).rows, 2), ['kernel: oops']);
	d.chooseTable(t, { text: 'retrying' });
	assert.deepEqual(mains(t, d.tableOf(t, d.rows('log')!).rows, 1), ['cron.err']);
	// the message and the level only, as the built-in's: a digit not every line's time
	d.chooseTable(t, { text: '1' });
	assert.deepEqual(mains(t, d.tableOf(t, d.rows('log')!).rows, 1), ['12.notice', 'cron.err', 'daemon.info']);
	d.chooseTable(t, { text: new Date(LOG[1].time).toLocaleString() });
	assert.deepEqual(d.tableOf(t, d.rows('log')!).rows, []);
	d.chooseTable(t, { text: '' });
	// the least severity: by the priority's, any facility (crit and worse under errors too)
	d.chooseTable(t, { least: 'err' });
	assert.deepEqual(mains(t, d.tableOf(t, d.rows('log')!).rows, 1), ['cron.err', 'kern.err']);
	d.chooseTable(t, { least: 'warn' });
	assert.deepEqual(mains(t, d.tableOf(t, d.rows('log')!).rows, 1), ['cron.err', 'authpriv.warn', 'kern.err']);
	assert.equal(d.tableOf(t, d.rows('log')!).summary, '3 of 6 rows');
	d.chooseTable(t, { least: 'notice' });
	assert.deepEqual(mains(t, d.tableOf(t, d.rows('log')!).rows, 1), ['12.notice', 'cron.err', 'authpriv.warn', 'kern.err']);
	// errors and worse a problem, warnings a warning, by severity name for every facility (cron.err too), as the built-in's tones
	assert.deepEqual(v.rows.map(x => rowSeverity(t, x)), [undefined, 'problem', undefined, 'warning', 'problem', undefined]);
	d.stop();
});

// --- Kernel log: a package plugin's lines, as sewr-monitor's dmesg would give them parsed, the raw priority

// (ago: the uptime when read, 30 s, less boot)
const KMSG = [
	{ ago: '30', boot: '0.000000', priority: '5', msg: 'Linux version 6.12.0' },
	{ ago: '19.5', boot: '10.5', priority: '6', msg: 'br-lan: port 1 entered forwarding state' },
	{ ago: '9.75', boot: '20.25', priority: '3', msg: 'ath10k: firmware crashed' },
	{ ago: '0', boot: '30', priority: '2', msg: 'Out of memory' },
];

test('Kernel log: the plugin\'s lines newest first; the least severity by severity name on the raw priority, crit with err', async () => {
	const { p, d } = pageData('rule4-kernel-log', c => (c.method === 'get_lines' ? { result: [0, { lines: KMSG }] } : undefined));
	d.start();
	await flush();
	const [t] = tables(p);
	assert.equal(d.tableChoice(t).least, 'debug');
	assert.deepEqual(mains(t, d.tableOf(t, d.rows('lines')!).rows, 2), ['Out of memory', 'ath10k: firmware crashed', 'br-lan: port 1 entered forwarding state', 'Linux version 6.12.0']);
	assert.deepEqual(cellText(t.columns[1], d.rows('lines')![1]), { main: 'kern.info', sub: 'boot + 10.5' });
	d.chooseTable(t, { least: 'err' });
	assert.deepEqual(mains(t, d.tableOf(t, d.rows('lines')!).rows, 2), ['Out of memory', 'ath10k: firmware crashed']);
	d.chooseTable(t, { least: 'notice' });
	assert.equal(d.tableOf(t, d.rows('lines')!).summary, '3 of 4 rows');
	// the severity by name: err (crit too) a problem
	assert.deepEqual(d.rows('lines')!.map(x => rowSeverity(t, x)), [undefined, undefined, 'problem', 'problem']);
	d.stop();
});

test('Kernel log: each line\'s time this client\'s clock when the reply came less its age, the same on every redraw', async () => {
	const AT = new Date(2027, 0, 15, 12, 0, 0).getTime(); // local noon: the lines are on the reply's day, drawn as a time of day
	let clock = AT / 1000; // the page's clock (s)
	const { p, d } = pageData('rule4-kernel-log', c => (c.method === 'get_lines' ? { result: [0, { lines: KMSG }] } : undefined), () => clock);
	try {
		d.start();
		await flush();
		const [tb] = tables(p);
		const times = () => mains(tb, d.tableOf(tb, d.rows('lines')!).rows, 0);
		const at = (ms: number) => new Date(ms).toLocaleTimeString();
		assert.deepEqual(times(), [at(AT), at(AT - 9750), at(AT - 19_500), at(AT - 30_000)]);
		// a minute on, drawn again (a choice, a redraw): the same times
		clock += 60;
		d.chooseTable(tb, { least: 'notice' });
		d.chooseTable(tb, { least: 'debug' });
		assert.deepEqual(times(), [at(AT), at(AT - 9750), at(AT - 19_500), at(AT - 30_000)]);
		// the filter matches the time as shown
		d.chooseTable(tb, { text: at(AT - 9750) });
		assert.deepEqual(mains(tb, d.tableOf(tb, d.rows('lines')!).rows, 2), ['ath10k: firmware crashed']);
		d.chooseTable(tb, { text: '' });
		// the next poll's reply: its own time
		await d.load(['lines']);
		assert.deepEqual(times(), [at(AT + 60_000), at(AT + 50_250), at(AT + 40_500), at(AT + 30_000)]);
		// the same ages a poll later show later times: another key (a then fires)
		const key = d.state.data.lines.key;
		clock += 10;
		await d.load(['lines']);
		assert.notEqual(d.state.data.lines.key, key);
	} finally {
		d.stop();
	}
});

// --- Processes: a package plugin's list, %CPU a rate of its ticks per all CPUs' worked out in the client

// the k-th poll's list: each process's ticks grown by its step, all CPUs' by 1000 ticks
const procs = (k: number) => [
	{ pid: 1, name: 'procd', who: 'procd (1)', user: 'root', state: 'S', rss: 1200000, ticks: 0, command: '/sbin/procd', kind: 'process', start: '' },
	{ pid: 2, name: 'kthreadd', who: 'kthreadd (2)', user: 'root', state: 'S', rss: 0, ticks: 0, command: '[kthreadd]', kind: 'thread', start: '' },
	{ pid: 812, name: 'rpcd', who: 'rpcd (812)', user: 'root', state: 'S', rss: 3500000, ticks: 24 * k, command: '/sbin/rpcd -s /var/run/ubus/ubus.sock', note: '(answers sewr)', kind: 'process', start: '' },
	{ pid: 1503, name: 'dnsmasq', who: 'dnsmasq (1503)', user: 'dnsmasq', state: 'R', rss: 2400000, ticks: 612 * k, command: '/usr/sbin/dnsmasq -C /var/etc/dnsmasq.conf', kind: 'process', start: '1500' },
	{ pid: 77, name: 'kworker/0:1', who: 'kworker/0:1 (77)', user: 'root', state: 'I', rss: 0, ticks: 50 * k, command: '[kworker/0:1]', kind: 'thread', start: '' },
].map(x => ({ ...x, cpu_total: 1000 * k }));
const PROCS = procs(1);

test('Processes: CPU from the second poll, by CPU first, the busy row marked; kernel threads hidden until chosen, the filter; End and Kill per row to the plugin', async () => {
	const calls: FakeCall[] = [];
	let k = 0, clock = 1000;
	const { p, d } = pageData('rule4-processes', c => {
		calls.push(c);
		if (c.method === 'get_processes') return { result: [0, { processes: procs(k++) }] };
		if (c.method === 'get_counts') return { result: [0, { total: 5, threads: 2, truncated: 0 }] };
		if (c.method === 'kill') return { result: [0, { killed: true }] };
		return undefined;
	}, () => clock);
	d.start();
	await flush();
	const [t] = tables(p);
	const pids = () => d.tableOf(t, d.rows('processes')!).rows.map(r => r.pid);
	const cpu = () => mains(t, d.tableOf(t, d.rows('processes')!).rows, 4);
	// the first poll: no CPU yet (a rate takes two), as listed
	assert.deepEqual(pids(), ['1', '812', '1503']);
	assert.deepEqual(cpu(), [undefined, undefined, undefined]);
	assert.deepEqual(d.tableOf(t, d.rows('processes')!).rows.map(r => rowSeverity(t, r)), [undefined, undefined, undefined]);
	// the next poll, 5 s on (one sooner than half the poll, End's refresh, would keep these rates)
	clock += 5;
	await d.load(['processes']);
	assert.deepEqual(pids(), ['1503', '812', '1']);
	assert.deepEqual(cpu(), ['61%', '2%', '0%']);
	// CPU at 50 % or more: the rate's threshold, the row a warning
	assert.deepEqual(d.tableOf(t, d.rows('processes')!).rows.map(r => rowSeverity(t, r)), ['warning', undefined, undefined]);
	assert.deepEqual(cellText(t.columns[5], d.rows('processes')![2]), { main: '/sbin/rpcd -s /var/run/ubus/ubus.sock', sub: '(answers sewr)' });
	d.chooseTable(t, { least: 'thread' });
	assert.deepEqual(pids(), ['1503', '77', '812', '1', '2']);
	assert.equal(cpu()[1], '5%');
	// by memory
	d.chooseTable(t, { sort: { column: 3, descending: true } });
	assert.deepEqual(pids().slice(0, 2), ['812', '1503']);
	d.chooseTable(t, { text: 'dnsmasq' });
	assert.deepEqual(pids(), ['1503']);
	assert.deepEqual(t.rowActions, ['end', 'kill']);
	// (pid an int, its types say; start a string)
	await d.runRow('end', { values: d.rows('processes')![3] });
	assert.deepEqual(calls.filter(c => c.method === 'kill').map(c => c.params), [{ pid: 1503, start: '1500', signal: 'TERM' }]);
	d.stop();
});

test('Processes: a row the plugin leaves start empty on (pid 1, a kernel thread, rpcd) has no End or Kill', async () => {
	const { p, d } = pageData('rule4-processes', c => (c.method === 'get_processes' ? { result: [0, { processes: PROCS }] } : { result: [0, { total: 5, threads: 2, truncated: 0 }] }));
	d.start();
	await flush();
	const [t] = tables(p);
	const labels = (pid: number) => rowButtonsView(d, t.rowActions, { values: d.rows('processes')!.find(r => r.pid === String(pid))! }).buttons.map(b => b.label);
	assert.deepEqual(labels(1503), ['End', 'Kill']);
	for (const pid of [1, 2, 77, 812]) assert.deepEqual(labels(pid), [], String(pid));
	d.stop();
});

test('Processes: End and Kill ask first, their confirming buttons naming the process', async () => {
	const { p, d } = pageData('rule4-processes', c => (c.method === 'get_processes' ? { result: [0, { processes: PROCS }] } : { result: [0, { total: 5, threads: 2, truncated: 0 }] }));
	d.start();
	await flush();
	const [t] = tables(p);
	const row = d.tableOf(t, d.rows('processes')!).rows.find(r => r.pid === '1503')!;
	const asked = rowButtonsView(d, t.rowActions, { values: row }, t.columns).buttons.map(b => [b.label, b.question?.label, b.question?.ask]);
	assert.deepEqual(asked, [
		['End', 'End dnsmasq (1503)', 'Send TERM to this process? It asks it to end. A service procd watches may be started again.'],
		['Kill', 'Kill dnsmasq (1503)', 'Send KILL to this process? It ends it at once, without a chance to clean up.'],
	]);
	// a process without a display name: the plain question
	const { who: _, ...nameless } = row;
	assert.deepEqual(rowButtonsView(d, t.rowActions, { values: nameless }, t.columns).buttons.map(b => b.question?.label), ['End', 'Kill']);
	d.stop();
});

// --- Connections: a package plugin's conntrack rows, names from luci-rpc's leases

const CONNS = [
	{ proto: 'tcp', family: '4', src: '192.168.1.10', sport: '50000', dst: '93.184.215.14', dport: '443', state: 'established', sent: '1000', received: '9000', bytes: '10000', service: 'https', uplink: 'wan' },
	{ proto: 'udp', family: '4', src: '192.168.1.10', sport: '40000', dst: '9.9.9.9', dport: '53', state: 'unreplied', sent: '80', received: '0', bytes: '80', service: 'dns', uplink: 'wan' },
	{ proto: 'tcp', family: '4', src: '198.51.100.7', sport: '60000', dst: '203.0.113.7', dport: '8080', nat_dst: '192.168.1.20', state: 'established', sent: '500', received: '200', bytes: '700', service: 'http', uplink: 'not translated' },
	{ proto: 'udp', family: '6', src: 'fd00::30', sport: '123', dst: '2001:db8::1', dport: '123', state: '', sent: '90', received: '90', bytes: '180', service: 'ntp', uplink: 'wan6' },
];
// 20 s on: the https download went on (10000 bytes more), the dns lookup is gone, the ntp counters were reset, a new connection
const CONNS2 = [
	{ ...CONNS[0], received: '19000', bytes: '20000' },
	{ ...CONNS[2], sent: '600', bytes: '800' },
	{ ...CONNS[3], sent: '10', received: '10', bytes: '20' },
	{ proto: 'tcp', family: '4', src: '192.168.1.20', sport: '41000', dst: '93.184.215.14', dport: '443', state: 'established', sent: '100', received: '5000', bytes: '5100', service: 'https', uplink: 'wan' },
];
const LEASES = [{ ipaddr: '192.168.1.10', hostname: 'laptop', macaddr: 'aa:bb:cc:00:00:01' }, { ipaddr: '192.168.1.20', hostname: 'nas', macaddr: 'aa:bb:cc:00:00:02' }];

test('Connections: totals per host, the list with names from the leases, where traffic goes; in one request', async () => {
	let polls = 0, clock = 1000;
	const { p, d, r } = pageData('rule4-connections', c => {
		if (c.method === 'get_connections') return { result: [0, { connections: polls++ ? CONNS2 : CONNS }] };
		if (c.method === 'get_counts') return { result: [0, { count: 4, limit: 15360, listed: 4, truncated: 0 }] };
		if (c.object === 'luci-rpc' && c.method === 'getDHCPLeases') return { result: [0, { dhcp_leases: LEASES }] };
		return undefined;
	}, () => clock);
	d.start();
	await flush();
	assert.deepEqual(r.requests.map(x => [...x].sort()), [['luci-rpc.getDHCPLeases', 'rule4-connections-sewr.get_connections', 'rule4-connections-sewr.get_counts']]);
	const [hosts, list] = tables(p);
	const rows = () => d.rows('connections')!;
	// per host: grouped at first, most traffic first, the hosts named
	const h = d.tableOf(hosts, d.looked(hosts, rows()));
	const hc = tableColumns(hosts, d.tableChoice(hosts));
	assert.deepEqual(h.rows.map(x => cellText(hc[0], x)), [
		{ main: 'laptop', sub: '192.168.1.10' }, { main: '198.51.100.7', sub: undefined }, { main: 'fd00::30', sub: undefined },
	]);
	assert.deepEqual(h.rows.map(x => [x.bytes, cellText(hc[4], x).main]), [['10080', '2'], ['700', '1'], ['180', '1']]);
	// the list: the port forward's LAN host named, IPv6 said
	const l = d.tableOf(list, d.looked(list, rows()));
	assert.deepEqual(cellText(list.columns[4], l.rows[2]), { main: 'nas', sub: '192.168.1.20' });
	assert.deepEqual(cellText(list.columns[0], l.rows[3]), { main: 'udp', sub: 'IPv6' });
	d.chooseTable(list, { text: 'laptop' });
	assert.equal(d.tableOf(list, d.looked(list, rows())).summary, '2 of 4 rows');
	// where traffic goes: by service, then by uplink; bytes a second since the poll before, so from the second
	const [flow] = allBlocks(p.blocks).filter((b): b is Extract<Block, { type: 'flow' }> => b.type === 'flow');
	const flows = (view = 0) => pluginFlow(flow, d.looked(flow, rows()), view);
	assert.deepEqual(flows().headers, ['Host', 'Service', 'Destination']);
	assert.deepEqual(flows(1).headers, ['Host', 'Uplink', 'Service']);
	assert.deepEqual([flows().flows, flows().empty], [[], 'Shown from the next poll: a rate takes two.']);
	clock += 20;
	await d.load(['connections']);
	// the download: 10000 bytes in 20 s, 500 a second; the new connection all it carried, 5100 bytes, 255; the forward 100 bytes, 5; the reset none;
	// the hosts named from the leases as the built-in names them (the name alone), an address with none as it is
	assert.deepEqual(flows().flows.map(f => [f.path, f.value]), [[['laptop', 'https', '93.184.215.14'], 500], [['nas', 'https', '93.184.215.14'], 255], [['198.51.100.7', 'http', '203.0.113.7'], 5]]);
	// as the built-in draws them
	assert.equal(flows().format(500), '500 B/s');
	assert.equal(flows().format(1258291), '1.20 MiB/s');
	assert.deepEqual(flows(1).flows.map(f => f.path), [['laptop', 'wan', 'https'], ['nas', 'wan', 'https'], ['198.51.100.7', 'not translated', 'http']]);
	d.stop();
});

for (const [name, mayRead] of [['no luci-rpc', true], ['leases the session may not read', false]] as const) {
	test(`Connections: ${name}: the addresses as they are, the rest shown`, async () => {
		const p = page('rule4-connections');
		let polls = 0;
		const r = endpoint(c => {
			if (c.method === 'get_connections') return { result: [0, { connections: polls++ ? CONNS2 : CONNS }] };
			if (c.method === 'get_counts') return { result: [0, { count: 4, limit: 15360, listed: 4, truncated: 0 }] };
			return { result: [4] };
		});
		const answers = new Map(pluginPageChecks(p).map(c => [accessKey(c), c.object !== 'luci-rpc' || mayRead]));
		let clock = 1000;
		const d = new PluginPageData(r.ubus, p, answers, undefined, { now: () => clock });
		d.start();
		await flush();
		if (!mayRead) assert.ok(!r.requests.some(x => [...x].includes('luci-rpc.getDHCPLeases')));
		const [hosts] = tables(p);
		const h = d.tableOf(hosts, d.looked(hosts, d.rows('connections')!));
		assert.equal(cellText(tableColumns(hosts, d.tableChoice(hosts))[0], h.rows[0]).main, '192.168.1.10');
		// the flows' hosts too, by address, from the second poll
		const [flow] = allBlocks(p.blocks).filter((b): b is Extract<Block, { type: 'flow' }> => b.type === 'flow');
		clock += 20;
		await d.load(['connections']);
		assert.deepEqual(pluginFlow(flow, d.looked(flow, d.rows('connections')!)).flows.map(f => f.path[0]), ['192.168.1.10', '192.168.1.20', '198.51.100.7']);
		d.stop();
	});
}

// === The second test (Second rule 4 test as built): Routing, DHCP leases,
// Startup, Cron, Diagnostics and Channel scan written as definitions
// (fixtures/rule4-*.json). Where a page calls sewr's own (sewr-monitor,
// sewr-system, sewr-cron, sewr-diag) the fixture calls a stand-in plugin of
// its own, rows as a built-in's adapter would make them: each such call is
// refused to a built-in today (not in BUILT_IN_CALLS), which the doc lists.

const FILES2 = ['rule4-routing', 'rule4-dhcp-leases', 'rule4-startup', 'rule4-cron', 'rule4-diagnostics', 'rule4-scan'];

test('the second six: each passes the checker and the schema, nothing left out', () => {
	for (const f of FILES2) {
		const json = JSON.parse(text(f));
		const r = checkDefinition(`${f}.json`, json);
		assert.ok(r.ok, `${f}: ${!r.ok && r.error}`);
		assert.deepEqual(r.def.contributions.map(c => c.left), [undefined], f);
		assert.deepEqual(validate(schema, json), [], f);
	}
});

test('the second six: the base system\'s calls as they are (odhcpd\'s leases, iwinfo\'s devices), the rest a stand-in plugin\'s', () => {
	const objects = Object.fromEntries(FILES2.map(f => [f, [...new Set(pluginPageChecks(page(f)).map(c => c.object))].sort()]));
	assert.deepEqual(objects, {
		'rule4-routing': ['dhcp', 'rule4-routing-sewr'],
		'rule4-dhcp-leases': ['dhcp'],
		'rule4-startup': ['rule4-startup-sewr'],
		'rule4-cron': ['rule4-cron-sewr'],
		'rule4-diagnostics': ['rule4-diagnostics-sewr'],
		'rule4-scan': ['iwinfo', 'rule4-scan-sewr'],
	});
});

// each stand-in's real call, as the code page makes it: refused to a
// built-in (sewr's own definition, checked with the exemption) today
const REAL: [file: string, at: 'sources' | 'actions', id: string, object: string, method: string, why: RegExp][] = [
	['rule4-routing', 'sources', 'routes', 'sewr-monitor', 'routes', /may not call sewr-monitor routes/],
	['rule4-routing', 'sources', 'policy', 'sewr-monitor', 'policy', /may not call sewr-monitor policy/],
	['rule4-routing', 'sources', 'neighbours', 'sewr-monitor', 'neighbours', /may not call sewr-monitor neighbours/],
	['rule4-startup', 'sources', 'rc_local', 'sewr-system', 'rc_local', /may not call sewr-system rc_local/],
	['rule4-startup', 'actions', 'save_rc_local', 'sewr-system', 'set_rc_local', /may not call sewr-system set_rc_local/],
	['rule4-startup', 'actions', 'start', 'rc', 'init', /a row's values goes only to sewr's own \(rc init isn't one\)/],
	['rule4-cron', 'sources', 'users', 'sewr-cron', 'users', /may not call sewr-cron users/],
	['rule4-cron', 'sources', 'tasks', 'sewr-cron', 'crontab', /may not call sewr-cron crontab/],
	['rule4-diagnostics', 'sources', 'tools', 'sewr-diag', 'tools', /may not call sewr-diag tools/],
	['rule4-diagnostics', 'actions', 'ping', 'sewr-diag', 'run', /may not call sewr-diag run/],
	['rule4-scan', 'actions', 'scan', 'sewr-monitor', 'scan', /may not call sewr-monitor scan/],
];

test('the second six as sewr\'s own: each real call of sewr\'s refused, the exemption only the first four pages\' calls', () => {
	for (const [f, at, id, object, method, why] of REAL) {
		const d = JSON.parse(text(f));
		d.id = `sewr-${f.slice('rule4-'.length)}`;
		// (only this call: the other buttons and sources kept apart)
		if (at === 'sources') {
			d.sources = { [id]: { ...d.sources[id], object, method } };
			delete d.actions;
		} else {
			d.actions = { [id]: { ...d.actions[id], call: { ...d.actions[id].call, object, method } } };
			delete d.sources;
		}
		d.contribute[0].blocks = [];
		const r = checkDefinition(`${d.id}.json`, d, { builtIn: true });
		assert.ok(!r.ok, `${f} ${object} ${method}`);
		assert.match(r.error, why, `${f} ${object} ${method}`);
	}
});

const reply = (o: object) => ({ result: [0, o] });
const blocksOf = <T extends Block['type']>(p: PluginPage, type: T) => allBlocks(p.blocks).filter((b): b is Extract<Block, { type: T }> => b.type === type);

// odhcpd's leases (dhcp ipv4leases), as ubus hands them: the MAC without colons
const ODHCPD = { device: {
	'br-lan': { leases: [
		{ mac: 'aabbcc000002', hostname: 'nas', address: '192.168.1.20', valid: 3600 },
		{ mac: 'aabbcc000003', hostname: '', address: '192.168.1.30', valid: 600 },
		{ mac: 'aabbcc000001', hostname: 'laptop', address: '192.168.1.10', valid: -1 },
	] },
	'br-guest': { leases: [{ mac: 'aabbcc000004', hostname: 'phone', address: '192.168.2.10', valid: 120 }] },
} };

// --- Routing: a stand-in for sewr-monitor's routes, policy and neighbours, read as core's parsers read them

const ROUTES = [
	{ family: '4', target: '0.0.0.0/0', via: '192.0.2.1', dev: 'wan', metric: '0' },
	{ family: '4', target: '192.168.1.0/24', via: 'directly', dev: 'br-lan', metric: '0' },
	{ family: '6', target: '::/0', via: 'fe80::1', dev: 'wan', metric: '1024' },
	{ family: '6', target: 'fd00::/64', via: 'directly', dev: 'br-lan', metric: '1024' },
];
const POLICY = [
	{ kind: 'rule', priority: '0', rule: 'from all lookup local' },
	{ kind: 'rule', priority: '100', rule: 'from 10.20.0.0/16 iif br-lab lookup vpn' },
	{ kind: 'route', table: 'vpn', target: '0.0.0.0/0', via: '10.8.0.1', dev: 'tun0', metric: '0' },
	{ kind: 'error', error: 'ip route: no answer' },
];
const NEIGHBOURS = [
	{ kind: 'note', source: 'ip', truncated: '0' },
	{ kind: 'neighbour', ip: '192.168.1.10', mac: 'aa:bb:cc:00:00:01', dev: 'br-lan', state: 'reachable' },
	{ kind: 'neighbour', ip: '192.168.1.40', mac: 'aa:bb:cc:00:00:09', dev: 'br-lan', state: 'stale' },
	{ kind: 'neighbour', ip: 'fe80::1', mac: 'aa:bb:cc:00:00:99', dev: 'wan', state: 'failed', router: '(router)' },
];
const routing = (c: FakeCall) => (c.method === 'get_routes' ? reply({ routes: ROUTES }) : c.method === 'get_policy' ? reply({ rows: POLICY })
	: c.method === 'get_neighbours' ? reply({ rows: NEIGHBOURS }) : c.object === 'dhcp' ? reply(ODHCPD) : undefined);

test('Routing: the routes by family, the default said; the rules and other tables; the neighbours named from the leases, by state; in one request', async () => {
	const { p, d, r } = pageData('rule4-routing', routing);
	d.start();
	await flush();
	assert.deepEqual(r.requests.map(x => [...x].sort()), [['dhcp.ipv4leases', 'rule4-routing-sewr.get_neighbours', 'rule4-routing-sewr.get_policy', 'rule4-routing-sewr.get_routes']]);
	const [v4, v6, rules, others, neigh] = tables(p);
	const rows = (t: Table) => d.tableOf(t, d.looked(t, d.rows(t.source)!)).rows;
	assert.deepEqual(mains(v4, rows(v4), 0), ['0.0.0.0/0 (default)', '192.168.1.0/24']);
	assert.deepEqual(mains(v6, rows(v6), 0), ['::/0 (default)', 'fd00::/64']);
	assert.deepEqual(mains(v4, rows(v4), 1), ['192.0.2.1', 'directly']);
	assert.deepEqual(mains(rules, rows(rules), 1), ['from all lookup local', 'from 10.20.0.0/16 iif br-lab lookup vpn']);
	assert.deepEqual(mains(others, rows(others), 0), ['vpn']);
	// a part of policy that failed, said
	const [failed, note] = blocksOf(p, 'values');
	assert.equal(d.valuesRow(failed, d.rows('policy')!)?.error, 'ip route: no answer');
	assert.equal(d.valuesRow(note, d.rows('neighbours')!)?.source, 'ip');
	// the host by address from odhcpd's leases; one without a lease shows its address again (the built-in: –)
	const n = rows(neigh);
	assert.deepEqual(n.map(x => cellText(neigh.columns[1], x).main), ['laptop', '192.168.1.40', 'fe80::1']);
	assert.deepEqual(cellText(neigh.columns[0], n[2]), { main: 'fe80::1', sub: '(router)' });
	// failed a problem, stale a warning; reachable in none (the built-in's green dot)
	assert.deepEqual(n.map(x => rowSeverity(neigh, x)), [undefined, 'warning', 'problem']);
	d.stop();
});

test('Routing: without the leases (not granted, or no odhcpd) the neighbours as they are', async () => {
	const p = page('rule4-routing');
	const r = endpoint(c => (c.object === 'dhcp' ? { result: [4] } : routing(c)));
	const d = new PluginPageData(r.ubus, p, new Map(pluginPageChecks(p).map(c => [accessKey(c), c.object !== 'dhcp'])));
	d.start();
	await flush();
	assert.ok(!r.requests.some(x => [...x].includes('dhcp.ipv4leases')));
	const neigh = tables(p)[4];
	assert.deepEqual(mains(neigh, d.tableOf(neigh, d.looked(neigh, d.rows('neighbours')!)).rows, 1), ['192.168.1.10', '192.168.1.40', 'fe80::1']);
	d.stop();
});

// --- DHCP leases: odhcpd's own reply (dhcp ipv4leases), every interface's

test('DHCP leases: odhcpd\'s leases of every interface, named hosts first by name, the seconds left, never for an infinite one', async () => {
	const { p, d, r } = pageData('rule4-dhcp-leases', c => (c.object === 'dhcp' && c.method === 'ipv4leases' ? reply(ODHCPD) : undefined));
	d.start();
	await flush();
	assert.deepEqual(r.requests.map(x => [...x]), [['dhcp.ipv4leases']]);
	const [t] = tables(p);
	const v = d.tableOf(t, d.rows('leases')!).rows;
	assert.deepEqual(mains(t, v, 0), ['laptop', 'nas', 'phone', '–']);
	assert.deepEqual(mains(t, v, 1), ['192.168.1.10', '192.168.1.20', '192.168.2.10', '192.168.1.30']);
	// the MAC as odhcpd hands it (the built-in: aa:bb:cc:00:00:01)
	assert.equal(mains(t, v, 2)[0], 'aabbcc000001');
	assert.equal(mains(t, v, 3)[0], 'never');
	assert.notEqual(mains(t, v, 3)[1], '3600');
	// no Make static: no button can stage a row into a form
	assert.equal(t.rowActions, undefined);
	d.stop();
});

// --- Startup: a stand-in for rc list (each script a row, by name) and rc init; rc.local as sewr-system hands it

const SERVICES = [
	{ name: 'dnsmasq', start: '19', stop: '10', enabled: '1', running: '1', can_stop: 'dnsmasq', can_disable: 'dnsmasq' },
	{ name: 'boot', start: '10', enabled: '1', can_disable: 'boot' },
	{ name: 'adblock', start: '30', stop: '99', enabled: '0', running: '0', can_start: 'adblock', can_enable: 'adblock' },
];
const RC_LOCAL = { text: '# Put your custom commands here\nexit 0\n', version: 'v1', exists: true, max: 32768 };

test('Startup: the scripts by name, running and at boot; per row only what fits it, Stop and Disable asked first naming the script; to the plugin\'s init', async () => {
	const calls: FakeCall[] = [];
	const { p, d } = pageData('rule4-startup', c => {
		calls.push(c);
		if (c.method === 'list') return reply({ services: SERVICES });
		if (c.method === 'get_rc_local') return reply(RC_LOCAL);
		if (c.method === 'init') return reply({});
		if (c.method === 'set_rc_local') return reply({ version: 'v2' });
		return undefined;
	});
	d.start();
	await flush();
	const [t] = tables(p);
	const v = d.tableOf(t, d.rows('services')!).rows;
	assert.deepEqual(mains(t, v, 0), ['adblock', 'boot', 'dnsmasq']);
	// a plain script (boot) has no running state
	assert.deepEqual(mains(t, v, 1), ['stopped', undefined, 'running']);
	assert.deepEqual(mains(t, v, 2), ['disabled', 'starts at boot', 'starts at boot']);
	const buttons = (name: string) => rowButtonsView(d, t.rowActions, { values: v.find(x => x.name === name)! }, t.columns).buttons;
	assert.deepEqual(buttons('adblock').map(b => b.label), ['Start', 'Enable']);
	assert.deepEqual(buttons('boot').map(b => b.label), ['Disable']);
	assert.deepEqual(buttons('dnsmasq').map(b => [b.label, b.question?.label]), [['Stop', 'Stop dnsmasq'], ['Disable', 'Disable dnsmasq']]);
	// by start order: the column's sort
	d.chooseTable(t, { sort: { column: 3, descending: false } });
	assert.deepEqual(mains(t, d.tableOf(t, d.rows('services')!).rows, 0), ['boot', 'dnsmasq', 'adblock']);
	await d.runRow('start', { values: v[0] });
	assert.deepEqual(calls.filter(c => c.method === 'init').map(c => c.params), [{ name: 'adblock', action: 'start' }]);
	// rc.local: read, edited, written back with the version read
	const [file] = blocksOf(p, 'file');
	assert.equal(d.state.files.rc_local.text, RC_LOCAL.text);
	d.editFile('rc_local', 'echo hi\nexit 0\n');
	await d.saveFile(file);
	assert.deepEqual(calls.filter(c => c.method === 'set_rc_local').map(c => c.params), [{ text: 'echo hi\nexit 0\n', version: 'v1' }]);
	d.stop();
});

// --- Cron: a stand-in for sewr-cron's users and crontab, the lines read as rows (core's parseCrontab, describeSchedule)

const cronLines = (user: string) => [
	{ kind: 'entry', user, line: '2', raw: '*/5 * * * * /usr/bin/check', schedule: '*/5 * * * *', when: 'every 5 minutes', command: '/usr/bin/check', enabled: '1', on_line: '2' },
	{ kind: 'entry', user, line: '3', raw: '#0 4 * * 1 /sbin/reboot', schedule: '0 4 * * 1', when: 'at 04:00 on Monday', command: '/sbin/reboot', enabled: '0', off_line: '3' },
	{ kind: 'kept', text: 'One comment is kept as it is.' },
];

test('Cron: whose crontab a choice from the router\'s users; the tasks in words, Turn off or on and Remove per row; a new task from a panel', async () => {
	const calls: FakeCall[] = [];
	const { p, d } = pageData('rule4-cron', c => {
		calls.push(c);
		if (c.method === 'get_users') return reply({ users: [{ name: 'root', label: 'root' }, { name: 'logd', label: 'logd (uid 0: runs as root)' }] });
		if (c.method === 'get_tasks') return reply({ lines: cronLines(String((c.params as { user: string }).user)) });
		return reply({});
	});
	d.start();
	await flush();
	assert.deepEqual(d.choices('user'), [['root', 'root'], ['logd', 'logd (uid 0: runs as root)']]);
	assert.deepEqual(calls.filter(c => c.method === 'get_tasks').map(c => c.params), [{ user: 'root' }]);
	const [t] = tables(p);
	const v = d.tableOf(t, d.rows('tasks')!).rows;
	assert.deepEqual(v.map(x => cellText(t.columns[0], x)), [{ main: 'every 5 minutes', sub: '*/5 * * * *' }, { main: 'at 04:00 on Monday', sub: '0 4 * * 1' }]);
	const labels = (row: Row) => rowButtonsView(d, t.rowActions, { values: row }, t.columns).buttons.map(b => b.label);
	assert.deepEqual([labels(v[0]), labels(v[1])], [['Turn off', 'Remove'], ['Turn on', 'Remove']]);
	assert.equal(d.valuesRow(blocksOf(p, 'values')[0], d.rows('tasks')!)?.text, 'One comment is kept as it is.');
	await d.runRow('turn_off', { values: v[0] });
	assert.deepEqual(calls.filter(c => c.method === 'set_enabled').map(c => c.params), [{ user: 'root', line: 2, raw: '*/5 * * * * /usr/bin/check', enabled: false }]);
	// another user's crontab
	d.setInput('user', 'logd');
	await flush();
	assert.deepEqual(calls.filter(c => c.method === 'get_tasks').map(c => c.params).at(-1), { user: 'logd' });
	// a new task: the user typed again (a button takes no input), the schedule one line, checked by the plugin
	await d.run('add');
	assert.deepEqual(d.panels.view('add')?.fields.map(f => [f.field.name, f.value]), [['user', 'root'], ['schedule', '0 4 * * *'], ['command', '']]);
	d.panels.type('add', 'command', '/usr/bin/backup');
	await d.panels.run('add');
	assert.deepEqual(calls.filter(c => c.method === 'add_task').map(c => c.params), [{ user: 'root', schedule: '0 4 * * *', command: '/usr/bin/backup' }]);
	d.stop();
});

// --- Diagnostics: a stand-in for sewr-diag's tools and run, a run's output its reply's text

test('Diagnostics: the tools the router has; a tool\'s button asks the target, checked as a host, and shows the output', async () => {
	const calls: FakeCall[] = [];
	const { p, d } = pageData('rule4-diagnostics', c => {
		calls.push(c);
		if (c.method === 'get_tools') return reply({ tools: [{ id: 'ping', label: 'Ping (IPv4)', help: '5 echo requests, 1 s apart' }, { id: 'nslookup', label: 'DNS lookup (nslookup)', help: 'through the router\'s resolver' }] });
		if (c.method === 'run') return reply({ text: 'PING openwrt.org (1.2.3.4): 56 data bytes\n5 packets transmitted, 5 received', notes: ['done in 4.1 s'] });
		return undefined;
	});
	d.start();
	await flush();
	const [t] = tables(p);
	assert.deepEqual(cellText(t.columns[1], d.rows('tools')![0]), { main: 'Ping (IPv4)', sub: '5 echo requests, 1 s apart' });
	assert.deepEqual(actionsView(d, blocksOf(p, 'actions')[0]).buttons.map(b => b.action.label), ['Ping (IPv4)…', 'Ping (IPv6)…', 'Traceroute (IPv4)…', 'Traceroute (IPv6)…', 'DNS lookup…']);
	await d.run('ping');
	d.panels.type('ping', 'target', '; reboot');
	await d.panels.run('ping');
	assert.ok(d.panels.view('ping')?.fields[0].error);
	assert.ok(!calls.some(c => c.method === 'run'));
	d.panels.type('ping', 'target', 'openwrt.org');
	await d.panels.run('ping');
	assert.deepEqual(calls.filter(c => c.method === 'run').map(c => c.params), [{ tool: 'ping', target: 'openwrt.org' }]);
	assert.match(d.panels.view('ping')?.show?.text ?? '', /5 packets transmitted/);
	d.stop();
});

// --- Channel scan: iwinfo's devices as they are; a stand-in for sewr-monitor's scan that keeps the last scan's rows

const SCANNED = [
	{ kind: 'scan', at: '1791239000', device: 'wlan0', networks: '3', own_channel: '6' },
	{ kind: 'channel', band: '2g', channel: '1', networks: '1' },
	{ kind: 'channel', band: '2g', channel: '6', networks: '2' },
	{ kind: 'channel', band: '2g', channel: '11', networks: '0' },
	{ kind: 'channel', band: '5g', channel: '36', networks: '1' },
	{ kind: 'network', ssid: 'Home', channel: '6', detail: '2.4 GHz', signal: '-48', encryption: 'WPA2 PSK (CCMP)', bssid: 'aa:bb:cc:00:01:01' },
	{ kind: 'network', ssid: '', mode: 'Ad-Hoc', channel: '1', detail: '2.4 GHz, 40 MHz', signal: '-80', encryption: 'open', bssid: 'aa:bb:cc:00:01:02' },
	{ kind: 'network', ssid: 'Office', channel: '36', detail: '5 GHz, 80 MHz', signal: '-67', encryption: 'WPA3 SAE (CCMP)', bssid: 'aa:bb:cc:00:01:03' },
];

test('Channel scan: never by itself; Scan on an interface\'s row, then busy channels per band and the networks seen', async () => {
	const calls: FakeCall[] = [];
	let scanned = false;
	const { p, d } = pageData('rule4-scan', c => {
		calls.push(c);
		if (c.object === 'iwinfo' && c.method === 'devices') return reply({ devices: ['wlan0', 'wlan1'] });
		if (c.method === 'get_results') return reply({ rows: scanned ? SCANNED : [] });
		if (c.method === 'scan') return (scanned = true, reply({}));
		return undefined;
	});
	d.start();
	await flush();
	assert.ok(!calls.some(c => c.method === 'scan'));
	const [devices, nets] = tables(p);
	assert.deepEqual(mains(devices, d.rows('devices')!, 0), ['wlan0', 'wlan1']);
	assert.deepEqual(d.rows('scan'), []);
	await d.runRow('scan', { values: d.rows('devices')![0] });
	assert.deepEqual(calls.filter(c => c.method === 'scan').map(c => c.params), [{ device: 'wlan0' }]);
	const rows = d.rows('scan')!;
	// (the blocks' where: each band its channels, the table the networks, from all the rows)
	const [b2, b5] = blocksOf(p, 'bars');
	assert.deepEqual(pluginBars(b2, rows).bars.map(b => [b.label, b.values[0]]), [['1', 1], ['6', 2], ['11', 0]]);
	assert.deepEqual(pluginBars(b5, rows).bars.map(b => b.label), ['36']);
	const n = d.tableOf(nets, rows).rows;
	assert.deepEqual(n.map(x => cellText(nets.columns[0], x)), [{ main: 'Home', sub: undefined }, { main: 'Ad-Hoc' }, { main: 'Office', sub: undefined }]);
	assert.deepEqual(mains(nets, n, 2), ['-48 dBm', '-80 dBm', '-67 dBm']);
	d.stop();
});
