// What checking a definition (ext.ts) is made of: the checks each part of
// one uses (plugin-page.ts's widgets, slots.ts's contributions, ext.ts's
// top level), and the two outcomes of finding something wrong.
//
// A fault (DefError) refuses the whole definition: JSON that isn't as
// described, names outside their character sets, counts and lengths over
// their limits, anything known but invalid. Something the client doesn't
// know (unknown()), which a newer client may (a widget, a field type, a
// key in a contribution or a shared entry), leaves out only what uses it:
// while an entry or a contribution is checked (collecting()), it's noted
// and the check goes on with the rest, so a fault anywhere still refuses;
// outside one (the definition's own keys, which are closed) it's a fault.

import { BAD_TEXT, isObj, own } from './format-value.ts';
import { t } from './i18n.ts';
import { wording } from './locale.ts';

export class DefError extends Error {}

// what the entry or contribution being checked has that the client
// doesn't know; undefined outside one (checking is synchronous)
let unknowns: string[] | undefined;

// something the client doesn't know, at `at`: noted for the entry or
// contribution being checked, a fault outside one
export function unknown(at: string, what: string): void {
	if (!unknowns) throw new DefError(`${at}: ${what}`);
	if (unknowns.length < 8) unknowns.push(`${at}: ${what}`);
}

// check() with what it found the client doesn't know
export function collecting<T>(check: () => T): { value: T; unknown: string[] } {
	const outer = unknowns;
	unknowns = [];
	try {
		const value = check();
		return { value, unknown: unknowns };
	} finally {
		unknowns = outer;
	}
}

export { BAD_TEXT, isObj, own };

// names that would mean something to a plain object
export const RESERVED = new Set(['__proto__', 'constructor', 'prototype', 'hasOwnProperty', 'toString', 'valueOf', 'isPrototypeOf',
	'propertyIsEnumerable', 'toLocaleString', '__defineGetter__', '__defineSetter__', '__lookupGetter__', '__lookupSetter__']);

export const ID = /^[a-z][a-z0-9_]{0,31}$/;          // a source, action, input or guard
export const FILE_NAME = /^[a-z][a-z0-9-]{0,31}$/;   // a definition's id (its file's name), a page's sub
export const FIELD = /^[A-Za-z0-9_]{1,64}$/;         // a column or a reply's key
export const OPTION = /^[A-Za-z0-9_]{1,64}$/;        // a UCI option
export const CONFIG = /^[a-z0-9_-]{1,32}$/;
export const SECTION = /^(@[A-Za-z0-9_]{1,32}\[\d{1,2}\]|[A-Za-z0-9_]{1,64})$/;
export const TYPE = /^[A-Za-z0-9_]{1,32}$/;          // a UCI section type
export const OBJECT = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/;
export const METHOD = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,63}$/;
export const PROTO = /^[a-z0-9][a-z0-9_-]{0,31}$/;   // a netifd protocol
export const MODULE = /^[A-Za-z0-9_-]{1,55}$/;       // a kernel module, as the kernel names it: no path
export const SLOT = /^[a-z][a-z0-9.]{0,31}$/;
export const PATH = /^\/[a-z0-9/-]{0,63}$/;        // a built-in page's
export const LABEL_KEY = /^[a-z0-9._-]{1,64}$/;      // a label's translation key

// an object with only the keys allowed (one it doesn't know: unknown())
// and those required
export function keys(v: unknown, at: string, allowed: string[], required: string[] = []): Record<string, unknown> {
	if (!isObj(v)) throw new DefError(t('sewr.core.check.not_an_object', '{at}: not an object', { at }));
	for (const k of Object.keys(v)) if (!allowed.includes(k)) unknown(at, BAD_TEXT.test(k) ? t('sewr.core.ext-check.an_unknown_key_that_isn', 'an unknown key that isn\'t plain text') : t('sewr.core.ext-check.unknown_key', 'unknown key “{key}”', { key: k.slice(0, 40) }));
	for (const k of required) if (!own(v, k)) throw new DefError(t('sewr.core.ext-check.is_missing', '{at}: “{key}” is missing', { at, key: k }));
	return v;
}

// the texts checked while noting (noting()), each where it is, with its
// key if it has one; undefined outside (checking is synchronous)
export interface Prose { at: string; text: string; key?: string }
let prose: Prose[] | undefined;

// check() with the texts it checked (text()), keyed or not
export function noting<T>(check: () => T): { value: T; prose: Prose[] } {
	const outer = prose;
	prose = [];
	try {
		const value = check();
		return { value, prose };
	} finally {
		prose = outer;
	}
}

