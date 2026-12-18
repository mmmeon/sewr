// A settings form in the terminal, rendering core's FormState as the
// web's form.tsx and settings.tsx do: the same definitions, the same
// checks, Save stages the edits and the bar applies them. Its sections
// become the lines items.tsx lays out and moves through (a field a line;
// a repeated section's rows, opened with Enter): which fields a row shows,
// their choices, errors and hints all come from core (RowView); errors
// show once a field is left, all of them after a Save. s saves, R resets;
// on a repeated section's row n adds one, d removes one (again: takes it
// back), [ and ] move it.
//
// formView(def) is a page that's just a form: a line in pages.ts. What a
// page adds (FormPage, from core's view of the page) is laid out here
// too: notes above and below, the sections shown (a tab), what a row
// adds (a state dot, its live state, buttons, fields that aren't its
// options: a zone's forwardings), and lines before and after the form:
// any of items.tsx's (notes, headings, buttons, fields of the page's own,
// tables the cursor goes through) and other forms' sections ({ form }),
// which s saves and R resets with this one.

import {
	emptyText, errorsText, type FormDef, type FormValues, isRepeated, mustOpen, nestedSections, NOT_CONFIGURED, NOT_IN_DEMO_SETTINGS, protect, READ_ONLY_ACCOUNT, REMOVED_ON_SAVE, type RepeatedSection, RISK,
	fieldGroupOf, focusSection, panelText, parseFocus, rowFieldGroups, type RowView, type SettingsForm, settingsLoadErrorText, type ShownField, topSections, type UciValue, errorText,
} from '@sewr/core';
import { Text } from './ink-text.tsx';
import { type ComponentType, type ReactNode, useEffect, useRef, useState } from 'react';
import type { PageLine, RowAction } from './cursor.tsx';
import { panelFile } from './files.ts';
import { useReloadWhenLive, useSettingsForm } from './hooks.ts';
import { type Cell, type Entry, type ItemCtx, ItemsView } from './items.tsx';
import { LoadFailed, retryText, type ViewProps } from './parts.tsx';
import { G, SEP } from './glyphs.ts';
import { LOADING, t } from '@sewr/core';
import { keyHint, moveHint, useKeys, useTakeBack } from './keys.ts';

export type { Note, PageLine, RowAction, TailLine } from './cursor.tsx';

// another form's sections among the page's lines (writable: the session
// may change it; sections: those shown, all by default)
export interface FormLines {
	key: string;
	form: SettingsForm<any>;
	writable: boolean;
	sections?: number[];
	hidden?: boolean; // in a tab not shown: no lines, still saved with the page's
}

// a line before or after the form: any of items.tsx's, or another form's sections
export type FormLine = Entry | FormLines;
const isForm = (l: FormLine): l is FormLines => 'form' in l;

// What a page adds to its form. row: what a repeated section's row adds;
// head, tail: lines before and after the form, scrolled with it.
export interface FormPage {
	before?: PageLine[]; // above the form
	after?: PageLine[];  // below it
	only?: number[];      // the sections shown (all by default; the others are saved too)
	hidden?: boolean;     // none of its lines (a plugin page's form in a tab not chosen), its edits kept
	row?: (section: number, row: RowView) => RowParts | undefined;
	head?: FormLine[];
	tail?: FormLine[];
	// a line to go to (a new object each time): a line of the page's own
	// (key), or a row of the form (its section and form key)
	focus?: { key: string } | { section: number; row: string };
	keys?: string;        // the page's own keys, for the keys line
	onKey?: (input: string, at: ItemCtx) => boolean; // a key of the page's own (before the form's), true if it took it
}

export interface RowParts {
	badge?: ReactNode;    // before its title
	after?: string;       // after its summary
	lines?: ReactNode[];  // open: above its fields
	actions?: RowAction[]; // open: a line each, Enter does it (not an edit: also read-only)
	fields?: VirtualField[]; // open: fields that aren't its options, after its own
}

// a field the form doesn't have (a zone's forwardings, as a list of
// choices): shown and changed like the row's own, its value given, set
// with each change (from the value as it is then: set looks)
export interface VirtualField {
	field: ShownField;
	value: UciValue | undefined;
	set: (v: UciValue) => void;
	readOnly?: boolean; // none: as the form is (a panel's field is the panel's, not the settings')
}

