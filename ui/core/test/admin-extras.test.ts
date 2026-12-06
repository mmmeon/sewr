import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
	keyOptionsErrors, keyOptionsString, keyOptionsSummary, listenCovers, parseKeyOptions, parseListen, pemErrors, rootCanSignIn, servedFrom, setKeyOptions, sshSettings,
	uploadCert, webSettings,
} from '../src/admin.ts';
import { adminApplyNote } from '../src/apply-notes.ts';
import { AuthorizedKeysList, CertificateActions, optionsErrors, unknownOptionsText } from '../src/views/admin.ts';
import { WEB_CLIENT } from '../src/views/common.ts';
import { Changes } from '../src/changes.ts';
import { FormState } from '../src/form-state.ts';
import { Uci } from '../src/client.ts';
import { router, type Section, uciRouter } from './router.ts';

const ED = 'AAAAC3NzaC1lZDI1NTE5AAAAIGWibj9byW3kP7wCRi9buIH4I4VXQCyPxOH5Y+zjydXG';

test('key options: read as OpenSSH writes them, written as dropbear takes them', () => {
	const o = parseKeyOptions('no-pty,command="echo \\"hi\\"",permitopen="10.0.0.1:22",permitopen="[::1]:*",from="1.2.3.4",No-Port-Forwarding');
	assert.deepEqual(o, { flags: ['no-pty', 'no-port-forwarding'], command: 'echo "hi"', permitopen: ['10.0.0.1:22', '[::1]:*'], unknown: ['from="1.2.3.4"'] });
	// what the plugin wrote for the same (sewr-system set_key_options, harness.uc in the dev container)
	assert.equal(keyOptionsString({ ...o, unknown: [] }), 'no-pty,no-port-forwarding,command="echo \\"hi\\"",permitopen="10.0.0.1:22",permitopen="[::1]:*"');
	assert.equal(keyOptionsString(parseKeyOptions('')), '');
	assert.deepEqual(parseKeyOptions('restrict'), { flags: ['restrict'], command: '', permitopen: [], unknown: [] });
	assert.deepEqual(parseKeyOptions('command=bare').unknown, ['command=bare']); // unquoted: not dropbear's
	assert.match(keyOptionsSummary(o), /^no-pty · no-port-forwarding · runs only: echo "hi" · may forward only to 10\.0\.0\.1:22, \[::1\]:\* · from="1\.2\.3\.4" \(dropbear doesn't take it/);
	assert.match(unknownOptionsText(o)!, /Saving drops it/);
	assert.deepEqual(keyOptionsErrors({ flags: [], command: 'ok', permitopen: ['nas.lan:*', 'x:65535'], unknown: [] }), {});
	assert.match(keyOptionsErrors({ flags: [], command: 'a\tb', permitopen: [], unknown: [] }).command!, /control/);
	assert.match(keyOptionsErrors({ flags: [], command: 'ends\\', permitopen: [], unknown: [] }).command!, /backslash/);
	for (const p of ['x:0', 'x:65536', 'x', '1.2.3.4', 'a b:1', '[zz]:1']) assert.ok(keyOptionsErrors({ flags: [], command: '', permitopen: [p], unknown: [] }).permitopen, p);
});

test('AuthorizedKeysList: a key\'s options edited and saved at once', async () => {
	const sent: any[] = [];
	let keys: any[] = [{ line: 1, type: 'ssh-ed25519', key: ED, comment: 'a', options: 'from="1.2.3.4",no-pty' }];
	const r = router({
		'sewr-system.keys': () => ({ result: [0, { keys, other: 0 }] }),
		'sewr-system.set_key_options': (p: any) => (sent.push(p), keys = [{ ...keys[0], options: p.options }], { result: [0, { lines: 1 }] }),
	});
	const c = new AuthorizedKeysList(r.ubus);
	c.start();
	await c.load();
	c.editOptions(c.state.keys!.keys[0]);
	assert.deepEqual(c.state.options?.options.flags, ['no-pty']);
	c.toggleFlag('no-pty');
	c.toggleFlag('restrict');
	c.setCommand('/usr/bin/backup');
	c.setPermitopen('nope');
	assert.match(optionsErrors(c.state.options!).permitopen!, /host:port/); // typed: shown
	assert.equal(await c.saveOptions(), false);
	assert.equal(sent.length, 0);
	c.setPermitopen(' 10.0.0.2:80   nas.lan:* ');
	assert.equal(await c.saveOptions(), true);
	// from= dropped: dropbear doesn't take it
	assert.deepEqual(sent, [{ key: ED, options: 'restrict,command="/usr/bin/backup",permitopen="10.0.0.2:80",permitopen="nas.lan:*"' }]);
	assert.equal(c.state.options, undefined);
	assert.match(c.state.result!.text, /options of Ed25519 key SHA256:.* set: they apply at its next sign-in/);
	assert.equal(c.state.keys!.keys[0].options, sent[0].options);
	// a refusal is said
	const r2 = router({ 'sewr-system.set_key_options': () => ({ result: [2] }) });
	assert.equal(await setKeyOptions(router({ 'sewr-system.set_key_options': { result: [0, { lines: 2 }] } }).ubus, ED, { flags: [], command: '', permitopen: [], unknown: [] }), 2);
	await assert.rejects(setKeyOptions(r2.ubus, ED, { flags: [], command: '', permitopen: [], unknown: [] }), /doesn't take these options/);
});

const dropbear2: Section[] = [
	{ '.anonymous': true, '.type': 'dropbear', '.name': 'cfg014dd4', enable: '1', PasswordAuth: 'on', RootPasswordAuth: 'on', Port: '22' },
	{ '.anonymous': true, '.type': 'dropbear', '.name': 'cfg024dd4', enable: '1', PasswordAuth: 'off', Port: '2222', Interface: 'wan' },
];
const network: Section[] = [
	{ '.anonymous': false, '.type': 'interface', '.name': 'lan', device: 'br-lan', proto: 'static' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'wan', device: 'eth1', proto: 'dhcp' },
];

async function sshForm(keys: number, dropbear = dropbear2) {
	const r = uciRouter(Date.now, { dropbear, network });
	r.override = c => (c.object === 'sewr-system' && c.method === 'keys'
		? { result: [0, { keys: Array.from({ length: keys }, () => ({ type: 'ssh-ed25519', key: ED })), other: 0 }] } : undefined);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, sshSettings, { changes: new Changes(uci) });
	await form.load();
	return { uci, form };
}

test('SSH servers: added and removed, one port per address, root shut out of every one said', async () => {
	const { form, uci } = await sshForm(0);
	const rows = () => form.state.sections[0].rows;
	const set = (i: number, o: string, v: any, r = 0) => (form.change(i, o, v, r), form.blur(i, o, r));
	assert.equal(rows().length, 2);
	assert.equal(rows()[1].summary, 'on wan only · keys only');
	// the same port on every interface clashes with wan's
	set(0, 'Port', '2222');
	assert.match(rows()[0].errors.Port, /Another SSH server listens on this port/);
	set(0, 'Port', '22');
	// on other interfaces: fine
	set(0, 'Port', '22', 1);
	assert.match(rows()[1].errors.Port ?? '', /Another/); // the first is on every interface
	set(0, 'Interface', 'lan');
	assert.equal(rows()[1].errors.Port, undefined);
	set(0, 'Port', '2222', 1);
	// the first one off: the second takes no password and there are no keys
	set(0, 'enable', '0');
	assert.match(rows()[0].hints.enable, /root can't sign in over SSH at all/);
	set(0, 'enable', '1');
	set(0, 'RootLogin', '0');
	assert.match(rows()[0].hints.RootLogin, /root can't sign in over SSH at all/);
	set(0, 'RootLogin', '1');
	set(0, 'DirectInterface', 'lan');
	assert.match(rows()[0].hints.Interface, /Not used/);
	set(0, 'DirectInterface', '');
	set(0, 'Interface', '');
	// a third
	const i = form.add(0);
	assert.ok(i >= 0);
	set(0, 'Port', '2200', i);
	set(0, 'keyfile', ['/etc/dropbear/extra_key'], i);
	form.remove(0, 1);
	assert.ok(await form.save());
	const staged = (await uci.changes()).dropbear;
	assert.ok(staged.some(([op, , t]) => op === 'add' && t === 'dropbear'), JSON.stringify(staged));
	assert.ok(staged.some(([op, s]) => op === 'remove' && s === 'cfg024dd4'));
	assert.ok(staged.some(([op, , o, v]) => op === 'list-add' && o === 'keyfile' && v === '/etc/dropbear/extra_key') || staged.some(([, , o]) => o === 'keyfile'));
	assert.equal(rootCanSignIn({ enable: '1', PasswordAuth: '0' }, undefined), true); // keys unknown: maybe
	assert.equal(rootCanSignIn({ enable: '1', PasswordAuth: '0' }, 0), false);
});

test('web server: listen addresses as uhttpd takes them, and whether this page\'s is among them', () => {
	assert.deepEqual(parseListen('80'), { port: 80 });
	assert.deepEqual(parseListen('0.0.0.0:443'), { addr: '0.0.0.0', port: 443 });
	assert.deepEqual(parseListen('[::]:80'), { addr: '::', port: 80 });
	for (const bad of ['', '0', '70000', '1.2.3:80', '::1:80', '[x]:80', 'host:80', '1.2.3.4']) assert.equal(parseListen(bad), undefined, bad);
	assert.deepEqual(servedFrom('/ubus', 'https://192.168.1.1/ui/'), { https: true, host: '192.168.1.1', port: 443, path: '/ubus' });
	assert.deepEqual(servedFrom('http://[fd00::1]:8080/ubus'), { https: false, host: 'fd00::1', port: 8080, path: '/ubus' });
	assert.equal(servedFrom('/ubus'), undefined);
	const at = (host: string, port = 80) => ({ host, port });
	assert.ok(listenCovers('0.0.0.0:80', at('192.168.1.1')));
	assert.ok(!listenCovers('0.0.0.0:80', at('fd00::1')));
	assert.ok(listenCovers('[::]:80', at('fd00::1')));
	assert.ok(listenCovers('80', at('fd00::1')));
	assert.ok(listenCovers('0.0.0.0:80', at('router.lan'))); // a name: any address
	assert.ok(listenCovers('192.168.1.1:80', at('192.168.1.1')));
	assert.ok(!listenCovers('192.168.1.1:80', at('192.168.1.2')));
	assert.ok(!listenCovers('0.0.0.0:8080', at('192.168.1.1')));
});

const uhttpd: Section[] = [
	{ '.anonymous': false, '.type': 'uhttpd', '.name': 'main', listen_http: ['0.0.0.0:80', '[::]:80'], listen_https: ['0.0.0.0:443'], redirect_https: '0', cert: '/etc/uhttpd.crt', key: '/etc/uhttpd.key' },
	{ '.anonymous': false, '.type': 'cert', '.name': 'defaults', days: '397', key_type: 'ec', ec_curve: 'P-256', commonname: 'OpenWrt' },
];

async function webForm(served: string, override?: (c: any) => object | undefined) {
	const r = uciRouter(Date.now, { uhttpd });
	if (override) r.override = override;
	(globalThis as any).location = { href: served };
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, webSettings, { changes: new Changes(uci) });
	await form.load();
	delete (globalThis as any).location;
	return { uci, form };
}

test('web server: no address at all refused; this page\'s address taken away, a certificate without its key said', async () => {
	const { form, uci } = await webForm('http://192.168.1.1/ui/');
	const row = () => form.state.sections[0].rows[0];
	const set = (i: number, o: string, v: any, r = 0) => (form.change(i, o, v, r), form.blur(i, o, r));
	assert.deepEqual(form.context, { served: { https: false, host: '192.168.1.1', port: 80, path: '/ubus' }, client: 'web' });
	set(0, 'listen_http', ['[::]:80']);
	assert.match(row().hints.listen_http, /reached the router at http:\/\/192\.168\.1\.1:80: with this, the web server doesn't listen there/);
	set(0, 'listen_http', ['192.168.1.1:80']);
	assert.equal(row().hints.listen_http, undefined);
	set(0, 'listen_http', ['host:80']);
	assert.match(row().errors.listen_http, /host:80.*A port, or an address and port/);
	set(0, 'listen_http', []);
	set(0, 'listen_https', []);
	assert.match(row().errors.listen_http, /At least one HTTP or HTTPS address/);
	set(0, 'listen_http', ['0.0.0.0:80']);
	set(0, 'cert', '/etc/other.crt');
	assert.match(row().hints.key, /change together/);
	set(0, 'key', '/etc/other.key');
	assert.equal(row().hints.key, undefined);
	// the defaults: what px5g gets
	const d = () => form.state.sections[1].rows[0];
	set(1, 'commonname', 'router/x');
	assert.ok(d().errors.commonname);
	set(1, 'commonname', 'router.lan');
	set(1, 'country', 'de');
	assert.ok(d().errors.country);
	set(1, 'country', 'DE');
	set(1, 'state', 'A "quoted" $x');
	assert.ok(d().errors.state);
	set(1, 'state', 'Berlin');
	set(1, 'key_type', 'rsa');
	assert.ok(d().fields.some(f => f.option === 'bits'));
	assert.ok(!d().fields.some(f => f.option === 'ec_curve'));
	assert.ok(await form.save());
	const staged = (await uci.changes()).uhttpd;
	assert.ok(staged.some(([op, s, o, v]) => op === 'set' && s === 'defaults' && o === 'commonname' && v === 'router.lan'));
	assert.ok(staged.some(([op, s, o, v]) => op === 'set' && s === 'main' && o === 'cert' && v === '/etc/other.crt'));
});

test('apply notes: the web server\'s addresses or certificate changed warn; adding an SSH server too', () => {
	const page = { protocol: 'https:', host: '192.168.1.1', pathname: '/ui/' };
	const n = adminApplyNote({ uhttpd: [['set', 'main', 'cert', '/etc/uhttpd-sewr/x.crt']] }, 90, page, WEB_CLIENT)!;
	assert.ok(n.warn);
	assert.match(n.text, /can't reach the router at 192\.168\.1\.1 afterwards .* puts the old ones back after 90 s/);
	assert.ok(adminApplyNote({ dropbear: [['add', 'cfg034dd4', 'dropbear']] }, 90, page, WEB_CLIENT)!.warn);
});

// a made-up key: only its PEM shape is checked here (the certificate,
// fixtures/test-cert.pem, is a real one openssl made for these tests)
const PEM_KEY = `-----BEGIN PRIVATE KEY-----
MIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgZ3l0ZXN0a2V5Zm9y
dGVzdHNvbmx5bm90cmVhbGx5aGVyZaFEA0IABON0JToP8m4FdQZBltEb1wbz6xV3
okVsmNPV5Gn9vWeFZWXPyTGnTGHWLZCGpSwH7RLu+oyYaoCc14xUtfALR1k=
-----END PRIVATE KEY-----
`;

test('uploading a certificate: PEM checked first; the form gets the paths the router answers', async () => {
	const cert = readFileSync(new URL('./fixtures/test-cert.pem', import.meta.url), 'utf8');
	assert.deepEqual(pemErrors(cert, PEM_KEY), {});
	assert.deepEqual(pemErrors(cert + cert, PEM_KEY), {}); // a chain
	assert.match(pemErrors(PEM_KEY, PEM_KEY).cert!, /private key: it goes in the key field/);
	assert.match(pemErrors(cert + 'junk', PEM_KEY).cert!, /Not a PEM certificate/);
	assert.match(pemErrors(cert.replace('MIIBcz', 'AAAAAA'), PEM_KEY).cert!, /doesn't parse/);
	assert.match(pemErrors(cert, PEM_KEY.replace(/PRIVATE KEY/g, 'ENCRYPTED PRIVATE KEY')).key!, /encrypted/);
	assert.match(pemErrors(cert, cert).key!, /That's a certificate/);
	assert.match(pemErrors('', '').cert!, /Choose or paste/);

});

test('CertificateActions: made or uploaded, the web server form\'s files set, to save and apply', async () => {
	const cert = readFileSync(new URL('./fixtures/test-cert.pem', import.meta.url), 'utf8');
	const { form, uci } = await webForm('https://192.168.1.1/');
	const sent: any[] = [];
	const r = router({
		'sewr-system.cert_paths': () => ({ result: [0, { cert: '/etc/uhttpd-sewr/b.crt', key: '/etc/uhttpd-sewr/b.key' }] }),
		'sewr-system.upload_cert': (p: any) => (sent.push(p), p.key.includes('bad') ? { result: [0, { refused: 'key' }] } : { result: [0, { cert: '/etc/uhttpd-sewr/a.crt', key: '/etc/uhttpd-sewr/a.key' }] }),
	});
	const a = new CertificateActions(r.ubus);
	a.start();
	assert.equal(await a.make(form), true);
	const row = () => form.state.sections[0].rows[0];
	assert.deepEqual([row().values.cert, row().values.key], ['/etc/uhttpd-sewr/b.crt', '/etc/uhttpd-sewr/b.key']);
	assert.match(a.state.result!.text, /makes the new certificate .* save the web server's settings and apply\. This page is on HTTPS/);
	a.setCert(cert);
	a.setKey(PEM_KEY);
	assert.equal(await a.upload(form), true);
	assert.deepEqual(sent, [{ cert, key: PEM_KEY }]);
	assert.deepEqual([row().values.cert, row().values.key], ['/etc/uhttpd-sewr/a.crt', '/etc/uhttpd-sewr/a.key']);
	assert.deepEqual([a.state.cert, a.state.key], ['', '']);
	assert.ok(await form.save());
	assert.deepEqual((await uci.changes()).uhttpd, [['set', 'main', 'cert', '/etc/uhttpd-sewr/a.crt'], ['set', 'main', 'key', '/etc/uhttpd-sewr/a.key']]);
	// the router's refusal said
	a.setCert(cert);
	a.setKey(PEM_KEY.replace('MIGHAgEA', 'MIGHbadA'));
	assert.equal(await a.upload(form), false);
	assert.match(a.state.result!.text, /doesn't take this key/);
	await assert.rejects(uploadCert(r.ubus, 'x', 'y'), /Not a PEM certificate/);
});
