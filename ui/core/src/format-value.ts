// A value as a definition's widgets show it, by its format (plugin-page.ts
// checks them): a page's values and tables, a protocol's status on
// Interfaces. A module of its own: Interfaces uses it without the checker.

import { formatBps, formatBytes, formatRate, dbmText } from './format.ts';
import { priorityText } from './syslog.ts';
import { t } from './i18n.ts';
import { fixed, formatDateTime, formatTime } from './intl.ts';

export type Format = 'text' | 'number' | 'bps' | 'bytes-rate' | 'ms' | 'bytes' | 'time' | 'time-ms' | 'ago' | 'seconds' | 'percent' | 'url' | 'state' | 'signal' | 'priority' | 'message';

// small checks a screen needs without the checker (ext-check.ts hands
// them on): own key, plain object, text that's safe to draw
export const own = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
// a list of strings (a UCI list's value, a reply's names)
export const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string');
// control characters (C1 too: a terminal obeys those), the bidirectional marks and overrides that make
// text read other than it is, the line and paragraph separators (U+2028, U+2029: a
// browser breaks the line there, a terminal miscounts the width) and characters that don't show
export const BAD_TEXT = /[\x00-\x08\x0b-\x1f\x7f-\x9f؜​-‏‪-‮\u2028\u2029⁠-⁩﻿]/;
// one line of plain text, and what's shown for a value that isn't
export const plainLine = (s: string) => !BAD_TEXT.test(s) && !s.includes('\n');
export const NOT_PLAIN = () => t('sewr.core.format-value.not_plain', '(not plain text)');
// and of a text of any number of lines
export const shownChars = (s: string) => !BAD_TEXT.test(s.replace(/[\u200c\u200d]/g, ''));
// a value from the router as it's drawn: ZWNJ and ZWJ, in BAD_TEXT for a
// definition's own text, are part of names (Persian, emoji sequences) and
// do nothing to a terminal
export const shownLine = (s: string) => shownChars(s) && !s.includes('\n');
export const shownText = (s: string) => (shownLine(s) ? s : NOT_PLAIN());
// a config's name as sewr's plugins check it
export const CONFIG_NAME = /^[A-Za-z0-9_-]{1,64}$/;
// what shownLine lets through that a name from the router shouldn't
// carry: a tab, the line and paragraph separators, the zero-width joiners
const NAME_BAD = /[\t\u2028\u2029\u200c\u200d]/;
// a name from the router (a tool's label, a login) shown as it is: one
// line of plain text, at most maxBytes of UTF-8, as the router checks it
export const plainName = (s: unknown, maxBytes: number): s is string =>
	typeof s === 'string' && !!s && shownLine(s) && !NAME_BAD.test(s) && new TextEncoder().encode(s).length <= maxBytes;
// a log's message as it's drawn: what isn't plain each a �, so the rest can
// be read (a message, unlike a name, means something around a colour code);
// its line breaks stay, a kernel message's continuation lines (the terminal
// puts them on one line where it draws). Also a �: the clearly invisible
// characters a log line never needs (Hangul fillers, the Mongolian vowel
// separator, the deprecated format controls U+206A to U+206F, the
// interlinear annotation marks, soft hyphen, combining grapheme joiner) and
// a lone surrogate (a cut that split a pair). Variation selectors, tags,
// ZWJ and ZWNJ stay: emoji need them.
const BAD_ALL = new RegExp(`${BAD_TEXT.source}|[\\u115f\\u1160\\u3164\\uffa0\\u180e\\u206a-\\u206f\\ufff9-\\ufffb\\u00ad\\u034f]|[\\ud800-\\udbff](?![\\udc00-\\udfff])|(?<![\\ud800-\\udbff])[\\udc00-\\udfff]`, 'g');
export const replacedLine = (s: string) => s.replace(BAD_ALL, c => (c === '\u200c' || c === '\u200d' ? c : '\ufffd'));
// a value of format message as a cell draws it: replacedLine's, on one
// line (its line breaks spaces, as the terminal's log draws a kernel
// message's continuation lines); safe to draw whatever came
export const messageLine = (s: string) => replacedLine(s).replace(/\n/g, ' ');
export const num = (v: string) => (v.trim() === '' ? NaN : Number(v));

