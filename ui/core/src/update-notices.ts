// The notices of what's newer than what the router runs
// (docs/notifications.md, step 5): package upgrades (luci-app-apk-upgradable's
// list through sewr notices, else the upgrades sewr reads itself while the
// lists are fresh) and new firmware (sewr-app-owut's daily check by owut,
// through sewr notices: a newer release on the branch, a newer release
// series that has the board, an upgrade owut's checks would block, and
// the opt-in asked once). Info ones only count on the line;
// none of them changes the router from the notice: Upgrade all opens
// Packages, which asks.

import { isSessionGone, type Json, type Ubus, UbusError, UbusStatus } from './client.ts';
import type { NoticeInput, Notices } from './notices.ts';
import { perLocale, t } from './i18n.ts';
import { aside, protect } from './locale.ts';

// --- what sewr notices says

export interface UpgradesPart {
	count: number;
	mtime: number;
	hash: string; // of apk-upgradable's list
}

export interface OwutCheck {
	ran?: number;
	installed?: string;
	newest?: string;
	branch?: string;
	snapshot?: boolean;
	series?: { branch: string; version: string; board: boolean | null };
	blocked?: boolean;
	missing?: string[];
	// packages from the router's other feeds: left out of the image (the
	// build server takes no other feed) and reinstalled from feed after it
	reinstall?: { name: string; feed: string }[];
	failed?: string;
	failedAt?: number;
	failedSince?: number; // the first of the failures in a row
}

export interface FirmwarePart {
	check: OwutCheck | null; // null: none yet (or turned off)
	enabled: boolean | null; // LuCI's login_check_for_upgrades; null: never asked
}

const str = (v: unknown): v is string => typeof v === 'string';
const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

// sewr notices' upgrades: the part, null (no list), or undefined (not a part: left out)
export function parseUpgradesPart(v: Json): UpgradesPart | null | undefined {
	if (v === null) return null;
	if (!v || typeof v !== 'object' || !num(v.count) || !num(v.mtime) || !str(v.hash)) return undefined;
	return { count: v.count, mtime: v.mtime, hash: v.hash };
}

export function parseFirmwarePart(v: Json): FirmwarePart | null | undefined {
	if (v === null) return null;
	if (!v || typeof v !== 'object' || !(typeof v.enabled === 'boolean' || v.enabled === null)) return undefined;
	const c = v.check;
	let check: OwutCheck | null = null;
	if (c && typeof c === 'object') {
		check = {};
		if (num(c.ran)) check.ran = c.ran;
		for (const k of ['installed', 'newest', 'branch', 'failed'] as const) if (str(c[k])) check[k] = c[k];
		if (typeof c.snapshot === 'boolean') check.snapshot = c.snapshot;
		if (typeof c.blocked === 'boolean') check.blocked = c.blocked;
		if (Array.isArray(c.missing)) check.missing = c.missing.filter(str);
		if (Array.isArray(c.reinstall)) check.reinstall = c.reinstall.flatMap((e: any) => (e && typeof e === 'object' && !Array.isArray(e) && str(e.name) && str(e.feed) ? [{ name: e.name, feed: e.feed }] : []));
		if (num(c.failed_at)) check.failedAt = c.failed_at;
		if (num(c.failed_since)) check.failedSince = c.failed_since;
		const s = c.series;
		if (s && typeof s === 'object' && str(s.branch) && str(s.version) && (typeof s.board === 'boolean' || s.board === null))
			check.series = { branch: s.branch, version: s.version, board: s.board };
	}
	return { check, enabled: v.enabled };
}

// --- versions

// a release's parts: 24.10.8 < 25.12.0-rc1 < 25.12.0 < 25.12.1; undefined: not a release
function release(v: string): number[] | undefined {
	const m = /^(\d+)\.(\d+)\.(\d+)(?:-rc(\d+))?$/.exec(v);
	return m ? [+m[1], +m[2], +m[3], m[4] !== undefined ? +m[4] : 1000] : undefined;
}

