// Backup and restore, factory reset, and the list of extra files a backup
// keeps, through the sewr-backup rpcd plugin (../../../packages/sewr/root/usr/
// share/rpcd/ucode/sewr-backup). Files travel as base64 in ubus calls:
// uhttpd serves nothing from /tmp, and cgi-io (LuCI's cgi-download and
// cgi-upload) comes with LuCI, not with every router. uhttpd takes
// requests of at most 64 KiB, so uploads go in chunks of UPLOAD_CHUNK
// bytes; downloads come in the plugin's chunks (256 KiB).
//
// The plugin checks everything here again; these checks are for saying
// what's wrong before sending.

import { refusal, Ubus, UbusError, UbusStatus, uploadChunks, type UploadInfo, uploadLimits } from './client.ts';
import { callError, PageError } from './errors.ts';
import { formatList } from './intl.ts';
import { fromBase64 } from './sha256.ts';
import { atMost } from './upload.ts';
import { t } from './i18n.ts';
import { aside, protect } from './locale.ts';

// the router said no, or something the page says as it is
export class BackupError extends PageError {}

// the router dropped its check of the upload (not_kept, unchecked): check again
export class RecheckError extends BackupError {}

// the files outside /etc nothing covers aren't the ones the user was shown
// and confirmed (outside): the list changed since the check, check again
export class OutsideError extends RecheckError {}

export const backupError = (e: unknown) => callError(e);

const BUSY = () => protect('error', t('sewr.core.backup.busy', 'The router is busy with another backup or restore: try again in a moment'));
export const BACKUP_OTHER_SESSION = () => protect('error', t('sewr.core.backup.another_sessions_backup_is', 'Another session\'s backup is on the router, not yet downloaded: try again once it is (or in 5 minutes)'));
const NOT_NAME = () => t('sewr.core.common.not_router_name', 'That isn\'t the router\'s name');

// The refusals every method that acts can give instead of doing what it
// does: restarting (a restore or reset happened: rebooting, or the reboot
// failed), busy (another command runs).
function refused(r: any): void {
	const no = refusal(r);
	if (no === 'restarting') throw new BackupError(r.rebooting
		? t('sewr.core.backup.the_router_is_restarting_after', 'The router is restarting after a restore or reset: wait for it to come back')
		: t('sewr.core.backup.the_settings_were_restored_but', 'The settings were restored, but the router didn\'t restart. Restart the router (System page) for them to take effect; nothing else runs here until then.'));
	if (no === 'busy') throw new BackupError(BUSY());
}

// why the router won't restore an entry, and why it can't read an
// archive at all, in words (api/ubus/sewr-backup.json has the codes); a
// code this client doesn't know, as it is
const ENTRY_WHY: Record<string, string> = {
	get unreadable_name() { return t('sewr.core.backup.entry_why.unreadable_name', 'unreadable name'); }, get absolute() { return t('sewr.core.backup.entry_why.absolute', 'absolute path'); }, get dotdot() { return t('sewr.core.backup.entry_why.dotdot', 'path with ..'); }, get outside_etc() { return t('sewr.core.backup.entry_why.outside_dir', 'a directory outside /etc'); }, get hard_link() { return t('sewr.core.backup.entry_why.hard_link', 'hard link'); },
	get volatile() { return t('sewr.core.backup.entry_why.volatile', 'under /proc, /sys, /dev, /tmp or /var (or led there by the router\'s symlinks)'); },
	get special() { return t('sewr.core.backup.entry_why.special', 'not a file, directory or symlink'); }, get setuid() { return t('sewr.core.backup.entry_why.setuid', 'setuid or setgid'); }, get under_symlink() { return t('sewr.core.backup.entry_why.under_symlink', 'under a symlink of the archive, or named like one'); }, get is_directory() { return t('sewr.core.backup.entry_why.is_directory', 'a file or link where the router, or the archive, has a directory'); }, get not_directory() { return t('sewr.core.backup.entry_why.not_directory', 'under a file (the router\'s, or one of the archive\'s)'); }, get not_regular() { return t('sewr.core.backup.entry_why.not_regular', 'not a regular file, where the new firmware adds accounts to it'); }, get dead_link() { return t('sewr.core.backup.entry_why.dead_link', 'through a symlink of the router that leads nowhere'); }, get left_out() { return t('sewr.core.backup.entry_why.left_out', 'a path a backup leaves out (overlay, the package databases)'); }, get unreadable_target() { return t('sewr.core.backup.entry_why.unreadable_target', 'unreadable link target'); },
};
const INVALID: Record<string, string> = {
	get not_gzip() { return t('sewr.core.backup.invalid.not_gzip', 'not a gzip file'); },
	get not_busybox_tar() { return t('sewr.core.backup.invalid.not_busybox_tar', 'this router\'s tar isn\'t busybox\'s (the tar package?), and only what busybox tar extracts is checked here: restore it with LuCI or over SSH'); },
	get too_slow() { return t('sewr.core.backup.invalid.too_slow', 'it took too long to read (a damaged archive?)'); },
	get too_long() { return t('sewr.core.backup.invalid.too_long', 'its list of files is longer than the router hands back (thousands of entries, or very long names)'); },
	get not_tar() { return t('sewr.core.backup.invalid.not_tar', 'not a tar archive'); },
	get unreadable_entry() { return t('sewr.core.backup.invalid.unreadable_entry', 'an entry this page can\'t read (another archive format, an odd owner name, or a name with a line break)'); },
	get empty() { return t('sewr.core.backup.invalid.empty', 'an empty archive'); },
};
const said = (table: Record<string, string>, code: string) => (Object.hasOwn(table, code) ? table[code] : code);

