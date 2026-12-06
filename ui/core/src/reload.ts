// Reloading the page when one of its chunks is gone (the web files were
// rebuilt or upgraded while a tab was open, so the old lazily loaded
// chunks aren't on the router any more). A reload
// gets the new files; it's done automatically at most once in a while,
// after a delay, and never while the router can't be reached (it wouldn't
// help, and offline it would loop). After that the page asks.

import { backoffDelay, Store } from './client.ts';

// what browsers (and vite's preloading) say when a module or its CSS can't
// be loaded; not a failed ubus call ("Failed to fetch")
const CHUNK_ERRORS = [
	/failed to fetch dynamically imported module/i, // Chromium
	/error loading dynamically imported module/i,   // Firefox
	/importing a module script failed/i,            // Safari
	/unable to preload css/i,                       // vite
];

export function isChunkLoadError(e: unknown): boolean {
	if (typeof e !== 'object' || e === null) return false;
	const message = (e as { message?: unknown }).message;
	return typeof message === 'string' && CHUNK_ERRORS.some(re => re.test(message));
}

// the missing file's address, where the browser says it (Chromium and
// Firefox do, Safari doesn't)
export function chunkUrl(e: unknown): string | undefined {
	if (!isChunkLoadError(e)) return undefined;
	return /(?:module|CSS for):?\s+(\S*\/\S*)/.exec((e as Error).message)?.[1];
}

// The failed module's address when it's the chunk of that name (its
// file: name-HASH.js), not one it imports; undefined otherwise
export function failedChunk(e: unknown, name: string): string | undefined {
	const url = chunkUrl(e);
	return url && new RegExp(`/${name}-[^/]*\\.js$`).test(url) ? url : undefined;
}

// A module that didn't load can be gone (the router says 404: the web
// files changed) or the router didn't answer (it's down, the network is):
// asked again, without any cache, before reloading. Only gone reloads.
export type ChunkProbe = 'missing' | 'present' | 'unreachable';

export function chunkProbe(r: { status?: number; error?: boolean }): ChunkProbe {
	if (r.error || r.status === undefined) return 'unreachable';
	if (r.status === 404 || r.status === 410) return 'missing';
	return r.status < 500 ? 'present' : 'unreachable';
}

// automatic reloads so far (in this tab), and when the last was
export interface ReloadRecord {
	count: number;
	at: number; // ms
}

export type ReloadDecision =
	| { reload: true; delayMs: number; record: ReloadRecord }
	| { reload: false; record?: ReloadRecord };

export interface ReloadOptions {
	online: boolean;    // the browser is online and the router answers
	maxAuto?: number;   // automatic reloads before asking (1)
	baseMs?: number;    // the wait before the first (2 s)
	maxMs?: number;     // and the longest wait (60 s)
	forgetMs?: number;  // after this long, a reload counts as long ago (10 min)
}

const isRecord = (r: unknown): r is ReloadRecord => typeof r === 'object' && r !== null
	&& Number.isInteger((r as ReloadRecord).count) && (r as ReloadRecord).count >= 0 && Number.isFinite((r as ReloadRecord).at);

// A chunk is missing: reload (after delayMs, keeping record), or ask.
export function chunkReloadDecision(prev: ReloadRecord | undefined, now: number, o: ReloadOptions): ReloadDecision {
	const { online, maxAuto = 1, baseMs = 2000, maxMs = 60_000, forgetMs = 600_000 } = o;
	const recent = isRecord(prev) && now - prev.at < forgetMs ? prev : undefined;
	if (!online) return { reload: false, ...(recent ? { record: recent } : {}) };
	const count = recent?.count ?? 0;
	if (count >= maxAuto) return { reload: false, record: recent };
	return { reload: true, delayMs: backoffDelay(count, { baseMs, maxMs }), record: { count: count + 1, at: now } };
}

// Code loaded only when it's wanted (the web's apply notes): state is
// undefined until it's loaded (or while it loads), the module once it is,
// null when it couldn't be (the router away, the files changed). Wanted
// again after that, it tries again; a browser that keeps the failed
// module as failed fails again at once, and the page says to reload.
export class LazyImport<T> extends Store<T | null | undefined> {
	#load: () => Promise<T>;
	#loading?: Promise<void>;

	constructor(load: () => Promise<T>) {
		super(undefined);
		this.#load = load;
	}

	want(): Promise<void> {
		if (this.state) return Promise.resolve();
		return this.#loading ??= this.#load().then(m => this.setState(m), () => this.setState(null)).finally(() => {
			this.#loading = undefined;
		});
	}
}

// A new version of the page took over (its service worker activated while
// the tab was open): true, and the page offers a reload. The worker says
// whether it has the page's own files (SAME_BUILD): the page comes from the
// network first (sw.ts), so after an upgrade it may already be the version
// the worker taking over has (and a Shift-reload loads past the worker):
// that one isn't new, another is. A worker that doesn't say: not new when
// it's the first taking over a page no worker served when it loaded (the
// first visit), new otherwise.
export class NewVersion extends Store<boolean> {
	#served: 'no' | 'past' | 'yes' = 'no';

	constructor() {
		super(false);
	}

	// a worker served the page when it loaded (controls it)
	served(): void {
		this.#served = 'yes';
	}

	// a worker is active but the page loaded past it (Shift-reload)
	loadedPast(): void {
		if (this.#served === 'no') this.#served = 'past';
	}

	// another worker controls the page (controllerchange); ownBuild: it
	// has the page's own files (undefined: it didn't say)
	tookOver(ownBuild?: boolean): void {
		const isNew = ownBuild === false || (this.#served !== 'no' && ownBuild !== true);
		if (isNew && !this.state) this.setState(true);
		this.#served = 'yes';
	}
}

// The page asks the worker that took it over whether it's of the page's
// build: { type: SAME_BUILD, urls: the page's scripts and stylesheets },
// with a port the worker answers true or false on (core's sameBuild).
export const SAME_BUILD = 'sewr:same-build';
