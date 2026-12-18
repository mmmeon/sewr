// Startup as both clients show it: what the page says about the init
// scripts, how a script's state reads, what an action asks first, and the
// actions themselves (ServiceActions: one at a time, what it did).

import { CANCEL, PageActions, type PageOn, SAVING } from '../page-actions.ts';
import {
	type ActionRisk, actionRisk, loadRcLocal, loadStartupOrder, newScriptRisk, orderError, orderRisk, type RcLocal, rcLocalError, rcLocalErrors, rcLocalNote, rcLocalText, saveRcLocal,
	pendingText, type ScriptOrder, serviceAction, type ServiceAction, serviceError, serviceOrderText, type Service, setServiceOrder, startupOrderError, useNewScript,
} from '../services.ts';
import { type ApplyState, type Ubus } from '../client.ts';
import type { Client, Tone } from './common.ts';
import { perLocaleList, t } from '../i18n.ts';
import { around } from './common.ts';
import { aside, protect } from '../locale.ts';
import { sentences } from '../sentences.ts';

// what packages add to the list (views/list-extras.ts)
export const SERVICES_LIST = { column: 'services.column', action: 'services.action' };

export const STARTUP_NOTE = () => sentences(aside('explain', t('sewr.core.views.services.explain.startup_note', 'The init scripts in /etc/init.d: enabled ones start when the router starts, by their start order (lowest first), and stop by their stop order.')), protect('warning', t('sewr.core.views.services.actions_at_once', 'Actions take effect at once; nothing is staged or undone.')));
export const STARTUP_ORDER_NOTE = () => aside('explain', t('sewr.core.views.services.explain.script_order_editable_note', 'The order is the script\'s own: its START= and STOP= lines, and its S## and K## links in /etc/rc.d. It can be changed here where the script has a plain START= or STOP= line at its top; other scripts keep theirs.'));
export const SORT_LABEL = () => t('sewr.core.views.services.sort_label', 'Order');
export const servicesLoadErrorText = (error: string) => t('sewr.core.views.services.can_t_list_the_services', 'Can\'t list the services: {error}', { error });

// how a script is: running or not (procd services only), and whether it starts at boot
export function serviceStateView(s: Service): { running?: { text: string; label: string; tone: Tone }; boot: string; enabled: boolean; order?: string } {
	return {
		...(s.running !== undefined ? { running: s.running ? { text: t('sewr.core.views.services.running', 'running'), label: t('sewr.core.views.services.running', 'running'), tone: 'good' as const } : { text: t('sewr.core.views.services.stopped', 'stopped'), label: t('sewr.core.common.not_running', 'not running'), tone: 'off' as const } } : {}),
		boot: s.held ? t('sewr.core.views.services.held_script', 'the package\'s new {name} script, not in use', { name: s.held })
			: !s.enabled ? t('sewr.core.views.services.disabled', 'disabled') : s.start !== undefined ? t('sewr.core.views.services.starts_at_boot_order', 'starts at boot ({order})', { order: s.start }) : t('sewr.core.views.services.starts_at_boot', 'starts at boot'),
		enabled: s.enabled,
		order: serviceOrderText(s),
	};
}

export interface Question { label: string; ask: string; detail: string; strong: boolean }

// a question from what it's about and what it means (undefined: not asked)
const question = (label: string, risk: ActionRisk): Question | undefined => (risk.ask ? { label, ask: t('sewr.core.common.action_now', '{label} now?', { label }), detail: risk.text ?? '', strong: !!risk.strong } : undefined);

// what's asked before an action (undefined: it's done at once)
// (apply: the session's view of the apply on the router)
export function serviceActionQuestion(name: string, action: ServiceAction, client: Client, apply?: ApplyState): Question | undefined {
	return question(protect('confirm', t('sewr.core.views.services.action_label', '{action, select, start {Start {name}} stop {Stop {name}} restart {Restart {name}} reload {Reload {name}} enable {Enable {name}} other {Disable {name}}}', { action, name })), actionRisk(name, action, client, apply));
}

// what an action did, said of a service
const done = (name: string, action: ServiceAction) => protect('state', t('sewr.core.views.services.action_done', '{name} {action, select, start {started} stop {stopped} restart {restarted} reload {reloaded} enable {enabled} other {disabled}}.', { name, action }));

