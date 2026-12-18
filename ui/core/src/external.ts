// Outside tools' pending rollbacks (docs/external-tools.md, A; api/ubus/
// procedures.md, Outside rollbacks): a deploy or configuration tool on the
// router with a rollback of its own pending says so in a file, and sewr
// pending lists it (external) while sewr refuses its own applies. sewr
// never confirms or undoes it: the clients only show it ("Showing it"),
// the web in the pending-changes bar, the terminal on its notice line,
// and say Apply is blocked instead of offering it.
//
// What's shown is what the router said, as durations counted down from
// its reply: never a countdown or an outcome it didn't state, and a
// countdown never rises between replies of the same run in the same
// state. A clock time ("by 15:20 at the latest") is this client's clock
// plus the router's duration. Stale, unreadable and ignored files aren't
// shown unless one blocks. A router whose sewr predates outside rollbacks
// says nothing of them: nothing is shown, and it's asked nothing more.

import { type ApplyState, backoffDelay, type BackoffOptions, isSessionGone, type Json, Store, TOOL_NAME, Uci, type Ubus, UbusError } from './client.ts';
import type { UserActivity } from './activity.ts';
import { spokenSeconds } from './announce.ts';
import { ROUTER_BACKOFF } from './controllers.ts';
import { formatClock, formatWhen } from './format.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';
import { formatList } from './intl.ts';
import { CONFIG_NAME, plainName } from './format-value.ts';
import type { Notices, NoticeTone } from './notices.ts';

export type ExternalStateName = 'armed' | 'waiting' | 'restoring' | 'confirmed' | 'restored' | 'failed' | 'cleared';
const ACTIVE = ['armed', 'waiting', 'restoring'];
const ENDS = ['confirmed', 'restored', 'cleared'];
const STATES = [...ACTIVE, ...ENDS, 'failed'];
const ERRORS = ['invalid', 'not_trusted', 'too_big', 'stale'];
const LABEL_MAX = 48; // bytes of UTF-8

// an end other than failed is shown until it's this old (the router's
// ENDED_SHOW: ignored once past it)
export const ENDED_SHOW_S = 600;

// a rollback, durations in seconds as of the reply
export interface ExternalRollback {
	tool: string;
	label?: string; // plain text, at most 48 bytes; else left out (the name is shown)
	id: string;
	state: ExternalStateName;
	age: number;
	remaining?: number;    // to the deadline, once the tool knows it
	remainingMax?: number; // until it fires at the latest
	after?: number;        // it fires this long after the tool's apply finishes (no deadline yet)
	overdue?: true;
	ignored?: 'overdue' | 'ended';
	blocks: boolean;
	configs: string[];
	otherFiles?: number;
}

// a file the router couldn't show
export interface ExternalUnreadable {
	tool: string;
	error: 'invalid' | 'not_trusted' | 'too_big' | 'stale';
	blocks: boolean;
}

export type ExternalEntry = ExternalRollback | ExternalUnreadable;

// sewr pending's external part (its external_unnamed, files whose name
// isn't a tool's, is left out: they never block and are never named)
export interface External {
	entries: ExternalEntry[];
	more: number;       // not listed (an entry this client couldn't read counted too)
	untrusted: boolean; // the directory isn't only root's: everything in it ignored
}

const count = (v: unknown) => (Number.isInteger(v) && (v as number) >= 0 ? v as number : undefined);
// a label shown as it is: as the router's check takes it
const labelOk = (l: unknown): l is string => plainName(l, LABEL_MAX);

