// What packages add to a built-in screen, drawn: a list's columns and
// buttons (a table's cells, or lines in a row that isn't one), what's under
// them, and buttons above a page (core's ListExtras). Everything is text, as
// a package's page is. Loaded only when the router lists something for
// the screen (extras.tsx).

import { type Column, type ListButton, type ListExtras, type RowKeys, t } from '@sewr/core';
import type { useConfirm } from './confirm.tsx';
import { RowButtons } from './screens/action-panel.tsx';

export const BUTTONS = () => t('sewr.web.blocks.actions', 'Actions');

export const heads = (columns: Column<any>[], x: ListExtras): Column<any>[] => [
	...columns, ...x.columns(), ...x.state.actions.length ? [{ key: '+buttons', header: BUTTONS() }] : [],
];

const press = (x: ListExtras) => (b: ListButton) => x.press(b);

type Confirm = ReturnType<typeof useConfirm<string>>;

export function Cells({ x, row, confirm }: { x: ListExtras; row: RowKeys; confirm: Confirm }) {
	const cells = x.cells(row);
	const buttons = x.buttons(row);
	return <>
		{x.columns().map(c => <td key={c.key} data-label={c.header}>{cells[c.key]}</td>)}
		{buttons.length > 0 && <td data-label={BUTTONS()}><RowButtons buttons={buttons} panels={x.panels} press={press(x)} part="buttons" confirm={confirm} /></td>}
	</>;
}

// under a table's row: a panel, what a button said, a question
export function Below({ x, row, span, confirm }: { x: ListExtras; row: RowKeys; span: number; confirm: Confirm }) {
	const buttons = x.buttons(row);
	if (!buttons.some(b => x.panels.view(b.key) || x.panels.said(b.key).length || confirm.asking === b.key)) return null;
	return <tr><td colSpan={span + x.columns().length + 1}><RowButtons buttons={buttons} panels={x.panels} press={press(x)} part="below" confirm={confirm} /></td></tr>;
}

// in a row that isn't a table's
export function Inline({ x, row }: { x: ListExtras; row: RowKeys }) {
	const cells = x.cells(row);
	const columns = x.columns();
	return <>
		{columns.length > 0 && <p class="muted small">{columns.map((c, i) => <span key={c.key}>{i > 0 && ' · '}{c.header}: {cells[c.key]}</span>)}</p>}
		<RowButtons buttons={x.buttons(row)} panels={x.panels} press={press(x)} />
	</>;
}

export function Notes({ x }: { x: ListExtras }) {
	const said = x.said();
	return <>{said.map((s, i) => <p key={i} class={s.error ? 'error small' : 'muted small'} data-state={s.error ? 'bad' : undefined} role="status">{s.text}</p>)}</>;
}

// buttons above a page
export function PageButtons({ x }: { x: ListExtras }) {
	const buttons = x.buttons();
	return <>
		{buttons.length > 0 && <section class="card page-buttons"><RowButtons buttons={buttons} panels={x.panels} press={press(x)} /></section>}
		<Notes x={x} />
	</>;
}