// --- what an archive holds (sewr-firmware's check_config says it the same way)

export interface ArchiveEntry {
	path: string; // as in the archive: etc/config/network
	type: 'file' | 'directory' | 'symlink';
	size: number;
	target?: string; // a symlink's
}

// a file outside /etc nothing on the router covers: restoring writes it
// only once confirmed
export interface OutsideFile {
	path: string;      // as in the archive
	exists: boolean;   // the router has it now: restoring replaces it
	package?: string;  // the installed package whose file it is
}

// what sysupgrade -k adds to a backup
export const PACKAGE_LIST_PATH = 'etc/backup/installed_packages.txt';

export interface ArchiveInfo {
	size: number;            // bytes of the .tar.gz
	files: ArchiveEntry[];   // what restoring writes (under /)
	rejected: { path: string; why: string; code: string }[]; // what makes it refuse, why in words (code: the router's)
	kept: string[];          // files outside /etc the router's live keep list (Files kept) or a package's settings files let in
	outside: OutsideFile[];  // files outside /etc nothing covers: restored once confirmed
	older: boolean;          // an older router's check: it refused every path outside /etc its keep list didn't cover (outside_etc)
	packages: boolean;       // it has the installed packages' list (sysupgrade -k)
	valid: boolean;          // restoring would go ahead
	invalid?: string;        // not an archive it can read at all: why
}

export function archiveInfo(r: any): ArchiveInfo {
	const files: ArchiveEntry[] = Array.isArray(r?.files) ? r.files.filter((f: any) => typeof f?.path === 'string').map((f: any): ArchiveEntry => ({
		path: f.path, type: f.type === 'directory' || f.type === 'symlink' ? f.type : 'file', size: Number(f.size) || 0,
		...(typeof f.target === 'string' ? { target: f.target } : {}),
	})) : [];
	// an older router (no outside) refused every path outside etc/ its keep list didn't cover as outside_etc
	const older = !Array.isArray(r?.outside);
	const why = (code: string) => (older && code === 'outside_etc' ? t('sewr.core.backup.entry_why.outside_etc', 'outside /etc, not in Files kept') : said(ENTRY_WHY, code));
	const rejected = Array.isArray(r?.rejected) ? r.rejected.filter((f: any) => typeof f?.path === 'string').map((f: any) => ({ path: f.path, why: why(String(f.why ?? '')), code: String(f.why ?? '') })) : [];
	const kept = Array.isArray(r?.kept) ? r.kept.filter((p: any) => typeof p === 'string') : [];
	const outside: OutsideFile[] = older ? [] : r.outside.filter((o: any) => typeof o?.path === 'string').map((o: any): OutsideFile => ({
		path: o.path, exists: o.exists === true, ...(typeof o.package === 'string' && o.package ? { package: o.package } : {}),
	}));
	const detail = typeof r?.detail === 'string' && r.detail.trim() ? ` (${r.detail.trim().slice(0, 300)})` : '';
	return {
		size: Number(r?.size) || 0, files, rejected, kept, outside, older, packages: files.some(f => f.path === PACKAGE_LIST_PATH && f.type === 'file'),
		valid: r?.valid === true && !rejected.length && files.length > 0,
		...(typeof r?.invalid === 'string' ? { invalid: `${said(INVALID, r.invalid)}${detail}` } : {}),
	};
}

