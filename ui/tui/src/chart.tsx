// Core's charts (a rolling window of points per series over time: the
// graphs, the signal per client) in braille: each cell of the terminal
// is 2 × 4 dots, a line drawn dot to dot between points, broken where two
// are more than gap apart (a point alone is a dot); as an area, the dots
// under the line filled down to where it starts; as bars, in blocks,
// eight steps a row. The form is the one the setting (tui.toml's chart,
// --chart) wants if the chart allows it (core's chartLayout). The axis's top and
// bottom values on the left, how far back it goes under it, and a legend
// with each series' latest value. A cell takes the colour of the first
// series in it (core's order: the one that matters most first); colours
// by the slot a series keeps while it's charted, as on the web.

import { agoText, type BandPoint, type Chart, type ChartBand, type ChartForm, chartLayout, type ChartSeries, NOW_TEXT } from '@sewr/core';
import { Box } from 'ink';
import { Text } from './ink-text.tsx';
import type { ReactNode } from 'react';
import { columnsOf } from './cursor.tsx';
import { G, LEVELS } from './glyphs.ts';

// slot 1–8 → a terminal colour
const SLOT_COLORS = ['cyan', 'magenta', 'yellow', 'green', 'blue', 'red', 'white', 'gray'];
export const slotColor = (slot: number) => SLOT_COLORS[(slot - 1) % SLOT_COLORS.length];

// a cell's dots: [column][row] → its bit in U+2800's pattern
const DOTS = [[0x01, 0x02, 0x04, 0x40], [0x08, 0x10, 0x20, 0x80]];

// the form charts are drawn in, of those each allows (tui.toml, --chart)
let wantedForm: string | undefined;
export const setChartForm = (form: string | undefined) => {
	wantedForm = form;
};

export interface Plot {
	start: number; // the oldest time shown (s)
	end: number;
	domain: [number, number];
	gap: number;
	width: number;  // cells
	height: number; // rows
	form?: ChartForm;         // line when not said
	bar?: [number, number];   // bars: where a bar stands around its point's time
}

// a cell: its character (a space where nothing's drawn) and the slot of the series it's coloured by
export interface PlotCell {
	char: string;
	slot?: number;
}

// the dots between two (both ends drawn), in at most as many steps as
// the longer side has dots
function line(x0: number, y0: number, x1: number, y1: number, dot: (x: number, y: number) => void) {
	const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0);
	const sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
	let err = dx + dy;
	for (let step = Math.max(dx, -dy); step >= 0; step--) {
		dot(x0, y0);
		if (x0 === x1 && y0 === y1) return;
		const e2 = 2 * err;
		if (e2 >= dy) {
			err += dy;
			x0 += sx;
		}
		if (e2 <= dx) {
			err += dx;
			y0 += sy;
		}
	}
}

// a point as a band, from → to (a plain point: the value both)
const band = (p: readonly number[]): BandPoint => (p.length === 2 ? [p[0], p[1], p[1]] : [p[0], p[1], p[2]]);
const finite = (p: BandPoint) => p.every(Number.isFinite);