interface State {
	busy?: { name: string; action: ServiceAction }; // the action under way
	result?: { ok: boolean; text: string; name: string }; // what the last one did
}

// Acts on a script at once (rpcd's rc), one action at a time, and keeps
// what it did; then the list loads again (on.done).
export class ServiceActions extends PageActions<State, PageOn & { done: () => Promise<unknown> | void }> {
	constructor(ubus: Ubus, on?: PageOn & { done: () => Promise<unknown> | void }) {
		super(ubus, {}, on);
	}

	clear(): void {
		if (this.state.result) this.set({ result: undefined });
	}

	async run(name: string, action: ServiceAction): Promise<void> {
		if (this.state.busy) return;
		this.set({ busy: { name, action }, result: undefined });
		const ok = await this.guard(async () => {
			const r = await serviceAction(this.ubus, name, action);
			this.set({
				busy: undefined,
				result: { ok: true, name, text: r === 'done' ? done(name, action) : t('sewr.core.views.services.the_router_didn_t_answer', '{name}: the router didn\'t answer in time (it may still be busy with it); the list shows how it is now.', { name }) },
			});
		}, e => ({ busy: undefined, result: { ok: false, name, text: t('sewr.core.views.services.couldn_t', '{action, select, start {Couldn\'t start {name}: {error}} stop {Couldn\'t stop {name}: {error}} restart {Couldn\'t restart {name}: {error}} reload {Couldn\'t reload {name}: {error}} enable {Couldn\'t enable {name}: {error}} other {Couldn\'t disable {name}: {error}}}', { action, name, error: serviceError(e) }) } }), { busy: undefined });
		if (this.stopped || (!ok && !this.state.result)) return;
		await this.on.done();
	}
}

// --- the start and stop order

export const ORDER_WORDS = {
	get change() { return t('sewr.core.views.services.order_words.change', 'Change order'); },
	get start() { return t('sewr.core.views.services.order_words.start', 'Start order'); },
	get stop() { return t('sewr.core.views.services.order_words.stop', 'Stop order'); },
	get save() { return t('sewr.core.views.services.order_words.save', 'Save order'); },
	get saving() { return SAVING(); },
	get cancel() { return CANCEL(); },
	get setBack() { return t('sewr.core.views.services.order_words.set_back', 'Set back to the package\'s order'); },
	get useKeeping() { return t('sewr.core.views.services.order_words.use_keeping', 'Use the new script, keeping the order'); },
	get usePackage() { return t('sewr.core.views.services.order_words.use_package', 'Use the new script with the package\'s order'); },
	get unchanged() { return protect('state', t('sewr.core.common.no_change', 'No change.')); },
};
export const orderTitleText = (name: string) => t('sewr.core.views.services.order_title', 'Order of {name}', { name });
export const changeOrderLabel = (name: string) => t('sewr.core.views.services.change_order_label', 'Change the order of {name}', { name });
export const orderLoadErrorText = (error: string) => t('sewr.core.views.services.can_t_tell_which_scripts_order_can_change', 'Can\'t tell which scripts\' order can change: {error}', { error });

// a number as the script has it (two digits)
const two = (n: number | undefined) => (n === undefined ? '' : String(n).padStart(2, '0'));

// the package's numbers, where they differ from the script's now
const packageText = (p: { start?: number; stop?: number }) => protect('state', t('sewr.core.views.services.order_changed_here_package', '{which, select, both {Its order was changed here: the package\'s is start {start} and stop {stop}.} start {Its order was changed here: the package\'s is start {start}.} other {Its order was changed here: the package\'s is stop {stop}.}}', {
	which: p.start !== undefined && p.stop !== undefined ? 'both' : p.start !== undefined ? 'start' : 'stop', start: two(p.start), stop: two(p.stop),
}));

// What the page offers for a script's order, from rc list's row and
// startup's: whether it can change (either line), the package's numbers
// to set back to (in words), and the package's new script waiting.
export function orderView(s: Service, o: ScriptOrder | undefined): { editable: boolean; package?: { text: string; order: { start?: number; stop?: number } }; pending?: string } {
	if (!o || s.held) return { editable: false };
	return {
		editable: o.startLine || o.stopLine,
		...(o.package ? { package: { text: packageText(o.package), order: o.package } } : {}),
		...(o.pending ? { pending: pendingText(s.name) } : {}),
	};
}

