// The lines of a page the cursor goes through, the same for every page
// with them: a settings form (form.tsx makes its sections into these) and
// the pages that are lists with actions (Startup, Scheduled tasks,
// Packages, Diagnostics). What a page says is a list of entries:
//
//   field   a value changed in place: a text typed into (a secret masked,
//           * shows it; a paste is one line; suggestions with Ctrl-N/P), a
//           choice picked from a list (typed into to filter it), a flag
//           turned on or off, a list's entries changed one by one; G makes
//           up a value where the field can
//   row     a line (or cells in columns) that opens with Enter to show its
//           lines, buttons and fields
//   action  a button; node: a line of the page's own (Enter may do
//           something there); note: text that wraps; heading;
//           columns: the rows' headings, over their cells
//
// The cursor and the scrolling are cursor.tsx's. Keys typed faster than
// React draws go on from where the one before left things (the cursor,
// the rows opened, what's being changed): entries can be a function, read
// as of each key (a form's rows as they are now). What the page does with
// other keys (s saves, n adds a row) is its own (onKey).

import { aside, asideShown, type Choice, linesIn, linesText, normalizeEntry, type ShownField, protect, shownLine, shownText as plain, t, toggleChoice, uciList, type UciValue, validateItem } from '@sewr/core';
import { Box, type Key, usePaste } from 'ink';
import { Text } from './ink-text.tsx';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { ActionLine, blocks, columnsOf, CursorList, fitColumns, type Line, noteLines, type PageLine, type RowAction, type TailLine, useCursor } from './cursor.tsx';
import { LOCAL_PATH } from './files.ts';
import { afterKey, asAction, chord, keyHint, moveHint, tidyKeys, useCapture, useKeys, usePageInput } from './keys.ts';
import { pastedLine, typedText, typeKey, Typing } from './text.tsx';
import { G, SEP } from './glyphs.ts';

// a value the page shows and changes (an option of a form, a password,
// a search term): set with each change; leave: the field left (its
// errors show); submit: Enter ended a text (the text as typed)
export interface Field {
	field: ShownField;
	value: UciValue | undefined;
	set: (v: UciValue) => void;
	leave?: () => void;
	submit?: (value: string) => void;
	error?: string;
	hint?: string;
	readOnly?: boolean; // shown, not changed (the session may not)
	busy?: boolean;     // not changed now (a save or an apply under way)
	unset?: false;      // a choice: no "—" for none
	indent?: string;    // before its label (a row's fields: deeper)
	generate?: () => void; // G: what the field's generate does (a form's: FormState's generate())
	// a textarea: Enter asks a local path, this reads it in (what's wrong, if anything)
	path?: (typed: string) => Promise<string | undefined>;
}

// a cell of a row's line: its text, the columns it takes (the last one: the rest)
export interface Cell {
	text: string;
	width?: number | 'fit'; // a number or fit: as wide as the column's widest (fitWidths); none: the rest
	color?: string;
	dim?: boolean;
	bold?: boolean;
	strike?: boolean;
}

// A row: its line (or cells), what shows under it always, and what shows
// once it's open: lines, buttons (Enter does one) and fields.
export interface ListRow {
	line?: (on: boolean, open: boolean) => ReactNode;
	columns?: Cell[] | ((open: boolean) => Cell[]);
	table?: string;   // its columns line up with those of the same table's rows and headings
	always?: ReactNode[];
	lines?: ReactNode[];
	actions?: RowAction[];
	fields?: Entry[];
	open?: boolean;   // open whatever the user did (a new row, errors to show)
	opens?: boolean;  // false: doesn't open (a row removed on save)
}

// data: the page's own, handed back with a key on it (onKey); columns:
// the headings of the rows' cells, lined up with them
export type Entry = TailLine | { key: string; field: Field; data?: unknown } | { key: string; row: ListRow; data?: unknown } | { key: string; columns: Cell[]; table?: string };

// what a row's line has before its cells: the cursor's › and whether it's open
export const ROW_MARK = 4;

type Item =
	| { kind: 'field'; id: string; key: string; f: Field; data?: unknown }
	| { kind: 'row'; id: string; key: string; row: ListRow; data?: unknown }
	| { kind: 'action'; id: string; key: string; action: RowAction; data?: unknown } // key: its row's, or its own
	| { kind: 'node'; id: string; key: string; enter?: () => void; data?: unknown };