// the series as rows of cells; points that aren't numbers left out, and
// nothing drawn on an axis or a window that isn't one
export function plot(series: (ChartSeries | ChartBand)[], o: Plot): PlotCell[][] {
	if (o.form === 'bars') return blocks(series, o);
	const { start, end, domain: [lo, hi], gap, width, height } = o;
	const w = Math.max(1, width) * 2, h = Math.max(1, height) * 4;
	const bits = Array.from({ length: height }, () => new Array<number>(width).fill(0));
	const slots = Array.from({ length: height }, () => new Array<number | undefined>(width).fill(undefined));
	const x = (t: number) => Math.round(((t - start) / (end - start || 1)) * (w - 1));
	const y = (v: number) => Math.round(((hi - Math.min(hi, Math.max(lo, v))) / (hi - lo || 1)) * (h - 1));
	const drawn = [start, end, lo, hi].every(Number.isFinite);
	// the last series first, so the first one's colour is the one left on a cell they share
	for (const s of drawn ? [...series].reverse() : []) {
		const dot = (dx: number, dy: number) => {
			if (!(dx >= 0 && dx < w && dy >= 0 && dy < h)) return;
			const r = dy >> 2, c = dx >> 1;
			bits[r][c] |= DOTS[dx & 1][dy & 3];
			slots[r][c] = s.slot;
		};
		let prev: BandPoint | undefined;
		for (const p of s.points.map(band)) {
			if (!finite(p) || p[0] < start) continue;
			if (prev && p[0] - prev[0] <= gap) {
				const [x0, x1] = [x(prev[0]), x(p[0])], [f0, f1] = [y(prev[1]), y(p[1])];
				// an area: each dot of the line down (or up) to where it starts there
				const fill = o.form !== 'area' ? dot : (dx: number, dy: number) => {
					const base = Math.round(f0 + ((f1 - f0) * (dx - x0)) / (x1 - x0 || 1));
					for (let d = Math.min(dy, base); d <= Math.max(dy, base); d++) dot(dx, d);
				};
				line(x0, y(prev[2]), x1, y(p[2]), fill);
			} else dot(x(p[0]), y(p[2]));
			prev = p;
		}
	}
	return bits.map((row, r) => row.map((b, c) => (b ? { char: String.fromCharCode(0x2800 + b), slot: slots[r][c] } : { char: ' ' })));
}


// bars in blocks: per column, the bar standing there (the tallest, when
// several are narrower than a column), in eighths of a row; one rising
// from below ends in ▁…▇, one hanging from above (a pair's out side) in
// ▔ or ▀. The first series' colour is the one left where they meet.
function blocks(series: (ChartSeries | ChartBand)[], { start, end, domain: [lo, hi], width, height, bar = [-1, 0] }: Plot): PlotCell[][] {
	const cells: PlotCell[][] = Array.from({ length: height }, () => Array.from({ length: width }, () => ({ char: ' ' })));
	if (![start, end, lo, hi].every(Number.isFinite) || end <= start) return cells;
	const col = (end - start) / width;
	const Y = (v: number) => ((hi - Math.min(hi, Math.max(lo, v))) / (hi - lo || 1)) * height * 8; // eighths from the top
	for (const s of [...series].reverse()) {
		const points = s.points.map(band).filter(finite);
		for (let c = 0; c < width; c++) {
			const c0 = start + c * col, c1 = c0 + col;
			let best: BandPoint | undefined;
			for (const p of points) {
				if (p[0] + bar[1] <= c0 || p[0] + bar[0] >= c1) continue;
				if (!best || Math.abs(p[2] - p[1]) > Math.abs(best[2] - best[1])) best = p;
			}
			if (!best) continue;
			const top = Math.min(Y(best[1]), Y(best[2])), bottom = Math.max(Y(best[1]), Y(best[2]));
			for (let r = 0; r < height; r++) {
				const cover = Math.min(bottom, r * 8 + 8) - Math.max(top, r * 8);
				if (cover < 0.5) continue;
				const up = bottom >= r * 8 + 7.5; // reaches the row's foot: rising
				const char = cover >= 7.5 ? G.bar : up ? LEVELS[Math.round(cover)] : cover >= 4 ? G.upper : G.topEighth;
				cells[r][c] = { char, slot: s.slot };
			}
		}
	}
	return cells;
}

// a row of cells, the cells of one colour together
function PlotRow({ cells }: { cells: PlotCell[] }) {
	const runs: PlotCell[] = [];
	for (const c of cells) {
		const last = runs.at(-1);
		if (last && last.slot === c.slot) last.char += c.char;
		else runs.push({ ...c });
	}
	return <Text>{runs.map((r, i) => <Text key={i} color={r.slot ? slotColor(r.slot) : undefined}>{r.char}</Text>)}</Text>;
}

