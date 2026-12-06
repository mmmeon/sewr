// sewr's watch on the configs, for the Overview's "Changed outside
// sewr's Apply: firewall, dhcp" (api/ubus/sewr.json, drift and
// drift_seen; procedures.md, Drift). The sewr object uses it:
//   mark(names): while applying, before rpcd commits, and again with
//     what rpcd applied: the apply's configs, marked unsure on flash while
//     they're watched (the apply may stay without sewr seeing it confirmed:
//     LuCI's confirm, an rpcd restart, a reboot while it waits);
//   confirmed(verified): once this plugin's confirm of an apply passed
//     sewr.history's checks (the delta files rpcd applied, and the files it
//     applied them onto, are the ones read while applying), each config
//     whose file is now exactly what that commit makes of a base whose
//     digest was the watched one is watched from its new digest, unmarked;
//     where nothing was ever watched, every config starts being watched;
//   status(): which configs differ from what's watched, by name, and which
//     of those an apply through sewr marked;
//   seen(key): every config watched as it is now, if it's still what the
//     status() that gave key showed.
// (/usr/share/ucode/sewr/drift.uc)
//
// What's watched is each config's size and SHA-256 (busybox sha256sum),
// as rpcd shows the config (the runtime overlay, /var/run/uci/NAME, where
// there is one): never its text, so no second copy of the configs'
// secrets is kept. They're on flash in BASE, written only by confirmed()
// (an apply checked as above) and seen(); the marks in UNSURE, by mark()
// too. Never on a read: status() writes only RAM (what it showed, for
// seen()). A config changed and not marked was changed other than by an
// apply through sewr (LuCI, the command line, a package's scripts, a
// backup restored); a marked one may be an apply through sewr that
// couldn't be checked, so it's only said to have changed.
//
// A watch that can't be kept true stops: a mark that can't be written
// removes BASE, and so does nothing else; DIR stays, so the watch is said
// to have stopped and starts again only by seen('') (a confirm starts one
// only where DIR never was: else it would take in a change made outside
// sewr before it, unseen). Configs that change by themselves or hold
// LuCI's own preferences (IGNORED) aren't watched.

'use strict';

import { lsdir, lstat, mkdir, popen, readfile, stat, unlink, writefile } from 'fs';
import { syslog, LOG_ERR, LOG_WARNING } from 'log';
import { cursor } from 'uci';
import { private_dir, random_id, root_only, write_text } from 'sewr.common';

export const FORMAT = 1;
const PARENT = '/etc/sewr';
export const DIR = '/etc/sewr/drift';
// what's watched: { format, id, since, configs: { NAME: { size, sha256 } } };
// id: new with every write; since: when every config was last watched as
// it was (seen(), or the first watch)
const BASE = DIR + '/base.json';
// the dev format before it, which held the configs' whole texts: removed
// wherever it's found (the watch is then stopped, as without BASE)
const OLD_BASE = DIR + '/base';
// the marked configs: { format, configs: [ NAME, … ] }
const UNSURE = DIR + '/unsure.json';
// not watched: LuCI's own preferences and its old reload table (luci,
// ucitrack), and rpcd's logins, which sewr's Logins page changes at once,
// without an apply
export const IGNORED = [ 'luci', 'rpcd', 'ucitrack' ];
const CONFIGS = '/etc/config', OVERLAY = '/var/run/uci';
const SHA256SUM = '/usr/bin/sha256sum';
// a config bigger than this (a link to one too) isn't hashed: unreadable
export const FILE_MAX = 1048576;
// RAM, only root's: what each status() showed (the newest READS_KEEP,
// named by when, then their key), copies to hash, and where a commit is
// made again to compare (confirmed())
const RUN = '/var/run/rpcd/sewr-drift';
const READS = RUN + '/reads';
const READS_KEEP = 4;
const RUN_HASH = RUN + '/hash';
const RUN_CONF = RUN + '/conf', RUN_SAVE = RUN + '/save', RUN_NONE = RUN + '/none';
const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const KEY = /^[0-9a-f]{32}$/;
const READ_FILE = /^([0-9]{20})-([0-9a-f]{32})\.json$/;
const log = (level, fmt, ...args) => syslog(level, 'sewr: drift: ' + sprintf(fmt, ...args));
// a monotonic clock in nanoseconds, to order what status() kept
const mono_ns = () => { const c = clock(true); return c[0] * 1000000000 + c[1]; };

