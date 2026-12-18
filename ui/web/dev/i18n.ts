// The catalogue's English in the web's build (core/src/i18n.ts; docs/i18n.md,
// Step 10 (e) as built). Each t('id', 'English', { name: value }) whose id
// and English are literals, and whose params are an object literal or
// none, becomes t`English${value}…`: the values in the order the English
// first names them (core's messageNames), the id gone. So the first load
// carries English as it did, a byte more a message, and no ids. A
// compiled call is looked up by its English, so an English two ids share
// (each place its own key) stays as written, looked up by its id. Core's
// protect(kind, text), a marker for the kinds below, becomes (text): it
// costs nothing at run time.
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
// found from where a call is (docs/i18n-review/rules.json). Core's
// protect(kind, …) (imported from core: a local function of that name
// isn't it) marks one and wins over every rule; otherwise the nearest
// ancestor a rule reads decides:
// - a JSX element: a question box (ConfirmBox, SaveQuestion, a literal
//   class word confirm or role alertdialog), its buttons too, a
//   confirmation; any other <button> or <a> text, the walk stopped there;
//   a literal class or role word error or alert an error, warn, warning or
//   risk a warning (a class written as an expression says nothing);
//   data-state warn a warning, bad an error, ok or empty a state, an
//   expression a state (a run-time outcome), another value nothing;
//   role="status" a state. A call in an attribute (title, aria-label) is
//   its element's label: only a question box gives it a kind.
// - a call: rule(…), failed(…), setProblem(…), unknown(…),
//   conflicts.push(…) an error; #act(…)'s callback a state; confirmKey(…)
//   and hintParts(…) (a question's keys) a confirmation; new X(…) where X
//   ends in Error, or extends a class that does (UpgradeRefused), an error.
// - a property's value, in this order: a RepeatedSection's add (beside
//   section or of) and add's note a state; in an object with onYes, text
//   and yes a confirmation; with an ask that isn't a boolean, label a
//   confirmation and detail a warning; text, title, detail, lines or
//   message beside a literal ok: false (an error), ok: true (a state),
//   error or refused: true (an error), tone warn, bad or ok, warn or
//   notice: true (a warning), bad: true (an error), a severity (a warning),
//   color red or yellow, a literal state (failed or error an error, any
//   other a state), or a boolean ask (a risk: a warning); reason beside
//   status: 'unavailable' a state; then by name: error, errors, refused,
//   failure, failed, loadError, validate, check and checkRemove (not a
//   getter), *Error an error; warning, warnings, risk, hint, heldHint,
//   removeNote, and note in a Field (beside option) a warning; empty,
//   loading, saving, checking, locked, readOnly, noRead a state; ask,
//   confirm a confirmation. None in a table of words keyed by data
//   (({…})[k], as const, a const typed Record<…>).
// - a declaration (function, const, class field or method; a function
//   that's a property's value is the property's; not an event handler,
//   on*), by its type or name: a Validator, validate*, *Validators an
//   error; returning Lock or ApplyMessage a state; *Error, *Errors,
//   *ErrorText, *_ERRORS, *RefusedText, *Refusal, *Problems,
//   *_ASKED_CHANGED, errorText an error; returning SaveQuestion, *Hint,
//   hint*, removeNote, *_RISK a warning; NO_*, NOTHING_*, no*Text,
//   *READ_ONLY*, readOnly, noRead, *Withheld, *Blocked a state; check* an
//   error. Not past an aside: a name says what's returned, and an aside in
//   it is said as one. A cast as Validator is an error too.
// A sewr.client. id is an error; anything else is text. An id takes the
// protected kind of any of its places over text; a call in another's
// params (part of that message, its kind the other's) counts only for an
// id never said on its own. An aside outside its wrapper, a wrapper with
// another kind's text in it, an aside in a protected place or inside a
// protect(), or a protect() of a kind that isn't protected, fails it.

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

// the local names name is imported as from core: @sewr/core, or a module
// of core's (from: its path's end, i18n.ts for t, locale.ts for protect)
function importedAs(ast: unknown, name: string, from: string): Set<string> {
	const names = new Set<string>();
	walk(ast, n => {
		if (n.type !== 'ImportDeclaration') return;
		const source = (n.source as N).value as string;
		if (source !== '@sewr/core' && !source.endsWith(`/${from}`)) return;
		for (const s of n.specifiers as N[])
			if (s.type === 'ImportSpecifier' && ((s.imported as N).name ?? (s.imported as N).value) === name) names.add((s.local as N).name as string);
	});
	return names;
}