// where a line of a form is: its form, section and row (a section's "add"
// line: no row); add: what a new row starts with (a row's own section's:
// its parent's)
interface At {
	sortable?: boolean;
	form: SettingsForm<any>;
	section: number;
	row?: number;
	add?: FormValues;
}
// an entry's data as a form's place (a page's own entries beside it have their own)
const atOf = (data: unknown) => (typeof data === 'object' && data !== null && 'form' in data && 'section' in data ? data as At : undefined);

const prefix = (s: SettingsForm<any>) => `${s.form.def.config}:`;
const rowKey = (s: SettingsForm<any>, i: number, r: RowView) => `${prefix(s)}${i}/${r.key}`;
const fieldKey = (s: SettingsForm<any>, i: number, r: RowView, f: ShownField) => `${rowKey(s, i, r)}/${f.option}`;
const groupKey = (s: SettingsForm<any>, i: number, r: RowView, group: string) => `${rowKey(s, i, r)}/~${group}`;
// a row's line opened to show a field: the row, and the group it's in
const opens = (s: SettingsForm<any>, i: number, r: RowView, option?: string) => {
	const g = option ? fieldGroupOf(r, option) : undefined;
	return g ? [rowKey(s, i, r), groupKey(s, i, r, g)] : rowKey(s, i, r);
};

