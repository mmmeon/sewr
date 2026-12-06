import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyNotes, loadNetworkSite } from '../src/apply-notes.ts';
import { type RawSection, replay } from '../src/form.ts';
import { preflightKey } from '../src/changes.ts';
import { shownLine } from '../src/format-value.ts';
import { findingsSummary, type Preflight, type PreflightConfigs, preflight, preflightFindings, preflightNotes } from '../src/preflight.ts';
import { Uci, type UciChange, type UciChanges, type UciSection } from '../src/client.ts';
import { TERMINAL_CLIENT, WEB_CLIENT } from '../src/views/common.ts';
import { denied, type Section, uciRouter } from './router.ts';
import { FW4_CASES, fw4Preflight } from './fixtures/fw4-cases.ts';
import { pageCases } from './fixtures/fw4-page-cases.ts';

// A router's committed configs: lan and guest on bridges of their own, a
// WAN, a bridge VLAN and a VLAN device, DHCP on lan and guest with two
// static leases, zones with port forwards, and two Wi-Fi networks, the
// guest one open. Two things are wrong already: zone wan
// names wan6, which network hasn't, and guest's Wi-Fi is open; changes
// that don't touch them don't bring them up.
const sec = (type: string, name: string, options: Record<string, string | string[]> = {}): Section =>
	({ '.anonymous': /^cfg[0-9a-f]{6}$/.test(name), '.type': type, '.name': name, ...options });

const committed: Record<string, Section[]> = {
	network: [
		sec('interface', 'loopback', { device: 'lo', proto: 'static', ipaddr: ['127.0.0.1/8'] }),
		sec('device', 'cfg030f15', { name: 'br-lan', type: 'bridge', ports: ['eth0', 'eth1'] }),
		sec('device', 'cfg040f15', { name: 'br-guest', type: 'bridge', ports: ['eth2'] }),
		sec('device', 'cfg050f15', { name: 'eth3.10', type: '8021q', ifname: 'eth3', vid: '10' }),
		sec('bridge-vlan', 'cfg060f15', { device: 'br-lan', vlan: '1', ports: ['eth0', 'eth1'] }),
		sec('interface', 'lan', { device: 'br-lan', proto: 'static', ipaddr: ['192.168.1.1/24'] }),
		sec('interface', 'guest', { device: 'br-guest', proto: 'static', ipaddr: '192.168.2.1', netmask: '255.255.255.0' }),
		sec('interface', 'wan', { device: 'eth3', proto: 'dhcp' }),
	],
	dhcp: [
		sec('dnsmasq', 'cfg01411c', { domain: 'lan' }),
		sec('dhcp', 'lan', { interface: 'lan', start: '100', limit: '150' }),
		sec('dhcp', 'guest', { interface: 'guest' }), // dnsmasq's defaults: 100, 150
		sec('dhcp', 'wan', { interface: 'wan', ignore: '1' }),
		sec('host', 'cfg05fe2c', { name: 'laptop', mac: '00:00:5e:00:53:01', ip: '192.168.1.20' }),
		sec('host', 'cfg06fe2c', { name: 'printer', mac: ['00:00:5E:00:53:02'], ip: '192.168.1.21' }),
	],
	firewall: [
		sec('defaults', 'cfg01e63d', { input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }),
		sec('zone', 'cfg02dc81', { name: 'lan', network: ['lan'], input: 'ACCEPT' }),
		sec('zone', 'cfg03dc81', { name: 'guest', network: 'guest', input: 'REJECT' }),
		sec('zone', 'cfg04dc81', { name: 'wan', network: ['wan', 'wan6'], input: 'REJECT', masq: '1' }),
		sec('forwarding', 'cfg05ad58', { src: 'lan', dest: 'wan' }),
		sec('forwarding', 'cfg06ad58', { src: 'guest', dest: 'wan' }),
		sec('rule', 'cfg0792bd', { name: 'Allow-Ping', src: 'wan', proto: 'icmp', target: 'ACCEPT' }),
		sec('redirect', 'cfg083b4c', { name: 'Game', src: 'wan', src_dport: '27015', dest: 'lan', dest_ip: '192.168.1.20', target: 'DNAT' }),
		sec('redirect', 'cfg093b4c', { name: 'Web', src: 'wan', proto: 'tcp', src_dport: '8080', dest: 'lan', dest_ip: '192.168.1.21', dest_port: '80', target: 'DNAT' }),
	],
	wireless: [
		sec('wifi-device', 'radio0', { type: 'mac80211', band: '5g' }),
		sec('wifi-iface', 'default_radio0', { device: 'radio0', network: 'lan', mode: 'ap', ssid: 'Home', encryption: 'sae-mixed', key: 'a passphrase' }),
		sec('wifi-iface', 'guest_radio0', { device: 'radio0', network: 'guest', mode: 'ap', ssid: 'Guests', encryption: 'none' }),
	],
};

// the configs as `uci get` gives them: by name, with their place
const values = (list: Section[]): Record<string, UciSection> =>
	Object.fromEntries(list.map((x, i) => [x['.name'] as string, { ...x, '.index': i } as UciSection]));
const asRaw = (x: Section): RawSection => ({
	name: x['.name'] as string, type: x['.type'] as string, anonymous: x['.anonymous'] as boolean,
	options: Object.fromEntries(Object.entries(x).filter(([k]) => !k.startsWith('.'))) as RawSection['options'],
});
const asSection = (r: RawSection): Section => ({ '.anonymous': r.anonymous, '.type': r.type, '.name': r.name, ...r.options });

// the configs with changes staged on them, as rpcd shows them to the
// session, and as committed (sewr committed)
function staged(changes: UciChanges, base = committed): Preflight {
	const staged: PreflightConfigs = {}, was: PreflightConfigs = {};
	for (const [config, list] of Object.entries(base)) {
		const now = replay(list.map(asRaw), changes[config] ?? []);
		// a move (form.ts's replay leaves them out): the section to its new
		// place, as rpcd's uci order stages it
		for (const [op, name, index] of changes[config] ?? []) {
			const at = now.findIndex(x => x.name === name);
			if (op === 'order' && at >= 0) now.splice(Number(index), 0, ...now.splice(at, 1));
		}
		staged[config] = values(now.map(asSection));
		was[config] = values(list);
	}
	return { staged, committed: was, changes };
}
const ids = (changes: UciChanges, base = committed) => preflight(staged(changes, base)).map(f => f.id);
const found = (changes: UciChanges, base = committed) => preflight(staged(changes, base));
const only = (changes: UciChanges, base = committed) => {
	const all = found(changes, base);
	assert.equal(all.length, 1, JSON.stringify(all.map(f => f.id)));
	return all[0];
};
// a new interface section, named as LuCI adds one
const addInterface = (name: string, options: Record<string, string>): UciChange[] =>
	[['set', name, 'interface'], ...Object.entries(options).map(([o, v]): UciChange => ['set', name, o, v])];

test('preflight: what\'s wrong already isn\'t said, nor anything without changes', () => {
	assert.deepEqual(ids({}), []);
	// another network missing from zone wan: that one's said, not wan6
	assert.deepEqual(ids({ firewall: [['list-add', 'cfg04dc81', 'network', 'wan7']] }), ['zone-network:cfg04dc81:wan7']);
	// guest's open Wi-Fi renamed, a port forward to another port, a rule added: none of it new
	assert.deepEqual(ids({
		wireless: [['set', 'guest_radio0', 'ssid', 'Visitors']],
		firewall: [['set', 'cfg093b4c', 'dest_port', '8080'], ['add', 'cfg0a92bd', 'rule'], ['set', 'cfg0a92bd', 'src', 'lan']],
	}), []);
	// unrelated sections removed: what was wrong already stays unsaid
	assert.deepEqual(ids({ firewall: [['remove', 'cfg0792bd'], ['remove', 'cfg083b4c']], dhcp: [['remove', 'cfg05fe2c']] }), []);
	// zone wan's list saved as a whole (rpcd: a remove and list-adds): wan6 stays unsaid
	assert.deepEqual(ids({
		firewall: [['remove', 'cfg04dc81', 'network'], ...['wan', 'wan6', 'lan'].map((n): UciChange => ['list-add', 'cfg04dc81', 'network', n])],
	}), ['zone-twice:lan']);
	// options set again as they were
	assert.deepEqual(ids({ network: [['set', 'guest', 'ipaddr', '192.168.2.1']] }), []);
});

