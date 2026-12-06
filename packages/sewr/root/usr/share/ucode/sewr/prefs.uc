// Each login's own preferences for sewr's clients (api/ubus/sewr.json,
// prefs and prefs_set): what the web and the terminal both follow for
// that account on this router (the kinds of notice turned off, the
// notices dismissed, the colour scheme and look a browser starts from).
// The sewr object uses it:
//   get(user): the login's record, {} without one;
//   set(user, values, unset): values' keys put in it and unset's taken
//     out, written if the record stays under RECORD_MAX: the new record,
//     or a refusal.
// (/usr/share/ucode/sewr/prefs.uc)
//
// One JSON file, { format, users: { NAME: { KEY: value } } }, in a
// directory only root may use, kept across upgrades and in backups
// (/lib/upgrade/keep.d/sewr). The values are the clients' to define and
// check: here only their keys' names and each record's size are. A
// write only on a set, never on a read; at most USERS_MAX logins (a
// login past them is refused until one is removed by hand), the file at
// most USERS_MAX × RECORD_MAX.

'use strict';

import { lstat, mkdir, readfile } from 'fs';
import { syslog, LOG_ERR } from 'log';
import { root_only, write_text } from 'sewr.common';

export const FORMAT = 1;
const PARENT = '/etc/sewr';
export const DIR = '/etc/sewr/prefs';
const FILE = DIR + '/prefs.json';
export const RECORD_MAX = 8192;  // bytes of a login's record, as JSON
export const USERS_MAX = 32;
export const KEYS_MAX = 16;      // keys in a record
const KEY = /^[a-z][a-z0-9_]{0,31}$/;

// every login's records: {} without the file; null if it can't be read
// (not root's, not JSON, too big)
function load() {
	const s = lstat(FILE);
	if (!s)
		return {};
	if (s.type != 'file' || s.uid != 0 || s.size > USERS_MAX * RECORD_MAX + 4096)
		return null;
	let d = null;
	try {
		d = json(readfile(FILE, USERS_MAX * RECORD_MAX + 4096) ?? '');
	}
	catch (e) {
		return null;
	}
	return type(d?.users) == 'object' ? d.users : null;
}

// PARENT and DIR, made if missing: true if both are directories only root may use (else logged)
function dirs() {
	for (let d in [ PARENT, DIR ]) {
		if (!lstat(d))
			mkdir(d, 0700);
		if (!root_only(lstat(d))) {
			syslog(LOG_ERR, sprintf('sewr: prefs: %s isn\'t a directory only root may use: nothing written', d));
			return false;
		}
	}
	return true;
}

function get(user) {
	const all = load();
	const r = all?.[user];
	return type(r) == 'object' ? r : {};
}

// values: { KEY: value }, unset: [ KEY ]; { prefs } once written, or
// { refused: 'invalid_key', key } (not a key: lower case letters, digits
// and _, a letter first, at most 32), 'too_big' (with max: the record past
// RECORD_MAX, or past KEYS_MAX keys), 'too_many' (with max: USERS_MAX
// logins have records already), 'unreadable' (the file isn't one this
// can read: left as it is); null if it couldn't be written (logged)
function set(user, values, unset) {
	for (let k in [ ...keys(values), ...unset ])
		if (type(k) != 'string' || !match(k, KEY))
			return { refused: 'invalid_key', key: '' + k };
	const all = load();
	if (all == null)
		return { refused: 'unreadable' };
	if (!exists(all, user) && length(all) >= USERS_MAX)
		return { refused: 'too_many', max: USERS_MAX };
	const r = type(all[user]) == 'object' ? { ...all[user] } : {};
	for (let k, v in values)
		r[k] = v;
	for (let k in unset)
		delete r[k];
	if (length(r) > KEYS_MAX || length(sprintf('%J', r)) > RECORD_MAX)
		return { refused: 'too_big', max: RECORD_MAX };
	if (length(r))
		all[user] = r;
	else
		delete all[user];
	if (!dirs() || !write_text(FILE, sprintf('%J\n', { format: FORMAT, users: all }), 0600)) {
		syslog(LOG_ERR, sprintf('sewr: prefs: %s couldn\'t be written', FILE));
		return null;
	}
	return { prefs: r };
}

export { get, set };
