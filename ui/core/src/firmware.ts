// Firmware upgrade: upload an image, check it, flash it with or without
// the settings (with the installed packages' list, -k, and without
// unchanged files, -u), or with another router's settings backup (-f,
// firmware-config.ts uploads and checks it), through the sewr-firmware rpcd plugin (../../../packages/sewr/
// root/usr/share/rpcd/ucode/sewr-firmware). The image goes in chunks
// (the client's upload.ts); the check is procd's validate_firmware_image with the
// image's sha256 and md5; the upgrade is sysupgrade, which the plugin
// starts only for an upload checked since its last chunk, with the
// router's name, after checking the image once more.
//
// The plugin checks everything here again; these checks are for saying
// what's wrong before sending.

import { refusal, sourceSize, Ubus, UbusError, UbusStatus, uploadChunks, type UploadInfo, uploadInfoFrom, uploadLimits, type UploadOptions, type UploadSource, type UploadState } from './client.ts';
import { pathsText } from './backup.ts';
import { PageError } from './errors.ts';
import { firmwareError } from './firmware-common.ts';
import { sha256, toHex } from './sha256.ts';
import { atMost, uploadFailed } from './upload.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';
import { sentences } from './sentences.ts';
import { fixed } from './intl.ts';

export class FirmwareError extends PageError {}

// an upgrade refused without the router's check gone: busy, a name it
// doesn't take, or a choice the check rules out (refused before asking);
// upgrading: one is under way already
export class UpgradeRefused extends FirmwareError {
	readonly why: 'busy' | 'name' | 'choice' | 'upgrading';

	constructor(message: string, why: UpgradeRefused['why']) {
		super(message);
		this.why = why;
	}
}

// the settings backup's check no longer holds (config_unchecked, not_kept):
// check it again; outside: its files outside /etc aren't the ones confirmed
export class ConfigRecheckError extends FirmwareError {}
export class ConfigOutsideError extends ConfigRecheckError {}

export const mib = (n: number) => `${fixed((n / 1048576), 1)} MiB`;
export const BUSY = () => protect('error', t('sewr.core.firmware.busy', 'The router is busy checking the image: try again in a moment'));
export const UPGRADING = () => protect('error', t('sewr.core.firmware.upgrading', 'An upgrade is under way: the router is about to restart'));
export const CONFIG_GONE = () => protect('error', t('sewr.core.firmware.config_gone', 'The settings backup isn\'t on the router any more (another upload replaced it, or it was unused for 10 minutes): upload it again'));
const GONE = () => protect('error', t('sewr.core.firmware.gone', 'The image isn\'t on the router any more (another upload replaced it, or it was unused for 10 minutes): upload the image again'));

// the refusals every method that acts can answer instead of doing what it
// does: upgrading (checked first), busy
function refused(r: any): void {
	if (refusal(r) === 'upgrading') throw new FirmwareError(UPGRADING());
	if (refusal(r) === 'busy') throw new FirmwareError(BUSY());
}

const goneError = (e: unknown) => (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND) ? new FirmwareError(GONE()) : e);

// --- what the router says first

// info's (the router) and upload_info's (the image there is, the limits,
// the RAM: /tmp is RAM) together
export interface FirmwareInfo extends UploadInfo {
	hostname: string;       // what the user types to confirm
	supported: boolean;     // sysupgrade is there
	upgrading: boolean;     // an upgrade started (from another tab)
	now?: number;           // the router's clock as it answered (epoch s)
	packages: boolean;      // sysupgrade -k can run (a package database)
	rom: boolean;           // sysupgrade -u can (/rom is there)
	config?: ConfigUploadInfo; // the settings backup's upload; absent: an older router, no -f
}

// upload_info's config: the settings backup's limit and the upload there is
export interface ConfigUploadInfo {
	max: number;
	upload?: UploadState;
	otherUpload: boolean;
	otherUploadSize?: number;
}

