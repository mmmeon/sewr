// The session's staged UCI changes and applying them safely
// (api/ubus/procedures.md, Apply): the state behind sewr's pending-changes
// bar, and what any client that applies changes has to get right.
//
// Applying goes through the sewr rpcd plugin: apply with rollback, then
// confirm once the router still answers after the services reloaded (the
// plugin refuses a confirm within its holdoff). If the change cuts this
// client off (a new LAN address, a firewall rule), no confirm arrives and
// rpcd puts the old configuration back when the timeout runs out; the
// changes are then staged again, so they can be fixed and applied once more.
//
// The pending apply lives on the router, so a reload or another tab of the
// session picks it up with sync(), and an apply from another session (or
// LuCI) is shown, not confirmed by itself. If this session may confirm (the
// plugin hands it the token), keep() confirms it on the user's word: after
// a change of the router's address, only the page opened at the new address
// can. (While an apply waits, rpcd hands a login by the same user the
// applying session back, which sync() then confirms as its own; a login by
// another user is a session of its own, which can only keep it.)
//
// How an apply ended is only ever decided from the plugin's answers:
// confirmed, or ended (confirmed, rolled back, timed out). Anything else (no
// answer, a passing status) is retried; an error that doesn't pass, until
// well past the deadline (a passing status, longer): then it fails,
// claiming neither. No answer at all is asked for until the router answers.
//
// By default this client confirms by itself once the router still answers
// (sewr's web page). With confirmBy 'user' (sewr's terminal) it waits for
// the user's word instead (confirm()), asking the router meanwhile whether
// the apply still waits: what the user checks (SSH still works, the Wi-Fi came back) is theirs to
// judge. Unconfirmed, rpcd rolls back when its timer runs out, whether or
// not this client is still there.
//
// With a health probe (ChangesOptions' health), what the session may read
// of the router's health is sampled before applying (the probe leaves out
// what the changes switch off on purpose), then after the holdoff, a gap
// apart, until a sample has every check that passed before passing (then
// it confirms) or no further sample could end within the window:
// healthWindowMs after the holdoff (40 s, so about 44 s after applying),
// and 20 s before the rollback at the latest, for the user to decide. A check that never passed in the window
// and failed with a certain answer in two samples has stopped working (a
// state passing through a failure while it restarts, an interface torn
// down to come up again, fails once); uncertain answers count for
// nothing, as does a check that failed before. With one stopped this
// client doesn't confirm by itself: it shows which and waits for the
// user's word, confirm() or rollback(), as with confirmBy 'user' (which
// shows the result beside its question); it samples on meanwhile until
// 10 s and a sample's time before the rollback, saying what's back, and
// confirms by itself once a sample has everything passing again (the
// user's word stops that). Every sample has a time limit; one past it is
// no answer and the window goes on. A sample the router doesn't answer,
// no check that passed before, or no time for a sample before the window
// ends: confirming goes on as without a probe. What passed before is
// kept by the apply's token (healthMemory) until the apply ends, or the
// client that applied it lets go; another client of the session that
// finds it (another tab) never confirms it by itself and samples
// nothing: it asks, and follows the apply to its end. The page reloaded
// that applied it (the memory's mine) samples it again, but confirms by
// itself only on a sample with everything passing: what it saw before
// the reload may have been bad, and the time left too short to tell; it
// asks otherwise, sampling on; one marked as having applied it whose
// record is missing asks, unchecked. Once this client sees the apply end
// (or follows another one), the sampling stops and confirms nothing.
// Before confirming by itself on a sample (in the window, or sampling on
// while it asks) it asks the router once whether the apply still waits,
// with a 2 s limit and only with room for it before 10 s from the
// rollback: an end it hasn't seen (undone elsewhere) is taken as it is,
// no confirm sent; no answer, or no room, and it confirms as before.

import { ubusAccess } from './access.ts';
import { backoffDelay } from './backoff.ts';
import { Store } from './store.ts';
import { countChanges, type ApplyEnd, type Pending, pendingBusy, pendingFrom, stagedFrom, TOOL_NAME, Uci, type UciChange, type UciChanges } from './uci.ts';
import { isSessionGone, type Result, UbusError, UbusStatus } from './ubus.ts';

/**
 * Where an apply is: idle, applying, confirming (until the router's deadline),
 * waiting (past it, for the router to answer), checking (it has ended: loading
 * what's staged), then applied, rolled-back or failed until dismissed.
 */
export type ApplyState =
	| { phase: 'idle' }
	| { phase: 'applying' }
	// applied; confirming until deadline (ms, this clock). own: this
	// session's apply, which this client confirms; otherwise it only shows
	// it, and keep says what it may do about it: 'offered', this session
	// may confirm it (keep(token), with token: which apply is offered);
	// 'keeping', it's confirming it on request. unreachable: the last
	// request got no answer. asking: this session's apply waits for the
	// user's confirm() (confirmBy 'user', something stopped working,
	// another client of the session checks it: healthMemory, or this client,
	// reloaded since it applied it, hasn't had a sample with everything
	// passing, or can't find what passed before). health:
	// this session's apply, checked against before (ChangesOptions' health)
	| { phase: 'confirming'; deadline: number; own: boolean; unreachable: boolean; keep?: 'offered' | 'keeping'; token?: string; asking?: true; health?: ApplyHealth }
	// the deadline passed without an answer: the router has undone the
	// changes (or will in a moment); waiting for it to answer again
	| { phase: 'waiting' }
	// the apply has ended; loading the staged changes
	| { phase: 'checking' }
	| { phase: 'applied' }
	// other: the apply was another session's (one this client tried to
	// keep): nothing of it is staged here; asked: the user was asked to
	// keep it (something stopped working) and didn't in time
	| { phase: 'rolled-back'; reason: 'timeout' | 'requested'; other?: true; asked?: true }
	// reason: why, for a client's own words; message: in words (ChangesOptions' say)
	| { phase: 'failed'; reason: ApplyFailure; message: string };

/**
 * What a health probe found (ChangesOptions' health): each check by id,
 * true if it passed, false if it failed for certain; a check that couldn't
 * run (the ACL, a package the router hasn't), got no answer in time or
 * answered something uncertain is left out. unreachable: the router didn't
 * answer at all.
 */
export interface HealthSample {
	checks: Record<string, boolean>;
	unreachable?: boolean;
}

/**
 * What a probe is asked for: the sample before applying (changes: what's
 * applied; the checks it switches off on purpose are left out), or one
 * after (before: the checks that passed then)
 */
