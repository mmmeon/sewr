import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { build, defineConfig, type Plugin } from 'vite';
import { firstLoadFiles } from '../core/src/pwa.ts';
import { shellBootScript, shellBootTemplates } from '../core/src/shell-boot.ts';
import { styleBootScript } from '../core/src/styles.ts';
import { THEME_BG, themeBootScript } from '../core/src/theme.ts';
import { afterSignInFiles, walk } from './dev/files.ts';
import { i18n } from './dev/i18n.ts';
import { searchIndex } from './dev/search-index.ts';
import { THEMES } from './dev/themes.ts';

// `pnpm dev` proxies /ubus to this: the dev container by default, or a
// router, e.g. SEWR_TARGET=https://192.0.2.1 (self-signed certs accepted)
const target = process.env.SEWR_TARGET ?? 'http://127.0.0.1:8188';

// The colour scheme before the page paints, and the browser's bar colour
// per scheme, from core/src/theme.ts (the page uses the same values).
function themeHead(): Plugin {
	return {
		name: 'sewr-theme-head',
		transformIndexHtml: () => [
			{ tag: 'meta', attrs: { name: 'theme-color', content: THEME_BG.light, media: '(prefers-color-scheme: light)', 'data-scheme': 'light' }, injectTo: 'head' },
			{ tag: 'meta', attrs: { name: 'theme-color', content: THEME_BG.dark, media: '(prefers-color-scheme: dark)', 'data-scheme': 'dark' }, injectTo: 'head' },
			// first in <head>, before the stylesheets: nothing paints before it
			{ tag: 'script', children: themeBootScript(), injectTo: 'head-prepend' },
		],
	};
}

// The theme before the page paints: a script after the stylesheet (a
// theme's comes after base's) that links the remembered one (core's
// styleBootScript). Run after vite's own changes to the page, which put
// the stylesheet in.
function styleHead(): Plugin {
	return {
		name: 'sewr-style-head',
		transformIndexHtml: {
			order: 'post',
			handler: () => [{ tag: 'script', children: styleBootScript(), injectTo: 'head' }],
		},
	};
}

// The layout before the app's script runs (core's shell-boot.ts): the
// shell's and the sign-in page's frames as templates after #app, then the
// script that puts one in it, at the end of the body so the stylesheets
// are in when it runs (a script waits for them). Inline, so it's no file
// of the first load's JavaScript (FIRST_LOAD_JS_BUDGET) but bytes of
// index.html. Not in `pnpm dev`, where the stylesheet comes with the
// app's script.
function shellBoot(): Plugin {
	const app = '<div id="app"></div>';
	return {
		name: 'sewr-shell-boot',
		apply: 'build',
		transformIndexHtml(html) {
			if (!html.includes(app)) throw new Error(`index.html has no ${app} for the shell's frame`);
			return html.replace(app, () => `${app}\n\t${shellBootTemplates()}\n\t<script>${shellBootScript()}</script>`);
		},
	};
}

// `pnpm dev`: the themes as their packages install them (dev/themes.ts),
// themes/NAME.css and themes/index.json, made anew on each request
function devThemes(): Plugin {
	return {
		name: 'sewr-dev-themes',
		apply: 'serve',
		configureServer(server) {
			server.middlewares.use((req, res, next) => {
				const m = req.url?.match(/^\/themes\/([a-z0-9-]+)\.(css|json)$/);
				if (!m) return next();
				const [, name, ext] = m;
				let body: string | undefined;
				if (name === 'index' && ext === 'json') body = JSON.stringify(Object.fromEntries(Object.entries(THEMES).map(([n, t]) => [n, t().listing])));
				else if (THEMES[name]) body = ext === 'css' ? THEMES[name]().css : JSON.stringify(THEMES[name]().listing);
				if (body === undefined) return next();
				res.setHeader('content-type', ext === 'css' ? 'text/css' : 'application/json');
				res.end(body);
			});
		},
	};
}

