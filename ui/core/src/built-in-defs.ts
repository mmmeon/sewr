// sewr's own definitions (docs/extensions.md, step 8 item 1): built-in
// pages written as definitions, shipped in the client as the built-in
// protocols are (rule 4), never read from the router. Each is a format 2
// definition with one `menu` page, as a TypeScript object, checked by the
// same checker as a package's with the exemption only the client gives
// its own (builtIn: plugin-page.ts's BUILT_IN_CALLS, rule 6). Its id
// begins sewr- (ext.ts BUILT_IN_PREFIX), which no package's may. A page keeps
// the built-in page's place, title and access (pages.ts: its needs, what
// the code page checks), so the navigation is the same; the shells show
// the definition's page there instead of the code's.
//
// Beside the JSON, by key, it may carry code a definition can't have
// (rule 4): a source's rows from its reply (RowsAdapter), what a button's
// call came to (OutcomeAdapter), and sources a lookup reads as one
// (joined), so sewr-monitor's replies stay as they
// are (no router change) and core's parsers read them, as the code pages
// do. They aren't keys of the JSON, which stays checkable as it is, and
// checkExtensions never gives a package's any.
//
// A table may name the public LIST.column slot it carries (its `slot`,
// step 8 item 8: connections.column), so packages' columns on the list it
// replaces stay; checkBuiltIns holds it to what the slot promises.
//
// Item 9 replaced System log, Kernel log, Processes and Connections one
// at a time: SYSTEM_LOG, KERNEL_LOG, PROCESSES and CONNECTIONS. The shells
// check them once a
// run (the web in a chunk of its own, with the checker: web/src/built-ins.tsx;
// the terminal in tui/src/pages.ts), ask their calls with the sign-in's
// page checks (the web from page-access.ts's BUILT_IN_ACCESS, a test
// keeping it equal to builtInChecks, so its startup doesn't load the
// checker), and show each at its path with the package pages' screen.

import { type AccessCheck, accessKey, isBusy, type Json, refusal, UbusError, UbusStatus } from './client.ts';
import { interfaceAddresses, parseConntrack, serviceOf } from './conntrack.ts';
import { checkDefinition } from './ext.ts';
import { own } from './format-value.ts';
import { parseDmesg } from './kmsg.ts';
import { LEASE_FILE, parseLeaseFile, parseOdhcpdLeases } from './leases.ts';
import { LISTS } from './list-slot.ts';
import { parseUptime } from './monitor.ts';
import { PAGES, type PageInfo } from './pages.ts';
import { protect, wording } from './locale.ts';
import { busyText, partError } from './part-error.ts';
import { allBlocks, NO_CALL, type OutcomeAdapter, Unavailable, pluginPageChecks, type PluginPage, type Row, type RowsAdapter } from './plugin-page.ts';
import { CRITICAL_PROCESSES, parseProcesses } from './processes.ts';
import { t } from './i18n.ts';

// a built-in page's title: pages.ts's (PAGES) is the only place it is written
const pageTitle = (path: string) => PAGES.find(p => p.path === path)?.english ?? PAGES.find(p => p.path === path)?.title ?? path;

// a text with its translation key, under sewr's own (sewr.…: docs/i18n.md,
// Keys and ids), as a package writes one ({ text, key })
const k = (key: string, text: string) => ({ text, key: `sewr.${key}` });
// what the System log and the Kernel log both say
const LOG_TEXT = {
	time: k('log.time', 'Time'), level: k('log.level', 'Level'), message: k('log.message', 'Message'),
	filter: k('log.filter', 'message or level'), severity: k('log.severity', 'Severity'), empty: k('log.empty', 'No lines.'),
	least: [['debug', k('log.least.all', 'All')], ['notice', k('log.least.notice', 'Notices and worse')], ['warn', k('log.least.warn', 'Warnings and worse')], ['err', k('log.least.err', 'Errors and worse')]],
};

export interface BuiltInDefinition {
	path: string;                        // the built-in page it is (PAGES)
	definition: Record<string, unknown>; // format 2, one menu page, its title the page's, its id sewr-…
	rows?: Record<string, RowsAdapter>;  // by source id: its rows from the reply, in place of its parse
	outcome?: Record<string, OutcomeAdapter>; // by action id: what its call came to, in words (undefined: as any button's)
	strong?: string[];                   // action ids asked strongly (the web's red box, the terminal's red one)
	// by source id: sources whose rows its lookups read after its own (the
	// first row of a key wins), as one source's: Connections' names from
	// odhcpd's leases, then dnsmasq's file (no one call hands both)
	joined?: Record<string, string[]>;
}

// frozen to the leaves (the JSON's objects and arrays): nothing changes sewr's own
function frozen<T>(v: T): T {
	if (v && typeof v === 'object' && !Object.isFrozen(v)) {
		for (const x of Object.values(v)) frozen(x);
		Object.freeze(v);
	}
	return v;
}

