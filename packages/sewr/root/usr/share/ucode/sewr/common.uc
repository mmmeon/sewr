// Helpers the sewr rpcd plugins share (sewr-system, sewr-diag,
// sewr-backup, sewr-cron, sewr-packages, sewr-firmware, sewr-monitor,
// sewr-firewall): failing a request, running a command through rpcd's
// `file exec`, deferred replies, reading and writing small files the safe
// way, a directory only root may use, a file safe to read, names other
// files still use, random ids, the host name, the caller's session, a
// busy flag, a uloop timer, the guard of rpcd's main loop, a text cut to
// whole lines, a /proc stat line's fields, one run per key shared, and
// plugin(tag): a plugin's connection with exec and deferred bound to it.
// A plugin imports it as
//   import * as common from 'sewr.common';
// (/usr/share/ucode/sewr/common.uc). The sewr object (applying with
// rollback) uses only its guard_loop().

'use strict';

import { chmod, glob, lstat, mkdir, open, readfile, realpath, rename, stat, unlink } from 'fs';
import { syslog, LOG_ERR } from 'log';
import { connect } from 'ubus';

export const STATUS_INVALID_ARGUMENT = 2;
export const STATUS_NOT_FOUND = 4;
export const STATUS_NO_DATA = 5;
export const STATUS_TIMEOUT = 7;
export const STATUS_NOT_SUPPORTED = 8;
export const STATUS_UNKNOWN_ERROR = 9;

// answer req with an error status; null, for `return fail(…)`
function fail(req, status) {
	req.reply(null, status);
	return null;
}

// no control characters (tabs and line breaks included)
function control_free(s) {
	for (let i = 0; i < length(s); i++) {
		const c = ord(s, i);
		if (c < 32 || c == 127)
			return false;
	}
	return true;
}

// a text's version: its length and FNV-1a hash ("46-e382b5ce"), to tell
// whether a file is still what a page read
function version(s) {
	let h = 0x811c9dc5;
	for (let i = 0; i < length(s); i++)
		h = ((h ^ ord(s, i)) * 0x01000193) & 0xffffffff;
	return sprintf('%d-%08x', length(s), h);
}

// The first line of text (from 1) that old doesn't have and ok(line)
// refuses; 0 if none. Lines a file has already are taken as they are, so
// a hand-written file stays as it is; new ones must be ones the page
// writes.
function new_line_refused(old, text, ok) {
	const had = {};
	for (let l in split(old, '\n'))
		had[l] = true;
	for (let i, l in split(text, '\n'))
		if (!had[l] && !ok(l))
			return i + 1;
	return 0;
}

// A small file: { path, text } (path: a symlink's target; text null: no
// file yet), or null if it can't be read (not a file, over max bytes, a
// dangling link).
function read_text(path, max) {
	if (lstat(path)?.type == 'link') {
		path = realpath(path);
		if (!path)
			return null;
	}
	const s = stat(path);
	if (!s)
		return { path, text: null };
	if (s.type != 'file' || s.size > max)
		return null;
	const text = readfile(path, max);
	return text == null ? null : { path, text };
}

