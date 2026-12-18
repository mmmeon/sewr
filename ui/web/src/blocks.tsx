// The blocks that show a source's rows (a page's and a card's): values, a
// table, a chart. Everything in them is text.

import { type Block, type BlockSource, cellText, type Column, formatWhen, type Item, itemAgo, type KeptRows, LOADING, LONG_CELL, longColumns, nextSort, NOTHING_TO_SHOW, pluginChart, type Row, rowKeys, rowSeverity, type RowValueView, SEVERITY_SAID, showMoreText, slotColumnsOn, sortChoices, sortOf, sortValue, sourceErrorText, t, TABLE_FILTER, TABLE_MORE, type TableChoice, tableRows, tableView, valuesRow } from '@sewr/core';
import { type ComponentChildren, Fragment } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { LineChart } from './chart.tsx';

// a table row's state: its tone (the theme's, as a tile's), what a screen reader says first
const ROW_TONE = { problem: 'bad', warning: 'warn' } as const;

// a value with its second line
function Cell({ item, row }: { item: Item; row: Row }) {
	const { main, sub } = cellText(item, row);
	if (!main) return <span class="muted" data-state="empty">–</span>;
	return <>{main}{sub && <><br /><span class="muted small">{sub}</span></>}</>;
}

export function ValuesView({ block: b, rows }: { block: Extract<Block, { type: 'values' }>; rows: Row[] }) {
	const row = valuesRow(b, rows);
	if (!row) return <p class="muted" data-state="empty">{b.empty ?? NOTHING_TO_SHOW()}</p>;
	return (
		<dl class="facts">
			{b.items.map(item => <Fragment key={item.field + item.label}><dt>{item.label}</dt><dd><Cell item={item} row={row} /></dd></Fragment>)}
		</dl>
	);
}

// a row's buttons laid out: in its last cell, and what goes under the
// whole row (a confirmation, what the last one said), if anything
export type RowLayout = (buttons: ComponentChildren, below?: ComponentChildren) => ComponentChildren;

// what a page's table adds to each row: values asked for it, its buttons
// (which lay out the row: layout, so a confirmation goes under it, the
// width of the table, and never widens a column)
export interface TableExtra {
	labels: string[];
	cells: (r: Row) => RowValueView[];
	actions?: (r: Row, layout: RowLayout) => ComponentChildren;
	note?: (shown: number) => string | undefined; // said under the table, by the rows it has
	notes?: string[]; // what its row buttons say of missing what they need, once under the table
	bound?: (r: Row) => string | undefined; // what a row's calls are bound to: its key
}

// a row's value asked for it: … while asked, – with why it failed as a title
function ExtraCell({ v }: { v: RowValueView }) {
	if (v.main === '–') return <span class="muted" data-state="empty" title={v.failed}>–</span>;
	return <>{v.main}{v.sub && <><br /><span class="muted small">{v.sub}</span></>}</>;
}

// what packages add to a table of sewr's own that carries a list's column
// slot (core's slottedTable, ListExtras): their columns after the table's
// own and its values per row, each row's cells by the list's keys
export interface TableSlotColumns {
	columns: Column<string>[];
	cells: (r: Row) => Record<string, string>;
}

// a row's packages' cells: text, as on a code page's list
function SlotCells({ slot, row, long }: { slot: TableSlotColumns; row: Row; long: (key: string, ...text: (string | undefined)[]) => 'long' | 'short' }) {
	const cells = slot.cells(row);
	return <>{slot.columns.map(c => <td key={c.key} data-label={c.header} data-cell={long(`slot:${c.key}`, cells[c.key])}>{cells[c.key]}</td>)}</>;
}

// a page's table's filter and sort as chosen (core's PluginPageData);
// a card's table has none
export interface TableChosen {
	choice: TableChoice;
	set: (part: Partial<TableChoice>) => void;
}

