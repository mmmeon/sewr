// What packages add to a list on a built-in screen (a list's columns and
// buttons, list-slot.ts) or above a page (page.action), as both clients
// show it. It loads only once the router lists something for that screen
// (views/slot-hook.ts): the screen's own code has none of this, and a
// screen with nothing added makes no request more.
//
// The list itself never waits: its rows are the screen's, polled as ever.
// The columns' sources come in a request of their own (slot-sources.ts),
// after the check again (on a screen that hasn't its own), matched to the
// rows by a key, so one source costs one call however many rows there are;
// until it answers a cell says so, and if it fails the list is as it was
// with a line under it. A row's button is only ever pressed on a row
// that's on screen as of the list's last load: a row gone since closes its
// panel, a question left open finds it gone, and the value sent is the
// row's, checked against its key's type first (rowKeyError).

import type { Column } from './common.ts';
import type { ReachableSource, Visibility } from '../controllers.ts';
import { firstRowBy } from '../lookup.ts';
import { keyValue, type ListAction, type ListColumn, rowKeyError } from '../list-slot.ts';
import { type Action, addAgo, anyAllowed, callChecks, concreteCall, itemAgo, panelAction, type Row } from '../plugin-page.ts';
import { actionState, buttonOff, formValuesInCall } from '../reply.ts';
import type { Timers } from '../poll-chains.ts';
import { type Ubus } from '../client.ts';
import { type ExtShared, slotParts, type SlotList, SlotCheck } from './ext-recheck.ts';
import { type PanelAction, Panels, type PanelTarget, type Said } from './panels.ts';
import { cellText, sourceErrorText } from './plugin-page.ts';
import { sourceKey } from './slot-key.ts';
import { SlotSources, type SlotSourceState, type Wanted } from './slot-sources.ts';
import { t } from '../i18n.ts';
import { protect } from '../locale.ts';

// columns a list takes from packages: more wouldn't fit a phone or a terminal
export const LIST_COLUMNS = 4;
// what a button said of a row gone stays under the list this long
const GONE_SAID_S = 30;
const SWEEP_S = 5;
const CELL_LOADING = '…';
const CELL_NONE = '–';

// a row, by the list's keys
export type RowKeys = Record<string, string>;

interface Placed<V> {
	value: V;
	file: string;
}

interface State {
	columns: Placed<ListColumn>[];
	actions: Placed<ListAction>[];
	notes: string[]; // those left out, with why
	data: Record<string, SlotSourceState>;
}

export interface ListButton {
	key: string;
	action: PanelAction;
	disabled?: string;
	file: string;
	row: RowKeys;
	id: string; // the row's
}

export const rowIdOf = (row: RowKeys) => JSON.stringify(row);
// a button's key: its row's id first
const rowOfKey = (key: string) => key.slice(0, key.indexOf('\n'));
// a column's: two files may have one id
const columnKey = ({ value, file }: Placed<ListColumn>) => `+${file}/${value.id}`;

// which slots a screen's list has; only: which of their contributions (a page's)
export interface ListSlots {
	column?: string;
	action?: string;
	only?: (a: ListAction) => boolean;
}

export interface ExtrasOptions {
	host: string;
	visibility?: Visibility;
	reachable?: ReachableSource;
	timers?: Timers;
	onExpired?: () => void;
	open?: (path: string) => void; // a button that opens a page
	done?: () => void;             // a call went through: the screen's list again
	now?: () => number;            // epoch seconds
}

export class ListExtras extends SlotSources<State> {
	readonly panels: Panels;
	#slots: ListSlots;
	#opts: ExtrasOptions;
	#takes = 0;   // the latest list wins
	#ids?: Set<string>; // the rows on screen; undefined: no rows (a page's buttons)
	#check?: SlotCheck;
	#newer = '';
	#visible?: Set<string>;
	#went = new Map<string, number>(); // a key's said whose row went, and for how many sweeps
	#sweeps?: ReturnType<typeof setInterval>;
	#now = () => (this.#opts.now ?? (() => Math.floor(Date.now() / 1000)))();

