// Whether the user is there (docs/notifications.md, "Polling only while
// the user is there"): the shells' polls of the router run only then.

// Whether the user is there: the window or terminal has focus, and a key,
// click or scroll came within idleMs (the session's idle time: rpcd's
// timeout, so polls don't keep a client left open signed in). onBack:
// called when the user comes back (input after being away, focus regained).
export class UserActivity {
	#last: number;
	#focused = true;
	#idleMs: number;
	#now: () => number;
	#back = new Set<() => void>();

	constructor(idleMs: number, now: () => number = Date.now) {
		this.#idleMs = idleMs;
		this.#now = now;
		this.#last = now();
	}

	// ms since the last input (or focus change), focused or not
	idleFor = (): number => this.#now() - this.#last;

	active = (): boolean => this.#focused && this.#now() - this.#last < this.#idleMs;

	// a key, click or scroll
	input(): void {
		const was = this.active();
		this.#last = this.#now();
		if (!was && this.#focused) this.#emit();
	}

	focus(on: boolean): void {
		if (on === this.#focused) return;
		this.#focused = on;
		if (!on) return;
		this.#last = this.#now();
		this.#emit();
	}

	onBack(f: () => void): () => void {
		this.#back.add(f);
		return () => void this.#back.delete(f);
	}

	#emit() {
		for (const f of [...this.#back]) f();
	}
}

// The idle time polls stop after, from the session's timeout (s): a minute
// short of it (at least 30 s), so the last poll, which renews rpcd's timer,
// comes before rpcd's own expiry and a client left open ends its session
// about when it would without polls (not twice as late).
export const sessionIdleMs = (expires: number) => Math.max(30, (expires || 300) - 60) * 1000;
