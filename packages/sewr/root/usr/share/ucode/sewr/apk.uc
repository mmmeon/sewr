// What the sewr-packages plugin and its job runner (/usr/libexec/sewr/
// apk-job) share: where a job's files are, which package names and
// search terms they take, and the fixed argument vectors for apk.
//   import * as apk from 'sewr.apk';
//
// A name is apk's package name as OpenWrt's feeds have them: a letter or
// digit, then letters, digits, '.', '_', '+' and '-', at most NAME_MAX
// bytes, and not ending in .apk or .adb. So no constraint syntax (=, <, >,
// ~, @, !), no paths (/), no spaces, quotes or anything a shell would
// read, and never a leading '-'. It's passed after `--` as well, which
// apk-tools 3 takes as the end of its options (`apk add -- -v` asks for a
// package named -v). apk add opens an argument with a '.' in it as a
// package file when its working directory has a file of that name
// (`apk add -- x.1` with ./x.1 there reads that file), whatever it ends
// in: so jobs run in EMPTY, an empty directory only root may use, where
// no such file can be (the .apk/.adb rule is kept as a second line).
// Only the arguments below are ever passed: never the caller's own
// options, repositories or keys. The caller picks options from OPTIONS
// only, each a fixed argument for the actions that take it: --simulate,
// --force-overwrite, del's -r, and --allow-untrusted for an uploaded
// package only (the plugin's start_untrusted, a grant of its own).
//
// An uploaded package (install_file) is never named by the caller: it is
// UPLOAD_DIR/up-ID.apk, ID the upload's 32 hex digits, under the jobs'
// root-only directory. A package downloaded from a URL (the fetch job)
// lands there too, under a name of its own, and is then an upload like
// any other (the same check, the same install_file).
//
// A URL (url_error) is http or https only, a host name or address and an
// optional port, printable ASCII without spaces, quotes or a fragment, at
// most URL_MAX bytes, and no user name or password (uclient-fetch takes
// the URL as an argument, which every user on the router sees in the
// process list; the job's output and the log mask a query string, as
// common.mask_urls does). http only when the caller says so: nothing then
// says the file comes from that host, or is the one it serves (the
// signature check still says whether a key the router has signed it).
//
// LuCI's translations (i18n_pattern): a LuCI package luci-TYPE-BASE has
// them as luci-i18n-BASE-LANG; a language's base translation
// luci-i18n-base-LANG goes with luci-i18n-BASE-LANG of each installed
// LuCI package (luci-app-package-manager 25.12's handleInstall).
// ui/core/src/packages.ts picks the languages: change both.
//
// ui/core/src/packages.ts has the same rules for names and search terms,
// and the same KEEP list, to say what's wrong before sending: change both.

'use strict';

import { lstat, open, readfile } from 'fs';
import * as common from 'sewr.common';

export const APK = '/usr/bin/apk';
export const INSTALLED_DB = '/lib/apk/db/installed'; // apk's installed database (text)
export const RUN_DIR = '/var/run/rpcd';
export const DIR = RUN_DIR + '/sewr-packages';
export const JOB = DIR + '/job';         // the job: { id, action, name?, names?, upload?, opts?, started }
export const PID = DIR + '/pid';         // the runner's pid (start-stop-daemon -m)
export const OUTPUT = DIR + '/output';   // apk's stdout and stderr
export const STATUS = DIR + '/status';   // its end: { id, code, ended, stopped?, flashing?, handover_failed? }
export const EMPTY = DIR + '/empty';     // the jobs' working directory, empty
export const CUT = DIR + '/cut';         // how often the output was cut: { id, generation }
export const UPLOAD_DIR = DIR + '/up';   // uploaded packages: up-ID.apk
export const RUNNER = '/usr/libexec/sewr/apk-job';
// the jobs' other runner: sewr-app-owut's firmware upgrade (owut upgrade),
// a job in the same files, one at a time with apk's
export const OWUT_RUNNER = '/usr/libexec/sewr-owut/upgrade';
// owut's lines once it checked the image (its -v check, right before its
// call to sysupgrade, then its last, once that call returned): from the
// first on stopping the job wouldn't stop a flash sysupgrade may have
// begun, so stop refuses (the same pattern as the clients'
// owutHandedOver, ui/core/src/views/packages.ts). Whether sysupgrade took
// the image is the runner's to say (STATUS flashing).
export const OWUT_HANDED_OVER = /(^|\n)[ \t]*(Checks complete, image is valid\.|Installing [^ \n]+ and rebooting)/;
// owut's last line: its call to sysupgrade returned (owut doesn't check how)
export const OWUT_INSTALLING = /(^|\n)[ \t]*Installing [^ \n]+ and rebooting/;
// OpenWrt's versions as owut and its check have them (sewr-app-owut's
// check, plugin and runner): a release (25.12.0-rc1, 25.12.6), any
// version (a release, a branch's snapshot, SNAPSHOT), a release's branch
export const RELEASE = /^[0-9]{2}\.[0-9]{2}\.[0-9]{1,3}(-rc[0-9]{1,2})?$/;
export const VERSION = /^(SNAPSHOT|[0-9]{2}\.[0-9]{2}(\.[0-9]{1,3}(-rc[0-9]{1,2})?|-SNAPSHOT))$/;
export const BRANCH = /^[0-9]{2}\.[0-9]{2}$/;
export const START_GRACE = 10;           // s a job may take to write its pid
export const NAME_MAX = 128;
export const UPLOAD_MAX = 33554432;      // bytes of an uploaded or downloaded package
export const FETCH = '/bin/uclient-fetch';
export const FETCH_TIMEOUT = 30;         // s uclient-fetch waits to connect or for an answer (-T)
export const URL_MAX = 2048;
export const NAMES_MAX = 256;            // names in one upgrade
export const TERM_MIN = 2;
export const TERM_MAX = 64;

