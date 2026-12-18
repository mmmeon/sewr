// The History page as both clients show it: the applies the router
// recorded (history.ts), newest first, each a heading (when, who, from
// where) with its changes as lines (secrets as ••••), and "Undo this
// apply": its reverse staged at once (the bar applies it, as any change),
// refused with the conflicts said where it can't be put back exactly; a
// record that can never be undone says why instead of offering it. What
// a failed undo may have left staged is said, never claimed clean.

import { inFlight, type Ubus } from '../client.ts';
import type { Changes } from '../changes.ts';
import type { StagedSnapshots } from '../snapshot.ts';
import { formatWhen, sizeText } from '../format.ts';
import { type History, historyChangeLines, type HistoryRecord, loadHistory, MASK_ALL, type SecretRule, stageUndo, undoBlocked } from '../history.ts';
import { isSecretOption } from '../change-text.ts';
import { anyExtensions, type ExtFiles, loadExtListOnly } from '../startup.ts';
import type { SlotList } from './ext-recheck.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import { errorText } from '../errors.ts';
import { t } from '../i18n.ts';
import { aside, protect } from '../locale.ts';

export const HISTORY_NOTE = () => aside('explain', t('sewr.core.views.history.explain.history_note', 'Applies made and kept through sewr, newest first (secret values as ••••). "Undo this apply" stages its reverse, for the bar to apply. Applies made with LuCI or uci, or rolled back, aren\'t here.'));
export const historyKeepText = (keep: History['keep']) => (keep
	? t('sewr.core.views.history.the_router_keeps_the_last', 'The router keeps the last {records} (at most {size} of them), not over a firmware upgrade.', { records: keep.records, size: sizeText(keep.bytes) })
	: t('sewr.core.views.history.the_router_keeps_the', 'The router keeps the last few, not over a firmware upgrade.'));
export const NO_HISTORY = () => t('sewr.core.views.history.no_history', 'No applies recorded yet.');
export const UNDO = () => t('sewr.core.views.history.undo', 'Undo this apply');
export const UNDOING = () => t('sewr.core.views.history.undoing', 'Staging its reverse…');
// what the page says of a record it can't undo, before the reasons
export const CANT_UNDO = () => protect('state', t('sewr.core.views.history.cant_undo', 'Can\'t be undone here:'));
export const UNREADABLE_RECORD = () => protect('state', t('sewr.core.views.history.unreadable_record', 'This record couldn\'t be read (a write cut short?).'));
export const historyLoadErrorText = (error: string) => t('sewr.core.views.history.can_t_read_the_history', 'Can\'t read the history: {error}', { error });
export const HISTORY_MASKED = () => protect('warning', t('sewr.core.views.history.history_masked', 'Every value is hidden: what other packages add couldn\'t be listed, so their secret settings can\'t be told apart from the rest.'));
export const UNDO_HELP = () => aside('explain', t('sewr.core.views.history.explain.undo_help', 'Stages the reverse of this apply, all of it or nothing, where every change can be put back exactly; the bar applies it.'));

// what a client calls itself, as the page names it
const clientName = (c: string | undefined) => (c === 'web' ? t('sewr.core.views.history.the_web_page', 'the web page') : c === 'terminal' ? t('sewr.core.views.history.the_terminal', 'the terminal') : c);

/** a record as the page shows it: heading, a line of what it touched, the changes' lines */
export interface HistoryRow {
	id: string;
	heading: string;
	summary: string;
	lines: string[];
	unreadable?: true;
	blocked?: string; // why it can never be undone (no Undo offered)
}

// what a record touched: sections in configs, and the configs whose sections it moved
function summaryOf(r: Extract<HistoryRecord, { changes: unknown }>): string {
	if (r.tooBig) return t('sewr.core.views.history.its_changes_were_too_many', '{configs}: its changes were too many to keep', { configs: r.tooBig.join(', ') });
	const sections = r.changes.filter(c => c.op !== 'order');
	const moved = [...new Set(r.changes.filter(c => c.op === 'order').map(c => c.config))];
	return [
		sections.length ? t('sewr.core.views.history.sections_in', '{count, plural, one {# section in {configs}} other {# sections in {configs}}}', { count: sections.length, configs: [...new Set(sections.map(c => c.config))].join(', ') }) : '',
		moved.length ? t('sewr.core.views.history.sections_moved_in', 'sections moved in {moved}', { moved: moved.join(', ') }) : '',
	].filter(Boolean).join('; ') || t('sewr.core.views.history.no_changes', 'no changes');
}

export function historyRow(r: HistoryRecord, secret?: SecretRule): HistoryRow {
	if ('unreadable' in r) return { id: r.id, heading: UNREADABLE_RECORD(), summary: '', lines: [], unreadable: true };
	const login = r.login ?? t('sewr.core.views.history.an_unknown_login', 'an unknown login'), client = clientName(r.client);
	const who = client ? t('sewr.core.views.history.login_with_client', '{login} with {client}', { login, client }) : login;
	const blocked = undoBlocked(r);
	return {
		id: r.id,
		heading: `${formatWhen(r.time)} · ${who}`,
		summary: summaryOf(r),
		lines: r.changes.flatMap(c => historyChangeLines(c, secret)),
		...(blocked.length ? { blocked: blocked.join(' ') } : {}),
	};
}

