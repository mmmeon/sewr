// What a configuration backup (a gzip tar, as `sysupgrade -b` makes it)
// holds, and whether extracting it over / is something sewr lets happen.
// sewr-backup's restore (`sysupgrade -r`: `tar -C / -xzf`) and
// sewr-firmware's flash with a settings backup (`sysupgrade -f`: the
// archive is copied to /tmp/sysupgrade.tgz, procd's upgrade hands it to
// the new image, and the new image's preinit, /lib/preinit/80_mount_root,
// runs `tar xzf` of it in / on the first boot) run the same checks:
//   import * as archive from 'sewr.archive';
//   const arc = archive.checker({ run, tag, lister?, path?, keep?, keep_d?, packages?, accounts? });
// (/usr/share/ucode/sewr/archive.uc). run(reply, cmd, params, cb, conn) is
// the plugin's way to run a command (common.exec through its connection,
// conn when given); the paths default to the router's own (busybox, rpcd's
// PATH, /etc/sysupgrade.conf, /lib/upgrade/keep.d, /lib/apk/packages), and
// a plugin passes its own constants, which its tests point at stand-ins.
//
// inspect lists the archive (nothing is extracted) and refuses what
// extracting it shouldn't do: anything but a gzip tar; absolute paths and
// `..`; paths under /proc, /sys, /dev, /tmp or /var, or that the router's
// own symlinks lead there (volatile, below); directory entries outside
// etc/; entries other than files, directories and symlinks; setuid/setgid
// files; hard links; entries under a symlink of the archive, or with a
// symlink's own name (tar would write through it); files and links where
// the router has a directory (tar stops there, half way: is_directory,
// also where the archive made one earlier); paths through a symlink of
// the router that leads nowhere (dead_link); and anything sysupgrade -o -b
// leaves out of a backup: overlay/ and the package databases (lib/apk/db,
// lib/apk/packages, usr/lib/opkg: left_out). For a flash, the running
// router's files stand in for the new image's (the image's own aren't
// readable before it runs; docs/known-issues.md). With accounts (the flash:
// its preinit appends to /etc/passwd, /etc/group and /etc/shadow, through a
// symlink there), an entry of those names that isn't a regular file is
// refused (not_regular).
//
// A file or symlink outside etc/ is extracted as tar does, but said
// first: in kept when the router's own keep list or a package's settings
// file covers it (what `sysupgrade -b` saves there), else in outside, with
// whether the router has that path now and which installed package's
// file it is (/lib/apk/packages/*.list); the plugins write those only when
// the caller sends outside: the paths the check gave, exactly (recheck).
//
// Covered means: the router's own keep list, as it is now: the lines of
// /etc/sysupgrade.conf and of the files in /lib/upgrade/keep.d (packages'
// keep lists, which `sysupgrade -b` reads as well), never a list inside
// the archive (a backup can't let itself in); or an installed package's
// settings file (the first word of each line of
// /lib/apk/packages/*.conffiles_static, which sysupgrade -b saves when
// changed). sysupgrade hands those lines, minus blank lines and lines
// starting with #, to `find` unquoted: split at white space, each word a
// shell glob, a directory found taking everything under it. Here a word
// covers a path when its glob matches the path's first names, one name
// per name (`*` and `?` within one name, [...] classes; none of them
// matches a leading dot), so a directory covers its subtree; matched as
// text, nothing on the router looked up (a symlink isn't followed); a
// glob that matches nothing on the router still covers what it matches
// in the archive (sysupgrade's find would keep nothing for it). Only
// files and symlinks are let in that way, not directory entries
// (sysupgrade -b stores none outside etc/), and a keep file longer than
// KEEP_MAX covers nothing.
// Conservatively, a word covers nothing where it isn't one keep_line_ok
// takes (relative, //, . or .., a glob or /proc, /sys, /dev, /tmp or /var
// on top), or has a \ or a [ in a [...] class; and ? and [...] don't
// match bytes past ASCII. recheck reads the keep list again: one no
// longer covered refuses it (not_kept: the caller confirmed outside only
// what the check said), and the router's symlinks again: one that now
// leads a path into a volatile directory or nowhere, or a file of the
// archive that is now a directory, refuses it (unchecked).
//
// volatile: a path whose first name is proc, sys, dev, tmp or var
// (kernel and RAM files: writing /proc/sysrq-trigger reboots), or whose
// deepest directory the router has (the path itself for a directory
// entry) resolves under one of them through the router's own symlinks
// (/var is /tmp; tar follows a link among the leading directories, while
// a link at the name itself is removed and replaced), or leads nowhere
// (dead_link: the archive may make its target, a symlink too).
//
// The listing is `busybox tar`'s: both -tvzf (types, modes, link targets)
// and -tzf (names only), paired line by line. Each -tv line has to end in
// " " and that line's name, or (a symlink, or a hard link busybox shows
// as a file) " " name " -> " and a target, with a head (mode, owner, size,
// date) before it; exactly one of the two readings must fit, and the two
// listings must be as long. Anything else (a name with a line break, an
// owner name that moves where the name seems to start, a link target that
// ends like a file's line) makes the archive one this can't read. busybox
// tar lists and extracts a name without its leading / or ../ (and
// anything up to a /../ in it) and says so on stderr, which counts as an
// absolute path or `..`. Where the tar sysupgrade -r would run (the first
// in rpcd's own PATH, which it inherits) isn't busybox (OpenWrt's `tar`
// package puts GNU tar there, which writes other warnings and extracts by
// its own rules), inspect with restoring refuses it (not_busybox_tar).
//
// Commands run through rpcd's own `file exec` (common.exec), without a
// session.

