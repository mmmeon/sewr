// A syslog priority (facility × 8 + severity) in words, as logread prints
// it: the System log's and Kernel log's levels and a definition's
// `priority` format alike. A module of its own, imported by the format
// code without the loaders.

// by severity number (emerg 0 to debug 7), as logread names them (musl's
// prioritynames, the first of each: warn, not warning; err, not error)
export const SEVERITIES = ['emerg', 'alert', 'crit', 'err', 'warn', 'notice', 'info', 'debug'] as const;
export type Severity = typeof SEVERITIES[number];

// syslog.h's facilities 0 to 11 (16 to 23 are local0 to local7; 24 is mark,
// as glibc's and musl's facilitynames have it; 12 to 15 and past 24 have no
// name: shown as the number, as the built-in log does)
const FACILITIES = ['kern', 'user', 'mail', 'daemon', 'auth', 'syslog', 'lpr', 'news', 'uucp', 'cron', 'authpriv', 'ftp'];

// a syslog priority's facility, by name
export function facilityName(priority: number): string {
	const facility = priority >> 3;
	return FACILITIES[facility] ?? (facility >= 16 && facility <= 23 ? `local${facility - 16}` : facility === 24 ? 'mark' : String(facility));
}

// the largest priority (LOG_FACMASK's 128 facilities, 0 to 127)
export const PRIORITY_MAX = 1023;

// a priority as text: its number (a whole number, 0 to PRIORITY_MAX), else undefined
export function priorityOf(v: string | undefined): number | undefined {
	if (v === undefined || !/^\d{1,4}$/.test(v.trim())) return undefined;
	const n = Number(v.trim());
	return n <= PRIORITY_MAX ? n : undefined;
}

// its severity's name, undefined for a value that isn't a priority
export const prioritySeverity = (v: string | undefined): Severity | undefined => {
	const n = priorityOf(v);
	return n === undefined ? undefined : SEVERITIES[n & 7];
};

// as logread prints it: daemon.info (a value that isn't one as it is)
export const priorityText = (v: string): string => {
	const n = priorityOf(v);
	return n === undefined ? v : `${facilityName(n)}.${SEVERITIES[n & 7]}`;
};

// a severity's rank, the least severe (debug) 0 to emerg 7
export const severityRank = (s: Severity) => 7 - SEVERITIES.indexOf(s);