export async function loadFirmwareInfo(ubus: Ubus): Promise<FirmwareInfo> {
	const [r, u] = await Promise.all([ubus.call<any>('sewr-firmware', 'info'), ubus.call<any>('sewr-firmware', 'upload_info')]);
	const c = u?.config && typeof u.config === 'object' ? uploadInfoFrom(u.config) : undefined;
	return {
		...uploadInfoFrom(u),
		hostname: typeof r?.hostname === 'string' ? r.hostname : '',
		supported: r?.supported === true,
		upgrading: r?.upgrading === true,
		...(typeof r?.now === 'number' ? { now: r.now } : {}),
		packages: r?.packages === true,
		rom: r?.rom === true,
		...(c ? { config: { max: c.max, ...(c.upload ? { upload: c.upload } : {}), otherUpload: c.otherUpload, ...(c.otherUploadSize !== undefined ? { otherUploadSize: c.otherUploadSize } : {}) } } : {}),
	};
}

// What's wrong with an image of size bytes; undefined if it may be one.
// With info: over the router's limit, or more than the RAM it has free.
// The image an upload replaces is dropped before the router's own check,
// so its RAM counts as free; another session's (its size not said) leaves
// that check to the router.
export function imageError(size: number, info?: FirmwareInfo): string | undefined {
	if (!size) return t('sewr.core.common.file_empty', 'The file is empty');
	if (info?.max && size > info.max) return t('sewr.core.firmware.too_big_for_a_firmware', '{max, select, none {Too big for a firmware image} other {Too big for a firmware image (at most {max})}}', { max: atMost(info.max) });
	// the image an upload replaces is dropped first: its RAM counts as free
	const replaced = info?.otherUpload ? info.otherUploadSize : info?.upload?.received ?? 0;
	const free = info?.memAvailable === undefined || replaced === undefined ? undefined : info.memAvailable + replaced;
	if (free !== undefined && free - size < info!.reserve) {
		return `${t('sewr.core.firmware.the_router_doesn_t_have', 'The router doesn\'t have the RAM for this image: it\'s kept in /tmp (RAM) until the upgrade, which needs {mib} besides;', { mib: mib(info!.reserve) })} `
			+ t('sewr.core.firmware.fit_now_stop_services_or', '{mib} fit now. Stop services or remove files in /tmp, or upgrade over SSH.', { mib: mib(Math.max(0, free - info!.reserve)) });
	}
	return undefined;
}

// A note for a file name that looks like the wrong kind of image (the
// check decides; this only says it early)
export function imageNameHint(name: string): string | undefined {
	const n = name.toLowerCase();
	if (/(^|[-_.])factory([-_.]|$)/.test(n)) return t('sewr.core.firmware.this_looks_like_a_factory', 'This looks like a factory image, made for installing OpenWrt over the vendor\'s firmware. An upgrade takes the "sysupgrade" image.');
	if (n.includes('initramfs')) return t('sewr.core.firmware.this_looks_like_an_initramfs', 'This looks like an initramfs image, which runs from RAM and isn\'t installed. An upgrade takes the "sysupgrade" image.');
	if (/^backup-.*\.tar\.gz$/.test(n) || /\.tar\.gz$/.test(n) && !n.includes('sysupgrade')) return t('sewr.core.firmware.this_looks_like_a_configuration', 'This looks like a settings backup, not a firmware image: restore backups on the Backup page.');
	return undefined;
}

// --- uploading