// the numbers a save changes
export interface OrderChange { start?: number; stop?: number }

export interface OrderDraft {
	name: string;
	start: string; // as typed
	stop: string;
}

// What the form says and checks: what's wrong with the numbers typed
// (only those whose line can change), the ones that differ from the
// script's now, and a number the list shows whose line can't change.
export function orderDraftView(s: Service, o: ScriptOrder, d: OrderDraft): { start?: string; stop?: string; change: { start?: number; stop?: number }; ok: boolean; fixed?: string } {
	const start = o.startLine ? orderError(d.start) : undefined;
	const stop = o.stopLine ? orderError(d.stop) : undefined;
	const change: { start?: number; stop?: number } = {};
	if (o.startLine && !start && Number(d.start.trim()) !== s.start) change.start = Number(d.start.trim());
	if (o.stopLine && !stop && Number(d.stop.trim()) !== s.stop) change.stop = Number(d.stop.trim());
	const fixed = !o.stopLine && s.stop !== undefined ? 'STOP' : !o.startLine && s.start !== undefined ? 'START' : undefined;
	return {
		...(start ? { start } : {}), ...(stop ? { stop } : {}), change, ok: !start && !stop,
		...(fixed ? { fixed: protect('state', t('sewr.core.views.services.order_line_fixed', '{option, select, STOP {Its stop order ({order}) can\'t be changed here: the script has no plain STOP= line at its top, or sets it elsewhere too.} other {Its start order ({order}) can\'t be changed here: the script has no plain START= line at its top, or sets it elsewhere too.}}', { option: fixed, order: two(fixed === 'STOP' ? s.stop : s.start) })) } : {}),
	};
}

const orderSet = (name: string, enabled: boolean) => protect('state', t('sewr.core.views.services.order_set', '{enabled, select, yes {Order set: {name} takes its new place at the next boot.} other {Order set: {name} is disabled, and takes its new place once it\'s enabled.}}', { name, enabled: enabled ? 'yes' : 'no' }));
const newScriptIn = (name: string, kept: boolean) => sentences(
	protect('state', t('sewr.core.views.services.new_script_in_place', '{kept, select, yes {The new {name} script is in place, with your order.} other {The new {name} script is in place, with the package\'s order.}}', { name, kept: kept ? 'yes' : 'no' })),
	protect('warning', t('sewr.core.views.services.old_script_runs_until_restart', 'If it\'s running, it runs the old script until it or the router restarts.')));
const replacedAt = (path: string) => protect('state', t('sewr.core.views.services.replaced_kept_at', 'The script it replaced is kept at {path}, readable by root only.', { path }));
const useNewLabel = (name: string) => protect('confirm', t('sewr.core.views.services.use_new_label', 'Use the new {name} script', { name }));

type OrderWork = 'order' | 'back' | 'keep' | 'package';

interface OrderState {
	orders?: Record<string, ScriptOrder>; // startup's, by name
	loadError?: string;
	draft?: OrderDraft;                    // the order being changed
	busy?: { name: string; work: OrderWork }; // until the list and startup are read again
	result?: { ok: boolean; text: string; name: string };
}

// The order of the scripts whose lines can change: startup read, a new
// order typed and saved (one script at a time; asked first where core
// says so: save refuses that unless confirmed), the package's set back,
// and the package's new script put in place (asked first likewise); then
// the list loads again (on.done) and startup with it.
export class StartupOrder extends PageActions<OrderState, PageOn & { done: () => Promise<unknown> | void }> {
	readonly #client: Client;

	constructor(ubus: Ubus, client: Client, on?: PageOn & { done: () => Promise<unknown> | void }) {
		super(ubus, {}, on);
		this.#client = client;
	}

	// startup again; a draft whose script it no longer has goes
	load = async (): Promise<void> => {
		await this.guard(async () => {
			const orders = await loadStartupOrder(this.ubus);
			const d = this.state.draft;
			this.set({ orders, loadError: undefined, ...(d && !orders[d.name] ? { draft: undefined } : {}) });
		}, e => ({ loadError: startupOrderError(e) }));
	};