// classes that extend an error class under another name (UpgradeRefused
// extends FirmwareError; Unavailable extends plain Error, a state): new-error
// takes them with every class whose name ends in Error
let errorClassNames: Set<string> | undefined;
function errorClasses(): Set<string> {
	if (errorClassNames) return errorClassNames;
	const parent = new Map<string, string>();
	for (const f of ROOTS.flatMap(sources)) for (const m of readFileSync(f, 'utf8').matchAll(/\bclass (\w+) extends (\w+)/g)) parent.set(m[1], m[2]);
	const isError = (c: string | undefined, depth = 0): boolean => !!c && c !== 'Error' && depth < 20 && (c.endsWith('Error') || isError(parent.get(c), depth + 1));
	return (errorClassNames = new Set([...parent.keys()].filter(c => isError(c))));
}

export const ASIDES = ['explain', 'hint', 'example', 'advice'] as const;
// The protected kinds: never hidden, found from where a text is said or
// marked by core's protect(kind, …)
export const PROTECTED = ['warning', 'error', 'state', 'confirm'] as const;
export type Kind = typeof ASIDES[number] | typeof PROTECTED[number] | 'text';
// an id's aside kind, from its segment before the last
export const idAside = (id: string): typeof ASIDES[number] | undefined => {
	const s = id.split('.');
	const k = s[s.length - 2] as typeof ASIDES[number];
	return s.length > 2 && ASIDES.includes(k) ? k : undefined;
};

// Where a call is: the aside wrapper it's in (the nearest), the kind the
// nearest protect() gives it (as written), the protected kind its place
// gives (protect()'s, else the nearest rule's), and whether it's a value
// of another call's params (part of that message, its kind the other's)
export interface Place { wrapper?: string; marker?: string; protected?: Kind; inMessage: boolean }

// The ancestors of a call the rules read, nearest first. An attribute's
// value: its literal, true with none, null for an expression.
type Attr = string | true | null | undefined;
type Value = unknown; // a sibling property's literal value, 'fn' for a function, '?' for anything else
type El =
	| { t: 'call'; name: string; node: N }
	| { t: 'new'; name: string }
	| { t: 'jsx'; tag: string; cls: Attr; role: Attr; state: Attr; aside: Attr; attr: boolean }
	| { t: 'prop'; key: string; kind: string; sib: Map<string, Value> }
	| { t: 'fn' | 'var' | 'decl'; name: string; type: string }
	| { t: 'as'; type: string }
	| { t: 'index' };

// a literal's value (a string, number, boolean or null, !literal too)
const value = (n: N | undefined): Value => {
	if (n?.type === 'Literal') return n.value;
	if (n?.type === 'UnaryExpression' && n.operator === '!' && (n.argument as N).type === 'Literal') return !(n.argument as N).value;
	return literal(n);
};
const keyName = (k: N): string => String(k.name ?? k.value ?? '');
// a callee as written: f, a.f, this.#f, a.b.f; '?' for anything else
const calleeName = (c: N): string => {
	if (c.type === 'Identifier') return c.name as string;
	if (c.type !== 'MemberExpression') return '?';
	const o = c.object as N, p = c.property as N;
	const object = o.type === 'Identifier' ? o.name as string : o.type === 'ThisExpression' ? 'this' : o.type === 'MemberExpression' ? calleeName(o) : '?';
	return `${object}.${p.type === 'PrivateIdentifier' ? '#' : ''}${p.name ?? ''}`;
};
const jsxName = (o: N) => {
	const n = o.name as N;
	return (n.name ?? (n.property as N | undefined)?.name ?? '') as string;
};
const jsxAttr = (o: N, name: string): Attr => {
	const a = (o.attributes as N[]).find(x => x.type === 'JSXAttribute' && (x.name as N).name === name);
	if (!a) return undefined;
	const v = a.value as N | null;
	if (!v) return true;
	const s = v.type === 'JSXExpressionContainer' ? literal(v.expression as N) : literal(v);
	return s ?? null;
};

