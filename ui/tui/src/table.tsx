import { type Column, SEVERITY_MARK, type Section, sectionNote, type StateSeverity, type ViewRow } from '@sewr/core';
import { Box } from 'ink';
import { drawn, Text } from './ink-text.tsx';
import type { ReactNode } from 'react';
import { columnsOf } from './cursor.tsx';
import type { TailLine } from './form.tsx';
import { G } from './glyphs.ts';

// a plugin table's row by its state (core's rowSeverity), as Health marks
// a finding: its colour, and a mark before its first cell that doesn't
// need the colour (a space for a row in no state, so the cells line up)
export const stateColor = (s: StateSeverity | undefined) => (s === 'problem' ? 'red' : s === 'warning' ? 'yellow' : undefined);
export const stateMark = (s: StateSeverity | undefined) => (s ? SEVERITY_MARK[s] : ' ');
// the first cell with the mark (marked: the table has a state)
export const markedCell = (marked: boolean, s: StateSeverity | undefined, text: string) => (marked ? `${stateMark(s)} ${text}` : text);

type Colors<K extends string, R> = Partial<Record<K, (row: R) => string | undefined>>;

// A view model's rows under its columns (each row's cells, as text), a
// line at a time: the header, and a row (on: the cursor's; extra: after
// its cells, in the last column's room). Columns as wide as their widest
// cell on the terminal (up to max, 40 by default), the last one gets
// whatever is left of the terminal width. color: a column's colour per row.
export function tableLines<K extends string, R extends ViewRow<K>>({ rows, columns, width, max = {}, color = {} }: {
	rows: R[]; columns: Column<K>[]; width: number; max?: Partial<Record<K, number>>; color?: Colors<K, R>;
}) {
	const text = alignedCells(rows, columns);
	const widths = columns.map(c => Math.min(max[c.key] ?? 40, Math.max(columnsOf(c.header), ...rows.map(r => columnsOf(drawn(text(r, c.key)))))) + 2);
	const fixed = widths.slice(0, -1).reduce((a, b) => a + b, 0);
	widths[widths.length - 1] = Math.max(8, width - fixed);

	const line = (parts: ReactNode[]) => <Box>{parts.map((p, i) => <Box key={i} width={widths[i]}>{p}</Box>)}</Box>;
	return {
		header: line(columns.map(c => <Text bold dimColor wrap="truncate">{c.header}</Text>)),
		row: (r: R, on = false) => line(columns.map(c => (
			<Text color={color[c.key]?.(r)} inverse={on} wrap="truncate">{text(r, c.key)}</Text>
		))),
	};
}

// a row's cell as the table draws it: a cell in segments (core's parts)
// with each segment as wide as the widest of the column's at its place,
// so the column's values line up from row to row
export function alignedCells<K extends string, R extends ViewRow<K>>(rows: R[], columns: Column<K>[]) {
	const widths = new Map<K, number[]>();
	for (const c of columns) {
		const w: number[] = [];
		for (const r of rows) r.parts?.[c.key]?.forEach((p, i) => (w[i] = Math.max(w[i] ?? 0, columnsOf(p))));
		if (w.length) widths.set(c.key, w);
	}
	return (r: R, key: K): string => {
		const parts = r.parts?.[key], w = widths.get(key);
		if (!parts || !w) return r.cells[key];
		return parts.map((p, i) => (i === parts.length - 1 ? p : p + ' '.repeat(Math.max(0, w[i] - columnsOf(p))))).join('').trimEnd();
	};
}

// the whole table
export function Table<K extends string, R extends ViewRow<K>>(props: {
	rows: R[]; columns: Column<K>[]; width: number; max?: Partial<Record<K, number>>; color?: Colors<K, R>;
}) {
	const t = tableLines(props);
	return (
		<Box flexDirection="column">
			{t.header}
			{props.rows.map(r => <Box key={r.key}>{t.row(r)}</Box>)}
		</Box>
	);
}

// A view model's table after a form (FormPage's tail): a row a line the
// cursor goes through (enter: what Enter does on a row), or why there's
// none (empty: no rows). Its columns fit the width the form has (max: a
// column's widest); mark: what a row has before it off the cursor (a
// coloured dot), where the cursor's › goes.
export function tableTail<K extends string, R extends ViewRow<K>>(key: string, section: Section<R[]>, columns: Column<K>[], empty: string,
	enter?: (r: R) => (() => void) | undefined, { max, mark }: { max?: Partial<Record<K, number>>; mark?: (r: R) => { text: string; color?: string } } = {}): TailLine[] {
	if (section.status !== 'ok') return [{ key: `${key}-none`, note: { text: sectionNote(section) ?? '', dim: true } }];
	if (!section.data.length) return [{ key: `${key}-none`, note: { text: empty, dim: true } }];
	const rows = section.data;
	let made: { width: number; t: ReturnType<typeof tableLines<K, R>> } | undefined;
	const lines = (width: number) => (made?.width === width ? made.t : (made = { width, t: tableLines({ rows, columns, width: width - 2, max }) }).t);
	return [
		{ key: `${key}-head`, node: (_, width) => <Box><Text>  </Text>{lines(width).header}</Box> },
		...rows.map(r => ({
			key: `${key}-${r.key}`, select: true, enter: enter?.(r),
			node: (on: boolean, width: number) => {
				const m = mark?.(r);
				return <Box><Text color={on ? 'cyan' : m?.color}>{on ? `${G.next} ` : `${m?.text ?? ' '} `}</Text>{lines(width).row(r, on)}</Box>;
			},
		})),
	];
}
