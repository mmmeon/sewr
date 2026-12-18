// What every page with a cursor shares (the settings form, the list
// pages): a cursor over the lines it can be on, also as of the last key
// (keys typed faster than React draws move on from where the one before
// left it), and the part of the page's lines that fits around it, with a
// line each for what's above and below ("↑ 3 more"). Notes above and
// below take the rows they're drawn on; lines after a form or in a list
// (TailLine) are notes, headings, buttons and lines of a page's own.

import { Box } from 'ink';
import { drawn, Text } from './ink-text.tsx';
import { isValidElement, type ReactNode, useRef, useState } from 'react';
import stringWidth from 'string-width';
import wrapAnsi from 'wrap-ansi';
import { G, SEP } from './glyphs.ts';
import { LOADING, t } from '@sewr/core';
import { Loading } from './held.tsx';

// A line above or below the lines: a note (text that wraps, taking the
// rows it needs), or a line of its own; nothing (false, '', undefined) is
// left out.
export interface Note {
	text: string;
	color?: string;
	dim?: boolean;
	// "Loading…" over data kept from an earlier visit: doesn't hold the
	// page (held.tsx)
	stale?: boolean;
}
export type PageLine = ReactNode | Note;
const isNote = (l: PageLine): l is Note => typeof l === 'object' && l !== null && !isValidElement(l) && 'text' in l;
export const present = <T,>(l: T | false | '' | 0 | null | undefined): l is T => l !== undefined && l !== null && l !== false && l !== '' && l !== 0;

// a line's button: Enter does it (not an edit: also read-only)
export interface RowAction {
	label: string;
	run: () => void;
	disabled?: boolean;
}

// A line among the page's: one of its own (node: on, the cursor's;
// width, what it has; select: the cursor goes there; enter: what Enter
// does there, and the cursor goes there too), a note (wraps), a heading
// (a line before it), or a button.
export type TailLine =
	| { key: string; node: (on: boolean, width: number) => ReactNode; select?: boolean; enter?: () => void; data?: unknown }
	| { key: string; note: Note }
	| { key: string; heading: string }
	| { key: string; action: RowAction };

// a line as drawn: item, the cursor's id when it can be on it
export interface Line {
	key: string;
	node: ReactNode;
	item?: string;
}

// what a block above or below takes
export interface Block {
	rows: number;
	node: ReactNode;
}

// the columns text takes on the terminal (a CJK character or an emoji two)
export const columnsOf = (text: string) => stringWidth(text);
// a text filled to width columns
export const padColumns = (text: string, width: number) => text + ' '.repeat(Math.max(0, width - columnsOf(text)));
// a text in width columns at most: a longer one cut, a … at its end
export function fitColumns(text: string, width: number) {
	if (columnsOf(text) <= width) return text;
	let out = '', used = 1;
	for (const c of text) {
		if (used + columnsOf(c) > width) break;
		out += c;
		used += columnsOf(c);
	}
	return `${out}${G.ellipsis}`;
}

// text in the lines Ink draws it in at width columns (its wrap="wrap"):
// broken between words, a word longer than the width in pieces, and a
// space after a full line the next one's start (so a full line takes a row more)
export const wrapText = (text: string, width: number) => wrapAnsi(drawn(text), width, { trim: false, hard: true }).split('\n');

// a note as lines of the width, each drawn as wrapped (so it takes the rows counted;
// a line's start, a space a full line pushed on, left out)
// ("Loading…": held.tsx's, shown after a moment)
export const noteLines = (n: Note, width: number) => n.text === LOADING() ? [<Loading counts={!n.stale} />]
	: wrapText(n.text, width).map((tv, k) => <Text color={n.color} dimColor={n.dim}>{(k ? tv.replace(/^ /, '') : tv) || ' '}</Text>);

// lines above or below, with the rows each takes
export function blocks(lines: (PageLine | false | '' | 0 | null | undefined)[], width: number, prefix: string): Block[] {
	// (a note left empty, an aside hidden: none)
	return lines.filter(present).filter(l => !isNote(l) || l.text !== '').map((l, k) => {
		if (!isNote(l)) return { rows: 1, node: <Box key={`${prefix}${k}`}>{l}</Box> };
		const rows = noteLines(l, width);
		return { rows: rows.length, node: <Box key={`${prefix}${k}`} flexDirection="column">{rows.map((r, n) => <Box key={n}>{r}</Box>)}</Box> };
	});
}

// A button's line (indent: before it)
export function ActionLine({ action, on, indent = ' ' }: { action: RowAction; on: boolean; indent?: string }) {
	return (
		<Text wrap="truncate">
			<Text color={on ? 'cyan' : undefined}>{on ? G.next : ' '}{indent}</Text>
			<Text inverse={on} dimColor={action.disabled}>[ {action.label} ]</Text>
		</Text>
	);
}

