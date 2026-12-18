// The shell's notices from the router (docs/notifications.md, "What the
// router is asked, and how often"): sewr notices, one call a minute while
// the user is there (UserActivity), on sign-in, after an apply and when
// the user comes back; root without a password, initramfs, a reboot
// pending, the clock not set and an apply a restart left unconfirmed
// (unconfirmed.ts) as notices, and the package job's state
// handed to the session's job (a job seen running: polled fast). Health's
// count (loaded on sign-in and after applies, and whenever the Overview
// loads it) and the configs changed outside sewr (whenever the Overview
// reads them; Seen here too) as notices as well.
//
// A router whose sewr has no notices method (an older one) answers it not
// found: the call is off for the session, silently.

import { allowed, call, isSessionGone, type Json, type Ubus, UbusError } from './client.ts';
import type { UserActivity } from './activity.ts';
import { DRIFT_SEEN_ASK, DriftCheck, type Drift, onDrift } from './drift.ts';
import { type HealthFinding, loadHealthCount, onHealthCount } from './health-checks.ts';
import type { Notices } from './notices.ts';
import { type AccountPrefsStore, prefsCall } from './prefs.ts';
import { driftAccess, healthNeeds, noticesAccess, owutAccess, owutGrant, packagesAccess } from './page-access.ts';
import { loadUpgradeCount, onUpgradeCount, type UpgradeCount } from './packages-common.ts';
import {
	type FirmwarePart, parseFirmwarePart, parseUpgradesPart, sayFirmware, sayUpgrades, setFirmwareCheck, UPDATE_NOTICE_IDS, UPGRADE_LISTS_FRESH_S,
	type UpgradesPart, upgradesFromLists, upgradesFromPart,
} from './update-notices.ts';
import type { ExternalRollbacks } from './external.ts';
import { parseUnconfirmed, sayUnconfirmed, UNCONFIRMED_NOTICE, type UnconfirmedApply } from './unconfirmed.ts';
import type { SessionJob } from './session-job.ts';
import { healthCountText } from './views/health-count.ts';
import { perLocale, perLocaleList, t } from './i18n.ts';
import { formatList } from './intl.ts';
import { aside, onLocale, protect } from './locale.ts';
import { sentences } from './sentences.ts';

// what sewr notices says; a part missing is one the session hasn't the grant for
export interface RouterChecks {
	clockSet: boolean;
	now?: number; // the router's clock (epoch s)
	rebootPending: boolean;
	rootPassword?: boolean | null; // null: unreadable
	initramfs?: boolean | null;
	job?: { id: string; running: boolean; ended?: number } | null; // null: none
	upgrades?: UpgradesPart | null;  // null: no apk-upgradable list (the lists sewr reads instead)
	firmware?: FirmwarePart | null;  // null: no sewr-app-owut
	external?: unknown[] | null;     // outside tools' rollbacks (external.ts reads them); null: not read
	unconfirmed?: UnconfirmedApply | null; // an apply a restart left unconfirmed (unconfirmed.ts); null: none
}

const maybeBool = (v: unknown): boolean | null | undefined => (typeof v === 'boolean' || v === null ? v : undefined);

// the router's reply, checked; undefined if it isn't one
export function parseRouterChecks(d: Json): RouterChecks | undefined {
	if (!d || typeof d !== 'object' || typeof d.clock_set !== 'boolean' || typeof d.reboot_pending !== 'boolean') return undefined;
	const out: RouterChecks = { clockSet: d.clock_set, rebootPending: d.reboot_pending, ...(Number.isInteger(d.now) ? { now: d.now } : {}) };
	const rp = maybeBool(d.root_password), ir = maybeBool(d.initramfs);
	if (rp !== undefined) out.rootPassword = rp;
	if (ir !== undefined) out.initramfs = ir;
	const j = d.job;
	if (j === null) out.job = null;
	else if (j && typeof j === 'object' && typeof j.id === 'string' && typeof j.running === 'boolean')
		out.job = { id: j.id, running: j.running, ...(typeof j.ended === 'number' ? { ended: j.ended } : {}) };
	const u = parseUpgradesPart(d.upgrades), fw = parseFirmwarePart(d.firmware);
	if (u !== undefined) out.upgrades = u;
	if (fw !== undefined) out.firmware = fw;
	if (Array.isArray(d.external) || d.external === null) out.external = d.external;
	const un = parseUnconfirmed(d.unconfirmed_apply);
	if (un !== undefined) out.unconfirmed = un;
	return out;
}