// --- digests

// ucode's digest module (ucode-mod-digest) where the router has it:
// hashing in-process, no child; null without it (sha256sum then)
function digest_module() {
	try {
		const d = require('digest');
		return type(d?.sha256_file) == 'function' ? d : null;
	}
	catch (e) {
		return null;
	}
}

// how often sha256sum is run for one digests() whose output came back
// short (below)
const TRIES = 3;

// The SHA-256 and size of each file ({ LABEL: path }, the paths made of
// fixed directories and config names only): { LABEL: { size, sha256 } },
// a file that couldn't be hashed left out; null when nothing can hash
// them, or sha256sum didn't end by itself or as it should (killed, cut
// short: its last line may be part of another's; logged). Only whole
// lines count. With ucode's digest module, in-process. Else through
// sha256sum, whose output can come back short with nothing said: rpcd's
// uloop handles SIGCHLD without SA_RESTART, so another child of rpcd's
// ending while sha256sum hashes interrupts the pipe's read, and ucode's
// read('all') returns what it had. So output with fewer lines than paths
// is read again (TRIES in all); still short with sha256sum saying it read
// every file (exit 0), it failed (null, logged), never a partial answer
// taken as whole. Exit 1 (a file it couldn't read): what it gave.
function digests(paths) {
	const out = {};
	if (!length(paths))
		return out;
	const d = digest_module();
	if (d) {
		for (let l, p in paths) {
			let h = null;
			try {
				h = d.sha256_file(p);
			}
			catch (e) {
				h = null;
			}
			const s = stat(p);
			if (type(h) == 'string' && match(h, /^[0-9a-f]{64}$/) && s?.type == 'file')
				out[l] = { size: s.size, sha256: h };
		}
		return out;
	}
	if (!lstat(SHA256SUM)) {
		log(LOG_ERR, '%s isn\'t there: the configs can\'t be compared', SHA256SUM);
		return null;
	}
	const by_path = {};
	for (let l, p in paths)
		by_path[p] = l;
	const cmd = SHA256SUM + ' ' + join(' ', map(values(paths), p => "'" + p + "'")) + ' 2>/dev/null';
	for (let attempt = 1; ; attempt++) {
		const f = popen(cmd, 'r');
		if (!f) {
			log(LOG_ERR, '%s can\'t be run: the configs can\'t be compared', SHA256SUM);
			return null;
		}
		let text = f.read('all') ?? '';
		const code = f.close();
		// killed (a signal: negative), or failed otherwise (1: a file it
		// couldn't read, which is only left out)
		if (type(code) != 'int' || code < 0 || code > 1) {
			log(LOG_ERR, '%s ended with %J: the configs can\'t be compared', SHA256SUM, code);
			return null;
		}
		// only whole lines: what follows the last line break was cut short
		text = substr(text, 0, rindex(text, '\n') + 1);
		let lines = 0;
		for (let k in keys(out))
			delete out[k];
		for (let line in split(text, '\n')) {
			const m = match(line, /^([0-9a-f]{64})  (.+)$/);
			const l = m ? by_path[m[2]] : null;
			if (l == null)
				continue;
			lines++;
			const s = stat(m[2]);
			if (s?.type == 'file')
				out[l] = { size: s.size, sha256: m[1] };
		}
		if (lines >= length(paths))
			return out;
		if (attempt < TRIES)
			continue;
		if (code == 0) {
			log(LOG_ERR, '%s gave %d of %d lines, %d times: the configs can\'t be compared', SHA256SUM, lines, length(paths), TRIES);
			return null;
		}
		return out;
	}
}

