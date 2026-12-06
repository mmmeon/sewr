// What this session's staged changes were made against: each config as it
// read (staged changes included) after the last Save that changed it, kept
// where every tab of the session sees it (the web UI: localStorage).
//
// Staged changes name anonymous sections by their place, so if another
// session commits while they wait (a section deleted or added before
// them), they may apply to other entries. Before applying, and when a
// settings page loads with changes staged, the configs are read again: any
// difference means something else changed them since. A config found
// changed stays risky until nothing is staged: a later Save to it checks
// first and doesn't take the changed state as the new snapshot. A check
// that can't read a config says so (unchecked), and changes nothing.
//
// What it can't see: a commit elsewhere before the first snapshot (one is
// taken when a page finds changes staged without one, e.g. after an apply
// was rolled back) or before a Save whose check couldn't read the config,
// and another session's committed add whose options are a subset of a
// staged add of ours under the same name (they merge). Only the plugin
// could check those, before it commits.

import { call, type Session, Store, type Uci, type UciSection } from './client.ts';

export interface SnapshotData {
	configs: Record<string, string>; // by config
	risky?: string[];                // configs found changed since their snapshot
	seen?: number;                   // ms: last used, so other tabs prune only long-unused ones
}

// where the snapshots are kept; set returns false if it couldn't keep them
export interface SnapshotStore {
	get(): SnapshotData | undefined;
	set(v: SnapshotData | undefined): boolean | void;
}

export const snapshotKey = (sid: string) => `sewr.staged.${sid}`;

// kept in memory: a client with no tabs to share them with (the terminal)
export function memoryStore(): SnapshotStore {
	let data: SnapshotData | undefined;
	return { get: () => data, set: v => void (data = v) };
}

// sessions are gone long before this (rpcd drops them after an hour without use)
const DEAD_MS = 86_400_000;
// how often a session's snapshot is touched while its page is open
export const SNAPSHOT_TOUCH_MS = 600_000;

// localStorage, as far as pruning uses it
export interface KeyStorage {
	keys(): string[];
	get(key: string): string | null;
	remove(key: string): void;
}

// Drops the snapshots of sessions unused for maxAgeMs (keep: this
// session's). A live session in another tab keeps its own: it's used.
export function pruneSnapshots(storage: KeyStorage, keep: string, now = Date.now(), maxAgeMs = DEAD_MS): void {
	for (const k of storage.keys()) {
		if (!k.startsWith('sewr.staged.') || k === keep) continue;
		let seen: number | undefined;
		try {
			seen = (JSON.parse(storage.get(k) ?? 'null') as SnapshotData | null)?.seen;
		} catch {
			seen = 0;
		}
		if (seen !== undefined && now - seen > maxAgeMs) storage.remove(k);
	}
}

// the stored login ends with its session, unless another tab has signed in since
export function endStoredSession<S extends Pick<Session, 'sid'>>(store: { get(): S | undefined; set(v: S | undefined): unknown }, sid: string): void {
	if (store.get()?.sid === sid) store.set(undefined);
}

