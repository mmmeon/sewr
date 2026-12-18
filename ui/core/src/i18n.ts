// What sewr says, by id, in the UI's language (docs/i18n.md, Step 10 (e)
// as built). Every sentence is t(id, english, params): its id, its
// English (the catalogue's source of truth, and what's shown without a
// translation) and its placeholders' values. English is a message in a
// subset of ICU MessageFormat:
//
//   {name}                     the value as it is (String(value))
//   {name, number}             the value in the locale's digits (Intl.NumberFormat)
//   {name, plural, =0 {…} one {…} other {…}}
//                              a form per count (Intl.PluralRules); # in a
//                              form is the count as it is
//   {name, select, a {…} other {…}}
//                              a form per value, other for the rest
//
// Forms nest. No quoting: `{`, `}` and (in a plural form) `#` are never
// text. A missing value leaves its `{name}` as it is.
//
// The web's build compiles each call to t`english${value}…`, the values
// in the order the English first names them, so its first load carries
// no ids (web/dev/i18n.ts). Such a call is looked up by its English: a
// language's catalogue (by id) is turned into one by English with the
// build's table of each English's id when it's loaded. A call whose id
// or English isn't a literal, or whose English another id has too,
// stays as written and is looked up by its id.

import { formatNumber } from './intl.ts';
import { wording } from './locale.ts';

export type Params = Record<string, string | number | undefined>;

const own = <V>(o: Record<string, V>, k: string) => (Object.hasOwn(o, k) ? o[k] : undefined);

const bad = (m: string): never => {
	throw new Error(`not a message: ${m}`);
};