// System log (step 8 item 9): logd's `log read` itself, no plugin and no
// adapter (logd is the base system: rule 8), every 5 s as the code page
// polled; newest first, the filter (the message and the level, as the code
// page's: not the time), the least severity of the code page's four, the
// row's tone by severity. Its rule 4 fixture
// (core/test/fixtures/rule4-syslog.json) with the page's title.
const SYSTEM_LOG: BuiltInDefinition = {
	path: '/log',
	definition: {
		sewr: 2,
		id: 'sewr-syslog',
		sources: {
			log: { object: 'log', method: 'read', params: { lines: 250, stream: false }, parse: { as: 'json', path: ['log'] }, poll: 5 },
		},
		contribute: [{
			slot: 'menu', title: k('page.log', pageTitle('/log')), group: 'Status',
			blocks: [{
				type: 'table', source: 'log', newestFirst: true,
				columns: [
					{ label: LOG_TEXT.time, field: 'time', format: 'time-ms' },
					{ label: LOG_TEXT.level, field: 'priority', format: 'priority' },
					{ label: LOG_TEXT.message, field: 'msg', format: 'message' },
				],
				filter: { placeholder: LOG_TEXT.filter, fields: ['msg', 'priority'] },
				least: {
					field: 'priority', label: LOG_TEXT.severity,
					values: LOG_TEXT.least,
				},
				state: { field: 'priority', problem: ['err', 'crit', 'alert', 'emerg'], warning: ['warn'] },
				empty: LOG_TEXT.empty,
			}],
		}],
	},
};

// --- the adapters, for sewr-monitor's replies as the code pages read them

// the reply's error as the code pages say it (busy, or the plugin's error)
function replyError(r: Json, command: string): void {
	if (isBusy(r)) throw new Error(busyText(r?.what));
	if (typeof r?.error === 'string') throw new Error(t('sewr.core.built-in-defs.cant_read', 'the router can\'t read it ({reason})', { reason: partError(r, command) }));
}

const str = (v: unknown) => (v === undefined || v === null ? undefined : String(v));
// a row of v's defined values, as text
const row = (v: Record<string, unknown>): Row => Object.fromEntries(Object.entries(v).flatMap(([k, x]) => {
	const t = str(x);
	return t === undefined ? [] : [[k, t]];
}));

// sewr-monitor dmesg ({ text, uptime }): a row a line, oldest first, its
// ago (s before the reply: the uptime read with it less the line's boot,
// drawn in the client's clock by the format ago, as the Kernel log's
// times; 0 for a line without one, or no uptime, as there), boot (s since
// boot), level (facility.severity), severity, priority (the line's <n>, for
// the format priority) and msg
export const dmesgRows = (reply: unknown): Row[] => {
	const r = reply as Json;
	replyError(r, 'dmesg');
	const uptime = parseUptime(String(r?.uptime ?? ''));
	// (parseDmesg's own time, against a now of 0, isn't used: its age is)
	return parseDmesg(String(r?.text ?? ''), uptime, 0).map(e => row({
		ago: e.age ?? 0,
		boot: e.boot, level: `${e.facility}.${e.severity}`, severity: e.severity, priority: e.priority, msg: e.message,
	}));
};

// Kernel log (step 8 item 9): sewr-monitor's dmesg (rule 6's exemption),
// its reply read by dmesgRows, every 10 s as the code page polled (each
// poll runs busybox dmesg on the router); the note, newest first, Time
// (ago: this client's clock less each line's age), Level (priority, the
// seconds since boot under it), Message (message), the filter (the message
// and the level, as the System log's: not the time), the code page's four
// least severities, the row's tone by severity. Its rule 4 fixture
// (core/test/fixtures/rule4-kernel-log.json) with sewr-monitor's call, the
// page's title and the filter's fields.
const KERNEL_LOG: BuiltInDefinition = {
	path: '/kernel-log',
	definition: {
		sewr: 2,
		id: 'sewr-kernel-log',
		sources: {
			// (the parse is never used: dmesgRows reads the reply)
			lines: { object: 'sewr-monitor', method: 'dmesg', parse: { as: 'json', path: [] }, poll: 10 },
		},
		contribute: [{
			slot: 'menu', title: k('page.kernel_log', pageTitle('/kernel-log')), group: 'Status',
			blocks: [
				{ type: 'text', text: k('kernel_log.note', 'Newest 64 KiB of dmesg. Times are estimated from each line\'s age.') },
				{
					type: 'table', source: 'lines', newestFirst: true,
					columns: [
						{ label: LOG_TEXT.time, field: 'ago', format: 'ago' },
						{ label: LOG_TEXT.level, field: 'priority', format: 'priority', sub: { field: 'boot', format: 'number', prefix: k('kernel_log.boot', 'boot +') } },
						{ label: LOG_TEXT.message, field: 'msg', format: 'message' },
					],
					filter: { placeholder: LOG_TEXT.filter, fields: ['msg', 'priority'] },
					least: {
						field: 'priority', label: LOG_TEXT.severity,
						values: LOG_TEXT.least,
					},
					state: { field: 'priority', problem: ['err', 'crit', 'alert', 'emerg'], warning: ['warn'] },
					empty: LOG_TEXT.empty,
				},
			],
		}],
	},
	rows: { lines: dmesgRows },
};

