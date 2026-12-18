// What every page's view model shares: the words for missing values, a
// section that isn't there, the footer and a failed load, and columns.
//
// A view model turns a loader's data (and what the user chose: a filter, a
// sort) into what both UIs show: rows with every value already a string
// (format.ts), and the page's explanatory text. Each row has `cells`, its
// values as plain text by column, which is all a terminal table needs; the
// web renders the same values with some of them as parts (muted, a dot).

import { dbmText, signalLevel } from '../format.ts';
import { type LoadStats } from '../client.ts';
import type { Section } from '../load.ts';
import { t } from '../i18n.ts';
import { protect } from '../locale.ts';
import { formatTime } from '../intl.ts';

// how something is doing, which each UI shows its own way (a colour, a
// dot): fine, worth a look, failing, off or not there
export type Tone = 'good' | 'warn' | 'bad' | 'off';

// a signal (dBm) as text, its quality and its tone
export interface SignalReading {
	text: string;
	level: 'good' | 'fair' | 'poor';
	tone: Tone;
}

const levelTone = { good: 'good', fair: 'warn', poor: 'bad' } as const;

export function signalView(dbm: number): SignalReading {
	const level = signalLevel(dbm);
	return { text: dbmText(dbm), level, tone: levelTone[level] };
}

// up or down, as a word and a tone
export const upDown = (up: boolean) => ({ state: up ? 'up' as const : 'down' as const, tone: up ? 'good' as const : 'off' as const });

// shown for a value that isn't there
export const NONE = '–';
export const LOADING = () => protect('state', t('sewr.core.views.common.loading', 'Loading…'));

export interface Column<K extends string = string> {
	key: K;
	header: string;
}

export interface ViewRow<K extends string = string> {
	key: string;              // unique among the rows
	cells: Record<K, string>; // plain text by column
	// a cell in segments (its text: them joined), each lined up with the
	// same segment in the column's other rows where a terminal lays them out
	parts?: Partial<Record<K, string[]>>;
}

// why a section has nothing to show (undefined: it has data)
export function sectionNote(s: Section<unknown>): string | undefined {
	return s.status === 'ok' ? undefined : s.status === 'loading' ? LOADING() : protect('state', t('sewr.core.views.common.not_shown', 'Not shown: {reason}.', { reason: s.reason }));
}

// the same section with its data made into rows
export function mapSection<T, U>(s: Section<T>, fn: (data: T) => U): Section<U> {
	return s.status === 'ok' ? { status: 'ok', data: fn(s.data) } : s;
}

// the footer: what the last load took, and when
export const statsText = (s: LoadStats) =>
	t('sewr.core.views.common.ms_updated', '{requests, plural, one {# request} other {# requests}}, {ms} ms · updated {time}', { requests: s.requests, ms: s.requestMs, time: formatTime(new Date(s.fetchedAt)) });

// a load error over the last data (or instead of it)
export const loadErrorText = (error: string) => t('sewr.core.views.common.can_t_reach_the_router', 'Can\'t reach the router: {error}', { error });

// The client a user has in front of them: the web page ('this page') or
// the terminal ('sewr'), and what reaching the router another way takes
// there, each a select on it in the messages that say so. Each shell
// hands its own to the pages. (What the tool can or can't do is "sewr"
// in both.)
export interface Client {
	// which: a message says "this page" or "sewr" by it
	// ({client, select, web {this page} other {sewr}})
	kind: 'web' | 'terminal';
}

export const WEB_CLIENT: Client = { kind: 'web' };

export const TERMINAL_CLIENT: Client = { kind: 'terminal' };

// a table's rows past what's shown
export const moreText = (n: number) => t('sewr.core.views.common.more_rows', '… {count} more', { count: n });

// why a view the session's ACL must grant isn't shown: the check failed
// (asked again in retryMs), or the ACL doesn't grant it (group: the rpcd
// ACL group that does)
export const accessErrorText = (e: { kind: string; message: string; retryMs?: number }) => ({
	text: e.kind === 'unreachable' ? loadErrorText(e.message) : t('sewr.core.views.common.couldn_t_check_what_this', 'Couldn\'t check what this account may see: {message}', { message: e.message }),
	again: e.retryMs !== undefined ? ` ${t('sewr.core.views.common.trying_again', '(trying again in {seconds} s)', { seconds: Math.round(e.retryMs / 1000) })}` : undefined,
});

export const noAccessText = (group: string) => t('sewr.core.views.common.not_shown_this_account_has', 'Not shown: this account has no access to it (the {group} ACL group).', { group });

// a value, or NONE
export const orNone = (v: string | number | undefined | null) => (v === undefined || v === null || v === '' ? NONE : String(v));

// the question for typing the router's name, the name drawn strong
export const typeNameParts = (name: string) => around(n => protect('confirm', t('sewr.core.common.type_router_name', 'Type the router\'s name, {name}, to confirm', { name: n })), name);

// a sentence with one part drawn strong ({strong} in it, put in as
// strong), as before, the part, after
export function around(sentence: (strong: string) => string, strong: string): readonly [string, string, string] {
	const [before, after] = sentence('\0').split('\0');
	// the part with it hidden (an aside): nothing drawn strong
	return after === undefined ? [before, '', ''] : [before, strong, after];
}
