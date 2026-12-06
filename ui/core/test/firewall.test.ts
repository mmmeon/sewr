import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firewallApplyNote } from '../src/apply-notes.ts';
import { WEB_CLIENT } from '../src/views/common.ts';
import { Changes } from '../src/changes.ts';
import {
	FIREWALL, firewallSettings, firewallValidators as v, forwardsOf, hostChoices, loadFirewallContext, parseHelpers, sectionFamily, setForwarding,
} from '../src/firewall.ts';
import { FormState } from '../src/form-state.ts';
import { Uci, type UciSection } from '../src/client.ts';
import { allFields } from '../src/form.ts';
import { includeText, includeTextError, loadInclude, setIncludeText } from '../src/firewall-files.ts';
import { ALLOWED } from '../src/uci-forms.ts';
import { FIREWALL_TABS, firewallTabOf, firewallTabSections, zoneForwardings, zoneForwardsText } from '../src/views/firewall.ts';
import { errorsElsewhere, tabBlocked } from '../src/page-tabs.ts';
import { type Section, uciRouter } from './router.ts';
import { bad, ok } from './validate.ts';

// /etc/config/firewall as OpenWrt 25.12 has it (rpcd's `uci get`, dev
// container, trimmed), with a guest zone, a port forward, one with a
// source address, and a NAT rule
const firewall: Section[] = [
	{ '.anonymous': true, '.type': 'defaults', '.name': 'cfg01e63d', syn_flood: '1', input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' },
	{ '.anonymous': true, '.type': 'zone', '.name': 'cfg02dc81', name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' },
	{
		'.anonymous': true, '.type': 'zone', '.name': 'cfg03dc81', name: 'wan', network: ['wan', 'wan6'], input: 'REJECT', output: 'ACCEPT', forward: 'DROP',
		masq: '1', mtu_fix: '1',
	},
	{ '.anonymous': true, '.type': 'zone', '.name': 'cfg04dc81', name: 'guest', network: 'guest', input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' },
	{ '.anonymous': true, '.type': 'forwarding', '.name': 'cfg05ad58', src: 'lan', dest: 'wan' },
	{ '.anonymous': true, '.type': 'forwarding', '.name': 'cfg06ad58', src: 'guest', dest: 'wan' },
	{ '.anonymous': true, '.type': 'rule', '.name': 'cfg0792bd', name: 'Allow-DHCP-Renew', src: 'wan', proto: 'udp', dest_port: '68', target: 'ACCEPT', family: 'ipv4' },
	{ '.anonymous': true, '.type': 'rule', '.name': 'cfg0892bd', name: 'Allow-Ping', src: 'wan', proto: 'icmp', icmp_type: 'echo-request', family: 'ipv4', target: 'ACCEPT' },
	{ '.anonymous': true, '.type': 'rule', '.name': 'cfg0992bd', name: 'Allow-ICMPv6-Forward', src: 'wan', dest: '*', proto: 'icmp', icmp_type: ['echo-request'], limit: '1000/sec', family: 'ipv6', target: 'ACCEPT' },
	{ '.anonymous': true, '.type': 'redirect', '.name': 'cfg0a3b4c', name: 'NAS', src: 'wan', src_dport: '443', dest: 'lan', dest_ip: '192.168.1.20', proto: 'tcp', target: 'DNAT' },
	{ '.anonymous': true, '.type': 'redirect', '.name': 'cfg0b3b4c', name: 'Office SSH', src: 'wan', src_dport: '2222', src_ip: '198.51.100.0/24', dest: 'lan', dest_ip: '192.168.1.30', dest_port: '22', target: 'DNAT' },
	{ '.anonymous': true, '.type': 'redirect', '.name': 'cfg0c3b4c', name: 'Old SNAT', src: 'lan', dest: 'wan', src_dip: '203.0.113.5', target: 'SNAT' },
	{ '.anonymous': true, '.type': 'nat', '.name': 'cfg0d5e6f', name: 'VPN out', src: 'wan', src_ip: '10.8.0.0/24', target: 'MASQUERADE' },
];
const network: Section[] = [
	{ '.anonymous': false, '.type': 'interface', '.name': 'loopback', device: 'lo', proto: 'static' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'lan', device: 'br-lan', proto: 'static', ipaddr: ['192.168.1.1/24'] },
	{ '.anonymous': false, '.type': 'interface', '.name': 'wan', device: 'eth1', proto: 'dhcp' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'wan6', device: '@wan', proto: 'dhcpv6' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'guest', device: 'br-guest', proto: 'static', ipaddr: '192.168.2.1/24' },
];
const dhcp: Section[] = [
	{ '.anonymous': true, '.type': 'host', '.name': 'cfg05fe3b', name: 'nas', mac: ['00:11:22:33:44:55'], ip: '192.168.1.20' },
	{ '.anonymous': true, '.type': 'host', '.name': 'cfg06fe3b', mac: '00:11:22:33:44:66', ip: '192.168.1.21' },
];
const leaseFile = '1791240000 aa:bb:cc:00:00:01 192.168.1.50 laptop 01:aa\n1791240000 aa:bb:cc:00:00:02 192.168.1.20 nas *\n';

function fwRouter(fw = firewall) {
	const r = uciRouter(Date.now, { firewall: fw, network, dhcp });
	r.override = c => (c.object === 'file' ? { result: [0, { data: leaseFile }] } : undefined);
	return r;
}

const { defaults: DEFAULTS, zones: ZONES, forwardings: FWDS, forwards: FORWARDS, rules: RULES, nats: NATS } = FIREWALL;

async function loaded(fw = firewall) {
	const r = fwRouter(fw);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, firewallSettings, { changes: new Changes(uci) });
	await form.load();
	return { r, form };
}
const rows = (form: FormState<any>, i: number) => form.state.sections[i].rows;
const fields = (form: FormState<any>, i: number, row: number) => rows(form, i)[row].fields.map(f => f.option);
const field = (form: FormState<any>, i: number, row: number, option: string) => rows(form, i)[row].fields.find(f => f.option === option);
const zoneRow = (form: FormState<any>, name: string) => rows(form, ZONES).findIndex(r => r.values.name === name);

test('validators: zone names, addresses and ports to match', () => {
	ok(v.zoneName, 'lan', 'guest_2', '_x', 'iot');
	bad(v.zoneName, 'a', '2lan', 'my zone', 'lan-2', '');
	ok(v.addressMatch, '192.168.1.10', '10.0.0.0/8', '!10.0.0.0/8', '! 192.168.1.1', 'fd00::/64', 'fe80::1', '10.0.0.0/255.0.0.0');
	bad(v.addressMatch, '10.0.0.0/33', 'host', '10.0.0.0/255.0.255.0', '192.168.1');
	ok(v.portMatch, '22', '80 443', '8000-8080', '!22', '1:1024 8080');
	bad(v.portMatch, '0', '80,443', '8080-8000', 'ssh');
	ok(v.onePortMatch, '8080', '8000-8010', '!22');
	bad(v.onePortMatch, '80 443', '65536');
});

test('hosts for a forward: static leases (by name or MAC), then active ones, by address', () => {
	const statics = dhcp as unknown as UciSection[];
	assert.deepEqual(hostChoices(statics, [{ ip: '192.168.1.50', mac: 'aa:bb:cc:00:00:01', hostname: 'laptop' }, { ip: '192.168.1.20', mac: 'x' }, { ip: '192.168.1.3', mac: 'aa:bb:cc:00:00:03' }]), [
		['192.168.1.3', '192.168.1.3 (aa:bb:cc:00:00:03)'],
		['192.168.1.20', '192.168.1.20 (nas)'],
		['192.168.1.21', '192.168.1.21 (00:11:22:33:44:66)'],
		['192.168.1.50', '192.168.1.50 (laptop)'],
	]);
});

test('context: the networks and the hosts in one request; a part that fails is left out', async () => {
	const r = fwRouter();
	const ctx = await loadFirewallContext(new Uci(r.ubus));
	assert.equal(r.requests.length, 1);
	assert.deepEqual(ctx.networks, ['lan', 'wan', 'wan6', 'guest']);
	assert.deepEqual(ctx.hosts.map(([ip]) => ip), ['192.168.1.20', '192.168.1.21', '192.168.1.50']);
	// MAC addresses for rules and forwards: static leases', then active ones'
	assert.deepEqual(ctx.macs, [['00:11:22:33:44:55', '00:11:22:33:44:55 (nas)'], ['00:11:22:33:44:66', '00:11:22:33:44:66 (192.168.1.21)'],
		['aa:bb:cc:00:00:01', 'aa:bb:cc:00:00:01 (laptop)'], ['aa:bb:cc:00:00:02', 'aa:bb:cc:00:00:02 (nas)']]);
	r.override = c => (c.object !== 'uci' || c.params.config === 'dhcp' ? { error: { code: -32002, message: 'Access denied' } } : undefined);
	assert.deepEqual(await loadFirewallContext(new Uci(r.ubus)), { networks: ['lan', 'wan', 'wan6', 'guest'], hosts: [], macs: [] });
});

test('firewall form: a line per zone, forward, rule and NAT rule; SNAT redirects left out', async () => {
	const { r, form } = await loaded();
	assert.equal(r.requests.length, 2); // the form and staged changes, the context
	assert.deepEqual(fields(form, DEFAULTS, 0), ['input', 'output', 'forward', 'syn_flood', 'synflood_rate', 'synflood_burst', 'drop_invalid', 'auto_helper', 'tcp_reject_code', 'any_reject_code', 'flow_offloading', 'auto_includes']);
	// (no TCP reset for what isn't TCP: nft would drop the rest)
	assert.deepEqual(field(form, DEFAULTS, 0, 'any_reject_code')!.choices!.map(([c]) => c), ['port-unreachable', 'admin-prohibited', 'host-unreachable', 'no-route']);
	assert.deepEqual(rows(form, ZONES).map(x => [x.title, x.summary]), [
		['lan', 'lan · in accept, out accept, within accept'],
		['wan', 'wan, wan6 · in reject, out accept, within drop · masquerading'],
		['guest', 'guest · in reject, out accept, within reject'],
	]);
	assert.deepEqual(rows(form, FORWARDS).map(x => [x.title, x.summary]), [
		['NAS', 'TCP port 443 from wan → 192.168.1.20:443'],
		['Office SSH', 'TCP and UDP port 2222 from wan → 192.168.1.30:22'],
	]);
	assert.deepEqual(rows(form, RULES).map(x => [x.title, x.summary]), [
		['Allow-DHCP-Renew', 'accept UDP port 68 from wan to the router · IPv4'],
		['Allow-Ping', 'accept ICMP from wan to the router · echo-request · IPv4'],
		['Allow-ICMPv6-Forward', 'accept ICMP from wan to any zone · echo-request · at most 1000/sec · IPv6'],
	]);
	assert.deepEqual(rows(form, NATS).map(x => [x.title, x.summary]), [['VPN out', 'masquerade out of wan from 10.8.0.0/24']]);
	// the zone's name can change (what names it follows); networks from the network config
	assert.equal(field(form, ZONES, 0, 'name')!.readOnly, undefined);
	assert.deepEqual(field(form, ZONES, 0, 'network')!.choices!.map(([n]) => n), ['lan', 'wan', 'wan6', 'guest']);
	// zone references: the zones, any zone and the router itself where a section takes them
	assert.deepEqual(field(form, RULES, 0, 'src')!.choices, [['lan', 'lan'], ['wan', 'wan'], ['guest', 'guest'], ['*', 'Any zone'], ['', 'The router itself']]);
	assert.deepEqual(field(form, FORWARDS, 0, 'src')!.choices!.map(([z]) => z), ['lan', 'wan', 'guest']);
	// ports only for TCP and UDP
	assert.deepEqual(fields(form, RULES, 1), ['name', 'proto', 'src', 'src_ip', 'dest', 'dest_ip', 'icmp_type', 'family', 'src_mac', 'device', 'dscp', 'ipset', 'helper', 'mark', 'target', 'limit', 'weekdays', 'start_time', 'stop_time', 'start_date', 'stop_date', 'utc_time', 'log', 'counter', 'enabled']);
	assert.deepEqual(field(form, FORWARDS, 0, 'dest_ip')!.suggestions!.map(([ip]) => ip), ['192.168.1.20', '192.168.1.21', '192.168.1.50']);
	// forwardings, per zone
	assert.deepEqual(forwardsOf(form, 'lan', 'dest'), ['wan']);
	assert.deepEqual(forwardsOf(form, 'wan', 'src'), ['lan', 'guest']);
});

test('MAC addresses, DSCP, devices and logging are edited on the page: no rule is read-only for them', async () => {
	const fw = firewall.map(s => (s['.name'] === 'cfg0892bd' ? { ...s, src_mac: ['00:11:22:33:44:55'] } : s['.name'] === 'cfg0992bd' ? { ...s, dscp: 'CS1', log: '1', counter: '0' } : s));
	const { r, form } = await loaded(fw);
	assert.equal(rows(form, RULES)[1].locked, undefined);
	assert.equal(rows(form, RULES)[2].locked, undefined);
	assert.equal(rows(form, FORWARDS)[1].locked, undefined);
	assert.equal(rows(form, RULES)[1].summary, 'accept ICMP from wan to the router · echo-request · from 00:11:22:33:44:55 · IPv4');
	assert.equal(rows(form, RULES)[2].summary, 'accept ICMP from wan to any zone · echo-request · DSCP CS1 · at most 1000/sec · logged · IPv6');
	assert.deepEqual(field(form, RULES, 1, 'src_mac')!.suggestions!.map(([m]) => m), ['00:11:22:33:44:55', '00:11:22:33:44:66', 'aa:bb:cc:00:00:01', 'aa:bb:cc:00:00:02']);
	// as fw4 reads them: a MAC (! for all but), a DSCP class or 0 to 63, a device by name (* at the end: all so named)
	form.change(RULES, 'src_mac', ['!00:11:22:33:44:66', 'aa-bb'], 1);
	form.blur(RULES, 'src_mac', 1);
	assert.match(rows(form, RULES)[1].errors.src_mac, /Not a MAC address/);
	form.change(RULES, 'src_mac', ['!00:11:22:33:44:66'], 1);
	form.change(RULES, 'dscp', '64', 2);
	form.blur(RULES, 'dscp', 2);
	assert.match(rows(form, RULES)[2].errors.dscp, /value 0 to 63/);
	form.change(RULES, 'dscp', '!0x2e', 2);
	form.change(RULES, 'device', 'tun*', 2);
	assert.deepEqual(fields(form, RULES, 2).filter(o => ['device', 'direction', 'log', 'log_limit', 'counter'].includes(o)), ['device', 'direction', 'log', 'log_limit', 'counter']);
	form.change(RULES, 'direction', 'out', 2);
	form.change(RULES, 'log_limit', '!10/minute', 2);
	form.blur(RULES, 'log_limit', 2);
	assert.match(rows(form, RULES)[2].errors.log_limit, /A rate/);
	form.change(RULES, 'log_limit', '10/minute', 2);
	assert.equal(rows(form, RULES)[2].summary, 'accept ICMP from wan to any zone · echo-request · out through tun* · DSCP !0x2e · at most 1000/sec · logged · IPv6');
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [
		['remove', 'cfg0892bd', 'src_mac'], ['list-add', 'cfg0892bd', 'src_mac', '!00:11:22:33:44:66'],
		['set', 'cfg0992bd', 'device', 'tun*'], ['set', 'cfg0992bd', 'direction', 'out'], ['set', 'cfg0992bd', 'dscp', '!0x2e'], ['set', 'cfg0992bd', 'log_limit', '10/minute'],
	]);
});

test('logging: fw4 logs with the name as the prefix, which nft takes up to 127 bytes; a log prefix of its own keeps a row read-only', async () => {
	const fw = firewall.map(s => (s['.name'] === 'cfg0792bd' ? { ...s, log: 'DHCP: ' } : s));
	const { form } = await loaded(fw);
	assert.match(rows(form, RULES)[0].locked!, /This rule also has logging, which sewr doesn't edit: .* It logs with a prefix of its own \(DHCP: \), which the page can't show\.$/);
	form.change(RULES, 'log', '1', 1);
	form.change(RULES, 'name', 'x'.repeat(126), 1);
	form.blur(RULES, 'name', 1);
	assert.equal(rows(form, RULES)[1].errors.name, 'Too long to log by: fw4 logs with the name as the prefix, which nft takes up to 125 bytes');
	form.change(RULES, 'name', 'x'.repeat(125), 1);
	assert.equal(rows(form, RULES)[1].errors.name, undefined);
});

test('a new port forward: external port needed, written with its DNAT target', async () => {
	const { r, form } = await loaded();
	const row = form.add(FORWARDS);
	assert.deepEqual(fields(form, FORWARDS, row), ['name', 'proto', 'src', 'src_dport', 'dest', 'dest_ip', 'dest_port', 'reflection', 'reflection_src', 'reflection_zone', 'src_ip', 'src_mac', 'src_port', 'src_dip', 'family', 'ipset', 'helper', 'mark', 'limit', 'weekdays', 'start_time', 'stop_time', 'start_date', 'stop_date', 'utc_time', 'log', 'counter', 'enabled']);
	assert.equal(await form.save(), false);
	assert.equal(rows(form, FORWARDS)[row].errors.src_dport, 'Required');
	form.change(FORWARDS, 'name', 'Game', row);
	form.change(FORWARDS, 'src_dport', '27015-27030', row);
	form.change(FORWARDS, 'dest_ip', '192.168.1.50', row);
	form.change(FORWARDS, 'dest_port', '80 81', row);
	assert.match(rows(form, FORWARDS)[row].errors.dest_port, /Not a port or port range/);
	assert.equal(await form.save(), false);
	form.change(FORWARDS, 'dest_port', '', row);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [
		['add', 'cfg000001', 'redirect'], ['set', 'cfg000001', 'name', 'Game'], ['set', 'cfg000001', 'src', 'wan'],
		['set', 'cfg000001', 'src_dport', '27015-27030'], ['set', 'cfg000001', 'dest', 'lan'], ['set', 'cfg000001', 'dest_ip', '192.168.1.50'],
		['set', 'cfg000001', 'target', 'DNAT'],
	]);
	// no internal address: to the router itself, said but not blocking
	const other = form.add(FORWARDS, { src_dport: '8443' });
	assert.match(rows(form, FORWARDS)[other].hints.dest_ip, /the router itself/);
	// a forward comes in from one zone
	form.change(FORWARDS, 'src', '*', other);
	form.change(FORWARDS, 'dest_ip', '192.168.1.5', other);
	assert.equal(await form.save(), false);
	assert.match(rows(form, FORWARDS)[other].errors.src, /Not one of the choices/);
});