export type HealthAsk = { changes: UciChanges } | { before: string[] };

/** Samples the router's health; what fails is left out (it may still throw, or never settle: nothing then). */
export type HealthProbe = (ask: HealthAsk) => Promise<HealthSample>;

/**
 * Where the checks that passed before an apply are kept by its token
 * (ChangesOptions' healthMemory) while it waits, for another client of
 * the session (a tab, the page reloaded): one that finds them leaves the
 * apply to the user. get: undefined if it has none for that token.
 */
export interface HealthMemory {
	get(token: string): string[] | undefined;
	set(token: string, before: string[]): void;
	delete(token: string): void;
	/**
	 * this client applied it (before a reload): with what passed before it
	 * samples it again and confirms by itself only on a sample with
	 * everything passing, else asks; without, it asks, unchecked
	 */
	mine?(token: string): boolean;
}

/**
 * This session's apply against before: still being checked, or checked:
 * the checks that passed before applying, never passed since and failed
 * with a certain answer twice (stopped; none: nothing did), and those
 * that passed since (working)
 */
export type ApplyHealth = { checking: true } | { stopped: string[]; working: string[] };

/** Why an apply ended as failed. detail: what say() gets with it */
export type ApplyFailure =
	| 'error'             // applying failed (detail: why: an error's message)
	| 'busy'              // another apply waits (anyone's): this one wasn't sent, its changes stay staged
	| 'not-taken'         // the router didn't take this session's changes: they're still staged
	| 'not-taken-other'   // the router didn't take another session's apply this client tried to keep
	| 'timed-out-other'   // rolled back by the router's timer, and another apply now waits; still staged
	| 'ended-elsewhere'   // ended outside sewr (a plain uci confirm or rollback)
	| 'session-ended'     // the session ended before the changes were confirmed: the router's timer undoes them
	| 'unknown-end'       // couldn't tell how this session's apply ended (detail: the last error's message)
	| 'unknown-end-other' // the same, of another session's apply this client tried to keep
	| 'unloaded'          // couldn't load what's staged to tell how it ended (detail: why)
	| 'external';         // an outside tool's rollback is pending, or one arms (detail: the tool's name as the router gave it, if any): nothing applied, still staged

/**
 * What a failed apply and an error (ChangesState's error) say, in words.
 * 'pending-busy': the plugin's queue kept answering busy, so it's not known
 * whether an apply waits. A client passes its own (sewr's clients do).
 */
export type ChangesSay = (what: ApplyFailure | 'pending-busy', detail?: string) => string;

// (each `$` is the detail)
/** what a failed apply says in English, by failure ($: its detail): changesSay's words */
export const CHANGES_WORDS: Readonly<Record<ApplyFailure | 'pending-busy', string>> = {
	'error': 'Couldn\'t apply: $',
	'busy': 'Other changes are being applied (in another tab or session); try again when that\'s done.',
	'not-taken': 'The router didn\'t take the changes; they\'re still staged.',
	'not-taken-other': 'The router didn\'t take those changes.',
	'timed-out-other': 'The changes were rolled back (the router\'s timer ran out) and another apply now waits; they\'re still staged.',
	'ended-elsewhere': 'The apply was ended outside sewr (a plain uci confirm or rollback).',
	'session-ended': 'The session ended before the changes were confirmed; the router undoes them when its timer runs out.',
	'unknown-end': 'Couldn\'t tell how the apply ended ($): unless it was confirmed, the router has put the old settings back by its own timer.',
	'unknown-end-other': 'Couldn\'t tell how the apply ended ($): unless it was confirmed, the router has undone it by its own timer.',
	'unloaded': 'Couldn\'t tell how the apply ended: what\'s staged now couldn\'t be loaded ($).',
	'pending-busy': 'The router was too busy to say whether an apply waits; ask again.',
	'external': 'Not applied: an outside tool$ has a rollback of its own pending, which sewr can\'t confirm or undo. Try again once it has ended.',
};
/** The default words: English, for people. */
// (an outside tool's name only when it's one: it's the router's text)
export const changesSay: ChangesSay = (what, detail = '') => CHANGES_WORDS[what].replace('$', () => (what !== 'external' ? detail : TOOL_NAME.test(detail) ? ` (${detail})` : ''));

/** an apply is under way: no other apply, no edits */
export const inFlight = (a: ApplyState) =>
	a.phase === 'applying' || a.phase === 'confirming' || a.phase === 'waiting' || a.phase === 'checking';
/** an apply's result is showing until dismissed */
export const finished = (a: ApplyState) => a.phase === 'applied' || a.phase === 'rolled-back' || a.phase === 'failed';

/**
 * what the session must be allowed for sync(): both its calls, since
 * rpcd's "Access denied" for either would read as the session gone
 */
export const syncNeeds = [ubusAccess('uci', 'changes'), ubusAccess('sewr', 'pending')];

/**
 * sync()'s first two replies, from a client that asked with other calls
 * (uci.ts's changesCall and pendingCall; sewr's startup sends them so)
 */
export interface SyncReplies {
	changes: Result<unknown>;
	pending: Result<unknown>;
}

/** when such replies were asked for (Changes.syncMark()) */
export interface SyncMark {
	at: string;
	n: number;
}

/** StagedChanges' state: the staged changes by config, their count, the apply. */
export interface ChangesState {
	changes: UciChanges;
	count: number;
	apply: ApplyState;
	/** a save is staging changes: no apply or revert until it's done */
	staging: boolean;
	/** loading or reverting the changes failed */
	error?: string;
}

/** Time, for tests to pass their own (ms). */
export interface Clock {
	now(): number;
	sleep(ms: number): Promise<void>;
}

const realClock: Clock = {
	now: () => Date.now(),
	sleep: ms => new Promise(r => setTimeout(r, ms)),
};

