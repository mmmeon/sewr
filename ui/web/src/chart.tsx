// A small chart over time in SVG, no library: a rolling window of points
// per series as lines, areas or bars (the form the theme's --chart wants,
// if the chart allows it: core's chartLayout), a recessive grid, the
// axis's top and bottom values, a crosshair with every series' value
// under the pointer, and a legend for two or more series. Colours come
// from --series-N (base.css), by the slot a series keeps while shown.

import { agoText, type BandPoint, type Chart, type ChartKind, chartLayout, type ChartPoint, type ChartSeries, lonePoints, NOW_TEXT, seriesStats, t } from '@sewr/core';
import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import { useSwitch } from './switches.ts';

const W = 600;

interface Props extends ChartKind {
	label: string;                 // what the chart shows, for screen readers
	series: ChartSeries[];
	end: number;                   // the newest time (s)
	span: number;                  // s shown before end
	domain: [number, number];      // the y axis
	format: (v: number) => string; // a value as text
	gap: number;                   // s between two points that break the line
	height?: number;
	// the x axis as times of day rather than "−5 min" (t: epoch seconds)
	timeLabel?: (t: number) => string;
	axisLabel?: (t: number) => string; // the x axis's ends, if shorter than timeLabel
	// a mark at each point as a line too, for points far apart (hours between runs)
	dots?: boolean;
}

// the path of points in the window, broken where two are more than gap apart
function path(points: ChartPoint[], x: (t: number) => number, y: (v: number) => number, gap: number): string {
	let d = '', prev: number | undefined;
	for (const [tv, v] of points) {
		d += `${prev === undefined || tv - prev > gap ? 'M' : 'L'}${x(tv).toFixed(1)} ${y(v).toFixed(1)}`;
		prev = tv;
	}
	return d;
}

// the point of a series nearest to t, if within gap
function nearest(points: ChartPoint[], tv: number, gap: number): ChartPoint | undefined {
	let best: ChartPoint | undefined;
	for (const p of points) if (!best || Math.abs(p[0] - tv) < Math.abs(best[0] - tv)) best = p;
	return best && Math.abs(best[0] - tv) <= gap ? best : undefined;
}

// the area between from and to, a shape per run (broken where two points
// are more than gap apart)
function area(points: BandPoint[], x: (t: number) => number, y: (v: number) => number, gap: number): string {
	let d = '';
	const runs: BandPoint[][] = [];
	for (const p of points) {
		const run = runs.at(-1);
		if (run && p[0] - run.at(-1)![0] <= gap) run.push(p);
		else runs.push([p]);
	}
	for (const run of runs) {
		if (run.length < 2) continue;
		d += run.map(([tv, , to], i) => `${i ? 'L' : 'M'}${x(tv).toFixed(1)} ${y(to).toFixed(1)}`).join('');
		d += run.toReversed().map(([tv, from]) => `L${x(tv).toFixed(1)} ${y(from).toFixed(1)}`).join('') + 'Z';
	}
	return d;
}

// a bar per point, from → to, over [t + bar[0], t + bar[1]]; place of
// beside: its share of that, a tenth of each side left as a gap
function bars(points: BandPoint[], x: (t: number) => number, y: (v: number) => number, bar: [number, number], place: number, beside: number): string {
	return points.map(([tv, from, to]) => {
		const x0 = x(tv + bar[0]), w = (x(tv + bar[1]) - x0) / beside;
		const l = x0 + w * (place + 0.1), top = Math.min(y(from), y(to));
		return `M${l.toFixed(1)} ${top.toFixed(1)}h${(w * 0.8).toFixed(1)}V${Math.max(y(from), y(to)).toFixed(1)}h${(-w * 0.8).toFixed(1)}Z`;
	}).join('');
}

// zero-length segments with round caps: circles that keep their shape
// however the plot stretches
function marks(points: ChartPoint[], x: (t: number) => number, y: (v: number) => number): string {
	return points.map(([tv, v]) => `M${x(tv).toFixed(1)} ${y(v).toFixed(1)}h0`).join('');
}

