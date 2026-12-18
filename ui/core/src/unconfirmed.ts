// An apply made with sewr that a reboot or an rpcd restart left
// unconfirmed (docs/external-tools.md, C, "The notice"; api/ubus/
// procedures.md, "Left unconfirmed by a restart"): its changes were kept,
// since rpcd's rollback lives in RAM, and sewr notices' unconfirmed_apply
// says so until a newer one replaces it or it's 30 days old. The clients
// show it as a warn notice on the notice line, dismissed per login for
// that apply (unconfirmed:TOKEN); a later one, another token, shows again.
//
// What's said is only what the router's part says: which configs, which
// of them have changed since, when (this client's clock less the router's
// age, only when the router gave one) and who (only when the router gave
// it). The names come from the router: checked again here, as external.ts
// checks a tool's label and configs, and left out when they aren't plain
// text. A router whose sewr predates it has no part: nothing is shown,
// and nothing more is asked (the part comes with sewr notices' reply).

import type { Json } from './client.ts';
import { formatClock, formatWhen } from './format.ts';
import { t } from './i18n.ts';
import { aside, protect } from './locale.ts';
import { formatList } from './intl.ts';
import { CONFIG_NAME, plainName } from './format-value.ts';
import type { Notices } from './notices.ts';

export interface UnconfirmedApply {
	token: string;
	cause: 'reboot' | 'rpcd_restart';
	configs: string[];
	changed: string[];   // of configs, those not as the apply left them
	appliedAge?: number; // seconds since the apply, as of the reply
	login?: string;      // who applied (a session granted sewr history only)
	client?: string;     // what the applying client called itself
}

const TOKEN = /^[0-9a-f]{32}$/;
const CLIENT = /^[a-z][a-z0-9-]{0,31}$/;
const CONFIGS_MAX = 64;
const LOGIN_MAX = 64; // bytes of UTF-8
const loginOk = (l: unknown): l is string => plainName(l, LOGIN_MAX);
const names = (v: unknown): string[] => (Array.isArray(v) ? [...new Set(v.filter((c: unknown): c is string => typeof c === 'string' && CONFIG_NAME.test(c)))].slice(0, CONFIGS_MAX) : []);

// sewr notices' part, checked again: null, none (or older than 30 days);
// undefined, no part (no grant, or a sewr from before it), or one this
// client can't read (no token or cause it knows)
export function parseUnconfirmed(v: Json): UnconfirmedApply | null | undefined {
	if (v === null) return null;
	if (!v || typeof v !== 'object' || typeof v.token !== 'string' || !TOKEN.test(v.token) || (v.cause !== 'reboot' && v.cause !== 'rpcd_restart')) return undefined;
	const configs = names(v.configs);
	return {
		token: v.token, cause: v.cause, configs, changed: names(v.changed).filter(c => configs.includes(c)),
		...(Number.isInteger(v.applied_age) && v.applied_age >= 0 ? { appliedAge: v.applied_age } : {}),
		...(loginOk(v.login) ? { login: v.login } : {}),
		...(typeof v.client === 'string' && CLIENT.test(v.client) ? { client: v.client } : {}),
	};
}

// four names at most: three, then how many more
const few = (l: string[]) => (l.length > 4 ? [...l.slice(0, 3), t('sewr.core.common.more_configs', '{count} more configs', { count: l.length - 3 })] : l);

