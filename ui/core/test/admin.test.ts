import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	AdminError, addKey, keyFingerprint, keyLine, loadCertificate, loadKeys, parseCertificate, parseKeyLine, passwordError, passwordsError,
	PASSWORD_MAX, removeKey, setPassword, sshSettings, webSettings,
} from '../src/admin.ts';
import { adminApplyNote } from '../src/apply-notes.ts';
import {
	AuthorizedKeysList, certificateView, keyDraftView, otherKeyLinesText, PasswordChange, passwordsShown, removeKeyQuestion,
} from '../src/views/admin.ts';
import { TERMINAL_CLIENT, WEB_CLIENT } from '../src/views/common.ts';
import { Changes } from '../src/changes.ts';
import { FormState } from '../src/form-state.ts';
import { toBase64, Uci, type UciChange } from '../src/client.ts';
import { fromBase64, sha256 } from '../src/sha256.ts';
import { denied, endpoint, router, type Section, uciRouter } from './router.ts';

// public keys made with ssh-keygen, with what ssh-keygen -l says of them
const ED = 'AAAAC3NzaC1lZDI1NTE5AAAAIGWibj9byW3kP7wCRi9buIH4I4VXQCyPxOH5Y+zjydXG';
const ED_FP = 'SHA256:Wqmg5Lx+KGE2XIOxcYEzalnaGOqVy9/tU61RAjKsKPg';
const RSA = 'AAAAB3NzaC1yc2EAAAADAQABAAABAQCy0N4edZoiv7DkiqKZZgMgn6QiJXyH1wvHY1BALzSu/EoiC3CjbRfgIlaTJ31aWMpNBETg8B+DeNA7bZpVgxs9q4gqr16TD04rwh0hhLx75IP+FMX22nAFu8SGgDxwnM0z0/qJcSQc8p1e+a0oTokf+kwXOJ05yCc/vH+d/Ez0aWJJWbmdxdLPabDIcCNbVs8VkcZF5QgtGIqMI+h3cFW9euB0reFC+vBO9kGPPcKUFzeWs9+0mmejP2EPeYkAc1TlS8CgEZ/2TCH03OUPssD2ATdxFWpuoibMfD4zREQ8mshgis0/oiy8mC89dZOdpUWra5p7xhACYapvDNoFhN5Z';
const RSA_FP = 'SHA256:gl8zgc/C0lKyCZh8zWHC/eRUfucwfhkS/49gUtT++yk';
const RSA3072 = 'AAAAB3NzaC1yc2EAAAADAQABAAABgQCh50UDuRFWoD/I478XHYISQTSANxgi6DyFeCMnQwVmR9YA1A0GFpcT/AFliCtRh8Z9x9I1Iwa4xu57CSCAdWV1t8l1dMqUl/75vphlbnVhLHDyWkFWnOpd0pejoP04kKMDtzmy8uOubJrAZ8Kjydm3v4bjQFbUmYrLMk8D3InzTKGt6I8hPWHrC1J0Oo8dWbuHWip7dXpt1k4Xg++cbiwzWYke1h/qC5Y+XhmtvK4EHIVsn8bE5gx+5L7/zQBK0/GpfqOI8ggreRkaOYI4PL+wDLa/zBgMxObDPi862+Vl8mY8ZK7g2FO/UTClxpyaQQezCdLTIn7mR1Fgg5l15TfU71UgeXjsagEWQVoyZo9oE+ZaXuw2StKCFKxZAbu7Zues/y6WHbr+qQljHwyLPTZhmFgHGIkE8QhEKbzsPvxfLMWL2weWKThgyDpk1EVVrJy0hJbom7+wOyIhlIEfSjA7wIfjVKwUBHX4qut0KqP+Bpn3ppIcLtEFn6If43tIizE=';
const ECDSA = 'AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBCur3P6YiXJT5+q3Ad/hSn6vETvbM+xTF6xIcVVKDchTWeiV2KcMegjOo9Whu4Qe7b0qXPT33IlEoL7n11njRcY=';
const ECDSA_FP = 'SHA256:FjJhfSxRUXdYD/Y5Qa/43xO+o8KBZ2M/+QL0AwerLxA';

