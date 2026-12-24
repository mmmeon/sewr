// Global search: the pages, settings sections and fields the session may
// open, found by name. Built in the client from what it already has (core's
// catalog, the form definitions, the packages' pages), so the router does
// no work. The built-in forms come as the search reads them (SearchForm:
// their sections' titles, help and fields): search-forms.ts makes them
// from the definitions, and the web's build writes the same out once
// (web/dev/search-index.ts), so its search loads none of the forms. A result is a page's path, and for a setting a focus: the
// field's (or section's) place, `config.section.option`, which the page's
// form moves to (?focus= after the path, as other page queries are).

import type { FormJsonSection, PluginPage } from './plugin-page.ts';
import { groupTitle, type PageInfo } from './pages.ts';
import { t } from './i18n.ts';

export type SearchKind = 'page' | 'section' | 'field';

export interface SearchEntry {
	id: string;      // unique in its index, never from its words: kind, path, focus (a second of them #2 …)
	kind: SearchKind;
	title: string;
	crumb: string;   // where it is: 'Network › DHCP › Server'
	path: string;    // the page's
	focus?: string;  // config.section[.option], for the page's form
	words: string;   // more it's found by: the UCI option, the help (lower case)
}

// a page as the index takes it: the catalog's, or a package's (its form
// as the definition has it)
export interface SearchPage extends Pick<PageInfo, 'path' | 'title' | 'group' | 'needs'> {
	groupLabel?: string; // the menu's group it's in, where that isn't sewr's (menu-groups.ts)
	intro?: string;
	form?: { config: string; sections: FormJsonSection[] };
}

// a form's section as the search reads it: its title, help, place (the
// section's name, or @type for a repeated one) and fields
export interface SearchSection {
	title: string;
	help?: string;
	key: string;
	fields: { option: string; label: string; help?: string }[];
}

// a built-in page's form as the search reads it (search-forms.ts); needs:
// what more than the page's the session must be allowed for the page to
// show it (uhttpd's on Administration)
export interface SearchForm {
	path: string;
	needs?: PageInfo['needs'];
	config: string;
	sections: SearchSection[];
}

// what the index asks may about: a page, or a form of one with needs of
// its own (kind says which)
export type SearchAccess = Pick<PageInfo, 'path' | 'needs'> & { kind: 'page' | 'form' };

// the pages with what packages' pages add for the search (their intro and
// form), joined by path
export function withPackagePages(pages: SearchPage[], own: Pick<PluginPage, 'path' | 'intro' | 'form'>[] | undefined): SearchPage[] {
	if (!own?.length) return pages;
	return pages.map(p => {
		const o = own.find(x => x.path === p.path);
		return o ? { ...p, ...(o.intro ? { intro: o.intro } : {}), ...(o.form ? { form: o.form } : {}) } : p;
	});
}

const SEP = ' › ';
const groupOf = (p: SearchPage) => p.groupLabel ?? groupTitle(p.group);

type NewEntry = Omit<SearchEntry, 'id'>;

function addSections(out: NewEntry[], seen: Set<string>, page: SearchPage, config: string, sections: SearchSection[]) {
	const at = `${groupOf(page)}${SEP}${page.title}`;
	for (const s of sections) {
		const sectionFocus = `${config}.${s.key}`;
		// (a page may show one section in several forms: once; two titled
		// sections on one uci section, each)
		const sectionSeen = `${page.path} ${sectionFocus} ${s.title}`;
		if (!seen.has(sectionSeen)) {
			seen.add(sectionSeen);
			if (s.title && s.title !== page.title)
				out.push({ kind: 'section', title: s.title, crumb: at, path: page.path, focus: sectionFocus, words: (s.help ?? '').toLowerCase() });
		}
		for (const f of s.fields) {
			// (hidden and computed ones aren't options to go to)
			if (!f.label || f.option.startsWith('.')) continue;
			const focus = `${sectionFocus}.${f.option}`;
			const key = `${page.path} ${focus} ${f.label}`;
			if (seen.has(key)) continue;
			seen.add(key);
			out.push({
				kind: 'field', title: f.label, crumb: s.title && s.title !== page.title ? `${at}${SEP}${s.title}` : at, path: page.path, focus,
				words: `${f.option.toLowerCase()} ${(f.help ?? '').toLowerCase()}`,
			});
		}
	}
}