function chainOf(call: N, ancestors: N[], code: string): El[] {
	const src = (n: N | undefined) => (n ? code.slice(n.start, n.end) : '');
	const typeOf = (n: N | undefined) => src((n as N | undefined)?.typeAnnotation as N | undefined);
	const chain: El[] = [];
	let child = call;
	for (let i = ancestors.length - 1; i >= 0; child = ancestors[i--]) {
		const a = ancestors[i], parent = ancestors[i - 1];
		switch (a.type) {
			case 'CallExpression':
				chain.push({ t: 'call', name: calleeName(a.callee as N), node: a });
				break;
			case 'NewExpression':
				chain.push({ t: 'new', name: calleeName(a.callee as N) });
				break;
			case 'JSXElement': {
				const o = a.openingElement as N, cls = jsxAttr(o, 'class');
				chain.push({ t: 'jsx', tag: jsxName(o), cls: cls !== undefined ? cls : jsxAttr(o, 'className'), role: jsxAttr(o, 'role'), state: jsxAttr(o, 'data-state'), aside: jsxAttr(o, 'data-aside'), attr: child === o });
				break;
			}
			case 'Property': {
				if (child === a.key) break;
				const sib = new Map<string, Value>();
				if (parent?.type === 'ObjectExpression') {
					for (const p of parent.properties as N[]) {
						if (p.type !== 'Property' || p === a) continue;
						const v = p.value as N, l = value(v);
						sib.set(keyName(p.key as N), l !== undefined ? l : /^(Arrow)?Function/.test(v.type) ? 'fn' : '?');
					}
				}
				chain.push({ t: 'prop', key: keyName(a.key as N), kind: a.kind as string, sib });
				break;
			}
			case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': {
				// named by its declaration, or by the declarator, property or method it's the value of
				let name = ((a.id as N | null)?.name ?? '') as string;
				if (!name && parent?.type === 'VariableDeclarator') name = ((parent.id as N).name ?? '') as string;
				else if (!name && parent && /^(Property|MethodDefinition|PropertyDefinition)$/.test(parent.type)) name = keyName(parent.key as N);
				chain.push({ t: 'fn', name, type: typeOf(a.returnType as N | undefined) });
				break;
			}
			case 'VariableDeclarator':
				chain.push({ t: 'var', name: ((a.id as N).name ?? '') as string, type: typeOf((a.id as N).typeAnnotation as N | undefined) });
				break;
			case 'PropertyDefinition': case 'MethodDefinition':
				chain.push({ t: 'decl', name: keyName(a.key as N), type: '' });
				break;
			case 'TSAsExpression': case 'TSSatisfiesExpression':
				chain.push({ t: 'as', type: src(a.typeAnnotation as N) });
				break;
			case 'MemberExpression':
				if (a.computed && child === a.object) chain.push({ t: 'index' });
				break;
		}
	}
	return chain;
}

// The rules (docs/i18n-review/rules.json): the kind each ancestor gives,
// 'text' where the walk stops with none (a button), undefined where it
// says nothing

const questionBox = (e: El) => e.t === 'jsx' && (/^(ConfirmBox|SaveQuestion)$/.test(e.tag) || e.role === 'alertdialog' || (typeof e.cls === 'string' && e.cls.split(/\s+/).includes('confirm')));
const word = (a: Attr) => (typeof a === 'string' ? a : '');
const DATA_STATE: Record<string, Kind> = { warn: 'warning', bad: 'error', ok: 'state', empty: 'state' };

// jsx-place: a question box; a button (text, its box's kind not reaching
// it); a literal class or role; data-state by its value (an expression: a
// run-time outcome); role=status. A t() in an attribute is its element's
// label: only a question box gives it a kind.
function jsxKind(e: El & { t: 'jsx' }, chain: El[], i: number, inAttr: boolean): Kind | undefined {
	if (questionBox(e)) return 'confirm';
	if (inAttr) return undefined;
	if (/^(button|Button|a)$/.test(e.tag)) return chain.slice(i + 1).some(questionBox) ? 'confirm' : 'text';
	const w = `${word(e.cls)} ${word(e.role)}`;
	if (/\b(error|alert)\b/.test(w)) return 'error';
	if (/\b(warn|warning|risk)\b/.test(w)) return 'warning';
	if (typeof e.state === 'string' && DATA_STATE[e.state]) return DATA_STATE[e.state];
	if (e.state === null) return 'state';
	if (e.role === 'status') return 'state';
	return undefined;
}

