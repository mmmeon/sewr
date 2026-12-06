// JSON-RPC client for uhttpd's ubus endpoint (uhttpd-mod-ubus, /ubus).
//
// Every call carries the session id; rpcd checks it against the ACLs in
// /usr/share/rpcd/acl.d/. Before login the anonymous session may only call
// session.access and session.login (rpcd's "unauthenticated" ACL).

/** The session before login: may only call session.access and session.login. */
export const ANONYMOUS_SID = '00000000000000000000000000000000';

/** libubus UBUS_STATUS_* */
export const UbusStatus = {
	OK: 0,
	INVALID_COMMAND: 1,
	INVALID_ARGUMENT: 2,
	METHOD_NOT_FOUND: 3,
	NOT_FOUND: 4,
	NO_DATA: 5,
	PERMISSION_DENIED: 6,
	TIMEOUT: 7,
	NOT_SUPPORTED: 8,
	UNKNOWN_ERROR: 9,
	CONNECTION_FAILED: 10,
} as const;

/** ubus's statuses in English, by code: the words a UbusError of kind 'status' says (ubusErrorWords) */
export const UBUS_STATUS_WORDS: Readonly<Record<number, string>> = {
	1: 'invalid command',
	2: 'invalid argument',
	3: 'method not found',
	4: 'not found',
	5: 'no data',
	6: 'permission denied',
	7: 'timeout',
	8: 'not supported',
	9: 'unknown error',
	10: 'connection failed',
};

// JSON-RPC error codes uhttpd answers with
const RPC_ACCESS_DENIED = -32002;
const RPC_OBJECT_NOT_FOUND = -32000;

/** How a call failed. */
export type UbusErrorKind =
	| 'status'  // the ubus method returned a non-zero status
	| 'rpc'     // uhttpd refused the call (JSON-RPC error)
	| 'http'    // non-2xx response
	| 'network' // no response at all (fetch failed, timeout)
	| 'protocol'; // a response that isn't JSON-RPC

/**
 * What more a UbusError's kind and code don't say, as a code: network
 * 'timeout' or 'failed', protocol 'not_json', 'not_jsonrpc', 'no_reply'
 * or 'malformed', status 'login' (a sign-in refused) or 'queue' (the sewr
 * plugin's queue left pending unrun)
 */
export type UbusErrorReason = 'timeout' | 'failed' | 'not_json' | 'not_jsonrpc' | 'no_reply' | 'malformed' | 'login' | 'queue';

// what more a UbusError says, in English ($: its detail)
/** what more a UbusError says, in English, by reason ($: its detail) */
export const UBUS_REASON_WORDS: Readonly<Record<UbusErrorReason, string>> = {
	timeout: 'request timed out',
	failed: 'request failed: $',
	not_json: 'response is not JSON',
	not_jsonrpc: 'response is not JSON-RPC',
	no_reply: 'no reply',
	malformed: 'malformed reply',
	login: 'wrong username or password',
	queue: 'busy: the sewr plugin\'s queue left it unrun',
};

/**
 * The default words for a failed call, from its codes alone (English):
 * what a UbusError's message says after the call. A client words its
 * codes itself, or takes these, as StagedChanges' say and changesSay;
 * undefined when the codes don't say (an error made without its reason
 * or detail).
 */
export function ubusErrorWords(e: { kind: UbusErrorKind; code: number; reason?: UbusErrorReason; detail?: string }): string | undefined {
	if (e.reason) return UBUS_REASON_WORDS[e.reason].replace('$', () => e.detail ?? '');
	if (e.kind === 'status') return UBUS_STATUS_WORDS[e.code] ?? `status ${e.code}`;
	if (e.kind === 'http' && e.detail !== undefined) return `HTTP ${e.code} ${e.detail}`.trim();
	return e.kind === 'rpc' ? e.detail : undefined;
}

/** a UbusError as this library makes them: its message in its default words (ubusErrorWords) */
export const ubusError = (kind: UbusErrorKind, code: number, call?: Call, more: { reason?: UbusErrorReason; detail?: string } = {}) =>
	new UbusError(kind, code, ubusErrorWords({ kind, code, ...more })!, call, more);

/**
 * A call that failed: a ubus status, uhttpd's JSON-RPC error, or no answer
 * (see kind). Its message is English for logs; a client words it for
 * people from kind, code, reason and detail (never parsing the message;
 * ubusErrorWords are the default words).
 */
export class UbusError extends Error {
	/** how it failed */
	readonly kind: UbusErrorKind;
	/** the ubus status (kind 'status'), uhttpd's JSON-RPC error code ('rpc') or the HTTP status ('http'); 0 otherwise */
	readonly code: number;
	/** the call's object and method, when it's one call's failure */
	readonly object?: string;
	readonly method?: string;
	/** what more kind and code don't say */
	readonly reason?: UbusErrorReason;
	/** text from elsewhere, as it came: uhttpd's error message (rpc), the HTTP status text, why fetch failed */
	readonly detail?: string;