// whether a is a later release than b (false when either isn't one)
export function releaseNewer(a: string, b: string): boolean {
	const x = release(a), y = release(b);
	if (!x || !y) return false;
	for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] > y[i];
	return false;
}

// OpenWrt's release notes for a release
export const releaseNotesUrl = (version: string) => `https://openwrt.org/releases/${/^\d+\.\d+/.exec(version)?.[0] ?? version}/notes-${version}`;

// FNV-1a, 32 bits, as 8 hex digits (what the router's own hash is)
export function fnv1a(s: string): string {
	let h = 0x811c9dc5;
	const b = new TextEncoder().encode(s);
	for (const c of b) h = Math.imul(h ^ c, 0x01000193) >>> 0;
	return h.toString(16).padStart(8, '0');
}

// --- the notices

export const UPDATE_NOTICE_IDS = {
	upgrades: 'upgrades', firmware: 'firmware', series: 'firmware-series', blocked: 'firmware-blocked', optIn: 'firmware-opt-in', failed: 'firmware-failed',
} as const;
const ID = UPDATE_NOTICE_IDS;

// the lists sewr reads count only this fresh (apk-upgradable's cron keeps its own)
export const UPGRADE_LISTS_FRESH_S = 24 * 3600;

export const UPDATE_WORDS = perLocale(() => ({
	upgrades: (n: number) => protect('state', t('sewr.core.update-notices.package_upgrades_available', '{count, plural, one {# package upgrade available.} other {# package upgrades available.}}', { count: n })),
	upgradesDetail: aside('explain', t('sewr.core.update-notices.explain.upgrade_all_opens_packages_and', 'Upgrade all opens Packages and asks there first.')),
	firmware: (v: string) => protect('state', t('sewr.core.update-notices.new_firmware_available', 'New firmware {version} available.', { version: v })),
	series: (v: string) => protect('state', t('sewr.core.update-notices.new_firmware_release_series', 'New firmware release series: {series}.', { series: v })),
	seriesDetail: aside('advice', t('sewr.core.update-notices.advice.a_newer_series_has_this', 'A newer series has this board. Moving to it is a bigger step than an upgrade within the series: read its release notes first.')),
	blocked: (v: string) => protect('warning', t('sewr.core.update-notices.firmware_owut_s_checks_would', 'Firmware {version}: owut\'s checks would block the upgrade.', { version: v })),
	blockedDetail: (missing: string[]) => protect('warning', t('sewr.core.update-notices.installed_package_has_no_build', '{count, plural, one {# installed package has no build in it: {names}. Remove it, or wait for the builds.} other {# installed packages have no build in it: {names}. Remove them, or wait for the builds.}}', { count: missing.length, names: `${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ', …' : ''}` })),
	reinstall: (names: string[]) => protect('state', t('sewr.core.update-notices.reinstalled_from_feed', '{count, plural, one {{names} comes from another feed, which the build server doesn\'t take: the upgrade leaves it out of the image and reinstalls it from that feed after the restart.} other {# packages come from other feeds, which the build server doesn\'t take: the upgrade leaves them out of the image and reinstalls them from their feeds after the restart ({names}).}}', { count: names.length, names: `${names.slice(0, 10).join(', ')}${names.length > 10 ? ', …' : ''}` })),
	notes: (url: string) => t('sewr.core.update-notices.release_notes', 'Release notes: {url}', { url }),
	failed: (why: string) => protect('warning', t('sewr.core.update-notices.firmware_check_failing', 'Firmware check failing: {why}', { why })),
	failedDetail: protect('warning', t('sewr.core.update-notices.the_daily_check_by_owut', 'The daily check by owut hasn\'t worked for a few days: what the Firmware notices say may be out of date. The router\'s log has each failure (sewr-owut).')),
	stale: (days: number) => protect('warning', t('sewr.core.update-notices.firmware_check_hasn_t_run', 'Firmware check hasn\'t run for {days} days.', { days })),
	staleDetail: protect('warning', t('sewr.core.update-notices.its_cron_line_may_be', 'Its cron line may be gone (reinstall sewr-app-owut), or each run skipped: the router\'s log says (sewr-owut).')),
	upgrade: t('sewr.core.common.upgrade_ellipsis', 'Upgrade…'),
	optIn: protect('confirm', t('sewr.core.update-notices.check_for_new_firmware', 'Check for new firmware?')),
	optInDetail: protect('confirm', t('sewr.core.update-notices.the_router_would_ask_openwrt', 'The router would ask OpenWrt\'s servers once a day (owut, at low priority) whether a newer release has this board, and say so here. LuCI\'s attendedsysupgrade asks the same, and shares the setting.')),
	optInFailed: protect('error', t('sewr.core.update-notices.couldn_t_save_the_setting', 'Couldn\'t save the setting: try again.')),
}));
const W = UPDATE_WORDS;