const same_digest = (a, b) => type(a) == 'object' && type(b) == 'object' && a.size === b.size && a.sha256 === b.sha256;

// texts' digests ({ LABEL: text }), through copies in RAM: null if they
// can't be had
function text_digests(texts) {
	if (!private_dir('/var/run/rpcd', RUN, 'sewr: drift') || !private_dir(RUN, RUN_HASH, 'sewr: drift'))
		return null;
	const paths = {};
	let i = 0, ok = true;
	for (let l, t in texts) {
		const p = sprintf('%s/%d', RUN_HASH, i++);
		paths[l] = p;
		if (writefile(p, t) == null) {
			ok = false;
			break;
		}
	}
	const out = ok ? digests(paths) : null;
	// the copies go, whatever happened (one written in part too)
	for (let l, p in paths)
		unlink(p);
	return out != null && length(out) == length(texts) ? out : null;
}

// --- the configs now

// where rpcd reads a config: its runtime overlay where there is one
export const path_of = name => lstat(OVERLAY + '/' + name) ? OVERLAY + '/' + name : CONFIGS + '/' + name;

// Every config rpcd would show (the files of /etc/config and of the
// runtime overlay; IGNORED left out) with its digest: { configs: { NAME:
// { size, sha256 } }, unreadable: [ NAME, … ] } (a file that couldn't be
// hashed, or over FILE_MAX, a link's target counted: neither changed nor
// not); null when nothing can be hashed
function now() {
	const names = {};
	for (let d in [ CONFIGS, OVERLAY ])
		for (let n in lsdir(d) ?? [])
			if (match(n, NAME) && !(n in IGNORED))
				names[n] = true;
	const paths = {}, big = [];
	for (let n in sort(keys(names))) {
		// a file, or a link to one (what uci would read): its target's size
		const p = path_of(n), l = lstat(p);
		const s = l?.type == 'link' ? stat(p) : l;
		if (s?.type != 'file')
			continue;
		if (s.size > FILE_MAX)
			push(big, n);
		else
			paths[n] = p;
	}
	const configs = digests(paths);
	if (configs == null)
		return null;
	return { configs, unreadable: sort([ ...big, ...filter(keys(paths), n => !exists(configs, n)) ]) };
}

// --- what's on flash

// PARENT and DIR (made if missing): true if both are directories only root
// may use; else false (logged)
function dirs() {
	for (let d in [ PARENT, DIR ]) {
		let s = lstat(d);
		if (!s) {
			mkdir(d, 0700);
			s = lstat(d);
		}
		if (!root_only(s)) {
			log(LOG_ERR, '%s isn\'t a directory only root may use: nothing written', d);
			return false;
		}
	}
	return true;
}

// a small JSON object of DIR's, only if DIR and PARENT are root's (else
// logged): null if it isn't there or isn't one
function own(path) {
	for (let d in [ PARENT, DIR ])
		if (!root_only(lstat(d))) {
			log(LOG_ERR, '%s isn\'t a directory only root may use: not read', d);
			return null;
		}
	if (lstat(path)?.type != 'file')
		return null;
	try {
		const v = json(readfile(path, 262144) ?? '');
		return type(v) == 'object' ? v : null;
	}
	catch (e) {
		return null;
	}
}