// the dev container's /etc/uhttpd.crt (px5g, DER)
const CERT = 'MIICLTCCAdOgAwIBAgIIX/IKa9LZKR4wCgYIKoZIzj0EAwIwXzELMAkGA1UEBhMCWloxEjAQBgNVBAgMCVNvbWV3aGVyZTEQMA4GA1UEBwwHVW5rbm93bjEYMBYGA1UECgwPT3BlbldydDY3ZmI2MWVkMRAwDgYDVQQDDAdPcGVuV3J0MB4XDTI2MTAxMzAyMTMzMFoXDTI3MTExNDAyMTMzMFowXzELMAkGA1UEBhMCWloxEjAQBgNVBAgMCVNvbWV3aGVyZTEQMA4GA1UEBwwHVW5rbm93bjEYMBYGA1UECgwPT3BlbldydDY3ZmI2MWVkMRAwDgYDVQQDDAdPcGVuV3J0MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEj9h/lvfsjNnYWtaONEMNzUyGyQiX6BzIc43t5MDSGoHbSdqbCQPXFbCzicwWewOmXVHnCX0yrE9npIBzvNXG/aN5MHcwCQYDVR0TBAIwADAdBgNVHQ4EFgQUtoEKFVBj/RYCgqHuFlbjA3OQA6cwHwYDVR0jBBgwFoAUtoEKFVBj/RYCgqHuFlbjA3OQA6cwEgYDVR0RBAswCYIHT3BlbldydDAWBgNVHSUBAf8EDDAKBggrBgEFBQcDATAKBggqhkjOPQQDAgNIADBFAiEAi0UgqDb8wXlXeU+YMDKNp71KfDrORg4rvJLOwa35gQ8CIBrp+6MUcA8sTx+68w/m4A3TAsf60FaGVcrmu4iZeLDy';

const hex = (b: Uint8Array) => [...b].map(x => x.toString(16).padStart(2, '0')).join('');

