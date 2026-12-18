// The behaviour behind the UIs' hooks, without a framework: each is a
// Store (the client's store.ts) the UI renders, started when it's shown
// and stopped when it's gone (hooks.ts does that for Preact and React
// alike). Timers are the global ones (tests mock them); clocks can be
// passed in. What only some pages use is in a module of its own, so it
// loads with them: access-controller.ts (the session's access, for a
// page's own calls) and restart-watch.ts (waiting for a restart).

import type { Changes } from './changes.ts';
import { backoffDelay, type BackoffOptions, isSessionGone, type Loader, Poller, type Readable, type Session, Store, type Ubus, type Uci } from './client.ts';
import { ConfirmGuard, mergeRisk, type Point, type Risk, type StagedSnapshots } from './snapshot.ts';
import { APPLIED_SHOWN_MS } from './views/changes.ts';
import { errorText } from './errors.ts';
import { cached, type CacheSlot, keep } from './page-cache.ts';

// Whether the page is on screen, and when that changes. The web passes the
// document's visibility; the terminal's views are on screen while shown.
export interface Visibility {
	visible(): boolean;
	subscribe(fn: () => void): () => void;
}

export const alwaysVisible: Visibility = { visible: () => true, subscribe: () => () => {} };

// How long to wait before asking a router that didn't answer again: 3 s,
// doubling each time it doesn't, at most 15 s. The probe of an unreachable
// router, a restart watch and the TUI's access checks all wait so.
export const ROUTER_BACKOFF: BackoffOptions = { baseMs: 3000, maxMs: 15_000 };

// something that says whether the router answers (Reachability)
export type ReachableSource = Readable<{ reachable: boolean }>;

// --- polling

export interface PollState<T> {
	data?: T;
	prev?: T;       // the load before data, for rates (never a cached copy)
	error?: string; // the last load failed; data is the one before
	stale?: boolean; // data is this session's copy from an earlier visit (page-cache.ts), until this poll's first answer
}

export interface PollOptions {
	expired: () => void;
	visibility?: Visibility;      // polls only while visible (always, if not given)
	reachable?: ReachableSource;  // and only while the router answers (always, if not given)
	cache?: CacheSlot;            // starts from the data kept there, and keeps each load's (page-cache.ts)
}

// Runs a page's loader now and then every intervalMs (core's Poller: one
// load at a time) while the page is visible and the router answers: hidden,
// it makes no requests and loads at once when shown again; while the router
// doesn't answer, someone else probes for it (Reachability) and the poll
// starts again (at once) once it answers. data replaces an error. With a
// cache slot it starts from the data kept there (stale, and no prev from
// it: a rate needs two of this poll's own) and keeps each load's.
export class PollController<T> extends Store<PollState<T>> {
	#poller: Poller<T>;
	#opts: PollOptions;
	#off: (() => void)[] = [];

	constructor(loader: Loader<T>, intervalMs: number, opts: PollOptions) {
		const slot = opts.cache, kept = cached<T>(slot);
		super(kept === undefined ? {} : { data: kept, stale: true });
		this.#opts = opts;
		const keeping: Loader<T> = slot ? {
			load: onPartial => {
				const at = slot.session.sid;
				return loader.load(onPartial).then(data => (keep(slot, at, data), data));
			},
		} : loader;
		this.#poller = new Poller(keeping, intervalMs, {
			data: data => this.setState(this.state.stale ? { data } : { data, prev: this.state.data }),
			error: e => this.patch({ error: errorText(e) }),
			expired: () => this.#opts.expired(),
		});
	}

	start(): void {
		if (this.#off.length) return;
		const { visibility, reachable } = this.#opts;
		const run = () => this.#run();
		this.#off = [visibility?.subscribe(run) ?? (() => {}), reachable?.subscribe(run) ?? (() => {})];
		run();
	}

	stop(): void {
		this.#off.forEach(f => f());
		this.#off = [];
		this.#poller.stop();
	}

	// load now instead of at the next interval (while polling)
	refresh(): void {
		this.#poller.refresh();
	}

	// hidden: stop, dropping a load under way; the router gone: pause, so
	// the load that found it gone (it tells Reachability before it fails)
	// still sets the error
	#run() {
		const { visibility = alwaysVisible, reachable } = this.#opts;
		if (!visibility.visible()) this.#poller.stop();
		else if (!(reachable?.getState().reachable ?? true)) this.#poller.pause();
		else this.#poller.start();
	}
}

