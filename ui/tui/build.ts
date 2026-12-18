// Bundles the TUI to run on Node: dist/sewr.mjs, and the bundle it loads,
// dist/sewr-main.mjs
//
//   node build.ts [--plugin MODULE]... [--outfile FILE] [--single]
//
// Minified, with every dependency in it: nothing to install at run time.
// dist/sewr.mjs is a few lines that turn on Node's compile cache
// (module.enableCompileCache: the bundle's code compiled once and kept in
// the system's temp dir, a start some 25 ms quicker) and then import the
// bundle, which has to be compiled after that; without the cache (a Node
// without it, a temp dir that can't be written, NODE_DISABLE_COMPILE_CACHE
// set) it starts as before, quietly. undici, a third of the bundle and
// wanted only by -k, goes in a file of its own beside it
// (dist/undici.mjs), imported only then. --single makes the one file that
// stands alone instead, for sea.ts's executables: the bundle itself, no
// compile cache (an executable has none: sea.ts), undici in it (evaluated
// only for -k still).
//
// The catalogue's ids are compiled away as the web's build does
// (web/dev/i18n.ts, whose catalogue and compile this uses): each
// t('id', 'English', { … }) of core and the terminal whose English one id
// has is t`English${…}`, looked up by its English, and each
// protect(kind, text) is (text). The table of each
// compiled English's id is virtual:sewr-i18n-ids, imported only by
// another language (src/locale.ts's setLanguage). The build fails for
// what the web's fails for (an id with two Englishes, and the rest).
//
// The demo's recordings (--demo) go in it brotli-compressed, as base64 in
// place of src/demo-data.ts: unpacked and parsed only by sewr --demo.
//
// --plugin adds an esbuild plugin, for a dev build: MODULE's default
// export, a plugin or a function giving one. Its onLoad comes before the
// id compiling, so a file it loads keeps its ids. --outfile writes the
// start elsewhere, so a dev build leaves dist/sewr.mjs alone: the bundle
// goes beside it as NAME-main.mjs, and undici.mjs too; a copy of the
// outfile alone doesn't run (add --single for a bundle that stands
// alone). Relative paths are the caller's (pnpm's INIT_CWD under
// `pnpm -C tui build`).
import { build, type Plugin } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { compile, idsModule, singles, VIRTUAL } from '../web/dev/i18n.ts';
import { sewrDefines } from './sewr-floor.ts';

const { values: opts } = parseArgs({
	options: {
		plugin: { type: 'string', multiple: true, default: [] },
		outfile: { type: 'string' },
		single: { type: 'boolean', default: false },
	},
});

const cwd = process.env.INIT_CWD ?? process.cwd();
const plugins: Plugin[] = [];
for (const m of opts.plugin!) {
	const d = (await import(pathToFileURL(resolve(cwd, m)).href)).default;
	// a factory (async or not), or the plugin
	plugins.push(typeof d === 'function' ? await d() : d);
}

const outfile = opts.outfile ? resolve(cwd, opts.outfile) : join(import.meta.dirname, 'dist/sewr.mjs');
// the bundle: the outfile itself with --single, else beside the start
const bundle = opts.single ? outfile : join(dirname(outfile), `${basename(outfile).replace(/\.m?js$/, '')}-main.mjs`);
// bundled CommonJS dependencies call require()
const banner = "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);";

if (!opts.single) {
	plugins.unshift({
		name: 'undici-apart',
		setup(b) {
			b.onResolve({ filter: /^undici$/ }, () => ({ path: './undici.mjs', external: true }));
		},
	});
	await build({
		absWorkingDir: import.meta.dirname,
		stdin: { contents: "export { Agent, fetch } from 'undici';", resolveDir: import.meta.dirname, loader: 'js' },
		outfile: join(dirname(outfile), 'undici.mjs'),
		bundle: true,
		platform: 'node',
		format: 'esm',
		target: 'node22',
		banner: { js: banner },
		minify: true,
		legalComments: 'none',
		logLevel: 'warning',
	});
}

// each English one id has, which compiles (English to id)
const catalogue = singles();
if (catalogue.problems.length) throw new Error(`the catalogue's messages:\n${catalogue.problems.join('\n')}`);
const compiled = [join(import.meta.dirname, '../core/src'), join(import.meta.dirname, 'src')].map(d => d + sep);

await build({
	absWorkingDir: import.meta.dirname,
	entryPoints: ['src/main.tsx'],
	outfile: bundle,
	bundle: true,
	platform: 'node',
	format: 'esm',
	target: 'node22',
	jsx: 'automatic',
	banner: { js: opts.single ? `#!/usr/bin/env node\n${banner}` : banner },
	plugins: [{
		// Ink's React DevTools hook (DEV=true only) needs react-devtools-core,
		// which isn't installed: leave it out
		name: 'no-devtools',
		setup(b) {
			b.onResolve({ filter: /^\.\/devtools\.js$/ }, () => ({ path: 'devtools', namespace: 'empty' }));
			b.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: '' }));
		},
	}, {
		// the demo's recordings (src/demo-data.ts) in the bundle, compressed:
		// one file still, and a start without --demo doesn't parse them
		name: 'demo-data',
		setup(b) {
			b.onLoad({ filter: /[\\/]src[\\/]demo-data\.ts$/ }, () => {
				const json = JSON.stringify(JSON.parse(readFileSync(join(import.meta.dirname, '../core/src/demo/recorded.json'), 'utf8')));
				const packed = brotliCompressSync(json).toString('base64');
				return {
					loader: 'js',
					contents: `import { brotliDecompressSync } from 'node:zlib';\nexport const demoText = () => brotliDecompressSync(Buffer.from(${JSON.stringify(packed)}, 'base64')).toString('utf8');\n`,
				};
			});
		},
	}, ...plugins, {
		// the ids compiled away (web/dev/i18n.ts), and their table
		name: 'sewr-i18n',
		setup(b) {
			b.onResolve({ filter: /^virtual:sewr-i18n-ids$/ }, () => ({ path: VIRTUAL, namespace: 'sewr-i18n' }));
			b.onLoad({ filter: /.*/, namespace: 'sewr-i18n' }, () => ({ loader: 'js', contents: idsModule(catalogue.single) }));
			b.onLoad({ filter: /\.tsx?$/ }, ({ path }) => {
				if (!compiled.some(d => path.startsWith(d))) return undefined;
				const code = readFileSync(path, 'utf8');
				const out = /\bt\b/.test(code) ? compile(code, catalogue.single, path) : undefined;
				return out === undefined ? undefined : { contents: out, loader: path.endsWith('x') ? 'tsx' : 'ts' };
			});
		},
	}],
	define: { 'process.env.NODE_ENV': '"production"', ...sewrDefines() },
	minify: true,
	legalComments: 'none',
	logLevel: 'warning',
});

// the start: the compile cache on, then the bundle (compiled after that)
if (!opts.single) {
	writeFileSync(outfile, `#!/usr/bin/env node
// sewr: Node's compile cache on (the bundle's code kept compiled in the
// temp dir, a quicker start), quietly without it, then the bundle
import module from 'node:module';
try {
	module.enableCompileCache?.();
} catch {}
await import(${JSON.stringify(`./${basename(bundle)}`)});
`, { mode: 0o755 });
}
