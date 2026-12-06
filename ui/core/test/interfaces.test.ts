import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Changes } from '../src/changes.ts';
import { FormState } from '../src/form-state.ts';
import { allFields, NAME, type RepeatedSection, validateField, validators } from '../src/form.ts';
import { ALLOWED } from '../src/uci-forms.ts';
import { DEVICE_OPTIONS, LINK_OPTIONS, PORT_OPTIONS } from '../src/protocols.ts';
import { toggleChoice } from '../src/views/form.ts';
import { hostAddress, interfaceOf, loadInterfaceStates, parseInterfaceStates } from '../src/interface-state.ts';
import { loadNetworkSite, type NetworkSite, networkApplyNote } from '../src/apply-notes.ts';
import {
	bridgePorts, builtInDevices, parseVlanPort, vlanPortSpec, zoneChanges, builtInProtocols, type DeviceType, interfaceAction, interfaceForm, interfaceSettings, type Protocol, interfaceValidators as v, loadInterfacesContext, protoChoices,
} from '../src/interfaces.ts';
import { Uci } from '../src/client.ts';
import { readFileSync } from 'node:fs';
import { checkExtensions, contributionState, type GuardAnswers } from '../src/ext.ts';
import { SLOTS } from '../src/slots.ts';
import { TERMINAL_CLIENT, WEB_CLIENT } from '../src/views/common.ts';
import { ZoneAssign, zoneField, zoneOf, zoneOffered, InterfaceActions, interfaceActionQuestion, interfaceProtocols, interfaceStatus, interfacesNote } from '../src/views/interfaces.ts';
import { type Section, uciRouter } from './router.ts';
import { bad, ok } from './validate.ts';

// /etc/config/network as OpenWrt 25.12 has it on a router with a WAN port,
// a guest network and a VLAN-filtering bridge for a lab (rpcd's `uci get`,
// dev container), and the configs that name its interfaces
const network: Section[] = [
	{ '.anonymous': false, '.type': 'interface', '.name': 'loopback', device: 'lo', proto: 'static', ipaddr: ['127.0.0.1/8'] },
	{ '.anonymous': false, '.type': 'globals', '.name': 'globals', ula_prefix: 'fd00:db8:a::/48' },
	{ '.anonymous': true, '.type': 'device', '.name': 'cfg030f15', name: 'br-lan', type: 'bridge', ports: ['eth0'] },
	{ '.anonymous': false, '.type': 'interface', '.name': 'lan', device: 'br-lan', proto: 'static', ipaddr: ['192.168.1.1/24'], ip6assign: '60' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'wan', device: 'eth1', proto: 'dhcp' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'wan6', device: '@wan', proto: 'dhcpv6' },
	{ '.anonymous': true, '.type': 'device', '.name': 'cfg070f15', name: 'br-guest', type: 'bridge', ports: ['eth2'] },
	{ '.anonymous': false, '.type': 'interface', '.name': 'guest', device: 'br-guest', proto: 'static', ipaddr: '192.168.2.1', netmask: '255.255.255.0' },
	{ '.anonymous': true, '.type': 'device', '.name': 'cfg090f15', name: 'br-lab', type: 'bridge', vlan_filtering: '1', ports: ['eth3'] },
	{ '.anonymous': true, '.type': 'bridge-vlan', '.name': 'cfg0a1e0b', device: 'br-lab', vlan: '10', ports: ['eth3:t'] },
	{ '.anonymous': false, '.type': 'interface', '.name': 'vpn', proto: 'l2tp', server: 'vpn.example.net', password: 'secret' },
];
const firewall: Section[] = [
	{ '.anonymous': true, '.type': 'zone', '.name': 'cfg02dc81', name: 'lan', network: ['lan'] },
	{ '.anonymous': true, '.type': 'zone', '.name': 'cfg03dc81', name: 'wan', network: ['wan', 'wan6'] },
	{ '.anonymous': true, '.type': 'zone', '.name': 'cfg04dc81', name: 'guest', network: 'guest' },
];
const wireless: Section[] = [
	{ '.anonymous': false, '.type': 'wifi-iface', '.name': 'default_radio0', device: 'radio0', network: 'lan', ssid: 'OpenWrt' },
	{ '.anonymous': false, '.type': 'wifi-iface', '.name': 'guestwifi', device: 'radio0', network: ['guest'], ssid: 'Guest' },
];
const dhcp: Section[] = [
	{ '.anonymous': false, '.type': 'dhcp', '.name': 'lan', interface: 'lan', start: '100', limit: '150' },
	{ '.anonymous': false, '.type': 'dhcp', '.name': 'wan', interface: 'wan', ignore: '1' },
	{ '.anonymous': true, '.type': 'dhcp', '.name': 'cfg03411c', interface: 'guest', start: '100', limit: '50' },
];
// netifd's devices (network.device status, trimmed) and protocol handlers
const devices = {
	'br-guest': { type: 'bridge', devtype: 'bridge', up: true, 'bridge-members': ['eth2'] },
	'br-lan': { type: 'bridge', devtype: 'bridge', up: true, 'bridge-members': ['eth0'] },
	eth0: { type: 'Network device', devtype: 'ethernet', up: true },
	eth1: { type: 'Network device', devtype: 'ethernet', up: true },
	eth2: { type: 'Network device', devtype: 'ethernet', up: true },
	eth3: { type: 'Network device', devtype: 'ethernet', up: true },
	eth10: { type: 'Network device', devtype: 'ethernet', up: false },
	'phy0-ap0': { type: 'Network device', devtype: 'wlan', up: true },
	lo: { type: 'Network device', up: true },
};
const handlers = { dhcp: {}, dhcpv6: {}, static: {} }; // no ppp installed
// network.interface dump as netifd answers (dev container, trimmed)
const dump = {
	interface: [
		{ interface: 'guest', up: true, pending: false, available: true, autostart: true, uptime: 62, l3_device: 'br-guest', proto: 'static', device: 'br-guest', 'ipv4-address': [{ address: '192.168.2.1', mask: 24 }] },
		{
			interface: 'lan', up: true, pending: false, available: true, autostart: true, uptime: 93, l3_device: 'br-lan', proto: 'static', device: 'br-lan',
			'ipv4-address': [{ address: '192.168.1.1', mask: 24 }], 'ipv6-address': [],
			'ipv6-prefix-assignment': [{ address: 'fd00:db8:b::', mask: 60, 'local-address': { address: 'fd00:db8:b::1', mask: 60 } }],
		},
		{ interface: 'loopback', up: true, proto: 'static', l3_device: 'lo', device: 'lo', 'ipv4-address': [{ address: '127.0.0.1', mask: 8 }] },
		{ interface: 'wan', up: false, pending: true, available: true, autostart: true, proto: 'dhcp', device: 'eth1' },
		{ interface: 'wan6', up: false, pending: false, available: false, autostart: false, proto: 'dhcpv6', errors: [{ subsystem: 'interface', code: 'NO_DEVICE' }] },
	],
};

type Reply = (p: any) => object;
const replies: Record<string, Reply> = {
	'network.device.status': () => ({ result: [0, devices] }),
	'network.get_proto_handlers': () => ({ result: [0, handlers] }),
	'network.interface.dump': () => ({ result: [0, dump] }),
	'network.interface.up': p => ({ result: [p.interface === 'nosuch' ? 4 : 0] }),
	'network.interface.down': p => ({ result: [p.interface === 'nosuch' ? 4 : 0] }),
};

// the fake router with the configs and netifd; more: replies instead
function netRouter(more: Record<string, Reply | undefined> = {}, net = network) {
	const r = uciRouter(Date.now, { network: net, firewall, wireless, dhcp });
	const all = { ...replies, ...more };
	r.override = c => {
		const key = `${c.object}.${c.method}`;
		return key in all ? all[key]?.(c.params) ?? { error: { code: -32002, message: 'Access denied' } } : undefined;
	};
	return r;
}

const IFACES = 0, BRIDGES = 1;
const rows = (form: FormState<any>, i = IFACES) => form.state.sections[i].rows;
const fields = (form: FormState<any>, row: number, i = IFACES) => rows(form, i)[row].fields.map(f => f.option);
const field = (form: FormState<any>, row: number, option: string, i = IFACES) => rows(form, i)[row].fields.find(f => f.option === option);
const rowOf = (form: FormState<any>, name: string) => rows(form).findIndex(r => r.name === name);

async function loaded(more: Record<string, Reply | undefined> = {}, net = network) {
	const r = netRouter(more, net);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, interfaceSettings, { changes: new Changes(uci) });
	await form.load();
	return { r, uci, form };
}

test('validators: interface addresses, host names to send, device names', () => {
	ok(v.ipv4Address, '192.168.1.1/24', '10.0.0.1/255.0.0.0', '192.168.1.1', '10.0.0.1/32', '10.0.0.0/31');
	bad(v.ipv4Address, '192.168.1.0/24', '192.168.1.255/24', '192.168.1.1/33', '192.168.1.1/255.0.255.0', 'fd00::1/64', '192.168.1/24', '1.2.3.4/24/1');
	assert.match(v.ipv4Address('192.168.1.0/24')!, /network address of 192.168.1.0\/24/);
	ok(v.sentHostname, 'router', '*', 'my-router');
	bad(v.sentHostname, 'my router', '**');
	ok(v.deviceName, 'br-lan', 'eth0.2', 'a'.repeat(15));
	bad(v.deviceName, 'a'.repeat(16), 'br lan', 'br/lan', 'br:1', '');
});

test('ports: netifd\'s devices but bridges, Wi-Fi and the loopback, in natural order', () => {
	assert.deepEqual(bridgePorts(devices), ['eth0', 'eth1', 'eth2', 'eth3', 'eth10']);
	assert.deepEqual(bridgePorts(undefined), []);
});

test('context: zones, what names each interface, DHCP, section names, VLANs, ports and protocols in one request', async () => {
	const r = netRouter();
	const ctx = await loadInterfacesContext(new Uci(r.ubus));
	assert.equal(r.requests.length, 1);
	assert.deepEqual(ctx.zones, { lan: ['lan'], wan: ['wan'], wan6: ['wan'], guest: ['guest'] });
	assert.deepEqual(ctx.refs.guest, ['firewall zone guest', 'Wi-Fi network “Guest”', 'its DHCP server settings']);
	assert.deepEqual(ctx.refs.wan, ['interface wan6 (its device is @wan)', 'firewall zone wan', 'its DHCP server settings']);
	assert.deepEqual(ctx.dhcp, { lan: true, wan: false, guest: true });
	assert.ok(ctx.names.includes('globals') && ctx.names.includes('loopback') && ctx.names.includes('cfg030f15'));
	assert.deepEqual(ctx.vlans, { 'br-lab': ['10'] });
	assert.deepEqual(ctx.ports, ['eth0', 'eth1', 'eth2', 'eth3', 'eth10']);
	assert.deepEqual(ctx.protos, ['dhcp', 'dhcpv6', 'static']);
	// without the other configs and netifd's calls (no ACL): what's left
	const bare = netRouter({ 'network.device.status': undefined, 'network.get_proto_handlers': undefined });
	bare.override = c => (c.object.startsWith('network') || (c.object === 'uci' && c.params.config !== 'network')
		? { error: { code: -32002, message: 'Access denied' } } : undefined);
	const less = await loadInterfacesContext(new Uci(bare.ubus));
	assert.deepEqual([less.zones, less.dhcp, less.ports, less.protos], [{}, {}, undefined, undefined]);
	assert.deepEqual(less.refs, { wan: ['interface wan6 (its device is @wan)'] });
});

test('interfaces form: loopback left out, a line per interface, fields per protocol', async () => {
	const { r, form } = await loaded();
	assert.equal(r.requests.length, 2); // the form and staged changes, the context
	assert.deepEqual(rows(form).map(x => [x.title, x.summary]), [
		['lan', 'Static address · 192.168.1.1/24 · br-lan · zone lan · IPv6 /60'],
		['wan', 'DHCP client · eth1 · zone wan'],
		['wan6', 'DHCPv6 client · @wan · zone wan'],
		['guest', 'Static address · 192.168.2.1 · br-guest · zone guest'],
		['vpn', 'l2tp'],
	]);
	const v6 = ['ip6addr', 'ip6gw', 'ip6prefix'];
	assert.deepEqual(fields(form, 0), ['proto', 'device', 'ipaddr', 'gateway', ...v6, 'dns', 'metric', 'dns_metric', 'dns_search', 'ip4table', 'ip6table', 'ip6assign', 'ip6hint', 'ip6class', 'ip6ifaceid', 'ip6weight', 'force_link', 'auto']);
	assert.deepEqual(fields(form, 1), ['proto', 'device', 'hostname', 'peerdns', 'defaultroute', 'metric', 'dns_metric', 'dns_search', 'ip4table', 'ip6table', 'force_link', 'auto']);
	assert.deepEqual(fields(form, 2), ['proto', 'device', 'reqaddress', 'reqprefix', 'peerdns', 'defaultroute', 'metric', 'dns_metric', 'dns_search', 'ip4table', 'ip6table', 'sourcefilter', 'delegate', 'force_link', 'auto']);
	assert.deepEqual(fields(form, 3), ['proto', 'device', 'ipaddr', 'netmask', 'gateway', ...v6, 'dns', 'metric', 'dns_metric', 'dns_search', 'ip4table', 'ip6table', 'ip6assign', 'force_link', 'auto']);
	// a protocol this page doesn't know: only what every interface has
	assert.deepEqual(fields(form, 4), ['proto', 'auto']);
	// the protocols netifd has (no ppp here), the loaded one as it is
	assert.deepEqual(field(form, 4, 'proto')!.choices!.map(([p]) => p), ['static', 'dhcp', 'dhcpv6', 'none', 'l2tp']);
	assert.deepEqual(protoChoices().map(([p]) => p), ['static', 'dhcp', 'dhcpv6', 'pppoe', 'none']);
	// devices: the bridges, then the ports (saying which bridge has them), an alias as it is
	assert.deepEqual(field(form, 2, 'device')!.choices, [
		['br-lan', 'br-lan (bridge)'], ['br-guest', 'br-guest (bridge)'], ['br-lab', 'br-lab (bridge)'], ['br-lab.10', 'br-lab.10 (VLAN 10 of br-lab)'],
		['eth0', 'eth0 (a port of br-lan)'], ['eth1', 'eth1'], ['eth2', 'eth2 (a port of br-guest)'], ['eth3', 'eth3 (a port of br-lab)'], ['eth10', 'eth10'],
		['@wan', '@wan'],
	]);
	assert.deepEqual(rows(form, BRIDGES).map(x => [x.title, x.summary]), [
		['br-lan', 'eth0'], ['br-guest', 'eth2'], ['br-lab', 'eth3 · VLAN filtering (VLAN 10)'],
	]);
	assert.deepEqual(field(form, 0, 'ports', BRIDGES)!.choices!.map(([p]) => p), ['eth0', 'eth1', 'eth2', 'eth3', 'eth10']);
});

