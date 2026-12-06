// sewr's own definitions (docs/extensions.md, step 8 item 1;
// core/src/built-in-defs.ts): checked by the package checker with the
// exemption only the client passes for its own (rule 6), which allows
// exactly the sewr-monitor calls the four built-in pages make; their ids
// begin sewr-, which no package's may. The same JSON from the router
// (ext.d) is refused, and nothing a definition says makes it a built-in.
// Beside the JSON they carry code a definition can't (rule 4): a source's
// rows from sewr-monitor's reply as it is, through core's parsers; a
// button's params are typed by its call's types, as a package's are.
// Test-only definitions
// (the rule 4 kernel log fixture calling sewr-monitor dmesg, a processes
// page) prove the mechanism; the pages replaced so far are tested in
// system-log.test.ts, kernel-log.test.ts, processes-page.test.ts and
// connections-page.test.ts.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey } from '../src/client.ts';
import { BUILT_IN_DEFINITIONS, type BuiltInDefinition, builtInChecks, checkBuiltIns, conntrackRows, dmesgRows, processRows, withBuiltIns } from '../src/built-in-defs.ts';
import { checkDefinition, checkExtensions } from '../src/ext.ts';
import { replyAt } from '../src/format-value.ts';
import { parseDmesg } from '../src/kmsg.ts';
import { BUILT_IN_ACCESS, kernelLogNeeds } from '../src/page-access.ts';
import { navigation, PAGES } from '../src/pages.ts';
import { allBlocks, type Block, BUILT_IN_CALLS, pluginPageChecks, replyRows, Unavailable } from '../src/plugin-page.ts';
import { parseProcesses } from '../src/processes.ts';
import { cellText, PluginPageData, rowCall, rowSeverity } from '../src/views/plugin-page.ts';
import { endpoint } from './router.ts';
import * as proc from './proc.ts';

// the rule 4 kernel log, as sewr's own: sewr-monitor dmesg, whose reply
// ({ text, uptime }) its rows adapter reads (the parse is never used), the
// built-in page's title (a test copy, beside the real one in
// BUILT_IN_DEFINITIONS: kernel-log.test.ts)
function kernelLog(): Record<string, unknown> {
	const d = JSON.parse(readFileSync(new URL('./fixtures/rule4-kernel-log.json', import.meta.url), 'utf8'));
	d.id = 'sewr-kernel-log';
	d.sources.lines = { ...d.sources.lines, object: 'sewr-monitor', method: 'dmesg', parse: { as: 'json', path: [] } };
	d.contribute[0].title = 'Kernel log';
	return d;
}
const KERNEL_LOG_COPY: BuiltInDefinition = { path: '/kernel-log', definition: kernelLog(), rows: { lines: dmesgRows } };

// a page with one source and one row button, each call given
function page(source: object, button?: object, id = 'sewr-tasks'): Record<string, unknown> {
	return {
		sewr: 2, id,
		sources: { rows: { ...source, parse: { as: 'json', path: ['processes'] } } },
		...(button ? { actions: { end: { label: 'End', call: button } } } : {}),
		contribute: [{
			slot: 'menu', title: 'Processes', group: 'Status',
			blocks: [{ type: 'table', source: 'rows', columns: [{ label: 'PID', field: 'pid' }], ...(button ? { rowActions: ['end'] } : {}) }],
		}],
	};
}
const KILL = { object: 'sewr-monitor', method: 'kill', params: { pid: { row: 'pid' }, start: { row: 'start' }, signal: 'TERM' } };
const PROCESSES = { object: 'sewr-monitor', method: 'processes' };
const PROCESSES_PAGE: BuiltInDefinition = { path: '/processes', definition: page(PROCESSES, { ...KILL, types: { pid: 'int' } }), rows: { rows: processRows } };
const builtIn = (d: Record<string, unknown>) => checkDefinition(`${String(d.id)}.json`, d, { builtIn: true });
const pkg = (d: Record<string, unknown>) => checkDefinition(`${String(d.id)}.json`, d);
// as a package would have it: its own object, its id not sewr's
const asPackage = (d: Record<string, unknown>) => ({ ...d, id: 'tasks' });
const OWN = { object: 'tasks-sewr', method: 'get_processes' };

