// A page another package added (plugin-page.ts) as both clients show it:
// its sources loaded (in one request, again when an input changes, on
// their own polls while the page is visible, and after a button's call),
// the inputs' choices, its buttons (one at a time, asked first where the
// definition says so) and what each block shows of the rows. Everything
// in a definition is text: nothing in it becomes markup, a link or code.

import type { Chart } from '../chart-stats.ts';
import type { Tile } from './graphs.ts';
import { type FlowLayout, flowLayout } from '../flow.ts';
import { type BarsLayout, barsLayout } from '../bars.ts';
import { type KeptRows, keptWindows, monotonicNow, type PollWindow } from '../kept.ts';
import { NONE } from './common.ts';
import { alwaysVisible, type ReachableSource, type Visibility } from '../controllers.ts';
import { callError, errorText } from '../errors.ts';
import { actionQuestion, nothingTaken, Panels, type Said } from './panels.ts';
import type { FormState } from '../form-state.ts';
import { isSessionGone, JobOutput, type JobPoller, type Json, pollJob, type Result, takeJobOutput, type Ubus, UbusError } from '../client.ts';
import { formatClock, formatDay } from '../format.ts';
import { agoKey, agoTime, int32, isObj, keyedRows, itemText, NOT_PLAIN, num, replyAt, sameReply, shownChars, shownLine, shownText as plain } from '../format-value.ts';
import { lookedField, lookedUp } from '../lookup.ts';
import { keptRates, keyOf, type Polled, ratedRows, ratedSince } from '../rates.ts';
import { prioritySeverity, type Severity, severityRank } from '../syslog.ts';
import { logJob, type LogJob, logText, textTail } from '../job-log.ts';
import { niceBelow, niceMax } from '../monitor.ts';
import { NO_OUTPUT, PageActions, type PageOn } from '../page-actions.ts';
import {
	type Action, agoFields, allBlocks, type Block, CELL_MAX, blockShown, callInput, type CallSpec, chartSeries, concreteCall, type Format, formatValue, KEEP_SPAN, formValuesIn, type FormJsonList, type Input, type InputValues, type Item,
	type LookingBlock, lookingItems, matchesWhere, Unavailable, PAGE_MAX, pageAccess, type PageAccess, panelAction, type PluginPage, replyRows, type Row, type RowStateDef, type RowValue, type Source, sourceChoices, SUMMED, tableRows, takesFormValues, takesUpload, textInputError, type FieldCalls,
} from '../plugin-page.ts';
import { PageUpload, type UploadBlockState, uploadIdle } from './plugin-upload.ts';
import type { ListSlots, RowKeys } from './list-extras.ts';
import type { FormValues } from '../form.ts';
import { ACTION_BUSY, actionState, buttonOff, byteLength, CALL_MAX, callWith, execOutcome, type FileReply, messages, notSent, panelText, readFile, readFileText, readFill, refusalText, SHOW_SECRET_NOTE, UPLOAD_FIRST } from '../reply.ts';
import { PollChains, pollWhileVisible, realTimers, type Timers } from '../poll-chains.ts';
import { qrMatrix } from '../qr.ts';
import { t } from '../i18n.ts';
import { protect } from '../locale.ts';

// what a call's failure says, and the same for what a source's says: the
// router's or a tool's words, so held to plain text
export const pluginCallError = (e: unknown) => plain(callError(e, t('sewr.core.common.not_available', 'not available on this router')));

export const NOTHING_TO_SHOW = () => t('sewr.core.views.plugin-page.nothing_to_show', 'Nothing to show.');
export const NOTHING_TO_CHART = () => t('sewr.core.views.plugin-page.nothing_to_chart', 'Nothing to chart in this period.');
export const NOTHING_KEPT_YET = () => t('sewr.core.views.plugin-page.nothing_kept_yet', 'Nothing to chart yet: the line is drawn from each poll while this is open.');
export const RATES_NEXT_POLL = () => protect('state', t('sewr.core.views.plugin-page.rates_next_poll', 'Shown from the next poll: a rate takes two.'));
export const RATES_NONE = () => protect('state', t('sewr.core.views.plugin-page.rates_none', 'No row has a rate since the poll before.'));
export const sourceErrorText = (error: string) => t('sewr.core.views.plugin-page.can_t_load_this', 'Can\'t load this: {plain}', { plain: plain(error) });
// a source the router hasn't got (Unavailable), as a section's reason is said
export const unavailableText = (reason: string) => protect('state', t('sewr.core.views.plugin-page.not_shown', 'Not shown: {plain}.', { plain: plain(reason) }));
// a failed source's other blocks with nothing to draw: the first block shown that draws it said why
export const SAID_ABOVE = () => protect('state', t('sewr.core.views.plugin-page.said_above', 'Not loaded: see above.'));
export const staleText = (seconds: number) =>
	protect('warning', t('sewr.core.views.plugin-page.what_s_shown_as_running', 'What\'s shown as running started {minutes} min ago and may have stopped without clearing up: you can start again.', { minutes: Math.round(seconds / 60) }));

// --- a page's data

export interface SourceState {
	rows?: Row[];     // as last loaded (kept while a reload fails)
	error?: string;   // the last load failed
	net?: true;       // as a request (no answer): loaded again once the router answers
	key?: string;     // the rows' content, to tell a change (empty: none yet, but one answer is a change, as after waiting)
	waiting?: string; // not asked: a text input it takes has no text that passes (what's said instead)
	unavailable?: string; // the router hasn't got it (a rows adapter's Unavailable): why (its rows: none)
}

export type SourceData = Record<string, SourceState>;

export interface LogState {
	job?: LogJob;
	text: string;    // its output as it came, the end of it
	error?: string;
	cut?: boolean;   // its start was dropped
}

// a file block: the file as loaded, the text as edited, what's said
export interface FileState {
	text?: string;    // undefined: not loaded yet, or no read has answered with text (error)
	version?: string; // sent back with a write
	edit?: string;    // unsaved edits
	error?: string;   // why the last read failed (a text loaded stays beside it)
	said?: Said[];
}

// a download under way, or its file until it's saved
export interface DownloadState {
	busy?: boolean;
	file?: FileReply;
	said?: Said[];
}

// a row's source's answer (by its call: rowCallKey)
export interface RowState {
	rows?: Row[];
	error?: string;
}

// a row as a call takes it: a table's row (its fields), or a section's as
// saved (its options, and its name)
export interface CallRow {
	values: Record<string, string | string[]>;
	name?: string;
}

interface State {
	rowData: Record<string, RowState>; // the values per row, by their call
	rowRunning?: string;               // the row button's call that's out (with running: its action)
	// what the last one said, by its call; action: its button; named: the
	// row as its confirm names it (said at the table once the row is gone)
	rowResult?: { key: string; ok: boolean; message: string; action: string; named?: string };
	data: SourceData;
	loaded: boolean;                 // the first load is over
	inputs: Record<string, string>;  // each input's choice, as made (a text input's: its text as typed)
	settled: Record<string, string>; // a text input's text once it stayed unchanged a moment (what its calls take, if it passes)
	running?: string;                // the button whose call is out
	result?: { action: string; ok: boolean; message: string }; // what the last one said
	tabs: Record<number, number>;    // a tabs block's tab, by its place among the page's blocks
	tables: Record<number, TableChoice>; // a table's filter and sort as chosen, by its place among the page's blocks and theirs in tabs
	logs: Record<string, LogState>;  // log blocks', by source
	files: Record<string, FileState>; // file blocks', by their read source
	downloads: Record<string, DownloadState>; // by downloadKey
	upload: UploadBlockState;        // the upload block's (views/plugin-upload.ts)
}

export const LOG_KEEP = 256 * 1024; // a job's output held, its end, in bytes
export const LOG_CUT = () => protect('state', t('sewr.core.views.plugin-page.log_cut', 'Its start is no longer shown.'));
export const FILE_DROP = () => t('sewr.core.views.plugin-page.file_drop', 'Drop the edits');
export const FILE_AGAIN = () => t('sewr.core.views.plugin-page.file_again', 'Load it again');
export const FILE_MARK = () => protect('error', t('sewr.core.views.plugin-page.file_mark', 'The text has a replacement character (�): take it out to save.'));
export const FILE_SAVES_NOW = () => protect('warning', t('sewr.core.views.plugin-page.file_saves_now', 'Saving writes the file on the router at once. It isn\'t staged with the settings, and there\'s no rollback.'));
export const FILE_CHANGED = () => protect('error', t('sewr.core.views.plugin-page.file_changed', 'The file changed on the router since it was loaded. Your text is still here: load the file again to see it, which drops your text.'));
export const FILE_NOT_YOURS = () => protect('state', t('sewr.core.views.plugin-page.file_not_yours', 'This account may read the file, not write it.'));
export const JOB_RUNNING = () => t('sewr.core.common.running', 'Running…');
export const logNone = () => protect('state', t('sewr.core.views.plugin-page.log_none', 'Nothing has run yet.'));
export { logText };
export const logOutcome = (j: LogJob) => (j.running ? JOB_RUNNING() : j.code === undefined ? protect('state', t('sewr.core.views.plugin-page.ended', 'Ended.')) : j.code === 0 ? protect('state', t('sewr.core.views.plugin-page.finished', 'Finished.')) : protect('state', t('sewr.core.views.plugin-page.ended_with_exit_status', 'Ended with exit status {code}.', { code: j.code })));
// a text input's text is taken once it has stayed unchanged this long (as a computed field's)
export const INPUT_SETTLE_MS = 500;
export const inputWaiting = (label: string) => protect('state', t('sewr.core.views.plugin-page.type_to_see_this', 'Type {label} to see this.', { label }));

// the text input a source takes, if it takes one with no usable text (its text: as `text` has it)
const textWanted = (page: PluginPage, s: Source, text: (id: string) => string): [string, Input] | undefined => {
	const id = callInput(s);
	const i = id ? page.inputs.get(id) : undefined;
	return id && i?.text && !text(id) ? [id, i] : undefined;
};

export const downloadKey = (b: Extract<Block, { type: 'download' }>) => b.action ?? `/${b.source}`;

// rows of a table or a list whose values are asked, at most (the rest say so)
export const ROW_CALLS = 32;
export const ROW_CALLS_PAST = () => protect('state', t('sewr.core.views.plugin-page.row_calls_past', 'Values per row are shown for the first {count} rows.', { count: ROW_CALLS }));
const ROW_VALUE_MAX = 256;

// A row's call: the spec with the row's values put in, or undefined when
// one it takes isn't one plain line of at most 256 characters (or is
// empty): never sent. Its key says which row's it is. One its types mark
// int that isn't one is made, for notSent to say (never sent either).
export function rowCall(spec: CallSpec, row: CallRow): { object: string; method: string; params?: Record<string, unknown> } | undefined {
	const values: Record<string, string> = {};
	for (const r of formValuesIn(spec.params)) {
		if (!('row' in r)) return undefined;
		const v = r.row === '.name' ? row.name : row.values[r.row];
		const tv = typeof v === 'string' ? v.trim() : undefined;
		if (!tv || tv.length > ROW_VALUE_MAX || !shownLine(tv)) return undefined;
		if (r.row !== '.name') values[r.row] = tv;
	}
	return callWith(spec, { row: values, rowName: row.name?.trim() });
}
export const rowCallKey = (c: { object: string; method: string; params?: unknown }) => JSON.stringify([c.object, c.method, c.params ?? null]);

// A source's reply as rows, or what's said of it: a failed call or one
// that doesn't parse (a command's stdout not JSON) is no data when the
// source is optional; one the router hasn't got (Unavailable) no rows,
// and why.
export function sourceReply(s: Source, r: Result<Json>, at?: number): { rows: Row[]; unavailable?: string } | { error: string } {
	try {
		if (r.ok) return { rows: replyRows(s, r.data, at) };
	} catch (e) {
		if (s.optional) return { rows: [] };
		return e instanceof Unavailable ? { rows: [], unavailable: e.message } : { error: errorText(e) };
	}
	return s.optional ? { rows: [] } : { error: pluginCallError(r.error) };
}