export const ROUTER_NOTICE_IDS = {
	rootPassword: 'root-password', initramfs: 'initramfs', reboot: 'reboot', clock: 'clock', health: 'health', drift: 'drift',
} as const;
const ID = ROUTER_NOTICE_IDS;

export const ROUTER_NOTICE_WORDS = {
	get rootPassword() { return protect('error', t('sewr.core.router-notices.router_notice_words.root_password', 'Root has no password: anyone who reaches the router can sign in.')); },
	get rootPasswordDetail() { return aside('advice', t('sewr.core.router-notices.router_notice_words.advice.root_password_detail', 'Set one on the Administration page.')); },
	get initramfs() { return protect('error', t('sewr.core.router-notices.router_notice_words.initramfs', 'The router runs from initramfs: settings are lost when it restarts.')); },
	get initramfsDetail() { return aside('explain', t('sewr.core.router-notices.router_notice_words.explain.initramfs_detail', 'It was started from an image in RAM; install a sysupgrade image on the Firmware page.')); },
	get reboot() { return protect('warning', t('sewr.core.router-notices.router_notice_words.reboot', 'Reboot needed: the kernel or a kernel module was upgraded.')); },
	get rebootDetail() { return aside('explain', t('sewr.core.router-notices.router_notice_words.explain.reboot_detail', 'The new one is loaded when the router restarts (System).')); },
	get clock() { return protect('warning', t('sewr.core.router-notices.router_notice_words.clock', 'The router\'s clock isn\'t set.')); },
	get clockDetail() { return aside('explain', t('sewr.core.router-notices.router_notice_words.explain.clock_detail', 'Certificates, logs and schedules need the right time: set it, or an NTP server, on the System page.')); },
};
const W = ROUTER_NOTICE_WORDS;

// The kinds of notice a user may turn off (never shown again, on any
// router, until turned on): what the router says, but for an outside
// tool's rollback and an apply a restart left unconfirmed (changes on
// the router a user must know of: dismissed, never turned off), and not
// what the client says of itself (unreachable, a page that failed, the
// session's job)
export const NOTICE_KINDS: readonly { kind: string; label: string }[] = perLocaleList((): readonly { kind: string; label: string }[] => ([
	{ kind: ID.rootPassword, label: t('sewr.core.router-notices.root_has_no_password', 'Root has no password') },
	{ kind: ID.initramfs, label: t('sewr.core.router-notices.the_router_runs_from_initramfs', 'The router runs from initramfs') },
	{ kind: ID.reboot, label: t('sewr.core.router-notices.a_reboot_is_needed_after', 'A reboot is needed after an upgrade') },
	{ kind: ID.clock, label: t('sewr.core.router-notices.the_router_s_clock_isn', 'The router\'s clock isn\'t set') },
	{ kind: ID.health, label: t('sewr.core.router-notices.health_s_problems_and_warnings', 'Health\'s problems and warnings') },
	{ kind: ID.drift, label: t('sewr.core.router-notices.configs_changed_outside_sewr', 'Configs changed outside sewr') },
	{ kind: UPDATE_NOTICE_IDS.upgrades, label: t('sewr.core.router-notices.package_upgrades', 'Package upgrades') },
	{ kind: UPDATE_NOTICE_IDS.firmware, label: t('sewr.core.router-notices.new_firmware', 'New firmware') },
	{ kind: UPDATE_NOTICE_IDS.series, label: t('sewr.core.router-notices.a_newer_release_series', 'A newer release series') },
	{ kind: UPDATE_NOTICE_IDS.blocked, label: t('sewr.core.router-notices.a_firmware_upgrade_owut_would', 'A firmware upgrade owut would block') },
	{ kind: UPDATE_NOTICE_IDS.failed, label: t('sewr.core.router-notices.the_firmware_check_failing_or', 'The firmware check failing or not run') },
]));

