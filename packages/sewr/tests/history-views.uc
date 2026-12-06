// sewr.history's views() on the router (history.sh copies it there and
// runs it with ucode, with the router's history set aside): a config as committed and as staged comes from the
// one text given and the session's delta text, never from the file on
// disk read again (a commit by something else meanwhile), with the names
// rpcd's view has (an anonymous section removed before others, one added);
// the uci command line's uncommitted changes to the config refuse it (an
// empty change file doesn't; made while it read too), as does a runtime
// overlay of it. And an apply past CONFIGS_MAX configs is
// recorded as a stub (too_big: who, when, its configs).
// Prints a line per check, "ok   …" or "FAIL …".
//   ucode history-views.uc
import { mkdir, readfile, writefile, unlink } from 'fs';
import { cursor } from 'uci';
import { views, prepare, commit, list, CONFIGS_MAX } from 'sewr.history';

const C = 'zzsewrhistviews';
let fails = 0;
function check(what, ok, got) {
	printf('%s %s%s\n', ok ? 'ok  ' : 'FAIL', what, ok ? '' : sprintf(': %J', got));
	if (!ok)
		fails++;
}
const names = cfg => map(sort(values(cfg ?? {}), (a, b) => a['.index'] - b['.index']), s => [ s['.name'], s.name, s.ip ]);

const text = "config host\n\toption name 'A'\n\nconfig host\n\toption name 'B'\n";
// the session removed A, changed B (by its name in the file) and added C
const delta = sprintf("-%s.cfg01fe63\n%s.cfg02fe63.ip='192.168.1.9'\n+%s.cfg03fe63='host'\n%s.cfg03fe63.name='C'\n", C, C, C, C);
// the file on disk is another (a commit meanwhile): not read
writefile('/etc/config/' + C, "config host\n\toption name 'X'\n");
let v = views(C, text, delta);
check('before: the text given, not the file', v.error == null && sprintf('%J', names(v.before)) == sprintf('%J', [ [ 'cfg01fe63', 'A', null ], [ 'cfg02fe63', 'B', null ] ]), v);
check('staged: the text with the delta, by the names rpcd\'s view has', sprintf('%J', names(v.staged)) == sprintf('%J', [ [ 'cfg02fe63', 'B', '192.168.1.9' ], [ 'cfg03fe63', 'C', null ] ]), v);
check('the copies are gone', readfile('/var/run/rpcd/sewr-history/conf/' + C) == null && readfile('/var/run/rpcd/sewr-history/save/' + C) == null, null);

// an empty change file (uci commit leaves one): nothing to it
writefile('/tmp/.uci/' + C, '');
check('an empty change file of the uci command line: taken as none', views(C, text, delta).error == null, null);
// the uci command line's uncommitted changes to it: refused
writefile('/tmp/.uci/' + C, sprintf("%s.cfg01fe63.name='Y'\n", C));
v = views(C, text, delta);
check('uncommitted uci command line changes: refused', type(v.error) == 'string' && index(v.error, '/tmp/.uci/' + C) >= 0, v);
unlink('/tmp/.uci/' + C);
unlink('/etc/config/' + C);

// not a config name
check('not a config name: refused', views('../x', text, delta).error != null, null);

// uncommitted uci command line changes made while the cursors read (the
// test's hook runs right after they read): refused all the same
v = views(C, text, delta, () => writefile('/tmp/.uci/' + C, sprintf("%s.cfg01fe63.name='Z'\n", C)));
check('uci command line changes made while it read: refused', type(v.error) == 'string' && index(v.error, '/tmp/.uci/' + C) >= 0, v);
unlink('/tmp/.uci/' + C);

// a runtime overlay of the config: rpcd rolls back to /etc/config's file,
// which isn't what's read, so the record couldn't be checked: refused,
// saying why
mkdir('/var/run/uci');
writefile('/var/run/uci/' + C, text);
v = views(C, text, delta);
check('a runtime overlay (/var/run/uci): refused, said', type(v.error) == 'string' && index(v.error, 'runtime overlay') >= 0, v);
unlink('/var/run/uci/' + C);

// an apply past CONFIGS_MAX configs: a record of who, when and its configs
const many = [];
for (let i = 0; i <= CONFIGS_MAX; i++)
	push(many, sprintf('zzc%02d', i));
const files = {};
for (let n in many)
	files[n] = sprintf('%s.x.y=\'1\'\n', n);
const token = 'abcdefabcdefabcdefabcdefabcdef01';
check('past CONFIGS_MAX: kept as a stub', prepare(token, 'root', 'web', many, files), null);
const id = commit(token, n => null, 1000, files);
const r = list().records[0];
check('... recorded too_big, with its configs', id != null && r?.too_big === true && length(r.changes) == 0 && sprintf('%J', r.configs) == sprintf('%J', many) && r.login == 'root', r);
if (id)
	unlink('/etc/sewr/history/' + id + '.json');

// Something else commits the config between views() and rpcd's apply: the
// base rpcd rolls back to (its snapshot of the file) isn't the text views()
// read, so the record would be wrong (and its undo could revert that
// commit): not recorded. And a config whose committed state, once
// confirmed, isn't the staged view (a commit while the apply waited): not
// recorded either.
const R = '/tmp/sewr-hv-race';
for (let d in [ R, R + '/c', R + '/s', R + '/n' ])
	mkdir(d);
const T = 'zzsewrhistrace';
const old = "config host\n\toption name 'A'\n\toption ip '192.168.1.1'\n\nconfig host\n\toption name 'B'\n\toption ip '192.168.1.2'\n";
const delta = sprintf("%s.cfg02fe63.ip='192.168.1.3'\n", T);
// the config as rpcd commits base with the delta
function committed(base) {
	writefile(R + '/c/' + T, base);
	writefile(R + '/s/' + T, delta);
	let c = cursor(R + '/c', R + '/s', R + '/n');
	c.load(T);
	c.commit(T);
	c = cursor(R + '/c', R + '/n', R + '/n');
	return c.get_all(T);
}
let n = 0;
for (let k in [
	[ 'nothing else committed: recorded', old, null, true ],
	[ 'B\'s ip changed by another commit first: not recorded', "config host\n\toption name 'A'\n\toption ip '192.168.1.1'\n\nconfig host\n\toption name 'B'\n\toption ip '192.168.1.9'\n", null, false ],
	[ 'A removed by another commit first: not recorded', "config host\n\toption name 'B'\n\toption ip '192.168.1.2'\n", null, false ],
	[ 'another commit while the apply waited (the committed config isn\'t the staged one): not recorded', old, "config host\n\toption name 'A'\n\toption ip '192.168.1.1'\n\toption mac '00:00:5e:00:53:01'\n\nconfig host\n\toption name 'B'\n\toption ip '192.168.1.3'\n", false ],
]) {
	const what = k[0], base = k[1], later = k[2], recorded = k[3];
	const v = views(T, old, delta);
	const post = later ? (writefile(R + '/c/' + T, later), cursor(R + '/c', R + '/n', R + '/n').get_all(T)) : committed(base);
	const tok = sprintf('%032x', 4096 + ++n);
	const one = x => { const o = {}; o[T] = x; return o; };
	prepare(tok, 'root', 'web', one(v), one(delta));
	const id = commit(tok, c => post, 1000, one(delta), one(base));
	check(what, recorded ? id != null && list().records[0].changes[0].options.ip[0] == '192.168.1.2' : id == null, id ? list().records[0] : null);
	if (id)
		unlink('/etc/sewr/history/' + id + '.json');
}

printf('%s\n', fails ? sprintf('%d failed', fails) : 'all passed');
