// sewr.drift on the router (drift.sh copies it there and runs it with
// ucode, the router's watch set aside): what's kept on flash is each
// config's size and SHA-256, never its text; nothing watched says nothing
// and marks nothing; starting writes the digests (0600 in a 0700
// directory); a config added, changed or removed is said by name, the
// ignored ones (luci, rpcd, ucitrack) never, one with a runtime overlay by
// the overlay's digest; a read writes nothing on flash and keeps the
// newest four it showed (RAM); marks make a change unsure (all of them, a
// marks file that can't be read); seen() takes only what was shown, the
// watched digests and the marks as they were (else conflict), clears the
// marks; a mark that can't be written stops the watch, which stays
// stopped (said so) through a later confirm, so an outside change made
// before it never vanishes, and only seen('') starts it again;
// confirmed() watches a config from its new digest only where the file is
// exactly the apply's commit of a base whose digest was watched (not with
// another commit after it, another base, the uci command line's changes
// or an overlay), and starts a watch only where none ever was, and only
// when all of the apply is its own; with ucode's digest module (a
// stand-in), digests() hashes in-process, a file at a time. Prints a line
// per check, "ok   …" or "FAIL …".
//   ucode drift-unit.uc
import { lstat, lsdir, mkdir, readfile, rmdir, stat, unlink, writefile } from 'fs';
import * as d from 'sewr.drift';

const DIR = '/etc/sewr/drift', BASE = DIR + '/base.json', C = 'zzsewrdrift', O = '/var/run/uci/' + C;
let fails = 0;
function check(what, ok, got) {
	printf('%s %s%s\n', ok ? 'ok  ' : 'FAIL', what, ok ? '' : sprintf(': %J', got));
	if (!ok)
		fails++;
}
const conf = (name, text) => writefile('/etc/config/' + name, text);
const gone = name => unlink('/etc/config/' + name);
const listed = s => sprintf('%J', [ s.added, s.changed, s.removed, s.unsure ]);
const NONE = '[ [ ], [ ], [ ], [ ] ]';
const ino = p => { const s = stat(p); return s ? sprintf('%d-%d-%d', s.inode, s.mtime, s.size) : null; };
const cfg = (v, extra) => sprintf("config x 'a'\n\toption v '%s'\n%s", v, extra ?? '');

// --- nothing watched
check('nothing watched: not watching', sprintf('%J', d.status()) == '{ "watching": false }', d.status());
check('... and an apply marks nothing', d.mark([ 'system' ]) === true && !lstat(DIR), lsdir(DIR));
check('... seen() with a key refuses', d.seen('0123456789abcdef0123456789abcdef', 5)?.refused == 'conflict', null);

// --- starting: digests only
conf(C, cfg('secret-text-of-drift-unit'));
let s = d.seen('', 100);
check('seen(\'\') starts: watching, nothing changed', s?.watching === true && s.since === 100 && listed(s) == NONE && match(s.key, /^[0-9a-f]{32}$/), s);
check('0600 in a 0700 directory', (stat(DIR).mode & 0777) == 0700 && (stat(BASE).mode & 0777) == 0600, stat(BASE));
const base = json(readfile(BASE));
check('on flash: each config\'s size and SHA-256, no text', base.configs[C]?.size == length(cfg('secret-text-of-drift-unit')) && match(base.configs[C]?.sha256, /^[0-9a-f]{64}$/)
	&& index(readfile(BASE), 'secret-text-of-drift-unit') < 0 && index(readfile(BASE), "option") < 0, base);
check('every config watched but the ignored', exists(base.configs, 'system') && !exists(base.configs, 'rpcd') && !exists(base.configs, 'luci'), keys(base.configs));

// --- too big to watch, a link to one too: unreadable, neither changed nor not
writefile('/tmp/' + C + 'big', sprintf('%1048577s', 'x'));
system(sprintf('ln -sf /tmp/%sbig /etc/config/%slink', C, C));
writefile('/etc/config/' + C + 'big', sprintf('%1048577s', 'x'));
s = d.status();
check('over 1 MiB, or a link to such a file: unreadable', sprintf('%J', s.unreadable) == sprintf('[ "%sbig", "%slink" ]', C, C) && listed(s) == NONE, s);
gone(C + 'big');
gone(C + 'link');
unlink('/tmp/' + C + 'big');

// the old dev format (whole texts in /etc/sewr/drift/base): removed, the watch stopped
unlink(BASE);
writefile(DIR + '/base', '{"format":1}\nconfig secret');
check('a leftover of the texts\' format: stopped', d.status().stopped === true, d.status());
check('... and it\'s gone', !lstat(DIR + '/base'), null);
d.seen('', 150);

