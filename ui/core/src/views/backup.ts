// Backup as both clients show it: making and downloading a backup, saved
// where the client keeps files (the web: a download; the terminal: a local
// path), restoring one (uploaded, checked, then restored with the router's
// name typed), the extra files a backup keeps (/etc/sysupgrade.conf) and
// factory reset (the name typed too). The controllers hold what the pages
// did beyond their layout; restoring and resetting can't be undone, so
// each client asks first, with the words here.

import {
	type ArchiveInfo, archiveProblem, RecheckError, type Backup, backupError, checkUpload, discardBackup, discardBackupUpload, downloadBackup, factoryReset, keepErrors, KEEP_MAX,
	type KeepList, loadKeep, makeBackup, type OutsideFile, pathsText, restoreUpload, saveKeep, uploadBackup, uploadError, UPLOAD_MAX,
} from '../backup.ts';
import { sizeText } from '../format.ts';
import { formatList } from '../intl.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import { isSessionGone, type Ubus, UploadCancelled, uploadLimits } from '../client.ts';
import { perLocale, t } from '../i18n.ts';
import { aside, protect } from '../locale.ts';
import { sentences } from '../sentences.ts';


export const filesText = (n: number) => t('sewr.core.views.backup.file_count', '{count, plural, one {One file} other {# files}}', { count: n });

// what an archive's entry is, after its path
export const entryText = (f: ArchiveInfo['files'][number]) => (f.type === 'symlink' ? `→ ${f.target ?? '?'}` : f.type === 'directory' ? t('sewr.core.views.backup.entry_directory', 'directory') : sizeText(f.size));

export const BACKUP_WORDS = perLocale(() => ({
	download: t('sewr.core.views.backup.download_a_backup', 'Download a backup'),
	downloadButton: t('sewr.core.views.backup.download_backup', 'Download backup'),
	making: t('sewr.core.views.backup.making_the_backup', 'Making the backup…'),
	downloading: (n: number) => t('sewr.core.views.backup.downloading_size', 'Downloading… {size}', { size: sizeText(n) }),
	saving: t('sewr.core.common.saving', 'Saving…'),
	restore: t('sewr.core.views.backup.restore_a_backup', 'Restore a backup'),
	backupFile: t('sewr.core.views.backup.backup_file', 'Backup file'),
	checkButton: t('sewr.core.common.upload_and_check', 'Upload and check'),
	uploading: (n: number) => t('sewr.core.views.backup.uploading_size', 'Uploading… {size}', { size: sizeText(n) }),
	checking: t('sewr.core.common.checking', 'Checking…'),
	restoreButton: t('sewr.core.views.backup.restore_button', 'Restore and restart…'),
	restoring: t('sewr.core.views.backup.restoring_button', 'Restoring…'),
	keep: t('sewr.core.views.backup.files_kept', 'Files kept'),
	keepFile: '/etc/sysupgrade.conf',
	saveKeep: t('sewr.core.views.backup.save_list', 'Save list'),
	undoKeep: t('sewr.core.views.backup.undo_edits', 'Undo edits'),
	reset: t('sewr.core.views.backup.factory_reset', 'Factory reset'),
	resetButton: t('sewr.core.views.backup.factory_reset_button', 'Factory reset…'),
	resetting: t('sewr.core.views.backup.resetting', 'Resetting…'),
	packages: t('sewr.core.common.include_package_list', 'Include the package list'),
}));