// Packages the page never removes: itself, and apk (removing it leaves no
// way to install anything back without a firmware upgrade).
export const KEEP = [ 'sewr', 'sewr-web', 'apk', 'apk-tools', 'apk-mbedtls', 'apk-openssl', 'apk-wolfssl' ];

// letters, digits and '.', '_', '+', '-' only, byte by byte
function charset_ok(s) {
	for (let i = 0; i < length(s); i++) {
		const c = ord(s, i);
		if (!((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c == 45 || c == 46 || c == 95 || c == 43))
			return false;
	}
	return true;
}

const alnum = c => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);

function name_ok(s) {
	if (type(s) != 'string' || length(s) < 1 || length(s) > NAME_MAX || !charset_ok(s) || !alnum(ord(s, 0)))
		return false;
	const end = lc(substr(s, -4));
	return end != '.apk' && end != '.adb';
}

// a search term: TERM_MIN to TERM_MAX of the name's characters, not
// starting with '-' (it becomes the glob *term*)
function term_ok(s) {
	return type(s) == 'string' && length(s) >= TERM_MIN && length(s) <= TERM_MAX && charset_ok(s) && substr(s, 0, 1) != '-';
}

// an upload's id: 32 hex digits (common.random_id's)
const id_ok = s => type(s) == 'string' && match(s, /^[0-9a-f]{32}$/) != null;

// where upload id is kept, or null for what isn't an id
const upload_path = id => id_ok(id) ? UPLOAD_DIR + '/up-' + id + '.apk' : null;

// apk's options for every job: never ask, no progress bar
const QUIET = [ '--no-interactive', '--no-progress' ];

// The options a caller may pick, and apk's argument for each.
//   simulate    --simulate: apk says what it would do and changes nothing
//   overwrite   --force-overwrite: files other packages own are taken over
//               (LuCI's "Allow overwriting conflicting package files")
//   dependents  -r: the installed packages that depend on it go too
//               (LuCI's remove always passes it)
//   untrusted   --allow-untrusted: a package with no signature, or one by
//               a key the router doesn't have (only through start_untrusted)
export const OPTIONS = { simulate: '--simulate', overwrite: '--force-overwrite', dependents: '-r', untrusted: '--allow-untrusted' };
const OPTION_ORDER = [ 'simulate', 'overwrite', 'dependents', 'untrusted' ];