// sewr-monitor processes (the stat fields, users): a row a process, its
// pid, ppid, user, state, name (comm), command (the command line, or
// [name] for a kernel thread, as the code page showed it), note (why
// there's no kill, a code the Command column's map words: self on rpcd's
// own row, init on pid 1; a kernel thread's [name] says it), rss (bytes;
// none for 0, drawn "–" as there),
// ticks (its CPU time so far), cpu_total (the ticks of all CPUs, read with
// them: the same on every row), start, kind (thread or process), self (1:
// rpcd), service and who (name and pid, what a confirm names: "dnsmasq
// (1503)"); the counts on every row (total, threads: kernel threads among
// them; truncated, 1 when the plugin listed only the first), for a values
// block on the same source. The kill buttons' start: kill_start, left out
// where the code page offered no kill (pid 1, kernel threads, rpcd itself:
// the plugin refuses them) and on what the router runs on
// (CRITICAL_PROCESSES), which take force_start instead (the plugin kills
// them only forced: Force end and Force kill). CPU is a column's rate
// (step 8 item 6): ticks' growth over cpu_total's since the poll before, by
// pid and start, as parseProcesses works it out; the adapter keeps nothing.
// why a row has no End or Kill, as a code (NOT_KILLED words it under its
// command, as the code page's opened row said it)
const notKilled = (p: { pid: number; kernel: boolean; self: boolean }) => (p.self ? 'self' : p.pid === 1 ? 'init' : undefined);
const NOT_KILLED = { self: k('processes.not_killed.self', '(answers sewr: not killed from here)'), init: k('processes.not_killed.init', '(pid 1: not killed from here)') };
export const processRows = (reply: unknown): Row[] => {
	const r = reply as Json;
	replyError(r, 'processes');
	const list = parseProcesses(r);
	const total = list.processes.length, threads = list.processes.filter(p => p.kernel).length;
	return list.processes.map(p => {
		const offered = p.pid !== 1 && !p.kernel && !p.self, critical = offered && CRITICAL_PROCESSES.includes(p.name);
		return row({
			pid: p.pid, ppid: p.ppid, user: p.user, state: p.state, name: p.name, command: p.cmd || `[${p.name}]`, note: notKilled(p),
			rss: p.rss || undefined, ticks: p.ticks, cpu_total: list.cpuTotal, start: p.start, kind: p.kernel ? 'thread' : 'process', self: p.self ? 1 : 0,
			service: p.service, who: `${p.name} (${p.pid})`,
			kill_start: offered && !critical ? p.start : undefined, force_start: critical ? p.start : undefined,
			total, threads, truncated: list.truncated ? 1 : 0,
		});
	});
};

