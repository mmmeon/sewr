// A note on flash of the apply through sewr that rpcd waits for, so that
// a reboot or an rpcd restart that keeps it unconfirmed is told at the
// next sign-in (docs/external-tools.md, C; api/ubus/procedures.md, Apply).
// rpcd keeps its rollback timer and its copies of the old configs in RAM:
// after either, nothing rolls the apply back and its changes stay. sewr
// restores nothing; it says so. The sewr object uses it:
//   write(m): once rpcd has taken an apply through sewr and the apply has
//     been answered, MARKER: the apply's token, the boot, when, its
//     identity in rpcd (the inode of its snapshot directory and the
//     digests of its delta files) and each config's digest as applied;
//   remove(token): MARKER gone, if it has the token (the apply has ended);
//   load(): when the plugin loads, a MARKER of another boot, or of this
//     boot with rpcd's snapshot still the apply's (rpcd restarted while it
//     waited), becomes NOTICE; else it goes;
//   notice(): NOTICE, for sewr notices.
// (/usr/share/ucode/sewr/unconfirmed.uc)
//
// Never a config's text, never a secret: digests only (busybox sha256sum,
// sewr.drift's digests()), hashed when MARKER is written and when it's
// loaded, never more often. A note that can't be written, read or trusted
// gives no notice: the worst a fault here costs is a notice wrong or
// missing, never an apply or a confirm. /etc/sewr/unconfirmed is kept out
// of backups and kept settings (/lib/upgrade/sewr.sh), and sewr-backup's
// restore clears it.

'use strict';

import { lsdir, lstat, mkdir, readfile, unlink } from 'fs';
import { syslog, LOG_ERR, LOG_NOTICE, LOG_WARNING } from 'log';
import { boot_id, root_only, write_text, BOOT_ID_RE, CLOCK_SET } from 'sewr.common';
import { digests, path_of } from 'sewr.drift';
import { DIR as HISTORY_DIR } from 'sewr.history';

export const FORMAT = 1;
const PARENT = '/etc/sewr';
export const DIR = '/etc/sewr/unconfirmed';
// the apply rpcd waits for: { format, token, boot_id, applied, clock_set,
// snapshot_ino, deltas: { NAME: sha256 }, configs: { NAME: sha256 | null },
// login?, client? } (applied: epoch s, meaningful when clock_set)
export const MARKER = DIR + '/pending.json';
// the one left unconfirmed: MARKER's fields, with cause ('reboot',
// 'rpcd_restart') and changed (configs not as applied when it was made)
export const NOTICE = DIR + '/notice.json';
const FILE_MAX = 8192;
// a notice older than this, or of an apply older than this (each while
// the clock is set), is no more
export const KEEP_DAYS = 30;
// rpcd's copies, kept while an apply waits (rpcd/ucode/sewr says more)
const SNAPSHOT_FILES = '/var/run/rpcd/snapshot-files/';
const SNAPSHOT_DELTA = '/var/run/rpcd/snapshot-delta/';
const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const TOKEN = /^[0-9a-f]{32}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const WHO = /^[^[:cntrl:]]{1,64}$/;
export const CAUSES = [ 'reboot', 'rpcd_restart' ];
const log = (level, fmt, ...args) => syslog(level, 'sewr: unconfirmed: ' + sprintf(fmt, ...args));

// each config's digest now, { NAME: sha256 | null } (null: not there, or
// it couldn't be hashed); null when nothing can be hashed (logged)
function config_digests(names) {
	const paths = {};
	for (let n in names)
		if (lstat(path_of(n)))
			paths[n] = path_of(n);
	const d = digests(paths);
	if (d == null)
		return null;
	const out = {};
	for (let n in names)
		out[n] = d[n]?.sha256 ?? null;
	return out;
}

// the digests of rpcd's copies of the delta files the waiting apply
// applied (the non-empty ones, as the sewr object reads them), { NAME:
// sha256 }; null without the directory, or when one can't be hashed
function delta_digests() {
	const names = lsdir(SNAPSHOT_DELTA);
	if (names == null)
		return null;
	const paths = {};
	for (let n in names)
		if (substr(n, 0, 1) != '.' && match(n, NAME) && lstat(SNAPSHOT_DELTA + n)?.size > 0)
			paths[n] = SNAPSHOT_DELTA + n;
	const d = digests(paths);
	if (d == null || length(d) != length(paths))
		return null;
	const out = {};
	for (let n, v in d)
		out[n] = v.sha256;
	return out;
}

