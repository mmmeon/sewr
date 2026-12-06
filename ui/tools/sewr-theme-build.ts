// sewr-theme-build: a theme package's two files from its stylesheet, as
// sewr-web loads them (sewr.mk's theme packages install them).
//
//   node ui/tools/sewr-theme-build.ts src/NAME.css --label LABEL --out DIR
//
// writes DIR/NAME.css (the stylesheet as it is) and DIR/NAME.json, its
// listing: { label, bg: { light, dark } }, bg (the browser's bar) the
// stylesheet's --bg in `:root { … }` and in
// `:root[data-darkmode="true"] { … }`, each a rule of its own at the start
// of a line. Without either the build fails. It checks the stylesheet
// against the theme contract (api/theme.json) and warns about a class, a
// data-/aria- attribute or a data-state value it selects that the
// contract doesn't list, and an id: sewr-web may change those in any
// release. Nothing else fails. Needs Node 22.18 or later and nothing
// installed. ui/web/dev/themes.ts builds sewr's own themes with it.

import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { COLOUR } from '../core/src/styles.ts';
import { offSwitches } from '../core/src/theme-switches.ts';

const CONTRACT = resolve(import.meta.dirname, '../../api/theme.json');

export interface Theme {
	css: string;
	listing: { label: string; bg: { light: string; dark: string } };
	// files its stylesheet is made of (for the dev server to watch)
	sources: string[];
}

// The theme from its stylesheet (file), with its label; shown: how
// errors name the file.
export function buildTheme(file: string, label: string, shown = file): Theme {
	const css = readFileSync(file, 'utf8');
	const bgOf = (block: RegExp, scheme: string) => {
		const m = css.match(block)?.[1].match(/--bg:\s*([^;]+);/);
		if (!m) throw new Error(`${shown}: no --bg (${scheme})`);
		return m[1].trim();
	};
	const bg = {
		light: bgOf(/^:root\s*\{([^}]*)\}/m, 'light'),
		dark: bgOf(/^:root\[data-darkmode="true"\]\s*\{([^}]*)\}/m, 'dark'),
	};
	return { css, listing: { label, bg }, sources: [file] };
}

export interface Contract {
	classes: string[];
	attributes: string[];
	states: string[];
}

export const readContract = (): Contract => JSON.parse(readFileSync(CONTRACT, 'utf8'));

// What a stylesheet selects that looks like the contract's but isn't in it:
// classes, data-*/aria-* attributes, data-state's values, and ids. Each
// once, in the order first met.
export function offContract(css: string, contract: Contract): string[] {
	const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
	// each selector: the text before a {, not an at-rule's
	const raw = [...text.matchAll(/([^{};]+)\{/g)].map(m => m[1].trim()).filter(s => !s.startsWith('@'));
	const out = new Set<string>();
	for (const s of raw) {
		// (a string in a selector, [data-x="a.b"], has no classes or ids)
		const bare = s.replace(/"[^"]*"|'[^']*'/g, '""');
		for (const m of bare.matchAll(/\.(-?[_a-zA-Z][\w-]*)/g)) if (!contract.classes.includes(m[1])) out.add(`.${m[1]}`);
		for (const m of bare.matchAll(/#(-?[_a-zA-Z][\w-]*)/g)) out.add(`#${m[1]}`);
		for (const m of s.matchAll(/\[\s*((?:data|aria)-[\w-]+)\s*(?:[~|^$*]?=\s*("[^"]*"|'[^']*'|[^\]\s]+))?/g)) {
			if (!contract.attributes.includes(m[1])) out.add(`[${m[1]}]`);
			else if (m[1] === 'data-state' && m[2] !== undefined) {
				for (const v of m[2].replace(/^["']|["']$/g, '').split(/\s+/).filter(Boolean)) if (!contract.states.includes(v)) out.add(`[data-state="${v}"]`);
			}
		}
	}
	return [...out];
}

// the files, written
export function writeTheme(dir: string, name: string, t: Theme): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, `${name}.css`), t.css);
	writeFileSync(join(dir, `${name}.json`), JSON.stringify(t.listing) + '\n');
}

// what sewr-web would make of the name and colours otherwise (core's styles.ts)
export function listingWarnings(name: string, t: Theme): string[] {
	const out: string[] = [];
	if (!/^[a-z0-9][a-z0-9-]*$/.test(name) || name === 'index') out.push(`“${name}” isn't a theme name sewr-web lists: a-z or 0-9 first, then a-z 0-9 -, not index`);
	for (const [k, c] of Object.entries(t.listing.bg)) if (!COLOUR.test(c)) out.push(`--bg (${k}) “${c}” isn't a #hex colour or a colour function without var(): the browser's bar keeps sewr's`);
	return out;
}

function main(argv: string[]): number {
	const usage = 'usage: node sewr-theme-build.ts src/NAME.css --label LABEL --out DIR';
	let label: string | undefined, out: string | undefined;
	const files: string[] = [];
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === '--label') label = argv[++i];
		else if (argv[i] === '--out') out = argv[++i];
		else if (argv[i] === '-h' || argv[i] === '--help') return console.log(usage), 0;
		else if (argv[i].startsWith('-')) return console.error(usage), 2;
		else files.push(argv[i]);
	}
	if (files.length !== 1 || !label || !out || !files[0].endsWith('.css')) return console.error(usage), 2;
	const [file] = files;
	const name = basename(file, '.css');
	let t: Theme;
	try {
		t = buildTheme(file, label);
	} catch (e) {
		console.error((e as Error).message);
		return 1;
	}
	for (const w of listingWarnings(name, t)) console.error(`warning: ${file}: ${w}`);
	for (const s of offContract(t.css, readContract())) console.error(`warning: ${file}: ${s} isn't in the theme contract (api/theme.json): sewr-web may change it in any release`);
	for (const s of offSwitches(t.css)) console.error(`warning: ${file}: ${s} isn't a value sewr-web has for it (api/theme.json's switches): the first is used`);
	writeTheme(out, name, t);
	console.log(`${join(out, `${name}.css`)}: ${t.css.length} bytes`);
	return 0;
}

// run as a script (by any path), not imported
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) process.exitCode = main(process.argv.slice(2));
