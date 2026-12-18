// What needs the user's attention, on every page (docs/notifications.md):
// sources raise and clear notices by id and never draw them; each client
// shows the most urgent on a line (the terminal's row, the web's summary)
// and the rest in a list. A
// notice raised again under its id is updated, not added.
//
// Dismissals are the client's (dismissed: the terminal's file, the web's
// storage), keyed there by the router; a kind turned off is never shown.

import { Store } from './client.ts';
import { EXT_LOAD_FAILED } from './startup.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

// in this order of urgency
export type NoticeTone = 'bad' | 'warn' | 'running' | 'ok' | 'info';
export const NOTICE_TONES: readonly NoticeTone[] = ['bad', 'warn', 'running', 'ok', 'info'];

// asked before an action is done (as the shells ask: the action's label is its yes)
export interface NoticeQuestion {
	text: string;
	strong?: boolean; // it can't be undone, or cuts the router off
}

export interface NoticeAction {
	label: string;
	go?: { path: string; query?: Record<string, string> }; // open a page (and what it's opened for)
	run?: string;          // a source's own action by name (Try now, Seen)
	href?: string;         // a page elsewhere (release notes): a link in the web; the terminal shows it in the detail
	ask?: NoticeQuestion;  // asked first
	disabled?: boolean;    // shown, but can't be done now (a probe already out)
}

export type NoticeLasts = 'until-gone' | 'until-dismissed' | { ms: number };

export interface Notice {
	id: string;          // stable: raising it again updates it
	kind: string;        // what a kind turned off covers (the id up to its first colon, unless given)
	tone: NoticeTone;
	title: string;       // one line
	detail?: string;     // more, shown when opened
	progress?: string;   // a running task's newest line
	actions?: NoticeAction[];
	lasts: NoticeLasts;
	dismissKey?: string; // what a dismissal covers (until-dismissed: kept by the client; else the id, until cleared)
	sameAs?: string;     // raised again with the same tone and this, it's the same notice (not new) whatever its title says; none: its title
	raised: number;      // time: newer first within a tone
}

// what a source raises: the kind, how long it lasts and when are filled in
export type NoticeInput = Omit<Notice, 'kind' | 'lasts' | 'raised'> & Partial<Pick<Notice, 'kind' | 'lasts' | 'raised'>>;

// where dismissals and kinds turned off are kept (the client's)
export interface NoticeDismissals {
	dismissed(key: string): boolean;
	dismiss(key: string): void;
	off(kind: string): boolean;
	setOff(kind: string, off: boolean): void;
}

// kept only as long as the process: what a client without storage has
export function memoryDismissals(): NoticeDismissals {
	const keys = new Set<string>(), kinds = new Set<string>();
	return {
		dismissed: k => keys.has(k),
		dismiss: k => void keys.add(k),
		off: k => kinds.has(k),
		setOff: (k, off) => void (off ? kinds.add(k) : kinds.delete(k)),
	};
}

export interface NoticesState {
	notices: Notice[]; // those shown, most urgent first
}

const rank = (tv: NoticeTone) => NOTICE_TONES.indexOf(tv);
export const byUrgency = (a: Notice, b: Notice) => rank(a.tone) - rank(b.tone) || b.raised - a.raised;

export class Notices extends Store<NoticesState> {
	#all = new Map<string, Notice>();
	#runs = new Map<string, (name: string) => void>();
	#timers = new Map<string, ReturnType<typeof setTimeout>>();
	// dismissed for as long as they're raised (until-gone, timed ones)
	#hidden = new Set<string>();
	#fresh = new Set<string>();
	#store: NoticeDismissals;
	#now: () => number;

	constructor(store: NoticeDismissals = memoryDismissals(), now: () => number = Date.now) {
		super({ notices: [] });
		this.#store = store;
		this.#now = now;
	}