export const DOWNLOAD_INTRO = () => sentences(aside('explain', t('sewr.core.views.backup.explain.download_intro', 'The router\'s settings as a .tar.gz (sysupgrade -b): the configuration files, plus the files listed under "Files kept" below.')), protect('warning', t('sewr.core.views.backup.backup_keep_private', 'It holds the password hashes, SSH and HTTPS keys and Wi-Fi passwords: keep it private.')));
export const RESTORE_INTRO = () => sentences(aside('explain', t('sewr.core.views.backup.explain.restore_intro', 'Replaces the router\'s settings with a backup\'s and restarts the router.')), protect('warning', t('sewr.core.views.backup.restore_overwrites', 'The current settings are overwritten: download a backup of them first if you may want them back.')));
export const RESTORE_FILE_HELP = () => aside('explain', t('sewr.core.views.backup.explain.restore_file_help', 'A .tar.gz made by sewr, LuCI or sysupgrade -b; at most 2 MiB. It\'s checked before anything is restored.'));
export const KEEP_INTRO = () => aside('explain', t('sewr.core.views.backup.explain.keep_intro', 'Files and directories a backup (and a firmware upgrade that keeps settings) includes besides the configuration: /etc/sysupgrade.conf, one absolute path per line (globs like /etc/*.pem work), # for comments.'));
export const KEEP_SAVED = () => protect('state', t('sewr.core.views.backup.keep_saved', 'Saved: the next backup (and a firmware upgrade keeping settings) includes these files.'));
export const keepTooLongText = () => t('sewr.core.common.field_too_long_kib', 'Too long (at most {kib} KiB)', { kib: KEEP_MAX / 1024 });
export const RESET_INTRO = () => protect('warning', t('sewr.core.views.backup.reset_intro', 'Erases every setting and installed package and restarts the router as new: default address (usually 192.168.1.1), no root password, Wi-Fi off.'));
export const RESET_UNSUPPORTED = () => sentences(
	protect('state', t('sewr.core.views.backup.cant_reset_here', 'This router can\'t be reset from here: its settings aren\'t on an overlay file system that can be erased (an ext4 image, or not a router).')),
	aside('advice', t('sewr.core.views.backup.advice.reinstall_resets', 'Reinstalling the firmware without keeping settings resets it.')));
// the session may open the page (reset_info) but do none of what it offers
export const BACKUP_READ_ONLY = () => t('sewr.core.views.backup.backup_read_only', 'Your account may open this page but not make, restore or reset a backup: making one is the private-sewr-secret-backup group\'s, restoring and resetting the sewr-backup group\'s write grant.');
// whether the router can be reset, for a session that may only look
export const resetStateText = (info: { supported: boolean }) => info.supported ? protect('state', t('sewr.core.views.backup.this_router_can_be_reset', 'This router can be reset to its defaults from here.')) : RESET_UNSUPPORTED();
// a backup with files outside /etc nothing on the router covers
export const OUTSIDE_ETC = () => protect('warning', t('sewr.core.views.backup.outside_etc_asked', 'It has files outside /etc that Files kept doesn\'t list: restoring it here names them and asks first (sysupgrade -r restores them without asking).'));
// a backup with other entries the router won't restore
export const REFUSED_ENTRIES = () => protect('warning', t('sewr.core.views.backup.refused_entries', 'It has entries this router won\'t restore (below): restoring it here is refused; sysupgrade -r over SSH can restore it as it is.'));
// what's said of a downloaded backup's refused entries, or undefined
export const downloadNotice = (info: ArchiveInfo) => info.rejected.length ? REFUSED_ENTRIES()
	: info.outside.length ? OUTSIDE_ETC() : undefined;
// an archive with the installed packages' list (sysupgrade -k), or ''
export const packageListText = (info: Pick<ArchiveInfo, 'packages'>) => (info.packages
	? t('sewr.core.views.backup.has_package_list', 'It has the list of installed packages: restoring puts the list back, and this page then offers the packages the router doesn\'t have for install.')
	: '');
// what lets a file outside /etc in
export const KEPT_BY = () => t('sewr.core.views.backup.kept_by_or_settings', 'kept by /etc/sysupgrade.conf, /lib/upgrade/keep.d or a package\'s settings files');
// files outside /etc the keep list lets in, as said before restoring
export const keptText = (kept: readonly string[]) => kept.length
	? t('sewr.core.views.backup.outside_etc_paths', 'Outside /etc, {kept_by}: {paths}.', { kept_by: KEPT_BY(), paths: pathsText(kept) })
	: '';
// files outside /etc nothing covers, as said before restoring: which,
// whether the router has each now, and whose
export function outsideText(outside: readonly OutsideFile[]): string {
	if (!outside.length) return '';
	const replaced = outside.filter(o => o.exists), owned = outside.filter(o => o.package);
	const packages = [...new Set(owned.map(o => o.package!))];
	return [
		protect('warning', t('sewr.core.views.backup.outside_not_listed', '{count, plural, one {Outside /etc, not in Files kept: {paths}. sysupgrade -r restores such a file too; restoring here writes it once you confirm.} other {Outside /etc, not in Files kept: {paths}. sysupgrade -r restores such files too; restoring here writes them once you confirm.}}',
			{ count: outside.length, paths: pathsText(outside.map(o => o.path)) })),
		...(replaced.length ? [protect('warning', t('sewr.core.views.backup.outside_replaces', '{count, plural, one {One of them replaces a file the router has now.} other {# of them replace files the router has now.}}', { count: replaced.length }))] : []),
		...(packages.length ? [protect('warning', t('sewr.core.views.backup.outside_packages', '{count, plural, one {It is a file of an installed package ({packages}): restoring puts the backup\'s copy over the package\'s, and a later upgrade of the package puts its own back.} other {{all, select, yes {All are files of installed packages} other {Some are files of installed packages}} ({packages}): restoring puts the backup\'s copies over the packages\', and a later upgrade of a package puts its own back.}}',
			{ count: outside.length, all: owned.length === outside.length ? 'yes' : 'no', packages: formatList(packages) }))] : []),
	].join(' ');
}