test('preflight: none without the committed configs (an older sewr, or not granted)', () => {
	const s = staged({ network: [['set', 'lan', 'ipaddr', '192.168.1.1/25']] });
	assert.deepEqual(preflight({ ...s, committed: {} }), []);
	assert.deepEqual(preflightNotes(s.changes, undefined, WEB_CLIENT), []);
	assert.deepEqual(preflightFindings(s.changes, undefined), []);
});

test('preflight: interfaces whose subnets overlap', () => {
	const f = only({ network: addInterface('lab', { proto: 'static', ipaddr: '192.168.2.128/25', device: 'eth4' }) });
	assert.deepEqual(f, {
		id: 'overlap:guest:lab', severity: 'problem', configs: ['network'],
		text: 'guest and lab have overlapping subnets (192.168.2.0/24 and 192.168.2.128/25): the router sends traffic for the shared addresses through only one of them.',
	});
	// with a netmask, a list of addresses
	assert.deepEqual(ids({ network: [['set', 'guest', 'ipaddr', '192.168.1.200'], ['set', 'guest', 'netmask', '255.255.255.128']] }).filter(i => i.startsWith('overlap')), ['overlap:guest:lan']);
	// off, or not brought up at boot (0 or 1, as the page writes them): it can share one
	for (const off of [{ auto: '0' }, { disabled: '1' }] as Record<string, string>[])
		assert.deepEqual(ids({ network: addInterface('lab', { proto: 'static', ipaddr: '192.168.2.128/25', device: 'eth4', ...off }) }), [], JSON.stringify(off));
	// a flag the page doesn't write (LuCI's, a hand edit's), an alias: not read here
	for (const other of [{ auto: 'off' }, { disabled: 'yes' }, { device: '@lan' }, { type: 'bridge' }] as Record<string, string>[])
		assert.deepEqual(ids({ network: addInterface('lab', { proto: 'static', ipaddr: '192.168.2.128/25', device: 'eth4', ...other }) }), [], JSON.stringify(other));
	// an IPv6 address among them (netifd takes none of the interface's), or a
	// prefix with a leading zero: not read here
	assert.deepEqual(ids({ network: [...addInterface('lab', { proto: 'static', device: 'eth4' }), ['list-add', 'lab', 'ipaddr', '192.168.2.128/25'], ['list-add', 'lab', 'ipaddr', 'fd00::1/64']] }), []);
	assert.deepEqual(ids({ network: addInterface('lab', { proto: 'static', ipaddr: '192.168.2.128/025', device: 'eth4' }) }), []);
	// another interface on the same device (more addresses on it): no split
	// either; nor without a device (Wi-Fi's: two can share one)
	assert.deepEqual(ids({ network: addInterface('lab', { proto: 'static', ipaddr: '192.168.2.128/25' }) }), []);
	assert.deepEqual(ids({ network: [...addInterface('wa', { proto: 'static', ipaddr: '172.16.1.1/24' }), ...addInterface('wb', { proto: 'static', ipaddr: '172.16.1.2/24' })] }), []);
	assert.deepEqual(ids({ network: addInterface('lan2', { proto: 'static', ipaddr: '192.168.1.2/24', device: 'br-lan' }) }), []);
	// an overlap there already stays unsaid, its addresses changed or not
	const both = { ...committed, network: [...committed.network, sec('interface', 'lab', { proto: 'static', ipaddr: ['192.168.2.129/25'] })] };
	assert.deepEqual(ids({ network: [['set', 'lab', 'metric', '5'], ['set', 'guest', 'mtu', '1400']] }, both), []);
	assert.deepEqual(ids({ network: [['set', 'lab', 'ipaddr', '192.168.2.130/25']] }, both), []);
});

test('preflight: a DHCP range outside its interface\'s subnet', () => {
	// lan made a /25: 100 + 150 addresses don't fit; guest's (defaults) still do
	const f = only({ network: [['set', 'lan', 'ipaddr', '192.168.1.1/25']] });
	assert.deepEqual(f, {
		id: 'dhcp-range:lan', severity: 'problem', configs: ['dhcp', 'network'],
		text: 'lan\'s DHCP range (from 100, 150 addresses) doesn\'t fit in its subnet, 192.168.1.0/25: it would end past 192.168.1.126, the subnet\'s last address.',
	});
	// dnsmasq's defaults where start and limit aren't set
	assert.equal(only({ network: [['set', 'guest', 'netmask', '255.255.255.192']] }).text,
		'guest\'s DHCP range (from 100, 150 addresses) doesn\'t fit in its subnet, 192.168.2.0/26: its hosts are 1 to 62, and 100 isn\'t one of them.');
	assert.deepEqual(ids({ dhcp: [['set', 'lan', 'start', '250']] }), ['dhcp-range:lan']);
	// a start given as an address: not read here
	assert.deepEqual(ids({ dhcp: [['set', 'lan', 'start', '192.168.7.10']] }), []);
	assert.deepEqual(ids({ dhcp: [['set', 'lan', 'start', '50'], ['set', 'lan', 'limit', '200']] }), []);
	// no server there (ignore, as the page writes it): no range
	assert.deepEqual(ids({ dhcp: [['set', 'guest', 'ignore', '1'], ['set', 'guest', 'start', '250']] }), []);
	// ignore, dhcpv4 or a netmask in forms the page doesn't write: not read here
	for (const [o, v] of [['ignore', 'yes'], ['ignore', 'YES'], ['dhcpv4', 'disabled'], ['netmask', '255.255.255.128']])
		assert.deepEqual(ids({ dhcp: [['set', 'guest', o, v], ['set', 'guest', 'start', '250']] }), [], `${o} ${v}`);
});

