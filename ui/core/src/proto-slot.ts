// The interfaces.proto slot (docs/extensions.md): a protocol on
// Interfaces, in the protocol choice, with its own fields in an
// interface's editor. sewr's own (interfaces.ts's builtInProtocols, which
// the page gives: here only their keys, protocols.ts) are its built-ins;
// a package's contribution is checked here into the same shape
// (Protocol), its fields pages.d's form fields.
//
// What every interface has (the slot's options: device, DNS, routes,
// IPv6, PROTO_SLOT_OPTIONS) is the slot's: a protocol's field for one is
// left out by itself, so an option sewr adds later doesn't refuse a
// package that had it as its own; with `device: own` it may have a device
// field of its own (a modem's). Its netifd handler is the guard it
// implies, taken as a built-in's: the choice leaves it out only once
// netifd answered without it (interfaces.ts's protoChoices).
//
// A package's protocol may also have (WireGuard's, sewr-app-wireguard, is
// the first user of each): fields with a Generate button (an action whose
// reply fills the row) or worked out by a source from another field
// (computed); a child list (a tunnel's peers, in its interface's row:
// interfaces.ts's childSection), its fields unique among the interface's
// rows or not the interface's value (differsFrom); its live state under
// each of its rows (status); buttons on its child rows or on every
// interface's row (rowActions). Whatever takes a form's value calls only
// the definition's own object (plugin-page.ts's callSpec).

import { type AccessCheck, uciText } from './client.ts';
import { bool, DefError, FIELD, ID, isObj, keys, list, name, oneOf, OPTION, optText, own, PLACE, PROTO, text, unknown } from './ext-check.ts';
import type { Field, FormValues } from './form.ts';
import type { ChildList, InterfacesContext, ProtoAction, ProtoStatus, Protocol, StatusBlock } from './interfaces.ts';
import { shownText } from './format-value.ts';
import { NAME } from './form.ts';
import { BUILT_IN_PROTOS, CHILD_PROTO, PROTO_SLOT_OPTIONS } from './protocols.ts';
import {
	acrossRows, type Action, type CallSpec, callChecks, concreteCall, fieldCalls, type FormJsonField, formField, formList, formValuesIn, inputInProtocol, item, type Item, loadedSources, NO_CALL, noUses, panelAction,
	rowlessFormat, rowTitleOf, rowValue, slotField, takesFormValues, takesUpload, type Uses,
} from './plugin-page.ts';
import type { Slot, SlotContext } from './slots.ts';
import { t } from './i18n.ts';
import { inSentence } from './locale.ts';

const MAX = { fields: 32, choices: 32, summary: 4, label: 64, title: 48, rowActions: 4, statusBlocks: 4, items: 16 };
// (the definition schema's too: ui/tools/ext-schema.ts)
export { MAX as PROTO_MAX };
const PROTO_KEYS = ['slot', 'when', 'proto', 'label', 'device', 'peer', 'prefixes', 'fields', 'summary', 'children', 'status', 'rowActions'];
const CHILD_KEYS = ['title', 'help', 'fields', 'rowTitle', 'summary', 'add', 'remove', 'empty', 'named', 'sortable'];

// what each package protocol uses of its definition's shared entries
const usedBy = new WeakMap<Protocol, Uses>();

// a label within an English sentence ("Private key": "private key"; "MTU"
// stays); in another language as it's worded: that language's sentence
// says how it goes in (docs/i18n.md, For (e))
const lower = inSentence;

// what rpcd checks for a call (its form values left as they are: always
// the package's own object): alternatives, as callChecks has them
const checksOf = (c: CallSpec): AccessCheck[][] => callChecks(concreteCall(c, {}));

