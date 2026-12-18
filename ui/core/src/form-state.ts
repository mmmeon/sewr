// Editing a settings form: the values as loaded and as edited, rows added,
// removed and moved, which errors to show, and Save. The web screen renders
// the state and calls the methods; like Changes, subscribers get every new
// state.
//
// Rows are addressed by section and position (a section of one UCI section
// has one row, 0); errors and what the user has left follow a row's key,
// so they stay with it when rows move.
//
// Loading again keeps the edits only when this session's own actions
// explain what changed on the router: its Saves (also one that stopped part
// way), its revert, its apply (see carry). After any other change the
// edits are dropped and the page says so: UCI's names for anonymous
// sections can't tell which entry an edit was for any more.
//
// With a cache slot (page-cache.ts) a form opened again starts from the
// sections its last load kept, stale: no edits and no Save until its own
// load is in, which is taken as its first.

import type { Changes } from './changes.ts';
import type { StagedSnapshots } from './snapshot.ts';
import { isSessionGone, Store, uciText as text, UbusError, type Uci, type UciChange, type UciValue } from './client.ts';
import {
	allFields, CALL_MAX, checkForm, editRows, type EditRow, type Field, type FormDef, formChanges, type FormErrors, type FormValues, isRepeated, NAME, namedOf, tooLongToSend, TYPE,
	carry, editedTitles, explains, type LoadedSection, loadFormStaged, noChanges, type RawSection, rawSections, replay, type RowCheck, rowFields,
	type SaveQuestion, type SectionChanges, sectionValues, type ShownField, stageForm, StaleError, validateField, variantSwitch,
} from './form.ts';
import { markSecret } from './change-text.ts';
import { errorText } from './errors.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';
import { cached, type CacheSlot, keep } from './page-cache.ts';

export interface RowView {
	key: string;
	name?: string;      // the UCI section; undefined for a row added in this edit
	values: FormValues; // as edited
	errors: FormErrors; // to show: options the user has left, all after a Save
	removed: boolean;   // deleted on Save
	fields: ShownField[]; // the fields it shows, choices worked out
	title?: string;     // a repeated section's row: its title and summary line
	summary?: string;
	note?: string;      // a removed row: what its removal leaves behind
	removeError?: string; // a removed row that can't be removed (Save refuses)
	locked?: string;    // why most of its fields are read-only
	blocking: boolean;  // Save would write something wrong in it (said or not yet)
	hints: FormErrors;  // said at fields, not blocking
	edited: boolean;    // Save would stage something for it (new, removed, changed)
}

export interface FormView {
	loaded: boolean;           // false until the first load
	sections: { rows: RowView[]; missing?: true | 'demo' }[]; // missing: the config isn't there ('demo': the demo has no recording of it)
	dirty: boolean;            // something would be staged
	valid: boolean;            // everything that would be staged is valid
	saving: boolean;
	loadError?: string;
	saveError?: string;
	notice?: string;           // edits a reload couldn't carry over
	// the config changed on the router since this session last saved
	// changes to it: they may apply to other entries now (see snapshot.ts)
	risk?: 'changed' | 'unchecked';
	// the sections are this session's copy from an earlier visit
	// (page-cache.ts) until the form's own load is in: no edits, no Save
	stale?: boolean;
}

export interface FormStateOptions {
	changes?: Changes;      // refreshed after staging, so the bar shows them
	onExpired?: () => void; // the session is gone (re-login)
	snapshots?: StagedSnapshots; // what the staged changes were made against
	cache?: CacheSlot;      // starts from the sections kept there (stale), and keeps each load's
}

// what a form keeps in the cache: a load's sections and context, as read
// through def
interface KeptForm<C> {
	def: FormDef<C>;
	loaded: LoadedSection[];
	context?: C;
}