// what the upgrades notice says: from apk-upgradable's list (its hash),
// or from the lists sewr read (their names and versions)
export interface UpgradesSeen {
	count: number;
	key: string; // the set's dismissKey
}

export const upgradesFromPart = (u: UpgradesPart): UpgradesSeen => ({ count: u.count, key: `upgrades:${u.hash}` });
export const upgradesFromLists = (upgrades: string[]): UpgradesSeen => ({ count: upgrades.length, key: `upgrades:l${fnv1a([...upgrades].sort().join('\n'))}` });

// what Firmware is opened for by the new firmware notice's Upgrade: owut's
// upgrade question asked there (views/firmware-owut.ts)
export const OWUT_UPGRADE_QUERY = { owut: 'upgrade' } as const;
export const owutUpgradeWanted = (query: Record<string, string> | undefined) => query?.owut === OWUT_UPGRADE_QUERY.owut;

// what Packages is opened for by Upgrade all: its upgrade question asked
export const UPGRADE_ALL_QUERY = { upgrade: 'all' } as const;
export const upgradeAllWanted = (query: Record<string, string> | undefined) => query?.upgrade === UPGRADE_ALL_QUERY.upgrade;

// upgradeAll: Upgrade all offered (the session may start a job)
export function sayUpgrades(notices: Notices, u: UpgradesSeen | undefined, upgradeAll: boolean): void {
	if (!u?.count) return notices.clear(ID.upgrades);
	notices.raise({
		id: ID.upgrades, tone: 'info', title: W.upgrades(u.count), lasts: 'until-dismissed', dismissKey: u.key,
		...(upgradeAll ? { detail: W.upgradesDetail } : {}),
		actions: [
			{ label: t('sewr.core.pages.title.packages', 'Packages'), go: { path: '/packages' } },
			...(upgradeAll ? [{ label: t('sewr.core.common.upgrade_all', 'Upgrade all'), go: { path: '/packages', query: { ...UPGRADE_ALL_QUERY } } }] : []),
		],
	});
}

// The firmware notices from sewr-app-owut's check, as LuCI's
// attendedsysupgrade offers them: nothing for a snapshot; a newer release
// on the branch; a newer series only when the board is in it (the check
// read its profiles.json); blocked when owut's checks would refuse. The
// opt-in (optIn: the session may write the setting; answer: Yes or No)
// while the setting was never set. upgrade: the session may upgrade by
// owut, so the new release's notice offers it (Firmware, which asks).
// a check failing this long after the last good one (three daily runs) is said
export const FIRMWARE_FAILING_S = 3 * 86400 - 3600;
// no good check this long, whatever the cause, is said
export const FIRMWARE_STALE_S = 7 * 86400;