// A list of fields (a protocol's or its child list's), checked: options
// once each, depends only on its own and those allowed (others), what a
// computed field is worked out from one of them, what a generate's call
// takes of the row one of them.
export function fieldList(v: unknown, at: string, d: SlotContext, place: 'proto' | 'child' | 'device', others: string[]): FormJsonField[] {
	const given = list(v, at, MAX.fields, (x, a) => {
		const f = formField(x, a, d.shared.sources, { in: place, actions: d.shared.actions });
		if (f.choicesFrom) inputInProtocol(d.shared.sources.get(f.choicesFrom.source)!, `${a}.choicesFrom`);
		// several lines of a daemon's option: only a page's form has one
		if (f.type === 'textarea') unknown(a, t('sewr.core.check.unknown_field_type_textarea', 'unknown field type “textarea”'));
		if ((f.choices?.length ?? 0) > MAX.choices) throw new DefError(`${a}.choices: more than ${MAX.choices} entries`);
		return f;
	});
	const options = given.map(f => f.option);
	if (new Set(options).size !== options.length) throw new DefError(t('sewr.core.check.option_twice', '{at}: an option twice', { at }));
	const stored = given.filter(f => f.type !== 'computed').map(f => f.option);
	for (const f of given) for (const set of f.depends ?? []) for (const opt of Object.keys(set))
		if (!stored.includes(opt) && !others.includes(opt)) throw new DefError(t('sewr.core.proto-slot.depends_on_which', '{place, select, child {{at}: {option} depends on {depends}, which the list doesn\'t have} other {{at}: {option} depends on {depends}, which neither it nor the slot has}}', { at, option: f.option, depends: opt, place }));
	fieldCalls(given, at, d.shared.actions);
	for (const f of given) if (f.differsFrom && 'field' in f.differsFrom && !stored.includes(f.differsFrom.field) && !others.includes(f.differsFrom.field))
		throw new DefError(t('sewr.core.proto-slot.differs_from_which_the_row', '{at}: {option} differs from {field}, which the row doesn\'t have', { at, option: f.option, field: f.differsFrom.field }));
	return given;
}

// a summary's values (at most 4), as the closed row's line
export function summaryOf(v: unknown, at: string, fields: FormJsonField[]): ((values: FormValues) => string | undefined) | undefined {
	if (v === undefined) return undefined;
	const items = list(v, at, MAX.summary, (x, b) => {
		const o = typeof x === 'string' ? { option: x } : keys(x, b, ['option', 'label'], ['option']);
		const f = fields.find(g => g.option === name(o.option, `${b}.option`, OPTION) && g.type !== 'computed');
		if (!f) throw new DefError(t('sewr.core.check.no_field', '{at}: no field “{option}”', { at: b, option: String(o.option) }));
		// shown unmasked: never a secret's
		if (f.secret) throw new DefError(t('sewr.core.check.is_a_secret_field', '{at}: “{option}” is a secret field', { at: b, option: f.option }));
		return { field: f, ...(own(o, 'label') ? { label: text(o.label, `${b}.label`, 24) } : {}) };
	}, 1);
	return values => items.map(({ field, label }) => {
		const line = shownText(rowValue(field, values[field.option], ', ')); // drawn as it is, as a title is
		return line && label ? `${label} ${line}` : line;
	}).filter(Boolean).join(' · ') || undefined;
}

// A protocol's child list: a section list (fields, rowTitle, summary,
// add, remove), its rows of the type PROTO_INTERFACE. parent: the
// protocol's own fields (differsFrom names one).
function checkChildren(v: unknown, at: string, d: SlotContext, u: Uses, parent: FormJsonField[]): { list: ChildList; given: FormJsonField[] } {
	const x = keys(v, at, CHILD_KEYS, ['title', 'fields']);
	const given = fieldList(x.fields, `${at}.fields`, d, 'child', []);
	if (!given.length) throw new DefError(`${at}.fields: fewer than 1 entries`);
	for (const f of given) if (f.differsFrom && 'parent' in f.differsFrom && !parent.some(p => p.option === (f.differsFrom as { parent: string }).parent && p.type !== 'computed'))
		throw new DefError(t('sewr.core.proto-slot.differs_from_the_interface_s', '{at}: {option} differs from the interface\'s {parent}, which the protocol doesn\'t have', { at, option: f.option, parent: f.differsFrom.parent }));
	const l = formList({ ...x, type: 'child' }, at, given, true);
	const fields: Field<InterfacesContext>[] = [];
	fields.push(...given.map(j => slotField(j, d, u, () => fields)));
	const title = text(x.title, `${at}.title`, MAX.title);
	const titleOf = rowTitleOf(l.rowTitle, (o, val) => rowValue(given.find(f => f.option === o), val, ', '));
	const parentLabel = (o: string) => lower(parent.find(p => p.option === o)?.label ?? o);
	const help = optText(x, 'help', at, 400, false, PLACE.help);
	const summary = l.summary && summaryOf(l.summary.map(s => (s.label ? s : s.option)), `${at}.summary`, given);
	const check = acrossRows(given, t('sewr.core.proto-slot.already_in_another_of_this', 'Already in another of this interface\'s {label}', { label: lower(title) }), o => t('sewr.core.proto-slot.the_same_as_this_interface', 'The same as this interface\'s {label}', { label: parentLabel(o) }));
	return { given, list: {
		title, ...(help ? { help } : {}), ...(l.empty ? { empty: l.empty } : {}), ...(l.add ? { add: l.add } : {}), remove: l.remove, fields,
		...(l.sortable ? { sortable: true } : {}), ...(l.named ? { named: l.named } : {}),
		// from the row's values (a description), else its name: the clients draw it as it is
		rowTitle: (values, name) => shownText(titleOf(values) || (l.named ? name ?? uciText(values[NAME]) : '') || l.rowTitle.fallback),
		...(summary ? { summary } : {}),
		...(check ? { check } : {}),
	} };
}

