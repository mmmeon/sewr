// The forms sewr's own pages write, by section type: what the checks
// before applying (preflight.ts) and the Health page (health-checks.ts)
// take as read. Internal to core (not in index.ts).
//
// A check compares a section only when every option it has is one sewr's
// own pages write (firewall.ts, dhcp.ts, interfaces.ts, wireless.ts), in
// a form the page writes, or one OpenWrt 25.12's default configs have;
// options no check reads may have any value. A section edited elsewhere
// (LuCI, by hand) in other forms isn't compared, nor is what depends on
// it: a finding may be missed, never made up. That a section is there at
// all counts whatever its forms (a zone or an interface named). What
// preflight says of firewall configs is checked against fw4 itself
// (packages/sewr/tests/preflight-fw4.sh).

import type { UciSection, UciValue } from './client.ts';
import { SectionTitle, sectionTitle } from './format-value.ts';
import { isIPv4, isIPv6, maskToPrefix, prefixLength } from './ip.ts';
import { BRIDGE_OPTIONS, DEVICE_OPTIONS, LINK_OPTIONS, PORT_OPTIONS } from './protocols.ts';

// configs as `uci get` gives them: sections by name; a config that couldn't
// be read is missing, and the checks that need it are left out
export type PreflightConfigs = Record<string, Record<string, UciSection> | undefined>;
type Sections = Record<string, UciSection> | undefined;

// in the config's order
export const byIndex = (a: UciSection, b: UciSection) => (a['.index'] ?? 0) - (b['.index'] ?? 0);

export type Form = (v: UciValue) => boolean;
export const one = (test: (s: string) => boolean): Form => v => typeof v === 'string' && test(v);
// a list as the pages write one (or a single value)
export const many = (test: (s: string) => boolean): Form => v => (Array.isArray(v) ? v.length > 0 && v.every(test) : typeof v === 'string' && v.split(' ').every(test));
export const oneOf = (...values: string[]) => one(s => values.includes(s));
export const any: Form = () => true;
export const flag = oneOf('0', '1');
export const word = one(s => /^[A-Za-z0-9_.-]+$/.test(s));
const words = many(s => /^[A-Za-z0-9_.-]+$/.test(s));
const number = one(s => /^[1-9][0-9]{0,9}$/.test(s));
// the Firewall page's zone names (its zoneName); policies as its selects write them
const zoneName = (s: string) => /^[a-zA-Z_][a-zA-Z0-9_]+$/.test(s);
const policy = oneOf('ACCEPT', 'REJECT', 'DROP');
// a rate as fw4's parse_limit reads it (a unit in lower case)
const rate = one(s => /^[1-9][0-9]*\/(s|sec|second|m|min|minute|h|hour|d|day)$/.test(s));
// a port or a range (the page's onePortMatch without its ! for all but)
export const isPort = (s: string) => {
	const m = s.match(/^([0-9]{1,5})(?:-([0-9]{1,5}))?$/);
	return !!m && Number(m[1]) >= 1 && Number(m[2] ?? m[1]) <= 65535 && Number(m[1]) <= Number(m[2] ?? m[1]);
};
const address = (s: string) => isIPv4(s) || isIPv6(s);
const cidr = (s: string) => {
	const [a, len, more] = s.split('/');
	return more === undefined && address(a) && (len === undefined || (/^[0-9]{1,3}$/.test(len) && Number(len) <= (isIPv4(a) ? 32 : 128)));
};
// IPv4 as netifd takes it: a netmask with its ones contiguous or a
// prefix length (no leading zero: netifd's strtoul would read it as octal)
const mask4 = (s: string) => maskToPrefix(s) !== undefined || prefixLength(s, 32) !== undefined;
const netmask = one(mask4);
// an interface's IPv4 address, with a /prefix or /netmask (netifd takes no
// IPv6 one in ipaddr: the interface gets none of them)
const address4 = (s: string) => { const [a, m, more] = s.split('/'); return more === undefined && isIPv4(a) && (m === undefined || mask4(m)); };
const mac = (s: string) => /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(s);

