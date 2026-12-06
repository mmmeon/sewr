// The web's markup in another language (docs/i18n.md, Step 10 (e) as
// built): a JSX text or a shown attribute (aria-label, title, placeholder,
// alt, data-label) written as an English literal, a string or a template
// (`{'…'}`, `{`…`}`), never goes through the
// catalogue. The terminal's i18n-leaks test looks at what's drawn; this
// looks at the web's source, where such text is plain to see.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { parseSource } from '../../web/dev/i18n.ts';

const WEB = resolve(import.meta.dirname, '../../web/src');
const SHOWN = new Set(['aria-label', 'aria-description', 'title', 'placeholder', 'alt', 'data-label']);
const WORD = /\b[A-Za-z][a-z]{2,}\b/;

const sources = (dir: string): string[] => readdirSync(dir).flatMap(f => {
	const p = join(dir, f);
	return statSync(p).isDirectory() ? sources(p) : f.endsWith('.tsx') ? [p] : [];
});

type N = { type: string; start: number; [k: string]: unknown };
function walk(node: unknown, f: (n: N) => void) {
	if (!node || typeof node !== 'object') return;
	if (Array.isArray(node)) return node.forEach(n => walk(n, f));
	const n = node as N;
	if (typeof n.type === 'string') f(n);
	for (const k in n) if (k !== 'type') walk(n[k], f);
}

// a string literal's or a template's own text, if it has a word in it
function written(v: N | null | undefined): string | undefined {
	if (v?.type === 'Literal' && typeof v.value === 'string') return WORD.test(v.value) ? v.value : undefined;
	if (v?.type === 'TemplateLiteral') {
		const text = (v.quasis as { value: { cooked: string } }[]).map(q => q.value.cooked).join('…');
		return WORD.test(text) ? text : undefined;
	}
	return undefined;
}

test('the web\'s JSX: no English text or shown attribute written as a literal', () => {
	const found: string[] = [];
	for (const file of sources(WEB)) {
		const code = readFileSync(file, 'utf8');
		const at = (n: N) => `${file.slice(WEB.length + 1)}:${code.slice(0, n.start).split('\n').length}`;
		walk(parseSource(code, file), n => {
			if (n.type === 'JSXText' && WORD.test(String(n.value))) found.push(`${at(n)}: ${String(n.value).trim()}`);
			// a child {'…'} or {`…`}
			if (n.type === 'JSXElement' || n.type === 'JSXFragment')
				for (const c of n.children as N[]) if (c.type === 'JSXExpressionContainer' && written(c.expression as N)) found.push(`${at(c)}: {${written(c.expression as N)}}`);
			if (n.type === 'JSXAttribute') {
				const name = (n.name as { name?: string }).name ?? '';
				const v = n.value as N | null;
				const text = v?.type === 'JSXExpressionContainer' ? written(v.expression as N) : written(v);
				if (SHOWN.has(name) && text) found.push(`${at(n)}: ${name}="${text}"`);
			}
		});
	}
	assert.deepEqual(found, []);
});
