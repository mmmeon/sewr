// A page another package added (core's plugin-page.ts), in the terminal:
// its blocks in order as lines, each shown only if the session may make
// the calls behind it (core's PluginPageData: the sources loaded in one
// request, again when an input changes, on their own polls while the page
// is shown, and after a button's call). An input is a choice, or a text
// typed as the table's filter is (its sources asked once it settles); values a
// label and its value a line; a table a row a line under its headings
// (Enter opens a row: every column, its second line too), with its filter
// a field, its least a choice, its totals per group a flag and S and D its
// sort; a chart in braille; buttons one at a time, asked first where the definition says;
// a form is the settings form's (s saves it, the bar applies); tabs a
// choice, what's in the tab chosen under it; a job's log its last lines; a
// download fetched, then saved to a typed path; a QR code in block
// characters; a file block's text as lines, replaced from a local file (the
// terminal has no editor of several lines), with its own Save; an upload
// block a typed local path, sent and checked, its progress a line. r loads
// everything again. Everything in a definition is text, as on the web.

import {
	ACTION_BUSY, actionQuestion, actionsView, type Block, type CallRow, cellText, choicesKey, downloadKey, downloadView, fileView, type FormDef, type Item, jobLogView, listRowsOf, LOADING,
	NOTHING_TO_SHOW, PACKAGE_WORDS, pluginChart, pluginFormDef, PluginPageData, type PluginPage, pluginBars, pluginFlow, pluginTile, qrOf, readOnlyKey, type Row, ROW_CALLS, ROW_CALLS_PAST, rowButtonsView, rowNotes, listRowNotes,
	type BlockSource, type RowsBlock, type RowValue, rowSeverity, rowValuesView, type RowView, type Said, savedRows, showMoreText, sourceErrorText, staleText, TABLE_FILTER, TABLE_MORE, TEXT_MAX, cycleSort,
	allBlocks, itemAgo, rowBound, rowKeys, UPLOAD_BLOCK_WORDS, uploadView, NO_SLOTS, slotColumnsOn, slottedTable, slotRowKeys, errorText,
} from '@sewr/core';
import { drawn, type GlyphMode, Text, useGlyphs } from './ink-text.tsx';
import { usePageTabs } from './tabs.tsx';
import { type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { qrFit, QrLine, useButtonParts } from './action-panel.tsx';
import { type Extras, partsEntries, useExtras } from './extras.tsx';
import { chartLines, labelColumn, valueLine, valuesOnOne } from './block-lines.tsx';
import { tileLines } from './tiles.tsx';
import { flowLines } from './flow.tsx';
import { barsLines } from './bars.tsx';
import { columnsOf, wrapText } from './cursor.tsx';
import { markedCell, stateColor } from './table.tsx';
import { FROM_LOCAL_FILE, fromLocalFileHelp, LOCAL_PATH_SAVED, LOCAL_PATH_SENTENCES, localPath, panelFile, saveAsked, uploadFile } from './files.ts';
import { type RowAction, SettingsFormView, useFormReload } from './form.tsx';
import { Live, useController, useSettingsForm, useStore } from './hooks.ts';
import { type Cell, type Entry, type ItemCtx, ItemsView, ROW_MARK } from './items.tsx';
import { askAbout, keyHint, useKeys, usePageInput, useTakeBack } from './keys.ts';
import type { ViewProps } from './parts.tsx';
import { G, SEP } from './glyphs.ts';
import { sentences, t } from '@sewr/core';
import { Loading } from './held.tsx';

// a chart's plot rows
const CHART_ROWS = 6;
// a table's column at most
const COLUMN_MAX = 30;
// a log's last lines, a file's first, at first
const LOG_LINES = 12;
const FILE_LINES = 24;

export interface PluginProps extends ViewProps {
	page: PluginPage;
	answers: Map<string, boolean> | undefined; // rpcd's for the page's calls (the shell asked them with the list)
}

export function PluginPageView(props: PluginProps) {
	const { ubus, onExpired, page, answers, width, height, host } = props;
	// polls while the shell lets pages load (the router answers, signed
	// in); once it does again, what a gone session or a request without an
	// answer left loads too (core's PluginPageData)
	const live = useContext(Live);
	const d = useController(() => new PluginPageData(ubus, page, answers, undefined, { reachable: live, host, visible: props.ext.list?.visible }), [ubus, page, answers, live],
		{ expired: () => onExpired(), open: p => props.open(p) });
	const s = useStore(d);
	// packages' columns on the table of sewr's own that carries a list's slot
	// (connections.column), as on the code page it replaces: loaded only when
	// the router lists some, matched to the rows by the list's keys when drawn
	// (no rows given: a column has no panel to close with its row)
	const slotted = slottedTable(d);
	const extras = useExtras(props, slotted?.slots ?? NO_SLOTS, undefined);
	// the page's first tabs as a built-in page's (the shell's line, t and T,
	// ?tab=, a search result's form's tab); any other its choice line
	const first = page.blocks.find(b => b.type === 'tabs');
	const ft = first && d.tabsOf(first);
	const tabIds = ft?.tabs.map(tv => ({
		id: tv.id, label: tv.label, index: tv.index,
		configs: page.form && tv.blocks.some(x => x.type === 'form') ? [page.form.config] : undefined,
	})) ?? [];
	const { tab, line, keys: tabKeys } = usePageTabs(props, tabIds);
	useEffect(() => {
		const i = tabIds.find(tv => tv.id === tab)?.index;
		if (first && i !== undefined && i !== ft!.chosen) d.chooseTab(first, i);
	}, [tab, first]);
	const pageKeys = tabKeys ? `${keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh'))}${SEP}${tabKeys}` : keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh'));
	const { ask } = useKeys();
	const panelled = useButtonParts(d.panels, ask, { width, height });
	const glyphs = useGlyphs();
	// a table's rows shown, by block (more: Show more)
	const [limits, setLimits] = useState<Record<string, number>>({});
	// typed for a download or a file block, and what its save said, by its block's key
	const [typed, setTyped] = useState<Record<string, { to?: string; said?: Said }>>({});
	const type = (k: string, p: { to?: string; said?: Said }) => setTyped(x => ({ ...x, [k]: { ...x[k], ...p } }));
	usePageInput(input => {
		if (input === 'r') {
			void d.load();
			extras.reload();
		}
	});
	// a row's question, taken back once its row isn't drawn (gone, filtered
	// out), as the web's goes with its row
	const rows = new Set<string>();
	// the values blocks that needed several lines, by key, until the width changes (one line again would move the page as values change)
	const many = useRef<{ width: number; keys: Set<string> }>({ width, keys: new Set() });
	if (many.current.width !== width) many.current = { width, keys: new Set() };
	const askRow = useTakeBack(ask, key => !s.loaded || rows.has(key));
	// (the list from the start: its keys are taken from the first one)
	if (!s.loaded) return <ItemsView entries={[]} width={width} height={height} status={<Loading />} />;

	const blocks = d.shown();
	// the tables shown that sort (S: the cursor's, else the first on the page; one may be made twice)
	const sortable: TableBlock[] = [];
	const lines = (b: Block, i: number | string) => blockLines(b, String(i), { d, width, height, glyphs, ask, panelled, limit: k => limits[k], more: (k, n) => setLimits(l => ({ ...l, [k]: n })), typed, type, sortable, rows, many: many.current.keys, askRow, slot: slotted && { table: slotted.table, extras } });
	const intro: Entry[] = [
		...(line ? [{ key: 'tabs', node: () => line }] : []),
		...(page.intro ? [{ key: 'intro', note: { text: page.intro, dim: true } }] : []),
	];
	const hasForm = (b: Block) => b.type === 'form' || (b.type === 'tabs' && d.tabsOf(b).tabs.some(tv => tv.blocks.some(x => x.type === 'form')));
	const at = blocks.findIndex(hasForm);
	const onKey = (input: string, ctx: ItemCtx) => sortKey(d, input, ctx, sortable);
	if (at < 0) {
		const entries = [...intro, ...blocks.flatMap(lines)];
		return <ItemsView entries={entries} width={width} height={height} keys={withSort(pageKeys, sortable)} onKey={(input, _, ctx) => onKey(input, ctx)} />;
	}
	const before = [...intro, ...blocks.slice(0, at).flatMap(lines)];
	const after = blocks.slice(at + 1).flatMap((b, k) => lines(b, at + 1 + k));
	const tabs = blocks[at];
	let head = before, tail = after, hidden = false;
	if (tabs.type === 'tabs') {
		// the form in a tab: kept (its edits) while another is chosen, no lines of it
		const v = d.tabsOf(tabs), all = lines(tabs, at);
		const f = v.blocks.findIndex(x => x.type === 'form');
		if (f < 0) {
			head = [...before, ...all];
			hidden = true;
		} else {
			const selector = all.slice(0, tabs === first ? 0 : 1);
			head = [...before, ...selector, ...v.blocks.slice(0, f).flatMap((x, n) => lines(x, `${at}.${v.chosen}.${n}`))];
			tail = [...v.blocks.slice(f + 1).flatMap((x, n) => lines(x, `${at}.${v.chosen}.${f + 1 + n}`)), ...after];
		}
	}
	return <PluginForm key={readOnlyKey(page, s.data)} d={d} props={props} ask={ask} head={head} tail={tail} hidden={hidden} keys={withSort(pageKeys, sortable)} onKey={onKey} />;
}

type TableBlock = Extract<Block, { type: 'table' }>;
// a table's lines' data: which table the cursor is in
interface TableAt {
	table: TableBlock;
}
const tableAt = (data: unknown) => (typeof data === 'object' && data !== null && 'table' in data ? (data as TableAt).table : undefined);

// S: the table the cursor is in (else the first that sorts) sorted by its
// next column, as listed after the last (as the Processes code page's s
// did; not s, which a page's form has for its Save, and the bar has o); D:
// the other way
function sortKey(d: PluginPageData, input: string, at: ItemCtx, sortable: TableBlock[]): boolean {
	if (input !== 'S' && input !== 'D') return false;
	const here = tableAt(at.data);
	// (the first by its place on the page, among those shown: the lines are made in another order)
	const b = here?.sort ? here : allBlocks(d.page.blocks).find((x): x is TableBlock => x.type === 'table' && sortable.includes(x));
	if (!b) return false;
	const c = d.tableChoice(b);
	if (input === 'S') d.chooseTable(b, { sort: cycleSort(b, c) });
	else if (c.sort) d.chooseTable(b, { sort: { ...c.sort, descending: !c.sort.descending } });
	return true;
}
const withSort = (keys: string, sortable: TableBlock[]) => (sortable.length ? [keyHint('S', t('sewr.tui.keys.hint.sort', 'sort')), keyHint('D', t('sewr.tui.keys.hint.direction', 'direction')), keys].join(SEP) : keys);

// A row's buttons (a table's or a list's) as a row's actions, each asked
// first where the definition says; and lines: why a value failed or can't
// be sent, that one is under way, what the last one said of the row. columns: a table's,
// naming the row where a confirm says a field.
type RowAsk = (q: Parameters<typeof askAbout>[1], yes: () => void) => void;
function perRow(d: PluginPageData, ask: RowAsk, ids: string[] | undefined, row: CallRow, values?: RowValue[], columns?: Item[]): { actions: RowAction[]; lines: string[] } {
	const v = rowButtonsView(d, ids, row, columns);
	const actions = v.buttons.map((x): RowAction => {
		const run = () => void d.runRow(x.id, row, values, columns);
		return { label: x.label, disabled: x.disabled, run: () => (x.question ? ask(x.question, run) : run()) };
	});
	const failed = rowValuesView(d, values, row).flatMap(x => (x.failed ? [`${x.label}: ${sourceErrorText(x.failed)}`] : []));
	return { actions, lines: [...failed, ...v.unavailable, ...(v.busy ? [ACTION_BUSY()] : []), ...(v.said ? [v.said.text] : [])] };
}

// the page's form between its other blocks' lines: the definition made
// once (its choices follow the sources as they load), made again when
// which sections are read-only changes (readOnlyKey)
function PluginForm({ d, props, head, tail, ask, hidden, keys: pageKeys, onKey }: {
	d: PluginPageData; props: PluginProps; head: Entry[]; tail: Entry[]; ask: ReturnType<typeof useKeys>['ask']; hidden: boolean; keys: string; onKey: (input: string, at: ItemCtx) => boolean;
}) {
	const rows = useRef(d.state.data);
	rows.current = d.state.data;
	const [def] = useState<FormDef>(() => pluginFormDef(d.page.form!, id => rows.current[id]?.rows, id => !rows.current[id]?.rows?.length, d.formCalls()));
	const settings = useSettingsForm(def, props);
	useFormReload(settings);
	// a choices source loaded again: its choices checked again
	const keys = choicesKey(d.page, d.state.data);
	useEffect(() => settings.form.recheck(), [keys]);
	useEffect(() => d.takeForm(settings.form), [settings.form]);
	// the lists' saved rows: their values asked, again once the form has loaded them again
	const saved = d.page.form!.sections.map((_, i) => savedRows(d, settings.form, i));
	useEffect(() => {
		saved.forEach((x, i) => void d.formRows(i, x.rows, true));
	}, [saved.map(x => x.key).join('\n')]);
	// a list's saved row: its values after its summary, its buttons when it's open
	const row = (i: number, r: RowView) => {
		const s = listRowsOf(d, i);
		const values = s && r.name !== undefined && !r.removed ? settings.form.loadedValues(i, r.name) : undefined;
		if (!s || !values) return undefined;
		const callRow: CallRow = { values, name: r.name };
		const shown = rowValuesView(d, s.rowValues, callRow);
		const p = perRow(d, (q, yes) => askAbout(ask, q, yes), s.rowActions, callRow, s.rowValues);
		return {
			...(shown.length ? { after: shown.map(v => `${v.label} ${v.main}${v.sub ? ` (${v.sub})` : ''}`).join(SEP) } : {}),
			actions: p.actions, lines: p.lines.map(l => <Text dimColor wrap="truncate">{l}</Text>),
		};
	};
	// what failed of the lists' values per row (each – in its row), under the form
	const failed = d.page.form!.sections.flatMap((_, i) => d.rowValuesFailed(i)).map((text, n): Entry => ({ key: `form-failed${n}`, note: { text, color: 'red' } }));
	// what their row buttons say of missing what they need, once
	const off = listRowNotes(d).map((text, n): Entry => ({ key: `form-off${n}`, note: { text, dim: true } }));
	return <SettingsFormView target={props.query} settings={settings} writable={props.writable} width={props.width} height={props.height} page={{ head, tail: [...failed, ...off, ...tail], keys: pageKeys, row, hidden, onKey }} />;
}

interface BlockEnv {
	d: PluginPageData;
	width: number;
	height: number;
	glyphs: GlyphMode; // how the terminal is drawn (a QR code's lines)
	ask: ReturnType<typeof useKeys>['ask'];
	panelled: ReturnType<typeof useButtonParts>;
	limit: (at: string) => number | undefined; // a table's or a log's lines shown, by the block's place (its own limit at first)
	more: (at: string, n: number) => void;     // show this many
	typed: Record<string, { to?: string; said?: Said }>;
	type: (k: string, p: { to?: string; said?: Said }) => void;
	sortable: TableBlock[]; // the tables shown that sort, as their lines are made
	many: Set<string>;      // the values blocks drawn on several lines (and kept so), by their keys
	rows: Set<string>;      // the tables' rows drawn, by their keys, as their lines are made
	askRow: (key: string, q: Parameters<typeof askAbout>[1], yes: () => void) => void; // a row's question (taken back once the row is gone)
	slot?: { table: TableBlock; extras: Extras }; // the table that carries a list's slot, and what packages add to it
}

const saidLines = (k: string, said: Said[] = []): Entry[] => said.map((s, n): Entry => ({ key: `${k}-s${n}`, note: { text: s.text, color: s.error ? 'red' : undefined, dim: !s.error } }));
const typedField = (key: string, label: string, value: string, set: (v: string) => void, help: string): Entry => ({
	key, field: { field: { option: key, label, type: 'text', help }, value, set: v => set(String(v)) },
});

// An opened row's column: its label, its value with its second line,
// wrapped to width in lines of their own (each a row of the page's), the
// label and the second line dim; nothing cut.
function detailLines(label: string, main: string, sub: string | undefined, width: number): ReactNode[] {
	const head = drawn(`${label}: `), value = drawn(main), full = `${head}${value}${sub ? drawn(`${SEP}${sub}`) : ''}`;
	const lines = wrapText(full, Math.max(1, width));
	// (each line's part in its place in the whole: dim before the value and after it)
	if (lines.join('') !== full) return lines.map(tv => <Text wrap="truncate">{tv || ' '}</Text>);
	const end = head.length + value.length;
	let at = 0;
	return lines.map((tv, k) => {
		const from = at + (k && tv.startsWith(' ') ? 1 : 0), to = at + tv.length;
		at = to;
		const part = (a: number, b: number, dim: boolean) => (b > a ? <Text dimColor={dim}>{full.slice(a, b)}</Text> : null);
		return <Text wrap="truncate">{part(from, Math.min(to, head.length), true)}{part(Math.max(from, head.length), Math.min(to, end), false)}{part(Math.max(from, end), to, true)}{from >= to ? ' ' : null}</Text>;
	});
}

// a value with its second line, on one
const cellLine = (item: Item, row: Row) => {
	const { main, sub } = cellText(item, row);
	return { main: main ?? G.dash, sub };
};

// a block's lines (i: its place, for the keys)
function blockLines(b: Block, i: string, env: BlockEnv): Entry[] {
	const { d, width } = env;
	const k = `b${i}`;
	const head: Entry[] = 'title' in b && b.title ? [{ key: `${k}-title`, heading: b.title }] : [];
	// a block that shows a source's rows: what's wrong with it (said by the
	// page's first block drawing it: blockSource), or its rows once there;
	// one the router hasn't got said by the first, the others not drawn
	const sourceLines = (st: BlockSource, fn: (rows: Row[]) => Entry[]): Entry[] => [
		...(st.error ? [{ key: `${k}-error`, note: { text: sourceErrorText(st.error), color: 'red' } }] : []),
		...(st.waiting ? [{ key: `${k}-waiting`, note: { text: st.waiting, dim: true } }]
			: st.note ? [{ key: `${k}-note`, note: { text: st.note, dim: true } }]
			: st.rows ? fn(st.rows) : st.error ? [] : [{ key: `${k}-loading`, note: { text: LOADING(), dim: true } }]),
	];
	const withRows = (block: RowsBlock, fn: (rows: Row[]) => Entry[]): Entry[] => {
		const st = d.blockSource(block);
		return st ? [...head, ...sourceLines(st, fn)] : [];
	};
	switch (b.type) {
		case 'text':
			// (its words hidden, as an explanation may be: nothing)
			return b.text ? [...head, { key: `${k}-text`, note: { text: b.text } }] : [];
		case 'input': {
			const input = d.page.inputs.get(b.input)!;
			// typed: its sources asked once the text settles, what's wrong with it under it
			if (input.text) {
				return [{
					key: `${k}-input`, field: {
						field: { option: b.input, label: input.label, type: 'text', placeholder: input.text.placeholder },
						value: d.chosen(b.input), error: d.inputError(b.input), set: v => d.setInput(b.input, String(v)),
					},
				}];
			}
			return [{
				key: `${k}-input`, field: {
					field: { option: b.input, label: input.label, type: 'select', choices: d.choices(b.input) },
					value: d.chosen(b.input), unset: false, set: v => d.setInput(b.input, String(v)),
				},
			}];
		}
		case 'values':
			return withRows(b, rows => {
				const row = d.valuesRow(b, rows);
				if (!row) return [{ key: `${k}-empty`, note: { text: b.empty ?? NOTHING_TO_SHOW(), dim: true } }];
				// (on one line where they fit: a page's counts leave its rows the room)
				const one = env.many.has(k) ? undefined : valuesOnOne(b.items, row, width - 1);
				if (!one) env.many.add(k);
				if (one) return [{ key: `${k}-v`, node: () => one }];
				const w = labelColumn(b.items);
				return b.items.map((item, n): Entry => ({ key: `${k}-v${n}`, node: () => valueLine(item, row, w) }));
			});
		case 'table': {
			const out = withRows(b, rows => {
				const v = d.tableOf(b, rows), all = v.rows;
				if (!v.all) return [{ key: `${k}-empty`, note: { text: b.empty ?? NOTHING_TO_SHOW(), dim: true } }];
				// (the cursor in the table: S sorts it)
				const data: TableAt = { table: b };
				if (b.sort) env.sortable.push(b);
				const chosen: Entry[] = [
					...(b.filter ? [{
						key: `${k}-filter`, data, field: {
							field: { option: `${k}-filter`, label: TABLE_FILTER(), type: 'text', placeholder: b.filter.placeholder },
							value: v.choice.text, set: x => d.chooseTable(b, { text: String(x) }),
						},
					} satisfies Entry] : []),
					...(v.least ? [{
						key: `${k}-least`, data, field: {
							field: { option: `${k}-least`, label: v.least.label, type: 'select', choices: v.least.choices },
							value: v.choice.least, unset: false, set: x => d.chooseTable(b, { least: String(x) }),
						},
					} satisfies Entry] : []),
					...(v.group ? [{
						key: `${k}-group`, data, field: {
							field: { option: `${k}-group`, label: v.group.label, type: 'flag' },
							value: v.group.on ? '1' : '0', set: x => d.chooseTable(b, { grouped: x === '1' }),
						},
					} satisfies Entry] : []),
					...(v.summary ? [{ key: `${k}-summary`, note: { text: v.summary, dim: true } }] : []),
				];
				if (v.none) return [...chosen, { key: `${k}-none`, note: { text: v.none, dim: true } }];
				const limit = env.limit(i) ?? b.limit;
				const shown = all.slice(0, limit);
				// the values asked per row are columns after the table's own
				const mark = (n: number) => (v.sorted(n) === 'ascending' ? ` ${G.up}` : v.sorted(n) === 'descending' ? ` ${G.down}` : '');
				// (a group's row has no values or buttons of its own)
				const grouped = !!v.group?.on, rowValues = grouped ? undefined : b.rowValues, rowActions = grouped ? undefined : b.rowActions;
				// then packages' columns, on the table that carries a list's slot (not grouped: a group's row is many of the list's)
				const x = env.slot?.table === b ? env.slot.extras : undefined;
				const slotColumns = x && slotColumnsOn(b, v.choice) ? x.columns : [];
				const labels = [...v.columns.map(c => c.label), ...(rowValues ?? []).filter(v => d.access.sources.has(v.source)).map(v => v.label), ...slotColumns.map(c => c.header)];
				const callRow = (r: Row): CallRow => ({ values: r });
				const slotCells = (r: Row) => {
					const got = slotColumns.length ? x!.cells(slotRowKeys(b, r)) : {};
					return slotColumns.map(c => ({ main: got[c.key] ?? '', sub: undefined }));
				};
				// a row's key: where it has one of its own across polls (its
				// buttons' or values' call, its rates' fields, its group: rowKeys,
				// as the web's), that one, so what's open (its buttons under the
				// cursor) stays with the row as rows come and go, never another
				// row's in its place; else its place (a value that changes with
				// each poll would close it every time)
				const bound = (r: Row) => rowBound(d, b, r);
				const keys = grouped || b.rateBy || shown.some(r => bound(r) !== undefined)
					? rowKeys(shown, grouped ? b.groupBy?.field : undefined, bound, new Set(b.columns.flatMap(itemAgo)), b.rateBy) : shown.map((_, j) => String(j));
				const cells = shown.map(r => [...v.columns.map(c => cellLine(c, r)), ...rowValuesView(d, rowValues, callRow(r)).map(v => ({ main: v.main ?? G.dash, sub: v.sub })), ...slotCells(r)]);
				// each column as wide as its widest cell (within limits), the last one the rest
				// (a table with a state: each row's mark before its first cell, two columns kept under the first heading)
				const marked = !!b.state, sev = shown.map(r => rowSeverity(b, r));
				// (the mark is only on the column's text: a row's detail lines are the cells as they are)
				const first = (j: number, n: number) => (n === 0 ? markedCell(marked, sev[j], cells[j][0].main) : cells[j][n].main);
				const heads = labels.map((l, n) => markedCell(marked && n === 0, undefined, l) + (n < v.columns.length ? mark(n) : ''));
				const widths = heads.map((l, n) => Math.min(COLUMN_MAX, Math.max(columnsOf(l), ...cells.map((_, j) => columnsOf(drawn(first(j, n)))))) + 2);
				const last = (cs: Cell[]) => cs.map((c, n) => (n === cs.length - 1 ? { ...c, width: undefined } : c));
				return [
					...chosen,
					{ key: `${k}-head`, columns: last(heads.map((l, n) => ({ text: l, width: widths[n] }))) },
					...shown.map((r, j): Entry => {
						const key = `${k}-r${keys[j]}`;
						env.rows.add(key);
						const p = rowActions || rowValues ? perRow(d, (q, yes) => env.askRow(key, q, yes), rowActions, callRow(r), rowValues, b.columns) : undefined;
						return {
							key, data,
							row: {
								columns: last(cells[j].map((c, n) => ({ text: first(j, n), width: widths[n], color: stateColor(sev[j]) }))),
								lines: [
									...labels.flatMap((l, n) => detailLines(l, cells[j][n].main, cells[j][n].sub, width - ROW_MARK)),
									...(p?.lines ?? []).map(l => <Text dimColor wrap="truncate">{l}</Text>),
								],
								...(p?.actions.length ? { actions: p.actions } : {}),
							},
						};
					}),
					...(all.length > limit ? [{ key: `${k}-more`, action: { label: showMoreText(limit, all.length), run: () => env.more(i, limit + TABLE_MORE) } }] : []),
					...(rowValues && all.length > ROW_CALLS ? [{ key: `${k}-past`, note: { text: ROW_CALLS_PAST(), dim: true } }] : []),
				];
			});
			// (not drawn: a source the router hasn't got)
			if (!out.length) return out;
			// what a row's button said of a row no longer listed
			const gone = d.tableSaid(b);
			// what's said of packages' columns (a failed source, a column past 4): under the table, whatever it shows
			const said = env.slot?.table === b ? env.slot.extras.said() : [];
			return [
				// what failed of the values per row (each – in its row)
				...out, ...d.rowValuesFailed(b).map((text, n): Entry => ({ key: `${k}-failed${n}`, note: { text, color: 'red' } })),
				// what its row buttons say of missing what they need, once
				...rowNotes(d, b.rowActions).map((text, n): Entry => ({ key: `${k}-off${n}`, note: { text, dim: true } })),
				...(gone ? [{ key: `${k}-gone`, note: { text: gone.text, color: gone.ok ? undefined : 'red', dim: gone.ok } }] : []),
				...said.map((tv, n): Entry => ({ key: `${k}-slot${n}`, note: { text: tv.text, color: tv.color, dim: tv.dim } })),
			];
		}
		case 'chart':
			return withRows(b, rows => {
				const c = pluginChart(b, rows, d.values(), undefined, d.kept(b));
				const out: Entry[] = !c.series.length ? [{ key: `${k}-none`, note: { text: c.empty, dim: true } }]
					: chartLines(c, width, CHART_ROWS).map((node, n): Entry => ({ key: `${k}-c${n}`, node: () => node }));
				return b.note ? [...out, { key: `${k}-note`, note: { text: b.note, dim: true } }] : out;
			});
		case 'actions': {
			const v = actionsView(d, b);
			const { running, result } = d.state;
			return [
				...head,
				...(b.note ? [{ key: `${k}-note`, note: { text: b.note, dim: true } }] : []),
				...partsEntries(`${k}-p`, env.panelled(v.buttons, x => void d.run(x.key))),
				...v.plain.map((a): Entry => {
					const q = actionQuestion(a.action);
					return {
						key: `${k}-a-${a.id}`, action: {
							label: running === a.id ? `${a.action.label}${G.ellipsis}` : a.action.label, disabled: !!running || a.missing || a.busy,
							run: () => (q ? askAbout(env.ask, q, () => void d.run(a.id)) : void d.run(a.id)),
						},
					};
				}),
				...(v.busy ? [{ key: `${k}-busy`, note: { text: ACTION_BUSY(), dim: true } }] : []),
				...(v.stale !== undefined ? [{ key: `${k}-stale`, note: { text: staleText(v.stale), color: 'yellow' } }] : []),
				...v.notes.map((n, j): Entry => ({ key: `${k}-n${j}`, note: { text: n, dim: true } })),
				...(result && v.actions.some(a => a.id === result.action)
					? [{ key: `${k}-result`, note: { text: result.message, color: result.ok ? undefined : 'red', dim: result.ok } }] : []),
			];
		}
		case 'form':
			return [];
		case 'tabs': {
			const v = d.tabsOf(b);
			// the page's first: on the shell's line (PluginPageView)
			const onLine = d.page.blocks.find(x => x.type === 'tabs') === b;
			return [
				...(onLine ? [] : [{
					key: `${k}-tab`, field: {
						field: { option: k, label: b.title ?? t('sewr.tui.plugin-page.tab', 'Tab'), type: 'select', choices: v.tabs.map(tv => [String(tv.index), tv.label]) },
						value: String(v.chosen), unset: false, set: (x: unknown) => d.chooseTab(b, Number(x)),
					},
				} satisfies Entry]),
				...v.blocks.flatMap((x, n) => blockLines(x, `${i}.${v.chosen}.${n}`, env)),
			];
		}
		case 'log': {
			const v = jobLogView(d, b), { job } = v;
			const out: Entry[] = [...head, ...(v.error ? [{ key: `${k}-error`, note: { text: v.error, color: 'red' } }] : [])];
			if (v.loading) return [...out, { key: `${k}-loading`, note: { text: LOADING(), dim: true } }];
			if (!job) return v.none ? [...out, { key: `${k}-none`, note: { text: v.none, dim: true } }] : out;
			out.push({ key: `${k}-job`, node: () => <Text wrap="truncate">{job.title ? <Text bold>{job.title} </Text> : null}<Text color={job.running ? 'cyan' : job.code ? 'red' : undefined} dimColor={!job.running && !job.code}>{v.outcome}</Text></Text> });
			if (v.cut) out.push({ key: `${k}-cut`, note: { text: v.cut, dim: true } });
			if (!v.text) return [...out, { key: `${k}-empty`, note: { text: v.blank, dim: true } }];
			const lines = v.text.replace(/\n$/, '').split('\n');
			const limit = env.limit(i) ?? LOG_LINES;
			if (lines.length > limit) out.push({ key: `${k}-more`, action: { label: PACKAGE_WORDS.earlier(lines.length - limit), run: () => env.more(i, limit + TABLE_MORE) } });
			return [...out, ...lines.slice(-limit).map((l, n): Entry => ({ key: `${k}-l${n}`, node: () => <Text wrap="truncate">  {l || ' '}</Text> }))];
		}
		case 'download': {
			const key = downloadKey(b), tv = env.typed[key];
			const v = downloadView(d, b), { file, question: q } = v;
			const run = () => void d.download(b).then(() => env.type(key, { said: undefined }));
			const path = tv?.to ?? (file ? `./${file.name}` : '');
			const save = (s: Said) => {
				// saved: not kept, as on the web; what's said of it stays
				if (s.error) return env.type(key, { said: s });
				d.closeDownload(b, s);
				env.type(key, { to: undefined, said: undefined });
			};
			return [
				...head,
				...(b.note ? [{ key: `${k}-note`, note: { text: b.note, dim: true } }] : []),
				...(v.secret ? [{ key: `${k}-secret`, note: { text: v.secret, color: 'yellow' } }] : []),
				{ key: `${k}-go`, action: { label: v.label, disabled: v.disabled, run: () => (q ? askAbout(env.ask, q, run) : run()) } },
				...saidLines(k, v.said),
				...(file ? [
					typedField(`${k}-to`, t('sewr.tui.common.save_to', 'Save to'), path, x => env.type(key, { to: x }), LOCAL_PATH_SAVED()),
					{ key: `${k}-save`, action: { label: t('sewr.tui.common.save_name', 'Save {name}', { name: file.name }), run: () => void saveAsked(path, file.bytes, env.ask, save, () => d.state.downloads[key]?.file === file) } },
					{ key: `${k}-close`, action: { label: t('sewr.core.common.close', 'Close'), run: () => {
						d.closeDownload(b);
						env.type(key, { to: undefined, said: undefined });
					} } },
				] : []),
				...saidLines(`${k}-t`, tv?.said ? [tv.said] : []),
			];
		}
		case 'flow':
			return withRows(b, rows => {
				// the view chosen, kept as the block's place's number
				const at = `${i}:view`, view = env.limit(at) ?? 0;
				const f = pluginFlow(b, d.looked(b, rows), view);
				const select: Entry[] = b.views.length > 1 ? [{
					key: `${k}-view`, field: {
						field: { option: at, label: t('sewr.core.common.view', 'View'), type: 'select', choices: b.views.map((v, n) => [String(n), v.label]) },
						value: String(view), unset: false, set: v => env.more(at, Number(v)),
					},
				}] : [];
				const lines: Entry[] = !f.flows.length ? [{ key: `${k}-none`, note: { text: f.empty, dim: true } }]
					: flowLines(f, f.headers, f.format, width).map((node, n): Entry => ({ key: `${k}-f${n}`, node: () => node }));
				return [...select, ...lines, ...(b.note ? [{ key: `${k}-note`, note: { text: b.note, dim: true } }] : [])];
			});
		case 'bars':
			return withRows(b, rows => {
				const l = pluginBars(b, rows);
				const lines: Entry[] = !l.bars.length ? [{ key: `${k}-none`, note: { text: NOTHING_TO_SHOW(), dim: true } }]
					: barsLines(l, width).map((node, n): Entry => ({ key: `${k}-b${n}`, node: () => node }));
				return b.note ? [...lines, { key: `${k}-note`, note: { text: b.note, dim: true } }] : lines;
			});
		case 'tile': {
			// (its title is on its line: no heading)
			const st = d.blockSource(b);
			const trend = d.state.data[b.trend?.source ?? b.source]?.rows ?? [];
			return st ? sourceLines(st, rows => tileLines([pluginTile(b, rows, trend, d.values(), undefined, d.kept(b))], width).map((node, n): Entry => ({ key: `${k}-t${n}`, node: () => node }))) : [];
		}
		case 'qr':
			return withRows(b, rows => {
				const qr = qrOf(b, rows);
				const note: Entry[] = b.note ? [{ key: `${k}-note`, note: { text: b.note, dim: true } }] : [];
				if (!('matrix' in qr)) return [{ key: `${k}-say`, note: { text: qr.say, dim: true } }, ...note];
				const fit = qrFit(qr.matrix, env.glyphs, Math.max(1, width - 1), Math.max(1, env.height - 2));
				if ('tooSmall' in fit) return [{ key: `${k}-small`, note: { text: fit.tooSmall, color: 'red' } }, ...note];
				return [...fit.lines.map((l, n): Entry => ({ key: `${k}-q${n}`, node: () => <QrLine line={l} /> })), ...note];
			});
		case 'upload': {
			const v = uploadView(d.state.upload, b, d.callOut()), up = d.upload!;
			const key = `upload:${i}`, path = env.typed[key]?.to ?? '';
			const send = async () => {
				env.type(key, { said: undefined });
				let f;
				try {
					f = await uploadFile(localPath(path));
				} catch (e) {
					return env.type(key, { said: { text: errorText(e), error: true } });
				}
				await up.send(f);
			};
			return [
				...head,
				...(b.note ? [{ key: `${k}-note`, note: { text: b.note, dim: true } }] : []),
				...(v.other ? [{ key: `${k}-other`, note: { text: v.other, dim: true } }] : []),
				...(v.infoError ? [{ key: `${k}-info`, note: { text: v.infoError, dim: true } }] : []),
				...(v.earlier ? [
					{ key: `${k}-earlier`, note: { text: v.earlier.text } },
					{ key: `${k}-check-earlier`, action: { label: UPLOAD_BLOCK_WORDS.checkEarlier, disabled: v.busy || !v.earlier.checkable, run: () => void up.check(v.earlier!.upload) } },
					{ key: `${k}-remove-earlier`, action: { label: UPLOAD_BLOCK_WORDS.remove, disabled: v.busy, run: () => void up.remove(v.earlier!.upload.id) } },
				] : []),
				typedField(`${k}-from`, UPLOAD_BLOCK_WORDS.file, path, x => env.type(key, { to: x }), sentences(LOCAL_PATH_SENTENCES(), v.help ?? '')),
				{ key: `${k}-send`, action: { label: v.label, disabled: v.busy || !path.trim(), run: () => void send() } },
				...(v.cancel ? [{ key: `${k}-cancel`, action: { label: UPLOAD_BLOCK_WORDS.cancel, run: up.cancel } }] : []),
				...(v.held ? [
					{ key: `${k}-held`, note: { text: v.held.text } },
					...(v.held.again ? [{ key: `${k}-again`, action: { label: UPLOAD_BLOCK_WORDS.checkAgain, disabled: v.busy, run: () => void up.check() } }] : []),
					{ key: `${k}-remove`, action: { label: UPLOAD_BLOCK_WORDS.remove, disabled: v.busy, run: () => void up.remove(v.held!.id) } },
				] : []),
				...saidLines(k, v.said),
				...saidLines(`${k}-t`, env.typed[key]?.said ? [env.typed[key].said!] : []),
			];
		}
		case 'file': {
			const v = fileView(d, b), q = v.question;
			const out: Entry[] = [
				...head,
				...(b.note ? [{ key: `${k}-note`, note: { text: b.note, dim: true } }] : []),
				...(v.error ? [{ key: `${k}-error`, note: { text: v.error, color: 'red' } }] : []),
			];
			if (v.loading) return [...out, { key: `${k}-loading`, note: { text: LOADING(), dim: true } }];
			// (whatever else it can do: a read that failed is asked again from here)
			const again: Entry[] = v.again ? [{ key: `${k}-again`, action: { label: v.again, run: () => void d.loadAgain(b.read) } }] : [];
			if (!v.shown) return [...out, ...again, ...saidLines(k, v.said)];
			const text = v.text.replace(/\n$/, '');
			const lines = text ? text.split('\n') : [];
			const limit = env.limit(i) ?? FILE_LINES;
			const save = () => void d.saveFile(b);
			const key = `file:${b.read}`, path = env.typed[key]?.to ?? '';
			const read = async () => {
				env.type(key, { said: undefined });
				try {
					d.fileIn(b.read, { text: await panelFile(path) });
				} catch (e) {
					env.type(key, { said: { text: errorText(e), error: true } });
				}
			};
			return [
				...out,
				{ key: `${k}-now`, note: { text: v.saying, dim: true } },
				...(v.edited ? [{ key: `${k}-edited`, note: { text: t('sewr.tui.plugin-page.from_a_local_file_not', 'From a local file, not saved yet:'), color: 'yellow' } }] : []),
				...lines.slice(0, limit).map((l, n): Entry => ({ key: `${k}-l${n}`, node: () => <Text wrap="truncate">  {l || ' '}</Text> })),
				...(lines.length > limit ? [{ key: `${k}-more`, action: { label: showMoreText(limit, lines.length), run: () => env.more(i, limit + TABLE_MORE) } }] : []),
				...(v.writable ? [
					typedField(`${k}-from`, FROM_LOCAL_FILE(), path, x => env.type(key, { to: x }), fromLocalFileHelp(TEXT_MAX / 1024)),
					{ key: `${k}-read`, action: { label: t('sewr.tui.plugin-page.read_it_in', 'Read it in'), disabled: !path.trim(), run: () => void read() } },
					{ key: `${k}-save`, action: { label: v.saveLabel, disabled: v.saveDisabled, run: () => (q ? askAbout(env.ask, q, save) : save()) } },
					...(v.drop ? [{ key: `${k}-drop`, action: { label: v.drop, disabled: v.dropDisabled, run: () => void d.loadFile(b.read) } }] : []),
				] : []),
				...again,
				...saidLines(k, v.said),
				...saidLines(`${k}-t`, env.typed[key]?.said ? [env.typed[key].said!] : []),
			];
		}
	}
}