test('sha256: the FIPS 180-4 examples, and across block boundaries', () => {
	const enc = (s: string) => new TextEncoder().encode(s);
	assert.equal(hex(sha256(enc(''))), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
	assert.equal(hex(sha256(enc('abc'))), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
	assert.equal(hex(sha256(enc('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
	assert.equal(hex(sha256(enc('a'.repeat(1000)))), '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3');
	assert.equal(toBase64(fromBase64('AAEC/w==')!), 'AAEC/w==');
	assert.equal(fromBase64('AAE'), undefined);
	assert.equal(fromBase64('AA!='), undefined);
});

test('passwords: 1–127 bytes, no control characters, typed twice alike', () => {
	assert.equal(passwordError('x'), undefined);
	assert.equal(passwordError('a:b $(reboot) "\' \\ ü ✓'), undefined);
	assert.equal(passwordError('  spaces  '), undefined);
	assert.equal(passwordError('x'.repeat(PASSWORD_MAX)), undefined);
	assert.match(passwordError('')!, /Enter/);
	assert.match(passwordError('x'.repeat(128))!, /at most 127 bytes \(this is 128/);
	assert.match(passwordError('ü'.repeat(64))!, /this is 128/); // 2 bytes each
	assert.equal(passwordError('ü'.repeat(63) + 'x'), undefined);
	for (const p of ['a\nb', 'a\rb', 'tab\there', 'nul\0', 'del\x7f', 'esc\x1b[1m']) assert.match(passwordError(p)!, /control/, JSON.stringify(p));
	assert.deepEqual(passwordsError('secret', 'secret'), {});
	assert.deepEqual(passwordsError('secret', 'Secret'), { again: 'The passwords don\'t match' });
	assert.deepEqual(passwordsError('', ''), { password: 'Enter a password' });
});

test('setPassword: sends it once, says what the router answered', async () => {
	const sent: unknown[] = [];
	const r = router({ 'sewr-system.set_password': (p: any) => (sent.push(p.password), { result: [0, { set: true }] }) });
	await setPassword(r.ubus, 'new pass');
	assert.deepEqual(sent, ['new pass']);
	await assert.rejects(setPassword(r.ubus, 'a\nb'), (e: unknown) => e instanceof AdminError && /control/.test(e.message));
	assert.equal(sent.length, 1); // never sent
	await assert.rejects(setPassword(router({ 'sewr-system.set_password': { result: [9] } }).ubus, 'x'), /failed on the router \(passwd\); the old one still works/);
	await assert.rejects(setPassword(router({ 'sewr-system.set_password': { result: [2] } }).ubus, 'x'), /doesn't take this password/);
	await assert.rejects(setPassword(router({ 'sewr-system.set_password': denied }).ubus, 'x'), (e: any) => e.accessDenied);
	// the old reply isn't taken as set
	await assert.rejects(setPassword(router({ 'sewr-system.set_password': { result: [0, { changed: true }] } }).ubus, 'x'), /didn't say the password changed/);
});

test('keys: fingerprints and sizes as ssh-keygen -l shows them', () => {
	assert.equal(keyFingerprint(ED), ED_FP);
	assert.equal(keyFingerprint(RSA), RSA_FP);
	assert.equal(keyFingerprint(ECDSA), ECDSA_FP);
	const k = parseKeyLine(`ssh-rsa ${RSA} me@laptop`);
	assert.ok(!('error' in k));
	assert.deepEqual(k, { type: 'ssh-rsa', key: RSA, comment: 'me@laptop', fingerprint: RSA_FP, bits: 2048 });
	assert.equal((parseKeyLine(`ssh-rsa ${RSA3072}`) as any).bits, 3072);
	assert.deepEqual(parseKeyLine(`  ssh-ed25519   ${ED}   laptop  ü \n`), { type: 'ssh-ed25519', key: ED, comment: 'laptop  ü', fingerprint: ED_FP });
	assert.deepEqual(parseKeyLine(`ecdsa-sha2-nistp256 ${ECDSA}`), { type: 'ecdsa-sha2-nistp256', key: ECDSA, comment: '', fingerprint: ECDSA_FP });
	assert.equal((parseKeyLine(`ssh-ed25519 ${ED} toString key`) as any).comment, 'toString key');
	assert.equal(keyLine({ type: 'ssh-ed25519', key: ED, comment: '' }), `ssh-ed25519 ${ED}`);
});

test('keys: what isn\'t one key line is said, before anything is sent', () => {
	const err = (s: string) => {
		const k = parseKeyLine(s);
		assert.ok('error' in k, s);
		return k.error;
	};
	assert.match(err(''), /Paste a public key/);
	assert.match(err(`command="touch /tmp/x" ssh-ed25519 ${ED} x`), /options before them/);
	assert.match(err(`no-pty,from="10.0.0.1" ssh-ed25519 ${ED}`), /options before them/);
	assert.match(err(`ssh-ed25519 ${ED} a\nssh-rsa ${RSA} b`), /One key at a time/);
	assert.match(err(`ssh-ed25519 ${ED} a ssh-rsa ${RSA} b`), /two keys on one line/);
	assert.match(err('-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----'), /private key/);
	assert.match(err(`ssh-rsa ${ED}`), /isn't valid/); // the blob names another type
	assert.match(err(`ssh-ed25519 ${ED.slice(0, -4)}`), /isn't valid/);
	assert.match(err('ssh-ed25519 not-base64!'), /isn't valid/);
	assert.match(err(`ssh-dss ${ED}`), /DSA keys aren't taken/);
	assert.match(err('hello world'), /Not a public key/);
	assert.match(err(`constructor ${ED}`), /Not a public key/);
	assert.match(err(`ssh-ed25519 ${ED} tab\there`), /control characters/);
	assert.match(err(`ssh-ed25519 ${ED} ${'x'.repeat(9000)}`), /Too long/);
});

test('keys: listed with fingerprints; added and removed by their base64', async () => {
	const calls: [string, unknown][] = [];
	const r = router({
		'sewr-system.keys': {
			result: [0, {
				keys: [
					{ line: 3, type: 'ssh-ed25519', key: ED, comment: 'with options', options: 'command="echo hi",no-pty' },
					{ line: 5, type: 'ssh-rsa', key: RSA, comment: 'k2@host' },
					{ line: 6, type: 'ssh-rsa', key: ED, comment: 'not what it says' }, // dropped
				],
				other: 2,
			}],
		},
		'sewr-system.add_key': (p: any) => (calls.push(['add', p.line]), { result: [0, p.line.includes(RSA) ? { refused: 'exists' } : { added: true }] }),
		'sewr-system.remove_key': (p: any) => (calls.push(['remove', p.key]), p.key === ED ? { result: [0, { removed: 1 }] } : { result: [4] }),
	});
	const list = await loadKeys(r.ubus);
	assert.equal(list.other, 2);
	assert.deepEqual(list.keys.map(k => [k.line, k.type, k.fingerprint, k.options ?? '', k.bits ?? 0]), [
		[3, 'ssh-ed25519', ED_FP, 'command="echo hi",no-pty', 0],
		[5, 'ssh-rsa', RSA_FP, '', 2048],
	]);
	assert.equal(await addKey(r.ubus, `  ssh-ed25519  ${ED}  laptop \n`), 'added');
	assert.equal(await addKey(r.ubus, `ssh-rsa ${RSA}`), 'exists');
	await assert.rejects(addKey(r.ubus, `no-pty ssh-ed25519 ${ED}`), AdminError);
	assert.equal(await removeKey(r.ubus, ED), 1);
	assert.equal(await removeKey(r.ubus, RSA), 0);
	// normalised before sending; the refused one never went
	assert.deepEqual(calls, [['add', `ssh-ed25519 ${ED} laptop`], ['add', `ssh-rsa ${RSA}`], ['remove', ED], ['remove', RSA]]);
	await assert.rejects(addKey(router({ 'sewr-system.add_key': { result: [2] } }).ubus, `ssh-ed25519 ${ED}`), /doesn't take this key/);
	// a refusal it doesn't know is said as one, not as added
	await assert.rejects(addKey(router({ 'sewr-system.add_key': { result: [0, { refused: 'odd' }] } }).ubus, `ssh-ed25519 ${ED}`), /refused/i);
	await assert.rejects(removeKey(router({ 'sewr-system.remove_key': { result: [9] } }).ubus, ED), /failed on the router; it's as it was/);
});

test('certificate: names and validity from DER; a key or junk is none', async () => {
	const c = parseCertificate(fromBase64(CERT)!)!;
	assert.equal(c.subject, 'C=ZZ, ST=Somewhere, L=Unknown, O=OpenWrt67fb61ed, CN=OpenWrt');
	assert.ok(c.selfSigned);
	assert.equal(c.notBefore?.toISOString(), '2026-10-13T02:13:30.000Z');
	assert.equal(c.notAfter?.toISOString(), '2027-11-14T02:13:30.000Z');
	// an EC private key: SEQUENCE { INTEGER 1, OCTET STRING … }
	assert.equal(parseCertificate(new Uint8Array([0x30, 0x07, 0x02, 0x01, 0x01, 0x04, 0x02, 0xaa, 0xbb])), undefined);
	assert.equal(parseCertificate(new Uint8Array([0x30, 0x82, 0xff])), undefined);
	assert.equal(parseCertificate(new Uint8Array()), undefined);

	const r = router({ 'sewr-system.cert': { result: [0, { https: true, path: '/etc/uhttpd.crt', der: CERT }] } });
	assert.equal((await loadCertificate(r.ubus)).cert?.subject.endsWith('CN=OpenWrt'), true);
	assert.deepEqual(await loadCertificate(router({ 'sewr-system.cert': { result: [0, { https: true, path: '/etc/x', missing: true }] } }).ubus),
		{ https: true, path: '/etc/x', missing: true });
	assert.deepEqual(await loadCertificate(router({ 'sewr-system.cert': { result: [0, { https: false }] } }).ubus), { https: false, missing: false });
});

// /etc/config/dropbear as installed, and the network's interfaces
const dropbear: Section[] = [{ '.anonymous': true, '.type': 'dropbear', '.name': 'cfg014dd4', enable: '1', PasswordAuth: 'on', RootPasswordAuth: 'on', Port: '22' }];
const network: Section[] = [
	{ '.anonymous': false, '.type': 'interface', '.name': 'loopback', device: 'lo', proto: 'static' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'lan', device: 'br-lan', proto: 'static' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'wan', device: 'eth1', proto: 'dhcp' },
];

async function sshForm(keys?: number) {
	const r = uciRouter(Date.now, { dropbear, network });
	r.override = c => (c.object === 'sewr-system' && c.method === 'keys'
		? (keys === undefined ? denied : { result: [0, { keys: Array.from({ length: keys }, () => ({ type: 'ssh-ed25519', key: ED })), other: 0 }] })
		: undefined);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, sshSettings, { changes: new Changes(uci) });
	await form.load();
	return { r, uci, form };
}

test('SSH server: on/off as dropbear writes them, interfaces offered, root\'s password only with passwords', async () => {
	const { form, uci } = await sshForm(0);
	const row = () => form.state.sections[0].rows[0];
	assert.deepEqual(row().values, {
		enable: '1', Port: '22', Interface: '', DirectInterface: '', PasswordAuth: '1', RootPasswordAuth: '1', RootLogin: '1', GatewayPorts: '0', LocalPortForward: '1',
		RemotePortForward: '1', mdns: '1', MaxAuthTries: '3', IdleTimeout: '0', SSHKeepAlive: '300', BannerFile: '', keyfile: [],
	});
	assert.equal(row().title, 'SSH on port 22');
	assert.equal(row().summary, 'on every interface · passwords allowed');
	assert.deepEqual(row().fields.find(f => f.option === 'Interface')?.choices, [['', 'Every interface'], ['lan', 'lan'], ['wan', 'wan']]);

	// no keys: keys only would lock root out of SSH
	form.change(0, 'PasswordAuth', '0');
	assert.ok(!row().fields.some(f => f.option === 'RootPasswordAuth'));
	assert.match(row().hints.PasswordAuth, /No SSH keys are set up/);
	assert.equal(row().summary, 'on every interface · keys only');
	form.change(0, 'PasswordAuth', '1');
	form.change(0, 'RootPasswordAuth', '0');
	assert.match(row().hints.RootPasswordAuth, /No SSH keys/);
	form.change(0, 'Port', '2222');
	form.change(0, 'Interface', 'lan');
	assert.match(row().hints.Port, /ssh -p/);
	assert.ok(await form.save());
	assert.deepEqual((await uci.changes()).dropbear, [
		['set', 'cfg014dd4', 'Port', '2222'],
		['set', 'cfg014dd4', 'Interface', 'lan'],
		['set', 'cfg014dd4', 'RootPasswordAuth', '0'],
	]);
	form.change(0, 'Port', '022');
	assert.equal(form.state.sections[0].rows[0].blocking, true);
});

test('SSH server: with keys, or keys unknown (no access), no lock-out hint', async () => {
	for (const keys of [2, undefined]) {
		const { form } = await sshForm(keys);
		form.change(0, 'PasswordAuth', '0');
		assert.equal(form.state.sections[0].rows[0].hints.PasswordAuth, undefined, String(keys));
	}
});

test('web server: redirect_https, the addresses and the certificate\'s files are written', async () => {
	const uhttpd: Section[] = [{ '.anonymous': false, '.type': 'uhttpd', '.name': 'main', listen_http: ['0.0.0.0:80', '[::]:80'], listen_https: ['0.0.0.0:443'], redirect_https: '0', home: '/www' }];
	const r = uciRouter(Date.now, { uhttpd });
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, webSettings, { changes: new Changes(uci) });
	await form.load();
	const row = () => form.state.sections[0].rows[0];
	assert.deepEqual(row().fields.map(f => [f.option, !!f.readOnly]), [['redirect_https', false], ['listen_http', false], ['listen_https', false], ['cert', false], ['key', false]]);
	form.change(0, 'listen_http', ['0.0.0.0:8080']);
	form.change(0, 'redirect_https', '1');
	assert.deepEqual(row().hints, {});
	assert.ok(await form.save());
	assert.deepEqual((await uci.changes()).uhttpd, [['set', 'main', 'redirect_https', '1'], ['remove', 'main', 'listen_http'], ['list-add', 'main', 'listen_http', '0.0.0.0:8080']]);
	// no https address: nothing is redirected
	form.change(0, 'redirect_https', '0');
	const noTls = uciRouter(Date.now, { uhttpd: [{ ...uhttpd[0], listen_https: undefined }] });
	const f2 = new FormState(new Uci(noTls.ubus), webSettings);
	await f2.load();
	f2.change(0, 'redirect_https', '1');
	assert.match(f2.state.sections[0].rows[0].hints.redirect_https, /no HTTPS address/);
});

test('apply notes: http to https from an http page, SSH changes the page can\'t check', () => {
	const page = { protocol: 'http:', host: '192.168.1.1', pathname: '/ui/' };
	assert.equal(adminApplyNote({ system: [['set', 'cfg01e48a', 'hostname', 'x']] }, 90, page, WEB_CLIENT), undefined);
	const on = adminApplyNote({ uhttpd: [['set', 'main', 'redirect_https', '1']] }, 90, page, WEB_CLIENT)!;
	assert.ok(on.warn);
	assert.match(on.text, /Open https:\/\/192\.168\.1\.1\/ui\/ and sign in there .* within 90 s/);
	const fromHttps = adminApplyNote({ uhttpd: [['set', 'main', 'redirect_https', '1']] }, 90, { ...page, protocol: 'https:' }, WEB_CLIENT)!;
	assert.ok(!fromHttps.warn);
	assert.match(fromHttps.text, /restarts the web server/);
	const ssh = adminApplyNote({ dropbear: [['set', 'cfg014dd4', 'Port', '2222']] }, 90, page, WEB_CLIENT)!;
	assert.ok(ssh.warn);
	assert.match(ssh.text, /check that you can still sign in over SSH/);
	assert.match(adminApplyNote({ dropbear: [['set', 'cfg014dd4', 'BannerFile', '/etc/banner']] }, 90, page, WEB_CLIENT)!.text, /signed-in SSH sessions stay/);
	// the terminal: no page, no browser
	const tui = adminApplyNote({ uhttpd: [['set', 'main', 'redirect_https', '1']] }, 90, { ...page, pathname: '' }, TERMINAL_CLIENT)!.text;
	assert.match(tui, /sewr can't confirm from http any more\. Start sewr with https:\/\/192\.168\.1\.1 \(-k for the router's own certificate\) and sign in there within 90 s/);
	assert.doesNotMatch(tui, /page|browser/);
});

test('apply notes: the last staged change of redirect_https is the one applied', () => {
	const page = { protocol: 'http:', host: '192.168.1.1', pathname: '/ui/' };
	const note = (...uhttpd: UciChange[]) => adminApplyNote({ uhttpd }, 90, page, WEB_CLIENT)!;
	// on, then off again: no redirect
	assert.ok(!note(['set', 'main', 'redirect_https', '1'], ['set', 'main', 'redirect_https', '0']).warn);
	// off, then on: a redirect
	assert.ok(note(['set', 'main', 'redirect_https', '0'], ['set', 'main', 'redirect_https', '1']).warn);
	// on, then the option removed: uhttpd's default is off
	const removed = note(['set', 'main', 'redirect_https', '1'], ['remove', 'main', 'redirect_https']);
	assert.ok(!removed.warn);
	assert.match(removed.text, /restarts the web server/);
});

test('keys: an expired session is the caller\'s to handle', async () => {
	const r = endpoint(() => denied);
	await assert.rejects(loadKeys(r.ubus), (e: any) => e.accessDenied);
});

test('admin view: password errors as shown, a key as pasted, the last key\'s removal, the certificate', () => {
	assert.deepEqual(passwordsShown('', '', false), { password: undefined, again: undefined });
	assert.deepEqual(passwordsShown('', '', true), { password: 'Enter a password' });
	assert.deepEqual(passwordsShown('secret', 'sec', false), { password: undefined, again: undefined }); // the repetition not as long yet
	assert.deepEqual(passwordsShown('secret', 'secreX', false), { password: undefined, again: 'The passwords don\'t match' });
	assert.deepEqual(keyDraftView('', false), {});
	assert.deepEqual(keyDraftView('', true), { error: 'Paste a public key (the line of a .pub file)' });
	assert.deepEqual(keyDraftView(`ssh-ed25519 ${ED} me@laptop`, true), {
		key: parseKeyLine(`ssh-ed25519 ${ED} me@laptop`), preview: `Ed25519 · ${ED_FP} · me@laptop`,
	});
	assert.match(keyDraftView('ssh-ed25519 nope', true).error!, /./);
	assert.equal(keyDraftView('ssh-ed25519 nope', false).error, undefined);
	const two = { keys: [{ key: 'a', comment: '', fingerprint: '' }, { key: 'b', comment: '', fingerprint: '' }], other: 0 } as any;
	assert.equal(removeKeyQuestion(two.keys[0], two).strong, false);
	assert.deepEqual(removeKeyQuestion(two.keys[0], two).asked, { key: 'a', server: 'dropbear', last: false });
	assert.match(removeKeyQuestion(two.keys[0], { ...two, keys: [two.keys[0]] }).detail, /It's the last key: after this, SSH takes only passwords/);
	assert.match(removeKeyQuestion(two.keys[0], { ...two, keys: [two.keys[0]], server: 'openssh' }).detail, /It's the last key: after this, OpenSSH takes only passwords/);
	assert.equal(otherKeyLinesText({ keys: [], other: 0 }), undefined);
	assert.equal(otherKeyLinesText({ keys: [], other: 1 }), 'One other line in the file (comments, or entries this page can\'t read) is kept as it is.');
	assert.deepEqual(certificateView({ https: false }), { text: 'The web server has no HTTPS address.' });
	assert.deepEqual(certificateView({ https: true, path: '/etc/x', missing: true }), { text: 'No certificate in /etc/x yet (uhttpd makes one when it starts with HTTPS on).' });
	const cert = parseCertificate(fromBase64(CERT)!)!;
	const v = certificateView({ https: true, path: '/etc/uhttpd.crt', cert }, Date.parse('2027-11-01T00:00:00Z'));
	assert.ok('facts' in v);
	assert.deepEqual(v.facts.map(([l]) => l), ['Subject', 'Issued by', 'Valid', 'File']);
	// the clients find the validity and the file by name, not by the label (in the UI language)
	assert.deepEqual(v.facts.map(([, , f]) => f), ['subject', 'issuer', 'valid', 'file']);
	assert.equal(v.facts[1][1], 'itself (self-signed: browsers warn until you accept it)');
	assert.deepEqual(v.left, { text: '13 days left', bad: false });
	assert.deepEqual((certificateView({ https: true, cert }, Date.parse('2028-01-01T00:00:00Z')) as any).left, { text: 'expired', bad: true });
});

test('PasswordChange and AuthorizedKeysList: at once, what each did said; the list again after a change', async () => {
	const sent: [string, unknown][] = [];
	let keys = [{ line: 1, type: 'ssh-ed25519', key: ED, comment: 'a' }];
	const r = router({
		'sewr-system.set_password': (p: any) => (sent.push(['password', p.password]), p.password === 'bad' ? { result: [9] } : { result: [0, { set: true }] }),
		'sewr-system.keys': () => ({ result: [0, { keys, other: 0 }] }),
		'sewr-system.add_key': (p: any) => (sent.push(['add', p.line]), keys = [...keys, { line: 2, type: 'ssh-rsa', key: RSA, comment: '' }], { result: [0, { added: true }] }),
		'sewr-system.remove_key': (p: any) => (sent.push(['remove', p.key]), keys = keys.filter(k => k.key !== p.key), { result: [0, { removed: 1 }] }),
	});
	let expired = 0;
	const pw = new PasswordChange(r.ubus, { expired: () => expired++ });
	pw.start();
	const setPw = (a: string, b: string) => (pw.setPassword(a), pw.setAgain(b), pw.submit());
	assert.equal(await setPw('one', 'two'), false); // not alike: nothing sent
	assert.deepEqual(pw.errors(), { again: 'The passwords don\'t match' }); // tried: shown
	assert.equal(await setPw('new one', 'new one'), true);
	assert.deepEqual(pw.state, { password: '', again: '', tried: false, busy: false, result: { ok: true, text: 'Password changed. Use it for the next sign-in here, in LuCI and over SSH.' } });
	assert.equal(await setPw('bad', 'bad'), false);
	assert.equal(pw.state.result?.text, 'Couldn\'t set the password: Setting the password failed on the router (passwd); the old one still works');
	const list = new AuthorizedKeysList(r.ubus, { expired: () => expired++ });
	list.start();
	await list.load();
	assert.equal(list.state.keys?.keys.length, 1);
	list.setText('nonsense');
	list.leave();
	assert.match(list.draft().error!, /./);
	assert.equal(await list.add(), false);
	list.setText(`ssh-rsa ${RSA}`);
	assert.equal(await list.add(), true);
	assert.deepEqual([list.state.text, list.state.tried], ['', false]);
	assert.deepEqual(list.state.result, { ok: true, text: `Added RSA 2048 key ${RSA_FP}. It works for SSH at once.` });
	assert.equal(list.state.keys?.keys.length, 2);
	// asked about the other key, or while there were two: nothing sent, said
	const first = list.state.keys!.keys[0];
	assert.equal(await list.remove(first, removeKeyQuestion(list.state.keys!.keys[1], list.state.keys!).asked), false);
	assert.equal(await list.remove(first, undefined), false);
	assert.equal(await list.remove(first, { ...removeKeyQuestion(first, list.state.keys!).asked, last: true }), false);
	assert.deepEqual(list.state.result, { ok: false, text: 'The keys changed since you were asked: nothing was removed. Ask again.' });
	assert.equal(await list.remove(first, removeKeyQuestion(first, list.state.keys!).asked), true);
	assert.equal(list.state.busy, false);
	assert.deepEqual(list.state.result, { ok: true, text: `Removed Ed25519 key ${ED_FP}.` });
	assert.deepEqual(list.state.keys?.keys.map(k => k.type), ['ssh-rsa']);
	assert.deepEqual(sent.map(([what]) => what), ['password', 'password', 'add', 'remove']);
	r.expired = true;
	assert.equal(await setPw('x1', 'x1'), false);
	assert.equal(expired, 1);
});
