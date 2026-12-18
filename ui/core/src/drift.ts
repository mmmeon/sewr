// The configs changed other than by an apply through sewr, for the
// Overview: the plugin's sewr drift (the sewr ACL group: names only) in
// sewr's words, and Seen (sewr drift_seen, sewr-settings' write), which
// has the router watch them as they are now (api/ubus/procedures.md,
// Drift). Asked once per visit and on a reload, never polled: the router
// reads every config for it.
//
// Every word stays true: a config is said to have changed outside sewr's
// Apply only when the router says no apply through sewr may have done it
// (not unsure); one that an apply through sewr may have changed is only
// said to have changed, maybe by sewr's Apply. Never watched: nothing,
// or Start watching where the session may; a watch that stopped is said.
//
// Not on the web's first load: the Overview imports it once the access
// answers say the session may call drift.

import { isBusy, isSessionGone, type Json, refusal, Store, TOOL_NAME, type Ubus, UbusError } from './client.ts';
import { callError } from './errors.ts';
import { isList } from './format-value.ts';
import type { BaseHooks } from './hooks.ts';
import { t } from './i18n.ts';
import { aside, protect } from './locale.ts';

const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const KEY = /^[0-9a-f]{32}$/;

export type Drift =
	| { watching: false; stopped?: true } // stopped: it was, until a change of sewr's couldn't be noted
	| {
		watching: true;
		since: number;       // when every config was last watched as it was (router's clock, epoch s)
		key: string | null;  // for Seen; null: the router couldn't keep what it showed
		added: string[];
		changed: string[];
		removed: string[];
		unsure: string[];    // of those, the ones an apply through sewr may have changed
		unreadable: string[];
	};

const names = (v: unknown): string[] | undefined => (isList(v) && v.every(n => NAME.test(n)) ? v : undefined);

// the router's reply, checked; undefined if it isn't one
export function parseDrift(d: Json): Drift | undefined {
	if (d?.watching === false) return d.stopped === true ? { watching: false, stopped: true } : { watching: false };
	if (d?.watching !== true || typeof d.since !== 'number' || !(d.key === null || (typeof d.key === 'string' && KEY.test(d.key)))) return undefined;
	const lists = ['added', 'changed', 'removed', 'unsure', 'unreadable'].map(k => names(d[k]));
	if (lists.some(l => !l)) return undefined;
	const [added, changed, removed, unsure, unreadable] = lists as string[][];
	return { watching: true, since: d.since, key: d.key, added, changed, removed, unsure, unreadable };
}

export interface DriftState {
	drift?: Drift;   // undefined: not loaded, or the router has no drift (an older sewr)
	error?: string;  // the last load or Seen failed
	note?: string;   // what came of Seen, when it wasn't done
	busy?: boolean;  // Seen under way
	absent?: true;   // asked, and the router has no drift (an older sewr): nothing to say
}

export const DRIFT_UNREADABLE = () => protect('error', t('sewr.core.drift.drift_unreadable', 'Which configs changed outside sewr couldn\'t be read from the router'));
export const DRIFT_CONFLICT = () => protect('state', t('sewr.core.drift.drift_conflict', 'It changed since it was shown: here it is as it is now.'));
export const DRIFT_CONFLICT_NONE = () => protect('state', t('sewr.core.drift.drift_conflict_none', 'It changed since it was shown: nothing is left to mark seen.'));
export const DRIFT_PENDING = () => protect('state', t('sewr.core.drift.drift_pending', 'An apply is waiting to be kept or undone: mark them seen once it has ended.'));
export const DRIFT_BUSY = () => protect('state', t('sewr.core.drift.drift_busy', 'The router is busy: try again.'));
export const DRIFT_SEEN = () => protect('state', t('sewr.core.drift.drift_seen', 'Marked as seen.'));
export const DRIFT_STARTED = () => protect('state', t('sewr.core.drift.drift_started', 'sewr now watches the configs.'));

const seenNote = (code: string, r: Json) => (code === 'pending' ? r.external
	? protect('state', t('sewr.core.drift.external_pending', 'An outside tool\'s rollback is pending{named, select, yes { ({tool})} other {}}, which sewr can\'t confirm or undo: mark them seen once it has ended.', { named: typeof r.external === 'string' && TOOL_NAME.test(r.external) ? 'yes' : 'no', tool: String(r.external) })) : DRIFT_PENDING()
	: code === 'unreadable' ? protect('state', t('sewr.core.drift.sewr_couldn_t_read_so', 'sewr couldn\'t read {configs}, so nothing was marked seen.', { configs: (r.configs ?? []).join(', ') }))
	: protect('state', t('sewr.core.drift.the_router_refused_it', 'The router refused it ({code}).', { code })));