export class FormState<C = unknown> extends Store<FormView> {
	#def: FormDef<C>;
	#next?: FormDef<C>;               // the definition to take once nothing's edited (redefine)
	#uci: Uci;
	#opts: FormStateOptions;
	#loaded?: LoadedSection[];
	#context?: C;
	#rows: EditRow[][] = [];
	#checks: RowCheck[][] = [];
	#changes: SectionChanges[] = [];  // what Save would stage
	#touched = new Set<string>();     // `${section}.${row key}.${option}` left by the user
	#showAll = false;
	#added = 0;
	#saving = false;                  // a Save is under way: loads wait for its own
	#inHook = false;                  // in a section's onRemove/onRestore/onChange
	#loads = 0;                       // the latest load's number: earlier ones are dropped
	#staged: UciChange[] = [];        // this session's staged changes to the config, at the last load
	#base?: RawSection[];             // the form's sections as committed, if known (loaded with nothing staged)
	#adds = new Map<string, string>(); // a new row's section, by key, from a Save of this form that stopped part way
	#adding?: string;                 // the row a Save was adding when it stopped (its answer lost?)
	#extra: Pick<FormView, 'saving' | 'loadError' | 'saveError' | 'notice' | 'risk' | 'stale'> = { saving: false };
	// what the router worked out for a derived field (by option and the
	// value it's from): its value, or why not (undefined: asked)
	#derived = new Map<string, { value?: string; error?: string }>();
	// a generate() asked for or failed, by `${section}.${row key}.${option}`
	#generating = new Map<string, string | undefined>();
	// a derived field's value waiting to stay the same a moment (by
	// deriveKey): its timer, then null once it has
	#settling = new Map<string, ReturnType<typeof setTimeout> | null>();
	#stopped = false;                 // the screen went: nothing more is asked (until a load)

