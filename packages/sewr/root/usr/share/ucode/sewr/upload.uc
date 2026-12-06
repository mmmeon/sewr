// An upload in chunks over /ubus, as sewr-backup (a configuration
// backup), sewr-firmware (a firmware image) and sewr-packages (a package)
// take one, the same way (api/ubus/procedures.md, Uploads):
//   import * as upload from 'sewr.upload';
// (/usr/share/ucode/sewr/upload.uc). uhttpd takes requests of at most
// 64 KiB, so a file comes in chunks of at most CHUNK bytes, as base64.
//
// store(o) keeps one upload at a time in a file of the plugin's own, in a
// directory only root may use, which o.dir() makes sure of: o.path, or,
// if o.path is a function, the path it returns for each new upload (a
// fresh name, so nothing that has an earlier upload's path open, or
// named, ever sees a new upload's bytes there). A chunk
// at offset 0 starts a new one (another upload goes, file and all), any
// other adds to upload id at its end. Only the session that started it
// can add to it, and own() hands it only to that session; a call without
// a session (not through uhttpd: the ubus command) gets none, and can't
// start one. At most o.max bytes in all. Each upload is an object { sid,
// id, path, received, size, used, checked }: received is the bytes stored
// so far, size the whole file's (the first chunk says it, and no chunk may
// go past it); checked is the plugin's (what its check found), and goes
// back to null with every chunk, so a check covers what's there now.
//
// adopt(sid, id, path, size, more) makes a whole file the plugin wrote
// itself (sewr-packages' download, in the same directory) the upload of
// session sid, by id, as if it had been uploaded: the upload there was
// goes. more: fields of its own (a download's url), which info hands out.
//
// o.room(needed, size), if given, is asked before every chunk with the bytes
// still to come (this chunk's included) and the upload's whole size; a refusal it returns ({ refused:
// 'no_room', … }) is answered, and the upload is gone.

'use strict';

import { lstat, open, unlink } from 'fs';
import * as common from 'sewr.common';
import { fail, STATUS_INVALID_ARGUMENT, STATUS_NOT_FOUND, STATUS_UNKNOWN_ERROR } from 'sewr.common';

export const CHUNK = 36864; // bytes per upload call (base64 under 64 KiB)

const sid_of = common.sid_of;

// base64 of 1 to CHUNK bytes, or null
function chunk_of(s) {
	if (type(s) != 'string' || length(s) == 0 || length(s) % 4 || length(s) > (CHUNK / 3) * 4 + 4 || !match(s, /^[A-Za-z0-9+\/]+={0,2}$/))
		return null;
	const d = b64dec(s);
	return type(d) == 'string' && length(d) > 0 && length(d) <= CHUNK ? d : null;
}

// data appended to the file, flushed; false if it wasn't all written (a
// full /tmp)
function write(path, mode, data) {
	const f = open(path, mode, 0600);
	if (!f)
		return false;
	const ok = f.write(data) == length(data) && f.flush();
	f.close();
	return ok;
}

function store(o) {
	let cur = null;
	const drop = () => {
		if (cur)
			unlink(cur.path);
		else if (type(o.path) == 'string')
			unlink(o.path);
		cur = null;
	};
	// the bytes to come don't fit (o.room's reply), or null
	const no_room = (needed, size) => {
		const r = o.room ? o.room(needed, size) : null;
		if (r)
			drop();
		return r;
	};

	return {
		current: () => cur,
		drop,

		adopt: (sid, id, path, size, more) => {
			if (cur?.path != path)
				drop();
			cur = { sid, id, path, received: size, size, used: time(), checked: null, ...(more ?? {}) };
			return cur;
		},

		// whether the upload has been untouched for o.idle s
		stale: now => cur != null && now - cur.used >= o.idle,

		// the caller's upload by its id (req's id argument, or id: still the
		// bytes it wrote), or null
		own: (req, id) => {
			const u = cur;
			id ??= req.args.id;
			return u && type(id) == 'string' && u.id == id && u.sid != '' && u.sid == sid_of(req) && lstat(u.path)?.type == 'file' && lstat(u.path).size == u.received ? u : null;
		},

		// What upload_info answers of the upload there is: { max, chunk,
		// idle, upload?: { id, received, size, checked } (the caller's),
		// other_upload?: { received } (another session's: there is one, and
		// the room it takes, which a new upload frees) }; one whose file is
		// gone (removed by hand) is none, and dropped, as own() has it
		info: req => {
			if (cur && lstat(cur.path)?.type != 'file')
				drop();
			const u = cur, mine = u && u.sid != '' && u.sid == sid_of(req);
			return {
				max: o.max, chunk: CHUNK, idle: o.idle,
				...(mine ? { upload: { id: u.id, received: u.received, size: u.size, checked: u.checked != null, ...(type(u.url) == 'string' ? { url: u.url } : {}) } } : u ? { other_upload: { received: u.received } } : {}),
			};
		},

		// { refused: 'incomplete', received, size } for an upload that
		// hasn't all its bytes, or null
		incomplete: u => u.received != u.size ? { refused: 'incomplete', received: u.received, size: u.size } : null,

		// the arguments of a chunk: { offset, data } (data: the bytes), or
		// null if they aren't a chunk's (the first: with size, the whole
		// file's bytes), or there's no session
		parse: req => {
			const offset = req.args.offset, data = chunk_of(req.args.data);
			if (sid_of(req) == '' || type(offset) != 'int' || offset < 0 || data == null)
				return null;
			if (offset == 0 && (type(req.args.size) != 'int' || req.args.size < length(data)))
				return null;
			return { offset, data };
		},

		// Adds chunk c (parse's) of the caller's upload: { id, received, max },
		// { refused: 'too_big', max } or o.room's refusal (the upload is gone);
		// null once it answered req with a status: INVALID_ARGUMENT (not at
		// its end, or past the size announced), NOT_FOUND (not the caller's
		// upload, or not its file any more), UNKNOWN_ERROR (can't store it).
		add: (req, c) => {
			const sid = sid_of(req), data = c.data;
			if (c.offset == 0) {
				drop();
				const size = req.args.size;
				if (size > o.max)
					return { refused: 'too_big', max: o.max };
				const r = no_room(size, size);
				if (r)
					return r;
				if (!o.dir())
					return fail(req, STATUS_UNKNOWN_ERROR);
				const id = common.random_id();
				const path = type(o.path) == 'function' ? o.path() : o.path;
				if (!id || !path)
					return fail(req, STATUS_UNKNOWN_ERROR);
				if (!write(path, 'wx', data)) {
					unlink(path);
					return fail(req, STATUS_UNKNOWN_ERROR);
				}
				cur = { sid, id, path, received: length(data), size, used: time(), checked: null };
				return { id, received: cur.received, max: o.max };
			}
			if (!cur || cur.id != req.args.id || cur.sid != sid)
				return fail(req, STATUS_NOT_FOUND);
			if (c.offset != cur.received || cur.received + length(data) > cur.size)
				return fail(req, STATUS_INVALID_ARGUMENT);
			const r = no_room(cur.size - cur.received, cur.size);
			if (r)
				return r;
			const s = lstat(cur.path);
			if (s?.type != 'file' || s.size != cur.received)
				return fail(req, STATUS_NOT_FOUND);
			if (!write(cur.path, 'a', data)) {
				drop();
				return fail(req, STATUS_UNKNOWN_ERROR);
			}
			cur.received += length(data);
			cur.used = time();
			cur.checked = null;
			return { id: cur.id, received: cur.received, max: o.max };
		},
	};
}

export { store, chunk_of };