// A cursor over the items a page's lines have (by id), as of the last
// key as well as drawn: items(), the ids as they are now.
export function useCursor(items: () => string[]) {
	const [, setState] = useState<string>(); // (drawn again on a move)
	const ref = useRef<string>(undefined);
	// where it was last found: the line it was on gone (an action changed
	// it, a row removed), it stays at that place rather than going to the top
	const last = useRef(0);
	const set = (id: string | undefined) => {
		ref.current = id;
		setState(id);
	};
	const at = (ids = items()) => {
		const i = ids.indexOf(ref.current!);
		if (i >= 0) return (last.current = i);
		return Math.max(0, Math.min(last.current, ids.length - 1));
	};
	return {
		set,
		at,
		// the id it's on, as of the last key (the first item's when it's on none)
		get id(): string | undefined {
			const ids = items();
			return ids[at(ids)];
		},
		move(by: number) {
			const ids = items();
			const next = ids[Math.min(ids.length - 1, Math.max(0, at(ids) + by))];
			if (next) set(next);
		},
		// ↑↓, Page Up and Down, Home and End: true if the key was one
		key(key: { upArrow: boolean; downArrow: boolean; pageUp: boolean; pageDown: boolean; home?: boolean; end?: boolean }): boolean {
			const by = key.upArrow ? -1 : key.downArrow ? 1 : key.pageUp ? -10 : key.pageDown ? 10 : key.home ? -Infinity : key.end ? Infinity : 0;
			if (by) this.move(by);
			return !!by;
		},
	};
}
export type Cursor = ReturnType<typeof useCursor>;

// the lines' keys, each once: a key two sections share (a heading's
// up-h) would have React keep one row for both and leave rows of earlier
// frames on screen; the second and later get #2, #3
export function uniqueKeys(keys: string[]): string[] {
	const seen = new Map<string, number>();
	return keys.map(k => {
		const n = (seen.get(k) ?? 0) + 1;
		seen.set(k, n);
		return n === 1 ? k : `${k}#${n}`;
	});
}

// The lines that fit in height with what's above and below, the cursor's
// in view with what goes with it (the lines up to the next item), and a
// line each for what's above and below; last: the cursor is on the last
// item (what's after it shows too). over: drawn over the last of the
// lines shown (a choice's list), so nothing above it moves; where it
// would cover the cursor's line, after the lines instead.
export function CursorList({ lines, cursor, last, width, height, before = [], after = [], over = [] }: {
	lines: Line[]; cursor?: string; last: boolean; width: number; height: number; before?: Block[]; after?: Block[]; over?: Block[];
}) {
	const rowsOf = (b: Block[]) => b.reduce((n, x) => n + x.rows, 0);
	// what's above and below leaves the rest: more would be drawn over them
	// (none left: the list isn't drawn)
	const free = height - rowsOf(before) - rowsOf(after);
	let room = Math.max(0, free);
	let start = 0;
	const scrolls = lines.length > room;
	// a line each for what's above and below, if three rows are left; with
	// two, one line and one row for both
	const marked = scrolls && room >= 3;
	const shared = scrolls && room === 2;
	if (scrolls && room > 0) {
		if (marked) room -= 2;
		if (shared) room -= 1;
		const cursorLine = Math.max(0, lines.findIndex(l => l.item !== undefined && l.item === cursor));
		const next = lines.findIndex((l, k) => k > cursorLine && l.item);
		const own = (next < 0 ? lines.length : next) - cursorLine;
		start = Math.min(Math.max(0, cursorLine - Math.floor(room / 3)), lines.length - room);
		start = Math.max(start, Math.min(cursorLine, cursorLine + own - room));
		if (last) start = Math.max(start, Math.min(cursorLine, lines.length - room));
	}
	// over: in the rows left below the lines, else over their last ones
	// (the cursor's line kept clear of it; else after the lines instead)
	const covered = rowsOf(over);
	const shown = Math.min(room, lines.length - start);
	const spare = free - shown - (marked ? 2 : shared ? 1 : 0);
	const kept = covered > spare ? shown - (covered - spare) : shown;
	if (covered && kept <= Math.max(0, lines.findIndex(l => l.item !== undefined && l.item === cursor)) - start)
		return <CursorList lines={lines} cursor={cursor} last={last} width={width} height={height} before={before} after={[...over, ...after]} />;
	const below = lines.length - start - Math.max(0, kept);
	return (
		<Box flexDirection="column" width={width}>
			{before.map(b => b.node)}
			{marked && <Text dimColor>{start ? `  ${t('sewr.tui.cursor.more_above', '{up} {count} more', { up: G.up, count: start })}` : ' '}</Text>}
			{uniqueKeys(lines.slice(start, start + Math.max(0, kept)).map(l => l.key)).map((k, i) => <Box key={k}>{lines[start + i].node}</Box>)}
			{over.map(b => b.node)}
			{marked && <Text dimColor>{below > 0 ? `  ${t('sewr.tui.cursor.more_below', '{down} {count} more', { down: G.down, count: below })}` : ' '}</Text>}
			{shared && <Text dimColor wrap="truncate">{`  ${t('sewr.tui.cursor.more_around', '{where, select, both {{up} {above}{sep}{down} {below} more} above {{up} {above} more} other {{down} {below} more}}', { where: start && below > 0 ? 'both' : start ? 'above' : 'below', up: G.up, above: start, sep: SEP, down: G.down, below })}`}</Text>}
			{after.map(b => b.node)}
		</Box>
	);
}
