// What a built-in screen does about what packages add to it: its own code
// has none of it. Only when the list names something for its slots does the
// client's module (load) come, with core's controller; on a router with
// nothing for them there's no module, no request, no render more. Small: a
// screen's chunk carries it.

import type { ReachableSource, Visibility } from '../controllers.ts';
import type { BaseHooks } from '../hooks.ts';
import { type Ubus } from '../client.ts';
import type { ExtShared, SlotList } from './ext-recheck.ts';
import type { ExtrasOptions, ListExtras, ListSlots, RowKeys } from './list-extras.ts';
import type { ListAction } from '../list-slot.ts';
import type { SlotSources, Wanted } from './slot-sources.ts';

// whether a list has anything for a screen's slots
export const hasSlots = (list: SlotList | null | undefined, { column, action, only }: ListSlots) => !!list?.ext.definitions.some(d => d.contributions.some(c =>
	!c.left && (c.slot === column || (c.slot === action && (!only || (!!c.value && only(c.value as ListAction)))))));

// the page.action slot's on a built-in page
export const pageSlots = (path: string): ListSlots => ({ action: 'page.action', only: a => a.page === path });

export interface ExtrasEnv extends Pick<ExtrasOptions, 'host' | 'visibility' | 'reachable' | 'onExpired' | 'open' | 'done'> {
	ubus: Ubus;
	ext: ExtShared;
	own?: SlotList | null; // the screen's own check's list, if it has one
}

export function listExtrasHook({ useController, useEffect, useLatest, useState, useStore }: Pick<BaseHooks, 'useController' | 'useEffect' | 'useLatest' | 'useState' | 'useStore'>) {
	// rows: the list's as they are now, by its keys (undefined: not loaded
	// yet, or a page's buttons: no rows to go by)
	return function useListExtras<M>(env: ExtrasEnv, slots: ListSlots, rows: RowKeys[] | undefined, load: () => Promise<M>): { mod: M; x: ListExtras } | undefined {
		const list = env.own !== undefined ? env.own : env.ext.list;
		const wanted = hasSlots(list, slots);
		const [mods, setMods] = useState<{ core: typeof import('./list-extras.ts'); ui: M } | undefined>(undefined);
		useEffect(() => {
			let on = true;
			if (wanted && !mods) Promise.all([import('./list-extras.ts'), load()]).then(([core, ui]) => on && setMods({ core, ui }), e => on && env.ext.failed?.(e));
			return () => {
				on = false;
			};
		}, [wanted]);
		const latest = useLatest(env);
		const made = useController<ListExtras | typeof IDLE>(() => (mods ? new mods.core.ListExtras(env.ubus, slots, {
			host: env.host, visibility: env.visibility, reachable: env.reachable, onExpired: () => latest.current.onExpired?.(), open: p => latest.current.open?.(p), done: () => latest.current.done?.(),
		}) : IDLE), [mods, env.ubus]);
		const x = made === IDLE ? undefined : made as ListExtras;
		useEffect(() => {
			if (!x) return;
			if (env.own !== undefined) void x.take(env.own, env.ext.newer);
			else void x.shell(env.ext);
		}, [x, list]);
		const ids = rows && mods ? rows.map(mods.core.rowIdOf) : undefined;
		useEffect(() => {
			if (x && ids) x.sync(ids);
		}, [x, ids?.join('\n')]);
		useStore<unknown>(made);
		useStore<unknown>(x?.panels ?? IDLE);
		return mods && x ? { mod: mods.ui, x } : undefined;
	};
}

const IDLE = { start() {}, stop() {}, getState: () => undefined, subscribe: () => () => {} };

// A form's slots' sources (a protocol's buttons' needs, choices from a
// source): loaded while the screen is, read through the form's context
// (recheck: they came, a form's choices with them).
export function slotSourcesHook({ useController, useEffect, useState, useStore }: Pick<BaseHooks, 'useController' | 'useEffect' | 'useState' | 'useStore'>) {
	return function useSlotSources(ubus: Ubus, wanted: Map<string, Wanted>, opts: { visibility?: Visibility; reachable?: ReachableSource }, failed?: (e: unknown) => void, recheck?: () => void): SlotSources | undefined {
		const [mod, setMod] = useState<typeof import('./slot-sources.ts') | undefined>(undefined);
		const any = wanted.size > 0;
		useEffect(() => {
			let on = true;
			if (any && !mod) import('./slot-sources.ts').then(m => on && setMod(() => m), e => on && failed?.(e));
			return () => {
				on = false;
			};
		}, [any]);
		const made = useController<SlotSources | typeof IDLE>(() => (mod ? new mod.SlotSources(ubus, { data: {} }, opts) : IDLE), [mod, ubus]);
		const s = made === IDLE ? undefined : made as SlotSources;
		const asked = [...wanted.keys()].join('\n');
		useEffect(() => {
			if (s) void s.give(wanted);
		}, [s, asked]);
		const data = useStore<unknown>(made);
		useEffect(() => recheck?.(), [data]);
		return s;
	};
}
