// Bars by category (a package's bars block): a bar per category, laid out
// once for both clients, as the channel scan's busy channels are
// (views/scan.ts): its label, its parts (a series each, side by side or
// stacked), and its values as text, said beside it and to screen readers.
// The top categories by value are kept, in the order asked. Of a summed
// format (number, bytes, bps, seconds) rows of one category add up and the
// rest are one bar, Other, last; of any other (percent, ms: a sum of them
// is no value) a repeated category takes its last row's value and the rest
// are left out, said as a count (more). Colours go by series (slots 1–6),
// never by rank.

import { FLOW_OTHER } from './flow.ts';
import { t } from './i18n.ts';

export const BAR_FORMATS = ['number', 'bytes', 'bps', 'bytes-rate', 'seconds', 'ms', 'percent'] as const;
export const BARS_TOP = 10;     // categories kept, by default
export const BARS_TOP_MAX = 24; // and at most
export const BAR_ORDERS = ['value', 'source'] as const;
export const BAR_SHAPES = ['separate', 'parts'] as const;
export type BarOrder = typeof BAR_ORDERS[number];
export type BarShape = typeof BAR_SHAPES[number];

// a category's values, a series each (undefined: none)
export interface BarsRow {
	key: string;   // what makes a category (its raw value)
	label: string; // what it's called
	values: (number | undefined)[];
}

export interface Bar {
	label: string;
	values: (number | undefined)[];
	texts: (string | undefined)[]; // each value as text
	text: string;  // its values, beside it (a series' by its label when there are several)
	said: string;  // the same with its label (stacked: and the total), for screen readers
}

export interface BarsLayout {
	series: { label: string; slot: number }[];
	stacked: boolean;
	bars: Bar[];
	most: number;  // a whole bar's length: the longest (stacked: the largest total), or 100 for percents up to 100
	more: number;  // categories left out (not folded into Other: a format that isn't summed)
}

// a number that is one: a sum too large for one is none
const finite = (n: number) => (Number.isFinite(n) ? n : undefined);
const sum = (vs: (number | undefined)[]) => finite(vs.reduce<number>((a, v) => a + (v ?? 0), 0));

// rows of one category (by key) in the order each first came: summed, or
// (summed: false) the last row's value of each series; the top by total
// kept; the rest summed as Other (a category called Other too), or left
// out and counted; ordered by total (ties as they came) or as they came,
// Other last
export function barsLayout(rows: BarsRow[], series: string[], o: { shape?: BarShape; order?: BarOrder; top?: number; percent?: boolean; summed: boolean; format: (v: number) => string }): BarsLayout {
	const by = new Map<string, { label: string; values: (number | undefined)[] }>();
	for (const r of rows) {
		const was = by.get(r.key);
		if (!was) by.set(r.key, { label: r.label, values: r.values.map(v => (v === undefined ? v : finite(v))) });
		else r.values.forEach((v, i) => (was.values[i] = v === undefined ? was.values[i] : o.summed ? finite((was.values[i] ?? 0) + v) : v));
	}
	const all = [...by.values()].map(c => ({ ...c, total: sum(c.values) }));
	const top = Math.min(BARS_TOP_MAX, Math.max(1, o.top ?? BARS_TOP));
	const keep = new Set([...all].filter(c => !o.summed || c.label !== FLOW_OTHER()).sort((a, b) => (b.total ?? 0) - (a.total ?? 0)).slice(0, top));
	const kept = all.filter(c => keep.has(c));
	if (o.order !== 'source') kept.sort((a, b) => (b.total ?? 0) - (a.total ?? 0));
	const rest = all.filter(c => !keep.has(c));
	const other = o.summed && rest.length ? [(() => {
		const values = series.map((_, i) => (rest.some(c => c.values[i] !== undefined) ? sum(rest.map(c => c.values[i])) : undefined));
		return { label: FLOW_OTHER(), values, total: sum(values) };
	})()] : [];
	const stacked = o.shape === 'parts' && series.length > 1;
	const shown = [...kept, ...other];
	const longest = Math.max(0, ...shown.map(c => (stacked ? c.total ?? 0 : Math.max(0, ...c.values.map(v => v ?? 0)))));
	const most = o.percent && longest <= 100 ? 100 : longest || 1;
	const one = series.length === 1;
	return {
		series: series.map((label, i) => ({ label, slot: i + 1 })), stacked, most, more: o.summed ? 0 : rest.length,
		bars: shown.map(c => {
			const parts = c.values.map((v, i) => (v === undefined ? undefined : one ? o.format(v) : `${series[i]} ${o.format(v)}`)).filter((tv): tv is string => tv !== undefined);
			const total = stacked && c.total !== undefined ? [t('sewr.core.bars.in_all', '{total} in all', { total: o.format(c.total) })] : [];
			return {
				label: c.label, values: c.values, texts: c.values.map(v => (v === undefined ? undefined : o.format(v))), text: parts.join(' · ') || '–',
				said: [...parts, ...total].length ? t('sewr.core.bars.said', '{label}: {parts}', { label: c.label, parts: [...parts, ...total].join(', ') }) : t('sewr.core.bars.said_none', '{label}: none', { label: c.label }),
			};
		}),
	};
}
