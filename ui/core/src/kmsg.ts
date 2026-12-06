// The kernel log: the newest 64 KiB of the kernel's buffer, as busybox
// `dmesg -r` prints it ("<6>[   12.345678] text"), through the
// sewr-monitor plugin's `dmesg`; with /proc/uptime at the same moment, so
// each line gets a time: this client's now less the line's age (the line
// has seconds since boot; a router doesn't suspend). The Kernel log page
// is sewr's own definition (built-in-defs.ts), whose dmesgRows reads the
// plugin's reply with parseDmesg.

import { facilityName, type LogEntry, SEVERITIES } from './log.ts';

export interface KernelLogEntry extends LogEntry {
	boot?: number; // s since boot
	age?: number; // s before the reply (the uptime less boot): none without a boot stamp or an uptime
	priority?: number; // the line's <n>: facility × 8 + severity
}

// now: the time (ms) the reply came, uptime (s) read with the text
export function parseDmesg(text: string, uptime: number, now: number): KernelLogEntry[] {
	const out: KernelLogEntry[] = [];
	for (const line of text.split('\n')) {
		const m = line.match(/^<(\d+)>(?:\[\s*(\d+\.\d+)\]\s?)?(.*)$/);
		if (!m) {
			// a line of a message that had line breaks
			if (line && out.length) out[out.length - 1].message += `\n${line}`;
			continue;
		}
		const prio = Number(m[1]);
		const boot = m[2] !== undefined ? Number(m[2]) : undefined;
		const age = boot !== undefined && uptime > 0 ? Math.round((uptime - boot) * 1e6) / 1e6 : undefined;
		out.push({
			id: out.length,
			time: age !== undefined ? Math.round(now - age * 1000) : now,
			severity: SEVERITIES[prio & 7],
			facility: facilityName(prio),
			priority: prio,
			message: m[3],
			...(boot !== undefined ? { boot } : {}),
			...(age !== undefined ? { age } : {}),
		});
	}
	return out;
}