// a status's value: drawn with the interfaces' state, not a row as its
// reply came (no ago)
function statusItem(v: unknown, at: string): Item {
	const i = item(v, at);
	rowlessFormat(i.format, `${at}.format`, 'a protocol\'s status');
	if (i.sub) rowlessFormat(i.sub.format, `${at}.sub.format`, 'a protocol\'s status');
	return i;
}

// A protocol's status: a source (no poll or then: made with the
// interfaces' own state), the list in its reply and the member matched to
// an interface's name, and values and table blocks reading that element.
function checkStatus(v: unknown, at: string, d: SlotContext, u: Uses): ProtoStatus {
	const o = keys(v, at, ['source', 'rows', 'match', 'blocks'], ['source', 'rows', 'match', 'blocks']);
	const id = name(o.source, `${at}.source`, ID);
	const s = d.shared.sources.get(id);
	if (!s) throw new DefError(t('sewr.core.check.no_source', '{at}: no source “{id}”', { at, id }));
	if (s.poll !== undefined || s.then.length) throw new DefError(t('sewr.core.proto-slot.source_has_a_poll_or', '{at}: source {id} has a poll or then: a status is made with the interfaces\' state', { at, id }));
	if (takesFormValues(s)) throw new DefError(t('sewr.core.proto-slot.source_takes_a_form_s', '{at}: source {id} takes a form\'s value', { at, id }));
	inputInProtocol(s, `${at}: ${id}`);
	u.sources.add(id);
	const blocks = list(o.blocks, `${at}.blocks`, MAX.statusBlocks, (b, a): StatusBlock | undefined => {
		if (!isObj(b)) throw new DefError(t('sewr.core.check.not_an_object', '{at}: not an object', { at: a }));
		const type = oneOf(b.type, `${a}.type`, ['values', 'table'] as const, 'widget', 'values');
		if (b.type !== type) return undefined;
		const title = optText(b, 'title', a, MAX.title);
		if (type === 'values') {
			const x = keys(b, a, ['type', 'title', 'items'], ['items']);
			return { type, ...(title ? { title } : {}), items: list(x.items, `${a}.items`, MAX.items, statusItem, 1) };
		}
		const x = keys(b, a, ['type', 'title', 'rows', 'columns', 'empty'], ['rows', 'columns']);
		const empty = optText(x, 'empty', a, 200, false, PLACE.empty);
		return {
			type, ...(title ? { title } : {}), rows: name(x.rows, `${a}.rows`, FIELD),
			columns: list(x.columns, `${a}.columns`, MAX.items, statusItem, 1), ...(empty ? { empty } : {}),
		};
	}, 1).flatMap(b => (b ? [b] : []));
	return {
		call: { object: s.object, method: s.method, ...(s.params !== undefined ? { params: s.params } : {}) },
		rows: name(o.rows, `${at}.rows`, FIELD), match: name(o.match, `${at}.match`, FIELD), blocks, checks: checksOf(s),
	};
}