/** How StagedChanges applies. */
export interface ChangesOptions {
	/** seconds rpcd waits for confirm before rolling back */
	timeout?: number;
	/** between requests that got no answer */
	retryMs?: number;
	/** per request while applying, so a dead link fails fast */
	requestMs?: number;
	clock?: Clock;
	/**
	 * the session is gone (re-login); applying: an apply was under way, so
	 * what's staged here was applied with it, not lost with the session;
	 * ended: an apply had just ended, how (its result), and what's staged
	 * here wasn't loaded again since (confirmed: committed, nothing lost;
	 * rolled back or not taken: staged again in that session, lost with it)
	 */
	onExpired?: (applying: boolean, ended?: ApplyState) => void;
	/**
	 * who confirms this session's apply: this client once the router still
	 * answers (the web page), or the user (confirm(); the terminal)
	 */
	confirmBy?: 'client' | 'user';
	/** what a failed apply and an error say (changesSay by default) */
	say?: ChangesSay;
	/**
	 * an error in words, for say()'s detail and the state's error (its
	 * message by default: this library's are English, for logs; a client
	 * words their codes)
	 */
	errorText?: (e: unknown) => string;
	/**
	 * samples the router's health before applying and while confirming
	 * (none: no checks); healthGapMs: between samples after applying (5 s
	 * by default); healthSampleMs: a sample's time limit, real time (10 s);
	 * healthWindowMs: how long after the holdoff samples are taken at most
	 * (40 s)
	 */
	health?: HealthProbe;
	healthGapMs?: number;
	healthSampleMs?: number;
	healthWindowMs?: number;
	/** what passed before an apply, for the session's other clients (none: kept only here) */
	healthMemory?: HealthMemory;
	/** what this client calls itself, for the router's history of applies (sewr's: web, terminal) */
	client?: string;
}

// an apply being followed
interface Following {
	/** to confirm or undo it; none: only shown */
	token?: string;
	/** ms, this clock */
	deadline: number;
	own: boolean;
	/** ms, this clock: when a confirm counts */
	holdoff?: number;
	/** what it applied, if this client applied it */
	snapshot?: UciChanges;
	/** the health checks that passed before this client applied it */
	before?: string[];
	/** this client checks it (it applied it, or did before a reload) */
	checks?: boolean;
	/** picked up again after a reload: confirmed by itself only on a sample with everything passing */
	reloaded?: boolean;
}

const unreachable = (e: unknown) => e instanceof UbusError && e.unreachable;
// no answer, or a status that passes (uhttpd's timeout while services reload)
const passing = (e: unknown) => unreachable(e) || (e instanceof UbusError && e.hasStatus(UbusStatus.TIMEOUT));

// past the rollback deadline (the router has put the old settings back, or
// will) and while reloading the staged changes, an unreachable router is
// asked less and less often: from the retry interval up to 15 s
const LATE_MAX_MS = 15_000;
// the deadline of an apply whose reply was lost is reckoned from when it
// was sent, a little before the router's: the retries keep their pace
// this much longer
const LOST_GRACE_MS = 5000;
// an error that doesn't pass (the plugin replaced or failing) is retried
// until this long past the deadline (or since the changes began to
// reload), then the apply ends as failed: the router settles it itself;
// uhttpd's timeout passes longer (services reloading), not for good (rpcd
// stuck)
const GIVE_UP_MS = 30_000;
const TIMEOUT_GIVE_UP_MS = 120_000;
const givesUp = (e: unknown, now: number, from: number) =>
	!unreachable(e) && now >= from + (passing(e) ? TIMEOUT_GIVE_UP_MS : GIVE_UP_MS);

// the plugin's holdoff is 4 s; a wait it reports longer than that is a
// clock step on the router, not a reason to stop confirming
const capWait = (s: number) => Math.min(Math.max(s, 0), 5) * 1000;

// a confirm waits this much past the holdoff: timers fire a little early,
// and one the router finds early is a needless "wait" and a retry
const HOLDOFF_MARGIN_MS = 250;

// the health checks' window ends this long before the rollback (the
// user's time to decide); asking, samples go on until this long before it
// (with a sample's time)
const HEALTH_DECIDE_MS = 20_000;
const HEALTH_LATE_MS = 10_000;
// asking whether an apply still waits, before confirming on a sample: at
// most this long, and only with this much room before the late margin
const HEALTH_PENDING_MS = 2000;
// a check fails for certain in this many samples, never passing, to have stopped
const HEALTH_FAILS = 2;

// every change of the snapshot is staged again: what a rollback does
function restaged(snapshot: UciChanges, now: UciChanges): boolean {
	const key = (c: UciChange) => JSON.stringify(c);
	return Object.entries(snapshot).every(([config, list]) => {
		const staged = new Set((now[config] ?? []).map(key));
		return list.every(c => staged.has(key(c)));
	});
}

/**
 * The session's staged changes and the apply procedure (api/ubus/procedures.md,
 * Apply), as a Store: apply() applies what's staged with rollback and confirms
 * once the router still answers after the holdoff (or waits for confirm() with
 * confirmBy 'user'); sync() picks up what's staged and an apply already waiting
 * (anyone's); rollback(), keep(token), revert(config), dismiss(), stop().
 * How an apply ended is decided from the router's answers only.
 */
export class StagedChanges extends Store<ChangesState> {
	readonly uci: Uci;
	readonly timeout: number;
	#fastUci: Uci; // short timeout: everything while applying
	#quickUci: Uci; // shorter: whether an apply still waits, before confirming on a sample
	#retryMs: number;
	#clock: Clock;
	#onExpired: (applying: boolean, ended?: ApplyState) => void;
	#byUser: boolean;
	#say: ChangesSay;
	#text: (e: unknown) => string;
	#health?: HealthProbe;
	#healthGapMs: number;
	#healthSampleMs: number;
	#healthWindowMs: number;
	#healthMemory?: HealthMemory;
	#gen = 0;         // bumped when a running loop should stop
	#ends = 0;        // applies that ended here (#final), for syncMark
	#stopped = false;
	#staging = 0;
	#following?: Following;
	readonly #client?: string; // what this client calls itself (the router's history)
	#asked = 0;       // requests for the staged changes
	#shown = 0;       // the newest of them whose reply is shown

	constructor(uci: Uci, opts: ChangesOptions = {}) {
		super({ changes: {}, count: 0, apply: { phase: 'idle' }, staging: false });
		this.uci = uci;
		this.timeout = opts.timeout ?? 90;
		this.#retryMs = opts.retryMs ?? 1000;
		this.#clock = opts.clock ?? realClock;
		this.#onExpired = opts.onExpired ?? (() => {});
		this.#byUser = opts.confirmBy === 'user';
		this.#say = opts.say ?? changesSay;
		this.#text = opts.errorText ?? (e => (e instanceof Error ? e.message : String(e)));
		this.#health = opts.health;
		this.#healthGapMs = opts.healthGapMs ?? 5000;
		this.#healthSampleMs = opts.healthSampleMs ?? 10_000;
		this.#healthWindowMs = opts.healthWindowMs ?? 40_000;
		this.#healthMemory = opts.healthMemory;
		this.#client = opts.client;
		this.#fastUci = new Uci(uci.ubus.with({ timeoutMs: opts.requestMs ?? 5000 }));
		this.#quickUci = new Uci(uci.ubus.with({ timeoutMs: Math.min(opts.requestMs ?? 5000, HEALTH_PENDING_MS) }));
	}

