// Numbers, dates and lists in the UI's language (core's locale(), i18n.ts),
// each format made once per language and options.
import { isEnglish, locale } from './locale.ts';

// sewr's English is British (docs/i18n.md, Style note): its formats are
// en-GB's ("a, b and c"), whichever English the UI is set to
const tag = () => (isEnglish() ? 'en-GB' : locale());

const formats = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat | Intl.ListFormat>();
const made = <F>(kind: string, opts: object | undefined, make: () => F): F => {
	const key = `${locale()} ${kind} ${JSON.stringify(opts ?? {})}`;
	let f = formats.get(key) as F | undefined;
	if (!f) formats.set(key, (f = make()) as never);
	return f;
};

// a number in the UI's language (no grouping unless asked: sewr writes
// 1024, not 1,024)
export const formatNumber = (n: number, opts?: Intl.NumberFormatOptions) =>
	made('n', opts, () => new Intl.NumberFormat(tag(), { useGrouping: false, ...opts })).format(n);

// a date, a time or both in the UI's language; in English, the browser's
// or the system's way (sewr has always shown its dates as they set them)
export const formatDate = (d: Date | number, opts?: Intl.DateTimeFormatOptions) =>
	made('d', opts, () => new Intl.DateTimeFormat(locale() === 'en' ? undefined : locale(), opts)).format(d);

// items as one list: and (conjunction: "a, b and c"), or (disjunction),
// or measures (unit: "a, b, c")
export const formatList = (items: string[], type: Intl.ListFormatType = 'conjunction', style: Intl.ListFormatStyle = 'long') =>
	made('l', { type, style }, () => new Intl.ListFormat(tag(), { type, style })).format(items);

// a number with digits after the point, rounded as toFixed rounds it, in the UI's language
export const fixed = (n: number, digits: number) => formatNumber(Number(n.toFixed(digits)), { minimumFractionDigits: digits, maximumFractionDigits: digits });

// a date and time, and a time, as toLocaleString and toLocaleTimeString
// give them, in the UI's language
const DATE_TIME = { year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' } as const;
const TIME = { hour: 'numeric', minute: 'numeric', second: 'numeric' } as const;
export const formatDateTime = (d: Date | number, opts?: Intl.DateTimeFormatOptions) => formatDate(d, { ...DATE_TIME, ...opts });
export const formatTime = (d: Date | number) => formatDate(d, TIME);

// a weekday's name (0 Sunday … 6 Saturday) and a month's (0 January …),
// in the UI's language
export const dayName = (n: number) => made('w', undefined, () => new Intl.DateTimeFormat(tag(), { weekday: 'long', timeZone: 'UTC' })).format(Date.UTC(2023, 0, 1 + n));
export const monthName = (n: number) => made('m', undefined, () => new Intl.DateTimeFormat(tag(), { month: 'long', timeZone: 'UTC' })).format(Date.UTC(2023, n, 1));