// What sewr settings says of the kinds and dismissals, the web's and the
// terminal's alike: kept for the account where the router keeps its
// preferences, else only for as long as the client runs (until: how
// that's said of the client, "this tab is closed")
export const NOTICE_SETTING_WORDS = perLocale(() => ({
	title: t('sewr.core.common.notices', 'Notices'),
	shown: t('sewr.core.router-notices.shown', 'Shown'),
	about: sentences(aside('explain', t('sewr.core.router-notices.explain.what_the_router_says', 'What the router says.')), protect('warning', t('sewr.core.router-notices.turned_off_never_shown', 'One turned off is never shown, however urgent.'))),
	kept: (user: string | undefined) => protect('state', t('sewr.core.router-notices.kept_on_the_router_for', 'Kept on the router for {user}: the web and the terminal follow them.', { user: user ?? t('sewr.core.router-notices.this_account', 'this account') })),
	unkept: (until: string) => protect('state', t('sewr.core.router-notices.this_router_s_sewr_keeps', 'This router\'s sewr keeps no preferences, so these last until {until}.', { until })),
	dismissed: (n: number) => (n ? protect('state', t('sewr.core.router-notices.notice_dismissed_finished_package_action', '{count, plural, one {# notice dismissed (finished package actions, upgrades and firmware seen).} other {# notices dismissed (finished package actions, upgrades and firmware seen).}}', { count: n })) : protect('state', t('sewr.core.router-notices.no_notices_dismissed', 'No notices dismissed.'))),
	showAgain: t('sewr.core.router-notices.show_them_again', 'Show them again'),
}));

// The notices of sewr notices' parts: each raised while what it says
// holds, cleared once it doesn't; a part missing (no grant) raises nothing
export function sayRouterChecks(notices: Notices, c: RouterChecks): void {
	const say = (id: string, on: boolean, n: () => Parameters<Notices['raise']>[0]) => (on ? notices.raise(n()) : notices.clear(id));
	say(ID.rootPassword, c.rootPassword === false, () => ({
		id: ID.rootPassword, tone: 'bad', title: W.rootPassword, detail: W.rootPasswordDetail, actions: [{ label: t('sewr.core.pages.title.administration', 'Administration'), go: { path: '/admin' } }],
	}));
	say(ID.initramfs, c.initramfs === true, () => ({
		id: ID.initramfs, tone: 'bad', title: W.initramfs, detail: W.initramfsDetail, actions: [{ label: t('sewr.core.pages.title.firmware', 'Firmware'), go: { path: '/firmware' } }],
	}));
	say(ID.reboot, c.rebootPending, () => ({
		id: ID.reboot, tone: 'warn', title: W.reboot, detail: W.rebootDetail, actions: [{ label: t('sewr.core.pages.title.system', 'System'), go: { path: '/system' } }],
	}));
	say(ID.clock, !c.clockSet, () => ({
		id: ID.clock, tone: 'warn', title: W.clock, detail: W.clockDetail, actions: [{ label: t('sewr.core.pages.title.system', 'System'), go: { path: '/system' } }],
	}));
}

// Health's count as a notice: bad with a problem, warn with warnings only, none without
export function sayHealth(notices: Notices, findings: HealthFinding[] | undefined): void {
	const text = findings && healthCountText(findings);
	if (!text) return notices.clear(ID.health);
	notices.raise({
		id: ID.health, tone: findings.some(f => f.severity === 'problem') ? 'bad' : 'warn', title: protect('warning', t('sewr.core.router-notices.health', 'Health: {findings}.', { findings: text })),
		actions: [{ label: t('sewr.core.pages.title.health', 'Health'), go: { path: '/health' } }],
	});
}

// the configs changed outside sewr, as a notice (what the Overview lists
// as changed; unreadable ones alone aren't): Overview, and Seen where the
// session may (asked first; not while one can't be read)
export function sayDrift(notices: Notices, d: Drift | undefined, seen?: () => void): void {
	const names = d?.watching ? [...d.added, ...d.changed, ...d.removed] : [];
	if (!d?.watching || !names.length) return notices.clear(ID.drift);
	const outside = names.filter(n => !d.unsure.includes(n));
	const n = names.length;
	notices.raise({
		id: ID.drift, tone: 'warn',
		title: outside.length
			? t('sewr.core.router-notices.changed_outside', '{count, plural, one {A config changed outside sewr\'s Apply: {names}.} other {# configs changed outside sewr\'s Apply: {names}.}}', { count: n, names: formatList([...names].sort(), 'unit') })
			: t('sewr.core.router-notices.changed_since', '{count, plural, one {A config changed since sewr last saw it: {names}.} other {# configs changed since sewr last saw them: {names}.}}', { count: n, names: formatList([...names].sort(), 'unit') }),
		...(outside.length && outside.length < n ? { detail: protect('warning', t('sewr.core.router-notices.maybe_by_sewr_s_apply', 'Maybe by sewr\'s Apply: {configs}.', { configs: names.filter(x => d.unsure.includes(x)).sort().join(', ') })) } : {}),
		actions: [
			{ label: t('sewr.core.pages.title.overview', 'Overview'), go: { path: '/' } },
			...(seen && d.key && !d.unreadable.length ? [{ label: t('sewr.core.router-notices.seen', 'Seen'), run: 'seen', ask: { text: DRIFT_SEEN_ASK() } }] : []),
		],
	}, seen ? () => seen() : undefined);
}