// sewr-monitor conntrack ({ text, count, limit, truncated, max }): a row a
// connection (kind "connection"), as parseConntrack reads it: family, ipv6 ("IPv6" on an IPv6
// one: the code page's "(IPv6)" after the protocol), proto, state (the
// kernel's name, TIME_WAIT, which the State column's map words as the code
// page did, "time wait"), unreplied (1: no reply yet, "(no reply)" under
// the state), timeout, src, dst, sport, dport, service (by port), uplink (the
// address it was masqueraded to, which the interfaces' addresses name;
// none when it wasn't, which the flow's column says as "not translated",
// as connectionFlows had it), nat_src, nat_dst (a port
// forward's LAN host), sent and received in bytes and bytes (both ways:
// the counter a flow's rate is of, as connectionFlows added them; none
// without the kernel's accounting). Then, last (the rows past MAX.rows
// are cut from the start), one row of the reply's counts (kind "counts"),
// for a values block on the same source, there with no connection too:
// count (all the kernel tracks), limit (nf_conntrack_max), listed (the
// connections handed over) and cut (the router's byte limit, max, only
// when it cut the table there: a number the page formats, not words). A router without nf_conntrack is Unavailable: said muted once,
// as the code page did.
// a connection's state in words, lower case as the code page said them:
// the kernel's names for TCP's, SCTP's and DCCP's (nf_conntrack_proto_tcp,
// _sctp, _dccp), each protocol's closed set
const STATES = [
	'NONE', 'SYN_SENT', 'SYN_RECV', 'ESTABLISHED', 'FIN_WAIT', 'CLOSE_WAIT', 'LAST_ACK', 'TIME_WAIT', 'CLOSE', 'SYN_SENT2',
	'CLOSED', 'COOKIE_WAIT', 'COOKIE_ECHOED', 'SHUTDOWN_SENT', 'SHUTDOWN_RECD', 'SHUTDOWN_ACK_SENT', 'HEARTBEAT_SENT', 'HEARTBEAT_ACKED',
	'REQUEST', 'RESPOND', 'PARTOPEN', 'OPEN', 'CLOSEREQ', 'CLOSING', 'TIMEWAIT', 'IGNORE', 'INVALID',
];
const STATE_WORDS = Object.fromEntries(STATES.map(s => [s, k(`connections.state.${s.toLowerCase()}`, s.toLowerCase().replaceAll('_', ' '))]));
export const conntrackRows = (reply: unknown): Row[] => {
	const r = reply as Json;
	if (r?.missing === true) throw new Unavailable(t('sewr.core.built-in-defs.no_conntrack', 'no connection tracking (nf_conntrack) on this router'));
	replyError(r, 'conntrack');
	const list = parseConntrack(String(r?.text ?? ''));
	const listed = list.length, max = Number(r?.max) || 0;
	return [...list.map(c => row({
		kind: 'connection', family: c.family, ipv6: c.family === 6 ? 'IPv6' : undefined, proto: c.proto,
		state: c.state, unreplied: c.unreplied ? 1 : undefined, timeout: c.timeout,
		src: c.src, dst: c.dst, sport: c.sport, dport: c.dport, service: serviceOf(c), uplink: c.natSrc,
		sent: c.out?.bytes, received: c.in?.bytes, bytes: c.out || c.in ? (c.out?.bytes ?? 0) + (c.in?.bytes ?? 0) : undefined,
		nat_src: c.natSrc, nat_dst: c.natDst,
	})), row({ kind: 'counts', count: Number(r?.count) || 0, limit: Number(r?.limit) || 0, listed, cut: r?.truncated && max ? max : undefined })];
};

// The DHCP leases' names, as the code page's leaseNames had them: ip and
// hostname (none for dnsmasq's *), one row an address. odhcpd's (dhcp
// ipv4leases) are joined before dnsmasq's file (LEASE_FILE), so of an
// address in both odhcpd's name is found first, as the code page's
// parseLeases kept odhcpd's; within one, the last of an address, as there.
const lastByIp = (leases: { ip: string; hostname?: string; mac: string }[]): Row[] =>
	[...new Map(leases.map(l => [l.ip, l])).values()].map(l => row({ ip: l.ip, hostname: l.hostname, mac: l.mac }));
export const odhcpdLeaseRows = (reply: unknown): Row[] => lastByIp(parseOdhcpdLeases((reply ?? {}) as Json).filter(l => typeof l.ip === 'string'));
// (its expiry times aren't used: no clock needed)
export const leaseFileRows = (reply: unknown): Row[] => lastByIp(parseLeaseFile(String((reply as Json)?.data ?? ''), 0));

// network.interface dump: the router's addresses, each its interface
// (loopback's left out), as the code page's interfaceAddresses named a
// masqueraded connection's uplink: address and interface
export const uplinkRows = (reply: unknown): Row[] =>
	[...interfaceAddresses(reply as Json)].map(([address, iface]) => row({ address, interface: iface }));

// what a kill came to, told apart as the code page's killProcess did: the
// process gone since the poll (NOT_FOUND), busy, and the refusals the
// pid's reuse can reach (the plugin checks kernel, thread and critical
// before changed); any other answer is said as a button's. Not naming the
// process: said on its row, or under the table after the button and the
// row ("End dnsmasq (1503): Already ended", tableSaid)
export const killOutcome: OutcomeAdapter = got => {
	const no = (message: string) => ({ ok: false, message });
	if ('error' in got) return got.error instanceof UbusError && got.error.hasStatus(UbusStatus.NOT_FOUND) ? no(protect('error', t('sewr.core.built-in-defs.kill.gone', 'Already ended'))) : undefined;
	if (isBusy(got.reply)) return no(protect('error', t('sewr.core.built-in-defs.kill.busy', 'Another kill is still running: try again')));
	switch (refusal(got.reply)) {
		case 'changed': return no(protect('error', t('sewr.core.built-in-defs.kill.changed', 'Already ended, and its pid is another process\'s now')));
		case 'kernel': return no(protect('error', t('sewr.core.built-in-defs.kill.kernel', 'Its pid is a kernel thread\'s now: the router doesn\'t kill those')));
		case 'thread': return no(protect('error', t('sewr.core.built-in-defs.kill.thread', 'Its pid is a thread\'s now: the router doesn\'t kill threads one by one')));
		case 'critical': return no(protect('error', t('sewr.core.built-in-defs.kill.critical', 'Its pid is now a process the router depends on: it needs Force end or Force kill')));
		default: return undefined;
	}
};

