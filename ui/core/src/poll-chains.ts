// Polls of several sources, each its interval after its last load ended
// (never two of a source at once, however slow the router). Each start()
// is a generation: a chain goes on only while its own generation is the
// current one, so a stop and start while a load is out (its end still to
// come) can't leave two chains of a source.

import type { Visibility } from './controllers.ts';

export interface Timers {
	set: (fn: () => void, ms: number) => unknown;
	clear: (t: unknown) => void;
}

export const realTimers: Timers = { set: (fn, ms) => setTimeout(fn, ms), clear: t => clearTimeout(t as ReturnType<typeof setTimeout>) };

export class PollChains {
	#load: (id: string) => Promise<unknown>;
	#timers: Timers;
	#generation = 0;
	#on = false;
	#pending = new Map<string, unknown>();

	constructor(load: (id: string) => Promise<unknown>, timers: Timers = realTimers) {
		this.#load = load;
		this.#timers = timers;
	}

	// polls: [source, seconds between loads]
	start(polls: [string, number][]): void {
		if (this.#on) return;
		this.#on = true;
		const gen = ++this.#generation;
		for (const [id, every] of polls) this.#tick(id, every, gen);
	}

	stop(): void {
		this.#on = false;
		this.#generation++;
		this.#pending.forEach(t => this.#timers.clear(t));
		this.#pending.clear();
	}

	#tick(id: string, every: number, gen: number) {
		this.#pending.set(id, this.#timers.set(() => {
			this.#pending.delete(id);
			void this.#load(id).catch(() => undefined).finally(() => {
				if (this.#on && gen === this.#generation) this.#tick(id, every, gen);
			});
		}, every * 1000));
	}
}

// Polls (PollChains) while the page is visible: hidden, they stop; shown
// again, shown() loads them all at once and the chains go on from there.
// They start only if it's visible now. Returns what stops it all.
export function pollWhileVisible(chains: PollChains, polls: [string, number][], visibility: Visibility, shown: () => void): () => void {
	// only on a change (a word that the router answers, when it did already, isn't one)
	let was = visibility.visible();
	const changed = () => {
		const now = visibility.visible();
		if (now === was) return;
		was = now;
		if (!now) return chains.stop();
		shown();
		chains.start(polls);
	};
	if (was) chains.start(polls);
	const off = visibility.subscribe(changed);
	return () => {
		chains.stop();
		off();
	};
}