'use strict';

import { access, lsdir, lstat, readfile, realpath, stat } from 'fs';
import { syslog, LOG_ERR } from 'log';
import { connect } from 'ubus';
import * as common from 'sewr.common';
import { STATUS_NOT_FOUND, STATUS_TIMEOUT, STATUS_NOT_SUPPORTED, STATUS_UNKNOWN_ERROR } from 'sewr.common';

const BUSYBOX = '/bin/busybox';
const KEEP_D_MAX = 64;       // files of keep.d read
const PKG_FILES_MAX = 4096;  // files of APK_PACKAGES read
const PKG_FILE_MAX = 1048576; // bytes of one read
const ENTRIES_MAX = 4096;
const KEEP_MAX = 16384;
const KEEP_LINE_MAX = 1024;

// A listing has LIST_WAIT s, tried twice: busybox tar lists a 2 MiB
// backup in well under a second on a router (it streams; the time is
// gunzip's), so an archive that takes longer is refused as too slow to
// read. The second try is for rpcd's file exec, which now and then
// (about 1 in 100 here) doesn't answer for a command that ended at once
// (tar refusing what isn't a tar archive) until its own 30 s are up.
const LIST_WAIT = 8;
const quick = connect(null, LIST_WAIT);

const short = common.short;
const KEEP_NOT = [ '/proc', '/sys', '/dev', '/tmp', '/var' ];

