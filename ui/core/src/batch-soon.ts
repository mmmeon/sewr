// Calls several parts of a client make in the same tick (the session's
// job, the login's preferences and the router's notices, at sign-in) sent
// as one request, nothing kept past it. By the ubus asked: another
// session's, or another client's options (Ubus.with), never joins.

import type { Call, Result, Ubus } from './client.ts';

interface Queued {
	calls: Call[];
	done: (r: Result<unknown>[]) => void;
	failed: (e: unknown) => void;
}
const queued = new WeakMap<Ubus, Queued[]>();

// Ubus.batch, sent with the other batchSoon calls of this tick on this
// ubus in one request: each caller gets its own calls' replies (a call's
// failure stays its caller's), and a request that fails fails them all,
// as each would have alone.
export function batchSoon<T = unknown>(ubus: Ubus, calls: Call[]): Promise<Result<T>[]> {
	return new Promise((done, failed) => {
		const q = queued.get(ubus);
		if (q) return void q.push({ calls, done: done as Queued['done'], failed });
		queued.set(ubus, [{ calls, done: done as Queued['done'], failed }]);
		queueMicrotask(() => {
			const all = queued.get(ubus)!;
			queued.delete(ubus);
			ubus.batch(all.flatMap(x => x.calls)).then(replies => {
				let i = 0;
				for (const x of all) x.done(replies.slice(i, i += x.calls.length));
			}, (e: unknown) => {
				for (const x of all) x.failed(e);
			});
		});
	});
}

// Ubus.call, by batchSoon
export async function callSoon<T = unknown>(ubus: Ubus, object: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
	const [r] = await batchSoon<T>(ubus, [{ object, method, params }]);
	if (!r.ok) throw r.error;
	return r.data;
}