test('protocols: ports go with TCP and UDP; switching to ICMP removes them', async () => {
	const { r, form } = await loaded();
	form.change(RULES, 'proto', 'icmp', 0);
	assert.ok(!fields(form, RULES, 0).includes('dest_port'));
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [['set', 'cfg0792bd', 'proto', 'icmp'], ['remove', 'cfg0792bd', 'dest_port']]);
});

test('rules: zones that exist, addresses of the rule\'s family; a rule that opens everything is said', async () => {
	const { form } = await loaded();
	const row = form.add(RULES);
	assert.deepEqual([rows(form, RULES)[row].values.src, rows(form, RULES)[row].values.target], ['wan', 'ACCEPT']);
	assert.match(rows(form, RULES)[row].hints.dest_port, /accepts all TCP and UDP traffic from zone wan to the router/);
	form.change(RULES, 'dest_port', '51820', row);
	assert.deepEqual(rows(form, RULES)[row].hints, {});
	form.change(RULES, 'family', 'ipv4', row);
	form.change(RULES, 'src_ip', ['fd00::/64'], row);
	assert.equal(await form.save(), false);
	assert.match(rows(form, RULES)[row].errors.src_ip, /fd00::\/64 isn't IPv4, as the family says/);
	form.change(RULES, 'src_ip', ['!10.0.0.0/8'], row);
	assert.equal(form.state.valid, true);
	// a rule's zone is one of the zones (as edited)
	form.change(RULES, 'src', 'nosuch', 0);
	assert.equal(form.state.valid, false);
});

test('NAT rules: SNAT needs an address or port, which go when the action changes (fw4 skips them then)', async () => {
	const fw = firewall.map(s => (s['.name'] === 'cfg0d5e6f' ? { ...s, target: 'SNAT', snat_ip: '203.0.113.5' } : s));
	const { r, form } = await loaded(fw);
	assert.deepEqual(fields(form, NATS, 0), ['name', 'proto', 'src', 'src_ip', 'dest_ip', 'device', 'family', 'mark', 'target', 'snat_ip', 'limit', 'weekdays', 'start_time', 'stop_time', 'start_date', 'stop_date', 'utc_time', 'log', 'counter', 'enabled']);
	form.change(NATS, 'snat_ip', '', 0);
	assert.equal(await form.save(), false);
	assert.equal(rows(form, NATS)[0].errors.snat_ip, 'Give an address or a port to rewrite to');
	form.change(NATS, 'snat_ip', '203.0.113.5', 0);
	form.change(NATS, 'target', 'MASQUERADE', 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [['set', 'cfg0d5e6f', 'target', 'MASQUERADE'], ['remove', 'cfg0d5e6f', 'snat_ip']]);
});

test('forwardings per zone: added, taken back, switched on, removed', async () => {
	const { r, form } = await loaded([...firewall, { '.anonymous': true, '.type': 'forwarding', '.name': 'cfg0e0000', src: 'lan', dest: 'guest', enabled: '0' }]);
	assert.deepEqual(forwardsOf(form, 'lan', 'dest'), ['wan']);
	// an off one is switched on
	setForwarding(form, 'lan', 'guest', true);
	assert.deepEqual(forwardsOf(form, 'lan', 'dest'), ['wan', 'guest']);
	// stopped and allowed again: the same section, not a new one
	setForwarding(form, 'lan', 'wan', false);
	assert.deepEqual(forwardsOf(form, 'lan', 'dest'), ['guest']);
	setForwarding(form, 'lan', 'wan', true);
	assert.equal(form.state.dirty, true);
	// a new one
	setForwarding(form, 'guest', 'lan', true);
	assert.deepEqual(forwardsOf(form, 'guest', 'dest'), ['wan', 'lan']);
	setForwarding(form, 'guest', 'wan', false);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [
		['set', 'cfg0e0000', 'enabled', '1'], ['remove', 'cfg06ad58'],
		['add', 'cfg000001', 'forwarding'], ['set', 'cfg000001', 'src', 'guest'], ['set', 'cfg000001', 'dest', 'lan'],
	]);
	// a new one, then not after all: nothing to stage
	setForwarding(form, 'wan', 'lan', true);
	setForwarding(form, 'wan', 'lan', false);
	assert.equal(form.state.dirty, false);
});

