// WireGuard as a package (sewr-app-wireguard): its definition, as the
// router hands it out, through the checker into Interfaces' form, as
// both clients have it; the router's wireguard-sewr object a fake here
// (packages/sewr/tests/wireguard.sh checks the real one). Its protocol's fields
// (a key generated, its public key worked out), its peers (a child list
// in its interface's row: unique keys, not the interface's own private
// key), its tunnels' state with the live state, and its buttons on rows:
// a peer's configuration to export (shown), a .conf to import (filled
// into the form).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Changes } from '../src/changes.ts';
import { checkExtensions, slotContributions } from '../src/ext.ts';
import { FormState } from '../src/form-state.ts';
import { NAME, TYPE, validators as v } from '../src/form.ts';
import { builtInProtocols, childProto, interfaceForm, type InterfacesContext, type Protocol, protoChoices } from '../src/interfaces.ts';
import { type Ubus, Uci } from '../src/client.ts';
import { CHILDREN, IFACES, loadInterfacesLive, protoStatusView, statusCalls } from '../src/views/interfaces.ts';
import { nestedSections, topSections } from '../src/views/form.ts';
import { ActionPanels, rowButtons } from '../src/views/proto-actions.ts';
import { SAVE_FIRST } from '../src/views/panels.ts';
import { denied, type Section, uciRouter } from './router.ts';
import { bad, ok } from './validate.ts';

const repo = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), 'utf8');
const DEF = repo('packages/sewr-app-wireguard/root/usr/share/sewr/ext.d/wireguard.json');
const ACL = JSON.parse(repo('packages/sewr-app-wireguard/root/usr/share/rpcd/acl.d/wireguard-sewr.json'));
const SEWR_ACL = JSON.parse(repo('packages/sewr/root/usr/share/rpcd/acl.d/sewr.json'));

// keys as wg makes them (made up: 32 random bytes each)
const K = {
	priv: 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=',
	pub: 'xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=',
	peer: 'U7S99xkWlq1jOzuEuYFJ5sUy5Bj3NHRvUz6arl+ut+k=',
	peerPriv: 'gN65BkIKy1eCE9pP1wdc8ROUtkHLF2PfAqYdO9Z5Y0Y=',
	other: 'VfcRqn+9OoXpSfGIlKBqLn14CnboWc5laACxt8BuUrM=',
	psk: 'iAJezVFwoAcpb08Xxc687T4beWzHeRzPUbxzw762Ykc=',
	new: 'BXxwfP9LdmffeN6xQx1F+QcvUHCwqN4EJ1+jX5kxgoc=',
	newPub: '1Q32VrSR90SRhkl+emghpHvLSo35kNCWninXmF9jVYA=',
};

// the package's protocol, as the checker makes it
function wireguard(): Protocol {
	const e = checkExtensions([{ name: 'wireguard.json', key: '1', text: DEF }]);
	assert.deepEqual(e.refused, []);
	const c = e.definitions[0].contributions[0];
	assert.equal(c.left, undefined);
	return c.value as Protocol;
}
const WG = wireguard();
// in the slot's order: the built-ins, then the packages'
const PROTOCOLS = [...builtInProtocols, WG];

// a router with a WireGuard interface (vpn) and its two peers, another
// interface's peer, a static LAN; netifd with the wireguard handler
const network: Section[] = [
	{ '.anonymous': false, '.type': 'interface', '.name': 'loopback', device: 'lo', proto: 'static', ipaddr: ['127.0.0.1/8'] },
	{ '.anonymous': false, '.type': 'globals', '.name': 'globals', ula_prefix: 'fd00:db8:a::/48' },
	{ '.anonymous': true, '.type': 'device', '.name': 'cfg030f15', name: 'br-lan', type: 'bridge', ports: ['eth0'] },
	{ '.anonymous': false, '.type': 'interface', '.name': 'lan', device: 'br-lan', proto: 'static', ipaddr: ['192.168.1.1/24'] },
	{ '.anonymous': false, '.type': 'interface', '.name': 'vpn', proto: 'wireguard', private_key: K.priv, listen_port: '51820', addresses: ['10.0.0.1/24'] },
	{
		'.anonymous': true, '.type': 'wireguard_vpn', '.name': 'cfg0a1234', description: 'Phone', public_key: K.peer, private_key: K.peerPriv,
		preshared_key: K.psk, allowed_ips: ['10.0.0.2/32'], route_allowed_ips: '1', persistent_keepalive: '25',
	},
	{ '.anonymous': true, '.type': 'wireguard_vpn', '.name': 'cfg0b1234', public_key: K.other, endpoint_host: 'office.example.net', endpoint_port: '4500', disabled: '1' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'vpn2', proto: 'wireguard', private_key: K.new },
	{ '.anonymous': true, '.type': 'wireguard_vpn2', '.name': 'cfg0c1234', description: 'Laptop', public_key: K.peer },
	// the network config's own, never a child list's
	{ '.anonymous': true, '.type': 'switch_vlan', '.name': 'cfg0d1234', device: 'switch0', vlan: '1' },
];

type Reply = (p: any) => object;
const ALL = ['generate_key', 'generate_pair', 'generate_psk', 'get_public_key', 'status', 'parse_conf', 'export_peer'];

// the configs, netifd (with the wireguard handler) and wireguard-sewr;
// grants: what the session may call of it (rpcd's ACL, and the answers
// the screen's check has: may)
function wgRouter(more: Record<string, Reply> = {}, grants = ALL, handlers: object = { static: {}, dhcp: {}, wireguard: {} }) {
	const r = uciRouter(Date.now, { network, firewall: [], wireless: [], dhcp: [] });
	const calls: string[] = [];
	const all: Record<string, Reply> = {
		'network.device.status': () => ({ result: [0, { eth0: { devtype: 'ethernet' } }] }),
		'network.get_proto_handlers': () => ({ result: [0, handlers] }),
		'network.interface.dump': () => ({ result: [0, { interface: [] }] }),
		'wireguard-sewr.generate_key': () => ({ result: [0, { values: { private_key: K.new } }] }),
		'wireguard-sewr.generate_pair': () => ({ result: [0, { values: { public_key: K.newPub, private_key: K.new } }] }),
		'wireguard-sewr.generate_psk': () => ({ result: [0, { values: { preshared_key: K.psk } }] }),
		'wireguard-sewr.get_public_key': p => ({ result: [0, { public_key: p.private_key === K.priv ? K.pub : K.newPub }] }),
		...more,
	};
	r.override = c => {
		if (c.object === 'wireguard-sewr') {
			calls.push(`${c.method} ${JSON.stringify(c.params)}`);
			if (!grants.includes(c.method)) return denied;
		}
		return all[`${c.object}.${c.method}`]?.(c.params);
	};
	return Object.assign(r, { wg: calls, may: (alts: { function: string; object: string }[][]) => alts.some(a => a.every(c => c.object === 'wireguard-sewr' && grants.includes(c.function))) });
}

// the form as Interfaces makes it with the package's protocol
async function loaded(...args: Parameters<typeof wgRouter>) {
	const r = wgRouter(...args);
	const uci = new Uci(r.ubus);
	const def = interfaceForm(PROTOCOLS, { ask: () => ({ calls: [], take: () => {} }), may: r.may });
	const form = new FormState<InterfacesContext>(uci, def, { changes: new Changes(uci) });
	await form.load();
	return { r, uci, form };
}

const rows = (form: FormState<any>, i = IFACES) => form.state.sections[i].rows;
const rowOf = (form: FormState<any>, name: string) => rows(form).findIndex(r => r.name === name);
const fields = (form: FormState<any>, row: number, i = IFACES) => rows(form, i)[row].fields.map(f => f.option);
const field = (form: FormState<any>, row: number, option: string, i = IFACES) => rows(form, i)[row].fields.find(f => f.option === option);
// the router's answers come in after the call's promise; an edited key's public key a moment after
const settle = (ms = 0) => new Promise(r => setTimeout(r, ms));
const COMPUTED_WAIT = 600;

