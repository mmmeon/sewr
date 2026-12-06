// What the web build costs to load: every file's size (raw, gzip, brotli),
// the first load (as the service worker's list marks it), what loads
// right after sign-in (vite.config.ts's second budget), and with a
// sourcemap (`vite build --sourcemap`) the first-load JavaScript's bytes
// by source file.
//
//   node web/dev/size.ts [DIR] [--sources N]
//
// DIR is the build (../packages/sewr-web/htdocs/ui by default). Nothing is sent
// anywhere; it only reads the files.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { brotliCompressSync, gzipSync, constants } from 'node:zlib';
import { afterSignInFiles, walk } from './files.ts';

const args = process.argv.slice(2);
const flag = (name: string) => {
	const i = args.indexOf(name);
	if (i < 0) return undefined;
	const v = args[i + 1];
	args.splice(i, 2);
	return v;
};
const sourcesN = Number(flag('--sources') ?? 30);
const dir = resolve(args[0] ?? join(import.meta.dirname, '../../../packages/sewr-web/htdocs/ui'));

const files = walk(dir).filter(f => !f.endsWith('.map')).sort();

interface Size { raw: number; gz: number; br: number }
const sizeOf = (f: string): Size => {
	const b = readFileSync(join(dir, f));
	return {
		raw: b.length,
		gz: gzipSync(b, { level: 9 }).length,
		br: brotliCompressSync(b, { params: { [constants.BROTLI_PARAM_QUALITY]: 11 } }).length,
	};
};
const sizes = new Map(files.map(f => [f, sizeOf(f)]));
const kb = (n: number) => (n / 1000).toFixed(1).padStart(7);
const sum = (fs: Iterable<string>) => {
	const t = { raw: 0, gz: 0, br: 0 };
	for (const f of fs) {
		const s = sizes.get(f)!;
		t.raw += s.raw; t.gz += s.gz; t.br += s.br;
	}
	return t;
};
const line = (name: string, s: Size) => `${kb(s.raw)} ${kb(s.gz)} ${kb(s.br)}  ${name}`;

// the first load: the files the worker's list marks first (vite.config.ts,
// core's firstLoadFiles), which it keeps when it installs; the page
// itself fetches them all but the manifest's icons (those an install does)
const sw = readFileSync(join(dir, 'sw.js'), 'utf8');
const first = new Set([...sw.matchAll(/\{"?url"?:\s*["`]([^"`]+)["`],\s*"?integrity"?:\s*["`][^"`]+["`],\s*"?first"?:\s*(?:!0|true)\}/g)].map(m => m[1]));
if (!first.size) throw new Error(`${dir}/sw.js marks no first-load files`);
const icons = new Set((JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')).icons ?? []).map((i: { src: string }) => i.src.replace(/^\.\//, '')));
const page = [...first].filter(f => f === 'icon.svg' || !icons.has(f)); // icon.svg: index.html's too

console.log('    raw    gzip  brotli  (kB) file');
for (const f of files) console.log(line(`${first.has(f) ? '* ' : '  '}${f}`, sizes.get(f)!));
console.log(line(`the page's first load (${page.length} files: * but the manifest's PNG icons)`, sum(page)));
console.log(line('first load JavaScript', sum(page.filter(f => f.endsWith('.js')))));
const after = afterSignInFiles(page.filter(f => f.endsWith('.js')), f => readFileSync(join(dir, f), 'utf8'));
console.log(line(`after sign-in, the admin Overview without extensions (${after.files.size} files)`, sum(after.files)));
if (after.missing.length) console.log(`        (no chunk named ${after.missing.join(', ')}: not counted)`);
console.log(line(`the worker's install (* : ${first.size} files)`, sum(first)));
console.log(line('first visit with the worker (each once, sw.js too)', sum([...first, 'sw.js'])));

// the first-load scripts by source, from their sourcemaps
const bySource = new Map<string, number>();
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const vlq = (s: string) => {
	const r: number[] = [];
	let v = 0, sh = 0;
	for (const c of s) {
		const d = B64.indexOf(c);
		v += (d & 31) << sh;
		if (d & 32) sh += 5;
		else { r.push(v & 1 ? -(v >> 1) : v >> 1); v = 0; sh = 0; }
	}
	return r;
};
let mapped = false;
for (const f of page) {
	if (!f.endsWith('.js') || !existsSync(join(dir, `${f}.map`))) continue;
	mapped = true;
	const lines = readFileSync(join(dir, f), 'utf8').split('\n');
	const map = JSON.parse(readFileSync(join(dir, `${f}.map`), 'utf8')) as { sources: string[]; mappings: string };
	let src = 0;
	map.mappings.split(';').forEach((ln, li) => {
		const segs = ln ? ln.split(',').map(vlq) : [];
		const text = lines[li] ?? '';
		let col = 0;
		segs.forEach((s, i) => {
			col += s[0];
			if (s.length > 1) src += s[1];
			const end = i + 1 < segs.length ? col + segs[i + 1][0] : text.length;
			const k = s.length > 1 ? map.sources[src].replace(/.*node_modules\/\.pnpm\/[^/]+\/node_modules\//, 'npm:').replace(/^(\.\.\/)+/, '').replace(/^.*?\/ui\//, '') : '(unmapped)';
			bySource.set(k, (bySource.get(k) ?? 0) + Buffer.byteLength(text.slice(col, end)));
		});
	});
}
if (mapped) {
	console.log('\nfirst-load JavaScript by source (raw bytes, minified):');
	for (const [k, v] of [...bySource].sort((a, b) => b[1] - a[1]).slice(0, sourcesN)) console.log(`${kb(v)}  ${k}`);
}