// The service worker (src/sw.ts), built after the app as a script of its
// own (sw.js, no imports: a classic worker, as every browser runs one),
// with the list of the files it keeps (all the build wrote but itself),
// each with its SRI hash, so a file of another build (an install half
// done, a page's chunk fetched later) is refused; those the first page
// load fetches (core's firstLoadFiles) marked first: the worker keeps them
// when it installs, the others once they're fetched. And a version, a
// hash of that list, so any change of the build is a new version. The
// list is made once, from the files as written. Not in `pnpm dev`.
function serviceWorker(): Plugin {
	let outDir = '';
	// each script's static imports, by path
	const imports: Record<string, string[]> = {};
	return {
		name: 'sewr-service-worker',
		apply: 'build',
		configResolved(c) {
			outDir = resolve(c.root, c.build.outDir);
		},
		generateBundle(_, bundle) {
			for (const c of Object.values(bundle)) if (c.type === 'chunk') imports[c.fileName] = c.imports;
		},
		async closeBundle() {
			// the build failed (and says why): no worker for half a build
			if (!existsSync(join(outDir, 'index.html'))) return;
			const all = walk(outDir).filter(f => f !== 'sw.js' && !f.endsWith('.map')).sort();
			const manifest = existsSync(join(outDir, 'manifest.json')) ? readFileSync(join(outDir, 'manifest.json'), 'utf8') : undefined;
			const first = firstLoadFiles(readFileSync(join(outDir, 'index.html'), 'utf8'), imports, new Set(all), manifest);
			const files = all.map(url => ({
				url,
				integrity: `sha384-${createHash('sha384').update(readFileSync(join(outDir, url))).digest('base64')}`,
				...(first.has(url) ? { first: true } : {}),
			}));
			const version = createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 16);
			await build({
				configFile: false,
				logLevel: 'warn',
				publicDir: false,
				define: { __FILES__: JSON.stringify(files), __VERSION__: JSON.stringify(version) },
				build: {
					outDir,
					emptyOutDir: false,
					copyPublicDir: false,
					lib: { entry: resolve(import.meta.dirname, 'src/sw.ts'), formats: ['iife'], name: 'sewrServiceWorker', fileName: () => 'sw.js' },
				},
			});
		},
	};
}

// The core modules the first page load (the entry and its static imports)
// may carry: what the shell, the sign-in page, the pending-changes bar
// and the overview need. Any other core module's code in it fails the
// build: a page's export imported by the shell or the overview brings its
// whole module along (a module goes into one chunk), so such a small
// export lives in a module of its own (page-access.ts, packages-common.ts),
// and one used only sometimes loads when it's needed (apply-notes.ts, views/apply-message.ts,
// ext.ts, views/status-cards.ts). A module the first load needs is added here. And the
// first load's JavaScript stays under a budget, in raw bytes: that's what
// the browser parses and runs, which on a router's slow clients costs
// more than the transfer (gzip, about a third of it, follows the raw
// size). `node web/dev/size.ts` says what's in it. The same holds for the
// client's modules (../client, core's protocol layer): FIRST_LOAD_CLIENT.
const FIRST_LOAD_CORE = new Set([
	'access', 'announce', 'changes', 'client', 'controllers', 'edit-lock', 'errors', 'format', 'hooks', 'i18n', 'index', 'intl', 'locale', 'ip', 'leases', 'load', 'menu-groups', 'notices', 'overview',
	'packages-common', 'page-access', 'page-cache', 'pages', 'preload', 'reload', 'session-acl', 'shared-load', 'shell-boot', 'snapshot', 'startup', 'theme', 'theme-switches',
	'views/changes', 'views/common', 'views/ext-recheck', 'views/leases', 'views/overview', 'views/slot-hook', 'wifi',
].map(m => resolve(import.meta.dirname, `../core/src/${m}.ts`)));
const FIRST_LOAD_CLIENT = new Set([
	'access', 'backoff', 'changes', 'errors', 'index', 'load', 'poller', 'store', 'ubus', 'uci',
].map(m => resolve(import.meta.dirname, `../client/src/${m}.ts`)));
const CORE = resolve(import.meta.dirname, '../core/src') + '/';
const CLIENT = resolve(import.meta.dirname, '../client/src') + '/';
// bytes, minified, uncompressed (see above). Raised from 136,000 for
// outside tools' rollbacks in the bar (docs/external-tools.md, A2) and the
// message catalogue (docs/i18n.md), then from 149,000 for an apply refused
// for an outside tool said as one message (core's changes.ts), then from
// 150,000 for the client's merge of the same moment's calls into one
// request (UbusOptions.merge, core's apartCall): uhttpd before 2026-08
// ends each reply on a reused connection some 40 ms late. Then from
// 151,000 for the menu a narrow window gets and the pages' groups as the
// login has them (tab-bar.tsx, core's menu-groups.ts): the first paint's.
const FIRST_LOAD_JS_BUDGET = 158_000;
// What the admin Overview loads right after sign-in with no extensions
// (dev/files.ts, afterSignInFiles: the session job, the tiles, Health's
// count, the drift card, the theme), in raw bytes as above: a page's export
// imported by one of them brings that page's chunk along (as a page's
// does into the first load), so it lives in a module of its own
// (package-job.ts, firmware-common.ts) and the page loads when it's opened.
// Raised from 115,000 for the notices of outside tools' rollbacks and of
// an apply a restart left unconfirmed (external.ts, unconfirmed.ts), which
// the router's notices need from sign-in.
const AFTER_SIGN_IN_JS_BUDGET = 130_000;

