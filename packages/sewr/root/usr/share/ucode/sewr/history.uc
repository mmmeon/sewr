// The record of applies made through sewr and confirmed through sewr
// (api/ubus/sewr.json, history), for the History page and its undo. The
// sewr object uses it:
//   prepare(): while applying, before rpcd commits, what the apply
//     changes (the session's staged configs against the committed ones)
//     and who made it, kept in RAM until the apply ends;
//   commit(): once this plugin's own uci confirm of that apply succeeded,
//     the record written to flash, once;
//   list(): the records, newest first.
// (/usr/share/ucode/sewr/history.uc)
//
// Only what's known to be confirmed is recorded: an apply rolled back,
// timed out, confirmed by LuCI or a plain uci confirm, or whose confirm's
// reply was lost, leaves no record; nor one whose delta files rpcd applied
// (its copies, read before the confirm) aren't the ones it was prepared
// from (changes staged while it was being prepared), nor one of a config
// the uci command line has uncommitted changes to. A config is read as
// committed and as staged from one read of its file (views()), so a commit
// by anything else meanwhile can't get into one of them only; and the
// base rpcd applied onto (its snapshot of each file, which it rolls back
// to) must be that text, else something else committed the config in
// between and the record would be wrong: not recorded. Nor is one whose
// committed config, once confirmed, isn't the staged view (a commit
// while it waited): its sections couldn't be named for certain. A failure here is
// logged and leaves the apply unrecorded; it never fails the apply or the
// confirm.
//
// Records are files of their own in DIR, written once each (a temporary
// file renamed into place) and never rewritten; the oldest go once there
// are more than KEEP or their files hold more than KEEP_BYTES. DIR is in
// no keep list of sewr's, so a plain firmware upgrade or backup leaves it
// out; one with sysupgrade's -c or -o, or /etc/sewr in sysupgrade.conf,
// carries it. They hold the values the apply changed, secrets included.
//
// An anonymous section's name is its place among the config's sections
// and its type (libuci's cfgNNHHHH: the same after its options change, a
// new one once a section before it is added or removed). The session's
// view names sections as the committed file does, and a section added
// while staging by the place it had then; the record names each by what
// the committed config calls it once confirmed, matched by place against
// the staged view: only when the committed config is exactly the staged
// one (else section is null: it can't be found again for certain).

'use strict';

import { lsdir, lstat, mkdir, readfile, stat, unlink, writefile } from 'fs';
import { syslog, LOG_ERR, LOG_WARNING } from 'log';
import { cursor } from 'uci';
import { private_dir, root_only, write_text } from 'sewr.common';

export const FORMAT = 1;
export const DIR = '/etc/sewr/history';
const PARENT = '/etc/sewr';
// the records kept: at most KEEP, whose files hold at most KEEP_BYTES (the
// newest is kept whatever its size)
export const KEEP = 20;
export const KEEP_BYTES = 65536;
// one record's bytes at most; a bigger one keeps who, when and the configs
// it changed, not the changes (too_big)
export const RECORD_MAX = 16384;
// configs one apply may change, and the bytes the apply's state may take in
// RAM until it's confirmed, for its changes to be recorded; past either, a
// record keeps who, when and the configs (too_big)
export const CONFIGS_MAX = 16;
const PENDING_DIR = '/var/run/rpcd/sewr-history';
const PENDING = PENDING_DIR + '/pending.json';
const PENDING_MAX = 262144;
// where a config is read as committed and as staged (views()): copies of
// the config file and of the session's delta file under the config's name,
// and an empty directory for the runtime overlay
const VIEW_CONF = PENDING_DIR + '/conf', VIEW_SAVE = PENDING_DIR + '/save', VIEW_NONE = PENDING_DIR + '/none';

const FILE = /^([0-9]{8})-([0-9a-f]{32})\.json$/;
const log = (level, fmt, ...args) => syslog(level, 'sewr: history: ' + sprintf(fmt, ...args));

// a section's options (what isn't .name, .type, .anonymous, .index)
function options(s) {
	const o = {};
	for (let k, v in s)
		if (substr(k, 0, 1) != '.')
			o[k] = v;
	return o;
}

// two option values (a string, a list's strings, null for none) the same
function same(a, b) {
	if (type(a) == 'array' && type(b) == 'array') {
		if (length(a) != length(b))
			return false;
		for (let i = 0; i < length(a); i++)
			if (a[i] !== b[i])
				return false;
		return true;
	}
	return a === b;
}

// a config's sections (as uci get gives a whole config) in their order
const in_order = config => sort(values(config ?? {}), (a, b) => a['.index'] - b['.index']);

// a config as uci get or sewr committed gives it, sections by name, each
// an object with .name, .type, .anonymous, .index; not an error in its
// place ({ error, detail })
const is_config = c => type(c) == 'object' && type(c.error) != 'string';

