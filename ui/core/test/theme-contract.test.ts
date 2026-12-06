// What a theme may rely on in sewr-web's markup (ui/README.md, "The theme
// contract"), as a static scan of the source: every class, hook and
// variable the contract names (tools/theme-contract.ts, the one list) is
// still in web/src, the README still names it, and api/theme.json is made
// from the list. Not a check of what a rule does, only that a name a
// theme selects by hasn't gone.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SWITCHES } from '../src/theme-switches.ts';
import { ATTRIBUTES, CLASSES, DECLARED, SET, STATES, THEME_FILE, themeJson } from '../../tools/theme-contract.ts';

const repo = new URL('../../../', import.meta.url).pathname;
const web = join(repo, 'ui/web/src');

// source without its comments, so a name left in one doesn't count (a //
// comment: after space or a bracket, so not the one in a URL)
const uncommented = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[\s;,{}()])\/\/.*$/gm, '$1');
const sources = new Map(readdirSync(web, { recursive: true, encoding: 'utf8' })
	.filter(f => /\.tsx?$/.test(f))
	.map(f => [f, uncommented(readFileSync(join(web, f), 'utf8'))]));
const markup = [...sources.values()].join('\n');
const base = uncommented(readFileSync(join(web, 'base.css'), 'utf8'));
const reference = uncommented(readFileSync(join(repo, 'packages/sewr-theme-reference/src/reference.css'), 'utf8'));
const readme = readFileSync(join(repo, 'ui/README.md'), 'utf8');
const section = readme.match(/^## The theme contract\n([\s\S]*?)^## /m)?.[1] ?? '';

// the text inside the {…} that opens at s[i]
function braced(s: string, i: number): string {
	for (let j = i, depth = 0; j < s.length; j++) {
		if (s[j] === '{') depth++;
		else if (s[j] === '}' && --depth === 0) return s.slice(i + 1, j);
	}
	return '';
}
// the strings in an expression, those inside a template's ${…} too
function strings(expr: string): string[] {
	return [...expr.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g)].flatMap(m => m[3] !== undefined ? [m[3], ...strings(m[3])] : [m[1] ?? m[2]]);
}
// every value an attribute is given in the markup: its string, or the strings of its expression
function values(attribute: string): Set<string> {
	const found: string[] = [];
	for (const m of markup.matchAll(new RegExp(`(?<![\\w-])${attribute}=("[^"]*"|\\{)`, 'g'))) {
		found.push(...m[1] === '{' ? strings(braced(markup, m.index + m[0].length - 1)) : [m[1].slice(1, -1)]);
	}
	return new Set(found.flatMap(v => v.split(/\s+/)));
}
// whether the markup sets an attribute: written out, or through dataset or setAttribute
const sets = (a: string) => new RegExp(`(?<![\\w-])${a}=|dataset\\.${a.replace(/^data-/, '')}\\b|setAttribute\\(['"]${a}['"]`).test(markup);
// the classes reference.css selects (the text before each {, but not an at-rule's)
const selected = new Set([...reference.matchAll(/([^{}]+)\{/g)].map(m => m[1]).filter(p => !p.trim().startsWith('@'))
	.flatMap(p => [...p.matchAll(/\.([a-z][\w-]*)/g)].map(m => m[1])));

test('theme contract: api/theme.json is made from the list', () => {
	assert.ok(readFileSync(THEME_FILE, 'utf8') === themeJson(), 'api/theme.json is not current: run node ui/tools/theme-contract.ts');
	const file = JSON.parse(readFileSync(THEME_FILE, 'utf8'));
	assert.equal(file.classes.length, CLASSES.length);
	assert.equal(file.variables.set.length, SET.length);
});

test('theme contract: the README section is there and names every class, hook and variable', () => {
	assert.ok(section.length > 500, 'ui/README.md has no "The theme contract" section');
	// (the series are named as a range, `--series-1` to `--series-8`)
	const named = (n: string) => new RegExp(`${n.replace(/[.]/g, '\\.')}(?![\\w-])`).test(section);
	const names = [...CLASSES.map(c => `.${c}`), ...ATTRIBUTES, ...STATES.map(v => `\`${v}\``), ...[...DECLARED, ...SET.map(([v]) => v)]
		.filter(v => !/^series-[2-7]$/.test(v)).map(v => `--${v}`)];
	assert.deepEqual(names.filter(n => !named(n)), []);
	assert.deepEqual(Object.keys(SWITCHES).map(n => `--${n}`).filter(n => !named(n)), []);
});

test('theme contract: every class is still in a class attribute of the markup', () => {
	const given = values('class');
	assert.deepEqual(CLASSES.filter(c => !given.has(c)), []);
});

test('theme contract: every class the reference theme selects is in the contract', () => {
	assert.ok(selected.size > 20, 'no classes found in reference.css');
	assert.deepEqual([...selected].filter(c => !CLASSES.includes(c)), []);
});

test('theme contract: every attribute is still set, by the markup or through dataset', () => {
	assert.deepEqual(ATTRIBUTES.filter(a => !sets(a)), []);
});

test('theme contract: data-state is still given each of its values', () => {
	const given = values('data-state');
	assert.deepEqual(STATES.filter(v => !given.has(v)), []);
});

test('theme contract: the variables base.css declares are still declared, the ones the page sets still set and read (by base or the reference theme)', () => {
	assert.deepEqual(DECLARED.filter(v => !new RegExp(`--${v}:`).test(base)), []);
	for (const [v, file] of SET) {
		assert.ok(sources.get(file)?.includes(`--${v}`), `${file} no longer sets --${v}`);
		assert.ok((base + reference).includes(`var(--${v}`), `neither base.css nor reference.css reads --${v}`);
	}
});

test('theme contract: the page title hides by a rule of its own, which sets back what hides it', () => {
	const rule = base.match(/\.page-title\s*\{([^}]*)\}/)?.[1] ?? '';
	for (const p of ['position', 'width', 'height', 'overflow', 'clip-path', 'white-space']) assert.match(rule, new RegExp(`(^|[\\s;])${p}:`), p);
	assert.ok(section.includes('clip-path'), 'the README says how to show it');
});