// The index of what may be opened. may is the one access check: whether
// the session may open a page (the navigation's answer: mayRead for the
// catalog's, the list's visible ones for packages'), and whether it may
// read a form that needs more than its page (asked with the form's path
// and needs). A form whose page it may not open is left out with it.
export function buildIndex(pages: SearchPage[], forms: SearchForm[], may: (x: SearchAccess) => boolean): SearchEntry[] {
	const out: NewEntry[] = [];
	const seen = new Set<string>();
	const open = pages.filter(p => may({ kind: 'page', path: p.path, needs: p.needs }));
	for (const p of open) out.push({ kind: 'page', title: p.title, crumb: groupOf(p), path: p.path, words: (p.intro ?? '').toLowerCase() });
	for (const p of open) {
		for (const f of forms.filter(x => x.path === p.path && (!x.needs || may({ kind: 'form', path: x.path, needs: x.needs }))))
			addSections(out, seen, p, f.config, f.sections);
		if (p.form) addSections(out, seen, p, p.form.config, p.form.sections.map(s => ({
			title: s.title, help: s.help, key: 'section' in s ? s.section : `@${s.type}`, fields: s.fields,
		})));
	}
	// (one option may be two fields, labelled apart: a protocol's and another's)
	const ids = new Map<string, number>();
	return out.map(e => {
		const base = `${e.kind} ${e.path}${e.focus ? ` ${e.focus}` : ''}`;
		const n = (ids.get(base) ?? 0) + 1;
		ids.set(base, n);
		return { id: n > 1 ? `${base} #${n}` : base, ...e };
	});
}

// how well a query's word matches a text: its start, a word's start in it,
// anywhere in it, or its letters in order (0: not at all)
export function wordScore(word: string, text: string, loose = true): number {
	if (!word) return 0;
	if (text.startsWith(word)) return 4;
	const i = text.indexOf(word);
	if (i > 0) return /[a-z0-9]/.test(text[i - 1]) ? 2 : 3;
	if (!loose || word.length < 2) return 0;
	let j = 0;
	for (const c of text) if (c === word[j] && ++j === word.length) return 1;
	return 0;
}

const KIND_BONUS: Record<SearchKind, number> = { page: 3, section: 1, field: 0 };

// An entry's score for a query (0: no match): every word must match the
// title, where it is, the option or the help; the title counts most.
export function scoreEntry(e: SearchEntry, q: string): number {
	const query = q.trim().toLowerCase();
	const words = query.split(/\s+/).filter(Boolean);
	if (!words.length) return 0;
	const title = e.title.toLowerCase();
	const crumb = e.crumb.toLowerCase();
	let total = 0;
	for (const w of words) {
		const s = Math.max(wordScore(w, title) * 3, wordScore(w, crumb, false) * 2, wordScore(w, e.words, false));
		if (!s) return 0;
		total += s;
	}
	if (title === query) total += 10;
	return total + KIND_BONUS[e.kind];
}

// the best matches first (between equals: the shorter title, then the index's order)
export function search(index: SearchEntry[], q: string, limit = 50): SearchEntry[] {
	return index
		.map((e, i) => ({ e, i, s: scoreEntry(e, q) }))
		.filter(x => x.s > 0)
		.sort((a, b) => b.s - a.s || a.e.title.length - b.e.title.length || a.i - b.i)
		.slice(0, limit)
		.map(x => x.e);
}

export const KIND_LABEL: Record<SearchKind, string> = { get page() { return t('sewr.core.search.kind_label.page', 'Page'); }, get section() { return t('sewr.core.search.kind_label.section', 'Section'); }, get field() { return t('sewr.core.search.kind_label.field', 'Setting'); } };
export const KIND_GROUP: Record<SearchKind, string> = { get page() { return t('sewr.core.common.pages', 'Pages'); }, get section() { return t('sewr.core.search.kind_group.section', 'Sections'); }, get field() { return t('sewr.core.search.kind_group.field', 'Settings'); } };

