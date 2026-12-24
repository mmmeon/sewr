// A login's own preferences, kept on the router (sewr prefs and
// prefs_set, api/ubus/sewr.json): what both clients follow for that
// account on this router. The kinds of notice turned off and the notices
// dismissed (accountDismissals: the notices' store reads them through
// it), and the colour scheme and look a browser without its own choice
// starts from (the web's settings page sets that default; the web keeps a
// copy, so it applies before the page paints). The kinds of aside shown
// (explanations, hints, examples, advice: setAsides), none until the user
// turns one on. How the menu is (menu-groups.ts).
//
// Read at sign-in and with the router's notices each minute (another
// client's changes come in then); each change is read fresh first and
// only its own key written, so the other client's keys stay. A router
// whose sewr has none (an older one), or a session that may not, leaves
// it 'none': the clients keep what they keep themselves, as before.

import { call, isSessionGone, type Json, type Result, Store, type Ubus, UbusError, UbusStatus } from './client.ts';
import type { NoticeDismissals } from './notices.ts';
import { ASIDE_KINDS, type AsideKind, isAsideKind, setAsides } from './locale.ts';
import { type MenuChoice, parseMenuChoice } from './menu-groups.ts';
import { parseThemePref, type ThemePref } from './theme.ts';

export interface AccountAppearance {
	scheme: ThemePref;
	look?: string; // a theme's name, '' for none (base alone); missing: the router's first
}

export interface AccountPrefs {
	appearance?: AccountAppearance;
	notices_off?: string[]; // the kinds turned off
	dismissed?: string[];   // the notices dismissed (their dismissKeys), newest last
	asides?: AsideKind[];   // the kinds of aside shown (none: all hidden)
	menu?: MenuChoice;      // the menu a narrow window gets, and the pages' groups
}

export type AccountPrefKey = keyof AccountPrefs;

// dismissKeys kept, the newest (a record is at most 8 KiB on the router)
export const DISMISSED_MAX = 150;
const LIST_MAX = 64;

export interface AccountPrefsState {
	// loading: not asked yet (or no answer); ok: the router keeps them;
	// none: it doesn't for this session (an older sewr, no grant)
	status: 'loading' | 'ok' | 'none';
	user?: string;
	prefs: AccountPrefs;
}

export const prefsCall = () => call('sewr', 'prefs');

const strings = (x: unknown, max: number): string[] | undefined =>
	(Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && s.length <= 256).slice(-max) : undefined);

// the record as the router keeps it, what of it this client knows
export function parseAccountPrefs(x: unknown): AccountPrefs {
	const o = x && typeof x === 'object' && !Array.isArray(x) ? x as Record<string, unknown> : {};
	const out: AccountPrefs = {};
	const a = o.appearance as Record<string, unknown> | undefined;
	if (a && typeof a === 'object' && !Array.isArray(a)) {
		out.appearance = { scheme: parseThemePref(a.scheme), ...(typeof a.look === 'string' && a.look.length <= 64 ? { look: a.look } : {}) };
	}
	const off = strings(o.notices_off, LIST_MAX), dismissed = strings(o.dismissed, DISMISSED_MAX);
	if (off) out.notices_off = off;
	if (dismissed) out.dismissed = dismissed;
	const asides = strings(o.asides, LIST_MAX)?.filter(isAsideKind);
	if (asides) out.asides = asides;
	if (o.menu !== undefined) out.menu = parseMenuChoice(o.menu);
	return out;
}

export class AccountPrefsStore extends Store<AccountPrefsState> {
	#ubus: Ubus;

	constructor(ubus: Ubus) {
		super({ status: 'loading', prefs: {} });
		this.#ubus = ubus;
	}

	get ready(): boolean {
		return this.state.status === 'ok';
	}

	// a prefs reply (asked here, or in another batch: the router's notices')
	take(r: Result<Json>): void {
		if (r.ok) {
			const user = typeof r.data?.user === 'string' ? r.data.user : undefined;
			const prefs = parseAccountPrefs(r.data?.prefs);
			if (this.ready && this.state.user === user && JSON.stringify(prefs) === JSON.stringify(this.state.prefs)) return;
			this.setState({ status: 'ok', user, prefs });
			return;
		}
		// none here (not found, refused); anything else (no answer): as it was
		if (r.error instanceof UbusError && (r.error.notFound || r.error.forbidden || r.error.hasStatus(UbusStatus.INVALID_ARGUMENT))) {
			if (this.state.status !== 'none') this.setState({ status: 'none', prefs: {} });
		}
	}