// call-arg, today's rule(…), confirmKey(…) and hintParts(…); new-error
function callKind(e: El & { t: 'call' | 'new' }): Kind | undefined {
	const n = e.name, last = n.slice(n.lastIndexOf('.') + 1);
	if (e.t === 'new') return n.endsWith('Error') || errorClasses().has(n) ? 'error' : undefined;
	if (n === 'rule' || last === 'failed' || last === '#failed' || n === 'setProblem' || n === 'unknown' || n.endsWith('conflicts.push')) return 'error';
	if (n === 'confirmKey' || n === 'hintParts') return 'confirm';
	if (last === '#act' || last === 'act') return 'state';
	return undefined;
}

const TONE: Record<string, Kind> = { warn: 'warning', bad: 'error', ok: 'state' };
const COLOR: Record<string, Kind> = { red: 'error', yellow: 'warning' };
const literalString = (v: Value): v is string => typeof v === 'string' && v !== '?' && v !== 'fn';

// a property's value: state-slot (parent.add, add.note, an unavailable
// reason), question-shape, outcome-shape, then the property names (today's,
// error-name's, form-check's, form-warning's, state-name's, state-slot's).
// None in a table of words keyed by data values (({…})[k], as const, a
// Record<…>).
function propKind(e: El & { t: 'prop' }, chain: El[], i: number): Kind | undefined {
	const { key: k, sib: s } = e, next = chain[i + 1];
	if (next && (next.t === 'index' || (next.t === 'as' && next.type === 'const') || (next.t === 'var' && next.type.startsWith('Record<')))) return undefined;
	if (k === 'add' && (s.has('section') || s.has('of'))) return 'state';
	if (k === 'note' && next?.t === 'prop' && next.key === 'add') return 'state';
	if (s.has('onYes') && (k === 'text' || k === 'yes')) return 'confirm';
	const ask = s.get('ask');
	if (s.has('ask') && typeof ask !== 'boolean') {
		if (k === 'label') return 'confirm';
		if (k === 'detail') return 'warning';
	}
	if (/^(text|title|detail|lines|message)$/.test(k)) {
		const tone = s.get('tone'), color = s.get('color'), state = s.get('state');
		if (s.get('ok') === false) return 'error';
		if (s.get('ok') === true) return 'state';
		if (s.get('error') === true || s.get('refused') === true) return 'error';
		if (typeof tone === 'string' && TONE[tone]) return TONE[tone];
		if (s.get('warn') === true || s.get('notice') === true) return 'warning';
		if (s.get('bad') === true) return 'error';
		if (s.has('severity')) return 'warning';
		if (typeof color === 'string' && COLOR[color]) return COLOR[color];
		if (literalString(state)) return state === 'failed' || state === 'error' ? 'error' : 'state';
		if (typeof ask === 'boolean') return 'warning';
	}
	if (k === 'reason' && s.get('status') === 'unavailable') return 'state';
	if (/^(error|errors|refused|failure|failed|loadError|validate)$/.test(k) || ((k === 'check' || k === 'checkRemove') && e.kind === 'init') || /[a-z]Error$/.test(k)) return 'error';
	if (/^(warning|warnings|risk|hint|heldHint|removeNote)$/.test(k) || (k === 'note' && s.has('option'))) return 'warning';
	if (/^(empty|loading|saving|checking|locked|readOnly|noRead)$/.test(k)) return 'state';
	if (/^(ask|confirm)$/.test(k)) return 'confirm';
	return undefined;
}