test('zones: a zone named by forwards, rules or NAT rules can\'t go; its forwardings go with it, and come back with it', async () => {
	const { r, form } = await loaded();
	const wan = zoneRow(form, 'wan');
	form.remove(ZONES, wan);
	assert.match(rows(form, ZONES)[wan].removeError!,
		/^Can't be removed: port forward “NAS”, port forward “Office SSH”, SNAT redirect “Old SNAT”, rule “Allow-DHCP-Renew”, rule “Allow-Ping”, rule “Allow-ICMPv6-Forward”, NAT rule “VPN out” name wan\. Change or remove them first\.$/);
	assert.deepEqual(forwardsOf(form, 'lan', 'dest'), []);
	assert.equal(await form.save(), false);
	form.restore(ZONES, wan);
	assert.deepEqual(forwardsOf(form, 'wan', 'src'), ['lan', 'guest']);
	assert.equal(form.state.dirty, false);
	// guest: only forwardings name it
	const guest = zoneRow(form, 'guest');
	form.remove(ZONES, guest);
	assert.equal(rows(form, ZONES)[guest].removeError, undefined);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [['remove', 'cfg04dc81'], ['remove', 'cfg06ad58']]);
});

test('zones: the form\'s own remove and restore take the forwardings along (the section\'s hooks), in any client', async () => {
	const { form } = await loaded();
	const wan = zoneRow(form, 'wan');
	form.remove(ZONES, wan);
	assert.equal(rows(form, ZONES)[wan].removed, true);
	assert.deepEqual(forwardsOf(form, 'lan', 'dest'), []);
	form.restore(ZONES, wan);
	assert.deepEqual(forwardsOf(form, 'wan', 'src'), ['lan', 'guest']);
	assert.equal(form.state.dirty, false);
});

test('a new zone: a name no other zone has, the usual policies; forwardings once it\'s saved', async () => {
	const { r, form } = await loaded();
	const row = form.add(ZONES);
	assert.equal(field(form, ZONES, row, 'name')!.readOnly, undefined);
	form.change(ZONES, 'name', 'lan', row);
	assert.equal(await form.save(), false);
	assert.equal(rows(form, ZONES)[row].errors.name, 'Another zone is called lan');
	form.change(ZONES, 'name', '1ot', row);
	assert.match(rows(form, ZONES)[row].errors.name, /not starting with a digit/);
	form.change(ZONES, 'name', 'iot', row);
	form.change(ZONES, 'network', ['guest'], row);
	assert.match(rows(form, ZONES)[row].hints.network, /guest is in zone guest too/);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [
		['add', 'cfg000001', 'zone'], ['set', 'cfg000001', 'name', 'iot'], ['remove', 'cfg000001', 'network'], ['list-add', 'cfg000001', 'network', 'guest'],
		['set', 'cfg000001', 'input', 'REJECT'], ['set', 'cfg000001', 'output', 'ACCEPT'], ['set', 'cfg000001', 'forward', 'REJECT'],
	]);
	// saved: now a zone others can forward to
	setForwarding(form, 'iot', 'wan', true);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall').slice(7), [['add', 'cfg000002', 'forwarding'], ['set', 'cfg000002', 'src', 'iot'], ['set', 'cfg000002', 'dest', 'wan']]);
});

test('zone policies: unset ones say what the defaults make them', async () => {
	const fw = firewall.map(s => (s['.name'] === 'cfg04dc81' ? { ...s, input: undefined, forward: undefined } : s));
	const { form } = await loaded(fw);
	const guest = zoneRow(form, 'guest');
	assert.deepEqual(field(form, ZONES, guest, 'input')!.choices!.at(-1), ['', 'As the defaults (reject)']);
	// the defaults as edited
	form.change(DEFAULTS, 'input', 'DROP');
	assert.deepEqual(field(form, ZONES, guest, 'input')!.choices!.at(-1), ['', 'As the defaults (drop)']);
	assert.equal(rows(form, ZONES)[guest].summary, 'guest · in …, out accept, within …');
});

test('SYN-flood protection: the option the config has (fw4 takes synflood_protect over syn_flood)', async () => {
	const fw = firewall.map(s => (s['.type'] === 'defaults' ? { ...s, syn_flood: undefined, synflood_protect: '1' } : s));
	const { r, form } = await loaded(fw);
	assert.deepEqual(fields(form, DEFAULTS, 0), ['input', 'output', 'forward', 'synflood_protect', 'synflood_rate', 'synflood_burst', 'drop_invalid', 'auto_helper', 'tcp_reject_code', 'any_reject_code', 'flow_offloading', 'auto_includes']);
	form.change(DEFAULTS, 'synflood_protect', '0');
	// (its rate and burst go with it)
	assert.deepEqual(fields(form, DEFAULTS, 0), ['input', 'output', 'forward', 'synflood_protect', 'drop_invalid', 'auto_helper', 'tcp_reject_code', 'any_reject_code', 'flow_offloading', 'auto_includes']);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [['set', 'cfg01e63d', 'synflood_protect', '0']]);
});