// one entry, checked again (the router checked it; this client shows only
// what it can show as text); undefined: not a tool's name
function entryOf(e: Json): ExternalEntry | undefined {
	if (!e || typeof e !== 'object' || typeof e.tool !== 'string' || !TOOL_NAME.test(e.tool)) return undefined;
	const blocks = e.blocks === true;
	if (!STATES.includes(e.state) || typeof e.id !== 'string' || count(e.age) === undefined)
		return { tool: e.tool, error: ERRORS.includes(e.error) ? e.error : 'invalid', blocks };
	const out: ExternalRollback = { tool: e.tool, ...(labelOk(e.label) ? { label: e.label } : {}), id: e.id, state: e.state, age: e.age, blocks, configs: [] };
	const n = (k: string) => count(e[k]);
	if (n('remaining') !== undefined) out.remaining = n('remaining');
	if (n('remaining_max') !== undefined) out.remainingMax = n('remaining_max');
	if (n('after') !== undefined) out.after = n('after');
	if (e.overdue === true) out.overdue = true;
	if (e.ignored === 'overdue' || e.ignored === 'ended') out.ignored = e.ignored;
	if (Array.isArray(e.configs)) out.configs = e.configs.filter((c: unknown) => typeof c === 'string' && CONFIG_NAME.test(c)).slice(0, 16);
	if (n('other_files') !== undefined) out.otherFiles = n('other_files');
	return out;
}

// sewr pending's reply (any variant): its external part, or undefined
// with none there (nothing pending, or a router whose sewr predates them)
export function parseExternal(r: Json): External | undefined {
	if (!r || typeof r !== 'object') return undefined;
	const list = Array.isArray(r.external) ? r.external : undefined;
	const untrusted = r.external_error === 'not_trusted';
	if (!list && !untrusted && r.external_more === undefined) return undefined;
	const entries = (list ?? []).map(entryOf);
	return {
		entries: entries.filter((e: ExternalEntry | undefined): e is ExternalEntry => !!e),
		more: (count(r.external_more) ?? 0) + entries.filter((e: unknown) => !e).length,
		untrusted,
	};
}

const isRollback = (e: ExternalEntry): e is ExternalRollback => 'state' in e;
const shownEnd = (e: ExternalRollback, elapsed: number) => ENDS.includes(e.state) && !e.ignored && e.age + elapsed <= ENDED_SHOW_S;

const RISE_S = 5; // seconds over the last reply's prediction that still count as jitter

// A new reply against the last (elapsed: seconds since that one came): a
// countdown of the same run in the same state never rises (a reply's
// rounding, its time on the way, up to RISE_S); a new run or state takes
// the new one, and so does more time than the last predicts by over RISE_S
// (the tool gave it more).
export function clampExternal(prev: External | undefined, elapsed: number, next: External | undefined): External | undefined {
	if (!prev || !next) return next;
	const key = (e: ExternalRollback) => `${e.tool}\n${e.id}\n${e.state}`;
	const before = new Map(prev.entries.filter(isRollback).map(e => [key(e), e]));
	const less = (now: number | undefined, then: number | undefined) => {
		if (now === undefined || then === undefined) return now;
		const predicted = Math.max(0, then - elapsed);
		return now > predicted + RISE_S ? now : Math.min(now, predicted);
	};
	return {
		...next,
		entries: next.entries.map(e => {
			const p = isRollback(e) ? before.get(key(e)) : undefined;
			if (!p || !isRollback(e)) return e;
			const out = { ...e };
			const r = less(e.remaining, p.remaining), m = less(e.remainingMax, p.remainingMax);
			if (r !== undefined) out.remaining = r;
			if (m !== undefined) out.remainingMax = m;
			return out;
		}),
	};
}

// --- what's said

const nameOf = (e: ExternalRollback) => e.label ?? e.tool;

// What it restores, as messages choose it: own, nothing named (its
// changes); else a list of its configs (four names at most: three, then
// how many more) and its other files, or of its files alone
function restores(e: ExternalRollback): { what: 'own' | 'named'; restores: string } {
	const c = e.configs, files = e.otherFiles ?? 0;
	if (!c.length && !files) return { what: 'own', restores: '' };
	if (!c.length) return { what: 'named', restores: t('sewr.core.external.files_outside_config', '{count, plural, one {# file outside /etc/config} other {# files outside /etc/config}}', { count: files }) };
	const names = c.length > 4 ? [...c.slice(0, 3), t('sewr.core.common.more_configs', '{count} more configs', { count: c.length - 3 })] : c;
	return { what: 'named', restores: formatList(files ? [...names, t('sewr.core.external.other_files', '{count, plural, one {# other file} other {# other files}}', { count: files })] : names) };
}

// a countdown: m:ss, h:mm:ss from an hour
export function countdownText(s: number): string {
	const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, '0');
	return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
}

