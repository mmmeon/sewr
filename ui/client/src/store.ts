// A state that changes, and subscribers told of each new one: a new object
// on each change, never changed in place. StagedChanges extends it; so do
// sewr's own stateful objects (forms, the edit lock, controllers), which
// its UIs render through one useStore hook (core's hooks.ts).

/** A state to read and subscribe to. */
export interface Readable<T> {
	getState(): T;
	subscribe(fn: (s: T) => void): () => void;
}

/** A Readable that sets its state: subscribers hear each new one. */
export class Store<T> implements Readable<T> {
	#state: T;
	#listeners = new Set<(s: T) => void>();

	constructor(initial: T) {
		this.#state = initial;
	}

	/** the state now */
	get state(): T {
		return this.#state;
	}

	/** a method, so it can be handed on unbound (useSyncExternalStore) */
	getState = (): T => this.#state;

	/** fn hears each new state; returns a function that stops it */
	subscribe(fn: (s: T) => void): () => void {
		this.#listeners.add(fn);
		return () => void this.#listeners.delete(fn);
	}

	/**
	 * the new state, told to every subscriber (notify false: set quietly,
	 * before anyone can have subscribed)
	 */
	protected setState(next: T, notify = true): void {
		this.#state = next;
		if (notify) for (const fn of this.#listeners) fn(next);
	}

	/** part of the state changed (an object state) */
	protected patch(part: Partial<T>): void {
		this.setState({ ...this.#state, ...part });
	}

	/** nobody hears anything from now on */
	protected dropSubscribers(): void {
		this.#listeners.clear();
	}
}
