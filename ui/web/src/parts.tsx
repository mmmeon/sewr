// Building blocks the screens share: the layout of what core's view
// models say (views/ there).

import { type Column, LOADING, leaseColumns, type LeaseRow, loadErrorText, NO_LEASES, NONE, type Section, sectionNote, t, type Tone } from '@sewr/core';
import { type ComponentChildren, Fragment } from 'preact';

// a view model's section as a card; frame: what's drawn above "Loading…"
// while its reply is on its way (a table's head)
export function Card<T>({ title, section, frame, children }: { title: string; section: Section<T>; frame?: ComponentChildren; children: (data: T) => ComponentChildren }) {
	const loading = section.status === 'loading';
	return (
		<section class="card" aria-busy={loading || undefined}>
			<h2>{title}</h2>
			{section.status === 'ok' ? children(section.data) : <>{loading && frame}<p class="muted">{sectionNote(section)}</p></>}
		</section>
	);
}

// A part laid out before its reply: its heading and frame (a table's
// head), "Loading…", busy until the screen draws it filled.
export function Pending({ title, children }: { title?: string; children?: ComponentChildren }) {
	return (
		<section class="card" aria-busy="true">
			{title && <h2>{title}</h2>}
			{children}
			<Loading />
		</section>
	);
}

// a page laid out before its data, or before its code: its first card's
// heading (the page's title, most pages' first card's), filled in place
export function PagePending({ title, children }: { title?: string; children?: ComponentChildren }) {
	return <main class="page"><Pending title={title} />{children}</main>;
}

// a table with no rows yet: its head, as the frame of a pending part
export const TableFrame = ({ columns }: { columns: Column<any>[] }) => <table class="stack"><Heads columns={columns} /></table>;

// a tone as the stylesheet's dot states
const dotState = { good: 'up', warn: 'warn', bad: 'bad', off: 'down' } as const;

export function Dot({ tone, label }: { tone: Tone; label: string }) {
	return <span class="dot" data-state={dotState[tone]} role="img" aria-label={label} title={label} />;
}

// a value that isn't there
export const None = () => <span class="muted" data-state="empty">{NONE}</span>;

// a table's header row, from a view model's columns (extra: a last one
// with a hidden label, e.g. for row actions)
export function Heads({ columns, extra, more }: { columns: Column<any>[]; extra?: string; more?: Column<any>[] }) {
	return (
		<thead><tr>
			{columns.map(c => <th key={c.key}>{c.header}</th>)}
			{extra && <th><span class="sr-only">{extra}</span></th>}
			{more?.map(c => <th key={c.key}>{c.header}</th>)}
		</tr></thead>
	);
}

// what the last load took (statsText)
export function Footer({ text }: { text: string }) {
	return <footer class="muted">{text}</footer>;
}

// a load error over the last data (or instead of it)
export function LoadError({ error }: { error?: string }) {
	return error ? <p class="error" data-state="bad" role="alert">{loadErrorText(error)}</p> : null;
}

// a page's data on its way
export function Loading() {
	return <p class="muted" data-loading>{LOADING()}</p>;
}

// DHCP leases; action: a last column, e.g. "make static"
export function LeaseTable({ rows, action, extra, after, below }: {
	rows: LeaseRow[]; action?: { label: string; cell: (l: LeaseRow) => ComponentChildren };
	// what packages add: its heads, a row's cells, what's under a row
	extra?: Column<any>[]; after?: (l: LeaseRow) => ComponentChildren; below?: (l: LeaseRow) => ComponentChildren;
}) {
	if (!rows.length) return <p class="muted" data-state="empty">{NO_LEASES()}</p>;
	return (
		<table class="stack">
			<Heads columns={leaseColumns} extra={action?.label} more={extra} />
			<tbody>
				{rows.map(l => <Fragment key={l.key}>
					<tr>
						<td data-label={t('sewr.core.common.host', 'Host')}>{l.host ?? <None />}</td>
						<td data-label={t('sewr.core.common.address', 'Address')}>{l.cells.address}</td>
						<td data-label="MAC" class="mono">{l.cells.mac}</td>
						<td data-label={t('sewr.core.views.leases.expires', 'Expires')}>{l.cells.expires}</td>
						{action && <td data-label={action.label}>{action.cell(l)}</td>}
						{after?.(l)}
					</tr>
					{below?.(l)}
				</Fragment>)}
			</tbody>
		</table>
	);
}
