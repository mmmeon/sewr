// What both clients' charts share: a chart of series over time (the
// window, the axis, a value as text), the words of its time axis, a
// series in figures for its text alternative (the latest value and the
// range and mean over what the chart shows), and the points its line
// can't draw.

import type { ChartPoint, ChartSeries } from './monitor.ts';
import { t } from './i18n.ts';

// What a chart's values are, which says how it may be drawn.
// measure: level, a value sampled (a load, a rate); total, an amount per
// bucket (bytes per hour); event, separate runs hours apart.
// shape: separate lines; parts of one whole; a pair (in and out).
export const MEASURES = ['level', 'total', 'event'] as const;
export const SHAPES = ['separate', 'parts', 'pair'] as const;
export const FORMS = ['line', 'area', 'bars', 'dots'] as const;
export type ChartMeasure = typeof MEASURES[number];
export type ChartShape = typeof SHAPES[number];
export type ChartForm = typeof FORMS[number];

export interface ChartKind {
	measure?: ChartMeasure; // level when not said
	shape?: ChartShape;     // separate when not said
	forms?: ChartForm[];    // those of the measure the chart allows, the first the default
}

// the forms that fit a measure: a level reads as a line, an area or
// bars; a total only as bars (a line between buckets invents values in
// between), or an area when its parts stack; an event only as dots
export function measureForms(measure: ChartMeasure = 'level', shape: ChartShape = 'separate'): ChartForm[] {
	if (measure === 'event') return ['dots'];
	if (measure === 'total') return shape === 'parts' ? ['bars', 'area'] : ['bars'];
	return ['line', 'area', 'bars'];
}

// the forms a chart allows: its own list, but only those that fit
export function allowedForms(k: ChartKind): ChartForm[] {
	const fit = measureForms(k.measure, k.shape);
	const own = k.forms?.filter(f => fit.includes(f));
	return own?.length ? own : fit;
}

// the form drawn: the one wanted (a theme's --chart, the TUI's setting)
// if the chart allows it, or its first
export function chartForm(k: ChartKind, wanted?: string): ChartForm {
	const allowed = allowedForms(k);
	return allowed.find(f => f === wanted) ?? allowed[0];
}

// a chart of a rolling window: its lines, the newest time and the span
// shown (s), the y axis, a value as text, and the time between two
// points that breaks the line; what its values are
export interface Chart extends ChartKind {
	series: ChartSeries[];
	end: number;
	span: number;
	domain: [number, number];
	format: (v: number) => string;
	gap: number;
}

// three polls missed break a line
export const chartGap = (pollMs: number) => (3 * pollMs) / 1000;

// the time axis: how long ago (s), and its end
export const agoText = (s: number) => (s >= 60 ? t('sewr.core.chart-stats.ago_min', '−{minutes} min', { minutes: Math.round(s / 60) }) : t('sewr.core.chart-stats.ago_s', '−{seconds} s', { seconds: Math.round(s) }));
export const NOW_TEXT = () => t('sewr.core.chart-stats.now_text', 'now');

export interface SeriesStats {
	count: number;
	latest?: number;
	min?: number;
	max?: number;
	mean?: number;
	from?: number; // the first and last point's time
	to?: number;
}

export function seriesStats(points: ChartPoint[], start = -Infinity): SeriesStats {
	const shown = points.filter(([t]) => t >= start);
	if (!shown.length) return { count: 0 };
	let min = Infinity, max = -Infinity, sum = 0;
	for (const [, v] of shown) {
		min = Math.min(min, v);
		max = Math.max(max, v);
		sum += v;
	}
	return { count: shown.length, latest: shown.at(-1)![1], min, max, mean: sum / shown.length, from: shown[0][0], to: shown.at(-1)![0] };
}

// The points no line goes through: none other within gap (s) of them, so
// the line breaks on both sides (a series of one point, a point between
// two gaps); the chart marks them, or they'd show nothing. points: by time
export function lonePoints(points: ChartPoint[], gap: number): ChartPoint[] {
	const near = (i: number, j: number) => j >= 0 && j < points.length && Math.abs(points[j][0] - points[i][0]) <= gap;
	return points.filter((_, i) => !near(i, i - 1) && !near(i, i + 1));
}

// A chart as drawn in a form: per series, per point, its time and the
// span it covers from → to on the y axis. A line or dots: the value. An
// area or bars: from zero (or the axis's edge) to the value; parts stack
// (each from where the one before ends, at the same time); a pair's out
// side goes below zero, the axis even on both sides. bar: where a bar
// stands, [t + bar[0], t + bar[1]]: a total's bucket starts at its time,
// a level's sample ends its interval.
export type BandPoint = [t: number, from: number, to: number];
export interface ChartBand extends Omit<ChartSeries, 'points'> {
	points: BandPoint[];
}
export interface ChartLayout {
	form: ChartForm;
	domain: [number, number];
	series: ChartBand[];
	bar: [number, number];
	beside: number;              // bars side by side in a bucket (separate series), each its series' index
	axis: (v: number) => string; // an axis value as text (a pair's below zero as the amount)
}

export function chartLayout(c: Chart, wanted?: string): ChartLayout {
	const form = chartForm(c, wanted);
	const filled = form === 'area' || form === 'bars';
	const shape = filled ? c.shape ?? 'separate' : 'separate';
	const start = c.end - c.span;
	let [lo, hi] = c.domain;
	const base = Math.min(hi, Math.max(lo, 0));
	const sums = new Map<number, number>();
	const series = c.series.map(({ points, ...s }): ChartBand => ({
		...s,
		points: points.filter(p => p[0] >= start - c.gap && Number.isFinite(p[1])).map(([t, v]): BandPoint => {
			if (!filled) return [t, v, v];
			if (shape === 'pair') return [t, 0, s.out ? -Math.abs(v) : v];
			if (shape === 'parts') {
				const from = sums.get(t) ?? 0;
				sums.set(t, from + v);
				return [t, from, from + v];
			}
			return [t, base, v];
		}),
	}));
	if (shape === 'pair') {
		const m = Math.max(hi, -lo);
		[lo, hi] = [-m, m];
	}
	if (shape === 'parts') {
		const most = Math.max(0, ...sums.values());
		if (most > hi && hi > 0) hi *= Math.ceil(most / hi);
	}
	// a bar is as wide as the closest two points of a series
	let step = Infinity;
	for (const s of series) for (let i = 1; i < s.points.length; i++) {
		const d = s.points[i][0] - s.points[i - 1][0];
		if (d > 0 && d < step) step = d;
	}
	if (!Number.isFinite(step)) step = Math.min(c.gap, c.span / 24);
	return {
		form, domain: [lo, hi], series,
		bar: c.measure === 'total' ? [0, step] : [-step, 0],
		beside: form === 'bars' && shape === 'separate' ? Math.max(1, series.length) : 1,
		axis: shape === 'pair' ? v => c.format(Math.abs(v)) : c.format,
	};
}