// the check failing for days, or none good for a week (now: epoch seconds, the router's clock as near as the client has it)
function failingNotice(c: OwutCheck, now: number): NoticeInput | undefined {
	const day = (tv: number) => Math.floor(tv / 86400);
	const fw = { label: t('sewr.core.pages.title.firmware', 'Firmware'), go: { path: '/firmware' } };
	// failing since the last good run, or since the first failure (none good yet): three days of it
	const from = c.ran ?? c.failedSince;
	if (c.failed && c.failedAt !== undefined && from !== undefined && c.failedAt > (c.ran ?? 0) && c.failedAt - from >= FIRMWARE_FAILING_S) return {
		// keyed on when the failures began: a dismissal holds while they go on
		id: ID.failed, tone: 'warn', title: W.failed(c.failed), detail: W.failedDetail, lasts: 'until-dismissed', dismissKey: `firmware-failed:${day(c.failedSince ?? from)}`, actions: [fw],
	};
	if (c.ran !== undefined && now - c.ran > FIRMWARE_STALE_S) return {
		id: ID.failed, tone: 'warn', title: W.stale(day(now - c.ran)), detail: W.staleDetail, lasts: 'until-dismissed', dismissKey: `firmware-failed:stale-${day(c.ran)}`, actions: [fw],
	};
	return undefined;
}

export function firmwareNotices(fw: FirmwarePart | null | undefined, optIn: boolean, now = Date.now() / 1000, upgrade = false): NoticeInput[] {
	const out: NoticeInput[] = [];
	if (!fw) return out;
	if (fw.enabled === null && optIn) out.push({
		id: ID.optIn, tone: 'info', title: W.optIn, detail: W.optInDetail,
		actions: [{ label: protect('confirm', t('sewr.core.update-notices.yes', 'Yes')), run: 'yes' }, { label: protect('confirm', t('sewr.core.update-notices.no', 'No')), run: 'no' }],
	});
	const c = fw.check;
	if (!fw.enabled || !c) return out;
	const failing = failingNotice(c, now);
	if (failing) out.push(failing);
	if (!c.installed || c.snapshot) return out;
	const fwActions = (v: string) => [{ label: t('sewr.core.pages.title.firmware', 'Firmware'), go: { path: '/firmware' } }, { label: t('sewr.core.common.release_notes', 'Release notes'), href: releaseNotesUrl(v) }];
	if (c.newest && releaseNewer(c.newest, c.installed)) {
		// Upgrade: Firmware opened with owut's question asked, never one owut's checks would block
		const offer = upgrade && c.blocked === false;
		out.push({
			id: ID.firmware, tone: 'info', title: W.firmware(c.newest),
			detail: `${c.reinstall?.length ? `${W.reinstall(c.reinstall.map(e => e.name))} ` : ''}${W.notes(releaseNotesUrl(c.newest))}`,
			lasts: 'until-dismissed', dismissKey: `firmware:${c.newest}`,
			actions: [...(offer ? [{ label: W.upgrade, go: { path: '/firmware', query: { ...OWUT_UPGRADE_QUERY } } }] : []), ...fwActions(c.newest)],
		});
		if (c.blocked) out.push({
			id: ID.blocked, tone: 'warn', title: W.blocked(c.newest), detail: W.blockedDetail(c.missing ?? []),
			lasts: 'until-dismissed', dismissKey: `firmware-blocked:${c.newest}`, actions: [{ label: t('sewr.core.pages.title.firmware', 'Firmware'), go: { path: '/firmware' } }],
		});
	}
	const s = c.series;
	if (s?.board === true && releaseNewer(s.version, c.installed) && s.version !== c.newest) out.push({
		id: ID.series, tone: 'info', title: W.series(s.version), detail: `${W.seriesDetail} ${W.notes(releaseNotesUrl(s.version))}`,
		lasts: 'until-dismissed', dismissKey: `firmware:${s.version}`, actions: fwActions(s.version),
	});
	return out;
}