// The page's sources, loaded while it's shown; answers: rpcd's for the
// page's calls (asked when the router listed it); visibility: whether the
// page is on screen (polls stop while it isn't, and all of them load when
// it's back).
export class PluginPageData extends PageActions<State> {
	readonly page: PluginPage;
	readonly access: PageAccess;
	readonly panels: Panels;  // those of its buttons that ask or use a reply
	readonly upload?: PageUpload; // its upload block's, if the session may upload
	#form?: FormState<any>;   // what a fill goes to, while it's there
	#visibility: Visibility;
	// each source's latest request: a reply to an older one (an input
	// changed meanwhile, a poll and a button's refresh crossed) is dropped
	#seq = new Map<string, number>();
	#off?: () => void;
	#now: () => number;
	#timers?: Timers;
	#host: string;
	#fileBlocks: Set<string>; // the file sources read with the page's loads (a download's are on a click)
	#settleTimers: Timers;
	#settling = new Map<string, unknown>(); // a text input's timer, while its text settles
	#jobs = new Map<string, JobPoller>();
	#kept: Map<Block, PollWindow>; // the windows of polls its charts and tiles keep
	#clock: () => number;          // when an answer came (s), for a kept window
	#at: () => number;             // the same in ms, for the rows' ago (the page's now, else the client's clock)
	#ago: Map<string, Set<string>>; // by source: the fields a block draws as an ago
	// by source a table or a flow rates (rateBy): its call, the poll its
	// rates are of and the poll before (of the same call: none at first, or
	// after another call, an input changed), and rows loaded since too soon
	// after it for a rate of their own (an off-cycle load: soon)
	#polls = new Map<string, { call: string; now: Polled<Row>; before?: Polled<Row>; soon?: Row[] }>();
	#rating: Set<string>;
	#rated = new WeakMap<Row[], Map<Block, Row[]>>(); // a block's rows with their rates, by its source's rows