// A row's button: what its form values may name is, on children, the
// child row's fields (.name of a list with names) and the interface's (its
// own fields, the slot's options, .name); on rows and all, the interface's.
function checkRowAction(v: unknown, at: string, d: SlotContext, u: Uses, mine: FormJsonField[], child?: { given: FormJsonField[]; named: boolean }): ProtoAction {
	const o = keys(v, at, ['action', 'on'], ['action', 'on']);
	const id = name(o.action, `${at}.action`, ID);
	const a: Action | undefined = d.shared.actions.get(id);
	if (!a) throw new DefError(t('sewr.core.check.no_action', '{at}: no action “{id}”', { at, id }));
	// a file to save is a download block's
	if (a.reply === 'file') unknown(at, t('sewr.core.proto-slot.row_button_file', 'a row\'s button that makes a file'));
	// an upload is a page's upload block's
	if (takesUpload(a.call.params)) unknown(at, t('sewr.core.proto-slot.row_button_upload', 'a row\'s button that takes an upload\'s id'));
	// no first user: a confirm naming a field is a page table's row's
	if (a.confirmField) unknown(at, t('sewr.core.proto-slot.row_button_confirm_field', 'a row\'s button whose confirm names a field'));
	const button = { ...panelAction(id, a), file: d.file, button: a, checks: checksOf(a.call) };
	const known = o.on === 'children' || o.on === 'rows' || o.on === 'all';
	const on = oneOf(o.on, `${at}.on`, ['children', 'rows', 'all'] as const, 'on', 'all');
	// a place this client doesn't know: left out, nothing more to check of it here
	if (!known) return { ...button, on };
	// a page to open is a list's, and a page's button's
	if (a.open !== undefined) unknown(at, t('sewr.core.proto-slot.row_button_open', 'a row\'s button that opens a page'));
	// (one this client knows no form of leaves out what uses it)
	if (a.call === NO_CALL) {
		u.actions.add(id);
		return { ...button, on };
	}
	if (on === 'all' && a.reply !== 'fill') throw new DefError(t('sewr.core.proto-slot.a_button_on_every_interface', '{at}: a button on every interface\'s row fills it (reply: fill)', { at }));
	if (on === 'children' && !child) throw new DefError(t('sewr.core.proto-slot.the_protocol_has_no_child', '{at}: the protocol has no child list', { at }));
	const iface = [...mine.filter(f => f.type !== 'computed').map(f => f.option), ...PROTO_SLOT_OPTIONS, '.name'];
	const rowOptions = on === 'children' ? [...child!.given.filter(f => f.type !== 'computed').map(f => f.option), ...child!.named ? ['.name'] : []] : iface;
	for (const r of formValuesIn(a.call.params)) {
		if ('row' in r && !rowOptions.includes(r.row)) throw new DefError(t('sewr.core.proto-slot.not_in_the_row', '{name, select, yes {{at}: no “{field}” in the row (its rows have no names)} other {{at}: no “{field}” in the row}}', { at: `actions.${id}.call.params`, field: r.row, name: r.row === '.name' ? 'yes' : 'no' }));
		if ('parent' in r && (on !== 'children' || !iface.includes(r.parent))) throw new DefError(t('sewr.core.check.not_in_row_parent', '{at}: no “{field}” in the row\'s parent', { at: `actions.${id}.call.params`, field: r.parent }));
	}
	for (const f of a.fields ?? []) if (f.default && typeof f.default === 'object' && !Array.isArray(f.default) && 'row' in f.default) {
		const opt = f.default.row;
		const field = (on === 'children' ? child!.given : mine).find(x => x.option === opt && x.type !== 'computed');
		if (!field && !(on !== 'children' && PROTO_SLOT_OPTIONS.includes(opt))) throw new DefError(t('sewr.core.proto-slot.default_not_in_the_row', '{at}: {field}\'s default: no “{option}” in the row', { at: `actions.${id}.fields`, field: f.name, option: opt }));
		// never a secret's value in a panel
		if (field?.secret) throw new DefError(t('sewr.core.proto-slot.default_is_secret', '{at}: {field}\'s default is a secret field\'s', { at: `actions.${id}.fields`, field: f.name }));
	}
	u.actions.add(id);
	return { ...button, on };
}

