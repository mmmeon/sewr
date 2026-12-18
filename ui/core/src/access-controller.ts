// What the session may do, asked by pages for their own calls (the shell
// asks for every page at once itself): a controller and its hook. A module
// of its own so it loads with those pages, not with the shell.

import { type AccessCheck, accessKey, allowed, askOpen, backoffDelay, type BackoffOptions, checkAccess, isSessionGone, Store, type Ubus, UbusError } from './client.ts';
import type { ReachableSource } from './controllers.ts';
import type { BaseHooks } from './hooks.ts';
import { errorText } from './errors.ts';
import { cached, type CacheSlot, keep } from './page-cache.ts';
import { keepAcl, keptAnswers } from './session-acl.ts';

export type AccessErrorKind = 'unreachable' | 'expired' | 'failed';

export interface AccessState {
	// rpcd's answers by accessKey, a new map each time (undefined until it answered)
	answers?: Map<string, boolean>;
	// why the last ask failed: the router didn't answer, the session is
	// gone, or another error; asked again in retryMs (if it retries)
	error?: { kind: AccessErrorKind; message: string; retryMs?: number };
}

export interface AccessOptions {
	expired: () => void;
	// ask again after a failure, backing off; without it a failure counts
	// as nothing allowed
	retry?: BackoffOptions;
	// the shell's: whether pages may load (the router answers, the session
	// is signed in). A session found gone is asked again once it says so
	// (signed in again) where the page stays on screen meanwhile
	reachable?: ReachableSource;
}


// Whether the session may make calls (session.access), asked once when
// started. A session that's gone means signing in again (expired), and
// asking again once signed in (reachable). A view the ACL doesn't grant
// can say so instead of polling, since rpcd's "Access denied" for its call
// would look like an expired session.
export class AccessController extends Store<AccessState> {
	#ubus: Ubus;
	#checks: AccessCheck[];
	#opts: AccessOptions;
	#live = false;
	#gen = 0; // each start; an ask (or retry) of an earlier one is dropped
	#tries = 0;
	#timer?: ReturnType<typeof setTimeout>;
	#off?: () => void;

	// a session's answers don't change: a page opened again this session
	// starts from those it had (page-cache.ts), so it lays out and shows its
	// own kept data at once; asked again all the same, the same answers
	// leave the state as it is (no second load of what they allow)
	#slot: CacheSlot;
	// the answers of the session's whole ACL, where startup (or another
	// controller) has it (session-acl.ts): all of them, and rpcd isn't
	// asked; some, and it's asked only the rest
	#fromAcl?: Map<string, boolean>;

	constructor(ubus: Ubus, checks: AccessCheck[], opts: AccessOptions) {
		const slot = { session: ubus, key: `access:${[...new Set(checks.map(accessKey))].sort().join()}` };
		const fromAcl = keptAnswers(ubus, checks);
		const settled = fromAcl && checks.every(c => fromAcl.has(accessKey(c)));
		super({ answers: cached<Map<string, boolean>>(slot) ?? (settled ? fromAcl : undefined) });
		this.#ubus = ubus;
		this.#checks = checks;
		this.#opts = opts;
		this.#slot = slot;
		this.#fromAcl = fromAcl;
	}

	// the kept ACL answers every check: nothing to ask
	get #settled(): boolean {
		const a = this.#fromAcl;
		return !!a && this.#checks.every(c => a.has(accessKey(c)));
	}

	// rpcd has answered
	get known(): boolean {
		return !!this.state.answers;
	}

	// whether all the checks are allowed (false until rpcd answered)
	may = (...checks: AccessCheck[]): boolean => allowed(this.state.answers, checks) === true;

	// whether everything asked about is allowed (undefined until rpcd answered)
	get ok(): boolean | undefined {
		return this.state.answers && allowed(this.state.answers, this.#checks);
	}

	start(): void {
		if (this.#live) return;
		this.#live = true;
		this.#tries = 0;
		if (this.#settled) return;
		void this.#ask(++this.#gen);
		this.#off = this.#opts.reachable?.subscribe(({ reachable }) => {
			if (reachable && this.state.error?.kind === 'expired') void this.#ask(++this.#gen);
		});
	}

	stop(): void {
		this.#live = false;
		this.#gen++;
		clearTimeout(this.#timer);
		this.#off?.();
		this.#off = undefined;
	}

	async #ask(gen: number) {
		const current = () => this.#live && gen === this.#gen;
		clearTimeout(this.#timer); // defensive: only the last ask sets a retry, so none should be waiting
		try {
			const sid = this.#ubus.sid;
			const answers = this.#fromAcl
				? await askOpen(this.#ubus, this.#checks, this.#fromAcl)
				: await checkAccess(this.#ubus, this.#checks, keepAcl(this.#ubus));
			if (!current()) return;
			keep(this.#slot, sid, answers);
			const had = this.state.answers;
			const same = had && had.size === answers.size && [...answers].every(([k, v]) => had.get(k) === v);
			if (same && !this.state.error) return;
			this.setState({ answers: same ? had : answers });
		} catch (e) {
			if (!current()) return;
			const message = errorText(e);
			if (isSessionGone(e)) {
				this.patch({ error: { kind: 'expired', message } });
				return this.#opts.expired();
			}
			const kind = e instanceof UbusError && e.unreachable ? 'unreachable' : 'failed';
			const { retry } = this.#opts;
			// (the session's kept answers stay: they don't change)
			const had = this.state.answers;
			if (!retry) return this.setState({ answers: had ?? new Map(), error: { kind, message } });
			const retryMs = backoffDelay(this.#tries++, retry);
			this.setState({ answers: had, error: { kind, message, retryMs } });
			this.#timer = setTimeout(() => void this.#ask(gen), retryMs);
		}
	}
}

// What the session may do (AccessController), asked again for a new
// ubus client, and once signed in again (reachable). may(...checks): all
// allowed (false until rpcd answered); known: it did; ok: everything in
// checks is allowed (undefined until known); answers: rpcd's, a new object
// each time (for effects that load what they allow); error: the last
// ask's (retry: asked again).
export function accessHook({ useLatest, useController, useStore }: BaseHooks) {
	return function useAccess(ubus: Ubus, checks: AccessCheck[], onExpired: () => void, retry?: BackoffOptions, reachable?: ReachableSource) {
		const expired = useLatest(onExpired);
		const opts: AccessOptions = { expired: () => expired.current(), retry, reachable };
		const c = useController(() => new AccessController(ubus, checks, opts), [ubus]);
		const s = useStore(c);
		return { known: !!s.answers, answers: s.answers, error: s.error, ok: c.ok, may: c.may };
	};
}