// A countdown as said, in steps a screen reader can bear: as the bar's
// up to two minutes, then each minute up to ten, five minutes up to an
// hour, half hours past it (hours and minutes).
export function spokenLeft(s: number): string {
	if (s <= 120) return t('sewr.core.views.changes.spoken_countdown', 'about {seconds} seconds', { seconds: spokenSeconds(s) });
	if (s <= 3600) return t('sewr.core.external.spoken_minutes', 'about {minutes} minutes', { minutes: s <= 600 ? Math.ceil(s / 60) : Math.ceil(s / 300) * 5 });
	const half = Math.ceil(s / 1800);
	return t('sewr.core.external.spoken_hours', '{half, select, yes {{hours, plural, one {about # hour 30 minutes} other {about # hours 30 minutes}}} other {{hours, plural, one {about # hour} other {about # hours}}}}', { hours: Math.floor(half / 2), half: half % 2 ? 'yes' : 'no' });
}

// a wait: seconds, then minutes
const spanText = (s: number) => t('sewr.core.external.span', '{unit, select, s {{seconds} s} min {{minutes} min} other {{hours} h {minutes} min}}', s < 120 ? { unit: 's', seconds: s }
	: s < 7200 ? { unit: 'min', minutes: Math.round(s / 60) } : { unit: 'h', hours: Math.floor(s / 3600), minutes: Math.round((s % 3600) / 60) });

// One line of the bar (the web) or the notice line (the terminal). key:
// the tool and its run (a new run is another line); text: as the web
// shows it; lead: its countdown, where it has one, which the terminal
// puts first (rest: the text without it), so a narrow row never cuts it
// off; spoken: as said, the countdown in steps; ticks: drawn again each
// second.
export interface ExternalLine {
	key: string;
	tone: NoticeTone;
	text: string;
	spoken: string;
	lead?: string;
	rest?: string;
	ticks?: true;
}

// the line as the terminal draws it: its countdown first
export const terminalText = (l: ExternalLine) => (l.lead ? `${l.lead}  ${l.rest}` : l.text);

// One entry's line (none: not shown); elapsed: seconds since the reply;
// now: this client's clock (ms), for a clock time.
function lineOf(e: ExternalEntry, elapsed: number, now: number | undefined): ExternalLine | undefined {
	if (!isRollback(e)) {
		// (stale, too big, planted: not shown unless it blocks)
		if (!e.blocks) return undefined;
		const text = protect('warning', t('sewr.core.external.unreadable', 'An outside tool ({tool}) has a rollback pending that sewr can\'t read; it blocks sewr\'s applies until it has ended.', { tool: e.tool }));
		return { key: `${e.tool}:`, tone: 'warn', text, spoken: text };
	}
	if (e.ignored) return undefined;
	const key = `${e.tool}:${e.id}`;
	const said = { name: nameOf(e), ...restores(e) };
	const line = (tone: NoticeTone, text: string): ExternalLine => ({ key, tone, text, spoken: text });
	switch (e.state) {
		case 'confirmed':
		case 'restored':
		case 'cleared':
			if (!shownEnd(e, elapsed)) return undefined;
			return line('info', protect('state', t('sewr.core.external.ended', '{state, select, confirmed {{name} kept its changes.} cleared {{name}\'s rollback was dropped by hand.} other {{what, select, own {{name} rolled back its changes.} other {{name} rolled back its changes to {restores}.}}}}', { ...said, state: e.state })));
		case 'failed':
			return line('bad', protect('error', t('sewr.core.external.failed', '{name}\'s rollback failed: {what, select, own {its changes} other {{restores}}} may be half restored. Check with the tool.', said)));
	}
	if (e.overdue) return line('warn', protect('warning', t('sewr.core.external.overdue', '{name}\'s rollback is overdue: it was due over a minute ago, and the tool hasn\'t said how it ended. sewr can\'t confirm or undo it.', said)));
	if (e.state === 'restoring') return line('running', protect('state', t('sewr.core.external.restoring', '{name} is rolling back {what, select, own {its changes} other {{restores}}}.', said)));
	// armed, waiting: the deadline once known, else when it fires by at the latest
	if (e.remaining !== undefined) {
		const left = e.remaining - elapsed;
		if (left <= 0) return line('warn', protect('warning', t('sewr.core.external.due_now', '{name}\'s rollback of {what, select, own {its changes} other {{restores}}} is due now, unless it has confirmed. sewr can\'t confirm or undo it.', said)));
		const within = (time: string) => protect('warning', t('sewr.core.external.rolls_back_in', '{name} will roll back {what, select, own {its changes} other {{restores}}} in {time} unless it confirms. sewr can\'t confirm or undo it.', { ...said, time }));
		return {
			key, tone: 'warn', text: within(countdownText(left)), spoken: within(spokenLeft(left)),
			lead: countdownText(left), rest: protect('warning', t('sewr.core.external.rolls_back_unless', '{name} will roll back {what, select, own {its changes} other {{restores}}} unless it confirms. sewr can\'t confirm or undo it.', said)),
			ticks: true,
		};
	}
	let latest: string | undefined;
	if (e.remainingMax !== undefined && e.remainingMax - elapsed > 0 && now !== undefined) {
		const at = Math.round(now / 1000 - elapsed + e.remainingMax);
		// the clock time carries no day: another day than today's adds it
		const sameDay = new Date(at * 1000).toDateString() === new Date(now).toDateString();
		latest = sameDay ? formatClock(at) : formatWhen(at);
	}
	const by = { ...said, latest: latest === undefined ? 'no' : 'yes', time: latest ?? '' };
	return line('warn', e.after !== undefined
		? protect('warning', t('sewr.core.external.rolls_back_after_apply', '{name} will roll back {what, select, own {its changes} other {{restores}}} {span} after its apply finishes{latest, select, yes {, by {time} at the latest} other {}}, unless it confirms. sewr can\'t confirm or undo it.', { ...by, span: spanText(e.after) }))
		: protect('warning', t('sewr.core.external.rolls_back_at_latest', '{name} will roll back {what, select, own {its changes} other {{restores}}} unless it confirms{latest, select, yes {, by {time} at the latest} other {}}. sewr can\'t confirm or undo it.', by)));
}

