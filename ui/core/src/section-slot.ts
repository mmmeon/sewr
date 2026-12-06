// The section.fields slot (docs/extensions.md): fields and choices added to
// a section another screen edits, one the catalogue lists (catalogue.ts).
// sewr's own (the EAP and 802.11r of a Wi-Fi network: wireless.ts's
// builtInParts, which the page gives) are its built-ins, of the shape a
// package's contribution is checked into here, its fields pages.d's form
// fields, its choices [value, label, short form].
//
// A contribution has a key for each option and choice it adds, so two
// packages meet on any one of them. An option or a choice the screen has,
// whoever gives it, holds no key and is left out by itself: one sewr adds
// later doesn't refuse a package that had it as its own.

import { CATALOGUE, BUILT_IN_SECTION_PARTS, type CatalogueEntry, type PartChoice, type SectionPart } from './catalogue.ts';
import { BAD_TEXT, DefError, isObj, keys, list, name, OPTION, own, SLOT, text, unknown } from './ext-check.ts';
import { acrossRows, choice, fieldCalls, type FormJsonField, formField, inputInProtocol, loadedSources, noUses, slotField, type Uses } from './plugin-page.ts';
import type { Slot, SlotContext } from './slots.ts';
import { t } from './i18n.ts';

const MAX = { fields: 32, choices: 32, short: 24 };
// (the definition schema's too: ui/tools/ext-schema.ts)
export { MAX as SECTION_MAX };
const PART_KEYS = ['slot', 'when', 'screen', 'after', 'choices', 'fields'];

const entryOf = (screen: string): CatalogueEntry | undefined => (own(CATALOGUE, screen) ? CATALOGUE[screen] : undefined);

// a choice: [value, label] or [value, label, short form]
function partChoice(v: unknown, at: string): PartChoice {
	if (!Array.isArray(v) || (v.length !== 2 && v.length !== 3)) throw new DefError(t('sewr.core.section-slot.not_a_value_label_short', '{at}: not a [value, label, short form]', { at }));
	const [value, label] = choice(v.slice(0, 2), at);
	return { value, label, short: v.length === 3 ? text(v[2], `${at}[2]`, MAX.short) : value };
}

function checkFields(v: unknown, at: string, d: SlotContext, e: CatalogueEntry): FormJsonField[] {
	const given = list(v, at, MAX.fields, (x, a) => {
		const f = formField(x, a, d.shared.sources, { in: 'section', actions: d.shared.actions });
		// a line of a daemon's file (Step 4 as built): never several
		if (f.type === 'textarea') unknown(a, t('sewr.core.check.unknown_field_type_textarea', 'unknown field type “textarea”'));
		if ((f.choices?.length ?? 0) > MAX.choices) throw new DefError(`${a}.choices: more than ${MAX.choices} entries`);
		if (e.raw.includes(f.option)) throw new DefError(`${a}.option: ${f.option} passes raw text into a daemon's configuration`);
		return f;
	});
	const options = given.map(f => f.option);
	if (new Set(options).size !== options.length) throw new DefError(t('sewr.core.check.option_twice', '{at}: an option twice', { at }));
	fieldCalls(given, at, d.shared.actions, e.fields);
	for (const f of given) if (f.differsFrom && 'field' in f.differsFrom && !options.includes(f.differsFrom.field) && !e.fields.includes(f.differsFrom.field))
		throw new DefError(t('sewr.core.section-slot.differs_from_which_neither_the', '{at}: {option} differs from {field}, which neither the contribution nor the catalogue entry has', { at, option: f.option, field: f.differsFrom.field }));
	for (const f of given) for (const set of f.depends ?? []) for (const opt of Object.keys(set))
		if (!options.includes(opt) && !e.fields.includes(opt)) throw new DefError(t('sewr.core.section-slot.depends_on_which_neither_the', '{at}: {option} depends on {opt}, which neither the contribution nor the catalogue entry has', { at, option: f.option, opt }));
	return given;
}