// the files outside /etc nothing covers, as the check lists them: what's
// said above the list, and each one's path and what restoring it does
export const outsideListText = (n: number) => protect('warning', t('sewr.core.views.backup.outside_list', '{count, plural, one {Outside /etc and not in Files kept (sysupgrade -r restores such a file too; restoring here writes it once you confirm):} other {Outside /etc and not in Files kept (sysupgrade -r restores such files too; restoring here writes them once you confirm):}}', { count: n }));
export const outsideRows = (outside: readonly OutsideFile[]) => outside.map(o => ({
	key: o.path,
	path: `/${o.path.replace(/^\.\//, '')}`,
	note: t('sewr.core.views.backup.outside_row', '{exists, select, yes {{owned, select, yes {replaces the router\'s, a file of {package}} other {replaces the router\'s}}} other {{owned, select, yes {not on the router now, a file of {package}} other {not on the router now}}}}',
		{ exists: o.exists ? 'yes' : 'no', owned: o.package ? 'yes' : 'no', package: o.package ?? '' }),
}));

export const savedText = (name: string, b: Backup) =>
	protect('state', t('sewr.core.views.backup.saved_files', '{count, plural, one {Saved {name} ({size}, # file).} other {Saved {name} ({size}, # files).}}', { count: b.info.files.length, name, size: sizeText(b.info.size) }));

// a checked archive in a sentence (name: the file's)
export function checkedText(name: string, info: ArchiveInfo): { text: string; bad: boolean } {
	const problem = archiveProblem(info);
	return problem
		? { text: `${name} (${sizeText(info.size)}): ${problem}`, bad: true }
		: { text: `${(info.outside.length ? t('sewr.core.views.backup.files_some_not_kept_listed', '{name} ({size}): {count, plural, one {# file} other {# files}}, {outside, plural, one {# of them is} other {# of them are}} outside /etc and not in Files kept (listed below).', { name, size: sizeText(info.size), count: info.files.length, outside: info.outside.length })
			: info.kept.length ? t('sewr.core.views.backup.files_some_outside', '{name} ({size}): {count, plural, one {# file} other {# files}}, {outside, plural, one {# of them is} other {# of them are}} outside /etc, {kept_by}.', { name, size: sizeText(info.size), count: info.files.length, outside: info.kept.length, kept_by: KEPT_BY() })
			: t('sewr.core.views.backup.files', '{name} ({size}): {count, plural, one {# file, which is} other {# files, all}} under /etc.', { name, size: sizeText(info.size), count: info.files.length }))} `
			+ protect('warning', t('sewr.core.views.backup.restoring_writes_them_over_the', 'Restoring writes them over the router\'s and restarts it.')), bad: false };
}

// the page while the router restarts after a restore or a reset
export const restartingTitle = (what: 'restore' | 'reset') => (what === 'restore' ? t('sewr.core.views.backup.restoring', 'Restoring') : BACKUP_WORDS.reset);

// --- confirming with the router's name

// the router's name and whether it can be reset couldn't be read
export const resetInfoErrorText = (why: string) => t('sewr.core.views.backup.can_t_tell_whether_the', 'Can\'t tell whether the router can be reset: {why}', { why });

export const NOT_ALLOWED = () => t('sewr.core.views.backup.not_allowed', 'this account isn\'t allowed to read it (reset_info, in the sewr-backup ACL group). An administrator can grant it in the router\'s rpcd ACLs.');

// the router's name couldn't be had (failed: why; denied: the ACL)
export type NameFailed = { error: string; denied?: undefined } | { denied: true };