test('before applying: what the firewall then lets in through the page\'s zone', () => {
	const staged = Object.fromEntries(firewall.map((s, i) => [s['.name'], { ...s, '.index': i } as unknown as UciSection]));
	const lan = { via: 'lan', staged };
	assert.equal(firewallApplyNote({ network: [['set', 'lan', 'proto', 'dhcp']] }, 90, lan, WEB_CLIENT), undefined);
	// a port forward: the page's zone accepts
	assert.deepEqual(firewallApplyNote({ firewall: [['set', 'cfg0a3b4c', 'dest_port', '8443']] }, 90, lan, WEB_CLIENT), {
		text: 'Applying reloads the firewall: connections it no longer allows drop. This page reaches the router through lan (zone lan), which accepts incoming connections.',
	});
	// the page's zone rejects incoming connections then
	const rejecting = { ...staged, cfg02dc81: { ...staged.cfg02dc81, input: 'REJECT' } };
	assert.deepEqual(firewallApplyNote({ firewall: [['set', 'cfg02dc81', 'input', 'REJECT']] }, 90, { via: 'lan', staged: rejecting }, WEB_CLIENT), {
		text: 'Applying reloads the firewall: connections it no longer allows drop. This page reaches the router through lan (zone lan), whose incoming connections the firewall then rejects unless a rule allows them: if this page is cut off, the router puts the old settings back after 90 s.',
		warn: true,
	});
	// the page's network taken out of its zone: the defaults
	const out = { ...staged, cfg02dc81: { ...staged.cfg02dc81, network: [] } };
	assert.match(firewallApplyNote({ firewall: [['remove', 'cfg02dc81', 'network']] }, 90, { via: 'lan', staged: out }, WEB_CLIENT)!.text,
		/through lan, which is in no zone by its network then, whose incoming connections the firewall then rejects/);
	// a removed section (of unknown type) with a page zone that rejects
	assert.equal(firewallApplyNote({ firewall: [['remove', 'cfg04dc81']] }, 90, { via: 'wan', staged }, WEB_CLIENT)!.warn, true);
	// another zone's change, the page's zone accepts
	assert.equal(firewallApplyNote({ firewall: [['set', 'cfg04dc81', 'forward', 'DROP']] }, 90, lan, WEB_CLIENT)!.warn, undefined);
	// a rule that blocks traffic from the page's zone to the router
	const blocked = { ...staged, cfg0792bd: { ...staged.cfg0792bd, src: 'lan', target: 'DROP' } };
	assert.match(firewallApplyNote({ firewall: [['set', 'cfg0792bd', 'src', 'lan']] }, 90, { via: 'lan', staged: blocked }, WEB_CLIENT)!.text,
		/A rule now blocks some traffic from lan to the router, which this page reaches through lan/);
	// through wan: a forward changes nothing there
	assert.match(firewallApplyNote({ firewall: [['set', 'cfg0a3b4c', 'dest_port', '8443']] }, 90, { via: 'wan', staged }, WEB_CLIENT)!.text,
		/through wan \(zone wan\), which these changes leave as it is\.$/);
	// which interface: unknown
	assert.deepEqual(firewallApplyNote({ firewall: [['set', 'cfg02dc81', 'input', 'REJECT']] }, 90, { staged }, WEB_CLIENT), {
		text: 'Applying reloads the firewall: connections it no longer allows drop. Which interface this page reaches the router through can\'t be told: if this page is cut off, the router puts the old settings back after 90 s.',
		warn: true,
	});
	assert.equal(firewallApplyNote({ firewall: [['set', 'cfg0a3b4c', 'dest_port', '1']] }, 90, { staged }, WEB_CLIENT)!.warn, false);
	assert.equal(firewallApplyNote({ firewall: [['set', 'cfg0a3b4c', 'dest_port', '1']] }, 90, undefined, WEB_CLIENT)!.warn, true);
});

test('zones: what else names a zone keeps it too: a forward\'s reflection zones, an SNAT redirect (fw4 would skip them)', async () => {
	const fw = firewall.map(s => (s['.name'] === 'cfg0a3b4c' ? { ...s, reflection_zone: ['lan', 'guest'] }
		: s['.name'] === 'cfg0c3b4c' ? { ...s, src: 'guest' } : s));
	const { r, form } = await loaded(fw);
	// the reflection zones are on the page: the forward isn't read-only
	assert.equal(rows(form, FORWARDS)[0].locked, undefined);
	assert.deepEqual(field(form, FORWARDS, 0, 'reflection_zone')!.choices!.map(([z]) => z), ['lan', 'wan', 'guest']);
	const guest = zoneRow(form, 'guest');
	form.remove(ZONES, guest);
	assert.equal(rows(form, ZONES)[guest].removeError,
		'Can\'t be removed: port forward “NAS”, SNAT redirect “Old SNAT” name guest. Change or remove them first.');
	assert.equal(await form.save(), false);
	assert.deepEqual(r.changes('firewall'), []);
	// SNAT redirects aren't shown anywhere
	assert.equal(rows(form, FIREWALL.snats)[0].fields.length, 0);
});

test('family: a forward or NAT rule restricted to one family takes no address of the other; any is both', async () => {
	const fw = firewall.map(s => (s['.name'] === 'cfg0a3b4c' ? { ...s, family: 'ipv4' } : s['.name'] === 'cfg0d5e6f' ? { ...s, family: 'any' } : s));
	const { form } = await loaded(fw);
	// the family is checked, not shown, and doesn't lock the row
	assert.equal(rows(form, FORWARDS)[0].locked, undefined);
	form.change(FORWARDS, 'dest_ip', 'fd00::20', 0);
	assert.equal(await form.save(), false);
	assert.equal(rows(form, FORWARDS)[0].errors.dest_ip, 'fd00::20 isn\'t IPv4, as the family says');
	form.change(FORWARDS, 'dest_ip', '192.168.1.21', 0);
	form.change(NATS, 'dest_ip', 'fd00::/64', 0);
	assert.equal(form.state.valid, true);
	assert.equal(sectionFamily('inet'), 'ipv4');
	assert.equal(sectionFamily('IPv6'), 'ipv6');
	assert.deepEqual(['', 'any', 'all', '*'].map(sectionFamily), [undefined, undefined, undefined, undefined]);
	// as fw4's parse_family: case counts, a 4 before a 6, else not a family
	assert.deepEqual(['ANY', 'ipv46', 'inet6', 'v6', 'both'].map(sectionFamily), ['invalid', 'ipv4', 'ipv6', 'ipv6', 'invalid']);
});