// --- what differs
gone(C);
check('removed: removed', listed(d.status()) == sprintf('[ [ ], [ ], [ "%s" ], [ ] ]', C), d.status());
conf(C, cfg('b'));
check('changed: changed', listed(d.status()) == sprintf('[ [ ], [ "%s" ], [ ], [ ] ]', C), d.status());
conf(C, cfg('secret-text-of-drift-unit'));
check('back as it was: nothing', listed(d.status()) == NONE, d.status());
conf(C + 'n', "config y\n");
s = d.status();
check('a config added: added', listed(s) == sprintf('[ [ "%sn" ], [ ], [ ], [ ] ]', C), s);
gone(C + 'n');
for (let n in [ 'luci', 'ucitrack' ])
	conf(n, "config internal 'x'\n");
writefile('/etc/config/rpcd', readfile('/etc/config/rpcd') + '\n');
check('the ignored ones (luci, ucitrack, rpcd): nothing', listed(d.status()) == NONE, d.status());
for (let n in [ 'luci', 'ucitrack' ])
	gone(n);
writefile('/etc/config/rpcd', substr(readfile('/etc/config/rpcd'), 0, -1));

// an overlay: its digest, as rpcd shows it
mkdir('/var/run/uci');
writefile(O, cfg('o'));
check('a runtime overlay: its digest compared', listed(d.status()) == sprintf('[ [ ], [ "%s" ], [ ], [ ] ]', C), d.status());
writefile(O, cfg('secret-text-of-drift-unit'));
check('... the same text as watched: nothing', listed(d.status()) == NONE, d.status());
unlink(O);

// a read writes nothing on flash; it keeps the newest four it showed
const flash = () => sprintf('%J', [ ino(BASE), ino(DIR + '/unsure.json'), sort(lsdir(DIR)) ]);
const before = flash();
let k;
for (let i = 0; i < 6; i++)
	k = d.status().key;
check('reads write nothing on flash', flash() == before, before);
const reads = lsdir('/var/run/rpcd/sewr-drift/reads');
check('... and keep the newest four they showed (RAM), the last one among them', length(reads) == 4 && length(filter(reads, f => index(f, k) >= 0)) == 1, reads);

// --- seen() takes only what was shown
conf(C, cfg('c'));
s = d.status();
conf(C, cfg('d'));
check('changed again since it was shown: conflict', d.seen(s.key, 1)?.refused == 'conflict', null);
s = d.status();
check('... not a key, or none while watching: conflict', d.seen('nope', 1)?.refused == 'conflict' && d.seen('', 1)?.refused == 'conflict', null);
d.mark([ C ]);
check('marked since it was shown: conflict', d.seen(s.key, 1)?.refused == 'conflict', null);
s = d.status();
check('a marked change: unsure', listed(s) == sprintf('[ [ ], [ "%s" ], [ ], [ "%s" ] ]', C, C), s);
s = d.seen(s.key, 300);
check('seen: the marks go', listed(s) == NONE && !lstat(DIR + '/unsure.json'), s);
s = d.status();
const dl = sprintf("%s.a.y='1'\n", C);
conf(C, d.committed_text(C, cfg('d'), dl));
d.confirmed({ [C]: { before: cfg('d'), delta: dl } }, 1);
check('the watched digests written since it was shown (an apply through sewr): conflict', listed(d.status()) == NONE && d.seen(s.key, 1)?.refused == 'conflict', d.status());

// a marks file that can't be read: every change unsure, and nothing more marked
writefile(DIR + '/unsure.json', '{ broken');
conf(C, cfg('e'));
check('marks unreadable: every change unsure', listed(d.status()) == sprintf('[ [ ], [ "%s" ], [ ], [ "%s" ] ]', C, C), d.status());
check('... an apply leaves the file', d.mark([ 'system' ]) === true && readfile(DIR + '/unsure.json') == '{ broken', null);
s = d.seen(d.status().key, 400);
check('... seen clears it', listed(s) == NONE && !lstat(DIR + '/unsure.json'), s);

