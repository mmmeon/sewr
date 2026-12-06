// The service worker (built on its own by vite.config.ts into sw.js, with
// the list of this build's files and their SRI hashes): keeps the app's
// static files of one version, so the page opens without the router
// (saying it can't reach it). Only those files, under /ui/: never /ubus or
// anything else (core's swRoute); the themes' files (themes/, installed by
// other packages) it keeps apart, the last copy of each. It keeps what the first page load needs
// when it installs, and each other file (a page's chunk) once it's first
// fetched, so the pages opened before open offline too. A page load asks
// the router first and takes the cached page only when it doesn't answer
// in time; if the page is gone (sewr removed), the worker removes itself
// and its caches. A new build is a new version: it installs, takes over at
// once and removes the old version's cache (its pages' files are fetched
// again as they're opened); open pages say a new version is there (pwa.ts).
//
// sw.js must always ship with the web files: a browser keeps running the
// worker it has, and only the page being gone (404) or a new sw.js
// replaces it. To retire it, ship an sw.js that unregisters itself.

import { cacheName, SAME_BUILD, sameBuild, SHELL_TIMEOUT_MS, shellAction, type ShellAction, staleCaches, STYLE_CACHE, styleResponse, swRoute } from '@sewr/core';

// paths relative to the scope; first: the first page load's, kept at install
declare const __FILES__: { url: string; integrity: string; first?: true }[];
declare const __VERSION__: string; // a hash of the list

// the parts of the worker's global scope used here (the DOM lib has no
// ServiceWorkerGlobalScope)
interface ExtendableEvent extends Event { waitUntil(p: Promise<unknown>): void }
interface FetchEvent extends ExtendableEvent { request: Request; respondWith(r: Promise<Response>): void }
interface ExtendableMessageEvent extends ExtendableEvent { data: unknown; ports: readonly MessagePort[] }
const worker = self as unknown as {
	registration: { scope: string; unregister(): Promise<boolean> };
	skipWaiting(): Promise<void>;
	clients: { claim(): Promise<void> };
	addEventListener(type: 'install' | 'activate', fn: (e: ExtendableEvent) => void): void;
	addEventListener(type: 'fetch', fn: (e: FetchEvent) => void): void;
	addEventListener(type: 'message', fn: (e: ExtendableMessageEvent) => void): void;
};

const CACHE = cacheName(__VERSION__);
const FILES = __FILES__; // once: each use of __FILES__ is a copy of the list
const integrity = new Map(FILES.map(f => [f.url, f.integrity]));
const files = new Set(integrity.keys());
const scope = worker.registration.scope;
const scopePath = new URL(scope).pathname;

worker.addEventListener('install', e => {
	e.waitUntil((async () => {
		const cache = await caches.open(CACHE);
		// past the browser's HTTP cache, and each file as this build made it:
		// one of another build (an upgrade half installed) fails the install
		await cache.addAll(FILES.filter(f => f.first).map(f => new Request(new URL(f.url, scope), { cache: 'reload', integrity: f.integrity })));
		await worker.skipWaiting();
	})());
});

worker.addEventListener('activate', e => {
	e.waitUntil((async () => {
		await Promise.all(staleCaches(await caches.keys(), CACHE).map(n => caches.delete(n)));
		await worker.clients.claim();
	})());
});

// A page load: the router's index.html if it comes in time, else the
// cached one. Asked for by name, not as the directory: uhttpd lists a
// directory without index.html (200), so only the file's own 404 says the
// page is gone. Revalidated (no-cache), so a new version is seen at once.
async function shell(): Promise<Response> {
	let res: Response | undefined;
	let action: ShellAction;
	const index = new URL('index.html', scope).href;
	const network = fetch(new Request(index, { cache: 'no-cache' }));
	// one that fails after the cached page went out: nobody waits for it
	network.catch(() => undefined);
	try {
		res = await Promise.race([network, new Promise<undefined>(r => setTimeout(r, SHELL_TIMEOUT_MS))]);
		action = shellAction(res ? { status: res.status } : { timedOut: true });
	} catch {
		action = shellAction({ error: true });
	}
	if (action === 'network') return res!;
	if (action === 'unregister') {
		// the page is gone from the router: so is this worker, with every
		// version's cache ('' is no version: all are stale)
		await worker.registration.unregister();
		await Promise.all([...staleCaches(await caches.keys(), ''), STYLE_CACHE].map(n => caches.delete(n)));
		return res!;
	}
	// the cached page; without one (a slow router before the first install
	// finished), the router's answer after all, however long it takes
	return (await cached(index)) ?? res ?? network.catch(() => Response.error());
}

// this version's copy, looked up without opening the cache (opening would
// make an empty one again in a tab still controlled after an unregister)
const cached = (req: Request | string) => caches.match(req, { cacheName: CACHE });

worker.addEventListener('fetch', e => {
	const req = e.request;
	const route = swRoute({ method: req.method, url: req.url, mode: req.mode, range: req.headers.has('range') }, scope, files);
	if (route === 'pass') return;
	if (route === 'shell') return e.respondWith(shell());
	if (route === 'style') return e.respondWith(style(e));
	e.respondWith(file(req));
});

// A theme's file (themes/: the theme packages', not of this build): the
// index first from the router, the themes' own files kept and refreshed
// behind (core's styleResponse). Its cache isn't a version's: a new build keeps it.
function style(e: FetchEvent): Promise<Response> {
	const url = new URL(e.request.url).href;
	const open = () => caches.open(STYLE_CACHE);
	return styleResponse(new URL(url).pathname, () => fetch(new Request(url, { cache: 'no-cache' })), {
		match: () => caches.match(url, { cacheName: STYLE_CACHE }),
		put: async res => (await open()).put(url, res),
		delete: async () => (await open()).delete(url),
	}, p => e.waitUntil(p), SHELL_TIMEOUT_MS);
}


// A file of this version: the cached copy, else the router's, checked
// against its hash and kept (a page's chunk, from the first time the page
// opens). A file of another build under the same name (an icon, while an
// upgrade is under way) fails the check: it's passed on as it came, not
// kept.
async function file(req: Request): Promise<Response> {
	const hit = await cached(req);
	if (hit) return hit;
	const url = new URL(req.url);
	let res: Response;
	try {
		res = await fetch(new Request(url.href, { cache: 'no-cache', integrity: integrity.get(url.pathname.slice(scopePath.length)) }));
	} catch {
		return fetch(req);
	}
	// not into a cache that's gone (removed with the worker, the tab still
	// controlled): opening it would make it again
	if (res.ok && await caches.has(CACHE)) await (await caches.open(CACHE)).put(url.href, res.clone());
	return res;
}

// a page asks whether it's of this build (pwa.ts: after a Shift-reload it
// may be, and this worker taking over isn't a new version then)
worker.addEventListener('message', e => {
	const q = e.data as { type?: unknown; urls?: unknown } | null;
	if (q?.type !== SAME_BUILD || !Array.isArray(q.urls)) return;
	e.ports[0]?.postMessage(sameBuild(q.urls.filter((u): u is string => typeof u === 'string'), scope, files));
});
