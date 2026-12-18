// A protocol's buttons on Interfaces' rows (its rowActions: docs/extensions.md),
// the same in both clients: which a row has and whether they can be pressed
// now, and what a `fill` does there: put into the form as edits (an import:
// the interface switched to the protocol, rows of its child list added; a
// child row's own values). The panel and the call are panels.ts's. Nothing
// is staged until Save.

import type { FormState } from '../form-state.ts';
import { childProto, childType, type InterfacesContext, type ProtoAction, type Protocol, sectionOf } from '../interfaces.ts';
import { actionState, buttonOff, type Fill, filledText, formValuesInCall, hasValue, readFill } from '../reply.ts';
import { uciText as text } from '../client.ts';
import { type Field, NAME, TYPE } from '../form.ts';
import { nothingTaken, Panels, ROW_GONE, SAVE_FIRST, type Said } from './panels.ts';
import { t } from '../i18n.ts';
import { protect } from '../locale.ts';

// --- which buttons a row has

export interface RowButton {
	key: string;           // its panel's (the row's key and the action's id)
	rowKey: string;        // the row's
	proto: string;         // whose
	action: ProtoAction;
	disabled?: string;     // why it can't be pressed now
}

// why a button can't be pressed now, as the sources the screen has for it say
function stateOf(form: FormState<InterfacesContext>, p: Protocol, a: ProtoAction): string | undefined {
	const now = Math.floor(Date.now() / 1000);
	return buttonOff(a.button, actionState(a.button, s => form.context?.sourceRows?.(p.file ?? '', s), now));
}

// What it reads is the config as saved or staged, so rows as they are there;
// a fill reads nothing, but a row with no name yet has none to send.
const saveFirst = (a: ProtoAction, edited: boolean, named: boolean) => (a.reply !== 'fill' && edited)
	|| (!named && formValuesInCall(a.call).some(v => 'row' in v && v.row === '.name'));

// a row's edits as a button takes them (its parent's too)
function rowState(form: FormState<InterfacesContext>, i: number, index: number) {
	const r = form.state.sections[i].rows[index];
	if (i === sectionOf(form, 'interfaces')) return { edited: !!r.edited, named: r.name !== undefined };
	return { edited: !!r.edited || !!parentOf(form, i, index)?.edited, named: r.name !== undefined };
}

// A row's buttons (i: its section, index: its place): an interface's, those
// of its own protocol on its rows and those on every interface's row of
// each protocol offered (writable: the session may save the network
// settings); a child row's, its protocol's on its child rows. Only those
// the session may call.
export function rowButtons(form: FormState<InterfacesContext>, protocols: Protocol[], i: number, index: number, writable: boolean, offered: string[]): RowButton[] {
	const may = (a: ProtoAction) => !!form.context?.may?.(a.checks) && (a.reply !== 'fill' || writable);
	const r = form.state.sections[i]?.rows[index];
	if (!r || r.removed) return [];
	const made = (p: Protocol, a: ProtoAction, edited: boolean): RowButton => {
		const disabled = saveFirst(a, edited, r.name !== undefined) ? SAVE_FIRST() : stateOf(form, p, a);
		return { key: `${r.key}/${p.proto}/${a.id}`, rowKey: r.key, proto: p.proto, action: a, ...(disabled ? { disabled } : {}) };
	};
	if (i === sectionOf(form, 'interfaces')) {
		const mine = protocols.find(p => p.proto === text(r.values.proto));
		return [
			...(mine?.rowActions ?? []).filter(a => a.on === 'rows' && may(a)).map(a => made(mine!, a, !!r.edited || r.name === undefined)),
			...writable ? protocols.filter(p => offered.includes(p.proto)).flatMap(p => (p.rowActions ?? []).filter(a => a.on === 'all' && may(a)).map(a => made(p, a, false))) : [],
		];
	}
	if (i !== sectionOf(form, 'children')) return [];
	const proto = childProto(text(r.values[TYPE])) ?? '';
	const p = protocols.find(x => x.proto === proto);
	const parent = parentOf(form, i, index);
	if (!p?.children || !parent || text(parent.values.proto) !== proto) return [];
	return (p.rowActions ?? []).filter(a => a.on === 'children' && may(a)).map(a => made(p, a, !!r.edited || !!parent.edited));
}

// a child row's interface (its row in the interfaces' section)
function parentOf(form: FormState<any>, i: number, index: number) {
	const tv = text(form.state.sections[i]?.rows[index]?.values[TYPE]);
	const proto = childProto(tv);
	return proto ? form.state.sections[sectionOf(form, 'interfaces')].rows.find(x => x.name !== undefined && childType(proto, x.name) === tv) : undefined;
}

// --- the panels