export interface HistoryState {
	history?: History;
	// a package's secret fields: marked (the extensions' list is in, or the
	// router lists none), not yet known, or unknown (every value masked)
	secrets: 'known' | 'waiting' | 'masked';
	loadError?: string;
	loading: boolean;
	undoing?: string; // the record whose undo is being staged
	// what came of the last undo: ok (staged), or why not (lines: the conflicts, what was wrong)
	result?: { id: string; ok: boolean; text: string; lines?: string[] };
}

export class HistoryPage extends PageActions<HistoryState, PageOn> {
	readonly #changes?: Changes;
	readonly #snapshots?: StagedSnapshots;

	constructor(ubus: Ubus, changes?: Changes, snapshots?: StagedSnapshots) {
		super(ubus, { loading: false, secrets: 'waiting' });
		this.#changes = changes;
		this.#snapshots = snapshots;
	}

	async load(): Promise<void> {
		this.set({ loading: true });
		await this.guard(async () => {
			const history = await loadHistory(this.ubus);
			this.set({ history, loadError: undefined, loading: false });
		}, e => ({ loadError: errorText(e), loading: false }), { loading: false });
	}

	// the rule for what's never shown
	get #secret(): SecretRule {
		return this.state.secrets === 'known' ? isSecretOption : MASK_ALL;
	}

	#settling = 0; // the newest settleSecrets call: an older one's answer is dropped

	/**
	 * What's known of a package's secret fields, from the shell's
	 * extensions' list (undefined: not yet; a list: known, unless it says
	 * of some definition it can't be (secretsUnknown); null: none, or it
	 * failed: asked of the router, and known only if it lists no package's
	 * definitions at all). Anything else masks every value. The newest
	 * call decides: a slower earlier one's answer is dropped.
	 */
	async settleSecrets(list: SlotList | null | undefined, files: ExtFiles): Promise<void> {
		if (list === undefined) return;
		const n = ++this.#settling;
		if (list) return this.set({ secrets: list.secretsUnknown ? 'masked' : 'known' });
		let none = false;
		await this.guard(async () => {
			const f = await loadExtListOnly(this.ubus, files);
			none = !!f.ext && !anyExtensions(f.ext);
		}, () => ({}));
		if (n === this.#settling) this.set({ secrets: none ? 'known' : 'masked' });
	}

	rows(): HistoryRow[] {
		const secret = this.#secret;
		return (this.state.history?.records ?? []).map(r => historyRow(r, secret));
	}

	/** whether an undo can start now: none under way, no apply, nothing being saved */
	get ready(): boolean {
		const c = this.#changes?.state;
		return !this.state.undoing && !(c && (inFlight(c.apply) || c.staging));
	}

	/** stages the reverse of a record; true if it did */
	async undo(id: string): Promise<boolean> {
		const record = this.state.history?.records.find(r => r.id === id);
		if (!record || !this.ready) return false;
		this.set({ undoing: id, result: undefined });
		let out: Awaited<ReturnType<typeof stageUndo>> | undefined;
		const ok = await this.guard(async () => {
			const run = async () => {
				try {
					out = await stageUndo(this.ubus, record, this.#snapshots, this.#secret);
				} finally {
					await this.#changes?.refresh();
				}
			};
			await (this.#changes ? this.#changes.staging(run) : run());
		}, e => ({ undoing: undefined, result: { id, ok: false, text: t('sewr.core.views.history.couldn_t_stage_the_undo', 'Couldn\'t stage the undo: {error}. Nothing of it was staged.', { error: errorText(e) }) } }), { undoing: undefined });
		if (!ok || !out) return false;
		if ('staged' in out) {
			this.set({ undoing: undefined, result: { id, ok: true, text: t('sewr.core.views.history.its_reverse_is_staged_in', 'Its reverse is staged in {configs}: apply it from the bar.', { configs: out.staged.join(', ') }) } });
			return true;
		}
		if ('conflicts' in out) {
			this.set({ undoing: undefined, result: { id, ok: false, text: t('sewr.core.views.history.can_t_undo_it_exactly', 'Can\'t undo it exactly, so nothing is staged:'), lines: out.conflicts } });
			return false;
		}
		const left = out.left.length ? ` ${protect('error', t('sewr.core.views.history.part_of_it_may_still', 'Part of it may still be staged in {configs}: check the changes in the bar before applying.', { configs: out.left.join(', ') }))}` : '';
		if ('failed' in out) this.set({ undoing: undefined, result: { id, ok: false, text: out.left.length ? t('sewr.core.views.history.couldn_t_finish_the_undo', 'Couldn\'t finish the undo: {failed}.{left}', { failed: out.failed, left }) : t('sewr.core.views.history.couldnt_stage_the_undo', 'Couldn\'t stage the undo: {failed}. What it staged was taken back.', { failed: out.failed }) } });
		else this.set({ undoing: undefined, result: { id, ok: false, text: t('sewr.core.views.history.the_undo_didn_t_stage', '{certain, select, yes {The undo didn\'t stage as it should, so it was taken back where that was certain.} other {The undo didn\'t stage as it should, so it was taken back.}}{left}', { certain: out.left.length ? 'yes' : 'no', left }), lines: out.reverted } });
		return false;
	}
}
