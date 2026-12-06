// Outside rollbacks (docs/external-tools.md, A; api/ubus/procedures.md,
// Outside rollbacks): an outside tool (a deploy or configuration tool)
// with a rollback of its own pending keeps one file, DIR/TOOL.json, and
// sewr shows it (sewr pending, notices), refuses its own applies while one
// blocks, and never acts on it. The helper
// /usr/libexec/sewr/external-rollback writes the files by the same rules.
//
// Only root may write them: on every read the directories and each file
// are checked with lstat (never following a link), and a file or
// directory others could have written is never believed, so a process
// that isn't root can neither plant a rollback nor block sewr's applies.
// Nothing in a file is executed, used as a path or passed to a shell.
//
// Times in a file are uptime seconds (/proc/uptime), tied to a boot by
// boot_id; replies carry durations only.
//
// A tool and a sewr apply take one lock, LOCK (flock, exclusive, never
// waited for): sewr's apply from its check of the directory until rpcd
// has answered its uci apply, the helper's `set … armed` around its probe
// of rpcd and its write. Opened close-on-exec, so an rpcd reload's re-exec
// never inherits it.

'use strict';

import { error as fs_error, lsdir, lstat, mkdir, open, readfile } from 'fs';
import { syslog, LOG_WARNING } from 'log';

export const RUN = '/var/run/sewr';
export const DIR = RUN + '/external';
export const LOCK = DIR + '/.lock';
const UPTIME = '/proc/uptime';
const BOOT_ID = '/proc/sys/kernel/random/boot_id';

export const FILE_MAX = 4096;    // bytes of a file
export const OPEN_MAX = 64;      // files opened, in name order; more are counted
export const SHOW_MAX = 8;       // entries in a reply
export const LATEST_CAP = 86400; // latest at most this far from now
export const OVERDUE = 60;       // past latest by this: overdue
export const OVERDUE_MAX = 600;  // past latest by this: ignored
export const ENDED_SHOW = 600;   // an end (but failed) shown this long
export const AFTER_MAX = 86400;
export const CONFIGS_MAX = 16;
export const LABEL_MAX = 48;

export const ACTIVE = [ 'armed', 'waiting', 'restoring' ];
export const ENDS = [ 'confirmed', 'restored', 'failed', 'cleared' ];

export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
export const ID_RE = /^[A-Za-z0-9._-]{1,64}$/;
const BOOT_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const CONFIG_RE = /^[A-Za-z0-9_-]{1,64}$/;

// s is a string that matches re whole: a NUL in it fails (match() reads
// a string only up to its first NUL)
const is = (s, re) => type(s) == 'string' && index(s, '\0') < 0 && match(s, re) != null;

// seconds since boot, as a tool reads them (cut -d. -f1 /proc/uptime)
function uptime() {
	const m = match(readfile(UPTIME, 64) ?? '', /^([0-9]+)/);
	if (!m)
		die('/proc/uptime can\'t be read');
	return +m[1];
}

// this boot's id; it dies when it can't be read (no file is then judged:
// apply and drift_seen answer UNKNOWN_ERROR, the helper exits 1)
function boot_id() {
	const b = trim(readfile(BOOT_ID, 64) ?? '');
	if (!is(b, BOOT_RE))
		die(BOOT_ID + ' can\'t be read');
	return b;
}

// what's logged once (for as long as the plugin runs: rpcd's start or
// reload begins again)
const logged = {};
function note(key, msg) {
	if (logged[key])
		return;
	logged[key] = true;
	syslog(LOG_WARNING, 'sewr: external: ' + msg);
}

// a directory only root may write: root's, not group- or world-writable
const trusted_dir = s => s?.type == 'directory' && s.uid == 0 && !(s.mode & 0022);
// a file only root may have written
const trusted_file = s => s?.type == 'file' && s.uid == 0 && !(s.mode & 0022);

const int_in = (v, lo, hi) => type(v) == 'int' && v >= lo && (hi == null || v <= hi);