	constructor(kind: UbusErrorKind, code: number, message: string, call?: Call, more?: { reason?: UbusErrorReason; detail?: string }) {
		super(call ? `${call.object}.${call.method}: ${message}` : message);
		this.name = 'UbusError';
		this.kind = kind;
		this.code = code;
		this.object = call?.object;
		this.method = call?.method;
		Object.assign(this, more);
	}

	/**
	 * uhttpd says "Access denied" both for an ACL miss and for an expired or
	 * unknown session; callers that know the ACL allows the call treat it as
	 * the session being gone
	 */
	get accessDenied(): boolean {
		return this.kind === 'rpc' && this.code === RPC_ACCESS_DENIED;
	}

	/**
	 * the session is valid but its ACLs don't allow this call or, for file
	 * access, this path (rpcd answers with a status then)
	 */
	get forbidden(): boolean {
		return this.accessDenied || this.hasStatus(UbusStatus.PERMISSION_DENIED);
	}

	/**
	 * the router didn't answer: no response, an HTTP error (from a proxy in
	 * between, e.g. vite's in development) or a response that isn't JSON-RPC
	 * at all (a captive portal). A malformed reply to one call of a batch is
	 * an answer.
	 */
	get unreachable(): boolean {
		return this.kind === 'network' || this.kind === 'http' || (this.kind === 'protocol' && !this.object);
	}

	/** whether the method answered this ubus status (UbusStatus) */
	hasStatus(code: number): boolean {
		return this.kind === 'status' && this.code === code;
	}

	/**
	 * the object or method doesn't exist on this router (a package that
	 * isn't installed, e.g. no iwinfo without wireless)
	 */
	get notFound(): boolean {
		return (this.kind === 'rpc' && this.code === RPC_OBJECT_NOT_FOUND)
			|| this.hasStatus(UbusStatus.NOT_FOUND) || this.hasStatus(UbusStatus.METHOD_NOT_FOUND);
	}
}

/** the session expired or was ended (see accessDenied): sign in again */
export const isSessionGone = (e: unknown): e is UbusError => e instanceof UbusError && e.accessDenied;

/** A ubus call: object, method, arguments. */
export interface Call {
	object: string;
	method: string;
	params?: Record<string, unknown>;
}

/** A call's reply in a batch: its data, or its error. */
export type Result<T = unknown> =
	| { ok: true; data: T }
	| { ok: false; error: UbusError };

/** A login's session. */
export interface Session {
	sid: string;
	username: string;
	/** seconds of inactivity until rpcd drops the session */
	expires: number;
}

type Fetch = (input: string, init: RequestInit) => Promise<Response>;

/** Where and how to call. */
export interface UbusOptions {
	/** e.g. '/ubus' or 'https://192.168.1.1/ubus' */
	url: string;
	/** e.g. one that accepts a self-signed certificate */
	fetch?: Fetch;
	timeoutMs?: number;
	sid?: string;
}

interface RpcResponse {
	jsonrpc?: string;
	id?: number;
	result?: [number, unknown?];
	error?: { code: number; message: string };
}

// uhttpd's replies all say they're JSON-RPC 2.0
const isReply = (r: unknown): r is RpcResponse => typeof r === 'object' && r !== null && (r as RpcResponse).jsonrpc === '2.0';

/** The JSON-RPC client of uhttpd's /ubus, on one session: calls, batches, login and logout. */
export class Ubus {
	readonly url: string;
	#fetch: Fetch;
	#timeoutMs: number;
	#nextId = 1;
	#watchers = new Set<(reachable: boolean) => void>();
	// the session, shared with the clients with() made: a login (again)
	// reaches them too
	#session: { sid: string };

	constructor(opts: UbusOptions) {
		this.url = opts.url;
		this.#session = { sid: opts.sid ?? ANONYMOUS_SID };
		this.#fetch = opts.fetch ?? ((input, init) => globalThis.fetch(input, init));
		this.#timeoutMs = opts.timeoutMs ?? 20000;
	}

	/** One call: its data, or a UbusError thrown. */
	async call<T = unknown>(object: string, method: string, params: Record<string, unknown> = {}): Promise<T> {
		const [r] = await this.batch<T>([{ object, method, params }]);
		if (!r.ok) throw r.error;
		return r.data;
	}