test('a family fw4 doesn\'t know locks the row: fw4 skips it', async () => {
	const fw = firewall.map(s => (s['.name'] === 'cfg0792bd' ? { ...s, family: 'ANY' } : s['.name'] === 'cfg0a3b4c' ? { ...s, family: 'both' } : s));
	const { form } = await loaded(fw);
	assert.match(rows(form, RULES)[0].locked!, /the address family ANY, which fw4 doesn't know \(it skips the section\)/);
	assert.match(rows(form, FORWARDS)[0].locked!, /the address family both/);
});

test('zone families: a forwarding, rule or forward naming a zone of the other family is refused (fw4 skips it)', async () => {
	const fw = [
		...firewall.map(s => (s['.name'] === 'cfg04dc81' ? { ...s, family: 'ipv6' } : s)),
		{ '.anonymous': true, '.type': 'zone', '.name': 'cfg0f0000', name: 'v4lab', family: 'ipv4', device: ['eth9'], subnet: ['10.9.0.0/16'] },
	];
	const { form } = await loaded(fw);
	// a zone matching by device and subnet says so
	assert.equal(rows(form, ZONES)[3].summary, 'devices eth9, subnets 10.9.0.0/16 · in …, out …, within …');
	setForwarding(form, 'guest', 'v4lab', true);
	assert.equal(form.state.valid, false);
	assert.equal(await form.save(), false);
	assert.equal(rows(form, FWDS).at(-1)!.errors.dest, 'Zone v4lab is IPv4 only, but zone guest is IPv6: fw4 would skip this');
	setForwarding(form, 'guest', 'v4lab', false);
	setForwarding(form, 'lan', 'v4lab', true);
	assert.equal(form.state.valid, true);
	// a rule restricted to IPv4 from the IPv6-only zone
	form.change(RULES, 'src', 'guest', 0);
	assert.equal(form.state.valid, false);
	assert.equal(await form.save(), false);
	assert.equal(rows(form, RULES)[0].errors.src, 'Zone guest is IPv6 only, but its own family is IPv4: fw4 would skip this');
	form.change(RULES, 'family', '', 0);
	assert.equal(form.state.valid, true);
});

test('before applying: a zone by device or subnet isn\'t looked at, and the note says so', () => {
	const staged = Object.fromEntries([...firewall, { '.anonymous': true, '.type': 'zone', '.name': 'cfg0f0000', name: 'lab', device: ['eth9'] }]
		.map((s, i) => [s['.name'], { ...s, '.index': i } as unknown as UciSection]));
	assert.match(firewallApplyNote({ firewall: [['set', 'cfg0f0000', 'input', 'DROP']] }, 90, { via: 'eth9net', staged }, WEB_CLIENT)!.text,
		/through eth9net, which is in no zone by its network then \(zones that match devices or subnets aren't considered here\), whose incoming/);
});

test('options fw4 reads and ignores show where set, to remove them; other options don\'t lock', async () => {
	const fw = firewall.map(s => (s['.name'] === 'cfg0792bd' ? { ...s, extra: '-m foo', comment: 'mine' } : s['.name'] === 'cfg0d5e6f' ? { ...s, connlimit_ports: '1' } : s));
	const { r, form } = await loaded(fw);
	assert.equal(rows(form, RULES)[0].locked, undefined);
	assert.equal(rows(form, NATS)[0].locked, undefined);
	assert.match(field(form, RULES, 0, 'extra')!.note!('-m foo')!, /fw4 doesn't use this/);
	assert.ok(fields(form, NATS, 0).includes('connlimit_ports'));
	assert.ok(!fields(form, RULES, 1).includes('extra'));
	form.change(RULES, 'extra', '', 0);
	assert.ok(!fields(form, RULES, 0).includes('extra'));
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [['remove', 'cfg0792bd', 'extra']]);
	// an option fw4 doesn't read doesn't lock either
	const later = await loaded(firewall.map(s => (s['.name'] === 'cfg0792bd' ? { ...s, ct_state: 'new' } : s)));
	assert.equal(rows(later.form, RULES)[0].locked, undefined);
});

test('undoing a zone\'s removal brings back only the forwardings it took', async () => {
	const fw = [...firewall, { '.anonymous': true, '.type': 'forwarding', '.name': 'cfg0e0000', src: 'lan', dest: 'guest' }];
	const { form } = await loaded(fw);
	setForwarding(form, 'lan', 'guest', false);
	const guest = zoneRow(form, 'guest');
	form.remove(ZONES, guest);
	form.restore(ZONES, guest);
	assert.deepEqual(forwardsOf(form, 'guest', 'src'), []);
	assert.deepEqual(forwardsOf(form, 'guest', 'dest'), ['wan']);
	// the lan → guest one is still to be removed
	assert.equal(form.state.dirty, true);
});

test('before applying: a changed rule letting traffic in from the page\'s zone is said when the zone doesn\'t accept', () => {
	const staged = Object.fromEntries(firewall.map((s, i) => [s['.name'], { ...s, '.index': i } as unknown as UciSection]));
	const off = { ...staged, cfg0792bd: { ...staged.cfg0792bd, enabled: '0' } };
	for (const change of [['set', 'cfg0792bd', 'enabled', '0'], ['order', 'cfg0792bd', '20']] as const)
		assert.match(firewallApplyNote({ firewall: [[...change]] }, 90, { via: 'wan', staged: off }, WEB_CLIENT)!.text,
			/through wan \(zone wan\), whose incoming connections the firewall rejects unless a rule allows them, and these changes change such a rule: if this page is cut off/);
	// the page's zone accepts anyway
	assert.equal(firewallApplyNote({ firewall: [['set', 'cfg0792bd', 'enabled', '0']] }, 90, { via: 'lan', staged: off }, WEB_CLIENT)!.warn, undefined);
});

test('the page beyond the form (both clients): a zone\'s forwardings both ways, and the tabs with errors', async () => {
	const { r, form } = await loaded();
	const lan = rows(form, ZONES)[zoneRow(form, 'lan')];
	assert.equal(zoneForwardsText(form, lan), 'forwards to wan');
	const f = zoneForwardings(form, lan);
	assert.deepEqual(f.groups.map(g => [g.label, g.zones, g.on]), [['May forward to', ['wan', 'guest'], ['wan']], ['Accepts forwards from', ['wan', 'guest'], []]]);
	f.groups[1].set(['guest']);
	assert.deepEqual(forwardsOf(form, 'guest', 'dest'), ['wan', 'lan']);
	f.groups[0].set([]);
	assert.equal(zoneForwardsText(form, rows(form, ZONES)[zoneRow(form, 'lan')]), undefined);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [['remove', 'cfg05ad58'], ['add', 'cfg000001', 'forwarding'], ['set', 'cfg000001', 'src', 'guest'], ['set', 'cfg000001', 'dest', 'lan']]);
	// a new zone: saved first
	form.add(ZONES, { name: 'iot' });
	assert.match(zoneForwardings(form, rows(form, ZONES).at(-1)!).note!, /Once this zone is saved/);
	// a Save that doesn't go ahead: which tabs to look at
	form.remove(ZONES, zoneRow(form, 'wan'));
	form.change(FORWARDS, 'src_dport', 'x', 0);
	assert.equal(await form.save(), false);
	assert.deepEqual(FIREWALL_TABS.map(t => tabBlocked(form.state, firewallTabSections, t.id)), [true, true, false, false, false, false]);
	assert.equal(errorsElsewhere(form.state, FIREWALL_TABS, firewallTabSections, 'rules'), 'Errors to fix on the Zones, Port forwards tabs.');
	assert.equal(errorsElsewhere(form.state, FIREWALL_TABS, firewallTabSections, 'zones'), 'Errors to fix on the Port forwards tab.');
});

test('Firewall tabs: every section on exactly one tab; a search result\'s place opens its tab', () => {
	const all = FIREWALL_TABS.flatMap(tv => firewallTabSections(tv.id)).sort((a, b) => a - b);
	assert.deepEqual(all, firewallSettings.sections.map((_, i) => i));
	assert.equal(firewallTabOf({ config: 'firewall', section: '@rule', option: 'name' }), 'rules');
	assert.equal(firewallTabOf({ config: 'firewall', section: '@forwarding' }), 'zones');
	assert.equal(firewallTabOf({ config: 'firewall', section: '@zone', option: 'masq' }), 'zones');
	assert.equal(firewallTabOf({ config: 'dhcp', section: '@host' }), undefined);
});

// --- renaming zones, ICMP types, marks, IP sets, helpers, times, limits

// `sewr-monitor helpers` as the plugin answers it (two of fw4's helpers;
// ftp's module loaded)
const helpersReply = {
	text: 'config helper\n\toption name \'ftp\'\n\toption description \'FTP passive connection tracking\'\n\toption module \'nf_conntrack_ftp\'\n'
		+ '\toption family \'any\'\n\toption proto \'tcp\'\n\toption port \'21\'\n\nconfig helper\n\toption name \'sip\'\n'
		+ '\toption description \'SIP VoIP connection tracking\'\n\toption module \'nf_conntrack_sip\'\n\toption family \'any\'\n\toption proto \'udp\'\n\toption port \'5060\'\n',
	truncated: false,
	modules: [{ name: 'nf_conntrack_ftp', loaded: true }, { name: 'nf_conntrack_sip', loaded: false }],
};

async function withHelpers(fw = firewall, net = network) {
	const r = uciRouter(Date.now, { firewall: fw, network: net, dhcp });
	r.override = c => (c.object === 'file' ? { result: [0, { data: leaseFile }] }
		: c.object === 'sewr-monitor' && c.method === 'helpers' ? { result: [0, helpersReply] } : undefined);
	const form = new FormState(new Uci(r.ubus), firewallSettings, { changes: new Changes(new Uci(r.ubus)) });
	await form.load();
	return { r, form };
}

test('validators: ICMP types, marks, rates, dates, times, days, IP sets and their fields', () => {
	ok(v.icmpType, 'echo-request', 'packet-too-big', 'neighbour-solicitation', '8', '3/4', '255/255');
	bad(v.icmpType, 'echo', '256', '3/256', 'Echo-Request', '!echo-request');
	ok(v.markMatch, '0x10', '16', '0x10/0xff', '!0x1', '4294967295');
	bad(v.markMatch, '0x123456789', '4294967296', 'x10', '0x10/', 'ten');
	ok(v.markSet, '0x1/0xff', '1');
	bad(v.markSet, '!0x1');
	ok(v.limit, '10/second', '60/minute', '3/h', '500/day', '10', '!5/sec');
	// fw4's parse_limit takes the unit in lower case only
	bad(v.limit, '0/second', '10/week', '10/seconds', 'ten/second', '', '10/Second', '5/MIN');
	ok(v.count, '5', '100');
	bad(v.count, '0', '-1', '5.5');
	ok(v.date, '2026-11-03', '1970-01-01', '2038-12-31', '2024-02-29', '2026-11-03T08:00:00');
	bad(v.date, '2026-13-01', '2025-02-29', '1969-12-31', '2039-01-01', '03/11/2026', '2026-11');
	ok(v.time, '08:00', '23:59:59', '7:5', '0');
	bad(v.time, '24:00', '12:60', '12:00:60', 'noon');
	ok(v.weekdays, 'Mon Tue Wed', '! Sun', 'monday', 'Th');
	// fw4 splits on blanks only: a comma makes a day it can't read
	bad(v.weekdays, 'Mo Xy', 'S', '', 'Weekend', 'Sat,Sun', 'Mon, Tue');
	ok(v.monthdays, '1 15 31', '!1');
	bad(v.monthdays, '0', '32', 'first', '1,15');
	ok(v.ipsetName, 'blocklist', 'vpn.hosts', '_x', 'a/b-c');
	bad(v.ipsetName, '1set', '-x', 'my set');
	ok(v.setMatch, 'blocklist', '!blocklist', 'blocklist dest', 'pair src,dst', 'pair src dest src');
	bad(v.setMatch, '', 'blocklist up', 'a src src src src');
	ok(v.setType, 'ip', 'src_ip', 'dest_net', 'dst_port', 'src_mac');
	bad(v.setType, 'set', 'src_set', 'host', 'src_');
});

test('helpers: fw4\'s file parsed, with whose modules are loaded; offered for zones and rules, the usual ones when the router didn\'t say', async () => {
	assert.deepEqual(parseHelpers(helpersReply), [
		{ name: 'ftp', description: 'FTP passive connection tracking', family: 'any', proto: 'tcp', port: '21', available: true },
		{ name: 'sip', description: 'SIP VoIP connection tracking', family: 'any', proto: 'udp', port: '5060', available: false },
	]);
	assert.equal(parseHelpers(null), undefined);
	// the old map isn't read as loaded modules
	assert.equal(parseHelpers({ ...helpersReply, modules: { nf_conntrack_ftp: true } })![0].available, false);
	const { form } = await withHelpers();
	assert.deepEqual(field(form, RULES, 0, 'helper')!.suggestions, [['ftp', 'FTP passive connection tracking (ftp)'], ['sip', 'SIP VoIP connection tracking (sip), module not loaded']]);
	// a zone's own helpers: with its automatic assignment off, or where it has some
	const lan = zoneRow(form, 'lan');
	assert.ok(!fields(form, ZONES, lan).includes('helper'));
	form.change(ZONES, 'auto_helper', '0', lan);
	assert.ok(fields(form, ZONES, lan).includes('helper'));
	form.change(ZONES, 'helper', ['sip'], lan);
	assert.match(rows(form, ZONES)[lan].hints.helper, /Helper sip's kernel module isn't loaded/);
	assert.equal(rows(form, ZONES)[lan].summary, 'lan · in accept, out accept, within accept · helpers sip');
	// a helper the router doesn't have makes fw4 skip the rule
	form.change(RULES, 'helper', '!tftp', 0);
	form.blur(RULES, 'helper', 0);
	assert.match(rows(form, RULES)[0].errors.helper, /no conntrack helper tftp: fw4 would skip this/);
	// without the router's list: fw4's usual helpers, nothing checked
	const plain = await loaded();
	assert.equal(field(plain.form, RULES, 0, 'helper')!.suggestions!.length, 12);
	plain.form.change(RULES, 'helper', 'tftp', 0);
	assert.equal(rows(plain.form, RULES)[0].errors.helper, undefined);
});

test('renaming a zone: the forwardings, forwards, rules, NAT rules and SNAT redirects naming it follow, as LuCI\'s renameZone does', async () => {
	// a forward with reflection zones (read-only here) and a NAT rule naming lan
	const fw = [...firewall.map(s => (s['.name'] === 'cfg0a3b4c' ? { ...s, reflection_zone: ['lan', 'guest'] } : s)),
		{ '.anonymous': true, '.type': 'nat', '.name': 'cfg0e5e6f', name: 'LAN out', src: 'lan', target: 'MASQUERADE' }];
	const { r, form } = await loaded(fw);
	const lan = zoneRow(form, 'lan');
	// typed a letter at a time, through another zone's name: only what followed lan moves on
	for (const name of ['', 'w', 'wa', 'wan', 'wan2', 'home']) form.change(ZONES, 'name', name, lan);
	assert.deepEqual(forwardsOf(form, 'home', 'dest'), ['wan']);
	assert.equal(rows(form, FORWARDS)[0].values.dest, 'home');
	assert.deepEqual(rows(form, FORWARDS)[0].values.reflection_zone, ['home', 'guest']);
	assert.equal(rows(form, NATS)[1].values.src, 'home');
	// wan's own references stayed
	assert.equal(rows(form, RULES)[0].values.src, 'wan');
	assert.deepEqual(forwardsOf(form, 'wan', 'src'), ['home', 'guest']);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [
		['set', 'cfg02dc81', 'name', 'home'], ['set', 'cfg05ad58', 'src', 'home'], ['set', 'cfg0a3b4c', 'dest', 'home'],
		['remove', 'cfg0a3b4c', 'reflection_zone'], ['list-add', 'cfg0a3b4c', 'reflection_zone', 'home'], ['list-add', 'cfg0a3b4c', 'reflection_zone', 'guest'],
		['set', 'cfg0b3b4c', 'dest', 'home'], ['set', 'cfg0e5e6f', 'src', 'home'], ['set', 'cfg0c3b4c', 'src', 'home'],
	]);
});

test('renaming a zone: not to another zone\'s name; fw3\'s SNAT redirects follow; interfaces naming it in the network config are said', async () => {
	const fw = firewall.map(s => (s['.name'] === 'cfg0c3b4c' ? { ...s, src: 'guest' } : s));
	const net = [...network, { '.anonymous': false, '.type': 'interface', '.name': 'tun', proto: '6in4', zone: 'guest' }];
	const { r, form } = await withHelpers(fw, net);
	const guest = zoneRow(form, 'guest');
	form.change(ZONES, 'name', 'lan', guest);
	assert.equal(await form.save(), false);
	assert.equal(rows(form, ZONES)[guest].errors.name, 'Another zone is called lan');
	form.change(ZONES, 'name', 'visitors', guest);
	assert.match(rows(form, ZONES)[guest].hints.name, /^tun names zone guest in the network config \(option zone\): change it there in LuCI/);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [['set', 'cfg04dc81', 'name', 'visitors'], ['set', 'cfg06ad58', 'src', 'visitors'], ['set', 'cfg0c3b4c', 'src', 'visitors']]);
});