// A package's protocol, its keys checked.
function checkProtocol(o: Record<string, unknown>, at: string, d: SlotContext): Protocol {
	const proto = name(o.proto, `${at}.proto`, PROTO);
	const u = noUses();
	const device = own(o, 'device') ? oneOf(o.device, `${at}.device`, ['needs', 'own'] as const, 'device', 'needs') : 'needs';
	const given = own(o, 'fields') ? fieldList(o.fields, `${at}.fields`, d, 'proto', PROTO_SLOT_OPTIONS) : [];
	const summary = summaryOf(o.summary, `${at}.summary`, given);
	// a field for an option every interface has is the slot's (but a device of its own)
	const mine = given.filter(f => !PROTO_SLOT_OPTIONS.includes(f.option) || (f.option === 'device' && device === 'own'));
	const fields: Field<InterfacesContext>[] = [];
	fields.push(...mine.map(j => slotField(j, d, u, () => fields)));
	const check = acrossRows(mine, t('sewr.core.proto-slot.already_on_another_interface', 'Already on another {label} interface', { label: text(o.label, `${at}.label`, MAX.label) }), opt => t('sewr.core.common.same_as_its', 'The same as its {label}', { label: lower(mine.find(f => f.option === opt)?.label ?? opt) }));
	const p: Protocol = {
		proto, label: text(o.label, `${at}.label`, MAX.label), device,
		peer: own(o, 'peer') ? bool(o.peer, `${at}.peer`) : false,
		...(own(o, 'prefixes') ? { prefixes: bool(o.prefixes, `${at}.prefixes`) } : {}),
		fields,
		...(summary ? { summary } : {}),
		...(check ? { check } : {}),
		file: d.file,
	};
	let child: { given: FormJsonField[]; named: boolean } | undefined;
	if (own(o, 'children')) {
		// its rows' type, PROTO_INTERFACE, is no other protocol's and no built-in one
		if (!CHILD_PROTO.test(proto) || proto === 'switch') throw new DefError(`${at}.children: a protocol with a child list is a-z and 0-9 only (at most 16), and not switch`);
		const lists = list(o.children, `${at}.children`, 1, (x, a) => checkChildren(x, a, d, u, mine));
		if (lists[0]) {
			p.children = lists[0].list;
			child = { given: lists[0].given, named: !!lists[0].list.named };
		}
	}
	if (own(o, 'status')) p.status = checkStatus(o.status, `${at}.status`, d, u);
	if (own(o, 'rowActions')) {
		const ids = new Set<string>();
		p.rowActions = list(o.rowActions, `${at}.rowActions`, MAX.rowActions, (x, a) => {
			const r = checkRowAction(x, a, d, u, mine, child);
			if (ids.has(r.id)) throw new DefError(t('sewr.core.proto-slot.a_second_time', '{at}: {id} a second time', { at: a, id: r.id }));
			ids.add(r.id);
			return r;
		});
	}
	const status = p.status && isObj(o.status) ? [String(o.status.source)] : [];
	// it isn't rows, and only the poll of the screen's live state makes it
	for (const r of p.rowActions ?? []) for (const s of [...r.button.needs, ...r.button.busyWhile ? [r.button.busyWhile.source] : []])
		if (status.includes(s)) throw new DefError(t('sewr.core.proto-slot.status_not_rows', '{at}: {source} is the protocol\'s status: a button\'s needs and busyWhile take a source of rows', { at: `actions.${r.id}`, source: s }));
	const loaded = loadedSources(u, d.shared, status);
	if (loaded.size) p.sources = loaded;
	for (const [id, s] of loaded) inputInProtocol(s, `${at}: ${id}`);
	usedBy.set(p, u);
	return p;
}

// `interfaces.proto`: keyed by its proto; the built-ins as they are, then
// the packages' by label
export const protoSlot: Slot<Protocol> = {
	key: (_file, raw) => (typeof raw.proto === 'string' && PROTO.test(raw.proto) ? raw.proto : undefined),
	check: (raw, at, d) => checkProtocol(keys(raw, at, PROTO_KEYS, ['slot', 'proto', 'label']), at, d),
	uses: p => usedBy.get(p) ?? noUses(),
	secrets: p => [...p.fields, ...p.children?.fields ?? []].filter(f => f.secret).map(f => ({ config: 'network', option: f.option })),
	builtIns: BUILT_IN_PROTOS,
	compare: (a, b) => Number(!a.builtIn) - Number(!b.builtIn) || (a.builtIn ? 0 : a.label.localeCompare(b.label)),
};
