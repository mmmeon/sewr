// The web UI's polish logic: theme preference, reloading after a missing
// chunk (with backoff), what the service worker serves, and what live
// regions announce.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appendLog, emptyLog, spokenSeconds } from '../src/announce.ts';
import { lonePoints, seriesStats } from '../src/chart-stats.ts';
import { backoffDelay } from '../src/client.ts';
import { chunkProbe, chunkReloadDecision, chunkUrl, failedChunk, isChunkLoadError, LazyImport, NewVersion } from '../src/reload.ts';
import { cacheName, firstLoadFiles, sameBuild, shellAction, staleCaches, styleResponse, swRoute } from '../src/pwa.ts';
import { parseThemePref, resolveTheme, THEME_KEY, themeBootScript } from '../src/theme.ts';
import { parseStyles, pickStyle, STYLE_KEY, styleBootScript, styleHref, STYLES_KEY, storedStyles } from '../src/styles.ts';
import { THEMES } from '../../web/dev/themes.ts';

test('theme: a stored preference, anything else is auto', () => {
	assert.equal(parseThemePref('light'), 'light');
	assert.equal(parseThemePref('dark'), 'dark');
	assert.equal(parseThemePref('auto'), 'auto');
	for (const v of [undefined, null, '', 'Dark', 'blue', 1, {}, ['dark']]) assert.equal(parseThemePref(v), 'auto');
});

test('theme: auto follows the system, a choice overrides it', () => {
	assert.equal(resolveTheme('auto', true), 'dark');
	assert.equal(resolveTheme('auto', false), 'light');
	assert.equal(resolveTheme('light', true), 'light');
	assert.equal(resolveTheme('dark', false), 'dark');
});

test('chunk errors: what browsers and vite say about a missing chunk', () => {
	assert.ok(isChunkLoadError(new TypeError('Failed to fetch dynamically imported module: http://r/ui/assets/dhcp-x.js')));
	assert.ok(isChunkLoadError(new TypeError('error loading dynamically imported module: http://r/ui/assets/dhcp-x.js')));
	assert.ok(isChunkLoadError(new TypeError('Importing a module script failed.')));
	assert.ok(isChunkLoadError(new Error('Unable to preload CSS for /ui/assets/x.css')));
	assert.ok(isChunkLoadError({ message: 'Failed to fetch dynamically imported module: x' }));
	assert.ok(!isChunkLoadError(new TypeError('Failed to fetch')), 'a failed ubus call is not a chunk');
	assert.ok(!isChunkLoadError(new Error('Access denied')));
	assert.ok(!isChunkLoadError(undefined));
	assert.ok(!isChunkLoadError('Importing a module script failed.'), 'only errors');
});

test('backoff: doubles from the base, capped, never below the base', () => {
	const o = { baseMs: 3000, maxMs: 15000 };
	assert.deepEqual([0, 1, 2, 3, 4, 10].map(n => backoffDelay(n, o)), [3000, 6000, 12000, 15000, 15000, 15000]);
	assert.equal(backoffDelay(-1, o), 3000);
	assert.equal(backoffDelay(Number.NaN, o), 3000);
	assert.equal(backoffDelay(1e6, o), 15000, 'no overflow to Infinity or NaN');
	assert.equal(backoffDelay(2, { baseMs: 1000, maxMs: 60000, factor: 3 }), 9000);
});

test('chunk reload: once automatically after a delay, then a prompt', () => {
	const first = chunkReloadDecision(undefined, 1_000_000, { online: true });
	assert.equal(first.reload, true);
	assert.ok(first.reload && first.delayMs >= 1000, 'never at once');
	assert.deepEqual(first.record, { count: 1, at: 1_000_000 });
	// the reload came back to the same missing chunk
	const second = chunkReloadDecision(first.record, 1_000_000 + 5000, { online: true });
	assert.equal(second.reload, false);
	// and stays a prompt however often it's asked
	assert.equal(chunkReloadDecision(first.record, 1_000_000 + 60_000, { online: true }).reload, false);
});

test('chunk reload: forgotten after a while (another rebuild, much later)', () => {
	const rec = { count: 1, at: 0 };
	const later = chunkReloadDecision(rec, 11 * 60_000, { online: true });
	assert.equal(later.reload, true);
	assert.deepEqual(later.record, { count: 1, at: 11 * 60_000 });
});

