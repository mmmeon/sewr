// A page another package added (core/src/plugin-page.ts): its blocks in
// order, each shown only if the session may make the calls behind it.
// Everything in the definition is shown as text; nothing in it becomes
// markup, a link or code. The sources load in one request, again when an
// input changes, on their own polls while the tab is visible, and after a
// button's call (core's PluginPageData, as in the terminal).

import {
	ACTION_BUSY, actionQuestion, actionsView, type Block, type CallRow, choicesKey, type FormDef, type Item, listRowsOf, pluginFormDef, PluginPageData, type PluginPage, pluginTile, readOnlyKey, type Row,
	ROW_CALLS, ROW_CALLS_PAST, rowBound, rowButtonsView, rowNotes, listRowNotes, type RowValue, rowValuesView, type RowView, savedRows, staleText,
	NO_SLOTS, slottedTable, slotRowKeys, type BlockSource, drawsRows,
} from '@sewr/core';
import type { ComponentChildren } from 'preact';
import { useContext, useEffect, useId, useRef, useState } from 'preact/hooks';
import { ChartView, type RowLayout, SourceRows, TableView, ValuesView } from '../blocks.tsx';
import { documentVisibility, Reachable, useController, useStore } from '../hooks.ts';
import { ConfirmBox, useConfirm } from '../confirm.tsx';
import { hashParts, type ScreenProps } from '../pages.ts';
import { useTabs } from '../tabs.tsx';
import { PagePending } from '../parts.tsx';
import { RowButtons } from './action-panel.tsx';
import { DownloadBlock, FileBlock, LogBlock, QrBlock, UploadBlock } from '../widgets.tsx';
import { TileView } from '../tile.tsx';
import { FlowBlock } from '../flow.tsx';
import { BarsBlock } from '../bars.tsx';
import { SettingsFormView, useSettingsForm } from '../settings.tsx';
import { type Extras, ExtrasNotes, useExtras } from '../extras.tsx';

// answers: rpcd's answers for the page's calls, which the shell asked
// when the router listed the page
export default function PluginPageScreen(props: ScreenProps & { page: PluginPage; answers: Map<string, boolean> }) {
	const { page, ubus, onExpired, answers } = props;
	// polls while the tab is visible and the router answers (the shell's Reachable)
	const reachable = useContext(Reachable);
	const d = useController(() => new PluginPageData(ubus, page, answers, undefined, { visibility: documentVisibility, reachable, host: location.hostname, visible: props.ext.list?.visible }),
		[ubus, page, answers, reachable], { expired: () => onExpired(), open: p => void (location.hash = `#${p}`) });
	const s = useStore(d);
	// packages' columns on the table of sewr's own that carries a list's slot
	// (connections.column), as on the code page it replaces: loaded only when
	// the router lists some, matched to the rows by the list's keys when drawn
	// (no rows given: a column has no panel to close with its row)
	const slotted = slottedTable(d);
	const extras = useExtras(props, slotted?.slots ?? NO_SLOTS, undefined);
	const slot: SlotEnv | undefined = slotted && extras && { table: slotted.table, extras };

	if (!s.loaded) return <PagePending title={page.title} />;
	return (
		<main class="page">
			<section class="card">
				<h2>{page.title}</h2>
				{page.intro && <p class="muted pre-line">{page.intro}</p>}
			</section>
			{d.shown().map((b, i) => <BlockView key={i} block={b} d={d} props={props} slot={slot} />)}
		</main>
	);
}

// the table that carries a list's slot, and what packages add to it
interface SlotEnv {
	table: Block;
	extras: NonNullable<Extras>;
}