function checkChoices(v: unknown, at: string, e: CatalogueEntry, screen: string): Record<string, PartChoice[]> {
	if (!isObj(v)) throw new DefError(t('sewr.core.check.not_an_object', '{at}: not an object', { at }));
	const out: Record<string, PartChoice[]> = {};
	for (const [field, x] of Object.entries(v)) {
		name(field, at, OPTION);
		if (!e.takesChoices.includes(field)) {
			unknown(`${at}.${field}`, t('sewr.core.section-slot.takes_no_choices_in', '{field} takes no choices in {screen}', { field, screen }));
			continue;
		}
		const given = list(x, `${at}.${field}`, MAX.choices, partChoice);
		const values = given.map(c => c.value);
		if (new Set(values).size !== values.length) throw new DefError(`${at}.${field}: a choice twice`);
		out[field] = given.filter(c => !e.choices[field]?.includes(c.value));
	}
	return out;
}

function checkPart(raw: Record<string, unknown>, at: string, d: SlotContext): SectionPart {
	const o = keys(raw, at, PART_KEYS, ['slot', 'screen']);
	const screen = name(o.screen, `${at}.screen`, SLOT);
	const e = entryOf(screen);
	if (!e) {
		unknown(`${at}.screen`, t('sewr.core.section-slot.unknown_catalogue_entry', 'unknown catalogue entry “{screen}”', { screen }));
		return { screen, fields: [], choices: {} };
	}
	const after = own(o, 'after') ? name(o.after, `${at}.after`, OPTION) : undefined;
	if (after !== undefined && !e.fields.includes(after)) unknown(`${at}.after`, t('sewr.core.section-slot.no_field_in', 'no field “{after}” in {screen}', { after, screen }));
	const given = own(o, 'fields') ? checkFields(o.fields, `${at}.fields`, d, e) : [];
	const u = noUses();
	const mine = given.filter(f => !e.options.includes(f.option));
	const fields: SectionPart['fields'] = [];
	fields.push(...mine.map(f => slotField(f, d, u, () => fields)));
	const check = acrossRows(mine, t('sewr.core.common.already_in_another_row', 'Already in another row of this list'), opt => t('sewr.core.common.same_as_its', 'The same as its {label}', { label: mine.find(f => f.option === opt)?.label ?? opt }));
	const part: SectionPart = {
		screen, ...(after !== undefined ? { after } : {}), fields,
		choices: own(o, 'choices') ? checkChoices(o.choices, `${at}.choices`, e, screen) : {},
		...(check ? { check } : {}), file: d.file,
	};
	const sources = loadedSources(u, d.shared);
	if (sources.size) part.sources = sources;
	for (const [id, s] of sources) inputInProtocol(s, `${at}: ${id}`);
	usedBy.set(part, u);
	return part;
}

// the keys of the fields and choices a contribution adds, from what's in
// its element as strings in their character sets
function partKeys(raw: Record<string, unknown>): string[] {
	const { screen, fields, choices } = raw;
	if (typeof screen !== 'string' || !SLOT.test(screen)) return [];
	const e = entryOf(screen);
	const out: string[] = [];
	if (isObj(choices)) for (const [field, x] of Object.entries(choices)) if (OPTION.test(field) && Array.isArray(x)) for (const c of x.slice(0, MAX.choices)) {
		const value = Array.isArray(c) ? c[0] : undefined;
		if (typeof value === 'string' && value.length <= 256 && !BAD_TEXT.test(value) && !(own(e?.choices ?? {}, field) && e!.choices[field].includes(value))) out.push(`${screen}\n${field}=${value}`);
	}
	if (Array.isArray(fields)) for (const f of fields.slice(0, MAX.fields)) {
		const option = isObj(f) ? f.option : undefined;
		if (typeof option === 'string' && OPTION.test(option) && !e?.options.includes(option)) out.push(`${screen}\n${option}`);
	}
	return out;
}

// what each contribution uses of its definition's shared entries
const usedBy = new WeakMap<SectionPart, Uses>();

// `section.fields`: keyed by each option and choice; required guards; in
// the index's order, placed by after (catalogue.ts's placeFields)
export const sectionSlot: Slot<SectionPart> = {
	key: (_file, raw) => partKeys(raw),
	check: checkPart,
	uses: p => usedBy.get(p) ?? noUses(),
	secrets: p => (own(CATALOGUE, p.screen) ? p.fields.filter(f => f.secret).map(f => ({ config: CATALOGUE[p.screen].config, option: f.option })) : []),
	whenRequired: true,
	builtIns: BUILT_IN_SECTION_PARTS,
};