// a form's sections as lines (page: what its page adds; sections: those
// shown). A section shown in another's rows (a WireGuard interface's
// peers) is in each such row, after its fields, a level deeper.
function formEntries(s: SettingsForm<any>, writable: boolean, page: FormPage = {}, sections?: number[]): Entry[] {
	const { form, settling } = s;
	const st = form.state;
	const p = prefix(s);
	// laid out before the config's reply: the sections' headings, each
	// loading (a failed load says so instead, ItemsView's status)
	if (!st.loaded) return st.loadError ? [] : topSections(form.def, sections).flatMap(i => [
		{ key: `${p}${i}/title`, heading: form.def.sections[i].title },
		{ key: `${p}${i}/loading`, note: { text: LOADING(), dim: true } },
	]);
	const busy = settling || st.saving;
	// a row's fields: those of no group, then each group a line of its
	// own (Enter opens it; open while it has an error to show; its mark
	// where the fields' labels start), its fields a level deeper (core's
	// rowFieldGroups)
	// (more: lines of the row's own after its fields, before the groups)
	const fields = (i: number, r: RowView, j: number, indent: string, add?: FormValues, more: Entry[] = []): Entry[] => {
		const { fields: own, groups } = rowFieldGroups(r);
		return [
			...fieldsOf(i, r, j, indent, own, add),
			...more,
			...groups.map((g): Entry => ({
				key: groupKey(s, i, r, g.id), data: { form: s, section: i, row: j, add } satisfies At,
				row: {
					line: on => <Text>{indent.slice(3)}<Text inverse={on}>{g.label}</Text>{g.text && <Text dimColor>{SEP}{g.text}</Text>}</Text>,
					fields: fieldsOf(i, r, j, `${indent}  `, g.fields, add),
					open: g.open,
				},
			})),
		];
	};
	const fieldsOf = (i: number, r: RowView, j: number, indent: string, list: ShownField[], add?: FormValues): Entry[] => list.map(f => ({
		key: fieldKey(s, i, r, f), data: { form: s, section: i, row: j, add } satisfies At,
		field: {
			field: f, value: r.values[f.option], indent, readOnly: !writable, busy,
			set: v => form.change(i, f.option, v, j), leave: () => form.blur(i, f.option, j),
			generate: () => void form.generate(i, f.option, j),
			...(f.type === 'textarea' ? { path: async (typed: string) => {
				try {
					const tv = panelText(await panelFile(typed, f.binary));
					if ('error' in tv) return tv.error;
					form.change(i, f.option, tv.value, j);
					form.blur(i, f.option, j);
					return undefined;
				} catch (e) {
					return errorText(e);
				}
			} } : {}),
			error: r.errors[f.option], hint: r.hints[f.option],
		},
	}));
	// a repeated section's rows (rows: the section's, or a row's own, with
	// their places), its empty line and its add line; depth: '' at the top
	const rowsOf = (i: number, rows: { row: RowView; index: number }[], depth: string, under = '', more: { add?: FormValues; addNote?: string; as?: RepeatedSection<any> } = {}): Entry[] => {
		const sec = more.as ?? form.def.sections[i];
		if (!isRepeated(sec)) return [];
		const out: Entry[] = [];
		// (a note: it wraps, and takes the rows it's drawn in)
		if (!rows.length) out.push({ key: `${p}${i}/${under}empty`, note: { text: `${depth}${emptyText(sec, st.sections[i].missing ? form.def.config : undefined, st.sections[i].missing === 'demo')}`, dim: true } });
		// what the page adds to each row (asked once a row)
		const partsOf = rows.map(x => page.row?.(i, x.row));
		// rows in columns (the section's, at the top, none with a badge) under
		// their headings; the cells worked out here, the only client with columns
		const cols = !depth && sec.columns && !partsOf.some(x => x?.badge) ? sec.columns : undefined;
		const cells = cols ? rows.map(x => cols.cells.map(c => c.cell(x.row.values, form.context, x.row.name) ?? '')) : [];
		const table = `${p}${i}`;
		// (a column empty in every row left out)
		const filled = cols ? cols.cells.map((_, k) => cells.some(c => c[k])) : [];
		if (cols && rows.length) out.push({ key: `${p}${i}/${under}cols`, table, columns: [{ text: cols.title, width: 'fit' }, ...cols.cells.filter((_, k) => filled[k]).map(c => ({ text: c.header, width: 'fit' as const })), { text: '' }] });
		for (const [n, { row: r, index: j }] of rows.entries()) {
			const parts = partsOf[n];
			const errors = errorsText(r);
			const inner = nestedSections(form.def, form.state, i, r);
			const indent = `${depth}   `;
			out.push({
				key: rowKey(s, i, r), data: { form: s, section: i, row: j, add: more.add, sortable: !!sec.sortable } satisfies At,
				row: {
					...cols ? { table, columns: (opened: boolean) => rowCells(r, cells[n], filled, parts?.after, errors && !opened ? errors : undefined) } : {},
					line: (on, opened) => (
						<Text>
							{depth}
							{parts?.badge}{parts?.badge && ' '}
							<Text inverse={on} strikethrough={r.removed} bold>{r.title ?? ''}</Text>
							{r.summary && <Text dimColor>{SEP}{r.summary}</Text>}
							{parts?.after && <Text dimColor>{SEP}{parts.after}</Text>}
							{r.name === undefined && <Text dimColor>{SEP}{t('sewr.tui.form.new_row', 'new')}</Text>}
							{r.removed && <Text color="yellow">{SEP}{REMOVED_ON_SAVE()}</Text>}
							{errors && !opened && <Text color="red">{SEP}{errors}</Text>}
						</Text>
					),
					always: [
						r.removed && r.removeError && <Text color="red" wrap="truncate">{r.removeError}</Text>,
						r.removed && r.note && <Text color="yellow" wrap="truncate">{r.note}</Text>,
					].filter(l => !!l),
					lines: [...(parts?.lines ?? []), r.locked && <Text color="yellow" wrap="truncate">{r.locked}</Text>].filter(l => !!l),
					actions: parts?.actions,
					fields: [
						...fields(i, r, j, indent, more.add, (parts?.fields ?? []).map((x): Entry => ({
							key: fieldKey(s, i, r, x.field), data: { form: s, section: i, row: j } satisfies At,
							field: { field: x.field, value: x.value, set: x.set, indent, readOnly: x.readOnly ?? !writable, busy },
						}))),
						...inner.sections.flatMap(n => [
							{ key: `${rowKey(s, i, r)}/${n.section}/title`, node: () => <Text bold>{indent}{n.shown.title}</Text> },
							...rowsOf(n.section, n.rows, indent, `${r.key}/`, { add: n.add, addNote: n.addNote, as: n.shown }),
						]),
					],
					open: (mustOpen(r) || inner.open) && !r.removed,
					opens: !r.removed,
				},
			});
		}
		if (writable && sec.add && !st.sections[i].missing) {
			const add = sec.add;
			const addNote = more.addNote ?? add.note?.(form.context);
			if (addNote) out.push({ key: `${p}${i}/${under}+note`, node: () => <Text dimColor>{depth}  {addNote}</Text> });
			else out.push({
				key: `${p}${i}/${under}+`, select: true, data: { form: s, section: i, add: more.add } satisfies At,
				node: on => <Text><Text color={on ? 'cyan' : undefined}>{on ? G.next : ' '} </Text>{depth}<Text inverse={on} dimColor={!on}>+ {add.label}</Text></Text>,
			});
		}
		return out;
	};
	const out: Entry[] = [];
	for (const i of topSections(form.def, sections)) {
		const sec = form.def.sections[i];
		// a heading: a line before it (items.tsx)
		out.push({ key: `${p}${i}/title`, heading: sec.title });
		if (sec.help) out.push({ key: `${p}${i}/help`, node: () => <Text dimColor wrap="truncate">{sec.help}</Text> });
		const rows = st.sections[i].rows;
		if (!isRepeated(sec)) {
			if (rows[0]) out.push(...fields(i, rows[0], 0, ' '));
			else out.push({ key: `${p}${i}/none`, node: () => <Text dimColor>{st.sections[i].missing === 'demo' ? NOT_IN_DEMO_SETTINGS() : NOT_CONFIGURED()}</Text> });
			continue;
		}
		out.push(...rowsOf(i, rows.map((row, index) => ({ row, index })), ''));
	}
	return out;
}