// Uploads the image in chunks (the first says its size, for the router's
// RAM check): its id on the router, for checkFirmware and startUpgrade.
// bytes: in memory, or read a chunk at a time (the client's upload.ts). limits: the
// router's (loadFirmwareInfo's); not given, they're asked first.
export async function uploadFirmware(ubus: Ubus, bytes: UploadSource, o: Pick<UploadOptions, 'progress' | 'signal' | 'onId' | 'limits'> = {}): Promise<string> {
	const size = sourceSize(bytes);
	const bad = imageError(size);
	if (bad) throw new FirmwareError(bad);
	return uploadChunks(ubus, 'sewr-firmware', 'upload', bytes, {
		...o,
		limits: o.limits ?? await uploadLimits(ubus, 'sewr-firmware'),
		failed: uploadFailed(why => new FirmwareError(why), 'image', true),
		refused: r => {
			refused(r);
			const no = refusal(r);
			if (no === 'too_big') throw new FirmwareError(t('sewr.core.upload.too_big', '{max, select, none {Too big for the router} other {Too big for the router (at most {max})}}', { max: atMost(Number(r.max) || 0) }));
			if (no === 'no_room' && r.tmp) {
				throw new FirmwareError(t('sewr.core.firmware.and_the_upgrade_besides_remove', '/tmp (RAM) hasn\'t the room for the image: {free} free, the image needs {needed} and the upgrade {reserve} besides. Remove files in /tmp, or upgrade over SSH.', { free: mib(Number(r.available) || 0), needed: mib(Number(r.needed) || 0), reserve: mib(Number(r.reserve) || 0) }));
			}
			if (no === 'no_room') {
				throw new FirmwareError(t('sewr.core.firmware.and_the_upgrade_besides_the', 'The router ran out of RAM for the image: {free} free, the rest of the image needs {needed} and the upgrade {reserve} besides. The upload was removed.', { free: mib(Number(r.available) || 0), needed: mib(Number(r.needed) || 0), reserve: mib(Number(r.reserve) || 0) }));
			}
			if (no) throw new FirmwareError(t('sewr.core.firmware.the_router_refused_the_upload', 'The router refused the upload ({no})', { no }));
		},
	});
}

export async function discardFirmware(ubus: Ubus, id: string): Promise<void> {
	let r: any;
	try {
		r = await ubus.call('sewr-firmware', 'discard', { id });
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) return;
		throw e;
	}
	refused(r);
	if (refusal(r)) throw new FirmwareError(t('sewr.core.firmware.the_router_refused_to_remove', 'The router refused to remove the image ({refusal})', { refusal: refusal(r) }));
}

// --- checking

export interface FirmwareTest {
	name: string;   // as the router says it (fwtool_device_match)
	label: string;  // in words, where known
	passed: boolean;
}

export interface FirmwareCheck {
	size: number;
	sha256: string;
	md5?: string;
	valid: boolean;       // every check passed
	forceable: boolean;   // flashing it anyway is possible (with force)
	allowBackup: boolean; // the settings can be kept
	tests: FirmwareTest[];
	messages: string;     // what the checks printed
}

const TEST_LABELS: Record<string, string> = {
	get fwtool_signature() { return t('sewr.core.firmware.test_labels.fwtool_signature', 'Signature (fwtool)'); },
	get fwtool_device_match() { return t('sewr.core.firmware.test_labels.fwtool_device_match', 'Made for this device (fwtool)'); },
};

export async function checkFirmware(ubus: Ubus, id: string): Promise<FirmwareCheck> {
	let r: any;
	try {
		r = await ubus.with({ timeoutMs: 45_000 }).call('sewr-firmware', 'check_upload', { id });
	} catch (e) {
		throw goneError(e);
	}
	refused(r);
	if (refusal(r) === 'incomplete') throw new FirmwareError(t('sewr.core.firmware.the_upload_is_incomplete_of', 'The upload is incomplete ({received} of {size} bytes): upload the image again', { received: r.received, size: r.size }));
	if (refusal(r)) throw new FirmwareError(t('sewr.core.firmware.the_router_refused_to_check', 'The router refused to check the image ({refusal})', { refusal: refusal(r) }));
	if (typeof r?.valid !== 'boolean' || typeof r?.forceable !== 'boolean' || typeof r?.sha256 !== 'string') throw new FirmwareError(t('sewr.core.firmware.the_router_didn_t_check', 'The router didn\'t check the image'));
	const tests = (Array.isArray(r.tests) ? r.tests : []).filter((tv: any) => typeof tv?.name === 'string' && typeof tv.passed === 'boolean')
		.map((tv: { name: string; passed: boolean }): FirmwareTest => ({ name: tv.name, label: TEST_LABELS[tv.name] ?? tv.name, passed: tv.passed }));
	return {
		size: Number(r.size) || 0, sha256: r.sha256, ...(typeof r.md5 === 'string' ? { md5: r.md5 } : {}),
		valid: r.valid, forceable: r.forceable, allowBackup: r.allow_backup !== false, tests, messages: typeof r.messages === 'string' ? r.messages : '',
	};
}