// chart: core's (the graphs', the signal's, a plugin page's); width: the
// columns, the axis's values included; height: the plot's rows (one more
// under it: the time axis: how far back it goes, or where it starts as
// axisLabel says it: a date, for a span of days). chartRows: its lines, one
// a row (for a list of lines, a plugin page's).
// labels: the axis values' columns at least (charts side by side or one
// above another: the same for each, so their axes line up: axisWidth)
export const axisWidth = (charts: Chart[]) => Math.max(0, ...charts.map(c => {
	const lay = chartLayout(c, wantedForm);
	return Math.max(columnsOf(lay.axis(lay.domain[1])), columnsOf(lay.axis(lay.domain[0])));
}));

export function chartRows(chart: Chart, width: number, height: number, axisLabel?: (t: number) => string, labels = 0): ReactNode[] {
	const { end, span, gap } = chart;
	const lay = chartLayout(chart, wantedForm);
	const top = lay.axis(lay.domain[1]), bottom = lay.axis(lay.domain[0]);
	const label = Math.max(labels, columnsOf(top), columnsOf(bottom));
	const room = Math.max(1, width - label - 1);
	const rows = plot(lay.series, { start: end - span, end, domain: lay.domain, gap, width: room, height, form: lay.form, bar: lay.bar });
	const pad = (s: string) => ' '.repeat(Math.max(0, label - columnsOf(s))) + s;
	const back = axisLabel ? axisLabel(end - span) : agoText(span);
	return [
		...rows.map((cells, r) => (
			<Text key={r} wrap="truncate">
				<Text dimColor>{r === 0 ? pad(top) : r === rows.length - 1 ? pad(bottom) : ' '.repeat(label)}{r === 0 || r === rows.length - 1 ? G.axisEnd : G.axis}</Text>
				<PlotRow cells={cells} />
			</Text>
		)),
		<Text key="t" dimColor wrap="truncate">{' '.repeat(label + 1)}{back}{' '.repeat(Math.max(1, room - columnsOf(back) - columnsOf(NOW_TEXT())))}{NOW_TEXT()}</Text>,
	];
}

export function BrailleChart({ chart, width, height, axisLabel, labels }: { chart: Chart; width: number; height: number; axisLabel?: (t: number) => string; labels?: number }) {
	return <Box flexDirection="column">{chartRows(chart, width, height, axisLabel, labels)}</Box>;
}

// a series' label as an entry has it, and its latest value as text (none: –)
export const latestText = (s: ChartSeries, format: (v: number) => string) => {
	const v = s.points.at(-1)?.[1];
	return { label: `${s.label} `, value: v === undefined ? G.dash : format(v) };
};

// a series in its colour with its latest value (named: its label too)
export function SeriesValue({ s, format, named = true }: { s: ChartSeries; format: (v: number) => string; named?: boolean }) {
	const e = latestText(s, format);
	return <Text>{named && <><Text color={slotColor(s.slot)}>{G.on}</Text> {e.label}</>}<Text dimColor>{e.value}</Text></Text>;
}

// each series, on as few lines as fit the width (whole entries per line)
export function legendLines(series: ChartSeries[], format: (v: number) => string, width: number): ChartSeries[][] {
	const lines: ChartSeries[][] = [];
	let used = 0;
	for (const s of series) {
		const e = latestText(s, format);
		const w = 2 + columnsOf(e.label + e.value);
		if (lines.length && used + 2 + w <= width) {
			lines[lines.length - 1].push(s);
			used += 2 + w;
		} else {
			lines.push([s]);
			used = w;
		}
	}
	return lines;
}

export function Legend({ series, format, width }: { series: ChartSeries[]; format: (v: number) => string; width: number }) {
	return (
		<Box flexDirection="column">
			{legendLines(series, format, width).map(line => (
				<Text key={line[0].key} wrap="truncate">
					{line.map((s, i) => <Text key={s.key}>{i ? '  ' : ''}<SeriesValue s={s} format={format} /></Text>)}
				</Text>
			))}
		</Box>
	);
}