test('ICMP types: with ICMP, checked as fw4 knows them, gone with it', async () => {
	const { r, form } = await loaded();
	assert.deepEqual(rows(form, RULES)[1].values.icmp_type, ['echo-request']);
	assert.equal(rows(form, RULES)[1].locked, undefined);
	form.change(RULES, 'icmp_type', ['echo-request', 'echo'], 1);
	form.blur(RULES, 'icmp_type', 1);
	assert.match(rows(form, RULES)[1].errors.icmp_type, /Not an ICMP type fw4 knows/);
	form.change(RULES, 'icmp_type', ['echo-request', '3/4'], 1);
	assert.equal(await form.save(), true);
	form.change(RULES, 'proto', 'tcp', 2);
	assert.ok(!fields(form, RULES, 2).includes('icmp_type'));
	form.change(RULES, 'dest_port', '22', 2);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [
		['remove', 'cfg0892bd', 'icmp_type'], ['list-add', 'cfg0892bd', 'icmp_type', 'echo-request'], ['list-add', 'cfg0892bd', 'icmp_type', '3/4'],
		['set', 'cfg0992bd', 'proto', 'tcp'], ['set', 'cfg0992bd', 'dest_port', '22'], ['remove', 'cfg0992bd', 'icmp_type'],
	]);
});

test('rule actions: a mark to set or XOR, a helper to assign from a zone (as fw4 needs them)', async () => {
	const { r, form } = await withHelpers();
	const row = form.add(RULES, { name: 'Mark VPN', dest_port: '51820' });
	form.change(RULES, 'target', 'MARK', row);
	assert.ok(fields(form, RULES, row).includes('set_xmark'));
	assert.equal(await form.save(), false);
	assert.equal(rows(form, RULES)[row].errors.set_mark, 'Give a mark to set, or one to XOR');
	form.change(RULES, 'set_mark', '0x1/0xff', row);
	form.change(RULES, 'set_xmark', '0x2', row);
	assert.match(rows(form, RULES)[row].errors.set_xmark, /Give one/);
	form.change(RULES, 'set_xmark', '', row);
	assert.equal(rows(form, RULES)[row].summary, 'mark 0x1/0xff on TCP and UDP port 51820 from wan to the router');
	const h = form.add(RULES, { name: 'FTP helper', src: '*', dest_port: '2121' });
	form.change(RULES, 'target', 'HELPER', h);
	assert.equal(await form.save(), false);
	assert.equal(rows(form, RULES)[h].errors.src, 'A helper is assigned to traffic from one zone');
	form.change(RULES, 'src', 'wan', h);
	assert.equal(rows(form, RULES)[h].errors.set_helper, 'Required');
	assert.deepEqual(field(form, RULES, h, 'set_helper')!.choices!.map(([c]) => c), ['ftp', 'sip']);
	form.change(RULES, 'set_helper', 'ftp', h);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall').filter(c => c[1] === 'cfg000001' || c[1] === 'cfg000002').filter(c => c[2] === 'target' || c[2]?.startsWith('set_')), [
		['set', 'cfg000001', 'target', 'MARK'], ['set', 'cfg000001', 'set_mark', '0x1/0xff'],
		['set', 'cfg000002', 'target', 'HELPER'], ['set', 'cfg000002', 'set_helper', 'ftp'],
	]);
	// back to accept: the mark goes with the action
	form.change(RULES, 'target', 'ACCEPT', rows(form, RULES).findIndex(x => x.values.name === 'Mark VPN'));
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall').slice(-2), [['set', 'cfg000001', 'target', 'ACCEPT'], ['remove', 'cfg000001', 'set_mark']]);
});