export const ALLOWED: Record<string, Record<string, Form>> = {
	// the Firewall page's zones (helpers aren't read here, nor what else
	// takes traffic into a zone or changes its masquerading: devices,
	// subnets, a family, IPv6 and limited masquerading); 25.12's lan and
	// wan. Logging and counting change no verdict.
	zone: {
		name: one(zoneName), network: words, input: policy, output: policy, forward: policy, masq: flag, mtu_fix: flag, auto_helper: flag,
		log: one(s => /^[0-3]$/.test(s)), log_limit: rate, counter: flag,
	},
	// its port forwards, their plain values: protocol, zones, port, address,
	// loopback, on, logging and counting (rate limits, times, marks, sets,
	// helpers, source matches and a ! before a port aren't read here)
	redirect: {
		name: any, proto: oneOf('tcp udp', 'tcp', 'udp'), src: one(zoneName), src_dport: one(isPort), dest: one(zoneName), dest_ip: one(address),
		dest_port: one(isPort), reflection: flag, enabled: flag, target: oneOf('DNAT'), log: flag, log_limit: rate, counter: flag,
	},
	// its traffic rules (what names a zone), and 25.12's
	rule: {
		name: any, proto: many(s => ['tcp', 'udp', 'icmp', 'igmp', 'esp', 'all'].includes(s)), src: one(s => s === '*' || zoneName(s)), dest: one(s => s === '*' || zoneName(s)),
		src_ip: many(cidr), dest_ip: many(cidr), src_port: many(isPort), dest_port: many(isPort), icmp_type: many(s => /^([a-z-]+|[0-9]{1,3}(\/[0-9]{1,3})?)$/.test(s)),
		family: oneOf('ipv4', 'ipv6'), target: oneOf('ACCEPT', 'REJECT', 'DROP'), enabled: flag, limit: rate,
		log: flag, log_limit: rate, counter: flag,
	},
	forwarding: { src: one(zoneName), dest: one(zoneName), enabled: flag },
	// the DHCP page's servers (a start as a number); 25.12's dhcpv4
	dhcp: Object.fromEntries([
		['interface', word], ['start', number], ['limit', number], ['ignore', flag], ['dhcpv4', oneOf('server', 'disabled')], ['dynamicdhcp', flag], ['force', flag], ['netmask', one(s => maskToPrefix(s) !== undefined)],
		['instance', word], ['ipv6_only_preferred', any],
		...['leasetime', 'dhcpv6', 'ra', 'ra_slaac', 'ra_flags', 'ra_default', 'ra_preference', 'dhcpv6_pd_preferred', 'ra_pref64', 'ra_maxinterval', 'ra_mininterval',
			'ra_reachabletime', 'ra_retranstime', 'ra_lifetime', 'ra_mtu', 'ra_hoplimit', 'max_preferred_lifetime', 'max_valid_lifetime', 'dhcpv6_pd', 'dhcpv6_pd_min_len',
			'dns', 'dns_service', 'dnr', 'domain', 'ntp', 'ndp', 'ndproxy_routing', 'ndproxy_slave', 'master', 'ra_offlink', 'ra_advrouter', 'ra_dns',
			'dhcpv6_na', 'dhcpv6_assignall', 'dhcpv6_hostidlength', 'dhcp_option', 'dhcp_option_force'].map(o => [o, any]),
	]),
	// its static leases (DUIDs with odhcpd's %IAID; the IPv6 token in hex)
	host: {
		name: any, mac: many(mac), ip: one(s => isIPv4(s) || s === 'ignore'), leasetime: any, dns: flag,
		duid: many(s => /^([0-9a-fA-F]{2})+(%[0-9a-fA-F]{1,8})?$/.test(s)), hostid: one(s => /^[0-9a-fA-F]+$/.test(s)),
		tag: any, match_tag: any, instance: word, broadcast: flag,
	},
	// dnsmasq's instances: the DHCP page's options and the DNS page's, and
	// 25.12's; where it listens as the page writes it, and its DNS port
	dnsmasq: Object.fromEntries([
		['interface', words], ['notinterface', words], ['listen_address', many(address)], ['nonwildcard', flag], ['port', any], ['leasefile', one(s => s.startsWith('/'))],
		...['authoritative', 'sequential_ip', 'dhcpleasemax', 'address_as_local', 'logdhcp', 'logfacility', 'quietdhcp', 'readethers', 'enable_tftp', 'tftp_root', 'dhcp_boot',
			'domain', 'local', 'server', 'noresolv', 'rebind_protection', 'rebind_localhost', 'rebind_domain', 'domainneeded', 'boguspriv', 'localservice', 'cachesize',
			'filterwin2k', 'localise_queries', 'expandhosts', 'nonegcache', 'resolvfile', 'ednspacket_max', 'filter_aaaa', 'filter_a'].map(o => [o, any]),
	]),
	// the DHCP page's relays, tags, matches, classes and boot entries, and
	// odhcpd's settings and PXE over IPv6
	relay: { local_addr: any, server_addr: any, interface: any },
	tag: { dhcp_option: any, force: any },
	match: { match: any, networkid: any, force: any },
	vendorclass: { vendorclass: any, networkid: any, force: any },
	userclass: { userclass: any, networkid: any, force: any },
	boot: { filename: any, servername: any, serveraddress: any, dhcp_option: any, networkid: any, force: any, instance: word },
	odhcpd: { maindhcp: flag, leasefile: any, leasetrigger: any, hostsdir: any, piodir: any, loglevel: any },
	boot6: { url: any, arch: any },
	// the Interfaces page's interfaces (any protocol's), 25.12's
	interface: Object.fromEntries([
		['proto', word], ['device', word], ['ipaddr', many(address4)], ['netmask', netmask], ['gateway', one(address)], ['auto', flag], ['disabled', flag],
		...['ip6assign', 'ip6hint', 'ip6class', 'ip6ifaceid', 'ip6addr', 'ip6gw', 'ip6prefix', 'delegate', 'dns', 'metric', 'mtu', 'peerdns', 'defaultroute', 'hostname',
			'macaddr', 'reqaddress', 'reqprefix', 'username', 'password', 'service', 'ac', 'local', 'dns_metric', 'dns_search', 'ip4table', 'ip6table',
			'sourcefilter', 'ip6weight', 'force_link'].map(o => [o, any]),
	]),
	// its devices editor: bridges and VLAN devices; bridge VLANs
	// and port settings (no type); what every device takes, a bridge's own
	// and a port's (device-options.ts)
	device: Object.fromEntries([
		['name', word], ['type', oneOf('bridge', '8021q', '8021ad')], ['ports', words], ['vlan_filtering', flag], ['ifname', word], ['vid', number],
		...['macaddr', 'mtu', 'ingress_qos_mapping', 'egress_qos_mapping', ...DEVICE_OPTIONS, ...PORT_OPTIONS, ...LINK_OPTIONS, ...BRIDGE_OPTIONS].map(o => [o, any]),
	]),
	'bridge-vlan': { device: word, vlan: number, ports: many(s => /^[A-Za-z0-9_.-]+(:t?\*?|:u\*?)?$/.test(s)), local: flag },
	// the Wireless page's networks and radios; 25.12's
	'wifi-iface': Object.fromEntries([
		['device', word], ['network', words], ['mode', oneOf('ap', 'sta')], ['disabled', flag],
		...['ssid', 'encryption', 'key', 'hidden', 'isolate', 'ieee80211r', 'ft_over_ds', 'mobility_domain', 'nasid', 'reassociation_deadline', 'server', 'port', 'password',
			'identity', 'anonymous_identity', 'eap_type', 'auth', 'ca_cert', 'client_cert', 'private_key', 'private_key_passwd'].map(o => [o, any]),
	]),
	// (and what 25.12's wifi-scripts write for a radio: radio for one of
	// several on a wiphy, num_global_macaddr, macaddr for one without a path)
	'wifi-device': Object.fromEntries([
		['disabled', flag],
		...['type', 'path', 'band', 'channel', 'htmode', 'country', 'txpower', 'cell_density', 'radio', 'num_global_macaddr', 'macaddr'].map(o => [o, any]),
	]),
};

