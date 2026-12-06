// What §11 (Left to LuCI) added to Administration: other users'
// passwords, OpenSSH's key options, uhttpd's other settings, HTTP
// authentication.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	AdminError, authCovers, authDraftErrors, environmentError, expiryError, fromError, keyOptionsErrors, keyOptionsString, keyOptionsSummary, loadKeys, loadUsers,
	exposedRoot, loadWebAuth, webSettingsFor, lockUser, parseKeyOptions, permitlistenError, setKeyOptions, setUserPassword, userChangeable, webSettings, writeWebAuth,
} from '../src/admin.ts';
import { HEALTH_ALLOWED } from '../src/health-checks.ts';
import {
	AuthorizedKeysList, authEntryNotes, authPage, environmentIgnoredText, httpauthText, lockUserQuestion, SystemUsersList, unknownOptionsText, userSummary, usersShown, WebAuthEditor,
} from '../src/views/admin.ts';
import { Changes } from '../src/changes.ts';
import { TERMINAL_CLIENT, WEB_CLIENT } from '../src/views/common.ts';
import { FormState } from '../src/form-state.ts';
import { Ubus, Uci } from '../src/client.ts';
import { router, type Section, uciRouter } from './router.ts';

const ED = 'AAAAC3NzaC1lZDI1NTE5AAAAIGWibj9byW3kP7wCRi9buIH4I4VXQCyPxOH5Y+zjydXG';

// --- other users

const USERS = [
	{ name: 'root', uid: 0, gid: 0, home: '/root', shell: '/bin/ash', login: true, password: 'set', kind: 'root' },
	{ name: 'daemon', uid: 1, gid: 1, home: '/var', shell: '/bin/false', login: false, password: 'none', kind: 'system' },
	{ name: 'bob', uid: 1000, gid: 1000, home: '/home/bob', shell: '/bin/ash', login: true, password: 'set', kind: 'user' },
	{ name: 'carol', uid: 1001, gid: 1001, home: '/home/carol', shell: '/bin/false', login: false, password: 'locked', kind: 'user' },
	{ name: 'dave', uid: 1002, gid: 1002, home: '/', shell: '/bin/ash', login: true, password: 'none', kind: 'user', twice: true },
	{ name: 'odd', uid: 5, password: 'hash?', kind: 'user' }, // not a state: dropped
];

test('users: listed as the router says, never a hash; whose password the page changes', async () => {
	const users = await loadUsers(router({ 'sewr-system.users': { result: [0, { users: USERS }] } }).ubus);
	assert.deepEqual(users.map(u => [u.name, u.kind, u.password, userChangeable(u)]), [
		['root', 'root', 'set', false], ['daemon', 'system', 'none', false], ['bob', 'user', 'set', true], ['carol', 'user', 'locked', true], ['dave', 'user', 'none', false],
	]);
	assert.deepEqual(usersShown(users).map(u => u.name), ['daemon', 'bob', 'carol', 'dave']);
	assert.equal(userSummary(users[2]), 'uid 1000 · shell /bin/ash · password set');
	assert.equal(userSummary(users[3]), 'uid 1001 · no login shell (/bin/false): no SSH · locked (no password sign-in)');
	assert.equal(userSummary(users[4]), 'uid 1002 · shell /bin/ash · no password · in /etc/passwd twice');
	assert.match(userSummary(users[1]), /system account$/);
	assert.match(lockUserQuestion(users[2]).detail, /SSH keys still work/);
});