	constructor(ubus: Ubus, slots: ListSlots, opts: ExtrasOptions) {
		super(ubus, { columns: [], actions: [], notes: [], data: {} }, opts);
		this.#slots = slots;
		this.#opts = opts;
		this.panels = new Panels(ubus, opts.host, opts.onExpired);
		this.panels.after = a => {
			void this.load(a.refresh.map(id => sourceKey(a.file ?? '', id)));
			opts.done?.();
		};
	}

	override start(): void {
		super.start();
		this.#sweeps ??= setInterval(this.#sweep, SWEEP_S * 1000);
	}

	override stop(): void {
		super.stop();
		clearInterval(this.#sweeps);
		this.#sweeps = undefined;
		this.panels.stop();
	}

	// A list this screen hasn't checked itself: asked again now, in a request
	// of its own, and what it says taken (the shell's as it is, if it fails).
	async shell(ext: ExtShared): Promise<void> {
		this.#newer = ext.newer;
		const slots = [this.#slots.column, this.#slots.action].filter((x): x is string => !!x);
		this.#check ??= new SlotCheck(this.ubus, slots, ext);
		this.#check.shell(ext);
		const asked = this.#check.ask();
		if (asked.calls.length) await this.ubus.batch(asked.calls).then(r => asked.take(r)).catch(() => undefined);
		await this.take(this.#check.state.list, ext.newer);
	}

	// The list as the screen has it now: its columns and buttons, as far as
	// the session may use them, and their sources loaded if those changed.
	async take(list: SlotList | null | undefined, newer = this.#newer): Promise<void> {
		const take = ++this.#takes;
		const { column, action, only } = this.#slots;
		const [cols, acts] = await Promise.all([
			slotParts<ListColumn>(column ?? '', column ? list : null, newer, []), slotParts<ListAction>(action ?? '', action ? list : null, newer, []),
		]);
		if (take !== this.#takes) return;
		const may = (c: Parameters<typeof concreteCall>[0]) => anyAllowed(list?.access, callChecks(concreteCall(c, {})));
		const placed = <V,>(s: { value: V; file?: string }): Placed<V> => ({ value: s.value, file: s.file! });
		// (a column's source the session may call; a button's call, a page's it may open)
		const columns = cols.shown.map(placed).filter(c => may(c.value.sources.get(c.value.source)!));
		const actions = acts.shown.map(placed).filter(a => (!only || only(a.value)) && may(a.value.action.call)
			&& (a.value.action.open === undefined || !!list?.visible?.has(a.value.action.open)));
		this.#visible = list?.visible;
		const wanted = new Map<string, Wanted>();
		const shown = columns.slice(0, LIST_COLUMNS);
		const ago = new Map<string, Set<string>>();
		for (const { value, file } of shown) addAgo(ago, sourceKey(file, value.source), itemAgo(value.item));
		for (const { value, file } of [...shown, ...actions]) for (const [id, source] of value.sources) if (may(source)) wanted.set(sourceKey(file, id), { file, source, inputs: {}, ago: ago.get(sourceKey(file, id)) });
		const over = columns.slice(LIST_COLUMNS);
		await this.give(wanted, {
			columns: shown, actions,
			notes: [...cols.notes, ...acts.notes, ...over.map(c => protect('state', t('sewr.core.views.list-extras.a_column_from_isn_t', 'A column from {file} isn\'t shown: a list takes {list_columns} from packages.', { file: c.file, list_columns: LIST_COLUMNS })))],
		});
	}

	// the rows on screen (ids: rowIdOf): a panel whose row went closes
	sync(ids: string[]): void {
		this.#ids = new Set(ids);
		this.panels.prune();
	}

	// what was said of a row gone goes in time, whether the list changes or not
	#sweep = () => {
		const gone = Object.keys(this.panels.state.said).filter(k => !this.hasRow(k));
		for (const k of this.#went.keys()) if (!gone.includes(k)) this.#went.delete(k);
		for (const k of gone) this.#went.set(k, (this.#went.get(k) ?? 0) + 1);
		const old = gone.filter(k => this.#went.get(k)! * SWEEP_S > GONE_SAID_S);
		this.panels.forget(old);
		old.forEach(k => this.#went.delete(k));
	};

	// whether a row's on screen (no rows to go by: yes)
	hasRow = (key: string): boolean => !this.#ids || this.#ids.has(rowOfKey(key));

	// --- the columns

	columns(): Column<string>[] {
		return this.#shownColumns().map(p => ({ key: columnKey(p), header: p.value.item.label }));
	}

	#shownColumns = () => this.state.columns.filter(({ value: c, file }) => !this.state.data[sourceKey(file, c.source)]?.denied);

	#rowOf({ value: c }: Placed<ListColumn>, st: SlotSourceState, v: string | undefined): Row | undefined {
		// (the first of a value, as a status's)
		const map = firstRowBy(st.rows!, `${c.by}\n${c.type}`, r => (r[c.by] ? keyValue(c.type, r[c.by]) : undefined));
		return v ? map.get(keyValue(c.type, v)) : undefined;
	}

	// a row's values in the columns, by Column key
	cells(row: RowKeys): Record<string, string> {
		return Object.fromEntries(this.#shownColumns().map(p => {
			const st = this.state.data[sourceKey(p.file, p.value.source)];
			if (!st?.rows) return [columnKey(p), st?.error ? CELL_NONE : CELL_LOADING];
			const r = this.#rowOf(p, st, row[p.value.match]);
			const shown = r ? cellText(p.value.item, r) : { main: p.value.item.empty };
			return [columnKey(p), [shown.main ?? CELL_NONE, shown.sub].filter(Boolean).join(' · ')];
		}));
	}

	// what's said under the list: those left out, a column that failed, what a
	// button said of a row that went
	said(): Said[] {
		const failed = [...new Set(this.#shownColumns().flatMap(({ value: c, file }) => {
			const e = this.state.data[sourceKey(file, c.source)]?.error;
			return e ? [`${c.item.label}: ${sourceErrorText(e)}`] : [];
		}))];
		const gone = Object.entries(this.panels.state.said).filter(([k]) => !this.hasRow(k)).flatMap(([, s]) => s);
		return [...this.state.notes.map(text => ({ text })), ...failed.map(text => ({ text, error: true })), ...gone];
	}

	// --- the buttons

	#off(a: Action, file: string) {
		return buttonOff(a, actionState(a, s => this.rows(file, s), this.#now()));
	}

	// why a button drawn a moment ago can't be pressed now
	#stateOf(b: ListButton) {
		const part = this.state.actions.find(x => x.file === b.file && x.value.id === b.action.id);
		return part ? this.#off(part.value.action, part.file) : undefined;
	}

	// a row's (none on a page's buttons: {})
	buttons(row: RowKeys = {}): ListButton[] {
		const id = rowIdOf(row);
		return this.state.actions.map(({ value: a, file }): ListButton => {
			const disabled = this.#off(a.action, file);
			return { key: `${id}\n${file}/${a.id}`, action: { ...panelAction(a.id, a.action), file }, file, row, id, ...(disabled ? { disabled } : {}) };
		});
	}

	// a button pressed, as the last loads say now: a page opened, or its panel or call
	press(b: ListButton): void {
		if (b.disabled || this.#stateOf(b)) return;
		if (b.action.open !== undefined) {
			if (this.#visible?.has(b.action.open)) this.#opts.open?.(b.action.open);
			return;
		}
		const part = this.state.actions.find(x => x.file === b.file && x.value.id === b.action.id);
		if (!part) return;
		const { types } = part.value, there = () => !this.#ids || this.#ids.has(b.id);
		// a panel's default from the row: only what its key's type takes
		const fine = Object.fromEntries(Object.entries(b.row).filter(([k, v]) => !types[k] || !rowKeyError(types[k], v)));
		// (what's said of rows gone is let go with the next press)
		this.panels.forget(Object.keys(this.panels.state.said).filter(k => !this.hasRow(k)));
		const target: PanelTarget = {
			row: fine, there,
			values: fields => {
				if (!there()) return undefined;
				const off = this.#stateOf(b);
				if (off) return { error: off };
				// what the call takes of the row is what a plugin's asked to act on
				for (const v of formValuesInCall(b.action.call)) if ('row' in v) {
					const bad = rowKeyError(types[v.row], b.row[v.row]);
					if (bad) return { error: t('sewr.core.views.list-extras.not_sent', '{row}: {bad}: not sent', { row: v.row, bad }) };
				}
				return { row: b.row, fields };
			},
		};
		this.panels.open(b.key, b.action, target);
	}
}