	order = (name: string): ScriptOrder | undefined => this.state.orders?.[name];

	edit = (s: Service): void => {
		if (this.state.busy || this.state.draft || !this.order(s.name)) return;
		this.set({ draft: { name: s.name, start: two(s.start), stop: two(s.stop) }, result: undefined });
	};

	setStart = (v: string): void => this.#draft({ start: v });
	setStop = (v: string): void => this.#draft({ stop: v });
	cancel = (): void => this.set({ draft: undefined });
	clear = (): void => {
		if (this.state.result) this.set({ result: undefined });
	};

	#draft(part: Partial<OrderDraft>): void {
		const d = this.state.draft;
		if (d) this.set({ draft: { ...d, ...part }, result: undefined });
	}

	// the draft as it is now, for s: its view (undefined: no draft for s)
	draftView = (s: Service) => {
		const d = this.state.draft, o = this.order(s.name);
		return d && o && d.name === s.name ? orderDraftView(s, o, d) : undefined;
	};

	// what's asked before the draft for s is saved, as it is now
	// (undefined: saved at once: nothing to change, or nothing to ask)
	// (with the change it asks about: what save takes as its confirmation)
	question = (s: Service): (Question & { change: OrderChange }) | undefined => {
		const v = this.draftView(s);
		if (!v?.ok || (v.change.start === undefined && v.change.stop === undefined)) return undefined;
		const q = question(changeOrderLabel(s.name), orderRisk(s.name, this.#client));
		return q && { ...q, change: v.change };
	};

	// what's asked before name's new script is put in place
	newScriptQuestion = (name: string): Question | undefined => question(useNewLabel(name), newScriptRisk(name, this.#client));

	// The draft as it is: wrong numbers (none sent), no change (said), a
	// change that's asked first and not confirmed (refused: confirmed is
	// the change the question asked about, and must be the draft's still),
	// or the new ones.
	save = async (s: Service, confirmed?: OrderChange): Promise<void> => {
		const { draft: d, busy } = this.state;
		const v = this.draftView(s);
		if (busy || !d || !v?.ok) return;
		if (v.change.start === undefined && v.change.stop === undefined) return this.set({ draft: undefined, result: { ok: true, name: s.name, text: ORDER_WORDS.unchanged } });
		if (this.question(s) && !(confirmed && confirmed.start === v.change.start && confirmed.stop === v.change.stop)) return;
		await this.#run(s.name, 'order', async () => {
			const r = await setServiceOrder(this.ubus, s.name, v.change);
			return r.changed ? orderSet(s.name, r.enabled) : ORDER_WORDS.unchanged;
		});
	};

	setBack = async (s: Service): Promise<void> => {
		const pkg = this.order(s.name)?.package;
		if (this.state.busy || this.state.draft || !pkg) return;
		await this.#run(s.name, 'back', async () => {
			const r = await setServiceOrder(this.ubus, s.name, pkg);
			return r.changed ? orderSet(s.name, r.enabled) : ORDER_WORDS.unchanged;
		});
	};

	useNew = async (name: string, keepOrder: boolean, confirmed = false): Promise<void> => {
		if (this.state.busy || this.state.draft || !this.order(name)?.pending) return;
		if (this.newScriptQuestion(name) && !confirmed) return;
		await this.#run(name, keepOrder ? 'keep' : 'package', async () => {
			const r = await useNewScript(this.ubus, name, keepOrder);
			return [newScriptIn(name, r.kept), r.replaced ? replacedAt(r.replaced) : ''].filter(Boolean).join(' ');
		});
	};

	// busy until the list and startup are read again, so what was done
	// isn't offered (and done) again meanwhile; a draft of another script stays
	async #run(name: string, work: OrderWork, fn: () => Promise<string>): Promise<void> {
		this.set({ busy: { name, work }, result: undefined });
		const ownDraft = () => (this.state.draft?.name === name ? { draft: undefined } : {});
		const ok = await this.guard(async () => {
			const text = await fn();
			this.set({ ...ownDraft(), result: { ok: true, name, text } });
		}, e => {
			const error = startupOrderError(e);
			return {
				busy: undefined, result: {
					ok: false, name, text: work === 'keep' || work === 'package'
						? t('sewr.core.views.services.couldn_t_use_new_script', 'Couldn\'t put the new {name} script in place: {error}', { name, error })
						: t('sewr.core.views.services.couldn_t_change_order', 'Couldn\'t change the order of {name}: {error}', { name, error }),
				},
			};
		}, { busy: undefined });
		if (!ok) return;
		try {
			if (!this.stopped) await Promise.all([this.load(), this.on.done()]);
		} finally {
			this.set({ busy: undefined });
		}
	}
}