// files outside /etc the keep list doesn't cover, as an older router
// (which refuses them) says: what to do
export const OUTSIDE_NOT_KEPT = () => protect('error', t('sewr.core.backup.outside_not_kept', 'Files outside /etc are restored only when the router\'s Files kept (/etc/sysupgrade.conf, or a package\'s list in /lib/upgrade/keep.d) lists them: add them there and check the backup again, or restore it with sysupgrade -r over SSH.'));

// What a check says, in a sentence; undefined when it's fine.
export function archiveProblem(a: ArchiveInfo): string | undefined {
	if (a.invalid) return protect('error', t('sewr.core.backup.this_isn_t_a_backup', 'This isn\'t a backup the router can restore: {invalid}.', { invalid: a.invalid }));
	if (a.rejected.length) {
		const n = a.rejected.length;
		const head = protect('error', t('sewr.core.backup.the_router_wont_restore', '{count, plural, one {The router won\'t restore this archive: one entry is refused (below).} other {The router won\'t restore this archive: # entries are refused (below).}}', { count: n }));
		// an older router's outside_etc: a file Files kept doesn't list
		return a.older && a.rejected.some(f => f.code === 'outside_etc') ? `${head} ${OUTSIDE_NOT_KEPT()}`
			: protect('error', t('sewr.core.backup.backups_made_by_sysupgrade_have', '{head} Backups made by sysupgrade -b don\'t have such entries.', { head }));
	}
	if (!a.files.length) return protect('error', t('sewr.core.backup.the_archive_has_no_files', 'The archive has no files.'));
	return undefined;
}

// --- making and downloading a backup

export interface Backup {
	id: string;
	info: ArchiveInfo;
}

// Makes a backup on the router (sysupgrade -b; packages: with the
// installed packages' list, sysupgrade -k -b): its id for downloadBackup
// and what it holds.
export async function makeBackup(ubus: Ubus, opts: { packages?: boolean } = {}): Promise<Backup> {
	let r: any;
	try {
		r = await ubus.with({ timeoutMs: 45_000 }).call('sewr-backup', 'backup', opts.packages ? { packages: true } : {});
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new BackupError(t('sewr.core.backup.making_the_backup_failed_on', 'Making the backup failed on the router (sysupgrade -b; the system log may say why)'));
		// an older router takes no packages argument
		if (opts.packages && e instanceof UbusError && e.hasStatus(UbusStatus.INVALID_ARGUMENT)) throw new BackupError(t('sewr.core.backup.router_cant_add_package_list', 'This router\'s sewr can\'t add the list of installed packages to a backup: update sewr, or make the backup without it'));
		throw e;
	}
	if (refusal(r) === 'no_packages') throw new BackupError(t('sewr.core.backup.no_package_database', 'The router has no package database to list (neither apk\'s nor opkg\'s): make the backup without the list of installed packages'));
	// another session's backup waits to be downloaded: the router keeps it (it's removed once read, discarded or 5 minutes untouched)
	if (refusal(r) === 'busy' && r.what === 'session') throw new BackupError(BACKUP_OTHER_SESSION());
	refused(r);
	if (refusal(r) === 'too_big') throw new BackupError(t('sewr.core.backup.the_backup_is_too_big', 'The backup is too big to download here ({size} bytes)', { size: r.size }));
	if (refusal(r)) throw new BackupError(t('sewr.core.backup.the_router_refused_to_make', 'The router refused to make a backup ({refusal})', { refusal: refusal(r) }));
	if (typeof r?.id !== 'string') throw new BackupError(t('sewr.core.backup.the_router_didn_t_make', 'The router didn\'t make a backup'));
	return { id: r.id, info: archiveInfo(r) };
}