// --- loading something with an error to show and a way to try again

export interface LoadState<T> {
	data?: T;       // as last loaded (stays while a reload fails)
	error?: string; // what failed, as describe() says it
	stale?: boolean; // data is this session's copy from an earlier visit (page-cache.ts), until a load answers
}

export interface LoadOptions {
	describe: (e: unknown) => string;
	expired: () => void;
}

// load() on reload(); a session that's gone means signing in again. The
// UI may hand in a newer load (and options) at any time: the next reload
// uses them. Only the latest load counts, and none once stopped (the page
// is gone: not even its session ending). With a cache slot it starts from
// the data kept there (stale) and keeps each load's, and setData's.
export class LoadController<T> extends Store<LoadState<T>> {
	load: () => Promise<T>;
	opts: LoadOptions;
	#slot?: CacheSlot;
	#gen = 0;
	#stopped = false;
	#inflight = 0;
	#again = false;

	constructor(load: () => Promise<T>, opts: LoadOptions, cache?: CacheSlot) {
		const kept = cached<T>(cache);
		super(kept === undefined ? {} : { data: kept, stale: true });
		this.load = load;
		this.opts = opts;
		this.#slot = cache;
	}

	reload = (): Promise<void> => {
		const gen = ++this.#gen;
		const current = () => gen === this.#gen && !this.#stopped;
		const at = this.#slot?.session.sid ?? '';
		this.#inflight++;
		return this.load().then(data => {
			keep(this.#slot, at, data);
			if (current()) this.setState({ data });
		}, e => {
			if (!current()) return;
			if (isSessionGone(e)) this.opts.expired();
			else this.patch({ error: this.opts.describe(e) });
		}).finally(() => {
			this.#inflight--;
			// asked for again meanwhile, and this one brought nothing: once more
			if (!this.#again || this.#inflight) return;
			this.#again = false;
			if ((this.getState().data === undefined || this.getState().stale) && !this.#stopped) void this.reload();
		});
	};

	// A load asked for again (the router back, signed in again): now, or,
	// while one runs, once more when that one ends without data (it may
	// have been cut short by what's just over)
	again = (): void => {
		if (this.#inflight) this.#again = true;
		else void this.reload();
	};

	// a load under way (one asked for again would start another)
	get loading(): boolean {
		return this.#inflight > 0;
	}

	// what the UI got some other way (e.g. a save's answer)
	setData = (data: T | undefined): void => {
		if (this.#slot) keep(this.#slot, this.#slot.session.sid, data);
		const { stale: _, ...rest } = this.state;
		this.setState({ ...rest, data });
	};

	start(): void {
		this.#stopped = false;
	}

	stop(): void {
		this.#stopped = true;
		this.#gen++;
	}
}

// --- asking whether the router answers


// subscribes to the browser coming back online
export type OnlineEvents = (fn: () => void) => () => void;

// Asks the router whether it answers while started: one request at a time,
// each after the last ended. The first waits baseMs; each that gets no
// answer doubles the wait up to maxMs, one that's answered goes back to
// baseMs. The browser coming back online, or now(), asks at once (when no
// request is out). probe: true if the router answered (a rejection is no
// answer).
export class Probe extends Store<{ probing: boolean }> {
	probe: () => Promise<boolean>;
	#opts: BackoffOptions;
	#online?: OnlineEvents;
	#live = false;
	#gen = 0;
	#tries = 0;
	#timer?: ReturnType<typeof setTimeout>;
	#off?: () => void;

	constructor(probe: () => Promise<boolean>, opts: BackoffOptions = ROUTER_BACKOFF, online?: OnlineEvents) {
		super({ probing: false });
		this.probe = probe;
		this.#opts = opts;
		this.#online = online;
	}

	start(): void {
		if (this.#live) return;
		this.#live = true;
		this.#gen++;
		this.#tries = 0;
		this.#timer = setTimeout(() => this.#run(), backoffDelay(0, this.#opts));
		this.#off = this.#online?.(() => this.now());
	}

	stop(): void {
		if (!this.#live) return;
		this.#live = false;
		this.#gen++;
		clearTimeout(this.#timer);
		this.#timer = undefined;
		this.#off?.();
		if (this.state.probing) this.setState({ probing: false });
	}

	// at once, unless a request is out
	now = (): void => {
		if (!this.#live || !this.#timer) return;
		clearTimeout(this.#timer);
		this.#tries = 0;
		this.#run();
	};

	#run() {
		this.#timer = undefined;
		const gen = this.#gen;
		this.setState({ probing: true });
		this.probe().catch(() => false).then(answered => {
			if (gen !== this.#gen) return;
			this.setState({ probing: false });
			this.#tries = answered ? 0 : this.#tries + 1;
			this.#timer = setTimeout(() => this.#run(), backoffDelay(this.#tries, this.#opts));
		});
	}
}

export interface ReachState {
	reachable: boolean;
	probing: boolean; // a probe is out
}

// Whether the router answers, from every call the client makes (watch:
// Ubus.watch), and probing it while it doesn't (Probe: 3 s, then longer
// while it doesn't answer, up to 15 s). Polls stop meanwhile
// (PollController's reachable).
export class Reachability extends Store<ReachState> {
	#watch: (fn: (reachable: boolean) => void) => () => void;
	#probe: Probe;
	#off: (() => void)[] = [];

	constructor(watch: (fn: (reachable: boolean) => void) => () => void, probe: () => Promise<boolean>,
		opts: { backoff?: BackoffOptions; online?: OnlineEvents } = {}) {
		super({ reachable: true, probing: false });
		this.#watch = watch;
		this.#probe = new Probe(probe, opts.backoff, opts.online);
	}

	start(): void {
		if (this.#off.length) return;
		this.#off = [
			this.#probe.subscribe(({ probing }) => this.patch({ probing })),
			this.#watch(r => this.#set(r)),
		];
	}

	stop(): void {
		this.#off.forEach(f => f());
		this.#off = [];
		this.#probe.stop();
	}

	// "Try now"
	probeNow = (): void => this.#probe.now();

	#set(reachable: boolean) {
		if (reachable === this.state.reachable) return;
		this.patch({ reachable });
		if (reachable) this.#probe.stop();
		else this.#probe.start();
	}
}

// --- a countdown

// seconds left until deadline (epoch ms) at now; 0 without a deadline
export const secondsLeft = (deadline: number | undefined, now: number): number =>
	deadline ? Math.max(0, Math.ceil((deadline - now) / 1000)) : 0;

// The clock for a countdown: now, ticking every second while there's a
// deadline (track). What's left is secondsLeft(deadline, now), so a new
// deadline shows at once, from the last tick.
export class Countdown extends Store<{ now: number }> {
	#clock: () => number;
	#deadline?: number;
	#timer?: ReturnType<typeof setInterval>;

	constructor(clock: () => number = Date.now) {
		super({ now: clock() });
		this.#clock = clock;
	}

	track(deadline: number | undefined): void {
		if (deadline === this.#deadline) return;
		this.#deadline = deadline;
		clearInterval(this.#timer);
		if (!deadline) return;
		this.#tick();
		this.#timer = setInterval(() => this.#tick(), 1000);
	}

	start(): void {}

	stop(): void {
		clearInterval(this.#timer);
		this.#deadline = undefined;
	}

	#tick() {
		this.setState({ now: this.#clock() });
	}
}

// --- asking before an action

export interface ConfirmState<K> {
	asking?: K;    // what's being asked about (one thing at a time)
	hint: boolean; // a click that didn't count: "click again to confirm"
}

// An inline confirmation whose button takes a deliberate click
// (ConfirmGuard: not too soon after it showed, not the second click of a
// double click, not at the spot of the click that showed it). The hint goes
// with the question (or another question), or after hintMs if given.
export class Confirm<K = string> extends Store<ConfirmState<K>> {
	#guard: ConfirmGuard;
	#hintMs?: number;
	#hintTimer?: ReturnType<typeof setTimeout>;

	constructor(opts: { hintMs?: number; guard?: ConfirmGuard } = {}) {
		super({ hint: false });
		this.#guard = opts.guard ?? new ConfirmGuard();
		this.#hintMs = opts.hintMs;
	}

	// the button that shows the question (again: hides it); at: where its
	// click was (none from the keyboard)
	ask(key: K, now = performance.now(), at?: Point): void {
		if (this.state.asking === key) return this.cancel();
		this.show(key, now, at);
	}

	// shows it, or shows it again from this click (no hiding)
	show(key: K, now = performance.now(), at?: Point): void {
		this.#guard.reveal(now, at);
		this.#asking(key);
	}

	cancel = (): void => this.#asking(undefined);

	// the confirming click (detail: its click count): true if it counts,
	// and the question closes
	accept(now = performance.now(), detail = 1, at?: Point): boolean {
		if (!this.#guard.accept(now, detail, at)) {
			this.#hint(true);
			return false;
		}
		this.#asking(undefined);
		return true;
	}

	stop(): void {
		clearTimeout(this.#hintTimer);
	}

	start(): void {}

	#asking(asking: K | undefined) {
		if (asking === this.state.asking) return;
		if (asking === undefined) this.#guard.hide();
		clearTimeout(this.#hintTimer);
		this.setState({ asking, hint: false });
	}

	#hint(on: boolean) {
		if (on === this.state.hint) return;
		clearTimeout(this.#hintTimer);
		this.patch({ hint: on });
		if (on && this.#hintMs !== undefined) this.#hintTimer = setTimeout(() => this.#hint(false), this.#hintMs);
	}
}

// --- an apply's good result

// An apply that went well needs no click: its result goes by itself
// (changes.dismiss()) after ms, unless it went another way meanwhile.
export class DismissApplied {
	#changes: Changes;
	#ms: number;
	#phase?: string;
	#timer?: ReturnType<typeof setTimeout>;
	#off?: () => void;

	constructor(changes: Changes, ms = APPLIED_SHOWN_MS) {
		this.#changes = changes;
		this.#ms = ms;
	}

	start(): void {
		if (this.#off) return;
		this.#off = this.#changes.subscribe(s => this.#seen(s.apply.phase));
		this.#seen(this.#changes.state.apply.phase);
	}

	stop(): void {
		this.#off?.();
		this.#off = undefined;
		this.#phase = undefined;
		clearTimeout(this.#timer);
	}

	#seen(phase: string) {
		if (phase === this.#phase) return;
		this.#phase = phase;
		clearTimeout(this.#timer);
		if (phase === 'applied') this.#timer = setTimeout(() => this.#changes.dismiss(), this.#ms);
	}
}

// --- whether staged changes still mean what they meant

// Whether staged changes may apply to other entries now (changed), or that
// couldn't be checked (unchecked): what the settings pages' loads found
// (report) and the check before applying (check: true if it found
// nothing). A clean check clears "couldn't check"; only applying or
// reverting clears "changed": once nothing is staged (while started), the
// warning and the snapshots go.
export class StagedRisk extends Store<{ risk?: Risk }> {
	#changes: Changes;
	#snapshots: StagedSnapshots;
	#had = false; // something was staged
	#off?: () => void;

	constructor(changes: Changes, snapshots: StagedSnapshots) {
		super({});
		this.#changes = changes;
		this.#snapshots = snapshots;
	}

	report = (found: Risk | undefined): void => {
		const risk = mergeRisk(this.state.risk, found);
		if (risk !== this.state.risk) this.setState({ risk });
	};

	check = async (uci: Uci): Promise<boolean> => {
		const c = await this.#snapshots.check(uci);
		this.#snapshots.touch();
		const found = c.changed.length ? 'changed' : c.unchecked.length ? 'unchecked' : undefined;
		this.report(found);
		return !found;
	};

	start(): void {
		if (this.#off) return;
		this.#off = this.#changes.subscribe(s => this.#seen(s.count));
		this.#seen(this.#changes.state.count);
	}

	stop(): void {
		this.#off?.();
		this.#off = undefined;
	}

	#seen(count: number) {
		if (count) this.#had = true;
		else if (this.#had) {
			this.#had = false;
			if (this.state.risk) this.setState({});
			this.#snapshots.clear();
		}
	}
}

// --- signing in

// A sign-in under way (busy) and why the last one failed.
export class SignIn extends Store<{ busy: boolean; error?: string }> {
	#ubus: Ubus;
	#pending = false; // a submit under way

	constructor(ubus: Ubus) {
		super({ busy: false });
		this.#ubus = ubus;
	}

	// the session, or undefined if it failed (error says why) or one is
	// under way already (Enter twice: signed in once)
	async submit(user: string, password: string): Promise<Session | undefined> {
		if (this.#pending) return undefined;
		this.#pending = true;
		this.setState({ busy: true });
		try {
			return await this.#ubus.login(user, password);
		} catch (e) {
			this.setState({ busy: false, error: errorText(e) });
			return undefined;
		} finally {
			this.#pending = false;
		}
	}

	start(): void {}
	stop(): void {}
}
