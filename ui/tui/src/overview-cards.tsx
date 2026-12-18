// Packages' cards on the Overview in the terminal (core's StatusCards: the
// status.card slot), as lines: the page doesn't scroll, so it counts them
// and gives them what the leases can spare (cut short: "… n more"). A
// card's heading as a built-in card's; what its source says under it
// (loading, what failed over the rows last loaded); a table a row a line,
// its second lines after the value. Everything's core's text, whose values
// are plain (cellText, sourceErrorText): a source's bytes never reach the
// terminal as they came.

import { type CardBlockView, type CardView, cellText, type Column, moreText, NOTHING_TO_SHOW, pluginBars, pluginChart, pluginTile, type ReachableSource, type Row, rowSeverity, sourceErrorText, type StateSeverity, StatusCards, tableRows, type Ubus, valuesRow, type ViewRow } from '@sewr/core';
import { Box } from 'ink';
import { Text } from './ink-text.tsx';
import type { ReactNode } from 'react';
import { chartLines, labelColumn, valueLine } from './block-lines.tsx';
import { fitColumns, wrapText } from './cursor.tsx';
import { markedCell, stateColor, tableLines } from './table.tsx';
import { G, SEP } from './glyphs.ts';
import { tileLines } from './tiles.tsx';
import { barsLines } from './bars.tsx';
import { Loading } from './held.tsx';

const CHART_ROWS = 4;
// (a method and a whole date and time)
const COLUMN_MAX = 38;

export const makeCards = (ubus: Ubus, live: ReachableSource | undefined) => new StatusCards(ubus, { reachable: live });

const line = (key: string, node: ReactNode) => <Box key={key} height={1}>{node}</Box>;
const dim = (key: string, text: string) => line(key, <Text dimColor wrap="truncate">{text}</Text>);

// a value with its second line, on one
const oneLine = (c: ReturnType<typeof cellText>) => `${c.main ?? G.dash}${c.sub ? `${SEP}${c.sub}` : ''}`;

function rowLines(b: CardBlockView, card: CardView, k: string, rows: Row[], width: number): ReactNode[] {
	const { block } = b;
	switch (block.type) {
		case 'text': return [];
		case 'values': {
			const row = valuesRow(block, rows);
			if (!row) return [dim(`${k}-none`, block.empty ?? NOTHING_TO_SHOW())];
			const w = labelColumn(block.items);
			return block.items.map((item, n) => line(`${k}-${n}`, valueLine(item, row, w)));
		}
		case 'table': {
			const all = tableRows(rows, block);
			if (!all.length) return [dim(`${k}-none`, block.empty ?? NOTHING_TO_SHOW())];
			const shown = all.slice(0, block.limit);
			// (a table with a state: each row's mark before its first cell, in its colour)
			const marked = !!block.state;
			const columns: Column[] = block.columns.map((c, n) => ({ key: String(n), header: markedCell(marked && n === 0, undefined, c.label) }));
			const views: (ViewRow & { severity?: StateSeverity })[] = shown.map((r, i) => {
				const severity = rowSeverity(block, r);
				return { key: String(i), severity, cells: Object.fromEntries(block.columns.map((c, n) => [String(n), fitColumns(markedCell(marked && n === 0, severity, oneLine(cellText(c, r))), COLUMN_MAX)])) };
			});
			const color = Object.fromEntries(columns.map(c => [c.key, (r: { severity?: StateSeverity }) => stateColor(r.severity)]));
			const t = tableLines({ rows: views, columns, width, max: Object.fromEntries(columns.map(c => [c.key, COLUMN_MAX])), color });
			return [
				line(`${k}-head`, t.header), ...views.map(r => line(`${k}-${r.key}`, t.row(r))),
				...(all.length > shown.length ? [dim(`${k}-more`, moreText(all.length - shown.length))] : []),
			];
		}
		case 'chart': {
			const c = pluginChart(block, rows, card.inputs, undefined, b.kept);
			if (!c.series.length) return [dim(`${k}-none`, c.empty)];
			return [
				...chartLines(c, width, CHART_ROWS).map((node, n) => line(`${k}-c${n}`, node)),
				...(block.note ? wrapText(block.note, width).map((t, n) => dim(`${k}-n${n}`, t)) : []),
			];
		}
		case 'bars': {
			const l = pluginBars(block, rows);
			if (!l.bars.length) return [dim(`${k}-none`, NOTHING_TO_SHOW())];
			return [
				...barsLines(l, width).map((node, n) => line(`${k}-b${n}`, node)),
				...(block.note ? wrapText(block.note, width).map((t, n) => dim(`${k}-n${n}`, t)) : []),
			];
		}
		case 'tile':
			return tileLines([pluginTile(block, rows, (block.trend ? b.trend : b.state)?.rows ?? [], card.inputs, undefined, b.kept)], width).map((node, n) => line(`${k}-t${n}`, node));
	}
}

function blockLines(b: CardBlockView, card: CardView, k: string, width: number): ReactNode[] {
	const { block, state } = b;
	const head = block.title && block.type !== 'tile' ? [line(`${k}-title`, <Text bold dimColor wrap="truncate">{block.title}</Text>)] : [];
	if (block.type === 'text') return [...head, ...wrapText(block.text, width).map((t, n) => line(`${k}-${n}`, <Text wrap="truncate">{t}</Text>))];
	return [
		...head,
		...(state?.error ? [line(`${k}-error`, <Text color="red" wrap="truncate">{sourceErrorText(state.error)}</Text>)] : []),
		...(state?.rows ? rowLines(b, card, k, state.rows, width) : state?.error ? [] : [line(`${k}-loading`, <Loading />)]),
	];
}

const cardOf = (c: CardView, width: number): ReactNode[] => [
	line(`${c.key}-gap`, <Text> </Text>),
	line(`${c.key}-title`, <Text bold color="blue" wrap="truncate">{c.title}</Text>),
	...c.blocks.flatMap((b, i) => blockLines(b, c, `${c.key}-${i}`, width)),
];

// the lines of the cards above the built-in ones (the gap after each, as
// the System facts have none of their own) and under them (with what's left out)
export function cardLines(cards: StatusCards, width: number): { before: ReactNode[]; after: ReactNode[] } {
	const { notes } = cards.state;
	return {
		before: cards.view('before').flatMap(c => { const [gap, ...rest] = cardOf(c, width); return [...rest, gap]; }),
		after: [
			...cards.view('after').flatMap(c => cardOf(c, width)),
			...(notes.length ? [line('notes-gap', <Text> </Text>)] : []),
			...notes.map((n, i) => dim(`note-${i}`, n)),
		],
	};
}

// at most n lines: cut short, the last says how many more
export const fitLines = (lines: ReactNode[], n: number): ReactNode[] => (lines.length <= n ? lines
	: n <= 0 ? [] : [...lines.slice(0, n - 1), dim('cards-more', moreText(lines.length - n + 1))]);