// The backup's bytes, in the plugin's chunks; the router removes its copy
// once the last one is read. progress: bytes so far; signal: checked
// between chunks (aborted: its reason thrown).
export async function downloadBackup(ubus: Ubus, b: Backup, progress?: (bytes: number) => void, signal?: AbortSignal): Promise<Uint8Array> {
	return readChunks(ubus, 'backup_read', { id: b.id }, b.info.size, {
		progress, signal,
		gone: () => new BackupError(t('sewr.core.backup.the_backup_isn_t_on', 'The backup isn\'t on the router any more (another backup replaced it): make a new one')),
	});
}

// What a chunked download (backup_read's replies: { data, offset, next,
// size, end }) of size bytes adds up to. gone: NOT_FOUND's error; write:
// each chunk handed on as it comes instead of kept (the bytes returned are
// then empty); progress, signal: as downloadBackup's.
export async function readChunks(ubus: Ubus, method: string, args: Record<string, unknown>, size: number,
	opts: { gone: () => Error; failed?: (e: UbusError) => Error | undefined; progress?: (bytes: number) => void; signal?: AbortSignal; write?: (chunk: Uint8Array) => Promise<void> | void }): Promise<Uint8Array> {
	const parts: Uint8Array[] = [];
	let offset = 0;
	for (;;) {
		opts.signal?.throwIfAborted();
		let r: any;
		try {
			r = await ubus.call('sewr-backup', method, { ...args, offset });
		} catch (e) {
			if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) throw opts.gone();
			if (e instanceof UbusError) throw opts.failed?.(e) ?? e;
			throw e;
		}
		const data = typeof r?.data === 'string' ? fromBase64(r.data) : undefined;
		if (!data || r.offset !== offset || r.next !== offset + data.length || r.size !== size) throw new BackupError(t('sewr.core.backup.download_part_unreadable', 'The router sent a part of the download sewr can\'t read'));
		if (opts.write) await opts.write(data);
		else parts.push(data);
		offset = r.next;
		opts.progress?.(offset);
		if (r.end) break;
		if (!data.length || offset > size) throw new BackupError(t('sewr.core.backup.download_too_long', 'The router sent more than the download holds'));
	}
	if (offset !== size) throw new BackupError(t('sewr.core.backup.the_download_is_incomplete_of', 'The download is incomplete ({offset} of {size} bytes)', { offset, size }));
	const out = new Uint8Array(opts.write ? 0 : offset);
	let at = 0;
	for (const p of parts) {
		out.set(p, at);
		at += p.length;
	}
	return out;
}

// A backup not read to its end (a download stopped part way) removed from
// the router at once; gone already (read to its end, expired) is fine.
export async function discardBackup(ubus: Ubus, b: Backup): Promise<void> {
	try {
		await ubus.call('sewr-backup', 'backup_discard', { id: b.id });
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) return;
		throw e;
	}
}