// PARENT and DIR (made 0700 if missing): true if both are directories
// only root may use; else false (logged)
function dirs(make) {
	for (let d in [ PARENT, DIR ]) {
		let s = lstat(d);
		if (!s && make) {
			mkdir(d, 0700);
			s = lstat(d);
		}
		if (!s)
			return false;
		if (!root_only(s)) {
			log(LOG_ERR, '%s isn\'t a directory only root may use: not used', d);
			return false;
		}
	}
	return true;
}

// a file of DIR's, parsed: the object, or null (not there, not a file, too
// big, unreadable, not JSON, not an object)
function read(path) {
	const s = lstat(path);
	if (s?.type != 'file' || s.size > FILE_MAX)
		return null;
	try {
		const v = json(readfile(path, FILE_MAX) ?? '');
		return type(v) == 'object' ? v : null;
	}
	catch (e) {
		return null;
	}
}

const digest_map = (v, nullable) => {
	if (type(v) != 'object')
		return false;
	for (let k, d in v)
		if (!match(k, NAME) || !((nullable && d == null) || (type(d) == 'string' && match(d, SHA256))))
			return false;
	return true;
};

// MARKER's fields as write() makes them
function valid(m) {
	return m?.format === FORMAT && type(m.token) == 'string' && match(m.token, TOKEN)
		&& type(m.boot_id) == 'string' && match(m.boot_id, BOOT_ID_RE) && type(m.applied) == 'int'
		&& type(m.clock_set) == 'bool' && type(m.snapshot_ino) == 'int'
		&& digest_map(m.deltas, false) && length(m.deltas) > 0 && digest_map(m.configs, true) && length(m.configs) > 0
		&& (m.login == null || (type(m.login) == 'string' && match(m.login, WHO)))
		&& (m.client == null || (type(m.client) == 'string' && match(m.client, WHO)));
}

// Writes MARKER for the apply rpcd waits for: m { token, applied (epoch
// s), clock_set, snapshot_ino, names (its configs), login, client }. An
// older MARKER goes first (its apply has ended: rpcd waits for this one).
// The caller has checked that rpcd's snapshot is still the apply's. true,
// or false (logged: no note, so no notice).
function write(m) {
	if (!dirs(true))
		return false;
	if (lstat(MARKER) && !unlink(MARKER) && lstat(MARKER)) {
		log(LOG_ERR, 'can\'t remove the older %s (flash read-only?): no note of the apply', MARKER);
		return false;
	}
	const boot = boot_id();
	if (boot == null) {
		log(LOG_ERR, 'this boot\'s id can\'t be read: no note of the apply');
		return false;
	}
	const configs = config_digests(m.names), deltas = delta_digests();
	if (configs == null || deltas == null || !length(deltas)) {
		log(LOG_ERR, 'the apply\'s configs can\'t be hashed: no note of it');
		return false;
	}
	const rec = { format: FORMAT, token: m.token, boot_id: boot, applied: m.applied, clock_set: m.clock_set,
		snapshot_ino: m.snapshot_ino, deltas, configs };
	if (type(m.login) == 'string' && match(m.login, WHO))
		rec.login = m.login;
	if (type(m.client) == 'string' && match(m.client, WHO))
		rec.client = m.client;
	if (!write_text(MARKER, sprintf('%J\n', rec), 0600)) {
		log(LOG_ERR, 'can\'t write %s (flash full or read-only?): no note of the apply', MARKER);
		return false;
	}
	return true;
}

// MARKER gone if it has token (another's, or one that can't be read, is
// left). true if it was removed; false if there was nothing of the
// token's, or it couldn't be removed (logged)
function remove(token) {
	if (!lstat(MARKER))
		return false;
	if (read(MARKER)?.token !== token)
		return false;
	if (unlink(MARKER) || !lstat(MARKER))
		return true;
	log(LOG_ERR, 'can\'t remove %s (flash read-only?): a reboot now would say the ended apply was left unconfirmed', MARKER);
	return false;
}

// whether an apply with token is in the history (confirmed through sewr)
function in_history(token) {
	for (let f in lsdir(HISTORY_DIR) ?? [])
		if (match(f, /^[0-9]{8}-([0-9a-f]{32})\.json$/)?.[1] == token)
			return true;
	return false;
}

