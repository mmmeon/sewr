// Form fields rendered from core's form state, with inline errors: a card
// per section, and for a repeated section a list of rows that can be
// opened, added, removed and moved. Which fields a row shows, their
// choices, its title and summary all come from core (RowView).

import {
	emptyText, errorsText, type FieldGroupView, mustOpen, rowFieldGroups, normalizeEntry, panelText, REMOVED_ON_SAVE, type RepeatedSection, type RowView, type ShownField, type SingleSection, toggleChoice, uciList, wording,
	type UciValue, validateItem,
} from '@sewr/core';
import { Component, type ComponentChildren } from 'preact';
import { useEffect, useId, useMemo, useRef, useState } from 'preact/hooks';
import { pickedText } from './save-file.ts';
import { t } from '@sewr/core';

interface FieldsProps {
	row: RowView;
	onChange: (option: string, value: UciValue) => void;
	onBlur: (option: string) => void;
	onGenerate: (option: string) => void; // a field's generate (FormState's generate())
}

// the fields a row shows: those of no group, then each group folded
// away (core's rowFieldGroups; open while it has an error to show)
function Fields({ row, onChange, onBlur, onGenerate }: FieldsProps) {
	const { fields, groups } = rowFieldGroups(row);
	const each = (list: ShownField[]) => list.map(f => (
		<FieldRow key={f.option} field={f} value={row.values[f.option]} error={row.errors[f.option]} hint={row.hints[f.option]}
			onChange={v => onChange(f.option, v)} onBlur={() => onBlur(f.option)} onGenerate={() => onGenerate(f.option)} />
	));
	return <>
		{each(fields)}
		{groups.map(g => <FieldGroup key={g.id} group={g}>{each(g.fields)}</FieldGroup>)}
	</>;
}

// a group of fields: opened when an error shows in it, never closed but by the user
function FieldGroup({ group: g, children }: { group: FieldGroupView; children: ComponentChildren }) {
	const ref = useRef<HTMLDetailsElement>(null);
	useEffect(() => {
		if (g.open && ref.current) ref.current.open = true;
	}, [g.open]);
	return (
		<details ref={ref} class="field-group" data-group={g.id}>
			<summary>{g.label}{g.text && <span class="muted"> · {g.text}</span>}</summary>
			<div>{children}</div>
		</details>
	);
}

interface SectionProps extends FieldsProps {
	section: SingleSection<any>;
	config: string; // the form's (data-section: config.section, for a search result's focus)
	disabled?: boolean;
}

export function FormSectionCard({ section, config, disabled, ...fields }: SectionProps) {
	const id = useId();
	return (
		<section class="card" data-section={`${config}.${section.section}`}>
			<h2 id={id}>{section.title}</h2>
			{section.help && <p class="muted">{section.help}</p>}
			<fieldset class="fields" aria-labelledby={id} disabled={disabled}>
				<Fields {...fields} />
			</fieldset>
		</section>
	);
}

// what a screen adds to a row: before its title (e.g. a status dot), after
// its summary (e.g. what else refers to it), above its fields when it's
// open (e.g. live state and actions), below them (another section's rows
// in it: a WireGuard interface's peers); open: whatever the user chose
export interface RowParts {
	badge?: ComponentChildren;
	after?: ComponentChildren;
	extra?: ComponentChildren;
	below?: ComponentChildren;
	open?: boolean;
}

interface RepeatedProps {
	section: RepeatedSection<any>;
	config: string;     // the form's (data-section: config.@type)
	rows: RowView[];
	nested?: boolean;   // in another section's row: a heading of its own level, no card
	addNote?: string;   // why no row can be added now (instead of the button)
	parts?: (row: RowView, index: number) => RowParts | undefined;
	disabled?: boolean; // no edits now (an apply is under way)
	writable: boolean;  // rows can be added, removed and moved at all
	missing?: string;   // the config, when its file isn't there: nothing to add to
	focus?: { key: string }; // a row to open and move to (each new object once)
	onChange: (row: number, option: string, value: UciValue) => void;
	onBlur: (row: number, option: string) => void;
	onGenerate: (row: number, option: string) => void;
	onAdd: () => void;
	onRemove: (row: number) => void;
	onRestore: (row: number) => void;
	onMove: (row: number, by: -1 | 1) => void;
}