test('setUserPassword, lockUser: checked first, the refusals said', async () => {
	const sent: unknown[] = [];
	const r = router({
		'sewr-system.set_user_password': (p: any) => (sent.push(p), p.user === 'root' ? { result: [0, { refused: 'root' }] } : p.user === 'daemon' ? { result: [0, { refused: 'system' }] }
			: p.user === 'gone' ? { result: [4] } : { result: [0, { set: true }] }),
		'sewr-system.lock_user': (p: any) => ({ result: [0, p.user === 'dave' ? { refused: 'twice' } : { locked: p.user === 'bob' }] }),
	});
	await setUserPassword(r.ubus, 'bob', 'new pw');
	assert.deepEqual(sent, [{ user: 'bob', password: 'new pw' }]);
	await assert.rejects(setUserPassword(r.ubus, 'bob', 'a\nb'), /control/);
	assert.equal(sent.length, 1); // never sent
	await assert.rejects(setUserPassword(r.ubus, 'root', 'x'), (e: unknown) => e instanceof AdminError && /root is root \(uid 0\): set root's password above/.test(e.message));
	await assert.rejects(setUserPassword(r.ubus, 'daemon', 'x'), /daemon is a system account/);
	await assert.rejects(setUserPassword(r.ubus, 'gone', 'x'), /no such user/);
	await assert.rejects(setUserPassword(router({ 'sewr-system.set_user_password': { result: [9] } }).ubus, 'bob', 'x'), /passwd failed on the router/);
	assert.equal(await lockUser(r.ubus, 'bob'), true);
	assert.equal(await lockUser(r.ubus, 'carol'), false);
	await assert.rejects(lockUser(r.ubus, 'dave'), /has dave twice/);
});

test('SystemUsersList: a password typed twice and set, a user locked, the list again after each', async () => {
	let users = USERS.slice(0, 5);
	const sent: [string, string][] = [];
	const r = router({
		'sewr-system.users': () => ({ result: [0, { users }] }),
		'sewr-system.set_user_password': (p: any) => (sent.push(['set', p.user]), { result: [0, { set: true }] }),
		'sewr-system.lock_user': (p: any) => (sent.push(['lock', p.user]), users = users.map(u => (u.name === p.user ? { ...u, password: 'locked' } : u)), { result: [0, { locked: true }] }),
	});
	const c = new SystemUsersList(r.ubus);
	c.start();
	await c.load();
	assert.equal(c.state.users?.length, 5);
	c.edit(c.state.users![0]); // root: not here
	assert.equal(c.state.editing, undefined);
	c.edit(c.state.users![2]);
	c.setPassword('zq1x');
	c.setAgain('two');
	assert.equal(c.ask(), undefined);
	assert.deepEqual(c.errors(), { again: 'The passwords don\'t match' });
	c.setAgain('zq1x');
	const q = c.ask()!;
	assert.equal(q.ask, 'Set bob\'s password now?');
	assert.doesNotMatch(JSON.stringify(q), /zq1x/); // never the password
	// an edit after the question: it no longer holds, nothing sent
	c.setAgain('zq1x ');
	c.setAgain('zq1x');
	assert.equal(await c.submit(q.asked), false);
	assert.deepEqual(c.state.result, { ok: false, text: 'What you were asked about changed since: nothing was changed. Ask again.', user: 'bob' });
	assert.equal(await c.submit(undefined), false);
	assert.equal(await c.submit(c.ask()!.asked), true);
	assert.deepEqual(c.state.result, { ok: true, text: 'bob\'s password changed.', user: 'bob' });
	assert.equal(c.state.editing, undefined);
	assert.equal(c.state.busy, false);
	const bob = c.state.users![2];
	assert.equal(await c.lock(bob, lockUserQuestion({ ...bob, password: 'empty' }).asked), false); // asked about another state
	assert.equal(await c.lock(bob, lockUserQuestion(bob).asked), true);
	assert.equal(c.state.users![2].password, 'locked');
	assert.deepEqual(sent, [['set', 'bob'], ['lock', 'bob']]);
});

// --- OpenSSH's key options

test('key options: OpenSSH\'s read, kept and written as sshd takes them; dropbear\'s as before', () => {
	const line = 'restrict,pty,no-user-rc,from="10.0.0.0/8,!10.1.*",environment="LANG=C x",expiry-time="20301231",permitlisten="8080",permitopen="[::1]:22",'
		+ 'command="echo \\"hi\\"",cert-authority,principals="a,b",tunnel="any",bogus="x"';
	const o = parseKeyOptions(line, 'openssh');
	assert.deepEqual(o, {
		flags: ['restrict', 'pty', 'no-user-rc'], command: 'echo "hi"', permitopen: ['[::1]:22'], from: '10.0.0.0/8,!10.1.*', environment: ['LANG=C x'], expiry: '20301231',
		permitlisten: ['8080'], kept: ['cert-authority', 'principals="a,b"', 'tunnel="any"'], unknown: ['bogus="x"'],
	});
	assert.equal(keyOptionsString(o, 'openssh'), 'restrict,no-user-rc,pty,command="echo \\"hi\\"",permitopen="[::1]:22",from="10.0.0.0/8,!10.1.*",environment="LANG=C x",'
		+ 'expiry-time="20301231",permitlisten="8080",cert-authority,principals="a,b",tunnel="any"');
	assert.match(keyOptionsSummary(o, 'openssh'), /only from 10\.0\.0\.0\/8,!10\.1\.\* · sets LANG · expires 20301231 · may listen only on 8080 · cert-authority .* bogus="x" \(sshd doesn't take it: it refuses this key\)/);
	assert.match(unknownOptionsText(o, 'openssh')!, /sshd doesn't take this option \(it refuses the key/);
	// the same line for dropbear: what it doesn't take is unknown, dropped on save
	const d = parseKeyOptions(line, 'dropbear');
	assert.deepEqual(d.flags, ['restrict']);
	assert.ok(d.unknown.includes('pty') && d.unknown.includes('from="10.0.0.0/8,!10.1.*"') && d.unknown.includes('cert-authority'));
	assert.equal(keyOptionsString(d), 'restrict,command="echo \\"hi\\"",permitopen="[::1]:22"');
	assert.equal(d.from, undefined);
	// an unquoted value isn't OpenSSH's either
	assert.deepEqual(parseKeyOptions('principals=a,tunnel=1', 'openssh').unknown, ['principals=a', 'tunnel=1']);
});

test('key options: OpenSSH\'s values checked as sshd reads them', () => {
	for (const v of ['10.0.0.0/8', '!10.1.*,*.lan', 'fd00::/8', 'host?.lan', '192.168.1.5']) assert.equal(fromError(v), undefined, v);
	for (const v of ['10.0.0.0/33', '1.2.3.4/x', 'a b', 'fd00::/129', '*.lan/8', '', 'a,,b']) assert.ok(fromError(v), v);
	for (const v of ['LANG=C', 'A_1=', 'X=a b "c"']) assert.equal(environmentError(v), undefined, v);
	for (const v of ['LA-NG=C', 'LANG', '=x', 'A=b\\']) assert.ok(environmentError(v), v);
	for (const v of ['20301231', '203012312359', '20301231235959Z', '20240229utc']) assert.equal(expiryError(v), undefined, v);
	for (const v of ['20301301', '2030123', '20230229', '19691231', '203012312460', 'tomorrow']) assert.ok(expiryError(v), v);
	for (const v of ['8080', '*', 'localhost:8080', '*:*', '[::1]:22', '10.0.0.1:443']) assert.equal(permitlistenError(v), undefined, v);
	for (const v of ['0', 'host:0', '[::1]', 'a b:1', '65536']) assert.ok(permitlistenError(v), v);
	const e = keyOptionsErrors({ flags: [], command: '', permitopen: [], from: 'a b', environment: ['ok=1', 'bad'], expiry: 'x', permitlisten: ['0'], unknown: [] });
	assert.deepEqual(Object.keys(e).sort(), ['environment', 'expiry', 'from', 'permitlisten']);
	assert.match(e.environment!, /^bad: NAME=value/);
});

test('keys for OpenSSH: the server sent, its refusals said, its options edited and saved', async () => {
	const sent: any[] = [];
	let keys: any[] = [{ line: 1, type: 'ssh-ed25519', key: ED, comment: 'a', options: 'from="1.2.3.4",cert-authority' }];
	const r = router({
		'sewr-system.keys': (p: any) => (sent.push(['keys', p]), { result: [0, { keys, other: 0, server: 'openssh', servers: ['dropbear', 'openssh', 'other'], environment: false }] }),
		'sewr-system.set_key_options': (p: any) => (sent.push(['set', p]), keys = [{ ...keys[0], options: p.options }], { result: [0, { lines: 1 }] }),
	});
	assert.deepEqual(await loadKeys(r.ubus, 'openssh'), {
		keys: [{ type: 'ssh-ed25519', key: ED, comment: 'a', fingerprint: 'SHA256:Wqmg5Lx+KGE2XIOxcYEzalnaGOqVy9/tU61RAjKsKPg', line: 1, options: 'from="1.2.3.4",cert-authority' }],
		other: 0, server: 'openssh', servers: ['dropbear', 'openssh'], environment: false,
	});
	await assert.rejects(loadKeys(router({ 'sewr-system.keys': { result: [0, { refused: 'not_installed' }] } }).ubus, 'openssh'), /openssh-server\) isn't installed/);
	await assert.rejects(loadKeys(router({ 'sewr-system.keys': { result: [0, { refused: 'other_file' }] } }).ubus, 'openssh'), /AuthorizedKeysFile names another file/);
	const c = new AuthorizedKeysList(r.ubus, undefined, 'openssh');
	c.start();
	await c.load();
	assert.ok(c.flags().some(([f]) => f === 'no-user-rc'));
	c.editOptions(c.state.keys!.keys[0]);
	assert.equal(c.state.options?.options.from, '1.2.3.4');
	c.setFrom('192.168.1.0/24,!192.168.1.5');
	c.setEnvironment('LANG=C\n\nTZ=UTC\n');
	c.setExpiry('2030123');
	assert.match(c.optionsErrors().expiry!, /YYYYMMDD/); // typed: shown
	assert.equal(await c.saveOptions(), false);
	c.setExpiry('20301231');
	c.setPermitlisten('8080 localhost:*');
	c.toggleFlag('no-user-rc');
	assert.match(environmentIgnoredText({ ...c.state.options!.options, environment: ['LANG=C'] }, c.state.keys)!, /PermitUserEnvironment/);
	assert.equal(await c.saveOptions(), true);
	assert.deepEqual(sent.at(-2), ['set', {
		key: ED, server: 'openssh',
		options: 'no-user-rc,from="192.168.1.0/24,!192.168.1.5",environment="LANG=C",environment="TZ=UTC",expiry-time="20301231",permitlisten="8080",permitlisten="localhost:*",cert-authority',
	}]);
	assert.deepEqual(sent[0], ['keys', { server: 'openssh' }]);
	// dropbear's calls send no server (what an older router takes)
	const d = router({ 'sewr-system.set_key_options': (p: any) => (sent.push(p), { result: [0, { lines: 1 }] }) });
	await setKeyOptions(d.ubus, ED, { flags: ['no-pty'], command: '', permitopen: [], unknown: [] });
	assert.deepEqual(sent.at(-1), { key: ED, options: 'no-pty' });
});

// --- the web server's other settings

const uhttpd: Section[] = [{
	'.anonymous': false, '.type': 'uhttpd', '.name': 'main', listen_http: ['0.0.0.0:80'], listen_https: ['0.0.0.0:443'], redirect_https: '0', home: '/www', rfc1918_filter: '1',
	max_requests: '3', max_connections: '100', cert: '/etc/uhttpd.crt', key: '/etc/uhttpd.key', cgi_prefix: '/cgi-bin', lua_prefix: ['/cgi-bin/luci=/usr/lib/lua/luci/sgi/uhttpd.lua'],
	script_timeout: '60', network_timeout: '30', http_keepalive: '20', tcp_keepalive: '1', ubus_prefix: '/ubus',
}, { '.anonymous': false, '.type': 'cert', '.name': 'defaults', days: '397' }];

async function webForm(sections = uhttpd, def = webSettings) {
	const r = uciRouter(Date.now, { uhttpd: sections });
	(globalThis as any).location = { href: 'http://192.168.1.1/ui/' };
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, def, { changes: new Changes(uci) });
	await form.load();
	delete (globalThis as any).location;
	return { uci, form, r };
}

test('web server: every field is one the health checks read as sewr writes it (HEALTH_ALLOWED)', () => {
	for (const s of webSettings.sections) {
		if (!('section' in s) || s.section !== 'main') continue;
		for (const f of s.fields) assert.ok(f.option in HEALTH_ALLOWED.uhttpd, `uhttpd.${f.option} is allowed`);
	}
});

test('web server: loaded and saved untouched, nothing is staged (no default written, ubus_prefix included)', async () => {
	const { form, uci } = await webForm([{ ...uhttpd[0], ubus_prefix: undefined } as any, uhttpd[1]]);
	assert.equal(form.state.sections[3].rows[0].values.ubus_prefix, '');
	assert.ok(await form.save());
	assert.deepEqual(await uci.changes(), {});
});

test('web server: what it serves and its limits, checked as uhttpd and its init script take them; what cuts something off said', async () => {
	const { form, uci } = await webForm();
	const at = (i: number) => form.state.sections[i].rows[0];
	const set = (i: number, o: string, v: any) => (form.change(i, o, v), form.blur(i, o));
	set(2, 'index_page', ['/index.html']);
	set(2, 'lua_prefix', ['/cgi-bin/luci']);
	set(2, 'interpreter', ['php=/usr/bin/php-cgi']);
	set(2, 'error_page', 'notfound.html');
	set(2, 'alias', ['app=/x']);
	set(2, 'realm', 'a "quoted" realm');
	set(3, 'script_timeout', '0');
	set(3, 'max_requests', '0');
	assert.deepEqual(Object.keys(at(2).errors).sort(), ['alias', 'error_page', 'index_page', 'interpreter', 'lua_prefix', 'realm']);
	assert.deepEqual(Object.keys(at(3).errors).sort(), ['max_requests', 'script_timeout']);
	set(2, 'index_page', ['index.php']);
	set(2, 'lua_prefix', []);
	set(2, 'interpreter', ['.php=/usr/bin/php-cgi']);
	set(2, 'error_page', '/404.html');
	set(2, 'alias', ['/app=/cgi-bin/app']);
	set(2, 'realm', 'Router');
	set(2, 'home', '/srv/www');
	set(2, 'rfc1918_filter', '0');
	assert.deepEqual(at(2).errors, {});
	assert.match(at(2).hints.home, /sewr's pages and LuCI's are files in the document root/);
	assert.match(at(2).hints.lua_prefix, /without its handler, LuCI doesn't load/);
	assert.match(at(2).hints.rfc1918_filter, /DNS rebinding/);
	assert.match(at(2).hints.interpreter, /Scripts run as root/);
	set(3, 'script_timeout', '20');
	set(3, 'max_requests', '5');
	set(3, 'ubus_prefix', '/api');
	set(3, 'ubus_cors', '1');
	assert.deepEqual(at(3).errors, {});
	assert.match(at(3).hints.ubus_prefix, /This page talks to the router at \/ubus: with this, the API doesn't answer there any more/);
	assert.match(at(3).hints.ubus_cors, /Pages on other sites can then read the replies to the API calls they make themselves, sign-in attempts included/);
	assert.match(at(3).hints.script_timeout, /up to 30 s/);
	// the API without signing in: refused
	set(3, 'no_ubusauth', '1');
	assert.match(at(3).errors.no_ubusauth, /anyone who reaches the web server may change anything/);
	set(3, 'no_ubusauth', '0');
	set(3, 'ubus_prefix', '/ubus');
	set(3, 'ubus_cors', '0');
	// another document root can cut this page off: asked first, and only for what was asked
	const q = form.question()!;
	assert.equal(q.ask, 'Save changes that can cut this page off?');
	assert.ok(q.strong);
	assert.match(q.detail, /^The document root becomes \/srv\/www: this page's files may not be there/);
	assert.equal(await form.save(), false);
	assert.match(form.state.saveError!, /^Saving these asks first: Save changes that can cut this page off\?/);
	set(3, 'ubus_prefix', '/api');
	assert.match(form.question()!.detail, /This page talks to the router at \/ubus: the API won't answer there any more\./);
	assert.equal(await form.save(q.token), false);
	assert.match(form.state.saveError!, /changed since: nothing was saved/);
	set(3, 'ubus_prefix', '/ubus');
	assert.ok(await form.save(form.question()!.token));
	// (a list is staged whole: removed, then each value added)
	assert.deepEqual((await uci.changes()).uhttpd, [
		['set', 'main', 'home', '/srv/www'], ['remove', 'main', 'index_page'], ['list-add', 'main', 'index_page', 'index.php'], ['set', 'main', 'error_page', '/404.html'],
		['remove', 'main', 'interpreter'], ['list-add', 'main', 'interpreter', '.php=/usr/bin/php-cgi'], ['remove', 'main', 'alias'], ['list-add', 'main', 'alias', '/app=/cgi-bin/app'],
		['set', 'main', 'rfc1918_filter', '0'], ['set', 'main', 'realm', 'Router'], ['remove', 'main', 'lua_prefix'], ['set', 'main', 'script_timeout', '20'], ['set', 'main', 'max_requests', '5'],
	]);
});

// --- HTTP authentication

const AUTH = {
	path: '/etc/httpd.conf', version: '120-0a1b2c3d', exists: true, other: 1, httpauth: 1,
	entries: [
		{ path: '/cgi-bin/x', user: 'admin', password: 'system', system_user: 'bob', state: 'set' },
		{ path: '/secret', user: 'alice', password: 'hash' },
		{ path: '/ui', user: 'p', password: 'plain' },
		{ path: '/open', user: 'u', password: 'none' },
		{ path: '/nobody', user: 'n', password: 'system', system_user: 'gone', state: 'missing' },
	],
};

test('HTTP authentication: read (no password ever), entries checked as uhttpd reads them, written with the passwords kept or new', async () => {
	const sent: any[] = [];
	const r = router({
		'sewr-system.web_auth': (p: any) => (sent.push(['read', p]), p.path === '/etc/shadow' ? { result: [0, { refused: 'path' }] } : { result: [0, AUTH] }),
		'sewr-system.write_web_auth': (p: any) => (sent.push(['write', p]), p.entries.some((e: any) => e.system === 'carol') ? { result: [0, { refused: 'system_user', user: 'carol' }] }
			: { result: [0, { path: '/etc/uhttpd-sewr/0123456789abcdef0123456789abcdef.conf', version: '1-00000000' }] }),
	});
	const a = await loadWebAuth(r.ubus);
	assert.deepEqual(a.entries[0], { path: '/cgi-bin/x', user: 'admin', password: 'system', systemUser: 'bob', state: 'set' });
	assert.equal(a.httpauth, 1);
	await assert.rejects(loadWebAuth(r.ubus, '/etc/shadow'), /doesn't read that file/);
	assert.deepEqual(sent.slice(0, 2), [['read', {}], ['read', { path: '/etc/shadow' }]]);
	// entries' parts
	assert.deepEqual(authDraftErrors({ path: '/private', user: 'me', secret: { password: 'pw' } }), {});
	assert.deepEqual(Object.keys(authDraftErrors({ path: 'private', user: 'a:b', secret: { password: '' } })).sort(), ['password', 'path', 'user']);
	assert.ok(authDraftErrors({ path: '/a:b', user: 'u', secret: { keep: 0 } }).path);
	assert.ok(authDraftErrors({ path: `/${'x'.repeat(256)}`, user: 'u', secret: { password: 'p' } }).path, 'over 256 bytes');
	assert.ok(authDraftErrors({ path: '/x', user: 'u', secret: { system: '-d' } }).system);
	assert.equal(await writeWebAuth(r.ubus, a, [{ path: '/secret', user: 'alice', secret: { keep: 1 } }, { path: '/new', user: 'eve', secret: { password: 'pass word' } }]),
		'/etc/uhttpd-sewr/0123456789abcdef0123456789abcdef.conf');
	assert.deepEqual(sent.at(-1), ['write', {
		from: '/etc/httpd.conf', version: '120-0a1b2c3d',
		entries: [{ path: '/secret', user: 'alice', keep: 1 }, { path: '/new', user: 'eve', password: 'pass word' }],
	}]);
	await assert.rejects(writeWebAuth(r.ubus, a, [{ path: '/x', user: 'u', secret: { system: 'carol' } }]), /carol has no password set/);
	await assert.rejects(writeWebAuth(r.ubus, a, [{ path: 'x', user: 'u', secret: { password: 'p' } }]), /An address from \//);
	// at most 4 new passwords per call: refused before anything is sent
	const five = [1, 2, 3, 4, 5].map(i => ({ path: `/p${i}`, user: 'u', secret: { password: 'p' } }));
	const calls = sent.length;
	await assert.rejects(writeWebAuth(r.ubus, a, five), /At most 4 new passwords/);
	assert.equal(sent.length, calls);
	// what uhttpd compares: the start, in any case
	assert.ok(authCovers('/UI', '/ui/index.html'));
	assert.ok(authCovers('/', '/ui/'));
	assert.ok(!authCovers('/uix', '/ui/'));
});

test('HTTP authentication: the router\'s refusals for root and for too many passwords are worded', async () => {
	for (const [refused, re] of [['root_user', /root has uid 0 \(root\)/], ['too_many_passwords', /At most 4 new passwords/]] as const) {
		const r = router({ 'sewr-system.write_web_auth': () => ({ result: [0, { refused, user: 'root', max: 4 }] }) });
		await assert.rejects(writeWebAuth(r.ubus, undefined, [{ path: '/x', user: 'u', secret: { system: 'root' } }]), re);
	}
});

test('web server: a document root that exposes the system\'s files is said, and globbing characters are refused where the init script splits words', async () => {
	for (const [home, exposed] of [['/', true], ['/etc', true], ['/etc/config/', true], ['/tmp', true], ['/var/run', true], ['/sys/class', true], ['/overlay/upper', true], ['/overlay', true], ['/proc/1', true], ['/root', true], ['/www/../etc', true], ['/www', false], ['/tmp/www', true], ['/srv/etc', false], ['', false]] as const) {
		assert.equal(exposedRoot(home), exposed, home);
	}
	const { form } = await webForm();
	const at = (i: number) => form.state.sections[i].rows[0];
	const set = (i: number, o: string, v: any) => (form.change(i, o, v), form.blur(i, o));
	set(2, 'home', '/etc');
	assert.match(at(2).hints.home, /Anyone who reaches the web server can read every world-readable file there without signing in/);
	assert.match(at(2).hints.home, /sewr's pages and LuCI's are files in the document root/);
	set(2, 'home', '/www');
	assert.doesNotMatch(at(2).hints.home ?? '', /world-readable/);
	for (const [o, v] of [['index_page', ['*.html']], ['index_page', ['a?.html']], ['interpreter', ['.p*=/usr/bin/php']], ['interpreter', ['.php=/usr/bin/php[1]']], ['alias', ['/a*=/b']], ['alias', ['/a=/b?']]] as const) {
		set(2, o, v as any);
		assert.ok(at(2).errors[o], `${o} ${v}`);
		set(2, o, []);
	}
});

test('WebAuthEditor: the form\'s file read, entries added and removed, a new file staged as the web server\'s config', async () => {
	const { form, uci, r } = await webForm();
	const writes: any[] = [];
	r.override = (c: any) => {
		if (c.object === 'sewr-system' && c.method === 'web_auth') return { result: [0, c.params.path ? { ...AUTH, path: c.params.path, entries: [AUTH.entries[1]], httpauth: 0 } : AUTH] };
		if (c.object === 'sewr-system' && c.method === 'write_web_auth') return (writes.push(c.params), { result: [0, { path: '/etc/uhttpd-sewr/0123456789abcdef0123456789abcdef.conf', version: '1-00000000' }] });
		return undefined;
	};
	const e = new WebAuthEditor(r.ubus);
	e.start();
	await e.load(form);
	assert.equal(e.state.rows.length, 5);
	assert.match(httpauthText(e.state.file)!, /an httpauth section \(UCI\): it applies only while no authentication file is set/);
	// what each entry says: this page under /ui, no password, plain, a user that can't sign in
	const notes = e.state.rows.map(row => authEntryNotes(row, authPage(WEB_CLIENT, '/ui/index.html')).map(n => n.text).join(' | '));
	assert.equal(notes[0], '');
	assert.match(notes[2], /^This page \(\/ui\/\) is under it: .* \| The password is in the file as it is/);
	assert.match(notes[3], /No password: the web server serves this address to anyone/);
	assert.match(notes[4], /gone has no password it can check/);
	e.setAdding({ path: 'nope', user: 'eve', password: 'one', again: 'two' });
	assert.equal(e.add(), false);
	assert.deepEqual(Object.keys(e.addingErrors()).sort(), ['again', 'path']);
	e.setAdding({ path: '/private', again: 'one' });
	assert.equal(e.add(), true);
	e.setAdding({ path: '/cgi-bin/y', user: 'root', mode: 'system', system: 'root' });
	assert.equal(e.add(), false); // root's password: refused
	assert.match(e.addingErrors().system!, /root has uid 0/);
	e.setAdding({ system: 'bob' });
	assert.equal(e.add(), true);
	// staging a new entry over sewr's pages asks first, and only for what
	// was asked; the file's own entry over them (/ui) isn't asked about
	const page = authPage(TERMINAL_CLIENT);
	assert.equal(e.question(page), undefined);
	e.setAdding({ path: '/UI/assets', user: 'x', mode: 'own', password: 'pw2', again: 'pw2' });
	assert.equal(e.add(), true);
	const q = e.question(page)!;
	assert.equal(q.ask, 'Ask for a password on sewr\'s web pages too?');
	assert.equal(q.label, 'Stage the new file');
	assert.match(q.detail, /^\/UI\/assets covers \/ui\/: /);
	assert.ok(q.strong);
	assert.equal(e.question(authPage(WEB_CLIENT, '/ui/'))!.ask, 'Ask for a password on this page too?');
	assert.equal(await e.save(form, page), false);
	assert.equal(e.state.result?.text, 'The entries changed since you were asked: nothing was written. Ask again.');
	e.remove(3);
	assert.equal(await e.save(form, page, q.asked), false); // asked before the removal
	e.remove(6);
	e.remove(2);
	assert.equal(e.question(page), undefined);
	assert.ok(e.state.changed);
	assert.ok(e.editing());
	assert.equal(writes.length, 0);
	assert.equal(await e.save(form, page), true);
	assert.deepEqual(writes, [{
		from: '/etc/httpd.conf', version: '120-0a1b2c3d',
		entries: [
			{ path: '/cgi-bin/x', user: 'admin', keep: 0 }, { path: '/secret', user: 'alice', keep: 1 }, { path: '/nobody', user: 'n', keep: 4 },
			{ path: '/private', user: 'eve', password: 'one' }, { path: '/cgi-bin/y', user: 'root', system: 'bob' },
		],
	}]);
	// staged in the form, read again from the new file
	assert.equal(form.state.sections[2].rows[0].values.config, '/etc/uhttpd-sewr/0123456789abcdef0123456789abcdef.conf');
	assert.equal(e.state.file?.path, '/etc/uhttpd-sewr/0123456789abcdef0123456789abcdef.conf');
	assert.match(e.state.result!.text, /save the web server's settings and apply/);
	assert.ok(await form.save());
	assert.deepEqual((await uci.changes()).uhttpd, [['set', 'main', 'config', '/etc/uhttpd-sewr/0123456789abcdef0123456789abcdef.conf']]);
});

test('the web server\'s tabs: a search result\'s place opens the tab its section is on', async () => {
	const { adminTabOf } = await import('../src/views/admin.ts');
	assert.equal(adminTabOf({ config: 'uhttpd', section: 'main', option: 'listen_http' }), 'web');
	assert.equal(adminTabOf({ config: 'uhttpd', section: 'defaults', option: 'days' }), 'web');
	assert.equal(adminTabOf({ config: 'uhttpd', section: 'main', option: 'home' }), 'content');
	assert.equal(adminTabOf({ config: 'uhttpd', section: 'main', option: 'ubus_prefix' }), 'limits');
	assert.equal(adminTabOf({ config: 'dropbear', section: '@dropbear' }), 'ssh');
	assert.equal(adminTabOf({ config: 'system', section: '@system' }), undefined);
});

test('web server: dropping the address this page reached it at asks before Save; a yes for it saves nothing once the edits are gone', async () => {
	const { form } = await webForm();
	form.change(0, 'listen_http', ['192.168.1.1:8080']);
	const q = form.question()!;
	assert.equal(q.strong, false);
	assert.equal(q.detail, 'This page reached the router at http://192.168.1.1:80: the web server won\'t listen there any more. Applying rolls them back unless this page can still confirm in time.');
	form.change(0, 'listen_http', ['0.0.0.0:80']);
	assert.equal(form.question(), undefined);
	assert.equal(await form.save(q.token), false);
	assert.match(form.state.saveError!, /changed since: nothing was saved/);
});

test('HTTP authentication: an entry covers a page when either address starts the other (in any case), from the page\'s directory', () => {
	assert.ok(authCovers('/', '/ui/'));
	assert.ok(authCovers('/UI', '/ui/index.html'));
	assert.ok(authCovers('/ui/assets', '/ui/'));
	assert.ok(authCovers('/ui/index.html', '/ui/'));
	assert.ok(authCovers('/ui/assets/x.js', '/ui/index.html'));
	assert.ok(!authCovers('/uix', '/ui/'));
	assert.ok(!authCovers('/cgi-bin', '/ui/'));
	const note = (path: string) => authEntryNotes({ path, user: 'u', secret: { password: 'x' } }, authPage(TERMINAL_CLIENT)).map(n => n.text);
	assert.match(note('/ui')[0], /^sewr's web pages \(\/ui\/\) are under it/);
	assert.match(note('/ui/assets')[0], /^sewr's web pages \(\/ui\/\) load files under \/ui\/assets: /);
	assert.match(authEntryNotes({ path: '/UI/assets', user: 'u', secret: { password: 'x' } }, authPage(WEB_CLIENT, '/ui/'))[0].text, /^This page loads files under \/UI\/assets: /);
	assert.deepEqual(note('/private'), []);
});

test('web server: the terminal isn\'t asked about a document root (its pages aren\'t sewr\'s there); http visitors sent to https cut either client off over http', async () => {
	const { form } = await webForm(uhttpd, webSettingsFor(TERMINAL_CLIENT));
	form.change(2, 'home', '/srv');
	form.blur(2, 'home');
	assert.equal(form.question(), undefined);
	// the hints say sewr, never "this page" (nor to open it in a new tab)
	assert.match(form.state.sections[2].rows[0].hints.home, /This terminal doesn't use them/);
	assert.doesNotMatch(form.state.sections[2].rows[0].hints.home, /new tab/);
	form.change(3, 'ubus_prefix', '/api');
	form.blur(3, 'ubus_prefix');
	assert.match(form.state.sections[3].rows[0].hints.ubus_prefix, /^sewr talks to the router at \/ubus: /);
	form.change(0, 'listen_http', ['10.0.0.1:80']);
	form.blur(0, 'listen_http');
	assert.match(form.state.sections[0].rows[0].hints.listen_http, /^sewr reached the router at http:\/\/192\.168\.1\.1:80: /);
	form.change(3, 'ubus_prefix', '/ubus');
	form.change(0, 'listen_http', ['0.0.0.0:80']);
	form.change(0, 'redirect_https', '1');
	const q = form.question()!;
	assert.equal(q.ask, 'Save changes that can cut sewr off?');
	assert.equal(q.detail, 'sewr reaches the router over http: the web server then answers its calls to the API with a redirect to https instead. Applying rolls them back unless sewr can still confirm in time.');
	const web = await webForm();
	web.form.change(0, 'redirect_https', '1');
	assert.match(web.form.question()!.detail, /^This page reaches the router over http: .* which the page can't follow/);
	web.form.change(0, 'listen_https', []);
	assert.equal(web.form.question(), undefined); // no https address: uhttpd redirects nothing
});

test('WebAuthEditor: the file field followed once settled; rows changed here kept (and said) until staged or undone; a retry reads the users again', async () => {
	const { form, r } = await webForm();
	const reads: string[] = [];
	let users = 0;
	r.override = (c: any) => {
		if (c.object === 'sewr-system' && c.method === 'web_auth') return (reads.push(c.params.path ?? ''), { result: [0, { ...AUTH, path: c.params.path || '/etc/httpd.conf', entries: [AUTH.entries[0]], httpauth: 0 }] });
		if (c.object === 'sewr-system' && c.method === 'users') return (users++, { result: [0, { users: USERS.slice(0, 3) }] });
		return undefined;
	};
	const e = new WebAuthEditor(r.ubus);
	e.start();
	await e.load(form, true);
	assert.equal(users, 1);
	e.follow(form); // the same field: nothing read
	e.setAdding({ path: '/p', user: 'u', password: 'pw1', again: 'pw1' });
	e.add();
	form.change(2, 'config', '/etc/other.conf');
	e.follow(form); // changed rows: kept
	assert.equal(e.state.rows.length, 2);
	assert.match(e.fieldDiffers(form)!, /names another file now: these entries are still from \/etc\/httpd\.conf/);
	e.undo();
	e.follow(form);
	await new Promise(res => setTimeout(res, 10));
	assert.deepEqual(reads, ['', '/etc/other.conf']);
	assert.equal(e.fieldDiffers(form), undefined);
	assert.equal(users, 2); // as the first load asked
});

test('WebAuthEditor: only the latest load\'s reply is taken, none once rows were changed meanwhile; following waits for a save to end', async () => {
	const { form, r } = await webForm();
	r.override = (c: any) => {
		if (c.object !== 'sewr-system') return undefined;
		if (c.method === 'write_web_auth') return { result: [0, { path: '/etc/uhttpd-sewr/0123456789abcdef0123456789abcdef.conf' }] };
		if (c.method !== 'web_auth') return undefined;
		const path = c.params.path || '/etc/httpd.conf';
		return { result: [0, { ...AUTH, path, entries: [{ path: `/from${path}`, user: 'u', password: 'hash' }], httpauth: 0 }] };
	};
	// calls held back until let go (the fake router answers as it's called)
	const waiting: (() => void)[] = [];
	let hold = false;
	const fetch = async (url: any, init: any) => {
		if (hold) await new Promise<void>(res => waiting.push(res));
		return r.fetch(url, init);
	};
	const e = new WebAuthEditor(new Ubus({ url: '/ubus', fetch: fetch as typeof globalThis.fetch }));
	e.start();
	await e.load(form);
	const tick = () => new Promise(res => setTimeout(res, 10));
	// two loads: the later one's reply first, then the earlier one's, dropped
	hold = true;
	form.change(2, 'config', '/etc/a.conf');
	const first = e.load(form);
	form.change(2, 'config', '/etc/b.conf');
	const second = e.load(form);
	await tick();
	waiting[1]();
	await second;
	waiting[0]();
	await first;
	assert.equal(e.state.file?.path, '/etc/b.conf');
	assert.deepEqual(e.state.rows.map(x => x.path), ['/from/etc/b.conf']);
	// rows changed while a load is under way: its reply is dropped, the rows kept
	form.change(2, 'config', '/etc/c.conf');
	const third = e.load(form);
	e.remove(0);
	await tick();
	waiting[2]();
	await third;
	assert.equal(e.state.file?.path, '/etc/b.conf');
	assert.deepEqual(e.state.rows, []);
	assert.ok(e.state.changed);
	// a save under way: follow reads nothing; once it ended, it reads the field's file
	e.setAdding({ path: '/n', user: 'n', password: 'pw1', again: 'pw1' });
	e.add();
	const saving = e.save(form, authPage(TERMINAL_CLIENT));
	await tick();
	assert.ok(e.state.busy);
	const held = waiting.length;
	e.follow(form);
	await tick();
	assert.equal(waiting.length, held);
	hold = false;
	waiting[held - 1]();
	assert.ok(await saving);
	assert.equal(e.state.busy, false);
	assert.equal(e.state.file?.path, '/etc/uhttpd-sewr/0123456789abcdef0123456789abcdef.conf');
	form.change(2, 'config', '/etc/d.conf');
	e.follow(form);
	await tick();
	assert.equal(e.state.file?.path, '/etc/d.conf');
});
