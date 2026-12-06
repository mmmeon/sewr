// Tiles (the Overview's, a package's tile blocks), a line each: what it is, its value, its trend in
// blocks of eighths (one a series: a pair's in, then its out), and Health's state
// where Health checks it. The samples are the Overview's polls, into the
// window Graphs keeps too (core's graphsHistory), so going back and forth
// keeps the trend; nothing is kept on the router.

import type { ChartPoint, Tile } from '@sewr/core';
import type { ReactNode } from 'react';
import { slotColor } from './chart.tsx';
import { columnsOf, padColumns } from './cursor.tsx';
import { Text } from './ink-text.tsx';
import { LEVELS } from './glyphs.ts';


// points as cols blocks over [start, end]: each column the last value in
// it, a space where there's none; on the axis lo…hi
export function sparkText(points: ChartPoint[], start: number, end: number, cols: number, [lo, hi]: [number, number]): string {
	const at: (number | undefined)[] = new Array(cols).fill(undefined);
	for (const [t, v] of points) {
		if (t < start || !Number.isFinite(v)) continue;
		at[Math.min(cols - 1, Math.floor(((t - start) / (end - start || 1)) * cols))] = v;
	}
	return at.map(v => (v === undefined ? ' ' : LEVELS[1 + Math.max(0, Math.min(7, Math.round(((v - lo) / (hi - lo || 1)) * 7)))])).join('');
}

// the tiles' lines in width: titles and values in columns, the trends
// sharing what's left (at most 30 columns each)
export function tileLines(tiles: Tile[], width: number): ReactNode[] {
	const title = Math.min(24, Math.max(0, ...tiles.map(t => columnsOf(t.title)))) + 2;
	const value = Math.min(28, Math.max(0, ...tiles.map(t => columnsOf(t.value)))) + 2;
	return tiles.map(t => {
		const { chart } = t;
		const n = chart?.series.length || 1;
		const cols = Math.max(0, Math.min(30, Math.floor((width - title - value - (t.state ? 10 : 0)) / n) - 1));
		return (
			<Text key={t.key} wrap="truncate">
				<Text dimColor>{padColumns(t.title, title)}</Text>{padColumns(t.value, value)}
				{chart && cols > 2 && chart.series.map(s => (
					<Text key={s.key} color={slotColor(s.slot)}>{sparkText(s.points, chart.end - chart.span, chart.end, cols, [0, Math.max(chart.domain[1], 1e-9)])} </Text>
				))}
				{t.state && <Text color={t.state.severity === 'problem' ? 'red' : 'yellow'}>{t.state.severity === 'problem' ? 'problem' : 'warning'}</Text>}
			</Text>
		);
	});
}