// Every section of a type: a line per row, opened to edit it. New rows and
// rows with errors to show are open.
export function RepeatedSectionCard({ section: s, config, rows, nested, addNote, disabled, writable, missing, focus, parts, ...on }: RepeatedProps) {
	const id = useId();
	const [open, setOpen] = useState<Set<string>>(new Set());
	// what rows get to call: the same functions every time (a row whose
	// props are the same isn't drawn again: SameRow), calling those of the
	// latest props (a row's index is its place as last drawn)
	const latest = useRef(on);
	latest.current = on;
	const handlers = useMemo((): RowHandlers => ({
		onChange: (r, o, v) => latest.current.onChange(r, o, v),
		onBlur: (r, o) => latest.current.onBlur(r, o),
		onGenerate: (r, o) => latest.current.onGenerate(r, o),
		onRemove: r => latest.current.onRemove(r),
		onRestore: r => latest.current.onRestore(r),
		onMove: (r, by) => latest.current.onMove(r, by),
		onToggle: key => setOpen(o => {
			const next = new Set(o);
			if (!next.delete(key)) next.add(key);
			return next;
		}),
	}), []);
	const editable = writable && !disabled;
	useEffect(() => {
		if (focus) setOpen(o => new Set(o).add(focus.key));
	}, [focus]);
	const Heading = nested ? 'h3' : 'h2';
	return (
		<section class={nested ? 'nested' : 'card'} data-section={`${config}.@${s.type}`}>
			<Heading id={id}>{s.title}</Heading>
			{s.help && <p class="muted">{s.help}</p>}
			{rows.length === 0 && <p class="muted">{emptyText(s, missing)}</p>}
			<ul class="items" aria-labelledby={id}>
				{rows.map((r, i) => {
					const p = parts?.(r, i);
					return (
						<SameRow key={r.key} section={s} row={r} index={i} last={i === rows.length - 1} parts={p}
							open={open.has(r.key) || mustOpen(r) || !!p?.open}
							focus={focus?.key === r.key ? focus : undefined} disabled={disabled} editable={editable} on={handlers} />
					);
				})}
			</ul>
			{writable && s.add && !missing && !addNote && <div class="actions">
				<button type="button" class="secondary" disabled={disabled} onClick={on.onAdd}>{s.add.label}</button>
			</div>}
			{writable && addNote && <p class="muted small">{addNote}</p>}
		</section>
	);
}

type RowHandlers = Pick<RepeatedProps, 'onChange' | 'onBlur' | 'onGenerate' | 'onRemove' | 'onRestore' | 'onMove'> & { onToggle: (key: string) => void };

interface RowProps {
	section: RepeatedSection<any>;
	row: RowView;       // core keeps a row's view the same object while it shows the same
	parts?: RowParts;   // (a screen's: new elements each time, so such rows are always drawn)
	index: number;
	last: boolean;
	open: boolean;
	focus?: object;
	disabled?: boolean;
	editable: boolean;
	on: RowHandlers;    // the same object every time
}

// A row drawn again only when one of its props is another value or object
// than last time, or the language changed (its own words): a keystroke in
// one row draws that row, not every row. Nothing here says which props
// matter: each is compared.
class SameRow extends Component<RowProps> {
	#worded = -1; // the language's version it was drawn in (wording.version)