// The actions: whether they take a name, which OPTIONS, and apk's
// arguments.
//   update       apk update (the package lists)
//   install      apk add -- NAME... (from the configured feeds; into
//                world): 1 to NAMES_MAX names, none twice (a package and
//                its translations, as LuCI installs them)
//   install_file apk add -- UPLOAD_DIR/up-ID.apk (an uploaded package,
//                by its upload's id; into world)
//   remove       apk del -- NAME (and what only it needed; the plugin
//                first refuses a package others depend on: apk del would
//                only take it out of world, may upgrade it, and exit 0;
//                with dependents, apk del -r, and they go too)
//   upgrade      apk upgrade --preupgrade=no -- NAME... (only those and
//                what they need; not apk itself first, and world stays as
//                it is): 1 to NAMES_MAX names, none twice
//   upgrade_all  apk upgrade (everything the lists have newer, apk itself
//                first, as a plain `apk upgrade` does)
export const ACTIONS = {
	update: { name: false, opts: [], args: () => [ 'update', ...QUIET ] },
	install: { name: true, many: true, opts: [ 'simulate', 'overwrite' ], args: (l, o) => [ 'add', ...QUIET, ...o, '--', ...l ] },
	install_file: { name: true, file: true, opts: [ 'simulate', 'overwrite', 'untrusted' ], args: (id, o) => [ 'add', ...QUIET, ...o, '--', upload_path(id) ] },
	remove: { name: true, opts: [ 'simulate', 'dependents' ], args: (n, o) => [ 'del', ...QUIET, ...o, '--', n ] },
	upgrade: { name: true, many: true, opts: [ 'simulate' ], args: (l, o) => [ 'upgrade', ...QUIET, ...o, '--preupgrade=no', '--', ...l ] },
	upgrade_all: { name: false, opts: [ 'simulate' ], args: (n, o) => [ 'upgrade', ...QUIET, ...o ] },
};

// names, all of them ones it takes and none twice
function names_ok(l) {
	if (type(l) != 'array' || length(l) < 1 || length(l) > NAMES_MAX)
		return false;
	const seen = {};
	for (let n in l) {
		if (!name_ok(n) || seen[n])
			return false;
		seen[n] = true;
	}
	return true;
}

// The options picked ({ name: bool }, or null: none) as apk's arguments,
// in OPTION_ORDER, or null if one isn't an option or action doesn't take
// one that's on
function opts_args(action, opts) {
	if (opts == null)
		return [];
	if (type(opts) != 'object' || !exists(ACTIONS, action))
		return null;
	for (let k, v in opts)
		if (type(v) != 'bool' || !exists(OPTIONS, k) || (v && index(ACTIONS[action].opts, k) < 0))
			return null;
	return map(filter(OPTION_ORDER, k => opts[k] == true), k => OPTIONS[k]);
}

// the options that are on, as the job keeps them ({ simulate: true, … })
function opts_on(opts) {
	const out = {};
	for (let k in OPTION_ORDER)
		if (opts?.[k] == true)
			out[k] = true;
	return out;
}

// apk's argument vector for action and name (a list of names for an
// action that takes many; an upload's id for install_file) with opts, or
// null if they aren't ones it runs
function argv(action, name, opts) {
	if (type(action) != 'string' || !exists(ACTIONS, action))
		return null;
	const a = ACTIONS[action];
	const o = opts_args(action, opts);
	if (o == null)
		return null;
	if (type(name) == 'array')
		return a.many && names_ok(name) ? a.args(name, o) : null;
	if (a.file)
		return id_ok(name) ? a.args(name, o) : null;
	if (a.name ? !name_ok(name) : name != null && name != '')
		return null;
	return a.args(a.many ? [ name ] : name, o);
}

const kept = name => index(KEEP, name) >= 0;