// --- the choice and the upgrade

export interface UpgradeChoice {
	keep: boolean;       // keep the settings
	force: boolean;      // flash an image that failed the checks
	packages?: boolean;  // with keep: the installed packages' list in the kept settings (-k)
	unchanged?: boolean; // with keep: leave out kept files that are the same as in /rom (-u)
	// instead of keep: another router's settings backup (-f), checked
	// (firmware-config.ts), with its files outside /etc nothing covers, as
	// confirmed (its check's outside paths)
	config?: { id: string; outside: readonly string[] };
}

// What the check allows: keep offered, force needed (and offered), or
// nothing to flash at all (blocked); with the router's info, the options
// that go with keep (packages: -k, unchanged: -u) and a settings backup
// instead (config), each only where the image takes a backup.
export function upgradeOptions(c: FirmwareCheck, info?: Pick<FirmwareInfo, 'packages' | 'rom' | 'config'>): { keep: boolean; force: boolean; blocked: boolean; packages: boolean; unchanged: boolean; config: boolean } {
	return {
		keep: c.allowBackup, force: !c.valid && c.forceable, blocked: !c.valid && !c.forceable,
		packages: c.allowBackup && !!info?.packages, unchanged: c.allowBackup && !!info?.rom, config: c.allowBackup && !!info?.config,
	};
}

const NO_KEEP = () => protect('error', t('sewr.core.firmware.no_keep', 'This image says the settings can\'t be kept across the upgrade (they don\'t fit its new configuration format): upgrade without keeping them'));
const NO_CONFIG = () => protect('error', t('sewr.core.firmware.no_config', 'This image takes no settings across the upgrade (their format changed), so not a settings backup either: upgrade without one'));
const NO_PACKAGES = () => protect('error', t('sewr.core.firmware.no_packages', 'This router has no package database (apk\'s or opkg\'s), so the list of installed packages can\'t be kept: sysupgrade -k would fail'));
const NO_ROM = () => protect('error', t('sewr.core.firmware.no_rom', 'This router has no /rom to compare files with, so unchanged files can\'t be left out: sysupgrade -u would stop at once'));
const FAILED = () => protect('error', t('sewr.core.firmware.failed', 'The image failed the checks: it may not be for this router, or it may be damaged.'));

// What's wrong with a choice for the check; undefined if the router
// would go ahead (the plugin's rules). info: the router's (what -k and -u
// need), where known.
export function choiceError(c: FirmwareCheck, choice: UpgradeChoice, info?: Pick<FirmwareInfo, 'packages' | 'rom'>): string | undefined {
	if ((choice.packages || choice.unchanged) && !choice.keep) return t('sewr.core.firmware.options_need_keep', 'The list of installed packages and leaving out unchanged files go with keeping the settings');
	if (choice.config && choice.keep) return t('sewr.core.firmware.keep_or_config', 'Keep this router\'s settings or take a settings backup\'s, not both');
	if (choice.config && !c.allowBackup) return NO_CONFIG();
	if (choice.keep && !c.allowBackup) return NO_KEEP();
	if (choice.packages && info && !info.packages) return NO_PACKAGES();
	if (choice.unchanged && info && !info.rom) return NO_ROM();
	if (choice.force && c.valid) return t('sewr.core.firmware.force_isn_t_needed_the', 'Force isn\'t needed: the image passed the checks');
	if (choice.force && !c.forceable) return t('sewr.core.firmware.this_image_can_t_be', 'This image can\'t be flashed, not even by force');
	if (!c.valid && !choice.force) return FAILED();
	return undefined;
}