// The checks, with the plugin's run and paths (see the top)
function checker(o) {
	const TAG = o.tag, run = o.run;
	// what lists archives: busybox's tar, always (`busybox tar …`)
	const LISTER = o.lister ?? BUSYBOX;
	// where sysupgrade's `tar` comes from: rpcd's own PATH, which the
	// commands it runs inherit
	const PATH = o.path ?? (getenv('PATH') || '/usr/sbin:/usr/bin:/sbin:/bin');
	const KEEP = o.keep ?? '/etc/sysupgrade.conf';
	const KEEP_D = o.keep_d ?? '/lib/upgrade/keep.d';
	// installed packages: apk's per-package files (lists, settings files)
	const APK_PACKAGES = o.packages ?? '/lib/apk/packages';
	// the files the new image's preinit appends to: they have to be regular
	// files in the archive, if it has them (o.accounts only)
	const ACCOUNT_FILES = o.accounts ? [ 'etc/passwd', 'etc/group', 'etc/shadow' ] : [];
	// --- what an archive holds

	// the start of a -tv line before " " and the name: mode string, owner
	// (anything, spaces included: the name's end is known from -t), size,
	// date and time
	const TV_HEAD = /^([-dlhcbps])([-rwxsStT]{9}) .* ([0-9]+) [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}(:[0-9]{2})?$/;

	// a name as tar walks it: // and /./ lead where the plain name does
	const walked = n => join('/', filter(split(n, '/'), p => p != '' && p != '.'));

	// --- the keep list (see the top)


	// a line written as is: a comment, blank, or one absolute path (a glob)
	// without spaces, control characters or .., not / or /* and not under
	// KEEP_NOT
	function keep_line_ok(l) {
		if (length(l) > KEEP_LINE_MAX || !common.control_free(l))
			return false;
		if (l == '' || substr(l, 0, 1) == '#')
			return true;
		if (substr(l, 0, 1) != '/' || match(l, /[ \t]/))
			return false;
		// "/" and names: no empty, . or .. ones (a "/" at the end is a
		// directory's), so the first one is the top directory
		const parts = split(replace(substr(l, 1), /\/$/, ''), '/');
		for (let c in parts)
			if (c == '' || c == '.' || c == '..')
				return false;
		// the top directory: named (not a glob like /* or /p*), and not one of
		// KEEP_NOT
		const first = '/' + parts[0];
		if (match(first, /[*?\[]/) || index(KEEP_NOT, first) >= 0)
			return false;
		return true;
	}


	// one name matches a glob of one name (no /), from p[i] and s[j]
	function glob_from(p, i, s, j) {
		while (i < length(p)) {
			const c = substr(p, i, 1);
			if (c == '*') {
				while (substr(p, i, 1) == '*')
					i++;
				if (i == length(p))
					return true;
				for (let k = j; k <= length(s); k++)
					if (glob_from(p, i, s, k))
						return true;
				return false;
			}
			if (j >= length(s))
				return false;
			const ch = substr(s, j, 1);
			if (c == '?') {
				if (ord(ch) > 127)
					return false;
				i++; j++;
				continue;
			}
			if (c == '[') {
				// a class: [abc], [a-z], [!a] or [^a], ] first is itself;
				// unclosed, the [ is itself
				let k = i + 1, neg = false, hit = false, first = true;
				if (substr(p, k, 1) == '!' || substr(p, k, 1) == '^') {
					neg = true;
					k++;
				}
				for (; k < length(p); k++) {
					const a = substr(p, k, 1);
					if (a == ']' && !first)
						break;
					first = false;
					if (substr(p, k + 1, 1) == '-' && k + 2 < length(p) && substr(p, k + 2, 1) != ']') {
						if (ord(ch) >= ord(a) && ord(ch) <= ord(p, k + 2))
							hit = true;
						k += 2;
					}
					else if (a == ch)
						hit = true;
				}
				if (k < length(p)) {
					if (ord(ch) > 127 || hit == neg)
						return false;
					i = k + 1; j++;
					continue;
				}
			}
			if (c != ch)
				return false;
			i++; j++;
		}
		return j == length(s);
	}

	function glob_name(p, s) {
		// a leading dot is only matched by a dot
		if (substr(s, 0, 1) == '.' && substr(p, 0, 1) != '.')
			return false;
		return glob_from(p, 0, s, 0);
	}

	// a word of the keep list as the names it matches, or null (it covers
	// nothing here)
	function keep_word(w) {
		if (!keep_line_ok(w) || substr(w, 0, 1) != '/' || index(w, '\\') >= 0)
			return null;
		const names = split(replace(substr(w, 1), /\/$/, ''), '/');
		for (let n in names) {
			// a [ inside a class ([[:alpha:]], [[]): not matched here
			const c = match(n, /\[[!^]?\]?[^\]]*\[/);
			if (c)
				return null;
		}
		return names;
	}

	// the live keep list: [[names]], the words of /etc/sysupgrade.conf and
	// /lib/upgrade/keep.d/* (their names in order, no dot files, as the
	// shell's * finds them)
	function keep_patterns() {
		const files = [ KEEP ];
		const d = sort(filter(lsdir(KEEP_D) ?? [], n => substr(n, 0, 1) != '.'));
		for (let i = 0; i < length(d) && i < KEEP_D_MAX; i++)
			push(files, KEEP_D + '/' + d[i]);
		const out = [];
		for (let f in files) {
			if (stat(f)?.type != 'file')
				continue;
			// one over KEEP_MAX covers nothing: cut, its last line would be
			// another path (/usr/lib/x.so read as /usr)
			const text = readfile(f, KEEP_MAX + 1);
			if (text == null || length(text) > KEEP_MAX)
				continue;
			for (let l in split(text, '\n')) {
				if (substr(l, 0, 1) == '#' || match(l, /^[ \t\r\v\f]*$/))
					continue;
				for (let w in split(trim(l), /[ \t\r\v\f]+/)) {
					const p = keep_word(w);
					if (p)
						push(out, p);
				}
			}
		}
		return out;
	}

	// installed packages' files in APK_PACKAGES ending in ext, sorted
	function package_files(ext) {
		const d = sort(filter(lsdir(APK_PACKAGES) ?? [], n => substr(n, 0, 1) != '.' && substr(n, -length(ext)) == ext));
		return slice(d, 0, PKG_FILES_MAX);
	}

	// the lines of an installed package's file (a regular file, at most
	// PKG_FILE_MAX bytes), or []
	function package_lines(name) {
		const f = APK_PACKAGES + '/' + name;
		if (lstat(f)?.type != 'file')
			return [];
		const text = readfile(f, PKG_FILE_MAX + 1);
		return text == null || length(text) > PKG_FILE_MAX ? [] : split(text, '\n');
	}

	// what covers a path outside etc/ now: { patterns: the keep list's words
	// (keep_patterns), conffiles: { walked path: true } of installed packages'
	// settings files }
	function coverage() {
		const conffiles = {};
		for (let f in package_files('.conffiles_static'))
			for (let l in package_lines(f)) {
				const p = split(trim(l), /[ \t]+/)[0];
				if (substr(p, 0, 1) == '/' && common.control_free(p))
					conffiles[walked(substr(p, 1))] = true;
			}
		return { patterns: keep_patterns(), conffiles };
	}

	// the keep list (a word matches its first names) or a settings file
	// covers the archive's path p (relative: usr/bin/x)
	function kept(p, cov) {
		if (cov.conffiles[walked(p)])
			return true;
		const names = split(walked(p), '/');
		for (let pat in cov.patterns) {
			if (length(pat) > length(names))
				continue;
			let ok = true;
			for (let i, g in pat)
				if (!glob_name(g, names[i])) {
					ok = false;
					break;
				}
			if (ok)
				return true;
		}
		return false;
	}

	// what a backup never holds (sysupgrade -o -b: the overlay's own files and
	// the package databases), as walked names
	const LEFT_OUT = [ 'overlay', 'lib/apk/db', 'lib/apk/packages', 'usr/lib/opkg' ];

	// why a path in the archive is refused, or null
	function path_refusal(p) {
		if (p == '' || !common.control_free(p))
			return 'unreadable_name';
		if (substr(p, 0, 1) == '/')
			return 'absolute';
		for (let c in split(p, '/'))
			if (c == '..')
				return 'dotdot';
		if (index(KEEP_NOT, '/' + split(walked(p), '/')[0]) >= 0)
			return 'volatile';
		// sysupgrade -o -b leaves these out of a backup
		const w = walked(p);
		for (let k in LEFT_OUT)
			if (w == k || substr(w, 0, length(k) + 1) == k + '/')
				return 'left_out';
		if (p != 'etc' && substr(p, 0, 4) != 'etc/')
			return 'outside_etc';
		return null;
	}

	// The archive's path p (walked, relative) leads under KEEP_NOT through
	// the router's own symlinks: the deepest of its directories the router
	// has (p itself too for a directory: tar chmods what's there), resolved.
	// seen: { directory: answer } for one listing. The answer: false, 'volatile',
	// 'dead_link' (the deepest directory the router has is a symlink that
	// leads nowhere: tar follows it, and the archive may make its target first,
	// anywhere) or 'not_directory' (the deepest path the router has isn't a
	// directory: tar can't go under it, and stops there).
	function through_links(p, dir, seen) {
		const names = split(p, '/');
		let n = dir ? length(names) : length(names) - 1;
		for (; n > 0; n--) {
			const d = '/' + join('/', slice(names, 0, n));
			if (exists(seen, d))
				return seen[d];
			if (lstat(d) == null)
				continue;
			const r = realpath(d);
			let bad = r == null ? 'dead_link' : stat(d)?.type != 'directory' ? 'not_directory' : false;
			for (let k in KEEP_NOT)
				if (r != null && (r == k || substr(r, 0, length(k) + 1) == k + '/'))
					bad = 'volatile';
			seen[d] = bad;
			return bad;
		}
		return false;
	}

	const lines_of = s => {
		const l = split(s ?? '', '\n');
		if (length(l) && l[-1] == '')
			pop(l);
		return l;
	};

	// The archive's entries from tar -tv's and tar -t's output: { files:
	// [{ path, type, size, target? }], rejected: [{ path, why (a code) }],
	// kept: [path] (outside etc/, covered: cov, coverage()'s), outside: [path]
	// (outside etc/, not covered) }, or null if the two don't pair up line by
	// line (see the top).
	function parse_listing(tv, t, cov) {
		const files = [], rejected = [], links = [], covered = [], outside = [], seen = {};
		// the walked names of the entries let in, and of all their parents
		const names_in = {}, parents_in = {}, dirs_in = {}, nondirs_in = {};
		const vlines = lines_of(tv), names = lines_of(t);
		if (length(vlines) != length(names) || length(names) > ENTRIES_MAX)
			return null;
		for (let i, line in vlines) {
			let name = names[i];
			if (name == '')
				return null;
			// the line is a head (TV_HEAD), " " and the name, and for a link
			// (busybox shows a hard link as a file with " -> " too) " -> " and
			// its target; the head is what's left, wherever an owner name
			// with spaces makes the name seem to start
			// Both readings are tried: a link's target can end in " " and its
			// name with a head before it, and a file's owner can hold " name ->
			// ". Exactly one may fit, else the line is one this can't read.
			let plain = null, link = null, target = null;
			if (substr(line, -(length(name) + 1)) == ' ' + name)
				plain = match(substr(line, 0, length(line) - length(name) - 1), TV_HEAD);
			for (let at = index(line, ' ' + name + ' -> '); at >= 0; ) {
				const h = match(substr(line, 0, at), TV_HEAD);
				if (h) {
					if (link)
						return null;
					link = h;
					target = substr(line, at + length(name) + 5);
				}
				const next = index(substr(line, at + 1), ' ' + name + ' -> ');
				at = next < 0 ? -1 : at + 1 + next;
			}
			if (!plain == !link)
				return null;
			const m = plain ?? link;
			const kind = m[1], perms = m[2], size = +m[3];
			if (target != null && kind != 'l' && kind != '-' && kind != 'h')
				return null;
			if (kind == 'l' && target == null)
				return null;
			const hard = target != null && kind != 'l';
			if (substr(name, 0, 2) == './')
				name = substr(name, 2);
			if (kind == 'd')
				name = rtrim(name, '/');
			let why = path_refusal(name), out = null;
			// only files and symlinks outside etc/, as sysupgrade -b keeps
			// there: a directory entry would set a live directory's mode
			if (why == 'outside_etc' && kind != 'd') {
				why = null;
				out = kept(name, cov) ? covered : outside;
			}
			if (!why)
				why = through_links(walked(name), kind == 'd', seen) || null;
			// tar can't replace a directory with a file or a link ("can't
			// remove old file") and stops there
			if (!why && kind != 'd' && lstat('/' + walked(name))?.type == 'directory')
				why = 'is_directory';
			if (!why && hard)
				why = 'hard_link';
			if (!why && kind != '-' && kind != 'd' && kind != 'l')
				why = 'special';
			// the flash's preinit appends to these through whatever is there
			if (!why && index(ACCOUNT_FILES, walked(name)) >= 0 && kind != '-')
				why = 'not_regular';
			// ... also when a symlink of the router leads the parent there
			// (/etc/x -> /etc, etc/x/passwd)
			if (!why && length(ACCOUNT_FILES) && kind != '-') {
				const w = walked(name), i = rindex(w, '/'), dir = realpath('/' + (i > 0 ? substr(w, 0, i) : ''));
				if (dir != null && index(ACCOUNT_FILES, substr(dir + '/' + substr(w, i + 1), 1)) >= 0)
					why = 'not_regular';
			}
			if (!why && (index(perms, 's') >= 0 || index(perms, 'S') >= 0))
				why = 'setuid';
			if (!why)
				for (let l in links)
					if (walked(name) == l || substr(walked(name), 0, length(l) + 1) == l + '/') {
						why = 'under_symlink';
						break;
					}
			// the same for what the archive made a directory earlier (a name
			// of an entry or the parent of one): tar stops at "can't remove old
			// file" there too, half way (is_directory)
			if (!why && kind != 'd' && (dirs_in[walked(name)] || parents_in[walked(name)] || (kind == 'l' && names_in[walked(name)])))
				why = 'is_directory';
			// a file the archive made earlier is a name tar can't go under
			// ... nor a directory at one
			if (!why && kind == 'd' && nondirs_in[walked(name)])
				why = 'not_directory';
			if (!why) {
				const above = split(walked(name), '/');
				for (let n = length(above) - 1; n > 0; n--)
					if (nondirs_in[join('/', slice(above, 0, n))]) {
						why = 'not_directory';
						break;
					}
			}
			if (!why && kind == 'l' && (!common.control_free(target) || index(target, ' -> ') >= 0))
				why = 'unreadable_target';
			if (why) {
				push(rejected, { path: name, why });
				continue;
			}
			if (kind == 'l')
				push(links, walked(name));
			names_in[walked(name)] = true;
			if (kind == 'd')
				dirs_in[walked(name)] = true;
			else
				nondirs_in[walked(name)] = true;
			const up = split(walked(name), '/');
			for (let n = length(up) - 1; n > 0; n--)
				parents_in[join('/', slice(up, 0, n))] = true;
			if (out)
				push(out, name);
			push(files, { path: name, type: kind == '-' ? 'file' : kind == 'd' ? 'directory' : 'symlink', size, ...(kind == 'l' ? { target } : {}) });
		}
		return { files, rejected, kept: covered, outside };
	}

	// paths outside etc/ nothing covers, as check_upload says them: { path,
	// exists (the router has it now), package? (the installed package whose
	// file it is) }
	function outside_files(paths) {
		if (!length(paths))
			return [];
		// each path as the archive names it and as the router leads it (the
		// parent resolved: /usr/lib64 is /usr/lib), as a package may list it
		const want = {}, owner = {}, real = {};
		for (let p in paths) {
			const abs = '/' + walked(p), i = rindex(abs, '/'), parent = realpath(i > 0 ? substr(abs, 0, i) : '/');
			real[p] = parent != null ? (parent == '/' ? '' : parent) + substr(abs, i) : abs;
			want[abs] = want[real[p]] = true;
		}
		for (let f in package_files('.list'))
			for (let l in package_lines(f))
				if (want[l] && !owner[l])
					owner[l] = substr(f, 0, -5);
		return map(paths, p => {
			const abs = '/' + walked(p), pkg = owner[abs] ?? owner[real[p]];
			return { path: p, exists: lstat(abs) != null, ...(pkg ? { package: pkg } : {}) };
		});
	}

	// whether the tar sysupgrade would run (the first in rpcd's PATH) is
	// busybox's, the one that lists
	function tar_is_busybox() {
		for (let d in split(PATH, ':'))
			if (substr(d, 0, 1) == '/' && access(d + '/tar', 'x'))
				return realpath(d + '/tar') == realpath(BUSYBOX);
		return false;
	}

	// busybox tar with args, LIST_WAIT s, tried twice: cb(status, r)
	function list(args, cb, reply) {
		let tries = 2, done;
		const go = () => run(reply, LISTER, [ 'tar', ...args ], done, quick);
		done = (status, r) => {
			if (status == STATUS_TIMEOUT && --tries > 0)
				return go();
			cb(status, r);
		};
		go();
	}

	// what's in the gzip tar at path: cb({ size, files, rejected, kept, outside, valid }) or
	// cb({ size, invalid: code, detail? }); cb(null, status) if tar couldn't
	// be run.
	// restoring: it's to be restored (only with busybox tar); a throw in a
	// callback answers reply
	function inspect(path, restoring, cb, reply) {
		const s = stat(path);
		if (!s || s.type != 'file')
			return cb(null, STATUS_NOT_FOUND);
		if (readfile(path, 2) != '\x1f\x8b')
			return cb({ size: s.size, invalid: 'not_gzip' });
		if (restoring && !tar_is_busybox())
			return cb({ size: s.size, invalid: 'not_busybox_tar' });
		const failed = (status, r) => {
			if (status == STATUS_TIMEOUT)
				return { size: s.size, invalid: 'too_slow' };
			// NOT_SUPPORTED: more output than rpcd's file exec hands back
			if (status == STATUS_NOT_SUPPORTED)
				return { size: s.size, invalid: 'too_long' };
			if (status) {
				syslog(LOG_ERR, sprintf('%s: tar: file exec failed (%d)', TAG, status));
				return STATUS_UNKNOWN_ERROR;
			}
			if (r?.code != 0)
				return { size: s.size, invalid: 'not_tar', detail: short(r?.stderr) || 'tar failed' };
			return null;
		};
		list([ '-tvzf', path ], (status, tv) => {
			const bad = failed(status, tv);
			if (bad != null)
				return type(bad) == 'int' ? cb(null, bad) : cb(bad);
			list([ '-tzf', path ], (status, t) => {
				const bad = failed(status, t);
				if (bad != null)
					return type(bad) == 'int' ? cb(null, bad) : cb(bad);
				const l = parse_listing(tv?.stdout, t?.stdout, coverage());
				if (!l)
					return cb({ size: s.size, invalid: 'unreadable_entry' });
				if (!length(l.files) && !length(l.rejected))
					return cb({ size: s.size, invalid: 'empty' });
				// busybox tar lists (and extracts) names without a leading / or
				// ../ (and anything up to a /../ in them), and says so once
				const strip = match(tv?.stderr ?? '', /removing leading '([^']*)'/);
				if (strip)
					unshift(l.rejected, { path: strip[1] + '…', why: index(strip[1], '..') >= 0 ? 'dotdot' : 'absolute' });
				cb({ size: s.size, files: l.files, rejected: l.rejected, kept: l.kept, outside: outside_files(l.outside), valid: !length(l.rejected) && length(l.files) > 0 });
			}, reply);
		}, reply);
	}

	// What a check found that recheck needs, kept with the upload u: checked
	// (valid), kept and outside (paths), walk (what it let in: walked path,
	// directory?)
	function remember(u, info) {
		u.checked = info?.valid == true;
		u.kept = info?.kept ?? [];
		u.outside = map(info?.outside ?? [], o => o.path);
		u.walk = map(info?.files ?? [], f => [ walked(f.path), f.type == 'directory' ]);
	}

	// the check dropped (a new one starts, or the upload changed)
	function forget(u) {
		u.checked = null;
		u.walk = null;
	}

	// Right before extracting upload u (remember's), with the paths outside
	// etc/ the caller confirmed: null (go ahead), or the refusal; the check
	// is dropped where it no longer holds. The keep list as it is now still
	// covers what the check said it covered (not_kept, with the paths), the
	// router's symlinks and directories still let in what the check let in
	// (unchecked), and confirmed is exactly the check's outside (outside,
	// with the paths).
	function recheck(u, confirmed) {
		if (!u.checked)
			return { refused: 'unchecked' };
		const cov = coverage();
		const gone = filter(u.kept ?? [], p => !kept(p, cov));
		if (length(gone)) {
			u.checked = null;
			return { refused: 'not_kept', paths: gone };
		}
		const seen = {};
		for (let w in u.walk ?? [])
			if (through_links(w[0], w[1], seen) || (!w[1] && lstat('/' + w[0])?.type == 'directory')) {
				u.checked = null;
				return { refused: 'unchecked' };
			}
		const now = {}, said = {};
		for (let p in u.outside ?? [])
			now[p] = true;
		for (let p in confirmed ?? [])
			said[p] = true;
		if (join('\n', sort(keys(now))) != join('\n', sort(keys(said))))
			return { refused: 'outside', paths: u.outside ?? [] };
		return null;
	}

	return { keep_line_ok, coverage, kept, through_links, inspect, remember, forget, recheck, walked };
}

// an outside argument: absent, or a list of strings
const paths_ok = v => v == null || (type(v) == 'array' && !length(filter(v, p => type(p) != 'string')));

export { KEEP_MAX, KEEP_NOT, ENTRIES_MAX, checker, paths_ok };