test('a protocol switch removes the old protocol\'s options, as LuCI does; metric and boot stay', async () => {
	const net = network.map(s => (s['.name'] === 'lan'
		? { ...s, gateway: '192.168.1.254', dns: ['9.9.9.9'], metric: '10', auto: '1' } : s['.name'] === 'wan' ? { ...s, hostname: '*', peerdns: '0', dns: ['1.1.1.1'] } : s));
	// with ppp installed
	const { r, form } = await loaded({ 'network.get_proto_handlers': () => ({ result: [0, { ...handlers, ppp: {}, pppoe: {} }] }) }, net);
	const lan = rowOf(form, 'lan'), wan = rowOf(form, 'wan');
	form.change(IFACES, 'proto', 'dhcp', lan);
	// the IPv6 assignment stays: it's every protocol's
	assert.deepEqual(fields(form, lan), ['proto', 'device', 'hostname', 'peerdns', 'defaultroute', 'metric', 'dns_metric', 'dns_search', 'ip4table', 'ip6table', 'ip6assign', 'ip6hint', 'ip6class', 'ip6ifaceid', 'ip6weight', 'force_link', 'auto']);
	assert.equal(form.state.valid, true);
	// static → DHCP: the address, gateway and DNS servers go; peerdns,
	// defaultroute were never set (rpcd would refuse to delete them)
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [
		['set', 'lan', 'proto', 'dhcp'], ['remove', 'lan', 'ipaddr'], ['remove', 'lan', 'gateway'], ['remove', 'lan', 'dns'],
	]);
	// and back: the address is needed again
	form.change(IFACES, 'proto', 'static', lan);
	assert.equal(await form.save(), false);
	assert.equal(rows(form)[lan].errors.ipaddr, 'Add at least one entry');
	form.change(IFACES, 'ipaddr', ['192.168.1.1/24'], lan);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network').slice(4), [
		['set', 'lan', 'proto', 'static'], ['remove', 'lan', 'ipaddr'], ['list-add', 'lan', 'ipaddr', '192.168.1.1/24'],
	]);
	// DHCP → PPPoE: the custom DNS servers stay (peerdns off), the host name goes
	form.change(IFACES, 'proto', 'pppoe', wan);
	assert.deepEqual(fields(form, wan), ['proto', 'device', 'username', 'password', 'service', 'ac', 'peerdns', 'dns', 'defaultroute', 'metric', 'dns_metric', 'dns_search', 'ip4table', 'ip6table', 'sourcefilter', 'delegate', 'force_link', 'auto']);
	assert.equal(field(form, wan, 'password')!.secret, true);
	form.change(IFACES, 'username', 'me@isp', wan);
	form.change(IFACES, 'password', ' pass word ', wan);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network').slice(7), [
		['set', 'wan', 'proto', 'pppoe'], ['set', 'wan', 'username', 'me@isp'], ['set', 'wan', 'password', ' pass word '], ['remove', 'wan', 'hostname'],
	]);
	// PPPoE → static (after applying): the PPPoE options and the peer's go
	r.commit('network');
	await form.load();
	form.change(IFACES, 'proto', 'static', wan);
	form.change(IFACES, 'ipaddr', ['203.0.113.2/24'], wan);
	form.change(IFACES, 'gateway', '203.0.113.1', wan);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [
		['set', 'wan', 'proto', 'static'], ['remove', 'wan', 'ipaddr'], ['list-add', 'wan', 'ipaddr', '203.0.113.2/24'], ['set', 'wan', 'gateway', '203.0.113.1'],
		['remove', 'wan', 'username'], ['remove', 'wan', 'password'], ['remove', 'wan', 'peerdns'],
	]);
});

// a package's protocol with an MTU field of its own (the GRE fixture)
const GRE = checkExtensions([{ name: 'gre.json', key: '1', text: readFileSync(new URL('./fixtures/gre.json', import.meta.url), 'utf8') }])
	.definitions[0].contributions[0].value as Protocol;

test('a protocol\'s own fields where the form had them: static\'s before the routed prefixes, the others\' after, also as staged; an MTU no field of PPPoE showed kept on a switch', async () => {
	const net = network.map(s => (s['.name'] === 'wan' ? { ...s, ip6prefix: ['2001:db8:1::/48'] } : s));
	const { r, form } = await loaded({}, net);
	form.redefine(interfaceForm([...builtInProtocols, GRE]));
	const wan = rowOf(form, 'wan');
	assert.deepEqual(fields(form, wan).slice(0, 4), ['proto', 'device', 'ip6prefix', 'hostname']);
	form.change(IFACES, 'hostname', 'router', wan);
	form.change(IFACES, 'ip6prefix', ['2001:db8:2::/48'], wan);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [['remove', 'wan', 'ip6prefix'], ['list-add', 'wan', 'ip6prefix', '2001:db8:2::/48'], ['set', 'wan', 'hostname', 'router']]);
	// PPPoE with an MTU to GRE (which has one): the MTU stays
	r.commit('network', list => list.map(x => (x['.name'] === 'wan' ? { ...x, proto: 'pppoe', mtu: '1492' } : x)));
	await form.load();
	const before = rows(form)[wan].values;
	form.change(IFACES, 'proto', 'gre', wan);
	assert.equal(rows(form)[wan].values.mtu, '1492');
	form.change(IFACES, 'proto', 'pppoe', wan);
	assert.deepEqual(rows(form)[wan].values, before);
});

test('static addresses: a netmask for an address without prefix, no overlap between enabled interfaces, not the own address as gateway', async () => {
	const { r, form } = await loaded();
	const lan = rowOf(form, 'lan'), guest = rowOf(form, 'guest');
	const errors = () => rows(form)[lan].errors;
	form.change(IFACES, 'ipaddr', ['192.168.2.5/24'], lan);
	await form.save();
	assert.equal(errors().ipaddr, 'Overlaps guest (192.168.2.0/24)');
	// guest not brought up at boot: it may share the subnet
	form.change(IFACES, 'auto', '0', guest);
	assert.equal(errors().ipaddr, undefined);
	form.change(IFACES, 'auto', '1', guest);
	form.change(IFACES, 'ipaddr', ['192.168.5.1'], lan);
	assert.deepEqual(fields(form, lan).slice(2, 4), ['ipaddr', 'netmask']);
	assert.equal(errors().netmask, 'Needed for an address without /prefix');
	// without one netifd takes a /32: inside guest's subnet, it overlaps
	form.change(IFACES, 'ipaddr', ['192.168.2.9'], lan);
	assert.equal(errors().ipaddr, 'Overlaps guest (192.168.2.0/24)');
	form.change(IFACES, 'ipaddr', ['192.168.5.1'], lan);
	form.change(IFACES, 'netmask', '255.255.255.0', lan);
	form.change(IFACES, 'gateway', '192.168.5.1', lan);
	assert.equal(errors().gateway, 'That\'s this interface\'s own address');
	// outside the subnet: taken (as LuCI does), with a hint that no route goes through it
	form.change(IFACES, 'gateway', '10.0.0.1', lan);
	assert.equal(errors().gateway, undefined);
	assert.match(rows(form)[lan].hints.gateway, /^Not in 192\.168\.5\.0\/24: the router can't reach it directly/);
	assert.equal(form.state.valid, true);
	form.change(IFACES, 'gateway', '192.168.5.254', lan);
	assert.deepEqual(rows(form)[lan].hints, {});
	form.change(IFACES, 'gateway', '', lan);
	// a second address: in CIDR notation the netmask goes
	form.change(IFACES, 'ipaddr', ['192.168.5.1/24', '10.1.0.1/16'], lan);
	assert.ok(!fields(form, lan).includes('netmask'));
	assert.equal(form.state.valid, true);
	// the guest's address and netmask as loaded are fine; a port of a bridge isn't a device
	form.change(IFACES, 'device', 'eth2', guest);
	assert.equal(rows(form)[guest].errors.device, 'eth2 is a port of br-guest: use br-guest');
	form.change(IFACES, 'device', 'br-guest', guest);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [['remove', 'lan', 'ipaddr'], ['list-add', 'lan', 'ipaddr', '192.168.5.1/24'], ['list-add', 'lan', 'ipaddr', '10.1.0.1/16']]);
});

test('an address the file has as an option stays one (no rewrite to a list)', async () => {
	const { r, form } = await loaded();
	const guest = rowOf(form, 'guest');
	form.change(IFACES, 'ipaddr', ['192.168.2.2'], guest);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [['set', 'guest', 'ipaddr', '192.168.2.2']]);
	// a second address: a list then
	form.change(IFACES, 'ipaddr', ['192.168.2.2', '192.168.20.1'], guest);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network').slice(1), [
		['remove', 'guest', 'ipaddr'], ['list-add', 'guest', 'ipaddr', '192.168.2.2'], ['list-add', 'guest', 'ipaddr', '192.168.20.1'],
	]);
});

test('a protocol this page doesn\'t know isn\'t switched here (its options would stay)', async () => {
	const { form } = await loaded();
	const vpn = rowOf(form, 'vpn');
	form.change(IFACES, 'auto', '0', vpn);
	assert.equal(form.state.valid, true);
	form.change(IFACES, 'proto', 'dhcp', vpn);
	assert.equal(await form.save(), false);
	assert.match(rows(form)[vpn].errors.proto, /doesn't know the settings of l2tp: switch it in LuCI/);
});

test('add an interface: named, checked, added with its protocol\'s options', async () => {
	const { r, form } = await loaded();
	const row = form.add(IFACES);
	assert.deepEqual(fields(form, row), [NAME, 'proto', 'device', 'ipaddr', 'gateway', 'ip6addr', 'ip6gw', 'ip6prefix', 'dns', 'metric', 'dns_metric', 'dns_search', 'ip4table', 'ip6table', 'ip6assign', 'force_link', 'auto']);
	const nameError = (n: string) => {
		form.change(IFACES, NAME, n, row);
		form.blur(IFACES, NAME, row);
		return rows(form)[row].errors[NAME];
	};
	assert.equal(nameError('loopback'), 'loopback is the router\'s own interface');
	assert.equal(nameError('globals'), 'globals is already a section of the network settings');
	assert.equal(nameError('guest'), 'guest is already taken');
	assert.equal(nameError('iot-net'), 'Only letters, digits and _');
	assert.equal(nameError('a_long_name_for_it'), 'At most 15 characters');
	assert.equal(nameError('iot'), undefined);
	await form.save();
	assert.deepEqual(rows(form)[row].errors, { device: 'Required', ipaddr: 'Add at least one entry' });
	form.change(IFACES, 'device', 'eth10', row);
	form.change(IFACES, 'ipaddr', ['192.168.3.1/24'], row);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [
		['set', 'iot', 'interface'], ['set', 'iot', 'proto', 'static'], ['set', 'iot', 'device', 'eth10'],
		['remove', 'iot', 'ipaddr'], ['list-add', 'iot', 'ipaddr', '192.168.3.1/24'],
	]);
	assert.equal(rows(form).at(-1)!.title, 'iot');
});

test('remove an interface: what still names it is said, and left as it is', async () => {
	const { r, form } = await loaded();
	const guest = rowOf(form, 'guest');
	form.remove(IFACES, guest);
	assert.match(rows(form)[guest].note!, /^Still named by firewall zone guest, Wi-Fi network “Guest”, its DHCP server settings\. Those stay as they are/);
	form.remove(IFACES, rowOf(form, 'vpn'));
	assert.equal(rows(form)[rowOf(form, 'vpn')].note, undefined); // nothing names it
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [['remove', 'guest'], ['remove', 'vpn']]);
	assert.deepEqual(r.changes('wireless'), []);
});

test('bridges: added as a bridge, ports in one bridge only and no interface\'s own; an existing one\'s name is fixed', async () => {
	const { r, form } = await loaded();
	// an existing bridge: its name read-only (VLAN devices and settings name it too)
	assert.equal(field(form, 1, 'name', BRIDGES)!.readOnly, true);
	form.change(BRIDGES, 'name', 'br-visitors', 1);
	assert.equal(form.state.dirty, false);
	const row = form.add(BRIDGES);
	assert.deepEqual(fields(form, row, BRIDGES), ['name', 'ports', 'vlan_filtering', 'macaddr', 'mtu', 'bridge_empty', 'stp', 'ageing_time', 'igmp_snooping', 'multicast_querier', ...DEVICE_OPTIONS]);
	assert.equal(field(form, row, 'name', BRIDGES)!.readOnly, undefined);
	form.change(BRIDGES, 'name', 'br-lan', row);
	form.change(BRIDGES, 'ports', ['eth0'], row);
	await form.save();
	assert.deepEqual(rows(form, BRIDGES)[row].errors, { name: 'Another bridge is called br-lan', ports: 'eth0 is already in br-lan' });
	form.change(BRIDGES, 'name', 'eth10', row);
	form.change(BRIDGES, 'ports', ['eth1'], row);
	assert.deepEqual(rows(form, BRIDGES)[row].errors, { name: 'eth10 is a port', ports: 'wan uses eth1 directly' });
	form.change(BRIDGES, 'name', 'br-iot', row);
	form.change(BRIDGES, 'ports', ['eth10'], row);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [
		['add', 'cfg000001', 'device'], ['set', 'cfg000001', 'name', 'br-iot'], ['remove', 'cfg000001', 'ports'], ['list-add', 'cfg000001', 'ports', 'eth10'],
		['set', 'cfg000001', 'type', 'bridge'],
	]);
	assert.deepEqual(rows(form, BRIDGES).map(x => x.title), ['br-lan', 'br-guest', 'br-lab', 'br-iot']);
	// saved: its name is fixed now too
	assert.equal(field(form, 3, 'name', BRIDGES)!.readOnly, true);
});

// a DSA router's LAN: br-lan filters VLANs, lan runs on its VLAN 1, and a
// VLAN device sits on br-guest
const dsa: Section[] = [
	...network.filter(s => !['cfg030f15', 'lan', 'cfg090f15', 'cfg0a1e0b'].includes(s['.name'] as string)),
	{ '.anonymous': true, '.type': 'device', '.name': 'cfg030f15', name: 'br-lan', type: 'bridge', ports: ['lan1', 'lan2'] },
	{ '.anonymous': true, '.type': 'bridge-vlan', '.name': 'cfg040f15', device: 'br-lan', vlan: '1', ports: ['lan1', 'lan2'] },
	{ '.anonymous': false, '.type': 'interface', '.name': 'lan', device: 'br-lan.1', proto: 'static', ipaddr: ['192.168.1.1/24'] },
	{ '.anonymous': true, '.type': 'device', '.name': 'cfg0c0f15', name: 'br-guest.20', type: '8021q', ifname: 'br-guest', vid: '20' },
];

