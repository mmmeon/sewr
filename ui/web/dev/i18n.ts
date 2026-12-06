// The catalogue's English in the web's build (core/src/i18n.ts; docs/i18n.md,
// Step 10 (e) as built). Each t('id', 'English', { name: value }) whose id
// and English are literals, and whose params are an object literal or
// none, becomes t`English${value}…`: the values in the order the English
// first names them (core's messageNames), the id gone. So the first load
// carries English as it did, a byte more a message, and no ids. A
// compiled call is looked up by its English, so an English two ids share
// (each place its own key) stays as written, looked up by its id.
//
// The table of each compiled English's id is a module of its own,
// virtual:sewr-i18n-ids, which only a language other than English loads
// (setLocale's ids).
//
// The terminal's build (tui/build.ts, esbuild) compiles core's and its own
// calls with the same catalogue and compile, and has the same module.
//
// The sources (core's, the web's and the terminal's) are read once when
// the build starts: an id with two Englishes, an id that isn't one (a-z
// 0-9 . _ -) or is the start of another, or an English that isn't a
// message, fails it.
//
// Each id's kind (docs/i18n.md, Kinds of text) is recorded too. An aside
// (explain, hint, example, advice: what a user may hide) says so in its
// id, the segment before the last, and is written inside a wrapper of its
// kind: core's aside(kind, …), the terminal's keyHint(…) (a hint), or a
// JSX element with data-aside="kind" (the web hides it by CSS). The
// protected kinds (warning, error, state, confirm: never hidden) are
// found from where a call is: a sewr.client. id is an error; an element
// with class error or role alert, a property error, refused or failure,
// or a validator (rule(…), validate) an error; class warn, warning or
// risk, or a property warning, risk or hint (a form's warning at a
// field), a warning; an element with
// data-state, or a property empty, loading, saving or checking, a state;
// a ConfirmBox, a SaveQuestion, the terminal's confirmKey(…) and
// hintParts(…) (a question's keys), or a property ask or confirm, a
// confirmation. Anything else is text. An aside outside its wrapper, a
// wrapper with another kind's text in it, or an aside in a protected
// place, fails it.

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseAst, type Plugin } from 'vite';
import { isMessage, messageNames } from '../../core/src/i18n.ts';

const UI = resolve(import.meta.dirname, '../..');
const ROOTS = ['core/src', 'web/src', 'tui/src'].map(r => join(UI, r));
const ID = /^[a-z0-9][a-z0-9._-]*$/;
export const VIRTUAL = 'virtual:sewr-i18n-ids';

// a walk of an oxc AST: f for each node
type N = { type: string; start: number; end: number; [k: string]: unknown };
function walk(node: unknown, f: (n: N) => void) {
	if (!node || typeof node !== 'object') return;
	if (Array.isArray(node)) return node.forEach(n => walk(n, f));
	const n = node as N;
	if (typeof n.type === 'string') f(n);
	for (const k in n) if (k !== 'type' && k !== 'start' && k !== 'end') walk(n[k], f);
}

// a string literal's value, or a template's without placeholders
const literal = (n: N | undefined): string | undefined => {
	if (n?.type === 'Literal' && typeof n.value === 'string') return n.value;
	if (n?.type === 'TemplateLiteral' && (n.expressions as N[]).length === 0) return ((n.quasis as N[])[0].value as { cooked: string }).cooked;
	return undefined;
};

// the local names `t` from core is imported as (@sewr/core or i18n.ts)
function tNames(ast: unknown): Set<string> {
	const names = new Set<string>();
	walk(ast, n => {
		if (n.type !== 'ImportDeclaration') return;
		const from = (n.source as N).value as string;
		if (from !== '@sewr/core' && !from.endsWith('/i18n.ts')) return;
		for (const s of n.specifiers as N[])
			if (s.type === 'ImportSpecifier' && ((s.imported as N).name ?? (s.imported as N).value) === 't') names.add((s.local as N).name as string);
	});
	return names;
}

