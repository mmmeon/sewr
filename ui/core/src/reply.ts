// Buttons that use a reply (docs/extensions.md): a call with a form's
// values put in ({ row }, { parent }, { field }: only ever to the
// definition's own object, which the checker holds it to), and what its
// reply says, checked before anything of it is used: `fill` (values for
// the form's fields, rows for a child list), `show` (a text to show, copy,
// save and draw as a QR code), and every reply's `notes` and `error`.
// Small, and without the checker: the Interfaces screen uses it.

import { refusal, uciText as text, toBase64, uciList, type UciValue } from './client.ts';
import { CALL_MAX, type Field, TEXT_MAX, validateField } from './form.ts';
import { int32, INT32_TEXT, isObj, NOT_PLAIN, own, plainLine, shownChars, shownLine } from './format-value.ts';
import type { Action } from './plugin-page.ts';
import { fromBase64 } from './sha256.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

type Json = any;
export const LIST_MAX = 64;      // entries of a list a reply fills
export const CHILDREN_MAX = 256; // rows a reply adds
export { TEXT_MAX };             // a textarea, a text shown
export const BINARY_MAX = 24576; // a binary file read into a textarea: its base64 is at most TEXT_MAX
export const FILE_MAX = 1 << 20; // a file's text or base64 in a reply (ubus's limit a message)
export { CALL_MAX };

// a text's size as it's sent: the limits are in bytes, not characters
export const byteLength = (s: string) => new TextEncoder().encode(s).length;

// what's said of a text or a file that holds a key
export const SHOW_SECRET_NOTE = () => protect('warning', t('sewr.core.reply.show_secret_note', 'This holds a private key: whoever has it (the text, the file or a photo of the code) can use it.'));

// --- the call

// what a call's form values come from: the row and its parent (values as
// edited, names: their sections'), and a panel's fields
export interface CallValues {
	row?: Record<string, UciValue>;
	rowName?: string;
	parent?: Record<string, UciValue>;
	parentName?: string;
	fields?: Record<string, UciValue>;
	host?: string;  // the router's address as the client reaches it
	upload?: string; // the id of the page's upload, checked
}

// an address as a call takes it: without [ ]
export const bareHost = (host: string) => host.replace(/^\[(.*)\]$/, '$1');

// A call's "types": the params (by name, at the top) it sends as other than
// a string; "int" alone, a 32-bit integer (docs/extensions.md, What a plugin
// receives). Everything else a placeholder puts in is a string.
export type ParamTypes = Record<string, 'int'>;
export const PARAM_TYPES = ['int'] as const;

// a call's params with those its types mark int made numbers, where each
// is one (int32); one that isn't stays as it is, for notSent to say
export function typedParams<P extends Record<string, unknown> | undefined>(params: P, types: ParamTypes | undefined): P {
	if (!types || !params) return params;
	const out: Record<string, unknown> = { ...params };
	for (const k of Object.keys(types)) {
		const n = int32(out[k]);
		if (n !== undefined) out[k] = n;
	}
	return out as P;
}

// Why a call isn't made: a param its types mark int whose value isn't a
// 32-bit integer (an "n/a", a counter past 2^31, a list); undefined when
// it may go. Never sent as the text: the plugin declares an int and rpcd
// would refuse it.
export function notSent(spec: { types?: ParamTypes }, c: { params?: Record<string, unknown> }): string | undefined {
	for (const k of Object.keys(spec.types ?? {})) {
		const v = c.params?.[k];
		// (left out: a panel's optional field left empty)
		if (typeof v === 'number' || (c.params && !(k in c.params))) continue;
		const tv = Array.isArray(v) ? v.join(' ') : String(v ?? '');
		return protect('error', t('sewr.core.reply.isn_t_not_sent', '{option} “{given}” isn\'t {int32_text}: not sent', { option: k, given: tv.length > 40 ? `${tv.slice(0, 40)}…` : tv, int32_text: INT32_TEXT() }));
	}
	return undefined;
}

