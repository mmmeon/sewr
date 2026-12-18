// A row's or a page's button, the same in both clients and wherever it is
// (Interfaces' rows: proto-actions.ts; a list's: list-extras.ts; a page's):
// its panel (the fields asked before the call), the call with the values
// put in, and what its reply does: a `fill` the target's to take, a `show`
// held for the panel (its text, a file name, a QR code) until it's closed;
// a button with neither says how it went (its `done`, its `exit`) and goes.
// Nothing here knows where the button is: that's its target.

import { validators } from '../form.ts';
import type { Action, CallSpec, PanelField } from '../plugin-page.ts';
import { bareHost, byteLength, CALL_MAX, closed, callWith, type CallValues, execOutcome, messages, notSent, panelText, readShow, type Show, splitList } from '../reply.ts';
import { isObj, own, shownText } from '../format-value.ts';
import { isSessionGone, Store, uciList, type Ubus, UbusError, type UciValue } from '../client.ts';
import { demoText, errorText } from '../errors.ts';
import { t } from '../i18n.ts';
import { inSentence, protect } from '../locale.ts';
import { aside } from '../locale.ts';
import { sentences } from '../sentences.ts';

export const SAVE_FIRST = () => protect('state', t('sewr.core.views.panels.save_first', 'Save first: it reads the settings as saved'));
export const LIST_HELP = () => aside('hint', t('sewr.core.views.panels.hint.list_help', 'Entries between commas or spaces.'));
// a panel field's help, a list's with how to type its entries after it
export const panelFieldHelp = (f: Pick<PanelField, 'type' | 'help'>) => (f.type === 'list' ? sentences(closed(f.help ?? ''), LIST_HELP()) : f.help);
export const ASKING = () => protect('state', t('sewr.core.common.asking_router', 'Asking the router…'));
export const ROW_GONE = () => protect('error', t('sewr.core.views.panels.row_gone', 'The row isn\'t there any more.'));
// what a fill took nothing from says
export const nothingTaken = (lines: string[]): Said[] => [{ text: t('sewr.core.views.panels.nothing_was_taken_from_it', 'Nothing was taken from it:'), error: true }, ...lines.map(text => ({ text, error: true }))];

export interface Said {
	text: string;
	error?: boolean;
}

// a button as a panel makes its call
export interface PanelAction {
	id: string;
	label: string;
	reply?: 'fill' | 'show';
	secret: boolean;
	fields: PanelField[];
	call: CallSpec;          // with form values ({ row }, { parent }, { field }) to put in
	confirm?: string;
	done?: string;
	exit: Record<string, string>;
	refresh: string[];
	open?: string;           // the page it opens (no call at all)
	file?: string;           // its definition's: what its refresh names is that one's
}

// a panel's own button: the action's label without its …
export const runLabel = (a: Pick<PanelAction, 'label'>) => a.label.replace(/…$/, '');

// a button's question, when the definition asks first (strong only where sewr's own built-in definition says so);
// named: the row it's on, as its confirm's field says it (confirmValue), after the confirming button's label ("End dropbear")
export const actionQuestion = (a: Pick<Action, 'confirm' | 'label' | 'strong'>, named?: string) => (a.confirm ? { ask: a.confirm, detail: '', label: named ? `${a.label} ${named}` : a.label, ...(a.strong ? { strong: true } : {}) } : undefined);

// what a button is pressed on
export interface PanelTarget {
	there(): boolean;        // it's still on screen
	// what a call's values come from (undefined: it's gone; error: what's
	// in it isn't what the call may take), a panel's fields given
	values(fields: Record<string, UciValue>): CallValues | { error: string } | undefined;
	row?: Record<string, UciValue>;   // what a panel field's { row } default reads
	// a fill's reply: what's said, and whether it took anything
	fill?(reply: unknown): { said: Said[]; took: boolean };
}

interface Panel {
	press: number;          // which press opened it: a call's answer is for that panel only
	target: PanelTarget;
	action: PanelAction;
	values: Record<string, string>; // as typed
	errors: Record<string, string>;
	busy: boolean;
	said: Said[];
	show?: Show;            // the reply's text, while the panel is open
}

export interface PanelView extends Panel {
	fields: { field: PanelField; value: string; error?: string }[];
}

export interface PanelsState {
	panels: Record<string, Panel>;
	said: Record<string, Said[]>; // what a button without a panel said, by its key
}