// what the session may of these (the shell's access answers)
export interface RouterNoticesGrants {
	notices: boolean; // sewr notices
	health: boolean;  // the Health page
	drift: boolean;   // sewr drift
	driftSeen: boolean;
	upgradable: boolean; // sewr-packages upgradable: the lists' upgrades, without apk-upgradable
	upgradeAll: boolean; // may start a package job: Upgrade all offered
	firmwareOptIn: boolean; // may write sewr-app-owut's setting: the opt-in asked
	firmwareUpgrade: boolean; // may upgrade by owut (and follow its job): the new firmware notice's Upgrade
}

export const routerNoticesGrants = (access: Map<string, boolean> | undefined): RouterNoticesGrants => ({
	notices: allowed(access, [noticesAccess]) === true,
	health: allowed(access, healthNeeds.read) === true,
	drift: allowed(access, [driftAccess.read]) === true,
	driftSeen: allowed(access, [driftAccess.seen]) === true,
	upgradable: allowed(access, [packagesAccess.upgradable]) === true,
	upgradeAll: allowed(access, [packagesAccess.start]) === true,
	firmwareOptIn: allowed(access, [owutAccess.setCheck]) === true,
	firmwareUpgrade: owutGrant(access).upgrade,
});

export interface RouterNoticesOptions {
	grants: RouterNoticesGrants;
	access: Map<string, boolean> | undefined; // for Health's calls
	expired: () => void;
	job?: SessionJob;    // the session's job: what sewr notices says of it goes there
	intervalMs?: number; // how often sewr notices is asked while the user is there (60 s)
	prefs?: AccountPrefsStore; // the login's preferences: asked with sewr notices while the router keeps them (another client's changes)
	external?: ExternalRollbacks; // outside tools' rollbacks: told each reply's part
}

export const ROUTER_NOTICES_MS = 60_000;

// The shell's source of these notices, for one session.
export class RouterNotices {
	#ubus: Ubus;
	#notices: Notices;
	#activity: UserActivity;
	#o: RouterNoticesOptions;
	#off = false;       // notices not found (an older sewr): not asked again
	#stopped = false;
	#timer?: ReturnType<typeof setTimeout>;
	#asking = false;
	#again = false;
	#drift?: DriftCheck;
	#offs: (() => void)[] = [];
	#lists = false;     // no apk-upgradable list: the upgrades sewr reads are the notice's
	#listsAsked = false;
	#answered = false;  // sewr notices answered (or failed) once
	#early?: UpgradeCount; // the lists' upgrades loaded before that (the Overview's at sign-in): not asked again for it