// The lines to show, in the reply's order (those that block first), then
// how many more there are, and the directory if it's ignored. now: this
// client's clock (ms), for a clock time (none without it).
export function externalLines(x: External | undefined, elapsed: number, now?: number): ExternalLine[] {
	if (!x) return [];
	const lines = x.entries.map(e => lineOf(e, elapsed, now)).filter((l): l is ExternalLine => !!l);
	if (x.more) {
		const text = protect('state', t('sewr.core.external.more_not_listed', '{count, plural, one {# more outside rollback isn\'t listed.} other {# more outside rollbacks aren\'t listed.}}', { count: x.more }));
		lines.push({ key: '+more', tone: 'info', text, spoken: text });
	}
	if (x.untrusted) {
		const text = protect('warning', t('sewr.core.external.untrusted', 'The router\'s folder for outside tools\' rollbacks can be written by others than root, so sewr ignores it: a tool\'s rollback may be pending unseen.'));
		lines.push({ key: '+untrusted', tone: 'warn', text, spoken: text });
	}
	return lines;
}

// whether what's shown changes by itself within a second: a countdown, or
// an end that goes once ENDED_SHOW is over
export const externalTick = (x: External | undefined, elapsed: number) =>
	externalLines(x, elapsed).some(l => l.ticks) || !!x?.entries.some(e => isRollback(e) && shownEnd(e, elapsed));

// What the staged-changes bar says instead of offering Apply while an
// outside tool's rollback blocks it (undefined: none does, as far as the
// last reply said; the router refuses the apply anyway if one does now).
export function externalBlocked(x: External | undefined): string | undefined {
	const blocking = x?.entries.filter(e => e.blocks) ?? [];
	if (!blocking.length) return undefined;
	const [e] = blocking, more = blocking.length - 1;
	if (!isRollback(e)) return protect('warning', t('sewr.core.external.blocked_unreadable', '{more, plural, =0 {Applying is blocked: an outside tool\'s rollback ({tool}) is pending, which sewr can\'t confirm or undo.} other {Applying is blocked: an outside tool\'s rollback ({tool}) and # more are pending, which sewr can\'t confirm or undo.}}', { more, tool: e.tool }));
	return protect('warning', t('sewr.core.external.blocked', '{more, plural, =0 {Applying is blocked: {name}\'s rollback is pending, which sewr can\'t confirm or undo.} other {Applying is blocked: {name}\'s rollback and # more are pending, which sewr can\'t confirm or undo.}}', { more, name: nameOf(e) }));
}