test('a bridge something still runs on can\'t be removed: an interface (or one on its VLAN), a VLAN section or device', async () => {
	const { r, form } = await loaded({}, dsa);
	assert.deepEqual(form.context!.devices, {});
	const bridge = (name: string) => rows(form, BRIDGES).findIndex(x => x.title === name);
	form.remove(BRIDGES, bridge('br-lan'));
	assert.equal(rows(form, BRIDGES)[bridge('br-lan')].removeError,
		'Can\'t be removed: interface lan, its VLAN 1 run on br-lan. Give them another device first (or remove the VLANs).');
	assert.equal(form.state.valid, false);
	assert.equal(await form.save(), false);
	assert.deepEqual(r.changes('network'), []);
	form.restore(BRIDGES, bridge('br-lan'));
	form.remove(BRIDGES, bridge('br-guest'));
	assert.match(rows(form, BRIDGES)[bridge('br-guest')].removeError!, /^Can't be removed: interface guest, device br-guest\.20 run on br-guest/);
	form.restore(BRIDGES, bridge('br-guest'));

	// the plain config: guest on br-guest; moved to a port in the same Save, the bridge can go
	const plain = await loaded();
	const guestBridge = plain.form.state.sections[BRIDGES].rows.findIndex(x => x.title === 'br-guest');
	plain.form.remove(BRIDGES, guestBridge);
	assert.equal(rows(plain.form, BRIDGES)[guestBridge].removeError, 'Can\'t be removed: interface guest runs on br-guest. Give it another device first.');
	assert.equal(await plain.form.save(), false);
	plain.form.change(IFACES, 'device', 'eth2', rowOf(plain.form, 'guest'));
	assert.equal(rows(plain.form, BRIDGES)[guestBridge].removeError, undefined);
	assert.equal(await plain.form.save(), true);
	assert.deepEqual(plain.r.changes('network'), [['set', 'guest', 'device', 'eth2'], ['remove', 'cfg070f15']]);
});

test('live state: netifd\'s interfaces, the one with the page\'s address, start/restart/stop', async () => {
	const states = parseInterfaceStates(dump);
	assert.deepEqual(states.map(s => [s.name, s.up, s.pending, s.autostart, s.device, s.errors]), [
		['guest', true, false, true, 'br-guest', []], ['lan', true, false, true, 'br-lan', []], ['wan', false, true, true, 'eth1', []],
		['wan6', false, false, false, undefined, ['NO_DEVICE']],
	]);
	assert.deepEqual(states[1].ipv4, ['192.168.1.1/24']);
	assert.deepEqual(states[1].ipv6, ['fd00:db8:b::1/60']);
	assert.equal(states[1].uptime, 93);
	assert.equal(interfaceOf(states, '192.168.1.1'), 'lan');
	assert.equal(interfaceOf(states, '[FD00:db8:B::1]'), 'lan');
	assert.equal(interfaceOf(states, 'openwrt.lan'), undefined);
	assert.equal(interfaceOf(states, '127.0.0.1'), undefined); // the loopback isn't one

	const r = netRouter();
	assert.deepEqual(await loadInterfaceStates(r.ubus), { status: 'ok', data: states });
	await interfaceAction(r.ubus, 'guest', 'restart');
	await interfaceAction(r.ubus, 'wan', 'stop');
	await interfaceAction(r.ubus, 'wan', 'start');
	// a restart is one request, down then up, as /sbin/ifup does
	assert.deepEqual(r.requests.slice(1), [['network.interface.down', 'network.interface.up'], ['network.interface.down'], ['network.interface.up']]);
	assert.deepEqual(r.bodies.at(-1)[0].params[3], { interface: 'wan' });
	await assert.rejects(interfaceAction(r.ubus, 'nosuch', 'stop'));
	// no ACL for up/down: refused; for the dump: unavailable, unless the session is gone
	const denied = netRouter({ 'network.interface.down': undefined, 'network.interface.dump': () => ({ result: [3] }) });
	await assert.rejects(interfaceAction(denied.ubus, 'wan', 'stop'), (e: any) => e.accessDenied);
	assert.equal((await loadInterfaceStates(denied.ubus)).status, 'unavailable');
	denied.expired = true;
	await assert.rejects(loadInterfaceStates(denied.ubus), (e: any) => e.accessDenied);
});

test('the live state as a row says it, and what an action asks first (both clients)', () => {
	const base = { name: 'wan', up: true, pending: false, autostart: true, proto: 'dhcp', ipv4: ['198.51.100.7/24'], ipv6: [], ipv6Prefixes: ['2001:db8::/56'],
		ipv6Assigned: [], uptime: 3700, errors: [], defaultRoute: true, route4: true, available: true };
	const ctx = { zones: { wan: ['wan'], lan: ['lan'] }, dhcp: { lan: true, wan: false } } as any;
	// not known yet: no dot, nothing to do, its zones and DHCP server all the same
	const unknown = interfaceStatus('wan', undefined, false, WEB_CLIENT, ctx);
	assert.deepEqual([unknown.dot, unknown.state, unknown.quiet, unknown.actions, unknown.facts, unknown.dhcp],
		[undefined, 'Live state unknown.', true, [], 'Firewall zone: wan · DHCP server: off', true]);
	assert.deepEqual(interfaceStatus('guest', undefined, true, WEB_CLIENT).dot, { tone: 'off', label: 'not running' });
	assert.equal(interfaceStatus('guest', undefined, true, WEB_CLIENT).facts, 'Firewall zone: none · DHCP server: none');
	const up = interfaceStatus('wan', base, true, WEB_CLIENT, ctx, 'lan');
	assert.deepEqual([up.dot, up.state, up.uptime, up.addresses, up.ipv6, up.mine, up.actions],
		[{ tone: 'good', label: 'up' }, 'Up', 'for 1h 1m', ['198.51.100.7/24'], [{ label: 'IPv6 prefixes received', value: '2001:db8::/56' }], undefined, ['restart', 'stop']]);
	assert.equal(interfaceStatus('wan', base, true, TERMINAL_CLIENT, ctx, 'wan').mine, 'sewr\'s connection');
	const down = interfaceStatus('wan', { ...base, up: false, autostart: false, errors: ['NO_DEVICE'] }, true, WEB_CLIENT, ctx);
	assert.deepEqual([down.dot?.tone, down.state, down.stopped, down.errors, down.actions], ['bad', 'Down', '(stopped)', 'its device isn\'t there', ['start']]);

	// the uplink, stopped: strong, and says the internet goes
	const stop = interfaceActionQuestion('wan', 'stop', { state: base, ctx, via: 'lan', host: '192.168.1.1', client: TERMINAL_CLIENT });
	assert.equal(stop.strong, true);
	assert.equal(stop.ask, 'Stop wan now?');
	assert.match(stop.detail, /^This happens at once, not when you apply\. Its connections end.*every device loses the internet until it's started again\.$/);
	// the client's own connection: no rollback
	const mine = interfaceActionQuestion('lan', 'restart', { ctx, via: 'lan', host: '192.168.1.1', client: TERMINAL_CLIENT });
	assert.equal(mine.strong, true);
	assert.match(mine.detail, /sewr reaches the router through lan \(192\.168\.1\.1\): the connection drops while it restarts/);
	// which one can't be told (a host name)
	assert.match(interfaceActionQuestion('lan', 'stop', { ctx, host: 'router.lan', client: WEB_CLIENT }).detail,
		/Which interface this page reaches the router through \(router\.lan\) can't be told/);
	assert.equal(interfaceActionQuestion('lan', 'start', { ctx, via: 'lan', host: 'x', client: WEB_CLIENT }).strong, false);
	assert.deepEqual(interfacesNote(() => false), ['Left to LuCI: other protocols (VPNs, mobile) unless a package adds them here, and VRF devices.']);
	assert.equal(interfacesNote(p => p === '/dhcp').filter(p => typeof p !== 'string').length, 1);
});

test('InterfaceActions: one action per interface at a time, and what each did', async () => {
	const r = netRouter({ 'network.interface.down': undefined });
	const a = new InterfaceActions(r.ubus);
	const running = a.run('guest', 'start');
	assert.deepEqual(a.state.busy, ['guest']);
	await a.run('guest', 'start'); // already under way: nothing
	await running;
	const after = a.state;
	assert.deepEqual(after, { busy: [], results: { guest: { text: 'Starting…' } } });
	await a.run('wan', 'stop');
	assert.deepEqual(a.state.results.wan, { text: 'Couldn\'t stop wan: not allowed for this account', error: true });
	a.clear('wan');
	assert.deepEqual(Object.keys(a.state.results), ['guest']);
	assert.equal(r.requests.filter(x => x.includes('network.interface.up')).length, 1);
	// the page gone: what's under way isn't shown busy, and says nothing when done
	const done = a.run('lan', 'start');
	a.stop();
	assert.deepEqual(a.state.busy, []);
	await done;
	assert.equal('lan' in a.state.results, false);
});

test('before applying: what network changes do to the page\'s connection', async () => {
	const r = netRouter();
	const site = await loadNetworkSite(r.ubus, '192.168.1.1');
	assert.deepEqual([site.host, site.via, site.device, site.staged?.lan?.proto], ['192.168.1.1', 'lan', 'br-lan', 'static']);
	assert.deepEqual(site.running, ['guest', 'lan', 'wan', 'wan6']);
	assert.equal(networkApplyNote({ dhcp: [['set', 'lan', 'start', '10']] }, 90, site, WEB_CLIENT), undefined);

	// another interface: restarted, the page's isn't changed
	assert.deepEqual(networkApplyNote({ network: [['set', 'wan', 'proto', 'pppoe']] }, 90, site, WEB_CLIENT), {
		text: 'Applying restarts wan. This page reaches the router through lan, which they don\'t change.',
	});
	// any change to the page's interface restarts it (a gateway, a metric too), or to its bridge
	for (const change of [['set', 'lan', 'device', 'eth0'], ['set', 'lan', 'gateway', '192.168.1.254'], ['set', 'lan', 'metric', '5'],
		['list-add', 'cfg030f15', 'ports', 'eth10'], ['set', 'lan', 'auto', '0']] as const)
		assert.match(networkApplyNote({ network: [[...change]] }, 90, site, WEB_CLIENT)!.text, /^These changes restart lan, the interface this page reaches the router through.*within 90 s/);
	// another bridge: not the page's
	assert.match(networkApplyNote({ network: [['list-add', 'cfg070f15', 'ports', 'eth10']] }, 90, site, WEB_CLIENT)!.text, /^Applying reloads the network settings\. This page reaches the router through lan, which they don't change/);
	// removed
	assert.match(networkApplyNote({ network: [['remove', 'lan']] }, 90, site, WEB_CLIENT)!.text, /^These changes remove lan.*after 90 s/);

	// a new address: the page can't confirm; keep the changes from the new one
	const moved = { ...site, staged: { ...site.staged!, lan: { ...site.staged!.lan, ipaddr: ['192.168.5.1/24'] } } };
	const note = networkApplyNote({ network: [['remove', 'lan', 'ipaddr'], ['list-add', 'lan', 'ipaddr', '192.168.5.1/24']] }, 60, moved, WEB_CLIENT)!;
	assert.equal(note.address, '192.168.5.1');
	assert.equal(note.warn, true);
	assert.equal(note.text, 'The router\'s address on lan changes to 192.168.5.1. This page reaches it at 192.168.1.1, so it will lose the router and can\'t confirm.'
		+ ' After applying, open the new address, 192.168.5.1, and sign in there within 60 s: signed in as the same user, the page confirms the changes; as another, press "Keep these changes".'
		+ ' If that doesn\'t work, the router puts the old settings back.');
	// the terminal's words: started again there, kept with its keys
	assert.match(networkApplyNote({ network: [['remove', 'lan', 'ipaddr'], ['list-add', 'lan', 'ipaddr', '192.168.5.1/24']] }, 60, moved, TERMINAL_CLIENT)!.text,
		/^The router's address on lan changes to 192\.168\.5\.1\. sewr reaches it at 192\.168\.1\.1.* After applying, start sewr with the new address, 192\.168\.5\.1, and sign in there within 60 s: signed in as the same user, keep them with y; as another, with K\./);
	// the old address kept as a second one: only a restart
	const both = { ...site, staged: { ...site.staged!, lan: { ...site.staged!.lan, ipaddr: ['192.168.5.1/24', '192.168.1.1/24'] } } };
	assert.match(networkApplyNote({ network: [['list-add', 'lan', 'ipaddr', '192.168.5.1/24']] }, 90, both, WEB_CLIENT)!.text, /^These changes restart lan/);
	// switched to DHCP: no address to give
	const dynamic = { ...site, staged: { ...site.staged!, lan: { ...site.staged!.lan, proto: 'dhcp' } } };
	const d = networkApplyNote({ network: [['set', 'lan', 'proto', 'dhcp']] }, 90, dynamic, WEB_CLIENT)!;
	assert.equal(d.address, undefined);
	assert.match(d.text, /^lan gets its address another way now\. This page reaches it at 192\.168\.1\.1.*open the router's new address and sign in there within 90 s/);

	// reached over IPv6: the lan's IPv4 address moving is only a restart, no IPv4 advice
	const v6 = await loadNetworkSite(r.ubus, '[fd00:db8:b::1]');
	assert.equal(v6.via, 'lan');
	const v6moved = networkApplyNote({ network: [['set', 'lan', 'ipaddr', '192.168.5.1/24']] }, 90, { ...v6, staged: moved.staged }, WEB_CLIENT)!;
	assert.equal(v6moved.address, undefined);
	assert.match(v6moved.text, /^These changes restart lan/);

	// a page reached by name: which interface isn't known
	const named = await loadNetworkSite(r.ubus, 'openwrt.lan');
	assert.equal(named.via, undefined);
	const unknown = /Which interface this page reaches the router through can't be told: if it's (that one|one of them|one they change), the connection may drop.*within 90 s/;
	const both2 = networkApplyNote({ network: [['set', 'lan', 'ipaddr', '10.0.0.1/24'], ['set', 'wan', 'metric', '2']] }, 90, named, WEB_CLIENT)!;
	assert.match(both2.text, /^Applying restarts lan, wan\. Which interface .* if it's one of them/);
	assert.equal(both2.warn, true);
	assert.match(networkApplyNote({ network: [['set', 'cfg030f15', 'ports', 'eth1']] }, 90, named, WEB_CLIENT)!.text, /if it's one they change/);
	// a removed interface: not in the staged config, but netifd runs it
	assert.match(networkApplyNote({ network: [['remove', 'guest']] }, 90, { ...named, staged: { lan: site.staged!.lan } }, WEB_CLIENT)!.text,
		/^Applying restarts guest\. Which interface .* if it's that one/);
	// an address no interface has: an SSH tunnel to 127.0.0.1, a port forward to a public address — just as unknown
	for (const host of ['127.0.0.1', '198.51.100.20']) {
		const far = await loadNetworkSite(r.ubus, host);
		assert.equal(far.via, undefined);
		const n = networkApplyNote({ network: [['set', 'lan', 'metric', '2']] }, 90, far, WEB_CLIENT)!;
		assert.match(n.text, /^Applying restarts lan\. Which interface this page reaches the router through can't be told: if it's that one/);
		assert.equal(n.warn, true);
	}
	// nothing known at all
	assert.match(networkApplyNote({ network: [['set', 'cfg030f15', 'ports', 'eth1']] }, 90, undefined, WEB_CLIENT)!.text, /^Applying reloads the network settings\. Which interface/);
	assert.match(networkApplyNote({ network: [['set', 'lan', 'metric', '2']] }, 90, { host: '192.168.1.1' }, WEB_CLIENT)!.text, unknown);
});

test('before applying, on a bridge\'s VLAN: the bridge, its VLAN settings and the interface on it count as the page\'s', async () => {
	const vlanDump = { interface: dump.interface.map(i => (i.interface === 'lan' ? { ...i, device: 'br-lan.1', l3_device: 'br-lan.1' } : i)) };
	const r = netRouter({ 'network.interface.dump': () => ({ result: [0, vlanDump] }) }, dsa);
	const site = await loadNetworkSite(r.ubus, '192.168.1.1');
	assert.equal(site.device, 'br-lan.1');
	for (const change of [['list-add', 'cfg030f15', 'ports', 'lan3'], ['list-add', 'cfg040f15', 'ports', 'lan3']] as const)
		assert.match(networkApplyNote({ network: [[...change]] }, 90, site, WEB_CLIENT)!.text, /^These changes restart lan/);
	assert.match(networkApplyNote({ network: [['set', 'cfg0c0f15', 'vid', '21']] }, 90, site, WEB_CLIENT)!.text, /which they don't change/);
});

test('the uplink and the page\'s interface by address family', () => {
	const states = parseInterfaceStates({
		interface: [
			{ interface: 'wan', up: true, proto: 'dhcp', device: 'eth1', 'ipv4-address': [{ address: '203.0.113.7', mask: 24 }], route: [{ target: '0.0.0.0', mask: 0, nexthop: '203.0.113.1' }] },
			{ interface: 'wan6', up: true, proto: 'dhcpv6', device: 'eth1', 'ipv6-address': [{ address: '2001:db8::7', mask: 64 }], route: [{ target: '::', mask: 0 }] },
			{ interface: 'lan', up: true, proto: 'static', device: 'br-lan', 'ipv4-address': [{ address: '192.168.1.1', mask: 24 }], route: [] },
		],
	});
	assert.deepEqual(states.map(s => s.defaultRoute), [true, true, false]);
	assert.equal(interfaceOf(states, '[2001:DB8::7]'), 'wan6');
	assert.equal(interfaceOf(states, '203.0.113.7'), 'wan');
	assert.equal(hostAddress('[FD00::1]'), 'fd00::1');
	assert.equal(hostAddress('router.lan'), undefined);
});

// --- IPv6

const GLOBALS = 3;

test('validators: IPv6 addresses, routed prefixes, the ULA prefix, assignment hints, interface IDs', () => {
	ok(v.ipv6Address, '2001:db8::1/64', '2001:db8::1', 'fd00::1/48', '2001:db8::/128', '2001:db8::/127');
	bad(v.ipv6Address, '192.168.1.1/24', '2001:db8::1/129', '2001:db8::1/064', 'fd00::1%eth0/64', '2001:db8::/64', 'fd00::1/64/1');
	assert.equal(v.ipv6Address('2001:db8:0:1::/64'), 'That\'s where the prefix starts (2001:db8:0:1::/64): give the router\'s address in it, e.g. 2001:db8:0:1::1/64');
	ok(v.ipv6Prefix, '2001:db8:1::/48', '2001:db8:1:2::/64');
	bad(v.ipv6Prefix, '2001:db8:1::', '2001:db8:1::1/48', '2001:db8:1::/80', '10.0.0.0/8');
	assert.equal(v.ipv6Prefix('2001:db8:1::1/48'), 'Not where the prefix starts: 2001:db8:1::/48');
	ok(v.ulaPrefix, 'fd12:3456:789a::/48', 'FD00::/48', 'fd12:3456:789a:100::/56');
	// netifd doesn't take 'auto': only the first boot's uci-defaults replaces it
	assert.equal(v.ulaPrefix('auto'), '“auto” is only replaced at first boot: use Generate');
	bad(v.ulaPrefix, 'fc12:3456:789a::/48', '2001:db8::/48', 'fd12:3456:789a::1/48', 'fd12:3456:789a::/72', 'fd12:3456:789a::', 'fd::/48');
	assert.equal(v.ulaPrefix('2001:db8::/48'), 'Not a ULA prefix: those start with fd (fd00::/8)');
	ok(v.ip6Hint, '0', '10', 'ff', '0x10', 'deadbeef');
	bad(v.ip6Hint, 'g', '-1', '123456789', '0x', '');
	ok(v.ip6IfaceId, '::1', '::1:2', '::ffff:ffff:ffff:ffff', 'eui64', 'random');
	bad(v.ip6IfaceId, '1::', '2001:db8::1', 'EUI64', '1', '::1/64');
});

test('the ULA prefix: on the interfaces page, checked, with a generated one offered', async () => {
	const { r, form } = await loaded();
	const ula = rows(form, GLOBALS)[0];
	assert.equal(ula.name, 'globals');
	assert.equal(ula.values.ula_prefix, 'fd00:db8:a::/48');
	const f = field(form, 0, 'ula_prefix', GLOBALS)!;
	assert.match((f.generate as { value: () => string }).value(), /^fd[0-9a-f]{2}[0-9a-f:]*::\/48$/);
	form.change(GLOBALS, 'ula_prefix', '2001:db8::/48');
	form.blur(GLOBALS, 'ula_prefix');
	assert.equal(rows(form, GLOBALS)[0].errors.ula_prefix, 'Not a ULA prefix: those start with fd (fd00::/8)');
	assert.equal(await form.save(), false);
	form.change(GLOBALS, 'ula_prefix', 'fd12:3456:789a::/48');
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [['set', 'globals', 'ula_prefix', 'fd12:3456:789a::/48']]);
	// emptied: no ULA prefix
	form.change(GLOBALS, 'ula_prefix', '');
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network').slice(1), [['remove', 'globals', 'ula_prefix']]);
});

test('IPv6 assignment: a length of 48 to 64, a hint and prefix classes once set, hints for parts that don\'t fit', async () => {
	const { r, form } = await loaded();
	const lan = rowOf(form, 'lan'), guest = rowOf(form, 'guest');
	const lanRow = () => rows(form)[lan];
	assert.deepEqual(field(form, lan, 'ip6class')!.choices, [['local', 'local (the ULA prefix)'], ['wan6', 'wan6 (its delegated prefixes)']]);
	assert.equal(field(form, lan, 'ip6ifaceid')!.placeholder, '::1');
	for (const [len, err] of [['47', 'At least 48'], ['65', 'At most 64'], ['060', 'Not a whole number']]) {
		form.change(IFACES, 'ip6assign', len, lan);
		form.blur(IFACES, 'ip6assign', lan);
		assert.equal(lanRow().errors.ip6assign, err);
	}
	form.change(IFACES, 'ip6assign', '64', lan);
	form.change(IFACES, 'ip6hint', '10', lan);
	form.change(IFACES, 'ip6ifaceid', '2001:db8::1', lan);
	form.blur(IFACES, 'ip6ifaceid', lan);
	assert.match(lanRow().errors.ip6ifaceid, /^eui64, random, or an interface ID/);
	form.change(IFACES, 'ip6ifaceid', '::1:1', lan);
	form.change(IFACES, 'ip6class', ['local'], lan);
	assert.deepEqual(lanRow().hints, {});
	assert.equal(form.state.valid, true);
	// a hint with bits a /60 drops, one past what the /48 ULA prefix has
	form.change(IFACES, 'ip6assign', '60', lan);
	form.change(IFACES, 'ip6hint', '11', lan);
	assert.equal(lanRow().hints.ip6hint, 'A /60 drops its last 4 bits: it\'s 10 then');
	form.change(IFACES, 'ip6hint', '10000', lan);
	assert.equal(lanRow().hints.ip6hint, 'More than the ULA prefix (/48) has: at most ffff');
	// from the delegated prefixes only: no ULA check
	form.change(IFACES, 'ip6class', ['wan6'], lan);
	assert.equal(lanRow().hints.ip6hint, undefined);
	form.change(IFACES, 'ip6class', [], lan);
	// another interface asking for the same part
	form.change(IFACES, 'ip6hint', '10', lan);
	form.change(IFACES, 'ip6assign', '60', guest);
	form.change(IFACES, 'ip6hint', '0x10', guest);
	assert.equal(rows(form)[guest].hints.ip6hint, 'Overlaps the part lan asks for: netifd gives one of them another part');
	form.change(IFACES, 'ip6hint', '20', guest);
	// the ULA prefix (as edited, on the same page) too small for a length
	form.change(GLOBALS, 'ula_prefix', 'fd12:3456:789a:100::/56');
	form.change(IFACES, 'ip6assign', '52', guest);
	assert.equal(rows(form)[guest].hints.ip6assign, 'The ULA prefix is a /56: it has no /52 to give');
	form.change(IFACES, 'ip6assign', '64', guest);
	form.change(IFACES, 'ip6hint', '', guest);
	assert.equal(form.state.valid, true);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [
		['set', 'lan', 'ip6hint', '10'], ['set', 'lan', 'ip6ifaceid', '::1:1'],
		['set', 'guest', 'ip6assign', '64'],
		['set', 'globals', 'ula_prefix', 'fd12:3456:789a:100::/56'],
	]);
});

test('source routing and DNS on an interface: tables offered from rt_tables, an unknown name said; IPv6 source routing on its protocols; force_link three ways', async () => {
	const tables = '255\tlocal\n254\tmain\n253\tdefault\n0\tunspec\n100\tvpn\n';
	const { r, form } = await loaded({ 'sewr-monitor.tables': () => ({ result: [0, { text: tables, truncated: false }] }) });
	assert.equal(r.requests.length, 2); // still one for the context
	assert.deepEqual(form.context!.tables, [{ id: 100, name: 'vpn' }]);
	const lan = rowOf(form, 'lan'), wan = rowOf(form, 'wan'), wan6 = rowOf(form, 'wan6');
	assert.deepEqual(field(form, lan, 'ip4table')!.suggestions!.map(([v]) => v), ['main', 'local', 'default', 'vpn']);
	for (const [value, err] of [['010', 'No leading 0: netifd reads it as an octal number'], ['0', 'A table number is 1 to 4294967295'], ['0x100000000', 'A table number is 1 to 4294967295'], ['my table', 'A table number, or a name (letters, digits, _ . -)']]) {
		form.change(IFACES, 'ip4table', value, wan);
		form.blur(IFACES, 'ip4table', wan);
		assert.equal(rows(form)[wan].errors.ip4table, err);
	}
	form.change(IFACES, 'ip4table', 'nosuch', wan);
	assert.equal(rows(form)[wan].hints.ip4table, 'There\'s no table nosuch in /etc/iproute2/rt_tables: netifd ignores it and keeps the routes in main');
	form.change(IFACES, 'ip4table', 'vpn', wan);
	form.change(IFACES, 'ip6table', '0xc8', wan6);
	assert.deepEqual([rows(form)[wan].hints.ip4table, rows(form)[wan6].hints.ip6table], [undefined, undefined]);
	// sourcefilter: on DHCPv6 (and PPP), on by default; gone on a switch away
	assert.equal(field(form, wan6, 'sourcefilter')!.default, '1');
	assert.ok(!fields(form, wan).includes('sourcefilter'));
	form.change(IFACES, 'sourcefilter', '0', wan6);
	// force_link: unset is netifd's own default, which differs by protocol
	assert.deepEqual(field(form, lan, 'force_link')!.choices!.map(([v]) => v), ['', '1', '0']);
	form.change(IFACES, 'force_link', '0', lan);
	form.change(IFACES, 'dns_metric', '20', wan);
	form.change(IFACES, 'dns_search', ['example.net'], wan);
	form.change(IFACES, 'ip6weight', '10', lan);
	assert.ok(!fields(form, rowOf(form, 'guest')).includes('ip6weight'), 'only with an IPv6 assignment');
	assert.equal(form.state.valid, true);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [
		['set', 'lan', 'ip6weight', '10'], ['set', 'lan', 'force_link', '0'],
		['set', 'wan', 'dns_metric', '20'], ['remove', 'wan', 'dns_search'], ['list-add', 'wan', 'dns_search', 'example.net'], ['set', 'wan', 'ip4table', 'vpn'],
		['set', 'wan6', 'ip6table', '0xc8'], ['set', 'wan6', 'sourcefilter', '0'],
	]);
	r.commit('network');
	await form.load();
	form.change(IFACES, 'proto', 'dhcp', rowOf(form, 'wan6'));
	assert.equal(await form.save(), true);
	assert.ok(r.changes('network').some(([op, sec, o]) => op === 'remove' && sec === 'wan6' && o === 'sourcefilter'));
	// without rt_tables' answer: the kernel's own only, and no name is said unknown
	const bare = await loaded();
	assert.equal(bare.form.context!.tables, undefined);
	assert.deepEqual(field(bare.form, 0, 'ip4table')!.suggestions!.map(([v]) => v), ['main', 'local', 'default']);
	bare.form.change(IFACES, 'ip4table', 'nosuch', 0);
	assert.equal(rows(bare.form)[0].hints.ip4table, undefined);
});

// What the checks before applying and the Health page read of the page's
// sections (uci-forms' ALLOWED): every field of sewr's own protocols and
// devices is there or here, so a new one is a choice made, not forgotten.
const UNREAD: Record<string, string[] | 'all'> = { interfaces: [], bridges: [], devices: [], ports: [], globals: 'all', children: 'all', vlans: [] };
test('every field the Interfaces page offers is one the checks read (uci-forms\' ALLOWED) or one they leave out on purpose', () => {
	for (const s of interfaceSettings.sections) {
		const unread = UNREAD[s.id!];
		assert.ok(unread, `${s.id} is listed`);
		const type = 'type' in s ? s.type! : 'globals';
		if (unread === 'all') continue;
		for (const f of allFields(s).filter(x => x.option !== NAME)) assert.ok(f.option in ALLOWED[type] !== unread.includes(f.option), `${s.id}.${f.option}: in ALLOWED or unread, not both`);
	}
});

test('static IPv6: addresses, gateway and routed prefixes; addresses gone with the protocol; delegation shown where prefixes come in', async () => {
	const { r, form } = await loaded();
	const wan = rowOf(form, 'wan');
	form.change(IFACES, 'proto', 'static', wan);
	form.change(IFACES, 'ipaddr', ['203.0.113.2/24'], wan);
	form.change(IFACES, 'ip6addr', ['2001:db8::2/64'], wan);
	form.change(IFACES, 'ip6gw', '2001:db8::2', wan);
	form.blur(IFACES, 'ip6gw', wan);
	assert.equal(rows(form)[wan].errors.ip6gw, 'That\'s this interface\'s own address');
	form.change(IFACES, 'ip6gw', 'fe80::1', wan);
	assert.ok(!fields(form, wan).includes('delegate'));
	form.change(IFACES, 'ip6prefix', ['2001:db8:1::/48'], wan);
	assert.ok(fields(form, wan).includes('delegate'));
	// its routed prefix is a class the LAN can take its part from
	assert.deepEqual(field(form, rowOf(form, 'lan'), 'ip6class')!.choices!.map(([c]) => c), ['local', 'wan', 'wan6']);
	assert.equal(form.state.valid, true);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [
		['set', 'wan', 'proto', 'static'], ['remove', 'wan', 'ipaddr'], ['list-add', 'wan', 'ipaddr', '203.0.113.2/24'],
		['remove', 'wan', 'ip6addr'], ['list-add', 'wan', 'ip6addr', '2001:db8::2/64'], ['set', 'wan', 'ip6gw', 'fe80::1'],
		['remove', 'wan', 'ip6prefix'], ['list-add', 'wan', 'ip6prefix', '2001:db8:1::/48'],
	]);
	// back to DHCP after applying: the static addresses go, the routed prefix stays (netifd reads it on any protocol)
	r.commit('network');
	await form.load();
	form.change(IFACES, 'proto', 'dhcp', wan);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [
		['set', 'wan', 'proto', 'dhcp'], ['remove', 'wan', 'ipaddr'], ['remove', 'wan', 'ip6addr'], ['remove', 'wan', 'ip6gw'],
	]);
	// delegation off on a DHCPv6 uplink
	const wan6 = rowOf(form, 'wan6');
	assert.equal(rows(form)[wan6].values.delegate, '1');
	form.change(IFACES, 'delegate', '0', wan6);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network').at(-1), ['set', 'wan6', 'delegate', '0']);
});

test('live state: delegated and assigned IPv6 prefixes per interface', () => {
	const [wan6, lan] = parseInterfaceStates({
		interface: [
			{
				interface: 'wan6', up: true, proto: 'dhcpv6', device: 'eth1', 'ipv6-address': [{ address: '2001:db8::7', mask: 128 }],
				'ipv6-prefix': [{ address: '2001:db8:100::', mask: 56, class: 'wan6', assigned: { lan: { address: '2001:db8:100::', mask: 60 } } }],
			},
			{
				interface: 'lan', up: true, proto: 'static', device: 'br-lan', 'ipv6-prefix-assignment': [
					{ address: '2001:db8:100::', mask: 60, 'local-address': { address: '2001:db8:100::1', mask: 60 } },
					{ address: 'fd12:3456:789a::', mask: 60, 'local-address': { address: 'fd12:3456:789a::1', mask: 60 } },
				],
			},
		],
	});
	assert.deepEqual([wan6.ipv6, wan6.ipv6Prefixes, wan6.ipv6Assigned], [['2001:db8::7/128'], ['2001:db8:100::/56'], []]);
	assert.deepEqual([lan.ipv6, lan.ipv6Prefixes, lan.ipv6Assigned], [
		['2001:db8:100::1/60', 'fd12:3456:789a::1/60'], [], ['2001:db8:100::/60', 'fd12:3456:789a::/60'],
	]);
});

test('before applying, reached over IPv6: a new ULA prefix or IPv6 assignment can move the page\'s address', async () => {
	const r = netRouter();
	const site = await loadNetworkSite(r.ubus, '[fd00:db8:b::1]');
	assert.equal(site.via, 'lan');
	const staged = (lan: object, ula = 'fd00:db8:a::/48') => ({
		...site, staged: { ...site.staged!, lan: { ...site.staged!.lan, ...lan }, globals: { ...site.staged!.globals, ula_prefix: ula } },
	});
	// a new ULA prefix without the page's address: offered the LAN's IPv4 address
	const ula = networkApplyNote({ network: [['set', 'globals', 'ula_prefix', 'fd12:3456:789a::/48']] }, 90, staged({}, 'fd12:3456:789a::/48'), WEB_CLIENT)!;
	assert.equal(ula.warn, true);
	assert.equal(ula.address, '192.168.1.1');
	assert.equal(ula.text, 'This page reaches the router at fd00:db8:b::1, an IPv6 address from a prefix, and the ULA prefix changes to fd12:3456:789a::/48, which hasn\'t it:'
		+ ' the address may change or go, and then this page loses the router and can\'t confirm.'
		+ ' After applying, open the router\'s IPv4 address, 192.168.1.1, and sign in there within 90 s:'
		+ ' signed in as the same user, the page confirms the changes; as another, press "Keep these changes". If that doesn\'t work, the router puts the old settings back.');
	assert.match(networkApplyNote({ network: [['remove', 'globals', 'ula_prefix']] }, 90, staged({}, ''), WEB_CLIENT)!.text, /the ULA prefix changes \(or goes\), which hasn't it/);
	// the lan's assignment changes
	for (const option of ['ip6assign', 'ip6hint', 'ip6ifaceid', 'ip6class'])
		assert.match(networkApplyNote({ network: [['set', 'lan', option, '1']] }, 90, staged({}), WEB_CLIENT)!.text, /^This page reaches the router at fd00:db8:b::1, an IPv6 address from a prefix, and lan's IPv6 settings change:/);
	// another change on lan: a restart, as before
	assert.match(networkApplyNote({ network: [['set', 'lan', 'metric', '3']] }, 90, staged({}), WEB_CLIENT)!.text, /^These changes restart lan/);
	// the page's address a fixed one that stays: a restart; the ULA prefix isn't its
	const fixed = staged({ ip6addr: ['fd00:db8:b::1/64'] });
	assert.match(networkApplyNote({ network: [['set', 'lan', 'ip6assign', '64']] }, 90, fixed, WEB_CLIENT)!.text, /^These changes restart lan/);
	// reached at a provider's address: a new ULA prefix doesn't move it
	const global = await loadNetworkSite(netRouter({
		'network.interface.dump': () => ({ result: [0, { interface: [{ interface: 'lan', up: true, proto: 'static', device: 'br-lan', 'ipv6-address': [{ address: '2001:db8::1', mask: 64 }] }] }] }),
	}).ubus, '[2001:db8::1]');
	assert.match(networkApplyNote({ network: [['set', 'globals', 'ula_prefix', 'fd12:3456:789a::/48']] }, 90, global, WEB_CLIENT)!.text,
		/^Applying reloads the network settings\. This page reaches the router through lan, which they don't change\.$/);
	// over IPv4, the ULA prefix and the assignment are like any change
	const v4 = await loadNetworkSite(r.ubus, '192.168.1.1');
	assert.match(networkApplyNote({ network: [['set', 'globals', 'ula_prefix', 'fd12:3456:789a::/48']] }, 90, v4, WEB_CLIENT)!.text, /which they don't change/);
	assert.match(networkApplyNote({ network: [['set', 'lan', 'ip6assign', '64']] }, 90, v4, WEB_CLIENT)!.text, /^These changes restart lan/);
});

test('the ULA prefix as auto: loadable and not held against other edits, said to give none, not taken anew', async () => {
	const net = network.map(x => (x['.name'] === 'globals' ? { ...x, ula_prefix: 'auto' } : x));
	const { r, form } = await loaded({}, net);
	assert.equal(rows(form, GLOBALS)[0].hints.ula_prefix, 'The router has no ULA prefix: “auto” is only replaced at first boot. Use Generate.');
	form.change(IFACES, 'metric', '5', rowOf(form, 'lan'));
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [['set', 'lan', 'metric', '5']]);
	// a prefix, then auto again: refused
	const other = await loaded();
	other.form.change(GLOBALS, 'ula_prefix', 'auto');
	assert.equal(await other.form.save(), false);
	assert.equal(rows(other.form, GLOBALS)[0].errors.ula_prefix, '“auto” is only replaced at first boot: use Generate');
});

test('routed prefixes stay on a protocol switch (netifd reads them on any); assigned parts that overlap are said', async () => {
	const net = network.map(x => (x['.name'] === 'wan' ? { ...x, proto: 'static', ipaddr: ['203.0.113.2/24'], ip6prefix: ['2001:db8:1::/48'] } : x));
	const { r, form } = await loaded({}, net);
	const wan = rowOf(form, 'wan');
	form.change(IFACES, 'proto', 'dhcp', wan);
	assert.ok(fields(form, wan).includes('ip6prefix') && fields(form, wan).includes('delegate'));
	assert.deepEqual(field(form, rowOf(form, 'lan'), 'ip6class')!.choices!.map(([c]) => c), ['local', 'wan', 'wan6']);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [['set', 'wan', 'proto', 'dhcp'], ['remove', 'wan', 'ipaddr']]);
	// a /64 inside another interface's /60, with other lengths
	const lan = rowOf(form, 'lan'), guest = rowOf(form, 'guest');
	form.change(IFACES, 'ip6hint', '10', lan);
	form.change(IFACES, 'ip6assign', '64', guest);
	form.change(IFACES, 'ip6hint', '12', guest);
	assert.equal(rows(form)[guest].hints.ip6hint, 'Overlaps the part lan asks for: netifd gives one of them another part');
	form.change(IFACES, 'ip6hint', '20', guest);
	assert.equal(rows(form)[guest].hints.ip6hint, undefined);
});

test('prefix classes netifd has now are offered too', async () => {
	const live = { interface: [...dump.interface, { interface: 'wan_6', up: true, proto: 'dhcpv6', 'ipv6-prefix': [{ address: '2001:db8:100::', mask: 56, class: 'wan_6' }] },
		{ interface: 'wan6', up: true, proto: 'dhcpv6', 'ipv6-prefix': [{ address: '2001:db8:200::', mask: 56, class: 'wan6' }, { address: '2001:db8:300::', mask: 56, class: 'isp2' }] }] };
	const { form } = await loaded({ 'network.interface.dump': () => ({ result: [0, live] }) });
	assert.deepEqual(form.context!.classes, { wan_6: ['wan_6'], wan6: ['wan6'], isp2: ['wan6'] });
	assert.deepEqual(field(form, rowOf(form, 'lan'), 'ip6class')!.choices, [
		['local', 'local (the ULA prefix)'], ['wan6', 'wan6 (its delegated prefixes)'], ['isp2', 'isp2 (a prefix of wan6 now)'], ['wan_6', 'wan_6 (a prefix of wan_6 now)'],
	]);
});

test('before applying over IPv6: the page\'s fixed address found however it\'s written', async () => {
	const r = netRouter();
	const site = await loadNetworkSite(r.ubus, '[fd00:db8:b::1]');
	const fixed = { ...site, staged: { ...site.staged!, lan: { ...site.staged!.lan, ip6addr: ['FD00:0DB8:000B:0:0::0001/64'] } } };
	assert.match(networkApplyNote({ network: [['set', 'lan', 'ip6assign', '64']] }, 90, fixed, WEB_CLIENT)!.text, /^These changes restart lan/);
});

// --- devices: the devices.type slot on Interfaces

const def = (name: string) => readFileSync(new URL(`../../../packages/sewr-def-${name}/root/usr/share/sewr/ext.d/${name}.json`, import.meta.url), 'utf8');
const DEVICES = 2, PORTS = 4;
const typesOf = (...names: string[]) => {
	const ext = checkExtensions(names.map(n => ({ name: `${n}.json`, key: '1', text: def(n) })));
	assert.deepEqual(ext.refused, []);
	return [...builtInDevices, ...ext.definitions.flatMap(d => d.contributions.map(c => {
		assert.equal(c.left, undefined);
		return c.value as DeviceType;
	}))];
};

const withDevices: Section[] = [
	...network,
	{ '.anonymous': true, '.type': 'device', '.name': 'cfg0d0f15', name: 'eth0.10', type: '8021q', ifname: 'eth0', vid: '10', mtu: '1400' },
	{ '.anonymous': true, '.type': 'device', '.name': 'cfg0e0f15', name: 'vrf0', type: 'vrf', table: '100', ports: ['eth3'] },
	// a port's MAC address: no type, and none of this page's
	{ '.anonymous': true, '.type': 'device', '.name': 'cfg0f0f15', name: 'eth1', macaddr: '00:11:22:33:44:55' },
];

// the options staged for the device of this name
function stagedDevice(r: ReturnType<typeof netRouter>, name: string) {
	const sets = r.changes('network').filter(c => c[0] === 'set') as unknown as [string, string, string, string][];
	const section = sets.find(c => c[2] === 'name' && c[3] === name)?.[1];
	return Object.fromEntries(sets.filter(c => c[1] === section).map(c => [c[2], c[3]]));
}

async function deviceForm(types: DeviceType[], more: Record<string, Reply | undefined> = {}, net = withDevices) {
	const r = netRouter(more, net);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, interfaceForm(builtInProtocols, undefined, undefined, types), { changes: new Changes(uci) });
	await form.load();
	return { r, form };
}

test('devices: every section with a type but bridges; one of a type no definition gives shows by name; none without a type (those are port settings)', async () => {
	const { form } = await deviceForm(builtInDevices);
	assert.deepEqual(rows(form, DEVICES).map(x => [x.title, x.summary]), [['eth0.10', 'VLAN (802.1q) · on eth0 · VLAN 10'], ['vrf0', 'vrf, set up in LuCI']]);
	assert.deepEqual(fields(form, 0, DEVICES), ['type', 'name', 'ifname', 'vid', 'ingress_qos_mapping', 'egress_qos_mapping', 'macaddr', 'mtu', ...DEVICE_OPTIONS, ...PORT_OPTIONS]);
	assert.deepEqual(rows(form, PORTS).map(x => [x.title, x.summary]), [['eth1', '00:11:22:33:44:55']]);
	assert.deepEqual(fields(form, 1, DEVICES), ['type', 'name']);
	assert.equal(field(form, 0, 'type', DEVICES)!.readOnly, true);
	assert.equal(field(form, 1, 'name', DEVICES)!.readOnly, true);
	// a value it has, though it's no choice
	assert.ok(field(form, 1, 'type', DEVICES)!.choices!.some(([v]) => v === 'vrf'));
});

test('port settings: a device netifd has, none a bridge or device row makes, one row each; a link, a bridge port\'s settings; as netifd reads them', async () => {
	const { r, form } = await deviceForm(builtInDevices);
	const at = form.add(PORTS);
	// eth1 has a row already; a bridge's or device's name isn't offered
	assert.deepEqual(field(form, at, 'name', PORTS)!.suggestions!.map(([p]) => p), ['eth0', 'eth2', 'eth3', 'eth10']);
	assert.equal(field(form, at, 'name', PORTS)!.suggestions![1][1], 'eth2 (a port of br-guest)');
	assert.deepEqual(fields(form, at, PORTS), ['name', 'macaddr', 'mtu', ...LINK_OPTIONS, ...PORT_OPTIONS, ...DEVICE_OPTIONS]);
	const errorFor = (name: string) => {
		form.change(PORTS, 'name', name, at);
		form.blur(PORTS, 'name', at);
		return rows(form, PORTS)[at].errors.name;
	};
	assert.equal(errorFor('br-lan'), 'br-lan\'s settings are in its own row above');
	assert.equal(errorFor('eth0.10'), 'eth0.10\'s settings are in its own row above');
	assert.equal(errorFor('eth1'), 'Another row has eth1\'s settings');
	assert.equal(errorFor('eth2'), undefined);
	form.change(PORTS, 'isolate', '1', at);
	form.change(PORTS, 'learning', '0', at);
	form.change(PORTS, 'multicast_router', '2', at);
	form.change(PORTS, 'speed', '1000', at);
	form.change(PORTS, 'duplex', '1', at);
	form.change(PORTS, 'autoneg', '0', at);
	assert.deepEqual(rows(form, PORTS)[at].hints, {});
	// a bridge port's settings on a port no bridge has: said
	form.change(PORTS, 'isolate', '1', 0);
	assert.equal(rows(form, PORTS)[0].hints.name, 'eth1 is in no bridge: its settings as a bridge\'s port do nothing until it is');
	form.change(PORTS, 'isolate', '', 0);
	// an IPv6 MTU above the MTU: said; below 1280: netifd ignores it
	form.change(PORTS, 'mtu', '1400', at);
	form.change(PORTS, 'mtu6', '1500', at);
	assert.match(rows(form, PORTS)[at].hints.mtu6, /^Above the device's MTU \(1400\)/);
	form.change(PORTS, 'mtu6', '1200', at);
	form.blur(PORTS, 'mtu6', at);
	assert.equal(rows(form, PORTS)[at].errors.mtu6, 'At least 1280');
	form.change(PORTS, 'mtu6', '1280', at);
	// a speed netifd has no link mode for: said, unless autonegotiation is off
	form.change(PORTS, 'autoneg', '', at);
	form.change(PORTS, 'speed', '1500', at);
	assert.match(rows(form, PORTS)[at].hints.speed, /^1500 is no speed netifd knows/);
	form.change(PORTS, 'autoneg', '0', at);
	assert.equal(rows(form, PORTS)[at].hints.speed, undefined);
	form.change(PORTS, 'speed', '1000', at);
	// multicast to unicast is a Wi-Fi port's: not offered
	assert.ok(!fields(form, at, PORTS).includes('multicast_to_unicast'));
	// IPv6 off: its own settings aren't shown
	form.change(PORTS, 'ipv6', '0', at);
	assert.ok(!fields(form, at, PORTS).includes('mtu6') && !fields(form, at, PORTS).includes('dadtransmits'));
	form.change(PORTS, 'ipv6', '', at);
	assert.equal(rows(form, PORTS)[at].summary, 'MTU 1400 · 7 settings');
	assert.equal(await form.save(), true);
	assert.deepEqual(stagedDevice(r, 'eth2'), { name: 'eth2', mtu: '1400', speed: '1000', duplex: '1', autoneg: '0', learning: '0', isolate: '1', multicast_router: '2', mtu6: '1280' });
	assert.ok(r.changes('network').some(c => c[0] === 'add' && c[2] === 'device'));
	// what a bridge's own row and a device's have, by name, not here
	assert.ok(fields(form, 0, DEVICES).includes('isolate'), 'a device can be a port');
	assert.ok(!fields(form, 0, DEVICES).includes('speed'), 'no link of its own');
});

test('a bridge\'s own settings: spanning tree, IGMP snooping and its querier, as netifd defaults them', async () => {
	const { r, form } = await loaded();
	const lan = rows(form, BRIDGES).findIndex(x => x.title === 'br-lan');
	const has = (o: string) => fields(form, lan, BRIDGES).includes(o);
	assert.deepEqual(['priority', 'hello_time', 'forward_delay', 'max_age', 'hash_max', 'robustness', 'query_interval'].filter(has), []);
	form.change(BRIDGES, 'stp', '1', lan);
	assert.deepEqual(['priority', 'hello_time', 'forward_delay', 'max_age'].filter(has), ['priority', 'hello_time', 'forward_delay', 'max_age']);
	assert.equal(field(form, lan, 'priority', BRIDGES)!.placeholder, '32767');
	// the querier follows IGMP snooping unless set
	form.change(BRIDGES, 'igmp_snooping', '1', lan);
	assert.deepEqual(['hash_max', 'robustness', 'query_interval', 'query_response_interval', 'last_member_interval'].filter(has).length, 5);
	form.change(BRIDGES, 'multicast_querier', '0', lan);
	assert.deepEqual(['hash_max', 'robustness', 'query_interval'].filter(has), ['hash_max']);
	form.change(BRIDGES, 'multicast_querier', '', lan);
	// the answers' time below the queries' (netifd's defaults: 1000 and 12500)
	form.change(BRIDGES, 'query_interval', '900', lan);
	form.blur(BRIDGES, 'query_response_interval', lan);
	assert.equal(rows(form, BRIDGES)[lan].errors.query_response_interval, 'Less than the query interval (900)');
	form.change(BRIDGES, 'query_response_interval', '500', lan);
	assert.equal(rows(form, BRIDGES)[lan].errors.query_response_interval, undefined);
	form.change(BRIDGES, 'forward_delay', '1', lan);
	form.blur(BRIDGES, 'forward_delay', lan);
	assert.equal(rows(form, BRIDGES)[lan].errors.forward_delay, 'At least 2');
	form.change(BRIDGES, 'forward_delay', '4', lan);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [
		['set', 'cfg030f15', 'stp', '1'], ['set', 'cfg030f15', 'forward_delay', '4'], ['set', 'cfg030f15', 'igmp_snooping', '1'],
		['set', 'cfg030f15', 'query_interval', '900'], ['set', 'cfg030f15', 'query_response_interval', '500'],
	]);
});

test('devices: a row of an unknown type keeps every option through a Save of another row', async () => {
	const { r, form } = await deviceForm(builtInDevices);
	form.change(DEVICES, 'mtu', '1450', 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [['set', 'cfg0d0f15', 'mtu', '1450']]);
});

test('devices: a VLAN added: stages what netifd reads, and interfaces and bridges take it at once', async () => {
	const { r, form } = await deviceForm(builtInDevices);
	const at = form.add(DEVICES);
	assert.equal(rows(form, DEVICES)[at].values.type, '8021q');
	assert.deepEqual(field(form, at, 'type', DEVICES)!.choices, [['8021q', 'VLAN (802.1q)'], ['8021ad', 'VLAN (802.1ad)']]);
	form.change(DEVICES, 'name', 'eth2.20', at);
	form.change(DEVICES, 'ifname', 'eth2', at);
	form.change(DEVICES, 'vid', '20', at);
	assert.ok(field(form, rowOf(form, 'lan'), 'device')!.choices!.some(([d, l]) => d === 'eth2.20' && l === 'eth2.20 (VLAN (802.1q))'));
	assert.ok(field(form, 0, 'ports', BRIDGES)!.choices!.some(([d]) => d === 'eth2.20'));
	assert.equal(await form.save(), true);
	assert.deepEqual(stagedDevice(r, 'eth2.20'), { type: '8021q', name: 'eth2.20', ifname: 'eth2', vid: '20' });
});

test('devices: names, VLANs and ports as bridges\' are; what\'s built on itself isn\'t offered', async () => {
	const { form } = await deviceForm(typesOf('bonding'));
	const at = form.add(DEVICES);
	const blur = (o: string) => form.blur(DEVICES, o, at);
	form.change(DEVICES, 'name', 'br-lan', at);
	blur('name');
	assert.equal(rows(form, DEVICES)[at].errors.name, 'Another bridge is called br-lan');
	form.change(DEVICES, 'name', 'eth0.10', at);
	assert.equal(rows(form, DEVICES)[at].errors.name, 'Another device is called eth0.10');
	form.change(DEVICES, 'name', 'eth0', at);
	assert.equal(rows(form, DEVICES)[at].errors.name, 'eth0 is a port');
	// a name a port-settings row has: netifd would give the bridge those settings
	form.change(DEVICES, 'name', 'eth1', at);
	assert.match(rows(form, DEVICES)[at].errors.name, /^eth1 has port settings below/);
	form.change(DEVICES, 'name', 'eth0.20', at);
	form.change(DEVICES, 'ifname', 'eth0', at);
	form.change(DEVICES, 'vid', '10', at);
	blur('vid');
	assert.equal(rows(form, DEVICES)[at].errors.vid, 'Another device on eth0 has this VLAN');
	form.change(DEVICES, 'vid', '11', at);
	assert.equal(rows(form, DEVICES)[at].errors.vid, undefined);
	assert.ok(!field(form, at, 'ifname', DEVICES)!.choices!.some(([d]) => d === 'eth0.20'), 'not on itself');

	form.change(DEVICES, 'type', 'bonding', at);
	form.change(DEVICES, 'name', 'bond0', at);
	assert.equal(rows(form, DEVICES)[at].fields.some(f => f.option === 'ifname'), false);
	assert.ok(rows(form, DEVICES)[at].fields.some(f => f.option === 'policy'));
	form.change(DEVICES, 'ports', ['eth0'], at);
	blur('ports');
	assert.equal(rows(form, DEVICES)[at].errors.ports, 'eth0 is already in br-lan');
	assert.ok(!field(form, at, 'ports', DEVICES)!.choices!.some(([d]) => d === 'br-lan'), 'a bridge is no port');
	form.change(DEVICES, 'ports', ['eth1'], at);
	blur('ports');
	assert.equal(rows(form, DEVICES)[at].errors.ports, 'wan uses eth1 directly');
	form.change(DEVICES, 'ports', ['eth10'], at);
	assert.equal(rows(form, DEVICES)[at].errors.ports, undefined);
	// now a bond's port is a holder's: not a bridge's or an interface's too
	const lan = rowOf(form, 'lan');
	form.change(IFACES, 'device', 'eth10', lan);
	form.blur(IFACES, 'device', lan);
	assert.equal(rows(form)[lan].errors.device, 'eth10 is a port of bond0: use bond0');
});

test('devices: one something runs on can\'t go; both in one Save can', async () => {
	const net: Section[] = [...withDevices, { '.anonymous': false, '.type': 'interface', '.name': 'iot', proto: 'none', device: 'eth0.10' }];
	const { form } = await deviceForm(builtInDevices, {}, net);
	form.remove(DEVICES, 0);
	assert.match(rows(form, DEVICES)[0].removeError!, /^Can't be removed: interface iot runs on eth0\.10/);
	form.change(IFACES, 'proto', 'none', rowOf(form, 'iot'));
	form.remove(IFACES, rowOf(form, 'iot'));
	assert.equal(rows(form, DEVICES)[0].removeError, undefined);
});

test('devices: one that\'s a port of a bridge can\'t go until it\'s out of it', async () => {
	const { form } = await deviceForm(builtInDevices, {}, [...withDevices.filter(s => s['.name'] !== 'cfg090f15'), { '.anonymous': true, '.type': 'device', '.name': 'cfg090f15', name: 'br-lab', type: 'bridge', ports: ['eth3', 'eth0.10'] }]);
	form.remove(DEVICES, 0);
	assert.match(rows(form, DEVICES)[0].removeError!, /^Can't be removed: br-lab, its port runs on eth0\.10/);
	form.change(BRIDGES, 'ports', ['eth3'], rows(form, BRIDGES).findIndex(x => x.title === 'br-lab'));
	assert.equal(rows(form, DEVICES)[0].removeError, undefined);
});

test('devices: a bridge with a device on it, as edited: removing the device frees the bridge', async () => {
	const net: Section[] = [...withDevices, { '.anonymous': true, '.type': 'device', '.name': 'cfg100f15', name: 'br-lab.5', type: '8021q', ifname: 'br-lab', vid: '5' }];
	const { form } = await deviceForm(builtInDevices, {}, net);
	const b = rows(form, BRIDGES).findIndex(x => x.title === 'br-lab');
	form.remove(BRIDGES, b);
	assert.match(rows(form, BRIDGES)[b].removeError!, /device br-lab\.5/);
	form.remove(DEVICES, rows(form, DEVICES).findIndex(x => x.title === 'br-lab.5'));
	assert.doesNotMatch(rows(form, BRIDGES)[b].removeError ?? '', /device br-lab\.5/);
});

test('devices: VLANs aren\'t offered where the kernel definitely lacks them, and a row of one stays; unknown offers them', async () => {
	const no = await deviceForm(builtInDevices, { 'sewr-ext.guards': () => ({ result: [0, { answers: [false] }] }) });
	assert.equal(no.form.context!.vlan, false);
	assert.deepEqual(field(no.form, 0, 'type', DEVICES)!.choices, [['8021q', 'VLAN (802.1q)']]); // the row's own value only
	assert.ok(fields(no.form, 0, DEVICES).includes('vid'));
	for (const [reply, vlan] of [[{ result: [0, { answers: [null] }] }, null], [{ result: [3] }, undefined]] as const) {
		const u = await deviceForm(builtInDevices, { 'sewr-ext.guards': () => reply });
		assert.equal(u.form.context!.vlan, vlan);
		assert.equal(field(u.form, u.form.add(DEVICES), 'type', DEVICES)!.choices!.length, 2);
	}
});

test('devices: macvlan, veth and bonding as packages: fields, summaries, a switch before Save keeps nothing of the other', async () => {
	const { r, form } = await deviceForm(typesOf('macvlan', 'veth', 'bonding'));
	const at = form.add(DEVICES);
	assert.deepEqual(field(form, at, 'type', DEVICES)!.choices!.map(([v]) => v), ['8021q', '8021ad', 'macvlan', 'veth', 'bonding']);
	form.change(DEVICES, 'type', 'veth', at);
	form.change(DEVICES, 'name', 'veth0', at);
	form.change(DEVICES, 'peer_name', 'veth0', at);
	form.blur(DEVICES, 'peer_name', at);
	assert.match(rows(form, DEVICES)[at].errors.peer_name, /The same as its/);
	form.change(DEVICES, 'peer_name', 'veth0-p', at);
	form.change(DEVICES, 'type', 'macvlan', at);
	form.change(DEVICES, 'ifname', 'eth2', at);
	form.change(DEVICES, 'mode', 'vepa', at);
	assert.equal(rows(form, DEVICES)[at].summary, 'MAC VLAN · on eth2 · VEPA (through the switch it\'s on)');
	assert.equal(await form.save(), true);
	assert.deepEqual(stagedDevice(r, 'veth0'), { type: 'macvlan', name: 'veth0', ifname: 'eth2', mode: 'vepa' });
});

test('devices.type: what the checker refuses and leaves out', () => {
	const c = (x: object, extra: object = {}) => ({ sewr: 2, id: 'd', guards: { m: { module: 'dummy' } }, contribute: [{ slot: 'devices.type', when: ['m'], type: 'dummy', label: 'Dummy', ...x }], ...extra });
	const check = (x: object, extra?: object) => checkExtensions([{ name: 'd.json', key: '1', text: JSON.stringify(c(x, extra)) }]);
	const left = (x: object) => check(x).definitions[0].contributions[0].left;
	assert.equal(left({}), undefined);
	assert.match(check({ when: undefined }).refused[0].error, /when/);
	assert.match(check({ type: 'A B' }).refused[0].error, /not a valid name/);
	assert.match(check({ fields: [{ option: 'x', label: 'X', type: 'text' }, { option: 'x', label: 'Y', type: 'text' }] }).refused[0].error, /an option twice/);
	assert.match(left({ on: 'air' })!, /unknown on/);
	assert.match(left({ on: 'air', fields: [{ option: 'ifname', label: 'X', type: 'text' }] })!, /unknown on/);
	assert.match(left({ colour: 'red' })!, /unknown key/);
	assert.match(left({ type: 'bridge' })!, /built in/);
	assert.match(left({ type: '8021q' })!, /built in/);
	assert.match(left({ fields: [{ option: 'x', label: 'X', type: 'gauge' }] })!, /unknown field type/);
	assert.match(left({ fields: [{ option: 'x', label: 'X', type: 'textarea' }] })!, /unknown field type/);
	assert.match(check({ fields: [{ option: 'x', label: 'X', type: 'select', choicesFrom: { source: 's', value: 'v' } }] }, { sources: { s: { object: 'd-sewr', method: 'get_rows', parse: { as: 'json', path: ['rows'] } } } }).definitions[0].contributions[0].left!, /a source or a button/);
	assert.match(check({ fields: [{ option: 'ifname', label: 'X', type: 'text' }] }).refused[0].error, /on.*base/);
	// a field for what the slot has goes by itself
	const t = check({ on: 'base', fields: [{ option: 'mtu', label: 'M', type: 'number' }, { option: 'x', label: 'X', type: 'text' }] }).definitions[0].contributions[0].value as DeviceType;
	assert.deepEqual(t.fields.map(f => f.option), ['x']);
	// of two packages the first file's
	const two = checkExtensions([{ name: 'd.json', key: '1', text: JSON.stringify(c({})) }, { name: 'e.json', key: '1', text: JSON.stringify({ ...c({}), id: 'e' }) }]);
	assert.equal(two.definitions[0].contributions[0].left, undefined);
	assert.match(two.definitions[1].contributions[0].left!, /comes first/);
});

test('devices.type: a kind of device follows its guards, and the form is told only when they change', async () => {
	const ext = checkExtensions(['macvlan', 'veth'].map(n => ({ name: `${n}.json`, key: '1', text: def(n) })));
	const list = (a: boolean | null) => ({ ext, guards: new Map([['module:macvlan', a], ['module:veth', true]]) as GuardAnswers, access: new Map(), key: String(a) });
	const shown = async (a: boolean | null) => interfaceProtocols(list(a), 'newer');
	assert.deepEqual((await shown(true)).devices.map(t => t.type), ['bridge', '8021q', '8021ad', 'macvlan', 'veth']);
	assert.deepEqual((await shown(false)).devices.map(t => t.type), ['bridge', '8021q', '8021ad', 'veth']);
	const unknown = await shown(null);
	assert.deepEqual(unknown.devices.map(t => t.type), ['bridge', '8021q', '8021ad', 'veth']);
	assert.match(unknown.notes[0], /macvlan\.json isn't shown: the router can't tell whether the kernel has module macvlan/);
	assert.notEqual((await shown(true)).key, (await shown(false)).key);
	assert.equal((await shown(true)).key, (await shown(true)).key);
});

test('devices: a package coming or going: a form with edits keeps its types until they\'re dropped; without, a row of a gone type keeps its options', async () => {
	const net: Section[] = [...withDevices, { '.anonymous': true, '.type': 'device', '.name': 'cfg110f15', name: 'mac0', type: 'macvlan', ifname: 'eth0', mode: 'bridge' }];
	const { r, form } = await deviceForm(typesOf('macvlan'), {}, net);
	const mac = () => rows(form, DEVICES).findIndex(x => x.title === 'mac0');
	form.change(DEVICES, 'mode', 'private', mac());
	form.redefine(interfaceForm(builtInProtocols, undefined, undefined, builtInDevices));
	assert.ok(fields(form, mac(), DEVICES).includes('mode'), 'an edit keeps the type it was made in');
	form.reset();
	await new Promise(f => setTimeout(f, 0));
	assert.deepEqual(fields(form, mac(), DEVICES), ['type', 'name']);
	assert.equal(rows(form, DEVICES)[mac()].summary, 'macvlan, set up in LuCI');
	form.change(DEVICES, 'mtu', '1450', rows(form, DEVICES).findIndex(x => x.title === 'eth0.10'));
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [['set', 'cfg0d0f15', 'mtu', '1450']]);
});

test('before applying: a device under the page\'s connection counts, by ports and bases; another doesn\'t', () => {
	const device = (name: string, more: object) => ({ '.type': 'device', name, ...more });
	const site = (dev: string, staged: Record<string, object>) => ({ host: '192.168.1.1', via: 'lan', device: dev, running: ['lan'], staged: { lan: { '.type': 'interface', proto: 'static', device: dev }, ...staged } }) as unknown as NetworkSite;
	const untouched = /which they don't change/;
	const note = (s: NetworkSite, ...c: unknown[][]) => networkApplyNote({ network: c as never }, 90, s, WEB_CLIENT)!.text;
	const vlan = site('br-lan', { br: device('br-lan', { type: 'bridge', ports: ['eth0.10'] }), v: device('eth0.10', { type: '8021q', ifname: 'eth0', vid: '20' }), o: device('eth5.7', { type: '8021q', ifname: 'eth5', vid: '7' }) });
	assert.doesNotMatch(note(vlan, ['set', 'v', 'vid', '20']), untouched);
	assert.match(note(vlan, ['set', 'o', 'vid', '7']), untouched);
	// a device under a device, through a macvlan's base
	const deep = site('mac0', { m: device('mac0', { type: 'macvlan', ifname: 'bond0' }), b: device('bond0', { type: 'bonding', ports: ['eth1', 'eth2'] }) });
	assert.doesNotMatch(note(deep, ['set', 'b', 'policy', '802.3ad']), untouched);
	// a new bond taking the port under an implicit VLAN
	const taken = site('eth2.5', { b: device('bond0', { type: 'bonding', ports: ['eth2'] }) });
	assert.doesNotMatch(note(taken, ['add', 'b', 'device'], ['set', 'b', 'ports', 'eth2']), untouched);
	const other = site('eth2.5', { b: device('bond0', { type: 'bonding', ports: ['eth3'] }) });
	assert.match(note(other, ['add', 'b', 'device'], ['set', 'b', 'ports', 'eth3']), untouched);
	// bridge VLANs of a device further down; and devices that go round end
	const round = site('aa', { a: device('aa', { type: '8021q', ifname: 'bb' }), b: device('bb', { type: '8021q', ifname: 'aa' }), v: { '.type': 'bridge-vlan', device: 'bb', vlan: '1' } });
	assert.doesNotMatch(note(round, ['set', 'v', 'vlan', '1']), untouched);
});

// netifd's own, as OpenWrt 25.12 pins it (cbb83a1), with LuCI's tools/network.js:
// each definition's options, their values and what shows them, as one table
test('the device definitions against netifd: options, values, depends', () => {
	const table = (n: string) => Object.fromEntries((JSON.parse(def(n)).contribute[0].fields as { option: string; choices?: string[][]; depends?: unknown; required?: boolean; unique?: boolean; validate?: string; within?: string }[]).map(f =>
		[f.option, { ...(f.choices ? { values: f.choices.map(c => c[0]) } : {}), ...(f.depends ? { depends: f.depends } : {}), ...(f.required ? { required: true } : {}), ...(f.unique ? { unique: true } : {}), ...(f.validate ? { validate: f.validate } : {}), ...(f.within ? { within: f.within } : {}) }]));
	assert.deepEqual(table('macvlan'), { mode: { values: ['vepa', 'bridge', 'private', 'passthru'], required: true } });
	assert.deepEqual(table('veth'), { peer_name: { validate: 'netdev', unique: true }, peer_macaddr: { validate: 'mac' } });
	assert.deepEqual(table('bonding'), {
		policy: { values: ['balance-rr', 'active-backup', 'balance-xor', 'broadcast', '802.3ad', 'balance-tlb', 'balance-alb'] },
		primary: { depends: [{ policy: ['active-backup'] }], within: 'ports' },
		xmit_hash_policy: { values: ['layer2', 'layer2+3', 'layer3+4', 'encap2+3', 'encap3+4'], depends: [{ policy: ['balance-xor', '802.3ad', 'balance-tlb'] }] },
		lacp_rate: { values: ['slow', 'fast'], depends: [{ policy: ['802.3ad'] }] },
		min_links: { depends: [{ policy: ['802.3ad'] }] },
		// (netifd writes these only for the policies they're shown with)
		ad_select: { values: ['stable', 'bandwidth', 'count'], depends: [{ policy: ['802.3ad'] }] },
		ad_actor_sys_prio: { depends: [{ policy: ['802.3ad'] }] },
		ad_actor_system: { validate: 'mac', depends: [{ policy: ['802.3ad'] }] },
		packets_per_port: { depends: [{ policy: ['balance-rr'] }] },
		lp_interval: { depends: [{ policy: ['balance-tlb', 'balance-alb'] }] },
		dynamic_lb: { depends: [{ policy: ['balance-tlb'] }] },
		primary_reselect: { values: ['always', 'better', 'failure'], depends: [{ policy: ['active-backup'] }] },
		failover_mac: { values: ['none', 'active', 'follow'], depends: [{ policy: ['active-backup'] }] },
		resend_igmp: {},
		num_peer_notif: {},
		all_ports_active: {},
		monitor_mode: { values: ['mii', 'arp'] },
		monitor_interval: {},
		use_carrier: { depends: [{ monitor_mode: ['mii'] }] },
		updelay: { depends: [{ monitor_mode: ['mii'], monitor_interval: { not: ['', '0'] } }] },
		downdelay: { depends: [{ monitor_mode: ['mii'], monitor_interval: { not: ['', '0'] } }] },
		arp_target: { validate: 'ipaddr', depends: [{ monitor_mode: ['arp'] }] },
		arp_all_targets: { depends: [{ monitor_mode: ['arp'] }] },
		arp_validate: { values: ['none', 'active', 'backup', 'all', 'filter', 'filter_active', 'filter_backup'], depends: [{ monitor_mode: ['arp'], policy: ['balance-rr', 'active-backup', 'balance-xor', 'broadcast'] }] },
	});
	for (const n of ['macvlan', 'veth', 'bonding']) assert.equal(JSON.parse(def(n)).guards.module.module, n);
	assert.equal(JSON.parse(def('bonding')).contribute[0].on, 'ports');
	assert.equal(JSON.parse(def('macvlan')).contribute[0].on, 'base');
	assert.equal(JSON.parse(def('veth')).contribute[0].peer, 'peer_name');
});

test('a default a bond\'s fields show is what netifd does: placeholders say 0, where it writes 0', () => {
	const f = (o: string) => (JSON.parse(def('bonding')).contribute[0].fields as { option: string; placeholder?: string; help?: { text: string } }[]).find(x => x.option === o)!;
	assert.equal(f('monitor_interval').placeholder, '0');
	assert.match(f('monitor_interval').help!.text, /0 watches nothing/);
	assert.equal(f('min_links').placeholder, '0');
	// netifd's own defaults (bonding.c), not the kernel's: it writes them unset
	assert.deepEqual(['packets_per_port', 'resend_igmp', 'num_peer_notif', 'lp_interval', 'ad_actor_sys_prio', 'updelay'].map(o => f(o).placeholder), ['0', '1', '1', '1', '65535', '0']);
	assert.deepEqual(['dynamic_lb', 'use_carrier', 'arp_all_targets'].map(o => (f(o) as { default?: string }).default), ['0', '0', '0']);
});

test('devices: a VLAN\'s priority maps as netifd reads them (from:to, the VLAN\'s side 0 to 7), one entry per priority', async () => {
	const vlan = builtInDevices.find(d => d.type === '8021q')!;
	const ingress = vlan.fields.find(f => f.option === 'ingress_qos_mapping')!.validate as (s: string) => string | undefined;
	const egress = vlan.fields.find(f => f.option === 'egress_qos_mapping')!.validate as (s: string) => string | undefined;
	ok(ingress, '0:0', '7:4294967295', '3:5');
	bad(ingress, '8:1', '1', '1:', ':1', '1:2:3', '-1:2', 'a:b', '1 :2');
	ok(egress, '4294967295:7', '5:3');
	bad(egress, '1:8', '1');
	const { r, form } = await deviceForm(builtInDevices);
	form.change(DEVICES, 'ingress_qos_mapping', ['3:5', '03:6'], 0);
	form.blur(DEVICES, 'ingress_qos_mapping', 0);
	assert.equal(rows(form, DEVICES)[0].errors.ingress_qos_mapping, 'Priority 3 is mapped twice');
	form.change(DEVICES, 'ingress_qos_mapping', ['3:5', '4:6'], 0);
	form.change(DEVICES, 'egress_qos_mapping', ['5:3'], 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network').filter(c => String(c[2]).endsWith('qos_mapping') && c[0] === 'list-add').map(c => [c[2], c[3]]),
		[['ingress_qos_mapping', '3:5'], ['ingress_qos_mapping', '4:6'], ['egress_qos_mapping', '5:3']]);
});

test('netdev: a device\'s name', () => {
	ok(validators.netdev, 'veth0', 'eth0.10', 'a'.repeat(15));
	bad(validators.netdev, 'a'.repeat(16), 'a b', 'a/b', 'a:b', '');
	assert.equal(v.deviceName, validators.netdev);
});

test('devices: an MTU and a VLAN ID in range', async () => {
	const { form } = await deviceForm(builtInDevices);
	const at = form.add(DEVICES);
	const e = (o: string, x: string) => {
		form.change(DEVICES, o, x, at);
		form.blur(DEVICES, o, at);
		return rows(form, DEVICES)[at].errors[o];
	};
	assert.ok(e('vid', '0'));
	assert.ok(e('vid', '4095'));
	assert.equal(e('vid', '4094'), undefined);
	assert.ok(e('mtu', '575'));
	assert.ok(e('mtu', '9201'));
	assert.equal(e('mtu', '9200'), undefined);
});

test('devices: a saved one keeps what it\'s built on and its VLAN, as in LuCI; a new one sets them', async () => {
	const { form } = await deviceForm(builtInDevices);
	assert.equal(field(form, 0, 'ifname', DEVICES)!.readOnly, true);
	assert.equal(field(form, 0, 'vid', DEVICES)!.readOnly, true);
	const at = form.add(DEVICES);
	assert.equal(field(form, at, 'ifname', DEVICES)!.readOnly, undefined);
	assert.equal(field(form, at, 'vid', DEVICES)!.readOnly, undefined);
});

test('devices: a new one switched to another type stages nothing of the first', async () => {
	const { r, form } = await deviceForm(typesOf('veth'));
	const at = form.add(DEVICES);
	form.change(DEVICES, 'ifname', 'eth2', at);
	form.change(DEVICES, 'vid', '30', at);
	form.change(DEVICES, 'name', 'v9', at);
	form.change(DEVICES, 'type', 'veth', at);
	assert.equal(await form.save(), true);
	assert.deepEqual(stagedDevice(r, 'v9'), { type: 'veth', name: 'v9' });
});

test('devices: nothing stands on itself, by any chain, and what would isn\'t offered', async () => {
	const net: Section[] = [...withDevices.filter(s => s['.name'] !== 'cfg0e0f15'), { '.anonymous': true, '.type': 'device', '.name': 'cfg120f15', name: 'bb', type: '8021q', ifname: 'eth0', vid: '7' }];
	const { form } = await deviceForm(typesOf('macvlan'), {}, net);
	const at = form.add(DEVICES);
	form.change(DEVICES, 'type', 'macvlan', at);
	form.change(DEVICES, 'name', 'aa', at);
	form.change(DEVICES, 'ifname', 'bb', at);
	const second = form.add(DEVICES);
	form.change(DEVICES, 'type', 'macvlan', second);
	form.change(DEVICES, 'name', 'cc', second);
	form.change(DEVICES, 'ifname', 'aa', second);
	assert.ok(!field(form, at, 'ifname', DEVICES)!.choices!.some(([d]) => d === 'cc'), 'cc is on aa');
	form.change(DEVICES, 'ifname', 'cc', at);
	form.blur(DEVICES, 'ifname', at);
	assert.equal(rows(form, DEVICES)[at].errors.ifname, 'Not one of the choices');
	assert.equal(form.state.valid, false);
	form.change(DEVICES, 'ifname', 'bb', at);
	assert.equal(rows(form, DEVICES)[at].errors.ifname, undefined);
	// a bridge's own VLAN isn't its port
	const lab = rows(form, BRIDGES).findIndex(x => x.title === 'br-lab');
	assert.deepEqual(field(form, lab, 'ports', BRIDGES)!.choices!.filter(([d]) => d.startsWith('br-lab')), []);
});

test('devices: a port in use through a chain', async () => {
	const net: Section[] = [
		...network.filter(s => s['.name'] !== 'cfg030f15'),
		{ '.anonymous': true, '.type': 'device', '.name': 'cfg030f15', name: 'br-lan', type: 'bridge', ports: ['eth0.10'] },
		{ '.anonymous': true, '.type': 'device', '.name': 'cfg0d0f15', name: 'eth0.10', type: '8021q', ifname: 'eth0', vid: '10' },
		{ '.anonymous': false, '.type': 'interface', '.name': 'mgmt', proto: 'none', device: 'eth10.5' },
		{ '.anonymous': true, '.type': 'device', '.name': 'cfg1b0f15', name: 'br-q', type: 'bridge', ports: ['eth7.3'] },
	];
	const { form } = await deviceForm(typesOf('bonding'), { 'network.device.status': () => ({ result: [0, { ...devices, eth7: { up: true, type: 'Network device', devtype: 'ethernet' }, eth8: { up: true, type: 'Network device', devtype: 'ethernet' }, 'eth7.3': { up: true, type: 'VLAN', devtype: 'vlan' }, 'eth8.9': { up: true, type: 'VLAN', devtype: 'vlan' } }] }) }, net);
	const at = form.add(DEVICES);
	form.change(DEVICES, 'type', 'bonding', at);
	form.change(DEVICES, 'name', 'bond0', at);
	const port = (p: string) => {
		form.change(DEVICES, 'ports', [p], at);
		form.blur(DEVICES, 'ports', at);
		return rows(form, DEVICES)[at].errors.ports;
	};
	assert.match(port('eth10')!, /mgmt uses eth10 through eth10\.5/);
	assert.match(port('eth0')!, /lan uses eth0 through br-lan/);
	assert.match(port('eth7')!, /eth7 is under br-q/);
	assert.equal(port('eth8'), undefined);
	// an interface moved onto a VLAN of a bond's port
	form.change(DEVICES, 'ports', ['eth8'], at);
	const lan = rowOf(form, 'lan');
	form.change(IFACES, 'device', 'eth8.9', lan);
	form.blur(IFACES, 'device', lan);
	assert.equal(rows(form)[lan].errors.device, 'eth8 is a port of bond0');
});

test('devices: what\'s already so is no reason to refuse a Save that doesn\'t touch it', async () => {
	// a cycle, a shared port and a VLAN on a held port, all as loaded
	const net: Section[] = [
		...network,
		{ '.anonymous': true, '.type': 'device', '.name': 'cfg130f15', name: 'x1', type: '8021q', ifname: 'x2', vid: '5' },
		{ '.anonymous': true, '.type': 'device', '.name': 'cfg140f15', name: 'x2', type: '8021q', ifname: 'x1', vid: '6' },
		{ '.anonymous': true, '.type': 'device', '.name': 'cfg150f15', name: 'bd', type: 'bonding', ports: ['eth0'], primary: 'eth9', policy: 'active-backup' },
		{ '.anonymous': true, '.type': 'device', '.name': 'cfg160f15', name: 'vz', type: 'veth', peer_name: 'eth1' },
	];
	const { r, form } = await deviceForm(typesOf('bonding', 'veth'), {}, net);
	const row = (t: string) => rows(form, DEVICES).findIndex(x => x.title === t);
	form.change(DEVICES, 'mtu', '1400', row('x1'));
	form.change(DEVICES, 'mtu', '1400', row('bd'));
	form.change(DEVICES, 'mtu', '1400', row('vz'));
	assert.equal(await form.save(), true, JSON.stringify(rows(form, DEVICES).map(x => x.errors)));
	assert.equal(r.changes('network').length, 3);
});

test('devices: a veth\'s peer: a name of its own, and it counts as the device', async () => {
	const net: Section[] = [...withDevices, { '.anonymous': true, '.type': 'device', '.name': 'cfg170f15', name: 'v0', type: 'veth', peer_name: 'v0-p' },
		{ '.anonymous': true, '.type': 'device', '.name': 'cfg180f15', name: 'br-p', type: 'bridge', ports: ['v0-p'] }];
	const { form } = await deviceForm(typesOf('veth'), {}, net);
	const v0 = rows(form, DEVICES).findIndex(x => x.title === 'v0');
	form.remove(DEVICES, v0);
	assert.match(rows(form, DEVICES)[v0].removeError!, /br-p, its port runs on v0/);
	form.restore(DEVICES, v0);
	const at = form.add(DEVICES);
	form.change(DEVICES, 'name', 'v0-p', at);
	form.blur(DEVICES, 'name', at);
	assert.equal(rows(form, DEVICES)[at].errors.name, 'Another device has the peer v0-p');
	form.change(DEVICES, 'type', 'veth', at);
	form.change(DEVICES, 'name', 'v1', at);
	form.change(DEVICES, 'peer_name', 'eth0', at);
	form.blur(DEVICES, 'peer_name', at);
	assert.equal(rows(form, DEVICES)[at].errors.peer_name, 'eth0 is a port');
	form.change(DEVICES, 'peer_name', 'eth0.10', at);
	assert.equal(rows(form, DEVICES)[at].errors.peer_name, 'Another device is called eth0.10');
	form.change(DEVICES, 'peer_name', 'v1-p', at);
	assert.equal(rows(form, DEVICES)[at].errors.peer_name, undefined);
});

test('devices: a bond\'s primary device is one of its ports', async () => {
	const { form } = await deviceForm(typesOf('bonding'));
	const at = form.add(DEVICES);
	form.change(DEVICES, 'type', 'bonding', at);
	form.change(DEVICES, 'name', 'bond0', at);
	form.change(DEVICES, 'policy', 'active-backup', at);
	form.change(DEVICES, 'ports', ['eth10'], at);
	assert.deepEqual(field(form, at, 'primary', DEVICES)!.choices, [['eth10', 'eth10']]);
	form.change(DEVICES, 'primary', 'eth10', at);
	// a primary as loaded that a change of ports leaves behind; hidden, it blocks nothing
	const net: Section[] = [...withDevices, { '.anonymous': true, '.type': 'device', '.name': 'cfg1c0f15', name: 'bd', type: 'bonding', ports: ['eth10', 'eth2x'], primary: 'eth2x', policy: 'active-backup' }];
	const loaded = await deviceForm(typesOf('bonding'), {}, net);
	const bd = rows(loaded.form, DEVICES).findIndex(x => x.title === 'bd');
	loaded.form.change(DEVICES, 'ports', ['eth10'], bd);
	loaded.form.blur(DEVICES, 'primary', bd);
	assert.equal(rows(loaded.form, DEVICES)[bd].errors.primary, 'Not one of its ports');
	loaded.form.change(DEVICES, 'policy', 'balance-rr', bd);
	assert.equal(rows(loaded.form, DEVICES)[bd].errors.primary, undefined);
});

test('devices: summaries: a bond\'s ports; a port that\'s a device says so; a nameless one is named by its section', async () => {
	const net: Section[] = [...withDevices, { '.anonymous': true, '.type': 'device', '.name': 'cfg190f15', name: 'bond1', type: 'bonding', ports: ['eth10'], policy: '802.3ad' },
		{ '.anonymous': true, '.type': 'device', '.name': 'cfg1a0f15', type: '8021q', ifname: 'bond1', vid: '4' }];
	const { form } = await deviceForm(typesOf('bonding'), {}, net);
	const bond = rows(form, DEVICES).findIndex(x => x.title === 'bond1');
	assert.equal(rows(form, DEVICES)[bond].summary, 'Bond · eth10 · LACP (802.3ad)');
	assert.ok(field(form, 0, 'ports', BRIDGES)!.choices!.some(([d, l]) => d === 'eth0.10' && l === 'eth0.10 (device)'));
	form.remove(DEVICES, bond);
	assert.equal(rows(form, DEVICES)[bond].removeError, 'Can\'t be removed: device cfg1a0f15 runs on bond1. Give it another device first.');
});

test('devices: with no type to offer, no row to add, and it says why', async () => {
	const { form } = await deviceForm(builtInDevices, { 'sewr-ext.guards': () => ({ result: [0, { answers: [false] }] }) });
	const s = form.def.sections[DEVICES] as { add: { note?: (c: unknown) => string | undefined } };
	assert.match(s.add.note!(form.context)!, /No kind of device/);
	assert.equal(form.add(DEVICES), -1);
	const ok = await deviceForm(builtInDevices);
	assert.equal((ok.form.def.sections[DEVICES] as typeof s).add.note!(ok.form.context), undefined);
});

test('devices.type: a field with a button or a computed one is left out, a secret marked, the order by label', async () => {
	const c = (fields: object[], extra: object = {}) => checkExtensions([{ name: 'd.json', key: '1', text: JSON.stringify({ sewr: 2, id: 'd', guards: { m: { module: 'dummy' } }, ...extra, contribute: [{ slot: 'devices.type', when: ['m'], type: 'dummy', label: 'Dummy', fields }] }) }]);
	const acts = { actions: { g: { label: 'G', reply: 'fill', call: { object: 'd-sewr', method: 'make' } } }, sources: { s: { object: 'd-sewr', method: 'get_x', params: { k: { row: 'x' } }, parse: { as: 'json', path: ['v'] } } } };
	assert.match(c([{ option: 'x', label: 'X', type: 'text', generate: 'g' }], acts).definitions[0].contributions[0].left!, /a source or a button/);
	assert.match(c([{ option: 'x', label: 'X', type: 'text' }, { type: 'computed', name: 'y', label: 'Y', source: 's', value: 'v' }], acts).definitions[0].contributions[0].left!, /a source or a button/);
	const secret = c([{ option: 'sec', label: 'S', type: 'text', secret: true }]).definitions[0].contributions[0].value;
	assert.deepEqual(SLOTS['devices.type'].secrets!(secret), [{ config: 'network', option: 'sec' }]);
	const ext = checkExtensions(['veth', 'bonding'].map(n => ({ name: `${n}.json`, key: '1', text: def(n) })));
	const parts = await interfaceProtocols({ ext, guards: new Map([['module:bonding', true], ['module:veth', true]]) as GuardAnswers, access: new Map(), key: 'x' }, 'newer');
	assert.deepEqual(parts.devices.map(t => t.type), ['bridge', '8021q', '8021ad', 'bonding', 'veth']);
	// a peer names one of its text fields; a within, the ports of a select
	assert.match(checkExtensions([{ name: 'd.json', key: '1', text: JSON.stringify({ sewr: 2, id: 'd', guards: { m: { module: 'dummy' } }, contribute: [{ slot: 'devices.type', when: ['m'], type: 'dummy', label: 'D', peer: 'nope' }] }) }]).refused[0].error, /peer/);
	assert.match(c([{ option: 'x', label: 'X', type: 'select', within: 'ifname' }]).definitions[0].contributions[0].left!, /within/);
});

test('a module the router can\'t tell of isn\'t said to be unknown to it', () => {
	const r = checkExtensions([{ name: 'd.json', key: '1', text: JSON.stringify({ sewr: 2, id: 'd', guards: { m: { module: 'dummy' } }, contribute: [{ slot: 'devices.type', when: ['m'], type: 'dummy', label: 'D' }] }) }]);
	const st = contributionState(r.definitions[0].contributions[0], new Map([['module:dummy', null]]));
	assert.ok('left' in st);
	assert.match(st.left, /can't tell whether the kernel has module dummy/);
	assert.doesNotMatch(st.left, /doesn't know/);
});

test('devices: a peer something runs on keeps its name', async () => {
	const net: Section[] = [...withDevices, { '.anonymous': true, '.type': 'device', '.name': 'cfg1d0f15', name: 'v0', type: 'veth', peer_name: 'v0-p' },
		{ '.anonymous': true, '.type': 'device', '.name': 'cfg1e0f15', name: 'br-p', type: 'bridge', ports: ['v0-p'] }];
	const { form } = await deviceForm(typesOf('veth'), {}, net);
	const v0 = rows(form, DEVICES).findIndex(x => x.title === 'v0');
	form.change(DEVICES, 'peer_name', 'v0-q', v0);
	form.blur(DEVICES, 'peer_name', v0);
	assert.equal(rows(form, DEVICES)[v0].errors.peer_name, 'Can\'t be changed: br-p, its port runs on v0-p');
	form.change(BRIDGES, 'ports', [], rows(form, BRIDGES).findIndex(x => x.title === 'br-p'));
	assert.equal(rows(form, DEVICES)[v0].errors.peer_name, undefined);
});

test('devices: two saved rows of one VLAN refuse no edit of something else', async () => {
	const net: Section[] = [...withDevices, { '.anonymous': true, '.type': 'device', '.name': 'cfg1f0f15', name: 'dup', type: '8021q', ifname: 'eth0', vid: '10' }];
	const { r, form } = await deviceForm(builtInDevices, {}, net);
	form.change(DEVICES, 'mtu', '1450', rows(form, DEVICES).findIndex(x => x.title === 'dup'));
	assert.equal(await form.save(), true, JSON.stringify(rows(form, DEVICES).map(x => x.errors)));
	assert.deepEqual(r.changes('network'), [['set', 'cfg1f0f15', 'mtu', '1450']]);
});

test('before applying: a typeless device row (a MAC address) isn\'t what makes an implicit VLAN', () => {
	const site = { host: '192.168.1.1', via: 'lan', device: 'eth0.2', running: ['lan'], staged: {
		lan: { '.type': 'interface', proto: 'static', device: 'eth0.2' }, m: { '.type': 'device', name: 'eth0.2', macaddr: '00:11:22:33:44:55' }, b: { '.type': 'device', name: 'bond0', type: 'bonding', ports: ['eth0'] },
	} } as unknown as NetworkSite;
	assert.doesNotMatch(networkApplyNote({ network: [['add', 'b', 'device'], ['set', 'b', 'ports', 'eth0']] as never }, 90, site, WEB_CLIENT)!.text, /which they don't change/);
});

const VLANS = interfaceSettings.sections.findIndex(s => s.id === 'vlans');

test('validators: a bridge VLAN\'s ports as netifd reads them', () => {
	ok(v.vlanPort, 'lan1', 'lan1:t', 'lan1:*', 'lan1:t*', 'lan1:u*', 'lan1:u', 'eth0.1');
	bad(v.vlanPort, '', 'lan1:x', 'lan1:ut', 'lan1:tt', 'lan 1', 'a:b:t', 'abcdefghijklmnop');
	assert.deepEqual(parseVlanPort('lan2:t*'), { port: 'lan2', tagged: true, pvid: true });
	assert.deepEqual(parseVlanPort('lan2:u'), { port: 'lan2', tagged: false, pvid: false });
	assert.equal(vlanPortSpec({ port: 'lan2', tagged: false, pvid: true }), 'lan2:*');
	assert.equal(vlanPortSpec({ port: 'lan2', tagged: false, pvid: false }), 'lan2');
});

test('bridge VLANs: in their bridge\'s row, ports one way each, an ID once per bridge, one primary VLAN a port; VLAN devices offered', async () => {
	const { r, form } = await loaded({}, dsa);
	const vl = rows(form, VLANS);
	assert.deepEqual(vl.map(x => [x.title, x.summary]), [['VLAN 1', 'lan1, lan2']]);
	// the interface's device choices have the bridge's VLAN
	assert.ok(field(form, rowOf(form, 'lan'), 'device')!.choices!.some(([c]) => c === 'br-lan.1'));
	const ports = field(form, 0, 'ports', VLANS)!;
	assert.deepEqual(ports.choices!.map(([c]) => c), ['lan1', 'lan1:*', 'lan1:t', 'lan1:t*', 'lan2', 'lan2:*', 'lan2:t', 'lan2:t*']);
	// ticking lan1 tagged unticks it untagged
	assert.deepEqual(toggleChoice(ports, ['lan1', 'lan2'], 'lan1:t'), ['lan1:t', 'lan2']);
	assert.equal(validateField(ports, ['lan1', 'lan1:t']), '“lan1” and “lan1:t”: only one of them');
	// a second VLAN: same ID refused, a port's second primary VLAN refused
	const bridge = rows(form, BRIDGES).findIndex(x => x.title === 'br-lan');
	assert.equal(bridge >= 0, true);
	const row = form.add(VLANS, { device: 'br-lan' });
	form.change(VLANS, 'vlan', '1', row);
	form.change(VLANS, 'ports', ['lan1:*'], row);
	form.change(VLANS, 'ports', ['lan1:*'], 0);
	assert.equal(await form.save(), false);
	assert.deepEqual(rows(form, VLANS)[row].errors, { vlan: 'br-lan has another VLAN 1', ports: 'lan1\'s primary VLAN is 1 already: a port has one' });
	form.change(VLANS, 'ports', ['lan1', 'lan2'], 0);
	form.change(VLANS, 'vlan', '20', row);
	form.change(VLANS, 'ports', ['lan1:t', 'lan2:*'], row);
	// (VLAN 1 has no primary VLAN of lan2 now)
	assert.deepEqual(rows(form, VLANS)[row].errors, {});
	form.change(VLANS, 'ports', ['lan1:t', 'lan2:t'], row);
	assert.deepEqual(rows(form, VLANS)[row].errors, {});
	// filtering switched off: said, not refused
	form.change(BRIDGES, 'vlan_filtering', '0', bridge);
	assert.match(rows(form, VLANS)[row].hints?.vlan ?? '', /VLAN filtering is off on br-lan/);
	form.change(BRIDGES, 'vlan_filtering', '1', bridge);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [
		['set', 'cfg030f15', 'vlan_filtering', '1'],
		['add', 'cfg000001', 'bridge-vlan'], ['set', 'cfg000001', 'vlan', '20'],
		['remove', 'cfg000001', 'ports'], ['list-add', 'cfg000001', 'ports', 'lan1:t'], ['list-add', 'cfg000001', 'ports', 'lan2:t'],
		['set', 'cfg000001', 'device', 'br-lan'],
	]);
});

test('bridge VLANs: none added to a bridge not yet saved; a port not the bridge\'s refused', async () => {
	const { form } = await loaded({}, dsa);
	const parent = (interfaceSettings.sections[VLANS] as RepeatedSection).parent!;
	assert.equal(parent.add({ key: 'k', values: { name: 'br-new' } }), 'VLANs can be added once the bridge is saved');
	assert.deepEqual(parent.add({ key: 'k', name: 'cfg030f15', values: { name: 'br-lan' } }), { device: 'br-lan' });
	const row = form.add(VLANS, { device: 'br-lan' });
	form.change(VLANS, 'vlan', '30', row);
	form.change(VLANS, 'ports', ['eth9:t'], row);
	assert.equal(await form.save(), false);
	assert.deepEqual(rows(form, VLANS)[row].errors, { ports: '“eth9:t”: Not one of the choices' });
});

test('an interface\'s firewall zone: one zone, the others lose it; staged in the firewall config at once', async () => {
	const zones = firewall.map(z => ({ ...z })) as any[];
	assert.deepEqual(zoneChanges(zones, 'guest', 'guest'), []);
	assert.deepEqual(zoneChanges(zones, 'guest', 'lan'), [{ section: 'cfg02dc81', network: ['lan', 'guest'] }, { section: 'cfg04dc81', network: [] }]);
	assert.deepEqual(zoneChanges(zones, 'wan6', ''), [{ section: 'cfg03dc81', network: ['wan'] }]);
	assert.equal(zoneChanges(zones, 'wan', 'dmz'), 'There\'s no firewall zone dmz any more');

	const r = netRouter();
	const uci = new Uci(r.ubus);
	const changes = new Changes(uci);
	const ctx = await loadInterfacesContext(uci);
	assert.deepEqual(ctx.zoneList, [{ name: 'lan', networks: ['lan'] }, { name: 'wan', networks: ['wan', 'wan6'] }, { name: 'guest', networks: ['guest'] }]);
	assert.equal(zoneOf(ctx, 'guest'), 'guest');
	assert.equal(zoneOf(ctx, 'vpn'), '');
	assert.deepEqual(zoneField(ctx, 'vpn').choices, [['', 'None (no firewall zone)'], ['lan', 'lan'], ['wan', 'wan'], ['guest', 'guest']]);
	assert.equal(zoneOffered(ctx, true, true), true);
	assert.equal(zoneOffered(ctx, true, false), false);
	assert.equal(zoneOffered({ ...ctx, zoneList: undefined }, true, true), false);

	const z = new ZoneAssign(r.ubus, changes);
	assert.equal(await z.assign('guest', 'lan'), true);
	assert.deepEqual(r.changes('firewall'), [['remove', 'cfg02dc81', 'network'], ['list-add', 'cfg02dc81', 'network', 'lan'], ['list-add', 'cfg02dc81', 'network', 'guest'], ['remove', 'cfg04dc81', 'network']]);
	assert.deepEqual(z.state.results.guest, { text: 'In zone lan once applied.' });
	assert.equal(changes.state.count > 0, true);
	assert.equal(await z.assign('vpn', 'dmz'), false);
	assert.deepEqual(z.state.results.vpn, { text: 'There\'s no firewall zone dmz any more', error: true });
});

test('bridge querier times and a VLAN\'s priority maps: only those an edit changes block a Save', async () => {
	const odd = network.map(s => (s['.name'] === 'cfg030f15' ? { ...s, igmp_snooping: '1', query_interval: '900', query_response_interval: '1000' } : s));
	const { r, form } = await loaded({}, odd);
	const lan = rows(form, BRIDGES).findIndex(x => x.title === 'br-lan');
	form.change(BRIDGES, 'ageing_time', '200', lan);
	assert.equal(rows(form, BRIDGES)[lan].errors.query_response_interval, undefined);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('network'), [['set', 'cfg030f15', 'ageing_time', '200']]);
	const twice = withDevices.map(s => (s['.name'] === 'cfg0d0f15' ? { ...s, ingress_qos_mapping: ['3:5', '3:6'] } : s));
	const devices = await deviceForm(builtInDevices, {}, twice);
	devices.form.change(DEVICES, 'mtu', '1450', 0);
	assert.equal(rows(devices.form, DEVICES)[0].errors.ingress_qos_mapping, undefined);
	assert.equal(await devices.form.save(), true);
	// changing the list says it
	devices.form.change(DEVICES, 'ingress_qos_mapping', ['3:5', '3:6', '4:1'], 0);
	devices.form.blur(DEVICES, 'ingress_qos_mapping', 0);
	assert.equal(rows(devices.form, DEVICES)[0].errors.ingress_qos_mapping, 'Priority 3 is mapped twice');
});
