// What the web UI's service worker serves from its cache: only the app's
// own static files, as the build listed them, under its scope (/ui/). Never
// /ubus (the router's answers, with the session in them), nothing but GET,
// nothing with a query, nothing of another origin.

export type SwRoute =
	| 'pass'    // not the worker's business: the network as usual
	| 'shell'   // a page load of the app: index.html, network first (shellAction)
	| 'cached'  // a file of this version: from the cache
	| 'style';  // a theme's file (themes/, another package's): the kept copy at once, refreshed behind it

// cached: paths relative to the scope ('' is the scope itself); range: the
// request asks for part of a file (a cached whole file would be wrong)
export function swRoute(req: { method: string; url: string; mode?: string; range?: boolean }, scope: string, cached: ReadonlySet<string>): SwRoute {
	if (req.method !== 'GET' || req.range) return 'pass';
	let url: URL, base: URL;
	try {
		url = new URL(req.url);
		base = new URL(scope);
	} catch {
		return 'pass';
	}
	if (url.origin !== base.origin || !url.pathname.startsWith(base.pathname) || url.search) return 'pass';
	const rel = url.pathname.slice(base.pathname.length);
	if (req.mode === 'navigate') return rel === '' || rel === 'index.html' ? 'shell' : 'pass';
	if (/^themes\/[a-z0-9][a-z0-9-]*\.(css|json)$/.test(rel)) return 'style';
	return rel !== 'sw.js' && cached.has(rel) ? 'cached' : 'pass';
}

// the themes' files: not of any build (no version, no SRI hash), kept
// across versions in a cache of their own, removed with the worker
export const STYLE_CACHE = 'sewr.themes';

// A theme's file. The router is always asked and its answer kept for next
// time; one it says is gone (404, 410) is forgotten, an error (5xx, no
// answer) keeps the copy. Keeping and forgetting go on after the answer
// is out (wait: the worker's waitUntil).
// - themes/index.json, what's installed: the router's answer if it comes
//   within timeoutMs (a theme added or removed shows at once), else the
//   kept copy
// - a theme's NAME.css or NAME.json: the kept copy at once (stale while
//   revalidating: the router slow or away doesn't hold up the page);
//   without one, the router's answer, but a stylesheet waits timeoutMs at
//   most (the page's render waits on it): then an empty one, not kept
export interface StyleCache {
	match(): Promise<Response | undefined>;
	put(res: Response): Promise<unknown>;
	delete(): Promise<unknown>;
}

export async function styleResponse(path: string, fetchIt: () => Promise<Response>, cache: StyleCache, wait: (p: Promise<unknown>) => void, timeoutMs: number): Promise<Response> {
	const network = fetchIt();
	wait(network.then(res => {
		if (res.ok) return cache.put(res.clone());
		if (res.status === 404 || res.status === 410) return cache.delete();
	}).catch(() => undefined));
	let stop = () => {};
	const late = () => new Promise<undefined>(r => {
		const id = setTimeout(() => r(undefined), timeoutMs);
		stop = () => clearTimeout(id);
	});
	const kept = () => cache.match().catch(() => undefined);
	try {
		if (/(^|\/)index\.json$/.test(path)) {
			const res = await Promise.race([network.catch(() => undefined), late()]);
			if (res && res.status < 500) return res;
			return (await kept()) ?? res ?? network;
		}
		const hit = await kept();
		if (hit) return hit;
		if (!path.endsWith('.css')) return network;
		return (await Promise.race([network, late()])) ?? new Response('', { headers: { 'content-type': 'text/css' } });
	} finally {
		stop();
	}
}

// A page is of this worker's build if each of its files (its scripts and
// stylesheets, named by their content's hash) is one the worker lists
// (a theme's file is no build's: the page leaves it out)
export const sameBuild = (urls: string[], scope: string, cached: ReadonlySet<string>) =>
	urls.length > 0 && urls.every(url => swRoute({ method: 'GET', url }, scope, cached) === 'cached');

const PREFIX = 'sewr-';

export const cacheName = (version: string) => `${PREFIX}${version}`;

// this worker's caches of other versions (other caches of the origin, e.g.
// another app's, are left alone)
export const staleCaches = (names: string[], current: string) => names.filter(n => n.startsWith(PREFIX) && n !== current);

// A page load: from the network (so a new version, or sewr gone, is seen
// at once), the cache only when the router doesn't answer in time or
// fails. Not there (404, 410: sewr was removed, a sysupgrade without it,
// a release without this worker): the worker unregisters itself, removes
// its caches and passes the answer on, so nothing is kept serving a page
// that's gone.
export type ShellAction = 'network' | 'cache' | 'unregister';

export function shellAction(r: { status?: number; error?: boolean; timedOut?: boolean }): ShellAction {
	if (r.error || r.timedOut || r.status === undefined) return 'cache';
	if (r.status === 404 || r.status === 410) return 'unregister';
	return r.status < 500 ? 'network' : 'cache';
}

// how long a page load waits for the router before the cached shell
export const SHELL_TIMEOUT_MS = 2500;

// The files a first page load fetches, which the worker keeps when it
// installs: what index.html refers to (./x: the entry script, the
// stylesheet, the icons, the manifest) and, from each script, the scripts
// it imports statically (imports: each built script's, by path), and the
// icons of the manifest (its text), which installing the page asks for.
// The others (the pages' chunks) it keeps once they're first fetched.
export function firstLoadFiles(html: string, imports: Record<string, string[]>, files: ReadonlySet<string>, manifest?: string): Set<string> {
	const out = new Set(['index.html']);
	const icons: unknown[] = manifest ? JSON.parse(manifest).icons ?? [] : [];
	const todo = [
		...[...html.matchAll(/(?:src|href)="\.\/([^"?#]+)"/g)].map(m => m[1]),
		...icons.map(i => (i as { src?: unknown })?.src).filter((s): s is string => typeof s === 'string').map(s => s.replace(/^\.\//, '')),
	];
	while (todo.length) {
		const f = todo.pop()!;
		if (out.has(f) || !files.has(f)) continue;
		out.add(f);
		todo.push(...imports[f] ?? []);
	}
	return out;
}
