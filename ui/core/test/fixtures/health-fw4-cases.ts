// Configs the Health page's firewall checks (health-checks.ts'
// firewallClaims) are tested on twice: by health-checks.test.ts (what
// the page says of each) and by packages/sewr/tests/preflight-fw4.sh
// (e2e/health-fw4.ts), which loads each firewall config into the dev
// container's fw4 and checks every claim against what fw4 makes of it:
// the zone's input policy, the rule's chain, target, protocol and ports,
// and that nothing fw4 has before it rejects, drops or redirects the port.
//
// Every rule added is named as its section (the check finds fw4's rules
// by name). The other configs are 25.12's defaults (fixtures/health-default.ts).

import type { PreflightConfigs } from '../../src/preflight.ts';
import { configs, type Sec } from './health-default.ts';

export interface HealthFw4Case {
	name: string;
	configs: PreflightConfigs;
	ids: string[]; // the firewall findings the page has (wan-*, guest-*)
}

// a rule named as its section
const rule = (name: string, o: Record<string, string | string[]>): Sec => ['rule', name, { name, target: 'ACCEPT', ...o }];
const fw = (name: string, rules: Sec[], ids: string[], set: Parameters<typeof configs>[0] = {}, more: Record<string, Sec[]> = {}): HealthFw4Case =>
	({ name, configs: configs(set, { ...more, firewall: [...rules, ...more.firewall ?? []] }), ids });

const GUEST: Record<string, Sec[]> = {
	network: [['interface', 'guest', { device: 'br-guest', proto: 'static', ipaddr: '192.168.3.1', netmask: '255.255.255.0' }]],
	firewall: [['zone', 'cfg0edc81', { name: 'guest', network: ['guest'], input: 'ACCEPT', output: 'ACCEPT', forward: 'REJECT' }]],
};
const dns = rule('cfg1092bd', { src: 'guest', dest_port: '53' });
const dhcp = rule('cfg1192bd', { src: 'guest', proto: 'udp', dest_port: '67-68', family: 'ipv4' });

