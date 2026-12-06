// Waiting between tries: longer each time, up to a limit.

/** How backoffDelay waits. */
export interface BackoffOptions {
	/** the first wait */
	baseMs: number;
	/** waits never get longer */
	maxMs: number;
	/** each try waits this much longer (2) */
	factor?: number;
}

/** the wait before try number attempt + 1 (attempt: tries that failed so far) */
export function backoffDelay(attempt: number, { baseMs, maxMs, factor = 2 }: BackoffOptions): number {
	const n = Number.isFinite(attempt) && attempt > 0 ? Math.floor(attempt) : 0;
	const ms = baseMs * factor ** n;
	return Math.max(baseMs, Math.min(maxMs, Number.isFinite(ms) ? ms : maxMs));
}