export const ASIDES = ['explain', 'hint', 'example', 'advice'] as const;
export type Kind = typeof ASIDES[number] | 'warning' | 'error' | 'state' | 'confirm' | 'text';
// an id's aside kind, from its segment before the last
export const idAside = (id: string): typeof ASIDES[number] | undefined => {
	const s = id.split('.');
	const k = s[s.length - 2] as typeof ASIDES[number];
	return s.length > 2 && ASIDES.includes(k) ? k : undefined;
};

// Where a call is: the aside wrapper it's in (the nearest), the protected
// kind its place gives, and whether it's a value of another call's params
// (part of that message, its kind the other's)
export interface Place { wrapper?: string; protected?: Kind; inMessage: boolean }

const jsxName = (o: N) => {
	const n = o.name as N;
	return (n.name ?? (n.property as N | undefined)?.name ?? '') as string;
};
const jsxAttr = (o: N, name: string): N | undefined => (o.attributes as N[]).find(a => a.type === 'JSXAttribute' && (a.name as N).name === name);
// an attribute's text: its literal, or every literal of its expression
const attrText = (a: N | undefined, code: string): string => (a ? code.slice(a.start, a.end) : '');
const ERROR_PROPS = /^(error|errors|refused|failure|failed|loadError)$/;
const WARN_PROPS = /^(warning|warnings|risk|hint)$/; // hint: a form's warning at a field (form.ts)
const STATE_PROPS = /^(empty|loading|saving|checking)$/;
const CONFIRM_PROPS = /^(ask|confirm)$/;

function placeOf(ancestors: N[], names: Set<string>, code: string): Place {
	const place: Place = { inMessage: false };
	for (let i = ancestors.length - 1; i >= 0; i--) {
		const a = ancestors[i];
		if (a.type === 'CallExpression') {
			const callee = a.callee as N;
			const name = callee.type === 'Identifier' ? callee.name as string : '';
			if (names.has(name) && i < ancestors.length - 1) place.inMessage = true;
			if (place.wrapper === undefined && name === 'aside') place.wrapper = literal((a.arguments as N[])[0]) ?? '?';
			if (place.wrapper === undefined && name === 'keyHint') place.wrapper = 'hint';
			if (!place.protected && name === 'rule') place.protected = 'error';
			if (!place.protected && (name === 'confirmKey' || name === 'hintParts')) place.protected = 'confirm';
		} else if (a.type === 'JSXElement') {
			const o = a.openingElement as N;
			const asideAttr = jsxAttr(o, 'data-aside');
			if (place.wrapper === undefined && asideAttr) place.wrapper = literal(asideAttr.value as N) ?? '?';
			if (place.protected) continue;
			const tag = jsxName(o);
			const cls = attrText(jsxAttr(o, 'class') ?? jsxAttr(o, 'className'), code) + attrText(jsxAttr(o, 'role'), code);
			if (/^(ConfirmBox|SaveQuestion)$/.test(tag)) place.protected = 'confirm';
			else if (/\b(error|alert)\b/.test(cls)) place.protected = 'error';
			else if (/\b(warn|warning|risk)\b/.test(cls)) place.protected = 'warning';
			else if (jsxAttr(o, 'data-state')) place.protected = 'state';
		} else if (a.type === 'Property' && !place.protected) {
			const key = a.key as N;
			const k = (key.name ?? key.value) as string;
			if (ERROR_PROPS.test(k) || k === 'validate') place.protected = 'error';
			else if (WARN_PROPS.test(k)) place.protected = 'warning';
			else if (STATE_PROPS.test(k)) place.protected = 'state';
			else if (CONFIRM_PROPS.test(k)) place.protected = 'confirm';
		}
	}
	return place;
}

export interface Message { id: string; english: string; call: N; params?: N; place: Place }

// a call's kind: its id's aside, else what its place says, else text
export const kindAt = (m: Message): Kind => idAside(m.id) ?? m.place.protected ?? (m.id.startsWith('sewr.client.') ? 'error' : 'text');