export const HEALTH_FW4_CASES: HealthFw4Case[] = [
	fw('25.12\'s defaults', [], []),
	fw('zone wan input ACCEPT', [], ['wan-input:cfg03dc81'], { firewall: { cfg03dc81: { input: 'ACCEPT' } } }),
	fw('zone wan input accept (a form sewr doesn\'t write)', [], [], { firewall: { cfg03dc81: { input: 'accept' } } }),
	fw('zone wan forward ACCEPT (only wan to wan)', [], [], { firewall: { cfg03dc81: { forward: 'ACCEPT' } } }),
	fw('zone wan input ACCEPT, wan in zone lan too', [], [], { firewall: { cfg03dc81: { input: 'ACCEPT' }, cfg02dc81: { network: ['lan', 'wan'] } } }),
	fw('zone wan input ACCEPT, zone lan first with a network on wan\'s device', [], [], { firewall: { cfg03dc81: { input: 'ACCEPT' }, cfg02dc81: { network: ['lan', 'modem'] } } },
		{ network: [['interface', 'modem', { device: 'eth1', proto: 'static', ipaddr: '192.168.100.2/24' }]] }),
	fw('SSH open, TCP', [rule('cfg0e92bd', { src: 'wan', proto: 'tcp', dest_port: '22' })], ['wan-open:cfg0e92bd:cfg03dc81']),
	fw('SSH open, TCP and UDP (unset)', [rule('cfg0e92bd', { src: 'wan', dest_port: '22' })], ['wan-open:cfg0e92bd:cfg03dc81']),
	fw('SSH and HTTPS open, a list', [rule('cfg0e92bd', { src: 'wan', proto: 'tcp', dest_port: ['22', '443'] })], ['wan-open:cfg0e92bd:cfg03dc81']),
	fw('a range over SSH and HTTP', [rule('cfg0e92bd', { src: 'wan', proto: 'tcp udp', dest_port: '20-100' })], ['wan-open:cfg0e92bd:cfg03dc81']),
	fw('every TCP port', [rule('cfg0e92bd', { src: 'wan', proto: 'tcp' })], ['wan-open:cfg0e92bd:cfg03dc81']),
	fw('proto all with a port (fw4: every port)', [rule('cfg0e92bd', { src: 'wan', proto: 'all', dest_port: '22' })], ['wan-open:cfg0e92bd:cfg03dc81']),
	fw('HTTP from any zone', [rule('cfg0e92bd', { src: '*', proto: 'tcp', dest_port: '80' })], ['wan-open:cfg0e92bd:cfg03dc81']),
	fw('SSH over IPv6 only', [rule('cfg0e92bd', { src: 'wan', proto: 'tcp', dest_port: '22', family: 'ipv6' })], ['wan-open:cfg0e92bd:cfg03dc81']),
	fw('SSH on 2222', [rule('cfg0e92bd', { src: 'wan', proto: 'tcp', dest_port: '2222' })], ['wan-open:cfg0e92bd:cfg03dc81'], { dropbear: { main: { Port: '2222' } } }),
	fw('SSH open, a reject before it from one address', [rule('cfg0e92bd', { src: 'wan', proto: 'tcp', dest_port: '22', target: 'REJECT', src_ip: '198.51.100.7' }),
		rule('cfg0f92bd', { src: 'wan', proto: 'tcp', dest_port: '22' })], []),
	fw('SSH open, a drop from any zone after it', [rule('cfg0e92bd', { src: 'wan', proto: 'tcp', dest_port: '22' }), rule('cfg0f92bd', { src: '*', proto: 'tcp', dest_port: '1-1024', target: 'DROP' })], []),
	fw('SSH open, a reject from wan after it', [rule('cfg0e92bd', { src: 'wan', proto: 'tcp', dest_port: '22' }), rule('cfg0f92bd', { src: 'wan', proto: 'tcp', dest_port: '22', target: 'REJECT' })],
		['wan-open:cfg0e92bd:cfg03dc81']),
	fw('SSH open, a port forward of 22 from wan', [rule('cfg0e92bd', { src: 'wan', proto: 'tcp', dest_port: '22' }),
		['redirect', 'cfg113b4c', { name: 'cfg113b4c', src: 'wan', proto: 'tcp', src_dport: '22', dest: 'lan', dest_ip: '192.168.1.20', target: 'DNAT' }]], []),
	fw('SSH open from one address', [rule('cfg0e92bd', { src: 'wan', proto: 'tcp', dest_port: '22', src_ip: '198.51.100.0/24' })], []),
	fw('SSH open with a limit', [rule('cfg0e92bd', { src: 'wan', proto: 'tcp', dest_port: '22', limit: '10/minute' })], []),
	fw('SSH open, off', [rule('cfg0e92bd', { src: 'wan', proto: 'tcp', dest_port: '22', enabled: '0' })], []),
	fw('SSH forwarded (a dest)', [rule('cfg0e92bd', { src: 'wan', dest: 'lan', proto: 'tcp', dest_port: '22' })], []),
	fw('SSH open, SSH bound to lan', [rule('cfg0e92bd', { src: 'wan', proto: 'tcp', dest_port: '22' })], [], { dropbear: { main: { Interface: 'lan' } } }),
	fw('a guest zone, DHCP and DNS rules, input ACCEPT', [dns, dhcp], ['guest-input:cfg0edc81'], {}, GUEST),
	fw('a guest zone, DNS over UDP only', [rule('cfg1092bd', { src: 'guest', proto: 'udp', dest_port: '53' }), dhcp], [], {}, GUEST),
	fw('a guest zone, input REJECT', [dns, dhcp], [], { firewall: { cfg0edc81: { input: 'REJECT' } } }, GUEST),
];