// A value a call's "types" marks "int" (docs/extensions.md, What a plugin
// receives): the number when the text is a 32-bit integer exactly as JSON
// writes it (no sign but -, no leading zero, no space, -2^31 to 2^31-1, as
// rpcd takes an int32), else undefined: never sent (the call isn't made).
export const INT32_TEXT = () => t('sewr.core.format-value.int32_text', 'a whole number from -2147483648 to 2147483647');
export function int32(v: unknown): number | undefined {
	if (typeof v !== 'string' || !/^(0|-?[1-9][0-9]{0,9})$/.test(v)) return undefined;
	const n = Number(v);
	return n >= -2147483648 && n <= 2147483647 ? n : undefined;
}

// UCI booleans as uci_get_bool reads them; anything else is left alone
export function toFlag(v: string): string {
	const s = v.trim().toLowerCase();
	return ['1', 'yes', 'on', 'true', 'enabled'].includes(s) ? '1'
		: ['0', 'no', 'off', 'false', 'disabled'].includes(s) ? '0'
		: v;
}

// a section as a sentence names it (firewall.ts's way): port forward
// “Web”, rule “unnamed”; a name that isn't plain text as NOT_PLAIN, so
// the sentence around it still shows. SectionTitle: at a sentence's start.
export type SectionKind = 'zone' | 'rule' | 'port_forward' | 'snat' | 'nat';
const sectionName = (name: string) => (!name ? t('sewr.core.format-value.unnamed', 'unnamed') : shownLine(name) ? name : NOT_PLAIN());
export const sectionTitle = (kind: SectionKind, name: string) => t('sewr.core.format-value.section_title', '{kind, select, zone {zone “{name}”} rule {rule “{name}”} port_forward {port forward “{name}”} nat {NAT rule “{name}”} other {SNAT redirect “{name}”}}', { kind, name: sectionName(name) });
export const SectionTitle = (kind: SectionKind, name: string) => t('sewr.core.format-value.section_title_start', '{kind, select, zone {Zone “{name}”} rule {Rule “{name}”} port_forward {Port forward “{name}”} nat {NAT rule “{name}”} other {SNAT redirect “{name}”}}', { kind, name: sectionName(name) });

// a state value as yes or no (undefined: neither)
export const stateOf = (v: string | undefined): boolean | undefined =>
	(v === '1' || v === 'true' ? true : v === '0' || v === 'false' ? false : undefined);

// When the reply a row came in arrived (ms on this client's clock): what
// an ago is drawn against, so a row keeps its time across redraws.
// replyRows stamps a reply's rows; a copy of a row (a value looked up, a
// group's row) takes its row's. Held apart from the row's values, so a
// source's then, a where and a call see the row as it came.
const replied = new WeakMap<object, number>();
export const replyAt = (row: object): number | undefined => replied.get(row);
export function stampReply<T extends object>(rows: T[], at: number): T[] {
	for (const r of rows) replied.set(r, at);
	return rows;
}
export function sameReply<T extends object>(copy: T, row: object): T {
	const at = replied.get(row);
	if (at !== undefined) replied.set(copy, at);
	return copy;
}

// a value with what's said before it, by a value's own format (at: when
// the reply with it came, ms on this client's clock, for an ago)
export const itemText = (i: { format?: Format; map?: Record<string, string>; prefix?: string }, v: string, at?: number) => `${i.prefix ? `${i.prefix} ` : ''}${formatValue(v, i.format, i.map, at)}`;

// an ago's moment: when its reply came less its seconds (ms on this
// client's clock), undefined without a number or the reply's time
export const agoTime = (v: string, at: number | undefined) => {
	const n = num(v);
	return at !== undefined && Number.isFinite(n) ? at - n * 1000 : undefined;
};

