// The Firewall page's editor of a custom rule's file (an include section,
// a row of the form's custom rules), the same in both clients: the file
// the row names read (loadInclude), its text edited, checked by fw4 on the
// router with the rest of the firewall as staged and the include as
// edited (the text in a file of the check's own: checkInclude), and
// staged: written to a new file whose path is set in the row, to save and
// apply with rollback (the old file stays as it was, so the rollback
// names it again).
// Staging is always asked first, for exactly the text and the check
// shown: a wrong rule can cut the router off. Loads are sequenced: only
// the latest reply is taken, and never over text edited meanwhile.

import { uciText as text } from '../client.ts';
import { FIREWALL, type FirewallContext } from '../firewall.ts';
import {
	checkErrorLines, checkInclude, type EditedInclude, type IncludeCheck, type IncludeFile, includeText, includeTextError, INCLUDE_MAX, loadInclude, setIncludeText,
} from '../firewall-files.ts';
import type { FormState, FormView, RowView } from '../form-state.ts';
import type { BaseHooks } from '../hooks.ts';
import { includePosition } from '../fw4-chains.ts';
import { t } from '../i18n.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import type { Ubus } from '../client.ts';
import { errorText } from '../errors.ts';
import { aside, protect } from '../locale.ts';
import { sentences } from '../sentences.ts';

export const INCLUDE_WORDS = {
	get edit() { return t('sewr.core.views.firewall-include.include_words.edit', 'Edit the file'); },
	get title() { return t('sewr.core.views.firewall-include.include_words.title', 'The file\'s text'); },
	get lines() { return t('sewr.core.views.firewall-include.include_words.lines', 'Lines'); },
	get newFile() { return t('sewr.core.views.firewall-include.include_words.new_file', 'A new file'); },
	get check() { return t('sewr.core.views.firewall-include.include_words.check', 'Check with fw4'); },
	get checkingLabel() { return t('sewr.core.views.firewall-include.include_words.checking', 'Checking…'); },
	get stage() { return t('sewr.core.views.firewall-include.include_words.stage', 'Stage the new file'); },
	get stageAsk() { return t('sewr.core.views.firewall-include.include_words.stage_ask', 'Stage the new file…'); },
	get staging() { return t('sewr.core.views.firewall-include.include_words.staging', 'Staging…'); },
	get undo() { return t('sewr.core.views.firewall-include.include_words.undo', 'Undo these changes'); },
	get close() { return t('sewr.core.views.firewall-include.include_words.close', 'Close the editor'); },
	get noCheck() { return protect('state', t('sewr.core.views.firewall-include.include_words.no_check', 'fw4\'s check of a file as edited needs a login that may change settings (nft reads what the file includes, as root).')); },
	get unsaved() { return protect('warning', t('sewr.core.views.firewall-include.include_words.unsaved', 'Changed here, not staged yet: stage the new file to keep it.')); },
};

// what the file is for, by the row's type, position and chain
export function includeIntro(r: RowView): string {
	if (text(r.values.type) !== 'nftables')
		return sentences(aside('explain', t('sewr.core.views.firewall-include.explain.intro_script', 'A shell script, run as root after every firewall start (only while it\'s marked as written for fw4).')), protect('warning', t('sewr.core.views.firewall-include.script_unchecked', 'fw4\'s check doesn\'t cover it: nothing checks a script.')));
	return aside('explain', t('sewr.core.views.firewall-include.explain.intro_nft', '{position, select, ruleset_prepend {nftables tables of its own, loaded before fw4\'s table.} ruleset_append {nftables tables of its own, loaded after fw4\'s table.} table_prepend {nftables sets and chains in fw4\'s table (inet fw4), before its own chains.} chain_prepend {nftables rules at the start of fw4\'s chain {chain}, before its own rules.} chain_append {nftables rules at the end of fw4\'s chain {chain}, after its own rules.} other {nftables sets and chains in fw4\'s table (inet fw4), after its own chains.}}',
		{ position: includePosition(text(r.values.position)).replace('-', '_'), chain: text(r.values.chain) || '?' }));
}
export const INCLUDE_RISK = () => t('sewr.core.views.firewall-include.risk', 'A wrong rule can cut you off from the router. The text goes into a new file this include then names: save the page and apply. If the apply isn\'t confirmed in time, the rollback names the old file again.');

// a check, as done: of which text (as written), the include as it was
// edited then, and what fw4 said (undefined: the router couldn't say;
// error: the check didn't run)
interface Checked {
	text: string;
	as: string;
	fw4?: IncludeCheck;
	error?: string;
}