// the kill buttons' confirms: the question, what it means; the confirming
// button says the label and the row's who ("End dnsmasq (1503)")
const ENDS = 'It asks it to end.', KILLS = 'It ends it at once, without a chance to clean up.';
const AGAIN = 'A service procd watches may be started again.';
const CRITICAL = 'The router depends on this process. Sessions using it end; procd restarts supervised daemons. If uhttpd doesn\'t come back, only SSH helps.';
// a kill button: signal to the row's pid, while it has the start its row
// field says (none on the row: not offered), forced or not
const killButton = (label: { text: string; key: string }, signal: 'TERM' | 'KILL', start: string, text: string, key: string, force = false) => ({
	label,
	call: { object: 'sewr-monitor', method: 'kill', params: { pid: { row: 'pid' }, start: { row: start }, signal, ...(force ? { force: true } : {}) }, types: { pid: 'int' } },
	confirm: { text, key: `sewr.${key}.confirm`, field: 'who' },
	done: k(`processes.sent.${signal.toLowerCase()}`, `${signal} sent.`),
	refresh: ['processes'],
});

// Processes (step 8 item 9): sewr-monitor's processes (rule 6's
// exemption), its reply read by processRows, every 5 s as the code page
// polled; the counts (a values block on the same rows, as the code page
// counted the list), the note, PID, User, State, Memory, CPU (a rate of the
// ticks per the CPUs' total, as parseProcesses: step 8 item 6) and Command
// (why a row has no kill under it: rpcd's "answers sewr", pid 1), by CPU first, the filter (the command, the user and the pid), kernel threads hidden at first (a least
// on kind), a row at 50 % or more marked. End (TERM) and Kill (KILL) per
// row, confirmed naming it, to sewr-monitor's kill (pid an int, its
// types say; start a string: past 2^31 ticks no int32 holds it; as rpcd
// takes them, as the code page's killProcess sent them),
// shown only with its grant and never on pid 1, a kernel thread or rpcd
// itself (no kill_start); on what the router runs on, Force end and Force
// kill instead, forced, with the code page's strong warning in their
// question. Its rule 4 fixture (core/test/fixtures/rule4-processes.json)
// with sewr-monitor's calls, the page's title, the counts from the rows and
// the force buttons.
const PROCESSES: BuiltInDefinition = {
	path: '/processes',
	definition: {
		sewr: 2,
		id: 'sewr-processes',
		sources: {
			// (the parse is never used: processRows reads the reply)
			processes: { object: 'sewr-monitor', method: 'processes', parse: { as: 'json', path: [] }, poll: 5 },
		},
		actions: {
			end: killButton(k('processes.end.label', 'End'), 'TERM', 'kill_start', `Send TERM to this process? ${ENDS} ${AGAIN}`, 'processes.end'),
			kill: killButton(k('processes.kill.label', 'Kill'), 'KILL', 'kill_start', `Send KILL to this process? ${KILLS} ${AGAIN}`, 'processes.kill'),
			force_end: killButton(k('processes.force_end.label', 'Force end'), 'TERM', 'force_start', `Send TERM to this process? ${ENDS} ${CRITICAL}`, 'processes.force_end', true),
			force_kill: killButton(k('processes.force_kill.label', 'Force kill'), 'KILL', 'force_start', `Send KILL to this process? ${KILLS} ${CRITICAL}`, 'processes.force_kill', true),
		},
		contribute: [{
			slot: 'menu', title: k('page.processes', pageTitle('/processes')), group: 'Status',
			blocks: [
				{
					type: 'values', source: 'processes',
					items: [
						{ label: k('processes.total', 'Processes'), field: 'total', format: 'number' },
						{ label: k('processes.threads.label', 'Kernel threads'), field: 'threads', format: 'number' },
						{ label: k('processes.listed.label', 'Listed'), field: 'truncated', map: { 0: k('processes.listed.all', 'all'), 1: k('processes.listed.first', 'first 1024') } },
					],
				},
				{ type: 'text', text: k('processes.note', 'CPU is the share of all cores since the last poll. Arguments that look secret are hidden, but not every secret is.') },
				{
					type: 'table', source: 'processes', limit: 500,
					columns: [
						{ label: k('processes.pid', 'PID'), field: 'pid', format: 'number' },
						{ label: k('processes.user', 'User'), field: 'user' },
						{ label: k('processes.state', 'State'), field: 'state' },
						{ label: k('processes.memory', 'Memory'), field: 'rss', format: 'bytes' },
						{ label: k('processes.cpu', 'CPU'), field: 'cpu', format: 'percent', rate: { of: 'ticks', per: 'cpu_total', scale: 100 } },
						{ label: k('processes.command', 'Command'), field: 'command', sub: { field: 'note', map: NOT_KILLED } },
					],
					filter: { placeholder: k('processes.filter', 'command, user or pid'), fields: ['command', 'user', 'pid'] },
					sort: { field: 'cpu', descending: true },
					least: { field: 'kind', label: k('processes.threads.label', 'Kernel threads'), values: [['thread', k('processes.threads.shown', 'Shown')], ['process', k('processes.threads.hidden', 'Hidden')]], default: 'process' },
					rateBy: ['pid', 'start'],
					state: { field: 'cpu', atLeast: { warning: 50 } },
					rowActions: ['end', 'kill', 'force_end', 'force_kill'],
					empty: k('processes.empty', 'No processes.'),
				},
			],
		}],
	},
	rows: { processes: processRows },
	outcome: { end: killOutcome, kill: killOutcome, force_end: killOutcome, force_kill: killOutcome },
	strong: ['force_end', 'force_kill'],
};

