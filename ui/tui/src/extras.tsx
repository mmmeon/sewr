// What packages add to a built-in page's list, in the terminal (core's
// ListExtras, as the web's): a list's columns with its own, its buttons in
// a row opened with Enter, and what's said under it. Nothing happens, and
// nothing is asked, unless the list has something for the page.

import { type Column, type ExtrasEnv, listExtrasHook, type ListButton, type ListExtras, type ListSlots, Panels, type RowKeys, type ViewRow } from '@sewr/core';
import { useContext } from 'react';
import type { ReactNode } from 'react';
import { useButtonParts } from './action-panel.tsx';
import { columnsOf, type RowAction } from './cursor.tsx';
import type { RowParts } from './form.tsx';
import { base, Live } from './hooks.ts';
import { drawn } from './ink-text.tsx';
import type { Cell, Entry } from './items.tsx';
import { useKeys } from './keys.ts';
import type { ViewProps } from './parts.tsx';

const useListExtras = listExtrasHook(base);
const NO_PANELS = new Panels(undefined as never, '');
const COLUMN_MAX = 30;

export interface Extras {
	x?: ListExtras;
	columns: Column<string>[];
	buttons: boolean; // rows have some
	cells: (row: RowKeys) => Record<string, string>;
	parts: (row: RowKeys) => RowParts;
	said: () => { text: string; color?: string; dim?: boolean }[];
	reload: () => void;
}

// a page's list's (rows: as they are now, by its keys)
export function useExtras(props: Pick<ViewProps, 'ubus' | 'ext' | 'onExpired' | 'host' | 'width' | 'height'> & { open?: ViewProps['open'] }, slots: ListSlots, rows: RowKeys[] | undefined, more: Pick<ExtrasEnv, 'own' | 'done'> = {}): Extras {
	const reachable = useContext(Live);
	const got = useListExtras({
		ubus: props.ubus, ext: props.ext, onExpired: props.onExpired, host: props.host, reachable, open: props.open, ...more,
	}, slots, rows, async () => undefined);
	const { ask } = useKeys();
	const x = got?.x;
	const button = useButtonParts(x?.panels ?? NO_PANELS, ask, props, key => x?.hasRow(key) ?? true);
	return {
		x,
		columns: x?.columns() ?? [],
		buttons: !!x?.state.actions.length,
		cells: row => x?.cells(row) ?? {},
		parts: row => (x ? button<ListButton>(x.buttons(row), b => x.press(b)) : { lines: [], actions: [], fields: [] }),
		said: () => (x?.said() ?? []).map(s => ({ text: s.text, ...(s.error ? { color: 'red' } : { dim: true }) })),
		reload: () => void x?.reload(),
	};
}

// a page's buttons as entries, for a list of them
export const partsEntries = (key: string, p: RowParts): Entry[] => [
	...(p.lines ?? []).map((node: ReactNode, i): Entry => ({ key: `${key}-l${i}`, node: () => node })),
	...(p.actions ?? []).map((action: RowAction, i): Entry => ({ key: `${key}-a${i}`, action })),
	...(p.fields ?? []).map((f): Entry => ({ key: `${key}-${f.field.option}`, field: { field: f.field, value: f.value, set: f.set, readOnly: f.readOnly } })),
];

// rows with the columns added, as a table takes them
export const withCells = <R extends ViewRow<string>>(e: Extras, rows: R[], keys: (r: R) => RowKeys): R[] =>
	(e.columns.length ? rows.map(r => ({ ...r, cells: { ...r.cells, ...e.cells(keys(r)) } })) : rows);

// A list as rows to open (where it has buttons): headings over cells, each
// column as wide as its widest; own: a row's own buttons.
export function rowEntries<R extends ViewRow<string>>(key: string, e: Extras, rows: R[], columns: Column<string>[], keys: (r: R) => RowKeys, own?: (r: R) => RowAction[]): Entry[] {
	const all = [...columns, ...e.columns];
	const shown = withCells(e, rows, keys);
	const widths = all.map(c => Math.min(COLUMN_MAX, Math.max(columnsOf(c.header), ...shown.map(r => columnsOf(drawn(r.cells[c.key] ?? ''))))) + 2);
	const last = (cs: Cell[]) => cs.map((c, n) => (n === cs.length - 1 ? { ...c, width: undefined } : c));
	return [
		{ key: `${key}-head`, columns: last(all.map((c, n) => ({ text: c.header, width: widths[n], bold: true, dim: true }))) },
		...shown.map((r, i): Entry => {
			const p = e.parts(keys(rows[i]));
			return {
				key: `${key}-${r.key}`, row: {
					columns: last(all.map((c, n) => ({ text: r.cells[c.key] ?? '', width: widths[n] }))),
					lines: p.lines, actions: [...own?.(rows[i]) ?? [], ...p.actions ?? []],
					fields: (p.fields ?? []).map((f): Entry => ({ key: `${key}-${r.key}-${f.field.option}`, field: { field: f.field, value: f.value, set: f.set, readOnly: f.readOnly } })),
				},
			};
		}),
	];
}