// What a press on an Interfaces row makes (views/panels.ts has the rest).
export class ActionPanels extends Panels {
	// A button pressed on its row, wherever that is by now (b: as drawn; gone: no call).
	press(form: FormState<InterfacesContext>, protocols: Protocol[], i: number, b: RowButton): void {
		if (b.disabled) return;
		const at = () => {
			const k = form.state.sections[i]?.rows.findIndex(x => x.key === b.rowKey && !x.removed) ?? -1;
			return k < 0 ? undefined : { index: k, row: form.state.sections[i].rows[k] };
		};
		const pressed = at();
		if (!pressed) return this.say(b.key, [{ text: ROW_GONE(), error: true }]);
		const interfaces = i === sectionOf(form, 'interfaces');
		const proto = () => protocols.find(x => x.proto === b.proto);
		this.open(b.key, b.action, {
			row: pressed.row.values,
			there: () => !!at(),
			values: fields => {
				const here = at();
				if (!here) return undefined;
				// as the row and the last loads are now
				const now = rowState(form, i, here.index);
				if (saveFirst(b.action, b.action.on !== 'all' && now.edited, now.named)) return { error: SAVE_FIRST() };
				const p = proto(), off = p && stateOf(form, p, b.action);
				if (off) return { error: off };
				const parent = interfaces ? undefined : parentOf(form, i, here.index);
				return { row: here.row.values, rowName: here.row.name, fields, ...(parent ? { parent: parent.values, parentName: parent.name } : {}) };
			},
			fill: reply => {
				const target = at(), p = proto();
				if (!target || !p) return { said: [{ text: ROW_GONE(), error: true }], took: false };
				const f = interfaces ? readFill(reply, p.fields, p.children?.fields) : readFill(reply, p.children?.fields ?? []);
				if (!f.ok) return { said: nothingTaken(f.lines), took: false };
				const lines = interfaces ? fillInterface(form, target.index, p, f.fill) : fillChild(form, i, target.index, p.children?.fields ?? [], f.fill);
				return { said: lines.map((text): Said => ({ text })), took: true };
			},
		});
	}
}

// --- what a fill does

// rows of the child list added to a saved interface (name), and what's said of them
function addChildren(form: FormState<InterfacesContext>, proto: Protocol, name: string | undefined, label: string, children: Fill['children']): string[] {
	const c = proto.children;
	if (!children.length || !c) return [];
	const n = children.length;
	if (name === undefined) return [protect('warning', t('sewr.core.views.proto-actions.left_out_a_new_interface', '{title}: {count} left out: a new interface takes them once it\'s saved (as {label}). Save, then do this again.', { title: c.title, count: n, label }))];
	const i = sectionOf(form, 'children');
	const type = childType(proto.proto, name);
	const had = form.state.sections[i].rows.filter(x => !x.removed && text(x.values[TYPE]) === type).length;
	const added = children.map(v => form.add(i, { [TYPE]: type, ...c.add?.values, ...v })).filter(j => j >= 0);
	const flagged = added.filter(j => form.state.sections[i].rows[j]?.blocking).length;
	return [
		protect('state', t('sewr.core.views.proto-actions.added_alongside_the_there_was', '{count, plural, one {{title}: {added} added, alongside the # there was.} other {{title}: {added} added, alongside the # there were.}}', { count: had, title: c.title, added: added.length })),
		...(flagged ? [protect('warning', t('sewr.core.views.proto-actions.of_them_has_a_value', '{count, plural, one {# of them has a value another row has, or the interface\'s own: see its errors before saving.} other {# of them have a value another row has, or the interface\'s own: see their errors before saving.}}', { count: flagged }))] : []),
	];
}

// A child row's fields set from the fill; what's said of it.
function fillChild(form: FormState<InterfacesContext>, i: number, row: number, fields: Field<InterfacesContext>[], fill: Fill): string[] {
	const set = fields.filter(f => f.option in fill.values);
	for (const f of set) form.change(i, f.option, fill.values[f.option], row);
	return [...set.length ? [protect('state', t('sewr.core.views.proto-actions.set', 'Set: {fields}.', { fields: set.map(f => f.label).join(', ') }))] : [], ...fill.notes, protect('state', t('sewr.core.common.nothing_staged_until_save', 'Nothing is staged until you save.'))];
}

// An interface switched to the protocol, its fields set from the fill, the
// child list's rows added (once it's saved); what's said of it.
function fillInterface(form: FormState<InterfacesContext>, row: number, proto: Protocol, fill: Fill): string[] {
	const ifaces = sectionOf(form, 'interfaces');
	const r = form.state.sections[ifaces].rows[row];
	const lines: string[] = [];
	if (text(r.values.proto) !== proto.proto) {
		form.change(ifaces, 'proto', proto.proto, row);
		lines.push(protect('state', t('sewr.core.views.proto-actions.switched_to_the_other', 'Switched to {label} (the other protocol\'s settings go on Save).', { label: proto.label })));
	}
	const set = proto.fields.filter(f => f.option in fill.values);
	for (const f of set) form.change(ifaces, f.option, fill.values[f.option], row);
	// (a field the other values leave hidden has its value, unused until it shows)
	const seen = new Set(form.state.sections[ifaces].rows[row]?.fields.map(f => f.option));
	const hidden = set.filter(f => !seen.has(f.option));
	if (set.length > hidden.length) lines.push(protect('state', t('sewr.core.views.proto-actions.set', 'Set: {fields}.', { fields: set.filter(f => seen.has(f.option)).map(f => f.label).join(', ') })));
	if (hidden.length) lines.push(protect('state', t('sewr.core.views.proto-actions.set_though_not_shown_with', 'Set, though not shown with these settings: {fields}.', { fields: hidden.map(f => f.label).join(', ') })));
	// the protocol's own fields it didn't set stay as they were (as the switch left them)
	const now = form.state.sections[ifaces].rows[row]?.values ?? {};
	const kept = proto.fields.filter(f => !(f.option in fill.values) && !f.option.startsWith('.') && !f.hidden && seen.has(f.option) && hasValue(f, now[f.option]));
	if (kept.length) lines.push(protect('state', t('sewr.core.views.proto-actions.kept_as_they_were', 'Kept as they were: {fields}.', { fields: kept.map(f => filledText(f, now[f.option])).join(', ') })));
	lines.push(...addChildren(form, proto, r.name, r.name ?? (text(r.values[NAME]) || t('sewr.core.views.proto-actions.its_name', 'its name')), fill.children));
	lines.push(...fill.notes, protect('state', t('sewr.core.common.nothing_staged_until_save', 'Nothing is staged until you save.')));
	return lines;
}