// The Routing page's static routes and IP rules in the network config
// (routes.ts' ROUTE_EDITED and RULE_EDITED), a table of their own: the
// firewall config's rule is another `rule`. An interface by its name, on
// or off as the page writes it.
export const ROUTING_ALLOWED: Record<string, Record<string, Form>> = {
	...Object.fromEntries(['route', 'route6'].map(type => [type, Object.fromEntries([
		['interface', word], ['disabled', flag],
		...['target', 'netmask', 'gateway', 'metric', 'mtu', 'onlink', 'table', 'type', 'source', 'proto'].map(o => [o, any]),
	])])),
	...Object.fromEntries(['rule', 'rule6'].map(type => [type, Object.fromEntries([
		['in', word], ['out', word], ['disabled', flag], ['invert', flag],
		...['priority', 'action', 'src', 'ipproto', 'dest', 'lookup', 'goto', 'mark', 'sport', 'dport', 'tos', 'uidrange', 'suppress_prefixlength'].map(o => [o, any]),
	])])),
};

// whether every option of a section is one its type allows (in table),
// in an allowed form
export const allowedIn = (table: Record<string, Record<string, Form>>, s: UciSection | undefined): s is UciSection => !!s && !!table[s['.type']]
	&& Object.keys(s).filter(o => !o.startsWith('.')).every(o => table[s['.type']][o]?.(s[o] as UciValue) ?? false);
// (formAllowed outside core's checks: client.ts has an allowed of its own)
export const allowed = (s: UciSection | undefined): s is UciSection => allowedIn(ALLOWED, s);
// a config's sections of a type: all of them, or (ok) those allowed
export const ofType = (c: Sections, type: string) => Object.values(c ?? {}).filter(s => s['.type'] === type).sort(byIndex);
export const okOf = (c: Sections, type: string) => ofType(c, type).filter(allowed);

export const zoneTitle = (z: string) => sectionTitle('zone', z);
export const ZoneTitle = (z: string) => SectionTitle('zone', z);
export const raw = (s: UciSection | undefined, o: string) => (typeof s?.[o] === 'string' ? s[o] as string : '');
export const on = (s: UciSection) => raw(s, 'enabled') !== '0';

// The zone a reference names: the first zone of the name, if it's one read
// here ('unknown': one that isn't; undefined: none).
export function zoneRef(c: PreflightConfigs, name: string): UciSection | 'unknown' | undefined {
	const z = ofType(c.firewall, 'zone').find(x => raw(x, 'name') === name);
	return z && (allowed(z) ? z : 'unknown');
}