// the call with its form values put in (and its types: typedParams; what
// isn't one, notSent says)
export function callWith<T extends { object: string; method: string; params?: Json; types?: ParamTypes }>(spec: T, v: CallValues): { object: string; method: string; params?: Record<string, unknown> } {
	const value = (from: Record<string, UciValue> | undefined, name: string | undefined, o: string) => (o === '.name' ? name ?? '' : from?.[o] ?? '');
	const put = (p: Json): Json => {
		if (Array.isArray(p)) return p.map(put);
		if (!isObj(p)) return p;
		const keys = Object.keys(p);
		if (keys.length === 1 && p.host === true) return bareHost(v.host ?? '');
		if (keys.length === 1 && p.upload === true) return v.upload ?? '';
		if (keys.length === 1 && typeof p[keys[0]] === 'string') {
			if (keys[0] === 'row') return value(v.row, v.rowName, p.row as string);
			if (keys[0] === 'parent') return value(v.parent, v.parentName, p.parent as string);
			if (keys[0] === 'field') return v.fields?.[p.field as string] ?? '';
		}
		return Object.fromEntries(Object.entries(p).map(([k, x]) => [k, put(x)]));
	};
	return { object: spec.object, method: spec.method, ...(spec.params !== undefined ? { params: typedParams(put(spec.params) as Record<string, unknown>, spec.types) } : {}) };
}

// --- a panel's text

// A textarea's text as it's sent: line ends CR LF and CR made LF, a
// leading byte order mark dropped; then printable only (tab and new line
// the only control characters), at most TEXT_MAX.
export function panelText(s: string): { value: string } | { error: string } {
	const value = s.replace(/^﻿/, '').replace(/\r\n?/g, '\n');
	if (byteLength(value) > TEXT_MAX) return { error: t('sewr.core.common.longer_than_kib', 'Longer than {kib} KiB', { kib: TEXT_MAX / 1024 }) };
	if (!shownChars(value)) return { error: t('sewr.core.common.not_plain_text', 'Not plain text (it has control characters)') };
	return { value };
}

export const NOT_UTF8 = () => protect('error', t('sewr.core.reply.not_utf8', 'Not plain text (it isn\'t UTF-8)'));

// A local file's bytes as a textarea takes them, in either client; as
// bytes, its base64.
export function fileBytesText(bytes: Uint8Array, binary?: boolean): { text: string } | { error: string } {
	if (binary) return { text: toBase64(bytes) };
	try {
		return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
	} catch {
		return { error: NOT_UTF8() };
	}
}

// a list field as typed in one line: entries between commas or spaces
export const splitList = (s: string) => s.split(/[\s,]+/).filter(Boolean);

// --- replies

// a message: a string or { text, key }, as text (undefined: not one)
function message(v: unknown, max = 400): string | undefined {
	const tv = isObj(v) && typeof v.text === 'string' ? v.text : v;
	if (typeof tv !== 'string' || !tv.trim() || !shownLine(tv)) return undefined;
	return tv.length > max ? `${tv.slice(0, max)}…` : tv;
}

// a reply's messages (one, or a list), at most max lines
export function messages(v: unknown, max = 300): string[] {
	const all = Array.isArray(v) ? v : v === undefined ? [] : [v];
	const out = all.slice(0, max).map(x => message(x) ?? t('sewr.core.reply.not_plain_line', '(a line the router sent that isn\'t plain text)'));
	if (all.length > max) out.push(t('sewr.core.reply.and_more', '… and {count} more', { count: all.length - max }));
	return out;
}

// an app plugin's refusal (api/README.md, Errors; docs/extensions.md):
// busy in words, another code as it is; undefined for any other reply
export const refusalText = (r: Json): string | undefined => {
	const no = refusal(r);
	return no === undefined ? undefined : no === 'busy' ? ACTION_BUSY_REFUSED() : t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: shownLine(no) ? no.slice(0, 40) : '?' });
};

// a reply's error: its messages, or its refusal (then nothing else of it
// is used)
const errorOf = (r: Json): string[] | undefined => (isObj(r) && own(r, 'error') ? messages(r.error)
	: refusalText(r) !== undefined ? [refusalText(r)!] : undefined);

export interface Fill {
	values: Record<string, UciValue>;   // by option
	children: Record<string, UciValue>[]; // new rows of a child list
	notes: string[];
}