// What's watched: { state: 'none' } (never: no DIR), { state: 'stopped' }
// (DIR, but no watch there to trust: a mark couldn't be written, or the
// file can't be read: logged), or { state: 'watching', id, since, configs }
function base() {
	if (!lstat(DIR))
		return { state: 'none' };
	if (lstat(OLD_BASE)) {
		log(LOG_WARNING, '%s (an earlier format, with the configs\' texts) removed: the watch stops', OLD_BASE);
		unlink(OLD_BASE);
	}
	if (!lstat(BASE))
		return { state: 'stopped' };
	const b = own(BASE);
	let ok = b?.format === FORMAT && type(b.id) == 'string' && type(b.since) == 'int' && type(b.configs) == 'object';
	for (let n, c in (ok ? b.configs : {}))
		if (!match(n, NAME) || type(c?.size) != 'int' || !match(c?.sha256 ?? '', /^[0-9a-f]{64}$/))
			ok = false;
	if (!ok) {
		log(LOG_ERR, '%s can\'t be read: nothing is watched until the configs are seen again', BASE);
		return { state: 'stopped' };
	}
	return { state: 'watching', id: b.id, since: b.since, configs: b.configs };
}

// the marked configs, and the file's text (to tell later whether it
// changed): { names: { NAME: true }, text }; names null when the file is
// there but can't be read (every config counts as marked then)
function unsure() {
	if (!lstat(UNSURE))
		return { names: {}, text: null };
	const u = own(UNSURE);
	const text = lstat(UNSURE)?.type == 'file' && root_only(lstat(DIR)) ? readfile(UNSURE, 262144) : null;
	if (u?.format !== FORMAT || type(u.configs) != 'array') {
		log(LOG_WARNING, '%s can\'t be read: every changed config counts as marked', UNSURE);
		return { names: null, text };
	}
	const names = {};
	for (let n in u.configs)
		if (type(n) == 'string')
			names[n] = true;
	return { names, text };
}

function write_base(configs, since) {
	if (!dirs())
		return false;
	if (!write_text(BASE, sprintf('%J\n', { format: FORMAT, id: random_id(), since, configs }), 0600)) {
		log(LOG_ERR, 'can\'t write %s (flash full or read-only?)', BASE);
		return false;
	}
	return true;
}

function write_unsure(names) {
	if (!length(names))
		return !lstat(UNSURE) || unlink(UNSURE);
	return dirs() && write_text(UNSURE, sprintf('%J\n', { format: FORMAT, configs: sort(names) }), 0600);
}

// --- what differs

// the configs now against the watched ones: { added, changed, removed }
function differ(watched, cur) {
	const out = { added: [], changed: [], removed: [] };
	for (let n in sort(keys(cur.configs)))
		if (!exists(watched, n))
			push(out.added, n);
		else if (!same_digest(watched[n], cur.configs[n]))
			push(out.changed, n);
	for (let n in sort(keys(watched)))
		if (!exists(cur.configs, n) && !(n in cur.unreadable))
			push(out.removed, n);
	return out;
}

// What a status() showed, kept in RAM for seen(): every config's digest
// then, the watch's id and the marks' file; the oldest go past
// READS_KEEP. Its key, or null (not kept: logged)
function keep_read(b, u, cur) {
	if (!private_dir('/var/run/rpcd', RUN, 'sewr: drift') || !private_dir(RUN, READS, 'sewr: drift'))
		return null;
	const key = random_id();
	if (!key)
		return null;
	const text = sprintf('%J', { key, base: b.id, unsure: u.text, configs: cur.configs, unreadable: cur.unreadable });
	if (!write_text(sprintf('%s/%020d-%s.json', READS, mono_ns(), key), text, 0600)) {
		log(LOG_ERR, 'can\'t keep what was shown in %s', READS);
		return null;
	}
	// the newest kept: by their names, which start with when
	const kept = sort(filter(lsdir(READS) ?? [], f => match(f, READ_FILE)));
	for (let f in slice(kept, 0, max(0, length(kept) - READS_KEEP)))
		unlink(READS + '/' + f);
	for (let f in lsdir(READS) ?? [])
		if (!match(f, READ_FILE))
			unlink(READS + '/' + f);
	return key;
}