test('preflight: static leases sharing a MAC or an address, or in no served subnet', () => {
	const add = (name: string, options: Record<string, string>): UciChange[] =>
		[['add', name, 'host'], ...Object.entries(options).map(([o, v]): UciChange => ['set', name, o, v])];
	assert.deepEqual(only({ dhcp: add('cfg07fe2c', { name: 'tablet', mac: '00:00:5E:00:53:01', ip: '192.168.1.30' }) }), {
		id: 'lease-mac:cfg05fe2c:cfg07fe2c', severity: 'problem', configs: ['dhcp'],
		text: 'The static leases of laptop and tablet have the same MAC address, 00:00:5e:00:53:01.',
	});
	assert.deepEqual(only({ dhcp: add('cfg07fe2c', { mac: '00:00:5e:00:53:03', ip: '192.168.1.21' }) }), {
		id: 'lease-ip:cfg06fe2c:cfg07fe2c', severity: 'problem', configs: ['dhcp'],
		text: 'The static leases of printer and 00:00:5e:00:53:03 have the same address, 192.168.1.21.',
	});
	assert.deepEqual(only({ dhcp: add('cfg07fe2c', { name: 'tablet', mac: '00:00:5e:00:53:03', ip: '10.0.0.5' }) }), {
		id: 'lease-subnet:cfg07fe2c', severity: 'problem', configs: ['dhcp', 'network'],
		text: 'The static lease of tablet, 10.0.0.5, isn\'t in a subnet with a DHCP server (192.168.1.0/24, 192.168.2.0/24).',
	});
	// lan moved: both leases are left behind
	assert.deepEqual(ids({ network: [['set', 'lan', 'ipaddr', '192.168.5.1/24']] }).sort(), ['lease-subnet:cfg05fe2c', 'lease-subnet:cfg06fe2c']);
	// guest's server off: a lease there isn't served
	assert.deepEqual(ids({ dhcp: [...add('cfg07fe2c', { name: 'tv', ip: '192.168.2.50' }), ['set', 'guest', 'ignore', '1']] }), ['lease-subnet:cfg07fe2c']);
	// an interface no DHCP server is on, in a form not read here (another
	// package's, LuCI's): it serves nothing, the lease is still said
	const outside = add('cfg07fe2c', { name: 'tv', ip: '10.0.0.5' });
	const wg = addInterface('wg0', { proto: 'wireguard', private_key: 'x', listen_port: '51820' });
	assert.deepEqual(ids({ network: [...wg, ['list-add', 'wg0', 'addresses', '10.9.0.1/24']], dhcp: outside }), ['lease-subnet:cfg07fe2c']);
	assert.deepEqual(ids({ network: [['set', 'wan', 'clientid', '01aa']], dhcp: outside }), ['lease-subnet:cfg07fe2c'], 'wan: its server ignored');
	// ... one a server is on, or a server, not read here: not said
	assert.deepEqual(ids({ network: [['set', 'guest', 'clientid', '01aa']], dhcp: outside }), []);
	assert.deepEqual(ids({ dhcp: [...outside, ['set', 'wan', 'dynamicdhcp', 'no']] }), []);
	// (one the page writes: wan's still ignored, so the lease is said)
	assert.deepEqual(ids({ dhcp: [...outside, ['set', 'wan', 'dynamicdhcp', '0']] }), ['lease-subnet:cfg07fe2c']);
	// a server with a netmask of its own: its subnet isn't read
	assert.deepEqual(ids({ dhcp: [...outside, ['set', 'guest', 'netmask', '255.0.0.0']] }), []);
	// two addresses on lan: dnsmasq serves the first (netifd keeps them in
	// the config's order, as tried in the dev container)
	const lan = (...list: string[]): UciChange[] => [['remove', 'lan', 'ipaddr'], ...list.map((a): UciChange => ['list-add', 'lan', 'ipaddr', a])];
	assert.deepEqual(ids({ network: lan('192.168.1.1/24', '10.0.0.1/16'), dhcp: outside }), ['lease-subnet:cfg07fe2c']);
	assert.deepEqual(ids({ network: lan('10.0.0.1/16', '192.168.1.1/24'), dhcp: outside }).sort(), ['lease-subnet:cfg05fe2c', 'lease-subnet:cfg06fe2c']);
	// 'ignore' isn't an address
	assert.deepEqual(ids({ dhcp: add('cfg07fe2c', { name: 'tv', mac: '00:00:5e:00:53:04', ip: 'ignore' }) }), []);
	// a lease that's off (enable as get_bool reads it): dnsmasq leaves it out
	for (const off of ['0', 'no', 'off', 'false', 'disabled'])
		assert.deepEqual(ids({ dhcp: add('cfg07fe2c', { name: 'old', mac: '00:00:5E:00:53:01', ip: '10.0.0.5', enable: off }) }), [], off);
	// one MAC with a lease in each of two subnets: dnsmasq gives the one of the subnet asked from
	assert.deepEqual(ids({ dhcp: add('cfg07fe2c', { name: 'laptop-guest', mac: '00:00:5e:00:53:01', ip: '192.168.2.20' }) }), []);
	// ... one of them without an address: which dnsmasq gives isn't read here
	assert.deepEqual(ids({ dhcp: add('cfg07fe2c', { name: 'tablet', mac: '00:00:5e:00:53:01' }) }), []);
	// a name that isn't plain text: the rest of the text still shows
	const t = only({ dhcp: add('cfg07fe2c', { name: 'tv\u001b[2J', mac: '00:00:5e:00:53:01', ip: '192.168.1.40' }) }).text;
	assert.ok(shownLine(t), t);
	assert.match(t, /^The static leases of laptop and \(not plain text\) have the same MAC address/);
});

test('preflight: port forwards that take the same port', () => {
	const add = (options: Record<string, string>): UciChanges => ({
		firewall: [['add', 'cfg0a3b4c', 'redirect'], ...Object.entries({ src: 'wan', dest: 'lan', target: 'DNAT', ...options }).map(([o, v]): UciChange => ['set', 'cfg0a3b4c', o, v])],
	});
	assert.deepEqual(only(add({ name: 'Proxy', proto: 'tcp', src_dport: '8000-8100', dest_ip: '192.168.1.22' })), {
		id: 'forward-port:cfg093b4c:cfg0a3b4c', severity: 'problem', configs: ['firewall'],
		text: 'Port forward “Web” and port forward “Proxy” both take TCP port 8080 from zone “wan”: only “Web” gets them.',
	});
	// Game is TCP and UDP (unset)
	assert.equal(only(add({ proto: 'udp', src_dport: '27000-27020' })).text,
		'Port forward “Game” and port forward “unnamed” both take UDP port 27015 from zone “wan”: only “Game” gets them.');
	assert.match(only(add({ proto: 'tcp udp', src_dport: '27015' })).text, /both take TCP and UDP port 27015 from zone “wan”/);
	// another protocol, zone or port; off; an IPv6 internal address (IPv4 the others)
	for (const options of [{ proto: 'udp', src_dport: '8080' }, { src: 'guest', src_dport: '8080' }, { src_dport: '8081' }, { src_dport: '8080', enabled: '0' },
		{ src_dport: '8080', dest_ip: 'fd00::22' }] as Record<string, string>[])
		assert.deepEqual(ids(add(options)), [], JSON.stringify(options));
	// forms the page doesn't write, or writes but no check reads whole (a !
	// before the port, a rate limit, times...): not compared
	for (const options of [{ src_dport: '!8080' }, { src_dport: '8080', limit: '10/second' }, { src_dport: '8080', weekdays: 'Mon' }, { src_dport: '8080', family: 'ipv4' },
		{ src_dport: '8080:8081' }, { src_dport: '8080', proto: 'tcpudp' }, { src_dport: '8080', target: 'dnat' }, { src_dport: '8080', src_ip: '198.51.100.7' }] as Record<string, string>[])
		assert.deepEqual(ids(add(options)), [], JSON.stringify(options));
	// no external port (fw4 then takes the internal one, or all): not compared
	assert.deepEqual(ids({ firewall: [['remove', 'cfg093b4c', 'src_dport'], ...add({ proto: 'tcp', dest_ip: '192.168.1.22', dest_port: '443' }).firewall] }), []);
	assert.deepEqual(ids({ firewall: [['remove', 'cfg093b4c', 'src_dport'], ['remove', 'cfg083b4c', 'src_dport']] }), []);
	// from a zone that isn't there: only that is said
	assert.deepEqual(ids(add({ src: 'dmz', src_dport: '8080' })), ['zone-missing:cfg0a3b4c:src']);
	// no dest zone with an address: fw4 finds its zone by the running
	// addresses; compared when every zone is read here, not otherwise
	const nodest = (more: UciChange[] = []): UciChanges => ({ firewall: [...more, ['add', 'cfg0a3b4c', 'redirect'],
		...Object.entries({ src: 'wan', target: 'DNAT', src_dport: '8080', dest_ip: '192.168.1.40' }).map(([o, v]): UciChange => ['set', 'cfg0a3b4c', o, v])] });
	assert.deepEqual(ids(nodest()), ['forward-port:cfg093b4c:cfg0a3b4c']);
	assert.deepEqual(ids(nodest([['set', 'cfg02dc81', 'family', 'ipv6']])), []);
});