// One row's values from a reply, each checked by its field's own checks
// (type, choices, bounds, validator; a list at most LIST_MAX entries), or
// what's wrong. fields: those it may fill.
function rowValues(v: unknown, fields: Field[], at: string): { values: Record<string, UciValue> } | { error: string } {
	if (!isObj(v)) return { error: t('sewr.core.reply.not_a_set_of_values', '{at}: not a set of values', { at }) };
	const values: Record<string, UciValue> = {};
	for (const [o, x] of Object.entries(v)) {
		const f = fields.find(y => y.option === o && !o.startsWith('.') && !y.derive && !y.hidden);
		if (!f) return { error: t('sewr.core.reply.isn_t_a_field_it', '{plain, select, yes {{at}: “{option}” isn\'t a field it may fill} other {{at}: an option isn\'t a field it may fill}}', { at, plain: plainLine(o) ? 'yes' : 'no', option: o.slice(0, 40) }) };
		const value: UciValue | undefined = typeof x === 'string' ? x
			: Array.isArray(x) && x.length <= LIST_MAX && x.every(y => typeof y === 'string') ? x as string[] : undefined;
		if (value === undefined) return { error: t('sewr.core.reply.not_a_text_or_a', '{at}: {label}: not a text or a list of at most {list_max}', { at, label: f.label, list_max: LIST_MAX }) };
		if (Array.isArray(value) !== (f.type === 'list')) return { error: f.type === 'list' ? t('sewr.core.reply.field_not_a_list', '{at}: {label}: not a list', { at, label: f.label }) : t('sewr.core.reply.field_a_list', '{at}: {label}: a list', { at, label: f.label }) };
		if ((Array.isArray(value) ? value : [value]).some(y => !(f.type === 'textarea' ? shownChars(y) : shownLine(y)))) return { error: t('sewr.core.reply.not_plain_text', '{at}: {label}: not plain text', { at, label: f.label }) };
		const bad = validateField({ ...f, choices: Array.isArray(f.choices) ? f.choices : undefined, suggestions: undefined }, value);
		if (bad) return { error: `${at}: ${f.label}: ${bad}` };
		values[o] = value;
	}
	return { values };
}

// A fill reply (fields: those its values may fill; childFields: a child
// list's, for its children), or why nothing of it is taken: its error, a
// value a field doesn't take, an option no field it may fill has.
export function readFill(r: Json, fields: Field[], childFields?: Field[]): { ok: true; fill: Fill } | { ok: false; lines: string[] } {
	const error = errorOf(r);
	if (error) return { ok: false, lines: error.length ? error : [t('sewr.core.common.router_refused', 'The router refused it')] };
	if (!isObj(r)) return { ok: false, lines: [t('sewr.core.reply.the_router_s_answer_isn', 'The router\'s answer isn\'t one this button takes')] };
	const vals = rowValues(r.values ?? {}, fields, t('sewr.core.reply.values', 'Values'));
	if ('error' in vals) return { ok: false, lines: [vals.error] };
	const children: Record<string, UciValue>[] = [];
	if (r.children !== undefined) {
		if (!Array.isArray(r.children) || !childFields) return { ok: false, lines: [t('sewr.core.reply.rows_not_something_this_button', 'Rows: not something this button can add')] };
		if (r.children.length > CHILDREN_MAX) return { ok: false, lines: [t('sewr.core.reply.rows_more_than', 'Rows: more than {children_max}', { children_max: CHILDREN_MAX })] };
		for (const [i, c] of r.children.entries()) {
			const x = rowValues(c, childFields, t('sewr.core.reply.row', 'Row {number}', { number: i + 1 }));
			if ('error' in x) return { ok: false, lines: [x.error] };
			children.push(x.values);
		}
	}
	return { ok: true, fill: { values: vals.values, children, notes: messages(r.notes) } };
}

export interface Show {
	text: string;
	name: string;   // a file name for it
	notes: string[];
}

// a file name only: no /, no leading . (else fallback's)
export const fileName = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_][A-Za-z0-9._ -]{0,63}$/.test(s) && !s.endsWith(' ');