// a column's name from the leases: odhcpd's, then dnsmasq's (joined)
const NAMED = { source: 'leases', key: 'ip', value: 'hostname' };

// Connections (step 8 item 9): sewr-monitor's conntrack (rule 6's
// exemption), its reply read by conntrackRows, every 20 s as the code page
// polled (the table is up to 256 KiB for the router to read and send); the
// names from the DHCP leases (odhcpd's and dnsmasq's file, joined, as the
// code page's leaseCalls) and the uplinks from the interfaces' addresses,
// each optional, loaded again in one request after it (its then: it
// changes with every poll that has a connection, its timeouts). The
// counts (a values block on the counts' row), the note, where traffic
// goes (a flow: bytes a second both ways since the poll before, a new
// connection all it carried: fromZero, by the connection's protocol,
// addresses and ports; by service or by uplink, hosts named), per host (a table grouped by the host that opened them at
// first, its traffic summed and its connections counted, most first) and
// the list (Protocol, IPv6 under it; From, To and Forwarded named; the
// port; the state; sent and received), filtered by addresses, names, port,
// protocol and state, carrying the packages' connections.column. Its rule 4
// fixture (core/test/fixtures/rule4-connections.json) with sewr's own calls,
// the page's title, the uplinks named, the counts from their row, the
// connections' rows (where: the flow and the tables) and the slot.
const CONNECTIONS: BuiltInDefinition = {
	path: '/connections',
	definition: {
		sewr: 2,
		id: 'sewr-connections',
		sources: {
			// (the parses are never used: the adapters read the replies)
			connections: { object: 'sewr-monitor', method: 'conntrack', parse: { as: 'json', path: [] }, poll: 20, then: ['leases', 'lease_file', 'interfaces'] },
			leases: { object: 'dhcp', method: 'ipv4leases', parse: { as: 'json', path: [] }, optional: true },
			lease_file: { object: 'file', method: 'read', params: { path: LEASE_FILE }, parse: { as: 'json', path: [] }, optional: true },
			interfaces: { object: 'network.interface', method: 'dump', parse: { as: 'json', path: [] }, optional: true },
		},
		contribute: [{
			slot: 'menu', title: k('page.connections', pageTitle('/connections')), group: 'Status',
			blocks: [
				{
					type: 'values', source: 'connections', where: { kind: ['counts'] },
					items: [
						{ label: k('connections.tracked', 'Tracked'), field: 'count', format: 'number' },
						{ label: k('connections.limit', 'At most'), field: 'limit', format: 'number' },
						{ label: k('connections.listed.label', 'Listed'), field: 'listed', format: 'number', sub: { field: 'cut', format: 'bytes', prefix: k('connections.listed.first', 'first') } },
					],
				},
				{ type: 'text', text: k('connections.offloaded', 'Bytes of hardware-offloaded flows aren\'t counted.') },
				{
					type: 'flow', title: k('connections.flow.title', 'Where traffic goes'), source: 'connections', where: { kind: ['connection'] },
					value: 'rate', format: 'bytes-rate', rate: { of: 'bytes', fromZero: true },
					rateBy: ['proto', 'src', 'sport', 'dst', 'dport'],
					views: [
						{ label: k('connections.flow.by_service', 'By service'), columns: [
							{ field: 'src', label: k('connections.host', 'Host'), lookup: NAMED },
							{ field: 'service', label: k('connections.service', 'Service') },
							{ field: 'dst', label: k('connections.destination', 'Destination'), lookup: NAMED },
						] },
						{ label: k('connections.flow.by_uplink', 'By uplink'), columns: [
							{ field: 'src', label: k('connections.host', 'Host'), lookup: NAMED },
							{ field: 'uplink', label: k('connections.uplink.label', 'Uplink'), lookup: { source: 'interfaces', key: 'address', value: 'interface' }, empty: k('connections.uplink.none', 'not translated') },
							{ field: 'service', label: k('connections.service', 'Service') },
						] },
					],
					note: k('connections.flow.note', 'Each column shows its top five by bytes a second, both ways. The uplink is the interface a connection is masqueraded through.'),
				},
				{
					type: 'table', title: k('connections.per_host', 'Per host'), source: 'connections', where: { kind: ['connection'] }, limit: 25,
					columns: [
						{ label: k('connections.host', 'Host'), field: 'src', lookup: NAMED },
						{ label: k('connections.sent', 'Sent'), field: 'sent', format: 'bytes' },
						{ label: k('connections.received', 'Received'), field: 'received', format: 'bytes' },
						{ label: k('connections.total', 'Total'), field: 'bytes', format: 'bytes' },
					],
					sort: { field: 'bytes', descending: true },
					groupBy: { field: 'src', label: k('connections.per_host', 'Per host'), sum: ['sent', 'received', 'bytes'], count: k('connections.list', 'Connections'), grouped: true },
					empty: k('connections.hosts.empty', 'No hosts.'),
				},
				{
					type: 'table', title: k('connections.list', 'Connections'), source: 'connections', where: { kind: ['connection'] }, limit: 300,
					columns: [
						{ label: k('connections.protocol', 'Protocol'), field: 'proto', sub: { field: 'ipv6' } },
						{ label: k('connections.from', 'From'), field: 'src', lookup: NAMED },
						{ label: k('connections.to', 'To'), field: 'dst', lookup: NAMED },
						{ label: k('connections.port', 'Port'), field: 'dport', format: 'number' },
						{ label: k('connections.forwarded', 'Forwarded'), field: 'nat_dst', lookup: NAMED },
						{ label: k('connections.state.label', 'State'), field: 'state', map: STATE_WORDS, sub: { field: 'unreplied', map: { 1: k('connections.unreplied', '(no reply)') } } },
						{ label: k('connections.sent', 'Sent'), field: 'sent', format: 'bytes' },
						{ label: k('connections.received', 'Received'), field: 'received', format: 'bytes' },
					],
					filter: { placeholder: k('connections.filter', 'address, port, protocol or state'), fields: ['proto', 'src', 'dst', 'dport', 'nat_dst', 'state', 'unreplied'] },
					sort: true,
					slot: { name: 'connections.column', keys: { source: 'src', destination: 'dst' } },
					empty: k('connections.empty', 'No connections.'),
				},
			],
		}],
	},
	rows: { connections: conntrackRows, leases: odhcpdLeaseRows, lease_file: leaseFileRows, interfaces: uplinkRows },
	joined: { leases: ['lease_file'] },
};