function BlockView({ block: b, d, props, slot }: { block: Block; d: PluginPageData; props: ScreenProps; slot?: SlotEnv }) {
	const { page, state: { data } } = d;
	// (a source the router hasn't got: said by its first block, the others not drawn)
	const source = drawsRows(b) ? d.blockSource(b) : undefined;
	if (drawsRows(b) && !source) return null;
	switch (b.type) {
		case 'text':
			// (its words hidden, as an explanation may be: nothing)
			if (!b.text) return null;
			return <section class="card">{b.title && <h2>{b.title}</h2>}<p class="pre-line">{b.text}</p></section>;
		case 'input': {
			const input = page.inputs.get(b.input)!;
			if (input.text) return <TextInput id={b.input} d={d} />;
			return (
				<div class="controls">
					<label class="inline-label">
						<span class="muted">{input.label}</span>{' '}
						<select value={d.chosen(b.input)} onChange={e => d.setInput(b.input, (e.target as HTMLSelectElement).value)}>
							{d.choices(b.input).map(([c, l]) => <option key={c} value={c}>{l}</option>)}
						</select>
					</label>
				</div>
			);
		}
		case 'values':
			return <Card title={b.title} state={source}>{rows => <ValuesView block={b} rows={d.looked(b, rows)} />}</Card>;
		case 'table': {
			const said = d.tableSaid(b);
			return <>
				{/* (after it: what failed of the values per row, what a row's button said of a row no longer listed) */}
				<Card title={b.title} state={source}
					after={<>
						<RowValuesFailed lines={d.rowValuesFailed(b)} />
						{said && <p class={said.ok ? 'muted small' : 'error'} data-state={said.ok ? 'ok' : 'bad'} role="status">{said.text}</p>}
					</>}>{rows =>
					<TableView block={b} rows={d.looked(b, rows)} extra={tableExtra(d, b)} chosen={{ choice: d.tableChoice(b), set: p => d.chooseTable(b, p) }}
						slot={slot?.table === b ? { columns: slot.extras.x.columns(), cells: r => slot.extras.x.cells(slotRowKeys(b, r)) } : undefined} />}</Card>
				{/* what's said of packages' columns: under the table, whatever it shows */}
				{slot?.table === b && <ExtrasNotes extras={slot.extras} />}
			</>;
		}
		case 'chart':
			return <Card title={b.title} state={source}>{rows => <ChartView block={b} rows={rows} inputs={d.values()} kept={d.kept(b)} />}</Card>;
		case 'actions':
			return <ActionsView block={b} d={d} />;
		case 'form':
			return <FormBlock key={readOnlyKey(page, data)} d={d} props={props} />;
		case 'tabs':
			return <TabsBlock block={b} d={d} props={props} slot={slot} />;
		case 'log':
			return <LogBlock block={b} d={d} />;
		case 'download':
			return <DownloadBlock block={b} d={d} />;
		case 'qr':
			return <Card title={b.title} state={source}>{rows => <QrBlock block={b} rows={rows} />}</Card>;
		case 'file':
			return <FileBlock block={b} d={d} />;
		case 'upload':
			return <UploadBlock block={b} d={d} />;
		case 'flow':
			return <Card title={b.title} state={source}>{rows => <FlowBlock block={b} rows={d.looked(b, rows)} />}</Card>;
		case 'bars':
			return <Card title={b.title} state={source}>{rows => <BarsBlock block={b} rows={rows} />}</Card>;
		case 'tile':
			return <Card state={source}>{rows => <div class="tiles"><TileView tile={pluginTile(b, rows, data[b.trend?.source ?? b.source]?.rows ?? [], d.values(), undefined, d.kept(b))} /></div>}</Card>;
	}
}

// a text input: typed, its sources asked once it settles; what's wrong
// with it said under it once it has
function TextInput({ id, d }: { id: string; d: PluginPageData }) {
	const input = d.page.inputs.get(id)!, tv = input.text!;
	const uid = useId();
	const error = d.inputError(id);
	return (
		<div class="controls">
			<label class="muted" for={uid}>{input.label}</label>
			<input id={uid} type="text" value={d.chosen(id)} placeholder={tv.placeholder} maxLength={tv.maxLength} spellcheck={false} autoCapitalize="off" autocomplete="off"
				aria-invalid={error ? true : undefined} aria-describedby={error ? `${uid}-error` : undefined}
				onInput={e => d.setInput(id, (e.target as HTMLInputElement).value)} />
			{error && <p class="field-error" id={`${uid}-error`} aria-live="polite">{error}</p>}
		</div>
	);
}

// a tabs block: every tab's blocks kept, hidden while another is chosen
// (a form's edits, as on a built-in page); the page's first as a built-in
// page's tabs (the address's ?tab=), any other the page's own choice
function TabsBlock({ block: b, d, props, slot }: { block: Extract<Block, { type: 'tabs' }>; d: PluginPageData; props: ScreenProps; slot?: SlotEnv }) {
	const v = d.tabsOf(b);
	const uid = useId();
	const [path] = useState(() => hashParts().path);
	const first = d.page.blocks.find(x => x.type === 'tabs') === b;
	const ids = v.tabs.map(tv => ({ id: tv.id, label: tv.label, index: tv.index }));
	const linked = useTabs(path, first ? ids : [], b.title ?? d.page.title);
	useEffect(() => {
		const i = ids.find(tv => tv.id === linked.tab)?.index;
		if (first && i !== undefined && i !== v.chosen) d.chooseTab(b, i);
	}, [linked.tab]);
	return <>
		{b.title && <h2>{b.title}</h2>}
		{first ? linked.bar : <div class="tabs" role="tablist" aria-label={b.title ?? d.page.title}>
			{v.tabs.map(tv => (
				<button key={tv.index} id={`${uid}-${tv.index}`} type="button" role="tab" class="link" aria-selected={tv.index === v.chosen} onClick={() => d.chooseTab(b, tv.index)}>{tv.label}</button>
			))}
		</div>}
		{ids.map((tv, n) => (
			<div key={tv.index} {...(first ? linked.panel(tv.id) : { class: 'tab-panel', role: 'tabpanel' as const, hidden: tv.index !== v.chosen, 'aria-labelledby': `${uid}-${tv.index}` })}>
				{v.tabs[n].blocks.map((x, i) => <BlockView key={i} block={x} d={d} props={props} slot={slot} />)}
			</div>
		))}
	</>;
}