	// raised, or updated (run: what its actions' run names do); raised
	// again unchanged (its title, or its sameAs), it keeps its place and
	// isn't fresh again
	raise(n: NoticeInput, run?: (name: string) => void): void {
		const was = this.#all.get(n.id);
		const same = was && was.tone === n.tone && (n.sameAs !== undefined ? was.sameAs === n.sameAs : was.title === n.title);
		const notice: Notice = {
			...n, kind: n.kind ?? n.id.split(':')[0], lasts: n.lasts ?? 'until-gone',
			raised: n.raised ?? (same ? was.raised : this.#now()),
		};
		this.#all.set(n.id, notice);
		if (run) this.#runs.set(n.id, run);
		if (!same && notice.tone !== 'info') this.#fresh.add(n.id);
		clearTimeout(this.#timers.get(n.id));
		const { lasts } = notice;
		if (typeof lasts === 'object') {
			const tv = setTimeout(() => this.clear(n.id), lasts.ms);
			// (a notice's timer doesn't keep a process up)
			(tv as { unref?: () => void }).unref?.();
			this.#timers.set(n.id, tv);
		}
		this.#update();
	}

	// gone (what it said no longer holds); a dismissal for as long as it was raised goes with it
	clear(id: string): void {
		if (!this.#all.has(id)) return;
		this.#all.delete(id);
		this.#runs.delete(id);
		this.#hidden.delete(id);
		this.#fresh.delete(id);
		clearTimeout(this.#timers.get(id));
		this.#timers.delete(id);
		this.#update();
	}

	// not shown any more: until-dismissed ones with their dismissKey kept
	// by the client; others (until-dismissed without a dismissKey too: it
	// lasts until dismissed or cleared) until they're cleared
	dismiss(id: string): void {
		const n = this.#all.get(id);
		if (!n) return;
		if (n.lasts === 'until-dismissed' && n.dismissKey) this.#store.dismiss(n.dismissKey);
		else this.#hidden.add(id);
		this.#fresh.delete(id);
		this.#update();
	}

	// where dismissals are kept from now on (the account's, once read: prefs.ts)
	useDismissals(store: NoticeDismissals): void {
		this.#store = store;
		this.#update();
	}

	// whether a kind is turned off
	isOff(kind: string): boolean {
		return this.#store.off(kind);
	}

	// a kind turned off (or on again)
	setOff(kind: string, off: boolean): void {
		this.#store.setOff(kind, off);
		this.#update();
	}

	// an action of a notice: its source's handler, with the action's run name
	run(id: string, name: string): void {
		this.#runs.get(id)?.(name);
	}

	// notices raised since the last call (not info: those only count), still
	// shown: what's announced (an update that says the same, its progress, isn't)
	fresh(): Notice[] {
		const out = this.state.notices.filter(n => this.#fresh.has(n.id));
		this.#fresh.clear();
		return out;
	}

	// the client's dismissals changed elsewhere (another tab): shown again as they say
	recheck(): void {
		this.#update();
	}

	stop(): void {
		for (const tv of this.#timers.values()) clearTimeout(tv);
		this.#timers.clear();
	}

	#shown(n: Notice) {
		if (this.#hidden.has(n.id) || this.#store.off(n.kind)) return false;
		return !(n.lasts === 'until-dismissed' && n.dismissKey && this.#store.dismissed(n.dismissKey));
	}

	#update() {
		this.setState({ notices: [...this.#all.values()].filter(n => this.#shown(n)).sort(byUrgency) });
	}
}

// What a line shows: the most urgent notice that isn't info (info only
// counts), and the rest (in order; how many more is their count)
export function noticeLine(notices: Notice[]): { top?: Notice; rest: Notice[] } {
	const top = notices.find(n => n.tone !== 'info');
	return { top, rest: top ? notices.filter(n => n !== top) : notices };
}

// a notice's text on its line: its title, the ellipsis while it's running
// (the client's glyph), its progress after it
export const noticeText = (n: Notice, ellipsis = '…') => `${n.title}${n.tone === 'running' ? ellipsis : ''}${n.progress ? ` ${n.progress}` : ''}`;

// the shells' notices' ids (each its own kind)
export const NOTICE_IDS = {
	restage: 'restage', goto: 'goto', reach: 'reach', extLoad: 'ext-load', extNote: 'ext-note',
	version: 'web-version', part: 'page-part', editLock: 'edit-lock',
} as const;

// What a file or storage held of a client's dismissals: each router's (by
// its origin) dismissKeys and the kinds turned off. Anything not of that
// shape is none (never throws).
export interface DismissedFile {
	routers: Record<string, string[]>;
	off: string[];
}
const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : []);
export function parseDismissed(x: unknown): DismissedFile {
	const o = x && typeof x === 'object' && !Array.isArray(x) ? x as Partial<Record<keyof DismissedFile, unknown>> : {};
	const r = o.routers && typeof o.routers === 'object' && !Array.isArray(o.routers) ? o.routers as Record<string, unknown> : {};
	return { routers: Object.fromEntries(Object.entries(r).filter(([, k]) => Array.isArray(k)).map(([k, v]) => [k, strings(v)])), off: strings(o.off) };
}

// The router unreachable, as both shells say it: a warning while it's
// probed (Try now, not while a probe is out), and once it answers again,
// for 5 s (only after it was down). Called with each new state.
// (ellipsis: the client's, ... where it has no …)
export function reachNotices(notices: Notices, probeNow: () => void, ellipsis = '…') {
	let down = false;
	return (reachable: boolean, probing: boolean, offline = false) => {
		const id = NOTICE_IDS.reach;
		if (!reachable) {
			down = true;
			notices.raise({
				id, tone: 'warn', title: offline ? t('sewr.core.notices.offline_trying_again', 'This device is offline, so the router can\'t be reached. Trying again every few seconds.')
					: t('sewr.core.notices.unreachable_trying_again', 'Can\'t reach the router. Trying again every few seconds.'),
				...(probing ? { progress: protect('state', t('sewr.core.notices.trying', 'trying{ellipsis}', { ellipsis })) } : {}), actions: [{ label: t('sewr.core.notices.try_now', 'Try now'), run: 'probe', disabled: probing }],
			}, probeNow);
		} else if (down) {
			down = false;
			notices.raise({ id, tone: 'ok', title: t('sewr.core.notices.the_router_answers_again', 'The router answers again.'), lasts: { ms: 5000 } });
		}
	};
}

// the pages other packages add failing to load (Try now: retry)
export const extLoadNotice = (notices: Notices, failing: boolean, retry: () => void) => (failing
	? notices.raise({ id: NOTICE_IDS.extLoad, tone: 'warn', title: EXT_LOAD_FAILED(), actions: [{ label: t('sewr.core.notices.try_now', 'Try now'), run: 'retry' }] }, retry)
	: notices.clear(NOTICE_IDS.extLoad));