test('the package: its definition checked, every call to its own object, its ACL group (not sewr*): reads and writes as the plugin has them', () => {
	const e = checkExtensions([{ name: 'wireguard.json', key: '1', text: DEF }]);
	const c = e.definitions[0].contributions[0];
	assert.deepEqual([c.slot, c.key, c.guards], ['interfaces.proto', 'wireguard', [{ kind: 'file', value: '/usr/bin/wg' }]]);
	assert.deepEqual(c.checks.map(x => `${x.object}.${x.function}`).sort(), ALL.map(m => `wireguard-sewr.${m}`).sort());
	assert.deepEqual(Object.keys(ACL), ['wireguard-sewr']);
	const g = ACL['wireguard-sewr'];
	assert.deepEqual(g.read.ubus['wireguard-sewr'].sort(), ['get_public_key', 'parse_conf', 'status']);
	assert.deepEqual(g.write.ubus['wireguard-sewr'].sort(), ['export_peer', 'generate_key', 'generate_pair', 'generate_psk']);
	assert.deepEqual([Object.keys(g.read), Object.keys(g.read.ubus), Object.keys(g.write), Object.keys(g.write.ubus)], [['ubus'], ['wireguard-sewr'], ['ubus'], ['wireguard-sewr']]);
	// sewr's own groups have nothing of it any more, and no group runs wg itself
	assert.ok(!JSON.stringify(SEWR_ACL).includes('wireguard'));
	assert.ok(!JSON.stringify(ACL).includes('/usr/bin/wg'));
	// 5 buttons: Generate ×3, Export, Import
	assert.equal(Object.keys(JSON.parse(DEF).actions).length, 5);
});

test('validators: keys (32 bytes of base64), firewall marks, addresses or prefixes', () => {
	ok(v.key32, K.priv, K.pub, K.psk, 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=');
	bad(v.key32, '', K.priv.slice(0, -1), `${K.priv}A`, K.priv.replace(/k=$/, 'l='), 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBm==', ` ${K.priv}`,
		'$(reboot)AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=', 'yAnz5TF-lXXJte14tji3zlMNq_hd2rYUIgJBgB3fBmk=');
	ok(v.mark, '0x1', '0x1f', '0xFFFFFFFF');
	bad(v.mark, '1f', '31', '0x', '0x123456789', '0xg');
	ok(v.ipprefix, '10.0.0.1/24', '10.0.0.1', 'fd00::1/64', 'fd00::1', '0.0.0.0/0', '::/0');
	bad(v.ipprefix, '10.0.0.1/33', 'fd00::1/129', 'vpn', '10.0.0.0/08');
});

test('offered as every package protocol is: unless netifd answered without its handler; hidden without wg', () => {
	// netifd's handlers unknown: offered (sewr's own WireGuard wasn't)
	assert.ok(protoChoices(undefined, PROTOCOLS).some(([p]) => p === 'wireguard'));
	assert.ok(!protoChoices({ protos: ['static', 'dhcp'] } as any, PROTOCOLS).some(([p]) => p === 'wireguard'));
	assert.deepEqual(protoChoices({ protos: ['static', 'dhcp', 'wireguard'] } as any, PROTOCOLS).map(([p]) => p), ['static', 'dhcp', 'none', 'wireguard']);
	// its guard: wireguard-tools' wg; without it, nothing of the package shows
	const ext = checkExtensions([{ name: 'wireguard.json', key: '1', text: DEF }]);
	const built = builtInProtocols.map(p => ({ key: p.proto, value: p }));
	assert.equal(slotContributions('interfaces.proto', ext, new Map([['file:/usr/bin/wg', false]]), built).shown.length, builtInProtocols.length);
	assert.equal(slotContributions('interfaces.proto', ext, new Map([['file:/usr/bin/wg', true]]), built).shown.at(-1)!.value, ext.definitions[0].contributions[0].value);
});

test('a WireGuard interface: its fields, the public key worked out by the router (an edited key once it has stayed a moment), nothing secret in its line', async () => {
	const { r, form } = await loaded();
	const vpn = rowOf(form, 'vpn');
	assert.deepEqual([rows(form)[vpn].title, rows(form)[vpn].summary], ['vpn', 'WireGuard VPN · 10.0.0.1/24 · port 51820']);
	assert.deepEqual(fields(form, vpn), ['proto', 'private_key', '.public_key', 'listen_port', 'addresses', 'mtu', 'fwmark', 'nohostroute', 'ip4table', 'ip6table', 'force_link', 'auto']);
	assert.equal(field(form, vpn, 'private_key')!.secret, true);
	assert.equal(field(form, vpn, '.public_key')!.readOnly, true);
	await settle();
	// the keys as loaded: at once, once per key, the answer kept
	assert.equal(rows(form)[vpn].values['.public_key'], K.pub);
	assert.equal(rows(form)[rowOf(form, 'vpn2')].values['.public_key'], K.newPub);
	assert.deepEqual(r.wg, [`get_public_key {"private_key":"${K.priv}"}`, `get_public_key {"private_key":"${K.new}"}`]);
	form.change(IFACES, 'listen_port', '51821', vpn);
	await settle();
	assert.equal(r.wg.length, 2);
	// a key that isn't one: not asked, nothing shown
	form.change(IFACES, 'private_key', 'nope', vpn);
	await settle(COMPUTED_WAIT);
	assert.equal(r.wg.length, 2);
	assert.equal(rows(form)[vpn].values['.public_key'], '');
	// another key: asked once it has stayed the same a moment
	form.change(IFACES, 'private_key', K.peerPriv, vpn);
	await settle(50);
	assert.equal(r.wg.length, 2);
	await settle(COMPUTED_WAIT);
	assert.equal(r.wg.at(-1), `get_public_key {"private_key":"${K.peerPriv}"}`);
	form.change(IFACES, 'private_key', K.priv, vpn);
	// the public key is never written
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [['set', 'vpn', 'listen_port', '51821']]);
	// no title or summary has a private or preshared key
	for (const s of form.state.sections) for (const x of s.rows) for (const k of [K.priv, K.new, K.peerPriv, K.psk])
		assert.ok(!`${x.title} ${x.summary}`.includes(k));
});