	// (in one request with the other calls of this tick: the shell's at sign-in)
	async load(): Promise<void> {
		const [r] = await this.#ubus.batch<Json>([prefsCall()]);
		this.take(r);
	}

	// One key changed: at once here (what reads it sees it now), then on the
	// router from a fresh read (another client's change to it kept);
	// undefined takes the key out. False if it isn't kept on the router
	// (none, or the write failed): the state stays as changed here.
	async update<K extends AccountPrefKey>(key: K, change: (v: AccountPrefs[K] | undefined) => AccountPrefs[K] | undefined): Promise<boolean> {
		if (!this.ready) return false;
		this.#put(key, change(this.state.prefs[key]));
		try {
			const [fresh] = await this.#ubus.batch<Json>([prefsCall()]);
			const base = fresh.ok ? parseAccountPrefs(fresh.data?.prefs)[key] : this.state.prefs[key];
			const v = fresh.ok ? change(base) : this.state.prefs[key];
			const [r] = await this.#ubus.batch<Json>([call('sewr', 'prefs_set', v === undefined ? { unset: [key] } : { set: { [key]: v } })]);
			if (!r.ok || r.data?.refused) return false;
			this.take(r);
			return true;
		} catch (e) {
			if (isSessionGone(e)) throw e;
			return false;
		}
	}

	#put<K extends AccountPrefKey>(key: K, v: AccountPrefs[K] | undefined) {
		const prefs = { ...this.state.prefs };
		if (v === undefined) delete prefs[key];
		else prefs[key] = v;
		this.setState({ ...this.state, prefs });
	}
}

// The notices' dismissals and kinds turned off: the account's while the
// router keeps them, else local (the clients' is memory: on a router that
// keeps none they last as long as the client runs); each write goes to
// both, so one made before the account's were read still counts.
export function accountDismissals(prefs: AccountPrefsStore, local: NoticeDismissals): NoticeDismissals {
	const p = () => prefs.state.prefs;
	return {
		dismissed: k => (prefs.ready ? (p().dismissed ?? []).includes(k) : local.dismissed(k)),
		dismiss: k => {
			local.dismiss(k);
			void prefs.update('dismissed', d => [...(d ?? []).filter(x => x !== k), k].slice(-DISMISSED_MAX)).catch(() => {});
		},
		off: k => (prefs.ready ? (p().notices_off ?? []).includes(k) : local.off(k)),
		setOff: (k, off) => {
			local.setOff(k, off);
			void prefs.update('notices_off', o => {
				const rest = (o ?? []).filter(x => x !== k);
				return off ? [...rest, k] : rest;
			}).catch(() => {});
		},
	};
}

// The first time an account's record is read on a router that keeps it:
// what an earlier client kept itself (kinds turned off, this router's
// dismissals: the web's sewr.dismissed, the terminal's dismissed.json)
// put there, where the account has none of its own yet
export async function seedAccountPrefs(prefs: AccountPrefsStore, local: { off: string[]; dismissed: string[] }): Promise<void> {
	if (!prefs.ready) return;
	const now = prefs.state.prefs;
	if (now.notices_off === undefined && local.off.length) await prefs.update('notices_off', () => local.off.slice(-LIST_MAX));
	if (now.dismissed === undefined && local.dismissed.length) await prefs.update('dismissed', () => local.dismissed.slice(-DISMISSED_MAX));
}

// The kinds of aside shown (explanations, hints, examples, advice; none
// until turned on): the account's while the router keeps them, else
// local (the web's in the browser, the terminal's for as long as it
// runs). The local copy follows the account's, so the web shows the
// right ones before the router answers. setAsides follows both; set()
// writes to both, as the notices' kinds are.
export interface AsideKinds {
	shown(): AsideKind[];
	set(kind: AsideKind, on: boolean): void;
	stop(): void;
}

export function accountAsides(prefs: AccountPrefsStore | undefined, local: { get(): AsideKind[] | undefined; set(v: AsideKind[]): void }): AsideKinds {
	const shown = () => ASIDE_KINDS.filter(k => (prefs?.ready ? prefs.state.prefs.asides ?? [] : local.get() ?? []).includes(k));
	const follow = () => {
		const now = shown();
		if (prefs?.ready && JSON.stringify(local.get() ?? []) !== JSON.stringify(now)) local.set(now);
		setAsides(now);
	};
	follow();
	const stop = prefs?.subscribe(follow) ?? (() => {});
	return {
		shown,
		set(kind, on) {
			const next = ASIDE_KINDS.filter(k => (k === kind ? on : shown().includes(k)));
			local.set(next);
			setAsides(next);
			void prefs?.update('asides', () => next).catch(() => {});
		},
		stop,
	};
}