// a drift with nothing to say: nothing listed (nor anything unreadable)
const nothing = (d: Drift) => d.watching && !d.added.length && !d.changed.length && !d.removed.length && !d.unreadable.length;

// Each drift read through a DriftCheck, by the ubus it came from: the
// shell's notice (router-notices.ts) follows the Overview's reads and Seen.
type DriftHeard = (ubus: Ubus, d: Drift) => void;
const heard = new Set<DriftHeard>();
export function onDrift(f: DriftHeard): () => void {
	heard.add(f);
	return () => void heard.delete(f);
}
const tell = (ubus: Ubus, d: Drift) => {
	for (const f of [...heard]) f(ubus, d);
};

// What the Overview loads and does: load() asks drift (one request, one
// call), seen() sends drift_seen with the key of what's shown. A gone
// session calls expired.
export class DriftCheck extends Store<DriftState> {
	readonly #ubus: Ubus;
	#opts: { expired: () => void };
	#stopped = false;
	#gen = 0;

	constructor(ubus: Ubus, opts: { expired: () => void }) {
		super({});
		this.#ubus = ubus;
		this.#opts = opts;
	}

	set on(opts: { expired: () => void }) {
		this.#opts = opts;
	}

	start(): void {
		this.#stopped = false;
	}

	stop(): void {
		this.#stopped = true;
	}

