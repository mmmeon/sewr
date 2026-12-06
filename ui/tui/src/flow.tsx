// Flows (core's flowLayout) as a nested list: each first column's label,
// the next column's under it, indented, each with a bar of its share of
// the whole in blocks of eighths and its value; coloured by the first
// column's, as the web's bands are. The column names head it.

import type { FlowBranch, FlowLayout } from '@sewr/core';
import type { ReactNode } from 'react';
import { slotColor } from './chart.tsx';
import { columnsOf, padColumns } from './cursor.tsx';
import { G, LEFTS } from './glyphs.ts';
import { Text } from './ink-text.tsx';

const BAR = 16; // columns of a whole bar

// a share of the whole as a bar of cols columns, in eighths of a column
// from the left (a share above 0 gets one eighth at least)
export function shareBar(share: number, cols = BAR): string {
	const s = Math.max(0, Math.min(1, share));
	const eighths = Math.max(s > 0 ? 1 : 0, Math.round(s * cols * 8));
	const full = Math.floor(eighths / 8), part = eighths % 8;
	return (G.bar.repeat(full) + (part ? LEFTS[part] : '')).padEnd(cols, ' ');
}

export function flowLines(l: FlowLayout, headers: string[], format: (v: number) => string, width: number): ReactNode[] {
	const out: ReactNode[] = [<Text key="h" dimColor wrap="truncate">{headers.join(` ${G.right} `)}</Text>];
	const label = Math.min(28, Math.max(8, ...l.nodes.map(n => columnsOf(n.label) + 2 * n.column))) + 2;
	const bar = Math.max(4, Math.min(BAR, width - label - 14));
	const walk = (bs: FlowBranch[], depth: number, at: string) => {
		for (const b of bs) {
			const k = `${at}/${b.label}`;
			out.push(
				<Text key={k} wrap="truncate">
					{padColumns(`${'  '.repeat(depth)}${b.label}`, label)}<Text color={slotColor(b.slot)}>{shareBar(l.total ? b.value / l.total : 0, bar)}</Text> <Text dimColor>{format(b.value)}</Text>
				</Text>,
			);
			walk(b.children, depth + 1, k);
		}
	};
	walk(l.tree, 0, '');
	return out;
}