function Card({ title, state, children, after }: { title?: string; state?: BlockSource; children: (rows: Row[]) => ComponentChildren; after?: ComponentChildren }) {
	return (
		<section class="card">
			{title && <h2>{title}</h2>}
			<SourceRows state={state}>{children}</SourceRows>
			{after}
		</section>
	);
}

function ActionsView({ block: b, d }: { block: Extract<Block, { type: 'actions' }>; d: PluginPageData }) {
	const confirm = useConfirm<string>();
	const { running, result } = d.state;
	const v = actionsView(d, b);
	const click = (id: string, e: MouseEvent) => {
		if (d.page.actions.get(id)!.confirm) confirm.ask(id, e);
		else void d.run(id);
	};
	const asking = v.actions.find(a => a.id === confirm.asking);
	const q = asking && actionQuestion(asking.action);
	return (
		<section class="card">
			{b.title && <h2>{b.title}</h2>}
			{b.note && <p class="muted pre-line">{b.note}</p>}
			{v.plain.length > 0 && <div class="actions">
				{v.plain.map(a => (
					<button key={a.id} type="button" class="secondary" disabled={!!running || a.missing || a.busy}
						aria-expanded={a.action.confirm ? confirm.asking === a.id : undefined} title={a.missing ? a.action.unavailable : undefined}
						onClick={e => click(a.id, e)}>
						{running === a.id ? `${a.action.label}…` : a.action.label}
					</button>
				))}
			</div>}
			<RowButtons buttons={v.buttons} panels={d.panels} press={b => void d.run(b.key)} />
			{v.busy && <p class="muted small" role="status">{ACTION_BUSY()}</p>}
			{v.stale !== undefined && <p class="notice small" data-state="warn" role="status">{staleText(v.stale)}</p>}
			{v.notes.map(n => <p key={n} class="muted small">{n}</p>)}
			{asking && q && <ConfirmBox label={asking.action.label} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel} danger={false}
				onConfirm={e => {
					if (confirm.accept(e)) void d.run(asking.id);
				}} confirm={q.label} disabled={!!running || asking.missing || asking.busy}>
				<p class="pre-line">{q.ask}</p>
			</ConfirmBox>}
			{result && v.actions.some(a => a.id === result.action) && <p class={result.ok ? 'muted' : 'error'} data-state={result.ok ? 'ok' : 'bad'} role={result.ok ? 'status' : 'alert'}>{result.message}</p>}
		</section>
	);
}

// what a table's rows add: their values asked for each, their buttons
function tableExtra(d: PluginPageData, b: Extract<Block, { type: 'table' }>) {
	if (!b.rowValues && !b.rowActions) return undefined;
	const labels = (b.rowValues ?? []).filter(v => d.access.sources.has(v.source)).map(v => v.label);
	const buttons = (b.rowActions ?? []).some(id => d.access.actions.has(id));
	if (!labels.length && !buttons) return undefined;
	const row = (r: Row): CallRow => ({ values: r });
	return {
		labels, cells: (r: Row) => rowValuesView(d, b.rowValues, row(r)), bound: (r: Row) => rowBound(d, b, r),
		...(buttons ? { actions: (r: Row, layout: RowLayout) => <PerRowButtons d={d} ids={b.rowActions!} row={row(r)} values={b.rowValues} columns={b.columns} layout={layout} /> } : {}),
		notes: rowNotes(d, b.rowActions),
		...(labels.length ? { note: (shown: number) => (shown > ROW_CALLS ? ROW_CALLS_PAST() : undefined) } : {}),
	};
}