// What's wrong with url for a download (null: nothing): 'invalid' (not a
// URL taken, see above), 'credentials' (a user name or password in it),
// 'http' (http without http true)
function url_error(url, http) {
	if (type(url) != 'string' || length(url) < 1 || length(url) > URL_MAX || !match(url, /^[!-~]+$/))
		return 'invalid';
	const m = match(url, /^(https?):\/\/([^\/?#]*)([\/?][^#]*)?$/);
	if (!m)
		return 'invalid';
	if (index(m[2], '@') >= 0)
		return 'credentials';
	const h = match(m[2], /^([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*\.?|\[[0-9A-Fa-f:.]+\])(:([0-9]{1,5}))?$/);
	if (!h || (h[6] != null && (+h[6] < 1 || +h[6] > 65535)))
		return 'invalid';
	if (m[3] != null && !match(m[3], /^[]A-Za-z0-9._~:\/?@!$&()*+,;=%[-]*$/))
		return 'invalid';
	if (m[1] == 'http' && http !== true)
		return 'http';
	return null;
}

// The packages an apk query of LuCI's translations for name looks at (a
// glob, apk query's pattern), or null when name has none: luci-TYPE-BASE
// (TYPE not i18n): luci-i18n-BASE-*; luci-i18n-base-LANG: luci-i18n-*-LANG
function i18n_pattern(name) {
	const m = name_ok(name) ? match(name, /^luci-([^-]+)-(.+)$/) : null;
	if (!m)
		return null;
	if (m[1] != 'i18n')
		return 'luci-i18n-' + m[2] + '-*';
	return substr(m[2], 0, 5) == 'base-' && length(m[2]) > 5 ? 'luci-i18n-*-' + substr(m[2], 5) : null;
}

// The installed packages apk has marked broken (its installed database's
// text, /lib/apk/db/installed: a package's f: line with f, files it
// couldn't write, or s, a script that failed). apk counts each as an
// error at the end of every run, whatever the run did, until it's fixed.
function broken(text) {
	const out = [];
	let name = null;
	for (let l in split(type(text) == 'string' ? text : '', '\n')) {
		if (l == '')
			name = null;
		else if (substr(l, 0, 2) == 'P:')
			name = substr(l, 2);
		else if (substr(l, 0, 2) == 'f:' && name != null && name_ok(name) && match(substr(l, 2), /[fs]/))
			push(out, name);
	}
	return out;
}

// the errors apk's last summary line in output counts ("N error(s); …"),
// 0 for none ("OK: …" or no summary)
function error_count(output) {
	let n = 0;
	for (let l in split(type(output) == 'string' ? output : '', '\n')) {
		const m = match(l, /^([0-9]+) errors?;/);
		if (m)
			n = int(m[1]);
		else if (match(l, /^OK: /))
			n = 0;
	}
	return n;
}

// The repository URLs a feeds file's text has (distfeeds.list's:
// OpenWrt's own feeds, maybe on a mirror), each a key; lines as
// apk-repositories(5) has them, [@TAG] [v2|v3] URL [COMPONENT...]
function official_urls(text) {
	const out = {};
	for (let l in split(type(text) == 'string' ? text : '', '\n')) {
		const w = split(trim(l), /[ \t]+/);
		let i = 0;
		if (match(w[i] ?? '', /^@/))
			i++;
		if (w[i] == 'v2' || w[i] == 'v3')
			i++;
		if (match(w[i] ?? '', /^[a-z]+:\/\//))
			out[w[i]] = true;
	}
	return out;
}

// The feed a version comes from, by the repositories apk query names for
// it (URLs; the installed database is a path): one of OpenWrt's own (a
// URL official has, official_urls', or one on downloads.openwrt.org) by
// its name in the URL, .../packages/ARCH/FEED/packages.adb (base, luci,
// packages, routing, telephony, video), 'target' for the target's own
// packages and 'kmods' for its kernel modules, 'other' for a URL of
// another shape; '' for any other feed. OpenWrt's own wins where both
// have it.
function feed_of(repos, official) {
	for (let u in type(repos) == 'array' ? repos : []) {
		if (type(u) != 'string' || !(official?.[u] || match(u, /^https?:\/\/downloads\.openwrt\.org\//)))
			continue;
		if (match(u, /\/kmods\/[^\/]+\/packages\.adb$/))
			return 'kmods';
		if (match(u, /\/targets\//))
			return 'target';
		return match(u, /\/packages\/[^\/]+\/([A-Za-z0-9._-]+)\/packages\.adb$/)?.[1] ?? 'other';
	}
	return '';
}

// The kernel and its modules (kernel, kmod-*) in apk's installed
// database's text: { name: version }.
function kernel_versions(text) {
	const out = {};
	let name = null;
	for (let l in split(type(text) == 'string' ? text : '', '\n')) {
		if (l == '')
			name = null;
		else if (substr(l, 0, 2) == 'P:')
			name = substr(l, 2);
		else if (substr(l, 0, 2) == 'V:' && name != null && (name == 'kernel' || match(name, /^kmod-./)))
			out[name] = substr(l, 2);
	}
	return out;
}

// Whether a run replaced the kernel or a kernel module: one installed
// before and after it (the database's text) at another version. Only a
// reboot loads the new one (sewr.notices' reboot pending); a module newly
// installed loads now (its package's script) and one removed has nothing to load.
function kernel_replaced(before, after) {
	const b = kernel_versions(before), a = kernel_versions(after);
	for (let n, v in a)
		if (b[n] != null && b[n] != v)
			return true;
	return false;
}

// [ -1, 0, 1 ] for two releases (24.10.8 < 25.12.0-rc1 < 25.12.0 <
// 25.12.1), null when either isn't one
function release_cmp(a, b) {
	const p = v => {
		const m = type(v) == 'string' ? match(v, /^([0-9]+)\.([0-9]+)\.([0-9]+)(-rc([0-9]+))?$/) : null;
		return m ? [ +m[1], +m[2], +m[3], m[5] != null ? +m[5] : 1000 ] : null;
	};
	const x = p(a), y = p(b);
	if (!x || !y)
		return null;
	for (let i = 0; i < 4; i++)
		if (x[i] != y[i])
			return x[i] < y[i] ? -1 : 1;
	return 0;
}

// the same for two branches (24.10 < 25.12)
const branch_cmp = (a, b) => release_cmp(a + '.0', b + '.0');

// --- the job's state (the plugin's job, and sewr.notices)

// the job's directory is there, and only root may use it and its parent
const dir_ok = () => common.root_only(lstat(RUN_DIR)) && common.root_only(lstat(DIR));

// the runner of job id, if it still runs: its pid, else null (the pid
// file's process must be a runner, apk's or owut's, of this job)
function runner_pid(id) {
	const pid = trim(readfile(PID, 32) ?? '');
	if (!match(pid, /^[0-9]+$/))
		return null;
	const cmd = split(readfile('/proc/' + pid + '/cmdline', 4096) ?? '', '\0');
	return (index(cmd, RUNNER) >= 0 || index(cmd, OWUT_RUNNER) >= 0) && index(cmd, id) >= 0 ? pid : null;
}

// The job: { id, action, name?, names?, started, running, code?, ended?, lost?,
// locked?, stopped?, flashing?, handover_failed? }, or null if there's none. lost: the runner ended
// without saying how (killed); locked: apk's database was locked by
// another apk; stopped: stop ended it.
function job_state() {
	if (!dir_ok())
		return null;
	const j = common.read_json(JOB);
	if (!j || type(j.id) != 'string' || type(j.action) != 'string')
		return null;
	const out = { id: j.id, action: j.action, started: j.started, running: false };
	if (type(j.name) == 'string' && j.name != '')
		out.name = j.name;
	if (type(j.names) == 'array')
		out.names = j.names;
	// (the upload's file name stays in JOB: the runner's, nobody else's)
	if (type(j.upload) == 'string' && j.action != 'fetch')
		out.file = true;
	// a download: its URL, masked (job is a read of sewr-packages), whether
	// it was http, and the most it may be
	if (j.action == 'fetch' && type(j.url) == 'string') {
		out.url = common.mask_urls(j.url);
		if (j.http === true)
			out.http = true;
		if (type(j.limit) == 'int')
			out.limit = j.limit;
	}
	if (type(j.opts) == 'object' && length(j.opts))
		out.opts = opts_on(j.opts);
	const st = common.read_json(STATUS);
	if (st?.id == j.id) {
		out.code = st.code;
		out.ended = st.ended;
		if (st.stopped)
			out.stopped = true;
		// owut_upgrade: sysupgrade took the image (upgraded ran when owut
		// ended), or owut said it handed it over but nothing took it
		if (st.flashing === true)
			out.flashing = true;
		if (st.handover_failed === true)
			out.handover_failed = true;
		// the packages an earlier run left broken that are all apk's errors
		// (apk-job's earlier)
		if (type(st.earlier) == 'array' && length(st.earlier))
			out.earlier = slice(filter(st.earlier, n => type(n) == 'string' && name_ok(n)), 0, 20);
		// a download: the bytes it got, or that it went past its limit or
		// got nothing
		if (type(st.size) == 'int')
			out.size = st.size;
		if (st.too_big === true)
			out.too_big = true;
		if (st.empty === true)
			out.empty = true;
		if (st.code == 99 && j.action != 'fetch' && index(readfile(OUTPUT, 4096) ?? '', 'Unable to lock database') >= 0)
			out.locked = true;
	}
	else if (runner_pid(j.id) || (!lstat(PID) && time() - j.started < START_GRACE))
		out.running = true;
	else
		out.lost = true;
	return out;
}

// the last max bytes of the job's output
function output_tail(max) {
	const f = open(OUTPUT, 'r');
	if (!f)
		return '';
	const size = f.seek(0, 2) ? f.tell() : 0;
	f.seek(size > max ? size - max : 0);
	const t = f.read(max) ?? '';
	f.close();
	return t;
}

export { url_error, i18n_pattern, release_cmp, branch_cmp, output_tail, charset_ok, name_ok, names_ok, term_ok, argv, kept, id_ok, upload_path, opts_args, opts_on, official_urls, feed_of, broken, error_count, kernel_versions, kernel_replaced, dir_ok, runner_pid, job_state };