// backup-<host>-2026-10-12.tar.gz, as LuCI names it
export function backupFileName(hostname: string, date = new Date()): string {
	const host = hostname.replace(/[^A-Za-z0-9._-]+/g, '_') || 'router';
	const d = [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
	return `backup-${host}-${d}.tar.gz`;
}

// --- uploading and restoring

// the plugin's limit, where the router doesn't say its own (upload_info)
export const UPLOAD_MAX = 2 * 1024 * 1024;

const tooBig = (max: number) => protect('error', t('sewr.core.backup.too_big_for_a_configuration', '{max, select, none {Too big for a settings backup} other {Too big for a settings backup (at most {max})}}', { max: atMost(max) }));

// What's wrong with a file to upload; undefined if it may be one. max: the
// router's limit (upload_info's), UPLOAD_MAX where it isn't known.
export function uploadError(bytes: Uint8Array, max = UPLOAD_MAX): string | undefined {
	if (!bytes.length) return t('sewr.core.common.file_empty', 'The file is empty');
	if (bytes.length > max) return tooBig(max);
	if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return t('sewr.core.backup.not_a_tar_gz_file', 'Not a .tar.gz file (a backup made by sewr, LuCI or sysupgrade -b)');
	return undefined;
}

// Uploads the file in chunks, in the size and up to the limit the router
// says (upload_info; given: already asked): its id on the router, for checkUpload and
// restoreUpload. progress: bytes so far; signal: stops it between chunks
// (UploadCancelled).
export async function uploadBackup(ubus: Ubus, bytes: Uint8Array, progress?: (bytes: number) => void, onId?: (id: string) => void, signal?: AbortSignal,
	given?: Pick<UploadInfo, 'max' | 'chunk'>): Promise<string> {
	const limits = given ?? await uploadLimits(ubus, 'sewr-backup');
	const bad = uploadError(bytes, limits.max || UPLOAD_MAX);
	if (bad) throw new BackupError(bad);
	return uploadChunks(ubus, 'sewr-backup', 'upload', bytes, {
		limits,
		progress,
		onId,
		signal,
		failed: e => {
			if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) return new BackupError(t('sewr.core.upload.replaced', 'Another upload replaced this one on the router: try again'));
			if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) return new BackupError(t('sewr.core.backup.storing_the_upload_failed_on', 'Storing the upload failed on the router (is /tmp full?)'));
			return e;
		},
		refused: r => {
			refused(r);
			if (refusal(r) === 'too_big') throw new BackupError(tooBig(Number(r.max) || 0));
			if (refusal(r)) throw new BackupError(t('sewr.core.backup.the_router_refused_the_upload', 'The router refused the upload ({refusal})', { refusal: refusal(r) }));
		},
	});
}

// Removes an upload that failed part way (or is gone already).
// Busy (a check of it runs) isn't done: it throws, the upload stays.
export async function discardBackupUpload(ubus: Ubus, id: string): Promise<void> {
	let r: any;
	try {
		r = await ubus.call('sewr-backup', 'discard', { id });
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) return;
		throw e;
	}
	refused(r);
	if (refusal(r)) throw new BackupError(t('sewr.core.backup.the_router_refused_to_remove', 'The router refused to remove the upload ({refusal})', { refusal: refusal(r) }));
}

const goneError = (e: unknown) => {
	if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) return new BackupError(t('sewr.core.backup.the_upload_isn_t_on', 'The upload isn\'t on the router any more (another upload replaced it): upload the file again'));
	return e;
};

// What the uploaded archive holds, and whether the router would restore it.
export async function checkUpload(ubus: Ubus, id: string): Promise<ArchiveInfo> {
	let r: any;
	try {
		r = await ubus.with({ timeoutMs: 45_000 }).call('sewr-backup', 'check_upload', { id });
	} catch (e) {
		throw goneError(e);
	}
	refused(r);
	if (refusal(r) === 'incomplete') throw new BackupError(t('sewr.core.backup.the_upload_is_incomplete_of', 'The upload is incomplete ({received} of {size} bytes): upload the file again', { received: r.received, size: r.size }));
	if (refusal(r)) throw new BackupError(t('sewr.core.backup.the_router_refused_to_check', 'The router refused to check it ({refusal})', { refusal: refusal(r) }));
	return archiveInfo(r);
}