export const BUILT_IN_DEFINITIONS: readonly BuiltInDefinition[] = frozen([SYSTEM_LOG, KERNEL_LOG, PROCESSES, CONNECTIONS]);

// a built-in page served by its definition: the page's entry, and the
// definition's page at its path, in its group
export interface BuiltInPage {
	info: PageInfo;
	page: PluginPage;
}

// The built-in definitions, checked with the exemption. One that doesn't
// pass is sewr's own fault, not a router's: it throws.
// The built-ins checked in the UI's language: checked again once it (or
// its catalogue) changes, as a package's definitions are.
let checked: { version: number; pages: BuiltInPage[] } | undefined;
export function builtInPages(): BuiltInPage[] {
	if (checked?.version !== wording.version) checked = { version: wording.version, pages: checkBuiltIns() };
	return checked.pages;
}

export function checkBuiltIns(defs: readonly BuiltInDefinition[] = BUILT_IN_DEFINITIONS, pages: PageInfo[] = PAGES): BuiltInPage[] {
	const seen = new Set<string>(), carried = new Map<string, string>();
	return defs.map(b => {
		const fail = (why: string) => new Error(`sewr's definition for ${b.path}: ${why}`);
		const info = pages.find(p => p.path === b.path);
		if (!info) throw fail('no such built-in page');
		if (seen.has(b.path)) throw fail('a second definition');
		seen.add(b.path);
		const r = checkDefinition(`${String(b.definition.id)}.json`, b.definition, { builtIn: true });
		if (!r.ok) throw fail(r.error);
		const [c, ...rest] = r.def.contributions;
		if (rest.length || c.slot !== 'menu') throw fail('not one menu page');
		if (c.left) throw fail(c.left);
		// (its access is the page's: nothing to hide it by)
		if (c.guards.length) throw fail('a built-in page has no guards');
		const p = c.value as PluginPage;
		if (p.sub) throw fail('a built-in page has no sub');
		if ((p.english ?? p.title) !== (info.english ?? info.title)) throw fail(`its title isn't the page's, ${info.english ?? info.title}`);
		// (a page it opens would be at #/p/ID, a package's address)
		if ([...p.actions.values()].some(a => a.open !== undefined)) throw fail('a built-in page opens no other page');
		// the list's column slot a table carries (step 8 item 8): its rows hand
		// exactly what the slot promises packages, each of the list's keys
		// (list-slot.ts LISTS) as a field a column of the table draws; one
		// table a page, and each slot on one page (else a package's column twice)
		const slotted = allBlocks(p.blocks).flatMap(x => (x.type === 'table' && x.slot ? [x] : []));
		if (slotted.length > 1) throw fail('more than one table carries a slot');
		for (const t of slotted) {
			const { name, keys } = t.slot!;
			const base = name.endsWith('.column') ? name.slice(0, -'.column'.length) : undefined;
			const list = base !== undefined && own(LISTS, base) ? LISTS[base] : undefined;
			if (!list) throw fail(`no list's column slot ${name} (a table carries a list's columns, not its buttons)`);
			const want = Object.keys(list.keys).sort(), have = Object.keys(keys).sort();
			if (want.join() !== have.join()) throw fail(`its table's slot ${name} names ${have.join(', ') || 'no key'}, where the slot promises ${want.join(', ')}`);
			for (const [k, f] of Object.entries(keys)) if (!t.columns.some(c => c.field === f || c.sub?.field === f)) throw fail(`its table's slot ${name}: ${k}'s field ${f} isn't a column's`);
			if (carried.has(name)) throw fail(`${name} is carried by ${carried.get(name)} too`);
			carried.set(name, b.path);
		}
		// its code, on the page's own sources and buttons (copies: the
		// checked definition's are left as they are)
		const sources = new Map(p.sources), actions = new Map(p.actions);
		// a source joined to another's lookups: loaded and polled with the
		// page though no block names it (the checked definition's own)
		for (const [id, others] of Object.entries(b.joined ?? {})) {
			const s = sources.get(id);
			if (!s) throw fail(`joined for source ${id}, which its page doesn't have`);
			for (const o of others) {
				const x = r.def.sources?.get(o);
				if (!x || o === id || x.parse.as === 'job' || x.parse.as === 'file') throw fail(`source ${id} joined by ${o}, not another source of rows`);
				sources.set(o, x);
			}
			sources.set(id, { ...s, joined: [...others] });
		}
		for (const [id, rows] of Object.entries(b.rows ?? {})) {
			const s = sources.get(id);
			if (!s) throw fail(`rows for source ${id}, which its page doesn't have`);
			sources.set(id, { ...s, rows });
		}
		for (const [id, outcome] of Object.entries(b.outcome ?? {})) {
			const a = actions.get(id);
			if (!a || a.call === NO_CALL) throw fail(`an outcome for button ${id}, which its page doesn't have, or that makes no call`);
			actions.set(id, { ...a, outcome });
		}
		for (const id of b.strong ?? []) {
			const a = actions.get(id);
			if (!a || !a.confirm) throw fail(`strong for button ${id}, which its page doesn't have, or that asks nothing`);
			actions.set(id, { ...a, strong: true });
		}
		const { order: _, ...page } = p;
		return { info, page: { ...page, sources, actions, path: info.path, group: info.group } };
	});
}