	#failed(e: unknown, what: string) {
		if (isSessionGone(e)) this.#opts.expired();
		else this.patch({ error: `${what}: ${callError(e)}.`, busy: false });
	}

	// the drift now (what was said with the last one goes)
	load = async (): Promise<void> => {
		const gen = ++this.#gen;
		try {
			const d = parseDrift(await this.#ubus.call<Json>('sewr', 'drift'));
			if (gen !== this.#gen || this.#stopped) return;
			if (!d) throw new Error('not a reply this sewr knows');
			this.setState({ drift: d });
			tell(this.#ubus, d);
		} catch (e) {
			if (gen !== this.#gen || this.#stopped) return;
			// an older sewr: nothing to say
			if (e instanceof UbusError && e.notFound) return this.setState({ absent: true });
			this.#failed(e, DRIFT_UNREADABLE());
		}
	};

	// a drift read elsewhere (another check's: the Overview's), taken as
	// this one's, for Seen
	known(d: Drift): void {
		if (!this.state.busy) this.setState({ drift: d });
	}

		// Seen (or start watching): the router's new drift, or, refused, what
	// stays shown and why (a conflict: read again, the new one shown)
	seen = async (): Promise<void> => {
		const d = this.state.drift;
		if (this.state.busy || !d) return;
		const key = d.watching ? d.key : '';
		if (key === null) return;
		this.patch({ busy: true, note: undefined, error: undefined });
		const gen = ++this.#gen;
		try {
			const r = await this.#ubus.call<Json>('sewr', 'drift_seen', { key });
			if (this.#stopped) return;
			const code = refusal(r);
			if (code === 'conflict') {
				await this.load();
				const now = this.state.drift;
				if (now && !this.#stopped) this.patch({ note: nothing(now) ? DRIFT_CONFLICT_NONE() : DRIFT_CONFLICT() });
				return;
			}
			// read again meanwhile: that one stands
			if (gen !== this.#gen) return this.patch({ busy: false });
			if (code) return this.patch({ busy: false, note: isBusy(r) ? DRIFT_BUSY() : seenNote(code, r) });
			const next = parseDrift(r);
			if (!next) throw new Error('not a reply this sewr knows');
			this.setState({ drift: next, note: d.watching ? DRIFT_SEEN() : DRIFT_STARTED() });
			tell(this.#ubus, next);
		} catch (e) {
			if (!this.#stopped) this.#failed(e, t('sewr.core.drift.they_couldn_t_be_marked', 'They couldn\'t be marked seen'));
		}
	};
}

// --- what the Overview shows

export interface DriftLine {
	label?: string;   // what the names are, before them
	names?: string[]; // the configs, each with (new) or (removed)
	text: string;     // the whole line
	tone: 'warn' | 'muted';
}

// a short form, for a terminal with no room for the lines: one fact
export interface DriftFact {
	label: string;
	value: string;
}

export interface DriftView {
	lines: DriftLine[];
	action?: 'seen' | 'start'; // Mark as seen, Start watching (driftActionLabel)
	note?: string;
	error?: string;
	busy: boolean;
	short: DriftFact[];
}

export const DRIFT_OUTSIDE = () => protect('warning', t('sewr.core.drift.drift_outside', 'Changed outside sewr\'s Apply'));
export const DRIFT_OUTSIDE_WHY = () => aside('explain', t('sewr.core.drift.explain.drift_outside_why', 'LuCI, the command line, a package or a restored backup can do this.'));
export const DRIFT_MAYBE = () => protect('warning', t('sewr.core.drift.drift_maybe', 'Changed, maybe by sewr\'s Apply'));
export const DRIFT_UNREAD = () => protect('warning', t('sewr.core.drift.drift_unread', 'sewr couldn\'t read'));
export const DRIFT_UNREAD_SEEN = () => protect('state', t('sewr.core.drift.drift_unread_seen', 'Mark as seen isn\'t offered while a config can\'t be read.'));
export const DRIFT_OFF = () => protect('state', t('sewr.core.drift.drift_off', 'sewr isn\'t watching the configs for changes made outside its Apply.'));
export const DRIFT_STOPPED = () => protect('state', t('sewr.core.drift.drift_stopped', 'sewr stopped watching the configs: it couldn\'t keep its record of them up to date, and changes made until it starts again won\'t be listed.'));
// what the terminal asks before Seen, and before starting to watch (the web too)
export const DRIFT_SEEN_ASK = () => protect('confirm', t('sewr.core.drift.drift_seen_ask', 'Mark these configs as seen? sewr then watches them as they are now, and says only what changes after.'));
export const DRIFT_START_ASK = () => protect('confirm', t('sewr.core.drift.drift_start_ask', 'Start watching the configs? sewr then says which configs change other than by its Apply. Changes made before now, or while the watch was stopped, won\'t be listed.'));

const named = (label: string, list: string[]): DriftLine => ({ label, names: list, text: `${label}: ${list.join(', ')}`, tone: 'warn' });
const muted = (text: string): DriftLine => ({ text, tone: 'muted' });
const byName = (a: string, b: string) => a.localeCompare(b, 'en', { numeric: true });

// What the Overview says of the configs (undefined: nothing, nor any
// note). maySee: the session may call drift_seen; waiting: an apply waits
// (Seen would be refused); startHere: a watch never started is said, and
// Start watching offered, here (false: the clients', where sewr settings
// offers it, driftSetting; a watch that stopped is still said). The
// names: removed ones first, then by name (numbers in order), an added
// one "(new)", a removed one "(removed)".
export function driftView(s: DriftState, maySee: boolean, waiting = false, startHere = true): DriftView | undefined {
	const d = s.drift;
	const lines: DriftLine[] = [];
	const short: DriftFact[] = [];
	let action: DriftView['action'];
	if (d && !d.watching && !d.stopped && !startHere) {
		// said and offered on the settings page
	} else if (d && !d.watching) {
		if (d.stopped) lines.push(muted(DRIFT_STOPPED()));
		else if (maySee) lines.push(muted(DRIFT_OFF()));
		if (lines.length) short.push({ label: t('sewr.core.common.configs', 'Configs'), value: d.stopped ? t('sewr.core.drift.no_longer_watched', 'no longer watched') : t('sewr.core.drift.not_watched', 'not watched') });
		if (maySee && !waiting) action = 'start';
	} else if (d) {
		const unsure = new Set(d.unsure);
		const order = (list: string[], how: (n: string) => string) => [...list].sort(byName).map(n => [n, how(n)]);
		const all = [...order(d.removed, n => t('sewr.core.drift.config_removed', '{config} (removed)', { config: n })), ...[...order(d.added, n => t('sewr.core.drift.config_new', '{config} (new)', { config: n })), ...order(d.changed, n => n)].sort((a, b) => byName(a[0], b[0]))];
		const outside = all.filter(([n]) => !unsure.has(n)).map(x => x[1]);
		const maybe = all.filter(([n]) => unsure.has(n)).map(x => x[1]);
		if (outside.length) {
			lines.push(named(DRIFT_OUTSIDE(), outside), muted(DRIFT_OUTSIDE_WHY()));
		}
		if (maybe.length) {
			lines.push(named(DRIFT_MAYBE(), maybe), muted(protect('state', t('sewr.core.drift.sewr_applied_or_tried', '{count, plural, one {sewr applied, or tried to apply, changes to this one that it couldn\'t check afterwards, so it can\'t tell what changed it.} other {sewr applied, or tried to apply, changes to these that it couldn\'t check afterwards, so it can\'t tell what changed them.}}', { count: maybe.length }))));
		}
		if (d.unreadable.length) {
			lines.push(named(DRIFT_UNREAD(), [...d.unreadable].sort(byName)));
			if (outside.length || maybe.length) lines.push(muted(DRIFT_UNREAD_SEEN()));
		}
		const counts = [
			...outside.length ? [t('sewr.core.drift.outside_sewr_s_apply', '{count} outside sewr\'s Apply', { count: outside.length })] : [],
			...maybe.length ? [t('sewr.core.drift.maybe_by', '{outside, select, yes {{count} maybe by it} other {{count} maybe by sewr\'s Apply}}', { count: maybe.length, outside: outside.length ? 'yes' : 'no' })] : [],
			...d.unreadable.length ? [t('sewr.core.drift.unreadable', '{count} unreadable', { count: d.unreadable.length })] : [],
		];
		// "changed" only where something is said to have changed
		if (counts.length) short.push({ label: outside.length || maybe.length ? t('sewr.core.drift.configs_changed', 'Configs changed') : t('sewr.core.common.configs', 'Configs'), value: counts.join(', ') });
		// Seen takes them all, so none may be unreadable
		if (maySee && !waiting && d.key && (outside.length || maybe.length) && !d.unreadable.length) action = 'seen';
	}
	if (!lines.length && !s.note && !s.error) return undefined;
	return { lines, action, note: s.note, error: s.error, busy: !!s.busy, short };
}

export const DRIFT_WATCHING = () => protect('state', t('sewr.core.drift.drift_watching', 'sewr watches the configs: the Overview lists those changed other than by its Apply.'));
export const DRIFT_ABOUT = () => aside('explain', t('sewr.core.drift.explain.drift_about', 'For the whole router, not only this login: sewr notes which configs change other than by its Apply (LuCI, the command line, a package, a restored backup).'));

export interface DriftSetting {
	text?: string;             // whether it watches (undefined: not known yet)
	action?: 'start'; // offered where the session may, and no apply waits
	note?: string;
	error?: string;
	busy: boolean;
	absent: boolean;           // the router has no drift (an older sewr): the section isn't shown
}

// What sewr settings says of the watch: whether it watches, and Start
// watching (the same drift_seen as the Overview's) where it doesn't
export function driftSetting(s: DriftState, maySee: boolean, waiting = false): DriftSetting {
	const d = s.drift;
	const text = !d ? undefined : d.watching ? DRIFT_WATCHING() : d.stopped ? DRIFT_STOPPED() : DRIFT_OFF();
	const action = d && !d.watching && maySee && !waiting ? 'start' as const : undefined;
	return { text, action, note: s.note, error: s.error, busy: !!s.busy, absent: !!s.absent };
}

// the Overview's hook: the check for this session, loaded while run (the
// session may call drift), again on reload(), and again once an apply
// this client follows has ended (waiting: one is in flight)
export function driftHook({ useController, useEffect, useRef, useStore }: BaseHooks) {
	return function useDrift(ubus: Ubus, onExpired: () => void, run: boolean, waiting = false) {
		const c = useController(() => new DriftCheck(ubus, { expired: onExpired }), [ubus], { expired: onExpired });
		const was = useRef(waiting);
		useEffect(() => {
			if (run) void c.load();
		}, [c, run]);
		useEffect(() => {
			if (was.current && !waiting && run) void c.load();
			was.current = waiting;
		}, [waiting]);
		return { state: useStore(c), seen: c.seen, reload: () => (run ? c.load() : Promise.resolve()) };
	};
}

// a drift view's action as its button says it
export const driftActionLabel = (a: 'seen' | 'start') => (a === 'seen' ? t('sewr.core.drift.mark_as_seen', 'Mark as seen') : t('sewr.core.drift.start_watching', 'Start watching'));