// What the staged config changes from the committed one, by the names the
// session's view has: each section added, removed, changed (options) or
// retyped (its type set anew), its options as { NAME: [ old, new ] } (null:
// not there), and 'order' once if the sections both have aren't in the
// same order any more. index: the staged section's place.
function diff(config, before, staged) {
	const out = [];
	for (let s in in_order(staged)) {
		const name = s['.name'], b = before[name], now = options(s), opts = {};
		const base = { config, section: name, type: s['.type'], anonymous: !!s['.anonymous'], index: s['.index'] };
		if (!b) {
			for (let k, v in now)
				opts[k] = [ null, v ];
			push(out, { ...base, op: 'added', options: opts });
			continue;
		}
		const was = options(b);
		for (let k, v in was)
			if (!same(v, now[k]))
				opts[k] = [ v, now[k] ?? null ];
		for (let k, v in now)
			if (!exists(was, k))
				opts[k] = [ null, v ];
		if (b['.type'] != s['.type'])
			push(out, { ...base, op: 'retyped', was_type: b['.type'], options: opts });
		else if (length(opts))
			push(out, { ...base, op: 'changed', options: opts });
	}
	for (let b in in_order(before)) {
		if (staged[b['.name']])
			continue;
		const opts = {};
		for (let k, v in options(b))
			opts[k] = [ v, null ];
		push(out, { config, section: b['.name'], type: b['.type'], anonymous: !!b['.anonymous'], op: 'removed', options: opts });
	}
	const kept = filter(in_order(before), b => staged[b['.name']]);
	const now = filter(in_order(staged), s => before[s['.name']]);
	for (let i = 0; i < length(kept); i++)
		if (kept[i]['.name'] != now[i]['.name']) {
			push(out, { config, op: 'order' });
			break;
		}
	return out;
}

// The names the staged sections have in the committed config, by their
// staged names; null unless the committed config is the staged one,
// section by section in order (types, options, the names of named
// sections), and its places, by name, are each of 0 to its length once
// (a config whose names don't account for every place can't be matched)
function names_after(staged, post) {
	if (!is_config(staged) || !is_config(post))
		return null;
	const a = in_order(staged), b = in_order(post);
	if (length(a) != length(b))
		return null;
	const out = {};
	for (let i = 0; i < length(a); i++) {
		const x = a[i], y = b[i];
		if (y['.index'] != i || x['.type'] != y['.type'] || !!x['.anonymous'] != !!y['.anonymous'] || (!x['.anonymous'] && x['.name'] != y['.name']))
			return null;
		const xo = options(x), yo = options(y);
		if (length(keys(xo)) != length(keys(yo)))
			return null;
		for (let k, v in xo)
			if (!exists(yo, k) || !same(v, yo[k]))
				return null;
		out[x['.name']] = y['.name'];
	}
	return out;
}

// --- the apply's state until it's confirmed (RAM, only root's)

// no prepared apply (a new one starts, or the last one ended unrecorded)
function drop() {
	unlink(PENDING);
}

// A config as committed and as the session's apply will commit it, both
// from the same text (the config file's, read once) and the session's
// delta file's text: { before, staged, text } (each as uci get gives a
// config; text: the file's, to compare with the base rpcd applied onto),
// or { error } (why not). Read with a cursor of its own under the
// config's name; the uci command line's uncommitted changes to it
// (/tmp/.uci/NAME, not empty), which any cursor applies and rpcd's apply
// doesn't, before or right after the cursors read, make it { error }; so
// does a runtime overlay of it (/var/run/uci/NAME): rpcd snapshots the
// file in /etc/config to roll back to, so what it applied onto couldn't
// be compared with what's read. read: a test's, run once the cursors
// have read.
// (a regex with a long bounded repeat is a const: a literal in a function is
// compiled on every call, and musl compiles {1,64} slowly, some 1 ms on a PC)
const CONFIG_NAME = /^[A-Za-z0-9_-]{1,64}$/;
function views(config, text, delta, read) {
	if (type(config) != 'string' || !match(config, CONFIG_NAME) || type(text) != 'string' || type(delta) != 'string')
		return { error: 'not a config and its texts' };
	// (an empty one, which uci commit leaves, changes nothing)
	const cli_changes = () => {
		const cli = lstat('/tmp/.uci/' + config);
		return cli && (cli.type != 'file' || cli.size > 0);
	};
	const cli_error = { error: sprintf('/tmp/.uci/%s has changes (the uci command line\'s, uncommitted)', config) };
	if (cli_changes())
		return cli_error;
	if (lstat('/var/run/uci/' + config))
		return { error: sprintf('/var/run/uci/%s is there (a runtime overlay: rpcd rolls back to /etc/config\'s file, which isn\'t what\'s read)', config) };
	for (let d in [ PENDING_DIR, VIEW_CONF, VIEW_SAVE, VIEW_NONE ])
		if (!private_dir(d == PENDING_DIR ? '/var/run/rpcd' : PENDING_DIR, d, 'sewr: history'))
			return { error: sprintf('%s isn\'t only root\'s', d) };
	if (length(lsdir(VIEW_NONE) ?? [ 'unreadable' ]))
		return { error: sprintf('%s isn\'t empty', VIEW_NONE) };
	const conf = VIEW_CONF + '/' + config, save = VIEW_SAVE + '/' + config;
	let out;
	if (writefile(conf, text) == null || writefile(save, delta) == null)
		out = { error: 'copies couldn\'t be written' };
	else {
		try {
			let c = cursor(VIEW_CONF, VIEW_NONE, VIEW_NONE);
			const before = c.get_all(config);
			c.unload(config);
			c = cursor(VIEW_CONF, VIEW_SAVE, VIEW_NONE);
			const staged = c.get_all(config);
			c.unload(config);
			if (type(read) == 'function')
				read();
			out = is_config(before) && is_config(staged) ? { before, staged, text } : { error: 'unparsable' };
		}
		catch (e) {
			out = { error: 'unparsable: ' + e };
		}
	}
	unlink(conf);
	unlink(save);
	// made meanwhile: the cursors may have applied them
	return out.error == null && cli_changes() ? cli_error : out;
}