// The navigation's pages with the built-in definitions' in their place:
// each page a definition serves keeps its entry (place, title, needs) and
// carries the definition's page, for the shell to show instead of its code.
export function withBuiltIns<P extends PageInfo>(pages: P[], built: BuiltInPage[]): (P & { definition?: PluginPage })[] {
	const by = new Map(built.map(b => [b.info.path, b.page]));
	return pages.map(p => (by.has(p.path) ? { ...p, definition: by.get(p.path)! } : p));
}

// what to ask rpcd for the definitions' calls (its blocks and buttons
// show by them, as a package page's), with the sign-in's page checks; each
// once (Processes' four buttons make one call)
export const builtInChecks = (built: BuiltInPage[]): AccessCheck[] =>
	[...new Map(built.flatMap(b => pluginPageChecks(b.page)).map(c => [accessKey(c), c])).values()];

// A built-in page as a client polls it, given its own interval (the
// terminal's -i): each source's poll the larger of the definition's and
// the client's, as the code pages it replaces polled (pollInterval). A
// package's page keeps its own polls.
export function builtInPolled(page: PluginPage, intervalMs: number): PluginPage {
	const secs = intervalMs / 1000;
	if (![...page.sources.values()].some(s => s.poll && s.poll < secs)) return page;
	return { ...page, sources: new Map([...page.sources].map(([id, s]) => [id, s.poll && s.poll < secs ? { ...s, poll: secs } : s])) };
}

// A built-in page's answers, out of the session's: those of its own calls
// (builtInChecks asked them at sign-in), and a key that changes only when
// they do, so a shell hands its screen the same map while other answers
// come and go (a new one makes its data anew: what's typed, the polls).
export function builtInAnswers(page: PluginPage, access: Map<string, boolean> | undefined): { key: string; answers: Map<string, boolean> } {
	const keys = [...new Set(pluginPageChecks(page).map(accessKey))];
	const answers = new Map(keys.flatMap(k => (access?.has(k) ? [[k, access.get(k)!] as const] : [])));
	return { key: keys.map(k => `${k}=${answers.get(k) ?? ''}`).join('\n'), answers };
}