// an ago's time as a key has it: when it's shown, to the second (the age
// itself grows with every poll); a value that isn't one as it is
export const agoKey = (v: string, at: number | undefined) => {
	const tv = agoTime(v, at);
	return tv === undefined ? v : String(Math.round(tv / 1000));
};

// rows as a key is made of them: their ago fields (those a block draws as
// one) by the time shown, not the age, so a reply that shows the same
// lines keys the same
export function keyedRows<R extends Record<string, string>>(rows: R[], ago?: ReadonlySet<string>): R[] {
	if (!ago?.size) return rows;
	return rows.map(r => {
		const out = { ...r };
		for (const f of ago) if (typeof out[f] === 'string') (out as Record<string, string>)[f] = agoKey(out[f], replyAt(r));
		return out;
	});
}

export function formatValue(v: string | undefined, f: Format = 'text', map?: Record<string, string>, at?: number): string {
	if (v === undefined || v === '') return '–';
	if (map && own(map, v)) return map[v];
	const n = num(v);
	switch (f) {
		case 'text': return v;
		case 'number': return Number.isFinite(n) ? String(n) : v;
		case 'bps': return Number.isFinite(n) ? formatBps(n) : v;
		// bytes a second, as the built-in's Connections draws them (1.20 MiB/s)
		case 'bytes-rate': return Number.isFinite(n) ? formatRate(n) : v;
		case 'ms': return Number.isFinite(n) ? t('sewr.core.format-value.ms', '{milliseconds} ms', { milliseconds: fixed(n, n < 100 && n !== 0 ? 1 : 0) }) : v;
		case 'bytes': return Number.isFinite(n) ? formatBytes(n) : v;
		case 'time': return Number.isFinite(n) && n > 0 ? formatDateTime(new Date(n * 1000)) : v;
		// ms since the epoch (logd's): the time of day if on the local day its
		// reply came (at), else the date and time, as the code log pages drew
		// them (one too big for a date: as it is)
		case 'time-ms': {
			const d = Number.isFinite(n) && n > 0 ? new Date(n) : undefined;
			if (!d || Number.isNaN(d.getTime())) return v;
			return at !== undefined && d.toDateString() === new Date(at).toDateString() ? formatTime(d) : formatDateTime(d);
		}
		// seconds before its reply came, as a time on this client's clock (the router's may be wrong: no NTP yet):
		// the time of day if on the local day the reply came, else as time-ms
		// (an age too big for a date: as it is)
		case 'ago': {
			const tv = agoTime(v, at);
			const d = tv === undefined ? undefined : new Date(tv);
			if (!d || Number.isNaN(d.getTime())) return v;
			return at !== undefined && d.toDateString() === new Date(at).toDateString() ? formatTime(d) : formatDateTime(d);
		}
		case 'seconds': return Number.isFinite(n) ? `${Math.round(n)}s` : v;
		case 'percent': return Number.isFinite(n) ? `${Math.round(n)}%` : v;
		// a syslog priority as logread prints it (daemon.info)
		case 'priority': return priorityText(v);
		// any text, what isn't plain each a � (cellText draws it whatever came)
		case 'message': return messageLine(v);
		// yes or no (a client adds its mark: stateOf)
		case 'state': return stateOf(v) === undefined ? v : stateOf(v) ? 'yes' : 'no';
		// a reading in dBm (0: the driver has none, as on the Wireless page)
		case 'signal': return !Number.isFinite(n) ? v : n === 0 ? '–' : dbmText(Math.round(n));
		// a URL's password masked (user info up to the last @ before the host)
		case 'url': return v.replace(/^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)@/i, (_, scheme: string, info: string) => {
			const user = info.split(':')[0];
			return `${scheme}${info.includes(':') ? `${user}:***` : user}@`;
		});
	}
}