test('chunk reload: never while offline or the router is unreachable', () => {
	const d = chunkReloadDecision(undefined, 0, { online: false });
	assert.equal(d.reload, false);
	assert.equal(d.record, undefined, 'the one automatic reload is kept for later');
});

test('chunk reload: more automatic reloads back off', () => {
	const o = { online: true, maxAuto: 3, baseMs: 2000, maxMs: 30000 };
	let rec;
	const delays = [];
	for (let i = 0; i < 4; i++) {
		const d = chunkReloadDecision(rec, i * 1000, o);
		if (!d.reload) break;
		delays.push(d.delayMs);
		rec = d.record;
	}
	assert.deepEqual(delays, [2000, 4000, 8000]);
});

test('chunk reload: a stored record that is not one counts as none', () => {
	for (const bad of [null, 'x', { count: 'a', at: 1 }, { count: 1 }, { count: -1, at: 0 }])
		assert.equal(chunkReloadDecision(bad as never, 1000, { online: true }).reload, true);
});

const scope = 'https://router.lan/ui/';
const cached = new Set(['', 'index.html', 'assets/index-abc.js', 'assets/index-abc.css', 'manifest.json', 'icon.svg']);

test('service worker: only the app shell under /ui/, never /ubus', () => {
	const r = (url: string, method = 'GET', mode = 'cors') => swRoute({ url, method, mode }, scope, cached);
	assert.equal(r('https://router.lan/ubus', 'POST'), 'pass');
	assert.equal(r('https://router.lan/ubus'), 'pass', 'not even a GET');
	assert.equal(r('https://router.lan/ubus/', 'GET'), 'pass');
	assert.equal(r('https://router.lan/cgi-bin/luci/'), 'pass');
	assert.equal(r('https://router.lan/ui/assets/index-abc.js'), 'cached');
	assert.equal(r('https://router.lan/ui/assets/index-abc.js', 'POST'), 'pass');
	assert.equal(r('https://router.lan/ui/assets/index-abc.js?x=1'), 'pass', 'nothing with a query');
	assert.equal(r('https://router.lan/ui/assets/other-def.js'), 'pass', 'what the build did not list');
	assert.equal(r('https://router.lan/ui/sw.js'), 'pass');
	assert.equal(r('https://elsewhere.lan/ui/assets/index-abc.js'), 'pass');
	assert.equal(r('http://router.lan/ui/assets/index-abc.js'), 'pass', 'another origin (scheme)');
	assert.equal(r('https://router.lan/uix/assets/index-abc.js'), 'pass');
	assert.equal(r('not a url'), 'pass');
});

test('service worker: a page of its build has only files the worker lists', () => {
	const page = ['https://router.lan/ui/assets/index-abc.js', 'https://router.lan/ui/assets/index-abc.css'];
	assert.equal(sameBuild(page, scope, cached), true);
	assert.equal(sameBuild([...page, 'https://router.lan/ui/assets/index-def.js'], scope, cached), false, 'another build\'s script');
	assert.equal(sameBuild(['https://elsewhere.lan/ui/assets/index-abc.js'], scope, cached), false);
	assert.equal(sameBuild([], scope, cached), false, 'nothing to tell it by');
});

test('service worker: a page load gets the cached shell', () => {
	const nav = (url: string) => swRoute({ url, method: 'GET', mode: 'navigate' }, scope, cached);
	assert.equal(nav('https://router.lan/ui/'), 'shell');
	assert.equal(nav('https://router.lan/ui/index.html'), 'shell');
	assert.equal(nav('https://router.lan/ui/#/dhcp'), 'shell', 'the hash never reaches the worker, but is harmless');
	assert.equal(nav('https://router.lan/ui/other.html'), 'pass');
	assert.equal(nav('https://router.lan/ui/?reload=1'), 'pass');
});

