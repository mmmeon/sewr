// Rates across polls (docs/extensions.md, Rates across polls): a table
// column's or a flow's `rate`, a counter's growth since the poll before,
// worked out in the client (rule 8's bend, as a kept chart's). Rows are
// matched across the two polls by the block's rateBy fields (a process's
// pid and start, a connection's tuple); the rate goes into a copy of the
// row, in the column's (or the flow's value's) field, so the sort, the
// filter, a state's atLeast and a group's sum take it as any value.
//
// Per second, by the two polls' times (Polled.at: halfway between the
// request going out and its reply coming, on the page's clock, so a
// source batched with slow calls is off by half their time at most, and a
// test's clock gives the interval); or, with per, over the growth of
// another counter of the row (the CPUs' total ticks), a part of that
// whole: at most 1. Times scale either way. None (the field left out) for
// a row new since the poll before (unless fromZero: its counter from 0,
// as a connection that began since), a key that two rows have in either
// poll, a counter that isn't a number or went back (a reset, a wrap), no
// time between them, or a whole that didn't grow.

import { num, sameReply } from './format-value.ts';

export interface RateDef {
	of: string;      // the counter
	per?: string;    // the whole it's a part of (a counter too): a ratio, not per second
	scale?: number;  // times this (8: bytes as bits; 100: a ratio as percent)
	fromZero?: true; // a row whose key the poll before hadn't: its counter from 0 (per second only)
}

// a block's rates: each the field it goes in, and how it's worked out
export interface RatedField {
	field: string;
	rate: RateDef;
}

// a poll's rows and the time a rate takes them at (ms, the page's clock)
export interface Polled<R> {
	rows: readonly R[];
	at: number;
}

export const RATE_BY_MAX = 8;

// a row's key across polls: its rateBy fields' values
export const keyOf = (r: Record<string, string>, by: readonly string[]) => JSON.stringify(by.map(f => r[f] ?? null));

// a poll's rows by key: null for a key two rows have
function byKey<R extends Record<string, string>>(rows: readonly R[], by: readonly string[]): Map<string, R | null> {
	const out = new Map<string, R | null>();
	for (const r of rows) {
		const k = keyOf(r, by);
		out.set(k, out.has(k) ? null : r);
	}
	return out;
}

// a rate's value as a row holds it (12 digits: no 0.30000000000000004)
const asValue = (v: number) => String(Number(v.toPrecision(12)));

// One rate of a row, against the row before (of the same key; none: its
// counter from 0, fromZero's), over seconds between the polls (per second)
export function rateBetween(r: Record<string, string>, p: Record<string, string> | undefined, rate: RateDef, seconds: number): number | undefined {
	const now = num(r[rate.of] ?? ''), was = p ? num(p[rate.of] ?? '') : 0;
	if (!Number.isFinite(now) || !Number.isFinite(was) || now < was) return undefined;
	const grew = now - was, scale = rate.scale ?? 1;
	if (rate.per !== undefined) {
		if (!p) return undefined;
		const whole = num(r[rate.per] ?? '') - num(p[rate.per] ?? '');
		return whole > 0 ? Math.min(1, grew / whole) * scale : undefined;
	}
	return seconds > 0 ? (grew / seconds) * scale : undefined;
}

// the lists ratedRows rated against a poll before (else the first poll,
// or the first of another call): a flow says which is why it has none
const since = new WeakSet<object>();
export const ratedSince = (rows: readonly object[]) => since.has(rows);
// (a copy of such a list, as a lookup makes of it, says the same)
export const sameSince = <T extends readonly object[]>(out: T, rated: readonly object[]): T => {
	if (since.has(rated)) since.add(out);
	return out;
};

// a copy of a row (with its reply's time) holding its rates, each in its
// field, or without that field where it has none
function withRates<R extends Record<string, string>>(r: R, rates: readonly RatedField[], value: (rate: RateDef, field: string) => number | string | undefined): R {
	const out = sameReply(Object.assign(Object.create(null), r) as R, r);
	for (const { field, rate } of rates) {
		const v = value(rate, field);
		if (v === undefined) delete out[field];
		else (out as Record<string, string>)[field] = typeof v === 'number' ? asValue(v) : v;
	}
	return out;
}

// Rows with their rates (now's, each a copy). before: the poll before, of
// the same call; none at first.
export function ratedRows<R extends Record<string, string>>(now: Polled<R>, before: Polled<R> | undefined, by: readonly string[], rates: readonly RatedField[]): R[] {
	const rows = now.rows as R[];
	if (!rates.length) return rows;
	const was = before ? byKey(before.rows, by) : undefined, mine = byKey(rows, by);
	const seconds = before ? (now.at - before.at) / 1000 : 0;
	const out = rows.map(r => {
		const k = keyOf(r, by);
		// (a key two rows have in either poll: none can be told apart; one
		// the poll before hadn't at all: new since)
		const alone = mine.get(k) === r, p = alone ? was?.get(k) ?? undefined : undefined;
		const fresh = alone && was !== undefined && !was.has(k);
		return withRates(r, rates, rate => (p ? rateBetween(r, p, rate, seconds) : fresh && rate.fromZero ? rateBetween(r, undefined, rate, seconds) : undefined));
	});
	if (before) since.add(out);
	return out;
}

// Rows with the rates another poll's rated rows have for their keys (each
// a copy): an off-cycle load's, too soon after the poll for a rate of its
// own, keeps showing the last ones (a row new since it none)
export function keptRates<R extends Record<string, string>>(rows: R[], rated: readonly R[], by: readonly string[], rates: readonly RatedField[]): R[] {
	if (!rates.length) return rows;
	const had = byKey(rated, by), mine = byKey(rows, by);
	const out = rows.map(r => {
		const k = keyOf(r, by), p = mine.get(k) === r ? had.get(k) ?? undefined : undefined;
		return withRates(r, rates, (_, field) => p?.[field]);
	});
	return sameSince(out, rated);
}