interface IncludeState {
	key?: string;          // the row edited (its form key); none: closed
	path?: string;         // the file read for it ('' for none)
	file?: IncludeFile;    // as read
	loadError?: string;
	text: string;          // as edited
	busy?: 'load' | 'check' | 'stage';
	checked?: Checked;
	result?: { ok: boolean; text: string };
}

// a check's outcome, said (and whether it passed)
export interface CheckView {
	state: 'passed' | 'unchecked-nft' | 'failed' | 'left-out' | 'busy' | 'unknown' | 'error' | 'stale' | 'none' | 'script';
	text: string;
	lines: { line?: number; text: string }[]; // nft's errors, by the file's line where given
	warnings: string[];                        // fw4's, about includes
}

// closing the editor with its text changed
export const INCLUDE_CLOSE_QUESTION = () => ({
	label: t('sewr.core.views.firewall-include.close_label', 'Close'),
	ask: t('sewr.core.views.firewall-include.close_ask', 'Close the editor?'),
	detail: t('sewr.core.views.firewall-include.close_detail', 'The text changed here isn\'t staged: it\'s lost.'),
});

export const INCLUDE_ASKED_CHANGED = () => t('sewr.core.views.firewall-include.asked_changed', 'The text or its check changed since you were asked: nothing was staged. Ask again.');

const rowsOf = (form: FormState<FirewallContext>) => form.state.sections[FIREWALL.includes]?.rows ?? [];
const pathOf = (r: RowView | undefined) => text(r?.values.path).trim();
// the include as the check gets it (its section, its type, position, chain and on or off as edited)
const asOf = (r: RowView) => JSON.stringify([r.name ?? '', text(r.values.type), text(r.values.position), text(r.values.chain), text(r.values.enabled)]);

// the row's path followed once it has stayed the same this long (not each key)
export const PATH_SETTLES_MS = 800;

// Both clients' hook: the editor follows its row's path once it settles,
// after a Save, and when the row goes or comes back (follow)
export function includeFollowHook({ useEffect }: Pick<BaseHooks, 'useEffect'>) {
	return function useIncludeFollow(e: IncludeEditor, form: FormState<FirewallContext>, view: FormView): void {
		const at = view.loaded ? e.row(form) : undefined;
		const path = at ? text(at.row.values.path) : undefined;
		const key = e.state.key;
		const editing = e.editing();
		// (and once something under way ends: follow waits for it)
		const busy = !!e.state.busy;
		useEffect(() => {
			if (!key || !view.loaded || busy) return;
			const tv = setTimeout(() => e.follow(form), PATH_SETTLES_MS);
			return () => clearTimeout(tv);
		}, [path, key, view.loaded, view.saving, editing, !!at, busy]);
	};
}

