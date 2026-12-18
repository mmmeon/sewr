// DHCP and DNS settings (/etc/config/dhcp, served by dnsmasq; odhcpd for
// IPv6): a DHCP server per interface, static leases, the DNS resolver and
// local host names. What a home network needs from LuCI's DHCP and DNS
// pages, with LuCI's rules (view/network/dhcp.js, dns.js, interfaces.js).

import type { CheckContext, Choice, ChoiceContext, DependValue, FieldGroup, FormDef, FormErrors, FormValues, RowColumns, RowRef, Validator } from './form.ts';
import { isHostname, isPort, NAME, rowsBy, rule, validators } from './form.ts';
import { inSubnet, interfacesOf, isIPv4, isIPv6, type Subnet, subnetText } from './ip.ts';
import type { FormState, FormView } from './form-state.ts';
import { dhcpRange, macs } from './static-subnets.ts';
import type { Lease } from './leases.ts';
import type { Lease6 } from './leases6.ts';
import { dhcpOption } from './dhcp-options.ts';
import { call, uciText as text, uciList, type Uci, type UciSection, type UciValue, UbusStatus } from './client.ts';
import { daemonSections, daemonValidators, instanceField, nameTaken, runningInstances } from './dhcp-daemons.ts';
import { instanceOf, leasesShare, servedTwiceOrNot } from './dhcp-instances.ts';
import { SET_UP_DHCP_SERVER } from './dhcp-link.ts';
import { withGroups } from './field-groups.ts';
import { formatList } from './intl.ts';
import { perLocale, perLocaleList, t } from './i18n.ts';
import { aside, protect } from './locale.ts';
import { sentences } from './sentences.ts';

// --- dnsmasq's values

// a DHCP lease time as dnsmasq takes it: seconds, or a number with a unit
// (s, m, h, d, w), or 'infinite'; dnsmasq raises anything under 2 minutes
const leaseTime: Validator = s => {
	if (s === 'infinite') return undefined;
	const m = s.match(/^([1-9]\d*)([smhdw]?)$/i);
	if (!m) return t('sewr.core.dhcp.not_a_lease_time_e', 'Not a lease time (e.g. 12h, 30m, 7d or infinite)');
	const unit = { '': 1, s: 1, m: 60, h: 3600, d: 86400, w: 604800 }[m[2].toLowerCase()]!;
	return Number(m[1]) * unit < 120 ? t('sewr.core.dhcp.at_least_2_minutes_2m', 'At least 2 minutes (2m)') : undefined;
};

// a static lease's address: 'ignore' makes dnsmasq ignore the host
const leaseIP = rule(s => isIPv4(s) || s === 'ignore', () => t('sewr.core.dhcp.not_lease_ip', 'Not an IPv4 address (e.g. 192.168.1.20) or “ignore”'));

// a DHCP range's start: an offset, or an address (dhcpRange checks it's
// in the subnet); no leading zeros, as for a number
const rangeStart = rule(s => /^[1-9]\d*$/.test(s) || isIPv4(s), () => t('sewr.core.dhcp.not_range_start', 'Not a whole number from 1, or an IPv4 address'));

// dnsmasq's dhcp-host: * for any byte
const hostMAC = rule(s => /^([0-9a-fA-F]{2}|\*)(:([0-9a-fA-F]{2}|\*)){5}$/.test(s), () => t('sewr.core.dhcp.not_a_mac_address_e', 'Not a MAC address (e.g. 00:11:22:33:44:55; * matches any byte)'));

// a static lease's DUID, as hex (LuCI's rule: 10 to 130 bytes), with
// odhcpd's optional %IAID (1 to 8 hex digits) for one of the host's
// interfaces
const duidIaid: Validator = s => {
	const [duid, iaid, more] = s.split('%');
	if (more !== undefined) return t('sewr.core.dhcp.duid_one_percent', 'At most one %, before the IAID');
	if (!/^([0-9a-fA-F]{2}){10,130}$/.test(duid)) return t('sewr.core.dhcp.not_a_duid', 'Not a DUID: an even number of hex digits, 20 to 260 (e.g. 000100012c4f7a1b3c22fb112233)');
	return iaid === undefined || /^[0-9a-fA-F]{1,8}$/.test(iaid) ? undefined : t('sewr.core.dhcp.not_an_iaid', 'Not an IAID: 1 to 8 hex digits after the %');
};

// a static lease's IPv6 token (hostid): the end of its addresses, in hex
// (LuCI's rule: an even number of digits, at most 16). Below 8000000000000000:
// dnsmasq's init script reads it in the shell's signed 64 bits, and a
// larger one comes out as an address dnsmasq won't start with.
const hostToken: Validator = s => {
	if (!/^([0-9a-fA-F]{2}){1,8}$/.test(s)) return t('sewr.core.dhcp.not_a_token', 'Not an IPv6 token: an even number of hex digits, at most 16 (e.g. 01a3)');
	return s.length === 16 && /^[89a-f]/i.test(s) ? t('sewr.core.dhcp.token_too_large', 'At most 7fffffffffffffff: dnsmasq\'s start script can\'t read a larger token') : undefined;
};

// domains as dnsmasq's server and local options give them: '/a.lan/b.lan/';
// '#' matches every domain, '*.' every subdomain; '//' names without a dot
function isDomainList(s: string): boolean {
	const m = s.match(/^\/(.*)\/$/);
	return !!m && (m[1] === '' || m[1].split('/').every(d => d === '#' || isHostname(d.replace(/^\*\./, ''), true)));
}
const domainList = rule(isDomainList, () => t('sewr.core.dhcp.not_domain_list', 'Not a domain list (e.g. /lan/ or /lan/home.arpa/)'));

