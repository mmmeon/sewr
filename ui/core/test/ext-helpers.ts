// Definitions for the tests: a page written as one object (title, blocks,
// form beside sources and buttons) made a definition of format 2 with one
// `menu` contribution, and what the checker makes of one.
import assert from 'node:assert/strict';
import { checkDefinition } from '../src/ext.ts';
import type { PluginPage } from '../src/plugin-page.ts';

const PAGE_KEYS = ['title', 'intro', 'group', 'order', 'blocks', 'form', 'sub', 'when'];

// { sewr, id, title, blocks, sources, … } as format 2: the page's keys in
// one menu contribution, the rest where they were (an unknown key too)
export function v2(def: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = { sewr: 2 };
	const page: Record<string, unknown> = { slot: 'menu' };
	for (const [k, v] of Object.entries(def)) {
		if (k === 'sewr') continue;
		if (PAGE_KEYS.includes(k)) page[k] = v;
		else out[k] = v;
	}
	out.contribute = [page];
	if (def.sewr !== undefined && def.sewr !== 1) out.sewr = def.sewr;
	return out;
}

// what the checker makes of a definition's text: refused, its first
// contribution left out, or its page
export function outcome(file: string, text: string): { refused: string } | { left: string } | { page: PluginPage } {
	let json: unknown;
	try {
		json = JSON.parse(text);
	} catch (e) {
		return { refused: `not JSON: ${(e as Error).message}` };
	}
	const r = checkDefinition(file, json);
	if (!r.ok) return { refused: r.error };
	const c = r.def.contributions[0];
	return c.left ? { left: c.left } : { page: c.value as PluginPage };
}

const text = (def: unknown) => (typeof def === 'string' ? def : JSON.stringify(def));

// the page a definition (text, or an object) makes; fails if it's refused or left out
export function menuPage(file: string, def: unknown): PluginPage {
	const r = outcome(file, text(def));
	if (!('page' in r)) assert.fail(JSON.stringify(r));
	return r.page;
}

export function refused(file: string, def: unknown, why: RegExp) {
	const r = outcome(file, text(def));
	assert.ok('refused' in r, `${file} should be refused (${why}): ${JSON.stringify(r).slice(0, 200)}`);
	assert.match(r.refused, why);
}

export function leftOut(file: string, def: unknown, why: RegExp) {
	const r = outcome(file, text(def));
	assert.ok('left' in r, `${file}'s page should be left out (${why}): ${JSON.stringify(r).slice(0, 200)}`);
	assert.match(r.left, why);
}

// a page's definition text (format 2, or written as one page: v2) as the
// checker takes it: its page, or why it's refused or left out
export function parsePage(file: string, text: string): { ok: true; page: PluginPage } | { ok: false; error: string } {
	let t = text;
	try {
		const j = JSON.parse(text);
		if (j && typeof j === 'object' && !Array.isArray(j) && j.sewr !== 2 && !j.contribute) t = JSON.stringify(v2(j));
	} catch {
		// refused as it is
	}
	const r = outcome(file, t);
	return 'page' in r ? { ok: true, page: r.page } : { ok: false, error: 'refused' in r ? r.refused : r.left };
}

// a definition's JSON with each { text, key } its text, as a definition
// without keys writes it (the built-ins against their rule 4 fixtures)
export function unkeyed(v: unknown): any {
	return JSON.parse(JSON.stringify(v), (_, x) => (x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).sort().join() === 'key,text' ? x.text : x));
}