test('service worker: the themes\' files are its own route, never in the build\'s list', () => {
	const r = (url: string, mode = 'cors') => swRoute({ url, method: 'GET', mode }, scope, cached);
	assert.equal(r('https://router.lan/ui/themes/minimal.css'), 'style');
	assert.equal(r('https://router.lan/ui/themes/index.json'), 'style');
	assert.equal(r('https://router.lan/ui/themes/minimal.css?x=1'), 'pass');
	assert.equal(r('https://router.lan/ui/themes/sub/x.css'), 'pass');
	assert.equal(r('https://router.lan/ui/themes/x.js'), 'pass');
	assert.equal(r('https://router.lan/themes/minimal.css'), 'pass', 'outside the scope');
	assert.equal(r('https://router.lan/ui/themes/minimal.css', 'navigate'), 'pass');
	assert.equal(sameBuild(['https://router.lan/ui/themes/minimal.css'], scope, cached), false);
	assert.deepEqual(staleCaches(['sewr-a', 'sewr.themes'], 'sewr-b'), ['sewr-a'], 'a new version keeps the themes');
});

test('service worker: a range request is the network\'s (a cached whole file would be wrong)', () => {
	assert.equal(swRoute({ url: 'https://router.lan/ui/assets/index-abc.js', method: 'GET', mode: 'cors', range: true }, scope, cached), 'pass');
	assert.equal(swRoute({ url: 'https://router.lan/ui/', method: 'GET', mode: 'navigate', range: true }, scope, cached), 'pass');
});

test('service worker: the shell from the network first, the cache when it doesn\'t answer', () => {
	assert.equal(shellAction({ status: 200 }), 'network');
	assert.equal(shellAction({ status: 304 }), 'network');
	assert.equal(shellAction({ timedOut: true }), 'cache');
	assert.equal(shellAction({ error: true }), 'cache');
	assert.equal(shellAction({ status: 500 }), 'cache');
	assert.equal(shellAction({ status: 503 }), 'cache');
	// sewr removed (a sysupgrade without it, a release without the page):
	// the worker goes, with its caches, and the 404 is shown
	assert.equal(shellAction({ status: 404 }), 'unregister');
	assert.equal(shellAction({ status: 410 }), 'unregister');
});

test('service worker: caches by version, old ones removed, others left alone', () => {
	assert.equal(cacheName('abc123'), 'sewr-abc123');
	assert.deepEqual(staleCaches(['sewr-old', 'sewr-abc123', 'luci-x', 'sewr-older'], 'sewr-abc123'), ['sewr-old', 'sewr-older']);
});

test('service worker: keeps at install only what the first page load fetches', () => {
	const html = '<link rel="manifest" href="./manifest.json"><link rel="icon" href="./icon.svg">'
		+ '<script type="module" crossorigin src="./assets/index-a.js"></script><link rel="stylesheet" href="./assets/index-b.css">'
		+ '<a href="./gone.png"></a><a href="https://elsewhere/x.js"></a>';
	const files = new Set(['index.html', 'manifest.json', 'icon.svg', 'icon-512.png', 'assets/index-a.js', 'assets/index-b.css',
		'assets/shared-c.js', 'assets/dhcp-d.js', 'assets/form-e.js', 'other.png']);
	const imports = { 'assets/index-a.js': ['assets/shared-c.js'], 'assets/shared-c.js': ['assets/index-a.js'], 'assets/dhcp-d.js': ['assets/form-e.js'] };
	assert.deepEqual([...firstLoadFiles(html, imports, files)].sort(),
		['assets/index-a.js', 'assets/index-b.css', 'assets/shared-c.js', 'icon.svg', 'index.html', 'manifest.json']);
	// and the manifest's icons, which installing the page asks for
	const manifest = JSON.stringify({ icons: [{ src: 'icon.svg' }, { src: './icon-512.png' }, { src: 'gone.png' }, {}] });
	assert.deepEqual([...firstLoadFiles(html, imports, files, manifest)].sort(),
		['assets/index-a.js', 'assets/index-b.css', 'assets/shared-c.js', 'icon-512.png', 'icon.svg', 'index.html', 'manifest.json']);
});

test('chunk reload: the failed chunk\'s address, only when it\'s the one asked for', () => {
	const e = (url: string) => new TypeError(`Failed to fetch dynamically imported module: ${url}`);
	assert.equal(failedChunk(e('http://r/ui/assets/apply-notes-x1.js'), 'apply-notes'), 'http://r/ui/assets/apply-notes-x1.js');
	assert.equal(failedChunk(e('http://r/ui/assets/interface-state-y2.js'), 'apply-notes'), undefined, 'a dependency that failed');
	assert.equal(failedChunk(e('http://r/ui/assets/my-apply-notes-z.js'), 'apply-notes'), undefined);
	assert.equal(failedChunk(new Error('other'), 'apply-notes'), undefined);
});