test('preflight: ids that don\'t move with the sections, but for who wins a port', () => {
	const base = {
		...committed,
		dhcp: [...committed.dhcp, sec('host', 'cfg07fe2c', { name: 'tablet', mac: '00:00:5e:00:53:01', ip: '192.168.1.30' })],
		firewall: [...committed.firewall, sec('redirect', 'cfg0a3b4c', { name: 'Proxy', src: 'wan', proto: 'tcp', src_dport: '8000-8100', target: 'DNAT' })],
	};
	// what's wrong there already: tablet's MAC is laptop's, Proxy takes Web's 8080
	assert.deepEqual(ids({}, base), []);
	// leases moved: the same pair
	assert.deepEqual(ids({ dhcp: [['order', 'cfg07fe2c', '0']] }, base), []);
	// another section moved: Web still wins
	assert.deepEqual(ids({ firewall: [['order', 'cfg0792bd', '0']] }, base), []);
	// Proxy moved before Web: it wins now, which is new
	assert.deepEqual(only({ firewall: [['order', 'cfg0a3b4c', '0']] }, base), {
		id: 'forward-port:cfg0a3b4c:cfg093b4c', severity: 'problem', configs: ['firewall'],
		text: 'Port forward “Proxy” and port forward “Web” both take TCP port 8080 from zone “wan”: only “Proxy” gets them.',
	});
});