// a row in its section's columns: its title, its cells, and what's to say
// about it (cells: the section's columns'; filled: those shown; after: what its page adds; errors: while it's closed)
function rowCells(r: RowView, cells: string[], filled: boolean[], after?: string, errors?: string): Cell[] {
	const said = [after, r.name === undefined ? 'new' : '', r.removed ? REMOVED_ON_SAVE() : '', errors].filter(Boolean).join(SEP);
	return [
		{ text: r.title ?? '', width: 'fit', bold: true, strike: r.removed },
		...cells.filter((_, k) => filled[k]).map(text => ({ text, width: 'fit' as const, dim: true, strike: r.removed })),
		{ text: said, color: errors ? 'red' : r.removed ? 'yellow' : undefined, dim: !errors && !r.removed },
	];
}

// another form's lines: its sections, and what's to say about it
function otherForm(l: FormLines): Entry[] {
	if (l.hidden) return [];
	const v = l.form.view;
	if (v.loadError) return [{ key: `${l.key}-error`, note: { text: settingsLoadErrorText(v.loadError), color: 'red' } }];
	if (!v.loaded) return [{ key: `${l.key}-loading`, note: { text: LOADING(), dim: true } }];
	return [
		...formEntries(l.form, l.writable, {}, l.sections),
		...(v.notice ? [{ key: `${l.key}-notice`, note: { text: v.notice, color: 'yellow' } }] : []),
	];
}

export interface FormProps<C> {
	settings: SettingsForm<C>;
	writable: boolean; // the session may change it
	width: number;
	height: number;    // rows the form may use, after included
	page?: FormPage;   // what the page adds
	// what the page is opened for (its query): a search result's setting
	// (focus, core's parseFocus), in this form or one of the page's
	// others: the cursor on it, its row opened, once that form has loaded;
	// each query once (the same result picked again is a new one)
	target?: Record<string, string>;
}