// Keeps what's needed to record the apply with this token once it's
// confirmed: who (login: the session's username; client: what the client
// said it is), each config's views ({ NAME: { before, staged, text } },
// views()) and the session's delta files they were read with ({ NAME:
// contents }), to compare with what rpcd applied and onto what. configs a list of
// names instead: past CONFIGS_MAX, a record of who, when and those configs
// only (too_big), as one whose state would take more than PENDING_MAX.
// False (logged) if it can't be kept: the apply is then not recorded.
function prepare(token, login, client, configs, deltas) {
	drop();
	const stub = names => sprintf('%J', { token, login, client, too_big: true, names: sort(names), deltas });
	let text;
	if (type(configs) == 'array')
		text = stub(configs);
	else {
		const out = {}, texts = {};
		for (let name, c in configs) {
			if (!is_config(c?.before) || !is_config(c?.staged) || type(c?.text) != 'string') {
				log(LOG_WARNING, '%s couldn\'t be read: the apply won\'t be recorded', name);
				return false;
			}
			out[name] = { staged: c.staged, changes: diff(name, c.before, c.staged) };
			texts[name] = c.text;
		}
		text = sprintf('%J', { token, login, client, configs: out, texts, deltas });
		if (length(text) > PENDING_MAX)
			text = stub(keys(configs));
	}
	if (!private_dir('/var/run/rpcd', PENDING_DIR, 'sewr: history') || !write_text(PENDING, text, 0600)) {
		log(LOG_ERR, 'can\'t write %s: the apply won\'t be recorded', PENDING);
		return false;
	}
	return true;
}

// --- the records on flash

// DIR (and its parent) made if missing; false (logged) unless both are
// directories only root may use
function dirs() {
	for (let d in [ PARENT, DIR ]) {
		let s = lstat(d);
		if (!s) {
			mkdir(d, 0700);
			s = lstat(d);
		}
		if (!root_only(s)) {
			log(LOG_ERR, '%s isn\'t a directory only root may use: nothing recorded', d);
			return false;
		}
	}
	return true;
}

// the record files, oldest first
function files() {
	return sort(filter(lsdir(DIR) ?? [], f => match(f, FILE)));
}

// the oldest records go while there are more than KEEP or they hold more
// than KEEP_BYTES; the newest stays
function prune() {
	const names = files();
	const sizes = map(names, f => stat(DIR + '/' + f)?.size ?? 0);
	let total = 0;
	for (let n in sizes)
		total += n;
	while (length(names) > 1 && (length(names) > KEEP || total > KEEP_BYTES)) {
		const f = shift(names);
		total -= shift(sizes);
		if (!unlink(DIR + '/' + f))
			log(LOG_WARNING, 'can\'t remove the old record %s', f);
	}
}

// the same files with the same texts ({ NAME: text }), whatever the order
function same_files(a, b) {
	if (type(a) != 'object' || type(b) != 'object' || length(a) != length(b))
		return false;
	for (let k, v in a)
		if (b[k] !== v)
			return false;
	return true;
}