// what's being changed: a text (also a list's entry: entry, its index,
// the list's length for a new one), a choice from a list (multi: a list's
// choices, each on or off), or a list's entries
type Editing =
	| { kind: 'text'; id: string; text: string; pos: number; before: UciValue | undefined; entry?: number; sug?: number; path?: boolean }
	| { kind: 'pick'; id: string; filter: string; index: number; multi: boolean }
	| { kind: 'list'; id: string; index: number };

// a text file's lines as a list field's entries (blank ones too, the
// last line break not a line), and back
export const fileLines = (text: string) => (text === '' ? [] : text.replace(/\n$/, '').split('\n'));
export const fileText = (lines: string[]) => (lines.length ? `${lines.join('\n')}\n` : '');

// a secret field's key to show or hide what's typed
const revealHint = (masked: boolean) => aside('hint', t('sewr.tui.items.hint.reveal_hint', '{masked, select, yes {({key} to show)} other {({key} to hide)}}', { masked: masked ? 'yes' : 'no', key: '*' }));

const isField = (e: Entry): e is { key: string; field: Field; data?: unknown } => 'field' in e;
const isRow = (e: Entry): e is { key: string; row: ListRow; data?: unknown } => 'row' in e;
const hasMore = (r: ListRow) => !!(r.lines?.length || r.actions?.length || r.fields?.length);
const isOpen = (r: ListRow, key: string, open: Set<string>) => r.opens !== false && (r.open || (open.has(key) && hasMore(r)));

// what the cursor can be on, in order
function itemsOf(entries: Entry[], open: Set<string>): Item[] {
	return entries.flatMap((e): Item[] => {
		if (isField(e)) return [{ kind: 'field', id: `f:${e.key}`, key: e.key, f: e.field, data: e.data }];
		if (isRow(e)) return [
			{ kind: 'row', id: `r:${e.key}`, key: e.key, row: e.row, data: e.data },
			...(isOpen(e.row, e.key, open) ? [
				...(e.row.actions ?? []).map((action, k) => ({ kind: 'action' as const, id: `r:${e.key}!${k}`, key: e.key, action, data: e.data })),
				...itemsOf(e.row.fields ?? [], open),
			] : []),
		];
		if ('action' in e) return [{ kind: 'action', id: `a:${e.key}`, key: e.key, action: e.action }];
		if ('node' in e && (e.select || e.enter)) return [{ kind: 'node', id: `n:${e.key}`, key: e.key, enter: e.enter, data: e.data }];
		return [];
	});
}

// every field, a row's too (for the labels' width)
const allFields = (entries: Entry[]): Field[] =>
	entries.flatMap(e => (isField(e) ? [e.field] : isRow(e) ? allFields(e.row.fields ?? []) : []));

// a text's suggestions for what's typed (not what it is already), the first few
const SUGGESTED = 5;
function suggested(f: ShownField, text: string): Choice[] {
	const q = text.trim().toLowerCase();
	return (f.suggestions ?? []).filter(([v, l]) => v !== text && (!q || v.toLowerCase().includes(q) || l.toLowerCase().includes(q))).slice(0, SUGGESTED);
}

// a choice field's choices: an unset value offered as "—" (unless required)
function choicesOf(f: ShownField, multi: boolean, unset = true): [string, string][] {
	const c = f.choices ?? [];
	return multi || !unset || f.required || c.some(([v]) => v === '') ? c : [['', G.none], ...c];
}

const matching = (choices: [string, string][], filter: string) => {
	const q = filter.toLowerCase();
	return q ? choices.filter(([v, l]) => l.toLowerCase().includes(q) || v.toLowerCase().includes(q)) : choices;
};

// a value as the line shows it (dim: a placeholder, or nothing set)
function shown(f: ShownField, v: UciValue | undefined, reveal: boolean): { text: string; dim?: boolean } {
	const s = typeof v === 'string' ? v : '';
	switch (f.type) {
		case 'flag': return { text: s === '1' ? '[x]' : '[ ]' };
		// unset: the choice for it if there's one (a route type's unicast), dim
		case 'select': return s ? { text: f.choices?.find(([c]) => c === s)?.[1] ?? plain(s) } : { text: f.choices?.find(([c]) => c === '')?.[1] ?? G.none, dim: true };
		case 'list': {
			const items = uciList(v);
			// (a file's blank lines not said)
			const labels = f.choices ? f.choices.filter(([c]) => items.includes(c)).map(([, l]) => l) : items.filter(l => l.trim());
			return labels.length ? { text: labels.map(plain).join(', ') } : { text: t('sewr.tui.items.none', 'none'), dim: true };
		}
		case 'textarea': {
			if (!s) return { text: 'empty', dim: true };
			return { text: linesText(linesIn(s)), dim: true };
		}
		default:
			if (!s) return { text: f.placeholder ?? f.default ?? '', dim: true };
			return { text: f.secret && !reveal ? G.bullet.repeat(Math.min(s.length, 24)) : plain(s) };
	}
}