// a declaration's name and type: validator, state-slot (Lock,
// ApplyMessage), error-name, question-shape (SaveQuestion), state-name,
// form-check, form-warning. Not an event handler (onChunkError). A
// function that's a property's value is the property's.
function declKind(e: El & { t: 'fn' | 'var' | 'decl' }, chain: El[], i: number): Kind | undefined {
	const n = e.name, ty = e.type, next = chain[i + 1];
	if (/^on[A-Z]/.test(n) || (e.t === 'fn' && n && next?.t === 'prop' && next.key === n)) return undefined;
	if (/\bValidator\b/.test(ty) || /^validate/.test(n)) return 'error';
	if (/^Lock( \| undefined)?$/.test(ty) || /^ApplyMessage/.test(ty)) return 'state';
	if (/(Error|Errors|ErrorText|_ERRORS|RefusedText)$|^(ERRORS|errorText)$|[a-z]Refusal$/.test(n)) return 'error';
	if (/^SaveQuestion/.test(ty) || /[a-z]Hint$/.test(n)) return 'warning';
	if (/Problems$|_ASKED_CHANGED$/.test(n)) return 'error';
	if (/^(NO|NOTHING)_[A-Z0-9_]+$|^no[A-Z]\w*Text$|(^|_)READ_ONLY(_|$)|^(readOnly|noRead)$|Withheld$|Blocked$/.test(n)) return 'state';
	if (/^check[A-Z]\w*$/.test(n)) return 'error';
	if (/^hint[A-Z]\w*$|^removeNote$|(^|_)RISK$/.test(n)) return 'warning';
	if (/Validators$/.test(n)) return 'error';
	return undefined;
}

function placeOf(call: N, ancestors: N[], names: Set<string>, protects: Set<string>, code: string): Place {
	const place: Place = { inMessage: false };
	for (let i = 0; i < ancestors.length - 1; i++) {
		const a = ancestors[i];
		if (a.type === 'CallExpression' && (a.callee as N).type === 'Identifier' && names.has((a.callee as N).name as string)) place.inMessage = true;
	}
	const chain = chainOf(call, ancestors, code);
	const firstJsx = chain.find(e => e.t === 'jsx');
	const inAttr = firstJsx?.t === 'jsx' && firstJsx.attr;
	let rule: Kind | undefined;
	chain.forEach((e, i) => {
		if (e.t === 'call') {
			const arg = (e.node.arguments as N[])[0];
			if (place.wrapper === undefined && e.name === 'aside') place.wrapper = literal(arg) ?? '?';
			if (place.wrapper === undefined && e.name === 'keyHint') place.wrapper = 'hint';
			if (place.marker === undefined && protects.has(e.name)) place.marker = literal(arg) ?? '?';
		}
		if (e.t === 'jsx' && place.wrapper === undefined && e.aside !== undefined) place.wrapper = typeof e.aside === 'string' ? e.aside : '?';
		if (rule) return;
		rule = e.t === 'jsx' ? jsxKind(e, chain, i, inAttr)
			: e.t === 'call' || e.t === 'new' ? callKind(e)
			: e.t === 'prop' ? propKind(e, chain, i)
			// a name or type says what's returned, an aside in it said as one
			: place.wrapper !== undefined ? undefined
			: e.t === 'fn' || e.t === 'var' || e.t === 'decl' ? declKind(e, chain, i)
			: e.t === 'as' && /\bValidator\b/.test(e.type) ? 'error' : undefined;
	});
	const marked = (PROTECTED as readonly string[]).includes(place.marker!) ? place.marker as Kind : undefined;
	place.protected = marked ?? (rule === 'text' ? undefined : rule);
	return place;
}

export interface Message { id: string; english: string; call: N; params?: N; place: Place }

// a call's kind: its id's aside, else what its place says, else text
export const kindAt = (m: Message): Kind => idAside(m.id) ?? m.place.protected ?? (m.id.startsWith('sewr.client.') ? 'error' : 'text');

// What's wrong with a call's kind and place: an aside outside its
// wrapper, inside a protect() or where a protected text is; another kind
// (a protected one too) inside a wrapper; a protect() of a kind that
// isn't a protected one. A call in another's params is part of that
// message (its placeholder's value), whatever it is.
export function kindProblems(m: Message): string[] {
	const aside = idAside(m.id);
	const { wrapper, marker, protected: guarded, inMessage } = m.place;
	const out: string[] = [];
	if (marker !== undefined && !(PROTECTED as readonly string[]).includes(marker)) out.push(`protect('${marker}', …): not a protected kind (${PROTECTED.join(', ')})`);
	if (aside) {
		if (wrapper !== aside && !inMessage) out.push(`a ${aside} outside aside('${aside}', …)${wrapper ? ` (in a ${wrapper} one)` : ''}`);
		if (marker !== undefined) out.push(`a ${aside} inside protect('${marker}', …) (never hidden)`);
		else if (guarded) out.push(`a ${aside} where a ${guarded} is said (never hidden)`);
	} else if (wrapper && !inMessage) {
		out.push(`${guarded ? `a ${guarded}` : 'not an aside'} (its id has no .${wrapper}.) inside aside('${wrapper}', …)`);
	}
	return out;
}