function firstLoadGuard(): Plugin {
	// the first load's files, from generateBundle, measured as written: the
	// chunks' code there lacks what Vite's own later steps add (the preload
	// map, __vite__mapDeps, and the dynamic imports' lists, some 4 kB)
	let firstFiles: string[] = [];
	return {
		name: 'sewr-first-load-guard',
		apply: 'build',
		generateBundle(_, bundle) {
			const chunks = Object.values(bundle).filter(c => c.type === 'chunk');
			const first = new Set(chunks.filter(c => c.isEntry));
			for (const c of first) for (const f of c.imports) first.add(chunks.find(x => x.fileName === f)!);
			// modules with code in the chunk (a barrel's re-exports have none)
			const others = [...first].flatMap(c => Object.entries(c.modules)
				.filter(([id, m]) => m.renderedLength > 0 && ((id.startsWith(CORE) && !FIRST_LOAD_CORE.has(id)) || (id.startsWith(CLIENT) && !FIRST_LOAD_CLIENT.has(id))))
				.map(([id]) => `${relative(resolve(CORE, '../..'), id)} (in ${c.fileName})`));
			if (others.length) this.error(`the first page load carries core or client modules not on its lists (FIRST_LOAD_CORE, FIRST_LOAD_CLIENT): ${others.join(', ')}`);
			firstFiles = [...first].map(c => c.fileName);
		},
		writeBundle(options) {
			const bytes = (fs: Iterable<string>) => [...fs].reduce((n, f) => n + statSync(join(options.dir!, f)).size, 0);
			const size = bytes(firstFiles);
			if (size > FIRST_LOAD_JS_BUDGET) this.error(`the first page load's JavaScript is ${size} bytes, over the budget of ${FIRST_LOAD_JS_BUDGET}`);
			const after = afterSignInFiles(firstFiles, f => readFileSync(join(options.dir!, f), 'utf8'));
			if (after.missing.length) this.error(`no chunk named ${after.missing.join(', ')} among the first load's dynamic imports (dev/files.ts, AFTER_SIGN_IN)`);
			const afterSize = bytes(after.files);
			if (afterSize > AFTER_SIGN_IN_JS_BUDGET) this.error(`the JavaScript loaded after sign-in is ${afterSize} bytes in ${after.files.size} files, over the budget of ${AFTER_SIGN_IN_JS_BUDGET}`);
		},
	};
}

export default defineConfig({
	// served from /www/ui/ on the router
	base: './',
	plugins: [i18n(), searchIndex(), themeHead(), styleHead(), shellBoot(), devThemes(), firstLoadGuard(), serviceWorker()],
	build: {
		// the OpenWrt package installs this directory as /www/ui
		outDir: '../../packages/sewr-web/htdocs/ui',
		emptyOutDir: true,
		modulePreload: { polyfill: false },
		rolldownOptions: {
			output: {
				// what the first page needs (the shell, the overview, the
				// core they use) in one chunk besides the entry, not a chunk
				// per core module the lazily loaded pages share with it. And
				// what every session loads once it's signed in, the session
				// job and all it imports (the router's notices, Health's
				// checks, the drift check: some 90 kB), in one chunk, not
				// some twenty (round trips to uhttpd); the theme apart with
				// its core, as it loads before signing in (its group first,
				// so the session's doesn't take theme.ts and styles.ts). A
				// group's name is its chunk's, which AFTER_SIGN_IN finds it by
				codeSplitting: {
					groups: [
						{ name: 'shell', tags: ['$initial'] },
						{ name: 'theme', test: id => id === resolve(import.meta.dirname, 'src/theme.tsx') },
						{ name: 'session-job', test: id => id === resolve(import.meta.dirname, 'src/session-job.tsx') },
					],
				},
			},
		},
	},
	server: {
		proxy: {
			'/ubus': { target, changeOrigin: true, secure: false },
		},
	},
});
