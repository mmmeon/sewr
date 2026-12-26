// The Network settings pages in the terminal, each on its own against
// core's fake router: what each adds to its form (the web screen's, from
// core), an edit saved, and the page's own actions.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { accessKey, ANONYMOUS_SID, CHILDREN, extGuardsNeeds, extListNeeds, type ExtShared, interfacesFormHook, type InterfacesForm, qrMatrix, type Session, ubusAccess } from '@sewr/core';
import { type ReactNode, useState } from 'react';
import { type Section, uciRouter } from '../../core/test/router.ts';
import { runPanel, whileOpen } from '../src/action-panel.tsx';
import { panelFile } from '../src/files.ts';
import { base } from '../src/hooks.ts';
import { type KeyGate, Keys, type Question } from '../src/keys.ts';
import { views } from '../src/pages.ts';
import { Shell } from '../src/shell.tsx';
import { Glyphs } from '../src/ink-text.tsx';
import { qrFromFrame, quietZone, zbar } from './qr-read.ts';
import { KEY, notAscii, styled, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const CTRL_U = '\x15';

const network: Section[] = [
	{ '.anonymous': false, '.type': 'interface', '.name': 'loopback', device: 'lo', proto: 'static', ipaddr: ['127.0.0.1/8'] },
	{ '.anonymous': false, '.type': 'interface', '.name': 'lan', device: 'br-lan', proto: 'static', ipaddr: ['192.168.1.1/24'] },
	{ '.anonymous': false, '.type': 'interface', '.name': 'wan', device: 'eth1', proto: 'dhcp' },
	{ '.anonymous': true, '.type': 'route', '.name': 'cfg0bc0d2', interface: 'lan', target: '10.99.0.0/16', gateway: '192.168.1.2' },
];
const dump = {
	interface: [
		{
			interface: 'lan', up: true, pending: false, autostart: true, uptime: 93, l3_device: 'br-lan', proto: 'static', device: 'br-lan',
			'ipv4-address': [{ address: '192.168.1.1', mask: 24 }], route: [{ target: '10.99.0.0', mask: 16, nexthop: '192.168.1.2', source: '0.0.0.0/0' }],
		},
		{ interface: 'wan', up: false, pending: false, autostart: false, proto: 'dhcp', device: 'eth1', errors: [{ code: 'NO_DEVICE' }] },
	],
};
const firewall: Section[] = [
	{ '.anonymous': true, '.type': 'defaults', '.name': 'cfg01e63d', syn_flood: '1', input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' },
	{ '.anonymous': true, '.type': 'zone', '.name': 'cfg02dc81', name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' },
	{ '.anonymous': true, '.type': 'zone', '.name': 'cfg03dc81', name: 'wan', network: ['wan'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', masq: '1' },
	{ '.anonymous': true, '.type': 'zone', '.name': 'cfg04dc81', name: 'guest', network: 'guest', input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' },
	{ '.anonymous': true, '.type': 'forwarding', '.name': 'cfg05ad58', src: 'lan', dest: 'wan' },
	{ '.anonymous': true, '.type': 'redirect', '.name': 'cfg0a3b4c', name: 'NAS', src: 'wan', src_dport: '443', dest: 'lan', dest_ip: '192.168.1.20', proto: 'tcp', target: 'DNAT' },
];
const dhcp: Section[] = [
	{ '.anonymous': true, '.type': 'dnsmasq', '.name': 'cfg01411c', domain: 'lan', local: '/lan/', rebind_protection: '1' },
	{ '.anonymous': false, '.type': 'dhcp', '.name': 'lan', interface: 'lan', start: '100', limit: '150', leasetime: '12h' },
	{ '.anonymous': false, '.type': 'dhcp', '.name': 'wan', interface: 'wan', ignore: '1' },
	{ '.anonymous': true, '.type': 'host', '.name': 'cfg05fe3b', name: 'nas', mac: ['00:11:22:33:44:55'], ip: '192.168.1.20' },
];
const leaseFile = '1791240000 aa:bb:cc:00:00:01 192.168.1.50 laptop 01:aa\n1791240000 00:11:22:33:44:55 192.168.1.20 nas *\n';
const wireless: Section[] = [
	{ '.anonymous': false, '.type': 'wifi-device', '.name': 'radio0', type: 'mac80211', band: '2g', channel: '1', htmode: 'HE20', country: 'DE' },
	{ '.anonymous': false, '.type': 'wifi-iface', '.name': 'default_radio0', device: 'radio0', network: 'lan', mode: 'ap', ssid: 'OpenWrt', encryption: 'psk2', key: 'correct horse battery' },
];

function setup(configs: Record<string, Section[]>) {
	const r = uciRouter(Date.now, configs);
	for (const c of [ubusAccess('network.interface', 'up'), ubusAccess('network.interface', 'down')]) r.grants.add(accessKey(c));
	r.override = c => (c.object === 'network.interface' && c.method === 'dump' ? { result: [0, dump] }
		: c.object === 'network.interface' ? { result: [0] }
		: c.object === 'file' && c.method === 'read' ? { result: [0, { data: leaseFile }] }
		: undefined);
	return r;
}

// a page on its own, with the shell's keys (questions answered by the test)
function page(path: string, r: ReturnType<typeof setup>, over: Parameters<typeof viewProps>[1] = {}) {
	const View = views[path];
	const asked: Question[] = [];
	const gate: KeyGate = { modal: false, captured: false };
	const node: ReactNode = (
		<Keys.Provider value={{ gate, capture: () => {}, ask: q => (asked.push(q), () => {}) }}>
			<View {...viewProps(r.ubus, { height: 34, ...over })} />
		</Keys.Provider>
	);
	return { t: terminal(node, { columns: 110, rows: 44 }), asked };
}

// down until the cursor's line matches
async function downTo(t: ReturnType<typeof terminal>, line: RegExp) {
	for (let i = 0; i < 60; i++) {
		if (t.frame().split('\n').some(l => l.includes('›') && line.test(l))) return;
		await t.press(KEY.down);
	}
	throw new Error(`the cursor never got to ${line}\n${t.frame()}`);
}

const sets = (r: ReturnType<typeof setup>, config: string) => r.changes(config);

test('DNS: a form only; a local host name added and saved', async () => {
	const r = setup({ dhcp });
	const { t } = page('/dns', r);
	try {
		await t.until('Local host names');
		await downTo(t, /\+ Add a host name/);
		await t.press(KEY.enter);
		await t.until(/›\s+Host name \*/);
		await t.press(KEY.enter);
		await t.type('printer');
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.type('192.168.1.9');
		await t.press(KEY.enter, 's');
		await t.until(f => !f.includes('unsaved edits'));
		assert.deepEqual(sets(r, 'dhcp').filter(([op]) => op !== 'add').map(c => c.slice(2)), [['name', 'printer'], ['ip', '192.168.1.9']]);
	} finally {
		t.unmount();
	}
});

test('Interfaces: the live state in the open row, an action asked first (strong: sewr\'s own connection), the DHCP page opened for its server', async () => {
	const r = setup({ network, firewall, dhcp });
	const opened: [string, Record<string, string> | undefined][] = [];
	const { t, asked } = page('/interfaces', r, { open: (p, q) => opened.push([p, q]) });
	try {
		await t.until(/● lan/);
		await t.press(KEY.enter);
		let f = await t.until(/Up for 1m · 192\.168\.1\.1\/24 · sewr's connection/);
		assert.match(f, /Firewall zone: lan · DHCP server: on/);
		assert.match(f, /\[ Restart \][\s\S]*\[ Stop \][\s\S]*\[ DHCP settings \]/);
		// its firewall zone, staged by Set zone (core's ZoneAssign)
		assert.match(f, /\[ DHCP settings \][\s\S]*\[ Set zone \]/);
		assert.match(f, /Firewall zone\s+lan/);
		await t.press(KEY.down, KEY.enter);
		await t.until(() => asked.length === 1);
		assert.equal(asked[0].yes, 'Restart lan');
		assert.equal(asked[0].strong, true);
		assert.match(asked[0].text, /^Restart lan now\? This happens at once, not when you apply\. sewr reaches the router through lan \(192\.168\.1\.1\)/);
		asked[0].onYes();
		await t.until('Restarted.');
		assert.ok(r.calls.includes('network.interface.down') && r.calls.includes('network.interface.up'));
		await t.press(KEY.down, KEY.down, KEY.enter);
		assert.deepEqual(opened, [['/dhcp', { interface: 'lan' }]]);
		// a stopped interface, with netifd's error in words
		await downTo(t, /▸ ● wan/);
		await t.press(KEY.enter);
		f = await t.until('Down (stopped) · its device isn\'t there');
		assert.match(f, /\[ Start \]/);
	} finally {
		t.unmount();
	}
});

test('Wireless: no radio answering is said; a network\'s SSID changed and saved; no config: nothing to set up', async () => {
	const r = setup({ wireless, network });
	const { t } = page('/wireless/settings', r);
	try {
		await t.until('No radio answered');
		assert.match(t.frame(), /Connected devices: Wireless clients\./);
		await downTo(t, /▸ OpenWrt/);
		await t.press(KEY.enter);
		await downTo(t, /SSID/);
		await t.press(KEY.enter);
		await t.type('-5');
		await t.press(KEY.enter, 's');
		await t.until(f => !f.includes('unsaved edits'));
		assert.deepEqual(sets(r, 'wireless'), [['set', 'default_radio0', 'ssid', 'OpenWrt-5']]);
	} finally {
		t.unmount();
	}
	const none = page('/wireless/settings', setup({ network })).t;
	try {
		const f = await none.until('This router has no /etc/config/wireless');
		// nothing to add a network to
		assert.doesNotMatch(f, /Add a network/);
	} finally {
		none.unmount();
	}
});

test('Routes: the routes netifd has set up below the form; a route\'s metric saved', async () => {
	const r = setup({ network });
	const { t } = page('/routes', r);
	try {
		await t.until('Routes now');
		let f = t.frame();
		assert.match(f, /Target\s+Gateway\s+Interface\s+Metric/);
		assert.match(f, /10\.99\.0\.0\/16\s+192\.168\.1\.2\s+lan \(br-lan\)/);
		await downTo(t, /▸ 10\.99\.0\.0\/16/);
		await t.press(KEY.enter);
		await downTo(t, /Metric/);
		await t.press(KEY.enter);
		await t.type('7');
		await t.press(KEY.enter, 's');
		await t.until(f => !f.includes('unsaved edits'));
		assert.deepEqual(sets(r, 'network'), [['set', 'cfg0bc0d2', 'metric', '7']]);
		// the end: the note below the page
		await t.press(...Array(6).fill('\x1b[6~'));
		f = await t.until('Routes on an interface come and go with it');
		assert.ok(f);
	} finally {
		t.unmount();
	}
});

test('Routes: IP rules in the form; Routing: IPv4\'s rules and other tables', async () => {
	const r = setup({ network: [...network, { '.anonymous': true, '.type': 'rule', '.name': 'cfg11c0d2', src: '10.20.0.0/16', lookup: 'vpn', priority: '100' }] });
	const { t } = page('/routes', r);
	try {
		await t.until(/from 10\.20\.0\.0\/16 → table vpn · priority 100/);
		assert.match(t.frame(), /IPv4 rules/);
	} finally {
		t.unmount();
	}
	r.override = c => (c.object === 'sewr-monitor' && c.method === 'policy' ? {
		result: [0, {
			rules: { text: '0:\tfrom all lookup local\n100:\tfrom 10.20.0.0/16 lookup vpn\n32766:\tfrom all lookup main\n', truncated: false },
			routes: { text: 'default via 10.8.0.1 dev wg0 table vpn proto static\n', truncated: false },
		}],
	} : undefined);
	const { t: routing } = page('/routing', r);
	try {
		const f = await routing.until('Other tables');
		assert.match(f, /Policy routing/);
		assert.match(f, /100\s+from 10\.20\.0\.0\/16 lookup vpn/);
		assert.match(f, /vpn\s+0\.0\.0\.0\/0 \(default\)\s+10\.8\.0\.1\s+wg0/);
	} finally {
		routing.unmount();
	}
});

test('Firewall: tabs (t), and a zone\'s forwardings picked like a list\'s choices', async () => {
	const r = setup({ firewall, network });
	const { t } = page('/firewall', r);
	try {
		let f = await t.until('General settings');
		assert.match(f, /Zones\s+Port forwards\s+Traffic rules\s+NAT/);
		await t.press('t');
		f = await t.until('▸ NAS');
		assert.doesNotMatch(f, /General settings/);
		await t.press('T');
		await t.until('General settings');
		await downTo(t, /▸ lan/);
		assert.match(t.frame(), /lan.*· forwards to wan/);
		await t.press(KEY.enter);
		await downTo(t, /May forward to\s+wan/);
		await t.press(KEY.enter);
		// wan off and on again before either is drawn: still on
		await t.burst(KEY.space, KEY.space);
		await t.type('gue');
		await t.press(KEY.space, KEY.enter);
		await t.until(/May forward to\s+wan, guest/);
		await t.press('s');
		await t.until(f => !f.includes('unsaved edits'));
		assert.deepEqual(sets(r, 'firewall').map(c => c.slice(0, 1).concat(c.slice(2))), [['add', 'forwarding'], ['set', 'src', 'lan'], ['set', 'dest', 'guest']]);
	} finally {
		t.unmount();
	}
});

test('Firewall: renaming a zone takes what names it along (core\'s), and the IP sets\' tab', async () => {
	const r = setup({ firewall, network });
	const { t } = page('/firewall', r);
	try {
		await t.until('General settings');
		await downTo(t, /▸ wan/);
		await t.press(KEY.enter);
		await downTo(t, /Name \*\s+wan/);
		await t.press(KEY.enter, '\x15');
		await t.type('internet');
		await t.press(KEY.enter);
		await t.until(/Name \*\s+internet/);
		await t.press('s');
		await t.until(f => !f.includes('unsaved edits'));
		assert.deepEqual(sets(r, 'firewall').map(c => c.slice(1)), [
			['cfg03dc81', 'name', 'internet'], ['cfg05ad58', 'dest', 'internet'], ['cfg0a3b4c', 'src', 'internet'],
		]);
		// (back past the last tab, Custom rules)
		await t.press('T');
		await t.until('No custom rules.');
		await t.press('T');
		const f = await t.until('No IP sets.');
		assert.match(f, /Add an IP set/);
	} finally {
		t.unmount();
	}
});

test('DHCP: the active leases on the Leases tab, above the static ones; Enter on one makes it a static lease; opened for an interface, its server', async () => {
	const r = setup({ dhcp, network });
	const { t } = page('/dhcp', r);
	try {
		await t.until('DHCP servers');
		// (the leases' tab: the active leases first, then the static ones)
		await t.press('t');
		const tab = await t.until(/Active DHCPv4 leases[^]*Static leases/);
		assert.doesNotMatch(tab, /DHCP servers/);
		await downTo(t, /laptop/);
		let f = await t.until('Active DHCPv4 leases');
		assert.match(f, /laptop\s+192\.168\.1\.50\s+aa:bb:cc:00:00:01\s+.*Make static/);
		assert.match(f, /nas\s+192\.168\.1\.20\s+00:11:22:33:44:55\s+.*Edit static lease/);
		await t.press(KEY.enter);
		// the new row, open, the cursor on its first field
		f = await t.until(/▾ laptop .* new\n›\s+Host name\s+laptop/);
		await t.press('s');
		await t.until(f => !f.includes('unsaved edits'));
		assert.deepEqual(sets(r, 'dhcp').map(c => c.slice(2)).filter(c => c.length), [
			['host'], ['name', 'laptop'], ['mac'], ['mac', 'aa:bb:cc:00:00:01'], ['ip', '192.168.1.50'], ['dns', '1'],
		]);
	} finally {
		t.unmount();
	}
	const server = page('/dhcp', setup({ dhcp, network }), { query: { interface: 'wan' } }).t;
	try {
		await server.until(/▾ wan\s+DHCP off\n›   Turn DHCP off/);
	} finally {
		server.unmount();
	}
});

test('DHCP: DHCPv6 leases (odhcpd\'s), Enter making one a static lease by its DUID; a server set up for an interface that has none', async () => {
	const r = setup({ dhcp, network });
	const base = r.override!;
	r.override = c => (c.object === 'dhcp' && c.method === 'ipv6leases' ? { result: [0, { device: { 'br-lan': { leases: [{
		duid: '000100012c4f7a1b3c22fb112233', iaid: 1, hostname: 'phone', assigned: 419, flags: ['bound'],
		'ipv6-addr': [{ address: 'fd00::1a3', 'preferred-lifetime': 3600, 'valid-lifetime': 7200 }], valid: 7200,
	}] } } }] } : base(c));
	const { t } = page('/dhcp', r);
	try {
		await t.until('DHCP servers');
		await t.press('t');
		await downTo(t, /phone/);
		const f = await t.until('Active DHCPv6 leases');
		assert.match(f, /phone\s+fd00::1a3\s+000100012c4f7a1b3c22fb112233\s+1\s+2h 0m\s+Make static/);
		await t.press(KEY.enter);
		await t.until(/▾ phone .* new\n›\s+Host name\s+phone/);
		await t.press('s');
		await t.until(f => !f.includes('unsaved edits'));
		assert.deepEqual(sets(r, 'dhcp').map(c => c.slice(2)).filter(c => c.length), [
			['host'], ['name', 'phone'], ['duid'], ['duid', '000100012c4f7a1b3c22fb112233'], ['hostid', '01a3'], ['dns', '1'],
		]);
	} finally {
		t.unmount();
	}
	// from the Interfaces page's link: iot has no server, one is set up
	const iot = { '.anonymous': false, '.type': 'interface', '.name': 'iot', device: 'eth2', proto: 'static', ipaddr: ['10.0.7.1/24'] };
	const r2 = setup({ dhcp, network: [...network, iot] });
	const server = page('/dhcp', r2, { query: { interface: 'iot' } }).t;
	try {
		await server.until(/▾ iot\s+10\.0\.7\.100 – 10\.0\.7\.249\s+12h\s+new/);
		await server.press('s');
		await server.until(f => !f.includes('unsaved edits'));
		assert.deepEqual(sets(r2, 'dhcp').map(c => c.slice(1)), [['iot', 'dhcp'], ['iot', 'dhcpv4', 'server'], ['iot', 'interface', 'iot'], ['iot', 'start', '100'], ['iot', 'limit', '150'], ['iot', 'leasetime', '12h']]);
	} finally {
		server.unmount();
	}
});

// WireGuard's package (sewr-app-wireguard) as the router lists it, its
// plugin's answers made up here; the session granted its group
const WIREGUARD = readFileSync(new URL('../../../packages/sewr-app-wireguard/root/usr/share/sewr/ext.d/wireguard.json', import.meta.url), 'utf8');
const EXT_ACCESS = new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true]));
function withWireguard(r: ReturnType<typeof setup>, answer: (method: string, params: any) => object | undefined) {
	for (const m of ['generate_key', 'generate_pair', 'generate_psk', 'get_public_key', 'status', 'parse_conf', 'export_peer']) r.grants.add(accessKey(ubusAccess('wireguard-sewr', m)));
	const base = r.override!;
	r.override = c => (c.object === 'sewr-ext' && c.method === 'list' ? { result: [0, { files: [{ name: 'wireguard.json', key: '1', text: WIREGUARD }], version: 'dev' }] }
		: c.object === 'sewr-ext' && c.method === 'guards' ? { result: [0, { answers: c.params.guards.map(() => true) }] }
		: c.object === 'network' && c.method === 'get_proto_handlers' ? { result: [0, { static: {}, dhcp: {}, wireguard: {} }] }
		: c.object === 'wireguard-sewr' ? answer(c.method, c.params) ?? { result: [8] }
		: base(c));
	return { ext: { list: null, files: new Map(), access: EXT_ACCESS, newer: 'a newer sewr terminal is needed for it' } };
}

test('Interfaces: WireGuard\'s package: a tunnel now under its row, its peers in it (added, a key pair generated); no secret ever on screen', async () => {
	const priv = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=', pub = 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=';
	const peer = 'U7S99xkWlq1jOzuEuYFJ5sUy5Bj3NHRvUz6arl+ut+k=', peerPriv = 'gN65BkIKy1eCE9pP1wdc8ROUtkHLF2PfAqYdO9Z5Y0Y=';
	const psk = 'iAJezVFwoAcpb08Xxc687T4beWzHeRzPUbxzw762Ykc=';
	const made = { private_key: 'BXxwfP9LdmffeN6xQx1F+QcvUHCwqN4EJ1+jX5kxgoc=', public_key: '1Q32VrSR90SRhkl+emghpHvLSo35kNCWninXmF9jVYA=' };
	const r = setup({
		network: [
			...network,
			{ '.anonymous': false, '.type': 'interface', '.name': 'vpn', proto: 'wireguard', private_key: priv, listen_port: '51820', addresses: ['10.0.0.1/24'] },
			{
				'.anonymous': true, '.type': 'wireguard_vpn', '.name': 'cfg0a1234', description: 'Phone', public_key: peer, private_key: peerPriv,
				preshared_key: psk, allowed_ips: ['10.0.0.2/32'],
			},
		],
		firewall, dhcp,
	});
	const status = {
		time: 1793190100, interfaces: [{
			name: 'vpn', public_key: pub, listen_port: 51820, peers: [
				{ public_key: peer, title: 'Phone', endpoint: '192.0.2.7:51820', allowed_ips: ['10.0.0.2/32'], latest_handshake: 1793190000, handshake_age: 100, recent: true, rx: 1234, tx: 5678 },
			],
		}],
	};
	const over = withWireguard(r, m => (m === 'get_public_key' ? { result: [0, { public_key: pub }] }
		: m === 'generate_pair' ? { result: [0, { values: made }] }
		: m === 'status' ? { result: [0, status] } : undefined));
	const { t } = page('/interfaces', r, over);
	const esc = (s: string) => s.replace(/[+/]/g, '\\$&');
	try {
		await t.until(/● vpn · WireGuard VPN · 10\.0\.0\.1\/24 · port 51820/);
		await downTo(t, /▸ ● vpn/);
		await t.press(KEY.enter);
		let f = await t.until(/Phone · Recent handshake: ● yes · Handshake: 100s · Endpoint: 192\.0\.2\.7:51820 · Received: 1\.21/);
		assert.match(f, new RegExp(`Public key: ${esc(pub)} · Listening on: port 51820`));
		assert.match(f, /Peers now/);
		// its fields, the public key worked out by the router; then its peers, a level deeper
		await downTo(t, new RegExp(`Public key\\s+${esc(pub.slice(0, 20))}`));
		await downTo(t, /▸ +Phone · 10\.0\.0\.2\/32/);
		await t.press(KEY.enter);
		await downTo(t, /Preshared key/);
		// a new peer, its key pair generated by the router (G)
		await downTo(t, /\+ Add a peer/);
		await t.press(KEY.enter);
		await t.until(/New peer · new/);
		await downTo(t, /Public key/);
		await t.press('N');
		await t.until(`Peer ${made.public_key.slice(0, 8)}…`);
		await t.press('s');
		await t.until(() => r.changes('network').some(c => c[0] === 'add'));
		assert.deepEqual(r.changes('network').slice(0, 3), [
			['add', 'cfg000001', 'wireguard_vpn'], ['set', 'cfg000001', 'public_key', made.public_key], ['set', 'cfg000001', 'private_key', made.private_key],
		]);
		// no private or preshared key in any frame drawn
		for (const fr of t.frames()) for (const k of [priv, peerPriv, psk, made.private_key]) assert.ok(!fr.includes(k), `${k.slice(0, 6)}… on screen`);
	} finally {
		t.unmount();
	}
});

test('a panel\'s file: a FIFO is refused, without waiting for a writer', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'sewr-fifo-'));
	try {
		execFileSync('mkfifo', [join(dir, 'f')]);
		await assert.rejects(panelFile(join(dir, 'f')), /isn't a regular file/);
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test('a panel\'s button: closed or pressed again during the file read, no call; during the call, nothing patched; a save\'s word for a gone panel dropped', async () => {
	const typed: string[] = [], said: any[] = [];
	let press = 1, calls = 0;
	const panels = { type: (_k: string, _n: string, x: string) => typed.push(x), view: () => ({ press, said: [] }) } as any;
	const v = { press: 1, action: { reply: 'fill', fields: [{ name: 'text', type: 'textarea' }] } } as any;
	const go = async () => void calls++;
	let done!: (s: string) => void;
	const reading = runPanel(panels, 'k', v, { text: '/x' }, go, p => said.push(p), () => new Promise(res => (done = res)));
	press = 2;
	done('key material');
	await reading;
	assert.deepEqual([typed, calls, said], [[], 0, []]);
	press = 1;
	await runPanel(panels, 'k', v, { text: '/x' }, async () => {
		calls++;
		press = 2;
	}, p => said.push(p), async () => 'text');
	assert.deepEqual([typed, calls, said], [['text'], 1, []]);
	press = 1;
	await runPanel(panels, 'k', v, { text: '/x' }, go, p => said.push(p), async () => 'text');
	assert.deepEqual([...said], [{ paths: {} }]);
	said.length = 0;
	await runPanel(panels, 'k', v, { text: '/x' }, go, p => said.push(p), async () => { throw new Error('no file'); });
	assert.deepEqual([...said], [{ said: { text: 'no file', error: true } }]);
	said.length = 0;
	// a fill the router refused keeps the paths
	const refused = { ...panels, view: () => ({ press: 1, said: [{ text: 'No', error: true }] }) };
	await runPanel(refused, 'k', v, { text: '/x' }, go, p => said.push(p), async () => 'text');
	assert.deepEqual([...said], []);
	const word = whileOpen(panels, 'k', 1, p => said.push(p));
	word({ said: { text: 'Saved.' } });
	press = 2;
	word({ said: { text: 'Saved.' } });
	assert.equal(said.length, 1);
});

test('Interfaces: a panel\'s row removed: the panel and what the terminal kept of it go; Export again draws no QR code unasked', async () => {
	const priv = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=', pub = 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=';
	const peer = 'U7S99xkWlq1jOzuEuYFJ5sUy5Bj3NHRvUz6arl+ut+k=';
	const r = setup({
		network: [
			...network,
			{ '.anonymous': false, '.type': 'interface', '.name': 'vpn', proto: 'wireguard', private_key: priv, listen_port: '51820' },
			{ '.anonymous': true, '.type': 'wireguard_vpn', '.name': 'cfg0a1234', description: 'Phone', public_key: peer, allowed_ips: ['10.0.0.2/32'] },
		],
		firewall, dhcp,
	});
	const over = withWireguard(r, m => (m === 'get_public_key' ? { result: [0, { public_key: pub }] } : m === 'export_peer' ? { result: [0, { text: `[Interface]\nPrivateKey = ${priv}\n`, name: 'vpn-Phone.conf' }] } : undefined));
	const { t } = page('/interfaces', r, { host: 'vpn.example.net', ...over });
	const exported = async () => {
		await seek(t, /\[ Export configuration… \]/);
		await t.press(KEY.enter);
		await t.until(/This holds a private key/);
		await seek(t, /\[ Export configuration \]/);
		await t.press(KEY.enter);
		await t.until(/\[ Show the QR code \]|\[ Hide the QR code \]/);
	};
	try {
		await t.until(/● vpn · WireGuard VPN/);
		await seek(t, /▸ ● vpn/);
		await t.press(KEY.enter);
		await seek(t, /▸ +Phone/);
		await t.press(KEY.enter);
		await exported();
		await seek(t, /\[ Show the QR code \]/);
		await t.press(KEY.enter);
		await t.until(/[▀▄█]{7}/);
		await seek(t, /[▸▾] +Phone/);
		await t.press('d');
		await t.until(() => !/Hide the QR code/.test(t.frame()));
		await t.press('d');
		await t.until(/\[ Export configuration… \]/);
		await exported();
		assert.match(t.frame(), /Show the QR code/);
		assert.doesNotMatch(t.frame(), /[▀▄█]{7}/);
	} finally {
		t.unmount();
	}
});

test('the shell: the list\'s check failing leaves none, as on the web, so a screen isn\'t left waiting for it', async () => {
	const r = setup({ network, firewall, dhcp });
	const base = r.override!;
	r.override = c => {
		if (c.object === 'session' && c.method === 'access') return { result: [0, { access: true }] };
		if (c.object === 'system' && c.method === 'board') return { result: [0, { hostname: 'x', model: 'y', release: { version: '1' } }] };
		if (c.object === 'sewr-ext' && c.method === 'list') return { result: [0, { files: [{ name: 'wireguard.json', key: '1', text: WIREGUARD }], version: 'dev' }] };
		if (c.object === 'sewr-ext' && c.method === 'guards') throw new Error('the router went away');
		return base(c);
	};
	const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 110, rows: 44 });
	try {
		await t.until(/Status\s+Network\s+System/);
		await new Promise(res => setTimeout(res, 100));
		// down the page list, a page at a time, to Interfaces
		await t.press(KEY.tab);
		for (let i = 0; i < 12 && !t.frame().includes('Bridges'); i++) {
			await t.press('g');
			await t.until('choose');
			await t.press(KEY.down, KEY.enter);
			await new Promise(res => setTimeout(res, 30));
		}
		await t.until('Bridges');
		await t.until(() => r.requests.some(q => q.includes('sewr-ext.list') && q.includes('network.get_proto_handlers')));
	} finally {
		t.unmount();
	}
});

// The screen's own hook, the shell's list given when the test says, the
// router's own list answering as given
const useInterfacesForm = interfacesFormHook(base);
async function screen(reply: (() => object) | undefined = undefined) {
	const r = setup({
		network: [
			...network,
			{ '.anonymous': false, '.type': 'interface', '.name': 'vpn', proto: 'wireguard', private_key: 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=' },
			{ '.anonymous': true, '.type': 'wireguard_vpn', '.name': 'cfg0a1234', public_key: 'U7S99xkWlq1jOzuEuYFJ5sUy5Bj3NHRvUz6arl+ut+k=' },
			{ '.anonymous': true, '.type': 'wireguard_vpn', '.name': 'cfg0b1234', public_key: 'VfcRqn+9OoXpSfGIlKBqLn14CnboWc5laACxt8BuUrM=' },
		],
		firewall, dhcp,
	});
	withWireguard(r, () => undefined);
	const answers = r.override!;
	r.override = c => (reply && c.object === 'sewr-ext' && c.method === 'list' ? reply() : answers(c));
	const none: ExtShared = { list: undefined, files: new Map(), access: EXT_ACCESS, newer: '' };
	const form: { now?: InterfacesForm['form'] } = {};
	let give!: (e: ExtShared) => void;
	const Probe = () => {
		const [ext, setExt] = useState(none);
		give = setExt;
		form.now = useInterfacesForm(viewProps(r.ubus, { ext })).form;
		return null;
	};
	const t = terminal(<Probe />, { columns: 80, rows: 10 });
	const f = () => form.now!;
	await t.until(() => !!f().state.sections[0]?.rows.length);
	const rows = (i: number) => f().state.sections[i].rows;
	const row = (name: string) => rows(0).findIndex(x => x.name === name);
	return { t, f, r, give: () => give({ ...none, list: null }), row, peers: () => rows(CHILDREN).map(x => [x.name, x.removed]) };
}
const removed = (r: ReturnType<typeof setup>) => r.changes('network').filter(c => c[0] === 'remove').map(c => c[1]).sort();
const failing = () => {
	throw new Error('the router went away');
};

// settled: the shell's list is none; asked: the screen's own check has
// taken this answer before the removal
for (const [what, reply, settled, asked] of [
	['the list not there at all', undefined, false, false],
	['none after a blip', undefined, true, false],
	['an answer that is an error', () => ({ result: [0, { files: [], error: 'ext.d is not root-owned' }] }), true, true],
	['a batch rejected', failing, true, true],
] as const)
	test(`Interfaces: a tunnel removed with ${what}: it and its peers staged, at once, nothing refused`, async () => {
		const { t, f, r, give, row } = await screen(reply);
		try {
			if (settled) give();
			await new Promise(res => setTimeout(res, 20));
			if (asked) {
				await f().load();
				assert.ok(r.calls.includes('sewr-ext.list'));
			}
			f().remove(0, row('vpn'));
			assert.equal(await f().save(), true);
			assert.equal(f().state.saveError, undefined);
			assert.deepEqual(removed(r), ['cfg0a1234', 'cfg0b1234', 'vpn']);
			assert.equal(f().state.dirty, false);
		} finally {
			t.unmount();
		}
	});

test('Interfaces: a plain edit saves with the list not there', async () => {
	const { t, f, r, row } = await screen();
	try {
		f().change(0, 'auto', '0', row('lan'));
		assert.equal(await f().save(), true);
		assert.deepEqual(removed(r), []);
	} finally {
		t.unmount();
	}
});

test('Interfaces: a removal undone brings the peers back; after a Discard, one removed on purpose stays removed', async () => {
	const { t, f, r, row, peers } = await screen();
	try {
		f().remove(0, row('vpn'));
		assert.deepEqual(peers(), [['cfg0a1234', true], ['cfg0b1234', true]]);
		f().restore(0, row('vpn'));
		assert.deepEqual(peers(), [['cfg0a1234', false], ['cfg0b1234', false]]);
		f().remove(0, row('vpn'));
		f().reset();
		f().remove(CHILDREN, 0);
		f().remove(0, row('vpn'));
		f().restore(0, row('vpn'));
		assert.deepEqual(peers(), [['cfg0a1234', true], ['cfg0b1234', false]]);
		assert.equal(await f().save(), true);
		assert.deepEqual(removed(r), ['cfg0a1234']);
	} finally {
		t.unmount();
	}
});

test('Interfaces: a read-only session edits a panel\'s fields: they\'re the panel\'s, not the settings\'', async () => {
	const priv = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=', pub = 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=';
	const r = setup({
		network: [
			...network,
			{ '.anonymous': false, '.type': 'interface', '.name': 'vpn', proto: 'wireguard', private_key: priv, listen_port: '51820' },
			{ '.anonymous': true, '.type': 'wireguard_vpn', '.name': 'cfg0a1234', description: 'Phone', public_key: 'U7S99xkWlq1jOzuEuYFJ5sUy5Bj3NHRvUz6arl+ut+k=', allowed_ips: ['10.0.0.2/32'] },
		],
		firewall, dhcp,
	});
	const over = withWireguard(r, m => (m === 'get_public_key' ? { result: [0, { public_key: pub }] } : m === 'export_peer' ? { result: [0, { text: '[Interface]\n', name: 'vpn-Phone.conf' }] } : undefined));
	const { t } = page('/interfaces', r, { host: 'vpn.example.net', writable: false, ...over });
	try {
		await t.until(/● vpn · WireGuard VPN/);
		await seek(t, /▸ ● vpn/);
		await t.press(KEY.enter);
		await seek(t, /▸ +Phone/);
		await t.press(KEY.enter);
		await seek(t, /\[ Export configuration… \]/);
		await t.press(KEY.enter);
		await seek(t, /\[ Export configuration \]/);
		await t.press(KEY.enter);
		await t.until(/Save to/);
		await seek(t, /Save to/);
		await t.press(KEY.enter, CTRL_U, '/tmp/x.conf', KEY.enter);
		await t.until(/Save to\s+\/tmp\/x\.conf/);
	} finally {
		t.unmount();
	}
});

test('Interfaces: a Replace asked for a panel since closed writes nothing, and isn\'t said on the new one', async () => {
	const priv = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=', pub = 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=';
	const r = setup({
		network: [
			...network,
			{ '.anonymous': false, '.type': 'interface', '.name': 'vpn', proto: 'wireguard', private_key: priv, listen_port: '51820' },
			{ '.anonymous': true, '.type': 'wireguard_vpn', '.name': 'cfg0a1234', description: 'Phone', public_key: 'U7S99xkWlq1jOzuEuYFJ5sUy5Bj3NHRvUz6arl+ut+k=', allowed_ips: ['10.0.0.2/32'] },
		],
		firewall, dhcp,
	});
	const over = withWireguard(r, m => (m === 'get_public_key' ? { result: [0, { public_key: pub }] } : m === 'export_peer' ? { result: [0, { text: '[Interface]\n', name: 'vpn-Phone.conf' }] } : undefined));
	const dir = mkdtempSync(join(tmpdir(), 'sewr-wg-'));
	const to = join(dir, 'there.conf');
	writeFileSync(to, 'old');
	const { t, asked } = page('/interfaces', r, { host: 'vpn.example.net', ...over });
	const exported = async () => {
		await seek(t, /\[ Export configuration… \]/);
		await t.press(KEY.enter);
		await t.until(/This holds a private key/);
		await seek(t, /\[ Export configuration \]/);
		await t.press(KEY.enter);
		await t.until(/Save to/);
	};
	try {
		await t.until(/● vpn · WireGuard VPN/);
		await seek(t, /▸ ● vpn/);
		await t.press(KEY.enter);
		await seek(t, /▸ +Phone/);
		await t.press(KEY.enter);
		await exported();
		await seek(t, /Save to/);
		await t.press(KEY.enter, CTRL_U, to, KEY.enter);
		await seek(t, /\[ Save vpn-Phone\.conf \]/);
		await t.press(KEY.enter);
		await t.until(() => asked.length > 0);
		await seek(t, /\[ Close export configuration \]/);
		await t.press(KEY.enter);
		await exported();
		asked.at(-1)!.onYes!();
		await new Promise(res => setTimeout(res, 30));
		assert.equal(readFileSync(to, 'utf8'), 'old', 'the panel it was asked for is gone');
		assert.doesNotMatch(t.frame(), /Saved to/);
	} finally {
		t.unmount();
		rmSync(dir, { recursive: true });
	}
});

// a package that adds a protocol (core's fixture, as installed in ext.d),
// and one with what this terminal doesn't know yet
const GRE = readFileSync(new URL('../../core/test/fixtures/gre.json', import.meta.url), 'utf8');
const LATER = JSON.stringify({ sewr: 2, id: 'later', contribute: [{ slot: 'interfaces.proto', proto: 'later', label: 'Later', device: 'shared' }] });

test('Interfaces: a package\'s protocol found by the page\'s own check (listed since sign-in): its row and fields, edited and saved; one left out said', async () => {
	const r = setup({
		network: [...network, { '.anonymous': false, '.type': 'interface', '.name': 'tun', proto: 'gre', ipaddr: '203.0.113.2', peeraddr: '198.51.100.9' }],
		firewall, dhcp,
	});
	const base = r.override!;
	r.override = c => (c.object === 'sewr-ext' && c.method === 'list'
		? { result: [0, { files: [{ name: 'gre.json', key: '1', text: GRE }, { name: 'later.json', key: '1', text: LATER }], version: 'dev' }] }
		: c.object === 'sewr-ext' && c.method === 'guards' ? { result: [0, { answers: c.params.guards.map(() => true) }] }
		: c.object === 'network' && c.method === 'get_proto_handlers' ? { result: [0, { static: {}, dhcp: {}, gre: {} }] }
		: base(c));
	// the shell's list had none (the package came over SSH since)
	const access = new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true]));
	const { t } = page('/interfaces', r, { ext: { list: null, files: new Map(), access, newer: 'a newer sewr terminal is needed for it' } });
	try {
		let f = await t.until(/● tun · GRE tunnel · 198\.51\.100\.9/);
		assert.match(f, /An addition from \/usr\/share\/sewr\/ext\.d\/later\.json isn't shown: contribute\[0\]\.device: unknown device\s“shared”: a newer sewr terminal is needed for\s+it\./);
		// the list in the form's context request, the guards once more (a text new to it)
		assert.ok(r.requests.some(q => q.includes('sewr-ext.list') && q.includes('network.get_proto_handlers')));
		assert.deepEqual(r.requests.filter(q => q.includes('sewr-ext.guards')).length, 2);
		await downTo(t, /▸ ● tun/);
		await t.press(KEY.enter);
		f = await t.until(/Remote address \*/);
		assert.match(f, /Local address\s+203\.0\.113\.2/);
		assert.ok(!/Device/.test(f.slice(f.indexOf('● tun'), f.indexOf('+ Add an interface'))), 'it makes its own device');
		await downTo(t, /Remote address/);
		await t.press(KEY.enter, CTRL_U, '198.51.100.20', KEY.enter, 's');
		await t.until(() => r.changes('network').length > 0);
		assert.deepEqual(r.changes('network'), [['set', 'tun', 'peeraddr', '198.51.100.20']]);
	} finally {
		t.unmount();
	}
});

// a package that adds to a Wi-Fi network (core's fixture, as installed in
// ext.d), and what the build has
const ROAMING = readFileSync(new URL('../../core/test/fixtures/wifi-roaming.json', import.meta.url), 'utf8');

test('Wireless: the build\'s answers and a package\'s part found by the page\'s own check, in its request: SAE gone from the choices, the package\'s field edited and saved', async () => {
	const nets = [...wireless, { '.anonymous': false, '.type': 'wifi-iface', '.name': 'guest', device: 'radio0', mode: 'ap', ssid: 'Saved', encryption: 'sae', key: 'correct horse battery', ieee80211k: '1' }];
	const r = setup({ wireless: nets, network });
	const base = r.override!;
	r.override = c => (c.object === 'sewr-ext' && c.method === 'list'
		? { result: [0, { files: [{ name: 'wifi-roaming.json', key: '1', text: ROAMING }, { name: 'later.json', key: '1', text: JSON.stringify({ sewr: 2, id: 'later', guards: { g: { file: '/usr/bin/x' } }, contribute: [{ slot: 'section.fields', when: ['g'], screen: 'dhcp.pools' }] }) }], version: 'dev' }] }
		: c.object === 'sewr-ext' && c.method === 'guards' ? { result: [0, { answers: c.params.guards.map((g: { kind: string; value: string }) => (g.kind === 'feature' ? !/sae|11r/.test(g.value) : true)) }] }
		: base(c));
	const access = new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true]));
	const { t } = page('/wireless/settings', r, { ext: { list: null, files: new Map(), access, newer: 'a newer sewr terminal is needed for it' } });
	try {
		let f = await t.until(/An addition from \/usr\/share\/sewr\/ext\.d\/later\.json isn't shown: contribute\[0\]\.screen: unknown\s+catalogue\s+entry\s+“dhcp\.pools”/);
		// the list and the features in the context's first request
		assert.ok(r.requests.some(q => q.includes('sewr-ext.list') && q.includes('sewr-ext.guards') && q.includes('uci.get')));
		// its saved encryption stays, with its summary
		assert.match(f, /Saved · radio0 · WPA3/);
		await downTo(t, /▸ OpenWrt/);
		await t.press(KEY.enter);
		f = await t.until(/Neighbour reports/);
		assert.ok(!/Fast roaming/.test(f), 'the build has no 802.11r');
		await seek(t, /Encryption/);
		await t.press(KEY.enter);
		f = await t.until(/WPA2-PSK \(strong/);
		assert.ok(!/WPA3-SAE/.test(f), f);
		await t.press(KEY.escape);
		await seek(t, /Neighbour reports/);
		await t.press(KEY.enter, 's');
		await t.until(() => r.changes('wireless').length > 0);
		assert.deepEqual(r.changes('wireless'), [['set', 'default_radio0', 'ieee80211k', '1']]);
	} finally {
		t.unmount();
	}
});

test('Wireless: opened before the sign-in\'s answers are in: the build\'s features are its own to ask, the list waits', async () => {
	const r = setup({ wireless, network });
	const base = r.override!;
	r.override = c => (c.object === 'sewr-ext' && c.method === 'guards' ? { result: [0, { answers: c.params.guards.map((g: { value: string }) => !/hostapd:sae/.test(g.value)) }] } : base(c));
	const { t } = page('/wireless/settings', r, { ext: { list: undefined, files: new Map(), access: new Map(), newer: 'n' } });
	try {
		await t.until(/OpenWrt · radio0/);
		await downTo(t, /▸ OpenWrt/);
		await t.press(KEY.enter);
		await t.until(/Encryption/);
		await seek(t, /Encryption/);
		await t.press(KEY.enter);
		const f = await t.until(/WPA2-PSK \(strong/);
		assert.ok(!/WPA3-SAE/.test(f), f);
		assert.ok(!r.calls.includes('sewr-ext.list'));
	} finally {
		t.unmount();
	}
});

test('Wireless: what the router has that isn\'t plain text is never drawn, in a field or a choice', async () => {
	const esc = 'a\u001b[77;7Hb';
	const r = setup({ wireless: [wireless[0], { ...wireless[1], encryption: esc, nasid: esc, auth_server: [esc], ieee80211r: '1' }, { '.anonymous': false, '.type': 'wifi-iface', '.name': 'e', device: 'radio0', mode: 'ap', ssid: 'Ent', encryption: 'wpa2', nasid: esc, auth_server: [esc] }], network });
	const { t } = page('/wireless/settings', r);
	try {
		await t.until(/\(not plain text\)/);
		await downTo(t, /▸ .*Ent/);
		await t.press(KEY.enter);
		const f = await t.until(/NAS identifier/);
		assert.match(f, /RADIUS server\s+\(not plain text\)/);
		assert.match(f, /NAS identifier\s+\(not plain text\)/);
		assert.ok(!t.raw().includes('\u001b[77;7H'));
		await seek(t, /NAS identifier/);
		await t.press(KEY.enter);
		await t.until(/NAS identifier\s+•/);
		assert.ok(!t.raw().includes('\u001b[77;7H'));
		await t.press(KEY.escape);
		await seek(t, /RADIUS server/);
		await t.press(KEY.enter);
		await t.until(/\+ add/);
		assert.ok(!t.raw().includes('\u001b[77;7H'));
		assert.match(t.frame().slice(t.frame().indexOf('RADIUS server')), /\n\s+\(not plain text\)/);
	} finally {
		t.unmount();
	}
});

test('Wireless: joiners in a name are text (a Persian SSID, an emoji sequence), bidi overrides and control characters aren\'t', async () => {
	const persian = 'می\u200cخواهم', family = '👩\u200d💻';
	const r = setup({ wireless: [wireless[0], { ...wireless[1], ssid: persian, nasid: family, encryption: 'wpa2', auth_server: ['x'] }, { ...wireless[1], '.name': 'b', ssid: 'Bad', encryption: 'wpa2', nasid: 'a\u202eb' }], network });
	const { t } = page('/wireless/settings', r);
	try {
		await downTo(t, /▸ .*WPA2-EAP/);
		await t.press(KEY.enter);
		const f = await t.until(/Network name/);
		assert.ok(f.includes(persian), 'the name');
		assert.ok(f.includes(family), 'a field with one');
		await seek(t, /Network name/);
		await t.press(KEY.enter);
		await t.press(KEY.left);
		assert.ok(t.frame().includes('خواهم'), 'typed in the clear');
		assert.ok(!/•••/.test(t.frame().split('\n').find(l => l.includes('Network name'))!));
		await t.press(KEY.escape);
		await seek(t, /▸ Bad/);
		await t.press(KEY.enter);
		await t.until(/NAS identifier\s+\(not plain text\)/);
		assert.ok(!t.raw().includes('\u202e'));
	} finally {
		t.unmount();
	}
});

// down, then up, until the cursor's line matches
async function seek(t: ReturnType<typeof terminal>, line: RegExp) {
	for (let i = 0; i < 160; i++) {
		if (t.frame().split('\n').some(l => l.includes('›') && line.test(l))) return;
		await t.press(i < 80 ? KEY.down : KEY.up);
	}
	throw new Error(`the cursor never got to ${line}\n${t.frame()}`);
}

test('Interfaces: WireGuard\'s Export: its text saved to a file (owner only), never through a link, drawn as a QR code when asked, never as text; a .conf imported from a file', async () => {
	const priv = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=', pub = 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=';
	const peer = 'U7S99xkWlq1jOzuEuYFJ5sUy5Bj3NHRvUz6arl+ut+k=', peerPriv = 'gN65BkIKy1eCE9pP1wdc8ROUtkHLF2PfAqYdO9Z5Y0Y=';
	const other = 'VfcRqn+9OoXpSfGIlKBqLn14CnboWc5laACxt8BuUrM=';
	const r = setup({
		network: [
			...network,
			{ '.anonymous': false, '.type': 'interface', '.name': 'vpn', proto: 'wireguard', private_key: priv, listen_port: '51820' },
			{ '.anonymous': true, '.type': 'wireguard_vpn', '.name': 'cfg0a1234', description: 'Phone', public_key: peer, private_key: peerPriv, allowed_ips: ['10.0.0.2/32'] },
		],
		firewall, dhcp,
	});
	const conf = `[Interface]\nPrivateKey = ${peerPriv}\nAddress = 10.0.0.2/32\n\n[Peer]\nPublicKey = ${pub}\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = vpn.example.net:51820\n`;
	const asked: any[] = [];
	const over = withWireguard(r, (m, p) => {
		if (m === 'get_public_key') return { result: [0, { public_key: pub }] };
		if (m === 'export_peer') return asked.push(p), { result: [0, { text: conf, name: 'vpn-Phone.conf' }] };
		if (m === 'parse_conf') return asked.push(p), {
			result: [0, {
				values: { private_key: priv, listen_port: '51821' }, children: [{ public_key: other, allowed_ips: ['10.0.0.7/32'], route_allowed_ips: '1' }],
				notes: ['Line 4: PostUp left out (wg-quick runs it; netifd doesn\'t).'],
			}],
		};
		return undefined;
	});
	const dir = mkdtempSync(join(tmpdir(), 'sewr-wg-'));
	const { t } = page('/interfaces', r, { host: 'vpn.example.net', ...over });
	try {
		await t.until(/● vpn · WireGuard VPN/);
		await seek(t, /▸ ● vpn/);
		await t.press(KEY.enter);
		await seek(t, /▸ +Phone/);
		await t.press(KEY.enter);
		await seek(t, /\[ Export configuration… \]/);
		await t.press(KEY.enter);
		await t.until(/This holds a private key/);
		// its fields: the router's address as the terminal reaches it, the peer's allowed IPs
		await seek(t, /Router's address for the peer\s+vpn\.example\.net/);
		await seek(t, /The peer's addresses\s+10\.0\.0\.2\/32/);
		await seek(t, /\[ Export configuration \]/);
		await t.press(KEY.enter);
		await t.until(/Save to\s+\.\/vpn-Phone\.conf/);
		assert.deepEqual(asked.at(-1), { interface: 'vpn', public_key: peer, endpoint: 'vpn.example.net', addresses: ['10.0.0.2/32'], dns: [], allowed: ['0.0.0.0/0', '::/0'] });
		await seek(t, /Save to\s+\.\/vpn-Phone\.conf/);
		const to = join(dir, 'phone.conf');
		await t.press(KEY.enter, CTRL_U, to, KEY.enter);
		await seek(t, /\[ Save vpn-Phone\.conf \]/);
		await t.press(KEY.enter);
		await t.until(`Saved to ${to} (readable by you only).`);
		assert.equal(statSync(to).mode & 0o777, 0o600);
		assert.equal(readFileSync(to, 'utf8'), conf);
		// a symlink isn't followed: refused, its target untouched
		const link = join(dir, 'link.conf'), target = join(dir, 'target');
		writeFileSync(target, 'keep');
		symlinkSync(target, link);
		await seek(t, /Save to/);
		await t.press(KEY.enter, CTRL_U, link, KEY.enter);
		await seek(t, /\[ Save vpn-Phone\.conf \]/);
		await t.press(KEY.enter);
		// (the row is cut to the terminal's width: the end isn't shown where the temporary directory's path is long)
		await t.until(`${link} is a link to `);
		assert.equal(readFileSync(target, 'utf8'), 'keep');
		await seek(t, /\[ Show the QR code \]/);
		await t.press(KEY.enter);
		await t.until(/too small for the QR code/);
		// a .conf imported into the interface from a local file: its peer added beside Phone
		const from = join(dir, 'in.conf');
		writeFileSync(from, '[Interface]\r\nPrivateKey = x\r\n');
		await seek(t, /\[ Import a \.conf… \]/);
		await t.press(KEY.enter);
		await seek(t, /Configuration: from file/);
		await t.press(KEY.enter, CTRL_U, from, KEY.enter);
		await seek(t, /\[ Import a \.conf \]/);
		await t.press(KEY.enter);
		await t.until('Peers: 1 added, alongside the 1 there was.');
		await t.until(/Line 4: PostUp left out/);
		assert.deepEqual(asked.at(-1), { text: '[Interface]\nPrivateKey = x\n' });
		await t.press('s');
		await t.until(() => r.changes('network').some(c => c[3] === other));
		assert.ok(r.changes('network').some(c => c[0] === 'add' && c[2] === 'wireguard_vpn'));
		assert.ok(r.changes('network').some(c => c[1] === 'vpn' && c[2] === 'listen_port' && c[3] === '51821'));
		// a file that isn't a regular one, or too big (the panel still open): said, nothing sent
		const n = asked.length;
		writeFileSync(from, 'x'.repeat(32769));
		await seek(t, /Configuration: from file/);
		await t.press(KEY.enter, CTRL_U, from, KEY.enter);
		await seek(t, /\[ Import a \.conf \]/);
		await t.press(KEY.enter);
		await t.until(`${from} is larger than 32 KiB`);
		await seek(t, /Configuration: from file/);
		await t.press(KEY.enter, CTRL_U, dir, KEY.enter);
		await seek(t, /\[ Import a \.conf \]/);
		await t.press(KEY.enter);
		await t.until(`${dir} isn't a regular file`);
		assert.equal(asked.length, n);
		// the text of a key: never drawn
		for (const fr of t.frames()) for (const k of [priv, peerPriv]) assert.ok(!fr.includes(k), `${k.slice(0, 6)}… on screen`);
	} finally {
		t.unmount();
		rmSync(dir, { recursive: true });
	}
});

test('Interfaces: WireGuard\'s Export in ASCII mode: the QR code spaces in inverse, a module two columns, the code of the text exported', async t => {
	const priv = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=', pub = 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=';
	const peer = 'U7S99xkWlq1jOzuEuYFJ5sUy5Bj3NHRvUz6arl+ut+k=', peerPriv = 'gN65BkIKy1eCE9pP1wdc8ROUtkHLF2PfAqYdO9Z5Y0Y=';
	const r = setup({
		network: [
			...network,
			{ '.anonymous': false, '.type': 'interface', '.name': 'vpn', proto: 'wireguard', private_key: priv, listen_port: '51820' },
			{ '.anonymous': true, '.type': 'wireguard_vpn', '.name': 'cfg0a1234', description: 'Phone', public_key: peer, private_key: peerPriv, allowed_ips: ['10.0.0.2/32'] },
		],
		firewall, dhcp,
	});
	// short: the code fits the test's terminal at two columns a module
	const conf = '[Peer]\nEndpoint = vpn.example.net:51820\n';
	const over = withWireguard(r, m => (m === 'get_public_key' ? { result: [0, { public_key: pub }] } : m === 'export_peer' ? { result: [0, { text: conf, name: 'vpn-Phone.conf' }] } : undefined));
	const at = async (tt: ReturnType<typeof terminal>, line: RegExp, first = KEY.down) => {
		for (let i = 0; i < 160; i++) {
			// (the cursor's > first on its line)
			if (tt.frame().split('\n').some(l => /^ {0,2}> /.test(l) && line.test(l))) return;
			await tt.press(i < 80 ? first : first === KEY.down ? KEY.up : KEY.down);
		}
		throw new Error(`the cursor never got to ${line}\n${tt.frame()}`);
	};
	await styled(async () => {
		const View = views['/interfaces'];
		const tt = terminal(
			<Glyphs ascii>
				<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
					<View {...viewProps(r.ubus, { height: 52, host: 'vpn.example.net', ...over })} />
				</Keys.Provider>
			</Glyphs>,
			{ columns: 110, rows: 60 },
		);
		try {
			await tt.until(/\* vpn \| WireGuard VPN/);
			await at(tt, /> \+ \* vpn/);
			await tt.press(KEY.enter);
			await at(tt, /> \+ +Phone/);
			await tt.press(KEY.enter);
			await at(tt, /\[ Export configuration~ \]/);
			await tt.press(KEY.enter);
			await at(tt, /\[ Export configuration \]/);
			await tt.press(KEY.enter);
			await at(tt, /\[ Show the QR code \]/);
			await tt.press(KEY.enter);
			// the row whose lines it's among: the code in view under it
			await at(tt, /> - +Phone/, KEY.up);
			await tt.until(() => qrFromFrame(tt.raw()).length > 20);
			assert.deepEqual(tt.frames().flatMap(notAscii), []);
			const drawn = qrFromFrame(tt.raw());
			assert.deepEqual(drawn, quietZone((qrMatrix(conf) as { matrix: boolean[][] }).matrix));
			const read = zbar(drawn);
			if (read === undefined) t.diagnostic('zbarimg isn\'t installed: the code wasn\'t scanned');
			else assert.equal(read, conf);
		} finally {
			tt.unmount();
		}
	});
});

test('Interfaces: Devices: a VLAN opens with its fields, a type no definition gives is said, a package\'s type is offered', async () => {
	const MACVLAN = readFileSync(new URL('../../../packages/sewr-def-macvlan/root/usr/share/sewr/ext.d/macvlan.json', import.meta.url), 'utf8');
	const r = setup({
		network: [
			...network,
			{ '.anonymous': true, '.type': 'device', '.name': 'cfg0d', name: 'eth0.10', type: '8021q', ifname: 'eth0', vid: '10' },
			{ '.anonymous': true, '.type': 'device', '.name': 'cfg0e', name: 'vrf0', type: 'vrf', table: '100' },
		],
		firewall, dhcp,
	});
	const base = r.override!;
	r.override = c => (c.object === 'sewr-ext' && c.method === 'list' ? { result: [0, { files: [{ name: 'macvlan.json', key: '1', text: MACVLAN }], version: 'dev' }] }
		: c.object === 'sewr-ext' && c.method === 'guards' ? { result: [0, { answers: c.params.guards.map(() => true) }] }
		: base(c));
	const access = new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true]));
	const { t } = page('/interfaces', r, { ext: { list: null, files: new Map(), access, newer: 'a newer sewr terminal is needed for it' } });
	try {
		await t.until(/vrf0 · vrf, set up in LuCI/);
		await downTo(t, /▸ .*eth0\.10/);
		await t.press(KEY.enter);
		const f = await t.until(/VLAN ID \*/);
		assert.match(f, /VLAN \(802\.1q\)/);
		assert.match(f, /Built on \*/);
		await downTo(t, /Add a device/);
		await t.press(KEY.enter);
		await t.until(/New device/);
		for (let i = 0; i < 12 && !/› +Type \*.*\n.*Name \*.*\n.*Built on \*\s+—/.test(t.frame()); i++) await t.press(KEY.up);
		await t.press(KEY.enter);
		await t.until(/MAC VLAN/);
	} finally {
		t.unmount();
	}
});
