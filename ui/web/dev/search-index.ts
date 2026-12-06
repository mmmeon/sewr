// The web's search index of the built-in forms (virtual:sewr-search-index):
// what core's searchForms() gives (core/src/search-forms.ts), written out
// when the build starts, so the search loads it and none of the forms. A
// form's page loads when a result is chosen, as navigation loads it.
//
// It's made from the forms themselves, not kept by hand: searchForms() is
// run with every message of the catalogue standing for a mark of its id
// and its values, and each text is written back as the t calls (and the
// literal text) that word it, so it's worded in the UI's language as the
// forms are. The web's i18n compiles those calls as it does core's
// (web/dev/i18n.ts). The build fails where the module, worded in English,
// isn't what searchForms() gives, where a message's id isn't a literal (its
// English can't be known), or where a text is a message's English as it
// is (worded before the marks: at a module's load, not perLocale).
// core/test/search-index.test.ts holds the two the same in another
// language too, with the search's results. `pnpm dev` imports
// searchForms() itself.

import { isDeepStrictEqual } from 'node:util';
import type { Plugin } from 'vite';
import { messageNames, t } from '../../core/src/i18n.ts';
import { wording } from '../../core/src/locale.ts';
import type { SearchForm } from '../../core/src/search.ts';
import { searchForms } from '../../core/src/search-forms.ts';
import { catalogue, compile, singles } from './i18n.ts';

export const SEARCH_INDEX = 'virtual:sewr-search-index';

// a mark's parts (characters no message has)
const OPEN = '\u0001', ID_END = '\u0002', NAME = '\u0003', VALUE = '\u0004', VALUE_END = '\u0005', CLOSE = '\u0006';

// a text as worded: literal text and messages, each with its values
type Part = string | { id: string; values: Record<string, Part[] | undefined> };

// a marked text's parts
function parse(s: string, from = 0, stop?: string): [Part[], number] {
	const out: Part[] = [];
	let text = '';
	let i = from;
	while (i < s.length && s[i] !== stop) {
		if (s[i] !== OPEN) {
			text += s[i++];
			continue;
		}
		if (text) out.push(text);
		text = '';
		const end = s.indexOf(ID_END, i);
		const id = s.slice(i + 1, end);
		const values: Record<string, Part[] | undefined> = {};
		i = end + 1;
		while (s[i] === NAME) {
			const at = s.indexOf(VALUE, i);
			const name = s.slice(i + 1, at);
			const [value, next] = parse(s, at + 1, VALUE_END);
			// (a value not given leaves its placeholder as it is)
			values[name] = value.length === 1 && value[0] === `{${name}}` ? undefined : value;
			i = next + 1;
		}
		if (s[i] !== CLOSE) throw new Error(`a marked text read wrong: ${JSON.stringify(s)}`);
		i++;
		out.push({ id, values });
	}
	if (text) out.push(text);
	return [out, i];
}

