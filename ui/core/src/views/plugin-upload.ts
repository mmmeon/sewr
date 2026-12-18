// A package page's upload block (docs/extensions.md, An upload block): a
// file sent in chunks to the definition's own object (ID-sewr), as
// Firmware, Packages and Backup send theirs (the client's uploadChunks;
// the plugin's sewr.upload store and its four methods, by their names:
// upload_info, upload, check_upload, discard), then checked by it
// (check_upload: its notes, or its refusal, said as a button's are). Once
// the check passed, the page's buttons that take { "upload": true } get
// its id. What's on the router from an earlier visit (this session's) or
// another session's is said as Firmware and Packages say it; it can be
// checked, removed or replaced. PageUpload holds the block's part of the
// page's state (PluginPageData's `upload`), both clients draw uploadView.

import { isSessionGone, refusal, sourceSize, type Ubus, UbusError, UbusStatus, UploadCancelled, uploadChunks, type UploadInfo, uploadInfoFrom, type UploadSource } from '../client.ts';
import { sizeText } from '../format.ts';
import { callError } from '../errors.ts';
import { isObj, shownText } from '../format-value.ts';
import type { Block } from '../plugin-page.ts';
import { ACTION_BUSY_REFUSED, messages, refusalText } from '../reply.ts';
import { atMost, limitText, uploadFailed, uploadRefusedText } from '../upload.ts';
import { earlierText, otherText, UPLOAD_CANCELLED, uploadingText } from './earlier-upload.ts';
import type { Said } from './panels.ts';
import { t } from '../i18n.ts';
import { formatList } from '../intl.ts';
import { aside, protect } from '../locale.ts';

export type UploadBlock = Extract<Block, { type: 'upload' }>;

// the most a package's upload sends, whatever its plugin's max (as Packages')
export const UPLOAD_CLIENT_MAX = 32 * 1048576;

export const UPLOAD_BLOCK_WORDS = {
	get file() { return t('sewr.core.common.file', 'File'); },
	get upload() { return t('sewr.core.common.upload_and_check', 'Upload and check'); },
	get checking() { return t('sewr.core.common.checking', 'Checking…'); },
	get removing() { return t('sewr.core.views.plugin-upload.upload_block_words.removing', 'Removing…'); },
	get cancel() { return t('sewr.core.common.cancel_upload', 'Cancel upload'); },
	get checkEarlier() { return t('sewr.core.views.plugin-upload.check_file', 'Check it'); },
	get checkAgain() { return t('sewr.core.common.check_again', 'Check again'); },
	get remove() { return t('sewr.core.views.plugin-upload.remove_file', 'Remove it'); },
	get chooseFirst() { return protect('error', t('sewr.core.views.plugin-upload.upload_block_words.choose_first', 'Choose a file first')); },
};
export const UPLOAD_BLOCK_CANCELLED = UPLOAD_CANCELLED;
export const UPLOAD_BLOCK_GONE = () => protect('state', t('sewr.core.views.plugin-upload.upload_block_gone', 'The upload is no longer on the router.'));
export const UPLOAD_BLOCK_FAILED = () => protect('error', t('sewr.core.views.plugin-upload.upload_block_failed', 'The file failed the router\'s check.'));
export const UPLOAD_BLOCK_NOT_PASSED = () => protect('error', t('sewr.core.views.plugin-upload.upload_block_not_passed', 'The router\'s check didn\'t say that the file passed.'));
export const UPLOAD_BLOCK_PASSED = () => protect('state', t('sewr.core.views.plugin-upload.upload_block_passed', 'It passed the router\'s check.'));
export const UPLOAD_BLOCK_EMPTY = () => t('sewr.core.common.file_empty', 'The file is empty');
export const blockUploadErrorText = (why: string) => t('sewr.core.views.plugin-upload.couldn_t_upload_the_file', 'Couldn\'t upload the file: {why}', { why });
export const blockCheckErrorText = (why: string) => t('sewr.core.views.plugin-upload.couldn_t_check_the_file', 'Couldn\'t check the file: {why}', { why });
export const blockRemoveErrorText = (why: string) => t('sewr.core.views.plugin-upload.couldn_t_remove_the_file', 'Couldn\'t remove the file: {why}', { why });
export const blockEarlierText = (u: NonNullable<UploadInfo['upload']>) => earlierText('file', u);
// the upload the page holds: its file (name: '' for an earlier visit's) and size
export const blockHeldText = (name: string, size: number) => protect('state', t('sewr.core.views.plugin-upload.is_on_the_router', '{named, select, no {The file uploaded earlier ({size}) is on the router.} other {{name} ({size}) is on the router.}}', { named: name ? 'yes' : 'no', name, size: sizeText(size) }));
// what's taken: the endings offered (a hint) and the most that's sent
export function blockUploadHelp(accept: string[] | undefined, max: number): string {
	const typed = accept?.length ? 'yes' : 'no', types = accept?.length ? formatList(accept, 'disjunction') : '';
	const most = limitText(max);
	return most
		? aside('explain', t('sewr.core.views.plugin-upload.explain.upload_help_most', '{typed, select, no {A file of at most {most}. The router checks it before anything uses it.} other {A {types} file of at most {most}. The router checks it before anything uses it.}}', { typed, types, most }))
		: aside('explain', t('sewr.core.views.plugin-upload.explain.upload_help', '{typed, select, no {A file. The router checks it before anything uses it.} other {A {types} file. The router checks it before anything uses it.}}', { typed, types }));
}