test('times and rate limits: checked as fw4 parses them; a burst needs a rate; month days fw4 ignores are said and can go', async () => {
	const fw = firewall.map(s => (s['.name'] === 'cfg0a3b4c' ? { ...s, monthdays: '1 15', weekdays: 'Mon Tue' } : s));
	const { r, form } = await loaded(fw);
	assert.equal(rows(form, FORWARDS)[0].locked, undefined);
	assert.match(field(form, FORWARDS, 0, 'monthdays')!.note!('1 15')!, /fw4 doesn't support days of the month/);
	assert.ok(!fields(form, FORWARDS, 1).includes('monthdays'));
	assert.ok(!fields(form, RULES, 0).includes('limit_burst'));
	form.change(RULES, 'start_time', '25:00', 0);
	form.blur(RULES, 'start_time', 0);
	assert.match(rows(form, RULES)[0].errors.start_time, /A time of day/);
	form.change(RULES, 'start_time', '08:00', 0);
	form.change(RULES, 'stop_time', '18:30', 0);
	form.change(RULES, 'weekdays', 'Mon Tue Wed Thu Fri', 0);
	form.change(RULES, 'limit', '10/minute', 0);
	form.change(RULES, 'limit_burst', '20', 0);
	assert.equal(rows(form, RULES)[0].summary, 'accept UDP port 68 from wan to the router · at most 10/minute (burst 20) · Mon Tue Wed Thu Fri, 08:00–18:30 · IPv4');
	form.change(FORWARDS, 'monthdays', '', 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [
		['remove', 'cfg0a3b4c', 'monthdays'],
		['set', 'cfg0792bd', 'limit', '10/minute'], ['set', 'cfg0792bd', 'limit_burst', '20'], ['set', 'cfg0792bd', 'weekdays', 'Mon Tue Wed Thu Fri'],
		['set', 'cfg0792bd', 'start_time', '08:00'], ['set', 'cfg0792bd', 'stop_time', '18:30'],
	]);
});

test('IP sets: a name, fields, a family for addresses, entries a value per field; rules and forwards match them; a set in use stays', async () => {
	const fw = [...firewall, {
		'.anonymous': true, '.type': 'ipset', '.name': 'cfg0f1a2b', name: 'blocklist', family: 'ipv4', match: ['src_net'], entry: ['198.51.100.0/24', '203.0.113.7'],
	}];
	const { r, form } = await loaded(fw);
	const SETS = FIREWALL.ipsets;
	assert.deepEqual(rows(form, SETS).map(x => [x.title, x.summary]), [['blocklist', 'src_net, IPv4 · 2 entries']]);
	assert.equal(field(form, SETS, 0, 'name')!.readOnly, true);
	// a new one
	const row = form.add(SETS);
	form.change(SETS, 'name', 'blocklist', row);
	assert.equal(await form.save(), false);
	assert.equal(rows(form, SETS)[row].errors.name, 'Another IP set is called blocklist');
	assert.equal(rows(form, SETS)[row].errors.match, 'Give the field(s) it matches (e.g. src_ip)');
	form.change(SETS, 'name', 'web', row);
	form.change(SETS, 'match', ['dest_ip', 'dest_port'], row);
	form.change(SETS, 'family', 'any', row);
	assert.match(rows(form, SETS)[row].errors.family, /Addresses and networks need IPv4 or IPv6/);
	form.change(SETS, 'family', 'ipv6', row);
	form.change(SETS, 'entry', ['192.0.2.1 443'], row);
	assert.match(rows(form, SETS)[row].errors.entry, /192\.0\.2\.1 isn't an IPv6 address/);
	form.change(SETS, 'entry', ['2001:db8::1'], row);
	assert.match(rows(form, SETS)[row].errors.entry, /give 2 values, between spaces/);
	form.change(SETS, 'entry', ['2001:db8::1 443'], row);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [
		['add', 'cfg000001', 'ipset'], ['set', 'cfg000001', 'name', 'web'], ['set', 'cfg000001', 'family', 'ipv6'],
		['remove', 'cfg000001', 'match'], ['list-add', 'cfg000001', 'match', 'dest_ip'], ['list-add', 'cfg000001', 'match', 'dest_port'],
		['remove', 'cfg000001', 'entry'], ['list-add', 'cfg000001', 'entry', '2001:db8::1 443'],
	]);
	// a rule matching a set: one the config has, ports with TCP or UDP
	assert.deepEqual(field(form, RULES, 0, 'ipset')!.suggestions!.map(([n]) => n), ['blocklist', 'web']);
	form.change(RULES, 'ipset', 'nosuch', 0);
	form.blur(RULES, 'ipset', 0);
	assert.match(rows(form, RULES)[0].errors.ipset, /There's no IP set nosuch/);
	form.change(RULES, 'ipset', 'web', 1);
	form.blur(RULES, 'ipset', 1);
	assert.equal(rows(form, RULES)[1].errors.ipset, 'Set web matches ports: the protocol needs TCP or UDP');
	form.change(RULES, 'ipset', '', 1);
	form.change(RULES, 'ipset', '!blocklist', 0);
	assert.equal(rows(form, RULES)[0].summary, 'accept UDP port 68 from wan to the router · set !blocklist · IPv4');
	assert.equal(await form.save(), true);
	// in use: it stays
	form.remove(SETS, 0);
	assert.equal(rows(form, SETS)[0].removeError, 'Can\'t be removed: rule “Allow-DHCP-Renew” matches it. Change or remove it first.');
});

test('IP sets: a size (no fewer than its entries) and a timeout; counters fw4 ignores show where set; nothing locks', async () => {
	const fw = [...firewall,
		{ '.anonymous': true, '.type': 'ipset', '.name': 'cfg0f1a2b', name: 'a', match: ['src_ip'], entry: ['192.0.2.1', '192.0.2.2'], timeout: '3600', counters: '1' },
		{ '.anonymous': true, '.type': 'ipset', '.name': 'cfg101a2b', name: 'b', match: ['src_ip'], storage: 'hash', hashsize: '1024' },
	];
	const { r, form } = await loaded(fw);
	const I = FIREWALL.ipsets;
	assert.equal(rows(form, I)[0].locked, undefined);
	assert.equal(rows(form, I)[1].locked, undefined);
	assert.deepEqual(fields(form, I, 0), ['name', 'comment', 'family', 'match', 'entry', 'loadfile', 'maxelem', 'timeout', 'counters', 'enabled']);
	assert.equal(rows(form, I)[0].summary, 'src_ip, IPv4 · 2 entries · entries expire after 1h 0m');
	form.change(I, 'timeout', '7200', 0);
	assert.match(rows(form, I)[0].hints.timeout, /Its own entries expire after this too/);
	form.change(I, 'maxelem', '1', 0);
	form.blur(I, 'maxelem', 0);
	assert.equal(rows(form, I)[0].errors.maxelem, 'It has 2 entries: nft refuses a set with more than its size');
	form.change(I, 'maxelem', '65536', 0);
	form.change(I, 'timeout', '-1', 0);
	form.blur(I, 'timeout', 0);
	assert.match(rows(form, I)[0].errors.timeout, /Seconds, 0 to 2147483/);
	form.change(I, 'timeout', '0', 0);
	form.change(I, 'counters', '', 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [['set', 'cfg0f1a2b', 'maxelem', '65536'], ['set', 'cfg0f1a2b', 'timeout', '0'], ['remove', 'cfg0f1a2b', 'counters']]);
});

// --- zones' devices, subnets, masquerading and logging; don't track and
// DSCP; custom rules (includes)

test('zones: devices, subnets, a family the sections naming it have, IPv6 and limited masquerading, logging', async () => {
	const { r, form } = await loaded();
	const g = zoneRow(form, 'guest');
	assert.deepEqual(fields(form, ZONES, g), ['name', 'network', 'input', 'output', 'forward', 'device', 'subnet', 'family', 'masq', 'masq6', 'mtu_fix', 'auto_helper', 'log', 'counter']);
	form.change(ZONES, 'device', ['tun+', '!tun9', 'tun 1'], g);
	form.blur(ZONES, 'device', g);
	assert.match(rows(form, ZONES)[g].errors.device, /A device's name/);
	form.change(ZONES, 'device', ['tun+', '!tun9'], g);
	form.change(ZONES, 'subnet', ['10.9.0.0/16', '!10.9.9.0/24'], g);
	form.change(ZONES, 'masq6', '1', g);
	assert.deepEqual(fields(form, ZONES, g).slice(9, 13), ['masq6', 'masq_src', 'masq_dest', 'masq_allow_invalid']);
	form.change(ZONES, 'masq_src', ['192.168.2.0/24'], g);
	form.change(ZONES, 'log', '1', g);
	form.change(ZONES, 'log_limit', '10/minute', g);
	assert.equal(rows(form, ZONES)[g].summary, 'guest · in reject, out accept, within reject · masquerading IPv6 · logging');
	// a forwarding names guest, a rule restricted to IPv4 does too
	form.change(RULES, 'src', 'guest', 0);
	form.change(ZONES, 'family', 'ipv6', g);
	form.blur(ZONES, 'family', g);
	assert.equal(rows(form, ZONES)[g].errors.family, 'Rule “Allow-DHCP-Renew” names this zone and is IPv4 only: fw4 would skip it');
	// (one off: fw4 leaves it out before it looks at the zone)
	form.change(RULES, 'enabled', '0', 0);
	form.change(ZONES, 'family', 'ipv4', g);
	form.change(ZONES, 'family', 'ipv6', g);
	form.blur(ZONES, 'family', g);
	assert.equal(rows(form, ZONES)[g].errors.family, undefined);
	form.change(RULES, 'enabled', '1', 0);
	form.change(ZONES, 'family', '', g);
	form.change(RULES, 'src', 'wan', 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [
		['remove', 'cfg04dc81', 'device'], ['list-add', 'cfg04dc81', 'device', 'tun+'], ['list-add', 'cfg04dc81', 'device', '!tun9'],
		['remove', 'cfg04dc81', 'subnet'], ['list-add', 'cfg04dc81', 'subnet', '10.9.0.0/16'], ['list-add', 'cfg04dc81', 'subnet', '!10.9.9.0/24'],
		['set', 'cfg04dc81', 'masq6', '1'], ['remove', 'cfg04dc81', 'masq_src'], ['list-add', 'cfg04dc81', 'masq_src', '192.168.2.0/24'],
		['set', 'cfg04dc81', 'log', '1'], ['set', 'cfg04dc81', 'log_limit', '10/minute'],
	]);
});

test('general settings: SYN-flood rate and burst, reject codes, flow offloading, packages\' includes; fw3\'s options show where set', async () => {
	const fw = firewall.map(s => (s['.type'] === 'defaults' ? { ...s, tcp_syncookies: '1' } : s));
	const { r, form } = await loaded(fw);
	assert.match(field(form, DEFAULTS, 0, 'tcp_syncookies')!.note!('1')!, /fw4 doesn't use this/);
	assert.equal(field(form, DEFAULTS, 0, 'flow_offloading')!.readOnly, undefined);
	form.change(DEFAULTS, 'synflood_rate', '!10/second');
	form.blur(DEFAULTS, 'synflood_rate');
	assert.match(rows(form, DEFAULTS)[0].errors.synflood_rate, /A rate/);
	form.change(DEFAULTS, 'synflood_rate', '50/second');
	form.change(DEFAULTS, 'tcp_reject_code', 'admin-prohibited');
	form.change(DEFAULTS, 'flow_offloading', '1');
	form.change(DEFAULTS, 'flow_offloading_hw', '1');
	form.change(DEFAULTS, 'tcp_syncookies', '');
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [
		['set', 'cfg01e63d', 'synflood_rate', '50/second'], ['set', 'cfg01e63d', 'tcp_reject_code', 'admin-prohibited'],
		['set', 'cfg01e63d', 'flow_offloading', '1'], ['set', 'cfg01e63d', 'flow_offloading_hw', '1'], ['remove', 'cfg01e63d', 'tcp_syncookies'],
	]);
});

test('rule actions: don\'t track from one zone, a DSCP class to set (as fw4 needs them)', async () => {
	const { r, form } = await loaded();
	// a rule from one MAC address isn't one that accepts everything
	const mac = form.add(RULES, { name: 'From the NAS', src: 'lan' });
	assert.match(rows(form, RULES)[mac].hints.dest_port, /this accepts all/);
	form.change(RULES, 'src_mac', ['00:11:22:33:44:55'], mac);
	assert.equal(rows(form, RULES)[mac].hints.dest_port, undefined);
	form.remove(RULES, mac);
	const row = form.add(RULES, { name: 'No track', proto: 'udp', dest_port: '53' });
	form.change(RULES, 'target', 'NOTRACK', row);
	form.change(RULES, 'src', '*', row);
	assert.equal(await form.save(), false);
	assert.equal(rows(form, RULES)[row].errors.src, 'Untracked traffic is chosen per zone: pick the zone it comes from');
	form.change(RULES, 'src', 'lan', row);
	assert.equal(rows(form, RULES)[row].summary, 'don\'t track UDP port 53 from lan to the router');
	const d = form.add(RULES, { name: 'Voice', src: 'lan', dest: 'wan', proto: 'udp' });
	form.change(RULES, 'target', 'DSCP', d);
	assert.ok(fields(form, RULES, d).includes('set_dscp'));
	assert.equal(await form.save(), false);
	assert.equal(rows(form, RULES)[d].errors.set_dscp, 'Required');
	form.change(RULES, 'set_dscp', 'ef', d);
	assert.equal(rows(form, RULES)[d].summary, 'DSCP ef on UDP from lan to wan');
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall').filter(c => c[2] === 'target' || c[2] === 'set_dscp'), [
		['set', 'cfg000001', 'target', 'NOTRACK'], ['set', 'cfg000002', 'target', 'DSCP'], ['set', 'cfg000002', 'set_dscp', 'ef'],
	]);
});

test('custom rules: nftables includes where fw4 has the chain, not from /etc/nftables.d; they follow a zone\'s rename and keep it', async () => {
	const fw = [...firewall,
		{ '.anonymous': true, '.type': 'include', '.name': 'cfg111111', type: 'nftables', path: '/etc/sewr/nftables/a.nft', position: 'chain-pre', chain: 'input_guest' },
		{ '.anonymous': true, '.type': 'include', '.name': 'cfg121111', path: '/etc/firewall.user' },
	];
	const { r, form } = await loaded(fw);
	const INC = FIREWALL.includes;
	assert.deepEqual(FIREWALL_TABS.at(-1)!.sections, [INC]);
	assert.deepEqual(rows(form, INC).map(x => [x.title, x.summary]), [
		['/etc/sewr/nftables/a.nft', 'at the start of chain input_guest'], ['/etc/firewall.user', 'a script run after the firewall starts'],
	]);
	// (fw4's abbreviation read as the position it means)
	assert.equal(rows(form, INC)[0].values.position, 'chain-prepend');
	assert.deepEqual(fields(form, INC, 0), ['type', 'path', 'position', 'chain', 'enabled']);
	assert.deepEqual(fields(form, INC, 1), ['type', 'path', 'fw4_compatible', 'enabled']);
	assert.ok(field(form, INC, 0, 'chain')!.suggestions!.some(([c]) => c === 'forward_guest'));
	// raw_prerouting has no place for rules at its start; a chain fw4 doesn't have
	form.change(INC, 'chain', 'raw_prerouting', 0);
	form.blur(INC, 'chain', 0);
	assert.equal(rows(form, INC)[0].errors.chain, 'fw4\'s ruleset has no chain raw_prerouting to put this at the start of: it would leave the include out');
	form.change(INC, 'chain', 'dstnat_wan', 0);
	assert.match(rows(form, INC)[0].hints.chain, /only while zone wan has port forwards/);
	form.change(INC, 'chain', 'input_guest', 0);
	// (a position that isn't in a chain takes the chain away)
	form.change(INC, 'position', 'table-append', 0);
	assert.ok(!fields(form, INC, 0).includes('chain'));
	form.change(INC, 'position', 'chain-prepend', 0);
	// fw3's file is said
	form.change(INC, 'fw4_compatible', '0', 1);
	assert.match(rows(form, INC)[1].hints.path, /iptables commands, which don't work with fw4/);
	// a new one: nftables, in input; not a file in /etc/nftables.d
	const row = form.add(INC, { path: '/etc/nftables.d/10-x.nft' });
	assert.equal(await form.save(), false);
	assert.match(rows(form, INC)[row].errors.path, /fw4 includes the files in \/etc\/nftables.d anyway/);
	form.change(INC, 'path', '/etc/sewr/nftables/b.nft', row);
	// it keeps the zone; the zone's rename: the include follows
	form.remove(ZONES, zoneRow(form, 'guest'));
	assert.match(rows(form, ZONES)[zoneRow(form, 'guest')].removeError!, /^Can't be removed: the custom rules in \/etc\/sewr\/nftables\/a.nft go into one of guest's chains\. Change or remove that include first\.$/);
	form.restore(ZONES, zoneRow(form, 'guest'));
	form.change(ZONES, 'name', 'visitors', zoneRow(form, 'guest'));
	assert.equal(rows(form, INC)[0].values.chain, 'input_visitors');
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall').filter(c => c[1].startsWith('cfg1') || c[2] === 'include' || c[1] === 'cfg000001'), [
		['set', 'cfg111111', 'chain', 'input_visitors'], ['set', 'cfg121111', 'fw4_compatible', '0'],
		['add', 'cfg000001', 'include'], ['set', 'cfg000001', 'type', 'nftables'], ['set', 'cfg000001', 'path', '/etc/sewr/nftables/b.nft'],
		['set', 'cfg000001', 'position', 'chain-append'], ['set', 'cfg000001', 'chain', 'input'],
	]);
});