// a config as `uci get` gives it: every section, its name, place and options
function snapshotOf(values: Record<string, UciSection> | undefined): string {
	return JSON.stringify(Object.values(values ?? {})
		.sort((a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0))
		.map(s => Object.entries(s).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

export interface SnapshotCheck {
	changed: string[];   // configs that read differently (or were found so before)
	unchecked: string[]; // configs that couldn't be read
}

export class StagedSnapshots extends Store<{ unavailable: boolean }> {
	#store: SnapshotStore;
	#now: () => number;
	// unavailable: the store couldn't keep a snapshot, so the check before
	// applying can't be trusted (e.g. browser storage full or blocked)

	constructor(store: SnapshotStore, now = Date.now) {
		super({ unavailable: false });
		this.#store = store;
		this.#now = now;
	}

	#data(): SnapshotData {
		return this.#store.get() ?? { configs: {} };
	}

	#save(d: SnapshotData | undefined) {
		const keep = d && Object.keys(d.configs).length + (d.risky?.length ?? 0) > 0;
		const ok = this.#store.set(keep ? { ...d, seen: this.#now() } : undefined) !== false;
		if (ok === this.state.unavailable) this.setState({ unavailable: !ok });
	}

	has(config: string): boolean {
		return config in this.#data().configs;
	}

	// touched every SNAPSHOT_TOUCH_MS while started (the page is open), so
	// other tabs prune only snapshots unused for a day
	#touching?: ReturnType<typeof setInterval>;

	start(): void {
		if (!this.#touching) this.#touching = setInterval(() => this.touch(), SNAPSHOT_TOUCH_MS);
	}

	stop(): void {
		clearInterval(this.#touching);
		this.#touching = undefined;
	}

	// still in use (keeps other tabs from pruning it)
	touch(): void {
		const d = this.#store.get();
		if (d) this.#save(d);
	}

	// the config as it is now (a failed read keeps the last one)
	async record(uci: Uci, config: string): Promise<void> {
		try {
			const r = await uci.ubus.call<{ values?: Record<string, UciSection> }>('uci', 'get', { config });
			const d = this.#data();
			this.#save({ ...d, configs: { ...d.configs, [config]: snapshotOf(r?.values) } });
		} catch {
			// next time
		}
	}

	// found changed: risky until nothing is staged in it
	markRisky(config: string): void {
		const d = this.#data();
		if (!d.risky?.includes(config)) this.#save({ ...d, risky: [...d.risky ?? [], config] });
	}

	// nothing staged in this config any more (applied, reverted)
	forget(config: string): void {
		const d = this.#data();
		if (!(config in d.configs) && !d.risky?.includes(config)) return;
		const configs = { ...d.configs };
		delete configs[config];
		this.#save({ configs, risky: d.risky?.filter(c => c !== config) });
	}

	clear(): void {
		this.#save(undefined);
	}

	// The configs read again, in one request: changed (or found so
	// before), and those that couldn't be read. Reads only: stores nothing.
	async check(uci: Uci): Promise<SnapshotCheck> {
		const d = this.#data();
		const configs = Object.keys(d.configs);
		const changed = new Set(d.risky), unchecked: string[] = [];
		if (configs.length) {
			let replies;
			try {
				replies = await uci.ubus.batch<{ values?: Record<string, UciSection> }>(configs.map(config => call('uci', 'get', { config })));
			} catch {
				return { changed: [...changed], unchecked: configs.filter(c => !changed.has(c)) };
			}
			configs.forEach((c, i) => {
				const r = replies[i];
				if (!r.ok) unchecked.push(c);
				else if (snapshotOf(r.data?.values) !== d.configs[c]) changed.add(c);
			});
		}
		return { changed: [...changed], unchecked: unchecked.filter(c => !changed.has(c)) };
	}

	// Around a Save to a config: a changed config is marked risky and keeps
	// its snapshot; else the state after the Save is the new snapshot (also
	// after a Save that stopped part way: what it staged is staged). One
	// that couldn't be checked takes it too: the old snapshot lacks this
	// Save's changes, so every later check would find it changed.
	async around<T>(uci: Uci, config: string, stage: () => Promise<T>): Promise<T> {
		const before = await this.check(uci);
		const changed = before.changed.includes(config);
		if (changed) this.markRisky(config);
		try {
			return await stage();
		} finally {
			if (!changed) await this.record(uci, config);
		}
	}
}

export type Risk = 'changed' | 'unchecked';

// The warning a new check gives, after the one shown: a clean check clears
// "couldn't check"; only reverting or applying clears "changed".
export function mergeRisk(shown: Risk | undefined, found: Risk | undefined): Risk | undefined {
	return shown === 'changed' || found === 'changed' ? 'changed' : found;
}

// The confirmation of applying anyway takes a click only:
// - once it has been on screen for a moment (soon: the second click of a
//   double click on the button that showed it would land on it),
// - not as part of a double click (double),
// - not near where the click that showed it was (near: a second tap at the
//   same spot, however much later),
// and only once per showing (one accepted click disarms it).
export type ConfirmRefusal = 'hidden' | 'soon' | 'double' | 'near';

export interface Point {
	x: number;
	y: number;
}

export class ConfirmGuard {
	#delayMs: number;
	#distance: number;
	#since?: number;
	#at?: Point;

	constructor(delayMs = 500, distance = 40) {
		this.#delayMs = delayMs;
		this.#distance = distance;
	}

	// at: where the click that showed it was (none from the keyboard)
	reveal(now = performance.now(), at?: Point): void {
		this.#since = now;
		this.#at = at;
	}

	hide(): void {
		this.#since = undefined;
		this.#at = undefined;
	}

	// why a click wouldn't count (detail: MouseEvent.detail, the click
	// count; at: where it is, none from the keyboard)
	check(now = performance.now(), detail = 1, at?: Point): ConfirmRefusal | undefined {
		if (this.#since === undefined) return 'hidden';
		if (now - this.#since < this.#delayMs) return 'soon';
		if (detail > 1) return 'double';
		if (at && this.#at && Math.hypot(at.x - this.#at.x, at.y - this.#at.y) < this.#distance) return 'near';
		return undefined;
	}

	// a click that counts disarms it
	accept(now = performance.now(), detail = 1, at?: Point): boolean {
		if (this.check(now, detail, at)) return false;
		this.hide();
		return true;
	}
}