	constructor(uci: Uci, def: FormDef<C>, opts: FormStateOptions = {}) {
		super(undefined as unknown as FormView); // made below, once the fields are
		this.#uci = uci;
		this.#def = def;
		this.#opts = opts;
		markSecrets(def);
		const kept = cached<KeptForm<C>>(opts.cache);
		if (kept) {
			this.#loaded = kept.def === def ? kept.loaded : reread(def, kept.loaded);
			this.#context = kept.context;
			this.#rows = editRows(this.#loaded);
			this.#extra.stale = true;
			this.#update();
		}
		this.setState(this.#make(), false);
	}

	get def(): FormDef<C> {
		return this.#def;
	}

	// Another definition of the same sections (a screen's slots changed:
	// a package's protocol came or went): taken at once without edits,
	// else once the edits are saved or dropped, so a form being edited
	// keeps what it was built with. The rows as loaded are read again
	// through its fields.
	redefine(def: FormDef<C>): void {
		this.#next = def;
		this.#update();
		this.#emit();
	}

	// the definition redefine() gave, once nothing's edited
	#adopt(): boolean {
		const def = this.#next;
		if (!def || this.#saving || this.#dirty()) return false;
		this.#next = undefined;
		this.#def = def;
		markSecrets(def);
		if (!this.#loaded) return false;
		this.#loaded = reread(def, this.#loaded);
		this.#rows = editRows(this.#loaded);
		this.#update();
		return true;
	}

	// a row's values as loaded (i: its section, name: its section's name)
	loadedValues(i: number, name: string): FormValues | undefined {
		return this.#loaded?.[i]?.rows.find(r => r.name === name)?.values;
	}

	// what the definition's context loaded, if it could
	get context(): C | undefined {
		return this.#context;
	}

	// Each row's view as last made, by `${section}\n${row key}`: a row
	// whose new view is the same as its last (same()) gets the last one
	// back, so a screen can skip a row whose view is the same object. Every
	// view is made anew and compared, whatever changed, so nothing has to
	// say which rows an edit touches (another row's check included).
	#views = new Map<string, RowView>();

	#make(): FormView {
		const views = new Map<string, RowView>();
		const kept = (i: number, v: RowView): RowView => {
			const at = `${i}\n${v.key}`, last = this.#views.get(at);
			const view = last && same(last, v) ? last : v;
			views.set(at, view);
			return view;
		};
		const view: FormView = {
			loaded: !!this.#loaded,
			sections: this.#rows.map((rows, i) => {
				const s = this.def.sections[i];
				// (looked up once a row: not a scan of the section for each)
				const set = new Set(this.#changes[i]?.set.map(c => c.name));
				let loaded: Map<string, FormValues> | undefined; // (only for a removed row's note)
				const loadedOf = (name: string) => (loaded ??= new Map(this.#loaded?.[i]?.rows.map(x => [x.name, x.values] as const).reverse())).get(name);
				return {
					rows: rows.map((r, j): RowView => {
						const { errors: all, fields, hints: checked, removal, locked, blocking } = this.#checks[i][j];
						const { values, hints } = this.#worked(i, r, fields, checked);
						return kept(i, {
							key: r.key, name: r.name, values, removed: !!r.removed, fields, hints,
							edited: r.name === undefined || !!r.removed || set.has(r.name),
							...(removal ? { removeError: removal } : {}), ...(locked ? { locked } : {}), blocking,
							errors: this.#showAll ? all : Object.fromEntries(Object.entries(all).filter(([o]) => this.#touched.has(`${i}.${r.key}.${o}`))),
							...(isRepeated(s) ? { title: s.rowTitle(r.values, r.name, r.anonymous), summary: s.summary?.(r.values, this.#context, r.name) } : {}),
						...(isRepeated(s) && r.removed && r.name !== undefined && s.removeNote ? { note: s.removeNote(r.name, this.#context, loadedOf(r.name) ?? r.values) } : {}),
						});
					}),
					...(this.#loaded?.[i]?.missing ? { missing: this.#loaded[i].missing } : {}),
				};
			}),
			dirty: this.#dirty(),
			valid: !this.#checks.some(rows => rows.some(r => r.blocking)),
			...this.#extra,
		};
		this.#views = views;
		return view;
	}

	#dirty() {
		return this.#changes.some(c => !noChanges(c));
	}

	// a row's values with what the router worked out for its derived
	// fields, and hints for those and for its generate()s under way or failed
	#worked(i: number, r: EditRow, fields: ShownField[], checked: FormErrors): { values: FormValues; hints: FormErrors } {
		let values = r.values, hints = checked;
		const asking = this.#generating.size > 0; // (else no key to make for each field)
		for (const f of fields) {
			const at = asking ? `${i}.${r.key}.${f.option}` : '';
			if (asking && this.#generating.has(at)) hints = { ...hints, [f.option]: this.#generating.get(at) ?? protect('state', t('sewr.core.common.asking_router', 'Asking the router…')) };
			if (!f.derive) continue;
			const d = this.#derived.get(deriveKey(f.option, r.values[f.derive.from]));
			values = { ...values, [f.option]: d?.value ?? '' };
			if (d?.error) hints = { ...hints, [f.option]: d.error };
		}
		return { values, hints };
	}

	// asks the router for the derived fields' values it hasn't been asked for
	#derive() {
		if (this.#stopped) return;
		const ubus = this.#uci.ubus;
		this.def.sections.forEach((s, i) => {
			if (!allFields(s).some(f => f.derive)) return;
			for (const r of this.#rows[i] ?? []) for (const f of rowFields(s, r.values).filter(x => x.derive)) {
				const { from, value, settle, offered } = f.derive!;
				if (offered && !offered(this.#context)) continue;
				const source = rowFields(s, r.values).find(x => x.option === from);
				const v = r.values[from];
				const key = deriveKey(f.option, v);
				if (typeof v !== 'string' || !v.trim() || this.#derived.has(key) || (source && validateField(source, v))) continue;
				// an edited value once it has stayed the same a moment (the loaded one at once)
				const loaded = r.name !== undefined && this.#loaded?.[i]?.rows.find(x => x.name === r.name)?.values[from] === v;
				if (settle && !loaded && this.#settling.get(key) !== null) {
					if (!this.#settling.has(key)) this.#settling.set(key, setTimeout(() => {
						this.#settling.set(key, null);
						this.#derive();
						this.#emit();
					}, settle));
					continue;
				}
				this.#settling.delete(key);
				this.#derived.set(key, {});
				value(ubus, v.trim()).then(x => this.#derived.set(key, { value: x }), e => {
					if (isSessionGone(e)) {
						this.#derived.delete(key);
						return;
					}
					this.#derived.set(key, { error: t('sewr.core.form-state.can_t_work_it_out', 'Can\'t work it out: {error}', { error: askError(e) }) });
				}).then(() => this.#emit());
			}
		});
	}

	// A field's generate: what it makes up (a value, or options of the row
	// the router makes up) set as edits. Until the router answers, the
	// field says so; its failure stays said there until the next try. The
	// row is followed by its key: an answer for a row that went is dropped.
	async generate(i: number, option: string, row = 0): Promise<void> {
		const r = this.#rows[i]?.[row];
		const s = this.def.sections[i];
		const g = r && rowFields(s, r.values).find(f => f.option === option)?.generate;
		if (!r || !g || this.#extra.stale) return;
		if ('value' in g) {
			this.change(i, option, g.value(), row);
			return;
		}
		const at = `${i}.${r.key}.${option}`;
		if (this.#generating.has(at) && this.#generating.get(at) === undefined) return;
		this.#generating.set(at, undefined);
		this.#emit();
		let values: FormValues;
		try {
			values = await g.values(this.#uci.ubus, r.values);
		} catch (e) {
			if (isSessionGone(e)) {
				this.#generating.delete(at);
				this.#opts.onExpired?.();
			} else this.#generating.set(at, `Can't generate: ${askError(e)}`);
			this.#emit();
			return;
		}
		this.#generating.delete(at);
		const j = this.#rows[i]?.findIndex(x => x.key === r.key) ?? -1;
		if (j < 0) return void this.#emit();
		for (const [o, v] of Object.entries(values)) this.change(i, o, v, j);
		this.#emit();
	}

	#emit(extra: Partial<FormView> = {}) {
		this.#extra = { ...this.#extra, ...extra };
		this.setState(this.#make());
	}

	#failed(e: unknown, key: 'loadError' | 'saveError') {
		if (isSessionGone(e)) this.#opts.onExpired?.();
		else this.#emit({ [key]: errorText(e) });
	}

	// What the fields' choices come from changed outside the form (a list
	// the page loaded after the form): work out the choices and checks again.
	recheck(): void {
		this.#update();
		this.#emit();
	}

	// what Save would stage and the errors, after any edit
	#update() {
		if (!this.#loaded) return;
		this.#changes = formChanges(this.def, this.#loaded, this.#rows, this.#context);
		this.#checks = checkForm(this.def, this.#loaded, this.#rows, this.#context, this.#changes);
		if (this.#next && this.#adopt()) return;
		// (nothing asked of the router for a cached copy: its load asks)
		if (this.#extra.stale) return;
		this.#derive();
	}

	// (Re)loads from the router, staged changes included. Edits are kept
	// if this session's own actions explain the changes; returns false if the
	// load failed (or a later one took over).
	async load(): Promise<boolean> {
		// a Save loads again itself when it's done
		if (this.#saving) return false;
		// what the router worked out is asked for anew
		this.#derived.clear();
		this.#unsettle();
		this.#stopped = false;
		return this.#load();
	}

	// the screen gone: a value still settling is never sent
	stop(): void {
		this.#stopped = true;
		this.#unsettle();
	}

	#unsettle() {
		for (const tv of this.#settling.values()) if (tv !== null) clearTimeout(tv);
		this.#settling.clear();
	}

	async #load(): Promise<boolean> {
		const n = ++this.#loads;
		const def = this.def;
		const at = this.#uci.ubus.sid;
		let loaded: LoadedSection[], context: C | undefined, staged: UciChange[];
		try {
			// the context is only for checks and choices: without it they do
			// less; this session's staged changes explain its own edits. The
			// context can wait for the form's sections (a failure is the form's)
			const loading = loadFormStaged(this.#uci, def);
			const sections = loading.then(f => f.sections);
			sections.catch(() => {});
			let form;
			[form, context] = await Promise.all([
				loading,
				def.context?.(this.#uci, sections).catch(() => undefined),
			]);
			({ sections: loaded, staged } = form);
			// another definition meanwhile (redefine): read through its fields
			if (def !== this.def) loaded = reread(this.def, loaded);
		} catch (e) {
			if (n === this.#loads) this.#failed(e, 'loadError');
			return false;
		}
		if (n !== this.#loads) return false;
		// changes staged: is the config still what they were saved against?
		const snapshots = this.#opts.snapshots, config = this.def.config;
		let risk: FormView['risk'];
		if (snapshots && staged.length) {
			const c = await snapshots.check(this.#uci);
			risk = c.changed.includes(config) ? 'changed' : c.unchecked.includes(config) ? 'unchecked' : undefined;
		}
		if (n !== this.#loads) return false;
		// only the latest load keeps anything: one found staged without a
		// snapshot is taken as it is now; with nothing staged, none is kept
		if (snapshots && !staged.length) snapshots.forget(config);
		else if (snapshots) {
			if (!snapshots.has(config)) await snapshots.record(this.#uci, config);
			snapshots.touch();
			if (n !== this.#loads) return false;
		}

		keep(this.#opts.cache, at, { def: this.def, loaded, context } satisfies KeptForm<C>);
		// (a cached copy is no load of this form's: this is its first)
		const before = this.#extra.stale ? undefined : this.#loaded, was = this.#staged;
		const { how, grew } = before ? this.#explained(before, was, staged, loaded) : { how: undefined, grew: false };
		let notice: string | undefined;
		// a Save of this form whose add may have happened, answer lost: any
		// add it can't tell is its own makes the outcome uncertain
		const own = new Set(this.#adds.values());
		const loadedNames = new Set(before?.flatMap(s => s.rows.map(r => r.name)));
		const unsure = !!this.#adding && staged.some(([op, name]) => op === 'add' && !own.has(name) && !loadedNames.has(name));
		// sections added by staged changes that are gone now (a revert): the
		// next add can get the same name, so their rows' edits aren't carried
		const reverted = new Set(grew ? [] : was.filter(([op]) => op === 'add').map(([, name]) => name));
		const carried = before && this.#dirty() && how && how !== 'foreign' && !unsure
			? carry(this.def, before, this.#rows, loaded, how, this.#adds, reverted)
			: undefined;
		if (carried) {
			this.#rows = carried.rows;
			if (carried.lost.length) notice = protect('warning', t('sewr.core.form-state.your_edit_of_couldn_t', 'Your edit of {fields} couldn\'t be kept: the entry is gone. Check before saving.', { fields: carried.lost.join(', ') }));
		} else {
			if (before && this.#dirty()) {
				const titles = editedTitles(this.def, before, this.#rows).join(', ');
				notice = protect('warning', t('sewr.core.form-state.your_unsaved_edits_were_discarded', '{why, select, foreign {These settings were changed on the router (by someone else or another tab).} unsure {Saving stopped part way and it isn\'t certain what it staged.} other {After the apply, entries can\'t be told apart any more.}} Your unsaved edits were discarded — check the form and make them again: {titles}.', { why: how === 'foreign' ? 'foreign' : unsure ? 'unsure' : 'apply', titles }));
			}
			this.#rows = editRows(loaded);
			this.#touched = new Set();
			this.#showAll = false;
		}
		// a Save's adds are used once: by this load
		this.#adds.clear();
		this.#adding = undefined;
		if (!staged.length) this.#base = rawSections(loaded);
		else if (how === 'foreign') this.#base = undefined;
		this.#loaded = loaded;
		this.#context = context;
		this.#staged = staged;
		this.#extra.stale = undefined;
		this.#update();
		this.#emit({ loadError: undefined, saveError: undefined, notice, risk });
		if (carried && this.def.onCarried) {
			this.#inHook = true;
			try {
				this.def.onCarried(this);
			} finally {
				this.#inHook = false;
			}
		}
		return true;
	}

	// What explains the sections as loaded now, compared to before: this
	// session's Saves since (staged changes grew), its staged changes on the
	// committed sections (a revert), or its apply (committed: content, as
	// anonymous sections get new names); else a change from elsewhere.
	#explained(before: LoadedSection[], was: UciChange[], staged: UciChange[], loaded: LoadedSection[]): { how: 'names' | 'content' | 'foreign'; grew: boolean } {
		const same = (a: UciChange, b: UciChange) => JSON.stringify(a) === JSON.stringify(b);
		const grew = staged.length >= was.length && was.every((c, k) => same(c, staged[k]));
		const how = grew && explains(this.def, before, replay(rawSections(before), staged.slice(was.length)), loaded, 'names') ? 'names'
			: !this.#base ? 'foreign'
			: explains(this.def, before, replay(this.#base, staged), loaded, 'names') ? 'names'
			: !staged.length && explains(this.def, before, replay(this.#base, was), loaded, 'content') ? 'content'
			: 'foreign';
		return { how, grew };
	}

	// another tab edits now: unsaved edits here are dropped, and said
	discard(notice: string): void {
		if (!this.#dirty()) return;
		this.reset();
		this.#emit({ notice });
	}

	#edit(i: number, fn: (rows: EditRow[]) => EditRow[]) {
		this.#rows = this.#rows.map((rows, j) => (j === i ? fn(rows) : rows));
		this.#update();
	}

	change(i: number, option: string, value: UciValue, row = 0): void {
		const r = this.#rows[i]?.[row];
		if (!r || this.#extra.stale) return;
		// a generate's failure is said until the field changes
		const at = `${i}.${r.key}.${option}`;
		if (this.#generating.get(at) !== undefined) this.#generating.delete(at);
		// a derived field that failed from it is asked again (also for a value it had before)
		const s = this.def.sections[i];
		if (allFields(s).some(f => f.derive?.from === option))
			for (const [k, d] of this.#derived) if (d.error) this.#derived.delete(k);
		// another protocol (a section's variants option): its own fields
		const switching = s.variants?.option === option;
		const file = r.name === undefined ? undefined : this.#loaded?.[i]?.rows.find(x => x.name === r.name)?.raw.options;
		const edit = (x: EditRow): EditRow => (switching ? variantSwitch(s, x, value, (f, v) => this.#passes(i, x, f, v), file)
			: { ...x, values: { ...x.values, [option]: value } });
		this.#edit(i, rows => rows.map((x, j) => (j === row ? edit(x) : x)));
		// an error goes away as soon as it's fixed; a new one shows on leaving
		if (!this.#checks[i][row].errors[option]) this.#touched.delete(`${i}.${r.key}.${option}`);
		// the fields a switch brought: theirs too, once left
		if (switching) {
			const was = new Map(rowFields(s, r.values).map(f => [f.option, f]));
			for (const f of rowFields(s, this.#rows[i][row].values)) if (was.get(f.option) !== f) this.#touched.delete(`${i}.${r.key}.${f.option}`);
		}
		this.#emit({ saveError: undefined });
		if (isRepeated(s) && s.onChange && !this.#inHook) {
			this.#inHook = true;
			try {
				s.onChange(this, row, option, r.values[option]);
			} finally {
				this.#inHook = false;
			}
		}
	}

	// whether a value passes a field's checks as a new one would, its
	// choices worked out for the row
	#passes(i: number, r: EditRow, f: Field<C>, v: UciValue): boolean {
		const live = this.#rows.map(rows => rows.filter(x => !x.removed).map(x => ({ key: x.key, name: x.name, values: x.values })));
		const section = (id: string) => live[this.def.sections.findIndex(s => s.id === id)] ?? [];
		const ctx = { values: r.values, name: r.name, section, context: this.#context };
		const choices = typeof f.choices === 'function' ? f.choices(ctx) : f.choices;
		return !validateField({ ...f, choices, suggestions: undefined }, v);
	}

	blur(i: number, option: string, row = 0): void {
		const r = this.#rows[i]?.[row];
		if (!r) return;
		const key = `${i}.${r.key}.${option}`;
		if (this.#touched.has(key)) return;
		this.#touched.add(key);
		this.#emit();
	}

	// A new row at the end of a repeated section: defaults, then the
	// section's own starting values, then these (e.g. from a DHCP lease).
	// Returns its position.
	add(i: number, values: FormValues = {}): number {
		const s = this.def.sections[i];
		if (!this.#loaded || this.#extra.stale || !isRepeated(s) || !s.add || this.#loaded[i]?.missing || s.add.note?.(this.#context)) return -1;
		const start = s.add.values;
		const given = { ...(typeof start === 'function' ? start(this.#context) : start), ...values };
		const row: EditRow = {
			key: `new:${++this.#added}`,
			values: { ...(namedOf(s, given ?? {}) ? { [NAME]: '' } : {}), ...sectionValues(rowFields(s, given), undefined), ...given },
		};
		this.#edit(i, rows => [...rows, row]);
		this.#emit({ saveError: undefined });
		return this.#rows[i].length - 1;
	}

	// what the section does instead (onRemove, onRestore), once: their own
	// calls are the plain ones
	#hooked(i: number, which: 'onRemove' | 'onRestore', row: number): boolean {
		const s = this.def.sections[i];
		const hook = isRepeated(s) ? s[which] : undefined;
		if (!hook || this.#inHook) return false;
		this.#inHook = true;
		try {
			hook(this, row);
		} finally {
			this.#inHook = false;
		}
		return true;
	}

	// a new row goes at once; an existing one is deleted on Save (restore()
	// takes it back until then)
	remove(i: number, row: number): void {
		const r = this.#rows[i]?.[row];
		if (!r || this.#extra.stale || this.#hooked(i, 'onRemove', row)) return;
		this.#edit(i, rows => (r.name === undefined ? rows.filter((_, j) => j !== row)
			: rows.map((x, j) => (j === row ? { ...x, removed: true } : x))));
		this.#emit({ saveError: undefined });
	}

	restore(i: number, row: number): void {
		if (!this.#rows[i]?.[row]?.removed || this.#extra.stale || this.#hooked(i, 'onRestore', row)) return;
		this.#edit(i, rows => rows.map((x, j) => (j === row ? { ...x, removed: false } : x)));
		this.#emit({ saveError: undefined });
	}

	// swaps a row with the one by up (-1) or down (+1)
	move(i: number, row: number, by: -1 | 1): void {
		const rows = this.#rows[i];
		if (!rows?.[row] || this.#extra.stale) return;
		let other = row + by;
		// rows shown in a parent's row move among that parent's
		const s = this.def.sections[i];
		if (isRepeated(s) && s.parent) while (rows[other] && text(rows[other].values[TYPE]) !== text(rows[row].values[TYPE])) other += by;
		if (!rows[other]) return;
		this.#edit(i, rows => rows.map((x, j) => (j === row ? rows[other] : j === other ? rows[row] : x)));
		this.#emit({ saveError: undefined });
	}

	// back to the values as loaded
	reset(): void {
		this.#rows = editRows(this.#loaded ?? []);
		this.#touched = new Set();
		this.#showAll = false;
		this.#update();
		this.#emit({ saveError: undefined, notice: undefined });
	}

	// What's asked before these edits are saved (FormDef.ask; undefined:
	// nothing): its token goes back to save().
	question(): SaveQuestion | undefined {
		if (!this.#loaded || !this.#def.ask || !this.#dirty()) return undefined;
		const first = (rows: { values: FormValues; removed?: boolean }[] | undefined) => rows?.find(r => !r.removed)?.values;
		return this.#def.ask(this.#rows.map(first), this.#loaded.map(s => first(s.rows)), this.#context);
	}

	// Stages the changes; true if it did. The changes bar is refreshed
	// either way: a failure may come after some were staged. After a
	// failure the form is loaded again with the edits that still apply, so
	// what it would stage next matches the router. Where the form asks
	// first (question()), asked must be its token: else nothing is staged,
	// and that's said.
	async save(asked?: string): Promise<boolean> {
		if (!this.#loaded || this.#extra.saving || this.#extra.stale) return false;
		this.#showAll = true;
		if (!this.#make().valid) {
			this.#emit({ saveError: t('sewr.core.form-state.some_values_aren_t_valid', 'Some values aren\'t valid; see the messages above.') });
			return false;
		}
		const q = this.question();
		if ((q || asked !== undefined) && q?.token !== asked) {
			this.#emit({ saveError: asked === undefined && q
				? t('sewr.core.form-state.save_asks_first', 'Saving these asks first: {ask}', { ask: q.ask })
				: t('sewr.core.form-state.save_asked_changed', 'What you were asked about changed since: nothing was saved. Save again to be asked.') });
			return false;
		}
		const long = tooLongToSend(this.def, formChanges(this.def, this.#loaded, this.#rows, this.#context));
		if (long !== undefined) {
			this.#emit({ saveError: t('sewr.core.form-state.too_long_to_send_to', '{long}: too long to send to the router at once (at most {kib} KiB in all): shorten its values.', { long, kib: CALL_MAX / 1024 }) });
			return false;
		}
		this.#emit({ saving: true, saveError: undefined });
		// loads under way are overtaken: their answers came before this Save
		this.#saving = true;
		this.#loads++;
		const rows = this.#rows, loaded = this.#loaded, context = this.#context;
		let error: string | undefined, gone = false;
		// no apply until the changes have landed and the form shows them
		const run = async () => {
			try {
				const stage = () => stageForm(this.#uci, this.def, loaded, rows, context, (key, name) => {
					if (name === undefined) this.#adding = key;
					else {
						this.#adds.set(key, name);
						this.#adding = undefined;
					}
				});
				const snapshots = this.#opts.snapshots;
				await (snapshots ? snapshots.around(this.#uci, this.def.config, stage) : stage());
			} catch (e) {
				if (isSessionGone(e)) {
					gone = true;
					return;
				}
				error = e instanceof StaleError
					? protect('error', t('sewr.core.form-state.form_shows_them', '{error}. The form shows them now: check it and save again.', { error: e.message }))
					: protect('error', t('sewr.core.form-state.saving_stopped_part_way_the', 'Saving stopped part way: {error}. The form shows what\'s staged now, with the rest of your edits: check them and save again.', { error: errorText(e) }));
			}
			await this.#opts.changes?.refresh();
			// saved: nothing left to carry over, unless the user edited meanwhile
			if (!error && this.#rows === rows) {
				this.#rows = editRows(this.#loaded!);
				this.#adds.clear();
				this.#update();
			}
			await this.#load();
		};
		try {
			await (this.#opts.changes ? this.#opts.changes.staging(run) : run());
		} finally {
			this.#saving = false;
		}
		// a definition redefine() gave while the Save ran: taken now, if nothing's edited
		if (this.#next) this.#update();
		if (gone) {
			this.#opts.onExpired?.();
			this.#emit({ saving: false });
			return false;
		}
		this.#emit({ saving: false, ...(error ? { saveError: error } : {}) });
		return !error;
	}
}

// the rows as loaded, read through another definition's fields (with
// their type: a section with types keeps it in TYPE, which its fields,
// its variants' too, may go by)
const reread = (def: FormDef<any>, loaded: LoadedSection[]): LoadedSection[] => loaded.map((s, i) => ({
	...s, rows: s.rows.map(r => {
		const u = { ...r.raw.options, [TYPE]: r.raw.type };
		return { ...r, values: sectionValues(rowFields(def.sections[i], u), u) };
	}),
}));

// the bar's list of changes never shows a secret field's value
function markSecrets(def: FormDef<any>) {
	for (const sec of def.sections) for (const f of allFields(sec)) if (f.secret) for (const o of [f.option, f.alias]) if (o) markSecret(def.config, o);
}

// Whether two views show the same: plain objects and arrays by their
// entries, anything else (a function, a RegExp) by identity. Deeper than a
// few levels counts as different: a new view, never a stale one.
function same(a: unknown, b: unknown, depth = 6): boolean {
	if (Object.is(a, b)) return true;
	if (!depth || typeof a !== 'object' || typeof b !== 'object' || !a || !b) return false;
	if (Array.isArray(a) || Array.isArray(b)) {
		if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
		for (let k = 0; k < a.length; k++) if (!same(a[k], b[k], depth - 1)) return false;
		return true;
	}
	if (Object.getPrototypeOf(a) !== Object.prototype || Object.getPrototypeOf(b) !== Object.prototype) return false;
	const ka = Object.keys(a);
	if (ka.length !== Object.keys(b).length) return false;
	for (const k of ka) if (!Object.hasOwn(b, k) || !same((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], depth - 1)) return false;
	return true;
}

const deriveKey = (option: string, from: unknown) => `${option}\n${typeof from === 'string' ? from.trim() : ''}`;

// why the router didn't answer a generate or a derived field, in a few words
function askError(e: unknown): string {
	return e instanceof UbusError && e.forbidden ? t('sewr.core.common.not_allowed', 'not allowed for this account') : errorText(e);
}