test('lazy import: loads once wanted, says when it failed, and tries again when wanted again', async () => {
	let n = 0;
	let fail = true;
	const lazy = new LazyImport(async () => {
		n++;
		if (fail) throw new TypeError('Failed to fetch dynamically imported module');
		return { x: 1 };
	});
	assert.equal(lazy.state, undefined, 'not asked for: nothing');
	assert.equal(n, 0);
	await lazy.want();
	assert.equal(lazy.state, null, 'failed');
	await lazy.want();
	assert.equal(n, 2, 'wanted again after a failure: tried again');
	fail = false;
	await lazy.want();
	assert.deepEqual(lazy.state, { x: 1 });
	await lazy.want();
	assert.equal(n, 3, 'loaded: not again');
	// asked for twice while it loads: one import
	const once = new LazyImport(async () => (n++, { y: 2 }));
	await Promise.all([once.want(), once.want()]);
	assert.equal(n, 4);
});

test('chunk reload: the missing chunk\'s address, from what the browser said', () => {
	assert.equal(chunkUrl(new TypeError('Failed to fetch dynamically imported module: http://r/ui/assets/dhcp-x.js')), 'http://r/ui/assets/dhcp-x.js');
	assert.equal(chunkUrl(new TypeError('error loading dynamically imported module: https://r/ui/assets/a.js')), 'https://r/ui/assets/a.js');
	assert.equal(chunkUrl(new Error('Unable to preload CSS for /ui/assets/x.css')), '/ui/assets/x.css');
	assert.equal(chunkUrl(new TypeError('Importing a module script failed.')), undefined, 'Safari doesn\'t say');
	assert.equal(chunkUrl(undefined), undefined);
});

test('chunk reload: only a chunk the router says is gone; no answer is the router being down', () => {
	assert.equal(chunkProbe({ status: 404 }), 'missing');
	assert.equal(chunkProbe({ status: 410 }), 'missing');
	assert.equal(chunkProbe({ status: 200 }), 'present');
	assert.equal(chunkProbe({ status: 503 }), 'unreachable');
	assert.equal(chunkProbe({ error: true }), 'unreachable');
});

test('theme: the boot script in index.html and the page agree', () => {
	// what the boot script does, run here on a fake document and storage
	const run = (stored: string | null, systemDark: boolean) => {
		const root = { dataset: {} as Record<string, string> };
		const fn = new Function('document', 'localStorage', 'matchMedia', themeBootScript());
		fn({ documentElement: root }, { getItem: (k: string) => (k === THEME_KEY ? stored : null) }, () => ({ matches: systemDark }));
		return root.dataset;
	};
	assert.deepEqual(run(null, true), { darkmode: 'true' });
	assert.deepEqual(run(null, false), { darkmode: 'false' });
	assert.deepEqual(run('"light"', true), { theme: 'light', darkmode: 'false' });
	assert.deepEqual(run('"dark"', false), { theme: 'dark', darkmode: 'true' });
	assert.deepEqual(run('nonsense', true), { darkmode: 'true' });
});

const index = {
	minimal: { label: 'Minimal', bg: { light: '#fff', dark: '#1b1b1b' } },
	'b-dark': { label: 'B', bg: { light: 'red', dark: '#000' } },
	index: { label: 'not a theme' },
	'Bad Name': { label: 'x' },
	odd: 'not an object',
	plain: {},
};

test('themes: the installed ones, by name; odd entries left out, an odd bg dropped', () => {
	assert.deepEqual(parseStyles(index), [
		{ name: 'b-dark', label: 'B' },
		{ name: 'minimal', label: 'Minimal', bg: { light: '#fff', dark: '#1b1b1b' } },
		{ name: 'plain', label: 'plain' },
	]);
	for (const v of [null, undefined, [], 'x', 1]) assert.deepEqual(parseStyles(v), []);
	// stored as index.json has it, and read back the same
	const styles = parseStyles(index);
	assert.deepEqual(parseStyles(JSON.parse(JSON.stringify(storedStyles(styles)))), styles);
});