// The terminal's notice line: each line a notice (external:TOOL:RUN, so a
// dismissal never covers a later run), its countdown first, raised again
// as it changes with the time it was first raised (so a countdown doesn't
// count as new, nor sort above what is), cleared once it isn't shown,
// dismissed or not.
export const EXTERNAL_NOTICE = 'external';
const raisedBy = new WeakMap<Notices, Map<string, number>>();
export function sayExternal(notices: Notices, x: External | undefined, elapsed: number, now = Date.now()): void {
	const lines = externalLines(x, elapsed, now);
	const raised = raisedBy.get(notices) ?? new Map<string, number>();
	raisedBy.set(notices, raised);
	const ids = new Set(lines.map(l => `${EXTERNAL_NOTICE}:${l.key}`));
	for (const id of [...raised.keys()]) {
		if (ids.has(id)) continue;
		notices.clear(id);
		raised.delete(id);
	}
	for (const l of lines) {
		const id = `${EXTERNAL_NOTICE}:${l.key}`;
		if (!raised.has(id)) raised.set(id, now);
		notices.raise({ id, tone: l.tone, title: terminalText(l), raised: raised.get(id)! });
	}
}

// --- asking the router

export interface ExternalRollbacksState {
	x?: External; // the last reply's part (undefined: none there, or not asked yet)
	at: number;   // when it came (ms, this client's clock)
}

export interface ExternalRollbacksOptions {
	expired: () => void;
	fastMs?: number;  // within 30 s of firing, restoring or overdue: as often as during an apply (2 s)
	midMs?: number;   // pending, further off (15 s): the countdown runs here meanwhile
	slowMs?: number;  // while only an end, a failure or a warning shows, without sewr notices (60 s)
	backoff?: BackoffOptions; // after a request that failed (ROUTER_BACKOFF)
	now?: () => number;
	// timers, for tests (setTimeout's by default)
	timer?: (fn: () => void, ms: number) => () => void;
	// the session's staged changes: an apply refused for an outside tool asks at once
	changes?: { state: { apply: ApplyState }; subscribe: (f: () => void) => () => void };
}

export const EXTERNAL_FAST_MS = 2000;
export const EXTERNAL_MID_MS = 15_000;
export const EXTERNAL_SLOW_MS = 60_000;
// within this of firing (s), asked fast
const NEAR_S = 30;

const realTimer = (fn: () => void, ms: number) => {
	const t = setTimeout(fn, ms);
	(t as { unref?: () => void }).unref?.();
	return () => clearTimeout(t);
};

// what a part shows: its lines and what blocks, by key and tone (what a
// notices' part is compared by, countdowns aside)
const shownKey = (x: External | undefined, elapsed: number) =>
	JSON.stringify([externalLines(x, elapsed).map(l => [l.key, l.tone]), x?.entries.filter(e => e.blocks).map(e => e.tool) ?? []]);

// Outside rollbacks for one session: sewr pending asked on start (the
// caller's, without sewr notices), when an apply is refused for one, and
// when sewr notices' part (each minute) shows other than what's shown
// now; then, while the user is there (UserActivity), every fastMs while
// one fires within 30 s, restores or is overdue, every midMs while one is
// pending further off, and every slowMs while only an end, a failure or a
// warning shows (only without sewr notices: its minute does that then);
// not at all once nothing does. After a failed request, no sooner than
// the backoff says. A router whose sewr predates them is asked once.
export class ExternalRollbacks extends Store<ExternalRollbacksState> {
	#uci: Uci;
	#activity: UserActivity;
	#o: ExternalRollbacksOptions;
	#now: () => number;
	#timer: (fn: () => void, ms: number) => () => void;
	#cancel?: () => void;
	#asking = false;
	#again = false;
	#stopped = false;
	#fails = 0;
	#viaNotices = false; // sewr notices' part comes each minute
	#offs: (() => void)[] = [];

