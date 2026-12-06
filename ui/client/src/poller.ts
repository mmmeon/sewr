// Reloads a page's data on an interval, one load at a time, and stops when
// the session is gone. sewr's web UI stops it while the tab is hidden, its
// terminal client while the page isn't shown.

import type { Loader } from './load.ts';
import { isSessionGone } from './ubus.ts';

/** What a Poller tells. */
export interface PollerHandlers<T> {
	/** a load's data, also a partial result (Loader's onPartial) */
	data(d: T): void;
	/** a load failed (the router didn't answer, …); polling goes on */
	error(e: Error): void;
	/** the session is gone; polling has stopped */
	expired(): void;
}

/** A load (Loader) run now and then every intervalMs, one at a time. */
export class Poller<T> {
	#loader: Loader<T>;
	#intervalMs: number;
	#on: PollerHandlers<T>;
	#timer?: ReturnType<typeof setTimeout>;
	#running = false;
	#inflight = false;
	#gen = 0; // bumped by start/stop: a load from an older generation is dropped

	constructor(loader: Loader<T>, intervalMs: number, on: PollerHandlers<T>) {
		this.#loader = loader;
		this.#intervalMs = intervalMs;
		this.#on = on;
	}

	/** load now, then every intervalMs */
	start(): void {
		if (this.#running) return;
		this.#running = true;
		this.#gen++;
		void this.#tick();
	}

	/** no more loads, and a load under way is dropped */
	stop(): void {
		this.#running = false;
		this.#gen++;
		clearTimeout(this.#timer);
	}

	/**
	 * no more loads, but a load under way still says how it went (it may
	 * be the one that found the router gone)
	 */
	pause(): void {
		this.#running = false;
		clearTimeout(this.#timer);
	}

	/** load now instead of at the next interval (ignored while a load runs) */
	refresh(): void {
		if (this.#running) void this.#tick();
	}

	async #tick(): Promise<void> {
		clearTimeout(this.#timer);
		if (!this.#running || this.#inflight) return;
		this.#inflight = true;
		const gen = this.#gen;
		try {
			const o = await this.#loader.load(partial => {
				if (gen === this.#gen) this.#on.data(partial);
			});
			if (gen === this.#gen) this.#on.data(o);
		} catch (e) {
			if (gen !== this.#gen) return;
			if (isSessionGone(e)) {
				this.stop();
				this.#on.expired();
			} else {
				this.#on.error(e as Error);
			}
		} finally {
			this.#inflight = false;
			// restarted while this load ran: its start() was skipped, load now
			if (this.#running) this.#timer = setTimeout(() => void this.#tick(), gen === this.#gen ? this.#intervalMs : 0);
		}
	}
}