test('themes: a bg may be any colour function the bar takes as it is', () => {
	const bg = (light: string) => parseStyles({ t: { label: 'T', bg: { light, dark: '#000' } } })[0].bg?.light;
	for (const c of ['rgb(0 0 0 / .5)', 'hsl(200deg 10% 20%)', 'hwb(0 0% 0%)', 'lab(50% 0 0)', 'lch(50% 0 0)', 'oklab(0.5 0 0)', 'oklch(0.98 0.01 90)', 'color(display-p3 1 0 0)', 'color-mix(in oklch, #000 40%, white)', 'oklch(from #123 calc(l + .1) c h)', 'oklch(from #123 calc(l * .9) c h)', 'color-mix(in oklch, oklch(from #123 calc(l + .1) c h) 50%, white)']) assert.equal(bg(c), c, c);
	for (const c of ['red', 'oklch(var(--x) 0 0)', 'color-mix(in srgb, var(--a), red)', 'env(x)', 'rgb(0 0 0);', 'rgb(0 0 0)"><b>', 'url(x)', 'color-mix(in srgb, currentColor 50%, red)', 'rgb(((((0)))) 0 0)']) assert.equal(bg(c), undefined, c);
});

test('themes: the chosen one, else the first (no reference theme); none chosen is base alone', () => {
	const styles = parseStyles(index);
	assert.equal(pickStyle(styles, 'minimal')?.name, 'minimal');
	assert.equal(pickStyle(styles, undefined)?.name, 'b-dark');
	assert.equal(pickStyle(styles, 'gone')?.name, 'b-dark', 'removed: the first');
	assert.equal(pickStyle(styles, 7)?.name, 'b-dark');
	assert.equal(pickStyle(styles, ''), undefined);
	assert.equal(pickStyle([], 'minimal'), undefined, 'none installed');
	assert.equal(styleHref('minimal'), 'themes/minimal.css');
});

test('themes: none chosen is the reference theme where it is installed, whatever sorts before it', () => {
	const stored = storedStyles(parseStyles({ astryx: { label: 'Astryx' }, reference: { label: 'Reference' }, tacit: { label: 'Tacit' } }));
	for (const [choice, name] of [[undefined, 'reference'], ['gone', 'reference'], ['tacit', 'tacit'], ['astryx', 'astryx'], ['', undefined]] as const) {
		assert.equal(pickStyle(parseStyles(stored), choice)?.name, name, String(choice));
		assert.deepEqual(bootStyle(stored, choice).written.map(w => /href="([^"]+)"/.exec(w)?.[1]), name ? [styleHref(name)] : [], `boot: ${choice}`);
	}
});

// what the style boot script does, on a fake document and storage: what it
// writes into the page, and the bar colours it leaves
function bootStyle(list: unknown, choice: unknown, theme?: 'light' | 'dark') {
	const written: string[] = [];
	const items: Record<string, string> = {};
	if (list !== undefined) items[STYLES_KEY] = JSON.stringify(list);
	if (choice !== undefined) items[STYLE_KEY] = JSON.stringify(choice);
	const metas = (['light', 'dark'] as const).map(s => ({ content: s === 'light' ? '#fff' : '#121212', getAttribute: () => s }));
	const doc = { write: (s: string) => written.push(s), documentElement: { dataset: theme ? { theme } : {} }, querySelectorAll: () => metas };
	new Function('document', 'localStorage', styleBootScript())(doc, { getItem: (k: string) => items[k] ?? null });
	return { written, bar: metas.map(m => m.content) };
}

test('themes: the boot script writes in the theme the page would pick, render-blocking', () => {
	const stored = storedStyles(parseStyles(index));
	for (const choice of [undefined, 'minimal', 'gone', '', 3]) {
		const s = pickStyle(parseStyles(stored), choice);
		assert.deepEqual(bootStyle(stored, choice).written, s ? [`<link rel="stylesheet" id="sewr-style" blocking="render" href="${styleHref(s.name)}">`] : [], String(choice));
	}
	assert.deepEqual(bootStyle(undefined, 'minimal').written, [], 'no list yet: base alone');
	assert.deepEqual(bootStyle({}, undefined).written, []);
	assert.deepEqual(bootStyle({ '../x': {} }, '../x').written, [], 'a name that is no theme\'s');
	assert.deepEqual(bootStyle(null, undefined).written, []);
	assert.deepEqual(bootStyle(['minimal'], undefined).written, [], 'an array is no list');
	assert.deepEqual(bootStyle([{}], 0).written, []);
	// garbage in storage: no theme, no error
	new Function('document', 'localStorage', styleBootScript())({}, { getItem: () => '{nope' });
});