export class IncludeEditor extends PageActions<IncludeState> {
	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { text: '' }, on);
	}

	#loads = 0;

	// the row edited, as the form has it now
	row = (form: FormState<FirewallContext>): { row: RowView; index: number } | undefined => {
		const rows = rowsOf(form);
		const index = rows.findIndex(r => r.key === this.state.key);
		return index < 0 || rows[index].removed ? undefined : { row: rows[index], index };
	};

	// Opens the row's file (its path as edited now; none: an empty text)
	open = async (form: FormState<FirewallContext>, key: string): Promise<void> => {
		this.set({ key, path: undefined, file: undefined, loadError: undefined, text: '', checked: undefined, result: undefined, busy: undefined });
		await this.#read(form);
	};

	close = (): void => {
		this.#loads++;
		this.set({ key: undefined, path: undefined, file: undefined, loadError: undefined, text: '', checked: undefined, result: undefined, busy: undefined });
	};

	async #read(form: FormState<FirewallContext>): Promise<void> {
		const at = this.row(form);
		if (!at) return;
		const path = pathOf(at.row);
		const n = ++this.#loads;
		const mine = () => n === this.#loads && !this.editing();
		if (!path) return this.set({ path, file: { text: '', exists: false, max: INCLUDE_MAX }, text: '', loadError: undefined });
		this.set({ busy: 'load' });
		await this.guard(async () => {
			const file = await loadInclude(this.ubus, path);
			if (mine()) this.set({ path, file, text: file.text, loadError: undefined });
		}, e => (mine() ? { loadError: errorText(e) } : {}));
		if (n === this.#loads) this.set({ busy: undefined });
	}

	// The row's path as edited now (the clients call this once it
	// settles, and after a Save): read again where it names another file
	// than the one read, unless the text is edited here (kept, and said:
	// pathDiffers).
	// (its row gone, removed or dropped by a reset: closed, unless the text
	// is edited here: kept, and said, rowGone)
	follow = (form: FormState<FirewallContext>): void => {
		const at = this.row(form);
		if (this.state.key && !at) return void (this.editing() || this.state.busy ? undefined : this.close());
		if (!at || this.state.busy || this.editing() || this.state.path === undefined || pathOf(at.row) === this.state.path) return;
		void this.#read(form);
	};

	// what's said while the editor's row is gone and its text kept
	rowGone = (form: FormState<FirewallContext>): string | undefined => (this.state.key && !this.row(form)
		? protect('warning', t('sewr.core.views.firewall-include.row_gone', 'The include this text is for is gone (removed, or a reset dropped it): undo its removal to stage the text, or close the editor.')) : undefined);

	pathDiffers = (form: FormState<FirewallContext>): string | undefined => {
		const at = this.row(form);
		return at && this.editing() && this.state.path !== undefined && pathOf(at.row) !== this.state.path
			? protect('warning', t('sewr.core.views.firewall-include.path_differs', 'The include names another file now: this text is still from {path}. Stage it, or undo these changes to read the other file.', { path: this.state.path || '–' }))
			: undefined;
	};

	edit = (value: string): void => {
		if (this.state.key && this.state.busy !== 'stage') this.set({ text: value, result: undefined });
	};

	// the text as the file has it again
	undo = (): void => {
		if (this.state.file && this.state.busy !== 'stage') this.set({ text: this.state.file.text, result: undefined });
	};

	// edited here: the text isn't the file's (as it would be written)
	editing = (): boolean => !!this.state.key && !!this.state.file && includeText(this.state.text) !== includeText(this.state.file.text);

	// what's wrong with the text as edited
	error = (): string | undefined => (this.state.key ? includeTextError(this.state.text) : undefined);

	// What the file read says, if anything: refused, not there, none yet
	fileNote = (): { text: string; bad: boolean } | undefined => {
		const { file, path } = this.state;
		if (!file) return undefined;
		if (!path) return { text: protect('state', t('sewr.core.views.firewall-include.no_path', 'This include names no file yet: the text staged here becomes its file.')), bad: false };
		if (file.refused === 'path') return { text: protect('warning', t('sewr.core.views.firewall-include.refused_path', 'The router doesn\'t show {path} here (only files sewr wrote, those in /etc/nftables.d and those the applied config names). Text staged here replaces it.', { path })), bad: true };
		if (file.refused === 'unreadable') return { text: protect('warning', t('sewr.core.views.firewall-include.refused_unreadable', 'The router doesn\'t show {path}: it isn\'t a file only root may change, or it\'s longer than {kib} KiB. Text staged here replaces it.', { path, kib: file.max / 1024 })), bad: true };
		if (!file.exists) return { text: protect('state', t('sewr.core.views.firewall-include.not_there', '{path} isn\'t there: fw4 skips this include until it is. Text staged here makes a file for it.', { path })), bad: false };
		return undefined;
	};

	// Checks the text as edited: fw4's ruleset made with it (in a file of
	// the check's own) in the include's place as edited, and checked by
	// nft on the router. Not a script's (nothing checks it).
	check = async (form: FormState<FirewallContext>): Promise<void> => {
		const at = this.row(form);
		if (!at || this.state.busy || this.error() || text(at.row.values.type) !== 'nftables') return;
		const out = includeText(this.state.text);
		const as = asOf(at.row);
		this.set({ busy: 'check', result: undefined });
		let checked: Checked | undefined;
		await this.guard(async () => {
			const inc: EditedInclude = {
				...(at.row.name ? { section: at.row.name } : {}), text: out, type: 'nftables', position: text(at.row.values.position), chain: text(at.row.values.chain), enabled: text(at.row.values.enabled),
			};
			checked = { text: out, as, fw4: await checkInclude(this.ubus, inc) };
		}, e => (checked = { text: out, as, error: errorText(e) }, {}));
		this.set({ busy: undefined, ...(checked ? { checked } : {}) });
	};

	// the last check, as it stands for the text and the include as edited now
	checkView = (form: FormState<FirewallContext>): CheckView => {
		const at = this.row(form);
		const c = this.state.checked;
		const none = { lines: [], warnings: [] };
		if (at && text(at.row.values.type) !== 'nftables') return { state: 'script', text: t('sewr.core.views.firewall-include.check_script', 'Not checked: fw4\'s check doesn\'t cover a script.'), ...none };
		if (!c) return { state: 'none', text: t('sewr.core.views.firewall-include.check_none', 'Not checked yet.'), ...none };
		if (!at || c.text !== includeText(this.state.text) || c.as !== asOf(at.row)) return { state: 'stale', text: t('sewr.core.views.firewall-include.check_stale', 'Checked before the last edit: check again.'), ...none };
		if (c.error) return { state: 'error', text: t('sewr.core.views.firewall-include.check_error', 'The check didn\'t run: {error}', { error: c.error }), ...none };
		const f = c.fw4;
		if (!f) return { state: 'unknown', text: t('sewr.core.views.firewall-include.check_unknown', 'The router couldn\'t check it (fw4 or nft didn\'t run, or the router\'s sewr is older).'), ...none };
		const warnings = f.warnings.filter(w => /include/i.test(w) || (!!f.file && w.includes(f.file))).slice(0, 5);
		if (f.busy) return { state: 'busy', text: t('sewr.core.views.firewall-include.check_busy', 'Another check was running: nothing was checked. Check again.'), ...none };
		if (f.ok !== false && f.included === false) return { state: 'left-out', text: t('sewr.core.views.firewall-include.check_left_out', 'fw4 leaves this include out as edited (off, or missing what its position needs: see fw4\'s warnings), so this file wouldn\'t be used.'), lines: [], warnings };
		if (f.ok === true) return { state: 'passed', text: t('sewr.core.views.firewall-include.check_passed', 'nft takes the firewall\'s ruleset with this file.'), lines: [], warnings };
		if (f.ok === undefined) return { state: 'unchecked-nft', text: t('sewr.core.views.firewall-include.check_no_nft', 'fw4 made the firewall\'s ruleset with this file, but nft can\'t check it on this router (no access to the kernel\'s firewall here).'), lines: [], warnings };
		return { state: 'failed', text: t('sewr.core.views.firewall-include.check_failed', 'nft refuses the firewall\'s ruleset with this file: applied, the running rules would stay, and at the next boot the router would start without a firewall.'), lines: checkErrorLines(f.errors, f.file ?? ''), warnings };
	};

	// What staging asks (always: a wrong rule can cut the router off):
	// the include, the text's size, the check as it stands. asked: what
	// stage() must be given back (the row, its file now, the exact text
	// and the check said).
	question = (form: FormState<FirewallContext>) => {
		const at = this.row(form);
		if (!at || !this.state.file || this.error()) return undefined;
		const out = includeText(this.state.text);
		const c = this.checkView(form);
		const lines = out === '\n' ? 0 : out.split('\n').length - 1;
		return {
			label: INCLUDE_WORDS.stage, strong: c.state !== 'passed',
			ask: t('sewr.core.views.firewall-include.stage_ask', 'Stage this text as the include\'s file?'),
			detail: [
				pathOf(at.row)
					? t('sewr.core.views.firewall-include.stage_size', '{lines, plural, one {One line ({bytes} bytes), into a new file in place of {path}.} other {# lines ({bytes} bytes), into a new file in place of {path}.}}', { lines, bytes: new TextEncoder().encode(out).length, path: pathOf(at.row) })
					: t('sewr.core.views.firewall-include.stage_size_first', '{lines, plural, one {One line ({bytes} bytes), into a new file, the include\'s first.} other {# lines ({bytes} bytes), into a new file, the include\'s first.}}', { lines, bytes: new TextEncoder().encode(out).length }),
				c.text,
				t('sewr.core.views.firewall-include.stage_risk', 'Once applied, a wrong rule can cut you off from the router; if the apply isn\'t confirmed in time, the rollback names the old file again.'),
			].join(' '),
			asked: JSON.stringify([at.row.key, pathOf(at.row), out, c.state, c.text]),
		};
	};

	// The text into a new file, its path set in the row: true once it is.
	// asked must be question()'s.
	stage = async (form: FormState<FirewallContext>, asked: string): Promise<boolean> => {
		const at = this.row(form);
		if (!at || this.state.busy) return false;
		if (this.question(form)?.asked !== asked) return this.set({ result: { ok: false, text: INCLUDE_ASKED_CHANGED() } }), false;
		const out = includeText(this.state.text);
		this.set({ busy: 'stage', result: undefined });
		let result: IncludeState['result'];
		const ok = await this.guard(async () => {
			const path = await setIncludeText(this.ubus, form, at.row.key, out);
			this.#loads++;
			this.set({ path, file: { text: out, exists: true, max: this.state.file?.max ?? INCLUDE_MAX }, text: out });
			result = { ok: true, text: sentences(
				protect('state', t('sewr.core.views.firewall-include.staged_new_file', 'Written to a new file, now this include\'s file: save the page and apply.')),
				protect('warning', t('sewr.core.views.firewall-include.staged_rollback', 'If the apply isn\'t confirmed in time, the rollback names the old file again.'))) };
		}, e => (result = { ok: false, text: t('sewr.core.views.firewall-include.couldnt_stage', 'Couldn\'t stage it: {error}', { error: errorText(e) }) }, {}));
		this.set({ busy: undefined, result });
		return ok;
	};
}

// the row's file's editor is open on it
export const includeEditorOn = (e: IncludeEditor, r: RowView) => e.state.key === r.key;