	override shouldComponentUpdate(next: RowProps): boolean {
		if (this.#worded !== wording.version) return true;
		const was = this.props as unknown as Record<string, unknown>, now = next as unknown as Record<string, unknown>;
		const keys = new Set([...Object.keys(was), ...Object.keys(now)]);
		for (const k of keys) if (!Object.is(was[k], now[k])) return true;
		return false;
	}

	override render(props: RowProps) {
		this.#worded = wording.version;
		return <Row {...props} />;
	}
}

function Row({ section: s, row: r, index: i, last, open, focus, disabled, editable, parts, on }: RowProps) {
	const id = useId();
	const ref = useRef<HTMLLIElement>(null);
	const title = r.title ?? '';
	const line = r.summary;
	const errors = errorsText(r);

	// a row to go to (one just added, or the lease a "make static" link is
	// for), once it's open
	const went = useRef<object>(undefined);
	useEffect(() => {
		if (!focus || !open || went.current === focus || !ref.current) return;
		went.current = focus;
		ref.current.scrollIntoView({ block: 'center' });
		ref.current.querySelector<HTMLElement>('fieldset input, fieldset select')?.focus({ preventScroll: true });
	}, [focus, open]);

	return (
		<li ref={ref} class="row" data-removed={r.removed || undefined} data-new={r.name === undefined || undefined}>
			<div class="item-head">
				<button type="button" class="row-toggle" aria-expanded={open && !r.removed} aria-controls={id}
					disabled={r.removed} onClick={() => on.onToggle(r.key)}>
					{parts?.badge}{parts?.badge && ' '}
					<strong>{title}</strong>
					{line && <span class="muted"> · {line}</span>}
					{parts?.after}
					{r.name === undefined && <span class="muted"> · {t('sewr.web.form.new_row', 'new')}</span>}
					{errors && !open && <span class="field-error"> · {errors}</span>}
				</button>
				{editable && <div class="item-actions">
					{s.sortable && !r.removed && <>
						<button type="button" class="link" disabled={i === 0} aria-label={t('sewr.web.form.move_up', 'Move {title} up', { title })} onClick={() => on.onMove(i, -1)}>↑</button>
						<button type="button" class="link" disabled={last} aria-label={t('sewr.web.form.move_down', 'Move {title} down', { title })} onClick={() => on.onMove(i, 1)}>↓</button>
					</>}
					{s.remove && (r.removed
						? <button type="button" class="link" onClick={() => on.onRestore(i)}>{t('sewr.web.form.undo', 'Undo')}</button>
						: <button type="button" class="link" aria-label={t('sewr.web.form.remove', 'Remove {title}', { title })} onClick={() => on.onRemove(i)}>{t('sewr.core.common.remove', 'Remove')}</button>)}
				</div>}
			</div>
			{r.removed && !r.removeError && <p class="muted small">{REMOVED_ON_SAVE()}</p>}
			{r.removed && r.removeError && <p class="field-error" role="alert">{r.removeError}</p>}
			{r.removed && r.note && <p class="notice small" data-state="warn" role="note">{r.note}</p>}
			{open && !r.removed && parts?.extra && <div class="row-extra">{parts.extra}</div>}
			{open && !r.removed && r.locked && <p class="notice small" data-state="warn" role="note">{r.locked}</p>}
			{open && !r.removed && (
				<fieldset class="fields" id={id} aria-label={title} disabled={disabled || !editable}>
					<Fields row={r} onChange={(o, v) => on.onChange(i, o, v)} onBlur={o => on.onBlur(i, o)} onGenerate={o => on.onGenerate(i, o)} />
				</fieldset>
			)}
			{open && !r.removed && parts?.below}
		</li>
	);
}

interface FieldProps {
	field: ShownField;
	value: UciValue | undefined;
	error?: string;
	hint?: string;  // said at the field, not blocking
	onChange: (v: UciValue) => void;
	onBlur: () => void;
	onGenerate: () => void;
}

// a field's help and error, which aria-describedby points at
function FieldNotes({ id, field, error, hint }: { id: string; field: ShownField; error?: string; hint?: string }) {
	return <>
		{field.help && <p class="help muted" id={`${id}-help`}>{field.help}</p>}
		{error && <p class="field-error" id={`${id}-error`}>{error}</p>}
		{hint && !error && <p class="help notice" data-state="warn" id={`${id}-hint`}>{hint}</p>}
	</>;
}

// several lines, a local file read into them if the field takes one
function TextareaField({ field: f, value, onChange, ...common }: { id: string; field: ShownField; value: string; onChange: (v: UciValue) => void; disabled?: boolean; onBlur: () => void; 'aria-invalid'?: boolean; 'aria-describedby'?: string }) {
	const [said, setSaid] = useState<string>();
	const pick = async (e: Event) => {
		const got = await pickedText(e, f.binary);
		if (!got) return;
		const tv = 'error' in got ? got : panelText(got.text);
		setSaid('error' in tv ? tv.error : undefined);
		if (!('error' in tv)) onChange(tv.value);
	};
	return <>
		<textarea {...common} rows={8} spellcheck={false} autoCapitalize="off" autocomplete="off" placeholder={f.placeholder} value={value}
			onInput={e => onChange((e.target as HTMLTextAreaElement).value)} />
		{f.file && <input type="file" aria-label={t('sewr.core.common.label_a_file', '{label}: a file', { label: f.label })} disabled={common.disabled} onChange={e => void pick(e)} />}
		{said && <p class="field-error">{said}</p>}
	</>;
}

function FieldRow({ field: f, value, error, hint, onChange, onBlur, onGenerate }: FieldProps) {
	const id = useId();
	const [reveal, setReveal] = useState(false);
	const described = [error && `${id}-error`, hint && !error && `${id}-hint`, f.help && `${id}-help`].filter(Boolean).join(' ') || undefined;
	const common = { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': described, disabled: f.readOnly || undefined, onBlur };
	const str = typeof value === 'string' ? value : '';

	let control;
	switch (f.type) {
		case 'textarea':
			control = <TextareaField {...common} field={f} value={str} onChange={onChange} />;
			break;
		case 'flag':
			return (
				<div class="field field-flag" data-option={f.option}>
					<label>
						<input type="checkbox" {...common} checked={str === '1'}
							onChange={e => onChange((e.target as HTMLInputElement).checked ? '1' : '0')} />
						{f.label}
					</label>
					<FieldNotes id={id} field={f} error={error} hint={hint} />
				</div>
			);
		case 'select': {
			const choices = f.choices ?? [];
			control = (
				<select {...common} value={str} onChange={e => onChange((e.target as HTMLSelectElement).value)}>
					{/* nothing chosen: says so (a required one can't be chosen back) */}
					{!str && !choices.some(([c]) => c === '') && <option value="" disabled={f.required}>—</option>}
					{choices.map(([c, label]) => <option key={c} value={c}>{label}</option>)}
				</select>
			);
			break;
		}
		case 'list':
			if (f.choices) return (
				<fieldset class="field field-choices" data-option={f.option} aria-describedby={described}>
					<legend>{f.label}</legend>
					<Checkboxes field={f} items={uciList(value)} invalid={!!error} onChange={onChange} onBlur={onBlur} />
					<FieldNotes id={id} field={f} error={error} hint={hint} />
				</fieldset>
			);
			control = <ListInput field={f} items={uciList(value)} common={common} showInvalid={!!error} onChange={onChange} />;
			break;
		default:
			control = (
				<input {...common} type={(f.secret && !reveal ? 'password' : 'text') as 'text'} inputMode={f.type === 'number' ? 'numeric' : undefined} value={str}
					placeholder={f.placeholder ?? f.default} required={f.required} spellcheck={false} autocomplete={f.secret ? 'new-password' : 'off'}
					list={f.suggestions?.length ? `${id}-list` : undefined}
					onInput={e => onChange((e.target as HTMLInputElement).value)} />
			);
			// values offered while typing; any other is fine too
			if (f.suggestions?.length) control = <>
				{control}
				<datalist id={`${id}-list`}>
					{f.suggestions.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
				</datalist>
			</>;
			// a value the page or the router can make up (a random prefix, a key)
			if (f.generate) control = (
				<div class="with-action">
					{control}
					<button type="button" class="link" disabled={f.readOnly} onClick={() => {
						onGenerate();
						onBlur();
					}}>{f.generate.label}</button>
				</div>
			);
			// a secret: masked until asked
			if (f.secret) control = (
				<div class="secret">
					{control}
					<button type="button" class="link" aria-pressed={reveal} aria-controls={id} onClick={() => setReveal(r => !r)}>
						{reveal ? t('sewr.core.common.hide', 'Hide') : t('sewr.web.form.show', 'Show')}
					</button>
				</div>
			);
	}
	return (
		<div class="field" data-option={f.option}>
			<label for={id}>{f.label}{f.required && <span class="muted" aria-hidden="true"> *</span>}</label>
			{control}
			<FieldNotes id={id} field={f} error={error} hint={hint} />
		</div>
	);
}

// a list of some of the choices: a checkbox each, in the choices' order
function Checkboxes({ field: f, items, invalid, onChange, onBlur }: {
	field: ShownField; items: string[]; invalid: boolean; onChange: (v: string[]) => void; onBlur: () => void;
}) {
	const choices = f.choices ?? [];
	return (
		<div class="choices">
			{choices.map(([c, label]) => (
				<label key={c}>
					<input type="checkbox" checked={items.includes(c)} aria-invalid={invalid || undefined} onBlur={onBlur}
						onChange={() => onChange(toggleChoice(f, items, c))} />
					{label}
				</label>
			))}
		</div>
	);
}

// one input per entry, plus an empty one to add another
// (invalid entries marked once the list shows its error); read-only: the
// entries only
function ListInput({ field: f, items, common, showInvalid, onChange }: {
	field: ShownField; items: string[]; common: Record<string, unknown>; showInvalid: boolean; onChange: (v: string[]) => void;
}) {
	if (f.readOnly && !items.length) return <p class="muted" id={common.id as string}>{t('sewr.web.form.none', 'None')}</p>;
	const rows = f.readOnly ? items : [...items, ''];
	return (
		<ul class="list-input">
			{rows.map((item, i) => (
				<li key={i}>
					<input {...common} id={i === 0 ? common.id as string : undefined} type="text" value={item}
						aria-invalid={showInvalid && normalizeEntry(item) && validateItem(f, normalizeEntry(item)) ? true : undefined}
						aria-label={i === 0 ? undefined : `${f.label} ${i + 1}`}
						placeholder={i === items.length ? (items.length ? t('sewr.web.form.add_another', 'Add another') : f.placeholder) : undefined}
						spellcheck={false} autocomplete="off"
						onInput={e => {
							const next = [...items];
							next[i] = (e.target as HTMLInputElement).value;
							onChange(next);
						}} />
					{i < items.length && !f.readOnly && <button type="button" class="link" aria-label={t('sewr.web.form.remove_item', 'Remove {item}', { item: item || t('sewr.web.form.entry', 'entry') })}
						onClick={() => onChange(items.filter((_, j) => j !== i))}>{t('sewr.core.common.remove', 'Remove')}</button>}
				</li>
			))}
		</ul>
	);
}
