// A protocol's buttons on an Interfaces row in the terminal, and the
// panels they open (core's ActionPanels: rowActions, buttons that use a
// reply), as the web's action-panel.tsx has them: a panel's fields before
// the call (a textarea's text from a local file, a path the user types:
// only a regular file, at most 32 KiB, never a path a definition gives),
// a `show` reply saved to a local file readable by its owner only (never
// over a link, asked before replacing a file) or drawn as a QR code in
// block characters; a secret one's text is never drawn. Also a protocol's
// status under its row, as lines.

import {
	actionQuestion, type ActionPanels, ASKING, BINARY_MAX, type FormState, type InterfacesContext, panelFieldHelp, type PanelAction, type Panels, type PanelView, type Protocol, protect, qrBlocks, qrMatrix, rowButtons,
	type RowView, runLabel, SHOW_SECRET_NOTE, type StatusValue, type StatusView, TEXT_MAX, errorText,
} from '@sewr/core';
import { type GlyphMode, Text, useGlyphs } from './ink-text.tsx';
import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';
import type { RowAction, RowParts, VirtualField } from './form.tsx';
import { columnsOf, wrapText } from './cursor.tsx';
import { LOCAL_PATH, LOCAL_PATH_SAVED, panelFile, saveAsked } from './files.ts';
import { useStore } from './hooks.ts';
import { type Question, useTakeBack } from './keys.ts';
import { G, SEP } from './glyphs.ts';
import { aside, inSentence, sentences, t } from '@sewr/core';

// what the terminal keeps of a panel besides core's: the paths typed, the QR code drawn, what a save said
interface Local {
	paths: Record<string, string>; // a textarea's file, by field
	to?: string;                   // where a shown text is saved (undefined: ./NAME)
	qr?: boolean;
	said?: { text: string; error?: boolean };
}

// fn, only while the panel of that press is open: what it says isn't
// another panel's
export const whileOpen = <T,>(panels: Pick<Panels, 'view'>, key: string, press: number, fn: (x: T) => void) => (x: T) => {
	if (panels.view(key)?.press === press) fn(x);
};

// A panel's button: the files typed read into its textareas, the call
// (go), and once a fill took its text, the paths emptied. A panel closed
// or pressed again meanwhile gets nothing of it.
export async function runPanel(panels: Pick<Panels, 'type' | 'view'>, key: string, v: PanelView, paths: Record<string, string>, go: () => Promise<void>,
	patch: (p: Partial<Local>) => void, read = panelFile): Promise<void> {
	const open = () => panels.view(key)?.press === v.press;
	for (const f of v.action.fields) {
		const path = paths[f.name]?.trim();
		if (f.type !== 'textarea' || !path) continue;
		let text;
		try {
			text = await read(path, f.binary);
		} catch (e) {
			if (open()) patch({ said: { text: errorText(e), error: true } });
			return;
		}
		if (!open()) return;
		panels.type(key, f.name, text);
	}
	await go();
	if (open() && v.action.reply === 'fill' && !panels.view(key)?.said.some(s => s.error)) patch({ paths: {} });
}

const textField = (option: string, label: string, value: string, set: (v: string) => void, help?: string, placeholder?: string): VirtualField => ({
	field: { option, label, type: 'text', ...(help ? { help } : {}), ...(placeholder ? { placeholder } : {}) }, value, set: v => set(typeof v === 'string' ? v : ''), readOnly: false,
});

// a panel's lines are a row's lines, indented; a line a CursorList counts as one
const PANEL_INDENT = 8;

// A QR code's lines: core's half blocks, two module rows a line (qrBlocks);
// in ASCII mode a module row a line and two columns a module (a square
// module, as a scanner wants it), # where it's dark, which QrLine draws as
// spaces in inverse
export function qrRows(m: boolean[][], ascii: boolean, quiet = 2): string[] {
	if (!ascii) return qrBlocks(m, quiet);
	const size = m.length + quiet * 2;
	const dark = (x: number, y: number) => x >= quiet && y >= quiet && x < size - quiet && y < size - quiet && m[y - quiet][x - quiet];
	return Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => (dark(x, y) ? '##' : '  ')).join(''));
}