// an upstream DNS server (dnsmasq's --server): an address with an optional
// #port and @source, for every domain or, after '/domain/', for that one;
// '/domain/' alone keeps it local, '/domain/#' sends it to the usual servers
const dnsServer: Validator = s => {
	const m = s.match(/^(\/.*\/)?([^/]*)$/);
	if (!m) return t('sewr.core.dhcp.not_a_server_e_g', 'Not a server (e.g. 1.1.1.1, 9.9.9.9#53 or /example.com/10.0.0.1)');
	const [, domains, server] = m;
	if (domains && !isDomainList(domains)) return t('sewr.core.dhcp.not_a_domain_list', 'Not a domain list: {domains}', { domains });
	if (domains && (server === '' || server === '#')) return undefined;
	const a = server.match(/^([0-9a-fA-F:.]+)(?:#(\d+))?(?:@\S+)?$/);
	if (!a || !(isIPv4(a[1]) || isIPv6(a[1]))) return t('sewr.core.dhcp.not_a_server_address_e', 'Not a server address (e.g. 1.1.1.1 or 9.9.9.9#53)');
	return a[2] === undefined || isPort(a[2]) ? undefined : t('sewr.core.dhcp.not_a_port', 'Not a port: {port}', { port: a[2] });
};

// --- odhcpd's values

// a prefix lifetime as odhcpd takes it: seconds, or a number with a unit
// (m, h, d)
const lifetime = rule(s => /^[1-9]\d*[smhd]?$/i.test(s) || s === '0', () => t('sewr.core.dhcp.not_lifetime', 'Not a time (e.g. 45m, 3h or 7d)'));
const seconds = (s: string): number | undefined => {
	const m = s.match(/^(\d+)([smhd]?)$/i);
	return m ? Number(m[1]) * { '': 1, s: 1, m: 60, h: 3600, d: 86400 }[m[2].toLowerCase()]! : undefined;
};

// a NAT64 prefix for RA's PREF64 option (RFC 8781): the lengths it can say
const pref64: Validator = s => {
	if (validators.cidr6(s)) return t('sewr.core.dhcp.not_an_ipv6_prefix_e', 'Not an IPv6 prefix (e.g. 64:ff9b::/96)');
	const len = Number(s.split('/')[1]);
	return [32, 40, 48, 56, 64, 96].includes(len) ? undefined : t('sewr.core.dhcp.pref64_lengths', 'PREF64 takes a /32, /40, /48, /56, /64 or /96');
};

// an encrypted DNS server (RFC 9463) as odhcpd's dnr option has it:
// priority, name, then optionally addresses (a comma list) and SvcParams
// (key=value, e.g. alpn=dot port=853 _lifetime=0)
const dnr: Validator = s => {
	const [prio, name, ...rest] = s.split(/\s+/);
	if (!/^\d+$/.test(prio ?? '') || Number(prio) < 1 || Number(prio) > 65535) return t('sewr.core.dhcp.svcb_needs_priority', 'Starts with a priority, 1–65535 (e.g. 100 dns.example.com)');
	if (!name || !isHostname(name.replace(/\.$/, ''), true)) return t('sewr.core.dhcp.a_priority_then_the_server', 'A priority, then the server\'s name (e.g. 100 dns.example.com)');
	for (const [i, tv] of rest.entries()) {
		if (tv.includes('=')) {
			if (!/^[a-z0-9_-]+=\S*$/.test(tv)) return t('sewr.core.dhcp.not_a_parameter_e_g', 'Not a parameter: {parameter} (e.g. alpn=dot)', { parameter: tv });
		} else if (i > 0 || !tv.split(',').every(a => isIPv4(a) || isIPv6(a))) return t('sewr.core.dhcp.not_an_address_list_e', 'Not an address list: {list} (e.g. 2001:db8::53,192.168.1.53)', { list: tv });
	}
	return undefined;
};

export const dhcpValidators = { leaseTime, leaseIP, hostMAC, duidIaid, hostToken, dhcpOption, domainList, dnsServer, lifetime, pref64, dnr };

// --- the DHCP range

export interface DhcpContext {
	subnets: Record<string, Subnet>; // static IPv4 interfaces, by name
	protos?: Record<string, string>; // every interface's protocol, by name
	// the DHCP config's sections that aren't servers, their types by name
	// (a new server's name can't be one of them)
	others?: Record<string, string>;
	// odhcpd is the main DHCPv4 server (its maindhcp, as staged)
	maindhcp?: boolean;
	// odhcpd has DHCPv4 (it answers ipv4leases; odhcpd-ipv6only doesn't):
	// undefined where that can't be told (not running)
	odhcpd4?: boolean;
	// dnsmasq's instances: how many, the unnamed ones' names, those
	// switched off (disabled: LuCI's alone)
	instanceCount?: number;
	anonymous?: string[];
	instancesOff?: string[];
}

// the interfaces' subnets, as configured (dnsmasq serves what the interface
// has once it's up: the same for static addresses), and their protocols;
// the DHCP config's other sections (none if it can't be read)
export async function loadSubnets(uci: Uci): Promise<DhcpContext> {
	const [network, dhcp, leases4] = await uci.ubus.batch<{ values?: Record<string, UciSection> }>([
		call('uci', 'get', { config: 'network', type: 'interface' }), call('uci', 'get', { config: 'dhcp' }), call('dhcp', 'ipv4leases'),
	]);
	if (!network.ok) throw network.error;
	const sorted = (r: typeof dhcp) => Object.values(r.ok ? r.data?.values ?? {} : {}).sort((a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0));
	const ifaces = interfacesOf(sorted(network)), sections = sorted(dhcp);
	const instances = sections.filter(x => x['.type'] === 'dnsmasq');
	return {
		subnets: Object.fromEntries(ifaces.flatMap(i => (i.subnet ? [[i.name, i.subnet]] : []))),
		protos: Object.fromEntries(ifaces.map(i => [i.name, i.proto])),
		others: Object.fromEntries(sections.filter(x => x['.type'] !== 'dhcp').map(x => [x['.name'], x['.type']])),
		maindhcp: sections.some(x => x['.type'] === 'odhcpd' && x['.name'] === 'odhcpd' && /^\d+$/.test(text(x.maindhcp as UciValue)) && Number(text(x.maindhcp as UciValue)) > 0),
		odhcpd4: leases4.ok ? true : leases4.error.hasStatus(UbusStatus.METHOD_NOT_FOUND) ? false : undefined,
		instanceCount: instances.length,
		anonymous: instances.filter(x => x['.anonymous']).map(x => x['.name']),
		instancesOff: instances.filter(x => ['1', 'true', 'yes', 'on'].includes(text(x.disabled as UciValue))).map(x => x['.name']),
	};
}

// --- the DHCP page: a server per interface, static leases

const off = { ignore: '0' };
// the range and lease time: dnsmasq's, or odhcpd's DHCPv4 on
const pool = [off, { dhcpv4: 'server' }];
// (and not once dnsmasq's turned off while it's the one serving)
const poolShown = ({ values, context }: { values: FormValues; context?: DhcpContext }) => !!context?.maindhcp || text(values.ignore) !== '1';

// odhcpd's modes for RA and DHCPv6 (unset: off); NDP proxying has no server
const ipv6Modes: [string, string][] = perLocaleList((): [string, string][] => ([
	['disabled', t('sewr.core.common.off', 'Off')],
	['server', t('sewr.core.dhcp.server', 'Server')],
	['relay', t('sewr.core.dhcp.relay_from_the_designated_master', 'Relay (from the designated master)')],
	['hybrid', t('sewr.core.dhcp.hybrid_relay_if_the_master', 'Hybrid (relay if the master is up, else server)')],
]));
const ndpModes: [string, string][] = perLocaleList((): [string, string][] => ([['disabled', t('sewr.core.common.off', 'Off')], ['relay', t('sewr.core.dhcp.relay_from_the_designated_master', 'Relay (from the designated master)')], ['hybrid', t('sewr.core.dhcp.hybrid_relay_if_the', 'Hybrid (relay if the master is up, else off)')]]));
// on the master itself, hybrid relays what comes from upstream (LuCI's words)
const onMaster = (modes: [string, string][]) => (ctx: { values: FormValues }): [string, string][] =>
	(ctx.values.master === '1' ? modes.map(([m, l]): [string, string] => [m, m === 'hybrid' ? t('sewr.core.dhcp.hybrid_relay_if_an_upstream', 'Hybrid (relay if an upstream prefix is present, else off)') : l]) : modes);

// odhcpd's own: RA options for a server, or a hybrid one that isn't the
// master (LuCI's dependencies)
const raServer: Record<string, DependValue>[] = [{ ra: 'server' }, { ra: 'hybrid', master: '0' }];
const announces: Record<string, DependValue>[] = [...raServer, { dhcpv6: 'server' }, { dhcpv6: 'hybrid', master: '0' }];
// the protocols an upstream interface has: odhcpd mustn't serve there (LuCI)
const UPSTREAM = ['dhcp', 'dhcpv6', 'pppoe', 'ppp', 'pppoa', 'pptp', 'l2tp', '3g', 'pppossh', 'ipip', 'gre', 'grev6'];

// (with a netmask of its own, dnsmasq's subnet is that: not checked here)
const serverSubnet = (v: FormValues, ctx?: DhcpContext) => (v.ignore === '1' || text(v.netmask) ? undefined : ctx?.subnets[text(v.interface)]);

// odhcpd's IPv6 modes a server has on
const ipv6On = (v: FormValues) => [['ra', 'RA'], ['dhcpv6', 'DHCPv6'], ['ndp', t('sewr.core.dhcp.ndp_proxy', 'NDP proxy')]].flatMap(([o, label]) => {
	const mode = text(v[o]);
	return mode && mode !== 'disabled' ? [t('sewr.core.dhcp.ipv6_mode_on', '{mode, select, server {{service}} relay {{service} relay} hybrid {{service} hybrid} other {{service} {mode}}}', { service: label, mode })] : [];
});

// IPv4 off: dnsmasq's ignore (or dhcpv4 disabled), or with odhcpd as the
// main DHCPv4 server, its dhcpv4 not on (unset: off)
const v4Off = (v: FormValues, ctx?: DhcpContext) => (ctx?.maindhcp ? text(v.dhcpv4) !== 'server' : v.ignore === '1' || text(v.dhcpv4) === 'disabled');

// its IPv6 in a column: the modes on, the master
const serverV6 = (v: FormValues) => [...ipv6On(v), v.master === '1' ? t('sewr.core.dhcp.ipv6_column_master', 'master') : ''].filter(Boolean).join(', ');

// the addresses it hands out (DHCP off: says so)
function serverRange(v: FormValues, ctx?: DhcpContext): string {
	if (v4Off(v, ctx)) return t('sewr.core.dhcp.dhcp_off', 'DHCP off');
	const net = serverSubnet(v, ctx);
	return (net && dhcpRange(net, text(v.start), text(v.limit)).text) ?? t('sewr.core.dhcp.addresses_from', '{count} addresses from {start}', { count: text(v.limit), start: text(v.start) });
}

function serverSummary(v: FormValues, ctx?: DhcpContext): string {
	const ipv6 = ipv6On(v);
	const v6 = [ipv6.length ? t('sewr.core.dhcp.ipv6_modes', 'IPv6: {modes}', { modes: ipv6.join(', ') }) : '', v.master === '1' ? t('sewr.core.dhcp.ipv6_master', 'IPv6 master') : ''].filter(Boolean).join(', ');
	return [v4Off(v, ctx) ? t('sewr.core.dhcp.dhcp_off', 'DHCP off') : t('sewr.core.dhcp.leases', '{range}, {lease_time} leases', { range: serverRange(v, ctx), lease_time: text(v.leasetime) }), v6].filter(Boolean).join(' · ');
}

const serverColumns: RowColumns<DhcpContext> = perLocale((): RowColumns<DhcpContext> => ({
	title: t('sewr.core.common.interface', 'Interface'),
	cells: [
		{ header: t('sewr.core.common.addresses', 'Addresses'), cell: serverRange },
		{ header: t('sewr.core.dhcp.lease_time', 'Lease time'), cell: (v, ctx) => (v4Off(v, ctx) ? '' : text(v.leasetime)) },
		{ header: 'IPv6', cell: serverV6 },
	],
}));

// The DHCP range; odhcpd's IPv6 modes as LuCI allows them: no server on
// the designated master or on an interface with an upstream protocol
// (hybrid there), and one master
function checkServer(v: FormValues, ctx: CheckContext<DhcpContext>): FormErrors {
	const net = v4Off(v, ctx.context) ? undefined : serverSubnet(v, ctx.context);
	const errors = net ? dhcpRange(net, text(v.start), text(v.limit)).errors : {};
	// static leases only: the range ends where it may (not its start)
	if (v.dynamicdhcp === '0') delete errors.limit;
	const moved = (...o: string[]) => !ctx.changed || o.some(x => x in ctx.changed!);
	const iface = text(v.interface);
	const proto = ctx.context?.protos?.[iface];
	const upstream = proto !== undefined && UPSTREAM.includes(proto);
	for (const o of ['ra', 'dhcpv6']) {
		if (text(v[o]) !== 'server') continue;
		// said where the edit is
		if (v.master === '1' && moved(o)) errors[o] = t('sewr.core.dhcp.the_designated_master_doesn_t', 'The designated master doesn\'t serve: hybrid or relay');
		else if (v.master === '1' && moved('master')) errors.master = t('sewr.core.dhcp.the_designated_master_doesnt', 'The designated master doesn\'t serve: set RA and DHCPv6 to hybrid or relay');
		else if (upstream && moved(o)) errors[o] = t('sewr.core.dhcp.is_an_uplink_no_server', '{iface} is an uplink ({proto}): no server there, hybrid or relay', { iface, proto });
	}
	// (LuCI's range; odhcpd raises one under 300 to 300)
	const v6only = Number(text(v.ipv6_only_preferred) || 0);
	if (v6only > 0 && v6only < 300 && moved('ipv6_only_preferred')) errors.ipv6_only_preferred = t('sewr.core.dhcp.v6only_range', '0, or 300 to 86400 seconds');
	if (v.master === '1' && moved('master')) {
		const other = ctx.rows.find((r, j) => j !== ctx.index && r.master === '1');
		if (other) errors.master = t('sewr.core.dhcp.is_the_designated_master_already', '{interface} is the designated master already', { interface: text(other.interface) || t('sewr.core.dhcp.another_interface', 'Another interface') });
	}
	return errors;
}

// IPv6 settings odhcpd takes but that likely don't do what's meant
function hintServer(v: FormValues, ctx: CheckContext<DhcpContext>): FormErrors {
	const hints: FormErrors = {};
	const moved = (...o: string[]) => !ctx.changed || o.some(x => x in ctx.changed!);
	const ra = text(v.ra), dhcpv6 = text(v.dhcpv6), ndp = text(v.ndp);
	const on = (m: string) => m !== '' && m !== 'disabled';
	const relays = [['ra', ra], ['dhcpv6', dhcpv6], ['ndp', ndp]].filter(([, m]) => m === 'relay');
	if (relays.length && v.master !== '1' && !ctx.rows.some(r => r.master === '1') && moved('ra', 'dhcpv6', 'ndp', 'master'))
		for (const [o] of relays) hints[o] = t('sewr.core.dhcp.relaying_needs_a_designated_master', 'Relaying needs a designated master interface (the uplink, e.g. wan6): there\'s none');
	if (ra === 'server' && moved('ra', 'dhcpv6', 'dhcpv6_na', 'ra_flags')) {
		const flags = uciList(v.ra_flags);
		if (on(dhcpv6) && !flags.includes('managed-config') && !flags.includes('other-config'))
			hints.ra_flags = t('sewr.core.dhcp.without_m_or_o_devices', 'Without M or O, devices don\'t ask the DHCPv6 server');
		else if (!on(dhcpv6) && flags.includes('managed-config'))
			hints.ra_flags = t('sewr.core.dhcp.m_sends_devices_to_a', 'M sends devices to a DHCPv6 server, and it\'s off here');
		else if (dhcpv6 === 'server' && v.dhcpv6_na === '0' && flags.includes('managed-config'))
			hints.ra_flags = t('sewr.core.dhcp.m_sends_devices_to_ask_dhcpv6', 'M sends devices to ask DHCPv6 for addresses, which it won\'t give here');
	}
	if (ra === 'server' || (ra === 'hybrid' && v.master !== '1')) {
		if (v.ra_slaac === '0' && !on(dhcpv6) && moved('ra', 'master', 'dhcpv6', 'ra_slaac'))
			hints.ra_slaac = t('sewr.core.dhcp.with_dhcpv6_off_too_devices', 'With DHCPv6 off too, devices get no IPv6 address here');
		// RFC 4861's bounds, which odhcpd holds the intervals to
		const max = text(v.ra_maxinterval), min = text(v.ra_mininterval), life = text(v.ra_lifetime);
		const maxN = max === '' ? 600 : Number(max), minN = min === '' ? Math.min(200, maxN * 0.75) : Number(min);
		if (max !== '' && (maxN < 4 || maxN > 1800) && moved('ra_maxinterval')) hints.ra_maxinterval = t('sewr.core.dhcp.between_4_and_1800_seconds', 'Between 4 and 1800 seconds: odhcpd keeps it in there');
		else if (min !== '' && (minN < 3 || minN > maxN * 0.75) && moved('ra_mininterval', 'ra_maxinterval'))
			hints.ra_mininterval = t('sewr.core.dhcp.between_3_seconds_and', 'Between 3 seconds and 3/4 of the max interval ({seconds}): odhcpd keeps it in there', { seconds: Math.floor(maxN * 0.75) });
		if (life !== '' && life !== '0' && Number(life) < maxN && moved('ra_lifetime', 'ra_maxinterval'))
			hints.ra_lifetime = t('sewr.core.dhcp.shorter_than_the_max_interval', 'Shorter than the max interval ({max} s): devices may drop the router between advertisements', { max: maxN });
		const pref = seconds(text(v.max_preferred_lifetime)), valid = seconds(text(v.max_valid_lifetime));
		if ((pref ?? 2700) > (valid ?? 5400) && moved('max_preferred_lifetime', 'max_valid_lifetime'))
			hints.max_preferred_lifetime = t('sewr.core.dhcp.longer_than_the_valid_lifetime', 'Longer than the valid lifetime: an address stays preferred only while it\'s valid');
		if (v.dhcpv6_pd_preferred === '1' && (dhcpv6 !== 'server' || v.dhcpv6_pd === '0') && moved('dhcpv6_pd_preferred', 'dhcpv6', 'dhcpv6_pd'))
			hints.dhcpv6_pd_preferred = t('sewr.core.dhcp.needs_the_dhcpv6_server_with', 'Needs the DHCPv6 server with prefix delegation on');
		if (v.ra_dns === '0' && !on(dhcpv6) && !uciList(v.dnr).length && moved('ra', 'master', 'ra_dns', 'dhcpv6', 'dnr'))
			hints.ra_dns = t('sewr.core.dhcp.with_dhcpv6_off_too_no_dns', 'With DHCPv6 off too, devices learn of no DNS server here');
	}
	if (on(dhcpv6) && !on(ra) && moved('ra', 'dhcpv6'))
		hints.dhcpv6 = t('sewr.core.dhcp.devices_learn_of_the_dhcpv6', 'Devices learn of the DHCPv6 server from router advertisements, which are off: most won\'t ask');
	if (ra === 'server' && dhcpv6 === 'server' && v.ra_slaac === '0' && v.dhcpv6_na === '0' && moved('ra', 'dhcpv6', 'ra_slaac', 'dhcpv6_na'))
		hints.dhcpv6_na = t('sewr.core.dhcp.with_slaac_off_too_devices', 'With SLAAC off too, devices get no IPv6 address here');
	// dnsmasq's instances: this interface's DHCP served by two, or by none
	// (said at any edit of the row)
	const instances = runningInstances(ctx).map(r => instanceOf(r.name ?? text(r.values[NAME]), r.values));
	if (instances.length) {
		const { twice, none } = servedTwiceOrNot(instances, [v], ctx.context?.maindhcp, ctx.context?.subnets);
		const at = instances.length > 1 ? 'instance' : 'ignore';
		if (twice.length) hints[at] = t('sewr.core.dhcp.server_served_twice', 'More than one dnsmasq instance serves DHCP here ({instances}): pick one', { instances: formatList(twice[0][1]) });
		else if (none.length) hints[at] = t('sewr.core.dhcp.server_served_by_none', 'No dnsmasq instance listens on this interface: no device here gets an address');
	}
	if (ctx.context?.maindhcp && moved('ignore')) hints.ignore = t('sewr.core.dhcp.ignore_under_odhcpd', 'odhcpd serves DHCPv4 here: its DHCPv4 service below says whether');
	return hints;
}


// --- setting a server up on an interface that has none, as LuCI's
// interface page does: a section named after it, the interface's own

// the interfaces a new server can be for: those no section has yet
// (loopback never)
function freeInterfaces(ctx: ChoiceContext<DhcpContext>): [string, string][] {
	const taken = new Set(ctx.section('servers').filter(r => r.name !== undefined).map(r => text(r.values.interface)));
	return Object.keys(ctx.context?.protos ?? {}).filter(n => n !== 'loopback' && !taken.has(n)).map(n => [n, n]);
}

// once its interface is picked: that's the section's interface, and as
// LuCI sets one up, DHCP on (IPv4 from dnsmasq or odhcpd) on a static
// interface, off on any other (LuCI leaves RA and DHCPv6 off: set below).
// On a static one start, limit and lease time are written as they show
// (writeOnAdd: LuCI writes 100, 150 and 12h; unset, odhcpd's DHCPv4 sizes
// its pool by the subnet instead).
function serverPicked(form: FormState<DhcpContext>, row: number, option: string): void {
	const r = form.state.sections[DHCP.servers].rows[row];
	if (option !== NAME || !r || r.name !== undefined) return;
	const iface = text(r.values[NAME]);
	const isStatic = form.context?.protos?.[iface] === 'static';
	form.change(DHCP.servers, 'interface', iface, row);
	form.change(DHCP.servers, 'ignore', isStatic ? '0' : '1', row);
	form.change(DHCP.servers, 'dhcpv4', isStatic ? 'server' : '', row);
}

// a server for an interface (the Interfaces page's link): its new row,
// the interface picked; -1 if it can't be added now
export function setUpServer(form: FormState<DhcpContext>, iface: string): number {
	const row = form.add(DHCP.servers);
	if (row >= 0) form.change(DHCP.servers, NAME, iface, row);
	return row;
}

// the subnets a lease's address can be in: those of the interfaces with a
// DHCP server on (as edited on the same page)
const leaseSubnets = (servers: RowRef[], ctx?: DhcpContext): Subnet[] =>
	(servers.some(s => s.values.ignore !== '1' && text(s.values.netmask)) ? [] : servers.flatMap(s => serverSubnet(s.values, ctx) ?? []));

// a static lease's DUIDs (with their %IAID), in one case
const duids = (v: FormValues) => uciList(v.duid).map(d => d.toLowerCase());

// its name on another row: a hint, not an error (it may be meant: one
// name, two devices that aren't on at once)
// the static leases' keys the checks look for on other rows (rowsBy: the
// rows by them, made once for all the rows checked)
const nameKey = (v: FormValues) => [text(v.name).toLowerCase()];
const ipKey = (v: FormValues) => [text(v.ip)];

function hintHost(v: FormValues, ctx: CheckContext<DhcpContext>): FormErrors {
	const name = text(v.name).toLowerCase();
	if (!name || (ctx.changed && !('name' in ctx.changed))) return {};
	return rowsBy(ctx.rows, nameKey).get(name)?.some(j => j !== ctx.index)
		? { name: t('sewr.core.dhcp.name_on_another_lease', 'Another static lease has this name: only one of the hosts gets it at a time') } : {};
}

function checkHost(v: FormValues, ctx: CheckContext<DhcpContext>): FormErrors {
	const errors: FormErrors = {};
	const mine = macs(v), mineD = duids(v);
	// the other rows with a key of this one's (by: the rows by such keys)
	// whose leases can apply to one request as this one's can: one
	// instance's, and for the same tags
	const others = (by: Map<string, number[]>, key: string, also = (_: FormValues) => true) =>
		!!by.get(key)?.some(j => j !== ctx.index && leasesShare(v, ctx.rows[j]) && also(ctx.rows[j]));
	const nets = leaseSubnets(ctx.section('servers'), ctx.context);
	const subnetOf = (h: FormValues) => { const a = text(h.ip); return isIPv4(a) ? nets.find(n => inSubnet(n, a)) : undefined; };
	// dnsmasq and odhcpd need something to know the host by (LuCI: "one
	// of mac, duid or hostname still needs to be specified")
	if (!mine.length && !mineD.length && !text(v.name)) errors.mac = t('sewr.core.dhcp.give_a_mac_duid_or_name', 'Give a MAC address, a DUID or a host name to know the host by');
	// (one MAC with a lease in each of two subnets: dnsmasq gives the one of
	// the subnet asked from; with an address unknown, it may be the same)
	const own = subnetOf(v);
	const apart = (o: FormValues) => { const theirs = !!own && subnetOf(o); return !!own && !!theirs && own !== theirs; };
	const taken = mine.find(m => others(rowsBy(ctx.rows, macs), m, o => !apart(o)));
	if (taken) errors.mac = t('sewr.core.dhcp.already_has_a_static_lease', '{taken} already has a static lease', { taken });
	const takenD = mineD.find(d => others(rowsBy(ctx.rows, duids), d));
	if (takenD) errors.duid = t('sewr.core.dhcp.already_has_a_static_lease', '{taken} already has a static lease', { taken: takenD });
	const ip = text(v.ip);
	if (isIPv4(ip)) {
		if (others(rowsBy(ctx.rows, ipKey), ip)) errors.ip = t('sewr.core.dhcp.is_already_another_host_s', '{ip} is already another host\'s static lease', { ip });
		else if (nets.length && !nets.some(n => inSubnet(n, ip)))
			errors.ip = t('sewr.core.dhcp.not_in_a_subnet_with', 'Not in a subnet with a DHCP server ({subnets})', { subnets: nets.map(subnetText).join(', ') });
	}
	return errors;
}

// a server's rarer fields, folded into groups (field-groups.ts): the
// switches for each service stay out, their details go in
const serverGroups = (): [FieldGroup, string[]][] => [
	[{ id: 'dhcpv4', label: t('sewr.core.dhcp.group_dhcpv4', 'More DHCPv4 settings') }, ['netmask', 'force', 'dhcp_option', 'dhcp_option_force']],
	[{ id: 'ra', label: t('sewr.core.dhcp.group_ra', 'More router advertisement settings') }, [
		'ra_preference', 'dhcpv6_pd_preferred', 'ra_offlink', 'ra_advrouter', 'ra_pref64', 'ra_maxinterval', 'ra_mininterval', 'ra_reachabletime', 'ra_retranstime', 'ra_lifetime',
		'ra_mtu', 'ra_hoplimit', 'max_preferred_lifetime', 'max_valid_lifetime',
	]],
	[{ id: 'dhcpv6', label: t('sewr.core.dhcp.group_dhcpv6', 'More DHCPv6 settings') }, ['dhcpv6_na', 'dhcpv6_assignall', 'dhcpv6_hostidlength', 'dhcpv6_pd_min_len']],
	[{ id: 'announce', label: t('sewr.core.dhcp.group_announce', 'Announced DNS and NTP') }, ['dns', 'dns_service', 'dnr', 'domain', 'ra_dns', 'ntp']],
	[{ id: 'ndp', label: t('sewr.core.dhcp.group_ndp', 'Relaying and NDP proxy') }, ['ndproxy_routing', 'ndproxy_slave', 'master']],
];

export const dhcpSettings: FormDef<DhcpContext> = perLocale((): FormDef<DhcpContext> => ({
	config: 'dhcp',
	context: loadSubnets,
	sections: [
		{
			id: 'servers',
			title: t('sewr.core.dhcp.dhcp_servers', 'DHCP servers'),
			type: 'dhcp',
			rowTitle: v => text(v.interface) || t('sewr.core.common.interface', 'Interface'),
			summary: serverSummary,
			columns: serverColumns,
			empty: t('sewr.core.dhcp.no_interface_has_a_dhcp', 'No interface has a DHCP section.'),
			add: { label: SET_UP_DHCP_SERVER() },
			named: {
				label: t('sewr.core.common.interface', 'Interface'), choices: freeInterfaces,
				help: aside('explain', t('sewr.core.dhcp.explain.set_up_help', 'An interface without a DHCP server. A static one gets DHCP on; any other gets it off.')),
				// (a server's own name the form checks: another section's would
				// make the new one that section)
				validate: nameTaken,
			},
			onChange: serverPicked,
			remove: true,
			removeNote: (_name, ctx, v) => {
				// what it served, by family (apply-notes.ts' dhcpApplyNote says it alike)
				const v4 = !!v && !v4Off(v, ctx), v6 = !!v && ['ra', 'dhcpv6'].some(o => !['', 'disabled'].includes(text(v[o])));
				return t('sewr.core.dhcp.server_remove_note_family', 'Once applied, the router hands out no addresses on this interface and sends no router advertisements there. {lost, select, both {Devices on it lose IPv6 at once and IPv4 as their leases run out.} ipv4 {Devices on it lose IPv4 as their leases run out.} ipv6 {Devices on it lose IPv6 at once.} other {It serves nothing now, so devices lose nothing.}} If this device reaches the router through it, that comes after the apply is kept, so nothing undoes it.', { lost: v4 && v6 ? 'both' : v4 ? 'ipv4' : v6 ? 'ipv6' : 'none' });
			},
			check: checkServer,
			hint: hintServer,
			fields: withGroups([
				{ option: 'interface', label: t('sewr.core.common.interface', 'Interface'), type: 'text', hidden: true },
				// odhcpd's DHCPv4 service: shown where odhcpd is the main DHCPv4
				// server (or dnsmasq's turned off by it); what LuCI writes on a
				// server it sets up (on, on a static interface) either way
				{
					option: 'dhcpv4', label: t('sewr.core.dhcp.dhcpv4_service', 'DHCPv4 service'), type: 'select', default: '', writeOnAdd: true,
					choices: ctx => [['', ctx.context?.maindhcp ? t('sewr.core.dhcp.dhcpv4_unset_off', 'Off (not set)') : t('sewr.core.dhcp.dhcpv4_unset', 'Not set')], ['server', t('sewr.core.common.on', 'On')], ['disabled', t('sewr.core.common.off', 'Off')]] as Choice[],
					offered: ({ before, context }) => !!context?.maindhcp || text(before?.dhcpv4) === 'disabled',
					help: aside('explain', t('sewr.core.dhcp.explain.dhcpv4_service_help', 'Whether odhcpd, the main DHCPv4 server, serves here. Off also stops dnsmasq\'s.')),
				},
				{
					option: 'ipv6_only_preferred', label: t('sewr.core.dhcp.ipv6_only_preferred', 'IPv6-only preferred (seconds)'), type: 'number', min: 0, max: 86400, placeholder: '0',
					depends: { dhcpv4: 'server' }, offered: ({ context }) => !!context?.maindhcp,
					help: aside('explain', t('sewr.core.dhcp.explain.ipv6_only_preferred_help', 'RFC 8925 (odhcpd): devices that can do without IPv4 go without it for this long, 300 to 86400; 0: off')),
				},
				instanceField(aside('explain', t('sewr.core.dhcp.explain.server_instance_help', 'The dnsmasq instance that serves this interface (it must listen here). Every instance: each that listens here'))),
				{ option: 'ignore', label: t('sewr.core.dhcp.turn_dhcp_off_on_this', 'Turn DHCP off on this interface'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.dhcp.explain.dhcp_for_ipv4_odhcpd_serves', 'Stops DHCP for IPv4 (dnsmasq). Router advertisements and DHCPv6 below are their own settings and stay as set.')) },
				{
					option: 'start', label: t('sewr.core.dhcp.first_address', 'First address'), type: 'text', validate: rangeStart, default: '100', depends: pool, offered: poolShown, writeOnAdd: true,
					help: aside('explain', t('sewr.core.dhcp.explain.first_address_help', 'Offset in the subnet (100 is .100 in a /24), or the address')),
				},
				{ option: 'limit', label: t('sewr.core.dhcp.number_of_addresses', 'Number of addresses'), type: 'number', min: 1, default: '150', depends: pool, offered: poolShown, writeOnAdd: true },
				{ option: 'leasetime', label: t('sewr.core.dhcp.lease_time', 'Lease time'), type: 'text', validate: leaseTime, default: '12h', depends: pool, offered: poolShown, writeOnAdd: true, help: aside('example', t('sewr.core.dhcp.example.lease_time_help', 'e.g. 12h, 30m, 7d or infinite')) },
				// (odhcpd's too, so also with DHCP for IPv4 off)
				{
					option: 'dynamicdhcp', label: t('sewr.core.dhcp.addresses_for_any_device', 'Addresses for any device'), type: 'flag', default: '1',
					help: aside('explain', t('sewr.core.dhcp.explain.dynamicdhcp_help_mac', 'Dynamic DHCP. Off: only devices with a static lease get an address. odhcpd then gives DHCPv6 addresses only to static leases (by DUID, or by the MAC address in a DUID made from one), and delegates no prefixes.')),
				},
				{
					option: 'netmask', label: t('sewr.core.dhcp.netmask_sent', 'Netmask sent to devices'), type: 'text', validate: 'netmask', placeholder: t('sewr.core.dhcp.the_subnets', 'the subnet\'s'), depends: off,
					help: aside('explain', t('sewr.core.dhcp.explain.netmask_help', 'In place of the subnet\'s own (dnsmasq).')),
				},
				{ option: 'force', label: t('sewr.core.dhcp.start_despite_another_server', 'Start despite another server'), type: 'flag', default: '0', depends: off, help: aside('explain', t('sewr.core.dhcp.explain.force_help', 'dnsmasq checks for another DHCP server first and doesn\'t start DHCP here if one answers. On: it starts anyway.')) },
				{
					option: 'dhcp_option', label: t('sewr.core.dhcp.dhcp_options', 'DHCP options'), type: 'list', validate: dhcpOption, placeholder: '6,192.168.1.53', depends: off,
					help: sentences(aside('explain', t('sewr.core.dhcp.explain.dhcp_option_help', 'Sent to devices that ask for them (dnsmasq): a number or option:name, then values.')), aside('example', t('sewr.core.dhcp.example.dhcp_option', '6,192.168.1.53 announces another DNS server; 0.0.0.0 stands for the router.')), protect('warning', t('sewr.core.dhcp.dhcp_option_unreadable_stops', 'An option dnsmasq can\'t read stops it, and DNS and DHCP with it.'))),
				},
				{
					option: 'dhcp_option_force', label: t('sewr.core.dhcp.dhcp_options_force', 'DHCP options sent unasked'), type: 'list', validate: dhcpOption, placeholder: 'option:mtu,1400', depends: off,
					help: aside('explain', t('sewr.core.dhcp.explain.dhcp_option_force_help', 'As above, also to devices that don\'t ask for them.')),
				},
				// IPv6 (odhcpd): independent of DHCP for IPv4, which is dnsmasq's
				{
					option: 'ra', label: t('sewr.core.dhcp.ipv6_router_advertisements', 'IPv6 router advertisements'), type: 'select', choices: onMaster(ipv6Modes), default: 'disabled',
					help: aside('explain', t('sewr.core.dhcp.explain.how_devices_find_the_router', 'How devices find the router and their IPv6 prefix. Served by odhcpd also with DHCP (IPv4) off.')),
				},
				{
					option: 'ra_slaac', label: t('sewr.core.dhcp.devices_pick_their_own_addresses', 'Devices pick their own addresses (SLAAC)'), type: 'flag', default: '1', depends: raServer,
					help: aside('explain', t('sewr.core.dhcp.explain.off_only_dhcpv6_gives_addresses', 'Off: only DHCPv6 gives addresses')),
				},
				{
					option: 'ra_flags', label: t('sewr.core.dhcp.advertised_flags', 'Advertised flags'), type: 'list', default: 'other-config', emptyAs: 'none', depends: raServer,
					choices: [
						['managed-config', t('sewr.core.dhcp.m_addresses_from_dhcpv6', 'M: addresses from DHCPv6')],
						['other-config', t('sewr.core.dhcp.o_dns_and_more_from', 'O: DNS and more from DHCPv6')],
						['home-agent', t('sewr.core.dhcp.h_mobile_ipv6_home_agent', 'H: mobile IPv6 home agent')],
					],
				},
				{
					option: 'ra_default', label: t('sewr.core.dhcp.advertise_as_default_router', 'Advertise as default router'), type: 'select', default: '0', depends: raServer,
					choices: [['0', t('sewr.core.dhcp.with_a_default_route_automatic', 'With a default route (automatic)')], ['1', t('sewr.core.dhcp.with_a_public_prefix_also', 'With a public prefix, also without a default route')], ['2', t('sewr.core.dhcp.always', 'Always')]],
				},
				{
					option: 'ra_preference', label: t('sewr.core.dhcp.router_preference', 'Router preference'), type: 'select', default: 'medium', depends: { ra: 'server' },
					choices: [['low', t('sewr.core.dhcp.low', 'Low')], ['medium', t('sewr.core.dhcp.medium', 'Medium')], ['high', t('sewr.core.dhcp.high', 'High')]], help: aside('explain', t('sewr.core.dhcp.explain.where_devices_hear_more_than', 'Where devices hear more than one router')),
				},
				{
					option: 'dhcpv6_pd_preferred', label: t('sewr.core.dhcp.prefer_delegated_prefixes_p_flag', 'Prefer delegated prefixes (P flag)'), type: 'flag', default: '0', depends: raServer,
					help: aside('explain', t('sewr.core.dhcp.explain.asks_devices_to_take_a', 'Asks devices to take a prefix by DHCPv6-PD rather than single addresses (RFC 9762); needs DHCPv6 with prefix delegation')),
				},
				{
					option: 'ra_offlink', label: t('sewr.core.dhcp.announce_prefixes_as_off_link', 'Announce prefixes as off-link'), type: 'flag', default: '0', depends: raServer,
					help: aside('explain', t('sewr.core.dhcp.explain.ra_offlink_help', 'Clears the on-link (L) flag: devices send traffic for their neighbours through the router too')),
				},
				{
					option: 'ra_advrouter', label: t('sewr.core.dhcp.advertise_the_router_s_address', 'Advertise the router\'s address (R flag)'), type: 'flag', default: '0', depends: raServer,
					help: aside('explain', t('sewr.core.dhcp.explain.ra_advrouter_help', 'The router\'s full address in each prefix it announces, for Mobile IPv6 (RFC 6275)')),
				},
				{
					option: 'ra_pref64', label: t('sewr.core.dhcp.nat64_prefix', 'NAT64 prefix'), type: 'text', validate: pref64, placeholder: '64:ff9b::/96', depends: raServer,
					help: aside('explain', t('sewr.core.dhcp.explain.announced_in_ras_pref64_rfc', 'Announced in RAs (PREF64, RFC 8781) for devices behind a NAT64 gateway')),
				},
				{ option: 'ra_maxinterval', label: t('sewr.core.dhcp.max_ra_interval_seconds', 'Max RA interval (seconds)'), type: 'number', min: 0, placeholder: '600', depends: raServer, help: aside('explain', t('sewr.core.dhcp.explain.longest_time_between_unsolicited_ras', 'Longest time between unsolicited RAs')) },
				{ option: 'ra_mininterval', label: t('sewr.core.dhcp.min_ra_interval_seconds', 'Min RA interval (seconds)'), type: 'number', min: 0, placeholder: '200', depends: raServer, help: aside('explain', t('sewr.core.dhcp.explain.shortest_time_between_unsolicited_ras', 'Shortest time between unsolicited RAs')) },
				{ option: 'ra_reachabletime', label: t('sewr.core.dhcp.reachable_time_ms', 'Reachable time (ms)'), type: 'number', min: 0, max: 3600000, placeholder: '0', depends: raServer, help: aside('explain', t('sewr.core.dhcp.explain.how_long_a_device_takes', 'How long a device takes a neighbour as reachable after a confirmation; 0: unspecified')) },
				{ option: 'ra_retranstime', label: t('sewr.core.dhcp.retransmission_timer_ms', 'Retransmission timer (ms)'), type: 'number', min: 0, max: 60000, placeholder: '0', depends: raServer, help: aside('explain', t('sewr.core.dhcp.explain.retransmission_timer_help', 'Time between neighbour solicitations; 0: unspecified')) },
				{ option: 'ra_lifetime', label: t('sewr.core.dhcp.router_lifetime_seconds', 'Router lifetime (seconds)'), type: 'number', min: 0, max: 9000, placeholder: '2700', depends: raServer, help: aside('explain', t('sewr.core.dhcp.explain.how_long_devices_use_the', 'How long devices use the router as default; 0: not a default router')) },
				{ option: 'ra_mtu', label: t('sewr.core.dhcp.advertised_mtu', 'Advertised MTU'), type: 'number', min: 1280, max: 65535, placeholder: t('sewr.core.common.the_interfaces', 'the interface\'s'), depends: raServer },
				{ option: 'ra_hoplimit', label: t('sewr.core.dhcp.advertised_hop_limit', 'Advertised hop limit'), type: 'number', min: 0, max: 255, placeholder: t('sewr.core.dhcp.hop_limit_placeholder', 'the interface\'s (usually 64)'), depends: raServer, help: aside('explain', t('sewr.core.dhcp.explain.hop_limit_help', '0: unspecified')) },
				{
					option: 'max_preferred_lifetime', label: t('sewr.core.dhcp.prefix_preferred_lifetime_at_most', 'Prefix preferred lifetime (at most)'), type: 'text', validate: lifetime, placeholder: '45m', depends: raServer,
					suggestions: [['5m', t('sewr.core.dhcp.duration_choice', '{unit, select, m {{count, plural, one {# minute} other {# minutes}}} h {{count, plural, one {# hour} other {# hours}}} other {{count, plural, one {# day} other {# days}}}}', { count: 5, unit: 'm' })], ['45m', t('sewr.core.dhcp.minutes_default', '{count} minutes (default)', { count: 45 })], ['3h', t('sewr.core.dhcp.duration_choice', '{unit, select, m {{count, plural, one {# minute} other {# minutes}}} h {{count, plural, one {# hour} other {# hours}}} other {{count, plural, one {# day} other {# days}}}}', { count: 3, unit: 'h' })], ['12h', t('sewr.core.dhcp.duration_choice', '{unit, select, m {{count, plural, one {# minute} other {# minutes}}} h {{count, plural, one {# hour} other {# hours}}} other {{count, plural, one {# day} other {# days}}}}', { count: 12, unit: 'h' })], ['7d', t('sewr.core.dhcp.duration_choice', '{unit, select, m {{count, plural, one {# minute} other {# minutes}}} h {{count, plural, one {# hour} other {# hours}}} other {{count, plural, one {# day} other {# days}}}}', { count: 7, unit: 'd' })]],
				},
				{
					option: 'max_valid_lifetime', label: t('sewr.core.dhcp.prefix_valid_lifetime_at_most', 'Prefix valid lifetime (at most)'), type: 'text', validate: lifetime, placeholder: '90m', depends: raServer,
					suggestions: [['5m', t('sewr.core.dhcp.duration_choice', '{unit, select, m {{count, plural, one {# minute} other {# minutes}}} h {{count, plural, one {# hour} other {# hours}}} other {{count, plural, one {# day} other {# days}}}}', { count: 5, unit: 'm' })], ['90m', t('sewr.core.dhcp.minutes_default', '{count} minutes (default)', { count: 90 })], ['3h', t('sewr.core.dhcp.duration_choice', '{unit, select, m {{count, plural, one {# minute} other {# minutes}}} h {{count, plural, one {# hour} other {# hours}}} other {{count, plural, one {# day} other {# days}}}}', { count: 3, unit: 'h' })], ['12h', t('sewr.core.dhcp.duration_choice', '{unit, select, m {{count, plural, one {# minute} other {# minutes}}} h {{count, plural, one {# hour} other {# hours}}} other {{count, plural, one {# day} other {# days}}}}', { count: 12, unit: 'h' })], ['7d', t('sewr.core.dhcp.duration_choice', '{unit, select, m {{count, plural, one {# minute} other {# minutes}}} h {{count, plural, one {# hour} other {# hours}}} other {{count, plural, one {# day} other {# days}}}}', { count: 7, unit: 'd' })]],
				},
				{ option: 'dhcpv6', label: 'DHCPv6', type: 'select', choices: onMaster(ipv6Modes), default: 'disabled', help: aside('explain', t('sewr.core.dhcp.explain.addresses_and_dns_servers_for', 'Addresses and DNS servers for devices that ask')) },
				{
					option: 'dhcpv6_na', label: t('sewr.core.dhcp.hand_out_addresses_ia_na', 'Hand out addresses (IA_NA)'), type: 'flag', default: '1', depends: { dhcpv6: 'server' },
					help: aside('explain', t('sewr.core.dhcp.explain.dhcpv6_na_help', 'Off: no addresses by DHCPv6, only delegated prefixes and settings.')),
				},
				{
					option: 'dhcpv6_assignall', label: t('sewr.core.dhcp.an_address_from_every_prefix', 'An address from every prefix'), type: 'flag', default: '1', depends: { dhcpv6: 'server', dhcpv6_na: '1' },
					help: aside('explain', t('sewr.core.dhcp.explain.dhcpv6_assignall_help', 'Off: one address from the prefix preferred the longest, and one from any prefix longer than /64.')),
				},
				{
					option: 'dhcpv6_hostidlength', label: t('sewr.core.dhcp.host_id_length_bits', 'Host ID length (bits)'), type: 'number', min: 12, max: 64, placeholder: '12',
					depends: { dhcpv6: 'server', dhcpv6_na: '1' }, help: aside('explain', t('sewr.core.dhcp.explain.dhcpv6_hostidlength_help', 'How many of an address\'s last bits odhcpd picks for a device, 12 to 64')),
				},
				{
					option: 'dhcpv6_pd', label: t('sewr.core.dhcp.delegate_prefixes_to_routers_behind', 'Delegate prefixes to routers behind'), type: 'flag', default: '1', depends: { dhcpv6: 'server' },
					help: aside('explain', t('sewr.core.dhcp.explain.parts_of_the_ipv6_prefixes', 'Parts of the IPv6 prefixes for downstream routers that ask (DHCPv6-PD)')),
				},
				{
					option: 'dhcpv6_pd_min_len', label: t('sewr.core.dhcp.smallest_delegated_prefix_length', 'Smallest delegated prefix (length)'), type: 'number', min: 1, max: 64, placeholder: '62',
					depends: { dhcpv6: 'server', dhcpv6_pd: '1' }, help: aside('explain', t('sewr.core.dhcp.explain.a_router_asking_for_less', 'A router asking for less gets this; empty: the smallest that fits what it asks')),
				},
				{
					option: 'dns', label: t('sewr.core.dhcp.announced_ipv6_dns_servers', 'Announced IPv6 DNS servers'), type: 'list', validate: 'ipaddr', placeholder: 'fd00::53', depends: announces,
					help: aside('explain', t('sewr.core.dhcp.explain.empty_the_router_below_ipv4', 'Empty: the router (below). IPv4 ones only count if odhcpd serves DHCPv4')),
				},
				{
					option: 'dns_service', label: t('sewr.core.dhcp.announce_the_router_as_dns', 'Announce the router as DNS server'), type: 'flag', default: '1',
					depends: announces.map(d => ({ ...d, dns: (x: UciValue) => uciList(x).length === 0 })),
				},
				{
					option: 'dnr', label: t('sewr.core.dhcp.announced_encrypted_dns_servers', 'Announced encrypted DNS servers'), type: 'list', validate: dnr, placeholder: '100 dns.example.com 2001:db8::53 alpn=dot', depends: announces,
					help: aside('explain', t('sewr.core.dhcp.explain.dnr_rfc_9463_priority_name', 'DNR (RFC 9463): priority, name, addresses, parameters (alpn=dot, port=853; _lifetime=0 retires a server). IPv4 addresses only count if odhcpd serves DHCPv4')),
				},
				{ option: 'domain', label: t('sewr.core.dhcp.announced_dns_search_domains', 'Announced DNS search domains'), type: 'list', validate: 'hostname', placeholder: 'lan', depends: announces, help: aside('explain', t('sewr.core.dhcp.explain.by_dhcpv6_and_ra_dnssl', 'By DHCPv6 and RA (DNSSL)')) },
				{
					option: 'ra_dns', label: t('sewr.core.dhcp.announce_dns_in_router_advertisements', 'Announce DNS in router advertisements'), type: 'flag', default: '1', depends: raServer,
					help: aside('explain', t('sewr.core.dhcp.explain.ra_dns_help', 'The DNS servers and search domains (RDNSS and DNSSL, RFC 8106). Off: DHCPv6 announces them alone; encrypted ones go in both')),
				},
				{
					option: 'ntp', label: t('sewr.core.dhcp.announced_ntp_servers', 'Announced NTP servers'), type: 'list', validate: 'host', placeholder: aside('example', t('sewr.core.common.example.placeholder_address_or_name', '{address} or {name}', { address: 'fd00::123', name: 'ntp.example.com' })),
					depends: [{ dhcpv6: 'server' }, { dhcpv6: 'hybrid', master: '0' }], help: aside('explain', t('sewr.core.dhcp.explain.ntp_servers_help', 'DHCPv6 option 56 (RFC 5908)')),
				},
				{ option: 'ndp', label: t('sewr.core.dhcp.ndp_proxy', 'NDP proxy'), type: 'select', choices: onMaster(ndpModes), default: 'disabled', help: aside('explain', t('sewr.core.dhcp.explain.ndp_proxy_help', 'Only for relaying a /64 from the uplink')) },
				{
					option: 'ndproxy_routing', label: t('sewr.core.dhcp.learn_routes_to_proxied_neighbours', 'Learn routes to proxied neighbours'), type: 'flag', default: '1', depends: [{ ndp: 'relay' }, { ndp: 'hybrid' }],
					help: aside('explain', t('sewr.core.dhcp.explain.host_routes_for_the_devices', 'Host routes for the devices whose neighbour messages are relayed')),
				},
				{
					option: 'ndproxy_slave', label: t('sewr.core.dhcp.external_ndp_proxy_slave', 'External NDP proxy slave'), type: 'flag', default: '0', depends: [{ ndp: 'relay', master: '0' }, { ndp: 'hybrid', master: '0' }],
					help: aside('explain', t('sewr.core.dhcp.explain.odhcpd_s_ndproxy_slave_the', 'odhcpd\'s ndproxy_slave: the interface takes part in proxying as an external slave')),
				},
				{
					option: 'master', label: t('sewr.core.dhcp.designated_master_the_uplink_to', 'Designated master (the uplink to relay from)'), type: 'flag', default: '0',
					help: aside('explain', t('sewr.core.dhcp.explain.one_interface_usually_wan6_for', 'One interface, usually wan6, for relay and hybrid modes elsewhere')),
				},
			], serverGroups()),
		},
		{
			id: 'hosts',
			title: t('sewr.core.dhcp.static_leases', 'Static leases'),
			help: aside('explain', t('sewr.core.dhcp.explain.a_fixed_address_and_name_duid', 'A fixed address and name for a host, known by its MAC address, its DUID for DHCPv6, or the name it asks for.')),
			type: 'host',
			rowTitle: v => text(v.name) || text(v.ip) || macs(v)[0] || duids(v)[0] || t('sewr.core.dhcp.new_static_lease', 'New static lease'),
			summary: v => [text(v.name) && text(v.ip), macs(v).join(', '), (text(v.name) || text(v.ip) || macs(v).length ? duids(v) : duids(v).slice(1)).join(', ')].filter(Boolean).join(' · ') || undefined,
			columns: { title: t('sewr.core.common.host', 'Host'), cells: [
				// (what the title is already: not again)
				{ header: t('sewr.core.common.address', 'Address'), cell: v => (text(v.name) ? text(v.ip) : '') },
				{ header: 'MAC', cell: v => (text(v.name) || text(v.ip) ? macs(v) : macs(v).slice(1)).join(', ') },
				{ header: 'DUID', cell: v => (text(v.name) || text(v.ip) || macs(v).length ? duids(v) : duids(v).slice(1)).join(', ') },
			] },
			add: { label: t('sewr.core.dhcp.add_a_static_lease', 'Add a static lease'), values: { dns: '1' } },
			remove: true,
			sortable: true,
			empty: t('sewr.core.dhcp.no_static_leases', 'No static leases.'),
			check: checkHost,
			hint: hintHost,
			fields: [
				{ option: 'name', label: t('sewr.core.common.host_name', 'Host name'), type: 'text', validate: 'hostname' },
				{ option: 'mac', label: t('sewr.core.dhcp.mac_addresses', 'MAC addresses'), type: 'list', validate: hostMAC, placeholder: '00:11:22:33:44:55', help: aside('explain', t('sewr.core.dhcp.explain.more_than_one_the_same', 'More than one: the same address for whichever is on the network')) },
				{
					option: 'duid', label: t('sewr.core.dhcp.duids', 'DUIDs'), type: 'list', validate: duidIaid, placeholder: '000100012c4f7a1b3c22fb112233',
					help: sentences(aside('explain', t('sewr.core.dhcp.explain.duid_help_odhcpd', 'For DHCPv6: the host\'s DUID, or DUID%IAID for one of its interfaces (odhcpd, OpenWrt\'s DHCPv6 server). More than one: the same IPv6 addresses for whichever is on the network.')), protect('warning', t('sewr.core.dhcp.duid_dnsmasq_never_matches', 'dnsmasq-full serving DHCPv6 instead reads a DUID written so as text and never matches it.'))),
				},
				{ option: 'ip', label: t('sewr.core.dhcp.ipv4_address', 'IPv4 address'), type: 'text', validate: leaseIP, help: aside('explain', t('sewr.core.dhcp.explain.ignore_no_dhcp_answers_for', '“ignore”: no DHCP answers for this host')) },
				{
					option: 'hostid', label: t('sewr.core.dhcp.ipv6_token', 'IPv6 token'), type: 'text', validate: hostToken, placeholder: '01a3',
					help: aside('explain', t('sewr.core.dhcp.explain.hostid_help', 'The end of the host\'s DHCPv6 addresses, in hex: 01a3 gives …::1a3. Empty: odhcpd takes the IPv4 address\'s last number (.20 gives …::20).')),
				},
				{ option: 'leasetime', label: t('sewr.core.dhcp.lease_time', 'Lease time'), type: 'text', validate: leaseTime, placeholder: t('sewr.core.dhcp.as_the_interface', 'as the interface'), help: aside('explain', t('sewr.core.dhcp.explain.empty_the_interface_s', 'Empty: the interface\'s')) },
				{ option: 'dns', label: t('sewr.core.dhcp.answer_dns_queries_for_the', 'Answer DNS queries for the host name with this address'), type: 'flag', default: '0', depends: { name: v => text(v) !== '' } },
				{ option: 'tag', label: t('sewr.core.dhcp.host_tags', 'Tags to set'), type: 'list', validate: daemonValidators.setTag, placeholder: 'pxe', help: aside('explain', t('sewr.core.dhcp.explain.host_tags_help', 'The host gets these tags, and with them their options (Tags below)')) },
				{
					option: 'match_tag', label: t('sewr.core.dhcp.host_match_tags', 'Only for requests tagged'), type: 'list', validate: daemonValidators.matchTag, placeholder: 'lan',
					help: aside('explain', t('sewr.core.dhcp.explain.host_match_tags_help', 'The lease applies only to requests with every one of these tags (an interface\'s name is one; ! for without)')),
				},
				instanceField(aside('explain', t('sewr.core.dhcp.explain.host_instance_help', 'The dnsmasq instance that gives this lease'))),
				{ option: 'broadcast', label: t('sewr.core.dhcp.broadcast', 'Answer by broadcast'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.dhcp.explain.broadcast_help', 'For devices that can\'t take an answer sent to them before they have an address')) },
			],
		},
		...daemonSections(),
	],
}));

// the static lease a lease would become, for the "make static" links
export function leasePrefill(l: Pick<Lease, 'mac' | 'ip' | 'hostname'>): FormValues {
	return { mac: [l.mac], ip: l.ip, name: l.hostname && !validators.hostname(l.hostname) ? l.hostname : '' };
}

// the row of the static lease for a MAC address, if one has it
export function hostRowFor(rows: { values: FormValues; removed?: boolean }[], mac: string): number {
	const m = mac.toLowerCase();
	return rows.findIndex(r => !r.removed && macs(r.values).includes(m));
}

// the static lease a DHCPv6 lease would become: its DUID (any IAID), the
// end of its address (a token the init script can read), its name
export function lease6Prefill(l: Pick<Lease6, 'duid' | 'hostid' | 'hostname'>): FormValues {
	return { duid: [l.duid], ...(l.hostid && !hostToken(l.hostid) ? { hostid: l.hostid } : {}), name: l.hostname && !validators.hostname(l.hostname) ? l.hostname : '' };
}

// the row of the static lease for a DUID (alone or with an IAID), if one has it
export function hostRowForDuid(rows: { values: FormValues; removed?: boolean }[], duid: string): number {
	const d = duid.toLowerCase();
	return rows.findIndex(r => !r.removed && duids(r.values).some(x => x === d || x.startsWith(`${d}%`)));
}

// The MAC address in a DUID, as odhcpd takes it to match a static lease
// by MAC (dhcpv6-ia.c): a DUID-LLT (type 1) of 14 bytes, a DUID-LL (type
// 3) of 10, the last 6 bytes; undefined for any other
export function duidMac(duid: string): string | undefined {
	const d = duid.toLowerCase();
	const mac = /^0001[0-9a-f]{12}([0-9a-f]{12})$/.exec(d)?.[1] ?? /^0003[0-9a-f]{4}([0-9a-f]{12})$/.exec(d)?.[1];
	return mac?.match(/../g)!.join(':');
}

// a DHCPv6 lease's static lease: by its DUID, else (as odhcpd matches one)
// by the MAC address in it
export function hostRowForLease6(rows: { values: FormValues; removed?: boolean }[], l: Pick<Lease6, 'duid'>): number {
	const found = hostRowForDuid(rows, l.duid);
	const mac = found < 0 ? duidMac(l.duid) : undefined;
	return mac ? hostRowFor(rows, mac) : found;
}

// the page's sections: the servers and the static leases
export const DHCP = Object.fromEntries(dhcpSettings.sections.map((s, i) => [s.id!, i])) as Record<'servers' | 'hosts' | 'instances' | 'relays' | 'tags' | 'matches' | 'vendorclasses' | 'userclasses' | 'boots' | 'odhcpd' | 'boot6', number>;

// the active leases' titles (polled: LEASES_POLL_MS)
export const ACTIVE_LEASES_TITLE = () => t('sewr.core.dhcp.active_dhcpv4_leases_title', 'Active DHCPv4 leases');
export const ACTIVE_LEASES6_TITLE = () => t('sewr.core.dhcp.active_dhcpv6_leases_title', 'Active DHCPv6 leases');

// "Make static": the lease's static lease if it has one, else a new one
// from it; the row's key, to go to (none if it couldn't be added)
export function makeStatic(form: FormState<DhcpContext>, l: Pick<Lease, 'mac' | 'ip' | 'hostname'>): string | undefined {
	const found = hostRowFor(form.state.sections[DHCP.hosts].rows, l.mac);
	const row = found >= 0 ? found : form.add(DHCP.hosts, leasePrefill(l));
	return row >= 0 ? form.state.sections[DHCP.hosts].rows[row].key : undefined;
}

// the same for a DHCPv6 lease, by its DUID; one static by the MAC address
// in its DUID opens with the DUID added (an edit to save or undo: odhcpd
// knows the host by its MAC already)
export function makeStatic6(form: FormState<DhcpContext>, l: Pick<Lease6, 'duid' | 'hostid' | 'hostname'>): string | undefined {
	const rows = form.state.sections[DHCP.hosts].rows;
	const found = hostRowForLease6(rows, l);
	if (found >= 0 && hostRowForDuid(rows, l.duid) < 0) form.change(DHCP.hosts, 'duid', [...uciList(rows[found].values.duid), l.duid], found);
	const row = found >= 0 ? found : form.add(DHCP.hosts, lease6Prefill(l));
	return row >= 0 ? form.state.sections[DHCP.hosts].rows[row].key : undefined;
}

// an interface's server's row (the page opened for it: dhcp-link.ts)
export const serverRowKey = (view: FormView, iface: string) =>
	view.loaded ? view.sections[DHCP.servers].rows.find(r => r.values.interface === iface)?.key : undefined;

// --- the DNS page: the resolver (dnsmasq), local host names

// a forwarder for every domain: no /domain/ in front, or /#/
const everyDomain = (s: string) => /^(\/#\/)?[0-9a-fA-F:.]+(#|@|$)/.test(s.trim());

function checkResolver(v: FormValues): FormErrors {
	return v.noresolv === '1' && !uciList(v.server).some(everyDomain)
		? { server: t('sewr.core.dhcp.without_the_wan_s_dns', 'Without the WAN\'s DNS servers, add a forwarder for every domain (an address without /domain/ in front)') }
		: {};
}

const rebinding = { rebind_protection: '1' };

export const dnsSettings: FormDef = perLocale((): FormDef => ({
	config: 'dhcp',
	sections: [
		{
			title: t('sewr.core.pages.title.dns', 'DNS'),
			section: '@dnsmasq[0]',
			check: checkResolver,
			fields: [
				{ option: 'domain', label: t('sewr.core.dhcp.local_domain', 'Local domain'), type: 'text', validate: 'hostname', placeholder: 'lan', help: aside('explain', t('sewr.core.dhcp.explain.added_to_the_names_of', 'Added to the names of DHCP clients and local hosts: laptop.lan')) },
				{ option: 'local', label: t('sewr.core.dhcp.answer_locally_for', 'Answer locally for'), type: 'text', validate: domainList, placeholder: '/lan/', help: aside('explain', t('sewr.core.dhcp.explain.names_in_these_domains_are', 'Names in these domains are never asked upstream')) },
				{
					option: 'server', label: t('sewr.core.dhcp.dns_forwarders', 'DNS forwarders'), type: 'list', validate: dnsServer, placeholder: '1.1.1.1',
					help: aside('explain', t('sewr.core.dhcp.explain.upstream_servers_e_g', 'Upstream servers, e.g. 9.9.9.9 or 9.9.9.9#53; /example.com/10.0.0.1 for one domain only')),
				},
				{ option: 'noresolv', label: t('sewr.core.dhcp.ignore_the_dns_servers_of', 'Ignore the DNS servers of the WAN connection'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.dhcp.explain.only_the_forwarders_above_are', 'Only the forwarders above are asked')) },
				{ option: 'rebind_protection', label: t('sewr.core.dhcp.rebind_protection', 'Rebind protection'), type: 'flag', default: '1', help: aside('explain', t('sewr.core.dhcp.explain.drop_upstream_answers_with_private', 'Drop upstream answers with private addresses')) },
				{ option: 'rebind_localhost', label: t('sewr.core.dhcp.allow_loopback_answers', 'Allow loopback answers (127.0.0.0/8)'), type: 'flag', default: '0', depends: rebinding, help: aside('example', t('sewr.core.dhcp.example.e_g_for_dns_block', 'e.g. for DNS block lists')) },
				{ option: 'rebind_domain', label: t('sewr.core.dhcp.domains_allowed_private_answers', 'Domains allowed private answers'), type: 'list', validate: 'hostname', depends: rebinding, placeholder: 'example.com' },
				{ option: 'domainneeded', label: t('sewr.core.dhcp.never_forward_plain_names_without', 'Never forward plain names (without a dot)'), type: 'flag', default: '0' },
				{ option: 'boguspriv', label: t('sewr.core.dhcp.never_forward_reverse_lookups_of', 'Never forward reverse lookups of private addresses'), type: 'flag', default: '1' },
				{ option: 'localservice', label: t('sewr.core.dhcp.answer_only_local_networks', 'Answer only local networks'), type: 'flag', default: '0' },
				{ option: 'cachesize', label: t('sewr.core.dhcp.cache_size', 'Cache size'), type: 'number', min: 0, max: 10000, default: '150', help: aside('explain', t('sewr.core.dhcp.explain.names_0_turns_the_cache', 'Names; 0 turns the cache off')) },
			],
		},
		{
			title: t('sewr.core.dhcp.local_host_names', 'Local host names'),
			help: aside('explain', t('sewr.core.dhcp.explain.names_the_router_answers_with', 'Names the router answers with an address of your choice, e.g. for a server with a fixed address.')),
			type: 'domain',
			rowTitle: v => text(v.name) || t('sewr.core.dhcp.new_host_name', 'New host name'),
			summary: v => text(v.ip) || undefined,
			add: { label: t('sewr.core.dhcp.add_a_host_name', 'Add a host name') },
			remove: true,
			empty: t('sewr.core.dhcp.no_local_host_names', 'No local host names.'),
			fields: [
				{ option: 'name', label: t('sewr.core.common.host_name', 'Host name'), type: 'text', validate: 'hostname', required: true },
				{ option: 'ip', label: t('sewr.core.dhcp.ip_address', 'IP address'), type: 'text', validate: 'ipaddr', required: true },
			],
		},
	],
}));