// a button's label without the … that says it asks first
const unasked = (label: string) => (label.endsWith(G.ellipsis) ? label.slice(0, -G.ellipsis.length) : label);

// a row's line: its cells in columns (the first inverse on the cursor)
export function Columns({ cells, on = false }: { cells: Cell[]; on?: boolean }) {
	return (
		<Box>
			{cells.map((c, i) => (
				<Box key={i} width={typeof c.width === 'number' ? c.width : undefined} flexShrink={c.width ? 0 : 1}>
					<Text wrap="truncate" color={c.color} dimColor={c.dim} bold={c.bold} strikethrough={c.strike} inverse={on && i === 0}>{c.text}</Text>
				</Box>
			))}
		</Box>
	);
}

// The widths of a list's columns (the rows' cells and their headings):
// a fit cell's as wide as the column's widest text and a gap, a number
// the width the cell asked for; past the room, the widest cut back
// first. A cell without a width (the last, the rest of the line) keeps
// none.
export function fitWidths(sets: Cell[][], room: number): number[] {
	const n = Math.max(0, ...sets.map(c => c.length));
	const fit = (c?: Cell) => (c?.width === undefined ? 0 : c.width !== 'fit' ? c.width : c.text ? columnsOf(c.text) + 2 : 0);
	const w = Array.from({ length: n }, (_, i) => Math.max(0, ...sets.map(c => fit(c[i]))));
	// what a cell without a width keeps: some room
	const rest = sets.some(c => c.some(x => x.width === undefined)) ? 8 : 0;
	let over = w.reduce((a, b) => a + b, 0) + rest - room;
	while (over > 0) {
		const i = w.indexOf(Math.max(...w));
		if (w[i] <= 4) break;
		const cut = Math.min(over, w[i] - 4, Math.max(1, w[i] - Math.max(...w.filter((_, k) => k !== i), 4)));
		w[i] -= cut;
		over -= cut;
	}
	return w;
}

const cellsOf = (r: ListRow, open: boolean) => (typeof r.columns === 'function' ? r.columns(open) : r.columns ?? []);
const withWidths = (cells: Cell[], w: number[]) => cells.map((c, i) => (c.width === undefined ? c : { ...c, width: w[i] }));

// where the cursor is, for a page's own keys: the entry (a row's, for its
// buttons and fields: rowKey) and its data, and what moves it
export interface ItemCtx {
	key?: string;
	kind?: Item['kind'];
	data?: unknown;
	field?: Field;
	set: (key: string | undefined) => void;         // the cursor to an entry (by its key)
	open: (key: string, on?: boolean) => void;      // a row opened (or closed)
}

export interface ItemsProps {
	entries: Entry[] | (() => Entry[]);
	width: number;
	height: number;       // rows it may use, before and after included
	before?: PageLine[];  // above the lines
	after?: PageLine[];   // below the keys
	// the keys line: the page's keys after the cursor's (a string), or all
	// of it (a function of where the cursor is)
	keys?: string | ((at: ItemCtx) => ReactNode);
	onKey?: (input: string, key: Key, at: ItemCtx) => boolean | void; // a page's key: true if it took it
	focus?: { key: string; open?: string | string[] }; // an entry to go to (a new object each time), rows opened first (a row, a group in it)
	status?: ReactNode;   // instead of the lines while there are none (loading, a load failed)
}

