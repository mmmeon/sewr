// A fixture for the page in ui/core/test/fixtures/upload.json, as a
// package's plugin would take an upload block's file (docs/extensions.md,
// An upload block): sewr's sewr.upload store and the four methods by their
// names (upload_info, upload, check_upload, discard), with the definition's
// own status, restore, import and clear. A test's only:
// sewr/tests/upload.sh puts it in /usr/share/rpcd/ucode for its run.
//
// Its check passes a file that starts with MAGIC ("a database"), and fails
// any other with its notes; restore and import take only an upload of the
// caller's that passed since its last chunk, and use it up.

'use strict';

import { lstat, readfile, rename, unlink } from 'fs';
import * as common from 'sewr.common';
import * as uploads from 'sewr.upload';
import { fail, STATUS_INVALID_ARGUMENT, STATUS_NOT_FOUND } from 'sewr.common';

const TAG = 'upload-sewr';
const RUN_DIR = '/var/run/rpcd', DIR = RUN_DIR + '/upload-sewr';
const UPLOAD = DIR + '/upload', DB = DIR + '/database';
const MAX = 262144, IDLE = 600, RESERVE = 4194304;
const MAGIC = 'SEWRDB1\n';

// MemAvailable in bytes, or null if the kernel doesn't say
function mem_available() {
	const m = match(readfile('/proc/meminfo', 8192) ?? '', /(^|\n)MemAvailable: *([0-9]+) kB/);
	return m ? +m[2] * 1024 : null;
}

const upload = uploads.store({
	path: UPLOAD, max: MAX, idle: IDLE,
	dir: () => common.private_dir(RUN_DIR, DIR, TAG),
	room: needed => {
		const available = mem_available();
		return available != null && available - needed < RESERVE ? { refused: 'no_room', needed, available, reserve: RESERVE } : null;
	},
});

// an upload nobody touched for IDLE s goes, file and all
function expire() {
	if (upload.stale(time()))
		upload.drop();
}

function own(req) {
	expire();
	return upload.own(req);
}

function chunk(req) {
	expire();
	const c = upload.parse(req);
	return c ? upload.add(req, c) : fail(req, STATUS_INVALID_ARGUMENT);
}

function check_upload(req) {
	if (type(req.args.id) != 'string')
		return fail(req, STATUS_INVALID_ARGUMENT);
	const u = own(req);
	if (!u)
		return fail(req, STATUS_NOT_FOUND);
	const part = upload.incomplete(u);
	if (part)
		return part;
	u.used = time();
	u.checked = null;
	const head = readfile(u.path, length(MAGIC));
	if (head != MAGIC)
		return { valid: false, size: u.size, notes: [ 'Not a database this takes: it doesn\'t start as one.' ] };
	const rows = length(split(trim(substr(readfile(u.path) ?? '', length(MAGIC))), '\n'));
	// checked only on a pass, and only while it is still that upload
	u.checked = true;
	return { valid: true, size: u.size, notes: [ sprintf('%d rows', rows) ] };
}

function discard(req) {
	if (type(req.args.id) != 'string')
		return fail(req, STATUS_INVALID_ARGUMENT);
	if (!own(req))
		return fail(req, STATUS_NOT_FOUND);
	upload.drop();
	return { discarded: true };
}

// the caller's upload id, checked since its last chunk, or the refusal
function checked(req) {
	if (type(req.args.id) != 'string')
		return { error: 'No upload given' };
	const u = own(req);
	if (!u)
		return { error: 'No such upload: upload the file again' };
	return u.checked ? u : { refused: 'unchecked' };
}

function restore(req) {
	const u = checked(req);
	if (!u.path)
		return u;
	// used up: the file becomes the database
	if (!rename(u.path, DB))
		return { error: 'Couldn\'t restore it' };
	upload.drop();
	return { notes: [ 'Restored.' ] };
}

function import_list(req) {
	const name = req.args.name;
	if (type(name) != 'string' || !match(name, /^[A-Za-z0-9_]+$/))
		return { error: 'Not a list name' };
	const u = checked(req);
	if (!u.path)
		return u;
	upload.drop();
	return { done: true, notes: [ sprintf('Imported as %s.', name) ] };
}

const methods = {
	status: { call: () => ({ database: lstat(DB)?.size ?? 0 }) },

	// { max, chunk, idle, reserve, mem_available, upload?: { id, received,
	// size, checked } (the caller's), other_upload?: { received } (another
	// session's) }
	upload_info: {
		args: { ubus_rpc_session: '' },
		call: req => {
			expire();
			return { ...upload.info(req), reserve: RESERVE, mem_available: mem_available() };
		},
	},

	// A chunk: offset 0 (with size) starts a new one, any other adds to
	// upload id at its end. { id, received, max }, { refused: 'too_big' |
	// 'no_room', … } (the upload is gone). INVALID_ARGUMENT: not a chunk,
	// not at the end or past size, no session; NOT_FOUND: not this
	// session's upload
	upload: {
		args: { id: '', offset: 0, size: 0, data: '', ubus_rpc_session: '' },
		call: chunk,
	},

	// { valid: true, size, notes } or { valid: false, size, notes };
	// { refused: 'incomplete', received, size }. NOT_FOUND: not this
	// session's upload
	check_upload: {
		args: { id: '', ubus_rpc_session: '' },
		call: check_upload,
	},

	// { discarded: true }. NOT_FOUND: not this session's upload
	discard: {
		args: { id: '', ubus_rpc_session: '' },
		call: discard,
	},

	restore: {
		args: { id: '', ubus_rpc_session: '' },
		call: restore,
	},

	import: {
		args: { id: '', name: '', ubus_rpc_session: '' },
		call: import_list,
	},

	clear: { call: () => {
		unlink(DB);
		return {};
	} },
};

return { 'upload-sewr': methods };