export function LineChart({ label, series, end, span, domain, format, gap, height = 140, timeLabel, axisLabel = timeLabel, dots, measure, shape, forms }: Props) {
	const [hover, setHover] = useState<number>(); // the time under the pointer
	const wanted = useSwitch('chart');
	const lay = chartLayout({ series, end, span, domain, format, gap, measure, shape, forms }, wanted);
	const [lo, hi] = lay.domain;
	const start = end - span;
	const x = (tv: number) => ((tv - start) / span) * W;
	const y = (v: number) => height - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo || 1)) * height;
	const latest = series.map(s => ({ s, v: s.points.at(-1)?.[1] }));
	const summary = latest.map(({ s, v }) => `${s.label} ${v === undefined ? t('sewr.web.chart.no_value', 'no value') : format(v)}`).join(', ');

	const move = (e: PointerEvent) => {
		const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
		setHover(start + Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * span);
	};
	const at = hover === undefined ? [] : series.map(s => ({ s, p: nearest(s.points, hover, gap) })).filter(h => h.p);
	const hx = at.length ? x(at[0].p![0]) : undefined;

	return (
		<figure class="chart">
			<div class="chart-plot">
				<div class="chart-y" aria-hidden="true"><span>{lay.axis(hi)}</span><span>{lay.axis(lo)}</span></div>
				<div class="chart-area" onPointerMove={move} onPointerDown={move} onPointerLeave={() => setHover(undefined)}>
					<svg viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" role="img" aria-label={`${label}: ${summary}`} style={{ height: `${height}px` }}>
						{[0, 0.5, 1].map(f => <line key={f} class="chart-grid" x1={0} x2={W} y1={f * height} y2={f * height} vector-effect="non-scaling-stroke" />)}
						{lay.form === 'bars' && lay.series.map((s, i) => (
							<path key={s.key} class="chart-bars" d={bars(s.points.filter(p => p[0] >= start), x, y, lay.bar, lay.beside > 1 ? i : 0, lay.beside)}
								style={{ fill: `var(--series-${s.slot})` }} />
						))}
						{lay.form === 'area' && lay.series.map(s => (
							<path key={`${s.key}:area`} class="chart-fill" d={area(s.points, x, y, gap)} style={{ fill: `var(--series-${s.slot})` }} />
						))}
						{lay.form !== 'bars' && lay.series.map(s => (
							<path key={s.key} class="chart-line" d={path(s.points.map(([tv, , v]) => [tv, v]), x, y, gap)}
								style={{ stroke: `var(--series-${s.slot})` }} vector-effect="non-scaling-stroke" />
						))}
						{/* a point the line doesn't reach (alone between gaps) is marked even without dots */}
						{lay.form !== 'bars' && lay.series.map(s => {
							const shown: ChartPoint[] = s.points.filter(p => p[0] >= start).map(([tv, , v]) => [tv, v]);
							return <path key={`${s.key}:dots`} class="chart-dots" d={marks(dots || lay.form === 'dots' ? shown : lonePoints(shown, gap), x, y)}
								style={{ stroke: `var(--series-${s.slot})` }} vector-effect="non-scaling-stroke" />;
						})}
					</svg>
					{hx !== undefined && <>
						<span class="chart-crosshair" style={{ left: `${(hx / W) * 100}%` }} />
						<div class="chart-tip" style={(hx / W) > 0.5 ? { right: `${100 - (hx / W) * 100}%` } : { left: `${(hx / W) * 100}%` }}>
							<div class="muted small">{timeLabel ? timeLabel(at[0].p![0]) : agoText(end - at[0].p![0])}</div>
							{at.map(({ s, p }) => (
								<div key={s.key}><span class="chart-key" style={{ background: `var(--series-${s.slot})` }} /> <strong>{format(p![1])}</strong> <span class="muted">{s.label}</span></div>
							))}
						</div>
					</>}
				</div>
				<span />
				<div class="chart-x muted small"><span>{axisLabel ? axisLabel(start) : agoText(span)}</span><span>{axisLabel ? axisLabel(end) : NOW_TEXT()}</span></div>
			</div>
			{series.length > 1 && <figcaption class="chart-legend">
				{latest.map(({ s, v }) => (
					<LegendItem key={s.key} slot={s.slot} label={s.label}>{v !== undefined && <strong> {format(v)}</strong>}</LegendItem>
				))}
			</figcaption>}
			<ChartData label={label} series={series} start={start} span={span} format={format} />
		</figure>
	);
}