// The record of the prepared apply, now that its token's apply is
// confirmed: committed(NAME) reads a config as committed now (sewr's
// committed()); applied and base: rpcd's copies of the delta files it
// applied and of the config files it applied them onto (what it rolls
// back to), read before the confirm, compared with the delta files and
// the texts it was prepared from: other delta files (the session staged
// more meanwhile) or another base (something else committed the config
// in between) would make a wrong record. One write (and the oldest
// pruned); the prepared state goes first, so an apply is never recorded
// twice. Its id, or null (nothing prepared for this token, rpcd applied
// other files or onto others, a config not as staged once confirmed, or
// it couldn't be written: logged). checked (optional): once every check
// has passed, checked.verified is { NAME: { before, delta } } for each
// config, the text rpcd applied the delta onto and the delta (sewr.drift's
// confirmed()), whether or not the record is then written; never for an
// apply prepared without its texts (too_big).
function commit(token, committed, now, applied, base, checked) {
	const text = readfile(PENDING, PENDING_MAX + 1);
	if (text == null)
		return null;
	unlink(PENDING);
	let p;
	try {
		p = json(text);
	}
	catch (e) {
		p = null;
	}
	if (type(p) != 'object' || (type(p.configs) != 'object' && type(p.names) != 'array')) {
		log(LOG_ERR, 'the apply\'s state can\'t be read: the apply isn\'t recorded');
		return null;
	}
	if (p.token !== token)
		return null;
	if (!same_files(applied, p.deltas)) {
		log(LOG_WARNING, 'what rpcd applied isn\'t what was read when applying (changes staged meanwhile?): the apply isn\'t recorded');
		return null;
	}
	if (p.texts != null && !same_files(base, p.texts)) {
		log(LOG_WARNING, 'what rpcd applied onto isn\'t what was read when applying (committed by something else meanwhile?): the apply isn\'t recorded');
		return null;
	}
	const changes = [];
	for (let name in sort(keys(p.configs ?? {}))) {
		const c = p.configs[name];
		const after = names_after(c.staged, committed(name));
		if (after == null) {
			log(LOG_WARNING, '%s isn\'t as the apply staged it (committed by something else while it waited?): the apply isn\'t recorded', name);
			return null;
		}
		for (let ch in c.changes) {
			const x = { ...ch };
			delete x.index;
			if (ch.op != 'order' && ch.op != 'removed') {
				x.section = after?.[ch.section] ?? null;
				// an anonymous section is found again by its options too
				if (ch.anonymous && ch.op != 'added' && x.section != null)
					x.after = options(c.staged[ch.section]);
			}
			push(changes, x);
		}
	}
	if (type(checked) == 'object' && type(p.texts) == 'object' && type(p.configs) == 'object' && type(p.deltas) == 'object') {
		const verified = {};
		for (let name in keys(p.configs))
			verified[name] = { before: p.texts[name], delta: p.deltas[name] };
		checked.verified = verified;
	}
	const rec = { format: FORMAT, time: now, login: p.login, client: p.client, changes };
	let out = sprintf('%J', rec);
	if (p.too_big || length(out) > RECORD_MAX)
		out = sprintf('%J', { format: FORMAT, time: now, login: p.login, client: p.client, changes: [], too_big: true, configs: p.names ?? sort(keys(p.configs)) });
	if (!dirs())
		return null;
	const last = match(files()[-1] ?? '', FILE);
	const id = sprintf('%08d-%s', last ? +last[1] + 1 : 1, token);
	// what an interrupted write left
	for (let f in lsdir(DIR) ?? [])
		if (match(f, /^\..*\.sewr$/))
			unlink(DIR + '/' + f);
	if (!write_text(DIR + '/' + id + '.json', out, 0600)) {
		log(LOG_ERR, 'can\'t write the record %s (flash full or read-only?)', id);
		return null;
	}
	prune();
	return id;
}

// The records, newest first, KEEP at most (more files are there only if
// removing old ones failed): { id, time, login, client, changes, too_big?,
// configs? }, or { id, error: 'unreadable' } for a file that couldn't be
// read or parsed (a write cut short by a power loss); with the limits
function list() {
	const records = [];
	for (let f in slice(reverse(files()), 0, KEEP)) {
		const id = substr(f, 0, length(f) - 5);
		const text = readfile(DIR + '/' + f, RECORD_MAX + 1);
		if (text == null && !lstat(DIR + '/' + f))
			continue; // pruned meanwhile
		let r = null;
		try {
			r = json(text ?? '');
		}
		catch (e) {
			r = null;
		}
		if (type(r) != 'object' || r.format !== FORMAT || type(r.time) != 'int' || type(r.changes) != 'array') {
			push(records, { id, error: 'unreadable' });
			continue;
		}
		const out = { id, time: r.time, login: r.login ?? null, client: r.client ?? null, changes: r.changes };
		if (r.too_big) {
			out.too_big = true;
			out.configs = r.configs ?? [];
		}
		push(records, out);
	}
	return { records, keep: { records: KEEP, bytes: KEEP_BYTES } };
}

export { diff, names_after, views, drop, prepare, commit, list };