// the most that's sent: the plugin's max (none said: the client's), never past the client's
export const blockUploadLimit = (info?: Pick<UploadInfo, 'max'>) => Math.min(info?.max || UPLOAD_CLIENT_MAX, UPLOAD_CLIENT_MAX);

// A file as the client has it: its name and size, and opening it (in
// memory, or read a chunk at a time as it's sent), which gives what to
// send and what lets go of the file once the upload is over.
export interface UploadFile {
	name: string;
	size: number;
	open: () => Promise<{ data: UploadSource; close?: () => Promise<void> }>;
}

export type UploadPhase = 'idle' | 'uploading' | 'checking' | 'removing';

export interface UploadBlockState {
	info?: UploadInfo;  // upload_info's last answer
	infoError?: string; // asking it failed (uploading is still offered)
	phase: UploadPhase;
	progress: number;   // bytes sent
	total: number;      // the file's being sent
	id?: string;        // the upload the page holds: sent in this visit, or an earlier visit's it checked
	name?: string;      // its file's ('' an earlier visit's)
	size?: number;
	checked?: boolean;  // the router's check passed since its last chunk
	said?: Said[];      // what the check said, or why an upload, check or removal failed
}

export const uploadIdle = (): UploadBlockState => ({ phase: 'idle', progress: 0, total: 0 });

// An upload refused by the router, in words
class UploadError extends Error {}

function refused(r: unknown): void {
	const said = uploadRefusedText(r);
	if (said) throw new UploadError(said);
	const no = refusal(r);
	if (no === undefined) return;
	if (no === 'busy') throw new UploadError(ACTION_BUSY_REFUSED());
	throw new UploadError(refusalText(r as never) ?? t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: no }));
}

const failed = uploadFailed(why => new UploadError(why), 'file');

// check_upload's answer: a pass only when it says `valid: true` (as
// sewr-firmware's and sewr-packages' do), with its notes; anything else
// (an error, any refusal, valid false or not said, not an object) is a
// failure, said with its notes or error
export function blockCheckOutcome(r: unknown): { ok: boolean; said: Said[] } {
	const no = (text: string): { ok: boolean; said: Said[] } => ({ ok: false, said: [{ text, error: true }] });
	if (isObj(r) && r.error !== undefined) return { ok: false, said: messages(r.error).map(text => ({ text, error: true })) };
	if (isObj(r) && r.refused !== undefined) {
		return refusal(r) === 'incomplete' ? no(protect('error', t('sewr.core.views.plugin-upload.the_upload_isn_t_complete', 'The upload isn\'t complete: upload it again.'))) : no(refusalText(r as never) ?? protect('error', t('sewr.core.views.plugin-upload.the_router_refused_the_check', 'The router refused the check.')));
	}
	const notes = isObj(r) ? messages(r.notes) : [];
	if (!isObj(r) || r.valid !== true) {
		return { ok: false, said: [{ text: isObj(r) && r.valid === false ? UPLOAD_BLOCK_FAILED() : UPLOAD_BLOCK_NOT_PASSED(), error: true }, ...notes.map(text => ({ text, error: true }))] };
	}
	return { ok: true, said: [{ text: UPLOAD_BLOCK_PASSED() }, ...notes.map(text => ({ text }))] };
}