// a module's syntax tree (oxc's, as the build reads it)
export const parseSource = (code: string, file: string) => parseAst(code, { lang: file.endsWith('x') ? 'tsx' : file.endsWith('.ts') ? 'ts' : 'js' });

// a module's t calls with a literal id and English, and its protect(kind,
// text) calls (core's, by the names it's imported as)
function read(code: string, file: string): { messages: Message[]; protects: N[] } {
	const ast = parseSource(code, file);
	const names = importedAs(ast, 't', 'i18n.ts');
	const protectNames = importedAs(ast, 'protect', 'locale.ts');
	const messages: Message[] = [], protects: N[] = [];
	if (!names.size) return { messages, protects };
	const ancestors: N[] = [];
	const visit = (node: unknown) => {
		if (!node || typeof node !== 'object') return;
		if (Array.isArray(node)) return node.forEach(visit);
		const n = node as N;
		const typed = typeof n.type === 'string';
		const callee = n.callee as N | undefined;
		if (typed && n.type === 'CallExpression' && callee!.type === 'Identifier') {
			if (names.has(callee!.name as string)) {
				const [a, b, c] = n.arguments as N[];
				const id = literal(a), english = literal(b);
				if (id !== undefined && english !== undefined) messages.push({ id, english, call: n, params: c, place: placeOf(n, ancestors, names, protectNames, code) });
			} else if (protectNames.has(callee!.name as string)) protects.push(n);
		}
		if (typed) ancestors.push(n);
		for (const k in n) if (k !== 'type' && k !== 'start' && k !== 'end') visit(n[k]);
		if (typed) ancestors.pop();
	};
	visit(ast);
	return { messages, protects };
}
export const messagesIn = (code: string, file: string): Message[] => read(code, file).messages;

const sources = (dir: string): string[] => readdirSync(dir).flatMap(f => {
	const p = join(dir, f);
	return statSync(p).isDirectory() ? sources(p) : /\.tsx?$/.test(f) && !f.endsWith('.d.ts') ? [p] : [];
});

// every message of the sources: each id's English; problems, one a line
export function catalogue(): { english: Map<string, string>; ids: Map<string, Set<string>>; kinds: Map<string, Kind>; problems: string[] } {
	const english = new Map<string, string>();
	const ids = new Map<string, Set<string>>();
	const kinds = new Map<string, Kind>(), inMessages = new Map<string, Kind>();
	const problems: string[] = [];
	for (const file of ROOTS.flatMap(sources)) {
		const code = readFileSync(file, 'utf8');
		for (const m of messagesIn(code, file)) {
			const at = `${file.slice(UI.length + 1)}:${code.slice(0, m.call.start).split('\n').length}: ${m.id}`;
			for (const p of kindProblems(m)) problems.push(`${at}: ${p}`);
			// the kind of its places, a protected one over text; a value in
			// another's params counts only for an id never said on its own
			const k = kindAt(m), into = m.place.inMessage ? inMessages : kinds, was = into.get(m.id);
			if (!was || (was === 'text' && k !== 'text')) into.set(m.id, k);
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
	for (const [id, k] of inMessages) if (!kinds.has(id)) kinds.set(id, k);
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
// as t`English${value}…`, and each protect(kind, text) as (text), so the
// marker costs nothing at run time; undefined when there's none. code is JavaScript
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
	const { messages, protects } = read(code, file);
	// protect(kind, text) as (text): it gives text back as it is
	for (const p of protects) {
		const [kind, value] = p.arguments as N[];
		if ((p.arguments as N[]).length !== 2 || kind.type === 'SpreadElement' || value.type === 'SpreadElement') continue;
		calls.push({ start: p.start, end: p.end, write: () => `(${text(value.start, value.end)})` });
	}
	for (const m of messages) {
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
