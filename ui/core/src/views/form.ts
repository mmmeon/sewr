// What a settings form says and decides beyond FormState's rows, the same
// in both clients: which rows show their fields whatever the user chose,
// how a row's errors are counted, a choice turned on or off in a list,
// and the form's notes.

import { type FormDef, type FormValues, isRepeated, type RepeatedSection, type ShownField } from '../form.ts';
import type { FormView, RowView } from '../form-state.ts';
import { t } from '../i18n.ts';
import { aside, protect } from '../locale.ts';

// a new row, or one with errors to show, shows its fields
export const mustOpen = (r: RowView) => r.name === undefined || Object.keys(r.errors).length > 0;

// a closed row's errors, as its line says them
export function errorsText(r: RowView): string | undefined {
	const n = Object.keys(r.errors).length;
	return n === 0 ? undefined : protect('error', t('sewr.core.views.form.errors', '{count, plural, one {an error} other {# errors}}', { count: n }));
}

// a list of some of a field's choices with c turned on or off, in the
// choices' order
export function toggleChoice(f: ShownField, items: string[], c: string): string[] {
	if (items.includes(c)) return items.filter(x => x !== c);
	// one of an exclusive group: the others of its group go
	const kept = f.exclusive ? items.filter(x => f.exclusive!(x) !== f.exclusive!(c)) : items;
	return (f.choices ?? []).map(([x]) => x).filter(x => x === c || kept.includes(x));
}

export const NOT_CONFIGURED = () => protect('state', t('sewr.core.views.form.not_configured', 'Not configured on this router.'));
// a config sewr --demo has no recording of
export const NOT_IN_DEMO_SETTINGS = () => protect('state', t('sewr.core.views.form.not_in_demo_settings', 'Not in the demo.'));
export const READ_ONLY_ACCOUNT = () => t('sewr.core.views.form.read_only_account', 'Your account can view these settings but not change them.');
export const REMOVED_ON_SAVE = () => protect('state', t('sewr.core.views.form.removed_on_save', 'Removed when you save.'));
export const SAVE_STAGES = () => aside('explain', t('sewr.core.views.form.explain.save_stages', 'Save stages the changes; they take effect when you apply them.'));
export const settingsLoadErrorText = (error: string) => t('sewr.core.views.form.can_t_load_the_settings', 'Can\'t load the settings: {error}', { error });

// a repeated section without rows (missing: its config, when the file isn't there)
// (demo: the demo has no recording of the config)
export const emptyText = (s: Pick<RepeatedSection, 'empty'>, missing?: string, demo = false) =>
	`${s.empty ?? protect('state', t('sewr.core.common.none_listed', 'None.'))}${demo ? ` ${NOT_IN_DEMO_SETTINGS()}` : missing ? ` ${protect('state', t('sewr.core.views.form.there_s_no_etc_config', 'There\'s no /etc/config/{missing} on this router.', { missing }))}` : ''}`;

// A page's note around its form: text, and links to other pages (path:
// the page's) that a client shows as links where it has them.
export type NotePart = string | { link: string; text: string };
export const noteText = (parts: NotePart[]) => parts.map(p => (typeof p === 'string' ? p : p.text)).join('');

// a page's note above its form (notice: one to heed, else an aside)
export interface FormNote {
	text: string;
	notice?: boolean;
}

// --- sections shown in another section's rows (a tunnel's peers: a protocol's child list)

// the sections a form shows on their own (not in another's rows), of only if given
export const topSections = (def: FormDef<any>, only?: number[]): number[] =>
	def.sections.flatMap((s, i) => (isRepeated(s) && s.parent) || (only && !only.includes(i)) ? [] : [i]);

// A row's sections within it: each one's rows that are the row's (with
// their places in the section), what a new one starts with, or why one
// can't be added now; open: one of them has errors to show
export interface NestedSection {
	section: number;
	shown: RepeatedSection<any>; // the section as this row shows it (its parent's view)
	rows: { row: RowView; index: number }[];
	add?: FormValues;
	addNote?: string;
}

export function nestedSections(def: FormDef<any>, view: FormView, i: number, r: RowView): { sections: NestedSection[]; open: boolean } {
	const id = def.sections[i].id;
	const parent = { key: r.key, name: r.name, values: r.values };
	const sections = r.removed ? [] : def.sections.flatMap((s, c): NestedSection[] => {
		const p = isRepeated(s) ? s.parent : undefined;
		if (!p || p.section !== id || (p.shown && !p.shown(parent))) return [];
		const rows = view.sections[c].rows.flatMap((row, index) => (p.of(row.values, parent) ? [{ row, index }] : []));
		const add = p.add(parent);
		const shown = p.view ? { ...s as RepeatedSection<any>, ...p.view(parent) } : s as RepeatedSection<any>;
		return [{ section: c, shown, rows, ...(typeof add === 'string' ? { addNote: add } : { add }) }];
	});
	return { sections, open: sections.some(n => n.rows.some(x => Object.keys(x.row.errors).length > 0)) };
}