// The index's code: an arrow function giving searchForms()'s value in the
// UI's language of the moment (t, in scope, words it). english: each
// message's English by id (the catalogue's).
export function searchIndexSource(english: Map<string, string>): string {
	const problems: string[] = [];
	const marked = (id: string) => {
		const en = english.get(id);
		if (en === undefined) problems.push(`${id}: not a literal id in the sources (its English isn't known)`);
		return `${OPEN}${id}${ID_END}${messageNames(en ?? '').map(n => `${NAME}${n}${VALUE}{${n}}${VALUE_END}`).join('')}${CLOSE}`;
	};
	const byId = wording.byId;
	let forms: SearchForm[];
	wording.byId = new Proxy({}, {
		getOwnPropertyDescriptor: (_, id) => (typeof id === 'string' ? { value: marked(id), configurable: true, enumerable: true, writable: false } : undefined),
		get: (_, id) => (typeof id === 'string' ? marked(id) : undefined),
	});
	// (a form's definition is made again for a new wording: perLocale)
	wording.version++;
	try {
		forms = searchForms();
	} finally {
		wording.byId = byId;
		wording.version++;
	}
	const englishes = new Set(english.values());
	const code = (parts: Part[]): string => {
		if (!parts.length) return '\'\'';
		return parts.map(p => {
			if (typeof p === 'string') {
				if (englishes.has(p)) problems.push(`“${p}”: a message's English as it is, worded before the index was (at a module's load? perLocale)`);
				return JSON.stringify(p);
			}
			const values = Object.entries(p.values).map(([n, v]) => `${JSON.stringify(n)}: ${v ? code(v) : 'undefined'}`);
			return `t(${JSON.stringify(p.id)}, ${JSON.stringify(english.get(p.id) ?? '')}${values.length ? `, { ${values.join(', ')} }` : ''})`;
		}).join(' + ');
	};
	const text = (s: string) => code(parse(s)[0]);
	const prop = (name: string, value: string | undefined) => (value === undefined ? [] : [`${name}: ${value}`]);
	const source = `() => [\n${forms.map(f => `\t{ ${[
		`path: ${JSON.stringify(f.path)}`, ...prop('needs', f.needs && JSON.stringify(f.needs)), `config: ${JSON.stringify(f.config)}`,
		`sections: [\n${f.sections.map(s => `\t\t{ ${[
			`title: ${text(s.title)}`, ...prop('help', s.help === undefined ? undefined : text(s.help)), `key: ${JSON.stringify(s.key)}`,
			`fields: [\n${s.fields.map(x => `\t\t\t{ ${[
				`option: ${JSON.stringify(x.option)}`, `label: ${text(x.label)}`, ...prop('help', x.help === undefined ? undefined : text(x.help)),
			].join(', ')} },\n`).join('')}\t\t]`,
		].join(', ')} },\n`).join('')}\t]`,
	].join(', ')} },\n`).join('')}]`;
	if (problems.length) throw new Error(`the search index (web/dev/search-index.ts):\n${[...new Set(problems)].join('\n')}`);
	// worded in English, it's what the forms give
	const made = (new Function('t', `return ${source};`) as (tf: typeof t) => () => SearchForm[])(t)();
	const live = searchForms();
	if (!isDeepStrictEqual(made, live)) {
		const a = made.flatMap(f => f.sections.flatMap(s => [s.title, s.help, ...s.fields.flatMap(x => [x.label, x.help])]));
		const b = live.flatMap(f => f.sections.flatMap(s => [s.title, s.help, ...s.fields.flatMap(x => [x.label, x.help])]));
		const i = b.findIndex((x, j) => x !== a[j]);
		throw new Error(`the search index (web/dev/search-index.ts) isn't what the forms give: “${a[i]}” for “${b[i]}”`);
	}
	return source;
}

// the index as a module: t imported from from (core's i18n, or the barrel)
export const searchIndexModule = (from: string, english: Map<string, string>) =>
	`// what core's searchForms() gives (web/dev/search-index.ts)\nimport { t } from ${JSON.stringify(from)};\nexport default ${searchIndexSource(english)};\n`;

// virtual:sewr-search-index: in a build the index, its t calls compiled
// as the sources' are; in `pnpm dev` core's searchForms() itself
export function searchIndex(): Plugin {
	let build = false;
	return {
		name: 'sewr-search-index',
		configResolved(c) {
			build = c.command === 'build';
		},
		resolveId: id => (id === SEARCH_INDEX ? `\0${SEARCH_INDEX}` : undefined),
		load(id) {
			if (id !== `\0${SEARCH_INDEX}`) return undefined;
			if (!build) return 'export { searchForms as default } from \'@sewr/core\';\n';
			const c = catalogue();
			const code = searchIndexModule('@sewr/core', c.english);
			return compile(code, singles(c).single) ?? code;
		},
	};
}