// Restores the upload (checked valid) and reboots, given the router's
// name (the user typed it): the router answers before it reboots, and a
// call that gets no answer, or that rpcd gave up on (TIMEOUT), counts as
// rebooting too. outside: the paths of the check's files outside /etc
// nothing covers (ArchiveInfo's outside) the user was shown and confirmed,
// which are written too (the router wants exactly the set it checked).
// Throws BackupError when it refused or failed (nothing restored, or
// sysupgrade -r failed part way); OutsideError for files outside /etc
// not confirmed.
export async function restoreUpload(ubus: Ubus, id: string, hostname: string, opts: { outside?: readonly string[] } = {}): Promise<'rebooting'> {
	if (!hostname) throw new BackupError(t('sewr.core.common.confirm_needs_name', 'Can\'t confirm without the router\'s name'));
	let r: any;
	try {
		r = await ubus.with({ timeoutMs: 45_000 }).call('sewr-backup', 'restore', { id, hostname, ...(opts.outside?.length ? { outside: opts.outside } : {}) });
	} catch (e) {
		if (e instanceof UbusError && (e.unreachable || e.hasStatus(UbusStatus.TIMEOUT))) return 'rebooting';
		throw goneError(e);
	}
	refused(r);
	const no = refusal(r);
	if (no === 'hostname') throw new BackupError(NOT_NAME());
	if (no === 'not_kept') {
		const paths = Array.isArray(r.paths) ? r.paths.filter((p: any) => typeof p === 'string') : [];
		throw new RecheckError(paths.length
			? t('sewr.core.backup.files_kept_changed_since_the', 'Files kept changed since the check, and no longer lists {paths}: nothing was restored. {outside_not_kept}', { paths: paths.map((p: string) => `/${p}`).join(', '), outside_not_kept: OUTSIDE_NOT_KEPT() })
			: t('sewr.core.backup.files_kept_changed_some', 'Files kept changed since the check, and no longer lists some of its files outside /etc: nothing was restored. {outside_not_kept}', { outside_not_kept: OUTSIDE_NOT_KEPT() }));
	}
	if (no === 'outside') {
		const paths: string[] = Array.isArray(r.paths) ? r.paths.filter((p: any) => typeof p === 'string') : [];
		throw new OutsideError(t('sewr.core.backup.outside_unconfirmed', '{count, plural, =0 {The files outside /etc that Files kept doesn\'t list changed since the check (now none): nothing was restored. Check the backup again.} one {The files outside /etc that Files kept doesn\'t list changed since the check (now one: {paths}): nothing was restored. Check the backup again.} other {The files outside /etc that Files kept doesn\'t list changed since the check (now #: {paths}): nothing was restored. Check the backup again.}}',
			{ count: paths.length, paths: pathsText(paths) }));
	}
	if (no === 'unchecked') throw new RecheckError(t('sewr.core.backup.the_router_hasn_t_checked', 'The router hasn\'t checked this upload (or found it can\'t be restored): upload and check it again'));
	if (no) throw new BackupError(t('sewr.core.backup.the_router_refused_to_restore', 'The router refused to restore this archive ({no})', { no }));
	if (r?.restored === true) return 'rebooting';
	if (r?.failed) throw new BackupError(r.output
		? t('sewr.core.backup.restoring_failed_output', 'Restoring failed on the router; some files may have been replaced already ({output}). Check the settings, or restore again.', { output: r.output })
		: t('sewr.core.backup.restoring_failed_on_the_router', 'Restoring failed on the router; some files may have been replaced already. Check the settings, or restore again.'));
	throw new BackupError(t('sewr.core.backup.the_router_didn_t_say', 'The router didn\'t say it restored the archive'));
}

// archive paths as absolute ones, the first `most` of them
export function pathsText(paths: readonly string[], most = 20): string {
	const shown = paths.slice(0, most).map(p => `/${p.replace(/^\.\//, '')}`);
	return formatList(paths.length > most ? [...shown, t('sewr.core.common.count_more', '{count} more', { count: paths.length - most })] : shown);
}

// --- the installed packages' list (sysupgrade -k)

// what sysupgrade -k wrote for a package: rom (it came with that image,
// even if upgraded since), overlay (installed later), unknown (no overlay
// to tell, as on ext4 images)
export type PackageFrom = 'rom' | 'overlay' | 'unknown';

export interface PackageListEntry {
	name: string;
	from: PackageFrom;
	installed: boolean; // installed now
}

export interface PackageList {
	exists: boolean;               // /etc/backup/installed_packages.txt is there
	time?: number;                 // when it was written (Unix seconds)
	packages: PackageListEntry[];  // by name
	skipped: number;               // lines that weren't a package
}