export function TableView({ block: b, rows, extra: perRow, chosen, slot: slotted }: { block: Extract<Block, { type: 'table' }>; rows: Row[]; extra?: TableExtra; chosen?: TableChosen; slot?: TableSlotColumns }) {
	const [limit, setLimit] = useState(b.limit);
	// Show more: focus to the first row it showed (the button may be gone),
	// which stays focusable (by script: not in the tab order)
	const body = useRef<HTMLTableSectionElement>(null);
	const [focusAt, setFocusAt] = useState<number>();
	const moved = useRef(false);
	// (the columns found long: below)
	const longs = useRef(new Set<string>());
	useEffect(() => {
		if (!moved.current || focusAt === undefined) return;
		moved.current = false;
		body.current?.querySelectorAll<HTMLElement>(':scope > tr:not([data-below])')[focusAt]?.focus();
	}, [focusAt, limit]);
	const v = chosen && tableView(rows, b, chosen.choice);
	const all = v ? v.rows : tableRows(rows, b);
	const columns = v ? v.columns : b.columns;
	// (a group's row has no values or buttons of its own)
	const extra = v?.group?.on ? undefined : perRow;
	const slot = v && slotted && slotColumnsOn(b, v.choice) && slotted.columns.length ? slotted : undefined;
	if (!(v ? v.all : all.length)) return <p class="muted" data-state="empty">{b.empty ?? NOTHING_TO_SHOW()}</p>;
	const controls = v && chosen && (b.filter || b.sort || v.least || v.group) && (
		<div class="controls">
			{b.filter && <input type="search" placeholder={b.filter.placeholder ?? TABLE_FILTER()} aria-label={b.title ? `${TABLE_FILTER()}: ${b.title}` : TABLE_FILTER()}
				value={v.choice.text} onInput={e => chosen.set({ text: (e.target as HTMLInputElement).value })} />}
			{v.least && <label class="inline-label">
				<span class="muted">{v.least.label}</span>
				<select value={v.choice.least} onChange={e => chosen.set({ least: (e.target as HTMLSelectElement).value })}>
					{v.least.choices.map(([c, l]) => <option key={c} value={c}>{l}</option>)}
				</select>
			</label>}
			{v.group && <label class="inline-label">
				<input type="checkbox" aria-label={b.title ? `${v.group.label}: ${b.title}` : v.group.label} checked={v.group.on} onChange={e => chosen.set({ grouped: (e.target as HTMLInputElement).checked })} />
				{v.group.label}
			</label>}
			{/* (where the table stacks, without its headings) */}
			{b.sort && <label class="inline-label table-sort">
				<span class="muted">{t('sewr.web.blocks.sort_by', 'Sort by')}</span>
				<select value={sortValue(v.choice.sort)} onChange={e => chosen.set({ sort: sortOf(b, (e.target as HTMLSelectElement).value, v.choice) })}>
					{sortChoices(b, v.choice).map(([c, l]) => <option key={c} value={c}>{l}</option>)}
				</select>
			</label>}
		</div>
	);
	const keys = rowKeys(all, v?.group?.on ? b.groupBy?.field : undefined, extra?.bound, new Set(b.columns.flatMap(itemAgo)), b.rateBy);
	const shown = all.slice(0, limit);
	// A long column's cells wrap anywhere, the others are kept whole: its
	// verdict from all the source's rows, and kept once long (for the
	// table's life), so a column doesn't flip as rows come and go
	const longCell = (key: string, ...text: (string | undefined)[]): 'long' | 'short' => {
		if (text.some(tv => (tv?.length ?? 0) > LONG_CELL)) longs.current.add(key);
		return longs.current.has(key) ? 'long' : 'short';
	};
	longColumns(columns, rows).forEach((x, n) => x && longs.current.add(`${columns[n].field}:${columns[n].label}`));
	// (the row values asked for, and the slot's: from the rows shown, before any row is drawn)
	const asked = shown.map(r => extra?.cells(r));
	asked.forEach(xs => xs?.forEach((x, n) => longCell(`x${n}:${x.label}`, x.main === '–' ? undefined : x.main, x.sub)));
	if (slot) shown.forEach(r => { const cells = slot.cells(r); slot.columns.forEach(c => longCell(`slot:${c.key}`, cells[c.key])); });
	const span = columns.length + (extra?.labels.length ?? 0) + (slot?.columns.length ?? 0) + (extra?.actions ? 1 : 0);
	return <>
		{controls}
		{/* (always there with the controls, so a change is announced) */}
		{v && (b.filter || v.least) && <p class="muted small" role="status" data-state={v.none ? 'empty' : undefined}>{v.none ?? v.summary}</p>}
		{v?.none ? null : <div class="table-scroll">
			<table class="stack">
				<thead><tr>
					{columns.map((c, n) => (v && chosen && b.sort
						? <th key={c.field + c.label} aria-sort={v.sorted(n) ?? 'none'}>
							<button type="button" class="link" onClick={() => chosen.set({ sort: nextSort(b, v.choice, n) })}>{c.label}</button>
						</th>
						: <th key={c.field + c.label}>{c.label}</th>))}
					{extra?.labels.map((l, n) => <th key={`x${n}`}>{l}</th>)}
					{slot?.columns.map(c => <th key={c.key}>{c.header}</th>)}
					{extra?.actions && <th><span class="sr-only">{t('sewr.web.blocks.actions', 'Actions')}</span></th>}
				</tr></thead>
				<tbody ref={body}>
					{shown.map((r, i) => {
						// (the row in its state's tone, said to a screen reader in its first cell)
						const sev = rowSeverity(b, r);
						const row = (buttons?: ComponentChildren, below?: ComponentChildren) => <>
							<tr data-state={sev && ROW_TONE[sev]} tabIndex={i === focusAt ? -1 : undefined}>
								{columns.map((c, n) => <td key={c.field + c.label} data-label={c.label} data-cell={longCell(`${c.field}:${c.label}`)}>{sev && n === 0 && <span class="sr-only">{SEVERITY_SAID[sev]} </span>}<Cell item={c} row={r} /></td>)}
								{asked[i]?.map((x, n) => <td key={`x${n}`} data-label={x.label} data-cell={longCell(`x${n}:${x.label}`)}><ExtraCell v={x} /></td>)}
								{slot && <SlotCells slot={slot} row={r} long={longCell} />}
								{extra?.actions && <td>{buttons}</td>}
							</tr>
							{below && <tr data-below=""><td class="flow" colSpan={span}>{below}</td></tr>}
						</>;
						return <Fragment key={keys[i]}>{extra?.actions ? extra.actions(r, row) : row()}</Fragment>;
					})}
				</tbody>
			</table>
		</div>}
		{extra?.note?.(all.length) && <p class="muted small">{extra.note(all.length)}</p>}
		{extra?.notes?.map(n => <p key={n} class="muted small">{n}</p>)}
		{all.length > limit && <div class="actions">
			<button type="button" class="secondary" onClick={() => {
				moved.current = true;
				setFocusAt(limit);
				setLimit(l => l + TABLE_MORE);
			}}>{showMoreText(limit, all.length)}</button>
		</div>}
	</>;
}

