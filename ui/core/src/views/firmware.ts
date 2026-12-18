// Firmware as both clients show it: an image uploaded (from memory or read
// a chunk at a time) and checked, its hashes (the file's, the router's, one
// pasted from the download page), keeping the settings (with the installed
// packages' list, -k, and without unchanged files, -u) or flashing with
// another router's settings backup instead (uploaded and checked beside
// the image, -f), forcing an image that failed the checks (asked on its
// own first), flashing it with the router's name typed (asked, and only
// what was asked: flashAsked), and waiting for the router through the
// reboot (at the backup's LAN address too, where it has another).
// FirmwareUpgrade and UpgradeWatch hold what the pages do beyond their
// layout; the words are here for both.

import {
	checkFirmware, choiceError, CONFIG_GONE, ConfigRecheckError, discardFirmware, expectedHash, type FirmwareCheck, type FirmwareInfo, type FirmwareTest, imageError, loadUpgradeStatus, startUpgrade, type UpgradeChoice, type UpgradeStatus, upgradeOptions, UpgradeRefused, uploadFirmware, waitState,
} from '../firmware.ts';
import { firmwareError } from '../firmware-common.ts';
import { archiveProblem, pathsText } from '../backup.ts';
import { checkConfig, type ConfigCheck, CONFIG_MAX, configError, discardConfig, OTHER_ROUTER_NOTE, settingsNotes, uploadConfig } from '../firmware-config.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import { isSessionGone, Store, type Ubus, UploadCancelled, type UploadSource, type UploadState } from '../client.ts';
import { sizeText } from '../format.ts';
import { type BackupFile, keptText, nameTyped } from './backup.ts';
import { around, type Client } from './common.ts';
import { earlierText, otherText, UPLOAD_CANCELLED, uploadingText } from './earlier-upload.ts';
import { DEFAULT_ADDRESS } from './restart.ts';
import { t } from '../i18n.ts';
import { aside, protect } from '../locale.ts';
import { sentences } from '../sentences.ts';

// --- words

export const FIRMWARE_INTRO = () => sentences(aside('advice', t('sewr.core.views.firmware.advice.firmware_intro', 'Download the "sysupgrade" image for this device and target from the OpenWrt firmware selector or downloads page.')), aside('explain', t('sewr.core.views.firmware.explain.image_checked_first', 'The router checks it before anything is flashed.')));
// the page's info failed to load, or to load again over what it showed
export const firmwareLoadErrorText = (error: string) => protect('error', t('sewr.core.views.firmware.cant_load_page', 'Can\'t load the firmware page: {error}', { error }));
export const firmwareRefreshErrorText = (error: string) => protect('error', t('sewr.core.views.firmware.cant_refresh_page', 'Can\'t refresh the page: {error}', { error }));
export const NO_SYSUPGRADE = () => protect('error', t('sewr.core.views.firmware.no_sysupgrade', 'This router has no sysupgrade (or its image checker): it can\'t be upgraded from here.'));
// the session may see the firmware page's facts but not upload or flash (sewr-firmware's read grant only)
export const FIRMWARE_READ_ONLY = () => t('sewr.core.views.firmware.firmware_read_only', 'Your account may see the firmware but not upload or flash an image (the sewr-firmware group\'s write grant).');
export const RAM_NOTE = () => aside('explain', t('sewr.core.views.firmware.explain.ram_note', 'an image is kept in RAM until the upgrade'));
export const imageHelp = (max: number) =>
	aside('explain', t('sewr.core.views.firmware.explain.image_help', 'A sysupgrade image, at most {mib} MiB. It\'s uploaded to the router\'s RAM and checked; nothing is flashed until you confirm.', { mib: Math.floor(max / 1048576) }));
// another session's image on the router (its size, where the plugin says it)
export const otherUploadText = (size?: number) => otherText('image', size);
export const earlierUploadText = (u: UploadState) => earlierText('image', u);

export const FIRMWARE_WORDS = {
	get image() { return t('sewr.core.views.firmware.firmware_words.image', 'Firmware image'); },
	get upload() { return t('sewr.core.common.upload_and_check', 'Upload and check'); },
	get reading() { return t('sewr.core.common.reading', 'Reading…'); },
	get checking() { return t('sewr.core.common.checking', 'Checking…'); },
	get cancel() { return t('sewr.core.common.cancel_upload', 'Cancel upload'); },
	get checkEarlier() { return t('sewr.core.views.firmware.check_image', 'Check it'); },
	get removeEarlier() { return t('sewr.core.views.firmware.remove_image', 'Remove it'); },
	get checkAgain() { return t('sewr.core.common.check_again', 'Check again'); },
	get remove() { return t('sewr.core.views.firmware.firmware_words.remove', 'Remove the image'); },
	get keep() { return t('sewr.core.views.firmware.firmware_words.keep', 'Keep settings'); },
	get force() { return t('sewr.core.views.firmware.firmware_words.force', 'Force…'); },
	get forceOff() { return t('sewr.core.views.firmware.firmware_words.force_off', 'Turn off force'); },
	get expected() { return t('sewr.core.views.firmware.firmware_words.expected', 'Compare with the download page\'s SHA-256 (optional)'); },
	get expectedPlaceholder() { return aside('hint', t('sewr.core.views.firmware.firmware_words.hint.expected_placeholder', 'sha256sums line or hash')); },
	get upgrade() { return t('sewr.core.common.upgrade_ellipsis', 'Upgrade…'); },
	get starting() { return t('sewr.core.common.starting', 'Starting…'); },
	get failedPrinted() { return t('sewr.core.views.firmware.firmware_words.failed_printed', 'What the checks printed'); },
	get heading() { return t('sewr.core.views.firmware.firmware_words.upgrade_heading', 'Upgrade'); },
	get flash() { return t('sewr.core.views.firmware.firmware_words.flash', 'Flash'); },
	// under keep (LuCI's "Include in backup a list of current installed packages", "Skip from backup files that are equal to those in /rom")
	get packages() { return t('sewr.core.common.include_package_list', 'Include the package list'); },
	get unchanged() { return t('sewr.core.views.firmware.firmware_words.skip_unchanged', 'Skip unchanged files'); },
	// instead of keep
	get useConfig() { return t('sewr.core.views.firmware.firmware_words.use_backup', 'Use a settings backup'); },
	get configFile() { return t('sewr.core.views.firmware.firmware_words.config_file', 'Settings backup'); },
	get removeConfig() { return t('sewr.core.views.firmware.firmware_words.remove_config', 'Remove the settings backup'); },
	// leaving the page while one uploads (the web's question)
	get leave() { return protect('warning', t('sewr.core.views.firmware.firmware_words.leave', 'An upload to the router is under way: leaving stops it, and its part on the router is removed.')); },
};

export const PACKAGES_HELP = () => aside('explain', t('sewr.core.views.firmware.explain.packages_help', 'Kept with the settings as /etc/backup/installed_packages.txt (sysupgrade -k), as LuCI\'s "Include in backup a list of current installed packages". The new firmware doesn\'t install them: the Backup page then offers the ones it lacks.'));
export const UNCHANGED_HELP = () => aside('explain', t('sewr.core.views.firmware.explain.unchanged_help', 'Kept files that are the same as the image\'s own (in /rom) are left out, so the new firmware\'s versions take their place (sysupgrade -u), as LuCI\'s "Skip from backup files that are equal to those in /rom".'));
export const USE_CONFIG_HELP = () => aside('explain', t('sewr.core.views.firmware.explain.use_config_help', 'The new firmware starts with the settings in a backup instead of this router\'s (sysupgrade -f): one made on another router, to move its setup here, or an older one of this router\'s.'));
// (the router's limit where its info says one, else CONFIG_MAX)
export const configFileHelp = (info?: Pick<FirmwareInfo, 'config'>) => aside('explain', t('sewr.core.views.firmware.explain.config_file_help', 'A .tar.gz made by sewr, LuCI or sysupgrade -b; at most {size}. It\'s uploaded beside the image and checked; nothing is flashed until you confirm.', { size: sizeText(info?.config?.max || CONFIG_MAX) }));
export const CONFIG_FIRST = () => protect('warning', t('sewr.core.views.firmware.config_first', 'Upload and check the settings backup first, or untick it.'));
export const earlierConfigText = (u: UploadState) => earlierText('file', u);
export const otherConfigText = (size?: number) => otherText('file', size);
// a settings backup that couldn't be uploaded or checked
export const configErrorText = (why: string) => t('sewr.core.views.firmware.couldn_t_check_the_settings', 'Couldn\'t check the settings backup: {why}', { why });