// Starts the upgrade of upload id (checked as c), given the router's name
// (the user typed it): 'started' once the router said so (since: when, by
// its clock, where the plugin says), 'unknown' when no answer came (the
// router may be upgrading already: ask loadUpgradeStatus). Throws
// FirmwareError when it refused.
export async function startUpgrade(ubus: Ubus, id: string, hostname: string, c: FirmwareCheck, choice: UpgradeChoice): Promise<{ answer: 'started' | 'unknown'; since?: number; now?: number; config?: boolean }> {
	if (!hostname) throw new UpgradeRefused(t('sewr.core.common.confirm_needs_name', 'Can\'t confirm without the router\'s name'), 'name');
	const bad = choiceError(c, choice);
	if (bad) throw new UpgradeRefused(bad, 'choice');
	const cfg = choice.config;
	const args = {
		id, hostname, keep: choice.keep, force: choice.force,
		...(choice.packages ? { packages: true } : {}), ...(choice.unchanged ? { unchanged: true } : {}),
		...(cfg ? { config: cfg.id, ...(cfg.outside.length ? { outside: [...cfg.outside] } : {}) } : {}),
	};
	let r: any;
	try {
		r = await ubus.with({ timeoutMs: 45_000 }).call('sewr-firmware', 'upgrade', args);
	} catch (e) {
		// TIMEOUT (rpcd's 30 s) is uncertain: it may be upgrading
		if (e instanceof UbusError && (e.unreachable || e.hasStatus(UbusStatus.TIMEOUT))) return { answer: 'unknown' };
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_SUPPORTED)) throw new FirmwareError(t('sewr.core.firmware.can_t_upgrade', 'Can\'t upgrade: {error}', { error: firmwareError(e) }));
		throw goneError(e);
	}
	const no = refusal(r);
	if (no === 'upgrading') throw new UpgradeRefused(t('sewr.core.firmware.an_upgrade_is_already_under', 'An upgrade is already under way (another tab or session started it)'), 'upgrading');
	if (no === 'busy') throw new UpgradeRefused(BUSY(), 'busy');
	if (no === 'hostname') throw new UpgradeRefused(t('sewr.core.common.not_router_name', 'That isn\'t the router\'s name'), 'name');
	if (no === 'image_changed') throw new FirmwareError(t('sewr.core.firmware.the_image_on_the_router', 'The image on the router changed since it was checked: check it again before upgrading'));
	if (no === 'unchecked') throw new FirmwareError(t('sewr.core.firmware.the_router_hasn_t_checked', 'The router hasn\'t checked this image since its last part arrived: check it again'));
	if (no === 'no_backup') throw new FirmwareError(NO_KEEP());
	if (no === 'force_refused') throw new FirmwareError(t('sewr.core.firmware.the_router_refused_to_force', 'The router refused to force this image (it passed the checks, or it can\'t be forced)'));
	// the router's own word on force, which the page's check may not have had
	if (no === 'invalid') throw new FirmwareError(sentences(FAILED(), r.forceable === true ? t('sewr.core.firmware.it_can_be_flashed_only', 'It can be flashed only with force.') : t('sewr.core.firmware.it_can_t_be_flashed', 'It can\'t be flashed, not even with force.')));
	if (no === 'timeout') throw new FirmwareError(t('sewr.core.firmware.the_router_couldn_t_check', 'The router couldn\'t check the image again in time, so nothing was flashed: try again'));
	if (no === 'no_packages') throw new FirmwareError(NO_PACKAGES());
	if (no === 'no_rom') throw new FirmwareError(NO_ROM());
	if (no === 'config_gone') throw new ConfigRecheckError(CONFIG_GONE());
	if (no === 'config_unchecked') throw new ConfigRecheckError(t('sewr.core.firmware.config_unchecked', 'The router hasn\'t checked this settings backup (or what it checked changed since, such as a symlink on the router): check it again'));
	if (no === 'not_kept') {
		const paths: string[] = Array.isArray(r.paths) ? r.paths.filter((p: any) => typeof p === 'string') : [];
		throw new ConfigRecheckError(t('sewr.core.firmware.config_not_kept', 'Files kept changed since the check and no longer lists {paths}: nothing was flashed. Check the settings backup again.', { paths: pathsText(paths) }));
	}
	if (no === 'outside') {
		const paths: string[] = Array.isArray(r.paths) ? r.paths.filter((p: any) => typeof p === 'string') : [];
		throw new ConfigOutsideError(t('sewr.core.firmware.config_outside', '{count, plural, =0 {The settings backup\'s files outside /etc aren\'t the ones confirmed (it has none now): nothing was flashed.} one {The settings backup\'s files outside /etc aren\'t the ones confirmed (it has one: {paths}): nothing was flashed.} other {The settings backup\'s files outside /etc aren\'t the ones confirmed (it has #: {paths}): nothing was flashed.}}', { count: paths.length, paths: pathsText(paths) }));
	}
	if (no) throw new FirmwareError(t('sewr.core.firmware.the_router_refused_the_upgrade', 'The router refused the upgrade ({no})', { no }));
	if (r?.started === true) return { answer: 'started', ...(typeof r.since === 'number' ? { since: r.since } : {}), ...(typeof r.now === 'number' ? { now: r.now } : {}), ...(typeof r.config === 'boolean' ? { config: r.config } : {}) };
	if (r?.failed) throw new FirmwareError((r.output ? t('sewr.core.firmware.sysupgrade_stopped_output', 'sysupgrade stopped before flashing anything: {output}. The router keeps running the current firmware.', { output: r.output }) : t('sewr.core.firmware.sysupgrade_stopped_before_flashing_anyth', 'sysupgrade stopped before flashing anything. The router keeps running the current firmware.')));
	throw new FirmwareError(t('sewr.core.firmware.the_router_didn_t_start', 'The router didn\'t start the upgrade'));
}