// Where a query's words are in a text, for marking them: [start, end)
// spans in order, overlaps joined. A word found whole marks that run; one
// found only as letters in order marks each letter (wordScore's loose
// match); one not found marks nothing.
export function matchRanges(text: string, q: string): [number, number][] {
	const lower = text.toLowerCase();
	const spans: [number, number][] = [];
	for (const w of q.trim().toLowerCase().split(/\s+/).filter(Boolean)) {
		const i = lower.indexOf(w);
		if (i >= 0) {
			spans.push([i, i + w.length]);
			continue;
		}
		if (!wordScore(w, lower)) continue;
		let j = 0;
		for (let k = 0; k < lower.length && j < w.length; k++) if (lower[k] === w[j]) spans.push([k, k + 1]), j++;
	}
	spans.sort((a, b) => a[0] - b[0]);
	const out: [number, number][] = [];
	for (const s of spans) {
		const last = out.at(-1);
		if (last && s[0] <= last[1]) last[1] = Math.max(last[1], s[1]);
		else out.push([...s]);
	}
	return out;
}

// a text cut at its ranges: [part, marked] in order, for markup to wrap
export function markParts(text: string, ranges: [number, number][]): [string, boolean][] {
	const out: [string, boolean][] = [];
	let at = 0;
	for (const [a, b] of ranges) {
		if (a > at) out.push([text.slice(at, a), false]);
		out.push([text.slice(a, b), true]);
		at = b;
	}
	if (at < text.length) out.push([text.slice(at), false]);
	return out;
}

export interface SearchGroup {
	kind: SearchKind;
	label: string;
	entries: SearchEntry[];
	path?: string; // by page: the page's
}

// results by kind, each in its rank order; kinds without results left
// out. The groups go in the order of their best results, so the best
// result is still the first one listed (and chosen).
export function groupResults(results: SearchEntry[]): SearchGroup[] {
	const kinds = [...new Set(results.map(e => e.kind))];
	return kinds.map(kind => ({ kind, label: KIND_GROUP[kind], entries: results.filter(e => e.kind === kind) }));
}

// results by page, the pages in the menu's order (order: their paths),
// each with what was found on it in rank order, the page itself first if
// it was found: the menu narrowed to the matches (--search: menu). A page
// the order hasn't goes last; its label is its title as the order has it.
export function groupByPage(results: SearchEntry[], order: { path: string; title: string }[]): SearchGroup[] {
	const at = new Map(order.map((p, i) => [p.path, i]));
	const paths = [...new Set(results.map(e => e.path))].sort((a, b) => (at.get(a) ?? Infinity) - (at.get(b) ?? Infinity));
	return paths.map(path => {
		const here = results.filter(e => e.path === path);
		return {
			kind: 'page' as const, path,
			label: order[at.get(path) ?? -1]?.title ?? here.find(e => e.kind === 'page')?.title ?? here[0].crumb,
			entries: [...here.filter(e => e.kind === 'page'), ...here.filter(e => e.kind !== 'page')],
		};
	});
}

// the pages last opened from the search, newest first: path joins the
// list's front, once, at most max
export function addRecent(paths: string[], path: string, max = 5): string[] {
	return [path, ...paths.filter(p => p !== path)].slice(0, max);
}

// the recent paths' page entries, for an empty query (a page the index
// hasn't, not open to the session now, is left out)
export function recentEntries(index: SearchEntry[], paths: string[]): SearchEntry[] {
	return paths.flatMap(p => index.find(e => e.kind === 'page' && e.path === p) ?? []);
}

// a result's address in the web's terms (#/dhcp?focus=dhcp.@host.mac)
export const entryHash = (e: Pick<SearchEntry, 'path' | 'focus'>) =>
	`#${e.path}${e.focus ? `?${new URLSearchParams({ focus: e.focus })}` : ''}`;

export interface FocusSpec {
	config: string;
	section: string; // a name, '@type[index]', or '@type': the section's first row
	option?: string;
}

// a focus query's parts (undefined: not one)
export function parseFocus(s: string | null | undefined): FocusSpec | undefined {
	const m = /^([^.]+)\.([^.]+)(?:\.([^.]+))?$/.exec(s ?? '');
	return m ? { config: m[1], section: m[2], ...(m[3] ? { option: m[3] } : {}) } : undefined;
}
