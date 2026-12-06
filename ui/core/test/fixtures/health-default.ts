// OpenWrt 25.12's default configs on a router with a WAN port and two
// radios, as `uci get` (and sewr committed) gives them: the dev container's
// network, DHCP, firewall, dropbear, uhttpd and system configs (25.12.5),
// with the WAN interfaces config_generate adds on a router with two
// ports, and the wireless config wifi-scripts' detection writes (radios
// on, no country, networks off). The Health page finds nothing in them.

import type { UciSection } from '../../src/client.ts';
import type { PreflightConfigs } from '../../src/preflight.ts';

export type Opts = Record<string, string | string[]>;
export type Sec = [type: string, name: string, opts?: Opts];

export const DEFAULT: Record<string, Sec[]> = {
	network: [
		['interface', 'loopback', { device: 'lo', proto: 'static', ipaddr: ['127.0.0.1/8'] }],
		['globals', 'globals', { ula_prefix: 'fd9f:5a76:6ffd::/48' }],
		['device', 'cfg030f15', { name: 'br-lan', type: 'bridge', ports: ['eth0'] }],
		['interface', 'lan', { device: 'br-lan', proto: 'static', ipaddr: ['192.168.1.1/24'], ip6assign: '60' }],
		['interface', 'wan', { device: 'eth1', proto: 'dhcp' }],
		['interface', 'wan6', { device: 'eth1', proto: 'dhcpv6' }],
	],
	dhcp: [
		['dnsmasq', 'cfg01411c', {
			domainneeded: '1', boguspriv: '1', filterwin2k: '0', localise_queries: '1', rebind_protection: '1', rebind_localhost: '1', local: '/lan/', domain: 'lan',
			expandhosts: '1', nonegcache: '0', cachesize: '1000', authoritative: '1', readethers: '1', leasefile: '/tmp/dhcp.leases',
			resolvfile: '/tmp/resolv.conf.d/resolv.conf.auto', nonwildcard: '1', localservice: '1', ednspacket_max: '1232', filter_aaaa: '0', filter_a: '0',
		}],
		['dhcp', 'lan', { interface: 'lan', start: '100', limit: '150', leasetime: '12h', dhcpv4: 'server', dhcpv6: 'server', ra: 'server', ra_slaac: '1', ra_flags: ['managed-config', 'other-config'] }],
		['dhcp', 'wan', { interface: 'wan', ignore: '1' }],
		['odhcpd', 'odhcpd', { maindhcp: '0', leasefile: '/tmp/odhcpd.leases', leasetrigger: '/usr/sbin/odhcpd-update', loglevel: '4', piodir: '/tmp/odhcpd-piodir', hostsdir: '/tmp/hosts' }],
	],
	firewall: [
		['defaults', 'cfg01e63d', { syn_flood: '1', input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }],
		['zone', 'cfg02dc81', { name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' }],
		['zone', 'cfg03dc81', { name: 'wan', network: ['wan', 'wan6'], input: 'REJECT', output: 'ACCEPT', forward: 'DROP', masq: '1', mtu_fix: '1' }],
		['forwarding', 'cfg04ad58', { src: 'lan', dest: 'wan' }],
		['rule', 'cfg0592bd', { name: 'Allow-DHCP-Renew', src: 'wan', proto: 'udp', dest_port: '68', target: 'ACCEPT', family: 'ipv4' }],
		['rule', 'cfg0692bd', { name: 'Allow-Ping', src: 'wan', proto: 'icmp', icmp_type: 'echo-request', family: 'ipv4', target: 'ACCEPT' }],
		['rule', 'cfg0792bd', { name: 'Allow-IGMP', src: 'wan', proto: 'igmp', family: 'ipv4', target: 'ACCEPT' }],
		['rule', 'cfg0892bd', { name: 'Allow-DHCPv6', src: 'wan', proto: 'udp', dest_port: '546', family: 'ipv6', target: 'ACCEPT' }],
		['rule', 'cfg0992bd', { name: 'Allow-MLD', src: 'wan', proto: 'icmp', src_ip: 'fe80::/10', icmp_type: ['130/0', '131/0', '132/0', '143/0'], family: 'ipv6', target: 'ACCEPT' }],
		['rule', 'cfg0a92bd', {
			name: 'Allow-ICMPv6-Input', src: 'wan', proto: 'icmp', icmp_type: ['echo-request', 'echo-reply', 'destination-unreachable', 'packet-too-big', 'time-exceeded', 'bad-header',
				'unknown-header-type', 'router-solicitation', 'neighbour-solicitation', 'router-advertisement', 'neighbour-advertisement'], limit: '1000/sec', family: 'ipv6', target: 'ACCEPT',
		}],
		['rule', 'cfg0b92bd', {
			name: 'Allow-ICMPv6-Forward', src: 'wan', dest: '*', proto: 'icmp', icmp_type: ['echo-request', 'echo-reply', 'destination-unreachable', 'packet-too-big', 'time-exceeded',
				'bad-header', 'unknown-header-type'], limit: '1000/sec', family: 'ipv6', target: 'ACCEPT',
		}],
		['rule', 'cfg0c92bd', { name: 'Allow-IPSec-ESP', src: 'wan', dest: 'lan', proto: 'esp', target: 'ACCEPT' }],
		['rule', 'cfg0d92bd', { name: 'Allow-ISAKMP', src: 'wan', dest: 'lan', dest_port: '500', proto: 'udp', target: 'ACCEPT' }],
	],
	wireless: [
		['wifi-device', 'radio0', { type: 'mac80211', path: 'platform/soc/a000000.wifi', band: '5g', channel: '36', htmode: 'VHT80' }],
		['wifi-iface', 'default_radio0', { device: 'radio0', network: 'lan', mode: 'ap', ssid: 'OpenWrt', encryption: 'none', disabled: '1' }],
		['wifi-device', 'radio1', { type: 'mac80211', path: 'platform/soc/a800000.wifi', band: '2g', channel: '1', htmode: 'HT20' }],
		['wifi-iface', 'default_radio1', { device: 'radio1', network: 'lan', mode: 'ap', ssid: 'OpenWrt', encryption: 'none', disabled: '1' }],
	],
	dropbear: [
		['dropbear', 'main', { enable: '1', PasswordAuth: 'on', RootPasswordAuth: 'on', Port: '22' }],
	],
	uhttpd: [
		['uhttpd', 'main', {
			listen_http: ['0.0.0.0:80', '[::]:80'], listen_https: ['0.0.0.0:443', '[::]:443'], redirect_https: '0', home: '/www', rfc1918_filter: '1', max_requests: '3',
			max_connections: '100', cert: '/etc/uhttpd.crt', key: '/etc/uhttpd.key', cgi_prefix: '/cgi-bin', lua_prefix: ['/cgi-bin/luci=/usr/lib/lua/luci/sgi/uhttpd.lua'],
			script_timeout: '60', network_timeout: '30', http_keepalive: '20', tcp_keepalive: '1', ubus_prefix: '/ubus',
		}],
		['cert', 'defaults', { days: '397', key_type: 'ec', bits: '2048', ec_curve: 'P-256', country: 'ZZ', state: 'Somewhere', location: 'Unknown', commonname: 'OpenWrt' }],
	],
	system: [
		['system', 'cfg01e48a', { hostname: 'OpenWrt', timezone: 'GMT0', zonename: 'UTC', ttylogin: '0', log_size: '128', urandom_seed: '0' }],
		['timeserver', 'ntp', { enabled: '1', enable_server: '0', server: ['0.openwrt.pool.ntp.org', '1.openwrt.pool.ntp.org', '2.openwrt.pool.ntp.org', '3.openwrt.pool.ntp.org'] }],
	],
};

// a config's sections as uci get gives them (null: an option left out)
export const asConfig = (list: Sec[]): Record<string, UciSection> => Object.fromEntries(list.map(([t, n, o = {}], i) =>
	[n, { '.type': t, '.name': n, '.anonymous': /^cfg[0-9a-f]{6}$/.test(n), '.index': i, ...o } as UciSection]));

// the configs, with some changed: a section's options set (null: removed),
// or sections added at the end
export function configs(set: Record<string, Record<string, Record<string, string | string[] | null>>> = {}, more: Record<string, Sec[]> = {}): PreflightConfigs {
	return Object.fromEntries(Object.entries(DEFAULT).map(([c, list]) => [c, asConfig([...list, ...more[c] ?? []]
		.map(([t, n, o = {}]): Sec => [t, n, Object.fromEntries(Object.entries({ ...o, ...set[c]?.[n] }).filter(([, v]) => v !== null)) as Opts]))]));
}
