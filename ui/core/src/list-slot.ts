// The LIST.column and LIST.action slots and page.action (docs/extensions.md):
// a value from a source's row in a column of a list a screen has (list-keys.ts),
// a button per row of one, a button above a built-in page's content. A
// source's row goes with a list's row by `match`, one of the list's keys
// (`by`: its field in the source's rows, by default the key's name). A
// button on a list has { "row": KEY } in its call, so it goes only to the
// definition's own object (plugin-page.ts's callSpec), never to file exec:
// its plugin takes the value as data, and it's checked here against the
// key's type first (views/list-extras.ts). What a client doesn't know of
// these (a list, a key, a page) is left out, as a catalogue's name is.

import { DefError, FIELD, FILE_NAME, ID, keys, name, own, PATH, unknown } from './ext-check.ts';
import { type Validator, validators } from './form.ts';
import { PAGES } from './pages.ts';
import { type Action, formValuesIn, hasRows, inputInProtocol, type Item, item, loadedSources, noUses, type SlotSource, takesUpload, type Uses } from './plugin-page.ts';
import type { Slot, SlotContext } from './slots.ts';
import { t } from './i18n.ts';

// The lists a definition adds to, and what each row is known by: the
// clients' interface, as a definition can name them (a renaming is a major
// change of sewr-web, as the catalogue's).
export type KeyType = 'mac' | 'ip' | 'name' | 'value';

export interface ListSlot {
	keys: Record<string, KeyType>; // what a column's match may name, and a button's { row } unless `value`
	actions: boolean;              // it has LIST.action
}

// (`value`: a route's or a connection's: what a column can match, nothing
// that identifies a row to a call)
export const LISTS: Record<string, ListSlot> = {
	interfaces: { keys: { interface: 'name' }, actions: true },
	'wireless.clients': { keys: { mac: 'mac' }, actions: true },
	'dhcp.leases': { keys: { mac: 'mac', ip: 'ip' }, actions: true },
	services: { keys: { service: 'name' }, actions: true },
	routes: { keys: { target: 'value', interface: 'value', table: 'value' }, actions: false },
	connections: { keys: { source: 'value', destination: 'value' }, actions: false },
};

const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.@+-]{0,63}$/;
const CHECK: Partial<Record<KeyType, Validator>> = {
	mac: validators.mac, ip: validators.ipaddr, name: s => (NAME.test(s) ? undefined : t('sewr.core.list-slot.not_a_name', 'Not a name')),
};

// what's wrong with a row's value as a call would take it (the router's: a
// lease with no address, a name with something in it), by the key's type
export function rowKeyError(type: KeyType, v: string | undefined): string | undefined {
	return v ? CHECK[type]?.(v) : t('sewr.core.list-slot.it_has_no_such_value', 'It has no such value');
}

// a key's value as two rows' are compared (a MAC's case differs by source)
export const keyValue = (type: KeyType, v: string | undefined) => (type === 'mac' ? (v ?? '').toLowerCase() : v ?? '');

const COLUMN_KEYS = ['slot', 'when', 'id', 'source', 'match', 'by'];
const ITEM_KEYS = ['label', 'field', 'format', 'map', 'prefix', 'empty', 'sub'];

export interface ListColumn {
	id: string;
	source: string;
	type: KeyType;         // of the key it matches
	match: string;         // the list's key
	by: string;            // the source's field
	item: Item;
	sources: Map<string, SlotSource>; // what the screen loads for it
}

export interface ListAction {
	id: string;            // the action's
	action: Action;
	types: Record<string, KeyType>; // of the keys its call and panel take
	page?: string;         // page.action's: the page it's above
	sources: Map<string, SlotSource>;
}

const usedBy = new WeakMap<object, Uses>();
const uses = (u: Uses, d: SlotContext) => {
	for (const [id, s] of loadedSources(u, d.shared)) inputInProtocol(s, `sources.${id}`);
	return loadedSources(u, d.shared);
};

// `id` of a list's column: a file's NAME
function checkColumn(list: string, raw: Record<string, unknown>, at: string, d: SlotContext): ListColumn {
	const o = keys(Object.fromEntries(Object.entries(raw).filter(([k]) => !ITEM_KEYS.includes(k))), at, COLUMN_KEYS, ['slot', 'id', 'source', 'match']);
	const id = name(o.source, `${at}.source`, ID);
	const s = d.shared.sources.get(id);
	if (!s) throw new DefError(t('sewr.core.check.no_source', '{at}: no source “{id}”', { at, id }));
	hasRows(s, id, at);
	if (s.parse.as === 'job') throw new DefError(t('sewr.core.list-slot.source_reads_a_job_not', '{at}: source {id} reads a job, not rows', { at, id }));
	const match = name(o.match, `${at}.match`, FIELD);
	const type = LISTS[list].keys[match];
	if (!type) unknown(`${at}.match`, t('sewr.core.list-slot.no_key_in', 'no key “{match}” in {list}', { match, list }));
	const u: Uses = { inputs: new Set(), sources: new Set([id]), actions: new Set() };
	const c: ListColumn = {
		id: name(o.id, `${at}.id`, FILE_NAME), source: id, type: type ?? 'value', match, by: own(o, 'by') ? name(o.by, `${at}.by`, FIELD) : match,
		item: item(Object.fromEntries(Object.entries(raw).filter(([k]) => ITEM_KEYS.includes(k))), at), sources: uses(u, d),
	};
	usedBy.set(c, u);
	return c;
}