// Text a client may show as it is: 1 to LABEL_MAX bytes of UTF-8 without
// control characters (C0, DEL, C1), bidi controls (U+061C, U+200E-F,
// U+202A-E, U+2066-9), zero-width ones (U+200B-D, U+FEFF) or line and
// paragraph separators (U+2028-9)
function label_ok(s) {
	if (type(s) != 'string' || length(s) < 1 || length(s) > LABEL_MAX)
		return false;
	const len = length(s);
	for (let i = 0; i < len;) {
		const c = ord(s, i);
		if (c < 0x80) {
			if (c < 0x20 || c == 0x7f)
				return false;
			i++;
			continue;
		}
		let n, cp;
		if (c >= 0xc2 && c <= 0xdf) {
			n = 1;
			cp = c & 0x1f;
		}
		else if (c >= 0xe0 && c <= 0xef) {
			n = 2;
			cp = c & 0x0f;
		}
		else if (c >= 0xf0 && c <= 0xf4) {
			n = 3;
			cp = c & 0x07;
		}
		else
			return false;
		if (i + n >= len)
			return false;
		for (let k = 1; k <= n; k++) {
			const d = ord(s, i + k);
			if ((d & 0xc0) != 0x80)
				return false;
			cp = (cp << 6) | (d & 0x3f);
		}
		if ((n == 2 && cp < 0x800) || (n == 3 && cp < 0x10000) || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff))
			return false;
		if (cp <= 0x9f || cp == 0x061c || (cp >= 0x200b && cp <= 0x200f) || cp == 0x2028 || cp == 0x2029
			|| (cp >= 0x202a && cp <= 0x202e) || (cp >= 0x2066 && cp <= 0x2069) || cp == 0xfeff)
			return false;
		i += n + 1;
	}
	return true;
}

// Why v isn't a valid file for the tool `name` with the uptime now (a
// short reason), or null if it is: docs/external-tools.md's table.
// Unknown keys are ignored.
function invalid(v, name, now) {
	if (type(v) != 'object')
		return 'not a JSON object';
	if (type(v.format) != 'int' || v.format != 1)
		return 'format isn\'t 1';
	if (!is(v.tool, NAME_RE) || v.tool != name)
		return 'tool isn\'t the file\'s name';
	if (exists(v, 'label') && !label_ok(v.label))
		return 'label isn\'t 1-48 bytes of UTF-8 text without control characters';
	if (!is(v.id, ID_RE))
		return 'id isn\'t 1-64 of A-Z a-z 0-9 . _ -';
	if (!is(v.boot_id, BOOT_RE))
		return 'boot_id isn\'t a boot id';
	const active = index(ACTIVE, v.state) >= 0;
	if (type(v.state) != 'string' || (!active && index(ENDS, v.state) < 0))
		return 'state isn\'t one of ' + join(', ', [ ...ACTIVE, ...ENDS ]);
	if (!int_in(v.since, 0))
		return 'since isn\'t an uptime';
	if (v.state == 'armed' || v.state == 'waiting') {
		if (!exists(v, 'deadline'))
			return 'deadline is missing';
	}
	if (exists(v, 'deadline') && v.deadline !== null && !int_in(v.deadline, 0))
		return 'deadline isn\'t an uptime or null';
	if (active && !exists(v, 'latest'))
		return 'latest is missing';
	if (exists(v, 'latest')) {
		if (!int_in(v.latest, 0))
			return 'latest isn\'t an uptime';
		if (v.latest > now + LATEST_CAP)
			return sprintf('latest is more than %d s from now', LATEST_CAP);
		if (type(v.deadline) == 'int' && v.deadline > v.latest)
			return 'deadline is after latest';
	}
	if (exists(v, 'after') && !int_in(v.after, 0, AFTER_MAX))
		return sprintf('after isn\'t 0-%d', AFTER_MAX);
	if (type(v.configs) != 'array' || length(v.configs) > CONFIGS_MAX)
		return sprintf('configs isn\'t a list of at most %d', CONFIGS_MAX);
	const seen = {};
	for (let c in v.configs) {
		if (!is(c, CONFIG_RE) || seen[c])
			return 'configs has a name that isn\'t a config\'s, or twice';
		seen[c] = true;
	}
	if (exists(v, 'other_files') && !int_in(v.other_files, 0))
		return 'other_files isn\'t a count';
	return null;
}

