// What packages add to a built-in screen's list, as the screens take it:
// a hook and a few pieces that draw nothing until the list has something
// for them (core's views/slot-hook.ts); what they draw comes with
// list-extras.tsx, loaded only then.

import { type Column, type ExtrasEnv, listExtrasHook, type ListExtras, type ListSlots, type RowKeys } from '@sewr/core';
import { useContext, useEffect } from 'preact/hooks';
import { useConfirm } from './confirm.tsx';
import { base, documentVisibility, Reachable } from './hooks.ts';
import type { ScreenProps } from './pages.ts';

const useListExtras = listExtrasHook(base);

export type Extras = { mod: typeof import('./list-extras.tsx'); x: ListExtras; confirm: ReturnType<typeof useConfirm<string>> } | undefined;

// a screen's list's (rows: as they are now, by its keys)
export function useExtras(props: Pick<ScreenProps, 'ubus' | 'ext' | 'onExpired'>, slots: ListSlots, rows: RowKeys[] | undefined, more: Pick<ExtrasEnv, 'own' | 'done'> = {}): Extras {
	const reachable = useContext(Reachable);
	// (a table's buttons and what's under them are two cells: one question)
	const confirm = useConfirm<string>();
	const got = useListExtras({
		ubus: props.ubus, ext: props.ext, onExpired: props.onExpired, host: location.hostname, visibility: documentVisibility, reachable, open: p => void (location.hash = `#${p}`), ...more,
	}, slots, rows, () => import('./list-extras.tsx'));
	// a question goes with its row
	const shown = rows?.map(r => JSON.stringify(r)).join('\n');
	useEffect(() => {
		const a = confirm.asking;
		if (a && rows && !rows.some(r => JSON.stringify(r) === a.slice(0, a.indexOf('\n')))) confirm.cancel();
	}, [shown]);
	return got && { ...got, confirm };
}

// a table's heads with the columns added (and the buttons' place)
export const extrasHeads = <K extends string>(columns: Column<K>[], e: Extras): Column<any>[] => (e ? e.mod.heads(columns, e.x) : columns);

export const ExtrasCells = ({ extras: e, row }: { extras: Extras; row: RowKeys }) => (e ? <e.mod.Cells x={e.x} row={row} confirm={e.confirm} /> : null);
export const ExtrasBelow = ({ extras: e, row, span }: { extras: Extras; row: RowKeys; span: number }) => (e ? <e.mod.Below x={e.x} row={row} span={span} confirm={e.confirm} /> : null);
export const ExtrasInline = ({ extras: e, row }: { extras: Extras; row: RowKeys }) => (e ? <e.mod.Inline x={e.x} row={row} /> : null);
export const ExtrasNotes = ({ extras: e }: { extras: Extras }) => (e ? <e.mod.Notes x={e.x} /> : null);