// A row's buttons (a table's or a list's), each asked first where the
// definition says (naming the row by a table's columns where it says a
// field), why one can't be pressed (each reason once, under the row as
// the rest, not only a tooltip), and what the last one said of this row;
// a table's row laid out by its table (layout: the buttons in its last
// cell, the rest under it).
function PerRowButtons({ d, ids, row, values, columns, layout }: { d: PluginPageData; ids: string[]; row: CallRow; values?: RowValue[]; columns?: Item[]; layout?: RowLayout }) {
	const confirm = useConfirm<string>();
	const id = useId();
	const v = rowButtonsView(d, ids, row, columns);
	const asking = v.buttons.find(x => x.id === confirm.asking);
	const run = (id: string) => void d.runRow(id, row, values, columns);
	const buttons = (
		<div class="actions">
			{v.buttons.map(x => (
				<button key={x.id} type="button" class="secondary" disabled={x.disabled}
					aria-expanded={x.question ? confirm.asking === x.id : undefined}
					aria-label={x.question && x.question.label !== x.label ? x.question.label : undefined}
					aria-describedby={x.unavailable ? `${id}-${v.unavailable.indexOf(x.unavailable)}` : undefined}
					onClick={e => (x.question ? confirm.ask(x.id, e) : run(x.id))}>{x.label}</button>
			))}
		</div>
	);
	const below = (asking?.question || v.busy || v.said || v.unavailable.length > 0) && <>
		{asking?.question && <ConfirmBox label={asking.question.label} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel} strong={asking.question.strong} danger={!!asking.question.strong}
			onConfirm={e => {
				if (confirm.accept(e)) run(asking.id);
			}} confirm={asking.question.label} disabled={asking.disabled}>
			<p class="pre-line">{asking.question.ask}</p>
		</ConfirmBox>}
		{v.unavailable.map((tv, n) => <p key={tv} id={`${id}-${n}`} class="muted small">{tv}</p>)}
		{v.busy && <p class="muted small" role="status">{ACTION_BUSY()}</p>}
		{v.said && <p class={v.said.ok ? 'muted small' : 'error'} data-state={v.said.ok ? 'ok' : 'bad'} role={v.said.ok ? 'status' : 'alert'}>{v.said.text}</p>}
	</>;
	return layout ? layout(buttons, below || undefined) : <>{buttons}{below}</>;
}

// what a list's saved row adds: its values asked for it after its summary,
// its buttons above its fields when it's open
function listParts(d: PluginPageData, form: { loadedValues: (i: number, name: string) => Record<string, string | string[]> | undefined }, i: number, r: RowView) {
	const s = listRowsOf(d, i);
	if (!s || r.name === undefined || r.removed) return undefined;
	const values = form.loadedValues(i, r.name);
	if (!values) return undefined;
	const row: CallRow = { values, name: r.name };
	const shown = rowValuesView(d, s.rowValues, row);
	const buttons = (s.rowActions ?? []).some(id => d.access.actions.has(id));
	return {
		...(shown.length ? { after: <span class="muted">{shown.map(v => ` · ${v.label} ${v.main}${v.sub ? ` (${v.sub})` : ''}`).join('')}</span> } : {}),
		...(buttons ? { extra: <PerRowButtons d={d} ids={s.rowActions!} row={row} values={s.rowValues} /> } : {}),
	};
}

// the form, once the sources it reads (read-only sections, choices) are in:
// the definition is made once, its choices follow the sources as they
// load; made again when which sections are read-only changes (a client
// installed or removed since: unsaved edits go with it, which only an
// install or removal elsewhere does)
function FormBlock({ d, props }: { d: PluginPageData; props: ScreenProps }) {
	const rows = useRef(d.state.data);
	rows.current = d.state.data;
	const [def] = useState<FormDef>(() => pluginFormDef(d.page.form!, id => rows.current[id]?.rows, id => !rows.current[id]?.rows?.length, d.formCalls()));
	const settings = useSettingsForm(def, props);
	// a choices source loaded again (the server list downloaded): new choices
	const keys = choicesKey(d.page, d.state.data);
	useEffect(() => settings.form.recheck(), [keys]);
	useEffect(() => d.takeForm(settings.form), [settings.form]);
	// the lists' saved rows: their values asked, again once the form has loaded them again
	const saved = d.page.form!.sections.map((_, i) => savedRows(d, settings.form, i));
	useEffect(() => {
		saved.forEach((x, i) => void d.formRows(i, x.rows, true));
	}, [saved.map(x => x.key).join('\n')]);
	return <>
		<SettingsFormView settings={settings} writable={props.writable} elsewhere={props.editingElsewhere} deciding={!props.lockKnown}
			parts={(i, r) => listParts(d, settings.form, i, r)} />
		{/* what failed of the lists' values per row; what their row buttons say of missing what they need, once */}
		<RowValuesFailed lines={d.page.form!.sections.flatMap((_, i) => d.rowValuesFailed(i))} />
		{listRowNotes(d).map(n => <p key={n} class="muted small">{n}</p>)}
	</>;
}

// what failed of values asked per row (each draws – in its row), said once a page
function RowValuesFailed({ lines }: { lines: string[] }) {
	return <>{lines.map((l, n) => <p key={n} class="error" data-state="bad" role="alert">{l}</p>)}</>;
}