test('the exemption: exactly the sewr-monitor calls the four pages make, kill from a button only; frozen', () => {
	assert.deepEqual(BUILT_IN_CALLS, { 'sewr-monitor': { read: ['dmesg', 'processes', 'conntrack'], button: ['kill'] } });
	assert.ok(Object.isFrozen(BUILT_IN_CALLS) && Object.isFrozen(BUILT_IN_CALLS['sewr-monitor']));
	assert.ok(Object.isFrozen(BUILT_IN_CALLS['sewr-monitor'].read) && Object.isFrozen(BUILT_IN_CALLS['sewr-monitor'].button));
	assert.throws(() => (BUILT_IN_CALLS['sewr-monitor'].read as string[]).push('stats'));
	assert.ok(Object.isFrozen(BUILT_IN_DEFINITIONS));
	assert.throws(() => (BUILT_IN_DEFINITIONS as BuiltInDefinition[]).push(KERNEL_LOG_COPY));
});

test('a built-in kernel log calling sewr-monitor dmesg: passes with the exemption, refused without it', () => {
	const r = builtIn(kernelLog());
	assert.ok(r.ok, !r.ok ? r.error : '');
	assert.deepEqual(r.def.contributions.map(c => c.left), [undefined]);
	const p = pkg(asPackage(kernelLog()));
	assert.ok(!p.ok);
	assert.match(p.error, /may not call sewr-monitor/);
});

test('the same JSON from the router (ext.d) is refused: no file there is a built-in', () => {
	const ext = checkExtensions([{ name: 'sewr-kernel-log.json', key: 'k1', text: JSON.stringify(kernelLog()) }]);
	assert.deepEqual(ext.definitions, []);
	assert.equal(ext.refused.length, 1);
	assert.match(ext.refused[0].error, /begins sewr/);
	// and under a package's id, for its call
	const as = checkExtensions([{ name: 'kernel-log.json', key: 'k1', text: JSON.stringify({ ...kernelLog(), id: 'kernel-log' }) }]);
	assert.equal(as.refused.length, 1);
	assert.match(as.refused[0].error, /may not call sewr-monitor/);
});

