// Bars by category (core's barsLayout) as lines, as the channel scan's
// busy channels are: each category's label, its bar in blocks of eighths
// and its value beside it. Several series: a legend first, then a line a
// series under each label (its value by the series' name), or, stacked,
// one line of whole cells a series each with every value beside it.
// Colours by series, as the web's. Categories left out: a line, N more.

import { type BarsLayout, moreText } from '@sewr/core';
import type { ReactNode } from 'react';
import { slotColor } from './chart.tsx';
import { columnsOf, fitColumns, padColumns } from './cursor.tsx';
import { shareBar } from './flow.tsx';
import { G } from './glyphs.ts';
import { Text } from './ink-text.tsx';

const LABEL_MAX = 24; // columns a label takes at most
const TEXT_MAX = 32;  // and the values beside a bar
const LABEL_MIN = 6;  // and at least, a narrow screen's last give

// a stacked bar: each value's cells, whole, by where it ends (so the parts
// add up to the total's); a total too small for a cell gets one, its first part's
function stackedCells(values: (number | undefined)[], most: number, cols: number): number[] {
	let at = 0, done = 0;
	const cells = values.map(v => {
		at += Math.max(0, v ?? 0);
		const end = Math.round(Math.min(1, at / most) * cols), n = end - done;
		done = end;
		return n;
	});
	const first = values.findIndex(v => (v ?? 0) > 0);
	if (!done && first >= 0) cells[first] = 1;
	return cells;
}

export function barsLines(l: BarsLayout, width: number): ReactNode[] {
	const several = l.series.length > 1;
	const lines = (b: BarsLayout['bars'][number]) => (several && !l.stacked ? l.series.map((s, i) => (b.texts[i] === undefined ? '' : `${s.label} ${b.texts[i]}`)) : [b.text]);
	const text = Math.min(TEXT_MAX, Math.max(...l.bars.flatMap(b => lines(b).map(columnsOf))));
	// the label last: what the values and a bar of 4 leave it (its space, theirs)
	const label = Math.max(LABEL_MIN, Math.min(LABEL_MAX, Math.max(...l.bars.map(b => columnsOf(b.label))), width - text - 6)) + 1;
	const bar = Math.max(4, width - label - text - 1);
	const out: ReactNode[] = [];
	if (several) out.push(
		<Text key="legend" wrap="truncate">{l.series.map((s, i) => <Text key={s.slot}>{i ? '  ' : ''}<Text color={slotColor(s.slot)}>{G.bar}</Text> {s.label}</Text>)}</Text>,
	);
	for (const [k, b] of l.bars.entries()) {
		const name = padColumns(fitColumns(b.label, label - 1), label);
		if (l.stacked) {
			const cells = stackedCells(b.values, l.most, bar);
			const used = cells.reduce((a, n) => a + n, 0);
			out.push(
				<Text key={k} wrap="truncate">
					{name}{cells.map((n, i) => <Text key={i} color={slotColor(i + 1)}>{G.bar.repeat(n)}</Text>)}{' '.repeat(Math.max(0, bar - used))} <Text dimColor>{b.text}</Text>
				</Text>,
			);
			continue;
		}
		const texts = lines(b);
		(several ? l.series : [l.series[0]]).forEach((s, i) => out.push(
			<Text key={`${k}:${i}`} wrap="truncate">
				{i ? ' '.repeat(label) : name}<Text color={slotColor(s.slot)}>{shareBar((b.values[i] ?? 0) / l.most, bar)}</Text> <Text dimColor>{texts[i]}</Text>
			</Text>,
		));
	}
	if (l.more) out.push(<Text key="more" dimColor wrap="truncate">{moreText(l.more)}</Text>);
	return out;
}