// What the typed name's field says: its label (the name to type), or why
// there's nothing to confirm with (hostname '': the router gave none).
export function confirmNameText(hostname: string | undefined, failed?: NameFailed): { label?: string; error?: string } {
	if (failed?.denied) return { error: t('sewr.core.views.backup.can_t_confirm_without_the', 'Can\'t confirm without the router\'s name: {not_allowed}', { not_allowed: NOT_ALLOWED() }) };
	if (failed) return { error: t('sewr.core.views.backup.cant_confirm_without_the', 'Can\'t confirm without the router\'s name: {error}', { error: failed.error }) };
	if (hostname === '') return { error: t('sewr.core.views.backup.cant_confirm_without_the_routers', 'Can\'t confirm without the router\'s name, which couldn\'t be read.') };
	return { label: protect('confirm', t('sewr.core.common.type_router_name', 'Type the router\'s name, {name}, to confirm', { name: hostname ?? '…' })) };
}

// the name as typed is the router's (and the router gave one)
export const nameTyped = (hostname: string | undefined, typed: string) => !!hostname && typed === hostname;

// a restore confirmed for another check than the page has now
export const RESTORE_ASKED_CHANGED = () => t('sewr.core.views.backup.restore_asked_changed', 'The check changed since you were asked: nothing was restored. Ask again.');

// what a restore question asks about: the upload, and the files outside
// /etc it names (the controller restores only what was asked)
export interface RestoreAsked {
	id: string;
	outside: string[];
}
export const restoreAsked = (checked: { id: string; info: Pick<ArchiveInfo, 'outside'> }): RestoreAsked => ({ id: checked.id, outside: checked.info.outside.map(o => o.path) });

export const restoreQuestion = (name: string, files: number, kept: readonly string[] = [], outside: readonly OutsideFile[] = []) => ({
	ask: t('sewr.core.views.backup.restore_and_restart_the_router', 'Restore {name} and restart the router now?', { name }),
	detail: `${t('sewr.core.views.backup.its_files_replace_the_router', 'Its {files} files replace the router\'s at once (nothing undoes this), then the router restarts. Settings it doesn\'t have stay as they are.', { files })} `
		+ t('sewr.core.views.backup.unapplied_changes_are_lost_the', 'Unapplied changes are lost, the root password becomes the backup\'s, and if the backup has another LAN address, the router comes back there.')
		+ (kept.length ? ` ${keptText(kept)}` : '')
		+ (outside.length ? ` ${outsideText(outside)}` : ''),
	label: t('sewr.core.views.backup.restore_and_restart', 'Restore and restart'),
	strong: true,
});

export const resetQuestion = (staged: number) => ({
	ask: t('sewr.core.views.backup.erase_all_settings_and_restart', 'Erase all settings and restart now?'),
	detail: t('sewr.core.views.backup.nothing_undoes_this_download_a', '{staged, select, yes {Nothing undoes this: download a backup first if you may want them back. Every device loses the router until it\'s set up again, and your unapplied changes are lost.} other {Nothing undoes this: download a backup first if you may want them back. Every device loses the router until it\'s set up again.}}', { staged: staged ? 'yes' : 'no' }),
	label: t('sewr.core.views.backup.erase_and_restart', 'Erase and restart'),
	strong: true,
});

// --- making and downloading a backup

// a backup that couldn't be made, downloaded or saved (the client's path, too)
export const makeBackupErrorText = (why: string) => t('sewr.core.views.backup.couldn_t_make_the_backup', 'Couldn\'t make the backup: {why}', { why });

export type DownloadPhase = 'idle' | 'making' | 'downloading' | 'saving';

interface DownloadState {
	phase: DownloadPhase;
	packages: boolean; // with the installed packages' list (sysupgrade -k)
	progress: number; // bytes downloaded
	done?: { backup: Backup; name: string };
	error?: string;
}