// times are the router's (s since 1970), where the plugin says them
export interface UpgradeStatus {
	upgrading: boolean;
	keep?: boolean;
	config?: boolean; // with a settings backup
	lan?: string;     // that backup's LAN address, where it says one
	since?: number; // when the upgrade under way started
	now?: number;   // the router's time as it answered
	failed?: { code: number; output: string; since?: number }; // sysupgrade stopped with an error (since: that attempt's start)
}

// What an error while the router upgrades means: gone (no answer: it's
// flashing or restarting), no-ubus (a web server answers, but not /ubus:
// a 404, or something that isn't JSON), session-gone (it restarted: sign
// in again), no-plugin (the session is there but sewr-firmware isn't).
export function waitState(e: unknown): 'gone' | 'no-ubus' | 'session-gone' | 'no-plugin' {
	if (!(e instanceof UbusError)) return 'gone';
	if (e.accessDenied) return 'session-gone';
	if ((e.kind === 'http' && e.code === 404) || (e.kind === 'protocol' && !e.object)) return 'no-ubus';
	if (e.notFound) return 'no-plugin';
	return 'gone';
}

export async function loadUpgradeStatus(ubus: Ubus): Promise<UpgradeStatus> {
	const r = await ubus.call<any>('sewr-firmware', 'status');
	const f = r?.failed;
	return {
		upgrading: r?.upgrading === true,
		...(typeof r?.keep === 'boolean' ? { keep: r.keep } : {}),
		...(typeof r?.config === 'boolean' ? { config: r.config } : {}),
		...(typeof r?.lan === 'string' && r.lan ? { lan: r.lan } : {}),
		...(r?.upgrading === true && typeof r.since === 'number' ? { since: r.since } : {}),
		...(typeof r?.now === 'number' ? { now: r.now } : {}),
		...(f ? { failed: { code: Number(f.code) || 0, output: String(f.output ?? ''), ...(typeof f.since === 'number' ? { since: f.since } : {}) } } : {}),
	};
}

// --- hashes

export const sha256Hex = (bytes: Uint8Array) => toHex(sha256(bytes));

// A sha256 as pasted from a download page: the hash alone, a sha256sums
// line ("hash *file") or "sha256:hash"; lower case, or undefined.
export function expectedHash(text: string): string | undefined {
	const m = /^\s*(?:sha256:)?([0-9a-fA-F]{64})(?:\s+\*?\S+)?\s*$/.exec(text);
	return m ? m[1].toLowerCase() : undefined;
}