export function ItemsView({ entries, width, height, before = [], after = [], keys: pageKeys, onKey, focus, status }: ItemsProps) {
	// the entries as of the last key (drawn or not)
	const entriesRef = useRef(entries);
	entriesRef.current = entries;
	const entriesNow = () => (typeof entriesRef.current === 'function' ? entriesRef.current() : entriesRef.current);
	// the rows opened, as of the last key
	const [open, setOpenState] = useState<Set<string>>(new Set());
	const openRef = useRef(open);
	const setOpen = (fn: (o: Set<string>) => Set<string>) => {
		openRef.current = fn(openRef.current);
		setOpenState(openRef.current);
	};
	const itemsNow = () => itemsOf(entriesNow(), openRef.current);
	const cursor = useCursor(() => itemsNow().map(x => x.id));
	const current = () => {
		const items = itemsNow();
		const at = cursor.at(items.map(x => x.id));
		return { items, at, item: items[at] as Item | undefined };
	};
	// the cursor to an entry: its own line (a row's, not its buttons')
	const goTo = (key: string | undefined) => {
		if (key === undefined) return cursor.set(undefined);
		const to = itemsNow().find(x => x.key === key && x.kind !== 'action') ?? itemsNow().find(x => x.key === key);
		if (to) cursor.set(to.id);
	};
	const openRow = (key: string, on = true) => setOpen(o => {
		const next = new Set(o);
		if (on) next.add(key);
		else next.delete(key);
		return next;
	});
	useEffect(() => {
		if (!focus) return;
		for (const k of typeof focus.open === 'string' ? [focus.open] : focus.open ?? []) openRow(k);
		goTo(focus.key);
	}, [focus]);

	// what's being changed, also as of the last key
	const [editing, setEditingState] = useState<Editing>();
	const edRef = useRef<Editing>(undefined);
	const { gate } = useKeys();
	const setEditing = (e: Editing | undefined) => {
		edRef.current = e;
		// the keys are the field's from now, not once it's drawn
		if (e) gate.captured = true;
		setEditingState(e);
	};
	useCapture(!!editing);
	const [reveal, setReveal] = useState<Set<string>>(new Set());
	// what's wrong with the last file typed for a textarea, by its line
	const [pathSaid, setPathSaid] = useState<Record<string, string | undefined>>({});
	// done: the keys go back once this one has been seen by all (a Tab
	// that ends typing doesn't also switch the page group)
	const done = (then?: () => void) => afterKey(() => {
		setEditing(undefined);
		gate.captured = false;
		then?.();
	});

	const ctxOf = (item: Item | undefined): ItemCtx => ({
		key: item?.key, kind: item?.kind, data: item && 'data' in item ? item.data : undefined, field: item?.kind === 'field' ? item.f : undefined,
		set: goTo, open: openRow,
	});
	const readOnly = (f: Field) => !!(f.readOnly || f.field.readOnly);
	const fixed = (f: Field) => readOnly(f) || !!f.busy;

	// Enter or Space on the cursor's line
	const activate = (item: Item) => {
		if (item.kind === 'row') {
			if (item.row.opens === false || item.row.open || !hasMore(item.row)) return;
			return openRow(item.key, !openRef.current.has(item.key));
		}
		if (item.kind === 'action') return item.action.disabled ? undefined : item.action.run();
		if (item.kind === 'node') return item.enter?.();
		const f = item.f, fd = f.field;
		if (fixed(f)) return;
		if (fd.type === 'flag') {
			f.set(f.value === '1' ? '0' : '1');
			f.leave?.();
		} else if (fd.type === 'select' || (fd.type === 'list' && fd.choices)) {
			const multi = fd.type === 'list';
			const index = multi ? 0 : Math.max(0, choicesOf(fd, false, f.unset !== false).findIndex(([c]) => c === f.value));
			setEditing({ kind: 'pick', id: item.id, filter: '', index, multi });
		} else if (fd.type === 'list') setEditing({ kind: 'list', id: item.id, index: 0 });
		else if (f.path) setEditing({ kind: 'text', id: item.id, text: '', pos: 0, before: f.value, path: true });
		else {
			const text = typeof f.value === 'string' ? f.value : '';
			setEditing({ kind: 'text', id: item.id, text, pos: text.length, before: f.value });
		}
	};

	// --- the cursor's line, not being changed
	const browse = (input: string, key: Key) => {
		if (chord(key)) return;
		if (status) return void onKey?.(input, key, ctxOf(undefined));
		const { item } = current();
		if (cursor.key(key)) return;
		if (onKey?.(input, key, ctxOf(item))) return;
		if (!item) return;
		if (key.return || input === ' ') return activate(item);
		if (item.kind !== 'field') return;
		const f = item.f;
		if (input === 'N' && f.field.generate && !fixed(f)) {
			const g = f.field.generate;
			if (f.generate) f.generate();
			else if ('value' in g) f.set(g.value());
			f.leave?.();
		} else if (input === '*' && f.field.secret) {
			setReveal(s => {
				const next = new Set(s);
				if (!next.delete(item.id)) next.add(item.id);
				return next;
			});
		}
	};

	// --- changing the cursor's field
	const edit = (editing: Editing, input: string, key: Key) => {
		const { item } = current();
		// the field went (a reload took its row): nothing left to change
		if (!item || item.kind !== 'field' || item.id !== editing.id) return done();
		const f = item.f, fd = f.field, v = f.value;
		if (editing.kind === 'text') {
			// a suggestion: Ctrl-N, Ctrl-P choose it, Enter takes it
			const sug = editing.entry === undefined ? suggested(fd, editing.text) : [];
			if (sug.length && key.ctrl && (input === 'n' || input === 'p')) {
				const k = editing.sug ?? -1;
				return setEditing({ ...editing, sug: input === 'n' ? Math.min(sug.length - 1, k + 1) : Math.max(0, k - 1) });
			}
			if (key.return && editing.sug !== undefined && sug[editing.sug]) {
				f.set(sug[editing.sug][0]);
				f.leave?.();
				return done();
			}
			const next = typeKey(editing, input, key);
			if (typeof next === 'object') {
				setEditing({ ...editing, ...next, sug: undefined });
				if (editing.entry === undefined && !editing.path) f.set(next.text);
				return;
			}
			if (next === 'cancel') {
				if (editing.path) return done();
				if (editing.entry !== undefined) return setEditing({ kind: 'list', id: editing.id, index: editing.entry });
				f.set(editing.before ?? '');
				return done();
			}
			if (editing.entry !== undefined) {
				// a list's entry: written once it's done (an emptied one goes)
				const list = uciList(v);
				// (a raw list's entry as typed, whitespace too: a file's lines;
				// emptied, it stays only if it was a blank line already, and
				// nothing typed on "+ add" adds nothing; another's trimmed,
				// gone once emptied)
				const entry = fd.raw ? editing.text : normalizeEntry(editing.text);
				const keep = !!entry || (!!fd.raw && list[editing.entry] === '');
				const out = keep ? [...list.slice(0, editing.entry), entry, ...list.slice(editing.entry + 1)] : list.filter((_, k) => k !== editing.entry);
				f.set(out);
				f.leave?.();
				setEditing({ kind: 'list', id: editing.id, index: Math.min(editing.entry + (keep ? 1 : 0), out.length) });
				return;
			}
			f.leave?.();
			const text = editing.text;
			if (editing.path && text.trim()) void f.path!(text).then(why => setPathSaid(x => ({ ...x, [editing.id]: why })));
			done(() => {
				if (next === 'done') f.submit?.(text);
				else cursor.move(next === 'next' ? 1 : -1);
			});
			return;
		}
		if (editing.kind === 'pick') {
			const all = choicesOf(fd, editing.multi, f.unset !== false);
			const shownChoices = matching(all, editing.filter);
			if (key.escape || (editing.multi && key.return)) {
				if (editing.multi) f.leave?.();
				return done();
			}
			if (key.upArrow) return setEditing({ ...editing, index: Math.max(0, editing.index - 1) });
			if (key.downArrow) return setEditing({ ...editing, index: Math.min(shownChoices.length - 1, editing.index + 1) });
			if (key.pageUp) return setEditing({ ...editing, index: Math.max(0, editing.index - 8) });
			if (key.pageDown) return setEditing({ ...editing, index: Math.min(shownChoices.length - 1, editing.index + 8) });
			const choice = shownChoices[editing.index];
			if (editing.multi && input === ' ' && choice) return f.set(toggleChoice(fd, uciList(v), choice[0]));
			if (key.return) {
				if (choice) {
					f.set(choice[0]);
					f.leave?.();
				}
				return done();
			}
			if (key.backspace || key.delete) return setEditing({ ...editing, filter: editing.filter.slice(0, -1), index: 0 });
			const typed = typedText(input, key);
			if (typed) return setEditing({ ...editing, filter: editing.filter + typed, index: 0 });
			return;
		}
		// a list's entries: Enter changes one (or adds, on the last line), d removes one
		const list = uciList(v);
		if (key.escape) {
			f.leave?.();
			return done();
		}
		if (key.upArrow) return setEditing({ ...editing, index: Math.max(0, editing.index - 1) });
		if (key.downArrow) return setEditing({ ...editing, index: Math.min(list.length, editing.index + 1) });
		if (key.return) {
			const text = list[editing.index] ?? '';
			return setEditing({ kind: 'text', id: editing.id, text, pos: text.length, before: v, entry: editing.index });
		}
		if ((input === 'd' || key.delete || key.backspace) && editing.index < list.length) {
			f.set(list.filter((_, k) => k !== editing.index));
			f.leave?.();
		}
	};
	// one handler: a key that opens a field isn't also the field's first
	usePageInput((input, key) => (edRef.current ? edit(edRef.current, input, key) : browse(input, key)), true, true);
	// a paste goes into the text being typed, as one line (not while a
	// question or the sign-in has the keys: the page may be hidden under it)
	usePaste(text => {
		const e = edRef.current;
		if (e?.kind !== 'text' || gate.modal) return;
		const { item } = current();
		if (item?.kind !== 'field' || item.id !== e.id) return;
		const line = pastedLine(text);
		const next = { text: e.text.slice(0, e.pos) + line + e.text.slice(e.pos), pos: e.pos + line.length };
		setEditing({ ...e, ...next, sug: undefined });
		if (e.entry === undefined && !e.path) item.f.set(next.text);
	}, { isActive: editing?.kind === 'text' });

	if (status) return <>{status}</>;

	// --- the lines, to show the part around the cursor that fits
	const list = entriesNow();
	const { items, at, item } = current();
	const lines: Line[] = [];
	const add = (key: string, node: ReactNode, id?: string) => lines.push({ key, node, item: id });
	// a choice's list, while it's picked from: below the lines, over the
	// last of them where there's no room (nothing above it moves)
	const popup: ReactNode[] = [];
	// the rows kept under the lines: the keys' line and what's after
	const below = 1 + blocks(after, width, 'a').reduce((n, x) => n + x.rows, 0);
	// a blank line (none at the top, nor after another)
	const gap = (key: string) => {
		if (lines.length && !lines.at(-1)!.key.startsWith('~gap:')) add(`~gap:${key}`, <Text> </Text>);
	};
	// the labels' column: the widest label's (in the columns it takes), within
	// limits; a label longer than that cut (its * kept), a column past it left
	const labelWidth = Math.min(32, Math.max(8, ...allFields(list).map(f => columnsOf(f.field.label + (f.field.required ? ' *' : '')))) + 2);
	const labelOf = (fd: ShownField) => fitColumns(fd.label, labelWidth - 1 - (fd.required ? 2 : 0)) + (fd.required ? ' *' : '');

	const fieldLines = (id: string, f: Field) => {
		const fd = f.field;
		const indent = f.indent ?? ' ';
		const on = id === item?.id;
		const e = on ? editing : undefined;
		const masked = !!fd.secret && !reveal.has(id);
		const value = shown(fd, f.value, !masked);
		const ro = readOnly(f);
		const listing = e?.kind === 'list' || (e?.kind === 'text' && e.entry !== undefined);
		// what a text being typed has of the line: past the label, and the secret's hint
		const room = width - 1 - indent.length - labelWidth - 1 - (on && fd.secret && revealHint(masked) ? `  ${revealHint(masked)}`.length : 0);
		add(id, (
			<Text wrap="truncate">
				<Text color={on ? 'cyan' : undefined}>{on ? G.next : ' '}{indent}</Text>
				<Text dimColor={ro}>{labelOf(fd)}{' '.repeat(Math.max(0, labelWidth - columnsOf(labelOf(fd))))} </Text>
				{e?.kind === 'text' && e.entry === undefined ? <Typing text={e.text} pos={e.pos} masked={masked || !shownLine(e.text)} width={room} />
					// a list's entries being changed: only under it, one a line
					: listing ? <Text> </Text>
					: <Text inverse={on && !e} dimColor={value.dim || ro}>{value.text || ' '}</Text>}
				{on && fd.secret && revealHint(masked) && <Text dimColor>  {revealHint(masked)}</Text>}
				{on && !e && fd.generate && !fixed(f) && asideShown('hint') && <Text dimColor>  ({keyHint('N', asAction(fd.generate.label))})</Text>}
			</Text>
		), id);
		const pad = ' '.repeat(indent.length + labelWidth + 2);
		const padRoom = width - pad.length;
		if (e?.kind === 'pick') {
			const choices = matching(choicesOf(fd, e.multi, f.unset !== false), e.filter);
			const on = uciList(f.value);
			// (the list's rows, its heading and count too, within what's left of the frame past the keys' line and two for the lines)
			const fit = Math.max(1, Math.min(Math.max(3, Math.min(8, height - 8)), height - below - 4));
			const start = Math.max(0, Math.min(e.index - Math.floor(fit / 2), choices.length - fit));
			popup.push(<Text dimColor wrap="truncate"> {tidyKeys(`${fd.label}: ${e.filter ? t('sewr.tui.items.filter', 'filter: {filter}', { filter: e.filter }) : aside('hint', t('sewr.tui.items.hint.type_to_filter', 'type to filter'))}${SEP}${(e.multi ? [keyHint('space', t('sewr.tui.keys.hint.on_off', 'on/off')), keyHint('enter', t('sewr.tui.keys.hint.done', 'done'))] : [keyHint('enter', t('sewr.tui.keys.hint.choose', 'choose')), keyHint('esc', t('sewr.tui.keys.hint.keep', 'keep'))]).join(SEP)}`)}</Text>);
			choices.slice(start, start + fit).forEach(([c, label], k) => popup.push(
				<Text wrap="truncate">{pad}<Text inverse={start + k === e.index}>{e.multi ? (on.includes(c) ? '[x] ' : '[ ] ') : ''}{label}</Text></Text>,
			));
			if (!choices.length) popup.push(<Text dimColor>{protect('state', t('sewr.tui.items.nothing_matches', '{pad}nothing matches', { pad }))}</Text>);
			else if (choices.length > fit) popup.push(<Text dimColor>{pad}{t('sewr.tui.items.position', '{from}{dash}{to} of {count}', { from: start + 1, dash: G.dash, to: Math.min(choices.length, start + fit), count: choices.length })}</Text>);
		}
		if (e?.kind === 'text' && e.entry === undefined) {
			const sug = suggested(fd, e.text);
			sug.forEach(([c, label], k) => add(`${id}/s${c}`, (
				<Text wrap="truncate">{pad}<Text inverse={k === e.sug} dimColor={k !== e.sug}>{c}{label !== c ? `${SEP}${label}` : ''}</Text></Text>
			)));
			if (sug.length) add(`${id}/skeys`, <Text dimColor>{pad}{tidyKeys(`${keyHint('ctrl-n/ctrl-p', t('sewr.tui.keys.hint.choose', 'choose'))}${SEP}${keyHint('enter', t('sewr.tui.keys.hint.take', 'take'))}`)}</Text>);
		}
		if (e?.kind === 'list' || (e?.kind === 'text' && e.entry !== undefined)) {
			const entries = uciList(f.value);
			const index = e.kind === 'list' ? e.index : e.entry!;
			[...entries, ''].forEach((entry, k) => add(`${id}/e${k}`, (
				<Text wrap="truncate">{pad}{e.kind === 'text' && k === index ? <Typing text={e.text} pos={e.pos} masked={!shownLine(e.text)} width={padRoom} />
					: <Text inverse={k === index} color={entry && validateItem(fd, entry) ? 'red' : undefined} dimColor={k === entries.length}>{k < entries.length ? plain(entry) || ' ' : t('sewr.tui.items.add_entry', '+ add')}</Text>}</Text>
			)));
			add(`${id}/keys`, <Text dimColor>{pad}{tidyKeys(`${e.kind === 'text' ? [keyHint('enter', t('sewr.tui.keys.hint.done', 'done')), keyHint('esc', t('sewr.tui.keys.hint.keep', 'keep'))].join(SEP) : [keyHint('enter', t('sewr.tui.keys.hint.change', 'change')), keyHint('d', t('sewr.tui.keys.hint.remove', 'remove')), keyHint('esc', t('sewr.tui.keys.hint.done', 'done'))].join(SEP)}`)}</Text>);
		}
		if (f.error ?? pathSaid[id]) add(`${id}/error`, <Text color="red" wrap="truncate">{pad}{f.error ?? pathSaid[id]}</Text>);
		else if (f.hint) add(`${id}/hint`, <Text color="yellow" wrap="truncate">{pad}{f.hint}</Text>);
		const toRead = on && f.path ? aside('explain', t('sewr.tui.items.explain.to_read_in_the_text', '{pad}{local_path} to read in: the text isn\'t typed here', { pad, local_path: LOCAL_PATH() })) : '';
		if (toRead) add(`${id}/path`, <Text dimColor wrap="truncate">{toRead}</Text>);
		if (on && fd.help) add(`${id}/help`, <Text dimColor wrap="truncate">{pad}{fd.help}</Text>);
	};

	// a line before a heading, and before a note after anything but a heading or a note
	// each table's columns fitted to its own rows and headings; a row or
	// heading in none, to its own cells
	const draw = (all: Entry[]) => {
		// a note left empty (an aside hidden: core's aside()) takes no line
		const entries = all.filter(e => !('note' in e) || e.note.text !== '');
		const sets = new Map<string, Cell[][]>();
		const of = (table: string | undefined, cells: Cell[]) => table !== undefined && sets.set(table, [...sets.get(table) ?? [], cells]);
		for (const e of entries) {
			if (isRow(e) && e.row.columns) of(e.row.table, cellsOf(e.row, false));
			else if ('columns' in e) of(e.table, e.columns);
		}
		const widths = new Map([...sets].map(([tv, cells]) => [tv, fitWidths(cells, width - ROW_MARK)]));
		drawEntries(entries, (tv, cells) => (tv !== undefined ? widths.get(tv) ?? [] : fitWidths([cells], width - ROW_MARK)));
	};
	const drawEntries = (entries: Entry[], widthsOf: (table: string | undefined, cells: Cell[]) => number[]) => entries.forEach((l, k) => {
		const prev = k ? entries[k - 1] : undefined;
		if ('heading' in l || ('note' in l && !(prev && ('heading' in prev || 'note' in prev)))) gap(l.key);
		if ('note' in l) return noteLines(l.note, width).forEach((tv, n) => add(`~${l.key}${n}`, tv));
		if ('heading' in l) return add(`~${l.key}`, <Text bold color="blue">{l.heading}</Text>);
		if ('columns' in l) return add(`~${l.key}`, <Box><Text>{' '.repeat(ROW_MARK)}</Text><Columns cells={withWidths(l.columns, widthsOf(l.table, l.columns)).map(c => ({ ...c, bold: true, dim: true }))} /></Box>);
		if ('action' in l) {
			const id = `a:${l.key}`;
			return add(id, <ActionLine action={l.action} on={id === item?.id} />, id);
		}
		if ('node' in l) {
			const id = l.select || l.enter ? `n:${l.key}` : undefined;
			return add(id ?? `~${l.key}`, l.node(!!id && id === item?.id, width), id);
		}
		if (isField(l)) return fieldLines(`f:${l.key}`, l.field);
		const r = l.row, id = `r:${l.key}`, on = id === item?.id;
		const opened = isOpen(r, l.key, open);
		add(id, (
			<Box>
				<Box width={ROW_MARK} flexShrink={0}><Text color={on ? 'cyan' : undefined}>{on ? G.next : ' '} {opened ? G.opened : hasMore(r) || r.opens === false ? G.closed : ' '} </Text></Box>
				{r.columns ? <Columns cells={withWidths(cellsOf(r, opened), widthsOf(r.table, cellsOf(r, false)))} on={on} /> : <Text wrap="truncate">{r.line?.(on, opened)}</Text>}
			</Box>
		), id);
		r.always?.forEach((x, n) => add(`${id}/w${n}`, <Box paddingLeft={ROW_MARK}>{x}</Box>));
		if (!opened) return;
		r.lines?.forEach((x, n) => add(`${id}/l${n}`, <Box paddingLeft={ROW_MARK}>{x}</Box>));
		r.actions?.forEach((a, n) => {
			const aid = `${id}!${n}`;
			add(aid, <ActionLine action={a} on={aid === item?.id} indent="   " />, aid);
		});
		if (r.fields) draw(r.fields);
		// an open row apart from what's after it (not before: opening it
		// doesn't move its line)
		gap(`${l.key}/end`);
	});
	draw(list);

	const ctx = ctxOf(item);
	const hint = (): string => {
		if (!item) return '';
		if (item.kind === 'row') return item.row.opens === false || item.row.open || !hasMore(item.row) ? '' : open.has(item.key) ? keyHint('enter', t('sewr.tui.keys.hint.close', 'close')) : keyHint('enter', t('sewr.tui.keys.hint.open', 'open'));
		if (item.kind === 'action') return item.action.disabled ? '' : keyHint('enter', unasked(asAction(item.action.label)));
		if (item.kind === 'node') return item.enter && asideShown('hint') ? 'enter' : '';
		return fixed(item.f) ? '' : item.f.path ? keyHint('enter', t('sewr.tui.keys.hint.a_local_file', 'a local file')) : keyHint('enter', t('sewr.tui.keys.hint.change', 'change'));
	};
	const keys = editing ? (editing.kind === 'text' ? [aside('hint', t('sewr.tui.items.hint.type', 'type')), keyHint('enter', t('sewr.tui.keys.hint.done', 'done')), keyHint('esc', t('sewr.tui.keys.hint.undo', 'undo')), keyHint('tab', t('sewr.tui.keys.hint.next', 'next'))].join(SEP) : '')
		: typeof pageKeys === 'function' ? pageKeys(ctx)
		: [moveHint(), hint(), pageKeys ?? ''].filter(Boolean).join(SEP);
	return (
		<CursorList lines={lines} cursor={item?.id} last={at === items.length - 1} width={width} height={height}
			before={blocks(before, width, 'b')} after={blocks([<Text dimColor wrap="truncate">{typeof keys === 'string' ? tidyKeys(keys) : keys}</Text>, ...after], width, 'a')} over={blocks(popup, width, 'o')} />
	);
}