test('a public key the router couldn\'t work out is said, and asked again once the key changes, and on a load', async () => {
	let fail = true;
	const { r, form } = await loaded({ 'wireguard-sewr.get_public_key': () => (fail ? { result: [9] } : { result: [0, { public_key: K.pub }] }) });
	const vpn = rowOf(form, 'vpn');
	await settle();
	assert.match(rows(form)[vpn].hints['.public_key'], /^Can't work it out/);
	fail = false;
	// changed and back: asked again
	form.change(IFACES, 'private_key', K.new, vpn);
	form.change(IFACES, 'private_key', K.priv, vpn);
	await settle();
	assert.equal(rows(form)[vpn].values['.public_key'], K.pub);
	assert.equal(rows(form)[vpn].hints['.public_key'], undefined);
	const n = r.wg.length;
	await form.load();
	await settle();
	assert.ok(r.wg.length > n);
});

test('Generate: the router makes a private key; its answer checked, a failure said; where the session may not, there\'s no button', async () => {
	const { r, form } = await loaded();
	const vpn = rowOf(form, 'vpn');
	assert.equal(field(form, vpn, 'private_key')!.generate?.label, 'Generate');
	const asked = form.generate(IFACES, 'private_key', vpn);
	assert.equal(rows(form)[vpn].hints.private_key, 'Asking the router…');
	await asked;
	await settle(COMPUTED_WAIT);
	assert.equal(rows(form)[vpn].values.private_key, K.new);
	assert.equal(rows(form)[vpn].values['.public_key'], K.newPub);
	assert.equal(rows(form)[vpn].hints.private_key, undefined);
	assert.ok(r.wg.includes('generate_key {}'));
	// no wg on the router; an answer that isn't a key; a value for what it may not fill; the plugin's error
	for (const [reply, said] of [
		[{ result: [8] }, /^Can't generate: wireguard-sewr\.generate_key: /],
		[{ result: [0, { values: { private_key: 'x' } }] }, /^Can't generate: Values: Private key: Not a key/],
		[{ result: [0, { values: { private_key: K.new, proto: 'dhcp' } }] }, /^Can't generate: Values: “proto” isn't a field it may fill/],
		[{ result: [0, { error: 'wg is broken' }] }, /^Can't generate: wg is broken$/],
	] as const) {
		const { form: f } = await loaded({ 'wireguard-sewr.generate_key': () => reply });
		await f.generate(IFACES, 'private_key', vpn);
		assert.match(rows(f)[vpn].hints.private_key, said);
		assert.equal(rows(f)[vpn].values.private_key, K.priv);
	}
	// a read-only grant: no Generate; none for the public key: no field, nothing asked
	const { form: f3, r: r3 } = await loaded({}, ['status']);
	assert.equal(field(f3, vpn, 'private_key')!.generate, undefined);
	assert.ok(!fields(f3, vpn).includes('.public_key'));
	await settle();
	assert.deepEqual(r3.wg, []);
});

test('switching to WireGuard and back follows the protocol switch: the old protocol\'s options go', async () => {
	const { r, form } = await loaded();
	const lan = rowOf(form, 'lan'), vpn = rowOf(form, 'vpn');
	form.change(IFACES, 'proto', 'wireguard', lan);
	assert.deepEqual(rows(form)[lan].errors, {});
	assert.equal(await form.save(), false); // a private key is needed
	assert.equal(rows(form)[lan].errors.private_key, 'Required');
	await form.generate(IFACES, 'private_key', lan);
	form.change(IFACES, 'addresses', ['10.9.0.1/24'], lan);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [
		['set', 'lan', 'proto', 'wireguard'], ['set', 'lan', 'private_key', K.new], ['remove', 'lan', 'addresses'], ['list-add', 'lan', 'addresses', '10.9.0.1/24'],
		['remove', 'lan', 'device'], ['remove', 'lan', 'ipaddr'],
	]);
	form.change(IFACES, 'proto', 'dhcp', vpn);
	assert.equal(await form.save(), false);
	assert.equal(rows(form)[vpn].errors.device, 'Required');
	form.change(IFACES, 'device', 'br-lan', vpn);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network').slice(6), [
		['set', 'vpn', 'proto', 'dhcp'], ['set', 'vpn', 'device', 'br-lan'], ['remove', 'vpn', 'private_key'], ['remove', 'vpn', 'listen_port'], ['remove', 'vpn', 'addresses'],
	]);
});

test('the interface\'s checks: a mark in hex, ports, MTU from 576 to 8940', async () => {
	const { form } = await loaded();
	const vpn = rowOf(form, 'vpn');
	form.change(IFACES, 'fwmark', '31', vpn);
	form.change(IFACES, 'listen_port', '70000', vpn);
	form.change(IFACES, 'mtu', '100', vpn);
	assert.equal(await form.save(), false);
	assert.deepEqual(rows(form)[vpn].errors, { fwmark: 'A hexadecimal mark, e.g. 0x1f', listen_port: 'Not a port (1–65535)', mtu: 'At least 576' });
	form.change(IFACES, 'mtu', '8941', vpn);
	assert.equal(rows(form)[vpn].errors.mtu, 'At most 8940');
});

test('peers: each interface\'s in its own type, titled by description or the key\'s start, the generic summary, secrets masked; other types left alone', async () => {
	const { r, form } = await loaded();
	const peers = rows(form, CHILDREN);
	assert.deepEqual(peers.map(p => [p.values[TYPE], p.title, p.summary]), [
		['wireguard_vpn', 'Phone', '10.0.0.2/32'],
		['wireguard_vpn', `Peer ${K.other.slice(0, 8)}…`, 'Disabled · endpoint office.example.net · port 4500'],
		['wireguard_vpn2', 'Laptop', undefined],
	]);
	assert.deepEqual(fields(form, 0, CHILDREN), [
		'disabled', 'description', 'public_key', 'private_key', 'preshared_key', 'allowed_ips', 'route_allowed_ips', 'endpoint_host', 'persistent_keepalive',
	]);
	assert.deepEqual(fields(form, 1, CHILDREN).slice(-3), ['endpoint_host', 'endpoint_port', 'persistent_keepalive']);
	assert.equal(field(form, 0, 'private_key', CHILDREN)!.secret, true);
	assert.equal(field(form, 0, 'preshared_key', CHILDREN)!.secret, true);
	assert.equal(field(form, 0, 'public_key', CHILDREN)!.secret, undefined);
	assert.equal(WG.children!.rowTitle({}), 'New peer');
	// an endpoint port goes with its host
	form.change(CHILDREN, 'endpoint_host', '', 1);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [['remove', 'cfg0b1234', 'endpoint_host'], ['remove', 'cfg0b1234', 'endpoint_port']]);
	// the parent: a peer is its interface's, while it's a WireGuard one
	const s = form.def.sections[CHILDREN];
	assert.ok('parent' in s && s.parent);
	const vpn = { key: 'vpn', name: 'vpn', values: { proto: 'wireguard' } };
	assert.deepEqual(peers.map(p => s.parent!.of(p.values, vpn)), [true, true, false]);
	assert.deepEqual(s.parent!.add(vpn), { [TYPE]: 'wireguard_vpn' });
	assert.equal(s.parent!.add({ key: 'new:1', values: { [NAME]: 'wg9', proto: 'wireguard' } }), 'Peers can be added once the interface is saved');
	assert.equal(s.parent!.shown!({ key: 'lan', name: 'lan', values: { proto: 'static' } }), false);
});

test('peers: added with the interface\'s type and a generated key pair; a key another peer has, the interface\'s own private key; saved', async () => {
	const { r, form } = await loaded();
	const j = form.add(CHILDREN, { [TYPE]: 'wireguard_vpn' });
	assert.equal(rows(form, CHILDREN)[j].title, 'New peer');
	assert.equal(field(form, j, 'public_key', CHILDREN)!.generate?.label, 'Generate a key pair');
	await form.generate(CHILDREN, 'public_key', j);
	await form.generate(CHILDREN, 'preshared_key', j);
	const peer = () => rows(form, CHILDREN)[j].values;
	assert.deepEqual([peer().public_key, peer().private_key, peer().preshared_key], [K.newPub, K.new, K.psk]);
	assert.equal(rows(form, CHILDREN)[j].title, `Peer ${K.newPub.slice(0, 8)}…`);
	form.change(CHILDREN, 'description', 'Tablet', j);
	form.change(CHILDREN, 'allowed_ips', ['10.0.0.3/32'], j);
	form.change(CHILDREN, 'public_key', K.peer, j);
	form.change(CHILDREN, 'private_key', K.priv, j);
	assert.equal(await form.save(), false);
	assert.deepEqual(rows(form, CHILDREN)[j].errors, { public_key: 'Already in another of this interface\'s peers', private_key: 'The same as this interface\'s private key' });
	form.change(CHILDREN, 'public_key', K.newPub, j);
	form.change(CHILDREN, 'private_key', K.new, j);
	form.change(CHILDREN, 'endpoint_port', '4501', 1);
	form.remove(CHILDREN, 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [
		['remove', 'cfg0a1234'],
		['set', 'cfg0b1234', 'endpoint_port', '4501'],
		['add', 'cfg000001', 'wireguard_vpn'],
		['set', 'cfg000001', 'description', 'Tablet'], ['set', 'cfg000001', 'public_key', K.newPub], ['set', 'cfg000001', 'private_key', K.new],
		['set', 'cfg000001', 'preshared_key', K.psk], ['remove', 'cfg000001', 'allowed_ips'], ['list-add', 'cfg000001', 'allowed_ips', '10.0.0.3/32'],
	]);
});

test('removing an interface removes its rows of every child type a definition gives (shown or not); undoing it brings back those it took', async () => {
	const { r, form } = await loaded();
	form.remove(CHILDREN, 1);
	const added = form.add(CHILDREN, { [TYPE]: 'wireguard_vpn', public_key: K.newPub });
	form.remove(IFACES, rowOf(form, 'vpn'));
	assert.deepEqual(rows(form, CHILDREN).map(p => [p.title, p.removed]), [['Phone', true], [`Peer ${K.other.slice(0, 8)}…`, true], ['Laptop', false]]);
	assert.equal(added, 3); // the new one went for good
	form.restore(IFACES, rowOf(form, 'vpn'));
	assert.deepEqual(rows(form, CHILDREN).map(p => p.removed), [false, true, false]);
	form.remove(IFACES, rowOf(form, 'vpn'));
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network').map(c => c[1]).sort(), ['cfg0a1234', 'cfg0b1234', 'vpn']);
	assert.deepEqual(rows(form, CHILDREN).map(p => p.title), ['Laptop']);
	// the package's protocol not shown (no wg), its definition still there: its rows go along too
	const r2 = wgRouter();
	const uci = new Uci(r2.ubus);
	const f2 = new FormState(uci, interfaceForm(builtInProtocols, undefined, () => ['wireguard']), { changes: new Changes(uci) });
	await f2.load();
	assert.equal(rows(f2)[rowOf(f2, 'vpn2')].summary, 'wireguard');
	f2.remove(IFACES, rowOf(f2, 'vpn2'));
	assert.equal(await f2.save(), true);
	assert.deepEqual(r2.changes('network'), [['remove', 'cfg0c1234'], ['remove', 'vpn2']]);
	// without the package at all: its own protocol's rows still go, by the row's proto
	const r3 = wgRouter();
	const uci3 = new Uci(r3.ubus);
	const f3 = new FormState(uci3, interfaceForm(builtInProtocols), { changes: new Changes(uci3) });
	await f3.load();
	f3.remove(IFACES, rowOf(f3, 'vpn2'));
	assert.equal(await f3.save(), true);
	assert.deepEqual(r3.changes('network'), [['remove', 'cfg0c1234'], ['remove', 'vpn2']]);
});