// what status() with key showed, or null
function shown(key) {
	if (type(key) != 'string' || !match(key, KEY) || !root_only(lstat(RUN)) || !root_only(lstat(READS)))
		return null;
	for (let f in lsdir(READS) ?? []) {
		const m = match(f, READ_FILE);
		if (m && m[2] == key && lstat(READS + '/' + f)?.type == 'file') {
			try {
				const r = json(readfile(READS + '/' + f, 262144) ?? '');
				return r?.key === key ? r : null;
			}
			catch (e) {
				return null;
			}
		}
	}
	return null;
}

// What differs from what's watched: { watching: false } with nothing ever
// watched, { watching: false, stopped: true } when it stopped (only
// seen('') starts it again); else { watching: true, since, key, added,
// changed, removed, unsure, unreadable }: the configs added, changed and
// removed since, which of them an apply through sewr marked (unsure), those
// that couldn't be hashed; key: for seen() (null: what was shown couldn't
// be kept). Throws when sha256sum can't be run. Writes nothing on flash.
function status() {
	const b = base();
	if (b.state == 'none')
		return { watching: false };
	if (b.state == 'stopped')
		return { watching: false, stopped: true };
	const cur = now();
	if (cur == null)
		die('the configs can\'t be hashed');
	const u = unsure();
	const d = differ(b.configs, cur);
	const all = [ ...d.added, ...d.changed, ...d.removed ];
	return {
		watching: true, since: b.since, key: keep_read(b, u, cur), ...d,
		unsure: sort(filter(all, n => u.names == null || u.names[n])), unreadable: cur.unreadable,
	};
}

// Every config watched as it is now, the marks gone, when it's still what
// status() showed with key: the watch and the marks as they were then,
// every config's digest the same. With nothing watched (never, or
// stopped), key '' starts watching. The new status(); a refusal:
// { refused: 'conflict' } (something changed since: ask status() again),
// { refused: 'unreadable', configs } (a config can't be hashed now); null
// (not written: logged). The caller makes sure no apply waits.
function seen(key, at) {
	const b = base();
	const cur = now();
	if (cur == null)
		die('the configs can\'t be hashed');
	if (length(cur.unreadable))
		return { refused: 'unreadable', configs: cur.unreadable };
	if (b.state != 'watching') {
		if (key != '')
			return { refused: 'conflict' };
	}
	else {
		const r = shown(key);
		const u = unsure();
		if (!r || r.base !== b.id || r.unsure !== u.text || sprintf('%J', r.unreadable) != sprintf('%J', cur.unreadable)
			|| length(r.configs ?? {}) != length(cur.configs))
			return { refused: 'conflict' };
		for (let n, c in cur.configs)
			if (!same_digest(r.configs[n], c))
				return { refused: 'conflict' };
	}
	// the digests first: marks left over make a change only uncertain
	if (!write_base(cur.configs, at) || !write_unsure([]))
		return null;
	return status();
}

// --- applies through sewr

// the watch stopped: BASE removed (DIR stays: said as stopped); never throws
function stop() {
	try {
		if (!unlink(BASE) && lstat(BASE))
			log(LOG_ERR, 'can\'t remove %s either', BASE);
	}
	catch (e) {
		log(LOG_ERR, '%s', e);
	}
}

// An apply about to commit names (its delta files), or that rpcd applied:
// each marked, if anything is watched, before rpcd commits (or as soon as
// it's known). A mark that can't be written would let a change of sewr's
// show as made outside it: then the watch stops (BASE removed; logged).
// true, or false (it stopped). Never throws.
function mark(names) {
	try {
		if (!lstat(BASE))
			return true;
		const u = unsure();
		// can't be read: every config counts as marked already
		if (u.names == null)
			return true;
		const want = filter(names, n => type(n) == 'string' && match(n, NAME) && !(n in IGNORED) && !u.names[n]);
		if (!length(want) || write_unsure([ ...keys(u.names), ...want ]))
			return true;
		log(LOG_ERR, 'can\'t mark %s as changed by an apply: the watch stops', join(', ', want));
	}
	catch (e) {
		log(LOG_ERR, '%s: the watch stops', e);
	}
	stop();
	return false;
}