// another boot's: boot_id a boot id, not this one (a boot_id that isn't
// one makes the file invalid instead)
const stale = (v, boot) => is(v?.boot_id, BOOT_RE) && v.boot_id != boot;

// whether a file root wrote refuses sewr's applies now: armed, waiting or
// restoring with latest an integer within its cap and not OVERDUE_MAX
// past, whatever else is wrong with it (a later format included), unless
// it names another boot (stale, whatever else it says)
function blocking(v, now, boot) {
	return type(v) == 'object' && index(ACTIVE, v.state) >= 0
		&& type(v.latest) == 'int' && v.latest <= now + LATEST_CAP && now <= v.latest + OVERDUE_MAX
		&& !stale(v, boot);
}

// the reply's entry for a valid file of this boot; ignored: why it no
// longer counts (overdue: OVERDUE_MAX past latest; ended: an end other
// than failed, ENDED_SHOW ago)
function entry(v, now, blocks) {
	const e = { tool: v.tool };
	if (exists(v, 'label'))
		e.label = v.label;
	e.id = v.id;
	e.state = v.state;
	e.age = now - min(v.since, now);
	if (index(ACTIVE, v.state) >= 0) {
		if ((v.state == 'armed' || v.state == 'waiting') && type(v.deadline) == 'int')
			e.remaining = max(0, v.deadline - now);
		else if (v.state != 'restoring' && exists(v, 'after'))
			e.after = v.after;
		e.remaining_max = max(0, v.latest - now);
		if (now > v.latest + OVERDUE)
			e.overdue = true;
		if (now > v.latest + OVERDUE_MAX)
			e.ignored = 'overdue';
	}
	else if (v.state != 'failed' && e.age > ENDED_SHOW)
		e.ignored = 'ended';
	e.blocks = blocks;
	e.configs = [ ...v.configs ];
	if (exists(v, 'other_files'))
		e.other_files = v.other_files;
	return e;
}

// One file, its name a tool's: { entry, blocker (its name if it refuses
// sewr's applies) }
function read_one(n, now, boot) {
	const tool = substr(n, 0, length(n) - 5);
	const path = DIR + '/' + n;
	const unreadable = error => ({ entry: { tool, error, blocks: false } });
	const st = lstat(path);
	if (!trusted_file(st)) {
		note('trust:' + n, sprintf('%s: not a regular file only root may write: ignored', path));
		return unreadable('not_trusted');
	}
	if (st.size > FILE_MAX)
		return unreadable('too_big');
	const text = readfile(path, FILE_MAX + 1);
	if (type(text) != 'string')
		return unreadable('invalid');
	if (length(text) > FILE_MAX)
		return unreadable('too_big');
	let v = null;
	try {
		v = json(text);
	}
	catch (e) {
		v = null;
	}
	if (type(v) == 'object' && stale(v, boot)) {
		note(sprintf('stale:%s:%s', n, v.boot_id), sprintf('%s: another boot\'s: ignored', path));
		return unreadable('stale');
	}
	const blocks = blocking(v, now, boot);
	const why = invalid(v, tool, now);
	if (why) {
		note(sprintf('invalid:%s:%s', n, why), sprintf('%s: %s: shown as invalid', path, why));
		return { entry: { tool, error: 'invalid', blocks }, blocker: blocks ? tool : null };
	}
	const e = entry(v, now, blocks);
	if (e.ignored == 'overdue')
		note('overdue:' + n + ':' + v.id, sprintf('%s: %s, %d s past its latest: ignored', path, v.state, now - v.latest));
	return { entry: e, blocker: blocks ? tool : null };
}