// The notice's words. at: when the apply was made (epoch s, this client's
// clock; none: not known), now: this client's clock (ms), for whether
// that was today.
export function unconfirmedText(u: UnconfirmedApply, at: number | undefined, now: number): { title: string; detail: string } {
	const time = at === undefined ? '' : new Date(at * 1000).toDateString() === new Date(now).toDateString() ? formatClock(at) : formatWhen(at);
	// what's said of the apply: its configs and when, those known
	const shown = u.configs.length ? (time ? 'both' : 'configs') : time ? 'time' : 'none';
	const apply = { cause: u.cause, shown, configs: formatList(few(u.configs), 'unit'), time };
	// (a client's name as History says it)
	const who = u.login && u.client ? 'both' : u.login ? 'login' : u.client ? 'client' : '';
	const detail = [
		u.configs.length ? protect('warning', t('sewr.core.unconfirmed.check_them', 'Check them, and change them back if they\'re wrong.')) : protect('warning', t('sewr.core.unconfirmed.check_settings', 'Check the router\'s settings, and change back what\'s wrong.')),
		u.changed.length ? protect('warning', t('sewr.core.unconfirmed.changed_since', '{count, plural, one {{configs} has changed since.} other {{configs} have changed since.}}', { count: u.changed.length, configs: formatList(few(u.changed)) })) : '',
		who ? protect('state', t('sewr.core.unconfirmed.made_by', '{who, select, both {It was made by {login} with {client, select, web {the web page} terminal {the terminal} other {{client}}}.} login {It was made by {login}.} other {It was made with {client, select, web {the web page} terminal {the terminal} other {{client}}}.}}', { who, login: u.login, client: u.client })) : '',
		// (no hedge after an rpcd restart: rpcd's snapshot showed the apply still waiting)
		u.cause === 'reboot' ? aside('advice', t('sewr.core.unconfirmed.advice.ignore_if_ended', 'If it was confirmed or undone in the last seconds before the restart (in sewr, LuCI or another tool, or by its own countdown running out), ignore this.')) : '',
	].filter(Boolean).join(' ');
	return {
		title: protect('warning', t('sewr.core.unconfirmed.title', '{cause, select, reboot {The router restarted while an apply made with sewr{shown, select, both { ({configs}, {time})} configs { ({configs})} time { ({time})} other {}} was waiting for its confirm. Its changes were kept.} other {rpcd restarted while an apply made with sewr{shown, select, both { ({configs}, {time})} configs { ({configs})} time { ({time})} other {}} was waiting for its confirm. Nothing rolls it back now: its changes stay.}}', apply)),
		detail,
	};
}

export const UNCONFIRMED_NOTICE = 'unconfirmed';

// when each notices' apply was made, as worked out: again when there was
// none (the router gives no age until its clock is set: no RTC, before
// NTP) or when a reply's estimate is more than AT_MOVE_S off (the clock
// set since); a reply a few seconds off, its rounding and its time on
// the way, never moves the time shown, nor makes the notice new again
const seen = new WeakMap<Notices, { token: string; at?: number }>();
const AT_MOVE_S = 120;

// The notice of sewr notices' part (as parseUnconfirmed reads it): raised
// while there's one, until dismissed for that apply; cleared once there's
// none, or none this client can read. now: this client's clock (ms).
export function sayUnconfirmed(notices: Notices, u: UnconfirmedApply | null | undefined, now = Date.now()): void {
	if (!u) {
		seen.delete(notices);
		return notices.clear(UNCONFIRMED_NOTICE);
	}
	const est = u.appliedAge !== undefined ? Math.round(now / 1000) - u.appliedAge : undefined;
	let s = seen.get(notices);
	if (s?.token !== u.token) s = { token: u.token, ...(est !== undefined ? { at: est } : {}) };
	else if (est !== undefined && (s.at === undefined || Math.abs(est - s.at) > AT_MOVE_S)) s = { token: u.token, at: est };
	seen.set(notices, s);
	const { title, detail } = unconfirmedText(u, s.at, now);
	// (the same notice while the apply and its time are: the day added to
	// the words at midnight doesn't make it new, nor say it again)
	notices.raise({
		id: UNCONFIRMED_NOTICE, tone: 'warn', title, detail, lasts: 'until-dismissed', dismissKey: `${UNCONFIRMED_NOTICE}:${u.token}`,
		sameAs: `${u.token}:${u.cause}:${s.at ?? ''}`,
	});
}