test('the peers are shown in their interface\'s row (both clients) as its protocol says, never on their own', async () => {
	const { form } = await loaded();
	const def = form.def;
	assert.deepEqual(topSections(def), [0, 1, 2, 3, 4]);
	const nested = (name: string) => nestedSections(def, form.state, IFACES, rows(form)[rowOf(form, name)]);
	const n = nested('vpn').sections[0];
	assert.deepEqual([n.section, n.rows.map(x => x.index), n.add, n.addNote], [CHILDREN, [0, 1], { [TYPE]: 'wireguard_vpn' }, undefined]);
	assert.deepEqual([n.shown.title, n.shown.empty, n.shown.add?.label, n.shown.remove], ['Peers', 'No peers.', 'Add a peer', true]);
	assert.deepEqual(nested('vpn2').sections[0].rows.map(x => x.row.title), ['Laptop']);
	assert.equal(nested('vpn').open, false);
	assert.deepEqual(nested('lan').sections, []);
	form.change(IFACES, 'proto', 'static', rowOf(form, 'vpn2'));
	assert.deepEqual(nested('vpn2').sections, []);
	const j = form.add(IFACES, { [NAME]: 'wg9', proto: 'wireguard' });
	assert.deepEqual(nestedSections(def, form.state, IFACES, rows(form)[j]).sections.map(x => [x.rows, x.addNote]),
		[[[], 'Peers can be added once the interface is saved']]);
	form.change(CHILDREN, 'public_key', 'bad', 0);
	form.blur(CHILDREN, 'public_key', 0);
	assert.equal(nested('vpn').open, true);
});

// wireguard-sewr status as the plugin answers (tests/wireguard.sh's dump)
const status = {
	time: 1793190100,
	interfaces: [
		{
			name: 'vpn', public_key: K.pub, listen_port: 51820, fwmark: '0x1f', peers: [
				{
					public_key: K.peer, title: 'Phone', description: 'Phone', endpoint: '192.0.2.7:51820', allowed_ips: ['10.0.0.2/32', 'fd00::2/128'],
					latest_handshake: 1793190000, handshake_age: 100, recent: true, rx: 1234, tx: 5678, persistent_keepalive: 25,
				},
				{
					public_key: K.other, title: `Peer ${K.other.slice(0, 8)}…`, endpoint: null, allowed_ips: [], latest_handshake: 0, handshake_age: null, recent: false,
					rx: 0, tx: 0, persistent_keepalive: null,
				},
			],
		},
		{ name: 'vpn2', public_key: null, listen_port: null, fwmark: null, peers: [] },
	],
};

test('status: asked with the live state where a row has the protocol and the session may; each row\'s view of its tunnel', async () => {
	const { r, form } = await loaded({ 'wireguard-sewr.status': () => ({ result: [0, status] }) });
	assert.deepEqual(statusCalls(form, PROTOCOLS).map(c => c.proto), ['wireguard']);
	const before = r.requests.length;
	const live = await loadInterfacesLive(r.ubus, () => statusCalls(form, PROTOCOLS));
	assert.equal(r.requests.length, before + 1);
	assert.deepEqual(r.requests.at(-1), ['network.interface.dump', 'wireguard-sewr.status']);
	assert.equal(live.status.wireguard.status, 'ok');
	assert.deepEqual(protoStatusView(WG, 'vpn', live.status.wireguard), {
		blocks: [
			{ type: 'values', items: [{ label: 'Public key', value: { text: K.pub } }, { label: 'Listening on', value: { text: 'port 51820' } }] },
			{
				type: 'table', title: 'Peers now', columns: ['Peer', 'Recent handshake', 'Handshake', 'Endpoint', 'Received', 'Sent', 'Allowed IPs'], empty: 'No peers.',
				rows: [
					[{ text: 'Phone' }, { text: 'yes', state: true }, { text: '100s' }, { text: '192.0.2.7:51820' }, { text: '1.21 KiB' }, { text: '5.54 KiB' }, { text: '10.0.0.2/32, fd00::2/128' }],
					[{ text: `Peer ${K.other.slice(0, 8)}…` }, { text: 'no', state: false }, { text: 'none yet', empty: true }, { text: 'none', empty: true }, { text: '0 B' }, { text: '0 B' },
						{ text: 'none', empty: true }],
				],
			},
		],
	});
	assert.deepEqual(protoStatusView(WG, 'vpn2', live.status.wireguard)!.blocks[0],
		{ type: 'values', items: [{ label: 'Public key', value: { text: '–', empty: true } }, { label: 'Listening on', value: { text: 'no port', empty: true } }] });
	assert.equal(protoStatusView(WG, 'vpn3', live.status.wireguard)!.note, 'No WireGuard VPN state for it now: not running, or settings not applied yet.');
	assert.equal(protoStatusView(builtInProtocols[0], 'lan', live.status.wireguard), undefined);
	assert.equal(protoStatusView(WG, 'vpn', undefined), undefined);
	assert.equal(protoStatusView(WG, 'vpn', { status: 'unavailable', reason: 'not allowed' })!.note, 'WireGuard VPN: state not shown: not allowed.');
	// a failed call: said as a section that couldn't load is
	const failed = await loadInterfacesLive(wgRouter({ 'wireguard-sewr.status': () => ({ result: [8] }) }).ubus, () => statusCalls(form, PROTOCOLS));
	assert.equal(failed.status.wireguard.status, 'unavailable');
	// no WireGuard interface left (as edited): not asked; switched to it: asked (the screens refresh on statusCalls' change)
	form.change(IFACES, 'proto', 'static', rowOf(form, 'vpn'));
	form.change(IFACES, 'proto', 'static', rowOf(form, 'vpn2'));
	assert.deepEqual(statusCalls(form, PROTOCOLS), []);
	form.change(IFACES, 'proto', 'wireguard', rowOf(form, 'vpn'));
	assert.equal(statusCalls(form, PROTOCOLS).length, 1);
	// the session may not: not asked
	const { form: f2 } = await loaded({}, ['get_public_key']);
	assert.deepEqual(statusCalls(f2, PROTOCOLS), []);
});

const offered = PROTOCOLS.map(p => p.proto);

test('row buttons: Import on every interface\'s row (writable, offered, allowed), Export on a peer\'s, which reads the settings as saved: save first', async () => {
	const { form } = await loaded();
	const labels = (i: number, row: number, writable = true) => rowButtons(form, PROTOCOLS, i, row, writable, offered).map(b => [b.action.label, b.disabled]);
	assert.deepEqual(labels(IFACES, rowOf(form, 'lan')), [['Import a .conf…', undefined]]);
	assert.deepEqual(labels(IFACES, rowOf(form, 'vpn')), [['Import a .conf…', undefined]]);
	assert.deepEqual(labels(IFACES, rowOf(form, 'lan'), false), []);
	assert.deepEqual(rowButtons(form, PROTOCOLS, IFACES, rowOf(form, 'lan'), true, ['static']), []);
	assert.deepEqual(labels(CHILDREN, 0), [['Export configuration…', undefined]]);
	// a peer or its interface with unsaved edits, a new peer: save first
	form.change(CHILDREN, 'description', 'Phone 2', 0);
	assert.deepEqual(labels(CHILDREN, 0), [['Export configuration…', SAVE_FIRST()]]);
	form.reset();
	form.change(IFACES, 'listen_port', '51821', rowOf(form, 'vpn'));
	assert.deepEqual(labels(CHILDREN, 1), [['Export configuration…', SAVE_FIRST()]]);
	form.reset();
	const j = form.add(CHILDREN, { [TYPE]: 'wireguard_vpn' });
	assert.deepEqual(labels(CHILDREN, j), [['Export configuration…', SAVE_FIRST()]]);
	// the session may not: none
	const { form: f2 } = await loaded({}, ['get_public_key', 'status']);
	assert.deepEqual(rowButtons(f2, PROTOCOLS, IFACES, 0, true, offered), []);
	assert.deepEqual(rowButtons(f2, PROTOCOLS, CHILDREN, 0, true, offered), []);
});