test('themes: the boot script gives the browser\'s bar the theme\'s bg', () => {
	const stored = storedStyles(parseStyles(index));
	assert.deepEqual(bootStyle(stored, 'minimal').bar, ['#fff', '#1b1b1b'], 'auto: per scheme');
	assert.deepEqual(bootStyle(stored, 'minimal', 'dark').bar, ['#1b1b1b', '#1b1b1b'], 'dark chosen');
	assert.deepEqual(bootStyle(stored, 'minimal', 'light').bar, ['#fff', '#fff']);
	assert.deepEqual(bootStyle(stored, 'b-dark').bar, ['#fff', '#121212'], 'no bg of its own: base\'s, untouched');
	assert.deepEqual(bootStyle({ x: { bg: { light: 'red;}', dark: '#000' } } }, 'x').bar, ['#fff', '#121212'], 'an odd colour');
	assert.deepEqual(bootStyle(stored, '').bar, ['#fff', '#121212'], 'none: base\'s');
});

// a theme file's cache, by hand
function styleCache(copy?: string) {
	const c = { copy, ops: [] as string[] };
	return Object.assign(c, {
		match: async () => (c.copy === undefined ? undefined : new Response(c.copy)),
		put: async (r: Response) => void (c.ops.push('put'), (c.copy = await r.text())),
		delete: async () => void (c.ops.push('delete'), (c.copy = undefined)),
	});
}
async function styleServe(cache: ReturnType<typeof styleCache>, net: () => Promise<Response>, path = '/ui/themes/minimal.css') {
	const waits: Promise<unknown>[] = [];
	const res = await styleResponse(path, net, cache, p => waits.push(p), 50);
	const body = await res.text();
	await Promise.all(waits);
	return { body, status: res.status };
}

test('service worker: a theme\'s file is the kept copy at once, refreshed behind it', async () => {
	let c = styleCache('old');
	assert.deepEqual(await styleServe(c, async () => new Response('new')), { body: 'old', status: 200 });
	assert.equal(c.copy, 'new', 'kept for next time');
	// a router that doesn't answer yet doesn't hold up the copy
	c = styleCache('old');
	let answer!: (r: Response) => void;
	const res = await styleResponse('/ui/themes/minimal.css', () => new Promise(r => (answer = r)), c, () => {}, 50);
	assert.equal(await res.text(), 'old');
	answer(new Response('late'));
	c = styleCache();
	assert.deepEqual(await styleServe(c, async () => new Response('first')), { body: 'first', status: 200 }, 'no copy: the router\'s');
	assert.equal(c.copy, 'first');
});

test('service worker: a theme the router says is gone is forgotten; an error or no answer keeps the copy', async () => {
	let c = styleCache('old');
	assert.equal((await styleServe(c, async () => new Response('', { status: 404 }))).body, 'old');
	assert.equal(c.copy, undefined, '404: dropped');
	c = styleCache('old');
	await styleServe(c, async () => new Response('', { status: 503 }));
	assert.equal(c.copy, 'old', '5xx: kept');
	c = styleCache('old');
	assert.equal((await styleServe(c, () => Promise.reject(new TypeError('offline')))).body, 'old', 'offline: the copy');
	assert.equal(c.copy, 'old');
	c = styleCache();
	assert.equal((await styleServe(c, async () => new Response('', { status: 404 }))).status, 404, 'no copy, gone: the 404');
	await assert.rejects(styleServe(styleCache(), () => Promise.reject(new TypeError('offline'))), 'no copy, offline: a network error');
});

const hang = () => new Promise<Response>(() => {});

test('service worker: a stylesheet with no copy waits for the router a while, then is empty and not kept', async () => {
	const c = styleCache();
	const res = await styleResponse('/ui/themes/minimal.css', hang, c, () => {}, 20);
	assert.equal(res.status, 200);
	assert.equal(res.headers.get('content-type'), 'text/css');
	assert.equal(await res.text(), '');
	assert.equal(c.copy, undefined);
	assert.deepEqual(c.ops, []);
	// a listing (NAME.json) isn't render-blocking: no stand-in for it
	let answer!: (r: Response) => void;
	const json = styleResponse('/ui/themes/minimal.json', () => new Promise(r => (answer = r)), styleCache(), () => {}, 20);
	await new Promise(r => setTimeout(r, 40));
	answer(new Response('{}'));
	assert.equal(await (await json).text(), '{}');
});