test('preflight: zones and networks that aren\'t there, a network in two zones', () => {
	// zone guest removed: its forwarding names it still; network guest is in no zone (not checked)
	assert.deepEqual(found({ firewall: [['remove', 'cfg03dc81']] }), [{
		id: 'zone-missing:cfg06ad58:src', severity: 'problem', configs: ['firewall'],
		text: 'The forwarding from zone “guest” to zone “wan” names zone “guest”, which doesn\'t exist: the firewall skips it.',
	}]);
	// renamed: the rule and forward from wan name the old name
	assert.deepEqual(ids({ firewall: [['set', 'cfg04dc81', 'name', 'internet']] }).sort(),
		['zone-missing:cfg05ad58:dest', 'zone-missing:cfg06ad58:dest', 'zone-missing:cfg0792bd:src', 'zone-missing:cfg083b4c:src', 'zone-missing:cfg093b4c:src']);
	assert.match(found({ firewall: [['set', 'cfg0792bd', 'src', 'dmz']] })[0].text, /^Rule “Allow-Ping” names zone “dmz”, which doesn't exist/);
	assert.match(found({ firewall: [['set', 'cfg083b4c', 'dest', 'dmz']] })[0].text, /^Port forward “Game” names zone “dmz”/);
	// off: skipped anyway; any zone (*) and the router (empty) are no zones
	for (const off of ['0', 'off', 'false', 'no', 'maybe'])
		assert.deepEqual(ids({ firewall: [['set', 'cfg0792bd', 'src', 'dmz'], ['set', 'cfg0792bd', 'enabled', off]] }), [], off);
	assert.deepEqual(ids({ firewall: [['set', 'cfg0792bd', 'src', '*'], ['remove', 'cfg083b4c', 'dest']] }), []);
	// interface guest removed: zone guest names it (wan6, missing already, stays unsaid)
	assert.deepEqual(found({ network: [['remove', 'guest']] }).filter(f => f.id.startsWith('zone')), [{
		id: 'zone-network:cfg03dc81:guest', severity: 'warning', configs: ['firewall', 'network'],
		text: 'Zone “guest” names the network guest, which doesn\'t exist.',
	}]);
	// a zone in a form the page doesn't write (enabled, a family: LuCI's)
	// counts as there, and nothing that depends on it is said
	assert.deepEqual(ids({ firewall: [['set', 'cfg03dc81', 'enabled', '0']] }), []);
	assert.deepEqual(ids({ firewall: [['set', 'cfg03dc81', 'family', 'ipx']] }), []);
	assert.deepEqual(ids({ firewall: [['set', 'cfg03dc81', 'family', 'ipv4'], ['list-add', 'cfg03dc81', 'network', 'lan']] }), []);
	// as the Firewall page says it: a warning
	assert.deepEqual(found({ firewall: [['list-add', 'cfg02dc81', 'network', 'guest']] }), [{
		id: 'zone-twice:guest', severity: 'warning', configs: ['firewall'],
		text: 'The network guest is in zone “lan” and zone “guest”: traffic from it may be treated as zone “lan”\'s.',
	}]);
});

test('preflight: a VLAN ID twice on a device, a port in two bridges', () => {
	const bridgeVlan = (device: string, vlan: string): UciChange[] => [['add', 'cfg070f15', 'bridge-vlan'], ['set', 'cfg070f15', 'device', device], ['set', 'cfg070f15', 'vlan', vlan]];
	assert.deepEqual(only({ network: bridgeVlan('br-lan', '1') }), {
		id: 'vlan-twice:br-lan:1', severity: 'problem', configs: ['network'],
		text: 'br-lan has bridge VLAN 1 twice.',
	});
	const vlanDevice = (type: string, ifname = 'eth3', vid = '10'): UciChange[] =>
		[['add', 'cfg080f15', 'device'], ['set', 'cfg080f15', 'type', type], ['set', 'cfg080f15', 'ifname', ifname], ['set', 'cfg080f15', 'vid', vid]];
	assert.deepEqual(only({ network: vlanDevice('8021q') }), {
		id: 'vlan-twice:8021q:eth3:10', severity: 'problem', configs: ['network'],
		text: 'eth3 has two 802.1Q VLAN devices with ID 10.',
	});
	assert.deepEqual(ids({ network: vlanDevice('8021ad') }), [], 'another tag protocol');
	// a bridge VLAN and a VLAN device on the bridge with the same ID: apart
	assert.deepEqual(ids({ network: [...bridgeVlan('br-lan', '10'), ...vlanDevice('8021q', 'br-lan', '10')] }), []);
	assert.deepEqual(ids({ network: [['set', 'cfg060f15', 'vlan', '2']] }), []);
	assert.deepEqual(only({ network: [['list-add', 'cfg040f15', 'ports', 'eth1']] }), {
		id: 'port-twice:eth1', severity: 'problem', configs: ['network'],
		text: 'eth1 is a port of more than one bridge (br-lan, br-guest): it can be in only one.',
	});
	// a bridge no interface that comes up uses: netifd doesn't set it up
	assert.deepEqual(ids({ network: [['add', 'cfg090f15', 'device'], ['set', 'cfg090f15', 'name', 'br-test'], ['set', 'cfg090f15', 'type', 'bridge'], ['list-add', 'cfg090f15', 'ports', 'eth1']] }), []);
	assert.deepEqual(ids({ network: [['list-add', 'cfg040f15', 'ports', 'eth1'], ['set', 'guest', 'auto', '0']] }), []);
});

test('preflight: static routes and IP rules netifd leaves out, and a rule looking up a table nothing fills', () => {
	const add = (type: string, name: string, o: Record<string, string>): UciChange[] => [['add', name, type], ...Object.entries(o).map(([k, v]): UciChange => ['set', name, k, v])];
	// a route on an interface that isn't there; on wan, fine; off, not said
	assert.deepEqual(only({ network: add('route', 'cfg0a1111', { interface: 'vpn', target: '10.8.0.0/24' }) }), {
		id: 'route-interface:cfg0a1111', severity: 'warning', configs: ['network'],
		text: 'The static route to 10.8.0.0/24 is on interface vpn, which the network settings don\'t have: netifd leaves the route out unless a protocol creates the interface at runtime.',
	});
	// an interface a protocol makes at runtime (wan_6, wwan_4): not said where the base is there
	assert.deepEqual(ids({ network: add('route6', 'cfg0a1111', { interface: 'wan_6', target: '::/0' }) }), []);
	assert.deepEqual(ids({ network: [...add('rule', 'cfg0b1111', { in: 'wan_4', out: 'wan_6', lookup: 'main' })] }), []);
	assert.deepEqual(ids({ network: add('route', 'cfg0a1111', { interface: 'vpn_6', target: '10.8.0.0/24' }) }), ['route-interface:cfg0a1111']);
	assert.deepEqual(ids({ network: add('route', 'cfg0a1111', { interface: 'wan_5', target: '10.8.0.0/24' }) }), ['route-interface:cfg0a1111']);
	assert.deepEqual(ids({ network: add('route6', 'cfg0a1111', { interface: 'wan', target: '::/0' }) }), []);
	assert.deepEqual(ids({ network: add('route', 'cfg0a1111', { interface: 'vpn', target: '10.8.0.0/24', disabled: '1' }) }), []);
	// an option the page doesn't write: not read here
	assert.deepEqual(ids({ network: add('route', 'cfg0a1111', { interface: 'vpn', target: '10.8.0.0/24', valid: '60' }) }), []);
	// a rule's interfaces; its table: a static route fills it, an interface's
	// ip4table, a VRF device's; another family's doesn't
	assert.deepEqual(only({ network: add('rule', 'cfg0b1111', { in: 'lan', out: 'vpn', lookup: 'main' }) }).text,
		'An IP rule without a priority (cfg0b1111) names interface vpn, which the network settings don\'t have: netifd doesn\'t add the rule unless a protocol creates the interface at runtime.');
	const rule = add('rule', 'cfg0b1111', { priority: '100', src: '192.168.2.0/24', lookup: '100' });
	assert.deepEqual(only({ network: rule }), {
		id: 'rule-table:cfg0b1111', severity: 'warning', configs: ['network'],
		text: 'The IP rule with priority 100 looks up table 100, which no static route, interface or device of the network settings puts routes in: unless something else does, what it matches finds no route there and goes on to the next rule.',
	});
	assert.deepEqual(ids({ network: [...rule, ...add('route', 'cfg0a1111', { interface: 'wan', target: '0.0.0.0/0', table: '0x64' })] }), []);
	assert.deepEqual(ids({ network: [...rule, ['set', 'wan', 'ip4table', '100']] }), []);
	assert.deepEqual(ids({ network: [...rule, ['set', 'wan', 'ip6table', '100']] }), ['rule-table:cfg0b1111']);
	assert.deepEqual(ids({ network: [...rule, ...add('device', 'cfg0c1111', { name: 'vrf0', type: 'vrf', table: '100' })] }), []);
	// a route there, but off: still nothing in it
	assert.deepEqual(ids({ network: [...rule, ...add('route', 'cfg0a1111', { interface: 'wan', target: '0.0.0.0/0', table: '100', disabled: '1' })] }), ['rule-table:cfg0b1111']);
	// a table by name while one's used by number: maybe the same (rt_tables isn't read)
	assert.deepEqual(ids({ network: [...add('rule', 'cfg0b1111', { lookup: 'vpn' }), ['set', 'wan', 'ip4table', '100']] }), []);
	// the kernel's own tables, a rule that drops, a route this page doesn't read: nothing said
	for (const o of [{ lookup: 'main' }, { lookup: '254' }, { lookup: 'local' }, { lookup: '100', action: 'blackhole' }] as Record<string, string>[])
		assert.deepEqual(ids({ network: add('rule', 'cfg0b1111', o) }), [], JSON.stringify(o));
	assert.deepEqual(ids({ network: [...rule, ...add('route', 'cfg0a1111', { interface: 'wan', target: '0.0.0.0/0', valid: '60' })] }), []);
});

test('preflight: a Wi-Fi network that had a key loses it', () => {
	assert.deepEqual(only({ wireless: [['set', 'default_radio0', 'encryption', 'none'], ['remove', 'default_radio0', 'key']] }), {
		id: 'wifi-open:default_radio0', severity: 'warning', configs: ['wireless'],
		text: 'The Wi-Fi network Home has no password now: anyone in range can join it.',
	});
	// encryption removed (open), or OWE (no password either); renamed too
	assert.deepEqual(ids({ wireless: [['remove', 'default_radio0', 'encryption']] }), ['wifi-open:default_radio0']);
	assert.deepEqual(ids({ wireless: [['set', 'default_radio0', 'encryption', 'owe'], ['set', 'default_radio0', 'ssid', 'Open']] }), ['wifi-open:default_radio0']);
	// open before: none to OWE, or set again
	assert.deepEqual(ids({ wireless: [['set', 'guest_radio0', 'encryption', 'owe']] }), []);
	assert.deepEqual(ids({ wireless: [['set', 'guest_radio0', 'encryption', 'none']] }), []);
	// another key; a new open network (a guest network is open on purpose); off; a client
	assert.deepEqual(ids({ wireless: [['set', 'default_radio0', 'key', 'another passphrase'], ['set', 'default_radio0', 'encryption', 'psk2']] }), []);
	assert.deepEqual(ids({ wireless: [['add', 'cfg043579', 'wifi-iface'], ['set', 'cfg043579', 'ssid', 'Cafe'], ['set', 'cfg043579', 'encryption', 'none']] }), []);
	for (const off of ['1', 'true'])
		assert.deepEqual(ids({ wireless: [['set', 'default_radio0', 'encryption', 'none'], ['set', 'default_radio0', 'disabled', off]] }), [], off);
	assert.deepEqual(ids({ wireless: [['set', 'default_radio0', 'encryption', 'none'], ['set', 'default_radio0', 'disabled', 'yes']] }), [], 'not a form the page writes');
	assert.deepEqual(ids({ wireless: [['set', 'default_radio0', 'encryption', 'none'], ['set', 'default_radio0', 'mode', 'sta']] }), []);
	// a radio with what 25.12's wifi-scripts write for some boards: read here
	for (const [o, v] of [['num_global_macaddr', '2'], ['radio', '0'], ['macaddr', '00:00:5e:00:53:10']])
		assert.deepEqual(ids({ wireless: [['set', 'default_radio0', 'encryption', 'none'], ['set', 'radio0', o, v]] }), ['wifi-open:default_radio0'], o);
	// ... and one it doesn't, or a flag in another form: not
	for (const [o, v] of [['no_such_option', '1'], ['disabled', 'yes']])
		assert.deepEqual(ids({ wireless: [['set', 'default_radio0', 'encryption', 'none'], ['set', 'radio0', o, v]] }), [], o);
	// its radio off: the network isn't up
	assert.deepEqual(ids({ wireless: [['set', 'default_radio0', 'encryption', 'none'], ['set', 'radio0', 'disabled', '1']] }), []);
	// an SSID that isn't plain text: the rest of the text still shows
	const t = only({ wireless: [['set', 'default_radio0', 'encryption', 'none'], ['set', 'default_radio0', 'ssid', 'Home‮']] }).text;
	assert.equal(t, 'The Wi-Fi network (not plain text) has no password now: anyone in range can join it.');
});

test('preflight: a config that couldn\'t be read is left out', () => {
	const s = staged({ network: [['set', 'lan', 'ipaddr', '192.168.1.1/25']], wireless: [['set', 'default_radio0', 'encryption', 'none']] });
	delete s.staged.dhcp;
	delete s.committed.wireless;
	assert.deepEqual(preflight(s), []);
	// without network: no zone's network is said missing
	const fw = staged({ firewall: [['remove', 'cfg03dc81'], ['list-add', 'cfg04dc81', 'network', 'dmz']] });
	delete fw.staged.network;
	assert.deepEqual(preflight(fw).map(f => f.id), ['zone-missing:cfg06ad58:src']);
});

test('preflight: the notes in the bar, with apply-notes, and the full list', () => {
	const changes: UciChanges = {
		network: [['set', 'lan', 'ipaddr', '192.168.5.1/24']],
		wireless: [['set', 'default_radio0', 'encryption', 'none']],
		firewall: [['set', 'cfg0792bd', 'src', 'dmz'], ['list-add', 'cfg02dc81', 'network', 'guest']],
	};
	const s = staged(changes);
	const all = preflightFindings(changes, s);
	assert.equal(all.length, 5);
	assert.deepEqual(all.map(f => f.severity), ['problem', 'problem', 'problem', 'warning', 'warning'], 'problems first');
	const notes = preflightNotes(changes, s, WEB_CLIENT);
	// three, then what more there is and where it's listed; a problem as a warning, a warning not
	assert.deepEqual(notes.map(n => [n.id, n.text.slice(0, 40), n.warn]), [
		['lease-subnet:cfg05fe2c', 'The static lease of laptop, 192.168.1.20', true],
		['lease-subnet:cfg06fe2c', 'The static lease of printer, 192.168.1.2', true],
		['zone-missing:cfg0792bd:src', 'Rule “Allow-Ping” names zone “dmz”, whic', true],
		['preflight:more', 'Review lists 2 more warnings.', false],
	]);
	assert.equal(preflightNotes(changes, s, TERMINAL_CLIENT)[3].text, 'L lists 2 more warnings.');
	assert.equal(findingsSummary(all.slice(1), TERMINAL_CLIENT).text, 'L lists 2 more problems and 2 more warnings.');
	// a warning shown is no warning in the bar
	const one = staged({ firewall: [['list-add', 'cfg02dc81', 'network', 'guest']] });
	assert.deepEqual(preflightNotes(one.changes, one, WEB_CLIENT).map(n => n.warn), [false]);
	// read with other changes than these (loading again): nothing yet
	assert.deepEqual(preflightNotes({ ...changes, firewall: [] }, s, WEB_CLIENT), []);
	assert.deepEqual(preflightFindings({ ...changes, firewall: [] }, s), []);
	// other configs' changes don't matter
	assert.equal(preflightNotes({ ...changes, system: [['set', 'cfg01e48a', 'hostname', 'x']] }, s, WEB_CLIENT).length, 4);
	// after apply-notes' own, from the site
	const page = { protocol: 'http:', host: '192.168.1.1', pathname: '/ui/' };
	const bar = applyNotes(changes, 90, { host: '192.168.1.1', preflight: s }, page, WEB_CLIENT);
	assert.deepEqual(bar.slice(-4), notes);
	assert.equal(bar.length, 4 + applyNotes(changes, 90, { host: '192.168.1.1' }, page, WEB_CLIENT).length);
});

test('apply notes: removing the DHCP server of the interface the page reaches the router through', () => {
	const changes: UciChanges = { dhcp: [['remove', 'lan']] };
	const s = staged(changes);
	const page = { protocol: 'http:', host: '192.168.1.1', pathname: '/ui/' };
	const dhcp = (site: Parameters<typeof applyNotes>[2], c = changes) => applyNotes(c, 90, site, page, WEB_CLIENT).filter(n => !n.id && /DHCP server of/.test(n.text));
	const [via] = dhcp({ host: '192.168.1.1', via: 'lan', preflight: s });
	assert.equal(via.warn, true);
	assert.match(via.text, /remove the DHCP server of lan, the interface this page reaches the router through\. Devices on it, this one too, lose IPv4 as their leases run out\./);
	// (the committed lan has no ra or dhcpv6: odhcpd serves no IPv6 there)
	// through another interface: nothing said
	assert.deepEqual(dhcp({ host: '192.168.2.1', via: 'guest', preflight: s }), []);
	assert.equal(dhcp({ host: '192.168.2.1', via: 'guest', preflight: staged({ dhcp: [['remove', 'guest']] }) }, { dhcp: [['remove', 'guest']] }).length, 1);
	// which interface can't be told: lan's said, as the likely one
	assert.match(dhcp({ host: 'router.lan', preflight: s })[0].text, /If this page reaches the router through it/);
	// a static lease removed, or an option: not a server
	const other: UciChanges = { dhcp: [['remove', 'cfg05fe2c'], ['remove', 'lan', 'limit']] };
	assert.deepEqual(dhcp({ host: '192.168.1.1', via: 'lan', preflight: staged(other) }, other), []);
});

test('preflight: the key the clients load the site again on', () => {
	assert.equal(preflightKey({}), undefined);
	assert.equal(preflightKey({ system: [['set', 'cfg01e48a', 'hostname', 'x']], network: [] }), undefined);
	const k = preflightKey({ dhcp: [['set', 'lan', 'start', '10']] });
	assert.ok(k);
	assert.notEqual(preflightKey({ dhcp: [['set', 'lan', 'start', '11']] }), k);
	assert.equal(preflightKey({ dhcp: [['set', 'lan', 'start', '10']], system: [['set', 'cfg01e48a', 'hostname', 'x']] }), k);
});

test('preflight: the site, the staged and the committed configs, in one request', async () => {
	const { wireless: _, ...wired } = committed;
	const r = uciRouter(Date.now, wired);
	const uci = new Uci(r.ubus);
	await uci.set('network', 'lan', { ipaddr: '192.168.1.1/25' });
	const site = await loadNetworkSite(r.ubus, '192.168.1.1');
	assert.deepEqual(r.requests.at(-1), ['network.interface.dump', 'uci.changes', 'sewr.committed', 'uci.get', 'uci.get', 'uci.get', 'uci.get']);
	const s = site.preflight!;
	assert.deepEqual(s.changes, { network: [['set', 'lan', 'ipaddr', '192.168.1.1/25']] });
	assert.equal(s.staged.network!.lan.ipaddr, '192.168.1.1/25');
	assert.deepEqual(s.committed.network!.lan.ipaddr, ['192.168.1.1/24']);
	assert.equal(s.staged.wireless, undefined, 'no such config');
	assert.equal(site.staged, s.staged.network, 'the site\'s network config is the same read');
	assert.deepEqual(preflight(s).map(f => f.id), ['dhcp-range:lan']);
	// a config sewr committed couldn't read: no checks at all, rather than some on half the configs
	r.override = c => (c.object === 'sewr' && c.method === 'committed'
		? { result: [0, { configs: { network: {}, dhcp: { error: 'unparsable', detail: 'Parse error' } } }] } : undefined);
	assert.equal((await loadNetworkSite(r.ubus, '192.168.1.1')).preflight, undefined);
	// sewr committed refused (an older sewr, or not granted): no checks, the rest as before
	r.override = c => (c.object === 'sewr' && c.method === 'committed' ? denied : undefined);
	const older = await loadNetworkSite(r.ubus, '192.168.1.1');
	assert.equal(older.preflight, undefined);
	assert.equal(older.staged!.lan.ipaddr, '192.168.1.1/25');
});

test('preflight: the firewall cases checked against fw4 (fixtures/fw4-cases.ts)', () => {
	for (const c of FW4_CASES) {
		const pairs = preflight(fw4Preflight(c.firewall)).filter(f => f.id.startsWith('forward-port:')).map(f => f.id.split(':').slice(1));
		assert.deepEqual(pairs, c.conflicts, c.name);
	}
});

test('preflight: firewall configs the Firewall page writes (fixtures/fw4-page-cases.ts)', async () => {
	for (const c of await pageCases()) {
		const pairs = preflight(fw4Preflight(c.firewall)).filter(f => f.id.startsWith('forward-port:')).map(f => f.id.split(':').slice(1));
		assert.deepEqual(pairs, c.conflicts, c.name);
	}
});

test('preflight: DHCP sections and leases in forms sewr doesn\'t write give nothing', () => {
	const add = (name: string, options: Record<string, string>): UciChange[] =>
		[['add', name, 'host'], ...Object.entries(options).map(([o, v]): UciChange => ['set', name, o, v])];
	// leases bound to a dnsmasq instance: one bound to none is every instance's,
	// so a MAC twice for one instance; two instances' aren't compared
	assert.deepEqual(ids({ dhcp: [...add('cfg07fe2c', { name: 'a2', mac: '00:00:5e:00:53:01', ip: '192.168.1.50', instance: 'cfg01411c' })] }), ['lease-mac:cfg05fe2c:cfg07fe2c']);
	assert.deepEqual(ids({ dhcp: [['set', 'cfg05fe2c', 'instance', 'cfg01411c'], ...add('cfg07fe2c', { name: 'a2', mac: '00:00:5e:00:53:01', ip: '192.168.1.50', instance: 'second' })] }), ['instance-missing:cfg07fe2c']);
	// leases for different match tags are each their own requests; one with none is every one's
	assert.deepEqual(ids({ dhcp: [['list-add', 'cfg05fe2c', 'match_tag', 'lan'], ...add('cfg07fe2c', { name: 'a2', mac: '00:00:5e:00:53:01', ip: '192.168.1.50' }), ['list-add', 'cfg07fe2c', 'match_tag', 'guest']] }), []);
	assert.deepEqual(ids({ dhcp: [['list-add', 'cfg05fe2c', 'match_tag', 'lan'], ...add('cfg07fe2c', { name: 'a2', mac: '00:00:5e:00:53:01', ip: '192.168.1.50' })] }), ['lease-mac:cfg05fe2c:cfg07fe2c']);
	// a host with a MAC alone dnsmasq drops: no duplicate of it
	assert.deepEqual(ids({ dhcp: add('cfg07fe2c', { mac: '00:00:5e:00:53:01' }) }), []);
	// a server LuCI set to static leases only: its range may end where it
	// does, but a start past the end leaves no range, not even for them
	assert.deepEqual(ids({ dhcp: [['set', 'lan', 'dynamicdhcp', '0'], ['set', 'lan', 'limit', '200']] }), []);
	assert.deepEqual(ids({ dhcp: [['set', 'lan', 'dynamicdhcp', '0'], ['set', 'lan', 'start', '300']] }), ['dhcp-range:lan']);
	assert.deepEqual(ids({ dhcp: [['set', 'lan', 'netmask', '255.255.255.128']] }), []);
	// a start given as an address (the page takes one; not read here)
	assert.deepEqual(ids({ dhcp: [['set', 'lan', 'start', '10.0.0.200']] }), []);
});

test('preflight: dnsmasq instances that can\'t both start, interfaces served by two or none, odhcpd as the main DHCPv4 server', () => {
	// a second instance on guest: the first listens everywhere (and both add the loopback)
	const second: UciChange[] = [['set', 'guests', 'dnsmasq'], ['list-add', 'guests', 'interface', 'guest']];
	assert.deepEqual(ids({ dhcp: second }), ['dnsmasq-clash:cfg01411c:guests', 'dhcp-twice:guest']);
	const f = found({ dhcp: second })[0];
	assert.equal(f.severity, 'problem');
	assert.equal(f.text, 'Both the unnamed dnsmasq instance (cfg01411c) and the dnsmasq instance guests listen on guest: dnsmasq doesn\'t start the second, nor its DNS and DHCP.');
	// the first given lan: the loopback still both's
	const lanFirst: UciChange[] = [['list-add', 'cfg01411c', 'interface', 'lan']];
	assert.deepEqual(found({ dhcp: [...second, ...lanFirst] }).map(x => x.text), ['Both the unnamed dnsmasq instance (cfg01411c) and the dnsmasq instance guests listen on loopback: dnsmasq doesn\'t start the second, nor its DNS and DHCP.']);
	// the second without the loopback: fine, each serves its own
	const apart: UciChange[] = [...second, ...lanFirst, ['list-add', 'guests', 'notinterface', 'loopback']];
	assert.deepEqual(ids({ dhcp: apart }), []);
	// one binding every address beside another
	assert.deepEqual(ids({ dhcp: [...apart, ['set', 'guests', 'nonwildcard', '0']] }), ['dnsmasq-wildcard:guests']);
	// guest's DHCP by the first only: no one listens there; by both
	assert.deepEqual(ids({ dhcp: [...apart, ['set', 'guest', 'instance', 'cfg01411c']] }), ['dhcp-unserved:guest']);
	// (two listening on lan can't both start either)
	const both: UciChange[] = [...apart, ['list-add', 'guests', 'interface', 'lan']];
	assert.deepEqual(ids({ dhcp: both }), ['dnsmasq-clash:cfg01411c:guests', 'dhcp-twice:lan']);
	assert.equal(found({ dhcp: both })[1].text, 'More than one dnsmasq instance serves DHCP on lan (cfg01411c and guests): set the server\'s instance.');
	assert.deepEqual(ids({ dhcp: [...both, ['set', 'lan', 'instance', 'cfg01411c']] }), ['dnsmasq-clash:cfg01411c:guests']);
	// a single instance not listening where a server is
	assert.deepEqual(ids({ dhcp: lanFirst }), ['dhcp-unserved:guest']);
	// an instance there isn't
	assert.deepEqual(ids({ dhcp: [['set', 'lan', 'instance', 'gone']] }), ['dhcp-unserved:lan', 'instance-missing:lan']);
	// a switched-off instance (LuCI's), or one in forms the page doesn't write: not read
	assert.deepEqual(ids({ dhcp: [...second, ['set', 'guests', 'disabled', '1']] }), []);
	assert.deepEqual(ids({ dhcp: [...second, ['set', 'guests', 'unknown_option', '1']] }), []);
	// a DNS port of its own: no clash on DNS (DHCP's port is shared), only DHCP served twice
	assert.deepEqual(ids({ dhcp: [...second, ['set', 'guests', 'port', '5353']] }), ['dhcp-twice:guest']);
	assert.deepEqual(ids({ dhcp: [...apart, ['set', 'guests', 'nonwildcard', '0'], ['set', 'guests', 'port', '0']] }), ['dnsmasq-wildcard:guests']);
	assert.deepEqual(ids({ dhcp: [...apart, ['set', 'guests', 'nonwildcard', '0'], ['set', 'guests', 'port', '0'], ['set', 'guest', 'instance', 'guests'], ['set', 'lan', 'instance', 'cfg01411c']] }), ['dnsmasq-wildcard:guests']);
	// odhcpd as the main DHCPv4 server: guest has no DHCPv4 service on
	const withOdhcpd = { ...committed, dhcp: [...committed.dhcp, sec('odhcpd', 'odhcpd', { maindhcp: '0', loglevel: '4' })] };
	const main = only({ dhcp: [['set', 'odhcpd', 'maindhcp', '1'], ['set', 'lan', 'dhcpv4', 'server']] }, withOdhcpd);
	assert.deepEqual([main.id, main.text], ['odhcpd-dhcpv4-off:guest', 'odhcpd is the main DHCPv4 server, and guest\'s DHCPv4 service isn\'t on: devices on it get no IPv4 address.']);
});

test('preflight: custom rules fw4 leaves out (a chain it doesn\'t have) or puts in twice (a file in /etc/nftables.d)', () => {
	const add = (name: string, o: Record<string, string>): UciChange[] => [['set', name, 'include'], ...Object.entries(o).map(([k, v]): UciChange => ['set', name, k, v])];
	// in a zone's chain, in a base chain, at the end of raw_prerouting: fine
	assert.deepEqual(ids({ firewall: [
		...add('inc1', { type: 'nftables', path: '/etc/sewr/nftables/a.nft', position: 'chain-pre', chain: 'input_guest' }),
		...add('inc2', { type: 'nftables', path: '/etc/sewr/nftables/b.nft', position: 'chain-append', chain: 'raw_prerouting' }),
		...add('inc3', { type: 'nftables', path: '/etc/sewr/nftables/c.nft' }),
	] }), []);
	// a zone that isn't there, raw_prerouting's start, no chain, a file fw4 includes anyway
	const f = found({ firewall: [
		...add('inc1', { type: 'nftables', path: '/etc/sewr/nftables/a.nft', position: 'chain-prepend', chain: 'input_iot' }),
		...add('inc2', { type: 'nftables', path: '/etc/sewr/nftables/b.nft', position: 'chain-prepend', chain: 'raw_prerouting' }),
		...add('inc3', { type: 'nftables', path: '/etc/sewr/nftables/c.nft', position: 'chain-append' }),
		...add('inc4', { type: 'nftables', path: '/etc/nftables.d/20-x.nft' }),
	] });
	assert.deepEqual(f.map(x => [x.id, x.severity]), [
		['include-chain:inc1', 'problem'], ['include-chain:inc2', 'problem'], ['include-chain:inc3', 'problem'], ['include-twice:inc4', 'problem'],
	]);
	assert.equal(f[0].text, 'The custom rules in /etc/sewr/nftables/a.nft go into chain input_iot, which fw4\'s ruleset doesn\'t have there: the firewall leaves them out.');
	assert.equal(f[2].text, 'The custom rules in /etc/sewr/nftables/c.nft name no chain to go into: the firewall leaves them out.');
	assert.match(f[3].text, /in \/etc\/nftables.d, which fw4 includes anyway/);
	// a zone renamed under an include: said; one off, a script, or forms fw4 reads otherwise: not judged
	const inc = add('inc1', { type: 'nftables', path: '/etc/sewr/nftables/a.nft', position: 'chain-append', chain: 'forward_guest' });
	assert.deepEqual(ids({ firewall: [...inc, ['set', 'cfg03dc81', 'name', 'visitors']] }).filter(i => i.startsWith('include')), ['include-chain:inc1']);
	// only what fw4 includes from /etc/nftables.d: its top level's .nft files, no dotfile
	for (const path of ['/etc/nftables.d/sub/x.nft', '/etc/nftables.d/.x.nft', '/etc/nftables.d/x.conf'])
		assert.deepEqual(ids({ firewall: add('inc1', { type: 'nftables', path }) }), [], path);
	for (const more of [{ enabled: '0' }, { enabled: 'off' }, { type: 'script' }, { type: 'nft' }, { position: 'chain' }] as Record<string, string>[])
		assert.deepEqual(ids({ firewall: [...add('inc1', { type: 'nftables', path: '/x.nft', position: 'chain-append', chain: 'nope', ...more })] }), [], JSON.stringify(more));
});

test('preflight: fw4\'s own check of the staged firewall config, loaded with the site when the firewall has changes', async () => {
	const r = uciRouter(Date.now, committed);
	const uci = new Uci(r.ubus);
	let answer: unknown = { ok: false, errors: ['In file included from /var/run/rpcd/sewr-firewall/ruleset.nft:177:3-37:', '/etc/sewr/nftables/a.nft:1:1-4: Error: syntax error, unexpected junk'], warnings: [] };
	r.override = c => (c.object === 'sewr-firewall' && c.method === 'check' ? { result: [0, answer] } : undefined);
	// no firewall changes: not asked
	await uci.set('network', 'lan', { ipaddr: '192.168.1.1/24' });
	await loadNetworkSite(r.ubus, '192.168.1.1');
	assert.ok(!r.requests.flat().includes('sewr-firewall.check'));
	await uci.set('firewall', 'cfg02dc81', { input: 'REJECT' });
	const site = await loadNetworkSite(r.ubus, '192.168.1.1');
	assert.deepEqual(r.requests.at(-1), ['sewr-firewall.check']);
	const f = preflight(site.preflight!).find(x => x.id === 'fw4-check')!;
	assert.equal(f.severity, 'problem');
	assert.equal(f.text, 'nft refuses the firewall\'s ruleset with these changes: /etc/sewr/nftables/a.nft:1:1-4: Error: syntax error, unexpected junk. Applied, the running rules stay; at the next boot the router starts without a firewall.');
	// it passes, or can't check (a container): no problem
	for (const a of [{ ok: true, warnings: [] }, { refused: 'unavailable', warnings: [] }]) {
		answer = a;
		assert.ok(!preflight((await loadNetworkSite(r.ubus, '192.168.1.1')).preflight!).some(x => x.severity === 'problem'), JSON.stringify(a));
	}
	// fw4's warnings of what it leaves out: warnings, with nft's error or
	// without (nft couldn't check); those meant or only notes: not said
	const left = [
		'Section @include[0] specifies unreachable path \'/etc/sewr/nftables/gone.nft\', ignoring section',
		'Section @rule[3] (Allow-x) skipped due to invalid options',
		'Section @include[1] is disabled, ignoring section',
		'Section @include[2] specifies unknown option \'bogus\'',
		'Automatically including \'/usr/share/nftables.d/table-post/x.nft\'',
		'Section @rule[4] (x specifies unknown option \'a\') skipped due to invalid options',
		'Section @rule[5] (x is deprecated by fw4) skipped due to invalid options',
	];
	for (const a of [{ refused: 'unavailable', warnings: left }, { ok: false, errors: ['Error: x'], warnings: left }]) {
		answer = a;
		const fs = preflight((await loadNetworkSite(r.ubus, '192.168.1.1')).preflight!);
		assert.deepEqual(fs.filter(x => x.id.startsWith('fw4-warning:')).map(x => [x.severity, x.text]), [
			['warning', 'fw4 warns about the firewall config as staged: Section @include[0] specifies unreachable path \'/etc/sewr/nftables/gone.nft\', ignoring section.'],
			['warning', 'fw4 warns about the firewall config as staged: Section @rule[3] (Allow-x) skipped due to invalid options.'],
			['warning', 'fw4 warns about the firewall config as staged: Section @rule[4] (x specifies unknown option \'a\') skipped due to invalid options.'],
			['warning', 'fw4 warns about the firewall config as staged: Section @rule[5] (x is deprecated by fw4) skipped due to invalid options.'],
		], JSON.stringify(a));
		assert.equal(fs.some(x => x.id === 'fw4-check'), 'ok' in a, JSON.stringify(a));
	}
	// another check running: said, as a warning
	answer = { refused: 'busy', what: 'command' };
	assert.deepEqual(preflight((await loadNetworkSite(r.ubus, '192.168.1.1')).preflight!).filter(x => x.id.startsWith('fw4')).map(x => [x.id, x.severity, x.text]), [
		['fw4-busy', 'warning', 'fw4\'s check of these firewall changes didn\'t run: another check was running at the time.'],
	]);
	// the router couldn't check (UNKNOWN_ERROR): nothing said
	r.override = c => (c.object === 'sewr-firewall' && c.method === 'check' ? { result: [9] } : undefined);
	assert.equal((await loadNetworkSite(r.ubus, '192.168.1.1')).preflight!.fw4, undefined);
	r.override = c => (c.object === 'sewr-firewall' ? denied : undefined);
	assert.equal((await loadNetworkSite(r.ubus, '192.168.1.1')).preflight!.fw4, undefined);
});