// What the checks before applying and the Health page read of the page's
// sections (uci-forms' ALLOWED): a section with an option not there isn't
// compared, so an option that changes what a rule or zone matches stays
// out (a finding may be missed, never made up). Every field is in ALLOWED
// or here, so a new one is a choice made, not forgotten.
const UNREAD: Record<string, string[] | 'all'> = {
	defaults: 'all', nats: 'all', ipsets: 'all', includes: 'all',
	zones: ['device', 'subnet', 'family', 'masq6', 'masq_src', 'masq_dest', 'masq_allow_invalid', 'helper', 'custom_chains', 'extra_src', 'extra_dest', 'extra'],
	forwardings: ['family'],
	forwards: ['reflection_src', 'reflection_zone', 'src_ip', 'src_mac', 'src_port', 'src_dip', 'family', 'ipset', 'helper', 'mark', 'limit', 'limit_burst', 'weekdays',
		'monthdays', 'start_time', 'stop_time', 'start_date', 'stop_date', 'utc_time', 'extra'],
	rules: ['src_mac', 'device', 'direction', 'dscp', 'set_dscp', 'set_helper', 'set_mark', 'set_xmark', 'ipset', 'helper', 'mark', 'limit_burst', 'weekdays', 'monthdays',
		'start_time', 'stop_time', 'start_date', 'stop_date', 'utc_time', 'extra'],
	snats: [],
};
test('every field the Firewall page offers is one the checks read (uci-forms\' ALLOWED) or one they leave out on purpose', () => {
	for (const s of firewallSettings.sections) {
		const unread = UNREAD[s.id!];
		assert.ok(unread, `${s.id} is listed`);
		const type = 'type' in s ? s.type : 'defaults';
		if (unread === 'all') {
			assert.equal(ALLOWED[type], undefined, `${s.id}: the checks read none of it`);
			continue;
		}
		for (const f of allFields(s)) assert.ok(f.option in ALLOWED[type] !== unread.includes(f.option), `${s.id}.${f.option}: in ALLOWED or unread, not both`);
		for (const o of unread) assert.ok(allFields(s).some(f => f.option === o), `${s.id}.${o} is a field`);
	}
});

test('custom rules\' files: read where the router reads them; new text into a file of its own, which the include then names (staged, applied with rollback)', async () => {
	const fw = [...firewall,
		{ '.anonymous': true, '.type': 'include', '.name': 'cfg111111', type: 'nftables', path: '/etc/sewr/nftables/0123456789abcdef0123456789abcdef.nft', position: 'chain-append', chain: 'input' },
	];
	const { r, form } = await loaded(fw);
	const sent: unknown[] = [];
	r.override = c => (c.object !== 'sewr-firewall' ? undefined
		: c.method === 'include' ? { result: [0, c.params.path === '/etc/shadow' ? { refused: 'path' } : { text: 'tcp dport 22 accept\n', version: '20-0a0b0c0d', exists: true, max: 32768 }] }
		: c.method === 'write_include' ? (sent.push(c.params), { result: [0, { path: '/etc/sewr/nftables/fedcba9876543210fedcba9876543210.nft', version: '24-01020304' }] })
		: undefined);
	assert.deepEqual(await loadInclude(r.ubus, '/etc/sewr/nftables/0123456789abcdef0123456789abcdef.nft'), { text: 'tcp dport 22 accept\n', exists: true, max: 32768 });
	assert.equal((await loadInclude(r.ubus, '/etc/shadow')).refused, 'path');
	assert.equal(includeText('a\r\nb\n\n'), 'a\nb\n');
	assert.equal(includeTextError('ok\n\x01'), 'Line 2 has a control character (only tabs are taken)');
	const key = rows(form, FIREWALL.includes)[0].key;
	await assert.rejects(setIncludeText(r.ubus, form, key, 'x'.repeat(32768)), /Too long: at most 32 KiB/);
	// (its row gone once written: refused, nothing named)
	await assert.rejects(setIncludeText(r.ubus, form, 'nosuch', 'tcp dport 2222 accept'), /The include went while its file was written/);
	sent.length = 0;
	const path = await setIncludeText(r.ubus, form, key, 'tcp dport 2222 accept\r\n');
	assert.deepEqual(sent, [{ text: 'tcp dport 2222 accept\n' }]);
	assert.equal(path, '/etc/sewr/nftables/fedcba9876543210fedcba9876543210.nft');
	assert.equal(rows(form, FIREWALL.includes)[0].values.path, path);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('firewall'), [['set', 'cfg111111', 'path', path]]);
});