// a checked settings backup in a sentence (name: the file's, '' for one uploaded earlier)
export function configCheckedText(name: string, c: ConfigCheck): { text: string; bad: boolean } {
	const what = `${name || t('sewr.core.views.firmware.the_backup_uploaded_earlier', 'The settings backup uploaded earlier')} (${sizeText(c.size)})`;
	const problem = archiveProblem(c);
	return problem ? { text: `${what}: ${problem}`, bad: true }
		: { text: t('sewr.core.views.firmware.config_checked', '{what}: {count, plural, one {# file} other {# files}}. The new firmware starts with them, as they are.', { what, count: c.files.length }), bad: false };
}

// what the settings backup's check says of the router it came from: notes
// to show (warn: said strongly), and where the router comes back
export function configNotes(c: ConfigCheck, hostname: string): { text: string; warn?: boolean }[] {
	return c.settings ? settingsNotes(c.settings, hostname) : [];
}

// an upload that didn't go through (the client's file couldn't be read, too)
export const uploadImageErrorText = (why: string) => t('sewr.core.views.firmware.couldn_t_upload_the_image', 'Couldn\'t upload the image: {why}', { why });
// without the backup grants: where to make one first (link: the Backup page's words, a link on the web)
// the sentence around its link: before, the link's text, after
export const BACKUP_ELSEWHERE = () => around(link => protect('warning', t('sewr.core.views.firmware.backup_elsewhere', 'Download a settings backup first on the {link} (if this account may).', { link })), t('sewr.core.views.firmware.backup_page', 'Backup page'));

export { uploadingText };

// the address a settings backup's router comes back at, where it isn't the
// one the client has (here: its host name): undefined if it's the same, or
// the backup says none
export function backAt(lan: string | undefined, here: string): string | undefined {
	if (!lan || lan === here.replace(/^\[|\]$/g, '')) return undefined;
	return `http://${lan}/`;
}

// an address the client may ask whether anything answers at: a LAN's
// (RFC 1918), link-local or shared (100.64/10) IPv4 one, nothing on the
// internet
export function lanProbeable(lan: string): boolean {
	const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(lan);
	// (no octet with a leading zero: some readers take those as octal)
	if (!m || /(^|\.)0\d/.test(lan) || m.slice(1).some(n => Number(n) > 255)) return false;
	const [a, b] = [Number(m[1]), Number(m[2])];
	return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127);
}

// Where the router comes back after a flash with a settings backup, as the
// client has it: at (another address than here, the client's host), and
// whether the wait watches it there (an address it may ask, and not from a
// page served over https, which may not ask http)
export function lanWatch(started: Started, here: string, https = false): { at?: string; watched: boolean } {
	const lan = started.config?.lan;
	const at = started.config ? backAt(lan, here) : undefined;
	return { ...(at ? { at } : {}), watched: !!at && !!lan && !https && lanProbeable(lan) };
}

// what the wait starts from when the page didn't start the upgrade (the
// page loaded again while it runs): what the router says of it
// (undefined: it couldn't be read: unread, said so)
export const startedFromStatus = (s: Pick<UpgradeStatus, 'keep' | 'config' | 'lan'> | undefined, was: string): Started => (s ? {
	keep: s.keep ?? true, answer: 'unknown', was, ...(s.config ? { config: s.lan ? { lan: s.lan } : {} } : {}),
} : { keep: true, answer: 'unknown', was, unread: true });

export const keepHelp = (keep: boolean) => (keep
	? sentences(
		aside('explain', t('sewr.core.views.firmware.explain.settings_carry_over', 'The configuration (and the files listed under "Files kept" on the Backup page) carries over.')),
		protect('warning', t('sewr.core.views.firmware.packages_dont_carry_over', 'Installed packages don\'t carry over, sewr included: install them again after.')))
	: protect('warning', t('sewr.core.views.firmware.every_setting_is_erased_the', 'Every setting is erased: the router comes back as new, at its default address (usually 192.168.1.1), no root password, Wi-Fi off.')));
export const CANT_KEEP = () => protect('warning', t('sewr.core.views.firmware.cant_keep', 'This image can\'t keep the settings (their format changed): the router comes back as new, at its default address (usually 192.168.1.1), no root password, Wi-Fi off. Download a backup first to look things up later.'));
export const FORCE_OFFER = () => protect('warning', t('sewr.core.views.firmware.force_offer', 'An image that failed the checks can be flashed anyway ("force"), at the risk of a router that doesn\'t start.'));
export const FORCE_ON = () => protect('warning', t('sewr.core.views.firmware.force_on', 'Force is on: the image will be flashed although it failed the checks.'));
export const PASTED_UNREADABLE = () => protect('warning', t('sewr.core.views.firmware.pasted_unreadable', 'Clear the SHA-256 field, or paste a whole hash: the upgrade waits for it.'));
export const NOT_A_HASH = () => protect('error', t('sewr.core.views.firmware.not_a_hash', 'Not a SHA-256 (64 hex digits)'));

// what a sysupgrade leaves behind, said before and after
export const PACKAGES_GONE = () => protect('warning', t('sewr.core.views.firmware.packages_gone', 'A sysupgrade installs the image as it is: every package installed since (sewr itself included) is gone afterwards and has to be installed again (LuCI\'s Software page, or apk add over SSH).'));

// before flashing: a backup offered (keep: the settings are kept;
// config: a settings backup's replace them, ticked whether or not it's
// checked yet)
export const backupFirstText = (keep: boolean, config = false) => (config ? {
	title: t('sewr.core.views.firmware.download_a_backup_first', 'Download a backup first'),
	intro: protect('warning', t('sewr.core.views.firmware.replaced_by_backup', 'The settings are replaced by the settings backup\'s, none of this router\'s kept: a backup of them keeps them, to restore or look things up later.')),
} : {
	title: keep ? t('sewr.core.views.firmware.a_backup_first_recommended', 'A backup first (recommended)') : t('sewr.core.views.firmware.download_a_backup_first', 'Download a backup first'),
	intro: keep
		? protect('warning', t('sewr.core.views.firmware.if_the_upgrade_goes_wrong', 'If the upgrade goes wrong, a backup restores these settings (Backup page) after a reset or reinstall.'))
		: protect('warning', t('sewr.core.views.firmware.the_settings_are_erased_by', 'The settings are erased by this upgrade: a backup keeps them, to restore or look things up later.')),
});

// the router's verdict on the image, in a sentence (name: the file's, '' for one uploaded earlier)
export function verdictText(name: string, c: FirmwareCheck): { text: string; bad: boolean } {
	const what = `${name || t('sewr.core.views.firmware.the_image_uploaded_earlier', 'The image uploaded earlier')} (${sizeText(c.size)})`;
	if (c.valid) return { text: t('sewr.core.views.firmware.it_passed_the_router_s', '{what}: it passed the router\'s checks.', { what }), bad: false };
	if (upgradeOptions(c).blocked) return { text: t('sewr.core.views.firmware.it_failed_the_router_s', '{what}: it failed the router\'s checks and can\'t be flashed, not even by force.', { what }), bad: true };
	const failed = c.tests.filter(tv => !tv.passed);
	return {
		text: t('sewr.core.views.firmware.it_failed_the_routers', '{what}: it failed the router\'s checks: {checks}.', { what, checks: failed.length ? failed.map(tv => tv.label).join('; ')
			: t('sewr.core.views.firmware.the_target_s_own_image', 'the target\'s own image check (platform_check_image; what it printed is below, if anything)') }),
		bad: true,
	};
}