// a marker that isn't kept: removed, and why logged
function drop(level, why) {
	log(level, '%s: %s', MARKER, why);
	if (!unlink(MARKER) && lstat(MARKER))
		log(LOG_ERR, 'can\'t remove %s', MARKER);
}

// When the plugin loads (rpcd's start, restart or reload): MARKER becomes
// NOTICE when the apply it notes was left waiting: a marker of another
// boot (unless its token is in the history: sewr confirmed it, only the
// removal was lost), or of this boot while rpcd's snapshot is still the
// apply's (rpcd went while it waited: rpcd's start and reload leave the
// snapshot, and nothing rolls the apply back now). Else, or when it can't
// be read, it goes. The caller catches what this throws.
function load() {
	if (!lstat(MARKER) || !dirs(false))
		return;
	const m = read(MARKER);
	if (!valid(m))
		return drop(LOG_WARNING, 'not a note sewr wrote (empty, cut short, of another format or unreadable): removed, no notice');
	const boot = boot_id();
	if (boot == null)
		return drop(LOG_ERR, 'this boot\'s id can\'t be read: removed, no notice');
	let cause;
	if (m.boot_id != boot) {
		if (in_history(m.token))
			return drop(LOG_NOTICE, 'its apply was confirmed through sewr (in the history): removed');
		cause = 'reboot';
	}
	else {
		const s = lstat(SNAPSHOT_FILES), d = s?.type == 'directory' && s.inode === m.snapshot_ino ? delta_digests() : null;
		let same = d != null && length(d) == length(m.deltas);
		for (let n, v in (same ? d : {}))
			if (m.deltas[n] !== v)
				same = false;
		if (!same)
			return drop(LOG_NOTICE, 'its apply had ended before rpcd restarted: removed, no notice');
		cause = 'rpcd_restart';
	}
	const now = config_digests(keys(m.configs));
	const changed = [];
	if (now == null)
		log(LOG_ERR, 'the configs can\'t be hashed: the notice can\'t say which changed');
	else
		for (let n in sort(keys(m.configs)))
			if (m.configs[n] != null && now[n] !== m.configs[n])
				push(changed, n);
	if (!write_text(NOTICE, sprintf('%J\n', { ...m, cause, changed }), 0600))
		log(LOG_ERR, 'can\'t write %s (flash full or read-only?): no notice', NOTICE);
	else
		log(LOG_WARNING, '%s left the apply %s (%s) unconfirmed: its changes were kept',
			cause == 'reboot' ? 'a reboot' : 'an rpcd restart', m.token, join(', ', sort(keys(m.configs))));
	drop(LOG_NOTICE, 'made the notice');
}

// seconds since boot (null: unreadable)
function uptime() {
	const m = match(readfile('/proc/uptime', 64) ?? '', /^([0-9]+)/);
	return m ? +m[1] : null;
}

// NOTICE for sewr notices: { token, cause, configs, changed, applied_age?,
// login?, client? } (who: login and client too), or null (none, it or its
// apply older than KEEP_DAYS, or not one load() made). applied_age only
// while the clock is set, and for a reboot only once the apply is older
// than this boot: most routers have no RTC, and until NTP syncs, the
// clock starts from the newest file under /etc (about when the note was
// written), so the age would be about the uptime and the apply's time
// this boot's start; a true clock never puts an apply of another boot
// inside this one.
function notice(who) {
	if (!lstat(NOTICE) || !dirs(false))
		return null;
	const s = lstat(NOTICE), now = time();
	if (now >= CLOCK_SET && s?.mtime >= CLOCK_SET && now - s.mtime > KEEP_DAYS * 86400)
		return null;
	const n = read(NOTICE);
	if (!valid(n) || !(n.cause in CAUSES) || type(n.changed) != 'array')
		return null;
	// an apply from before that, whenever its note became the notice
	if (n.clock_set && now >= CLOCK_SET && now - n.applied > KEEP_DAYS * 86400)
		return null;
	const out = {
		token: n.token, cause: n.cause, configs: sort(keys(n.configs)),
		changed: sort(filter(n.changed, c => type(c) == 'string' && exists(n.configs, c))),
	};
	if (n.clock_set && now >= CLOCK_SET && (n.cause != 'reboot' || now - n.applied >= (uptime() ?? now)))
		out.applied_age = max(0, now - n.applied);
	if (who) {
		if (n.login != null)
			out.login = n.login;
		if (n.client != null)
			out.client = n.client;
	}
	return out;
}

export { write, remove, load, notice };