test('service worker: the themes index is the router\'s first, the kept copy only when it fails or is slow', async () => {
	const path = '/ui/themes/index.json';
	let c = styleCache('{"old":{}}');
	assert.deepEqual(await styleServe(c, async () => new Response('{"new":{}}'), path), { body: '{"new":{}}', status: 200 }, 'a theme added shows at once');
	assert.equal(c.copy, '{"new":{}}');
	c = styleCache('{"old":{}}');
	assert.equal((await styleServe(c, async () => new Response('', { status: 404 }), path)).status, 404, 'none installed: the 404 at once');
	assert.equal(c.copy, undefined);
	c = styleCache('{"old":{}}');
	assert.equal((await styleServe(c, async () => new Response('', { status: 503 }), path)).body, '{"old":{}}', '5xx: the copy');
	assert.equal((await styleServe(styleCache('{"old":{}}'), () => Promise.reject(new TypeError('offline')), path)).body, '{"old":{}}', 'offline: the copy');
	assert.equal((await styleResponse(path, hang, styleCache('{"old":{}}'), () => {}, 20).then(r => r.text())), '{"old":{}}', 'slow: the copy');
	assert.equal((await styleServe(styleCache(), async () => new Response('', { status: 503 }), path)).status, 503, 'no copy: the router\'s error');
});