// a panel field's start: its default (a value, the row's option, the
// router's address as the client reaches it: host, without [ ])
function start(f: PanelField, row: Record<string, UciValue> | undefined, host: string): string {
	const d = f.default;
	if (d === undefined) return '';
	if (typeof d === 'string') return d;
	if (Array.isArray(d)) return d.join(', ');
	if ('host' in d) return bareHost(host);
	return uciList(row?.[d.row]).join(', ');
}

// a panel's fields as sent: a list split at commas and spaces, a textarea
// as text (panelText); or what's wrong, by field
function fieldValues(fields: PanelField[], typed: Record<string, string>): { values: Record<string, UciValue> } | { errors: Record<string, string> } {
	const values: Record<string, UciValue> = {}, errors: Record<string, string> = {};
	for (const f of fields) {
		const raw = typed[f.name] ?? '';
		const check = f.validate ? validators[f.validate] : undefined;
		if (f.type === 'textarea') {
			const tv = panelText(raw);
			if ('error' in tv) errors[f.name] = tv.error;
			else if (f.required && !tv.value.trim()) errors[f.name] = t('sewr.core.common.required', 'Required');
			else values[f.name] = tv.value;
		} else if (f.type === 'list') {
			const items = splitList(raw);
			const bad = items.map(x => [x, check?.(x)] as const).find(([, e]) => e);
			if (bad) errors[f.name] = `“${bad[0]}”: ${bad[1]}`;
			else if (f.required && !items.length) errors[f.name] = t('sewr.core.common.add_an_entry', 'Add at least one entry');
			else values[f.name] = items;
		} else {
			const s = raw.trim();
			const bad = s ? check?.(s) : f.required ? t('sewr.core.common.required', 'Required') : undefined;
			if (bad) errors[f.name] = bad;
			else values[f.name] = s;
		}
	}
	return Object.keys(errors).length ? { errors } : { values };
}

const callFailed = (e: unknown) => demoText(e) ?? (e instanceof UbusError && e.forbidden ? t('sewr.core.common.not_allowed', 'not allowed for this account') : shownText(errorText(e)));

// A panel with nothing to show, once its call answered: what's left is what it said.
const plain = (a: PanelAction) => !a.reply && !a.fields.length;

// The panels of buttons, by their keys. A button without fields makes its
// call at once; one with fields opens its panel first. host: the router's
// address as the client reaches it; after: a call went through (what it
// says to load again is the screen's).
export class Panels extends Store<PanelsState> {
	protected ubus: Ubus;
	protected host: string;
	#onExpired?: () => void;
	#presses = 0;
	#stopped = false;
	after?: (a: PanelAction) => void;

	constructor(ubus: Ubus, host: string, onExpired?: () => void) {
		super({ panels: {}, said: {} });
		this.ubus = ubus;
		this.host = host;
		this.#onExpired = onExpired;
	}

	start(): void {
		this.#stopped = false;
	}

	// the page gone: nothing it showed is kept, an answer still out does nothing (no `after` either)
	stop(): void {
		this.#stopped = true;
		this.setState({ panels: {}, said: {} });
	}

	// what a button says with no panel to say it
	say(key: string, said: Said[]): void {
		this.#say(key, said);
	}

	// what was said on these keys is let go
	forget(keys: string[]): void {
		for (const k of keys) this.#say(k, undefined);
	}