export function SettingsFormView<C>({ settings, writable, width, height, page = {}, target }: FormProps<C>) {
	const { form, view: f, settling, focus } = settings;
	const others = [...page.head ?? [], ...page.tail ?? []].filter(isForm);
	// (a form over several tabs is in several lines: once here)
	const forms = [{ s: settings as SettingsForm<any>, writable }, ...others.map(o => ({ s: o.form, writable: o.writable }))].filter((x, i, all) => all.findIndex(y => y.s === x.s) === i);
	const dirty = forms.some(x => x.writable && x.s.view.dirty);
	const saving = forms.some(x => x.s.view.saving);
	const busy = settling || saving;
	// a Save of several forms where one stopped: which were staged
	const [saved, setSaved] = useState<string>();
	// (until the edits left are saved or reset)
	useEffect(() => setSaved(undefined), [dirty]);

	const lines = (list: FormLine[] | undefined) => (list ?? []).flatMap(l => (isForm(l) ? otherForm(l) : [l]));
	const entries = (): Entry[] => {
		const head = lines(page.head);
		return [
			// (the form's first heading has a line before it)
			...head,
			...(page.hidden ? [] : formEntries(settings, writable, page, page.only)),
			...lines(page.tail),
		];
	};

	// a row to go to (a static lease just made, an interface's server): opened, the cursor on it
	const [goTo, setGoTo] = useState<{ key: string; open?: string | string[] }>();
	useEffect(() => {
		if (!focus || !f.loaded) return;
		const i = f.sections.findIndex(x => x.rows.some(r => r.key === focus.key));
		const r = i >= 0 ? f.sections[i].rows.find(x => x.key === focus.key) : undefined;
		if (!r) return;
		const first = r.fields.find(x => !x.readOnly);
		setGoTo({ open: opens(settings, i, r, first?.option), key: first && writable ? fieldKey(settings, i, r, first) : rowKey(settings, i, r) });
	}, [focus]);
	useEffect(() => {
		const to = page.focus;
		if (!to) return;
		if ('key' in to) return setGoTo({ key: to.key });
		const r = f.loaded ? f.sections[to.section]?.rows.find(x => x.key === to.row) : undefined;
		if (r) setGoTo({ key: rowKey(settings, to.section, r) });
	}, [page.focus]);
	const targeted = useRef<object>(undefined);
	const loadedForms = forms.map(x => x.s.view.loaded).join();
	useEffect(() => {
		const spec = parseFocus(target?.focus);
		if (!target || !spec || targeted.current === target) return;
		for (const { s } of forms) {
			const i = focusSection(s.form.def, spec);
			if (i < 0) continue;
			if (!s.view.loaded) return; // (again once it has)
			targeted.current = target;
			const r = s.view.sections[i].rows.find(x => !x.removed);
			if (!r) return;
			const field = spec.option ? r.fields.find(x => x.option === spec.option) : undefined;
			return setGoTo({ open: opens(s, i, r, field?.option), key: field ? fieldKey(s, i, r, field) : rowKey(s, i, r) });
		}
	}, [target, loadedForms]);

	// A Save core asks about first (a form's question()): asked, its yes
	// saves with the question's token (taken back once the question no
	// longer holds); each form's question in turn.
	const { ask } = useKeys();
	const askSave = useTakeBack(ask, token => forms.some(x => x.writable && x.s.view.dirty && x.s.form.question()?.token === token));
	const save = async (tokens: ReadonlyMap<SettingsForm<any>, string> = new Map()) => {
		const todo = forms.filter(x => x.writable && x.s.view.dirty);
		for (const x of todo) {
			const q = x.s.form.question();
			if (q && tokens.get(x.s) !== q.token) return askSave(q.token, q, () => void save(new Map([...tokens, [x.s, q.token]])));
		}
		const done = await Promise.all(todo.map(x => x.s.form.save(tokens.get(x.s))));
		const name = (x: (typeof todo)[number]) => x.s.form.def.sections[0]?.title ?? x.s.form.def.config;
		if (done.some(Boolean) && !done.every(Boolean))
			setSaved(protect('error', t('sewr.tui.form.staged_not_saved_see_the', '{staged}: staged. {failed}: not saved, see the messages there.', { staged: todo.filter((_, k) => done[k]).map(name).join(', '), failed: todo.filter((_, k) => !done[k]).map(name).join(', ') })));
	};
	const onKey = (input: string, _: unknown, at: ItemCtx): boolean => {
		if (!f.loaded) {
			if (input === 'r' && f.loadError) return void form.load(), true;
			// (laid out before its reply: the page's own lines, and their keys, are there)
			return f.loadError ? true : !!page.onKey?.(input, at);
		}
		// (a cached copy whose own read failed)
		if (f.stale && input === 'r' && f.loadError) return void form.load(), true;
		if (input === 's' && dirty && !busy) return void save(), true;
		if (input === 'R' && dirty && !saving) {
			for (const x of forms) if (x.writable && x.s.view.dirty) x.s.form.reset();
			return true;
		}
		if (page.onKey?.(input, at)) return true;
		const where = atOf(at.data);
		if (!where) return false;
		const { form: s, section: i } = where;
		const ok = forms.find(x => x.s === s)?.writable && !s.settling && !s.view.saving;
		const sec = s.form.def.sections[i];
		if (!ok || !isRepeated(sec)) return false;
		// a new row at the end of a section, the cursor on its first field
		const addRow = () => {
			const j = s.form.add(i, where.add);
			const added = j >= 0 && s.form.state.sections[i].rows[j];
			const first = added && added.fields.find(x => !x.readOnly);
			if (added) at.set(first ? fieldKey(s, i, added, first) : rowKey(s, i, added));
			return true;
		};
		if (at.kind === 'node') return (input === '\r' || input === ' ') && !!at.key?.endsWith('/+') ? addRow() : false;
		if (where.row === undefined) return false;
		const r = s.form.state.sections[i].rows[where.row];
		if (input === 'n' && sec.add) return addRow();
		if (input === 'd' && sec.remove) {
			if (r.removed) s.form.restore(i, where.row);
			else s.form.remove(i, where.row);
			at.set(r.name === undefined ? undefined : rowKey(s, i, r));
			return true;
		}
		if ((input === '[' || input === ']') && where.sortable && !r.removed) {
			s.form.move(i, where.row, input === '[' ? -1 : 1);
			at.set(rowKey(s, i, r));
			return true;
		}
		return false;
	};

	const keys = (at: ItemCtx) => {
		const where = atOf(at.data);
		// the form the cursor is in may be another, with its own say
		const mayChange = !!where && !!forms.find(x => x.s === where.form)?.writable;
		const repeated = mayChange && where.row !== undefined && isRepeated(where.form.form.def.sections[where.section]);
		return (
			<Text dimColor wrap="truncate">
				{[
					!writable ? moveHint() : [moveHint(), keyHint('enter', t('sewr.tui.keys.hint.change', 'change'))].join(SEP),
					dirty ? (saving ? protect('state', t('sewr.tui.form.saving', 'saving{ellipsis}', { ellipsis: G.ellipsis })) : [keyHint('s', t('sewr.tui.keys.hint.save', 'save')), keyHint('R', t('sewr.tui.keys.hint.reset', 'reset'))].join(SEP)) : '',
					repeated ? [keyHint('n', t('sewr.tui.keys.hint.new', 'new')), keyHint('d', t('sewr.tui.keys.hint.remove', 'remove'))].join(SEP) : '',
					page.keys ?? '',
				].filter(Boolean).join(SEP)}
				{dirty && !saving ? <Text color="yellow">{SEP}{protect('warning', t('sewr.tui.form.unsaved_edits', 'unsaved edits'))}</Text> : ''}
			</Text>
		);
	};

	return (
		<ItemsView entries={entries} width={width} height={height} focus={goTo} onKey={(input, key, at) => onKey(key.return ? '\r' : input, key, at)} keys={keys}
			status={!f.loaded && f.loadError && <LoadFailed text={settingsLoadErrorText(f.loadError)} />}
			before={[
				...(page.before ?? []),
				!writable && { text: READ_ONLY_ACCOUNT(), dim: true },
				f.notice && { text: f.notice, color: 'yellow' },
				f.risk && { text: RISK[f.risk], color: 'yellow' },
				// (a cached copy until the form's own read is in: core's page-cache.ts)
				f.stale && (f.loadError ? { text: retryText(settingsLoadErrorText(f.loadError)), color: 'red' } : { text: LOADING(), dim: true, stale: true }),
				settling && !f.stale && { text: protect('state', t('sewr.tui.form.an_apply_is_under_way', 'An apply is under way: changes wait until it\'s done.')), dim: true },
			]}
			after={[
				...forms.map(x => x.s.view.saveError && { text: x.s.view.saveError, color: 'red' }),
				saved && { text: saved, color: 'yellow' },
				...(page.after ?? []),
			]} />
	);
}

// A page that's a form (a line in pages.ts); usePage: what the page adds
// (a hook: it may hold state of its own; empty lines are left out).
export function formView<C>(def: FormDef<C>, usePage?: (props: ViewProps, settings: SettingsForm<C>) => FormPage): ComponentType<ViewProps> {
	return function FormPage(props: ViewProps) {
		const settings = useSettingsForm(def, props);
		useFormReload(settings);
		const page = usePage?.(props, settings);
		return <SettingsFormView target={props.query} settings={settings} writable={props.writable} width={props.width} height={props.height} page={page} />;
	};
}

// a form's first load the session's end cut short: again once the shell lets pages load
// (a cached copy's too)
export const useFormReload = (s: SettingsForm<any>) =>
	useReloadWhenLive(() => (!s.form.state.loaded || !!s.form.state.stale) && !s.form.state.loadError, () => void s.form.load());