// m's parts: text, and placeholders with their type and forms (a name or
// =N, then its text in braces); throws for what isn't a message
type Part = string | { n: string; k?: string; o?: Record<string, string> };
// each message read once (a message's parts never change)
const parsed = new Map<string, Part[]>();
const parts = (m: string): Part[] => {
	let p = parsed.get(m);
	if (!p) parsed.set(m, p = read(m));
	return p;
};
function read(m: string): Part[] {
	const out: Part[] = [];
	const close = (s: string, from: number) => {
		let j = from;
		for (let depth = 1; depth; j++) if (j >= s.length) bad(m); else depth += s[j] === '{' ? 1 : s[j] === '}' ? -1 : 0;
		return j;
	};
	let text = '';
	for (let i = 0; i < m.length;) {
		const c = m[i++];
		if (c === '}') bad(m);
		if (c !== '{') {
			text += c;
			continue;
		}
		if (text) out.push(text);
		text = '';
		const j = close(m, i);
		const [, n, k, forms] = /^\s*(\w+)\s*(?:,\s*(\w+)\s*(?:,([^]*))?)?$/.exec(m.slice(i, j - 1)) ?? [];
		i = j;
		if (!n || (k !== undefined && !['number', 'plural', 'select'].includes(k)) || (forms === undefined) !== (k === undefined || k === 'number')) bad(m);
		if (forms === undefined) {
			out.push({ n, k });
			continue;
		}
		const o: Record<string, string> = {};
		let f = 0;
		for (let x; (x = /\s*(=?\w+)\s*\{/y, x.lastIndex = f, x = x.exec(forms));) {
			const e = close(forms, f + x[0].length);
			o[x[1]] = forms.slice(f + x[0].length, e - 1);
			f = e;
		}
		if (forms.slice(f).trim() || !Object.hasOwn(o, 'other')) bad(m);
		out.push({ n, k, o });
	}
	if (text) out.push(text);
	return out;
}

// m with params put in (hash: a plural form's count, for #); throws for
// what isn't a message
export function format(m: string, p: Params, hash?: string): string {
	return parts(m).map(x => {
		if (typeof x === 'string') return hash === undefined ? x : x.replaceAll('#', hash);
		const v = own(p, x.n);
		if (v === undefined) return `{${x.n}}`;
		if (!x.o) return x.k === 'number' ? formatNumber(+v) : String(v);
		const plural = x.k === 'plural';
		const form = own(x.o, `=${v}`) ?? own(x.o, plural ? wording.rules.select(+v) : String(v)) ?? x.o.other;
		return format(form, p, plural ? (Number.isFinite(+v) ? formatNumber(+v) : String(v)) : hash);
	}).join('');
}

// Whether m is a message, every form of it read: each placeholder's type
// one of the subset's, each plural and select with an other
export function isMessage(m: string): boolean {
	try {
		for (const x of parts(m)) if (typeof x !== 'string' && x.o) for (const f of Object.values(x.o)) if (!isMessage(f)) return false;
		return true;
	} catch {
		return false;
	}
}

// A message's placeholders in the order it first names them: each word
// after a { that a , or } follows (a one-word form, `one {Yes}`, counts
// too: the order is all that matters). The order the web's compiled calls
// pass their values in.
const names = new Map<string, string[]>();
export const messageNames = (m: string) => {
	let n = names.get(m);
	if (!n) names.set(m, n = [...new Set(Array.from(m.matchAll(/\{\s*(\w+)\s*[,}]/g), x => x[1]))]);
	return n;
};

// the translation, else (or if it isn't a message) the English
function word(translation: unknown, english: string, p: Params) {
	if (typeof translation === 'string') try {
		return format(translation, p);
	} catch { /* the English */ }
	return format(english, p);
}

// the message by id in the UI's language (its English without a
// translation), params put in
export function t(id: string, english: string, params?: Params): string;
export function t(id: string | TemplateStringsArray, ...v: unknown[]): string {
	if (typeof id === 'string') return word(own(wording.byId, id), v[0] as string, v[1] as Params ?? {});
	// compiled: t`english${value}…`
	const en = id[0];
	const p: Params = {};
	messageNames(en).forEach((n, i) => p[n] = v[i] as string);
	return word(wording.byEnglish.get(en), en, p);
}

// how deep inside inEnglish this is
let english = 0;

// A value made of worded text (a form's definition), declared at a
// module's load: made when it's first read, not at the load (a start
// doesn't word every page's forms, nor set up Intl for them), and made
// again in the UI's language once that changes, as make gives it. What's
// returned stands for the value of the moment (a proxy), so it's imported
// and held as the value was. A list goes through perLocaleList: the proxy
// has to be one before make has said so (Array.isArray), so a list given
// here doesn't typecheck.
export function perLocale<T extends object>(make: () => T & (T extends readonly unknown[] ? never : unknown)): T {
	return worded(make, {});
}

// perLocale's list (a list of choices, a table's columns)
export function perLocaleList<T extends readonly unknown[]>(make: () => T): T {
	return worded(make, []);
}

function worded<T extends object>(make: () => T, target: object): T {
	let made: T | undefined, version: typeof wording.version | undefined;
	const now = (): T => {
		// (inside inEnglish: made in English, never kept)
		if (english) return make();
		if (made === undefined || version !== wording.version) [made, version] = [make(), wording.version];
		return made;
	};
	return new Proxy(target as T, {
		get: (_, k) => Reflect.get(now(), k),
		has: (_, k) => Reflect.has(now(), k),
		ownKeys: () => Reflect.ownKeys(now()),
		getOwnPropertyDescriptor: (_, k) => {
			const d = Reflect.getOwnPropertyDescriptor(now(), k);
			return d && (k === 'length' ? d : { ...d, configurable: true });
		},
		getPrototypeOf: () => Reflect.getPrototypeOf(now()),
		set: () => false,
	});
}

// make's value worded in English, whatever the UI's language (a text
// that's also an id: a built-in page's title, which a package's can't take)
export function inEnglish<T>(make: () => T): T {
	const { byId, byEnglish } = wording;
	wording.byId = {};
	wording.byEnglish = new Map();
	english++;
	try {
		return make();
	} finally {
		english--;
		wording.byId = byId;
		wording.byEnglish = byEnglish;
	}
}