// Makes a backup, downloads it and hands it to save (the client's: a
// download, a file), which says where it went (its name or path); one at
// a time. A save that fails says why as any other error. Leaving the page
// stops it between chunks (the router's copy removed), and nothing is
// saved (nor started, once gone).
export class BackupDownload extends PageActions<DownloadState> {
	#abort?: AbortController;

	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { phase: 'idle', progress: 0, packages: false }, on);
	}

	override stop(): void {
		this.#abort?.abort();
		super.stop();
	}

	// the next one with the installed packages' list, or not
	setPackages = (on: boolean): void => {
		if (this.state.phase === 'idle') this.set({ packages: on, done: undefined, error: undefined });
	};

	run = async (save: (bytes: Uint8Array, backup: Backup) => Promise<string> | string): Promise<boolean> => {
		if (this.stopped || this.state.phase !== 'idle') return false;
		this.set({ phase: 'making', progress: 0, done: undefined, error: undefined });
		const ctl = new AbortController();
		this.#abort = ctl;
		// made and not read to its end: stopped, it's removed
		let unread: Backup | undefined;
		try {
			return await this.guard(async () => {
				const backup = await makeBackup(this.ubus, { packages: this.state.packages });
				unread = backup;
				this.set({ phase: 'downloading' });
				const bytes = await downloadBackup(this.ubus, backup, progress => this.set({ progress }), ctl.signal);
				unread = undefined;
				ctl.signal.throwIfAborted();
				this.set({ phase: 'saving' });
				const name = await save(bytes, backup);
				this.set({ phase: 'idle', done: { backup, name } });
			}, e => ({ phase: 'idle', error: makeBackupErrorText(backupError(e)) }), { phase: 'idle' });
		} finally {
			if (ctl.signal.aborted && unread) void discardBackup(this.ubus, unread).catch(() => undefined);
			if (this.#abort === ctl) this.#abort = undefined;
		}
	};

	// what's said of the last one, gone (a new path typed)
	clear = (): void => this.set({ done: undefined, error: undefined });
}

export const downloadButtonText = (s: DownloadState) =>
	(s.phase === 'making' ? BACKUP_WORDS.making : s.phase === 'downloading' ? BACKUP_WORDS.downloading(s.progress) : s.phase === 'saving' ? BACKUP_WORDS.saving : BACKUP_WORDS.downloadButton);

// --- restoring

export type RestorePhase = 'idle' | 'uploading' | 'checking' | 'restoring';

interface RestoreState {
	phase: RestorePhase;
	progress: number; // bytes uploaded
	checked?: { id: string; info: ArchiveInfo; name: string };
	error?: string;
	restarting?: true; // restored: the router restarts (nothing else on the page runs)
}

// a file to restore: its name, and its bytes (read: the client's, which
// may fail; at most max + 1 of them needed: one more is too big, said so)
export interface BackupFile {
	name: string;
	read: (max: number) => Promise<Uint8Array>;
}

// Uploads a backup and has the router check it (an upload that fails part
// way, or that leaving the page stopped, is removed), then restores it
// given the router's name.
export class BackupRestore extends PageActions<RestoreState> {
	#abort?: AbortController;

	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { phase: 'idle', progress: 0 }, on);
	}

	override stop(): void {
		this.#abort?.abort();
		super.stop();
	}

	// another file chosen: what was checked goes
	clear = (): void => {
		if (this.state.phase === 'idle') this.set({ checked: undefined, error: undefined });
	};

	check = async (file: BackupFile | undefined): Promise<void> => {
		if (this.state.phase !== 'idle') return;
		if (!file) return this.set({ error: t('sewr.core.views.backup.choose_a_backup_file_first', 'Choose a backup file first') });
		// busy before the first wait: a second one can't start another
		this.set({ phase: 'uploading', progress: 0, checked: undefined, error: undefined });
		// the upload's id as soon as the router gave it: one that fails part way is removed
		let partial = '';
		const ctl = new AbortController();
		this.#abort = ctl;
		try {
			// the router's limit (2 MiB where it can't be asked)
			const limits = await uploadLimits(this.ubus, 'sewr-backup');
			const max = limits.max || UPLOAD_MAX;
			const bytes = await file.read(max);
			const bad = uploadError(bytes, max);
			if (bad) return this.set({ phase: 'idle', error: bad });
			const id = await uploadBackup(this.ubus, bytes, progress => this.set({ progress }), i => (partial = i), ctl.signal, limits);
			// the page left as the last chunk went: that goes too
			if (ctl.signal.aborted) throw new UploadCancelled();
			partial = '';
			this.set({ phase: 'checking' });
			const info = await checkUpload(this.ubus, id);
			this.set({ phase: 'idle', checked: { id, info, name: file.name } });
		} catch (e) {
			if (partial) await discardBackupUpload(this.ubus, partial).catch(() => undefined);
			this.set({ phase: 'idle' });
			if (isSessionGone(e)) return this.expired();
			this.set({ error: t('sewr.core.views.backup.couldn_t_check_the_file', 'Couldn\'t check the file: {error}', { error: backupError(e) }) });
		} finally {
			if (this.#abort === ctl) this.#abort = undefined;
		}
	};

	// The checked upload restored, given the name typed (hostname: the
	// router's) and what the question asked about (restoreAsked of the
	// check it showed): another check since, or other files outside /etc,
	// and nothing is sent.
	restore = async (typed: string, hostname: string | undefined, asked: RestoreAsked): Promise<void> => {
		const c = this.state.checked;
		if (!c || this.state.phase !== 'idle' || !nameTyped(hostname, typed) || archiveProblem(c.info)) return;
		const now = restoreAsked(c);
		if (asked.id !== now.id || asked.outside.length !== now.outside.length || asked.outside.some((p, i) => p !== now.outside[i])) return this.set({ error: RESTORE_ASKED_CHANGED() });
		this.set({ phase: 'restoring', error: undefined });
		await this.guard(async () => {
			// the question named the files outside /etc nothing covers (restoreQuestion)
			await restoreUpload(this.ubus, c.id, typed, { outside: now.outside });
			this.set({ phase: 'idle', restarting: true });
		}, e => ({ phase: 'idle', error: backupError(e), ...(e instanceof RecheckError ? { checked: undefined } : {}) }), { phase: 'idle' });
	};

	// the router is back from the restart (signed in again): the page as new
	done = (): void => this.set({ restarting: undefined, checked: undefined, error: undefined });
}

