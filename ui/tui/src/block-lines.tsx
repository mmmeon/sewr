// What a page's blocks and a card's have in common, as nodes for a line
// each: a values block's label column and lines, a chart with its legend.
// The two differ in how they lay them out (a page's list, a card's fixed
// lines), and in the room they give.

import { cellText, type Item, type pluginChart, type Row } from '@sewr/core';
import type { ReactNode } from 'react';
import { chartRows, legendLines, SeriesValue } from './chart.tsx';
import { columnsOf, padColumns } from './cursor.tsx';
import { Text } from './ink-text.tsx';
import { G, SEP } from './glyphs.ts';

// a values block's label column: its widest label, within limits
export const labelColumn = (items: Item[]) => Math.min(24, Math.max(...items.map(x => columnsOf(x.label)))) + 2;

// a value's line: its label, its value with its second line
export function valueLine(item: Item, row: Row, width: number): ReactNode {
	const { main, sub } = cellText(item, row);
	return <Text wrap="truncate"><Text dimColor>{padColumns(item.label, width)}</Text>{main ?? G.dash}{sub && <Text dimColor>{SEP}{sub}</Text>}</Text>;
}

// a values block's items on one line (label value · label value), if
// there are several, none has a second line and they fit in width; else
// undefined
export function valuesOnOne(items: Item[], row: Row, width: number): ReactNode | undefined {
	const cells = items.map(item => cellText(item, row));
	if (items.length < 2 || cells.some(c => c.sub)) return undefined;
	const parts = items.map((item, n) => ({ label: item.label, value: cells[n].main ?? G.dash }));
	if (columnsOf(parts.map(p => `${p.label} ${p.value}`).join(SEP)) > width) return undefined;
	return <Text wrap="truncate">{parts.map((p, n) => <Text key={n}>{n ? SEP : ''}<Text dimColor>{p.label}</Text> {p.value}</Text>)}</Text>;
}

// a chart's plot rows and its legend's lines
export const chartLines = (c: ReturnType<typeof pluginChart>, width: number, rows: number): ReactNode[] => [
	...chartRows(c, width - 1, rows, c.axisLabel),
	...legendLines(c.series, c.format, width - 1).map(line => (
		<Text wrap="truncate">{line.map((x, m) => <Text key={x.key}>{m ? '  ' : ''}<SeriesValue s={x} format={c.format} /></Text>)}</Text>
	)),
];