test('built-in ids begin sewr-, a package\'s never sewr: no package\'s page takes a built-in\'s id', () => {
	const own = page(OWN, undefined, 'kernel-log');
	assert.ok(pkg(own).ok);
	// a package's sewr-kernel-log, or any id beginning sewr, is refused
	for (const id of ['sewr-kernel-log', 'sewr', 'sewrish']) {
		const r = pkg(page(OWN, undefined, id));
		assert.ok(!r.ok, id);
		assert.match(r.error, /begins sewr/);
	}
	// a built-in's that doesn't begin sewr- is refused too
	const b = builtIn(page(PROCESSES, undefined, 'tasks'));
	assert.ok(!b.ok);
	assert.match(b.error, /a built-in's begins sewr-/);
	assert.throws(() => checkBuiltIns([{ path: '/processes', definition: page(PROCESSES, undefined, 'processes') }]), /begins sewr-/);
	// the checked page's id is the built-in's, not a package's
	assert.equal(checkBuiltIns([KERNEL_LOG_COPY])[0].page.id, 'sewr-kernel-log');
});

test('nothing a definition says makes it a built-in', () => {
	// one that passes as a package: a key saying it's sewr's is refused as unknown
	assert.ok(pkg(page(OWN, undefined, 'tasks')).ok);
	for (const k of ['builtIn', 'builtin', 'sewr-own']) {
		const r = pkg({ ...page(OWN, undefined, 'tasks'), [k]: true });
		assert.ok(!r.ok, k);
		assert.match(r.error, new RegExp(`unknown key “${k}”`), k);
	}
	// a key the checker refuses as a new format, even with the exemption
	const b = builtIn({ ...kernelLog(), builtIn: true });
	assert.ok(!b.ok);
	assert.match(b.error, /unknown key “builtIn”/);
	// nor keys naming the adapters: they're never read from the JSON
	for (const k of ['rows', 'params']) {
		const r = builtIn({ ...kernelLog(), [k]: { lines: 'dmesg' } });
		assert.ok(!r.ok, k);
		assert.match(r.error, new RegExp(`unknown key “${k}”`), k);
	}
	// (on a source or a call: unknown, so the page is left out, which sewr's own never is)
	const s = kernelLog();
	(s.sources as Record<string, Record<string, unknown>>).lines.rows = 'dmesg';
	assert.throws(() => checkBuiltIns([{ path: '/kernel-log', definition: s }]), /unknown key “rows”/);
	const t = { path: '/processes', definition: page(PROCESSES, { ...KILL, typeParams: 'kill' }) };
	assert.throws(() => checkBuiltIns([t]), /typeParams/);
});

test('nothing broader: another sewr-monitor method, sewr\'s other objects, kill from a source', () => {
	for (const [object, method] of [['sewr-monitor', 'stats'], ['sewr-monitor', 'history'], ['sewr-monitor', 'scan'], ['sewr', 'history'], ['sewr-ext', 'list'], ['session', 'access'], ['uci', 'get']]) {
		const r = builtIn(page({ object, method }));
		assert.ok(!r.ok, `${object} ${method}`);
	}
	const k = builtIn(page({ object: 'sewr-monitor', method: 'kill' }));
	assert.ok(!k.ok);
	assert.match(k.error, /only a button may call it/);
	// and its own ID-sewr: that name is a package's
	assert.ok(!builtIn(page({ object: 'sewr-tasks-sewr', method: 'get_processes' })).ok);
	assert.ok(pkg(page(OWN, undefined, 'tasks')).ok);
	// a row's values to another object than sewr's own
	const o = builtIn(page(PROCESSES, { object: 'luci-rpc', method: 'getDHCPLeases', params: { pid: { row: 'pid' } } }));
	assert.ok(!o.ok);
	assert.match(o.error, /goes only to sewr's own/);
});

test('kill from a row button, the row\'s pid and start its params: with the exemption only', () => {
	const r = builtIn(page(PROCESSES, KILL));
	assert.ok(r.ok, !r.ok ? r.error : '');
	assert.ok(!pkg(asPackage(page(PROCESSES, KILL))).ok);
});

test('a built-in\'s call takes only a row\'s values: a panel\'s, a parent\'s, the address, the upload, a typed input refused as such', () => {
	const refusedAs = (d: Record<string, unknown>) => {
		const r = builtIn(d);
		assert.ok(!r.ok);
		assert.match(r.error, /a built-in's call takes only a row's values/);
		assert.doesNotMatch(r.error, /definition's own object/);
	};
	refusedAs(page(PROCESSES, { ...KILL, params: { pid: { field: 'pid' } } }));
	refusedAs(page(PROCESSES, { ...KILL, params: { pid: { row: 'pid' }, start: { parent: 'start' } } }));
	refusedAs(page(PROCESSES, { ...KILL, params: { pid: { row: 'pid' }, at: { host: true } } }));
	refusedAs(page(PROCESSES, { ...KILL, params: { pid: { row: 'pid' }, id: { upload: true } } }));
	const typed = page(PROCESSES);
	typed.inputs = { name: { label: 'Name', type: 'text', validate: 'hostname' } };
	(typed.sources as Record<string, Record<string, unknown>>).rows.params = { name: { input: 'name' } };
	refusedAs(typed);
	// a package's says its own object, as before
	const p = pkg({ ...page({ object: 'luci-rpc', method: 'getDHCPLeases' }, { object: 'luci-rpc', method: 'x', params: { pid: { field: 'pid' } } }), id: 'tasks' });
	assert.ok(!p.ok);
	assert.match(p.error, /goes only to the definition's own object, tasks-sewr/);
});

test('a built-in\'s sources: sewr-monitor\'s reply as it is, its rows through core\'s parsers', () => {
	const [kernel] = checkBuiltIns([KERNEL_LOG_COPY]);
	const lines = kernel.page.sources.get('lines')!;
	const reply = { text: proc.dmesg, uptime: '400.00 300.00\n' };
	const rows = replyRows(lines, reply, 1_800_000_000_000);
	const parsed = parseDmesg(proc.dmesg, 400, 1_800_000_000_000);
	assert.equal(rows.length, parsed.length);
	assert.deepEqual(rows.map(r => r.msg), parsed.map(e => e.message));
	assert.deepEqual({ ...rows[0] }, { ...rows[0], ago: '400', boot: '0', level: 'kern.notice', severity: 'notice', priority: '5' });
	assert.ok(rows.every(r => Object.values(r).every(v => typeof v === 'string')));
	// each line's age (the uptime less its boot): drawn as the code page's time, the reply's less it
	assert.deepEqual({ ...dmesgRows(reply)[5] }, {
		ago: '100', boot: '300', level: parsed[5].facility + '.err', severity: 'err', priority: String(parsed[5].priority), msg: parsed[5].message,
	});
	assert.deepEqual(rows.map(r => Math.round(replyAt(r)! - Number(r.ago) * 1000)), parsed.map(e => e.time));
	// no uptime: each line the reply's time, as there
	assert.deepEqual(dmesgRows({ text: proc.dmesg, uptime: '' }).map(r => r.ago), parsed.map(() => '0'));
	// a reply the plugin couldn't read, or busy: what the code page says
	assert.throws(() => replyRows(lines, { error: 'failed' }), /the router can't read it/);
	assert.throws(() => replyRows(lines, { refused: 'busy', what: 'limit' }), /busy/);
	// the checked definition's own source is left as it was: no adapter there
	const r = builtIn(kernelLog());
	assert.ok(r.ok);
	assert.equal((r.def.contributions[0].value as { sources: Map<string, { rows?: unknown }> }).sources.get('lines')!.rows, undefined);
});

test('a built-in\'s processes: the plugin\'s stat fields and users as rows, the ticks and the CPUs\' total (%CPU: a rate across polls, item 6)', () => {
	const [tasks] = checkBuiltIns([PROCESSES_PAGE]);
	const reply = {
		self: 310, cpu: 'cpu  1264018 3903 538004 60376157 56097 157534 61213 0 0 0', truncated: false,
		users: [{ uid: 0, name: 'root' }, { uid: 81, name: 'ubus' }],
		processes: [
			{ pid: 310, uid: 0, comm: 'rpcd', state: 'R', ppid: 6, flags: 4194304, utime: 5, stime: 2, start: '5131329', rss: 956 * 4096, cmd: '/sbin/rpcd -s /var/run/ubus/ubus.sock -t 30' },
			{ pid: 388, uid: 81, comm: 'uhttpd', state: 'S', ppid: 6, flags: 4194560, utime: 0, stime: 0, start: '5131338', rss: 425 * 4096, cmd: '/usr/sbin/uhttpd -f -h /www', service: 'uhttpd' },
			{ pid: 7, uid: 0, comm: 'kworker/0:1-events', state: 'I', ppid: 2, flags: 69238880, utime: 0, stime: 31, start: '12', rss: 0, cmd: '' },
			{ pid: 901, uid: 0, comm: 'long up', state: 'S', ppid: 1, flags: 4194560, utime: 0, stime: 0, start: '3000000000', rss: 4096, cmd: 'sleep 60' },
		],
	};
	const rows = replyRows(tasks.page.sources.get('rows')!, reply);
	assert.deepEqual({ ...rows[0] }, {
		pid: '310', ppid: '6', user: 'root', state: 'R', name: 'rpcd', command: '/sbin/rpcd -s /var/run/ubus/ubus.sock -t 30', note: 'self', rss: String(956 * 4096),
		ticks: '7', cpu_total: String(1264018 + 3903 + 538004 + 60376157 + 56097 + 157534 + 61213), start: '5131329', kind: 'process', self: '1', who: 'rpcd (310)',
		total: '4', threads: '1', truncated: '0',
	});
	assert.ok(rows.every(r => r.cpu_total === rows[0].cpu_total));
	assert.equal(rows[1].user, 'ubus');
	assert.equal(rows[1].service, 'uhttpd');
	assert.equal(rows[2].kind, 'thread');
	assert.equal(rows[2].command, '[kworker/0:1-events]', 'a kernel thread: its name, as the code page showed it');
	assert.equal(rows[2].rss, undefined, 'no memory: none, drawn – as on the code page');
	assert.equal(rows[3].start, '3000000000');
	// the kill buttons' start: none for rpcd itself and kernel threads, forced for uhttpd
	assert.deepEqual(rows.map(r => [r.kill_start, r.force_start]), [[undefined, undefined], [undefined, '5131338'], [undefined, undefined], ['3000000000', undefined]]);
	// why a row has none, as a code: the Command column's map words it under the command (as the code page's opened row said it)
	assert.deepEqual(rows.map(r => r.note), ['self', undefined, undefined, undefined]);
	assert.equal(processRows({ processes: [{ pid: 1, comm: 'procd', ppid: 0, start: '1' }] })[0].note, 'init');
	const [processes] = checkBuiltIns(BUILT_IN_DEFINITIONS.filter(x => x.path === '/processes'));
	const command = allBlocks(processes.page.blocks).flatMap(b => (b.type === 'table' ? b.columns : [])).find(c => c.field === 'command')!;
	assert.deepEqual(rows.slice(0, 2).map(r => cellText(command, r).sub), ['(answers sewr: not killed from here)', undefined]);
	assert.equal(cellText(command, { command: '/sbin/procd', note: 'init' }).sub, '(pid 1: not killed from here)');
	assert.ok(rows.every(r => !('cpu' in r)));
	assert.deepEqual(processRows({ processes: [{ pid: 'x' }] }), []);
});

test('a built-in\'s conntrack: the table\'s lines as rows, the bytes both ways for a flow\'s rate; the counts a row of their own, last', () => {
	const all = conntrackRows({ text: proc.conntrack, count: 3, limit: 15360, max: 262144 });
	assert.equal(all.length, 9);
	assert.deepEqual({ ...all[8] }, { kind: 'counts', count: '3', limit: '15360', listed: '8' });
	const rows = all.slice(0, 8);
	assert.ok(rows.every(r => r.kind === 'connection' && r.count === undefined));
	assert.deepEqual({ ...rows[0] }, {
		kind: 'connection', family: '4', proto: 'tcp', state: 'ESTABLISHED', timeout: '7439', src: '192.168.1.50', dst: '198.51.100.10', sport: '50422', dport: '443', service: 'https',
		uplink: '203.0.113.7', nat_src: '203.0.113.7', sent: '1830', received: '58210', bytes: '60040',
	});
	assert.ok(rows.every(r => r.bytes === undefined || Number(r.bytes) === Number(r.sent ?? 0) + Number(r.received ?? 0)));
	// the kernel's states, unreplied apart; IPv6 said; not masqueraded; a port forward's LAN host
	assert.deepEqual(rows.map(r => r.state), ['ESTABLISHED', 'TIME_WAIT', undefined, undefined, undefined, 'ESTABLISHED', undefined, 'SYN_SENT']);
	assert.deepEqual(rows.map(r => r.unreplied), [undefined, undefined, undefined, '1', undefined, undefined, undefined, '1']);
	// every state of TCP, SCTP and DCCP in words, none shown as the kernel names it
	const [connections] = checkBuiltIns(BUILT_IN_DEFINITIONS.filter(x => x.path === '/connections'));
	const state = allBlocks(connections.page.blocks).flatMap(x => (x.type === 'table' ? x.columns : [])).find(c => c.field === 'state')!;
	assert.deepEqual(['SYN_SENT2', 'SHUTDOWN_ACK_SENT', 'COOKIE_ECHOED', 'PARTOPEN', 'TIMEWAIT'].map(x => cellText(state, { state: x }).main),
		['syn sent2', 'shutdown ack sent', 'cookie echoed', 'partopen', 'timewait']);
	assert.deepEqual(cellText(state, { state: 'SYN_SENT', unreplied: '1' }), { main: 'syn sent', sub: '(no reply)' });
	assert.deepEqual(rows.map(r => r.ipv6), [undefined, undefined, undefined, undefined, undefined, 'IPv6', undefined, undefined]);
	assert.deepEqual([rows[2].uplink, rows[7].nat_dst, rows[7].bytes], [undefined, '192.168.1.50', undefined]);
	// cut: the router's limit, a number the page formats (0.1.4's 64 KiB as it says)
	assert.equal(conntrackRows({ text: proc.conntrack, truncated: true, count: 9000, limit: 15360, max: 262144 }).at(-1)!.cut, '262144');
	assert.equal(conntrackRows({ text: proc.conntrack, truncated: true, count: 9000, limit: 15360, max: 65536 }).at(-1)!.cut, '65536');
	// none: the counts still
	assert.deepEqual(conntrackRows({ text: '', count: 0, limit: 15360, max: 262144 }).map(r => ({ ...r })), [{ kind: 'counts', count: '0', limit: '15360', listed: '0' }]);
	// no nf_conntrack: something the router hasn't got, not an error
	assert.throws(() => conntrackRows({ missing: true }), (e: unknown) => e instanceof Unavailable && /^no connection tracking/.test(e.message));
});

test('a built-in processes page: %CPU as a column\'s rate of the adapter\'s ticks per the CPUs\' total, as parseProcesses works it out', async () => {
	const def = page(PROCESSES);
	(def.sources as any).rows.poll = 5;
	const table = (def.contribute as any)[0].blocks[0];
	table.columns.push({ label: 'CPU', field: 'cpu', format: 'percent', rate: { of: 'ticks', per: 'cpu_total', scale: 100 } });
	table.rateBy = ['pid', 'start'];
	table.state = { field: 'cpu', atLeast: { warning: 50 } };
	const [tasks] = checkBuiltIns([{ path: '/processes', definition: def, rows: { rows: processRows } }]);
	const proc = (pid: number, start: string, utime: number) => ({ pid, uid: 0, comm: `p${pid}`, state: 'R', ppid: 1, flags: 0, utime, stime: 1, start, rss: 0, cmd: '' });
	const replies = [
		{ cpu: 'cpu  100 0 100 800 0 0 0 0', processes: [proc(10, '1', 5), proc(11, '2', 50), proc(12, '3', 0)] },
		// 400 ticks of all CPUs later: 10 grew 300 (75 %), 11 grew 20 (5 %), 12 another process on the pid, 13 new
		{ cpu: 'cpu  300 0 300 800 0 0 0 0', processes: [proc(10, '1', 305), proc(11, '2', 70), proc(12, '9', 4), proc(13, '4', 1)] },
	];
	let n = 0;
	const r = endpoint(c => (c.object === 'sewr-monitor' && c.method === 'processes' ? { result: [0, replies[Math.min(n++, 1)]] } : undefined));
	const d = new PluginPageData(r.ubus, tasks.page, new Map(pluginPageChecks(tasks.page).map(c => [accessKey(c), true])), undefined, { now: () => 1000 + n * 5 });
	try {
		await d.load();
		const t = tasks.page.blocks[0] as Extract<Block, { type: 'table' }>;
		assert.ok(d.tableOf(t, d.rows('rows')!).rows.every(x => x.cpu === undefined));
		await d.load();
		const rows = d.tableOf(t, d.rows('rows')!).rows;
		const before = parseProcesses(replies[0]);
		const want = parseProcesses(replies[1], before);
		assert.deepEqual(rows.map(x => [x.pid, x.cpu]), want.processes.map(p => [String(p.pid), p.cpu === undefined ? undefined : String(p.cpu)]));
		assert.deepEqual(rows.map(x => x.cpu), ['75', '5', undefined, undefined]);
		assert.deepEqual(rows.map(x => rowSeverity(t, x)), ['warning', undefined, undefined, undefined]);
	} finally {
		d.stop();
	}
});

test('a built-in\'s kill: pid an int (its call\'s types), start a string, as rpcd takes them', async () => {
	const [tasks] = checkBuiltIns([PROCESSES_PAGE]);
	const end = tasks.page.actions.get('end')!;
	const built = rowCall(end.call, { values: { pid: '1503', start: '3000000000', user: 'root' } })!;
	assert.deepEqual(built, { object: 'sewr-monitor', method: 'kill', params: { pid: 1503, start: '3000000000', signal: 'TERM' } });
	// without types: as rowCall sends a row's values, strings
	const plain = builtIn(page(PROCESSES, KILL));
	assert.ok(plain.ok);
	const raw = (plain.def.contributions[0].value as { actions: Map<string, { call: Parameters<typeof rowCall>[0] }> }).actions.get('end')!.call;
	assert.deepEqual(rowCall(raw, { values: { pid: '1503', start: '1' } })!.params, { pid: '1503', start: '1', signal: 'TERM' });
});

test('a built-in page keeps the built-in page\'s place, title and access in the navigation', () => {
	// (sewr's own: the System log, Kernel log, Processes and Connections, system-log.test.ts, kernel-log.test.ts, processes-page.test.ts and connections-page.test.ts)
	assert.deepEqual(checkBuiltIns().map(b => b.info.path), ['/log', '/kernel-log', '/processes', '/connections']);
	const built = checkBuiltIns([KERNEL_LOG_COPY]);
	assert.equal(built.length, 1);
	const b = built[0].page;
	assert.equal(b.path, '/kernel-log');
	assert.equal(b.title, 'Kernel log');
	assert.equal(b.group, 'Status');
	const merged = withBuiltIns(PAGES, built);
	assert.deepEqual(merged.map(p => p.path), PAGES.map(p => p.path));
	const at = merged.findIndex(p => p.path === '/kernel-log');
	assert.equal(merged[at].definition, b);
	assert.equal(merged[at].title, 'Kernel log');
	assert.equal(merged[at].needs, kernelLogNeeds);
	assert.ok(merged.every((p, i) => i === at ? p.definition : !p.definition));
	// the navigation as without it: shown with dmesg's grant, hidden without
	const yes = new Map(PAGES.flatMap(p => [...p.needs?.read ?? [], ...p.needs?.anyRead ?? []]).map(c => [accessKey(c), true]));
	const titles = (a: Map<string, boolean>) => navigation(merged, a).groups.flatMap(g => g.pages.map(p => p.title));
	assert.deepEqual(titles(yes), navigation(PAGES, yes).groups.flatMap(g => g.pages.map(p => p.title)));
	assert.ok(titles(yes).includes('Kernel log'));
	const no = new Map(yes);
	no.set(accessKey(kernelLogNeeds.read[0]), false);
	assert.ok(!titles(no).includes('Kernel log'));
	// its blocks' calls, for the sign-in to ask
	assert.deepEqual(builtInChecks(built).map(c => `${c.object} ${c.function}`), ['sewr-monitor dmesg']);
});

test('a built-in definition that isn\'t one of sewr\'s pages as they are: a fault of sewr\'s', () => {
	const fails = (d: Record<string, unknown>, why: RegExp, extra: Partial<BuiltInDefinition> = {}) =>
		assert.throws(() => checkBuiltIns([{ path: '/kernel-log', definition: d, ...extra }]), why);
	const titled = kernelLog();
	(titled.contribute as Record<string, unknown>[])[0].title = 'Kernel messages';
	fails(titled, /title/);
	assert.throws(() => checkBuiltIns([{ path: '/nowhere', definition: kernelLog() }]), /no such built-in page/);
	assert.throws(() => checkBuiltIns([KERNEL_LOG_COPY, KERNEL_LOG_COPY]), /second/);
	const stats = kernelLog();
	(stats.sources as Record<string, Record<string, unknown>>).lines.method = 'stats';
	fails(stats, /may not call sewr-monitor stats/);
	const menu = (d: Record<string, unknown>) => (d.contribute as Record<string, unknown>[])[0];
	// guards: its access is the page's
	const guarded = kernelLog();
	guarded.guards = { dmesg: { file: '/bin/dmesg' } };
	menu(guarded).when = ['dmesg'];
	fails(guarded, /no guards/);
	// a sub page: its address would be a package's
	const sub = kernelLog();
	menu(sub).sub = 'more';
	fails(sub, /no sub/);
	// a button that opens a page, even its own (open: '')
	const opens = kernelLog();
	opens.actions = { again: { label: 'Again', open: '' } };
	menu(opens).blocks = [...menu(opens).blocks as unknown[], { type: 'actions', actions: ['again'] }];
	fails(opens, /opens no other page/);
	const other = kernelLog();
	other.actions = { more: { label: 'More', open: 'more' } };
	menu(other).blocks = [...menu(other).blocks as unknown[], { type: 'actions', actions: ['more'] }];
	assert.throws(() => checkBuiltIns([{ path: '/kernel-log', definition: other }]));
	// an upload block: it would call an object of its own
	const upload = kernelLog();
	menu(upload).blocks = [...menu(upload).blocks as unknown[], { type: 'upload' }];
	fails(upload, /no object of its own for an upload block/);
	// left out (something this client doesn't know): sewr's own never is
	const newer = kernelLog();
	menu(newer).blocks = [...menu(newer).blocks as unknown[], { type: 'hologram' }];
	fails(newer, /hologram/);
	// code for what its page doesn't have
	fails(kernelLog(), /rows for source nope/, { rows: { nope: dmesgRows } });
	// a join of sources it doesn't have, or of itself
	fails(kernelLog(), /joined for source nope/, { joined: { nope: ['lines'] } });
	fails(kernelLog(), /source lines joined by nope, not another source of rows/, { joined: { lines: ['nope'] } });
	fails(kernelLog(), /source lines joined by lines/, { joined: { lines: ['lines'] } });
});

// The shells' first access checks carry the built-ins' calls as a static
// list (the web's startup doesn't load the checker for them): the list is
// what the definitions ask.
test('BUILT_IN_ACCESS is builtInChecks of the built-ins', () => {
	assert.deepEqual(BUILT_IN_ACCESS, builtInChecks(checkBuiltIns()));
});

// Each built-in definition is served at its path by the web, whose page
// map (web/src/pages.ts, preact's: not importable here) has a builtIn()
// entry for it.
test('the web serves every built-in definition with builtIn() at its path', () => {
	const src = readFileSync(new URL('../../web/src/pages.ts', import.meta.url), 'utf8');
	const served = new Set([...src.matchAll(/^\s*'([^']+)':\s*builtIn\('([^']+)'\),?$/gm)].map(m => {
		assert.equal(m[1], m[2], `${m[1]} served as ${m[2]}`);
		return m[1];
	}));
	assert.deepEqual(served, new Set(BUILT_IN_DEFINITIONS.map(d => d.path)));
});

test('the built-ins in another language: worded by their keys, still the pages they stand for, checked again once it changes', async () => {
	const { builtInPages } = await import('../src/built-in-defs.ts');
	const { setLocale } = await import('../src/locale.ts');
	const before = builtInPages();
	setLocale('de', { 'sewr.page.processes': 'Prozesse' });
	try {
		const de = builtInPages();
		assert.notEqual(de, before);
		const p = de.find(b => b.info.path === '/processes')!.page;
		assert.equal(p.title, 'Prozesse');
		assert.equal(p.english, 'Processes');
		assert.equal(builtInPages(), de, 'memoised while the language stays');
	} finally {
		setLocale('en');
	}
	assert.equal(builtInPages().find(b => b.info.path === '/processes')!.page.title, 'Processes');
});