// a legend's entry: a series' key (--series-N) and its name, then what follows
export const LegendItem = ({ slot, label, children }: { slot: number; label: string; children?: ComponentChildren }) => (
	<span><span class="chart-key" style={{ background: `var(--series-${slot})` }} /> {label}{children}</span>
);

// The chart as figures (its text alternative, and for colours that are
// hard to tell apart): per series the latest value and the range and mean
// of what's shown. Made only while open.
function ChartData({ label, series, start, span, format }: { label: string; series: ChartSeries[]; start: number; span: number; format: (v: number) => string }) {
	const [open, setOpen] = useState(false);
	const over = span >= 3600 ? t('sewr.web.chart.hours', '{hours} h', { hours: Math.round(span / 3600) }) : span >= 60 ? t('sewr.web.chart.min', '{minutes} min', { minutes: Math.round(span / 60) }) : t('sewr.web.chart.seconds', '{seconds} s', { seconds: Math.round(span) });
	return (
		<details class="chart-data" onToggle={e => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
			<summary>{t('sewr.web.chart.values_table', 'Values')}</summary>
			{open && <table>
				<caption class="sr-only">{t('sewr.web.chart.caption', '{label}, over the last {span}', { label, span: over })}</caption>
				<thead><tr><th scope="col">{t('sewr.web.chart.series', 'Series')}</th><th scope="col">{t('sewr.web.chart.latest', 'Latest')}</th><th scope="col">{t('sewr.web.chart.lowest', 'Lowest')}</th><th scope="col">{t('sewr.web.chart.mean', 'Mean')}</th><th scope="col">{t('sewr.web.chart.highest', 'Highest')}</th></tr></thead>
				<tbody>
					{series.map(s => {
						const st = seriesStats(s.points, start);
						const v = (n?: number) => (n === undefined ? '–' : format(n));
						return <tr key={s.key}><th scope="row">{s.label}</th><td>{v(st.latest)}</td><td>{v(st.min)}</td><td>{v(st.mean)}</td><td>{v(st.max)}</td></tr>;
					})}
				</tbody>
			</table>}
		</details>
	);
}

// A trend without axes or labels (a tile's: its value is beside it as
// text), in the form the theme wants as the chart does
export function Sparkline({ chart, height = 32 }: { chart: Chart; height?: number }) {
	const lay = chartLayout(chart, useSwitch('chart'));
	const [lo, hi] = lay.domain, start = chart.end - chart.span;
	const x = (tv: number) => ((tv - start) / chart.span) * W;
	const y = (v: number) => height - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo || 1)) * height;
	return (
		<svg class="sparkline" viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" aria-hidden="true" style={{ height: `${height}px` }}>
			{lay.series.map((s, i) => {
				const c = `var(--series-${s.slot})`;
				if (lay.form === 'bars') return <path key={s.key} class="chart-bars" style={{ fill: c }} d={bars(s.points.filter(p => p[0] >= start), x, y, lay.bar, lay.beside > 1 ? i : 0, lay.beside)} />;
				return <g key={s.key}>
					{lay.form === 'area' && <path class="chart-fill" style={{ fill: c }} d={area(s.points, x, y, chart.gap)} />}
					<path class="chart-line" style={{ stroke: c }} d={path(s.points.map(([tv, , v]) => [tv, v]), x, y, chart.gap)} vector-effect="non-scaling-stroke" />
				</g>;
			})}
		</svg>
	);
}