// text to path through a temporary file in the same directory (made new,
// 0600, then chmod to mode), renamed over it, so a reader never sees half a file
function write_text(path, text, mode) {
	const dir = match(path, /^(.*)\/[^\/]+$/)?.[1];
	if (!dir)
		return false;
	const tmp = dir + '/.' + replace(path, /^.*\//, '') + '.sewr';
	unlink(tmp);
	const f = open(tmp, 'wx', 0600);
	if (!f)
		return false;
	const ok = f.write(text) == length(text) && f.flush();
	f.close();
	if (!ok || !chmod(tmp, mode) || !rename(tmp, path)) {
		unlink(tmp);
		return false;
	}
	return true;
}

// a page's text as update_text writes it: a line break at the end
const as_written = text => length(text) && substr(text, -1) != '\n' ? text + '\n' : text;

// A page's edit of a whole text file: written (as write_text, a line
// break added at the end) only if the file is still version ver, if every
// line it doesn't have already passes ok(line), and if it's at most max
// bytes as written (a caller refuses that first, see as_written; a file a
// byte over, written before the line break added counted, is still read).
// { changed: true, version, path }, { changed: false, version } (the same
// text), or a refusal (api/README.md, Errors): { refused: 'conflict' }
// (not version ver any more), { refused: 'invalid_line', line } (from 1);
// null if it can't be read or written, or is too long.
function update_text(path, max, text, ver, ok, mode) {
	const out = as_written(text);
	if (length(out) > max)
		return null;
	const f = read_text(path, max + 1);
	if (!f)
		return null;
	const old = f.text ?? '';
	if (version(old) != ver)
		return { refused: 'conflict' };
	const bad = new_line_refused(old, text, ok);
	if (bad)
		return { refused: 'invalid_line', line: bad };
	if (out == old && f.text != null)
		return { changed: false, version: ver };
	if (!write_text(f.path, out, mode))
		return null;
	return { changed: true, version: version(out), path: f.path };
}

// Runs cmd with params through rpcd's `file exec` (fork and exec, no
// shell) on conn, a connection of the plugin's own: file is rpcd's own
// object, so a plain call from a plugin would wait for rpcd, which waits
// for the plugin; this defers it. No session is passed, so rpcd checks
// no file ACL (the caller's ACL grants the plugin's methods, not file
// exec). cb(status, { code, stdout, stderr }) once, maybe before this
// returns (a call that can't be sent). An error in cb is logged under
// tag, and answers reply (a deferred method's, see deferred) with
// UNKNOWN_ERROR, so the caller isn't left waiting for rpcd's 30 s (a
// reply that went out already stays the only one).
function exec(conn, cmd, params, cb, tag, reply) {
	let done = false;
	const finish = (status, r) => {
		if (done)
			return;
		done = true;
		try {
			cb(status, r);
		}
		catch (e) {
			syslog(LOG_ERR, sprintf('%s: %s', tag, e));
			if (reply)
				reply(null, STATUS_UNKNOWN_ERROR);
		}
	};
	try {
		if (!conn.defer('file', 'exec', { command: cmd, params }, finish)) {
			syslog(LOG_ERR, sprintf('%s: file exec: %s', tag, conn.error()));
			finish(STATUS_UNKNOWN_ERROR);
		}
	}
	catch (e) {
		syslog(LOG_ERR, sprintf('%s: %s', tag, e));
		finish(STATUS_UNKNOWN_ERROR);
	}
}

// A deferred method: start(reply) calls reply(data) or reply(null,
// status) once, maybe at once; the request is deferred unless it has been
// answered by then. A reply after rpcd answered the call itself (its
// timer ran out), and an error in start, are logged under tag.
function deferred(req, start, tag) {
	let replied = false;
	const reply = (data, status) => {
		if (replied)
			return;
		replied = true;
		try {
			if (status)
				req.reply(null, status);
			else
				req.reply(data);
		}
		catch (e) {
			syslog(LOG_ERR, sprintf('%s: %s', tag, e));
		}
	};
	try {
		start(reply);
	}
	catch (e) {
		syslog(LOG_ERR, sprintf('%s: %s', tag, e));
		reply(null, STATUS_UNKNOWN_ERROR);
	}
	return replied ? null : req.defer();
}

// a directory only root may use
const root_only = s => s?.type == 'directory' && s.uid == 0 && !(s.mode & 0077);

// dir (made 0700 if it isn't there), under parent; false (and logged
// under tag) unless both are directories only root may use, so no other
// local user can pre-create, read or swap what's in it
function private_dir(parent, dir, tag) {
	if (!root_only(lstat(parent))) {
		syslog(LOG_ERR, sprintf('%s: %s is not a directory only root may use; not using it', tag, parent));
		return false;
	}
	let s = lstat(dir);
	if (!s) {
		mkdir(dir, 0700);
		s = lstat(dir);
	}
	if (!root_only(s)) {
		syslog(LOG_ERR, sprintf('%s: %s is not a directory only root may use; not using it', tag, dir));
		return false;
	}
	return true;
}

// a directory or file only root may change
const root_owned = s => s?.uid == 0 && !(s.mode & 0022);

// path as a file safe to read for anyone allowed to call a method that
// reads it: a regular file (or a link to one in the same directory), it
// and its directory root's and not writable by others, so a file in a
// directory others may change can't be swapped for a link to one only
// root may read. A file that isn't there is safe (nothing to read).
function safe_file(path) {
	const dir = match(path, /^(.*)\/[^\/]+$/)?.[1] || '/';
	const d = stat(dir);
	if (d?.type != 'directory' || !root_owned(d))
		return false;
	if (lstat(path)?.type == 'link') {
		const real = realpath(path);
		if (type(real) != 'string' || (match(real, /^(.*)\/[^\/]+$/)?.[1] || '/') != (realpath(dir) ?? dir))
			return false;
	}
	const s = stat(path);
	return !s || (s.type == 'file' && root_owned(s));
}

// The names re (with /g) finds in the files a glob matches, each read
// whole (at most max bytes): what a directory of sewr's own files must
// keep (files staged in sessions, an apply's snapshot, the history).
// null if a file can't be read whole (one gone since the glob is
// skipped): then nothing there may be removed.
function names_in(pattern, re, max) {
	const out = [], files = glob(pattern);
	if (type(files) != 'array')
		return null;
	for (let f in files) {
		const st = lstat(f);
		if (!st)
			continue;
		const text = st.size > max ? null : readfile(f, max);
		if (text == null || length(text) < st.size)
			return null;
		for (let m in match(text, re) ?? [])
			push(out, m[0]);
	}
	return out;
}

// a random id (32 hex digits), or null
function random_id() {
	const r = readfile('/dev/urandom', 16);
	if (type(r) != 'string' || length(r) != 16)
		return null;
	let s = '';
	for (let i = 0; i < 16; i++)
		s += sprintf('%02x', ord(r, i));
	return s;
}

// the caller's session, which uhttpd adds to every call ('' if none)
const sid_of = req => type(req.args.ubus_rpc_session) == 'string' ? req.args.ubus_rpc_session : '';

// One thing at a time: set() when it starts, clear() when it's done;
// on() while it runs. One whose clear() never comes (a script error in a
// callback) stops counting after max s, so nothing stays refused for good.
function busy_flag(max) {
	let since = null;
	return {
		set: () => {
			since = time();
		},
		clear: () => {
			since = null;
		},
		on: () => since != null && time() - since < max,
	};
}

// an exception as a log line's end: its message and where it was thrown,
// with the function's name where the trace has one (rpcd compiles sewr's
// parts and modules from strings, so the file is always "[loadstring
// argument]"; ucode names no function in the frame of the callback it
// called itself, only in those below it)
function thrown(e) {
	const at = e?.stacktrace?.[0];
	return sprintf('%s%s', e?.message ?? e,
		at ? sprintf(' (%s%s:%d)', at.function ? at.function + ' in ' : '', at.filename, at.line) : '');
}

// what guard_loop() sets: logs an exception nothing caught, and never
// throws (a handler that throws ends rpcd as if there were none)
function guarded(e) {
	try {
		syslog(LOG_ERR, '%s', 'sewr: a callback failed, rpcd goes on: ' + thrown(e));
	}
	catch (x) {
	}
}

// rpcd's main loop guarded. In ucode, an exception a uloop callback (a
// timer) or a ubus callback (a deferred call's data, or its reply when
// the call couldn't be sent) doesn't catch goes to the module's handler,
// uloop.guard() and ubus.guard(); with none, it ends uloop: rpcd exits,
// every session goes, and so does rpcd's rollback of an apply that waits.
// The handler is the VM's: the sewr plugin and every part it loads share
// one (another rpcd script is a VM of its own). So this sets guarded()
// for each module that's there and has a guard(), unless the VM has a
// handler already: more calls change nothing. Never throws.
function guard_loop() {
	for (let name in [ 'uloop', 'ubus' ]) {
		try {
			const m = require(name);
			if (type(m?.guard) == 'function' && m.guard() == null)
				m.guard(guarded);
		}
		catch (e) {
		}
	}
}

// how many times in a row a timer's tick may throw before the timer
// stops, and the seconds a timer's throws go unlogged after one is
const THROWS_MAX = 10;
const THROWS_QUIET = 600;

// A timer of ms, where ucode's uloop module is there (rpcd runs uloop),
// named tag in the log (the part and what the timer is for):
// the function returned arms it unless it's armed; when it fires, tick()
// runs, and it's armed again if tick() returns true. Without uloop it
// does nothing (the plugins check on every call too). A tick that throws
// is logged and the timer armed again, as if it had returned true, so one
// bad tick doesn't stop it for good; after THROWS_MAX throws in a row it
// stops (logged) until it's started again, and then has THROWS_MAX
// again. Its throws are logged at most once every THROWS_QUIET s, with how many
// weren't; a stop always. It sets the VM's guard_loop() too.
function repeat(ms, tick, tag) {
	let uloop = null, timer = null;
	let throws = 0, logged = null, unlogged = 0;
	try {
		uloop = require('uloop');
		guard_loop();
	}
	catch (e) {
		uloop = null;
	}
	// a tick's exception, logged (the stop always); never throws
	function failed(e) {
		try {
			const now = clock(true)?.[0], stop = throws >= THROWS_MAX;
			if (!stop && logged != null && now != null && now - logged < THROWS_QUIET) {
				unlogged++;
				return;
			}
			syslog(LOG_ERR, '%s', sprintf('%s: a timer\'s tick failed%s%s: %s', tag ?? 'sewr',
				stop ? sprintf(' %d times in a row; the timer stops until it\'s started again', throws) : ', the timer goes on',
				unlogged ? sprintf(' (%d more since the last line)', unlogged) : '', thrown(e)));
			logged = now;
			unlogged = 0;
		}
		catch (x) {
		}
	}
	function start() {
		if (!uloop || timer)
			return;
		try {
			timer = uloop.timer(ms, () => {
				timer = null;
				let again = false;
				try {
					again = tick();
					throws = 0;
				}
				catch (e) {
					throws++;
					again = throws < THROWS_MAX;
					failed(e);
					// stopped: started again, it has THROWS_MAX throws again
					if (!again)
						throws = 0;
				}
				if (again)
					start();
			});
		}
		catch (e) {
			uloop = null;
		}
	}
	return start;
}

// 2021-01-01: a clock before it was never set
export const CLOCK_SET = 1609459200;
// a boot id (/proc/sys/kernel/random/boot_id): a UUID
export const BOOT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// this boot's id, or null if it can't be read
function boot_id() {
	const v = trim(readfile('/proc/sys/kernel/random/boot_id', 64) ?? '');
	return match(v, BOOT_ID_RE) ? v : null;
}

// the router's host name, what a page has the user type to confirm a
// restore, reset or upgrade
const hostname = () => trim(readfile('/proc/sys/kernel/hostname', 256) ?? '');

// a command's output for a log line or a reply: trimmed, at most 300 bytes
const short = s => type(s) == 'string' ? substr(trim(s), 0, 300) : '';

// a small JSON object from a file (at most max bytes, 4096 by default),
// or null
function read_json(path, max) {
	const s = readfile(path, max ?? 4096);
	if (type(s) != 'string')
		return null;
	try {
		const v = json(s);
		return type(v) == 'object' ? v : null;
	}
	catch (e) {
		return null;
	}
}

// s in whole lines, at most max bytes: its start, or with tail its end
// (a line longer than max is dropped). { text, truncated }
function cut_lines(s, max, tail) {
	s ??= '';
	if (length(s) <= max)
		return { text: s, truncated: false };
	if (tail) {
		const t = substr(s, length(s) - max);
		const nl = index(t, '\n');
		return { text: nl >= 0 ? substr(t, nl + 1) : '', truncated: true };
	}
	const t = substr(s, 0, max);
	const nl = rindex(t, '\n');
	return { text: nl >= 0 ? substr(t, 0, nl + 1) : '', truncated: true };
}

// A /proc/PID/stat line: { pid, comm, f } where f[i] is field i + 3 of
// proc(5) (f[0] state, f[1] ppid, f[2] pgrp, f[3] session, f[6] flags,
// f[11] utime, f[12] stime, f[19] starttime, f[21] rss), as strings; the
// command may hold spaces and parentheses, so the fields start after the
// last ')'. null if it isn't one.
function stat_fields(line) {
	line = trim(line ?? '');
	const open = index(line, '('), close = rindex(line, ')');
	if (open < 1 || close < open)
		return null;
	return {
		pid: trim(substr(line, 0, open)),
		comm: substr(line, open + 1, close - open - 1),
		f: split(trim(substr(line, close + 1)), ' '),
	};
}

// One run per key at a time, its answer shared: run(key, reply, start)
// calls start(done) for the first caller of a key; callers of the same
// key until done(…) attach to it (max at most, more are answered with
// busy(reply)), and done(a, b) calls every one's reply(a, b) once. A throw
// in start is logged under tag and answers them all with failed(done)
// (done(null, UNKNOWN_ERROR) unless given), so the key is free again.
function shared(max, busy, tag, failed) {
	const runs = {};
	return (key, reply, start) => {
		if (runs[key]) {
			if (length(runs[key]) >= max)
				return busy(reply);
			push(runs[key], reply);
			return;
		}
		const waiting = runs[key] = [ reply ];
		let done = false;
		const finish = (a, b) => {
			if (done)
				return;
			done = true;
			delete runs[key];
			for (let w in waiting)
				w(a, b);
		};
		try {
			start(finish);
		}
		catch (e) {
			syslog(LOG_ERR, sprintf('%s: %s', tag ?? 'sewr', e));
			if (failed)
				failed(finish);
			else
				finish(null, STATUS_UNKNOWN_ERROR);
		}
	};
}

// text with the URLs in it masked, for a reply a read grant shows (apk's
// output names the feeds, whose URLs can hold credentials): a URL's
// userinfo (user:pass@ to ***@), its query (?*** ) and path segments that
// look like a token (20 or more of letters, digits, _ and -, with both a
// letter and a digit) go; the scheme, host and the rest of the path stay
function mask_urls(text) {
	return replace(text, /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^ \t\r\n"'<>]+/g, url => {
		let m = match(url, /^([^:]+:\/\/)([^\/?#]*)(.*)$/);
		let head = m[1], auth = m[2], rest = m[3];
		const at = rindex(auth, '@');
		if (at >= 0)
			auth = '***' + substr(auth, at);
		const q = index(rest, '?');
		let query = '';
		if (q >= 0) {
			query = '?***';
			rest = substr(rest, 0, q);
		}
		rest = join('/', map(split(rest, '/'), seg =>
			(match(seg, /^[A-Za-z0-9_-]{20,}$/) && match(seg, /[A-Za-z]/) && match(seg, /[0-9]/)) ? '***' : seg));
		return head + auth + rest + query;
	});
}

// What a plugin under tag needs for running commands: { ubus, deferred,
// exec }. ubus is a connection of its own whose calls give up after
// timeout s (28 by default: rpcd answers a request itself after 30);
// deferred(req, start) as below; exec(reply, cmd, params, cb, conn?) runs
// cmd on that connection (or conn), a throw in cb answering reply.
function plugin(tag, timeout) {
	guard_loop();
	const ubus = connect(null, timeout ?? 28);
	return {
		ubus,
		deferred: (req, start) => deferred(req, start, tag),
		exec: (reply, cmd, params, cb, conn) => exec(conn ?? ubus, cmd, params, cb, tag, reply),
	};
}

export { boot_id, safe_file, names_in, mask_urls, plugin, sid_of, busy_flag, guard_loop, repeat, hostname, short, read_json, cut_lines, stat_fields, shared, root_only, private_dir, random_id, fail, control_free, version, new_line_refused, read_text, write_text, as_written, update_text, exec, deferred };
