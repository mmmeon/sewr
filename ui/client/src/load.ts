// Calls, replies and loads: what a client builds on Ubus.batch.

import type { Call, Result, Ubus } from './ubus.ts';

/** What a load cost in requests (Requests.stats). */
export interface LoadStats {
	/** Date.now() */
	fetchedAt: number;
	/** time spent in HTTP requests for this load */
	requestMs: number;
	requests: number;
}

/** what Poller runs; onPartial gets an incomplete result before the full one */
export interface Loader<T> {
	load(onPartial?: (data: T) => void): Promise<T>;
}

/** ubus replies are untyped JSON; the parsers are where they get types */
export type Json = any;

/** A call, for Ubus.batch. */
export const call = (object: string, method: string, params?: Record<string, unknown>): Call => ({ object, method, params });

/** a call's data, or its error thrown (what Ubus.call does with a reply) */
export function unwrap<T>(r: Result<T>): T {
	if (!r.ok) throw r.error;
	return r.data;
}

/** batches of one load, timed */
export class Requests {
	readonly ubus: Ubus;
	count = 0;
	ms = 0;

	constructor(ubus: Ubus) {
		this.ubus = ubus;
	}

	/** Ubus.batch, timed and counted */
	async batch(calls: Call[]) {
		const t = performance.now();
		try {
			return await this.ubus.batch(calls);
		} finally {
			this.ms += performance.now() - t;
			this.count++;
		}
	}

	/** what the batches so far cost */
	stats(fetchedAt: number): LoadStats {
		return { fetchedAt, requestMs: Math.round(this.ms), requests: this.count };
	}
}