// a line of a QR code, dark on light whatever the terminal's colours, as a scanner wants it
export function QrLine({ line }: { line: string }) {
	const { ascii } = useGlyphs();
	return (
		<Text color="black" backgroundColor="white" wrap="truncate">
			{ascii ? (line.match(/#+| +/g) ?? []).map((r, k) => (r[0] === '#' ? <Text key={k} inverse>{' '.repeat(r.length)}</Text> : r)) : line}
		</Text>
	);
}

// in ASCII mode on a terminal that draws no styles, there's no QR code to draw
export const QR_UNSTYLED = () => sentences(
	protect('error', t('sewr.tui.action-panel.qr_no_inverse_video', 'The terminal shows no inverse video, which the QR code is drawn with in ASCII.')),
	aside('advice', t('sewr.tui.action-panel.advice.save_or_unicode', 'Save the text instead, or start sewr with --unicode.')));

// a QR code's lines for the terminal, or why there are none (columns, rows: its room)
export const qrFit = (m: boolean[][], g: GlyphMode, columns: number, rows: number) =>
	(g.ascii && !g.styled ? { tooSmall: QR_UNSTYLED() } : qrLines(qrRows(m, g.ascii), columns, rows));

// a QR code's rows, or why they don't fit (columns, rows: the terminal's room)
export function qrLines(blocks: string[], columns: number, rows: number): { lines: string[] } | { tooSmall: string } {
	const w = Math.max(0, ...blocks.map(columnsOf));
	return w > columns || blocks.length > rows ? { tooSmall: sentences(
		protect('error', t('sewr.tui.action-panel.qr_too_small', 'The terminal is too small for the QR code: it needs {width}{times}{height}, there\'s {columns}{times}{rows}.', { width: w, times: G.times, height: blocks.length, columns, rows })),
		aside('advice', t('sewr.tui.action-panel.advice.save_or_enlarge', 'Save the text instead, or make the terminal larger.'))) } : { lines: blocks };
}

// What a row's buttons add to it (i: its section; offered: the protocols
// the choice offers; ask: the shell's question; room: the page's columns and rows).
export function useRowButtons(form: FormState<InterfacesContext>, protocols: Protocol[], panels: ActionPanels, writable: boolean, offered: string[], ask: (q: Question) => () => void,
	room: { width: number; height: number }) {
	const parts = useButtonParts(panels, ask, room, key => form.state.sections.some(s => s.rows.some(x => !x.removed && key.startsWith(`${x.key}/`))));
	return (i: number, r: RowView): RowParts | undefined => {
		const index = form.state.sections[i]?.rows.findIndex(x => x.key === r.key) ?? -1;
		const buttons = index < 0 ? [] : rowButtons(form, protocols, i, index, writable, offered);
		return buttons.length ? parts(buttons, b => panels.press(form, protocols, i, b)) : undefined;
	};
}

// What buttons add where they are, wherever that is (a row's, a page's):
// each a line, Enter pressing it, asked first where the definition says,
// or its panel once pressed; press: what a press does.
// there: whether a button's row is still there, else a question on it is taken back.
export function useButtonParts(panels: Panels, ask: (q: Question) => () => void, room: { width: number; height: number }, there: (key: string) => boolean = () => true) {
	const glyphs = useGlyphs();
	// asked first: taken back if its row goes
	const asking = useTakeBack(ask, there);
	const inner = Math.max(1, room.width - PANEL_INDENT);
	const wrapped = (text: string, color?: string, dim?: boolean) => wrapText(text, inner).map(tv => <Text color={color} dimColor={dim} wrap="truncate">{tv || ' '}</Text>);
	const open = useStore(panels).panels;
	const [local, setLocal] = useState<Record<string, Local>>({});
	// a panel gone (closed, its row gone) takes what's kept of it: a QR code asked for isn't drawn by the next one
	useEffect(() => setLocal(x => (Object.keys(x).every(k => open[k]) ? x : Object.fromEntries(Object.entries(x).filter(([k]) => open[k])))), [open]);
	const patch = (key: string, p: Partial<Local>) => setLocal(x => ({ ...x, [key]: { ...(x[key] ?? { paths: {} }), ...p } }));
	const drop = (key: string) => setLocal(({ [key]: _, ...rest }) => rest);

	return <B extends { key: string; action: PanelAction; disabled?: string; said?: boolean }>(buttons: B[], press: (b: B) => void): RowParts => {
		const lines: ReactNode[] = [], actions: RowAction[] = [], fields: VirtualField[] = [];
		for (const b of buttons) {
			const v = panels.view(b.key);
			if (!v) {
				const q = !b.action.fields.length ? actionQuestion(b.action) : undefined;
				actions.push({ label: b.action.label, disabled: !!b.disabled, run: () => (q ? asking(b.key, q, () => press(b)) : press(b)) });
				if (b.disabled && !b.said) lines.push(<Text dimColor wrap="truncate">{runLabel(b.action)}: {b.disabled}</Text>);
				for (const s of panels.said(b.key)) lines.push(...wrapped(s.text, s.error ? 'red' : undefined, !s.error));
				continue;
			}
			const l: Local = local[b.key] ?? { paths: {} };
			panel(b.key, v, l, lines, actions, fields);
		}
		return { lines, actions, fields };
	};

	function panel(key: string, v: PanelView, l: Local, lines: ReactNode[], actions: RowAction[], fields: VirtualField[]) {
		if (v.action.secret) lines.push(...wrapped(SHOW_SECRET_NOTE(), 'yellow'));
		for (const { field: f, value, error } of v.fields) {
			const option = `${key}:${f.name}`;
			if (f.type === 'textarea') {
				// a local file's text (a definition never gives the path)
				fields.push(textField(option, t('sewr.tui.action-panel.from_file', '{label}: from file', { label: f.label }), l.paths[f.name] ?? '', x => patch(key, { paths: { ...l.paths, [f.name]: x } }),
					t('sewr.tui.action-panel.a_file_of_at_most', '{help, select, yes {{local_path}, a file of at most {kib} KiB. {help_text}} other {{local_path}, a file of at most {kib} KiB}}', { local_path: LOCAL_PATH(), kib: (f.binary ? BINARY_MAX : TEXT_MAX) / 1024, help: f.help ? 'yes' : 'no', help_text: f.help ?? '' })));
				if (value) lines.push(<Text dimColor wrap="truncate">{protect('state', t('sewr.tui.action-panel.characters_read', '{label}: {count} characters read', { label: f.label, count: value.length }))}</Text>);
			} else fields.push(textField(option, f.label, value, x => panels.type(key, f.name, x), panelFieldHelp(f), f.placeholder));
			if (error) lines.push(<Text color="red" wrap="truncate">{f.label}: {error}</Text>);
		}
		const run = async () => {
			patch(key, { said: undefined });
			await runPanel(panels, key, v, l.paths, () => panels.run(key), p => patch(key, p));
		};
		const q = v.action.fields.length ? actionQuestion(v.action) : undefined;
		if (v.action.fields.length || !v.busy) actions.push({ label: v.busy ? ASKING() : runLabel(v.action), disabled: v.busy, run: () => (q ? asking(key, q, () => void run()) : void run()) });
		for (const s of v.said) lines.push(...wrapped(s.text, s.error ? 'red' : undefined, !s.error));
		if (l.said) lines.push(<Text color={l.said.error ? 'red' : undefined} dimColor={!l.said.error} wrap="truncate">{l.said.text}</Text>);
		const show = v.show;
		if (show) {
			// a secret's text is never drawn
			if (!v.action.secret) for (const tv of show.text.split('\n')) lines.push(<Text wrap="truncate">{tv || ' '}</Text>);
			if (l.qr) {
				const m = qrMatrix(show.text);
				const qr = 'matrix' in m ? qrFit(m.matrix, glyphs, inner, Math.max(1, room.height - 2)) : { tooSmall: m.say };
				if ('lines' in qr) for (const q of qr.lines) lines.push(<QrLine line={q} />);
				else lines.push(...wrapped(qr.tooSmall, 'red'));
			}
			const path = l.to ?? `./${show.name}`;
			fields.push(textField(`${key}:save`, t('sewr.tui.common.save_to', 'Save to'), path, x => patch(key, { to: x }), LOCAL_PATH_SAVED()));
			const say = whileOpen<Partial<Local>>(panels, key, v.press, p => patch(key, p));
			actions.push({ label: t('sewr.tui.common.save_name', 'Save {name}', { name: show.name }), run: () => void saveAsked(path, new TextEncoder().encode(show.text), ask, s => say({ said: s }), () => panels.view(key)?.press === v.press) });
			actions.push({ label: l.qr ? t('sewr.tui.action-panel.hide_the_qr_code', 'Hide the QR code') : t('sewr.tui.action-panel.show_the_qr_code', 'Show the QR code'), run: () => patch(key, { qr: !l.qr }) });
		}
		actions.push({ label: t('sewr.tui.action-panel.close', 'Close {action}', { action: inSentence(runLabel(v.action)) }), run: () => {
			panels.close(key);
			drop(key);
		} });
	}
}

// a value, a state's with its mark
const value = (v: StatusValue) => (v.state === undefined ? v.text : `${v.state ? G.on : G.off} ${v.text}`);

// a protocol's state under an interface's row, as lines: values on one,
// a table's rows a line each (its columns label: value)
export function statusLines(view: StatusView): ReactNode[] {
	const out: ReactNode[] = [];
	if (view.note) out.push(<Text dimColor wrap="truncate">{view.note}</Text>);
	for (const b of view.blocks) {
		if (b.type === 'values') {
			out.push(<Text dimColor wrap="truncate">{b.title ? `${b.title}: ` : ''}{b.items.map(x => `${x.label}: ${value(x.value)}`).join(SEP)}</Text>);
			continue;
		}
		if (b.title) out.push(<Text bold wrap="truncate">{b.title}</Text>);
		if (!b.rows.length) out.push(<Text dimColor wrap="truncate">{b.empty ?? protect('state', t('sewr.core.common.none_listed', 'None.'))}</Text>);
		for (const r of b.rows) out.push(
			<Text wrap="truncate">
				{r[0]?.state !== undefined ? <Text color={r[0].state ? 'green' : undefined} dimColor={!r[0].state}>{value(r[0])}</Text> : <Text bold>{r[0]?.text}</Text>}
				<Text dimColor>{r.slice(1).map((x, c) => `${SEP}${b.columns[c + 1]}: ${value(x)}`).join('')}</Text>
			</Text>,
		);
	}
	return out;
}