// A show reply, or why there's nothing to show.
export function readShow(r: Json, fallback = 'download.txt'): { ok: true; show: Show } | { ok: false; lines: string[] } {
	const error = errorOf(r);
	if (error) return { ok: false, lines: error.length ? error : [t('sewr.core.common.router_refused', 'The router refused it')] };
	if (!isObj(r) || typeof r.text !== 'string') return { ok: false, lines: [t('sewr.core.reply.the_router_s_answer_has', 'The router\'s answer has no text')] };
	const tv = panelText(r.text);
	if ('error' in tv) return { ok: false, lines: [t('sewr.core.reply.the_router_s_text', 'The router\'s text: {error}', { error: tv.error })] };
	return { ok: true, show: { text: tv.value, name: fileName(r.name) ? r.name : fallback, notes: messages(r.notes) } };
}

// A file a reply makes (a download block): its text, or its bytes as
// base64 in `data`; saved as it came, so its text isn't held to anything.
export interface FileReply {
	bytes: Uint8Array;
	name: string;
	notes: string[];
}

export function readFile(r: Json, fallback: string): { ok: true; file: FileReply } | { ok: false; lines: string[] } {
	const error = errorOf(r);
	if (error) return { ok: false, lines: error.length ? error : [t('sewr.core.common.router_refused', 'The router refused it')] };
	const raw = isObj(r) ? r.text ?? r.data : undefined;
	if (typeof raw !== 'string') return { ok: false, lines: [t('sewr.core.reply.the_routers_answer_has', 'The router\'s answer has no file')] };
	if (raw.length > FILE_MAX) return { ok: false, lines: [t('sewr.core.reply.the_file_is_larger_than', 'The file is larger than {kib} KiB', { kib: FILE_MAX / 1024 })] };
	const bytes = typeof r.text === 'string' ? new TextEncoder().encode(raw) : fromBase64(raw);
	if (!bytes) return { ok: false, lines: [t('sewr.core.reply.the_router_s_file_isn', 'The router\'s file isn\'t base64')] };
	return { ok: true, file: { bytes, name: fileName(r.name) ? r.name : fallback, notes: messages(r.notes) } };
}

// What a file block's read says: its text as the textarea has it, and a
// version the write sends back, so a file changed meanwhile isn't
// overwritten (the plugin's to compare, as sewr-cron's).
export function readFileText(r: Json): { ok: true; text: string; version?: string; notes: string[] } | { ok: false; lines: string[] } {
	const error = errorOf(r);
	if (error) return { ok: false, lines: error.length ? error : [t('sewr.core.common.router_refused', 'The router refused it')] };
	if (!isObj(r) || typeof r.text !== 'string') return { ok: false, lines: [t('sewr.core.reply.the_router_s_answer_has', 'The router\'s answer has no text')] };
	const tv = panelText(r.text);
	if ('error' in tv) return { ok: false, lines: [t('sewr.core.reply.the_file', 'The file: {error}', { error: tv.error })] };
	// bytes that weren't UTF-8, replaced on the way here: a Save would write the marks over them
	if (tv.value.includes('\ufffd')) return { ok: false, lines: [t('sewr.core.reply.file_not_utf8', 'The file: {not_utf8}', { not_utf8: NOT_UTF8() })] };
	const v = r.version;
	return { ok: true, text: tv.value, ...(typeof v === 'string' && v.length <= 128 && shownLine(v) ? { version: v } : {}), notes: messages(r.notes) };
}

// whether a field has a value worth saying (a flag: on)
export const hasValue = (f: Pick<Field, 'type'>, v: UciValue | undefined) => (f.type === 'flag' ? text(v) === '1' : uciList(v).some(x => x.trim()));

// what a value says when a fill took it or kept it (a secret's never; a flag's its label)
export const filledText = (f: Pick<Field, 'label' | 'secret' | 'type'>, v: UciValue | undefined) =>
	(f.secret || f.type === 'flag' || !uciList(v).length ? f.label : `${f.label} ${uciList(v).join(', ') || text(v)}`);

// --- a button

export const ACTION_BUSY = () => protect('state', t('sewr.core.reply.action_busy', 'Busy: try again when it has finished.'));
// the same, as an app plugin's refusal
export const ACTION_BUSY_REFUSED = () => protect('error', t('sewr.core.reply.action_busy_refused', 'Busy: try again when it has finished.'));
export const NOT_NOW = () => protect('state', t('sewr.core.reply.not_now', 'Not available now'));