export const testText = (tv: FirmwareTest) => (tv.passed ? t('sewr.core.views.firmware.test_passed', 'passed: {check}', { check: tv.label }) : t('sewr.core.views.firmware.test_failed', 'failed: {check}', { check: tv.label }));

export function forceQuestion(failed: FirmwareTest[]) {
	return {
		ask: t('sewr.core.views.firmware.flash_an_image_that_failed', 'Flash an image that failed the router\'s checks?'),
		detail: `${t('sewr.core.views.firmware.these_failed', 'These failed: {parts}.', { parts: failed.length ? failed.map(tv => `${tv.name} (${tv.label})`).join(', ') : t('sewr.core.views.firmware.the_image_as_a_whole', 'the image as a whole (no test named)') })} `
			+ `${t('sewr.core.views.firmware.a_failed_device_check_usually', 'A failed device check usually means the image is for another device or another layout, and flashing it can leave the router')} `
			+ `${t('sewr.core.views.firmware.unable_to_start_until_it', 'unable to start, until it\'s recovered over a serial console or the vendor\'s recovery mode. Force only an image you know is meant')} `
			+ t('sewr.core.views.firmware.for_this_router_e_g', 'for this router (e.g. the device was renamed between releases, and its wiki page says to force).'),
		label: t('sewr.core.views.firmware.allow_force', 'Allow force'),
		strong: true,
	};
}

// config: the settings backup flashed with it (choice.config), its file's
// name and check, and this router's name; warn: what's said strongly
// (another router's settings), apart from the detail
export function upgradeQuestion(o: { name: string; choice: UpgradeChoice; staged: number; sha256: string; version: string; config?: { name: string; check: ConfigCheck; hostname: string } }) {
	const notes = o.config ? configNotes(o.config.check, o.config.hostname) : [];
	const settings = o.choice.config && o.config
		? [
			protect('warning', t('sewr.core.views.firmware.settings_from_backup', 'The router\'s settings are replaced by those in {name} (sysupgrade -f): none of its own are kept.', { name: o.config.name || t('sewr.core.views.firmware.the_settings_backup', 'the settings backup') })),
			o.config.check.kept.length ? ` ${keptText(o.config.check.kept)}` : '',
			o.config.check.outside.length ? ` ${t('sewr.core.views.firmware.flash_outside', '{count, plural, one {Outside /etc, not in Files kept: {paths}. The new firmware writes it too when it first starts.} other {Outside /etc, not in Files kept: {paths}. The new firmware writes them too when it first starts.}}', { count: o.config.check.outside.length, paths: pathsText(o.config.check.outside.map(f => f.path)) })}` : '',
			...notes.filter(n => !n.warn).map(n => ` ${n.text}`),
		].join('')
		: o.choice.keep
			? [
				t('sewr.core.views.firmware.the_settings_are_kept', 'The settings are kept.'),
				o.choice.packages ? ` ${t('sewr.core.views.firmware.with_package_list', 'The list of installed packages goes with them (sysupgrade -k).')}` : '',
				o.choice.unchanged ? ` ${t('sewr.core.views.firmware.without_unchanged', 'Kept files that are the same as in /rom are left out (sysupgrade -u).')}` : '',
			].join('')
			: protect('warning', t('sewr.core.views.firmware.every_setting_is_erased', 'Every setting is erased; the router comes back at its default address (usually 192.168.1.1).'));
	return {
		ask: t('sewr.core.views.firmware.flash_and_restart_the_router', 'Flash {image} and restart the router now?', { image: o.name || t('sewr.core.views.firmware.the_uploaded_image', 'the uploaded image') }),
		...(o.choice.config && o.config ? { warn: [...notes.filter(n => n.warn).map(n => n.text), OTHER_ROUTER_NOTE()] } : {}),
		detail: [
			settings,
			o.choice.force ? ` ${t('sewr.core.views.firmware.forced_it_failed_the_checks', 'Forced: it failed the checks.')}` : '',
			` ${t('sewr.core.views.firmware.the_router_stops_everything_writes', 'The router stops everything, writes the image and restarts: it\'s unreachable for a few minutes. Don\'t power it off meanwhile.')}`,
			o.staged ? ` ${t('sewr.core.common.unapplied_lost', 'Your unapplied changes are lost.')}` : '',
			` ${PACKAGES_GONE()}`,
			` ${protect('confirm', t('sewr.core.views.firmware.image_now', '(SHA-256 {hash}; now {version}.)', { hash: o.sha256, version: o.version || t('sewr.core.views.firmware.version_unknown', 'unknown') }))}`,
		].join(''),
		label: t('sewr.core.views.firmware.flash_and_restart', 'Flash and restart'),
		strong: true,
	};
}

// --- what the router runs

export interface FirmwareBoard {
	version: string;    // the release's description ('' unknown)
	device: string;     // the model ('' when it says none)
	boardName?: string; // the board's name, as the firmware selector has it
	target?: string;
}

export async function loadFirmwareBoard(ubus: Ubus): Promise<FirmwareBoard> {
	const b = await ubus.call<any>('system', 'board');
	return {
		version: String(b?.release?.description ?? ''),
		device: String(b?.model || b?.system || ''),
		...(b?.board_name ? { boardName: String(b.board_name) } : {}),
		...(b?.release?.target ? { target: String(b.release.target) } : {}),
	};
}

// the page's facts: what runs, on what, and the RAM an image is kept in
// (board: '…' until it's loaded); mono: a name as the router has it
export function firmwareFacts(board: FirmwareBoard | undefined, info: FirmwareInfo): { label: string; value: string; mono?: true; note?: string; noteMono?: true }[] {
	return [
		{ label: t('sewr.core.views.firmware.running', 'Running'), value: board?.version || '…' },
		{ label: t('sewr.core.views.firmware.board_device', 'Device'), value: board ? board.device || t('sewr.core.views.firmware.device_unknown', 'unknown') : '…', ...(board?.boardName ? { note: board.boardName, noteMono: true as const } : {}) },
		...(board?.target ? [{ label: t('sewr.core.views.firmware.board_target', 'Target'), value: board.target, mono: true as const }] : []),
		...(info.memAvailable !== undefined ? [{ label: t('sewr.core.views.firmware.ram_free', 'RAM free'), value: sizeText(info.memAvailable), note: RAM_NOTE() }] : []),
	];
}

// --- the image, its check and the choice

export interface Uploaded {
	id: string;
	name: string;       // the file's, or '' (uploaded earlier, in another visit)
	size: number;
	localHash?: string; // the sha256 of what was sent from the file chosen
}

// what started: keep (settings kept), whether the router said so, and the
// version before; which attempt: since (when, by the router's clock, as
// it answered), or asked (when it was asked, Date.now(), with no answer);
// by: owut's upgrade (views/firmware-owut.ts), not an image uploaded here:
// sewr-firmware's status knows nothing of it, and the packages come back;
// config: flashed with a settings backup (lan: its LAN address, where it
// says one)
export interface Started {
	keep: boolean;
	answer: 'started' | 'unknown';
	was: string;
	since?: number;
	asked?: number;
	by?: 'owut';
	config?: { lan?: string };
	unread?: true; // what it kept couldn't be read (the page loaded again while it runs)
}

// An image file as the client has it: its name and size, and opening it
// (the client reads it: in memory, or a chunk at a time), which gives what
// to send, once sent the sha256 of what was (the client hashes it), and
// what lets go of the file (once the upload is over, however it ended).
export interface ImageFile {
	name: string;
	size: number;
	open: () => Promise<{ data: UploadSource; hash: () => Promise<string | undefined>; close?: () => Promise<void> }>;
}

