// Firewall configs that preflight's zone and port forward checks are
// tested on twice: by preflight.test.ts (what preflight says of each) and
// by packages/sewr/tests/preflight-fw4.sh (ui/e2e/preflight-fw4.ts), which
// loads each into the dev container's fw4 and checks that every zone
// preflight takes as on fw4 keeps, and every pair of forwards preflight
// says conflict fw4 keeps both of, with rules for the same traffic
// (ui/e2e/preflight-fw4.ts says all it checks).
//
// Every forward is named as its section (the check finds fw4's rules by
// name). The network is the dev container's: lan static 192.168.1.1/24.

import type { Preflight } from '../../src/preflight.ts';
import type { UciSection } from '../../src/client.ts';

export type Opts = Record<string, string | string[] | null>; // null: not set
export type Sec = [type: string, name: string, opts?: Opts];

export const FW4_NETWORK: Sec[] = [
	['interface', 'loopback', { device: 'lo', proto: 'static', ipaddr: '127.0.0.1', netmask: '255.0.0.0' }],
	['device', 'cfg030f15', { name: 'br-lan', type: 'bridge', ports: ['eth0'] }],
	['interface', 'lan', { device: 'br-lan', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' }],
	['interface', 'wan', { device: 'eth1', proto: 'dhcp' }],
	['interface', 'wan6', { device: 'eth1', proto: 'dhcpv6' }],
];

// 25.12's default zones and forwarding
export const FW4_ZONES: Sec[] = [
	['defaults', 'cfg01e63d', { input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }],
	['zone', 'cfg02dc81', { name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' }],
	['zone', 'cfg03dc81', { name: 'wan', network: ['wan', 'wan6'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', masq: '1', mtu_fix: '1' }],
	['forwarding', 'cfg04ad58', { src: 'lan', dest: 'wan' }],
];

export interface Fw4Case {
	name: string;
	firewall: Sec[];
	conflicts: [string, string][]; // the forward pairs preflight says conflict, first one first
}

// a port forward from wan to lan, TCP 8080 to 192.168.1.20
export const fwd = (name: string, o: Opts = {}): Sec =>
	['redirect', name, Object.fromEntries(Object.entries({ target: 'DNAT', src: 'wan', proto: 'tcp', src_dport: '8080', dest: 'lan', dest_ip: '192.168.1.20', ...o, name })
		.filter(([, v]) => v !== null))];
// the default zones with options changed, and more sections after them
const zones = (set: Record<string, Opts> = {}, more: Sec[] = []): Sec[] =>
	[...FW4_ZONES.map(([t, n, o = {}]): Sec => [t, n, set[n] ? { ...o, ...set[n] } : o]), ...more];
// a pair of forwards, a and b
const pair = (name: string, a: Opts, b: Opts = a, conflict = false, set: Record<string, Opts> = {}, more: Sec[] = []): Fw4Case =>
	({ name, firewall: zones(set, [...more, fwd('fa', a), fwd('fb', { dest_ip: '192.168.1.21', ...b })]), conflicts: conflict ? [['fa', 'fb']] : [] });

export const FW4_CASES: Fw4Case[] = [
	// in the forms the Firewall page writes: compared
	pair('the same port', { proto: 'tcp udp', reflection: '1', enabled: '1' }, undefined, true),
	pair('TCP and UDP', { proto: 'tcp' }, { proto: 'udp' }),
	pair('port ranges that overlap', { src_dport: '8000-8010', dest_port: '9000-9010', reflection: '0' }, { src_dport: '8005' }, true),
	pair('no dest, an address', { dest: null }, undefined, true),
	pair('IPv4 and IPv6 by their addresses', { dest_ip: '192.168.1.30' }, { dest_ip: 'fd00::30' }),
	pair('IPv6 both', { dest_ip: 'fd00::30' }, { dest_ip: 'fd00::31' }, true),
	pair('one off', { enabled: '0' }),
	pair('from a zone the page made', { src: 'iot' }, { src: 'iot' }, true, {}, [['zone', 'cfg09dc81', { name: 'iot', network: ['lan'], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }]]),
	// forms the page writes but no check reads whole (a rate limit, times,
	// a mark, a negated port): not compared
	pair('a negated external port on both', { src_dport: '!8080' }),
	pair('a negated external port and 8080', { src_dport: '!8080' }, { src_dport: '8080' }),
	pair('a rate limit on the first', { limit: '10/minute', limit_burst: '5' }),
	pair('a rate limit on the second', {}, { limit: '10/minute' }),
	pair('the page\'s time and mark options', { weekdays: 'Mon Tue', start_time: '08:00', stop_time: '18:00', start_date: '2026-01-01', utc_time: '0', mark: '0x10' }),
	pair('weekdays and all but them', { weekdays: '!Sat' }, { weekdays: 'Sat' }),
	// logging and counting, as the page writes them: compared (they change
	// no verdict; a rate limit on the log is a rule of its own that only logs)
	pair('log and log_limit on the first', { log: '1', log_limit: '10/minute' }, {}, true),
	pair('counter off on both', { counter: '0' }, undefined, true),
	pair('zone wan with log and log_limit', {}, {}, true, { cfg03dc81: { log: '1', log_limit: '10/minute', counter: '0' } }),
	// forms LuCI or a hand edit writes: not compared
	pair('protocols as a list', { proto: ['tcp', 'udp'] }),
	pair('reflection_zone lan', { reflection_zone: ['lan'] }),
	pair('dest *', { dest: '*' }),
	pair('dest empty', { dest: '' }),
	pair('MACs', { src_mac: ['00:00:5e:00:53:09'] }),
	pair('an option sewr doesn\'t write', { no_such_option: '1' }),
	pair('src_dip the same', { src_dip: '203.0.113.2' }),
	pair('family ipv4', {}, { family: 'ipv4' }),
	pair('a second forward of family any, no address', {}, { family: 'any', dest_ip: null }),
	pair('family any and IPv6', { family: 'any', dest_ip: null }, { family: 'ipv6', dest_ip: 'fd00::30' }),

	pair('limit_burst without a limit', { limit_burst: '5' }, {}),
	pair('monthdays inf', { monthdays: 'inf' }),
	pair('src " wan"', { src: ' wan' }),
	pair('dest_ip negated', { dest_ip: '!192.168.1.20' }),
	pair('src_port abc', { src_port: 'abc' }),
	pair('src_dport 70000', { src_dport: '70000' }),
	pair('no external port on both, internal ports 80 and 443', { src_dport: null, dest_port: '80' }, { src_dport: null, dest_port: '443' }),
	pair('no external nor internal port on both', { src_dport: null }),
	// zones in forms the page doesn't write: their forwards not compared
	pair('zone wan log 0x1', {}, {}, false, { cfg03dc81: { log: '0x1' } }),
	pair('zone wan log_limit 10/Minute', {}, {}, false, { cfg03dc81: { log: '1', log_limit: '10/Minute' } }),
	pair('zone wan input empty (fw4 keeps it)', {}, {}, false, { cfg03dc81: { input: '' } }),
	pair('zone wan input bogus', {}, {}, false, { cfg03dc81: { input: 'bogus' } }),
	pair('zone wan subnet /+24', {}, {}, false, { cfg03dc81: { subnet: ['203.0.113.0/+24'] } }),
	pair('zone wan subnet /33', {}, {}, false, { cfg03dc81: { subnet: ['203.0.113.0/33'] } }),
	pair('zone wan subnet /024', {}, {}, false, { cfg03dc81: { subnet: ['203.0.113.0/024'] } }),
	pair('zone wan IPv6 by its subnets', { dest_ip: 'fd00::30' }, { dest_ip: 'fd00::31' }, false, { cfg03dc81: { subnet: ['fd00:1::/64'] } }),
	pair('zone wan family ipv4', {}, {}, false, { cfg03dc81: { family: 'ipv4' } }),
	pair('zone wan with a helper', {}, {}, false, { cfg03dc81: { helper: ['ftp'] } }),
	pair('no dest, zone lan IPv6', { dest: null }, undefined, false, { cfg02dc81: { family: 'ipv6' } }),
	pair('two zones named wan, the first IPv6', {}, {}, false, { cfg03dc81: { family: 'ipv6' } }, [['zone', 'cfg09dc81', { name: 'wan', network: ['wan'] }]]),
	{ name: 'wan IPv4 only, wan6 in an IPv6 zone', firewall: zones({ cfg03dc81: { family: 'ipv4' } }, [['zone', 'cfg09dc81', { name: 'w6', network: ['wan6'], family: 'ipv6', input: 'DROP' }]]), conflicts: [] },
	{ name: 'a zone of a family its subnets contradict', firewall: zones({}, [['zone', 'cfg09dc81', { name: 'iot', network: ['lan'], family: 'ipv4', subnet: ['fd00:1::/64'] }]]), conflicts: [] },
	{ name: 'a zone named 1iot', firewall: zones({}, [['zone', 'cfg09dc81', { name: '1iot', network: ['lan'] }]]), conflicts: [] },
	{ name: 'a zone with a long name', firewall: zones({}, [['zone', 'cfg09dc81', { name: 'a_rather_long_zone_name', network: ['lan'] }]]), conflicts: [] },
];

// what preflight looks at for a case: the network and the case's firewall
// staged, nothing committed in the firewall (so all it says is new)
export function fw4Preflight(firewall: Sec[]): Preflight {
	const of = (list: Sec[]) => Object.fromEntries(list.map(([t, n, o = {}], i) =>
		[n, { '.type': t, '.name': n, '.anonymous': /^cfg[0-9a-f]{6}$/.test(n), '.index': i, ...o } as UciSection]));
	return { staged: { network: of(FW4_NETWORK), firewall: of(firewall) }, committed: { network: of(FW4_NETWORK), firewall: {} }, changes: {} };
}
