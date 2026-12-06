// Processes: every process in /proc through the sewr-monitor plugin's
// `processes` (the private private-sewr-watch-processes group: the
// stat fields the page shows, the owner, the command line with secret-like
// arguments masked), read by parseProcesses: for the Processes page (sewr's
// own definition, built-in-defs.ts processRows, %CPU a column's rate) and
// Health (the SSH sessions open now). Killing one is `kill` (the sewr-kill
// group), the page's buttons (built-in-defs.ts killButton): TERM or KILL,
// only while the pid still has the start time the page saw and is a
// process, not a thread. That narrows the window for a reused pid; it
// doesn't close it. Start times are strings: past 2^31 clock ticks (248
// days at 100 Hz) a number would travel as an INT64, which rpcd refuses for
// the argument. The plugin refuses pid 1, kernel threads and rpcd itself,
// and the daemons the router and the page run on (CRITICAL) unless forced.

import type { Json } from './client.ts';
import { parseCpu } from './monitor.ts';

export interface Process {
	pid: number;
	ppid: number;
	user: string;
	state: string;     // R, S, D, Z, T, I, …
	name: string;      // the kernel's name for it (comm)
	cmd: string;       // command line; '' for kernel threads
	rss: number;       // bytes
	ticks: number;     // CPU time so far (utime + stime), clock ticks
	start: string;     // start time (clock ticks after boot, digits): the kill checks it
	kernel: boolean;   // a kernel thread
	self: boolean;     // rpcd, which runs the plugin
	service?: string;  // the procd service this is an instance's main process of
	cpu?: number;      // percent of all CPUs over the last interval
}

export interface ProcessList {
	processes: Process[];
	cpuTotal?: number; // jiffies on all CPUs (for the next %CPU)
	truncated: boolean;
	// whether the plugin asked procd for its services' main pids (service
	// marks them): false when procd couldn't be asked; undefined from a
	// router that doesn't say (an older sewr, no marks at all)
	services?: boolean;
}

const PF_KTHREAD = 0x00200000;
const isStart = (s: unknown): s is string => typeof s === 'string' && /^[0-9]{1,20}$/.test(s);
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

// The plugin's reply as a list; prev: the list before, for %CPU (by pid
// and start time, so a reused pid starts over: the Processes page's rate,
// built-in-defs.ts, works it out the same way; tests hold it to this)
export function parseProcesses(r: Json, prev?: Pick<ProcessList, 'processes' | 'cpuTotal'>): ProcessList {
	// users: [{ uid, name }]
	const users = new Map<number, string>((Array.isArray(r?.users) ? r.users : []).filter((u: any) => typeof u?.uid === 'number' && typeof u.name === 'string').map((u: any) => [u.uid, u.name]));
	const cpuTotal = parseCpu(String(r?.cpu ?? ''))?.total;
	const before = new Map(prev?.processes.map(p => [`${p.pid}/${p.start}`, p.ticks]));
	const dt = cpuTotal !== undefined && prev?.cpuTotal !== undefined ? cpuTotal - prev.cpuTotal : 0;
	const processes = (Array.isArray(r?.processes) ? r.processes : []).flatMap((x: Json): Process[] => {
		if (typeof x?.pid !== 'number' || !isStart(x.start)) return [];
		const ppid = num(x.ppid), ticks = num(x.utime) + num(x.stime);
		const p: Process = {
			pid: x.pid, ppid, user: users.get(x.uid) ?? String(x.uid ?? '?'), state: String(x.state ?? '?'),
			name: String(x.comm ?? ''), cmd: String(x.cmd ?? ''), rss: num(x.rss),
			ticks, start: x.start, kernel: x.pid === 2 || ppid === 2 || !!(num(x.flags) & PF_KTHREAD), self: x.pid === r?.self,
			...(typeof x.service === 'string' ? { service: x.service } : {}),
		};
		const t = before.get(`${p.pid}/${p.start}`);
		if (t !== undefined && dt > 0 && ticks >= t) p.cpu = Math.min(100, (100 * (ticks - t)) / dt);
		return [p];
	});
	return { processes, cpuTotal, truncated: !!r?.truncated, ...(typeof r?.services === 'boolean' ? { services: r.services } : {}) };
}

// what the page and the router run on: the plugin kills one only forced,
// which the page offers apart (built-in-defs.ts processRows' force_start:
// Force end and Force kill), as plugin's CRITICAL
export const CRITICAL_PROCESSES = ['rpcd', 'uhttpd', 'procd', 'ubusd', 'netifd', 'dropbear'];