export type FirmwarePhase = 'idle' | 'reading' | 'uploading' | 'checking' | 'starting' | 'removing';

// the settings backup flashed instead of keeping the settings: uploaded
// (uploaded: its id, the file's name or '' for an earlier visit's) and
// checked
export interface ConfigUploadState {
	phase: 'idle' | 'uploading' | 'checking' | 'removing';
	progress: number;
	total: number;
	uploaded?: { id: string; name: string; size: number };
	checked?: ConfigCheck;
	error?: string;
}

export interface FirmwareState {
	phase: FirmwarePhase;
	progress: number; // bytes sent
	total: number;    // bytes of the image being sent
	uploaded?: Uploaded;
	checked?: FirmwareCheck;
	error?: string;
	expected: string; // the SHA-256 pasted
	keep: boolean;
	force: boolean;
	packages: boolean;  // with keep: the installed packages' list (-k)
	unchanged: boolean; // with keep: unchanged files left out (-u)
	useConfig: boolean; // instead of keep: the settings backup (config)
	config: ConfigUploadState;
	started?: Started;
	failure?: string; // how an upgrade started here ended, when it ended with an error
}

// what the flash was asked about (flashAsked, given with the question):
// the image and its check, the choice, and with a settings backup its
// upload, the files outside /etc it names and what was said of it
// (another router's); flash goes ahead only for the same
export interface FlashAsked {
	image: string;
	sha256: string;
	keep: boolean;
	force: boolean;
	packages: boolean;
	unchanged: boolean;
	config?: { id: string; outside: string[]; said: string[] };
}

// the page's: the session gone, and the router's info (its upload, RAM) changed
export interface FirmwareOn extends PageOn {
	changed: () => unknown; // (a promise: once loaded: what the page says of uploads is the router's)
}

const nobody: FirmwareOn = { expired: () => {}, changed: () => {} };

type ChoiceState = Pick<FirmwareState, 'checked' | 'uploaded' | 'keep' | 'force' | 'expected'> & Partial<Pick<FirmwareState, 'packages' | 'unchanged' | 'useConfig' | 'config'>>;
type ChoiceInfo = Pick<FirmwareInfo, 'packages' | 'rom' | 'config'>;

// What the choice comes to: what the check allows (opts; with the
// router's info, -k, -u and a settings backup), the choice as it is, the
// hashes compared, and whether flashing waits for something (a settings
// backup ticked and not checked, or one the router won't take, too).
export function firmwareChoice(s: ChoiceState, info?: ChoiceInfo) {
	const { checked, uploaded } = s;
	const opts = checked && upgradeOptions(checked, info);
	const useConfig = !!opts?.config && !!s.useConfig;
	const keep = !!opts?.keep && s.keep && !useConfig;
	const cfg = s.config?.uploaded && s.config.checked && !archiveProblem(s.config.checked) ? { id: s.config.uploaded.id, outside: s.config.checked.outside.map(o => o.path) } : undefined;
	const choice: UpgradeChoice = {
		keep, force: s.force,
		...(keep && opts?.packages && s.packages ? { packages: true } : {}),
		...(keep && opts?.unchanged && s.unchanged ? { unchanged: true } : {}),
		...(useConfig && cfg ? { config: cfg } : {}),
	};
	const pasted = expectedHash(s.expected);
	// the router has the bytes of the file chosen, and what the user pasted
	const transferBad = !!checked && !!uploaded?.localHash && uploaded.localHash !== checked.sha256;
	const pastedBad = !!checked && !!pasted && pasted !== checked.sha256;
	const pastedUnreadable = s.expected.trim() !== '' && !pasted;
	const configWaits = useConfig && !cfg ? (s.config?.checked && archiveProblem(s.config.checked)) || CONFIG_FIRST() : undefined;
	const problem = checked && (configWaits ?? choiceError(checked, choice, info));
	return {
		opts, choice, pasted, transferBad, pastedBad, pastedUnreadable, problem,
		blocked: !checked || !!problem || transferBad || pastedBad || pastedUnreadable,
		failedTests: checked?.tests.filter(tv => !tv.passed) ?? [],
	};
}

// What the question asks about (undefined: nothing to flash as it is):
// what flash takes as its confirmation. hostname: this router's.
export function flashAsked(s: FirmwareState, info: ChoiceInfo & Pick<FirmwareInfo, 'hostname'>): FlashAsked | undefined {
	const { uploaded, checked } = s;
	const c = firmwareChoice(s, info);
	if (!uploaded || !checked || c.blocked) return undefined;
	const cfg = c.choice.config, cc = s.config.checked;
	return {
		image: uploaded.id, sha256: checked.sha256, keep: c.choice.keep, force: c.choice.force, packages: !!c.choice.packages, unchanged: !!c.choice.unchanged,
		...(cfg && cc ? { config: { id: cfg.id, outside: [...cfg.outside], said: [...configNotes(cc, info.hostname).map(n => n.text), OTHER_ROUTER_NOTE()] } } : {}),
	};
}

const sameAsked = (a: FlashAsked | undefined, b: FlashAsked | undefined) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);

// The question before flashing, with what it asks about (asked: flash's
// confirmation); undefined: nothing to flash as it is.
export function flashQuestion(s: FirmwareState, info: ChoiceInfo & Pick<FirmwareInfo, 'hostname'>, staged: number, version: string) {
	const asked = flashAsked(s, info);
	if (!asked || !s.uploaded || !s.checked) return undefined;
	const c = firmwareChoice(s, info);
	const cfg = asked.config && s.config.checked ? { name: s.config.uploaded?.name ?? '', check: s.config.checked, hostname: info.hostname } : undefined;
	return { ...upgradeQuestion({ name: s.uploaded.name, choice: c.choice, staged, sha256: s.checked.sha256, version, ...(cfg ? { config: cfg } : {}) }), asked };
}

// a flash confirmed for something other than what the page has now
export const FLASH_ASKED_CHANGED = () => t('sewr.core.views.firmware.flash_asked_changed', 'What you were asked about changed since: nothing was flashed. Ask again.');

// the router's SHA-256 against the file chosen's
export const hashNote = (u: Uploaded, transferBad: boolean): { text: string; tone: 'bad' | 'off' | 'warn' } => (!u.localHash
	? { text: t('sewr.core.views.firmware.uploaded_in_an_earlier_visit', 'Uploaded in an earlier visit: not compared with your file. Compare it with the download page\'s.'), tone: 'warn' }
	: transferBad ? { text: t('sewr.core.common.upload_damaged', 'Differs from the file you chose: the upload was damaged. Upload it again.'), tone: 'bad' }
	: { text: t('sewr.core.views.firmware.the_same_as_the_file', 'The same as the file you chose.'), tone: 'off' });

// the pasted hash against the router's (undefined: nothing pasted)
export function pastedNote(expected: string, c: ReturnType<typeof firmwareChoice>): { text: string; bad: boolean } | undefined {
	if (!expected) return undefined;
	if (!c.pasted) return { text: NOT_A_HASH(), bad: true };
	return c.pastedBad ? { text: t('sewr.core.views.firmware.doesn_t_match_this_isn', 'Doesn\'t match: this isn\'t that image.'), bad: true } : { text: t('sewr.core.views.firmware.pasted_matches', 'Matches.'), bad: false };
}

// what waits before Upgrade can be pressed, said (undefined: nothing, or
// what's said elsewhere: a hash that differs)
export function waitingText(c: ReturnType<typeof firmwareChoice>): string | undefined {
	if (c.transferBad || c.pastedBad) return undefined;
	return c.pastedUnreadable ? PASTED_UNREADABLE() : c.problem;
}

const NO_CONFIG: ConfigUploadState = { phase: 'idle', progress: 0, total: 0 };