const CONF = `[Interface]\nPrivateKey = ${K.peerPriv}\nAddress = 10.0.0.2/32\nDNS = 10.0.0.1\n\n[Peer]\nPublicKey = ${K.pub}\nAllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = vpn.example.net:51820\n`;

test('Export: its panel (the router\'s address, the peer\'s allowed IPs, everything through the tunnel), the call with the form\'s values, the text held until closed', async () => {
	const { r, form } = await loaded({ 'wireguard-sewr.export_peer': () => ({ result: [0, { text: CONF, name: 'vpn-Phone.conf', notes: ['A note.'] }] }) });
	const panels = new ActionPanels(r.ubus, '[fd00::1]');
	const [b] = rowButtons(form, PROTOCOLS, CHILDREN, 0, true, offered);
	panels.press(form, PROTOCOLS, CHILDREN, b);
	const v = panels.view(b.key)!;
	assert.equal(v.action.secret, true);
	assert.deepEqual(v.fields.map(f => [f.field.name, f.value]), [['endpoint', 'fd00::1'], ['addresses', '10.0.0.2/32'], ['dns', ''], ['allowed', '0.0.0.0/0, ::/0']]);
	// what's typed is checked before the call
	panels.type(b.key, 'dns', 'nope');
	await panels.run(b.key);
	assert.equal(panels.view(b.key)!.fields.find(f => f.field.name === 'dns')!.error, '“nope”: Not an IP address');
	assert.ok(!r.wg.some(c => c.startsWith('export_peer')));
	panels.type(b.key, 'dns', '10.0.0.1');
	panels.type(b.key, 'endpoint', 'vpn.example.net');
	await panels.run(b.key);
	assert.equal(r.wg.at(-1), `export_peer ${JSON.stringify({ interface: 'vpn', public_key: K.peer, endpoint: 'vpn.example.net', addresses: ['10.0.0.2/32'], dns: ['10.0.0.1'], allowed: ['0.0.0.0/0', '::/0'] })}`);
	assert.deepEqual(panels.view(b.key)!.show, { text: CONF, name: 'vpn-Phone.conf', notes: ['A note.'] });
	assert.deepEqual(panels.view(b.key)!.said, [{ text: 'A note.' }]);
	panels.close(b.key);
	assert.equal(panels.view(b.key), undefined);
	// what the plugin says is wrong; a text that isn't plain; a name that isn't a file name only; refused
	for (const [reply, said, name] of [
		[{ result: [0, { error: ['The router\'s address: not a host name or address'] }] }, ['The router\'s address: not a host name or address']],
		[{ result: [0, { text: 'x\u0007' }] }, ['The router\'s text: Not plain text (it has control characters)']],
		[{ result: [0, { text: 'x', name: '../../etc/passwd' }] }, [], 'export.txt'],
		[{ result: [6] }, [/^Couldn't export configuration: /]],
	] as const) {
		const { r: r2, form: f2 } = await loaded({ 'wireguard-sewr.export_peer': () => reply });
		const p2 = new ActionPanels(r2.ubus, 'router');
		p2.press(f2, PROTOCOLS, CHILDREN, b);
		await p2.run(b.key);
		const got = p2.view(b.key)!;
		assert.equal(got.said.length, said.length);
		said.forEach((s, k) => (typeof s === 'string' ? assert.equal(got.said[k].text, s) : assert.match(got.said[k].text, s)));
		assert.equal(got.show?.name, name);
	}
});

// parse_conf's answer for a .conf with an [Interface] and two peers
const parsed = {
	values: { private_key: K.new, listen_port: '51821', addresses: ['10.0.0.9/24'] },
	children: [
		{ public_key: K.peer, allowed_ips: ['10.0.0.2/32'], route_allowed_ips: '1' },
		{ public_key: K.newPub, allowed_ips: ['10.0.0.7/32'], endpoint_host: 'vpn.example.net', endpoint_port: '51820', route_allowed_ips: '1' },
	],
	notes: ['Line 4: DNS left out (DNS servers are the router\'s own settings (Interfaces, DHCP)).'],
};

async function importInto(name: string, reply: object, text = '[Interface]') {
	const ctx = await loaded({ 'wireguard-sewr.parse_conf': () => ({ result: [0, reply] }) });
	const { r, form } = ctx;
	const panels = new ActionPanels(r.ubus, 'router');
	const row = name.startsWith('new:') ? form.add(IFACES, { [NAME]: name.slice(4), proto: 'static' }) : rowOf(form, name);
	const [b] = rowButtons(form, PROTOCOLS, IFACES, row, true, offered);
	panels.press(form, PROTOCOLS, IFACES, b);
	panels.type(b.key, 'text', `﻿${text.replace(/\n/g, '\r\n')}`);
	await panels.run(b.key);
	return { ...ctx, row, panels, key: b.key };
}

test('Import into a WireGuard interface: its fields set, the peers added alongside those there were, a duplicate flagged; the text emptied; staged only on Save', async () => {
	const { r, form, panels, key } = await importInto('vpn', parsed, '[Interface]\nPrivateKey = x');
	// the text as sent: line ends LF, no byte order mark
	assert.equal(r.wg.at(-1), 'parse_conf {"text":"[Interface]\\nPrivateKey = x"}');
	assert.deepEqual(panels.view(key)!.said.map(s => s.text), [
		'Set: Private key, Listen port, Tunnel addresses.',
		'Peers: 2 added, alongside the 2 there were.',
		'1 of them has a value another row has, or the interface\'s own: see its errors before saving.',
		'Line 4: DNS left out (DNS servers are the router\'s own settings (Interfaces, DHCP)).',
		'Nothing is staged until you save.',
	]);
	assert.equal(panels.view(key)!.values.text, '');
	assert.equal(r.changes('network').length, 0);
	const vpn = rows(form)[rowOf(form, 'vpn')];
	assert.deepEqual([vpn.values.private_key, vpn.values.listen_port, vpn.values.addresses], [K.new, '51821', ['10.0.0.9/24']]);
	assert.deepEqual(rows(form, CHILDREN).filter(x => x.values[TYPE] === 'wireguard_vpn').map(x => [x.values.public_key, x.values.route_allowed_ips]),
		[[K.peer, '1'], [K.other, '0'], [K.peer, '1'], [K.newPub, '1']]);
	// the duplicate blocks Save until one of the two goes
	assert.equal(await form.save(), false);
	form.remove(CHILDREN, rows(form, CHILDREN).findIndex(x => x.name === undefined && x.values.public_key === K.peer));
	assert.equal(await form.save(), true);
	assert.ok(r.changes('network').some(c => c[0] === 'add' && c[2] === 'wireguard_vpn'));
});

test('Import into a static interface switches it; a new interface takes its fields, its peers once saved; fields it didn\'t set kept and said', async () => {
	const { form, panels, key, row } = await importInto('lan', { ...parsed, children: [], notes: [] });
	assert.deepEqual(panels.view(key)!.said.map(s => s.text), [
		'Switched to WireGuard VPN (the other protocol\'s settings go on Save).',
		'Set: Private key, Listen port, Tunnel addresses.',
		'Nothing is staged until you save.',
	]);
	assert.equal(rows(form)[row].values.proto, 'wireguard');
	const n = await importInto('new:wg9', parsed);
	assert.deepEqual(n.panels.view(n.key)!.said.map(s => s.text).slice(0, 3), [
		'Switched to WireGuard VPN (the other protocol\'s settings go on Save).',
		'Set: Private key, Listen port, Tunnel addresses.',
		'Peers: 2 left out: a new interface takes them once it\'s saved (as wg9). Save, then do this again.',
	]);
	const k = await importInto('vpn', { values: { private_key: K.new } });
	k.form.change(IFACES, 'mtu', '1400', k.row);
	// the text went once the fill took it: a run again needs it again
	await k.panels.run(k.key);
	assert.equal(k.panels.view(k.key)!.fields[0].error, 'Required');
	k.panels.type(k.key, 'text', '[Interface]');
	await k.panels.run(k.key);
	assert.ok(k.panels.view(k.key)!.said.some(s => s.text === 'Kept as they were: Listen port 51820, Tunnel addresses 10.0.0.1/24, MTU 1400.'));
});

test('Import: an error reply, a value a field doesn\'t take, an option no field has: nothing taken, said; text that isn\'t plain or too long never sent', async () => {
	for (const [reply, said] of [
		[{ error: ['Line 2: ListenPort: “x” is not a port (1–65535)', 'Line 5: [Peer] without a PublicKey'] },
			['Nothing was taken from it:', 'Line 2: ListenPort: “x” is not a port (1–65535)', 'Line 5: [Peer] without a PublicKey']],
		[{ values: { listen_port: '70000' } }, ['Nothing was taken from it:', 'Values: Listen port: Not a port (1–65535)']],
		[{ values: { proto: 'dhcp' } }, ['Nothing was taken from it:', 'Values: “proto” isn\'t a field it may fill']],
		[{ values: {}, children: [{ public_key: K.peer, private_key: K.priv, nope: '1' }] }, ['Nothing was taken from it:', 'Row 1: “nope” isn\'t a field it may fill']],
		[{ values: { addresses: '10.0.0.1/24' } }, ['Nothing was taken from it:', 'Values: Tunnel addresses: not a list']],
	] as const) {
		const { r, form, panels, key } = await importInto('lan', reply);
		assert.deepEqual(panels.view(key)!.said.map(s => s.text), said, JSON.stringify(reply));
		assert.equal(rows(form)[rowOf(form, 'lan')].values.proto, 'static');
		assert.equal(form.state.dirty, false);
		assert.equal(r.changes('network').length, 0);
	}
	const { panels, key, r } = await importInto('lan', parsed);
	const n = r.wg.length;
	panels.type(key, 'text', 'a\u0000b');
	await panels.run(key);
	assert.equal(panels.view(key)!.fields[0].error, 'Not plain text (it has control characters)');
	panels.type(key, 'text', 'x'.repeat(32769));
	await panels.run(key);
	assert.equal(panels.view(key)!.fields[0].error, 'Longer than 32 KiB');
	assert.equal(r.wg.length, n);
});

test('what the session may call comes with the screen\'s check: a recheck takes it', async () => {
	const r = wgRouter();
	let granted = false;
	const uci = new Uci(r.ubus);
	const form = new FormState<InterfacesContext>(uci, interfaceForm(PROTOCOLS, { ask: () => ({ calls: [], take: () => {} }), may: c => granted && r.may(c) }), { changes: new Changes(uci) });
	await form.load();
	const vpn = rowOf(form, 'vpn');
	assert.equal(field(form, vpn, 'private_key')!.generate, undefined);
	granted = true;
	form.recheck();
	assert.equal(field(form, vpn, 'private_key')!.generate?.label, 'Generate');
	await settle();
	assert.equal(rows(form)[vpn].values['.public_key'], K.pub);
});

test('the package\'s protocol coming once the form is in (the screen\'s check answered after its first load): the peers read again with their types', async () => {
	const r = wgRouter();
	const uci = new Uci(r.ubus);
	const more = { ask: () => ({ calls: [], take: () => {} }), may: r.may };
	const form = new FormState<InterfacesContext>(uci, interfaceForm(builtInProtocols, more), { changes: new Changes(uci) });
	await form.load();
	assert.equal(rows(form)[rowOf(form, 'vpn')].summary, 'wireguard');
	form.redefine(interfaceForm(PROTOCOLS, more, () => ['wireguard']));
	assert.deepEqual(rows(form, CHILDREN).map(p => [p.values[TYPE], p.title]), [['wireguard_vpn', 'Phone'], ['wireguard_vpn', `Peer ${K.other.slice(0, 8)}…`], ['wireguard_vpn2', 'Laptop']]);
	assert.equal(nestedSections(form.def, form.state, IFACES, rows(form)[rowOf(form, 'vpn')]).sections[0].rows.length, 2);
	assert.equal(rows(form)[rowOf(form, 'vpn')].summary, 'WireGuard VPN · 10.0.0.1/24 · port 51820');
});

// a router whose answers come when the test says (each call's reply or failure, in order)
function held() {
	const pending: { reply: (v: unknown) => void; fail: (e: Error) => void }[] = [];
	const ubus = { call: () => new Promise((reply, fail) => pending.push({ reply, fail })) } as unknown as Ubus;
	return { ubus, pending };
}

const onePeer = { values: {}, children: [{ public_key: K.newPub, route_allowed_ips: '1' }] };
const peersOf = (form: FormState<any>, type: string) => rows(form, CHILDREN).filter(p => p.values[TYPE] === type).length;

test('a panel closed and opened again: the first call\'s answer does nothing to it, only its own call\'s', async () => {
	const { form } = await loaded();
	const { ubus, pending } = held();
	const panels = new ActionPanels(ubus, 'router');
	const vpn = rowOf(form, 'vpn');
	const [b] = rowButtons(form, PROTOCOLS, IFACES, vpn, true, offered);
	const go = () => {
		panels.press(form, PROTOCOLS, IFACES, b);
		panels.type(b.key, 'text', '[Interface]');
		return panels.run(b.key);
	};
	const first = go();
	panels.close(b.key);
	const second = go();
	pending[0].reply(onePeer);
	await first;
	assert.equal(peersOf(form, 'wireguard_vpn'), 2);
	assert.equal(panels.view(b.key)!.busy, true);
	pending[1].reply(onePeer);
	await second;
	assert.equal(peersOf(form, 'wireguard_vpn'), 3);
	assert.equal(panels.view(b.key)!.busy, false);
	// its failure neither: a button without fields, one click after the close
	const direct = { ...b, action: { ...b.action, fields: [] } };
	panels.close(b.key);
	panels.press(form, PROTOCOLS, IFACES, direct);
	panels.close(b.key);
	panels.press(form, PROTOCOLS, IFACES, direct);
	assert.equal(pending.length, 4);
	pending[2].fail(new Error('gone'));
	await settle();
	assert.deepEqual(panels.view(b.key)!.said, []);
	assert.equal(panels.view(b.key)!.busy, true);
	pending[3].reply(onePeer);
	await settle();
	assert.equal(peersOf(form, 'wireguard_vpn'), 4);
});

test('a fill onto a removed row: nothing taken, said, whether it went before the call or while it ran', async () => {
	for (const name of ['lan', 'vpn2']) {
		const { form } = await loaded();
		const { ubus, pending } = held();
		const panels = new ActionPanels(ubus, 'router');
		const row = rowOf(form, name);
		const [b] = rowButtons(form, PROTOCOLS, IFACES, row, true, offered);
		panels.press(form, PROTOCOLS, IFACES, b);
		panels.type(b.key, 'text', '[Interface]');
		const run = panels.run(b.key);
		const proto = rows(form)[row].values.proto;
		form.remove(IFACES, row);
		const peers = rows(form, CHILDREN).length;
		pending[0].reply({ ...onePeer, values: { private_key: K.new } });
		await run;
		assert.equal(rows(form)[row].values.proto, proto);
		assert.equal(rows(form)[row].removed, true);
		assert.equal(rows(form, CHILDREN).length, peers);
		assert.deepEqual(panels.view(b.key)!.said, [{ text: 'The row isn\'t there any more.', error: true }]);
		// and with the row removed already, no call
		await panels.run(b.key);
		assert.equal(pending.length, 1);
		assert.deepEqual(panels.view(b.key)!.said, [{ text: 'The row isn\'t there any more.', error: true }]);
	}
});

test('limits count bytes: a text of three-byte characters over 32 KiB, a call over 60 KiB', async () => {
	const { form } = await loaded();
	const { ubus, pending } = held();
	const panels = new ActionPanels(ubus, 'router');
	const vpn = rowOf(form, 'vpn');
	const [b] = rowButtons(form, PROTOCOLS, IFACES, vpn, true, offered);
	panels.press(form, PROTOCOLS, IFACES, b);
	panels.type(b.key, 'text', '€'.repeat(10923)); // 32 769 bytes
	await panels.run(b.key);
	assert.equal(panels.view(b.key)!.fields[0].error, 'Longer than 32 KiB');
	panels.type(b.key, 'text', '€'.repeat(10922));
	void panels.run(b.key);
	assert.equal(pending.length, 1);
	panels.close(b.key);
	const long = { ...b, action: { ...b.action, fields: [{ name: 'text', label: 'Text', type: 'text' as const }] } };
	panels.press(form, PROTOCOLS, IFACES, long);
	panels.type(b.key, 'text', '€'.repeat(21000)); // 63 000 bytes in 21 000 characters
	await panels.run(b.key);
	assert.deepEqual(panels.view(b.key)!.said, [{ text: 'Too long to send (at most 60 KiB in all)', error: true }]);
	assert.equal(pending.length, 1);
});

test('what the router says of a tunnel is held to plain text: a status value, a list\'s entry, a computed value (and that by its source field\'s validator)', async () => {
	const esc = '\u001b]0;owned\u0007Phone';
	const data = { interfaces: [{ name: 'vpn', public_key: esc, listen_port: 51820, peers: [{ title: esc, endpoint: 'a\nb', recent: true, handshake_age: 5, rx: 1, tx: 2, allowed_ips: ['10.0.0.2/32', '‮evil'] }] }] };
	const view = protoStatusView(WG, 'vpn', { status: 'ok', data })!;
	assert.ok(!JSON.stringify(view).includes('owned'));
	assert.ok(!JSON.stringify(view).includes('\\u001b'));
	const [values, table] = view.blocks as any[];
	assert.equal(values.items[0].value.text, '(not plain text)');
	assert.equal(table.rows[0][0].text, '(not plain text)');
	assert.equal(table.rows[0][3].text, '(not plain text)');
	assert.equal(table.rows[0][6].text, '10.0.0.2/32, (not plain text)');
	assert.equal(values.items[1].value.text, 'port 51820');
	for (const public_key of [esc, 'not a key']) {
		const { form } = await loaded({ 'wireguard-sewr.get_public_key': () => ({ result: [0, { public_key }] }) });
		const vpn = rowOf(form, 'vpn');
		await settle();
		assert.equal(rows(form)[vpn].values['.public_key'] ?? '', '');
		assert.match(rows(form)[vpn].hints['.public_key'], /^Can't work it out/);
	}
});

test('an edited key still settling when the screen goes, or the form loads again, is never sent', async () => {
	for (const end of ['stop', 'load'] as const) {
		const { r, form } = await loaded();
		await settle();
		form.change(IFACES, 'private_key', K.peerPriv, rowOf(form, 'vpn'));
		if (end === 'stop') form.stop();
		else {
			form.change(IFACES, 'private_key', K.priv, rowOf(form, 'vpn'));
			await form.load();
		}
		await settle(COMPUTED_WAIT);
		assert.ok(!r.wg.some(c => c.includes(K.peerPriv)), end);
	}
});

test('a child row\'s type: at most 48 characters; a list\'s values in a summary between commas', async () => {
	assert.equal(childProto(`${'a'.repeat(16)}_${'b'.repeat(31)}`), 'a'.repeat(16));
	assert.equal(childProto(`${'a'.repeat(16)}_${'b'.repeat(32)}`), undefined);
	const { form } = await loaded();
	form.change(CHILDREN, 'allowed_ips', ['10.0.0.2/32', 'fd00::2/128'], 0);
	assert.match(rows(form, CHILDREN)[0].summary ?? '', /10\.0\.0\.2\/32, fd00::2\/128/);
});

test('panels of rows gone (removed, or not there after a load): what they showed isn\'t kept', async () => {
	const { r, form } = await loaded({ 'wireguard-sewr.export_peer': () => ({ result: [0, { text: 'secret', name: 'x.conf' }] }) });
	const panels = new ActionPanels(r.ubus, 'router');
	const [b] = rowButtons(form, PROTOCOLS, CHILDREN, 0, true, offered);
	panels.press(form, PROTOCOLS, CHILDREN, b);
	await panels.run(b.key);
	assert.equal(panels.view(b.key)!.show?.name, 'x.conf');
	panels.prune();
	assert.equal(panels.view(b.key)!.show?.name, 'x.conf');
	form.remove(CHILDREN, 0);
	panels.prune();
	assert.equal(panels.view(b.key), undefined);
});

test('C1 controls in a status value, and in a peer\'s title: not drawn', async () => {
	const bad = '\u009d8;;http://evil\u0007Click\u009d8;;\u0007';
	const data = { interfaces: [{ name: 'vpn', public_key: '\u009b8m', peers: [{ title: bad }] }] };
	const [values, table] = protoStatusView(WG, 'vpn', { status: 'ok', data })!.blocks as any[];
	assert.equal(values.items[0].value.text, '(not plain text)');
	assert.equal(table.rows[0][0].text, '(not plain text)');
	const { form } = await loaded();
	form.change(CHILDREN, 'description', bad, 0);
	assert.equal(rows(form, CHILDREN)[0].title, '(not plain text)');
	form.change(CHILDREN, 'description', '\u001b[2Jx', 0);
	assert.equal(rows(form, CHILDREN)[0].title, '(not plain text)');
	form.change(CHILDREN, 'description', 'Phone 2', 0);
	assert.equal(rows(form, CHILDREN)[0].title, 'Phone 2');
});

test('a removal undone brings back only what that removal took: a peer removed on purpose after a Discard stays removed', async () => {
	const { r, form } = await loaded();
	form.remove(IFACES, rowOf(form, 'vpn'));
	form.reset();
	form.remove(CHILDREN, 0);
	form.remove(IFACES, rowOf(form, 'vpn'));
	form.restore(IFACES, rowOf(form, 'vpn'));
	assert.deepEqual(rows(form, CHILDREN).map(p => p.removed), [true, false, false]);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [['remove', 'cfg0a1234']]);
});

test('a fill landing during a Save stays an edit the form shows, for the next Save', async () => {
	const { form } = await loaded();
	const { ubus, pending } = held();
	const panels = new ActionPanels(ubus, 'router');
	const lan = rowOf(form, 'lan');
	const [b] = rowButtons(form, PROTOCOLS, IFACES, lan, true, offered);
	panels.press(form, PROTOCOLS, IFACES, b);
	panels.type(b.key, 'text', '[Interface]');
	const run = panels.run(b.key);
	form.change(IFACES, 'auto', '0', rowOf(form, 'vpn2'));
	const saving = form.save();
	pending[0].reply({ values: { listen_port: '51000' } });
	await run;
	assert.equal(await saving, true);
	assert.equal(rows(form)[rowOf(form, 'lan')].values.proto, 'wireguard');
	assert.equal(rows(form)[rowOf(form, 'lan')].values.listen_port, '51000');
	assert.equal(form.state.dirty, true);
});

test('a summary is held to plain text: an interface\'s and a peer\'s', async () => {
	const { form } = await loaded();
	form.change(CHILDREN, 'endpoint_host', '\u001b]0;pwned\u0007', 1);
	assert.ok(!(rows(form, CHILDREN)[1].summary ?? '').includes('pwned'));
	assert.match(rows(form, CHILDREN)[1].summary ?? '', /\(not plain text\)/);
	form.change(CHILDREN, 'endpoint_host', '\u009d0;pwned\u0007', 1);
	assert.ok(!(rows(form, CHILDREN)[1].summary ?? '').includes('pwned'));
	form.change(IFACES, 'listen_port', '\u009b8m', rowOf(form, 'vpn'));
	assert.ok(!(rows(form)[rowOf(form, 'vpn')].summary ?? '').includes('\u009b'));
});

test('a removal goes by the interface\'s own protocol, no list needed: as edited or as loaded; a section of another name stays; sewr\'s own protocols take nothing', async () => {
	const extra: Section[] = [
		{ '.anonymous': false, '.type': 'interface', '.name': 'gone', proto: 'static', ipaddr: ['10.1.0.1/24'] },
		{ '.anonymous': true, '.type': 'foo_gone', '.name': 'cfgfoo', x: '1' },
		{ '.anonymous': true, '.type': 'static_gone', '.name': 'cfgsta', x: '1' },
		{ '.anonymous': false, '.type': 'interface', '.name': 'tun', proto: 'nope', x: '1' },
		{ '.anonymous': true, '.type': 'nope_tun', '.name': 'cfgnope', x: '1' },
		{ '.anonymous': true, '.type': 'foo_tun', '.name': 'cfgfoo2', x: '1' },
	];
	const r = uciRouter(Date.now, { network: [...network, ...extra], firewall: [], wireless: [], dhcp: [] });
	const uci = new Uci(r.ubus);
	const form = new FormState<InterfacesContext>(uci, interfaceForm(builtInProtocols), { changes: new Changes(uci) });
	await form.load();
	form.remove(IFACES, rowOf(form, 'gone'));
	form.remove(IFACES, rowOf(form, 'tun'));
	// switched in this edit: the saved protocol's rows go too
	form.change(IFACES, 'proto', 'static', rowOf(form, 'vpn'));
	form.remove(IFACES, rowOf(form, 'vpn'));
	assert.equal(await form.save(), true);
	const gone = r.changes('network').map(c => c[1]);
	assert.deepEqual([...gone].sort(), ['cfg0a1234', 'cfg0b1234', 'cfgnope', 'gone', 'tun', 'vpn']);
});

// a Save that stops at the delete of one section (then failing no more once told)
async function stoppedAt(section: string) {
	const r = wgRouter();
	const uci = new Uci(r.ubus);
	const base = r.override!;
	let stop = true;
	r.override = c => (stop && c.object === 'uci' && c.method === 'delete' && c.params.section === section ? { result: [6] } : base(c));
	const changes = new Changes(uci);
	const form = new FormState<InterfacesContext>(uci, interfaceForm(builtInProtocols), { changes });
	await form.load();
	form.remove(IFACES, rowOf(form, 'vpn'));
	assert.equal(await form.save(), false);
	return { r, form, changes, go: () => (stop = false) };
}
const removing = (r: ReturnType<typeof wgRouter>) => r.changes('network').filter(c => c[0] === 'remove').map(c => c[1]).sort();

test('a Save stopped part way: never an interface before its rows; Undo or Discard leave what\'s staged to the changes bar, which brings them back', async () => {
	const first = await stoppedAt('cfg0a1234');
	assert.deepEqual(removing(first.r), []);
	const { r, form, changes } = await stoppedAt('vpn');
	assert.deepEqual(removing(r), ['cfg0a1234', 'cfg0b1234']);
	// Discard: the interface back, its rows' removal still staged, shown in the bar
	form.reset();
	assert.equal(rows(form)[rowOf(form, 'vpn')].removed, false);
	assert.equal(peersOf(form, 'wireguard_vpn'), 0);
	assert.deepEqual(removing(r), ['cfg0a1234', 'cfg0b1234']);
	await changes.revert();
	await form.load();
	assert.equal(peersOf(form, 'wireguard_vpn'), 2);
	assert.equal(form.state.dirty, false);
});

test('a removed interface carried over a load takes its rows again: Revert after a failed Save, then Save or Undo', async () => {
	const { r, form, changes, go } = await stoppedAt('vpn');
	go();
	await changes.revert();
	await form.load();
	assert.deepEqual(rows(form, CHILDREN).filter(p => p.values[TYPE] === 'wireguard_vpn').map(p => p.removed), [true, true]);
	form.restore(IFACES, rowOf(form, 'vpn'));
	assert.deepEqual(rows(form, CHILDREN).map(p => p.removed), [false, false, false]);
	assert.equal(form.state.dirty, false);
	form.remove(IFACES, rowOf(form, 'vpn'));
	assert.equal(await form.save(), true);
	assert.deepEqual(removing(r), ['cfg0a1234', 'cfg0b1234', 'vpn']);
	assert.equal(form.state.dirty, false);
});

test('an interface\'s own protocol counts only as a child list\'s could: another interface\'s row stays', async () => {
	const extra: Section[] = [
		{ '.anonymous': false, '.type': 'interface', '.name': 'b', proto: 'wireguard_a' },
		{ '.anonymous': false, '.type': 'interface', '.name': 'a_b', proto: 'wireguard' },
		{ '.anonymous': true, '.type': 'wireguard_a_b', '.name': 'cfgab', public_key: K.peer },
	];
	const r = uciRouter(Date.now, { network: [...network, ...extra], firewall: [], wireless: [], dhcp: [] });
	const uci = new Uci(r.ubus);
	const form = new FormState<InterfacesContext>(uci, interfaceForm(builtInProtocols), { changes: new Changes(uci) });
	await form.load();
	form.remove(IFACES, rowOf(form, 'b'));
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network').map(c => c[1]), ['b']);
});

test('a new peer on an interface switched away: neither checked nor staged while it doesn\'t show, there again on a switch back', async () => {
	const { r, form } = await loaded();
	const vpn = rowOf(form, 'vpn');
	const j = form.add(CHILDREN, { [TYPE]: 'wireguard_vpn' }); // an empty row: its public key is required
	form.change(IFACES, 'proto', 'dhcp', vpn);
	form.change(IFACES, 'device', 'br-lan', vpn);
	assert.equal(form.state.valid, true, 'it blocks nothing');
	form.change(IFACES, 'proto', 'wireguard', vpn);
	assert.equal(rows(form, CHILDREN)[j].title, 'New peer');
	assert.equal(form.state.valid, false, 'back with its error');
	form.change(IFACES, 'proto', 'dhcp', vpn);
	assert.equal(await form.save(), true);
	assert.ok(!r.changes('network').some(c => c[1] === 'cfg000001' || c[2] === 'wireguard_vpn' || c.includes('wireguard_vpn')));
});

test('an edit of a saved peer is held too: its interface switched away, it isn\'t staged', async () => {
	const { r, form } = await loaded();
	form.change(CHILDREN, 'description', 'Held', 0);
	form.change(IFACES, 'proto', 'dhcp', rowOf(form, 'vpn'));
	form.change(IFACES, 'device', 'br-lan', rowOf(form, 'vpn'));
	assert.equal(await form.save(), true);
	assert.ok(!r.changes('network').some(c => c[1] === 'cfg0a1234'));
});

test('what a package\'s protocol asks of rpcd: alternatives, any of them whole', () => {
	const e = checkExtensions([{ name: 'wireguard.json', key: '1', text: DEF }]);
	const p = e.definitions[0].contributions[0].value as Protocol;
	assert.ok(p.status!.checks.every(Array.isArray));
	assert.ok(Array.isArray(p.rowActions![0].checks[0]));
});

test('a peer deleted, then its interface switched: the delete is staged all the same', async () => {
	const { r, form } = await loaded();
	form.remove(CHILDREN, 0);
	form.change(IFACES, 'proto', 'dhcp', rowOf(form, 'vpn'));
	form.change(IFACES, 'device', 'br-lan', rowOf(form, 'vpn'));
	assert.equal(await form.save(), true);
	assert.ok(r.changes('network').some(c => c[0] === 'remove' && c[1] === 'cfg0a1234' && c.length === 2));
});

test('held rows with unsaved work are said at the protocol; rows as saved aren\'t', async () => {
	const { form } = await loaded();
	const vpn = rowOf(form, 'vpn');
	form.change(IFACES, 'proto', 'dhcp', vpn);
	assert.equal(rows(form)[vpn].hints.proto, undefined);
	form.change(IFACES, 'proto', 'wireguard', vpn);
	form.change(CHILDREN, 'description', 'Held', 0);
	form.change(IFACES, 'proto', 'dhcp', vpn);
	assert.equal(rows(form)[vpn].hints.proto, 'Unsaved changes to its peers are dropped if you save with this protocol.');
});

test('a fill says a field the other values hide apart from what it set', async () => {
	const conf = { values: { private_key: K.new, mtu: '1420' } };
	const ctx = await loaded({ 'wireguard-sewr.parse_conf': () => ({ result: [0, conf] }) });
	const { form } = ctx;
	const proto = { ...WG, fields: WG.fields.map(f => (f.option === 'mtu' ? { ...f, depends: [{ fwmark: '1' }] } : f)) };
	form.redefine(interfaceForm([...builtInProtocols, proto], { ask: () => ({ calls: [], take: () => {} }), may: ctx.r.may }));
	const panels = new ActionPanels(ctx.r.ubus, 'router');
	const i = rowOf(form, 'vpn');
	const b = rowButtons(form, [proto], IFACES, i, true, ['wireguard']).find(x => x.action.id === 'import')!;
	panels.press(form, [proto], IFACES, b);
	panels.type(b.key, 'text', '[Interface]');
	await panels.run(b.key);
	const said = panels.view(b.key)!.said.map(s => s.text);
	assert.ok(said.some(t => /^Set, though not shown with these settings: .*MTU/.test(t)), said.join('|'));
});

test('a failed call\'s words are held in a panel; a value in the closed row of an interface too', async () => {
	const ctx = await loaded({ 'wireguard-sewr.parse_conf': () => ({ error: { code: -1, message: 'x\x1b]0;t\x07' } }) });
	const { form } = ctx;
	const i = rowOf(form, 'vpn');
	const panels = new ActionPanels({ call: async () => { throw new Error('bad \x1b]52;c;x\x07'); } } as unknown as Ubus, 'router');
	const b = rowButtons(form, PROTOCOLS, IFACES, i, true, ['wireguard']).find(x => x.action.id === 'import')!;
	panels.press(form, PROTOCOLS, IFACES, b);
	panels.type(b.key, 'text', '[Interface]');
	await panels.run(b.key);
	assert.match(panels.view(b.key)!.said[0].text, /: \(not plain text\)$/);
	const summary = interfaceForm(PROTOCOLS).sections.find(s => s.id === 'interfaces') as { summary: (v: Record<string, string>) => string };
	const s = summary.summary({ proto: 'we\x1bird', device: 'd\x9d', ip6assign: '6\x07' });
	assert.equal(s, '(not plain text) · (not plain text) · IPv6 /(not plain text)');
});
