// A row's fields as the clients lay them out: those of no group first,
// in the form's order, then each group (Field.group) in the order its
// first field comes, folded away until opened. A group says how many of
// its fields are set (a value other than the default), and must show
// open while one of its fields has an error to show, so nothing that
// keeps Save from going ahead is folded away.

import { uciList, type UciValue } from './client.ts';
import type { RowView } from './form-state.ts';
import type { Field, FieldGroup, ShownField } from './form.ts';
import { t } from './i18n.ts';

export interface FieldGroupView {
	id: string;
	label: string;
	fields: ShownField[];
	set: number;     // its fields with a value of their own
	open: boolean;   // must show open: an error to show in it
	text: string;    // said after its label (how many are set), empty if none
}

// a field's value as more than its default (a flag off is none, a list's
// entries count only where it has some)
function isSet(f: ShownField, v: UciValue | undefined): boolean {
	if (f.type === 'list') return uciList(v).length > 0 && uciList(v).join(' ') !== uciList(f.default).join(' ');
	const s = typeof v === 'string' ? v.trim() : '';
	return s !== '' && s !== (f.default ?? (f.type === 'flag' ? '0' : ''));
}

export const fieldGroupSetText = (count: number) => (count ? t('sewr.core.field-groups.set_count', '{count, plural, one {# set} other {# set}}', { count }) : '');

export function rowFieldGroups(r: RowView): { fields: ShownField[]; groups: FieldGroupView[] } {
	const fields: ShownField[] = [];
	const groups: FieldGroupView[] = [];
	for (const f of r.fields) {
		if (!f.group) {
			fields.push(f);
			continue;
		}
		let g = groups.find(x => x.id === f.group!.id);
		if (!g) groups.push(g = { id: f.group.id, label: f.group.label, fields: [], set: 0, open: false, text: '' });
		g.fields.push(f);
		if (isSet(f, r.values[f.option])) g.set++;
		if (r.errors[f.option]) g.open = true;
	}
	for (const g of groups) g.text = fieldGroupSetText(g.set);
	return { fields, groups };
}

// the group a row shows a field in (a search result's field: its group opened)
export const fieldGroupOf = (r: RowView, option: string): string | undefined => r.fields.find(f => f.option === option)?.group?.id;

// fields put in groups by option (those not named: in none), for a form's
// definition: groups: each group's options
export function withGroups<C>(fields: Field<C>[], groups: [FieldGroup, string[]][]): Field<C>[] {
	return fields.map(f => {
		const g = groups.find(([, options]) => options.includes(f.option));
		return g ? { ...f, group: g[0] } : f;
	});
}