	#set(key: string, p: Panel | undefined) {
		const { [key]: _, ...rest } = this.state.panels;
		this.setState({ ...this.state, panels: p ? { ...rest, [key]: p } : rest });
	}

	#say(key: string, said: Said[] | undefined) {
		const { [key]: _, ...rest } = this.state.said;
		this.setState({ ...this.state, said: said ? { ...rest, [key]: said } : rest });
	}

	view(key: string): PanelView | undefined {
		const p = this.state.panels[key];
		return p && { ...p, fields: p.action.fields.map(field => ({ field, value: p.values[field.name] ?? '', error: p.errors[field.name] })) };
	}

	// what a button without a panel said last
	said(key: string): Said[] {
		return this.state.said[key] ?? [];
	}

	// a button pressed: its panel, its call at once if it asks nothing
	open(key: string, action: PanelAction, target: PanelTarget): void {
		const values = Object.fromEntries(action.fields.map(f => [f.name, start(f, target.row, this.host)]));
		this.#say(key, undefined);
		this.#set(key, { press: ++this.#presses, target, action, values, errors: {}, busy: false, said: [] });
		if (!action.fields.length) void this.run(key);
	}

	type(key: string, name: string, value: string): void {
		const p = this.state.panels[key];
		if (!p) return;
		const { [name]: _, ...errors } = p.errors;
		this.#set(key, { ...p, values: { ...p.values, [name]: value }, errors });
	}

	// closed: what it showed (a key, maybe) isn't kept
	close(key: string): void {
		this.#set(key, undefined);
	}

	// nor a panel's whose row is gone (removed, or not there after a load)
	prune(): void {
		for (const [key, p] of Object.entries(this.state.panels)) if (!p.target.there()) this.#set(key, undefined);
	}

	// the call, and what its reply does
	async run(key: string): Promise<void> {
		const p = this.state.panels[key];
		if (!p || p.busy) return;
		const got = fieldValues(p.action.fields, p.values);
		if ('errors' in got) return this.#set(key, { ...p, errors: got.errors, said: [] });
		// the panel this call is for, if it's still open (closed and pressed again: another's)
		const open = () => {
			const now = this.state.panels[key];
			return now?.press === p.press ? now : undefined;
		};
		const refuse = (text: string) => (plain(p.action) ? this.#end(key, [{ text, error: true }]) : this.#set(key, { ...p, said: [{ text, error: true }] }));
		const v = p.target.values(got.values);
		if (!v) return refuse(ROW_GONE());
		if ('error' in v) return refuse(v.error);
		const c = callWith(p.action.call, { ...v, host: this.host });
		// an optional field typed int left empty: its param left out (a required one
		// is Required above); then a value its types mark int that isn't one: said, never sent
		const call = p.action.call;
		for (const k of Object.keys(call.types ?? {})) {
			const x = isObj(call.params) ? call.params[k] : undefined;
			if (isObj(x) && typeof x.field === 'string' && c.params?.[k] === '') delete c.params[k];
		}
		const why = notSent(p.action.call, c);
		if (why) return refuse(why);
		if (byteLength(JSON.stringify(c)) > CALL_MAX) return refuse(t('sewr.core.common.too_long_to_send', 'Too long to send (at most {kib} KiB in all)', { kib: CALL_MAX / 1024 }));
		this.#set(key, { ...p, busy: true, errors: {}, said: [], show: undefined });
		let reply: unknown;
		try {
			reply = await this.ubus.call(c.object, c.method, c.params);
		} catch (e) {
			const now = open();
			if (isSessionGone(e)) {
				if (now) this.#set(key, { ...now, busy: false });
				this.#onExpired?.();
				return;
			}
			if (!now) return;
			const said = [{ text: t('sewr.core.views.panels.couldn_t', 'Couldn\'t {action}: {error}', { action: inSentence(runLabel(p.action)), error: callFailed(e) }), error: true }];
			return plain(p.action) ? this.#end(key, said) : this.#set(key, { ...now, busy: false, said });
		}
		const now = open();
		if (!this.#stopped) this.after?.(p.action);
		// closed meanwhile: nothing of it is kept or done
		if (!now) return;
		if (p.action.reply === 'show') {
			const s = readShow(reply, `${p.action.id}.txt`);
			return this.#set(key, s.ok ? { ...now, busy: false, show: s.show, said: s.show.notes.map(text => ({ text })) }
				: { ...now, busy: false, said: s.lines.map(text => ({ text, error: true as const })) });
		}
		if (p.action.reply === 'fill') {
			if (!p.target.there() || !p.target.fill) return this.#set(key, { ...now, busy: false, said: [{ text: ROW_GONE(), error: true }] });
			const { said, took } = p.target.fill(reply);
			// a textarea's text (a file with a key in it) isn't kept once it's in the form
			const emptied = took ? Object.fromEntries(Object.entries(now.values).map(([n, x]) => [n, p.action.fields.find(y => y.name === n)?.type === 'textarea' ? '' : x])) : now.values;
			return this.#set(key, { ...now, busy: false, values: emptied, said });
		}
		const said = outcome(p.action, reply);
		return plain(p.action) ? this.#end(key, said) : this.#set(key, { ...now, busy: false, said });
	}

	#end(key: string, said: Said[]) {
		this.#set(key, undefined);
		this.#say(key, said);
	}
}

// what a button without a reply says of its call
function outcome(a: PanelAction, reply: unknown): Said[] {
	if (isObj(reply) && own(reply, 'error')) return messages(reply.error).map(text => ({ text, error: true }));
	const out = execOutcome(a, reply);
	const notes = isObj(reply) ? messages(reply.notes).map(text => ({ text })) : [];
	return [...out.message ? [{ text: out.message, ...(out.ok ? {} : { error: true }) }] : [], ...notes];
}