// --- confirmed(): a config watched from its new digest only when it's exactly the apply's
const delta = sprintf("%s.a.y='2'\n", C);
const want = d.committed_text(C, cfg('e'), delta);
check('a commit made again: as libuci writes it', want == "\nconfig x 'a'\n\toption v 'e'\n\toption y '2'\n\n", want);
d.mark([ C ]);
conf(C, want);
d.confirmed({ [C]: { before: cfg('e'), delta } }, 1);
check('confirmed, exactly its commit, from the watched digest: watched from it, unmarked', listed(d.status()) == NONE && !lstat(DIR + '/unsure.json'), d.status());
d.mark([ C ]);
const d3 = sprintf("%s.a.y='3'\n", C);
conf(C, d.committed_text(C, want, d3) + "\nconfig x 'z'\n");
d.confirmed({ [C]: { before: want, delta: d3 } }, 1);
check('the file not exactly its commit: stays changed, marked', listed(d.status()) == sprintf('[ [ ], [ "%s" ], [ ], [ "%s" ] ]', C, C), d.status());
d.seen(d.status().key, 500);
d.mark([ C ]);
const other = cfg('o');
conf(C, d.committed_text(C, other, delta));
d.confirmed({ [C]: { before: other, delta } }, 1);
check('applied onto another base than watched: stays changed, marked', listed(d.status()) == sprintf('[ [ ], [ "%s" ], [ ], [ "%s" ] ]', C, C), d.status());
d.seen(d.status().key, 600);
const b2 = readfile('/etc/config/' + C), dc = sprintf("%s.a.y='4'\n", C);
d.mark([ C ]);
conf(C, d.committed_text(C, b2, dc));
writefile('/tmp/.uci/' + C, sprintf("%s.a.q='1'\n", C));
d.confirmed({ [C]: { before: b2, delta: dc } }, 1);
unlink('/tmp/.uci/' + C);
check('the uci command line\'s changes to it: stays changed, marked', listed(d.status()) == sprintf('[ [ ], [ "%s" ], [ ], [ "%s" ] ]', C, C), d.status());
d.seen(d.status().key, 700);
writefile(O, readfile('/etc/config/' + C));
check('an overlay: no commit made again', d.committed_text(C, readfile('/etc/config/' + C), delta) == null, null);
unlink(O);

// --- a mark that can't be written stops the watch, for good until seen('')
writefile('/etc/config/' + C + 'out', "config z\n");  // an outside change nobody has seen
check('an outside change shown', index(d.status().added, C + 'out') >= 0, d.status());
mkdir(DIR + '/.unsure.json.sewr');
check('a mark that can\'t be written: false', d.mark([ 'dhcp' ]) === false, null);
rmdir(DIR + '/.unsure.json.sewr');
check('... stopped, and said so', sprintf('%J', d.status()) == '{ "watching": false, "stopped": true }', d.status());
const s3 = readfile('/etc/config/' + C), d4 = sprintf("%s.a.y='5'\n", C);
conf(C, d.committed_text(C, s3, d4));
d.confirmed({ [C]: { before: s3, delta: d4 } }, 800);
check('a confirm that passes everything after it: still stopped (the outside change isn\'t swallowed)', d.status().stopped === true, d.status());
check('... seen with a key: conflict', d.seen('0123456789abcdef0123456789abcdef', 1)?.refused == 'conflict', null);
s = d.seen('', 900);
check('... only seen(\'\') starts it again', s?.watching === true && s.since == 900 && listed(s) == NONE, s);
unlink('/etc/config/' + C + 'out');
writefile(BASE, '{ nonsense');
check('digests unreadable: stopped', d.status().stopped === true, d.status());
d.seen('', 950);

// --- with no watch ever, a confirmed apply starts one only when all of it is its own
system(sprintf('rm -rf %s', DIR));
const s4 = readfile('/etc/config/' + C), d5 = sprintf("%s.a.y='9'\n", C);
conf(C, d.committed_text(C, s4, d5));
d.confirmed({ [C]: { before: s4, delta: d5 }, system: { before: 'x', delta: 'system.nothing.x=1\n' } }, 1000);
check('never watched, part of the apply not its own: still nothing watched', sprintf('%J', d.status()) == '{ "watching": false }', d.status());
const s5 = readfile('/etc/config/' + C), d6 = sprintf("%s.a.y='10'\n", C);
conf(C, d.committed_text(C, s5, d6));
d.confirmed({ [C]: { before: s5, delta: d6 } }, 1100);
s = d.status();
check('... all of it: every config watched from then', s.watching === true && s.since == 1100 && listed(s) == NONE, s);

// --- ucode's digest module, where the router has it: hashed in-process,
// no sha256sum. A stand-in module in require()'s cache (global.modules),
// the router's own (if loaded) put back after
const cache = global.modules;
if (type(cache) != 'object')
	check('a stand-in digest module (require()\'s cache, global.modules)', false, type(cache));
else {
	const had = exists(cache, 'digest'), real = cache.digest, FAKE = 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff';
	let calls = 0;
	cache.digest = {
		sha256_file: p => {
			calls++;
			if (index(p, 'throws') >= 0)
				die('test: sha256_file throws');
			return lstat(p) ? FAKE : null;
		},
	};
	const P = '/etc/config/' + C;
	const got = d.digests({ a: P, gone: P + 'gone', throws: '/etc/config/' + C + 'throws' });
	check('with the digest module: its digests, the file\'s size', got?.a?.sha256 == FAKE && got.a.size == lstat(P).size, got);
	check('... in-process: once per file, a file not there or that throws left out', calls == 3 && sprintf('%J', keys(got ?? {})) == '[ "a" ]', [ calls, got ]);
	if (had)
		cache.digest = real;
	else
		delete cache.digest;
}

gone(C);
print(fails ? sprintf('%d failed\n', fails) : 'all passed\n');