// What's there now: { entries (at most SHOW_MAX: those that block first,
// then those that count, then the stale and ignored, each by name), more
// (not listed: past SHOW_MAX, and files past OPEN_MAX), unnamed (*.json
// files whose name isn't a tool's: counted, never opened), blocker (the
// first file that refuses sewr's applies, by name; null), error
// ('not_trusted': the directories aren't only root's; nothing else then) }.
// No directory: nothing.
function scan() {
	const out = { entries: [], more: 0, unnamed: 0, blocker: null, error: null };
	const d = lstat(DIR);
	if (!d)
		return out;
	if (!trusted_dir(lstat(RUN)) || !trusted_dir(d)) {
		note('dir', sprintf('%s or %s isn\'t a directory only root may write: its files are ignored', RUN, DIR));
		out.error = 'not_trusted';
		return out;
	}
	const names = [];
	for (let n in sort(lsdir(DIR) ?? [])) {
		if (substr(n, 0, 1) == '.' || length(n) <= 5 || substr(n, -5) != '.json')
			continue;
		if (is(substr(n, 0, length(n) - 5), NAME_RE))
			push(names, n);
		else
			out.unnamed++;
	}
	if (out.unnamed)
		note('unnamed:' + out.unnamed, sprintf('%d file(s) in %s whose name isn\'t a tool\'s: ignored', out.unnamed, DIR));
	if (!length(names))
		return out;
	const now = uptime(), boot = boot_id();
	const groups = [ [], [], [] ];
	for (let i = 0; i < length(names) && i < OPEN_MAX; i++) {
		const r = read_one(names[i], now, boot);
		if (r.blocker && !out.blocker)
			out.blocker = r.blocker;
		const e = r.entry;
		push(groups[e.blocks ? 0 : (e.ignored || e.error == 'stale') ? 2 : 1], e);
	}
	const all = [ ...groups[0], ...groups[1], ...groups[2] ];
	out.entries = slice(all, 0, SHOW_MAX);
	out.more = length(all) - length(out.entries) + max(0, length(names) - OPEN_MAX);
	return out;
}

// The directories, made (0700, root's) where they aren't there: true if
// both are only root's
function ready() {
	if (!lstat(RUN))
		mkdir(RUN, 0700);
	if (!trusted_dir(lstat(RUN)))
		return false;
	if (!lstat(DIR))
		mkdir(DIR, 0700);
	return trusted_dir(lstat(DIR));
}

// The lock, taken without waiting, once the directories are made and
// found only root's: the open file (unlock() lets it go); false if
// someone holds it (logged once when log_held); null if there's no lock
// to keep in step with: the directories aren't only root's (their files
// are ignored), or the lock can't be used (not a regular file, or it
// can't be opened or locked for another reason than being held: logged,
// so a broken lock never passes for a tool arming). Opened for appending
// (never truncated), close-on-exec, and never through a link (lstat).
function lock(log_held) {
	if (!ready())
		return null;
	const s = lstat(LOCK);
	if (s && s.type != 'file') {
		note('lock', sprintf('%s isn\'t a regular file: applies go on without the lock', LOCK));
		return null;
	}
	const f = open(LOCK, 'ae', 0600);
	if (!f) {
		note('lock-open', sprintf('%s can\'t be opened (%s): applies go on without the lock', LOCK, fs_error()));
		return null;
	}
	if (!f.lock('xn')) {
		const why = fs_error() ?? '';
		f.close();
		if (index(why, 'temporarily unavailable') >= 0 || index(why, 'would block') >= 0) {
			if (log_held)
				note('held', sprintf('%s is held (an outside tool arming its rollback, or a process that keeps it): applies answer busy while it is', LOCK));
			return false;
		}
		note('lock-lock', sprintf('%s can\'t be locked (%s): applies go on without the lock', LOCK, why));
		return null;
	}
	return f;
}

function unlock(f) {
	if (!f)
		return;
	try {
		f.lock('u');
	}
	catch (e) {
	}
	f.close();
}

export { uptime, boot_id, label_ok, invalid, scan, ready, lock, unlock };