	/**
	 * Several calls in one HTTP request. uhttpd runs them one after the other
	 * and answers each on its own, so one failing doesn't fail the rest.
	 */
	async batch<T = unknown>(calls: Call[]): Promise<Result<T>[]> {
		if (calls.length === 0) return [];

		const ids = calls.map(() => this.#nextId++);
		const body = calls.map((c, i) => ({
			jsonrpc: '2.0',
			id: ids[i],
			method: 'call',
			params: [this.sid, c.object, c.method, c.params ?? {}],
		}));

		let res: Response;
		try {
			res = await this.#fetch(this.url, {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify(body),
				signal: AbortSignal.timeout(this.#timeoutMs),
			});
		} catch (e) {
			const timedOut = e instanceof Error && e.name === 'TimeoutError';
			throw this.#unreachable(ubusError('network', 0, undefined, timedOut ? { reason: 'timeout' } : { reason: 'failed', detail: String((e as Error).message ?? e) }));
		}
		if (!res.ok) throw this.#unreachable(ubusError('http', res.status, undefined, { detail: res.statusText }));

		let json: unknown;
		try {
			json = await res.json();
		} catch {
			throw this.#unreachable(ubusError('protocol', 0, undefined, { reason: 'not_json' }));
		}
		// not one JSON-RPC reply: something else answered (a captive portal's JSON)
		const replies = (Array.isArray(json) ? json : [json]).filter(isReply);
		if (!replies.length) throw this.#unreachable(ubusError('protocol', 0, undefined, { reason: 'not_jsonrpc' }));
		this.#reached(true);
		const byId = new Map(replies.map(r => [r.id, r]));

		return calls.map((call, i): Result<T> => {
			const r = byId.get(ids[i]) ?? (replies.length === 1 && calls.length === 1 ? replies[0] : undefined);
			if (!r) return { ok: false, error: ubusError('protocol', 0, call, { reason: 'no_reply' }) };
			if (r.error) return { ok: false, error: ubusError('rpc', r.error.code, call, { detail: String(r.error.message ?? '') }) };
			if (!Array.isArray(r.result)) return { ok: false, error: ubusError('protocol', 0, call, { reason: 'malformed' }) };

			const [status, data] = r.result;
			if (status !== UbusStatus.OK) return { ok: false, error: ubusError('status', status, call) };
			return { ok: true, data: data as T };
		});
	}

	/** the session id calls carry (ANONYMOUS_SID before login) */
	get sid(): string {
		return this.#session.sid;
	}

	set sid(sid: string) {
		this.#session.sid = sid;
	}

	/**
	 * a client for the same router and session with other options, e.g. a
	 * short timeout for calls that may not get an answer; it tells this
	 * one's watchers too (quiet: none, for calls that say nothing of the
	 * router: a package's), and follows its session (a client kept across a
	 * new login, as the terminal's pending changes are, uses the new one)
	 */
	with(opts: { timeoutMs?: number; quiet?: boolean }): Ubus {
		const u = this.#detached(opts.timeoutMs);
		u.#session = this.#session;
		if (opts.quiet) u.#watchers = new Set();
		return u;
	}

	// the same, on the session as it is now, whatever this one signs into later
	#detached(timeoutMs = this.#timeoutMs): Ubus {
		const u = new Ubus({ url: this.url, fetch: this.#fetch, timeoutMs, sid: this.sid });
		u.#watchers = this.#watchers;
		return u;
	}

	/**
	 * fn(false) when a request got no answer from the router, fn(true) on
	 * every answer; returns a function that stops watching
	 */
	watch(fn: (reachable: boolean) => void): () => void {
		this.#watchers.add(fn);
		return () => this.#watchers.delete(fn);
	}

	#reached(reachable: boolean) {
		for (const fn of this.#watchers) fn(reachable);
	}

	#unreachable(e: UbusError): UbusError {
		this.#reached(false);
		return e;
	}

	/** timeout: seconds of inactivity before rpcd drops the session */
	async login(username: string, password: string, timeout = 3600): Promise<Session> {
		this.sid = ANONYMOUS_SID;
		let r: { ubus_rpc_session: string; expires: number; data?: { username?: string } };
		try {
			r = await this.call('session', 'login', { username, password, timeout });
		} catch (e) {
			if (e instanceof UbusError && e.hasStatus(UbusStatus.PERMISSION_DENIED))
				throw ubusError('status', e.code, undefined, { reason: 'login' });
			throw e;
		}
		this.sid = r.ubus_rpc_session;
		return { sid: r.ubus_rpc_session, username: r.data?.username ?? username, expires: r.expires };
	}

	/**
	 * Ends this session on the router. uhttpd passes the caller's own session
	 * id to session.destroy, so it can only end the caller's session.
	 */
	async logout(): Promise<void> {
		if (this.sid === ANONYMOUS_SID) return;
		const mine = this.#detached();
		this.sid = ANONYMOUS_SID;
		try {
			await mine.call('session', 'destroy');
		} catch {
			// already expired, or no ACL for destroy: dropping the id is enough
		}
	}
}