// What a commit of delta onto text gives (libuci's, as rpcd's commit
// makes it), with a cursor of its own in RAM; null if it can't be had: the
// uci command line's uncommitted changes to the config (any cursor applies
// them), before or after, or a runtime overlay of it
function committed_text(name, text, delta) {
	const cli = () => {
		const s = lstat('/tmp/.uci/' + name);
		return s && (s.type != 'file' || s.size > 0);
	};
	if (!match(name, NAME) || type(text) != 'string' || type(delta) != 'string' || cli() || lstat(OVERLAY + '/' + name))
		return null;
	for (let d in [ RUN, RUN_CONF, RUN_SAVE, RUN_NONE ])
		if (!private_dir(d == RUN ? '/var/run/rpcd' : RUN, d, 'sewr: drift'))
			return null;
	if (length(lsdir(RUN_NONE) ?? [ 'unreadable' ]))
		return null;
	const conf = RUN_CONF + '/' + name, save = RUN_SAVE + '/' + name;
	let out = null;
	if (writefile(conf, text) != null && writefile(save, delta) != null) {
		try {
			const c = cursor(RUN_CONF, RUN_SAVE, RUN_NONE);
			if (c.load(name) && c.commit(name))
				out = readfile(conf);
			c.unload(name);
		}
		catch (e) {
			out = null;
		}
	}
	unlink(conf);
	unlink(save);
	return cli() ? null : out;
}

// An apply through sewr, confirmed by this plugin, passed the history's
// checks: verified { NAME: { before, delta } } (the text rpcd applied the
// delta onto, and the delta). Each config whose file is now exactly what
// that commit gives, and whose base's digest was the watched one, is
// watched from its new digest and unmarked; the others stay as they are
// (marked). Where nothing was ever watched (no DIR) and every config of
// the apply is so, every config starts being watched; a watch that
// stopped stays stopped. Logged on failure, never thrown.
function confirmed(verified, at) {
	try {
		if (type(verified) != 'object' || !length(verified))
			return;
		const b = base();
		if (b.state == 'stopped')
			return;
		const texts = {}, after = {};
		for (let n, v in verified) {
			const want = committed_text(n, v?.before, v?.delta);
			const t = want == null || lstat(OVERLAY + '/' + n) ? null : readfile(CONFIGS + '/' + n);
			if (want != null && t === want) {
				after[n] = true;
				texts['a:' + n] = want;
				texts['b:' + n] = v.before;
			}
			else
				log(LOG_WARNING, '%s isn\'t exactly what the apply committed: it stays as changed', n);
		}
		if (!length(after))
			return;
		const h = text_digests(texts);
		if (h == null)
			return log(LOG_ERR, 'the apply\'s configs can\'t be hashed: they stay as changed');
		if (b.state == 'none') {
			// the first watch: only when the whole apply is its own
			if (length(after) != length(verified))
				return;
			const cur = now();
			if (cur == null || length(cur.unreadable))
				return;
			for (let n in keys(after))
				if (!(n in IGNORED))
					cur.configs[n] = h['a:' + n];
			write_base(cur.configs, at) && write_unsure([]);
			return;
		}
		const moved = [];
		for (let n in keys(after))
			if (!(n in IGNORED) && same_digest(b.configs[n], h['b:' + n])) {
				b.configs[n] = h['a:' + n];
				push(moved, n);
			}
		if (!length(moved) || !write_base(b.configs, b.since))
			return;
		const u = unsure();
		if (u.names != null)
			write_unsure(filter(keys(u.names), n => !(n in moved)));
	}
	catch (e) {
		log(LOG_ERR, '%s', e);
	}
}

export { now, base, unsure, status, seen, mark, stop, confirmed, committed_text, digests };