export interface UploadHost {
	ubus: Ubus;
	object: string;                  // ID-sewr
	state: () => UploadBlockState;
	set: (part: Partial<UploadBlockState>) => void;
	stopped: () => boolean;
	expired: () => void;
	running: () => boolean;          // a button's call is out
}

// The block's part of a page: one upload at a time, cancelled with
// cancel() or by leaving the page (what the router has of it removed).
export class PageUpload {
	#h: UploadHost;
	#abort?: AbortController;
	#asks = 0;

	constructor(host: UploadHost) {
		this.#h = host;
	}

	// the page gone: an upload under way stops (its part on the router removed)
	stop(): void {
		this.#abort?.abort();
	}

	// the upload's id for a button's call: once it's checked, and nothing's under way
	ready(): string | undefined {
		const s = this.#h.state();
		return s.phase === 'idle' && s.checked && s.id ? s.id : undefined;
	}

	#error(e: unknown, said: (why: string) => string): boolean {
		if (isSessionGone(e)) {
			this.#h.expired();
			return true;
		}
		this.#h.set({ said: [{ text: e instanceof UploadCancelled ? UPLOAD_BLOCK_CANCELLED() : said(e instanceof UploadError ? e.message : errorText(e)), error: !(e instanceof UploadCancelled) }] });
		return false;
	}

	// What the router has: upload_info asked (again). The upload the page
	// held gone (a button used it up, it was idle too long): let go.
	// used: a button that took it ran (its going is as expected)
	info = async (used = false): Promise<void> => {
		const n = ++this.#asks;
		try {
			const info = uploadInfoFrom(await this.#h.ubus.call<unknown>(this.#h.object, 'upload_info'));
			if (n !== this.#asks || this.#h.stopped()) return;
			const s = this.#h.state();
			const gone = s.id && s.phase === 'idle' && info.upload?.id !== s.id;
			this.#h.set({ info, infoError: undefined, ...(gone ? { id: undefined, name: undefined, size: undefined, checked: undefined, said: used ? undefined : [{ text: UPLOAD_BLOCK_GONE(), error: true }] } : {}) });
		} catch (e) {
			if (n !== this.#asks) return;
			if (isSessionGone(e)) return this.#h.expired();
			this.#h.set({ infoError: errorText(e) });
		}
	};

	// Sends a file (replacing any upload the object has), then has the
	// router check it.
	send = async (file: UploadFile | undefined): Promise<void> => {
		const s = this.#h.state();
		if (this.#h.stopped() || s.phase !== 'idle' || this.#h.running()) return;
		if (!file) return this.#h.set({ said: [{ text: UPLOAD_BLOCK_WORDS.chooseFirst, error: true }] });
		const max = blockUploadLimit(s.info);
		const bad = !file.size ? UPLOAD_BLOCK_EMPTY() : file.size > max ? t('sewr.core.views.plugin-upload.too_big', '{max, select, none {Too big} other {Too big (at most {max})}}', { max: atMost(max) }) : undefined;
		if (bad) return this.#h.set({ said: [{ text: blockUploadErrorText(bad), error: true }] });
		// (an info reply asked before this is stale by the time it lands: dropped)
		++this.#asks;
		// (busy before the first wait: a second one can't start another)
		this.#h.set({ phase: 'uploading', progress: 0, total: file.size, info: s.info && { ...s.info, upload: undefined, otherUpload: false }, id: undefined, name: undefined, size: undefined, checked: undefined, said: undefined });
		const ctl = new AbortController();
		this.#abort = ctl;
		// the upload's id as soon as the router gave it: a cancelled or failed upload is removed
		let id = '';
		let close: (() => Promise<void>) | undefined;
		try {
			const opened = await file.open();
			close = opened.close;
			if (ctl.signal.aborted) throw new UploadCancelled();
			const size = sourceSize(opened.data);
			const got = await uploadChunks(this.#h.ubus, this.#h.object, 'upload', opened.data, {
				limits: { max, chunk: s.info?.chunk ?? 0 }, refused, failed, signal: ctl.signal,
				progress: progress => this.#h.set({ progress }), onId: i => (id = i),
			});
			// cancelled (or the page left) while the last chunk was out: it goes too
			if (ctl.signal.aborted) throw new UploadCancelled();
			id = '';
			this.#h.set({ id: got, name: file.name, size, phase: 'checking' });
		} catch (e) {
			if (id) await this.#discard(id).catch(() => undefined);
			this.#h.set({ phase: 'idle' });
			this.#error(e, blockUploadErrorText);
			return;
		} finally {
			await close?.().catch(() => undefined);
			if (this.#abort === ctl) this.#abort = undefined;
		}
		await this.#check(this.#h.state().id!);
	};

	// stops an upload under way (between chunks)
	cancel = (): void => this.#abort?.abort();

	// The router's check of the upload held (again), or of this session's
	// from an earlier visit (taken as the one held).
	check = async (earlier?: NonNullable<UploadInfo['upload']>): Promise<void> => {
		const s = this.#h.state();
		if (this.#h.stopped() || s.phase !== 'idle' || this.#h.running()) return;
		if (earlier && earlier.received !== earlier.size) return;
		const id = earlier?.id ?? s.id;
		if (!id) return;
		this.#h.set({ ...(earlier ? { id, name: '', size: earlier.size } : {}) });
		await this.#check(id);
	};

	async #check(id: string): Promise<void> {
		this.#h.set({ phase: 'checking', checked: undefined, said: undefined });
		try {
			const out = blockCheckOutcome(await this.#h.ubus.call<unknown>(this.#h.object, 'check_upload', { id }));
			this.#h.set({ phase: 'idle', checked: out.ok, said: out.said });
		} catch (e) {
			this.#h.set({ phase: 'idle' });
			if (this.#error(e, blockCheckErrorText)) return;
		}
		await this.info();
	}

	#discard = (id: string) => this.#h.ubus.call<unknown>(this.#h.object, 'discard', { id });

	// the upload on the router removed: the id it was shown for (the held
	// one, or this session's from an earlier visit), never another that's
	// held now; none given: the one held, or the earlier visit's
	remove = async (shown?: string): Promise<void> => {
		const s = this.#h.state();
		const id = shown ?? s.id ?? s.info?.upload?.id;
		if (this.#h.stopped() || s.phase !== 'idle' || this.#h.running() || !id) return;
		const forget = () => (this.#h.state().id === id ? this.#h.set({ id: undefined, name: undefined, size: undefined, checked: undefined }) : undefined);
		this.#h.set({ phase: 'removing', said: undefined });
		try {
			await this.#discard(id);
			this.#h.set({ phase: 'idle' });
			forget();
		} catch (e) {
			this.#h.set({ phase: 'idle' });
			// (gone already: as removed)
			if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) forget();
			else if (this.#error(e, blockRemoveErrorText)) return;
		}
		await this.info();
	};
}

// a call's failure, in the router's words held to plain text
const errorText = (e: unknown) => shownText(callError(e, t('sewr.core.common.not_available', 'not available on this router')));

// An upload block as it is now: what's on the router, its file's field and
// button, the progress, what was said.
export function uploadView(s: UploadBlockState, b: UploadBlock, running: boolean) {
	const { info, phase } = s;
	const idle = phase === 'idle';
	const max = blockUploadLimit(info);
	const earlier = idle && info?.upload && info.upload.id !== s.id ? info.upload : undefined;
	return {
		help: blockUploadHelp(b.accept, max),
		accept: b.accept?.join(','),
		max,
		// the file's field and the button that sends it
		busy: !idle || running,
		label: phase === 'uploading' ? uploadingText(s.progress, s.total) : phase === 'checking' ? UPLOAD_BLOCK_WORDS.checking : phase === 'removing' ? UPLOAD_BLOCK_WORDS.removing : UPLOAD_BLOCK_WORDS.upload,
		progress: phase === 'uploading' ? { value: s.progress, max: s.total } : undefined,
		cancel: phase === 'uploading',
		other: info?.otherUpload && !s.id ? otherText('file', info.otherUploadSize) : undefined,
		infoError: s.infoError ? t('sewr.core.views.plugin-upload.can_t_tell_what_the', 'Can\'t tell what the router has: {error}', { error: s.infoError }) : undefined,
		// this session's from an earlier visit: checked here, or removed
		earlier: earlier && { text: blockEarlierText(earlier), checkable: earlier.received === earlier.size, upload: earlier },
		// the one the page holds
		held: s.id && s.size !== undefined ? { id: s.id, text: blockHeldText(s.name ?? '', s.size), checked: !!s.checked, again: idle && !s.checked } : undefined,
		said: s.said ?? [],
	};
}