test('themes: the reference theme\'s palette is AA on its backgrounds, its bg the listing\'s', () => {
	const { css, listing } = THEMES.reference();
	const blocks = { light: css.match(/^:root\s*\{([^}]*)\}/m)?.[1], dark: css.match(/^:root\[data-darkmode="true"\]\s*\{([^}]*)\}/m)?.[1] };
	const lum = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
		.map(v => v <= .03928 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4)
		.reduce((a, v, i) => a + v * [.2126, .7152, .0722][i], 0);
	const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + .05) / (y + .05); };
	for (const [scheme, block] of Object.entries(blocks)) {
		assert.ok(block, scheme);
		const v = (name: string) => { const m = block.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6});`)); assert.ok(m, `${scheme} --${name}`); return m[1]; };
		assert.equal(listing.bg[scheme as 'light' | 'dark'], v('bg'));
		for (const ground of ['bg', 'panel']) {
			for (const text of ['fg', 'muted', 'accent', 'success', 'warning', 'danger']) assert.ok(ratio(v(text), v(ground)) >= 4.5, `${scheme} ${text} on ${ground}`);
			assert.ok(ratio(v('control'), v(ground)) >= 3, `${scheme} control on ${ground}`);
		}
		for (const ground of ['accent', 'danger']) assert.ok(ratio(v('accent-fg'), v(ground)) >= 4.5, `${scheme} accent-fg on ${ground}`);
	}
	assert.deepEqual(parseStyles({ reference: listing }), [{ name: 'reference', ...listing }], 'a listing the page takes');
});

test('countdown: announced in coarse steps, finer near the end', () => {
	assert.equal(spokenSeconds(90), 90);
	assert.equal(spokenSeconds(89), 90);
	assert.equal(spokenSeconds(61), 90);
	assert.equal(spokenSeconds(60), 60);
	assert.equal(spokenSeconds(31), 40);
	assert.equal(spokenSeconds(11), 20);
	assert.equal(spokenSeconds(10), 10);
	assert.equal(spokenSeconds(6), 10);
	assert.equal(spokenSeconds(5), 5);
	assert.equal(spokenSeconds(1), 5);
	assert.equal(spokenSeconds(0), 0);
	assert.equal(spokenSeconds(-3), 0);
	// so a 90 s countdown says at most this many different things
	const said = new Set(Array.from({ length: 91 }, (_, i) => spokenSeconds(i)));
	assert.ok(said.size <= 10, `${said.size} announcements`);
});

test('job output: new text is a new chunk, so only it is announced', () => {
	let log = appendLog(emptyLog, 'fetch a\n');
	assert.deepEqual(log.chunks.map(c => c.text), ['fetch a\n']);
	log = appendLog(log, 'fetch a\nfetch b\n');
	assert.deepEqual(log.chunks.map(c => c.text), ['fetch a\n', 'fetch b\n']);
	assert.notEqual(log.chunks[0].key, log.chunks[1].key);
	assert.equal(appendLog(log, log.text), log, 'nothing new: the same object');
	// another job, or the output cut: starts over
	const other = appendLog(log, 'other\n');
	assert.deepEqual(other.chunks.map(c => c.text), ['other\n']);
	assert.ok(!log.chunks.some(c => c.key === other.chunks[0].key), 'a new key, so it counts as added');
	assert.deepEqual(appendLog(log, '').chunks, []);
});

test('job output: old chunks merge, keys stay, the newest stays its own', () => {
	let log = emptyLog;
	let text = '';
	for (let i = 0; i < 10; i++) log = appendLog(log, text += `line ${i}\n`, 4);
	assert.equal(log.chunks.length, 4);
	assert.equal(log.chunks.map(c => c.text).join(''), text);
	assert.equal(log.chunks.at(-1)!.text, 'line 9\n');
	assert.equal(new Set(log.chunks.map(c => c.key)).size, 4);
	const before = log.chunks.at(-1)!.key;
	log = appendLog(log, text += 'line 10\n', 4);
	assert.ok(log.chunks.some(c => c.key === before), 'the previous chunk keeps its key');
	assert.equal(log.chunks.at(-1)!.text, 'line 10\n');
});

test('chart stats: latest, min, max and mean of the shown span', () => {
	const pts: [number, number][] = [[0, 5], [10, 1], [20, 3], [30, 7]];
	assert.deepEqual(seriesStats(pts), { count: 4, latest: 7, min: 1, max: 7, mean: 4, from: 0, to: 30 });
	assert.deepEqual(seriesStats(pts, 15), { count: 2, latest: 7, min: 3, max: 7, mean: 5, from: 20, to: 30 });
	assert.deepEqual(seriesStats([]), { count: 0 });
	assert.deepEqual(seriesStats(pts, 100), { count: 0 });
});

test('chart: a point no other is within the gap of is drawn on its own (a line needs two)', () => {
	assert.deepEqual(lonePoints([[0, 1]], 10), [[0, 1]]);
	assert.deepEqual(lonePoints([[0, 1], [5, 2], [30, 3], [60, 4], [65, 5]], 10), [[30, 3]]);
	assert.deepEqual(lonePoints([[0, 1], [20, 2]], 10), [[0, 1], [20, 2]]);
	assert.deepEqual(lonePoints([[0, 1], [10, 2]], 10), []);
	assert.deepEqual(lonePoints([], 10), []);
});

test('new version: not the first worker taking over a page none served, every one after', () => {
	const first = new NewVersion();
	first.tookOver();
	assert.equal(first.state, false);
	first.tookOver();
	assert.equal(first.state, true);
	// controlled when loaded, or loaded past an active worker (Shift-reload)
	const served = new NewVersion();
	let told = 0;
	served.subscribe(() => told++);
	served.served();
	served.tookOver();
	served.tookOver();
	assert.equal(served.state, true);
	assert.equal(told, 1);
	// loaded past an active worker (Shift-reload): from the network, maybe
	// newer than it; a worker of the page's own build taking over isn't new
	const past = new NewVersion();
	past.loadedPast();
	past.tookOver(true);
	assert.equal(past.state, false);
	past.tookOver();
	assert.equal(past.state, true, 'once one took over, the next that doesn\'t say is new');
	for (const own of [false, undefined]) {
		const other = new NewVersion();
		other.loadedPast();
		other.tookOver(own);
		assert.equal(other.state, true, `another build, or it didn't say (${own})`);
	}
	// controlled when loaded by the version before, the page itself already
	// from the network after an upgrade: the new worker of its build isn't new
	const upgraded = new NewVersion();
	upgraded.served();
	upgraded.tookOver(true);
	assert.equal(upgraded.state, false);
	upgraded.tookOver(false);
	assert.equal(upgraded.state, true);
	// the first visit: a worker of another build than the page's is new
	const raced = new NewVersion();
	raced.tookOver(false);
	assert.equal(raced.state, true);
});