// kept: the window of polls the chart keeps (keep)
export function ChartView({ block: b, rows, inputs, kept }: { block: Extract<Block, { type: 'chart' }>; rows: Row[]; inputs: Record<string, string>; kept?: KeptRows }) {
	const c = pluginChart(b, rows, inputs, undefined, kept);
	return <>
		{c.series.length ? <LineChart label={b.title ?? t('sewr.web.blocks.chart', 'Chart')} series={c.series} end={c.end} span={c.span}
			domain={c.domain} format={c.format} gap={c.gap} timeLabel={formatWhen} axisLabel={c.axisLabel} dots
			measure={c.measure} shape={c.shape} forms={c.forms} />
			: <p class="muted" data-state="empty">{c.empty}</p>}
		{b.note && <p class="muted small pre-line">{b.note}</p>}
	</>;
}

// what a source says, then its rows: what failed over the rows last
// loaded, loading until there are any; a note (a page's BlockSource:
// the router hasn't got it, or said above) muted in their place
export function SourceRows({ state, children }: { state?: BlockSource; children: (rows: Row[]) => ComponentChildren }) {
	return <>
		{state?.error && <p class="error" data-state="bad" role="alert">{sourceErrorText(state.error)}</p>}
		{state?.waiting ? <p class="muted" data-state="empty" role="status">{state.waiting}</p> : state?.note ? <p class="muted">{state.note}</p>
			: state?.rows ? children(state.rows) : !state?.error && <p class="muted" data-loading>{LOADING()}</p>}
	</>;
}