	/**
	 * Ends every loop and stays quiet from now on: the UI that owned this is
	 * gone (signed out). An apply waiting for confirmation is left to rpcd's
	 * timer (or another client).
	 */
	stop(): void {
		this.#gen++;
		this.#stopped = true;
		this.dropSubscribers();
	}

	#set(s: Partial<ChangesState>) {
		if (this.#stopped) return;
		this.patch(s);
	}

	// a failed apply, in words
	#failed(reason: ApplyFailure, detail?: string): ApplyState {
		return { phase: 'failed', reason, message: this.#say(reason, detail) };
	}

	#final(apply: ApplyState) {
		// an apply under way ends (not a result dismissed), and what passed
		// before it goes
		if (inFlight(this.state.apply)) this.#ends++;
		// (by the client that checks it, or at the apply's real end; one that
		// only asks and stops on its own leaves it)
		const f = this.#following;
		if (f?.own && f.token && inFlight(this.state.apply) && (f.checks || apply.phase === 'applied' || apply.phase === 'rolled-back')) this.#forget(f.token);
		this.#following = undefined;
		this.#set({ apply });
	}

	#expired(applying = false, ended?: ApplyState) {
		if (!this.#stopped) this.#onExpired(applying, ended);
	}

	// pending, asked again (3 more times at most, a retry interval apart)
	// while the plugin's queue answers busy; first: a reply already had
	async #pendingSoon(live: () => boolean, first?: () => Pending): Promise<Pending> {
		for (let i = 0; ; i++) {
			try {
				return i === 0 && first ? first() : await this.#fastUci.pending();
			} catch (e) {
				if (!pendingBusy(e) || i >= 3 || !live()) throw e;
			}
			await this.#clock.sleep(this.#retryMs);
		}
	}

	// the message of a failure, or undefined for an expired session (which
	// asks for a login instead)
	#failure(e: unknown): string | undefined {
		if (isSessionGone(e)) {
			this.#expired();
			return undefined;
		}
		if (pendingBusy(e)) return this.#say('pending-busy');
		return this.#text(e);
	}

	/** runs fn (staging changes, e.g. a form's save) with apply held off */
	async staging<T>(fn: () => Promise<T>): Promise<T> {
		this.#set({ staging: ++this.#staging > 0 });
		try {
			return await fn();
		} finally {
			this.#set({ staging: --this.#staging > 0 });
		}
	}

	// the staged changes from the nth request for them: replies can cross
	// (saves, a revert, sync at once), so one older than what's shown is dropped
	#show(n: number, changes: UciChanges) {
		if (n < this.#shown) return;
		this.#shown = n;
		this.#set({ changes, count: countChanges(changes), error: undefined });
	}

	/** reloads the staged changes; true if it reached the router */
	refresh(): Promise<boolean> {
		return this.#refresh(++this.#asked);
	}

	// the nth request for the staged changes (reply: its reply, when asked
	// for elsewhere)
	async #refresh(n: number, reply?: Result<unknown>): Promise<boolean> {
		try {
			this.#show(n, reply ? stagedFrom(reply) : await this.uci.changes());
			return true;
		} catch (e) {
			const error = this.#failure(e);
			if (error && n > this.#shown) this.#set({ error });
			return false;
		}
	}

	/**
	 * drops the staged changes of one config, or of all; not while a save
	 * stages (it would drop part of that, or its error would be against a
	 * section gone)
	 */
	async revert(config?: string): Promise<void> {
		if (this.#staging > 0) return;
		let error: string | undefined;
		try {
			for (const c of config ? [config] : Object.keys(this.state.changes)) await this.uci.revert(c);
		} catch (e) {
			error = this.#failure(e);
			if (isSessionGone(e)) return;
		}
		// what's staged now, and the revert's error over the refresh
		await this.refresh();
		if (error) this.#set({ error });
	}

	/**
	 * what sync() takes replies asked for elsewhere with: taken when
	 * they're asked for. at: changes when an apply begins, is followed or
	 * ends, or the session changes (not #gen alone: an apply's end doesn't
	 * bump that; what follows the end, reloading the changes or showing the
	 * next apply, goes on under the same one); n: their request for the
	 * staged changes, so one asked after it (a Save's) stays over its reply
	 */
	syncMark(): SyncMark {
		return { at: this.#at, n: ++this.#asked };
	}

	get #at(): string {
		return `${this.#gen}.${this.#ends}`;
	}

	/**
	 * Loads the staged changes and picks up an apply that's waiting on the
	 * router: this session's (a reload, another tab) to confirm it, anyone
	 * else's to show it. replies: those two, asked for with other calls
	 * when syncMark() was since; dropped if an apply began or ended
	 * meanwhile, or one is under way (what's under way says what's what).
	 */
	async sync(replies?: SyncReplies, since?: SyncMark): Promise<void> {
		if (this.#stopped || inFlight(this.state.apply)) return;
		if (replies && since?.at !== this.#at) return;
		await (replies && since ? this.#refresh(since.n, replies.changes) : this.refresh());
		let p: Pending;
		try {
			p = await this.#pendingSoon(() => !this.#stopped, replies ? () => pendingFrom(replies.pending) : undefined);
		} catch (e) {
			const error = this.#failure(e);
			if (error) this.#set({ error });
			return;
		}
		if (p.pending && !this.#stopped && !inFlight(this.state.apply)) await this.#follow(p);
	}

	/** Applies what's staged and follows it until it has ended (state.apply says how); nothing while an apply is under way or a save stages. */
	async apply(): Promise<void> {
		if (this.#stopped || inFlight(this.state.apply) || this.state.staging) return;
		const gen = ++this.#gen;
		const live = () => gen === this.#gen;
		this.#set({ apply: { phase: 'applying' }, error: undefined });
		const fail = (e: unknown) => {
			const message = this.#failure(e);
			if (message) this.#final(this.#failed('error', message));
			else this.#final({ phase: 'idle' });
		};

		// what this apply commits, to tell later whether it came back
		let snapshot: UciChanges;
		const n = ++this.#asked;
		try {
			snapshot = await this.#fastUci.changes();
		} catch (e) {
			if (live()) fail(e);
			return;
		}
		if (!live()) return;
		this.#show(n, snapshot);
		if (countChanges(snapshot) === 0) return this.#final({ phase: 'idle' });

		// the router's health now, to compare with once applied
		const before = await this.#healthBefore(snapshot);
		if (!live()) return;

		const sent = this.#clock.now();
		try {
			const r = await this.#fastUci.apply(this.timeout, this.#client);
			if (!live()) return;
			if (r.status === 'busy') {
				// another apply waits: show it; ours stays staged
				this.#final(this.#failed('busy'));
				const p = await this.#pendingSoon(live).catch(() => undefined);
				if (live() && p?.pending) await this.#follow(p);
				return;
			}
			// an outside tool's rollback: nothing to follow or retry here
			if (r.status === 'external') return this.#final(this.#failed('external', r.tool));
			if (r.status === 'nothing') {
				// applied from elsewhere meanwhile
				this.#final({ phase: 'idle' });
				await this.refresh();
				return;
			}
			const f: Following = { token: r.token, deadline: this.#clock.now() + r.remaining * 1000, own: true, snapshot, before, checks: !!before };
			if (before) this.#remember(r.token, before);
			await this.#confirmOwn(f, r.holdoff);
		} catch (e) {
			if (!live()) return;
			// no answer, or rpcd timed the call out (it may still carry it
			// out): rpcd may have applied anyway, the router knows
			if (!passing(e)) return fail(e);
			// no answer: rpcd may have applied anyway; the router knows
			await this.#lost(sent, snapshot, before);
		}
	}

	/**
	 * the user's word on this session's apply (confirmBy 'user'): keep it,
	 * once the plugin's holdoff is over
	 */
	async confirm(): Promise<void> {
		const f = this.#following;
		const a = this.state.apply;
		if (a.phase !== 'confirming' || !a.asking || !f?.token || !f.own) return;
		await this.#settle('confirm', f, Math.max(0, (f.holdoff ?? 0) - this.#clock.now()));
	}

	/** undoes the apply being confirmed, now (only this session's own) */
	async rollback(): Promise<void> {
		const f = this.#following;
		if (this.state.apply.phase !== 'confirming' || !f?.token || !f.own) return;
		await this.#settle('rollback', f, 0);
	}

	/**
	 * Keeps another session's apply that's waiting (keep: 'offered'): the
	 * user says this page works with it, e.g. opened at the router's new
	 * address. A confirm like this session's own, after the holdoff.
	 * token: the apply the user was shown (the offer's token); another one
	 * waiting now isn't kept
	 */
	async keep(token: string): Promise<void> {
		const f = this.#following;
		const a = this.state.apply;
		if (a.phase !== 'confirming' || a.keep !== 'offered' || !f?.token || f.own || f.token !== token) return;
		await this.#settle('confirm', f, Math.max(0, (f.holdoff ?? 0) - this.#clock.now()));
	}

	/**
	 * Another session now (signed in again): whatever this one was
	 * following (an apply it confirms, watches or reloads after) stops and
	 * claims nothing; sync() picks up what waits on the router for the new
	 * one (rpcd hands a login the applying session back, which it confirms).
	 */
	reset(): void {
		this.#gen++;
		this.#following = undefined;
		if (this.state.apply.phase !== 'idle') this.#set({ apply: { phase: 'idle' } });
	}

	/** back to idle after the result of an apply was shown */
	dismiss(): void {
		if (finished(this.state.apply)) this.#final({ phase: 'idle' });
	}

	// an apply rpcd waits for, from pending: confirm it if it's this
	// session's (and its ACL allows a confirm), show it otherwise, and offer
	// to keep another session's if this one may confirm it. snapshot: what
	// it applied, if this client applied it (before: its health then)
	async #follow(p: Pending, snapshot?: UciChanges, before?: string[]): Promise<void> {
		// a clock step on the router can make remaining negative
		const deadline = this.#clock.now() + Math.max(0, p.remaining ?? this.timeout) * 1000;
		if (p.foreign || !p.own || !p.token) {
			const gen = ++this.#gen;
			// this session's own apply without a token: no confirm access
			const token = !p.foreign && !p.own ? p.token : undefined;
			this.#following = { token, deadline, own: false, holdoff: this.#clock.now() + capWait(p.holdoff ?? 0) };
			this.#set({ apply: { phase: 'confirming', deadline, own: false, unreachable: false, ...(token ? { keep: 'offered', token } : {}) } });
			await this.#watch(gen, deadline);
			return;
		}
		if (before) this.#remember(p.token, before);
		// Applied by another client of the session that checks it: the
		// user's to keep, unchecked here. Applied here before a reload: what
		// passed before is sampled again, confirmed by itself only on a
		// clean sample (#confirmOwn). Marked as applied here but what passed
		// before isn't there (storage failed, or holds another apply's): the
		// user's to keep, unchecked.
		const recalled = before ? undefined : this.#recall(p.token);
		const marked = !before && !!this.#health && this.#mine(p.token);
		const mine = !!recalled && marked;
		const f: Following = { token: p.token, deadline, own: true, snapshot, before: before ?? (mine ? recalled : undefined), checks: !!before || mine, ...(mine ? { reloaded: true } : {}) };
		if (!before && !this.#byUser && (recalled ? !mine : marked))
			return this.#ask({ ...f, holdoff: this.#clock.now() + capWait(p.holdoff ?? 0) });
		await this.#confirmOwn(f, p.holdoff ?? 0);
	}

	// This session's apply, to confirm: by this client once the router still
	// answers after the holdoff (seconds), or by the user (confirmBy 'user');
	// with health checks that passed before applying, by this client only
	// if nothing stopped working since, by the user otherwise
	async #confirmOwn(f: Following, holdoff: number): Promise<void> {
		const at = this.#clock.now() + capWait(holdoff);
		if (this.#byUser) return this.#ask({ ...f, holdoff: at });
		if (!f.before) return this.#settle('confirm', f, capWait(holdoff));
		const gen = ++this.#gen;
		const live = () => gen === this.#gen;
		const g = { ...f, holdoff: at };
		this.#following = g;
		this.#set({ apply: { phase: 'confirming', deadline: f.deadline, own: true, unreachable: false, health: { checking: true } } });
		const h = await this.#checkHealth(g, live);
		if (!live()) return;
		if (h?.stopped.length) return this.#ask(g, h, true);
		// picked up again after a reload: what it saw before may have been
		// bad, and this window may be too short to tell; only a sample with
		// everything passing confirms it
		if (g.reloaded && !h?.clean) return this.#ask(g, h ? { stopped: h.stopped, working: h.working } : undefined, true);
		// a clean sample: ended meanwhile (undone elsewhere), no confirm
		if (h?.clean) {
			const p = await this.#noLongerWaits(g);
			if (!live()) return;
			if (p) return this.#endedWithout(g, p, live, false);
		}
		await this.#settle('confirm', f, Math.max(0, at - this.#clock.now()));
	}

	// This session's apply ended without this client (p: what pending
	// said then): how, if the plugin recorded it, else whether what this
	// client applied is staged again. asked: the user was asked to keep it
	async #endedWithout(f: Following, p: Pending, live: () => boolean, asked: boolean): Promise<void> {
		this.#set({ apply: { phase: 'checking' } });
		if (!(await this.#reload(live))) return;
		const ours = !p.pending && p.last?.own ? p.last.result : undefined;
		const wasAsked = asked ? { asked: true as const } : {};
		if (ours === 'timed-out') return this.#final({ phase: 'rolled-back', reason: 'timeout', ...wasAsked });
		if (ours && ours !== 'not-applied' && ours !== 'ended') return this.#final(this.#ended(ours, 'confirm'));
		return this.#final(f.snapshot && restaged(f.snapshot, this.state.changes)
			? { phase: 'rolled-back', reason: 'timeout', ...wasAsked } : { phase: 'applied' });
	}

	// Before confirming by itself on what a sample found: does the apply
	// still wait? Asked once, with a short limit, and only with room for
	// it before the confirm's own margin. Pending: it doesn't (ended, or
	// another one waits); undefined: it does, or no answer in time (the
	// confirm tells), or no room to ask.
	async #noLongerWaits(f: Following): Promise<Pending | undefined> {
		if (this.#clock.now() + HEALTH_PENDING_MS > f.deadline - HEALTH_LATE_MS) return undefined;
		const p = await this.#quickUci.pending().catch(() => undefined);
		return p && !(p.pending && p.own && p.token === f.token) ? p : undefined;
	}

	// what passed before an apply, kept for the session's other clients
	// (nothing if keeping it fails)
	#remember(token: string, before: string[]) {
		try {
			this.#healthMemory?.set(token, before);
		} catch {
			// kept here only
		}
	}

	#forget(token: string) {
		try {
			this.#healthMemory?.delete(token);
		} catch {
			// gone with the session's storage
		}
	}

	#mine(token: string): boolean {
		try {
			return this.#healthMemory?.mine?.(token) === true;
		} catch {
			return false;
		}
	}

	#recall(token: string): string[] | undefined {
		if (!this.#health) return undefined;
		try {
			const before = this.#healthMemory?.get(token);
			return Array.isArray(before) && before.length && before.every(id => typeof id === 'string') ? before : undefined;
		} catch {
			return undefined;
		}
	}

	// a sample from the probe, within its time limit; none past it (no
	// answer), nothing if it throws
	async #sample(ask: HealthAsk): Promise<HealthSample | undefined> {
		let timer: ReturnType<typeof setTimeout> | undefined;
		const limit = new Promise<undefined>(r => timer = setTimeout(() => r(undefined), this.#healthSampleMs));
		try {
			return await Promise.race([this.#health!(ask).catch(() => ({ checks: {} })), limit]);
		} finally {
			clearTimeout(timer);
		}
	}

	// the health checks that pass now, before applying what's staged
	// (none: undefined)
	async #healthBefore(changes: UciChanges): Promise<string[] | undefined> {
		if (!this.#health) return undefined;
		const checks = (await this.#sample({ changes }))?.checks ?? {};
		const passed = Object.keys(checks).filter(id => checks[id] === true);
		return passed.length ? passed : undefined;
	}

	// The router's health against before, once the holdoff is over: a
	// sample a gap apart until one has every check passing, or the window
	// ends. undefined: nothing to say (stopped, the router didn't answer a
	// sample, or no time for one before the window ends).
	async #checkHealth(f: Following, live: () => boolean): Promise<{ stopped: string[]; working: string[]; clean?: true } | undefined> {
		const before = f.before ?? [];
		const wait = (f.holdoff ?? 0) + HOLDOFF_MARGIN_MS - this.#clock.now();
		if (wait > 0) await this.#clock.sleep(wait);
		const end = Math.min(f.deadline - HEALTH_DECIDE_MS, (f.holdoff ?? this.#clock.now()) + this.#healthWindowMs);
		const passed = new Set<string>(), failed = new Map<string, number>();
		let any = false;
		for (let i = 0; ; i++) {
			if (i) await this.#clock.sleep(this.#healthGapMs);
			if (!live()) return undefined;
			if (this.#clock.now() + this.#healthSampleMs > end) break;
			const s = await this.#sample({ before });
			if (!live() || s?.unreachable) return undefined;
			if (!s) continue;
			any = true;
			for (const id of before) {
				if (s.checks[id] === true) passed.add(id);
				else if (s.checks[id] === false) failed.set(id, (failed.get(id) ?? 0) + 1);
			}
			if (before.every(id => s.checks[id] === true)) return { stopped: [], working: before, clean: true };
		}
		if (!any) return undefined;
		return { stopped: before.filter(id => (failed.get(id) ?? 0) >= HEALTH_FAILS && !passed.has(id)), working: before.filter(id => passed.has(id)) };
	}

	// Asking about what stopped working: samples on until 10 s and a
	// sample's time before the rollback, telling (update) what's back;
	// true once a sample has every check that passed before passing
	async #recheck(f: Following, live: () => boolean, h: { stopped: string[]; working: string[] }, update: (h: ApplyHealth) => void): Promise<boolean> {
		const before = f.before ?? [];
		let { stopped, working } = h;
		while (live()) {
			await this.#clock.sleep(this.#healthGapMs);
			if (!live() || this.#clock.now() + this.#healthSampleMs > f.deadline - HEALTH_LATE_MS) return false;
			const s = await this.#sample({ before });
			if (!live()) return false;
			// (no answer: the asking says so)
			if (!s || s.unreachable) continue;
			if (before.every(id => s.checks[id] === true)) {
				update({ stopped: [], working: before });
				return true;
			}
			const back = stopped.filter(id => s.checks[id] === true);
			if (!back.length) continue;
			stopped = stopped.filter(id => !back.includes(id));
			working = before.filter(id => working.includes(id) || back.includes(id));
			update({ stopped, working });
		}
		return false;
	}

	// This session's apply, waiting for the user's confirm(): asks the
	// router whether it still waits (every two retry intervals; past the
	// deadline without an answer, backing off), to show whether it answers
	// and to see the apply end without the user (rpcd's timer, an undo
	// elsewhere). health: what stopped working, which the user is asked
	// about; checked: the checks were done (or aren't to be done) before
	// asking: none are started, what stopped (or, reloaded, what wasn't
	// seen passing) is sampled on; not checked, with checks that passed
	// before, they're checked meanwhile (the terminal's question)
	async #ask(f: Following, health?: ApplyHealth, checked = !!health): Promise<void> {
		const gen = ++this.#gen;
		const live = () => gen === this.#gen;
		this.#following = f;
		let h = health ?? (f.before && !checked ? { checking: true } : undefined);
		let missed = false; // the last request got no answer
		const asking = (unreachable: boolean): ApplyState => {
			missed = unreachable;
			return { phase: 'confirming', deadline: f.deadline, own: true, unreachable, asking: true, ...(h ? { health: h } : {}) };
		};
		this.#set({ apply: asking(false) });
		// (this apply still the one asked about)
		const still = () => live() && this.#following === f && this.state.apply.phase === 'confirming';
		const show = (r: ApplyHealth | undefined) => {
			if (!still()) return;
			h = r && 'stopped' in r ? { stopped: r.stopped, working: r.working } : r;
			this.#set({ apply: asking(missed) });
		};
		// what stopped (or, picked up after a reload, what isn't known to
		// pass), sampled on while this apply is still the one asked about:
		// everything back, the line says so, and this client confirms if
		// it was it that held the confirm (not the terminal's question)
		const recheck = (r: ApplyHealth | undefined) => {
			const h = r && 'stopped' in r ? r : undefined;
			if (!h?.stopped.length && !f.reloaded) return;
			void this.#recheck(f, still, h ?? { stopped: [], working: [] }, show).then(async back => {
				if (!back || !still() || this.#byUser) return;
				// still waiting? (an end not seen yet: the asking sees it,
				// nothing's confirmed; no answer: the confirm tells)
				const ended = await this.#noLongerWaits(f);
				if (!still() || ended) return;
				void this.#settle('confirm', f, Math.max(0, (f.holdoff ?? 0) - this.#clock.now()));
			});
		};
		if (checked) recheck(health);
		else if (f.before) void this.#checkHealth(f, live).then(r => {
			show(r);
			if (live()) recheck(r);
		});
		let misses = 0; // tries without an answer past the deadline
		let wait = this.#retryMs * 2;
		while (live()) {
			await this.#clock.sleep(wait);
			if (!live()) return;
			try {
				const p = await this.#fastUci.pending();
				if (!live()) return;
				if (p.pending && p.own && p.token === f.token) {
					this.#set({ apply: asking(false) });
					misses = 0;
					wait = this.#retryMs * 2;
					continue;
				}
				// (asked: by this client, only for what stopped working)
				return this.#endedWithout(f, p, live, !this.#byUser);
			} catch (e) {
				if (!live()) return;
				if (isSessionGone(e)) return this.#sessionEnded();
				if (this.#givenUp(e, f.deadline)) return;
				const late = this.#clock.now() >= f.deadline;
				this.#set({ apply: late ? { phase: 'waiting' } : asking(unreachable(e)) });
				wait = late ? backoffDelay(misses++, { baseMs: this.#retryMs, maxMs: LATE_MAX_MS }) : this.#retryMs * 2;
			}
		}
	}

	// another session's apply: ask until it has ended, then show what's
	// staged here (that session's changes are its own)
	async #watch(gen: number, deadline: number): Promise<void> {
		const live = () => gen === this.#gen;
		while (live()) {
			await this.#clock.sleep(this.#retryMs * 2);
			if (!live()) return;
			try {
				const p = await this.#fastUci.pending();
				if (!live()) return;
				if (!p.pending) {
					this.#final({ phase: 'idle' });
					await this.refresh();
					return;
				}
				// another apply took its place (or the session's access
				// changed): follow that one
				if (p.token !== this.#following?.token) return this.#follow(p);
			} catch (e) {
				if (!live()) return;
				if (isSessionGone(e)) return this.#sessionEnded();
				if (this.#givenUp(e, deadline, false)) return;
			}
		}
	}

	// The apply's own reply never came: ask the router what happened.
	// before: the health checks that passed before applying
	async #lost(sent: number, snapshot: UciChanges, before?: string[]): Promise<void> {
		const gen = ++this.#gen;
		const live = () => gen === this.#gen;
		const deadline = sent + this.timeout * 1000;
		this.#set({ apply: { phase: 'confirming', deadline, own: true, unreachable: true } });
		let misses = 0; // tries without an answer past the deadline
		while (live()) {
			try {
				const p = await this.#fastUci.pending();
				if (!live()) return;
				if (p.pending && p.own) return this.#follow(p, snapshot, before);
				this.#set({ apply: { phase: 'checking' } });
				if (!(await this.#reload(live))) return;
				// an apply of ours that ended since it was sent
				const ours = p.last?.own && p.last.age * 1000 <= this.#clock.now() - sent + 2000 ? p.last.result : undefined;
				if (ours === 'not-applied' && !restaged(snapshot, this.state.changes)) return this.#final({ phase: 'applied' });
				if (ours) return this.#final(this.#ended(ours, 'confirm'));
				return this.#final(restaged(snapshot, this.state.changes)
					? this.#failed(p.pending ? 'busy' : 'not-taken')
					: { phase: 'applied' });
			} catch (e) {
				if (!live()) return;
				if (isSessionGone(e)) return this.#sessionEnded();
				if (this.#givenUp(e, deadline)) return;
				const late = this.#clock.now() >= deadline;
				this.#set({ apply: late ? { phase: 'waiting' } : { phase: 'confirming', deadline, own: true, unreachable: true } });
				if (this.#clock.now() >= deadline + LOST_GRACE_MS) {
					await this.#clock.sleep(backoffDelay(misses++, { baseMs: this.#retryMs, maxMs: LATE_MAX_MS }));
					continue;
				}
			}
			await this.#clock.sleep(this.#retryMs);
		}
	}

	// own: this session's apply (the changes are staged here again)
	#ended(how: ApplyEnd, action: 'confirm' | 'rollback', own = true): ApplyState {
		const other = own ? {} : { other: true as const };
		switch (how) {
			case 'confirmed': return { phase: 'applied' };
			case 'rolled-back': return { phase: 'rolled-back', reason: 'requested', ...other };
			case 'timed-out': return { phase: 'rolled-back', reason: 'timeout', ...other };
			case 'not-applied': return this.#failed(own ? 'not-taken' : 'not-taken-other');
			default: return action === 'rollback'
				? { phase: 'rolled-back', reason: 'requested' }
				: this.#failed('ended-elsewhere');
		}
	}

	// Calls confirm (or rollback) until the plugin says how it ended; within
	// the holdoff it says how long to wait. f.own false: keeping another
	// session's apply
	async #settle(action: 'confirm' | 'rollback', f: Following, holdoffMs: number): Promise<void> {
		const gen = ++this.#gen;
		const live = () => gen === this.#gen;
		this.#following = f;
		const confirming = (unreachable: boolean): ApplyState =>
			({ phase: 'confirming', deadline: f.deadline, own: f.own, unreachable, ...(f.own ? {} : { keep: 'keeping' }) });
		this.#set({ apply: confirming(false) });
		if (holdoffMs > 0) await this.#clock.sleep(holdoffMs + (action === 'confirm' ? HOLDOFF_MARGIN_MS : 0));

		let misses = 0; // tries without an answer past the deadline
		while (live()) {
			let wait = this.#retryMs;
			try {
				const r = await this.#fastUci[action](f.token!);
				if (!live()) return;
				switch (r.status) {
					case 'wait':
						wait = capWait(r.wait);
						break;
					case 'confirmed':
						this.#final({ phase: 'applied' });
						await this.#reload(live, this.state.apply);
						return;
					case 'ended':
						if (r.how === 'not-applied') {
							// the plugin's best guess: what this client applied tells
							this.#set({ apply: { phase: 'checking' } });
							if (!(await this.#reload(live))) return;
							return this.#final(f.snapshot && !restaged(f.snapshot, this.state.changes) ? { phase: 'applied' } : this.#ended(r.how, action, f.own));
						}
						this.#final(this.#ended(r.how, action, f.own));
						await this.#reload(live, this.state.apply);
						return;
					default: {
						// keeping another session's apply, and another one waits
						// now: the one asked about has ended unrecorded (rpcd's
						// timer, most likely); show the new one
						if (r.status === 'other' && !f.own) {
							this.#final({ phase: 'idle' });
							for (;;) {
								try {
									const p = await this.#fastUci.pending();
									if (!live()) return;
									if (p.pending) return this.#follow(p);
									return void await this.refresh();
								} catch (e) {
									if (!live()) return;
									if (isSessionGone(e)) return this.#expired();
								}
								await this.#clock.sleep(this.#retryMs);
								if (!live()) return;
							}
						}
						// 'none': LuCI confirmed it (that leaves no record) or rpcd
						// restarted (the changes stay); 'other': ours ended, another
						// waits. What this client applied tells, if it applied it.
						this.#set({ apply: { phase: 'checking' } });
						if (!(await this.#reload(live))) return;
						// 'other' with them staged: rpcd carried ours out (there is
						// a token), so its timer rolled it back before the plugin
						// saw it end, and another apply took the slot since
						const back = f.snapshot && restaged(f.snapshot, this.state.changes);
						return this.#final(!back ? { phase: 'applied' }
							: r.status === 'other' && action === 'confirm' ? this.#failed('timed-out-other')
							: { phase: 'rolled-back', reason: action === 'rollback' ? 'requested' : 'timeout', ...(f.own ? {} : { other: true as const }) });
					}
				}
			} catch (e) {
				if (!live()) return;
				if (isSessionGone(e)) return this.#sessionEnded();
				if (this.#givenUp(e, f.deadline, f.own)) return;
				// no answer, or a passing status: not the plugin's word on it
				const late = this.#clock.now() >= f.deadline;
				this.#set({
					apply: late ? { phase: 'waiting' } : confirming(unreachable(e)),
					error: unreachable(e) ? undefined : this.#text(e),
				});
				if (late) wait = backoffDelay(misses++, { baseMs: this.#retryMs, maxMs: LATE_MAX_MS });
			}
			await this.#clock.sleep(wait);
		}
	}

	// An error that doesn't pass, GIVE_UP_MS past the deadline (a timeout,
	// TIMEOUT_GIVE_UP_MS): the apply ends as failed (else it would hold off
	// edits for good); true if so
	#givenUp(e: unknown, deadline: number, own = true): boolean {
		if (!givesUp(e, this.#clock.now(), deadline)) return false;
		this.#final(this.#failed(own ? 'unknown-end' : 'unknown-end-other', this.#text(e)));
		void this.refresh();
		return true;
	}

	// ended: an apply has just ended so (the reload after it), and what's
	// staged here is still what it applied
	#sessionEnded(ended?: ApplyState) {
		const applying = inFlight(this.state.apply);
		if (applying)
			this.#final(this.#failed('session-ended'));
		this.#expired(applying, ended);
	}

	// reloads the staged changes until that gets through; false if it was
	// stopped, the session is gone, or an error didn't pass (givesUp).
	// ended: right after an apply ended so (nothing waits on it to tell
	// how: a passing status is retried until it gets through)
	async #reload(live: () => boolean, ended?: ApplyState): Promise<boolean> {
		const since = this.#clock.now();
		for (let tries = 0; live(); tries++) {
			const n = ++this.#asked;
			try {
				const changes = await this.#fastUci.changes();
				if (!live()) return false;
				this.#show(n, changes);
				return true;
			} catch (e) {
				if (!live()) return false;
				if (isSessionGone(e)) {
					this.#sessionEnded(ended);
					return false;
				}
				if (!unreachable(e)) this.#set({ error: this.#text(e) });
				// checking: what's staged was to tell how it ended
				if ((!ended || !passing(e)) && givesUp(e, this.#clock.now(), since)) {
					if (inFlight(this.state.apply))
						this.#final(this.#failed('unloaded', this.#text(e)));
					return false;
				}
			}
			await this.#clock.sleep(backoffDelay(tries, { baseMs: this.#retryMs, maxMs: LATE_MAX_MS }));
		}
		return false;
	}
}
