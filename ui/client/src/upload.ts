// Uploading a file to a sewr plugin in chunks over /ubus (the plugins'
// sewr.upload module: ../../../packages/sewr/root/usr/share/ucode/sewr/
// upload.uc; api/ubus/procedures.md, Uploads): uhttpd takes requests of
// at most 64 KiB, so a file goes as base64 in chunks of the router's
// `chunk` bytes (at most UPLOAD_CHUNK), the first starting an upload with
// the whole file's size and each other adding to it (by the id the first
// got) at its end. sewr-backup, sewr-firmware and sewr-packages take
// uploads the same way, and say theirs with upload_info. What's sent is
// bytes in memory (the web's file, read), or a file read a chunk at a
// time as it's sent (the terminal's: an image needn't fit in memory).

import { toBase64 } from './base64.ts';
import { ClientError } from './errors.ts';
import type { Ubus } from './ubus.ts';

/** The most bytes a chunk carries: base64 of it fits uhttpd's 64 KiB with room. */
export const UPLOAD_CHUNK = 36 * 1024;

/** what upload_info says of the upload there is */
export interface UploadState {
	id: string;
	/** bytes on the router so far */
	received: number;
	/** the whole file's */
	size: number;
	/** checked since its last chunk */
	checked: boolean;
}

/**
 * what an object's upload_info says: its limits (0: not said), the RAM
 * it keeps free (firmware, packages), this session's upload or another's
 */
export interface UploadInfo {
	/** bytes of a file at most */
	max: number;
	/** bytes per upload call */
	chunk: number;
	/** bytes of RAM that must stay available with the file stored */
	reserve: number;
	/** bytes of RAM available now */
	memAvailable?: number;
	/** this session's */
	upload?: UploadState;
	/** another session's is there (a new one replaces it) */
	otherUpload: boolean;
	/** its bytes on the router */
	otherUploadSize?: number;
}

const count = (v: unknown) => (typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : 0);

/** upload_info's reply read. */
export function uploadInfoFrom(r: any): UploadInfo {
	const u = r?.upload, o = r?.other_upload;
	return {
		max: count(r?.max), chunk: count(r?.chunk), reserve: count(r?.reserve),
		...(typeof r?.mem_available === 'number' ? { memAvailable: r.mem_available } : {}),
		...(typeof u?.id === 'string' ? { upload: { id: u.id, received: count(u.received), size: count(u.size), checked: u.checked === true } } : {}),
		otherUpload: !!o && typeof o === 'object',
		...(o && typeof o === 'object' && typeof o.received === 'number' ? { otherUploadSize: o.received } : {}),
	};
}

/** An object's upload_info (sewr-backup, sewr-firmware, sewr-packages). */
export async function loadUploadInfo(ubus: Ubus, object: string): Promise<UploadInfo> {
	return uploadInfoFrom(await ubus.call<any>(object, 'upload_info'));
}

/**
 * The limits an object's uploads have, as it says them; none said (an
 * older router, upload_info not granted) when it can't be asked: the
 * router still refuses what's too big.
 */
export async function uploadLimits(ubus: Ubus, object: string): Promise<Pick<UploadInfo, 'max' | 'chunk'>> {
	try {
		const i = await loadUploadInfo(ubus, object);
		return { max: i.max, chunk: i.chunk };
	} catch {
		return { max: 0, chunk: 0 };
	}
}

/** An upload stopped by its signal (code 'cancelled'). */
export class UploadCancelled extends ClientError {
	constructor() {
		super('cancelled', 'Upload cancelled');
	}
}

/**
 * a file read a chunk at a time: its size, and the bytes at offset (as
 * many as asked for: fewer, it changed while being read)
 */
export interface ChunkReader {
	size: number;
	read: (offset: number, length: number) => Promise<Uint8Array>;
}

/** What's uploaded: bytes, or a file read a chunk at a time. */
export type UploadSource = Uint8Array | ChunkReader;

/** Its size in bytes. */
export const sourceSize = (s: UploadSource) => (s instanceof Uint8Array ? s.length : s.size);

/** How uploadChunks sends, and what it says as it goes. */
export interface UploadOptions {
	/**
	 * the router's limits (upload_info): chunk, the bytes per call (at
	 * most UPLOAD_CHUNK), and max, a bigger file refused before sending
	 * (as the router would: refused gets { refused: 'too_big', max })
	 */
	limits?: Partial<Pick<UploadInfo, 'max' | 'chunk'>>;
	/** throws for a reply that isn't the chunk taken (busy, too big, …) */
	refused: (reply: any) => void;
	/** what to throw for a failed call (the error as it is by default) */
	failed?: (e: unknown) => unknown;
	progress?: (bytes: number) => void;
	/**
	 * the upload's id, as soon as the router gave it (to remove an upload
	 * that's cancelled or fails part way)
	 */
	onId?: (id: string) => void;
	/** checked between chunks: UploadCancelled */
	signal?: AbortSignal;
}

/** Uploads bytes to object.method: the upload's id on the router. */
export async function uploadChunks(ubus: Ubus, object: string, method: string, bytes: UploadSource, o: UploadOptions): Promise<string> {
	let id = '';
	const size = sourceSize(bytes);
	const max = o.limits?.max ?? 0, said = o.limits?.chunk ?? 0;
	const step = Number.isInteger(said) && said > 0 ? Math.min(said, UPLOAD_CHUNK) : UPLOAD_CHUNK;
	if (max > 0 && size > max) {
		o.refused({ refused: 'too_big', max });
		throw new ClientError('too_big', 'Too big for the router');
	}
	for (let offset = 0; offset < size; offset += step) {
		if (o.signal?.aborted) throw new UploadCancelled();
		const length = Math.min(step, size - offset);
		const chunk = bytes instanceof Uint8Array ? bytes.subarray(offset, offset + length) : await bytes.read(offset, length);
		if (chunk.length !== length) throw new ClientError('source_changed', 'The file changed while it was uploaded: choose it again');
		if (o.signal?.aborted) throw new UploadCancelled();
		const data = toBase64(chunk);
		let r: any;
		try {
			r = await ubus.call(object, method, offset ? { id, offset, data } : { offset, size, data });
		} catch (e) {
			throw o.failed?.(e) ?? e;
		}
		if (!id && typeof r?.id === 'string') o.onId?.(r.id);
		o.refused(r);
		if (typeof r?.id !== 'string' || r.received !== offset + length) throw new ClientError('not_taken', 'The router didn\'t take the upload');
		id = r.id;
		o.progress?.(r.received);
	}
	return id;
}