// A label, help or message: a string, or { text, key } (key: the text's
// translation key, for a later translation package; the text is shown).
// Noted with its key, if it has one, while noting.
export function text(v: unknown, at: string, max: number, multiline = false): string {
	const tv = keyedText(v, at, max, multiline);
	prose?.push({ at, ...tv });
	return worded(tv, max, multiline);
}

// A text as shown: its key's words in the UI's language, else its English
// (docs/i18n.md, For (e): a definition is worded where it's checked). A
// definition is checked again when the language changes (filesKey has it).
// Words, not a message: a definition's text has no placeholders. Held to
// what its English is (its length, its lines), else the English.
function worded({ text, key }: { text: string; key?: string }, max: number, multiline: boolean): string {
	const w: unknown = key !== undefined && Object.hasOwn(wording.byId, key) ? wording.byId[key] : undefined;
	return typeof w === 'string' && w.length <= max && w.trim() && !BAD_TEXT.test(w) && (multiline || !w.includes('\n')) ? w : text;
}

// a value a definition may write as a label is written ({ text, key }, a
// state's), which isn't prose: not noted
export const textValue = (v: unknown, at: string, max: number): string => keyedText(v, at, max, false).text;

function keyedText(v: unknown, at: string, max: number, multiline: boolean): { text: string; key?: string } {
	if (isObj(v)) {
		const o = keys(v, at, ['text', 'key'], ['text', 'key']);
		const key = name(o.key, `${at}.key`, LABEL_KEY);
		return { text: keyedText(o.text, `${at}.text`, max, multiline).text, key };
	}
	if (typeof v !== 'string') throw new DefError(t('sewr.core.ext-check.not_a_string', '{at}: not a string', { at }));
	if (v.length > max) throw new DefError(t('sewr.core.ext-check.longer_than_characters', '{at}: longer than {max} characters', { at, max }));
	if (BAD_TEXT.test(v) || (!multiline && v.includes('\n'))) throw new DefError(t('sewr.core.ext-check.control_characters', '{at}: control characters', { at }));
	if (!v.trim()) throw new DefError(t('sewr.core.ext-check.empty', '{at}: empty', { at }));
	return { text: v };
}

// the key of a text text() has checked, if it has one
export const textKey = (v: unknown): string | undefined => (isObj(v) && typeof v.key === 'string' ? v.key : undefined);

export const optText = (o: Record<string, unknown>, k: string, at: string, max: number, multiline = false) =>
	own(o, k) ? text(o[k], `${at}.${k}`, max, multiline) : undefined;

export function name(v: unknown, at: string, re: RegExp): string {
	if (typeof v !== 'string' || !re.test(v) || RESERVED.has(v)) throw new DefError(t('sewr.core.ext-check.not_a_valid_name', '{at}: not a valid name', { at }));
	return v;
}

export function list<T>(v: unknown, at: string, max: number, each: (x: unknown, at: string) => T, min = 0): T[] {
	if (!Array.isArray(v)) throw new DefError(t('sewr.core.ext-check.not_a_list', '{at}: not a list', { at }));
	if (v.length > max) throw new DefError(t('sewr.core.check.more_than_entries', '{at}: more than {max} entries', { at, max }));
	if (v.length < min) throw new DefError(t('sewr.core.ext-check.fewer_than_entries', '{at}: fewer than {min} entries', { at, min }));
	return v.map((x, i) => each(x, `${at}[${i}]`));
}

export function int(v: unknown, at: string, min: number, max: number): number {
	if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new DefError(t('sewr.core.check.not_a_whole_number', '{at}: not a whole number from {min} to {max}', { at, min, max }));
	return v;
}

export function bool(v: unknown, at: string): boolean {
	if (typeof v !== 'boolean') throw new DefError(t('sewr.core.ext-check.not_true_or_false', '{at}: not true or false', { at }));
	return v;
}

// One of a set the client knows (a widget, a format, an enum's value): a
// string it doesn't know is unknown() (fallback stands in for it, so the
// check goes on), anything else a fault.
export function oneOf<T extends string>(v: unknown, at: string, known: readonly T[], what: string, fallback: T): T {
	if (typeof v !== 'string' || v.length > 64 || BAD_TEXT.test(v)) throw new DefError(t('sewr.core.ext-check.not_one_of', '{at}: not one of {known}', { at, known: known.join(', ') }));
	if (known.includes(v as T)) return v as T;
	unknown(at, `unknown ${what} “${v}”`);
	return fallback;
}