// What's wrong with a call's kind and place: an aside outside its
// wrapper, or where a protected text is; another kind (a protected one
// too) inside a wrapper. A call in another's params is part of that
// message (its placeholder's value), whatever it is.
export function kindProblems(m: Message): string[] {
	const aside = idAside(m.id);
	const { wrapper, protected: guarded, inMessage } = m.place;
	const out: string[] = [];
	if (aside) {
		if (wrapper !== aside && !inMessage) out.push(`a ${aside} outside aside('${aside}', …)${wrapper ? ` (in a ${wrapper} one)` : ''}`);
		if (guarded) out.push(`a ${aside} where a ${guarded} is said (never hidden)`);
	} else if (wrapper && !inMessage) {
		out.push(`${guarded ? `a ${guarded}` : 'not an aside'} (its id has no .${wrapper}.) inside aside('${wrapper}', …)`);
	}
	return out;
}

// a module's syntax tree (oxc's, as the build reads it)
export const parseSource = (code: string, file: string) => parseAst(code, { lang: file.endsWith('x') ? 'tsx' : file.endsWith('.ts') ? 'ts' : 'js' });

// a module's t calls with a literal id and English
export function messagesIn(code: string, file: string): Message[] {
	const ast = parseSource(code, file);
	const names = tNames(ast);
	const out: Message[] = [];
	if (!names.size) return out;
	const ancestors: N[] = [];
	const visit = (node: unknown) => {
		if (!node || typeof node !== 'object') return;
		if (Array.isArray(node)) return node.forEach(visit);
		const n = node as N;
		const typed = typeof n.type === 'string';
		if (typed && n.type === 'CallExpression' && (n.callee as N).type === 'Identifier' && names.has((n.callee as N).name as string)) {
			const [a, b, c] = n.arguments as N[];
			const id = literal(a), english = literal(b);
			if (id !== undefined && english !== undefined) out.push({ id, english, call: n, params: c, place: placeOf(ancestors, names, code) });
		}
		if (typed) ancestors.push(n);
		for (const k in n) if (k !== 'type' && k !== 'start' && k !== 'end') visit(n[k]);
		if (typed) ancestors.pop();
	};
	visit(ast);
	return out;
}

const sources = (dir: string): string[] => readdirSync(dir).flatMap(f => {
	const p = join(dir, f);
	return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(f) && !f.endsWith('.d.ts') ? [p] : [];
});