test('theme contract: the page column is a size container named main, which base and the README say', () => {
	assert.match(base, /\.main\s*\{[^}]*container:\s*main\s*\/\s*inline-size/);
	assert.ok(base.includes('@container main ('), 'base.css no longer queries it');
	assert.ok(section.includes('@container main'), 'the README says a theme may query it');
});

test('theme contract: the sidebar or the bar is decided by measuring the theme\'s grid, not by a viewport width', () => {
	assert.ok(!/max-width:\s*800px/.test(base + reference), 'a viewport query for the bar is back');
	// base is one column: the sidebar and the bar are the reference theme's
	assert.ok(!/data-nav="rail"|var\(--page-min|var\(--rail-max/.test(base), 'base.css lays out a sidebar again');
	// the bar's toggle works by base.css, whatever theme lays the bar out
	assert.match(base, /\[data-nav="bar"\] \.site-header:not\(:has\(\.menu-toggle :checked\)\) \.menu\s*\{\s*display:\s*none/);
	assert.match(reference, /\.layout\[data-nav="rail"\]/);
	assert.ok(reference.includes('var(--page-min') && reference.includes('var(--rail-max'), 'reference.css no longer reads --page-min and --rail-max');
	const hook = sources.get('nav-mode.ts') ?? '';
	assert.ok(hook.includes("'rail'") && hook.includes("'bar'") && hook.includes('navFits'), 'nav-mode.ts no longer sets data-nav');
	// measured on a copy that is a sidebar (so a rule by [data-nav="rail"] reaches it), never by
	// making the live layout one for a moment. A static check: it catches these plain forms, not every way
	assert.ok(hook.includes('cloneNode') && hook.includes("probe.dataset.nav = 'rail'") && !/\bel\.dataset\.nav\s*=\s*'rail'/.test(hook), 'nav-mode.ts measures the live layout, or a copy that is no sidebar');
	// paper is a theme's bar: nav-mode.ts sets data-nav while printing (where a theme lays one out), so no
	// stylesheet lays paper out on its own
	assert.ok(hook.includes("'beforeprint'") && hook.includes("'afterprint'") && /printing && measured \? 'bar'/.test(hook), 'nav-mode.ts no longer makes paper the bar');
	assert.ok(!/@media[^{]*\b(max|min)-width/.test(base + reference), 'a viewport width query is back: the page column is @container main');
	for (const file of ['shell.tsx', 'screens/login.tsx']) assert.ok(sources.get(file)?.includes('useNavMode('), `${file} no longer runs the hook`);
	// and the element it measures is the layout: its tag holds the ref the hook is given
	for (const file of ['shell.tsx', 'screens/login.tsx']) {
		const tag = sources.get(file)?.match(/<\w+\s[^<>]*\bclass="[^"]*\blayout\b[^"]*"[^<>]*>/)?.[0] ?? '';
		assert.match(tag, /\bref=\{layout\}/, `${file}: the .layout element doesn't have the ref the hook measures`);
		assert.match(sources.get(file) ?? '', /useNavMode\(layout\)/, `${file}: the hook isn't given that ref`);
	}
});