// why a button can't be pressed now, as actionState says
// (upload: it takes the upload's id, and there's none checked; unmet:
// what it needs besides isn't there either)
export const UPLOAD_FIRST = () => protect('state', t('sewr.core.reply.upload_first', 'Upload a file and let the router check it first.'));
export const buttonOff = (a: Pick<Action, 'unavailable'>, st: { missing: boolean; busy: boolean; upload?: boolean; unmet?: boolean }) =>
	(st.upload && !st.unmet ? UPLOAD_FIRST() : st.missing ? a.unavailable ?? NOT_NOW() : st.busy ? ACTION_BUSY() : undefined);

// the form values a call's parameters take (a Generate's, a row's button's)
export const formValuesInCall = (c: { params?: Json }): ({ row: string } | { parent: string } | { field: string })[] => {
	const walk = (p: Json): any[] => (Array.isArray(p) ? p.flatMap(walk)
		: isObj(p) ? (Object.keys(p).length === 1 && ['row', 'parent', 'field'].some(k => typeof p[k] === 'string') ? [p] : Object.values(p).flatMap(walk)) : []);
	return walk(c.params);
};

// What a button can do now: off while a needs source has no data, or while
// its busyWhile source has a row, unless that row started more than
// maxSeconds ago (stale: then it says for how long). now: epoch seconds.
export function actionState(a: Pick<Action, 'needs' | 'busyWhile'>, rows: (source: string) => Record<string, string>[] | undefined, now: number): { missing: boolean; busy: boolean; staleFor?: number } {
	const missing = a.needs.some(s => !rows(s)?.length);
	const b = a.busyWhile;
	const row = b ? rows(b.source)?.at(-1) : undefined;
	if (!b || !row) return { missing, busy: false };
	const since = b.since ? Number(row[b.since]) : NaN;
	if (b.maxSeconds && Number.isFinite(since) && now - since > b.maxSeconds) return { missing, busy: false, staleFor: now - since };
	return { missing, busy: true };
}

// a call's answer: an exit status as the action says it, or the first
// line of what it printed on stderr (any other answer: it went through)
// A reply's error comes first (never done, with its detail when that is one
// plain line), then a refusal, as errorOf
// and a file's save read them.
export function execOutcome(a: Pick<Action, 'done' | 'exit'>, reply: Json): { ok: boolean; message?: string } {
	if (isObj(reply) && own(reply, 'error')) {
		const said = messages(reply.error).join('\n') || protect('error', t('sewr.core.common.failed', 'Failed'));
		// (a plugin's detail, when it is one plain line: "failed: kill: (1503) - No such process")
		const detail = typeof reply.detail === 'string' && reply.detail.trim() && shownLine(reply.detail) ? reply.detail.slice(0, 200) : undefined;
		return { ok: false, message: detail ? `${said}: ${detail}` : said };
	}
	const no = refusalText(reply);
	if (no !== undefined) return { ok: false, message: no };
	if (!isObj(reply) || typeof reply.code !== 'number' || reply.code === 0) return { ok: true, ...(a.done ? { message: a.done } : {}) };
	const known = a.exit[String(reply.code)];
	const line = typeof reply.stderr === 'string' ? reply.stderr.trim().split('\n')[0].slice(0, 200) : '';
	const err = shownLine(line) ? line : NOT_PLAIN();
	return { ok: false, message: known ?? (err ? t('sewr.core.reply.failed_exit_status_error', 'Failed (exit status {code}): {error}', { code: reply.code, error: err }) : t('sewr.core.reply.failed_exit_status', 'Failed (exit status {code})', { code: reply.code })) };
}

// A text that may be a fragment ("Optional", a package definition's help
// written without a full stop), closed as a sentence so sentences() can
// put another after it: a text that already ends a sentence (. ! ?, an
// ellipsis or CJK full stop, perhaps before a closing quote or bracket)
// is as it was. Escaped, as the terminal has a stand-in for each
// character core's source says (tui/test/glyphs.test.tsx).
// Here, beside the panels' texts, as reply.ts is outside the web's first
// load and both its users import it already.
export function closed(text: string): string {
	if (!text || /[.!?\u2026\u3002\uff01\uff1f]["'\u201d\u2019)\]]*$/u.test(text.trim())) return text;
	return t('sewr.core.common.closed_sentence', '{text}.', { text: text.trim() });
}