// every message of the sources: each id's English; problems, one a line
export function catalogue(): { english: Map<string, string>; ids: Map<string, Set<string>>; kinds: Map<string, Kind>; problems: string[] } {
	const english = new Map<string, string>();
	const ids = new Map<string, Set<string>>();
	const kinds = new Map<string, Kind>();
	const problems: string[] = [];
	for (const file of ROOTS.flatMap(sources)) {
		const code = readFileSync(file, 'utf8');
		for (const m of messagesIn(code, file)) {
			const at = `${file.slice(UI.length + 1)}:${code.slice(0, m.call.start).split('\n').length}: ${m.id}`;
			for (const p of kindProblems(m)) problems.push(`${at}: ${p}`);
			const k = kindAt(m), was = kinds.get(m.id);
			if (!was || (was === 'text' && k !== 'text')) kinds.set(m.id, k);
			if (!ID.test(m.id)) problems.push(`${at}: not an id (a-z 0-9 . _ -)`);
			const had = english.get(m.id);
			if (had !== undefined && had !== m.english) problems.push(`${at}: two Englishes, “${had}” and “${m.english}”`);
			if (/'[{}]/.test(m.english)) problems.push(`${at}: an apostrophe right before a brace (ICU quoting: write “” or reword)`);
			if (!isMessage(m.english)) problems.push(`${at}: not a message (docs/i18n.md: the ICU subset; every plural and select has other)`);
			english.set(m.id, m.english);
			if (!ids.has(m.english)) ids.set(m.english, new Set());
			ids.get(m.english)!.add(m.id);
		}
	}
	// a flat namespace: no id is also the start of another (docs/extensions.md)
	for (const id of english.keys()) {
		const segments = id.split('.');
		for (let i = 1; i < segments.length; i++) {
			const start = segments.slice(0, i).join('.');
			if (english.has(start)) problems.push(`${start}: also the start of ${id}`);
		}
	}
	return { english, ids, kinds, problems };
}

const templateText = (s: string) => s.replace(/\\|`|\$\{/g, m => `\\${m}`);

// Each t call of code whose English one id has (single: English to id)
// as t`English${value}…`; undefined when there's none. code is JavaScript
// (what Vite's transform has), or file's TypeScript (.ts, .tsx), written
// back as it was but for the calls.
export function compile(code: string, single: Map<string, string>, file = 'x.js'): string | undefined {
	// each compiled call's start, end and how it's written, its
	// values' code with the calls in them compiled too
	const calls: { start: number; end: number; write: () => string }[] = [];
	const text = (start: number, end: number): string => {
		let out = '';
		let at = start;
		for (const c of calls) {
			if (c.start < at || c.end > end) continue;
			out += code.slice(at, c.start) + c.write();
			at = c.end;
		}
		return out + code.slice(at, end);
	};
	for (const m of messagesIn(code, file)) {
		if (single.get(m.english) !== m.id || (m.call.arguments as N[]).length > 3) continue;
		const props = new Map<string, N>();
		if (m.params) {
			if (m.params.type !== 'ObjectExpression') continue;
			let plain = true;
			for (const p of m.params.properties as N[]) {
				const key = p.key as N | undefined;
				if (p.type !== 'Property' || p.computed || !key) plain = false;
				else props.set((key.name ?? key.value) as string, p.value as N);
			}
			if (!plain) continue;
		}
		const callee = m.call.callee as N;
		calls.push({
			start: m.call.start,
			end: m.call.end,
			write: () => `${code.slice(callee.start, callee.end)}\`${templateText(m.english)}${messageNames(m.english).map(n => {
				const v = props.get(n);
				return v ? `\${${text(v.start, v.end)}}` : '${void 0}';
			}).join('')}\``,
		});
	}
	if (!calls.length) return undefined;
	calls.sort((a, b) => a.start - b.start);
	const out = text(0, code.length);
	return out;
}

// each English one id has (those compile), English to id; the
// catalogue's problems (c: the catalogue, when it's been read)
export function singles(c = catalogue()): { single: Map<string, string>; problems: string[] } {
	return { problems: c.problems, single: new Map([...c.ids].filter(([, ids]) => ids.size === 1).map(([en, ids]) => [en, [...ids][0]])) };
}

// virtual:sewr-i18n-ids's code: each compiled English's id
export const idsModule = (single: Map<string, string>) => `export default ${JSON.stringify(Object.fromEntries(single))};`;

// The table of each compiled English's id (virtual:sewr-i18n-ids), in
// `pnpm dev` too; the calls compiled in a build only.
export function i18n(): Plugin[] {
	let single: Map<string, string> | undefined;
	return [{
		name: 'sewr-i18n-ids',
		resolveId: id => (id === VIRTUAL ? `\0${VIRTUAL}` : undefined),
		load: id => (id === `\0${VIRTUAL}` ? idsModule(single ??= singles().single) : undefined),
	}, {
		name: 'sewr-i18n',
		apply: 'build',
		buildStart() {
			const c = singles();
			if (c.problems.length) this.error(`the catalogue's messages:\n${c.problems.join('\n')}`);
			single = c.single;
		},
		transform(code, id) {
			if (!/\/ui\/(core|web)\/src\/.*\.tsx?$/.test(id.split('?')[0]) || !/\bt\b/.test(code)) return undefined;
			const out = compile(code, single!);
			return out === undefined ? undefined : { code: out, map: null };
		},
	}];
}
