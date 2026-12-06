// A log's lines: logd's (`log read`, what logread shows) as Health reads
// them, and the kernel's (kmsg.ts's parseDmesg, for the Kernel log's
// adapter). The System log and Kernel log pages are sewr's own definitions
// (built-in-defs.ts).

import type { Json } from './client.ts';
import { facilityName, type Severity, SEVERITIES } from './syslog.ts';

export { facilityName, type Severity, SEVERITIES } from './syslog.ts';

export interface LogEntry {
	id: number;
	time: number;       // ms since the epoch, router's clock
	severity: Severity;
	facility: string;
	message: string;    // "tag[pid]: text", as logread prints it
}

export function parseLog(r: Json): LogEntry[] {
	return (r.log ?? []).map((e: Json): LogEntry => {
		const priority = Number(e.priority ?? 6);
		return {
			id: e.id,
			time: e.time,
			severity: SEVERITIES[priority & 7],
			facility: facilityName(priority),
			message: String(e.msg ?? ''),
		};
	});
}