// Uploads an image (one at a time; cancelled with cancel(), or by leaving
// the page: the router's part of it removed), has the router check it,
// keeps the choice (keep and its -k and -u, or a settings backup instead,
// uploaded and checked likewise; force; the pasted hash) and starts the
// upgrade given the router's name and what was asked (flashAsked). After
// most refusals the router wants a new check: the check goes, Check again
// offered.
export class FirmwareUpgrade extends PageActions<FirmwareState, FirmwareOn> {
	#abort?: AbortController;
	#configAbort?: AbortController;
	#keepBefore = true; // keep as it was when the settings backup was ticked

	constructor(ubus: Ubus, on?: FirmwareOn) {
		super(ubus, { phase: 'idle', progress: 0, total: 0, expected: '', keep: true, force: false, packages: false, unchanged: false, useConfig: false, config: NO_CONFIG }, on ?? nobody);
	}

	override stop(): void {
		this.#abort?.abort();
		this.#configAbort?.abort();
		super.stop();
	}

	#reset() {
		this.set({ uploaded: undefined, checked: undefined, force: false, keep: !this.state.useConfig, error: undefined });
	}

	#setConfig(c: Partial<ConfigUploadState>) {
		this.set({ config: { ...this.state.config, ...c } });
	}

	#failed(e: unknown, said: (why: string) => string) {
		if (isSessionGone(e)) return this.expired();
		this.set({ error: e instanceof UploadCancelled ? UPLOAD_CANCELLED() : said(firmwareError(e)) });
	}

	// the router's copy goes (another file chosen, or asked to)
	async #drop(u = this.state.uploaded): Promise<void> {
		if (u) await discardFirmware(this.ubus, u.id).catch(() => undefined);
	}

	// the router's info (its uploads, RAM) loaded again, unless the page is gone
	async #changed(): Promise<void> {
		if (!this.stopped) await this.on.changed();
	}

	// another file chosen: the image uploaded before goes (and what the
	// router says of it)
	choose = (): void => {
		if (this.state.phase !== 'idle') return;
		const u = this.state.uploaded;
		this.#reset();
		if (u) void this.#drop(u).then(() => this.#changed()).catch(() => undefined);
	};

	// (the page gone, e.g. a terminal page left while the file was looked
	// at: nothing)
	upload = async (file: ImageFile | undefined, info: FirmwareInfo): Promise<void> => {
		if (this.stopped || this.state.phase !== 'idle') return;
		if (!file) return this.set({ error: t('sewr.core.views.firmware.choose_an_image_file_first', 'Choose an image file first') });
		// busy before the first wait: a second one can't start another
		this.set({ phase: 'reading', progress: 0 });
		const ctl = new AbortController();
		this.#abort = ctl;
		// the upload's id as soon as the router gave it: a cancelled or failed upload is removed
		let id = '';
		let close: (() => Promise<void>) | undefined;
		try {
			await this.#drop();
			this.#reset();
			const bad = imageError(file.size, info);
			if (bad) return this.set({ phase: 'idle', error: bad });
			const opened = await file.open();
			const { data, hash } = opened;
			close = opened.close;
			if (ctl.signal.aborted) throw new UploadCancelled();
			this.set({ phase: 'uploading', progress: 0, total: file.size });
			await uploadFirmware(this.ubus, data, { progress: progress => this.set({ progress }), signal: ctl.signal, onId: i => (id = i), ...(info ? { limits: info } : {}) });
			// cancelled (or the page left) while the last chunk was out: it goes too
			if (ctl.signal.aborted) throw new UploadCancelled();
			const u: Uploaded = { id, name: file.name, size: file.size, localHash: await hash() };
			if (ctl.signal.aborted) throw new UploadCancelled();
			this.set({ uploaded: u });
			id = '';
			await this.check(u);
		} catch (e) {
			if (id) await this.#drop({ id, name: '', size: 0 });
			this.#failed(e, uploadImageErrorText);
			this.set({ phase: 'idle' });
		} finally {
			await close?.().catch(() => undefined);
			if (this.#abort === ctl) this.#abort = undefined;
			// what the router says of uploads: this one, or none
			void this.#changed().catch(() => undefined);
		}
	};

	// stops an upload under way (between chunks)
	cancel = (): void => this.#abort?.abort();

	check = async (u = this.state.uploaded): Promise<void> => {
		if (!u) return;
		this.set({ phase: 'checking', error: undefined });
		try {
			const c = await checkFirmware(this.ubus, u.id);
			this.set({ checked: c, keep: c.allowBackup && !this.state.useConfig, force: false });
		} catch (e) {
			this.#failed(e, why => t('sewr.core.views.firmware.couldn_t_check_the_image', 'Couldn\'t check the image: {why}', { why }));
		} finally {
			this.set({ phase: 'idle' });
		}
	};

	// this session's image from an earlier visit (info.upload), checked
	checkEarlier = (earlier: NonNullable<FirmwareInfo['upload']>): Promise<void> => {
		if (this.state.phase !== 'idle' || earlier.received !== earlier.size) return Promise.resolve();
		const u = { id: earlier.id, name: '', size: earlier.size };
		this.set({ uploaded: u });
		return this.check(u);
	};

	// the image on the router removed (this one, or the earlier visit's)
	// (removing until the router's info is loaded again: what it says of
	// uploads is the router's by then, not the one just removed)
	discard = async (earlier?: FirmwareInfo['upload']): Promise<void> => {
		if (this.state.phase !== 'idle') return;
		this.set({ phase: 'removing' });
		try {
			await this.#drop(this.state.uploaded ?? (earlier && { id: earlier.id, name: '', size: 0 }));
			await this.#changed().catch(() => undefined);
		} finally {
			this.#reset();
			this.set({ phase: 'idle' });
		}
	};

	// keep and a settings backup exclude each other
	setKeep = (keep: boolean): void => this.set(keep ? { keep, useConfig: false } : { keep });
	setPackages = (packages: boolean): void => this.set({ packages });
	setUnchanged = (unchanged: boolean): void => this.set({ unchanged });
	// (unticked: keep as it was before it was ticked)
	setUseConfig = (useConfig: boolean): void => {
		if (useConfig === this.state.useConfig) return;
		if (useConfig) this.#keepBefore = this.state.keep;
		this.set(useConfig ? { useConfig, keep: false } : { useConfig, keep: this.#keepBefore });
	};

	// --- the settings backup

	// another file chosen: the one uploaded before goes (and its check)
	chooseConfig = (): void => {
		const c = this.state.config;
		if (c.phase !== 'idle') return;
		this.set({ config: NO_CONFIG });
		if (c.uploaded) void discardConfig(this.ubus, c.uploaded.id).catch(() => undefined).then(() => this.#changed()).catch(() => undefined);
	};

	// Uploads the settings backup (one at a time; cancelConfig(), or leaving
	// the page, stops it: the router's part removed) and has the router
	// check it. info: the router's (its limit, RAM).
	uploadConfig = async (file: BackupFile | undefined, info: Pick<FirmwareInfo, 'config' | 'memAvailable' | 'reserve' | 'chunk'>): Promise<void> => {
		if (this.stopped || this.state.config.phase !== 'idle') return;
		if (!file) return this.#setConfig({ error: t('sewr.core.views.firmware.choose_a_settings_backup', 'Choose a settings backup first') });
		const old = this.state.config.uploaded;
		this.set({ config: { phase: 'uploading', progress: 0, total: 0 } });
		const ctl = new AbortController();
		this.#configAbort = ctl;
		let id = '';
		try {
			if (old) await discardConfig(this.ubus, old.id).catch(() => undefined);
			const max = info.config?.max || CONFIG_MAX;
			const bytes = await file.read(max);
			const bad = configError(bytes.length, info, bytes.subarray(0, 2));
			if (bad) return this.set({ config: { ...NO_CONFIG, error: bad } });
			if (ctl.signal.aborted) throw new UploadCancelled();
			this.#setConfig({ total: bytes.length });
			await uploadConfig(this.ubus, bytes, { progress: progress => this.#setConfig({ progress }), signal: ctl.signal, onId: i => (id = i), limits: { max, chunk: info.chunk } });
			if (ctl.signal.aborted) throw new UploadCancelled();
			const uploaded = { id, name: file.name, size: bytes.length };
			id = '';
			this.#setConfig({ uploaded });
			await this.checkConfig(uploaded);
		} catch (e) {
			if (id) await discardConfig(this.ubus, id).catch(() => undefined);
			if (isSessionGone(e)) return this.expired();
			this.set({ config: { ...NO_CONFIG, error: e instanceof UploadCancelled ? UPLOAD_CANCELLED() : configErrorText(firmwareError(e)) } });
		} finally {
			if (this.#configAbort === ctl) this.#configAbort = undefined;
			void this.#changed().catch(() => undefined);
		}
	};

	cancelConfig = (): void => this.#configAbort?.abort();

	// the settings backup uploaded checked (again)
	checkConfig = async (u = this.state.config.uploaded): Promise<void> => {
		if (!u) return;
		this.#setConfig({ phase: 'checking', error: undefined, checked: undefined });
		try {
			const checked = await checkConfig(this.ubus, u.id);
			this.#setConfig({ phase: 'idle', checked });
		} catch (e) {
			if (isSessionGone(e)) return this.expired();
			// gone from the router: nothing left to check again
			this.#setConfig({ phase: 'idle', error: configErrorText(firmwareError(e)), ...(e instanceof ConfigRecheckError ? { uploaded: undefined } : {}) });
		}
	};

	// this session's settings backup from an earlier visit, checked
	checkEarlierConfig = (earlier: UploadState): Promise<void> => {
		if (this.state.config.phase !== 'idle' || earlier.received !== earlier.size) return Promise.resolve();
		const u = { id: earlier.id, name: '', size: earlier.size };
		this.#setConfig({ uploaded: u });
		return this.checkConfig(u);
	};

	// the settings backup on the router removed (this one, or an earlier visit's)
	// (removing until the router's info is loaded again, as discard)
	discardConfig = async (earlier?: UploadState): Promise<void> => {
		const u = this.state.config.uploaded ?? earlier;
		if (this.state.config.phase !== 'idle') return;
		this.#setConfig({ phase: 'removing' });
		try {
			if (u) await discardConfig(this.ubus, u.id).catch(() => undefined);
			await this.#changed().catch(() => undefined);
		} finally {
			this.set({ config: NO_CONFIG });
		}
	};
	// force, once asked (only for an image that needs it and may have it)
	allowForce = (): void => {
		if (firmwareChoice(this.state).opts?.force) this.set({ force: true });
	};
	forceOff = (): void => this.set({ force: false });
	setExpected = (expected: string): void => this.set({ expected });

	// Flashing, given the name typed, the router's info (its name: what's
	// typed; what -k and -u need), the version running and what the
	// question asked about (flashQuestion's asked): anything else on the
	// page now than was asked about, and nothing is sent (said so).
	flash = async (typed: string, info: ChoiceInfo & Pick<FirmwareInfo, 'hostname'>, version: string, asked: FlashAsked | undefined): Promise<void> => {
		const { uploaded, checked, phase, config } = this.state;
		if (phase !== 'idle' || config.phase !== 'idle') return;
		const now = flashAsked(this.state, info);
		if (!uploaded || !checked || !sameAsked(asked, now)) return this.set({ error: FLASH_ASKED_CHANGED() });
		if (!nameTyped(info.hostname, typed)) return;
		const c = firmwareChoice(this.state, info);
		const lan = c.choice.config ? config.checked?.settings?.lan : undefined;
		this.set({ phase: 'starting', error: undefined });
		try {
			const at = Date.now();
			const { answer, since } = await startUpgrade(this.ubus, uploaded.id, typed, checked, c.choice);
			const which = since !== undefined ? { since } : answer === 'unknown' ? { asked: at } : {};
			this.set({ phase: 'idle', failure: undefined, started: { keep: c.choice.keep, answer, was: version, ...which, ...(c.choice.config ? { config: lan ? { lan } : {} } : {}) } });
		} catch (e) {
			this.#failed(e, why => t('sewr.core.views.firmware.couldn_t_start_the_upgrade', 'Couldn\'t start the upgrade: {why}', { why }));
			// the router wants a new check after most refusals (not busy, the
			// name, or a choice refused before asking); one under way
			// already: the page watches it. The settings backup's check no
			// longer holding: that one goes instead (checked again).
			const kept = e instanceof UpgradeRefused;
			if (e instanceof ConfigRecheckError) {
				this.set({ phase: 'idle' });
				this.#setConfig({ checked: undefined, ...((e as Error).message === CONFIG_GONE() ? { uploaded: undefined } : {}) });
				return;
			}
			this.set({ phase: 'idle', ...(kept ? {} : { checked: undefined }) });
			if (kept && e.why === 'upgrading') void this.#changed().catch(() => undefined);
		}
	};

	// the router is back from the upgrade (its session gone with it): the
	// page as new, its info for the client to load again once signed in
	restarted = (): void => this.set({ started: undefined, uploaded: undefined, checked: undefined, force: false, keep: true, expected: '', error: undefined, packages: false, unchanged: false, useConfig: false, config: NO_CONFIG });

	// the upgrade that started didn't happen (UpgradeWatch's failed)
	upgradeFailed = (why: string): void => {
		this.set({ started: undefined, failure: why });
		if (!this.stopped) this.on.changed();
	};
}

export const uploadButtonText = (s: FirmwareState) => (s.phase === 'reading' ? FIRMWARE_WORDS.reading
	: s.phase === 'uploading' ? uploadingText(s.progress, s.total) : s.phase === 'checking' ? FIRMWARE_WORDS.checking : FIRMWARE_WORDS.upload);

export const configButtonText = (c: ConfigUploadState) => (c.phase === 'uploading' ? uploadingText(c.progress, c.total) : c.phase === 'checking' ? FIRMWARE_WORDS.checking : FIRMWARE_WORDS.upload);

// --- while the router upgrades

const PROBE_MS = 3000;
// the router stays away this long before it's said to take long
export const LONG_MS = 10 * 60_000;
// the router still answers "upgrading" this long: it may be stuck
// (the plugin gives up a few minutes after sysupgrade's command ended)
export const ANSWERING_MS = 5 * 60_000;
// an upgrade the router didn't answer for: how long it may still answer
// "not upgrading" before it's said it didn't start (owut's: sewr-firmware
// never says it's upgrading, and sysupgrade makes the backup first)
const NO_START_MS = 15_000;
// owut's: the notice that it may not have started at 90 s, given up on at
// 180 s (a slow device's backup and handover take a while)
const OWUT_NO_START_MS = 90_000;
const OWUT_GIVE_UP_MS = 180_000;
export const OWUT_NOT_RESTARTED = () => protect('error', t('sewr.core.views.firmware.owut_not_restarted', 'owut handed the image to sysupgrade, but the router still answers 3 minutes later without restarting: the upgrade may not have happened (the router\'s log says, logread). The Overview shows the version it runs.'));
// a settings backup's address down this many probes in a row (while /ubus
// here is gone) before an answer there counts
const THERE_MISSES = 3;
// the router not answering, it's asked at most every this many probes (15 s)
const MAX_BACKOFF = 5;

// what the router last said: still answering (and upgrading), gone,
// answering that nothing runs (idle), or back without /ubus or without
// the plugin (sewr went with the upgrade), or answering at a settings
// backup's LAN address (elsewhere: the upgrade is over)
export type UpgradeSeen = 'answering' | 'gone' | 'idle' | 'no-ubus' | 'no-plugin' | 'elsewhere';

export interface UpgradeWatchState {
	seen: UpgradeSeen;
	elapsed: number;  // ms since the watch started
	goneFor?: number; // ms the router hasn't answered
}

export interface UpgradeOn {
	expired: (message?: string) => void; // back, the session gone: sign in again
	failed: (why: string) => void;       // sysupgrade stopped: nothing was flashed
}

// Asks the router how the upgrade goes every 3 s (one request at a time,
// each with a short timeout) until it's back and the session is gone with
// the restart, or it says the upgrade failed. While it doesn't answer, it's
// asked less often (twice as long each time, at most every 15 s); the
// time shown goes on every 3 s. A failure is said only if it's this
// attempt's (see ours). started: as the page has it by then (a function:
// the version before may come later); client: how the message once it's
// back speaks of the client. elsewhere: a settings backup's LAN address
// (url) the router may come back at instead, and how the client asks
// whether anything answers there (probe: true if it does); while the
// router doesn't answer here, it's asked there too, and once it answers
// there the watch ends (seen elsewhere).
export interface Elsewhere {
	url: string;
	probe: (url: string, ms: number) => Promise<boolean>;
}

export class UpgradeWatch extends Store<UpgradeWatchState> {
	on: UpgradeOn;
	#ubus: Ubus;
	#started: () => Started;
	#attempt?: number; // when the upgrade watched started (router's clock), once known
	#wall: () => number;
	#client: Client;
	#now: () => number;
	#probeMs: number;
	#since = 0;
	#goneSince?: number;
	#timer?: ReturnType<typeof setInterval>;
	#out = false;
	#stopped = true;
	#misses = 0;    // probes in a row the router didn't answer
	#nextAt = 0;    // when the next probe may go
	#run = 0;       // each start's (a probe from before a stop answers no later one)
	#elsewhere?: Elsewhere;
	#outThere = false;
	#thereMisses = 0;    // the backup's address didn't answer, in a row, while /ubus here was gone
	#thereSeen = false;  // it answered there after THERE_MISSES of them: seen elsewhere

	constructor(ubus: Ubus, started: Started | (() => Started), client: Client, on?: UpgradeOn, opts: { now?: () => number; wall?: () => number; probeMs?: number; elsewhere?: Elsewhere } = {}) {
		super({ seen: 'answering', elapsed: 0 });
		this.#probeMs = opts.probeMs ?? PROBE_MS;
		this.#ubus = ubus.with({ timeoutMs: this.#probeMs });
		this.#started = typeof started === 'function' ? started : () => started;
		this.#client = client;
		this.on = on ?? { expired: () => {}, failed: () => {} };
		this.#now = opts.now ?? (() => performance.now());
		this.#wall = opts.wall ?? Date.now;
		this.#elsewhere = opts.elsewhere;
	}

	// The failure status says is this attempt's: the one that started when
	// the router answered, or that status said was under way; with no
	// answer, one that started after it was asked (the router's clock, a
	// couple of seconds' leeway); a plugin that doesn't say when: any.
	#ours(s: UpgradeStatus): boolean {
		const at = s.failed?.since;
		if (at === undefined) return true;
		const started = this.#started();
		const attempt = this.#attempt ?? started.since;
		if (attempt !== undefined) return at === attempt;
		if (started.asked === undefined || s.now === undefined) return true;
		return at >= s.now - (this.#wall() - started.asked) / 1000 - 2;
	}

	start(): void {
		if (!this.#stopped) return;
		this.#stopped = false;
		this.#run++;
		this.#since = this.#now();
		this.#goneSince = undefined;
		this.#nextAt = 0;
		this.#misses = 0;
		this.#out = false;
		this.#outThere = false;
		this.#thereMisses = 0;
		this.#thereSeen = false;
		this.patch({ seen: 'answering', elapsed: 0, goneFor: undefined });
		this.#timer = setInterval(() => this.#tick(), this.#probeMs);
	}

	stop(): void {
		this.#stopped = true;
		clearInterval(this.#timer);
	}

	#tick() {
		const now = this.#now();
		this.patch({ elapsed: now - this.#since, goneFor: this.#goneSince === undefined ? undefined : now - this.#goneSince });
		if (this.#out || now < this.#nextAt) return;
		this.#out = true;
		const run = this.#run;
		const over = () => this.#stopped || run !== this.#run;
		// the backoff counts from when it was sent (a probe that timed out took its time already)
		const sent = now;
		loadUpgradeStatus(this.#ubus).then(s => {
			if (over()) return;
			this.#misses = 0;
			this.#goneSince = undefined;
			this.#hereAgain();
			this.patch({ goneFor: undefined });
			if (s.upgrading && s.since !== undefined) this.#attempt ??= s.since;
			if (s.failed && this.#ours(s)) {
				this.stop();
				return this.on.failed(s.failed.output ? t('sewr.core.views.firmware.failed_output', '{output}. Nothing was flashed: the router keeps running its firmware.', { output: s.failed.output }) : t('sewr.core.views.firmware.sysupgrade_stopped', 'sysupgrade stopped. Nothing was flashed: the router keeps running its firmware.'));
			}
			if (s.upgrading) return this.patch({ seen: 'answering' });
			// not upgrading: the router never started (an answer that got
			// lost), or it restarted with this rpcd session still there
			if (this.#started().by === 'owut' && this.#now() - this.#since > OWUT_GIVE_UP_MS) {
				// owut's: sewr-firmware knows nothing of it, so this is all there is to go by
				this.stop();
				return this.on.failed(OWUT_NOT_RESTARTED());
			}
			if (this.#now() - this.#since > (this.#started().by === 'owut' ? OWUT_NO_START_MS : NO_START_MS)) this.patch({ seen: 'idle' });
		}, e => {
			if (over()) return;
			const w = waitState(e);
			if (w === 'session-gone') {
				this.stop();
				return this.on.expired(`${t('sewr.core.views.firmware.the_router_came_back_after', 'The router came back after the firmware upgrade (it ran {version} before). {packages}', { version: this.#started().was || t('sewr.core.views.firmware.an_unknown_version', 'an unknown version'), packages: packagesAfter(this.#started()) })} `
					+ t('sewr.core.views.firmware.and_check_the_version_on', '{client, select, web {This page keeps working until it\'s reloaded: sign in again, and check the version on the Overview.} other {Sign in again, and check the version on the Overview.}}', { client: this.#client.kind })
					+ (this.#started().config ? ` ${BACKUP_PASSWORD()}` : ''));
			}
			if (w === 'gone') {
				this.#goneSince ??= this.#now();
				this.#there(run);
				// asked again 2, 4 then 5 probes after this one was sent
				this.#misses++;
				this.#nextAt = sent + this.#probeMs * Math.min(2 ** this.#misses, MAX_BACKOFF);
			} else {
				// it answers something (no /ubus, no plugin)
				this.#misses = 0;
				this.#hereAgain();
			}
			// (seen elsewhere: so it stays while /ubus here is gone)
			if (!(w === 'gone' && this.#thereSeen)) this.patch({ seen: w });
		}).finally(() => {
			if (run === this.#run) this.#out = false;
		});
	}

	// /ubus here answers: what was seen at the backup's address counts no more
	#hereAgain() {
		this.#thereMisses = 0;
		this.#thereSeen = false;
	}

	// asked at the settings backup's address (one at a time)
	// Down there THERE_MISSES times in a row while /ubus here is gone, then
	// up while it still is: not whatever answered there before (a slow old
	// router), nor a probe that timed out once. Seen elsewhere, the address
	// isn't asked again; /ubus here still is (the router may come back here,
	// its session gone: expired).
	#there(run: number) {
		const e = this.#elsewhere;
		if (!e || this.#outThere || this.#thereSeen) return;
		this.#outThere = true;
		e.probe(e.url, this.#probeMs).then(up => {
			if (this.#stopped || run !== this.#run || this.#goneSince === undefined) return;
			if (!up) return void this.#thereMisses++;
			const armed = this.#thereMisses >= THERE_MISSES;
			this.#thereMisses = 0;
			if (!armed) return;
			this.#thereSeen = true;
			this.patch({ seen: 'elsewhere' });
		}, () => undefined).finally(() => {
			if (run === this.#run) this.#outThere = false;
		});
	}
}

export const UPGRADING_TITLE = () => t('sewr.core.views.firmware.upgrading_title', 'Upgrading the firmware');
export const DONT_POWER_OFF = () => protect('warning', t('sewr.core.views.firmware.dont_power_off', 'Don\'t power off or unplug the router.'));

// the router's state while it upgrades, in a sentence
// (at: the settings backup's address it came back at, backAt's)
export const upgradeSeenText = (seen: UpgradeSeen, { kind }: Client, at?: string) => ({
	gone: protect('state', t('sewr.core.views.firmware.it_s_writing_the_image', 'It\'s writing the image and restarting; {client, select, web {this page} other {sewr}} waits for it to come back.', { client: kind })),
	answering: protect('state', t('sewr.core.views.firmware.the_router_is_preparing_the', 'The router is preparing the upgrade; it stops answering in a moment.')),
	'no-ubus': protect('state', t('sewr.core.views.firmware.the_router_is_back_but', 'The router is back, but without sewr: its web server answers, /ubus doesn\'t (the new firmware has no uhttpd-mod-ubus, or the web server is still starting).')),
	'no-plugin': protect('state', t('sewr.core.views.firmware.the_router_is_back', 'The router is back, but without sewr (the upgrade removed it).')),
	idle: '',
	elsewhere: protect('state', t('sewr.core.views.firmware.answers_at_lan', 'Something answers at {url}, the settings backup\'s LAN address, which didn\'t before: most likely the router, starting with the backup\'s settings.', { url: at ?? '' })),
})[seen];

// back without sewr: the upgrade is over, nothing to wait for (elsewhere:
// nothing more to wait for here, but it may still be starting: not back)
export const upgradeBack = (seen: UpgradeSeen) => seen === 'no-ubus' || seen === 'no-plugin';

// after a flash with a settings backup: whose root password it has now
export const BACKUP_PASSWORD = () => t('sewr.core.views.firmware.backup_password', 'Its root password is now the settings backup\'s.');

export const mmss = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, '0')}`;

// what becomes of the installed packages: gone, or (owut's image) built in
export const OWUT_PACKAGES_KEPT = () => t('sewr.core.views.firmware.owut_packages_kept', 'owut built the image with the packages installed here, so they (sewr included) come back with it.');
const packagesAfter = (s: Started) => (s.by === 'owut' ? OWUT_PACKAGES_KEPT() : PACKAGES_GONE());

// what's said after a flash with a settings backup: where it comes back
// (at: backAt's, another address than this one) and how to sign in there
function configNote(started: Started, client: Client, at: string | undefined, watched: boolean): string {
	if (at && !watched) return t('sewr.core.views.firmware.back_at_backup_lan_unwatched', 'It usually takes 2 to 5 minutes. The router comes back with the settings backup\'s settings at {url}, where {client, select, web {this page} other {sewr}} can\'t follow it: once your device has an address from the router there, {client, select, web {open {url} and sign in with the backup\'s root password} other {start sewr with {url} and sign in with the backup\'s root password}}.', { client: client.kind, url: at });
	if (at) return t('sewr.core.views.firmware.back_at_backup_lan', 'It usually takes 2 to 5 minutes. The router comes back with the settings backup\'s settings at {url}, and {client, select, web {this page} other {sewr}} watches for it there: once your device has an address from the router there, {client, select, web {open {url} and sign in with the backup\'s root password} other {start sewr with {url} and sign in with the backup\'s root password}}.', { client: client.kind, url: at });
	if (started.config?.lan) return t('sewr.core.views.firmware.back_here_backup', 'It usually takes 2 to 5 minutes. The router comes back at this address with the settings backup\'s settings, and {client, select, web {this page} other {sewr}} asks you to sign in again, with the backup\'s root password.', { client: client.kind });
	return t('sewr.core.views.firmware.back_no_lan', 'It usually takes 2 to 5 minutes. The router comes back with the settings backup\'s settings, which name no fixed LAN address: {client, select, web {this page} other {sewr}} can\'t tell where. Find its address from your device\'s network settings, and sign in there with the backup\'s root password.', { client: client.kind });
}

// an upgrade whose settings couldn't be read: where to look
const UNREAD_NOTE = () => t('sewr.core.views.firmware.unread_note', 'It usually takes 2 to 5 minutes. Whether it keeps the settings couldn\'t be read: if it does, the router comes back at this address; if not, at {default_address}, or at a settings backup\'s LAN address if it was flashed with one.', { default_address: DEFAULT_ADDRESS });

// what's said under it: notices (warn) and what to expect (at: the
// settings backup's LAN address, where the router comes back elsewhere;
// watched: the wait asks there, lanWatch's)
export function upgradeNotes(w: UpgradeWatchState, started: Started, client: Client, at?: string, watched = !!at): { text: string; warn?: boolean }[] {
	const long = w.goneFor !== undefined && w.goneFor > LONG_MS;
	if (w.seen === 'elsewhere' && at) {
		return [{ text: t('sewr.core.views.firmware.sign_in_elsewhere', '{client, select, web {Open {url} and sign in there with the settings backup\'s root password.} other {Start sewr with {url} and sign in there with the settings backup\'s root password.}}', { client: client.kind, url: at }) }, { text: packagesAfter(started) }];
	}
	return [
		upgradeBack(w.seen) && { text: t('sewr.core.views.firmware.install_sewr_again_it_brings', '{client, select, web {Install sewr again (it brings what it needs) with LuCI or over SSH, then reload this page.} other {Install sewr again (it brings what it needs) with LuCI or over SSH, then start sewr with the router\'s address and sign in there.}}', { client: client.kind }) },
		w.seen === 'idle' && { text: t('sewr.core.views.firmware.the_router_still_answers_and', 'The router still answers and says no upgrade is running: it may not have started. The Overview shows the version it runs.'), warn: true },
		w.seen === 'answering' && w.elapsed > ANSWERING_MS && {
			text: `${t('sewr.core.views.firmware.the_router_still_answers_after', 'The router still answers after {minutes} minutes and says the upgrade is under way: it may be stuck before flashing.', { minutes: Math.floor(ANSWERING_MS / 60000) })} `
				+ t('sewr.core.views.firmware.it_gives_up_by_itself', 'It gives up by itself a few minutes after sysupgrade stopped; if it doesn\'t, check over SSH (logread) before you restart it.'),
			warn: true,
		},
		{ text: started.unread ? UNREAD_NOTE() : started.config ? configNote(started, client, at, watched) : started.keep
			? t('sewr.core.views.firmware.it_usually_takes_2_to', 'It usually takes 2 to 5 minutes. The router comes back at this address with its settings, and {client, select, web {this page} other {sewr}} asks you to sign in again.', { client: client.kind })
			: `${t('sewr.core.views.firmware.back_without_settings', 'It usually takes 2 to 5 minutes. The settings weren\'t kept, so the router most likely comes back at 192.168.1.1, with no root password and Wi-Fi off.')} `
				+ t('sewr.core.views.firmware.can_t_follow_it_there', '{client, select, web {This page} other {sewr}} can\'t follow it there: once your device has an address from the router again, {client, select, web {open {url} and sign in there} other {start sewr with {url} and sign in there}}.', { client: client.kind, url: DEFAULT_ADDRESS }) },
		{ text: packagesAfter(started) },
		long && (started.keep || started.config) && { text: t('sewr.core.views.firmware.it_s_taking_longer_than', 'It\'s taking longer than usual. Don\'t power the router off while its lights show it\'s busy; if it doesn\'t come back after {minutes} minutes, see the device\'s page in the OpenWrt wiki for recovery.', { minutes: 15 }), warn: true },
		long && !started.keep && !started.config && { text: t('sewr.core.views.firmware.it_hasn_t_come_back', 'It hasn\'t come back here: without its settings it\'s most likely at {default_address}.', { default_address: DEFAULT_ADDRESS }), warn: true },
	].filter((n): n is { text: string; warn?: boolean } => !!n);
}