// The list a restore of a backup made with it, or a flash keeping it
// (-k), left on the router, with what's installed now. Nothing on the
// router reinstalls from it: reinstallOffer says what to install.
export async function loadPackageList(ubus: Ubus): Promise<PackageList> {
	const r = await ubus.call<any>('sewr-backup', 'package_list');
	if (refusal(r) === 'unreadable') throw new BackupError(t('sewr.core.backup.package_list_unreadable', 'The router can\'t read /etc/backup/installed_packages.txt (not a file, or over {kib} KiB)', { kib: Math.floor((Number(r.max) || 262144) / 1024) }));
	if (refusal(r)) throw new BackupError(t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: refusal(r) }));
	if (r?.exists !== true) return { exists: false, packages: [], skipped: 0 };
	const froms = new Set(['rom', 'overlay', 'unknown']);
	const packages = Array.isArray(r.packages) ? r.packages.filter((p: any) => typeof p?.name === 'string' && froms.has(p.from)).map((p: any): PackageListEntry => ({ name: p.name, from: p.from, installed: p.installed === true })) : [];
	return { exists: true, ...(typeof r.time === 'number' ? { time: r.time } : {}), packages, skipped: Number(r.skipped) || 0 };
}

// Removes the list (only the one loaded: time, its time), and the offer
// with it; nothing installed changes. Gone already is fine.
export async function forgetPackageList(ubus: Ubus, time: number | undefined): Promise<void> {
	const r = await ubus.call<any>('sewr-backup', 'forget_package_list', time === undefined ? {} : { time });
	refused(r);
	const no = refusal(r);
	if (no === 'changed') throw new BackupError(t('sewr.core.backup.package_list_changed', 'Another list of installed packages is on the router now (a backup made with the list writes one): nothing was removed. Look at it again.'));
	if (no === 'not_file') throw new BackupError(t('sewr.core.backup.package_list_not_file', '/etc/backup/installed_packages.txt isn\'t a file root owns: the router leaves it as it is (remove it over SSH)'));
	if (no) throw new BackupError(t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: no }));
}

// What to offer to install from the list: the packages not installed now,
// those added after the image (overlay) ticked, the others (the image's
// own, which a new image may have dropped or renamed, and those the
// router couldn't tell) not.
export function reinstallOffer(list: PackageList): { added: string[]; other: string[] } {
	const missing = list.packages.filter(p => !p.installed);
	return { added: missing.filter(p => p.from === 'overlay').map(p => p.name), other: missing.filter(p => p.from !== 'overlay').map(p => p.name) };
}

// what restoring the list does and doesn't, as said where it's offered
export const PACKAGE_LIST_NOTE = () => aside('explain', t('sewr.core.backup.explain.package_list_note', 'The list of installed packages (sysupgrade -k) is a file in the backup, /etc/backup/installed_packages.txt: restoring it puts the file back and installs nothing. Packages missing afterwards can be installed by name from it, at the versions the package lists have now, from the repositories the router has.'));

// --- factory reset

export interface ResetInfo {
	supported: boolean; // the router has an overlay to erase
	hostname: string;   // what the user types to confirm
}

export async function loadResetInfo(ubus: Ubus): Promise<ResetInfo> {
	const r = await ubus.call<any>('sewr-backup', 'reset_info');
	return { supported: r?.supported === true, hostname: typeof r?.hostname === 'string' ? r.hostname : '' };
}

// Erases every setting and reboots (firstboot -r -y). Like a reboot, a
// call that gets no answer, or that rpcd gave up on, counts as done.
export async function factoryReset(ubus: Ubus, hostname: string): Promise<void> {
	let r: any;
	try {
		r = await ubus.with({ timeoutMs: 30_000 }).call('sewr-backup', 'factory_reset', { hostname });
	} catch (e) {
		if (e instanceof UbusError && (e.unreachable || e.hasStatus(UbusStatus.TIMEOUT))) return;
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_SUPPORTED)) throw new BackupError(t('sewr.core.backup.this_router_can_t_be', 'This router can\'t be reset this way (no overlay file system to erase)'));
		throw e;
	}
	refused(r);
	if (refusal(r) === 'hostname') throw new BackupError(NOT_NAME());
	if (refusal(r)) throw new BackupError(t('sewr.core.backup.the_router_refused_the_reset', 'The router refused the reset ({refusal})', { refusal: refusal(r) }));
	if (!r?.reset) throw new BackupError(r?.output
		? t('sewr.core.backup.reset_failed_output', 'The reset failed on the router ({output})', { output: r.output })
		: t('sewr.core.backup.the_reset_failed_on_the', 'The reset failed on the router'));
}