// raises those firmwareNotices gives and clears the others; answer: the
// opt-in's Yes or No (the setting's write); upgrade: owut's offered; now:
// the router's clock, which the check's times are by (the client's, a
// stand-in, only without it: an older sewr)
export function sayFirmware(notices: Notices, fw: FirmwarePart | null | undefined, optIn: boolean, answer?: (yes: boolean) => void, upgrade = false, now?: number): void {
	const raised = firmwareNotices(fw, optIn && !!answer, now ?? Date.now() / 1000, upgrade);
	for (const n of raised) notices.raise(n, n.id === ID.optIn && answer ? (name: string) => answer(name === 'yes') : undefined);
	for (const id of [ID.firmware, ID.series, ID.blocked, ID.optIn, ID.failed]) if (!raised.some(n => n.id === id)) notices.clear(id);
}

// the opt-in's write: sewr-app-owut's call, saved at once (no staging)
export const setFirmwareCheck = (ubus: Ubus, on: boolean) => ubus.call<Json>('owut-sewr', 'set_check', { enabled: on });

// --- sewr settings' switch for the same setting

export const FIRMWARE_CHECK_WORDS = {
	get title() { return t('sewr.core.update-notices.firmware_check_words.title', 'Firmware check'); },
	get about() { return aside('explain', t('sewr.core.update-notices.firmware_check_words.explain.about', 'For the whole router: once a day it asks OpenWrt\'s servers (owut, at low priority) whether a newer release has this board, and the notices say so. LuCI\'s attendedsysupgrade shares the setting.')); },
	get on() { return protect('state', t('sewr.core.update-notices.firmware_check_words.on', 'On: the router checks once a day.')); },
	get off() { return protect('state', t('sewr.core.update-notices.firmware_check_words.off', 'Off: the router doesn\'t check.')); },
	get unset() { return protect('state', t('sewr.core.update-notices.firmware_check_words.unset', 'Not set yet: the router doesn\'t check.')); },
	get turnOn() { return t('sewr.core.common.turn_on', 'Turn on'); },
	get turnOff() { return t('sewr.core.common.turn_off', 'Turn off'); },
	get turnedOn() { return protect('state', t('sewr.core.update-notices.firmware_check_words.turned_on', 'Turned on: the first check has started.')); },
	get turnedOnLater() { return protect('state', t('sewr.core.update-notices.firmware_check_words.turned_on_later', 'Turned on: the first check runs with the daily one.')); },
	get turnedOff() { return protect('state', t('sewr.core.update-notices.firmware_check_words.turned_off', 'Turned off.')); },
	get unsupported() { return protect('error', t('sewr.core.update-notices.firmware_check_words.unsupported', 'The router can\'t run the check (owut or its tools are missing): nothing was changed.')); },
};

// what sewr settings says of the daily check (enabled: owut-sewr status's),
// and the switch where the session may write it
export function firmwareCheckSetting(enabled: boolean | null, mayChange: boolean): { text: string; action?: { label: string; on: boolean } } {
	const F = FIRMWARE_CHECK_WORDS;
	const text = enabled === true ? F.on : enabled === false ? F.off : F.unset;
	return { text, ...(mayChange ? { action: enabled ? { label: F.turnOff, on: false } : { label: F.turnOn, on: true } } : {}) };
}

// the switch's write (setFirmwareCheck): what came of it, ok or not; a
// gone session thrown
export async function changeFirmwareCheck(ubus: Ubus, on: boolean): Promise<{ ok: boolean; text: string }> {
	const F = FIRMWARE_CHECK_WORDS;
	try {
		const r = await setFirmwareCheck(ubus, on);
		return { ok: true, text: !on ? F.turnedOff : r?.started === false ? F.turnedOnLater : F.turnedOn };
	} catch (e) {
		if (isSessionGone(e)) throw e;
		return { ok: false, text: e instanceof UbusError && e.hasStatus(UbusStatus.NOT_SUPPORTED) ? F.unsupported : W.optInFailed };
	}
}
