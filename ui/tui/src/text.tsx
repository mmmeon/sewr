// A line of text being typed, the same in the settings form and the list
// pages' inputs: the keys that edit it (←→, Home/End, Ctrl-A/E, Ctrl-U,
// Backspace), what ends it, a paste as one line, and the text drawn with
// the cursor on its place (masked: a password, as dots).

import { type Key } from 'ink';
import { Text } from './ink-text.tsx';
import { useRef } from 'react';
import { columnsOf } from './cursor.tsx';
import { typed } from './keys.ts';
import { G } from './glyphs.ts';

// a paste as one line: line breaks and other control characters as
// spaces, none at its ends (a line copied with its newline)
export const pastedLine = (text: string) => text.replace(/[\x00-\x1f\x7f]+/g, ' ').trim();

// what a key types: a character, or a paste the terminal sent as keys
// (several characters at once, maybe with a newline: one line of them)
export function typedText(input: string, key: Key): string {
	if (typed(input, key)) return input;
	if (input.length > 1 && !key.ctrl && !key.meta && !key.escape) return pastedLine(input);
	return '';
}

// edits a text: the new text and cursor for a key, or what ends it
export function typeKey(e: { text: string; pos: number }, input: string, key: Key): { text: string; pos: number } | 'done' | 'cancel' | 'next' | 'prev' {
	if (key.return) return 'done';
	if (key.escape) return 'cancel';
	if (key.tab) return key.shift ? 'prev' : 'next';
	if (key.upArrow) return 'prev';
	if (key.downArrow) return 'next';
	const { text, pos } = e;
	// most terminals send DEL for backspace, which Ink reports as delete
	if (key.backspace || key.delete) return pos ? { text: text.slice(0, pos - 1) + text.slice(pos), pos: pos - 1 } : e;
	if (key.leftArrow) return { text, pos: Math.max(0, pos - 1) };
	if (key.rightArrow) return { text, pos: Math.min(text.length, pos + 1) };
	if (key.home || (key.ctrl && input === 'a')) return { text, pos: 0 };
	if (key.end || (key.ctrl && input === 'e')) return { text, pos: text.length };
	if (key.ctrl && input === 'u') return { text: '', pos: 0 };
	const t = typedText(input, key);
	if (t) return { text: text.slice(0, pos) + t + text.slice(pos), pos: pos + t.length };
	return e;
}

// a text being typed, the cursor on its place; longer than width (the
// columns it has), a part of it, a … where it's cut: a view that stays
// where it is while the cursor moves inside it (as a line editor's),
// moved as little as keeps the cursor in it, filled from before once the
// text's end is in it, from the start again once all of it fits
export function Typing({ text, pos, masked = false, width = Infinity }: { text: string; pos: number; masked?: boolean; width?: number }) {
	// where the view starts (a character), as last drawn
	const from = useRef(0);
	const shown = masked ? G.bullet.repeat(text.length) : text;
	const chars = Array.from(shown);
	const cols = chars.map(columnsOf);
	// the cursor's character (pos counts UTF-16 units)
	let at = 0;
	for (let u = 0; at < chars.length && u < pos; at++) u += chars[at].length;
	// the columns before each character: a part's, at once
	const before = [0];
	for (const c of cols) before.push(before.at(-1)! + c);
	const sum = (from: number, to: number) => before[to] - before[from];
	const cursor = cols[at] ?? 1;
	const room = Math.max(3, width);
	if (sum(0, chars.length) + (at < chars.length ? 0 : 1) <= room) {
		from.current = 0;
		return <Text>{chars.slice(0, at).join('')}<Text inverse>{chars[at] ?? ' '}</Text>{chars.slice(at + 1).join('')}</Text>;
	}
	// the columns from start to the cursor's end, a … before and after where it's cut
	const reach = (start: number) => (start ? 1 : 0) + sum(start, at) + cursor + (at + 1 < chars.length ? 1 : 0);
	let start = Math.min(from.current, at);
	while (start < at && reach(start) > room) start++;
	// the end in view and room after it (a cell for the cursor there): what's before fills it
	while (start > 0 && (start > 1 ? 1 : 0) + sum(start - 1, chars.length) + 1 <= room) start--;
	from.current = start;
	let used = (start ? 1 : 0) + sum(start, at) + cursor;
	let end = Math.min(at + 1, chars.length);
	while (end < chars.length && used + cols[end] + (end + 1 < chars.length ? 1 : 0) <= room) used += cols[end++];
	return (
		<Text>
			{start > 0 && <Text dimColor>{G.ellipsis}</Text>}
			{chars.slice(start, at).join('')}<Text inverse>{chars[at] ?? ' '}</Text>{chars.slice(at + 1, end).join('')}
			{end < chars.length && <Text dimColor>{G.ellipsis}</Text>}
		</Text>
	);
}