// --- /etc/rc.local

export const RC_LOCAL_TITLE = () => t('sewr.core.views.services.rc_local_title', 'Local startup (/etc/rc.local)');
export const RC_LOCAL_INTRO = perLocaleList(() => around(user => sentences(aside('explain', t('sewr.core.views.services.explain.rc_local_intro', 'Shell commands run {user} at the end of every boot (by /etc/init.d/done).', { user })), aside('hint', t('sewr.core.views.services.hint.rc_local_exit', 'Put them before \'exit 0\'.')), protect('warning', t('sewr.core.views.services.rc_local_saved_at_once', 'Saved at once; they run at the next boot.'))), t('sewr.core.common.as_root', 'as root')));
export const RC_LOCAL_WORDS = { get save() { return t('sewr.core.common.save', 'Save'); }, get saving() { return t('sewr.core.common.saving', 'Saving…'); }, get undo() { return t('sewr.core.common.undo_changes', 'Undo changes'); }, get saved() { return protect('state', t('sewr.core.views.services.rc_local_words.saved', 'Saved. It runs at the next boot.')); }, get unchanged() { return protect('state', t('sewr.core.common.no_change', 'No change.')); }, get label() { return '/etc/rc.local'; } };
export const rcLocalLoadErrorText = (error: string) => t('sewr.core.views.services.can_t_read_etc_rc', 'Can\'t read /etc/rc.local: {error}', { error });
export const RC_LOCAL_UNREADABLE = () => protect('error', t('sewr.core.views.services.rc_local_unreadable', 'Can\'t read /etc/rc.local (not a file, or too long for this page).'));
export const rcLocalTooLongText = (max: number) => protect('error', t('sewr.core.common.file_too_long_kib', 'Too long: at most {kib} KiB', { kib: max / 1024 }));

// what's wrong with the text as edited, a note on it, and whether it's
// changed from what the router has (as it would be written)
export function rcLocalView(f: RcLocal, text: string) {
	const errors = rcLocalErrors(text, f.text);
	const out = rcLocalText(text);
	return {
		errors,
		tooLong: new TextEncoder().encode(out).length > f.max,
		dirty: out !== f.text,
		note: errors.length ? undefined : rcLocalNote(text),
	};
}

interface RcState {
	file?: RcLocal;
	text: string;            // as edited
	loadError?: string;
	busy: boolean;
	result?: { ok: boolean; text: string };
}

// rc.local: loaded, edited and saved (only if it's still as loaded).
export class RcLocalEditor extends PageActions<RcState> {
	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { text: '', busy: false }, on);
	}

	load = async (): Promise<void> => {
		await this.guard(async () => {
			const file = await loadRcLocal(this.ubus);
			this.set({ file, text: file.text, loadError: undefined, result: undefined });
		}, e => ({ loadError: rcLocalError(e) }));
	};

	edit = (text: string): void => this.set({ text, result: undefined });
	undo = (): void => this.edit(this.state.file?.text ?? '');

	save = async (): Promise<void> => {
		const { file, text, busy } = this.state;
		if (!file || busy || file.unreadable) return;
		const v = rcLocalView(file, text);
		if (v.errors.length || v.tooLong) return;
		if (!v.dirty) return this.set({ result: { ok: true, text: RC_LOCAL_WORDS.unchanged } });
		this.set({ busy: true, result: undefined });
		await this.guard(async () => {
			const r = await saveRcLocal(this.ubus, file, text);
			this.set({ file: { ...file, text: r.text, version: r.version, exists: true }, text: r.text, busy: false, result: { ok: true, text: RC_LOCAL_WORDS.saved } });
		}, e => ({ busy: false, result: { ok: false, text: t('sewr.core.common.couldnt_save', 'Couldn\'t save: {error}', { error: rcLocalError(e) }) } }), { busy: false });
	};
}