	constructor(ubus: Ubus, notices: Notices, activity: UserActivity, o: RouterNoticesOptions) {
		this.#ubus = ubus;
		this.#notices = notices;
		this.#activity = activity;
		this.#o = o;
		if (o.grants.drift) {
			const check = new DriftCheck(ubus, { expired: () => o.expired() });
			this.#drift = check;
			const seen = o.grants.driftSeen ? () => void check.seen() : undefined;
			this.#offs.push(onDrift((u, d) => {
				if (u !== ubus || this.#stopped) return;
				check.known(d);
				sayDrift(notices, d, seen);
			}));
		}
		if (o.grants.health) this.#offs.push(onHealthCount((u, f) => u === ubus && !this.#stopped && sayHealth(notices, f)));
		// every load of the lists' upgrades (the Overview's too), while they're the notice's
		if (o.grants.upgradable) this.#offs.push(onUpgradeCount((u, r) => {
			if (u !== ubus || this.#stopped) return;
			if (!this.#answered) this.#early = r;
			if (this.#lists) this.#sayLists(r);
		}));
		this.#offs.push(activity.onBack(() => this.check()));
		// another language: everything asked again, so it's said in it
		this.#offs.push(onLocale(() => this.applied()));
	}

	// sign-in: asked now, then each minute while the user is there
	start(): void {
		if (this.#stopped) return;
		this.check();
		this.#health();
	}

	// asked now (the user back, focus regained)
	check(): void {
		if (this.#stopped || this.#off || !this.#o.grants.notices) return;
		if (this.#asking) {
			this.#again = true;
			return;
		}
		void this.#ask();
	}

	// an apply ended: what it may have changed asked again
	applied(): void {
		this.check();
		this.#health();
		if (this.#lists) this.#upgradeLists();
	}

	// for good (the session ended, signed out): its notices go
	stop(): void {
		this.#stopped = true;
		clearTimeout(this.#timer);
		this.#drift?.stop();
		for (const off of this.#offs) off();
		for (const id of [...Object.values(ID), ...Object.values(UPDATE_NOTICE_IDS), UNCONFIRMED_NOTICE]) this.#notices.clear(id);
	}

	// the upgrades sewr reads (it raises the notice itself, through onUpgradeCount)
	#upgradeLists() {
		if (!this.#o.grants.upgradable) return;
		loadUpgradeCount(this.#ubus).catch((e: unknown) => {
			if (!this.#stopped && isSessionGone(e)) this.#o.expired();
		});
	}

	#sayLists(r: UpgradeCount) {
		const fresh = r.listed && r.age !== undefined && r.age < UPGRADE_LISTS_FRESH_S;
		sayUpgrades(this.#notices, fresh ? upgradesFromLists(r.upgrades) : undefined, this.#o.grants.upgradeAll);
	}

	#upgrades(u: RouterChecks['upgrades']) {
		if (u === undefined) return;
		if (u) {
			this.#lists = false;
			return sayUpgrades(this.#notices, upgradesFromPart(u), this.#o.grants.upgradeAll);
		}
		// no apk-upgradable list: the lists', asked once now (then on applies
		// and the Overview's loads), unless loaded since start before this
		// first answer (the Overview's, at sign-in; one under way is joined)
		if (!this.#lists) this.#notices.clear(UPDATE_NOTICE_IDS.upgrades);
		this.#lists = true;
		if (!this.#listsAsked) {
			this.#listsAsked = true;
			if (this.#early) this.#sayLists(this.#early);
			else this.#upgradeLists();
		}
	}

	// the opt-in's answer: saved at once, then asked again (its notice goes)
	#answer = (yes: boolean) => {
		setFirmwareCheck(this.#ubus, yes).then(() => this.check(), (e: unknown) => {
			if (this.#stopped) return;
			if (isSessionGone(e)) return this.#o.expired();
			this.check();
		});
	};

	#health() {
		if (!this.#o.grants.health) return;
		// (it raises the notice itself, through onHealthCount)
		loadHealthCount(this.#ubus, this.#o.access).catch((e: unknown) => {
			if (!this.#stopped && isSessionGone(e)) this.#o.expired();
		});
	}

	#schedule() {
		clearTimeout(this.#timer);
		if (this.#stopped || this.#off) return;
		this.#timer = setTimeout(() => {
			// away: nothing until the user is back (onBack asks then)
			if (this.#activity.active()) this.check();
			else this.#schedule();
		}, this.#o.intervalMs ?? ROUTER_NOTICES_MS);
		(this.#timer as { unref?: () => void }).unref?.();
	}

	async #ask() {
		this.#asking = true;
		try {
			const prefs = this.#o.prefs?.ready ? this.#o.prefs : undefined;
			// (with the other calls of this tick: the session's job and the preferences at sign-in)
			const [n, p] = await this.#ubus.batch<Json>([call('sewr', 'notices'), ...prefs ? [prefsCall()] : []]);
			if (this.#stopped) return;
			if (p) prefs!.take(p);
			if (!n.ok) throw n.error;
			const c = parseRouterChecks(n.data);
			if (c) {
				sayRouterChecks(this.#notices, c);
				this.#job(c.job);
				this.#upgrades(c.upgrades);
				this.#o.external?.fromNotices(c.external);
				sayUnconfirmed(this.#notices, c.unconfirmed);
				if (c.firmware !== undefined) sayFirmware(this.#notices, c.firmware, this.#o.grants.firmwareOptIn, this.#answer, this.#o.grants.firmwareUpgrade, c.now);
			}
		} catch (e) {
			if (this.#stopped) return;
			if (e instanceof UbusError && e.notFound) this.#off = true;
			else if (isSessionGone(e)) return this.#o.expired();
			// anything else (the router not answering): asked again next time
		} finally {
			this.#asking = false;
			this.#answered = true;
			this.#early = undefined;
		}
		if (this.#again && !this.#stopped && !this.#off) {
			this.#again = false;
			return void this.#ask();
		}
		this.#schedule();
	}

	// the job as sewr notices says it: the session's job asked when it says
	// other than its watch knows (one running: polled fast from then)
	#job(j: RouterChecks['job']) {
		const job = this.#o.job;
		if (!job || j === undefined) return;
		const known = job.watch.state.job;
		if (!j) return;
		if (known?.id !== j.id || known.running !== j.running) job.check();
	}
}
