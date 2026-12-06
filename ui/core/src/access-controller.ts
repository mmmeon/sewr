// What the session may do, asked by pages for their own calls (the shell
// asks for every page at once itself): a controller and its hook. A module
// of its own so it loads with those pages, not with the shell.

import { type AccessCheck, allowed, backoffDelay, type BackoffOptions, checkAccess, isSessionGone, Store, type Ubus, UbusError } from './client.ts';
import type { ReachableSource } from './controllers.ts';
import type { BaseHooks } from './hooks.ts';
import { errorText } from './errors.ts';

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

	constructor(ubus: Ubus, checks: AccessCheck[], opts: AccessOptions) {
		super({});
		this.#ubus = ubus;
		this.#checks = checks;
		this.#opts = opts;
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
			const answers = await checkAccess(this.#ubus, this.#checks);
			if (current()) this.setState({ answers });
		} catch (e) {
			if (!current()) return;
			const message = errorText(e);
			if (isSessionGone(e)) {
				this.patch({ error: { kind: 'expired', message } });
				return this.#opts.expired();
			}
			const kind = e instanceof UbusError && e.unreachable ? 'unreachable' : 'failed';
			const { retry } = this.#opts;
			if (!retry) return this.setState({ answers: new Map(), error: { kind, message } });
			const retryMs = backoffDelay(this.#tries++, retry);
			this.setState({ error: { kind, message, retryMs } });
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
