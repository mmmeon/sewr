// Local files, the terminal's stand-in for the browser's file picker and
// downloads: a path as typed (~ for the home directory, relative to where
// sewr was started), a backup written to one (never over a file that's
// there unless that was asked first: replace; readable by its owner only,
// it holds the router's secrets; whole or not at all), a backup to restore read whole (at most
// a byte past what the router takes, so a file that's too big is said so
// without reading it all), and a firmware image read a chunk at a time as
// it's sent, hashed as it's read (it needn't fit in memory), and a package
// page's upload the same way, unhashed, never through a link. Errors are
// said as the page shows them (fileError).

import { aside, type BackupFile, BINARY_MAX, fileBytesText, type ImageFile, protect, sentences, t, TEXT_MAX, type UploadFile } from '@sewr/core';
import { createHash, randomBytes } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { constants, type FileHandle, link, lstat, open, readlink, realpath, rename, stat, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

// said of every path typed
export const LOCAL_PATH = () => sentences(aside('explain', t('sewr.tui.files.explain.local_path', 'A local path')), aside('hint', t('sewr.tui.files.hint.home', '(~ for your home directory)')));
// the same as sentences of their own, before a help
export const LOCAL_PATH_SENTENCES = () => sentences(aside('explain', t('sewr.tui.files.explain.local_path_sentence', 'A local path.')), aside('hint', t('sewr.tui.files.hint.home_sentence', '~ is your home directory.')));
// a field that reads a local file into a text, and what it says
export const FROM_LOCAL_FILE = () => t('sewr.tui.files.from_a_local_file', 'From a local file');
export const fromLocalFileHelp = (kib: number) => aside('explain', t('sewr.tui.files.explain.a_file_of_at_most', '{local_path}, a file of at most {kib} KiB: it takes the text\'s place, unsaved', { local_path: LOCAL_PATH(), kib }));
// the same for a file saved
export const LOCAL_PATH_SAVED = () => aside('explain', t('sewr.tui.files.explain.local_path_saved', '{local_path}; the file is readable by you only', { local_path: LOCAL_PATH() }));

// a path as typed: ~ and ~/… under home, the rest from cwd
export function localPath(typed: string, cwd = process.cwd(), home = homedir()): string {
	const tv = typed.trim();
	if (tv === '~') return home;
	if (tv.startsWith('~/')) return resolve(home, tv.slice(2));
	return resolve(cwd, tv);
}

// an error with a file, in words (path: as the user knows it)
export function fileError(e: unknown, path: string): string {
	const code = (e as NodeJS.ErrnoException)?.code;
	switch (code) {
		case 'ENOENT': return t('sewr.tui.files.there_s_no', 'There\'s no {path}', { path });
		case 'EACCES': case 'EPERM': return t('sewr.tui.files.not_allowed_to_use', 'Not allowed to use {path}', { path });
		case 'EISDIR': return t('sewr.tui.files.is_a_directory', '{path} is a directory', { path });
		case 'ENOTDIR': return t('sewr.tui.files.a_part_of_isn_t', 'A part of {path} isn\'t a directory', { path });
		case 'EEXIST': return t('sewr.tui.files.is_there_already', '{path} is there already', { path });
		case 'ENOSPC': return t('sewr.tui.files.no_room_left_for', 'No room left for {path}', { path });
		case 'EROFS': return t('sewr.tui.files.is_on_a_read_only', '{path} is on a read-only file system', { path });
		default: return (e as Error)?.message ?? String(e);
	}
}

// A file's error said the page's way: thrown as an Error with the words
// (the page's controllers show an error's message).
const said = (e: unknown, path: string) => new Error(fileError(e, path));

// what's at path: nothing, a directory, or something else (a file: in the
// way; a link to nothing there yet too, which a save would write through)
export async function pathKind(path: string): Promise<'none' | 'directory' | 'file'> {
	try {
		return (await stat(path)).isDirectory() ? 'directory' : 'file';
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw said(e, path);
		return (await lstat(path).catch(() => undefined))?.isSymbolicLink() ? 'file' : 'none';
	}
}

// Where a save over path writes: the file a symlink leads to, followed
// link by link while that file isn't there yet (realpath can't); path
// itself when it isn't a link.
async function saveTarget(path: string): Promise<string> {
	for (let at = path, hops = 0; hops < 40; hops++) {
		const real = await realpath(at).catch(() => undefined);
		if (real) return real;
		const to = await readlink(at).catch(() => undefined);
		if (to === undefined) return at;
		at = resolve(dirname(at), to);
	}
	return path;
}

// How the file is written and linked or copied in (tests: a write that
// fails half way, a file system without hard links, a copy that fails
// before or after it made the file at the path).
type Write = (h: FileHandle, bytes: Uint8Array) => Promise<unknown>;
export interface SaveIo {
	write?: Write;
	link?: (from: string, to: string) => Promise<void>;
	create?: (path: string) => Promise<FileHandle>; // the copy's file, not over one there
	copy?: Write; // the copy's bytes into it
}
const createNew = (path: string) => open(path, 'wx', 0o600);
const writeAll: Write = (h, bytes) => h.writeFile(bytes);
// what link() says where the file system has no hard links (vfat, exFAT,
// some CIFS and FUSE mounts) or no more of them for the file
const NO_LINKS = new Set(['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK']);
const codeOf = (e: unknown) => (e as NodeJS.ErrnoException)?.code ?? '';

// a directory's entries on disk (where it can't be synced, as it is)
async function syncDir(dir: string): Promise<void> {
	let h: FileHandle | undefined;
	try {
		h = await open(dir, constants.O_RDONLY);
		await h.sync();
	} catch (e) {
		if (!['EINVAL', 'EISDIR', 'EPERM', 'EBADF'].includes(codeOf(e))) throw e;
	} finally {
		await h?.close().catch(() => undefined);
	}
}

// Without hard links: the finished temporary file (tmp) copied, a chunk at
// a time, into a file made at path, never over one there ('wx': a file
// that came there meanwhile stays, and this fails). One cut short (the
// disk full) goes, as this save made it; failing before it was made,
// whatever came there meanwhile stays.
async function copyIn(tmp: string, path: string, create: (path: string) => Promise<FileHandle>, copy: Write): Promise<void> {
	let h: FileHandle | undefined;
	let from: FileHandle | undefined;
	try {
		h = await create(path);
		from = await open(tmp, 'r');
		const buf = new Uint8Array(1 << 20);
		for (;;) {
			const { bytesRead } = await from.read(buf, 0, buf.length, null);
			if (!bytesRead) break;
			await copy(h, buf.subarray(0, bytesRead));
		}
		await h.sync();
		await h.close();
	} catch (e) {
		if (h) {
			await h.close().catch(() => undefined);
			await unlink(path).catch(() => undefined);
		}
		throw e;
	} finally {
		await from?.close().catch(() => undefined);
	}
}

// The temporary files being written: removed if sewr exits before they're
// finished (an exit, Ctrl-C after the shell's question), or is ended by
// SIGTERM or SIGHUP (the terminal closed): sewr has no handlers of its own
// for those, so once they're removed the signal is raised again and ends
// it as it would have (unless something else has taken it meanwhile).
const unfinished = new Set<string>();
let onExit = false;
function removeUnfinished() {
	for (const f of unfinished) try {
		unlinkSync(f);
	} catch { /* gone already */ }
	unfinished.clear();
}
function track(tmp: string) {
	unfinished.add(tmp);
	if (onExit) return;
	onExit = true;
	process.once('exit', removeUnfinished);
	for (const sig of ['SIGTERM', 'SIGHUP'] as const) {
		process.once(sig, () => {
			removeUnfinished();
			if (process.listenerCount(sig) === 0) process.kill(process.pid, sig);
		});
	}
}

// A file written as it comes (a download too big to keep whole, a flash
// partition), readable by its owner only: to a file of its own next to
// path first (written out, on disk), which then takes path's place
// (replace: over the one there, which was asked first; a symlink's file,
// the link staying one) or, not replacing, becomes path only while nothing
// is there (another file that came meanwhile is left; without hard links,
// copied in so too). Discarded or failing, it goes and whatever was at
// path stays as it was; one left unfinished goes when sewr exits.
export interface FileSink {
	write: (chunk: Uint8Array) => Promise<void>;
	close: () => Promise<void>;
	discard: () => Promise<void>;
}

export async function fileSink(path: string, replace = false, io: SaveIo = {}): Promise<FileSink> {
	const { write = writeAll, link: linkTo = link, create = createNew, copy = writeAll } = io;
	let target: string, tmp: string, dir: string;
	let h: FileHandle | undefined;
	try {
		target = replace ? await saveTarget(path) : path;
		dir = dirname(target);
		tmp = join(dir, `.${basename(target)}.${process.pid}.${randomBytes(4).toString('hex')}.part`);
		h = await open(tmp, 'wx', 0o600);
	} catch (e) {
		throw said(e, path);
	}
	track(tmp);
	const discard = async () => {
		await h?.close().catch(() => undefined);
		h = undefined;
		await unlink(tmp).catch(() => undefined);
		unfinished.delete(tmp);
	};
	return {
		write: async chunk => {
			try {
				await write(h!, chunk);
			} catch (e) {
				throw said(e, path);
			}
		},
		close: async () => {
			try {
				await h!.sync();
				await h!.close();
				h = undefined;
				if (replace) await rename(tmp, target);
				else {
					try {
						await linkTo(tmp, target);
					} catch (e) {
						if (!NO_LINKS.has(codeOf(e))) throw e;
						await copyIn(tmp, target, create, copy);
					}
				}
			} catch (e) {
				await discard();
				throw said(e, path);
			}
			// the file is at path now: what's left is tidying, which doesn't fail the save
			unfinished.delete(tmp);
			// (a link to it left beside it: tried again when sewr exits)
			if (!replace) await unlink(tmp).catch(() => void unfinished.add(tmp));
			await syncDir(dir).catch(() => undefined);
		},
		discard,
	};
}

// Writes bytes to path as fileSink does: whole or not at all.
export async function saveFile(path: string, bytes: Uint8Array, replace = false, io: SaveIo = {}): Promise<void> {
	const sink = await fileSink(path, replace, io);
	try {
		await sink.write(bytes);
	} catch (e) {
		await sink.discard();
		throw e;
	}
	await sink.close();
}

// Bytes to a typed path, for what's shown or fetched (a peer's .conf, a
// download block's file): readable by its owner only, never through a link
// (it may hold a key), asked before replacing a file. open: whether what
// asked is still there once a question's answered.
export async function saveAsked(typed: string, bytes: Uint8Array, ask: (q: { text: string; yes: string; onYes: () => void }) => void, say: (s: { text: string; error?: boolean }) => void,
	stillOpen: () => boolean = () => true): Promise<void> {
	const to = localPath(typed);
	const write = async (replace: boolean) => {
		try {
			await saveFile(to, bytes, replace);
			say({ text: protect('state', t('sewr.tui.files.saved_to_readable_by_you', 'Saved to {to} (readable by you only).', { to })) });
		} catch (e) {
			say({ text: fileError(e, to), error: true });
		}
	};
	let kind;
	try {
		if ((await lstat(to).catch(() => undefined))?.isSymbolicLink())
			return say({ text: t('sewr.tui.files.is_a_link_to_give', '{to} is a link to {target}; give the file\'s own path', { to, target: await readlink(to) }), error: true });
		kind = await pathKind(to);
	} catch (e) {
		return say({ text: fileError(e, to), error: true });
	}
	if (kind === 'directory') return say({ text: t('sewr.tui.common.is_a_directory', '{to} is a directory: add the file\'s name', { to }), error: true });
	if (kind === 'file') return ask({ text: t('sewr.tui.files.replace_a_file_of_that', 'Replace {to}? A file of that name is there already.', { to }), yes: t('sewr.tui.common.replace_it', 'Replace it'), onYes: () => {
		// what asked may have gone while it was asked
		if (stillOpen()) void write(true);
	} });
	await write(false);
}

// A local file's text, as a textarea takes it: a regular file only (a
// link to one followed), read no further than it may be; binary: its bytes
// as base64.
export async function panelFile(typed: string, binary?: boolean): Promise<string> {
	const to = localPath(typed);
	const max = binary ? BINARY_MAX : TEXT_MAX;
	let h;
	try {
		// not blocking: a FIFO would wait for a writer before the check below
		h = await open(to, constants.O_RDONLY | constants.O_NONBLOCK);
	} catch (e) {
		throw new Error(fileError(e, to));
	}
	try {
		if (!(await h.stat()).isFile()) throw new Error(`${to} isn't a regular file`);
		const buf = Buffer.alloc(max + 1);
		const { bytesRead } = await h.read(buf, 0, buf.length, 0);
		if (bytesRead > max) throw new Error(`${to} is larger than ${max / 1024} KiB`);
		const got = fileBytesText(buf.subarray(0, bytesRead), binary);
		if ('error' in got) throw new Error(`${to}: ${got.error}`);
		return got.text;
	} catch (e) {
		throw e instanceof Error && !(e as NodeJS.ErrnoException).code ? e : new Error(fileError(e, to));
	} finally {
		await h.close();
	}
}

// a regular file's size (a directory, a device: said so)
async function fileSize(path: string): Promise<number> {
	let s;
	try {
		s = await stat(path);
	} catch (e) {
		throw said(e, path);
	}
	if (s.isDirectory()) throw new Error(`${path} is a directory`);
	if (!s.isFile()) throw new Error(`${path} isn't a regular file`);
	return s.size;
}

async function opened(path: string): Promise<FileHandle> {
	try {
		return await open(path, constants.O_RDONLY);
	} catch (e) {
		throw said(e, path);
	}
}

// up to length bytes at offset (fewer only at the file's end)
async function readAt(h: FileHandle, offset: number, length: number, path: string): Promise<Uint8Array> {
	const buf = new Uint8Array(length);
	let got = 0;
	try {
		while (got < length) {
			const { bytesRead } = await h.read(buf, got, length - got, offset + got);
			if (!bytesRead) break;
			got += bytesRead;
		}
	} catch (e) {
		throw said(e, path);
	}
	return got === length ? buf : buf.subarray(0, got);
}

// A backup to restore (core's BackupFile): read whole when it's sent, at
// most max + 1 bytes (max: the router's; one more than it takes is too
// big, said so).
export function backupFile(path: string): BackupFile {
	return {
		name: basename(path),
		read: async max => {
			const size = await fileSize(path);
			const h = await opened(path);
			try {
				return await readAt(h, 0, Math.min(size, max + 1), path);
			} finally {
				await h.close().catch(() => undefined);
			}
		},
	};
}

// A firmware image (core's ImageFile), its size as it is now: opened, a
// chunk read at a time (each once, in order) and hashed as it's read;
// closed once the upload is over.
export async function imageFile(path: string): Promise<ImageFile> {
	const size = await fileSize(path);
	return {
		name: basename(path), size,
		open: async () => {
			const h = await opened(path);
			const hash = createHash('sha256');
			let next = 0; // the bytes hashed so far: a read out of order isn't hashed again
			return {
				data: {
					size,
					read: async (offset: number, length: number) => {
						const part = await readAt(h, offset, length, path);
						if (offset === next) {
							hash.update(part);
							next += part.length;
						}
						return part;
					},
				},
				// the hash of what was read, if it was all read in order
				hash: async () => (next === size ? hash.digest('hex') : undefined),
				close: () => h.close(),
			};
		},
	};
}

// A package page's upload (core's UploadFile): a regular file, not a link
// (the path's last part: lstat, then opened without following one, and
// checked again as opened), its size as it is now, read a chunk at a time
// as it's sent; closed once the upload is over.
export async function uploadFile(path: string): Promise<UploadFile> {
	let s;
	try {
		s = await lstat(path);
	} catch (e) {
		throw said(e, path);
	}
	if (s.isSymbolicLink()) throw new Error(`${path} is a link: give the file it leads to`);
	if (s.isDirectory()) throw new Error(`${path} is a directory`);
	if (!s.isFile()) throw new Error(`${path} isn't a regular file`);
	const size = s.size;
	return {
		name: basename(path), size,
		open: async () => {
			let h: FileHandle;
			try {
				// (not blocking: a FIFO put there meanwhile would wait for a writer)
				h = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
			} catch (e) {
				throw said(e, path);
			}
			const now = await h.stat().catch(() => undefined);
			if (!now?.isFile() || now.ino !== s.ino || now.dev !== s.dev || now.size !== size) {
				await h.close().catch(() => undefined);
				throw new Error(`${path} changed: give it again`);
			}
			return { data: { size, read: (offset: number, length: number) => readAt(h, offset, length, path) }, close: () => h.close() };
		},
	};
}