	constructor(ubus: Ubus, activity: UserActivity, o: ExternalRollbacksOptions) {
		const now = o.now ?? Date.now;
		super({ at: now() });
		this.#uci = new Uci(ubus);
		this.#activity = activity;
		this.#o = o;
		this.#now = now;
		this.#timer = o.timer ?? realTimer;
		this.#offs.push(activity.onBack(() => {
			if (this.#wanted() !== undefined) this.check();
		}));
		const c = o.changes;
		if (c) {
			let was = false;
			this.#offs.push(c.subscribe(() => {
				const a = c.state.apply;
				const refused = a.phase === 'failed' && a.reason === 'external';
				if (refused && !was) this.check();
				was = refused;
			}));
		}
	}

	start(): void {
		this.check();
	}

	// asked now
	check(): void {
		if (this.#stopped) return;
		if (this.#asking) {
			this.#again = true;
			return;
		}
		void this.#ask();
	}

	// seconds since the last reply
	elapsed(): number {
		return Math.max(0, Math.floor((this.#now() - this.state.at) / 1000));
	}

	// sewr notices' part (each minute's reply): undefined, no part (an older
	// sewr, or no grant): nothing; a list, or null (the directory isn't
	// trusted, or unread): pending asked for the whole of it only when it
	// shows something other than what's shown now
	fromNotices(part: unknown): void {
		if (this.#stopped || part === undefined) return;
		this.#viaNotices = true;
		const now = this.state.x;
		if (part === null) {
			if (!now?.untrusted) this.check();
			return;
		}
		const shown = now && { ...now, more: 0, untrusted: false };
		if (shownKey(parseExternal({ external: part }), 0) !== shownKey(shown, this.elapsed())) this.check();
	}

	stop(): void {
		this.#stopped = true;
		this.#cancel?.();
		for (const off of this.#offs) off();
	}

	// how soon to ask again (undefined: not until something says so)
	#wanted(): number | undefined {
		const x = this.state.x;
		// nothing known yet after a failed ask (no notices to say when): slow, and backed off
		if (!x) return this.#fails ? this.#o.slowMs ?? EXTERNAL_SLOW_MS : undefined;
		const elapsed = this.elapsed();
		const pending = x.entries.filter(e => e.blocks || (isRollback(e) && ACTIVE.includes(e.state) && !e.ignored));
		if (pending.length) {
			const near = pending.some(e => !isRollback(e) || e.state === 'restoring' || e.overdue
				|| (e.remaining ?? e.remainingMax ?? 0) - elapsed <= NEAR_S);
			return near ? this.#o.fastMs ?? EXTERNAL_FAST_MS : this.#o.midMs ?? EXTERNAL_MID_MS;
		}
		if (this.#viaNotices) return undefined;
		return externalLines(x, elapsed).length ? this.#o.slowMs ?? EXTERNAL_SLOW_MS : undefined;
	}

	#schedule() {
		this.#cancel?.();
		this.#cancel = undefined;
		const wanted = this.#wanted();
		if (this.#stopped || wanted === undefined) return;
		const ms = this.#fails ? Math.max(wanted, backoffDelay(this.#fails - 1, this.#o.backoff ?? ROUTER_BACKOFF)) : wanted;
		this.#cancel = this.#timer(() => {
			// away: nothing until the user is back (onBack asks then)
			if (this.#activity.active()) this.check();
		}, ms);
	}

	async #ask() {
		this.#asking = true;
		try {
			const p = await this.#uci.pending();
			if (this.#stopped) return;
			this.#fails = 0;
			this.patch({ x: clampExternal(this.state.x, this.elapsed(), parseExternal(p)), at: this.#now() });
		} catch (e) {
			if (this.#stopped) return;
			if (isSessionGone(e)) {
				this.#stopped = true;
				return this.#o.expired();
			}
			// no sewr pending at all: nothing to show
			if (e instanceof UbusError && e.notFound) return;
			// anything else (no answer, busy): asked again, later each time
			this.#fails++;
		} finally {
			this.#asking = false;
		}
		if (this.#again && !this.#stopped) {
			this.#again = false;
			return void this.#ask();
		}
		this.#schedule();
	}
}