export const checkButtonText = (s: RestoreState) =>
	(s.phase === 'uploading' ? BACKUP_WORDS.uploading(s.progress) : s.phase === 'checking' ? BACKUP_WORDS.checking : BACKUP_WORDS.checkButton);

// --- factory reset

interface ResetState {
	busy: boolean;
	error?: string;
	restarting?: true;
}

export class ResetAction extends PageActions<ResetState> {
	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { busy: false }, on);
	}

	run = async (typed: string, hostname: string | undefined): Promise<void> => {
		if (this.state.busy || !nameTyped(hostname, typed)) return;
		this.set({ busy: true, error: undefined });
		await this.guard(async () => {
			await factoryReset(this.ubus, typed);
			this.set({ busy: false, restarting: true });
		}, e => ({ busy: false, error: t('sewr.core.views.backup.couldn_t_reset', 'Couldn\'t reset: {error}', { error: backupError(e) }) }), { busy: false });
	};

	// the router is back from the restart (signed in again)
	done = (): void => this.set({ restarting: undefined });
}

// --- /etc/sysupgrade.conf

interface KeepState {
	list?: KeepList;  // as loaded (or saved)
	text: string;     // as edited
	loadError?: string;
	busy: boolean;
	result?: { ok: boolean; text: string };
}

// The list as loaded and as edited, its errors (the lines the file had are
// left alone), and saving it if it's still as loaded.
export class KeepEditor extends PageActions<KeepState> {
	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { text: '', busy: false }, on);
	}

	load = async (): Promise<void> => {
		await this.guard(async () => {
			const list = await loadKeep(this.ubus);
			this.set({ list, text: list.text, loadError: undefined });
		}, e => ({ loadError: backupError(e) }));
	};

	edit = (text: string): void => this.set({ text, result: undefined });
	undo = (): void => this.set({ text: this.state.list?.text ?? '', result: undefined });

	save = async (): Promise<void> => {
		const { list, text, busy } = this.state;
		const v = keepView(this.state);
		if (!list || busy || v.errors.length || v.tooLong) return;
		this.set({ busy: true, result: undefined });
		await this.guard(async () => {
			const version = await saveKeep(this.ubus, text, list.version);
			const saved = text && !text.endsWith('\n') ? `${text}\n` : text;
			this.set({ list: { text: saved, version, exists: true }, text: saved, busy: false, result: { ok: true, text: KEEP_SAVED() } });
		}, e => ({ busy: false, result: { ok: false, text: t('sewr.core.common.couldnt_save', 'Couldn\'t save: {error}', { error: backupError(e) }) } }), { busy: false });
	};
}

// what's wrong with the text as edited (its size as written: the router
// adds a line break at the end), and whether it's changed (a trailing
// newline more or less isn't a change)
export function keepView({ list, text }: Pick<KeepState, 'list' | 'text'>) {
	return {
		errors: list ? keepErrors(text, list.text) : [],
		tooLong: new TextEncoder().encode(text).length + (text && !text.endsWith('\n') ? 1 : 0) > KEEP_MAX,
		dirty: !!list && text !== list.text && text !== `${list.text}\n` && `${text}\n` !== list.text,
	};
}

export const keepLoadErrorText = (error: string) => t('sewr.core.views.backup.can_t_read_the_list', 'Can\'t read the list: {error}', { error });