// what a button may be given: a row's keys, and no parent; a page's nothing
function checkButton(raw: Record<string, unknown>, at: string, d: SlotContext, list?: string): Omit<ListAction, 'page'> {
	const id = name(raw.action, `${at}.action`, ID);
	const a = d.shared.actions.get(id);
	if (!a) throw new DefError(t('sewr.core.check.no_action', '{at}: no action “{id}”', { at, id }));
	if (list && a.call.object === 'file') throw new DefError(t('sewr.core.list-slot.runs_a_command_a_row', '{at}: {id} runs a command: a row\'s value goes to a ubus method, as data', { at, id }));
	// a form to fill is on Interfaces and a page; a file to save, a download block's
	if (a.reply === 'fill' || a.reply === 'file') unknown(at, t('sewr.core.list-slot.button_reply_here', 'a button with reply {reply} here', { reply: a.reply }));
	// an upload is a page's upload block's
	if (takesUpload(a.call.params)) unknown(at, t('sewr.core.list-slot.button_upload_here', 'a button that takes an upload\'s id here'));
	// no first user: a confirm naming a field is a page table's row's
	if (a.confirmField) unknown(at, t('sewr.core.list-slot.button_confirm_field_here', 'a button whose confirm names a field here'));
	const types: Record<string, KeyType> = {};
	const row = (key: string, b: string) => {
		const type = list ? LISTS[list].keys[key] : undefined;
		if (!list) throw new DefError(t('sewr.core.list-slot.a_page_has_no_rows', '{at}: a page has no rows', { at: b }));
		if (!type || type === 'value') return unknown(b, t('sewr.core.list-slot.no_key_in_list', 'no key “{key}” in {list}', { key, list }));
		types[key] = type;
	};
	const given = formValuesIn(a.call.params);
	for (const v of given) {
		if ('parent' in v) throw new DefError(t('sewr.core.check.not_in_row_parent', '{at}: no “{field}” in the row\'s parent', { at: `actions.${id}.call.params`, field: v.parent }));
		if ('row' in v) row(v.row, `actions.${id}.call.params`);
	}
	for (const f of a.fields ?? []) if (typeof f.default === 'object' && !Array.isArray(f.default) && 'row' in f.default) row(f.default.row, `actions.${id}.fields`);
	// a button per row that doesn't say which: a plain page's button's job
	if (list && a.call.object && !given.some(v => 'row' in v)) throw new DefError(t('sewr.core.list-slot.row_button_takes_row', '{at}: a row\'s button takes the row ({param})', { at: `actions.${id}.call.params`, param: '{ "row": KEY }' }));
	const u: Uses = { ...noUses(), actions: new Set([id]) };
	const c = { id, action: a, types, sources: uses(u, d) };
	usedBy.set(c, u);
	return c;
}

const noted = <C extends object>(key: Slot<C>['key'], check: Slot<C>['check']): Slot<C> => ({ key, check, uses: c => usedBy.get(c) ?? noUses() });

const columnSlot = (list: string) => noted<ListColumn>(
	(file, raw) => (typeof raw.id === 'string' && FILE_NAME.test(raw.id) ? `${file}/${raw.id}` : undefined),
	(raw, at, d) => checkColumn(list, raw, at, d),
);
const actionKey = (file: string, raw: Record<string, unknown>) => (typeof raw.action === 'string' && ID.test(raw.action) ? `${file}/${raw.action}` : undefined);
const actionSlot = (list: string) => noted<ListAction>(actionKey, (raw, at, d) => {
	keys(raw, at, ['slot', 'when', 'action'], ['slot', 'action']);
	return checkButton(raw, at, d, list);
});

export const PAGE_SLOT = 'page.action';

// `page.action`: a built-in page, by its path, and a button, keyed by the file, page and button
export const pageSlot = noted<ListAction>(
	(file, raw) => (typeof raw.page === 'string' && PATH.test(raw.page) && actionKey(file, raw) ? `${actionKey(file, raw)}${raw.page}` : undefined),
	(raw, at, d) => {
		keys(raw, at, ['slot', 'when', 'page', 'action'], ['slot', 'page', 'action']);
		const page = name(raw.page, `${at}.page`, PATH);
		if (!PAGES.some(p => p.path === page)) unknown(`${at}.page`, t('sewr.core.list-slot.no_page', 'no page “{page}”', { page }));
		const c = checkButton(raw, at, d);
		const out = { ...c, page };
		usedBy.set(out, usedBy.get(c)!);
		return out;
	},
);

export const listSlots: Record<string, Slot<unknown>> = /* @__PURE__ */ Object.fromEntries(Object.entries(LISTS).flatMap(([list, l]) => [
	[`${list}.column`, columnSlot(list) as Slot<unknown>],
	...l.actions ? [[`${list}.action`, actionSlot(list) as Slot<unknown>]] : [],
]));