// --- /etc/sysupgrade.conf

export interface KeepList {
	text: string;
	version: string;
	exists: boolean;
}

export async function loadKeep(ubus: Ubus): Promise<KeepList> {
	const r = await ubus.call<any>('sewr-backup', 'keep');
	if (refusal(r) === 'unreadable') throw new BackupError(t('sewr.core.backup.the_router_can_t_read', 'The router can\'t read /etc/sysupgrade.conf (not a file, or longer than {kib} KiB): edit it over SSH', { kib: Math.floor((Number(r.max) || KEEP_MAX) / 1024) }));
	if (refusal(r)) throw new BackupError(t('sewr.core.backup.the_router_refused_to_read', 'The router refused to read /etc/sysupgrade.conf ({refusal})', { refusal: refusal(r) }));
	return { text: typeof r?.text === 'string' ? r.text : '', version: String(r?.version ?? ''), exists: r?.exists === true };
}

export const KEEP_MAX = 16384;

// What's wrong with a line of sysupgrade.conf; undefined if it's fine.
// sysupgrade hands the lines to find unquoted: a line is one path or
// glob, absolute, without spaces (they'd split it into find's options).
export function keepLineError(line: string): string | undefined {
	if (line === '' || line.startsWith('#')) return undefined;
	if (/[\x00-\x1f\x7f]/.test(line)) return t('sewr.core.backup.no_tabs_or_other', 'No tabs or other control characters');
	if (!line.startsWith('/')) return t('sewr.core.backup.a_path_starting_with_or', 'A path starting with / (or a comment starting with #)');
	if (/ /.test(line)) return t('sewr.core.backup.no_spaces_sysupgrade_splits_a', 'No spaces: sysupgrade splits a line at them');
	// "/" and a name after it, a "/" at the end allowed (a directory)
	const parts = line.slice(1).replace(/\/$/, '').split('/');
	if (parts.includes('..')) return t('sewr.core.backup.no_in_the_path', 'No .. in the path');
	if (parts.some(p => p === '' || p === '.')) return t('sewr.core.backup.no_or_in_the_path', 'No // or /./ in the path');
	if (/[*?[]/.test(parts[0])) return t('sewr.core.backup.name_the_top_directory_not', 'Name the top directory (not / or a glob like /*)');
	if (['proc', 'sys', 'dev', 'tmp', 'var'].includes(parts[0])) return t('sewr.core.backup.not_under_a_backup_can', 'Not under /{dir}: a backup can\'t hold what\'s there', { dir: parts[0] });
	if (new TextEncoder().encode(line).length > 1024) return t('sewr.core.common.too_long', 'Too long');
	return undefined;
}

// A line's check, given the file as loaded (before): a line it had is
// left alone (the router keeps those as they are).
export function keepLineCheck(before: string): (line: string) => string | undefined {
	const had = new Set(before.split('\n'));
	return line => (had.has(line) ? undefined : keepLineError(line));
}

// The lines with errors (number from 1, and what's wrong), keepLineCheck's.
export function keepErrors(text: string, before: string): { line: number; error: string }[] {
	const check = keepLineCheck(before);
	return text.split('\n').flatMap((l, i) => {
		const error = check(l);
		return error ? [{ line: i + 1, error }] : [];
	});
}

// Writes the list if it's still as loaded: the new version. Throws
// BackupError for a conflict or a line the router refused.
export async function saveKeep(ubus: Ubus, text: string, version: string): Promise<string> {
	const r = await ubus.call<any>('sewr-backup', 'set_keep', { text, version });
	refused(r);
	const no = refusal(r);
	if (no === 'conflict') throw new BackupError(t('sewr.core.backup.the_list_changed_on_the', 'The list changed on the router since it was loaded: reload it and make your change again'));
	if (no === 'invalid_line') throw new BackupError(t('sewr.core.common.router_refuses_line', 'The router doesn\'t take line {line}', { line: r.line }));
	if (no) throw new BackupError(t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: no }));
	if (typeof r?.version !== 'string') throw new BackupError(t('sewr.core.backup.the_router_didnt_say', 'The router didn\'t say the list was written'));
	return r.version;
}