	// (reachable: whether the router answers and the session is signed in:
	// polls only while it does, all of them once it does again; timers:
	// the polls', for tests; host: the router's address as the client reaches it)
	constructor(ubus: Ubus, page: PluginPage, answers: Map<string, boolean> | undefined, on?: PageOn,
		opts: { visibility?: Visibility; reachable?: ReachableSource; now?: () => number; timers?: Timers; host?: string; visible?: Set<string> } = {}) {
		const typed = Object.fromEntries([...page.inputs].filter(([, i]) => i.text).map(([id, i]) => [id, i.default]));
		// those waiting for a text at first (a text input without a default)
		const waiting = [...page.sources].flatMap(([sid, s]): [string, SourceState][] => {
			const w = textWanted(page, s, id => page.inputs.get(id)!.default);
			return w ? [[sid, { waiting: inputWaiting(w[1].label) }]] : [];
		});
		super(ubus, { rowData: {}, data: Object.fromEntries(waiting), loaded: false, inputs: Object.fromEntries([...page.inputs].map(([id, i]) => [id, i.default])), settled: typed, tabs: {}, tables: {}, logs: {}, files: {}, downloads: {}, upload: uploadIdle() }, on);
		this.page = page;
		this.#settleTimers = opts.timers ?? realTimers;
		this.#host = opts.host ?? '';
		this.#fileBlocks = new Set(allBlocks(page.blocks).flatMap(b => (b.type === 'file' ? [b.read] : [])));
		this.access = pageAccess(page, answers);
		// a page it may not open isn't offered
		for (const [id, a] of page.actions) if (a.open !== undefined && !opts.visible?.has(a.open)) this.access.actions.delete(id);
		this.panels = new Panels(ubus, this.#host, () => this.expired());
		// (a button that took the upload: what the router has of it now, too)
		this.panels.after = a => void Promise.all([this.load(a.refresh), ...(takesUpload(a.call.params) ? [this.upload?.info(true)] : [])]);
		// the upload block's, where the session may make its calls
		if (this.access.upload && allBlocks(page.blocks).some(b => b.type === 'upload')) {
			this.upload = new PageUpload({
				// (an upload, a check or a removal starting: the last button's result goes)
				ubus, object: `${page.id}-sewr`, state: () => this.state.upload,
				set: part => this.set({ upload: { ...this.state.upload, ...part }, ...(part.phase && part.phase !== 'idle' ? { result: undefined } : {}) }),
				stopped: () => this.stopped, expired: () => this.expired(), running: () => this.callOut(),
			});
		}
		this.#visibility = opts.reachable ? whileReachable(opts.visibility ?? alwaysVisible, opts.reachable) : opts.visibility ?? alwaysVisible;
		this.#now = opts.now ?? (() => Math.floor(Date.now() / 1000));
		this.#clock = opts.now ?? monotonicNow;
		this.#at = opts.now ? () => opts.now!() * 1000 : () => Date.now();
		this.#ago = agoFields(page.blocks);
		this.#timers = opts.timers;
		this.#kept = keptWindows(allBlocks(page.blocks), page.inputs);
		this.#rating = new Set(allBlocks(page.blocks).flatMap(b => ((b.type === 'table' || b.type === 'flow') && b.rateBy ? [b.source] : [])));
	}

	// a button's call is out (a plain button's, or a panel's)
	callOut(): boolean {
		return !!this.state.running || Object.values(this.panels.state.panels).some(p => p.busy);
	}

	override start(): void {
		super.start();
		if (this.#off) return;
		for (const [id, s] of this.page.sources) if (s.parse.as === 'job' && this.access.sources.has(id)) this.#jobs.set(id, this.#follow(id, s));
		const first = () => void this.load().finally(() => this.set({ loaded: true }));
		// everything at first (once it's visible: the router answers)
		if (!this.state.loaded && this.#visibility.visible()) first();
		// polls (each after the last load ended, one chain per source across
		// hiding and showing; shown again, all of them load now, with those
		// a request that got no answer left, or a load cut short, in one
		// request, then poll on)
		const polled = [...this.page.sources].filter(([id, s]) => s.poll && this.access.sources.has(id));
		this.#off = pollWhileVisible(new PollChains(id => this.load([id]), this.#timers), polled.map(([id, s]): [string, number] => [id, s.poll!]), this.#visibility, () => {
			if (!this.state.loaded) return first();
			void this.load([...new Set([...polled.map(([id]) => id), ...this.stale(), ...this.#jobs.keys()])]);
		});
	}

	// a log's job: polled while it runs (the client's jobs.ts), not while the page isn't
	// visible; its rows (one while it runs) say so to a button's needs and
	// busyWhile, and a change of job or of its running loads the source's then
	#follow(id: string, s: Source): JobPoller {
		let last: Json, cut: string | undefined;
		const kept = (out: JobOutput) => {
			const tail = textTail(out.text, LOG_KEEP);
			if (tail === out.text) return;
			out.text = tail;
			cut = out.id;
		};
		return pollJob(out => takeJobOutput(async args => {
			const c = concreteCall(s, this.values());
			return (last = await this.ubus.call<Json>(c.object, c.method, { ...c.params, ...args }));
		}, logJob, out), {
			state: ({ job, text }) => {
				const before = this.state.data[id]?.key;
				const key = job ? `${job.id}:${job.running}` : '';
				this.#log(id, { job, text, error: undefined, cut: !!job && cut === job.id });
				this.set({ data: { ...this.state.data, [id]: { rows: replyRows(s, last, this.#at()), key } } });
				if (before !== undefined && before !== key) void this.load(s.then);
			},
			// (optional: a failure is no data, as a source's: no old job, no row)
			error: error => {
				if (!s.optional) return this.#log(id, { error });
				const before = this.state.data[id]?.key;
				this.#log(id, { job: undefined, text: '', cut: false, error: undefined });
				this.set({ data: { ...this.state.data, [id]: { rows: [], key: '' } } });
				if (before) void this.load(s.then);
			},
			expired: () => this.expired(),
			ended: () => {},
		}, {
			intervalMs: 1000, errorText: pluginCallError, passing: e => e instanceof UbusError && (e.unreachable || e.notFound),
			paused: () => this.stopped || !this.#visibility.visible(), keep: kept,
		});
	}

	#log(id: string, part: Partial<LogState>) {
		this.set({ logs: { ...this.state.logs, [id]: { ...this.state.logs[id] ?? { text: '' }, ...part } } });
	}

	override stop(): void {
		this.#off?.();
		this.#off = undefined;
		for (const tv of this.#settling.values()) this.#settleTimers.clear(tv);
		this.#settling.clear();
		for (const j of this.#jobs.values()) j.stop();
		this.#jobs.clear();
		this.panels.stop();
		this.upload?.stop();
		super.stop();
	}

	// an input's choice; one the session may not call gives way to one it
	// may, one the router no longer lists to the input's first
	chosen(id: string): string {
		const want = this.state.inputs[id];
		if (this.page.inputs.get(id)?.text) return want;
		const ok = this.access.choices.get(id);
		if (this.#listed(id).some(([c]) => c === want)) return want;
		return !ok || ok.has(want) ? want : this.page.inputs.get(id)!.choices.find(([c]) => ok.has(c))?.[0] ?? want;
	}

	// an input's choices from a source, as loaded: offered where its calls
	// are (they go to one object, whatever the value: one answer for all)
	#listed(id: string): [string, string][] {
		const i = this.page.inputs.get(id), c = i?.choicesFrom;
		if (!c || !this.access.sources.has(c.source) || !this.access.choices.get(id)?.size) return [];
		// (a value goes into a call: one plain line only)
		// (one sent as an int: only those that are one)
		return sourceChoices(c, this.state.data[c.source]?.rows, PAGE_MAX.inputChoices, i.choices).filter(([v]) => shownLine(v) && (!i.int || int32(v) !== undefined));
	}

	values(): InputValues {
		return Object.fromEntries([...this.page.inputs.keys()].map(id => [id, this.#value(id)]));
	}

	// what a call takes of an input: its choice; a text input's text as
	// settled, trimmed, if it passes (else '': nothing is called with it)
	#value(id: string): string {
		const i = this.page.inputs.get(id), tv = i?.text;
		if (!tv) return this.chosen(id);
		const v = this.state.settled[id] ?? '';
		return textInputError(tv, v, i.int) ? '' : v.trim();
	}

	// what's wrong with a text input's text, once it has settled
	inputError(id: string): string | undefined {
		const i = this.page.inputs.get(id), tv = i?.text;
		const v = this.state.inputs[id] ?? '';
		return tv && v === this.state.settled[id] ? textInputError(tv, v, i.int) : undefined;
	}

	// the sources taking these text inputs that have no text to take, and what they say
	#waitingOn(ids: string[]): [string, string][] {
		return [...this.page.sources].flatMap(([sid, s]): [string, string][] => {
			const w = textWanted(this.page, s, id => this.#value(id));
			return w && ids.includes(w[0]) ? [[sid, inputWaiting(w[1].label)]] : [];
		});
	}

	// a source that takes a text input with no text to take: not called
	#waits = (id: string) => !!textWanted(this.page, this.page.sources.get(id)!, i => this.#value(i));

	// the sources that take an input
	#takers = (id: string): string[] => [...this.page.sources].filter(([, s]) => callInput(s) === id).map(([sid]) => sid);

	// the choices offered for an input (those the session may call), its
	// own, then what a source lists
	choices(id: string): [string, string][] {
		const ok = this.access.choices.get(id);
		return [...(this.page.inputs.get(id)?.choices ?? []).filter(([c]) => ok?.has(c)), ...this.#listed(id)];
	}

	// an input changed: the sources that take it load again (a text
	// input's once its text has stayed unchanged INPUT_SETTLE_MS)
	setInput = (id: string, value: string): void => {
		if (this.page.inputs.get(id)?.text) return this.#type(id, value);
		const before = JSON.stringify(this.values());
		this.set({ inputs: { ...this.state.inputs, [id]: value } });
		if (JSON.stringify(this.values()) === before) return;
		void this.load(this.#takers(id));
	};

	#type(id: string, value: string): void {
		const tv = this.#settling.get(id);
		if (tv !== undefined) this.#settleTimers.clear(tv);
		this.#settling.delete(id);
		this.set({ inputs: { ...this.state.inputs, [id]: value } });
		// (back to the text as settled: nothing to ask)
		if (value === this.state.settled[id]) return;
		this.#settling.set(id, this.#settleTimers.set(() => {
			this.#settling.delete(id);
			if (!this.stopped) this.#settle(id, value);
		}, INPUT_SETTLE_MS));
	}

	// a text input's text settled: its sources asked with it, or, with no
	// text that passes, not asked (an answer on its way dropped)
	#settle(id: string, value: string): void {
		const before = this.#value(id);
		this.set({ settled: { ...this.state.settled, [id]: value } });
		const now = this.#value(id);
		if (now === before) return;
		const mine = this.#takers(id);
		if (!now) {
			for (const sid of mine) this.#seq.set(sid, (this.#seq.get(sid) ?? 0) + 1);
			this.set({ data: { ...this.state.data, ...Object.fromEntries(this.#waitingOn([id]).map(([sid, waiting]) => [sid, { waiting }])) } });
			return;
		}
		// (waiting: loading now; rows for an earlier text stay until the answer)
		const d = this.state.data;
		this.set({ data: { ...d, ...Object.fromEntries(mine.filter(sid => d[sid]?.waiting).map(sid => [sid, { key: '' }])) } });
		void this.load(mine);
	}

	// Loads sources (all the session may call by default) in one request; a
	// source whose data changed loads what it names in `then` (never in a
	// cycle: the definition's check refuses those).
	load = async (ids?: string[]): Promise<void> => {
		const all = ids ?? [...this.access.sources];
		const jobs = all.flatMap(id => this.#jobs.get(id) ?? []);
		// (everything: what the router has of an upload too)
		await Promise.all([this.#load(all.filter(id => !this.#jobs.has(id))), ...jobs.map(j => j.poll()), ...(!ids && this.upload ? [this.upload.info()] : [])]);
		// everything again (r): the lists' rows' values too
		if (!ids && this.#formRows.size) await this.#rowValues([...this.#formRows.values()].flat(), true);
	};

	#load = async (ids: string[]): Promise<void> => {
		// (a download's file is made on a click)
		// (nor is a computed field's a load of the page's)
		// (nor one waiting for a text)
		const list = ids.filter(id => this.access.sources.has(id) && !takesFormValues(this.page.sources.get(id)) && (this.page.sources.get(id)!.parse.as !== 'file' || this.#fileBlocks.has(id)) && !this.#waits(id));
		if (!list.length || this.stopped) return;
		const v = this.values();
		const mine = list.map(id => {
			const n = (this.#seq.get(id) ?? 0) + 1;
			this.#seq.set(id, n);
			return n;
		});
		const current = (k: number) => !this.stopped && this.#seq.get(list[k]) === mine[k];
		let replies;
		const sent = this.#at();
		try {
			replies = await this.ubus.batch<Json>(list.map(id => concreteCall(this.page.sources.get(id)!, v)));
		} catch (e) {
			if (isSessionGone(e)) return this.expired();
			const failed = list.filter((_, k) => current(k));
			const d = this.state.data;
			for (const id of failed) if (this.page.sources.get(id)!.parse.as === 'file') this.#file(id, { error: pluginCallError(e) });
			this.set({ data: { ...d, ...Object.fromEntries(failed.map(id => [id, { ...d[id], error: pluginCallError(e), net: true as const }])) } });
			return;
		}
		// (the whole batch came now: an ago's time; a rate's is halfway
		// between the request going out and now, when a call in it was read)
		const at = this.#at(), read = (sent + at) / 2;
		const next: SourceData = {};
		const then = new Set<string>();
		for (const [k, r] of replies.entries()) {
			if (!r.ok && r.error.accessDenied) return this.expired();
			if (!current(k)) continue;
			const id = list[k], s = this.page.sources.get(id)!;
			if (s.parse.as === 'file') {
				this.#takeFile(id, s, r);
				next[id] = { rows: [] };
				continue;
			}
			const got = sourceReply(s, r, at);
			if ('error' in got) {
				next[id] = { ...this.state.data[id], net: undefined, error: got.error };
				continue;
			}
			const { rows, unavailable } = got;
			// (a poll added to the windows that keep it, with what it was asked: another input, another window)
			for (const w of this.#kept.values()) if (w.spec.source === id) w.add(rows, this.#clock(), JSON.stringify(concreteCall(s, v)), s.poll ?? 0);
			if (this.#rating.has(id)) this.#polled(id, JSON.stringify(concreteCall(s, v)), rows, read, s.poll ?? 0);
			const key = JSON.stringify(keyedRows(rows, this.#ago.get(id)));
			const before = this.state.data[id];
			if (before?.key !== undefined && before.key !== key) s.then.forEach(tv => then.add(tv));
			next[id] = { rows, key, ...(unavailable ? { unavailable } : {}) };
		}
		this.set({ data: { ...this.state.data, ...next } });
		// a table's values per row, for its rows as loaded now (and as its lookups' sources, joined ones too, have them: names change the sort and filter)
		const reloaded = (s: string) => [s, ...this.page.sources.get(s)?.joined ?? []].some(x => next[x]?.rows);
		const tables = allBlocks(this.page.blocks).flatMap(b => (b.type === 'table' && b.rowValues && (next[b.source]?.rows || b.columns.some(c => c.lookup && reloaded(c.lookup.source))) ? [b] : []));
		// (all of a table's values again if its own source loaded; one reloaded only by a lookup asks those not asked yet)
		const own = tables.filter(b => next[b.source]?.rows), looked = tables.filter(b => !next[b.source]?.rows);
		await Promise.all([
			...(then.size ? [this.load([...then])] : []),
			...(own.length ? [this.#rowValues(own.flatMap(b => this.#tableAsks(b)), true)] : []),
			...(looked.length ? [this.#rowValues(looked.flatMap(b => this.#tableAsks(b)), false)] : []),
		]);
	};

	// A poll of a source rated, kept for the next's rates if of the same
	// call (never a rate across two queries). One under half the source's
	// poll after the poll kept (a button's refresh, a then, the terminal's
	// r) is too soon for a rate: that poll stays, its rates shown on these
	// rows. (A clock gone back moves on: no rate across that.)
	#polled(id: string, call: string, rows: Row[], at: number, poll: number): void {
		const was = this.#polls.get(id);
		if (was?.call !== call) return void this.#polls.set(id, { call, now: { rows, at } });
		const dt = at - was.now.at;
		if (dt >= 0 && dt < poll * 500) return void this.#polls.set(id, { ...was, soon: rows });
		this.#polls.set(id, { call, now: { rows, at }, before: was.now });
	}

	// the window of polls a chart or a tile keeps (keep), if it keeps one
	kept(b: Block): KeptRows | undefined {
		const w = this.#kept.get(b);
		return w && { rows: w.rows, gap: w.gap(this.page.sources.get(w.spec.source)?.poll ?? 0), own: w.ownX };
	}

	// --- values and buttons per row

	#formRows = new Map<number, RowAsk[]>(); // a list's saved rows' asks, by its section
	#listCalls = new Map<number, Set<string>>(); // the calls its row buttons make, by its section

	// what a table's rows need asked: each value of each row shown (the
	// first ROW_CALLS, as filtered and sorted now)
	#tableAsks(b: Extract<Block, { type: 'table' }>): RowAsk[] {
		const c = this.tableChoice(b);
		// (a group's row has none)
		if (groupedNow(b, c)) return [];
		const rows = tableShown(this.looked(b, this.state.data[b.source]?.rows ?? []), b, c).slice(0, ROW_CALLS);
		return rows.flatMap(r => asksOf(b.rowValues ?? [], { values: r }));
	}

	// --- a table's filter and sort

	// a table's filter and sort as chosen (at first: the definition's sort and least)
	tableChoice(b: TableBlock): TableChoice {
		return this.state.tables[allBlocks(this.page.blocks).indexOf(b)] ?? tableStart(b);
	}

	// a table's filter and sort changed; the values of rows shown now that
	// haven't been asked are
	chooseTable = (b: TableBlock, part: Partial<TableChoice>): void => {
		const was = this.tableChoice(b);
		this.set({ tables: { ...this.state.tables, [allBlocks(this.page.blocks).indexOf(b)]: choiceWith(b, was, part) } });
		// (grouping turned off: values asked before it may be stale)
		if (b.rowValues) void this.#rowValues(this.#tableAsks(b), groupedNow(b, was) && !groupedNow(b, this.tableChoice(b)));
	};

	// a table's rows as filtered and sorted, and what's said of them
	tableOf(b: TableBlock, rows: Row[]): TableView {
		return tableView(this.looked(b, rows), b, this.tableChoice(b));
	}

	// the row a values block shows (rows: its source's)
	valuesRow(b: Extract<Block, { type: 'values' }>, rows: Row[]): Row | undefined {
		return valuesRow(b, this.looked(b, rows));
	}

	// What a block that draws a source's rows shows of it (undefined: the
	// block isn't drawn). What's wrong with the source is said once a page,
	// by the first block shown that draws it (in a tabs block, the tab
	// chosen): a failed load as the error, over the rows last loaded; one
	// the router hasn't got muted, in place of the rows (note, with the error
	// of a load that failed since), its other blocks not drawn. Another block drawing a failed source draws the rows
	// last loaded, or with none says SAID_ABOVE.
	blockSource(b: RowsBlock): BlockSource | undefined {
		const st = this.state.data[b.source];
		const first = this.#firstDrawing(b.source) === b;
		if (st?.unavailable) return first ? { ...(st.error ? { error: st.error } : {}), note: unavailableText(st.unavailable) } : undefined;
		if (!st?.error || first) return st ?? {};
		return st.waiting ? { waiting: st.waiting } : st.rows ? { rows: st.rows } : { note: SAID_ABOVE() };
	}

	// the blocks shown, a tabs block's those of the tab chosen, in order
	#shownBlocks = (): Block[] => this.shown().flatMap(x => (x.type === 'tabs' ? this.tabsOf(x).blocks : [x]));

	// the first block shown that draws a source's rows (a tabs block's: of the tab chosen)
	#firstDrawing = (source: string): Block | undefined => this.#shownBlocks().find(x => drawsRows(x) && x.source === source);

	// What a table's row button said of a row that's no longer among the
	// table's rows (it went with the list loaded again after it, as a
	// process ended; or the filter or grouping hides it), said at the table until the
	// next button: the button and the row as its confirm names it, then
	// what it said ("End dnsmasq (1503): TERM sent."). Said under the first table that has the button
	// and its rows loaded, and by none while a table or a list still draws
	// a row making the call (the row says it). Not known: a row past a
	// table's limit (the clients', not core's) counts as drawn.
	tableSaid(b: TableBlock): { text: string; ok: boolean } | undefined {
		const r = this.state.rowResult, a = r && this.page.actions.get(r.action);
		if (!r || !a || this.state.rowRunning || !b.rowActions?.includes(r.action)) return undefined;
		const tables = this.#shownBlocks().filter((x): x is TableBlock => x.type === 'table' && !!x.rowActions?.includes(r.action) && !!this.state.data[x.source]?.rows);
		if (tables[0] !== b) return undefined;
		const makes = (x: Row) => {
			const c = rowCall(a.call, { values: x });
			return !!c && rowCallKey(c) === r.key;
		};
		if (tables.some(tv => tableShown(this.looked(tv, this.state.data[tv.source]!.rows!), tv, this.tableChoice(tv)).some(makes))) return undefined;
		if ([...this.#listCalls.values()].some(keys => keys.has(r.key))) return undefined;
		// (the button's label before a message's own, as an error's "End: …", said once)
		const own = r.message.startsWith(`${a.label}: `) ? r.message.slice(a.label.length + 2) : r.message;
		// (no field naming the row: the button's label before the message, unless it has it)
		return { text: r.named ? `${a.label} ${r.named}: ${own}` : `${a.label}: ${own}`, ok: r.ok };
	}

	// Asks the values of rows (again: all of them, else those not asked yet)
	// in one request, each call once; a value the session may not ask isn't.
	// the calls on their way, by key, each with its latest ask: a first ask
	// isn't sent again meanwhile; an ask again (after a button) is, and only
	// the latest ask's reply is kept
	#asking = new Map<string, number>();
	#asked = 0;
	#rowValues = async (asks: RowAsk[], again = false): Promise<void> => {
		const todo = new Map<string, { source: Source; call: NonNullable<ReturnType<typeof rowCall>> }>();
		// (a value its types mark int that isn't one: failed, never sent)
		const unsent: Record<string, RowState> = {};
		for (const a of asks) {
			const s = this.page.sources.get(a.source);
			if (!s || !this.access.sources.has(a.source)) continue;
			const call = rowCall(s, a.row);
			if (!call) continue;
			const key = rowCallKey(call);
			if (!again && (this.#asking.has(key) || this.state.rowData[key])) continue;
			const why = notSent(s, call);
			if (why) unsent[key] = { error: why };
			else todo.set(key, { source: s, call });
		}
		if (Object.keys(unsent).length && !this.stopped) this.set({ rowData: { ...this.state.rowData, ...unsent } });
		if (!todo.size || this.stopped) return;
		const keys = [...todo.keys()];
		const ask = ++this.#asked;
		keys.forEach(k => this.#asking.set(k, ask));
		// the keys this ask is still the latest for, no longer on their way
		const settle = () => keys.filter(k => {
			if (this.#asking.get(k) !== ask) return false;
			this.#asking.delete(k);
			return true;
		});
		let replies;
		try {
			replies = await this.ubus.batch<Json>(keys.map(k => todo.get(k)!.call));
		} catch (e) {
			const mine = settle();
			if (isSessionGone(e)) return this.expired();
			const error = pluginCallError(e);
			this.set({ rowData: { ...this.state.rowData, ...Object.fromEntries(mine.map(k => [k, { ...this.state.rowData[k], error }])) } });
			return;
		}
		const mine = new Set(settle());
		if (this.stopped) return;
		const next: Record<string, RowState> = {};
		for (const [n, r] of replies.entries()) {
			if (!r.ok && r.error.accessDenied) return this.expired();
			if (!mine.has(keys[n])) continue;
			const got = sourceReply(todo.get(keys[n])!.source, r, this.#at());
			next[keys[n]] = 'error' in got ? { error: got.error } : { rows: got.rows };
		}
		this.set({ rowData: { ...this.state.rowData, ...next } });
	};

	// A list's saved rows (section: its place in the form), as the form
	// has loaded them: their values asked, those not asked yet (a form loaded
	// again, after a Save or an apply: all of them).
	formRows = (section: number, rows: CallRow[], again = false): Promise<void> => {
		const s = this.page.form?.sections[section] as Partial<FormJsonList> | undefined;
		const asks = rows.slice(0, ROW_CALLS).flatMap(r => asksOf(s?.rowValues ?? [], r));
		this.#formRows.set(section, asks);
		this.#listCalls.set(section, new Set(rows.flatMap(row => (s?.rowActions ?? []).flatMap(id => {
			const a = this.page.actions.get(id), c = a && rowCall(a.call, row);
			return c ? [rowCallKey(c)] : [];
		}))));
		return this.#rowValues(asks, again);
	};

	// What failed of the values asked per row of a table (or a list: its
	// section's place in the form), said once a page, as a source's error is
	// (each value that failed draws – in its row): each source's error (its
	// first failed row's) in a source error's words, after the labels of
	// the values it gives; a source failing also for a table shown before
	// it (the tables, then the lists) is said there.
	rowValuesFailed(at: TableBlock | number): string[] {
		const holders: (TableBlock | number)[] = [
			...this.#shownBlocks().filter((x): x is TableBlock => x.type === 'table' && !!x.rowValues?.length),
			...[...this.#formRows.keys()].sort((a, b) => a - b),
		];
		const failing = (h: TableBlock | number) => {
			const out = new Map<string, string>();
			for (const a of typeof h === 'number' ? this.#formRows.get(h) ?? [] : this.#tableAsks(h)) {
				const s = this.page.sources.get(a.source), c = s && !out.has(a.source) ? rowCall(s, a.row) : undefined;
				const error = c && this.state.rowData[rowCallKey(c)]?.error;
				if (error) out.set(a.source, error);
			}
			return out;
		};
		const n = holders.indexOf(at);
		if (n < 0) return [];
		const mine = failing(at);
		for (const h of holders.slice(0, n)) for (const source of failing(h).keys()) mine.delete(source);
		const values = (typeof at === 'number' ? (this.page.form?.sections[at] as Partial<FormJsonList> | undefined)?.rowValues : at.rowValues) ?? [];
		return [...mine].map(([source, error]) => `${values.filter(v => v.source === source).map(v => v.label).join(', ')}: ${sourceErrorText(error)}`);
	}

	// a row's state: its value as loaded, or that it's being asked or failed
	rowValue(v: RowValue, row: CallRow): { call?: string; st?: RowState } {
		const s = this.page.sources.get(v.source);
		const call = s && rowCall(s, row);
		const key = call && rowCallKey(call);
		return { ...(key ? { call: key, st: this.state.rowData[key] } : {}) };
	}

	// Runs a row's button with the row's values (one call at a time, as a
	// page's buttons), then loads what it says to and the row's values
	// (values: those its block or list shows).
	runRow = async (id: string, row: CallRow, values: RowValue[] = [], columns: readonly Item[] = []): Promise<void> => {
		const a = this.page.actions.get(id);
		if (!a || !this.access.actions.has(id) || this.state.running) return;
		const st = this.actionState(id);
		if (st.missing || st.busy) return;
		const call = rowCall(a.call, row);
		if (!call) return;
		const key = rowCallKey(call);
		const named = a.confirmField ? confirmValue(a.confirmField, row.values, columns) : undefined;
		const said = (ok: boolean, message: string) => ({ rowResult: { key, ok, message, action: id, ...(named ? { named } : {}) } });
		// (a value its types mark int that isn't one: said, never sent)
		const why = notSent(a.call, call);
		if (why) return this.set(said(false, `${a.label}: ${why}`));
		this.set({ running: id, rowRunning: key, rowResult: undefined });
		try {
			const reply = await this.ubus.call<Json>(call.object, call.method, call.params);
			const out = a.outcome?.({ reply }) ?? execOutcome(a, reply);
			this.set({ running: undefined, rowRunning: undefined, ...(out.message || !out.ok ? said(out.ok, out.message ?? protect('error', t('sewr.core.common.failed', 'Failed'))) : {}) });
		} catch (e) {
			this.set({ running: undefined, rowRunning: undefined });
			if (isSessionGone(e)) return this.expired();
			const out = a.outcome?.({ error: e });
			this.set(said(out?.ok ?? false, out ? out.message : `${a.label}: ${pluginCallError(e)}`));
		}
		await Promise.all([this.load(a.refresh), this.#rowValues(asksOf(values, row), true)]);
	};

	rows = (source: string): Row[] | undefined => this.state.data[source]?.rows;

	// A values, table or flow block's rows with the values its items look
	// up (a source the session may not call: none), a table's and a flow's
	// with their rates first (a lookup's source reloaded leaves those as
	// they were: the rated rows are its source's)
	looked = (b: LookingBlock, rows: Row[]): Row[] => lookedUp(b.type === 'values' ? rows : this.rated(b, rows), lookingItems(b), this.#lookupRows);

	// A lookup's source's rows (none while the session may not call it or it
	// hasn't loaded), and a built-in's joined sources' after them, as one
	// source's (the same list while none of them changed, so lookedUp's
	// cache holds); none while none of them has rows
	#lookupRows = (s: string): Row[] | undefined => {
		const of = (id: string) => (this.access.sources.has(id) ? this.state.data[id]?.rows : undefined);
		const joined = this.page.sources.get(s)?.joined;
		if (!joined?.length) return of(s);
		const from = [s, ...joined].map(of), was = this.#joins.get(s);
		if (was && was.from.every((f, n) => f === from[n])) return was.out;
		const out = from.some(Boolean) ? from.flatMap(r => r ?? []) : undefined;
		this.#joins.set(s, { from, out });
		return out;
	};
	#joins = new Map<string, { from: (Row[] | undefined)[]; out: Row[] | undefined }>();

	// A table's or a flow's rows with their rates across polls (rates.ts),
	// against the poll before of the same call (an off-cycle load's: the
	// last poll's rates); rows not its source's as last loaded have none.
	// The same rows give the same list back; ratedSince(the list) says
	// whether there was a poll before.
	rated = (b: Extract<Block, { type: 'table' | 'flow' }>, rows: Row[]): Row[] => {
		if (!b.rateBy) return rows;
		const by = this.#rated.get(rows) ?? new Map<Block, Row[]>();
		const had = by.get(b);
		if (had) return had;
		const p = this.#polls.get(b.source), k = b.rateBy;
		const rates = b.type === 'flow' ? (b.rate ? [{ field: b.value, rate: b.rate }] : []) : b.columns.flatMap(c => (c.rate ? [{ field: c.field, rate: c.rate }] : []));
		const out = !p || (p.soon ?? p.now.rows) !== rows ? ratedRows({ rows, at: 0 }, undefined, k, rates)
			: p.soon ? keptRates(rows, ratedRows(p.now, p.before, k, rates), k, rates)
			: ratedRows(p.now, p.before, k, rates);
		by.set(b, out);
		this.#rated.set(rows, by);
		return out;
	};

	// the sources the session may call to load again once the router
	// answers: neither rows nor an error (a load the session's end cut
	// short), or what a request that got no answer left
	stale = (): string[] => [...this.access.sources].filter(id => {
		const d = this.state.data[id];
		return d?.net || (!d?.rows && !d?.error && !d?.waiting);
	});

	// what a button can do now, as the last loads say (one that takes the
	// upload's id: whether there's one checked; unmet: what it needs isn't)
	actionState(id: string): ReturnType<typeof actionState> & { upload?: true; unmet?: boolean } {
		const a = this.page.actions.get(id)!;
		const st = actionState(a, this.rows, this.#now());
		return takesUpload(a.call.params) && !this.upload?.ready() ? { ...st, missing: true, upload: true, unmet: st.missing } : st;
	}

	// Runs a button's call (one at a time, and not while it's missing what
	// it needs or busy, as the last poll says now: it may have started
	// elsewhere since it was asked), then loads what it says to.
	run = async (id: string): Promise<void> => {
		const a = this.page.actions.get(id);
		if (!a || !this.access.actions.has(id) || this.state.running) return;
		const st = this.actionState(id);
		if (st.missing || st.busy) return;
		if (a.open !== undefined) return void this.on.open?.(a.open);
		if (a.reply || a.fields) return this.#press(id, a);
		this.set({ running: id, result: undefined, rowResult: undefined });
		try {
			const reply = await this.ubus.call<Json>(a.call.object, a.call.method, concreteCall(a.call, {}, this.#host, this.upload?.ready()).params);
			const out = execOutcome(a, reply);
			this.set({ running: undefined, ...(out.message || !out.ok ? { result: { action: id, ok: out.ok, message: out.message ?? protect('error', t('sewr.core.common.failed', 'Failed')) } } : {}) });
		} catch (e) {
			this.set({ running: undefined });
			if (isSessionGone(e)) return this.expired();
			this.set({ result: { action: id, ok: false, message: `${a.label}: ${pluginCallError(e)}` } });
		}
		// (one that took the upload: what the router has of it now, too)
		await Promise.all([this.load(a.refresh), ...(takesUpload(a.call.params) ? [this.upload?.info(true)] : [])]);
	};

	// a button that asks or uses a reply: its panel (views/panels.ts); a
	// fill's values go to the form's named sections, as edits
	#press(id: string, a: Action) {
		// (the next button, the last one's result and a row's go)
		this.set({ result: undefined, rowResult: undefined });
		this.panels.open(id, panelAction(id, a), {
			there: () => true,
			values: fields => {
				const off = buttonOff(a, this.actionState(id));
				return off ? { error: off } : { fields, upload: this.upload?.ready() };
			},
			fill: reply => fillForm(this.#form, reply),
		});
	}

	// the page's form, while it's on screen (what it gives back lets go of it)
	takeForm(form: FormState<any>): () => void {
		this.#form = form;
		return () => {
			if (this.#form === form) this.#form = undefined;
		};
	}

	// what a form's Generate and computed fields call, as pluginFormDef takes it
	formCalls(): FieldCalls {
		const { sources, actions } = this.page;
		return { sources, actions, may: (kind, id) => this.access[kind === 'action' ? 'actions' : 'sources'].has(id) };
	}

	// the blocks the session may see something of
	shown(): Block[] {
		return this.page.blocks.filter(b => blockShown(this.page, b, this.access));
	}

	// a tabs block (at: its place in page.blocks) as it is now: its tabs
	// with something for the session, the one chosen and that one's blocks,
	// and each tab's (a client keeping the form in one not chosen)
	tabsOf(b: Extract<Block, { type: 'tabs' }>) {
		const shown = (i: number) => b.tabs[i]?.blocks.filter(x => blockShown(this.page, x, this.access)) ?? [];
		const tabs = b.tabs.flatMap((tv, index) => (shown(index).length ? [{ index, id: tv.id, label: tv.label, blocks: shown(index) }] : []));
		const at = this.page.blocks.indexOf(b);
		const chosen = tabs.find(tv => tv.index === this.state.tabs[at])?.index ?? tabs[0]?.index ?? 0;
		return { tabs, chosen, blocks: shown(chosen) };
	}

	chooseTab = (b: Extract<Block, { type: 'tabs' }>, index: number): void => this.set({ tabs: { ...this.state.tabs, [this.page.blocks.indexOf(b)]: index } });

	// --- a file block

	#file(id: string, part: Partial<FileState>) {
		this.set({ files: { ...this.state.files, [id]: { ...this.state.files[id], ...part } } });
	}

	// a read's answer; edits under way stay (the write finds out if the file changed)
	#takeFile(id: string, s: Source, r: Result<Json>) {
		const f = this.state.files[id];
		// (optional: a file that isn't there yet is an empty one; never one that was loaded)
		if (!r.ok && s.optional && r.error.notFound && f?.text === undefined) return this.#file(id, { text: '', version: undefined, error: undefined });
		// what failed is said; a text loaded stays, with its version, and no Save goes over it
		if (!r.ok) return this.#file(id, { error: pluginCallError(r.error) });
		const got = readFileText(r.data);
		if (!got.ok) return this.#file(id, { error: got.lines.join(' ') });
		if (f?.edit !== undefined) return this.#file(id, { error: undefined });
		this.#file(id, { text: got.text, version: got.version, error: undefined, ...(got.notes.length ? { said: got.notes.map(text => ({ text })) } : {}) });
	}

	// the text as edited (back as loaded: no edits)
	editFile = (id: string, text: string): void => this.#file(id, { edit: text === this.state.files[id]?.text ? undefined : text });

	// a local file's text put in, its line ends and mark as a panel's text's
	fileIn = (id: string, got: { text: string } | { error: string }): void => {
		const tv = 'error' in got ? got : panelText(got.text);
		if ('error' in tv) return this.#file(id, { said: [{ text: tv.error, error: true }] });
		this.#file(id, { said: undefined });
		this.editFile(id, tv.value);
	};

	// the file asked again, edits kept: a read that failed answered, or not
	loadAgain = (id: string): Promise<void> => this.#load([id]);

	// the edits dropped, the file loaded again
	loadFile = async (id: string): Promise<void> => {
		this.#file(id, { edit: undefined, said: undefined });
		await this.#load([id]);
	};

	// Writes the edits at once, through the block's button: its text and the
	// version loaded added to its call. A file changed meanwhile keeps them.
	saveFile = async (b: Extract<Block, { type: 'file' }>): Promise<void> => {
		const a = this.page.actions.get(b.write)!, f = this.state.files[b.read];
		if (!this.access.actions.has(b.write) || this.state.running || f?.edit === undefined || f.error) return;
		const st = this.actionState(b.write);
		if (st.missing || st.busy) return;
		const tv = panelText(f.edit);
		if ('error' in tv) return this.#file(b.read, { said: [{ text: tv.error, error: true }] });
		// the reload would refuse it (readFileText): written, the file couldn't be opened here
		if (tv.value.includes('\ufffd')) return this.#file(b.read, { said: [{ text: FILE_MARK(), error: true }] });
		const params = { ...concreteCall(a.call, {}, this.#host).params, text: tv.value, ...(f.version !== undefined ? { version: f.version } : {}) };
		if (byteLength(JSON.stringify(params)) > CALL_MAX) return this.#file(b.read, { said: [{ text: t('sewr.core.common.too_long_to_send', 'Too long to send (at most {kib} KiB in all)', { kib: CALL_MAX / 1024 }), error: true }] });
		this.set({ running: b.write });
		this.#file(b.read, { said: undefined });
		try {
			const r = await this.ubus.call<Json>(a.call.object, a.call.method, params);
			this.set({ running: undefined });
			// as every reply is read: its error first, then a conflict ({
			// conflict: true }, format 2's, or the error convention's
			// refusal), then any other refusal (busy included): not saved, said
			if (isObj(r) && r.error !== undefined) return this.#file(b.read, { said: messages(r.error).map(text => ({ text, error: true })) });
			if (isObj(r) && (r.conflict === true || r.refused === 'conflict')) return this.#file(b.read, { said: [{ text: FILE_CHANGED(), error: true }] });
			const no = refusalText(r);
			if (no !== undefined) return this.#file(b.read, { said: [{ text: no, error: true }] });
			const notes = isObj(r) ? messages(r.notes) : [];
			const v = isObj(r) && typeof r.version === 'string' && r.version.length <= 128 && shownLine(r.version) ? r.version : undefined;
			// what's typed meanwhile stays, on the version just written
			const now = this.state.files[b.read]?.edit;
			this.#file(b.read, {
				text: tv.value, edit: now === f.edit ? undefined : now, version: v ?? f.version,
				said: [{ text: a.done ?? protect('state', t('sewr.core.views.plugin-page.saved_on_the_router', 'Saved on the router.')) }, ...notes.map(text => ({ text }))],
			});
		} catch (e) {
			this.set({ running: undefined });
			if (isSessionGone(e)) return this.expired();
			return this.#file(b.read, { said: [{ text: `${a.label}: ${pluginCallError(e)}`, error: true }] });
		}
		await this.load([b.read, ...a.refresh]);
	};

	// --- a download block

	#download(key: string, part: DownloadState | undefined) {
		const { [key]: _, ...rest } = this.state.downloads;
		this.set({ downloads: part ? { ...rest, [key]: part } : rest });
	}

	// Makes the file (a source's or a button's, on a click: never with the
	// page's loads) and holds it until it's saved: closeDownload lets it go.
	download = async (b: Extract<Block, { type: 'download' }>): Promise<FileReply | undefined> => {
		const key = downloadKey(b), a = b.action ? this.page.actions.get(b.action) : undefined;
		const s = b.source ? this.page.sources.get(b.source) : undefined;
		if (this.state.downloads[key]?.busy || this.state.running || !this.access[a ? 'actions' : 'sources'].has(b.action ?? b.source!)) return undefined;
		if (a) {
			const st = this.actionState(b.action!);
			if (st.missing || st.busy) return undefined;
			this.set({ running: b.action });
		}
		this.#download(key, { busy: true });
		const c = concreteCall(a ? a.call : s!, this.values(), this.#host);
		let out: FileReply | undefined;
		try {
			const got = readFile(await this.ubus.call<Json>(c.object, c.method, c.params), b.name ?? `${this.page.id}.bin`);
			this.#download(key, got.ok ? { file: got.file, said: got.file.notes.map(text => ({ text })) } : { said: got.lines.map(text => ({ text, error: true })) });
			if (got.ok) out = got.file;
		} catch (e) {
			if (a) this.set({ running: undefined });
			this.#download(key, undefined);
			if (isSessionGone(e)) this.expired();
			else this.#download(key, { said: [{ text: `${b.label}: ${pluginCallError(e)}`, error: true }] });
			return undefined;
		}
		if (a) {
			this.set({ running: undefined });
			await this.load(a.refresh);
		}
		return out;
	};

	// the file let go; said: what's said of it instead
	closeDownload = (b: Extract<Block, { type: 'download' }>, said?: Said): void => this.#download(downloadKey(b), said ? { said: [said] } : undefined);
}

// the blocks that draw a source's rows
export type RowsBlock = Extract<Block, { type: 'values' | 'table' | 'chart' | 'flow' | 'bars' | 'tile' | 'qr' }>;
const ROWS_BLOCKS: ReadonlySet<Block['type']> = new Set<RowsBlock['type']>(['values', 'table', 'chart', 'flow', 'bars', 'tile', 'qr']);
export const drawsRows = (b: Block): b is RowsBlock => ROWS_BLOCKS.has(b.type);

// what a block that draws a source's rows shows of it (PluginPageData's
// blockSource): the source's state, its error only on the first block
// drawing it; note: said muted in place of the rows
export type BlockSource = SourceState & { note?: string };

// a row's value asked: its source with the row
interface RowAsk {
	source: string;
	row: CallRow;
}
const asksOf = (values: RowValue[], row: CallRow): RowAsk[] => values.map(v => ({ source: v.source, row }));

// --- what a row shows besides its own (a table's row, a list's saved row)

export const ROW_ASKING = '…';
export interface RowValueView {
	label: string;
	main?: string;     // the value, or – (none, failed, not to be asked), … while asked
	sub?: string;
	failed?: string;   // why it failed
}

// A row's values, those the session may ask: each the first row of its
// source's answer, as a cell says it.
export function rowValuesView(d: PluginPageData, values: RowValue[] | undefined, row: CallRow): RowValueView[] {
	return (values ?? []).filter(v => d.access.sources.has(v.source)).map(v => {
		const { call, st } = d.rowValue(v, row);
		if (!call) return { label: v.label, main: '–' };
		if (!st) return { label: v.label, main: ROW_ASKING };
		if (st.error) return { label: v.label, main: '–', failed: st.error };
		const r = st.rows?.[0];
		const c = r ? cellText(v, r) : { main: v.empty };
		return { label: v.label, main: c.main ?? '–', ...(c.sub ? { sub: c.sub } : {}) };
	});
}

export interface RowButtonView {
	id: string;
	label: string;
	disabled: boolean;
	unavailable?: string;
	question?: ReturnType<typeof actionQuestion>;
}

// A row's buttons the session may press, with whether each can be now (a
// value it takes that can't be sent: not offered), and why those that
// can't for this row's own value, each reason once for the row (two buttons
// taking the same pid say it once; a button missing what it needs is the
// table's to say, rowNotes). columns: a table's, by which a confirm naming a field
// draws it (confirmValue).
export function rowButtonsView(d: PluginPageData, ids: string[] | undefined, row: CallRow, columns?: readonly Item[]): { buttons: RowButtonView[]; unavailable: string[]; said?: { text: string; ok: boolean }; busy: boolean } {
	const { running, rowRunning, rowResult } = d.state;
	const keys = new Set<string>();
	const buttons = (ids ?? []).flatMap((id): RowButtonView[] => {
		const a = d.page.actions.get(id)!;
		const call = d.access.actions.has(id) ? rowCall(a.call, row) : undefined;
		if (!call) return [];
		const key = rowCallKey(call);
		keys.add(key);
		const st = d.actionState(id);
		const q = actionQuestion(a, a.confirmField ? confirmValue(a.confirmField, row.values, columns) : undefined);
		// (a value its types mark int that isn't one: offered off, with why)
		const unsent = notSent(a.call, call);
		return [{
			id, label: running === id && rowRunning === key ? `${a.label}…` : a.label, disabled: !!running || st.missing || st.busy || !!unsent,
			...(unsent ? { unavailable: unsent } : {}), ...(q && !unsent ? { question: q } : {}),
		}];
	});
	const said = rowResult && keys.has(rowResult.key) ? { text: rowResult.message, ok: rowResult.ok } : undefined;
	const unavailable = [...new Set(buttons.flatMap(x => (x.unavailable ? [x.unavailable] : [])))];
	return { buttons, unavailable, ...(said ? { said } : {}), busy: !!rowRunning && keys.has(rowRunning) };
}

// What's said once under a table of its row buttons missing what they
// need: each button's unavailable, each once, as a page's buttons say it
// (a form's lists': listRowNotes, under the form).
export function rowNotes(d: PluginPageData, ids: string[] | undefined): string[] {
	const notes = (ids ?? []).flatMap(id => {
		const a = d.page.actions.get(id);
		return a?.unavailable && d.access.actions.has(id) && d.actionState(id).missing ? [a.unavailable] : [];
	});
	return [...new Set(notes)];
}

// What's said once under the form of its lists' row buttons missing what
// they need (rowNotes, each once for the form).
export function listRowNotes(d: PluginPageData): string[] {
	return [...new Set((d.page.form?.sections ?? []).flatMap((_, i) => rowNotes(d, listRowsOf(d, i)?.rowActions)))];
}

// a list's section with values or buttons per row (undefined: none)
export function listRowsOf(d: PluginPageData, section: number): (FormJsonList & { fields: unknown }) | undefined {
	const s = d.page.form?.sections[section];
	return s && 'type' in s && (s.rowValues?.length || s.rowActions?.length) ? s : undefined;
}

// A list's saved rows as the form has them loaded (section: its place), for
// formRows; with a key that changes when they do.
export function savedRows(d: PluginPageData, form: FormState<any>, section: number): { rows: CallRow[]; key: string } {
	if (!listRowsOf(d, section) || !form.state.loaded) return { rows: [], key: '' };
	const rows = (form.state.sections[section]?.rows ?? []).flatMap((r): CallRow[] => {
		const values = r.name !== undefined ? form.loadedValues(section, r.name) : undefined;
		return values ? [{ values: values as FormValues, name: r.name }] : [];
	});
	return { rows, key: JSON.stringify(rows) };
}

// A page's button's fill: its values as edits in the form's named sections
// (an option two have goes to the first, a read-only one takes nothing).
function fillForm(form: FormState<any> | undefined, reply: unknown): { said: Said[]; took: boolean } {
	if (!form?.state.loaded) return { said: [{ text: t('sewr.core.views.plugin-page.the_form_isn_t_loaded', 'The form isn\'t loaded: nothing was taken.'), error: true }], took: false };
	const sections = form.def.sections.flatMap((s, i) => ('section' in s ? [{ i, fields: s.fields.filter(f => !f.fixed) }] : []));
	const got = readFill(reply, sections.flatMap(s => s.fields));
	if (!got.ok) return { said: nothingTaken(got.lines), took: false };
	const set: string[] = [];
	for (const [option, value] of Object.entries(got.fill.values)) {
		const s = sections.find(x => x.fields.some(f => f.option === option))!;
		form.change(s.i, option, value);
		set.push(s.fields.find(f => f.option === option)!.label);
	}
	return { said: [...set.length ? [{ text: protect('state', t('sewr.core.views.plugin-page.set', 'Set: {set}.', { set: set.join(', ') })) }] : [], ...got.fill.notes.map(text => ({ text })), { text: protect('state', t('sewr.core.common.nothing_staged_until_save', 'Nothing is staged until you save.')) }], took: true };
}

// visible while both say so (on screen, and the router answering)
export function whileReachable(v: Visibility, r: ReachableSource): Visibility {
	return {
		visible: () => v.visible() && r.getState().reachable,
		subscribe: fn => {
			const a = v.subscribe(fn), b = r.subscribe(fn);
			return () => {
				a();
				b();
			};
		},
	};
}

// An actions block as it is now: its buttons the session may press, with
// what each can do, the stale run (how long ago), the notes for buttons
// missing what they need, and whether one is busy.
export function actionsView(d: PluginPageData, b: Extract<Block, { type: 'actions' }>) {
	const v = buttonsView(d, b.actions.filter(id => d.access.actions.has(id)));
	// those that ask or use a reply have a panel, which says why they're off
	const panelled = v.actions.filter(a => a.action.reply || a.action.fields);
	const plain = v.actions.filter(a => !panelled.includes(a));
	const notes = [...new Set(plain.flatMap(missingNotes))];
	// (a panelled button's reason the notes already give: `said`, so the clients leave its own line out)
	const buttons = panelled.map(a => {
		const disabled = buttonOff(a.action, a);
		return { key: a.id, action: panelAction(a.id, a.action), ...(disabled ? { disabled } : {}), ...(disabled && notes.includes(disabled) ? { said: true } : {}) };
	});
	return { ...v, plain, notes, buttons };
}

// what's said of a button missing what it needs: the upload (checked), and its unavailable
const missingNotes = (a: { action: Action; missing: boolean; upload?: true; unmet?: boolean }): string[] => [
	...(a.upload ? [UPLOAD_FIRST()] : []), ...((a.upload ? a.unmet : a.missing) && a.action.unavailable ? [a.action.unavailable] : []),
];

function buttonsView(d: PluginPageData, ids: string[]) {
	const states = new Map(ids.map(id => [id, d.actionState(id)]));
	const actions = ids.map(id => ({ id, action: d.page.actions.get(id)!, ...states.get(id)! }));
	return {
		actions,
		busy: actions.some(a => a.busy),
		stale: actions.map(a => a.staleFor).find(x => x !== undefined),
		notes: [...new Set(actions.flatMap(missingNotes))],
	};
}

// what's said under a block's own button, as an actions block says it
export const buttonNotes = (v: { busy: boolean; stale?: number; notes: string[] }): Said[] => [
	...(v.busy ? [{ text: ACTION_BUSY() }] : []), ...(v.stale !== undefined ? [{ text: staleText(v.stale), error: false }] : []), ...v.notes.map(text => ({ text })),
];

// A log block as it is now: while nothing's known, loading; what failed;
// no job, what's said of that, unless failing is why; a job, its title,
// its outcome, its output as drawn, and that its start went.
export function jobLogView(d: PluginPageData, b: Extract<Block, { type: 'log' }>) {
	const s = d.state.logs[b.source], job = s?.job;
	return {
		loading: !s, error: s?.error, job, none: !s || job || s.error ? undefined : b.empty ?? logNone(),
		outcome: job && logOutcome(job), text: logText(s?.text ?? ''), blank: job?.running ? '…' : NO_OUTPUT(), cut: s?.cut ? LOG_CUT() : undefined,
	};
}

// A download block as it is now: its button, what it can do, what's said
// of it, its file until it's saved.
export function downloadView(d: PluginPageData, b: Extract<Block, { type: 'download' }>) {
	const s = d.state.downloads[downloadKey(b)];
	const v = buttonsView(d, b.action ? [b.action] : []);
	const a = v.actions[0];
	return {
		label: s?.busy ? `${b.label}…` : b.label, busy: !!s?.busy, disabled: !!s?.busy || !!d.state.running || !!a?.missing || !!a?.busy,
		question: a && actionQuestion(a.action), secret: b.secret ? SHOW_SECRET_NOTE() : undefined, file: s?.file, said: [...buttonNotes(v), ...s?.said ?? []],
	};
}

// A file block as it is now: its text as edited, whether it's offered,
// what it says, its Save.
export function fileView(d: PluginPageData, b: Extract<Block, { type: 'file' }>) {
	const f = d.state.files[b.read];
	const v = buttonsView(d, [b.write]);
	const a = v.actions[0];
	const writable = d.access.actions.has(b.write), edited = f?.edit !== undefined;
	return {
		loading: f?.text === undefined && !f?.error, error: f?.error, shown: f?.text !== undefined, text: f?.edit ?? f?.text ?? '', edited, writable,
		saying: writable ? FILE_SAVES_NOW() : FILE_NOT_YOURS(), saveLabel: d.state.running === b.write ? `${a.action.label}…` : a.action.label,
		saveDisabled: !edited || !!f?.error || !!d.state.running || a.missing || a.busy, again: f?.error ? FILE_AGAIN() : undefined, question: actionQuestion(a.action), drop: edited ? FILE_DROP() : undefined, dropDisabled: !!d.state.running,
		said: [...writable ? buttonNotes(v) : [], ...f?.said ?? []],
	};
}

// the most of a row's value a confirm names, in characters as the user sees them
// (a letter with its accents, an emoji sequence: one; past it: cut, with …)
export const CONFIRM_VALUE_MAX = 48;
const GRAPHEMES = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

// What a row button's confirm names the row by (its confirmField): the
// field as the table's first column of it draws it (its format, map, a
// name looked up), else as text; cut at CONFIRM_VALUE_MAX graphemes. None
// (the plain question) for a value that's empty, missing or not one plain line.
export function confirmValue(field: string, values: CallRow['values'], columns: readonly Item[] = []): string | undefined {
	const v = values[field];
	if (typeof v !== 'string' || !v.trim() || !shownLine(v)) return undefined;
	const { sub: _, empty: __, ...item } = columns.find(c => c.field === field) ?? { label: '', field, format: 'text' as const };
	const main = cellText(item, values as Row).main;
	if (!main?.trim() || !shownLine(main)) return undefined;
	const chars = [...GRAPHEMES.segment(main)].map(g => g.segment);
	return chars.length > CONFIRM_VALUE_MAX ? `${chars.slice(0, CONFIRM_VALUE_MAX - 1).join('').trimEnd()}…` : main;
}

// --- what the blocks show of the rows

// a value with its second line (main: the value; sub: the line under it,
// or the value itself when there's nothing else). What a source says is
// the router's or a tool's: a value that isn't plain text is never drawn.
// A value looked up (lookedUp has put it in the row) is the main line,
// the value its second (or the item's own second line, if it has one).
export function cellText(item: TableColumn, row: Row): { main?: string; sub?: string } {
	const say = (i: Omit<Item, 'label' | 'sub'>) => {
		const v = row[i.field];
		if (!v) return undefined;
		// as it came: what a format adds (a locale's marks in a time) is ours
		// (an ago against when the row's reply came: the same on every redraw;
		// a message whatever came, what isn't plain each a �)
		return shownLine(v) || i.format === 'message' ? itemText(i, v, replyAt(row)) : NOT_PLAIN();
	};
	const main = say(item);
	const sub = item.sub && say(item.sub);
	const found = item.lookup && row[lookedField(item)];
	if (found && main) return { main: found, sub: sub ?? main };
	if (main) return { main, sub };
	// (a grouped column the rows disagree on: nothing, not its second line or empty text)
	return item.grouped ? {} : { main: sub ?? item.empty };
}

// the row a values or qr block shows (undefined: none)
export function valuesRow(b: Pick<Extract<Block, { type: 'values' }>, 'row' | 'where'>, rows: Row[]): Row | undefined {
	const kept = rows.filter(r => matchesWhere(r, b.where));
	return b.row === 'first' ? kept[0] : kept.at(-1);
}

// A qr block's code, or what's said instead.
export function qrOf(b: Extract<Block, { type: 'qr' }>, rows: Row[]): { matrix: boolean[][] } | { say: string } {
	const v = valuesRow(b, rows)?.[b.field];
	if (!v) return { say: b.empty ?? NOTHING_TO_SHOW() };
	if (!shownChars(v)) return { say: NOT_PLAIN() };
	// (a row's value is cut there: never a code of part of it)
	if (v.length >= CELL_MAX) return { say: protect('state', t('sewr.core.views.plugin-page.too_long_for_a_qr', 'Too long for a QR code (at least {cell_max} characters).', { cell_max: CELL_MAX })) };
	return qrMatrix(v);
}

export const showMoreText = (shown: number, all: number) => t('sewr.core.views.plugin-page.show_more_of_shown', 'Show more ({shown} of {all} shown)', { shown, all });

// A table's columns whose values run long in the rows shown (a message,
// a command line, a URL: a line or its second past LONG_CELL characters):
// the web wraps them anywhere, and they take the squeeze; the others
// (times, levels, users, numbers) are kept whole.
export const LONG_CELL = 24;
export const longColumns = (columns: readonly TableColumn[], rows: readonly Row[]): boolean[] =>
	columns.map(c => rows.some(r => {
		const { main, sub } = cellText(c, r);
		return (main?.length ?? 0) > LONG_CELL || (sub?.length ?? 0) > LONG_CELL;
	}));

// --- a list's column slot a table of sewr's own carries (step 8 item 8)

// The page's table that carries a built-in list's column slot (at most one:
// checkBuiltIns), with the slots its packages' columns load by (a list's
// columns, as views/list-extras.ts has them for a code page); none while
// the table isn't shown (the session may not read its source), so nothing
// loads for it. A package's page never has one (the checker
// refuses it).
export function slottedTable(d: { page: PluginPage; access: PageAccess }): { table: TableBlock; slots: ListSlots } | undefined {
	const table = allBlocks(d.page.blocks).find((b): b is TableBlock => b.type === 'table' && !!b.slot);
	return table && blockShown(d.page, table, d.access) ? { table, slots: { column: table.slot!.name } } : undefined;
}
export const NO_SLOTS: ListSlots = {};

// A row of the table by the list's keys, as a package's column matches it
// (ListExtras.cells): each key the field the slot names, as the source
// handed it (a name looked up, a rate, are fields of their own)
export const slotRowKeys = (b: TableBlock, r: Row): RowKeys => Object.fromEntries(Object.entries(b.slot?.keys ?? {}).map(([k, f]) => [k, r[f] ?? '']));

// whether the table's rows show its packages' columns now: not grouped (a
// group's row is many of the list's rows, as it has no values or buttons per row)
export const slotColumnsOn = (b: TableBlock, c: TableChoice): boolean => !!b.slot && !groupedNow(b, c);

// --- a table's filter and sort (the definition's filter, sort and least)

type TableBlock = Extract<Block, { type: 'table' }>;

// a column as shown: grouped, one that isn't summed (cellText says nothing
// where the group's rows disagree)
export type TableColumn = Item & { grouped?: boolean };

export interface TableChoice {
	text: string;                                       // the filter as typed
	sort?: { column: number; descending: boolean };     // by a column (its place), else the source's order
	least?: string;                                     // the least value shown (the definition's least)
	grouped?: boolean;                                  // totals per group shown (the definition's groupBy)
}

export const TABLE_FILTER = () => t('sewr.core.common.filter', 'Filter');
export const NOTHING_MATCHES = () => t('sewr.core.views.plugin-page.nothing_matches', 'Nothing matches.');
export const AS_LISTED = () => t('sewr.core.views.plugin-page.as_listed', 'As listed');
// a grouped row's count of rows, as a field (never a source's: not a field name)
export const GROUP_COUNT = '#count';

// formats whose values sort as numbers (others by the text shown; a
// priority by its severity)
const NUMERIC: ReadonlySet<Format> = new Set(['number', 'bps', 'bytes-rate', 'ms', 'bytes', 'time', 'time-ms', 'ago', 'seconds', 'percent', 'signal', 'priority']);
const numericColumn = (c: Item) => NUMERIC.has(c.format);

// a table's choice at first: the definition's sort and least, no filter
export function tableStart(b: TableBlock): TableChoice {
	const column = b.sort?.field === undefined ? -1 : b.columns.findIndex(c => c.field === b.sort!.field);
	return {
		text: '', ...(column >= 0 ? { sort: { column, descending: !!b.sort!.descending } } : {}), ...(b.least ? { least: b.least.default } : {}),
		...(b.groupBy ? { grouped: b.groupBy.grouped } : {}),
	};
}

// whether a table shows totals per group now
const groupedNow = (b: TableBlock, c: TableChoice) => !!(b.groupBy && c.grouped);

// A table's columns as shown: its own, and while grouped the count (if
// the definition has one) after them
export function tableColumns(b: TableBlock, c: TableChoice): TableColumn[] {
	if (!groupedNow(b, c)) return b.columns;
	const summed = new Set(b.groupBy!.sum), count = b.groupBy!.count;
	const columns = b.columns.map((x): TableColumn => (summed.has(x.field) ? x : { ...x, grouped: true }));
	return count === undefined ? columns : [...columns, { label: count, field: GROUP_COUNT, format: 'number' }];
}

// A choice changed: a sort by the count dropped once not grouped
export function choiceWith(b: TableBlock, c: TableChoice, part: Partial<TableChoice>): TableChoice {
	const next = { ...c, ...part };
	if (next.sort && next.sort.column >= tableColumns(b, next).length) delete next.sort;
	return next;
}

// Rows summed by the group's field, a row each value, in the order each
// first came: a field of the group's sum their sum (of the values that are
// numbers; none if none is), any other column's (its second line's too)
// the value all of them have, else none; GROUP_COUNT the rows in it
export function groupRows(rows: Row[], b: TableBlock): Row[] {
	const g = b.groupBy;
	if (!g) return rows;
	const summed = new Set(g.sum);
	// (only the columns' fields: what's shown, never a source's other keys)
	// (a value looked up too: the same for the group's rows when its value is)
	const fields = [...new Set(b.columns.flatMap(c => [c.field, ...(c.sub ? [c.sub.field] : []), ...(c.lookup ? [lookedField(c)] : [])]))];
	const groups = new Map<string, Row[]>();
	for (const r of rows) {
		const k = r[g.field] ?? '';
		const list = groups.get(k);
		if (list) list.push(r);
		else groups.set(k, [r]);
	}
	return [...groups.values()].map(list => {
		// (when its reply came: its rows', one reply's)
		const out: Row = sameReply(Object.create(null), list[0]);
		for (const f of fields) {
			if (summed.has(f)) {
				const ns = list.map(r => num(r[f] ?? '')).filter(Number.isFinite);
				// (15 digits: no 0.30000000000000004 from a sum of rates, no fraction on a large sum)
				if (ns.length) out[f] = String(Number(ns.reduce((x, y) => x + y, 0).toPrecision(15)));
			} else {
				const v = list[0][f];
				if (v !== undefined && list.every(r => r[f] === v)) out[f] = v;
			}
		}
		out[GROUP_COUNT] = String(list.length);
		return out;
	});
}

// A column's sort, first chosen: numbers largest first (as the Processes
// code page's CPU and memory), text from A
export const firstSort = (b: TableBlock, column: number, c: TableChoice) => ({ column, descending: numericColumn(tableColumns(b, c)[column]) });

// A click on a column's heading: sorted by it, then the other way, then
// as the source has them
export function nextSort(b: TableBlock, c: TableChoice, column: number): TableChoice['sort'] {
	const s = c.sort;
	if (s?.column !== column) return firstSort(b, column, c);
	return s.descending === firstSort(b, column, c).descending ? { column, descending: !s.descending } : undefined;
}

// The terminal's key: as listed, then by each column in turn (each its
// first way), then as listed again
export function cycleSort(b: TableBlock, c: TableChoice): TableChoice['sort'] {
	const next = (c.sort?.column ?? -1) + 1;
	return next < tableColumns(b, c).length ? firstSort(b, next, c) : undefined;
}

// a column's sort in words: "Bytes, largest first", "Name, A to Z"
const sortWords = (c: Item, descending: boolean) =>
	`${c.label}, ${c.format === 'priority' ? (descending ? t('sewr.core.views.plugin-page.most_severe_first', 'most severe first') : t('sewr.core.views.plugin-page.least_severe_first', 'least severe first')) : numericColumn(c) ? (descending ? t('sewr.core.views.plugin-page.largest_first', 'largest first') : t('sewr.core.views.plugin-page.smallest_first', 'smallest first')) : (descending ? t('sewr.core.views.plugin-page.z_to_a', 'Z to A') : t('sewr.core.views.plugin-page.a_to_z', 'A to Z'))}`;

// The sorts to choose from as a select (where a table's headings don't
// show): as listed, then each column both ways; a sort's value in it
export const sortValue = (s: TableChoice['sort']) => (s ? `${s.column}${s.descending ? '-' : '+'}` : '');
export function sortChoices(b: TableBlock, c: TableChoice): [string, string][] {
	return [['', AS_LISTED()], ...tableColumns(b, c).flatMap((c, column) => [false, true].map((descending): [string, string] => [sortValue({ column, descending }), sortWords(c, descending)]))];
}
export function sortOf(b: TableBlock, v: string, c: TableChoice): TableChoice['sort'] {
	const m = /^(\d+)([+-])$/.exec(v);
	return m && Number(m[1]) < tableColumns(b, c).length ? { column: Number(m[1]), descending: m[2] === '-' } : undefined;
}

// a row's text in a column, as the filter matches it (its value and second
// line; a value looked up: the value too, an item's own second line having
// taken its place). With the filter's fields, only what the column draws
// of those: its value's field not among them, the column as drawn without
// it (its second line alone, or nothing), and so for its second line's.
const columnText = (c: Item, r: Row, fields?: readonly string[]) => {
	const value = !fields || fields.includes(c.field);
	const second = !!c.sub && (!fields || fields.includes(c.sub.field));
	if (!value && !second) return '';
	const blank = value ? c.sub?.field : c.field;
	const drawn = value && (second || !c.sub) || !r[blank!] ? r : sameReply(Object.assign(Object.create(null) as Row, r, { [blank!]: '' }), r);
	const { main, sub } = cellText(c, drawn);
	return `${main ?? ''}\n${sub ?? ''}${value && c.lookup ? `\n${r[c.field] ?? ''}` : ''}`.toLowerCase();
};

// Rows as a table shows them (before its limit): tableRows' (where,
// latestBy, newestFirst), at least the least value chosen (one not among
// the least's values counts as its least), with the filter's text in a
// column's value or second line (as shown, any case; with its fields, only
// what's drawn of those), sorted by the
// column chosen (numbers by value, those shown the same as ties; text as
// shown; empty last either way; ties as they came). Grouped, the groups of those (groupRows), sorted.
export function tableShown(rows: Row[], b: TableBlock, c: TableChoice): Row[] {
	return shownOf(tableRows(rows, b), b, c);
}
// (tableShown's, for rows tableRows has been through)
function shownOf(base: Row[], b: TableBlock, c: TableChoice): Row[] {
	return groupedSorted(matching(base, b, c), b, c);
}
// the rows the least and the filter keep
function matching(base: Row[], b: TableBlock, c: TableChoice): Row[] {
	let out = base;
	if (b.least?.priority && c.least !== undefined) {
		// (a priority's severity against syslog's order: a severity between
		// two of the values counts as the lesser, one below the first or a
		// value that isn't a priority as the first)
		const first = severityRank(b.least.values[0][0] as Severity), field = b.least.field;
		const min = Math.max(first, severityRank(c.least as Severity));
		if (min > first) out = out.filter(r => {
			const s = prioritySeverity(r[field]);
			return s !== undefined && severityRank(s) >= min;
		});
	} else if (b.least && c.least !== undefined) {
		const rank = new Map(b.least.values.map(([v], i) => [v, i]));
		const min = rank.get(c.least) ?? 0, field = b.least.field;
		if (min > 0) out = out.filter(r => (rank.get(r[field] ?? '') ?? 0) >= min);
	}
	const needle = b.filter ? c.text.trim().toLowerCase() : '';
	if (needle) out = out.filter(r => b.columns.some(col => columnText(col, r, b.filter!.fields).includes(needle)));
	return out;
}
// those grouped (if chosen) and sorted
function groupedSorted(rows: Row[], b: TableBlock, c: TableChoice): Row[] {
	let out = groupedNow(b, c) ? groupRows(rows, b) : rows;
	const s = b.sort && c.sort;
	const col = s ? tableColumns(b, c)[s.column] : undefined;
	if (s && col) {
		const sign = s.descending ? -1 : 1;
		// (no value: last, not as the column's empty text or second line says)
		const numeric = numericColumn(col);
		const key = (r: Row) => {
			if (!r[col.field]) return undefined;
			if (!numeric) return cellText(col, r).main || undefined;
			// (an ago by the time it's shown as: the newest largest, as a time)
			if (col.format === 'ago') return agoTime(r[col.field], replyAt(r) ?? 0);
			// (a priority by its severity, the most severe largest; its facility not)
			if (col.format === 'priority') {
				const s = prioritySeverity(r[col.field]);
				return s && severityRank(s);
			}
			const n = Number(r[col.field].trim());
			// (a signal of 0 is shown as no reading)
			return Number.isFinite(n) && !(col.format === 'signal' && n === 0) ? n : undefined;
		};
		// (numbers shown the same are ties, as they read: a rate's 0.2% and
		// 0.3%, both "0%", keep the source's order rather than swap a poll on.
		// Not a number, or a priority, whole as it is; a time by the second it
		// shows; none where a map names the value, or it shows as no text,
		// for those aren't one order)
		const tie = (r: Row): string | undefined => {
			const v = r[col.field];
			if (!numeric || !v || col.format === 'number' || col.format === 'priority' || (col.map && Object.hasOwn(col.map, v))) return undefined;
			const k = key(r);
			if (typeof k === 'number' && (col.format === 'time' || col.format === 'time-ms' || col.format === 'ago')) {
				return String(col.format === 'time' ? (k > 0 ? Math.floor(k) : v) : Math.floor(k / 1000));
			}
			const text = cellText(col, r).main;
			return text === NOT_PLAIN() ? undefined : text;
		};
		// (sorted by the key alone, then each run of neighbours shown the same
		// put back in the source's order: ties decided in the comparison
		// itself wouldn't be one order where a value between two shown the
		// same isn't a tie with either, a mapped one say)
		const keyed = out.map((r, n) => ({ r, n, k: key(r), shown: tie(r) }));
		keyed.sort((x, y) => {
			if (x.k === undefined || y.k === undefined) return x.k === y.k ? 0 : x.k === undefined ? 1 : -1;
			const d = typeof x.k === 'number' ? x.k - (y.k as number) : collator.compare(x.k as string, y.k as string);
			return sign * d;
		});
		for (let i = 0; i < keyed.length;) {
			let j = i + 1;
			if (keyed[i].k !== undefined && keyed[i].shown !== undefined) while (j < keyed.length && keyed[j].k !== undefined && keyed[j].shown === keyed[i].shown) j++;
			if (j - i > 1) keyed.splice(i, j - i, ...keyed.slice(i, j).sort((x, y) => x.n - y.n));
			i = j;
		}
		out = keyed.map(x => x.r);
	}
	return out;
}
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export interface TableView {
	rows: Row[];        // as filtered and sorted, before the limit (grouped: the groups)
	columns: TableColumn[]; // as shown (grouped: with the count)
	all: number;        // before the filter and the least (rows, never groups)
	summary?: string;   // "3 of 120 rows" while the filter or the least leaves some out
	none?: string;      // the rows there are, none shown: what's said
	choice: TableChoice;
	// each column's sort: the way it's sorted by now, if it is
	sorted: (column: number) => 'ascending' | 'descending' | undefined;
	least?: { label: string; choices: [string, string][] };
	group?: { label: string; on: boolean }; // the choice of totals per group
}

export function tableView(rows: Row[], b: TableBlock, c: TableChoice): TableView {
	const base = tableRows(rows, b);
	const all = base.length;
	// (what's said counts rows, grouped or not)
	const kept = matching(base, b, c), shown = groupedSorted(kept, b, c);
	const s = b.sort ? c.sort : undefined;
	return {
		rows: shown, columns: tableColumns(b, c), all, choice: c,
		...(kept.length < all ? { summary: t('sewr.core.views.plugin-page.of_rows', '{shown} of {all} rows', { shown: kept.length, all }) } : {}),
		...(all && !kept.length ? { none: NOTHING_MATCHES() } : {}),
		sorted: n => (s?.column === n ? (s.descending ? 'descending' : 'ascending') : undefined),
		...(b.least ? { least: { label: b.least.label, choices: b.least.values } } : {}),
		...(b.groupBy ? { group: { label: b.groupBy.label, on: groupedNow(b, c) } } : {}),
	};
}
export const TABLE_MORE = 200;

// A table's rows' keys for a list: a row's own, with its place among those
// the same, so a row keeps its element (what's open in it) as the rows are
// filtered and sorted. Grouped (by: the field grouped by), a group's value
// (one each), so the sums changing don't make every row new.
// An ago field's (ago: those the table draws as one, itemAgo) is by its time shown, not its age: that grows with every poll.
export function rowKeys(rows: Row[], by?: string, bound?: (r: Row) => string | undefined, ago?: ReadonlySet<string>, rateBy?: readonly string[]): string[] {
	if (by) return rows.map(r => `group:${r[by] ?? ''}`);
	const seen = new Map<string, number>();
	return rows.map(r => {
		// (a value looked up isn't the row's own: a name found keeps its element)
		// with per-row calls, the row is what they're bound to: its values changing (a counter) keep its element
		// (a table with rates: the fields its rows are matched by across polls, as its rates are)
		const b = bound?.(r), k = b !== undefined ? `call:${b}` : rateBy ? `rate:${keyOf(r, rateBy)}` : JSON.stringify(Object.entries(r).filter(([f]) => !f.startsWith('#')).map(([f, v]) => (ago?.has(f) ? [f, agoKey(v, replyAt(r))] : [f, v]))), n = seen.get(k) ?? 0;
		seen.set(k, n + 1);
		return `${k}#${n}`;
	});
}

// What a table's per-row calls are bound to for a row: the key of its
// first button's or value's call (rowCallKey), none for a table without
// them (or a row they have no call for).
export function rowBound(d: PluginPageData, b: Extract<Block, { type: 'table' }>, row: Row): string | undefined {
	const cr: CallRow = { values: row };
	for (const id of b.rowActions ?? []) {
		const a = d.page.actions.get(id);
		const call = a && d.access.actions.has(id) ? rowCall(a.call, cr) : undefined;
		if (call) return rowCallKey(call);
	}
	for (const v of b.rowValues ?? []) {
		if (!d.access.sources.has(v.source)) continue;
		const { call } = d.rowValue(v, cr);
		if (call) return call;
	}
	return undefined;
}

// A chart block as core's Chart (both clients draw those): its lines,
// over the span the block says (a number, an input's choice) or since the
// oldest point, from 0, or a round number under the lowest value if it's
// negative, up to a round number past the highest (below 0 if all are).
// kept: a window of polls the block keeps (kept.ts), drawn instead of
// rows, its line broken at the window's gap (KEEP_SPAN when it says no
// span); empty: what's said when there's no line.
export function pluginChart(b: Extract<Block, { type: 'chart' }>, rows: Row[], inputs: InputValues, at?: number, kept?: KeptRows): Chart & { axisLabel: (t: number) => string; empty: string } {
	// (a kept window the client stamps is on the steady clock: its end is that clock's now; rows with their own x are the router's wall clock)
	const now = at ?? (kept && !kept.own ? monotonicNow() : Date.now() / 1000);
	const lines = chartSeries(b, kept?.rows ?? rows, kept?.gap);
	let first = now - 3600;
	for (const l of lines) for (const [tv] of l.points) if (tv < first) first = tv;
	const span = typeof b.span === 'number' ? b.span : b.span ? Number(inputs[b.span.input]) : kept ? KEEP_SPAN : now - first;
	let top = 0, low = 0, highest = -Infinity;
	for (const l of lines) for (const [tv, v] of l.points) if (tv >= now - span) {
		if (v > top) top = v;
		if (v < low) low = v;
		if (v > highest) highest = v;
	}
	const hi = Number.isFinite(highest) && highest < 0 ? -niceBelow(-highest) : niceMax(top * 1.05);
	return {
		series: lines.map((l, i) => ({ ...l, slot: i + 1 })), measure: b.measure, shape: b.shape, forms: b.forms,
		end: now, span, domain: [low < 0 ? -niceMax(-low * 1.05) : 0, hi], gap: kept?.gap ?? span,
		format: v => formatValue(chartNumber(v), b.format),
		axisLabel: span >= 2 * 86400 ? formatDay : formatClock,
		empty: kept ? NOTHING_KEPT_YET() : NOTHING_TO_CHART(),
	};
}

// a chart's value as a source's text (two decimals at most)
const chartNumber = (v: number) => String(v < 1e15 ? Math.round(v * 100) / 100 : v);

// A flow block's view (its index: the one chosen) laid out: a row a flow
// through its columns (a value that isn't plain text as NOT_PLAIN, none
// as –; a value looked up, PluginPageData.looked, as the name found, as
// the built-in Connections names a host: so the top kept and Other are
// by name, and two values of one name one node), by its value; the
// columns' names; values as text.
// With a rate (rows as PluginPageData.looked or rated gives them), a row without one
// is left out, and while no row has one, empty says why: no poll before
// yet, or none since it (each row new, reset or not a number).
export function pluginFlow(b: Extract<Block, { type: 'flow' }>, rows: Row[], view = 0): FlowLayout & { headers: string[]; format: (v: number) => string; empty: string } {
	const v = b.views[Math.min(view, b.views.length - 1)];
	const kept = rows.filter(r => matchesWhere(r, b.where));
	const flows = kept.map(r => ({
		path: v.columns.map(c => (shownLine(r[c.field] ?? '') ? (c.lookup && r[lookedField(c)]) || r[c.field] || c.empty || NONE : NOT_PLAIN())),
		value: num(r[b.value] ?? ''),
	})).filter(f => Number.isFinite(f.value));
	const empty = !b.rate || !kept.length || kept.some(r => r[b.value] !== undefined) ? NOTHING_TO_SHOW() : ratedSince(rows) ? RATES_NONE() : RATES_NEXT_POLL();
	return { ...flowLayout(flows, b.top), headers: v.columns.map(c => c.label), format: x => formatValue(String(Math.round(x)), b.format), empty };
}

// A bars block laid out: a bar per category (its labels' name for it, a
// value that isn't plain text as NOT_PLAIN, none as –; categories are by
// the raw value), each series' value a number of 0 or more, else none; a row
// with none of them left out. Summed formats add up (SUMMED); the others
// take a repeated category's last row and leave out what's past top.
export function pluginBars(b: Extract<Block, { type: 'bars' }>, rows: Row[]): BarsLayout {
	const value = (x: string | undefined) => {
		const n = num(x ?? '');
		return Number.isFinite(n) && n >= 0 ? n : undefined;
	};
	const kept = rows.filter(r => matchesWhere(r, b.where)).map(r => {
		const c = r[b.category] ?? '';
		return { key: c, label: b.labels?.[c] ?? (shownLine(c) ? c || NONE : NOT_PLAIN()), values: b.series.map(s => value(r[s.field])) };
	}).filter(r => r.values.some(v => v !== undefined));
	return barsLayout(kept, b.series.map(s => s.label), {
		shape: b.shape, order: b.order, top: b.top, percent: b.format === 'percent', summed: SUMMED.has(b.format),
		format: v => formatValue(String(v < 1e15 ? Math.round(v * 100) / 100 : v), b.format),
	});
}

// A state's severity for a value (a tile's or a table row's): a value in
// problem a problem, in warning a warning, and (ok given) any value not in
// ok a warning too; none for no value, or one in none of its lists
export function severityOf(state: RowStateDef, v: string | undefined): StateSeverity | undefined {
	// (a threshold: a number at least problem, else at least warning; anything else in none)
	if (state.atLeast) {
		const n = num(v ?? ''), { warning, problem } = state.atLeast;
		if (!Number.isFinite(n)) return undefined;
		return problem !== undefined && n >= problem ? 'problem' : warning !== undefined && n >= warning ? 'warning' : undefined;
	}
	// (on a priority field, by its severity's name, for every facility)
	if (state.priority) v = prioritySeverity(v);
	if (v === undefined) return undefined;
	if (state.problem?.includes(v)) return 'problem';
	return state.warning?.includes(v) || (state.ok && !state.ok.includes(v)) ? 'warning' : undefined;
}
export type StateSeverity = 'problem' | 'warning';

// A table's row's state, by its state's field (none: the table has no
// state, or the row is in none of its lists). A group's row has the field
// only where it's a column's (or a column's second line's) that all the
// group's rows agree on (groupRows); a summed field is refused by the checker.
export const rowSeverity = (b: Pick<TableBlock, 'state'>, row: Row): StateSeverity | undefined => (b.state ? severityOf(b.state, row[b.state.field]) : undefined);

// A tile block as a tile (both clients draw the Overview's and these
// alike): its row's value; its trend, a chart of one line, from its
// trend's rows; its state, from its row (none where the value is in none
// of its lists). rows: the tile's source's; trendRows: its trend's.
// kept: the window its trend keeps. With a rate, the value is its
// trend's rate at its last row (none there, as at first: –).
export function pluginTile(b: Extract<Block, { type: 'tile' }>, rows: Row[], trendRows: Row[], inputs: InputValues, at?: number, kept?: KeptRows): Tile {
	const now = at ?? (kept && !kept.own ? monotonicNow() : Date.now() / 1000);
	const row = valuesRow(b, rows);
	const tv = b.trend;
	const chart = tv && pluginChart({
		type: 'chart', source: tv.source, x: tv.x, ...(tv.where ? { where: tv.where } : {}),
		series: [{ field: tv.field, label: b.title, ...(tv.rate ? { rate: true as const, ...(tv.scale ? { scale: tv.scale } : {}) } : {}) }],
		format: b.value.format ?? 'text', ...(tv.span !== undefined ? { span: tv.span } : {}), measure: b.measure, forms: b.forms,
	}, trendRows, inputs, now, kept);
	// (a rate is now's only if the last row gave one: not after a reset or a gap)
	const latest = chart?.series[0]?.points.at(-1);
	const lastX = tv && Math.max(...(kept?.rows ?? trendRows).filter(r => matchesWhere(r, tv.where)).map(r => num(r[tv.x] ?? '')).filter(Number.isFinite));
	const v = tv?.rate ? (latest && latest[0] === lastX ? chartNumber(latest[1]) : undefined) : row?.[b.value.field];
	const s = b.state && row?.[b.state.field];
	const severity = b.state && severityOf(b.state, s);
	return {
		key: b.title, title: b.title, value: v === undefined || v === '' ? NONE : itemText(b.value, v, row && replyAt(row)),
		...(chart?.series.length ? { chart } : {}),
		...(severity ? { state: { severity, text: formatValue(s, 'text', b.state!.map) } } : {}),
	};
}

// which of the form's sections are read-only now (a client installed or
// removed since): the form is made again when that changes
export const readOnlyKey = (page: PluginPage, data: SourceData) =>
	page.form!.sections.map(s => (s.readOnlyUnless && !data[s.readOnlyUnless]?.rows?.length ? 1 : 0)).join('');

// the sources the form's choices come from, as loaded (a change: check its choices again)
export const choicesKey = (page: PluginPage, data: SourceData) =>
	page.form!.sections.flatMap(sec => sec.fields.flatMap(f => (f.choicesFrom ? [data[f.choicesFrom.source]?.key ?? ''] : []))).join('\n');
