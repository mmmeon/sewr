// The firewall (/etc/config/firewall, fw4): the defaults, the zones with
// their networks and forwardings, port forwards (`redirect` sections with a
// DNAT target), traffic rules (`rule`, don't track and DSCP ones too), NAT
// rules (`nat`), IP sets and custom rules (`include`). What a home
// network needs from LuCI's firewall pages (luci-app-firewall's
// view/firewall/{zones,forwards,rules,snats}.js and luci-base's
// firewall.js), with fw4's option names and rules (/usr/share/ucode/fw4.uc).
//
// Zones are anonymous sections named by their `name` option, which
// forwardings, forwards, rules and NAT rules refer to. fw4 skips a section
// that names a zone it doesn't have (a warning in `fw4 check`, nothing
// else), so a reference never dangles here: renaming a zone renames the
// references with it (as LuCI's renameZone does, and a forward's
// reflection zones, NAT rules and fw3's SNAT redirects too), and a zone
// can't be removed while a forward, rule or NAT rule names it; its
// forwardings go with it (as LuCI does: they mean nothing without it).
// Forwardings are shown per zone ("may forward to"), as LuCI does, and
// edited as rows of their own section.
//
// IP sets (`ipset` sections) are named by their `name`, which rules and
// forwards match with their `ipset` option; a set's name is fixed once
// added and a set can't go while something names it. Conntrack helpers
// are fw4's (/usr/share/firewall4/helpers, through sewr-monitor helpers).
//
// Every option fw4 25.12 reads is on the page; those it reads and ignores
// (fw3's, monthdays, extra) show only where set, to remove them. A
// forward, rule or NAT rule with a value the page can't show as it is (a
// family or action fw4 doesn't know, a log prefix of its own) or an option
// a later fw4 reads is read-only here but for its name and on/off, so
// nothing it matches is lost or changed unseen.
//
// Custom rules are fw4's include sections: nftables files put into its
// ruleset at a position (a chain's start or end: the chain named, a zone's
// following the zone's rename), or scripts run after it starts.

import type { CheckContext, Choice, ChoiceContext, Field, FormDef, FormErrors, FormValues, Lock, RowColumns, RowRef, Validator } from './form.ts';
import { validators } from './form.ts';
import type { FormState } from './form-state.ts';
import { type SectionKind, SectionTitle, sectionTitle, toFlag } from './format-value.ts';
import { cidr, isIPv4, isIPv6, maskToPrefix } from './ip.ts';
import { type Lease, leaseCalls, parseLeases } from './leases.ts';
import { call, type Json, uciText as text, uciList, type Uci, type UciSection, type UciValue } from './client.ts';
import { perLocale, perLocaleList, t } from './i18n.ts';
import { chainZone, INCLUDE_POSITIONS, includeChains, includePosition, inNftablesD, POSITION_ALIASES } from './fw4-chains.ts';
import { formatList } from './intl.ts';
import { formatDuration } from './format.ts';
import { aside, inSentence, protect } from './locale.ts';
import { sentences } from './sentences.ts';

// --- what the page loads besides the form

export interface FirewallContext {
	networks: string[]; // the network interfaces (not the loopback)
	hosts: Choice[];    // addresses of the hosts the router knows (static and active leases), for forwards
	macs?: Choice[];    // their MAC addresses, for rules and forwards that match them
	// fw4's conntrack helpers (sewr-monitor helpers); absent: couldn't be
	// read (an older sewr), so helper names aren't checked
	helpers?: Helper[];
	// interfaces whose own `zone` option names a zone (a tunnel's protocol
	// hands it to fw4), by interface
	ifaceZones?: Record<string, string>;
}

export interface Helper {
	name: string;
	description: string;
	family: string;     // any, ipv4, ipv6
	proto: string;
	port: string;
	available: boolean; // its kernel module is loaded (fw4 leaves it out otherwise)
}

// fw4's own helpers file as the package ships it: offered when the
// router's list couldn't be read
export const FW4_HELPERS: Choice[] = perLocaleList((): Choice[] => ([
	['amanda', t('sewr.core.firewall.amanda_backup_and_archiving_proto', 'Amanda backup and archiving proto')], ['ftp', t('sewr.core.firewall.ftp_passive_connection_tracking', 'FTP passive connection tracking')], ['RAS', t('sewr.core.firewall.ras_proto_tracking', 'RAS proto tracking')],
	['Q.931', t('sewr.core.firewall.q_931_proto_tracking', 'Q.931 proto tracking')], ['irc', t('sewr.core.firewall.irc_dcc_connection_tracking', 'IRC DCC connection tracking')], ['netbios-ns', t('sewr.core.firewall.netbios_name_service_broadcast_tracking', 'NetBIOS name service broadcast tracking')],
	['pptp', t('sewr.core.firewall.pptp_vpn_connection_tracking', 'PPTP VPN connection tracking')], ['sane', t('sewr.core.firewall.sane_scanner_connection_tracking', 'SANE scanner connection tracking')], ['sip', t('sewr.core.firewall.sip_voip_connection_tracking', 'SIP VoIP connection tracking')],
	['snmp', t('sewr.core.firewall.snmp_monitoring_connection_tracking', 'SNMP monitoring connection tracking')], ['tftp', t('sewr.core.firewall.tftp_connection_tracking', 'TFTP connection tracking')], ['rtsp', t('sewr.core.firewall.rtsp_connection_tracking', 'RTSP connection tracking')],
]));

// `sewr-monitor helpers`: fw4's helpers file (UCI syntax) as { text,
// truncated }, and which of their modules are loaded ({ modules: [{ name:
// 'nf_conntrack_ftp', loaded: true }] }); undefined without the file
export function parseHelpers(r: Json): Helper[] | undefined {
	if (typeof r?.text !== 'string') return undefined;
	const loaded = new Set((Array.isArray(r.modules) ? r.modules : []).filter((m: any) => m?.loaded === true && typeof m.name === 'string').map((m: any) => m.name));
	const out: Helper[] = [];
	let cur: Record<string, string> | undefined;
	const done = () => {
		if (cur?.name) out.push({
			name: cur.name, description: cur.description ?? '', family: cur.family ?? 'any', proto: cur.proto ?? '', port: cur.port ?? '',
			available: loaded.has(cur.module ?? ''),
		});
	};
	for (const line of (r.text as string).split('\n')) {
		const m = line.match(/^\s*(config|option)\s+(\S+)(?:\s+(?:'([^']*)'|"([^"]*)"|(\S+)))?/);
		if (!m) continue;
		if (m[1] === 'config') {
			done();
			cur = m[2] === 'helper' ? {} : undefined;
		} else if (cur) cur[m[2]] = m[3] ?? m[4] ?? m[5] ?? '';
	}
	done();
	return out;
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

// the hosts a forward can go to: static leases, then active ones, by address
export function hostChoices(statics: UciSection[], leases: Lease[]): Choice[] {
	const out = new Map<string, string>();
	for (const h of statics) {
		const ip = str(h.ip);
		if (isIPv4(ip)) out.set(ip, `${ip} (${str(h.name) || uciList(h.mac as UciValue | undefined)[0] || t('sewr.core.firewall.static_lease', 'static lease')})`);
	}
	for (const l of leases) if (!out.has(l.ip)) out.set(l.ip, `${l.ip} (${l.hostname ?? l.mac})`);
	return [...out].sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
}

// the MAC addresses the router knows, likewise: static leases', then
// active ones', by address
export function macChoices(statics: UciSection[], leases: Lease[]): Choice[] {
	const out = new Map<string, string>();
	for (const h of statics) for (const m of uciList(h.mac as UciValue | undefined))
		if (!validators.mac(m) && !out.has(m.toLowerCase())) out.set(m.toLowerCase(), `${m.toLowerCase()} (${str(h.name) || str(h.ip) || t('sewr.core.firewall.static_lease', 'static lease')})`);
	for (const l of leases) if (!out.has(l.mac.toLowerCase())) out.set(l.mac.toLowerCase(), `${l.mac.toLowerCase()} (${l.hostname ?? l.ip})`);
	return [...out].sort(([a], [b]) => a.localeCompare(b));
}

// The context in one request: the network interfaces, the static leases and
// the active ones. A part that fails is left out.
export async function loadFirewallContext(uci: Uci): Promise<FirewallContext> {
	const [net, hosts, helpers, ...leases] = await uci.ubus.batch<Json>([
		call('uci', 'get', { config: 'network', type: 'interface' }),
		call('uci', 'get', { config: 'dhcp', type: 'host' }),
		call('sewr-monitor', 'helpers'),
		...leaseCalls(),
	]);
	const sections = (r: typeof net): UciSection[] => (r.ok ? Object.values(r.data?.values ?? {}) as UciSection[] : [])
		.sort((a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0));
	const active = parseLeases(leases);
	const helperList = helpers.ok ? parseHelpers(helpers.data) : undefined;
	const ifaceZones = Object.fromEntries(sections(net).filter(s => str(s.zone)).map(s => [s['.name'], str(s.zone)]));
	return {
		networks: sections(net).map(s => s['.name']).filter(n => n !== 'loopback'),
		hosts: hostChoices(sections(hosts), active.status === 'ok' ? active.data : []),
		macs: macChoices(sections(hosts), active.status === 'ok' ? active.data : []),
		...(helperList ? { helpers: helperList } : {}),
		...(Object.keys(ifaceZones).length ? { ifaceZones } : {}),
	};
}

// --- validators

// a zone's name: fw4 takes UCI identifiers (LuCI's ucifw4zonename)
const zoneName: Validator = s => (/^[a-zA-Z_][a-zA-Z0-9_]+$/.test(s) ? undefined : t('sewr.core.firewall.letters_digits_and_at_least', 'Letters, digits and _, at least 2, not starting with a digit'));

// what fw4 takes as an address to match ('network'): an address, or a
// subnet with a prefix or netmask; '!' matches all but it
function isAddressMatch(s: string): boolean {
	const v = s.replace(/^!\s*/, '');
	if (isIPv4(v) || isIPv6(v) || cidr(v, isIPv4, 32) || cidr(v, isIPv6, 128)) return true;
	const [a, m, more] = v.split('/');
	return more === undefined && isIPv4(a) && m !== undefined && maskToPrefix(m) !== undefined;
}
const addressMatch: Validator = s => (isAddressMatch(s) ? undefined : t('sewr.core.firewall.not_an_address_or_subnet', 'Not an address or subnet (e.g. 192.168.1.10, 10.0.0.0/8, fd00::/64; ! for all but)'));

// a port or range, as fw4 takes them (80, 8000-8080, 8000:8080)
const isPortRange = (s: string) => validators.portrange(s) === undefined;

// ports to match: ports and ranges separated by spaces, each with ! for all but
const portMatch: Validator = s => (s.split(/\s+/).every(p => isPortRange(p.replace(/^!/, '')))
	? undefined : t('sewr.core.firewall.not_ports_or_port_ranges', 'Not ports or port ranges (e.g. 22, 8000-8080 or 80 443; ! for all but)'));

// one port or range to match, ! for all but (a forward's external port)
const onePortMatch: Validator = s => (isPortRange(s.replace(/^!/, '')) ? undefined : t('sewr.core.firewall.not_a_port_or_port', 'Not a port or port range (e.g. 8080 or 8000-8080; ! for all but)'));

// ICMP types fw4 knows by name (ipv4_icmptypes and ipv6_icmptypes in
// fw4.uc), or a type's number with an optional code (8, 3/4)
export const ICMP_TYPES = [
	'any', 'echo-reply', 'pong', 'destination-unreachable', 'network-unreachable', 'host-unreachable', 'protocol-unreachable', 'port-unreachable',
	'fragmentation-needed', 'source-route-failed', 'network-unknown', 'host-unknown', 'network-prohibited', 'host-prohibited', 'TOS-network-unreachable',
	'TOS-host-unreachable', 'communication-prohibited', 'host-precedence-violation', 'precedence-cutoff', 'source-quench', 'redirect', 'network-redirect',
	'host-redirect', 'TOS-network-redirect', 'TOS-host-redirect', 'echo-request', 'ping', 'router-advertisement', 'router-solicitation', 'time-exceeded',
	'ttl-exceeded', 'ttl-zero-during-transit', 'ttl-zero-during-reassembly', 'parameter-problem', 'ip-header-bad', 'required-option-missing',
	'timestamp-request', 'timestamp-reply', 'address-mask-request', 'address-mask-reply', 'no-route', 'address-unreachable', 'packet-too-big',
	'bad-header', 'unknown-header-type', 'unknown-option', 'multicast-listener-query', 'multicast-listener-report', 'multicast-listener-done',
	'neighbour-solicitation', 'neighbor-solicitation', 'neighbour-advertisement', 'neighbor-advertisement', 'router-renumbering', 'node-info-query',
	'node-info-response', 'inverse-neighbour-discovery-solicitation-message', 'inverse-neighbor-discovery-solicitation-message',
	'inverse-neighbour-discovery-advertisement-message', 'inverse-neighbor-discovery-advertisement-message', 'v2-multicast-listener-report',
	'home-agent-address-discovery-request-message', 'home-agent-address-discovery-reply-message', 'mobile-prefix-solicitation',
	'mobile-prefix-advertisement', 'certification-path-solicitation-message', 'certification-path-advertisement-message', 'seamoby-protocol-message',
	'multicast-router-advertisement', 'multicast-router-solicitation', 'multicast-router-termination', 'fmipv6-message', 'rpl-control-message',
	'ilnpv6-locator-update-message', 'duplicate-address-request', 'duplicate-address-confirmation', 'mpl-control-message', 'extended-echo-request',
	'extended-ping', 'extended-echo-reply', 'extended-pong',
];
const icmpType: Validator = s => {
	if (ICMP_TYPES.includes(s)) return undefined;
	const m = s.match(/^(\d{1,3})(?:\/(\d{1,3}))?$/);
	return m && +m[1] <= 255 && (m[2] === undefined || +m[2] <= 255) ? undefined : t('sewr.core.firewall.not_an_icmp_type_fw4', 'Not an ICMP type fw4 knows (e.g. echo-request, or a number with a code: 3/4)');
};

// a mark (fw4's parse_mark): a number, decimal or 0x hex, up to 32 bits,
// with an optional /mask; invert: '!' for all but (a match)
const markNumber = (s: string) => /^(0x[0-9a-f]{1,8}|\d{1,10})$/i.test(s) && Number(s) <= 0xFFFFFFFF;
const markOf = (invert: boolean): Validator => s => {
	const [n, mask, more] = (invert ? s.replace(/^!\s*/, '') : s).split('/');
	return markNumber(n) && (mask === undefined || markNumber(mask)) && more === undefined ? undefined
		: t('sewr.core.firewall.a_mark_with_an_optional', '{invert, select, yes {A mark, with an optional mask (e.g. 0x10 or 0x10/0xff); ! for all but} other {A mark, with an optional mask (e.g. 0x10 or 0x10/0xff)}}', { invert: invert ? 'yes' : 'no' });
};
const markMatch = markOf(true), markSet = markOf(false);

// a rate (fw4's parse_limit): packets per second (the default), minute,
// hour or day (any start of the word), ! for over it
const LIMIT_UNITS = ['second', 'minute', 'hour', 'day'];
const limit: Validator = s => {
	// (fw4's parse_limit: the unit in lower case)
	const m = s.replace(/^!\s*/, '').match(/^(\d+)(?:\/([a-z]+))?$/);
	return m && +m[1] > 0 && (!m[2] || LIMIT_UNITS.some(u => u.startsWith(m[2]))) ? undefined
		: t('sewr.core.firewall.a_rate_packets_per_second', 'A rate: packets per second, minute, hour or day (e.g. 10/second, 60/minute)');
};
const count: Validator = s => (/^[1-9]\d{0,9}$/.test(s) ? undefined : t('sewr.core.firewall.a_whole_number_1_or', 'A whole number, 1 or more'));

// a time of day (fw4's parse_time): hh:mm or hh:mm:ss
const time: Validator = s => {
	const m = s.match(/^(\d{1,2})(?::(\d{1,2})(?::(\d{1,2}))?)?$/);
	return m && +m[1] <= 23 && +(m[2] ?? 0) <= 59 && +(m[3] ?? 0) <= 59 ? undefined : t('sewr.core.firewall.a_time_of_day_hh', 'A time of day, hh:mm or hh:mm:ss (00:00 to 23:59:59)');
};
// a date (fw4's parse_date): yyyy-mm-dd from 1970 to 2038, optionally
// with Thh:mm:ss
const date: Validator = s => {
	const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:T(.+))?$/);
	const ok = !!m && +m[1] >= 1970 && +m[1] <= 2038 && +m[2] >= 1 && +m[2] <= 12 && +m[3] >= 1
		&& +m[3] <= new Date(Date.UTC(+m[1], +m[2], 0)).getUTCDate() && (m[4] === undefined || time(m[4]) === undefined);
	return ok ? undefined : t('sewr.core.firewall.a_date_yyyy_mm_dd', 'A date, yyyy-mm-dd (1970 to 2038)');
};
// week days (fw4's parse_weekdays: any start of a day's name), ! for all but
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
// (fw4 splits them on blanks only: a comma is part of a day it can't read)
const days = (s: string) => s.replace(/^!\s*/, '').split(/\s+/).filter(Boolean);
const weekdays: Validator = s => (days(s).length && days(s).every(d => d.length >= 2 && DAYS.some(x => x.toLowerCase().startsWith(d.toLowerCase())))
	? undefined : t('sewr.core.firewall.days_of_the_week_e', 'Days of the week, e.g. Mon Tue Fri (! for all but)'));
const monthdays: Validator = s => (days(s).length && days(s).every(d => /^\d{1,2}$/.test(d) && +d >= 1 && +d <= 31)
	? undefined : t('sewr.core.firewall.not_month_days', 'Days of the month, 1 to 31 (e.g. 1 15)'));

// an IP set's name (fw4's identifier)
const ipsetName: Validator = s => (/^[a-zA-Z_.][a-zA-Z0-9/_.-]*$/.test(s) ? undefined : t('sewr.core.firewall.letters_digits_and_not_starting', 'Letters, digits and _ . / -, not starting with a digit, / or -'));
// a set match (fw4's parse_setmatch): a set's name, then which address
// each of its fields is if not the set's own (src or dest), ! for not in it
export function parseSetMatch(s: string): { name: string; dirs: string[]; invert: boolean } {
	const [name = '', ...dirs] = s.replace(/^!\s*/, '').split(/[\s,]+/).filter(Boolean);
	return { name, dirs: dirs.map(d => (d === 'dst' ? 'dest' : d)), invert: /^\s*!/.test(s) };
}
const setMatch: Validator = s => {
	const m = parseSetMatch(s);
	return m.name && !ipsetName(m.name) && m.dirs.length <= 3 && m.dirs.every(d => d === 'src' || d === 'dest') ? undefined
		: t('sewr.core.firewall.a_set_s_name_then', 'A set\'s name, then src or dest for each of its fields if not the set\'s own (e.g. blocklist, or blocklist dest; ! for not in it)');
};
// an IP set's field (fw4's parse_ipsettype; 'set' it doesn't take)
const SET_TYPES = ['ip', 'port', 'mac', 'net'];
export function parseSetType(s: string): { dir: 'src' | 'dest'; type: string } | undefined {
	const m = s.match(/^(?:(src|dst|dest)_)?(.+)$/);
	return m && SET_TYPES.includes(m[2]) ? { dir: m[1] && m[1] !== 'src' ? 'dest' : 'src', type: m[2] } : undefined;
}
const setType: Validator = s => (parseSetType(s) ? undefined : t('sewr.core.firewall.a_field_ip_net_mac', 'A field: ip, net, mac or port, src_ or dest_ first for the other direction (e.g. src_ip, dest_port)'));
// a helper's name, as fw4's helpers have them
const helperName = (invert: boolean): Validator => s => (/^[a-zA-Z0-9_.-]+$/.test(invert ? s.replace(/^!\s*/, '') : s) ? undefined : t('sewr.core.firewall.not_a_helper_s_name', 'Not a helper\'s name (e.g. ftp)'));

// a MAC address to match (fw4's parse_mac), ! for all but
const macMatch: Validator = s => (validators.mac(s.replace(/^!\s*/, '')) ? t('sewr.core.firewall.not_a_mac_to_match', 'Not a MAC address (e.g. 00:11:22:33:44:55; ! for all but)') : undefined);

// a DSCP class or value (fw4's parse_dscp: a class's name in any case, or
// 0 to 63, decimal or 0x hex); invert: ! for all but (a match)
export const DSCP_CLASSES = ['CS0', 'CS1', 'CS2', 'CS3', 'CS4', 'CS5', 'CS6', 'CS7', 'BE', 'LE', 'AF11', 'AF12', 'AF13', 'AF21', 'AF22', 'AF23', 'AF31', 'AF32', 'AF33',
	'AF41', 'AF42', 'AF43', 'EF'];
const dscpOf = (invert: boolean): Validator => s => {
	const v = invert ? s.replace(/^!\s*/, '') : s;
	return DSCP_CLASSES.includes(v.toUpperCase()) || (/^([0-9]{1,2}|0x[0-9a-f]{1,2})$/i.test(v) && Number(v) <= 63) ? undefined
		: t('sewr.core.firewall.not_a_dscp_class', '{invert, select, yes {A DSCP class (e.g. CS1, AF41, EF) or value 0 to 63; ! for all but} other {A DSCP class (e.g. CS1, AF41, EF) or value 0 to 63}}', { invert: invert ? 'yes' : 'no' });
};
const dscpMatch = dscpOf(true), dscpSet = dscpOf(false);

// a rule's device (fw4 takes its name as nft's iifname or oifname: * at
// the end for every device whose name starts so)
const ruleDevice: Validator = s => (/^[^\s/:!*"'+]{1,15}\*?$/.test(s) ? undefined : t('sewr.core.firewall.not_a_device_name', 'A device\'s name, at most 15 characters (e.g. eth1, wg0; tun* for every tun device)'));
// a zone's device (fw4's: ! for all but, + at the end for every device
// whose name starts so)
const zoneDevice: Validator = s => (/^(!\s*)?[^\s/:!*"'+]{1,15}\+?$/.test(s) ? undefined : t('sewr.core.firewall.not_a_zone_device', 'A device\'s name, at most 15 characters (e.g. tun0; tun+ for every tun device; ! for all but)'));

// a rate without ! (a SYN-flood or log limit: fw4 takes the rate alone)
const rate: Validator = s => (s.trim().startsWith('!') ? t('sewr.core.firewall.a_rate_packets_per_second', 'A rate: packets per second, minute, hour or day (e.g. 10/second, 60/minute)') : limit(s));

// an IP set's timeout: seconds (0: entries stay until removed; nft takes
// up to about 24 days, 2147483 s, as LuCI says)
const seconds: Validator = s => (/^[0-9]{1,7}$/.test(s) && +s <= 2147483 ? undefined : t('sewr.core.firewall.seconds_0_to', 'Seconds, 0 to 2147483 (0: entries stay until removed)'));

// a chain for an include (fw4's identifier)
const chainName: Validator = s => (/^[a-zA-Z_.][a-zA-Z0-9/_.-]*$/.test(s) ? undefined : t('sewr.core.firewall.not_a_chain_name', 'A chain\'s name: letters, digits and _, e.g. input or forward_lan'));

export const firewallValidators = {
	zoneName, addressMatch, portMatch, onePortMatch, icmpType, markMatch, markSet, limit, count, date, time, weekdays, monthdays, ipsetName, setMatch, setType,
	macMatch, dscpMatch, dscpSet, ruleDevice, zoneDevice, rate, seconds, chainName,
};

// --- choices

const POLICIES: Choice[] = perLocaleList((): Choice[] => ([['ACCEPT', t('sewr.core.firewall.accept', 'Accept')], ['REJECT', t('sewr.core.firewall.reject', 'Reject')], ['DROP', t('sewr.core.firewall.drop', 'Drop')]]));
const policyLabel = (p: string) => { const label = POLICIES.find(([c]) => c === p.toUpperCase())?.[1]; return label === undefined ? p : inSentence(label); };

// what a zone's policy is unset: the defaults' (as edited), fw4's drop if
// they have none
const defaultPolicy = (ctx: { section(id: string): RowRef[] }, option: string) =>
	text(ctx.section('defaults')[0]?.values[option]) || 'DROP';

const zonePolicyChoices = (option: string) => (ctx: ChoiceContext<FirewallContext>): Choice[] => [
	...POLICIES,
	// unset: as the defaults
	...(text(ctx.values[option]) === '' ? [['', t('sewr.core.firewall.as_the_defaults', 'As the defaults ({policy})', { policy: policyLabel(defaultPolicy(ctx, option)) })] as Choice] : []),
];

// the zones' names as edited (rows not removed), in their order
export const zoneNames = (ctx: { section(id: string): RowRef[] }) =>
	ctx.section('zones').map(z => text(z.values.name)).filter((n, i, all) => n && all.indexOf(n) === i);

// a zone reference: the zones, plus any zone ('*') and the router itself
// ('') where a section takes them
const zoneChoices = (opts: { any?: string; device?: string } = {}) => (ctx: ChoiceContext<FirewallContext>): Choice[] => [
	...zoneNames(ctx).map((n): Choice => [n, n]),
	...(opts.any ? [['*', opts.any] as Choice] : []),
	...(opts.device ? [['', opts.device] as Choice] : []),
];

const PROTOS: Choice[] = perLocaleList((): Choice[] => ([['tcp udp', t('sewr.core.firewall.tcp_and_udp', 'TCP and UDP')], ['tcp', 'TCP'], ['udp', 'UDP']]));
const RULE_PROTOS: Choice[] = perLocaleList((): Choice[] => ([...PROTOS, ['icmp', 'ICMP'], ['all', t('sewr.core.firewall.any', 'Any')]]));
const NAT_PROTOS: Choice[] = perLocaleList((): Choice[] => ([['all', t('sewr.core.firewall.any', 'Any')], ...PROTOS, ['icmp', 'ICMP']]));
// fw4's other names for them
const PROTO_ALIASES = { tcpudp: 'tcp udp', 'udp tcp': 'tcp udp', any: 'all', '*': 'all' };

const protoLabel = (v: UciValue | undefined) => {
	const p = uciList(v).join(' ');
	return [...RULE_PROTOS, ...NAT_PROTOS].find(([c]) => c === p)?.[1] ?? p.toUpperCase();
};

// ports mean something only for TCP and UDP (fw4 skips a rule with ports
// and neither)
const withPorts = (v: UciValue) => uciList(v).length === 0 || uciList(v).some(p => ['tcp', 'udp', 'tcpudp'].includes(p.toLowerCase()));

const FAMILIES: Choice[] = perLocaleList((): Choice[] => [['', t('sewr.core.firewall.set_family_any_short', 'IPv4 and IPv6')], ['ipv4', t('sewr.core.firewall.family_ipv4_only', 'IPv4 only')], ['ipv6', t('sewr.core.firewall.family_ipv6_only', 'IPv6 only')]]);

const TARGETS: Choice[] = perLocaleList((): Choice[] => ([['ACCEPT', t('sewr.core.firewall.accept', 'Accept')], ['REJECT', t('sewr.core.firewall.reject', 'Reject')], ['DROP', t('sewr.core.firewall.drop', 'Drop')]]));
// a rule's: also a helper or a mark for what it matches
// (fw4's targets, LuCI's choices: NOTRACK is LuCI's "don't track")
const RULE_TARGETS: Choice[] = perLocaleList((): Choice[] => ([...TARGETS, ['NOTRACK', t('sewr.core.firewall.notrack_target', 'Don\'t track (no connection tracking)')],
	['HELPER', t('sewr.core.firewall.assign_a_conntrack_helper', 'Assign a conntrack helper')], ['MARK', t('sewr.core.firewall.set_a_firewall_mark', 'Set a firewall mark')],
	['DSCP', t('sewr.core.firewall.set_a_dscp_class', 'Set a DSCP class')]]));
// a DSCP's choices: its classes (any value 0 to 63 typed)
const DSCP_CHOICES: Choice[] = DSCP_CLASSES.filter(c => c !== 'LE').map((c): Choice => [c, c]);

// what traffic is rejected with: fw4's reject codes (nft sends a TCP
// reset only to TCP: other traffic it would drop)
const REJECT_CODES: Choice[] = perLocaleList((): Choice[] => ([
	['tcp-reset', t('sewr.core.firewall.reject_tcp_reset', 'TCP reset')], ['port-unreachable', t('sewr.core.firewall.reject_port_unreachable', 'Port unreachable (ICMP)')],
	['admin-prohibited', t('sewr.core.firewall.reject_admin_prohibited', 'Administratively prohibited (ICMP)')], ['host-unreachable', t('sewr.core.firewall.reject_host_unreachable', 'Host unreachable (ICMP)')],
	['no-route', t('sewr.core.firewall.reject_no_route', 'No route (ICMP)')],
]));

// a zone's logging (fw4's log: a bit for the filter table's drops and
// rejects, one for MSS clamping's mangle rule)
const ZONE_LOG: Choice[] = perLocaleList((): Choice[] => ([
	['', t('sewr.core.firewall.zone_log_off', 'Off')], ['1', t('sewr.core.firewall.zone_log_filter', 'Dropped and rejected traffic')],
	['2', t('sewr.core.firewall.zone_log_mangle', 'MSS clamping')], ['3', t('sewr.core.firewall.zone_log_both', 'Both')],
]));

// where an include goes in fw4's ruleset (fw4's parse_includeposition:
// any start of a word, postpend for append)
const POSITIONS: Choice[] = perLocaleList((): Choice[] => {
	const label: Record<typeof INCLUDE_POSITIONS[number], string> = {
		'ruleset-prepend': t('sewr.core.firewall.position_ruleset_prepend', 'Before fw4\'s table (its own tables)'),
		'ruleset-append': t('sewr.core.firewall.position_ruleset_append', 'After fw4\'s table (its own tables)'),
		'table-prepend': t('sewr.core.firewall.position_table_prepend', 'In fw4\'s table, before its chains (sets, chains)'),
		'table-append': t('sewr.core.firewall.position_table_append', 'In fw4\'s table, after its chains (sets, chains)'),
		'chain-prepend': t('sewr.core.firewall.position_chain_prepend', 'At the start of one of fw4\'s chains (rules)'),
		'chain-append': t('sewr.core.firewall.position_chain_append', 'At the end of one of fw4\'s chains (rules)'),
	};
	return INCLUDE_POSITIONS.map((p): Choice => [p, label[p]]);
});
const INCLUDE_TYPES: Choice[] = perLocaleList((): Choice[] => ([
	['nftables', t('sewr.core.firewall.include_nftables', 'nftables rules (a .nft file)')], ['script', t('sewr.core.firewall.include_script', 'A shell script, run after the firewall starts')],
]));

// the helpers to offer: the router's, else fw4's usual ones
const helperChoices = (ctx: { context?: FirewallContext }): Choice[] =>
	ctx.context?.helpers?.map((h): Choice => [h.name, h.available ? t('sewr.core.firewall.helper_choice', '{description} ({name})', { description: h.description || h.name, name: h.name }) : t('sewr.core.firewall.helper_choice_not_loaded', '{description} ({name}), module not loaded', { description: h.description || h.name, name: h.name })]) ?? FW4_HELPERS;

// the IP sets' names (as edited), with their comments
const ipsetChoices = (ctx: { section(id: string): RowRef[] }): Choice[] =>
	ctx.section('ipsets').filter(r => text(r.values.name)).map((r): Choice => [text(r.values.name), text(r.values.comment) ? `${text(r.values.name)} (${text(r.values.comment)})` : text(r.values.name)]);

const SET_FAMILIES: Choice[] = perLocaleList((): Choice[] => [['ipv4', 'IPv4'], ['ipv6', 'IPv6'], ['any', t('sewr.core.firewall.set_family_any', 'IPv4 and IPv6 (MAC addresses and ports only)')]]);
// a family in a set's summary
const setFamily = (f: string) => (f === 'any' ? t('sewr.core.firewall.set_family_any_short', 'IPv4 and IPv6') : SET_FAMILIES.find(([x]) => x === f)?.[1] ?? f);
const NAT_TARGETS: Choice[] = perLocaleList((): Choice[] => ([
	['MASQUERADE', t('sewr.core.firewall.masquerade_the_outgoing_interface_s', 'Masquerade (the outgoing interface\'s address)')],
	['SNAT', t('sewr.core.firewall.rewrite_to_a_given_address', 'Rewrite to a given address or port (SNAT)')],
	['ACCEPT', t('sewr.core.firewall.nat_accept', 'No rewriting')],
]));

// --- locks: options this page doesn't show

// Every option fw4 25.12 reads is on the page (those it ignores shown
// where set, to remove them); a row locks only for a value the page can't
// show as it is (an address family or action fw4 doesn't know, a log
// prefix of its own), or an option a later fw4 reads.

// the options fw4 reads per section type (parse_redirect, parse_rule,
// parse_nat in /usr/share/ucode/fw4.uc, OpenWrt 25.12)
const FW4_OPTIONS = {
	redirect: ['enabled', 'name', 'family', 'src', 'dest', 'ipset', 'helper', 'proto', 'src_ip', 'src_mac', 'src_port', 'src_dip',
		'src_dport', 'dest_ip', 'dest_port', 'extra', 'limit', 'limit_burst', 'utc_time', 'start_date', 'stop_date', 'start_time', 'stop_time',
		'weekdays', 'monthdays', 'mark', 'reflection', 'reflection_src', 'reflection_zone', 'counter', 'log', 'log_limit', 'target'],
	rule: ['enabled', 'name', 'family', 'src', 'dest', 'device', 'direction', 'ipset', 'helper', 'set_helper', 'proto', 'src_ip',
		'src_mac', 'src_port', 'dest_ip', 'dest_port', 'icmp_type', 'extra', 'limit', 'limit_burst', 'utc_time', 'start_date', 'stop_date',
		'start_time', 'stop_time', 'weekdays', 'monthdays', 'mark', 'set_mark', 'set_xmark', 'dscp', 'set_dscp', 'counter', 'log', 'log_limit', 'target'],
	nat: ['enabled', 'name', 'family', 'src', 'device', 'ipset', 'proto', 'src_ip', 'src_port', 'snat_ip', 'snat_port', 'dest_ip', 'dest_port',
		'extra', 'limit', 'limit_burst', 'connlimit_ports', 'utc_time', 'start_date', 'stop_date', 'start_time', 'stop_time', 'weekdays',
		'monthdays', 'mark', 'counter', 'log', 'target'],
};

// how the lock names an option ('the option x' for others)
const TIME = ['start_date', 'stop_date', 'start_time', 'stop_time', 'weekdays', 'monthdays', 'utc_time'];
const MORE: Record<string, string> = perLocale((): Record<string, string> => ({
	src_mac: t('sewr.core.firewall.more.src_mac', 'source MAC addresses'), src_port: t('sewr.core.firewall.source_ports', 'source ports'), src_dip: t('sewr.core.firewall.an_external_address', 'an external address'), src_ip: t('sewr.core.firewall.source_addresses', 'source addresses'),
	icmp_type: t('sewr.core.firewall.icmp_types', 'ICMP types'), ipset: t('sewr.core.firewall.more.ipset', 'an IP set'), helper: t('sewr.core.firewall.more.helper', 'a conntrack helper'), set_helper: t('sewr.core.firewall.more.helper', 'a conntrack helper'),
	mark: t('sewr.core.firewall.more.mark', 'a firewall mark'), set_mark: t('sewr.core.firewall.more.mark', 'a firewall mark'), set_xmark: t('sewr.core.firewall.more.mark', 'a firewall mark'), dscp: t('sewr.core.firewall.more.dscp', 'DSCP'), set_dscp: t('sewr.core.firewall.more.dscp', 'DSCP'),
	limit: t('sewr.core.firewall.more.limit', 'a rate limit'), limit_burst: t('sewr.core.firewall.more.limit', 'a rate limit'), device: t('sewr.core.firewall.more.device', 'a device'), direction: t('sewr.core.firewall.more.device', 'a device'), extra: t('sewr.core.firewall.extra_arguments', 'extra arguments'),
	reflection_zone: t('sewr.core.firewall.reflection_zones', 'reflection zones'), reflection_src: t('sewr.core.firewall.more.reflection_src', 'a reflection source'), connlimit_ports: t('sewr.core.firewall.connection_limits', 'connection limits'),
	counter: t('sewr.core.firewall.counter_settings', 'counter settings'), log: t('sewr.core.firewall.more.log', 'logging'), log_limit: t('sewr.core.firewall.more.log', 'logging'), family: t('sewr.core.firewall.more.family', 'an address family'),
	...Object.fromEntries(TIME.map(o => [o, t('sewr.core.firewall.more.time', 'a time restriction')])),
}));

// Every option fw4 reads that the section doesn't show locks a row (a
// hidden field too, unless the page checks it: checked), so nothing a
// row matches on is out of sight
function lockFor(id: string, fw4: string[], what: 'port_forward' | 'rule' | 'nat', checked: string[], extra?: (o: Record<string, UciValue>) => string[]) {
	let unseen: string[] | undefined;
	return (o: Record<string, UciValue>): Lock | undefined => {
		unseen ??= (() => {
			const shown = new Set(firewallSettings.sections.find(s => s.id === id)!.fields.filter(f => !f.hidden).map(f => f.option));
			return fw4.filter(x => !shown.has(x) && !checked.includes(x));
		})();
		const found = [...new Set([...unseen.filter(x => x in o).map(x => MORE[x] ?? t('sewr.core.common.the_option', 'the option {option}', { option: x })), ...extra?.(o) ?? []])];
		const prefix = logPrefix(o);
		return found.length
			? { reason: [t('sewr.core.firewall.locked', '{what, select, port_forward {This port forward also has {options}, which sewr doesn\'t edit: change it in LuCI. Here it can be renamed and switched on or off.} rule {This rule also has {options}, which sewr doesn\'t edit: change it in LuCI. Here it can be renamed and switched on or off.} other {This NAT rule also has {options}, which sewr doesn\'t edit: change it in LuCI. Here it can be renamed and switched on or off.}}', { what, options: formatList(found, 'unit') }), prefix === undefined ? '' : t('sewr.core.firewall.log_prefix_own', 'It logs with a prefix of its own ({prefix}), which the page can\'t show.', { prefix })].filter(Boolean).join(' '), editable: ['name', 'enabled'] }
			: undefined;
	};
}

// a family fw4 doesn't know: it skips the section
const badFamily = (o: Record<string, UciValue>) =>
	('family' in o && sectionFamily(o.family) === 'invalid' ? [t('sewr.core.firewall.the_address_family_which_fw4', 'the address family {family}, which fw4 doesn\'t know (it skips the section)', { family: str(o.family) })] : []);

// a log value fw4 doesn't read as on or off (parse_bool): it's the log
// prefix itself, which the page's flag can't show (said after the lock's
// sentence, with the prefix)
const FW4_BOOL = ['1', 'on', 'true', 'yes', '0', 'off', 'false', 'no'];
const logPrefix = (o: Record<string, UciValue>) => ('log' in o && !FW4_BOOL.includes(str(o.log)) ? str(o.log) : undefined);
const ownLogPrefix = (o: Record<string, UciValue>) => (logPrefix(o) !== undefined ? [MORE.log] : []);

const redirectLock = lockFor('forwards', FW4_OPTIONS.redirect, 'port_forward', ['target'], o => [...badFamily(o), ...ownLogPrefix(o)]);
const ruleLock = lockFor('rules', FW4_OPTIONS.rule, 'rule', [],
	o => [...(str(o.target) && !RULE_TARGETS.some(([tv]) => tv === str(o.target).toUpperCase()) ? [t('sewr.core.firewall.the_action', 'the action {target}', { target: str(o.target) })] : []), ...badFamily(o), ...ownLogPrefix(o)]);
const natLock = lockFor('nats', FW4_OPTIONS.nat, 'nat', [], o => [...badFamily(o), ...ownLogPrefix(o)]);

export const firewallLocks = { redirect: redirectLock, rule: ruleLock, nat: natLock };

// --- checks

// whether an edit changes an option (a new row: all of them)
const moves = (ctx: CheckContext) => (o: string) => !ctx.changed || o in ctx.changed;

// zone references (src, dest) that name no zone (as edited)
// and, as fw4 infers a section's family (infer_family): its own, then
// each zone's it names; one restricted to the other family makes fw4 skip it
function checkZoneRefs(v: FormValues, ctx: CheckContext<FirewallContext>, options: string[]): FormErrors {
	const errors: FormErrors = {};
	const names = zoneNames(ctx), moved = moves(ctx);
	const own = sectionFamily(v.family);
	let family = own === 'invalid' ? undefined : own;
	// whose family the others must have: the rule's own, or a zone's
	let byZone = family ? undefined : '';
	for (const o of options) {
		const z = text(v[o]);
		if (!z || z === '*') continue;
		if (moved(o) && !names.includes(z)) {
			errors[o] = t('sewr.core.firewall.there_s_no_zone', 'There\'s no zone {zone}', { zone: z });
			continue;
		}
		const zf = sectionFamily(ctx.section('zones').find(r => text(r.values.name) === z)?.values.family);
		if (!zf || zf === 'invalid' || zf === family) continue;
		if (!family) {
			family = zf;
			byZone = z;
		} else if (moved('family') || options.some(moved)) {
			errors[o] = t('sewr.core.firewall.zone_is_only_but_is', '{by, select, own {Zone {zone} is {zone_family} only, but its own family is {family}: fw4 would skip this} other {Zone {zone} is {zone_family} only, but zone {by_zone} is {family}: fw4 would skip this}}', { zone: z, zone_family: familyName(zf), by: byZone === undefined ? 'own' : 'zone', by_zone: byZone ?? '', family: familyName(family) });
		}
	}
	return errors;
}

// the address family of what a section matches, as fw4 infers it
const familyOf = (a: string) => (a.replace(/^!\s*/, '').includes(':') ? 'ipv6' : 'ipv4');

// a family option as fw4 reads it (parse_family, case and all): unset,
// any, all or * is both; 'invalid' makes fw4 skip the section
export function sectionFamily(v: UciValue | undefined): 'ipv4' | 'ipv6' | 'invalid' | undefined {
	const f = text(v);
	if (!f || f === 'any' || f === 'all' || f === '*') return undefined;
	if (f === 'inet' || f.includes('4')) return 'ipv4';
	if (f.includes('6')) return 'ipv6';
	return 'invalid';
}

const familyName = (f: string) => (f === 'ipv4' ? 'IPv4' : 'IPv6');

// addresses of the other family than the section's are skipped by fw4
function checkFamily(v: FormValues, ctx: CheckContext<FirewallContext>, options: string[]): FormErrors {
	const family = sectionFamily(v.family), moved = moves(ctx);
	if (!family || family === 'invalid') return {};
	for (const o of options) {
		const wrong = uciList(v[o]).find(a => familyOf(a) !== family);
		if (wrong && (moved(o) || moved('family'))) return { [o]: t('sewr.core.firewall.isn_t_as_the_family', '{wrong} isn\'t {family}, as the family says', { wrong, family: family === 'ipv4' ? 'IPv4' : 'IPv6' }) };
	}
	return {};
}

// helpers fw4 doesn't have make it skip the section (its option is
// invalid); checked only once the router said which it has
function checkHelpers(v: FormValues, ctx: CheckContext<FirewallContext>, options: string[]): FormErrors {
	const known = ctx.context?.helpers, moved = moves(ctx);
	if (!known) return {};
	for (const o of options) {
		const unknown = uciList(v[o]).map(h => h.replace(/^!\s*/, '')).find(h => !known.some(k => k.name === h));
		if (unknown && moved(o)) return { [o]: t('sewr.core.firewall.the_router_has_no_conntrack', 'The router has no conntrack helper {unknown}: fw4 would skip this', { unknown }) };
	}
	return {};
}

// a helper whose kernel module isn't loaded: fw4 leaves it out
function hintHelpers(v: FormValues, ctx: CheckContext<FirewallContext>, options: string[]): FormErrors {
	const moved = moves(ctx);
	for (const o of options) {
		const off = uciList(v[o]).map(h => h.replace(/^!\s*/, '')).find(h => ctx.context?.helpers?.some(k => k.name === h && !k.available));
		if (off && moved(o)) return { [o]: t('sewr.core.firewall.helper_s_kernel_module_isn', 'Helper {off}\'s kernel module isn\'t loaded (kmod-nf-nathelper(-extra)): fw4 leaves it out until it is', { off }) };
	}
	return {};
}

// the IP sets' fields, by name (as edited, those switched on: fw4 skips the others)
function setTypes(ctx: { section(id: string): RowRef[] }, name: string): { type: string; dir: string }[] | undefined {
	const set = ctx.section('ipsets').find(r => text(r.values.name) === name && r.values.enabled !== '0');
	return set && uciList(set.values.match).map(m => parseSetType(m) ?? { type: '?', dir: 'src' });
}

// a set match (rules and forwards): a set the config has and is on (fw4
// skips the section otherwise), ports only with TCP or UDP, no
// destination MAC (fw4 can't match it)
function checkSetMatch(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const m = moves(ctx);
	if (!text(v.ipset) || !(m('ipset') || m('proto'))) return {};
	const match = parseSetMatch(text(v.ipset));
	const types = setTypes(ctx, match.name);
	if (!types) return { ipset: t('sewr.core.firewall.there_s_no_ip_set', 'There\'s no IP set {name} (switched on): fw4 would skip this', { name: match.name }) };
	if (types.some(tv => tv.type === 'port') && !withPorts(v.proto) && !uciList(v.proto).some(p => ['all', 'any', '*'].includes(p)))
		return { ipset: t('sewr.core.firewall.set_matches_ports_the_protocol', 'Set {name} matches ports: the protocol needs TCP or UDP', { name: match.name }) };
	if (types.some((tv, i) => tv.type === 'mac' && (match.dirs[i] ?? tv.dir) === 'dest')) return { ipset: t('sewr.core.firewall.set_would_match_a_destination', 'Set {name} would match a destination MAC address, which fw4 can\'t', { name: match.name }) };
	return {};
}

// A log prefix of the section's name (log on: fw4 writes "name: "), at
// most nft's 127 bytes, or nft refuses the whole ruleset
export const LOG_PREFIX_MAX = 127;
function checkLog(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const m = moves(ctx);
	if (v.log !== '1' || !(m('log') || m('name'))) return {};
	return new TextEncoder().encode(`${text(v.name)}: `).length > LOG_PREFIX_MAX
		? { name: t('sewr.core.firewall.name_too_long_to_log', 'Too long to log by: fw4 logs with the name as the prefix, which nft takes up to {max} bytes', { max: LOG_PREFIX_MAX - 2 }) } : {};
}

// a rate limit's burst means nothing without the rate
function checkLimit(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const m = moves(ctx);
	return text(v.limit_burst) && !text(v.limit) && (m('limit') || m('limit_burst')) ? { limit_burst: t('sewr.core.firewall.give_a_rate_limit_for', 'Give a rate limit for the burst') } : {};
}

function checkZone(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const errors: FormErrors = {};
	const zones = ctx.section('zones'), me = zones[ctx.index];
	const name = text(v.name);
	if (moves(ctx)('name') && name && zones.some(z => z.key !== me?.key && text(z.values.name) === name)) errors.name = t('sewr.core.firewall.another_zone_is_called', 'Another zone is called {name}', { name });
	// a family the sections naming the zone don't have: fw4 would skip them
	// (not those off: fw4 leaves them out first)
	const family = sectionFamily(v.family);
	if (moves(ctx)('family') && name && (family === 'ipv4' || family === 'ipv6')) {
		const other = (['forwards', 'rules', 'nats', 'forwardings'] as const).flatMap(id => ctx.section(id).map(r => ({ id, r })))
			.find(({ r }) => toFlag(text(r.values.enabled)) !== '0' && ['src', 'dest'].some(o => text(r.values[o]) === name) && ['ipv4', 'ipv6'].includes(sectionFamily(r.values.family) ?? '') && sectionFamily(r.values.family) !== family);
		if (other) {
			const what = other.id === 'forwardings' ? t('sewr.core.firewall.the_forwarding_start', 'The forwarding {from} → {to}', { from: text(other.r.values.src), to: text(other.r.values.dest) })
				: SectionTitle(other.id === 'forwards' ? 'port_forward' : other.id === 'rules' ? 'rule' : 'nat', text(other.r.values.name));
			errors.family = t('sewr.core.firewall.zone_family_users', '{what} names this zone and is {family} only: fw4 would skip it', { what, family: familyName(sectionFamily(other.r.values.family)!) });
		}
	}
	return { ...errors, ...checkHelpers(v, ctx, ['helper']) };
}

// a network in two zones: fw4 takes it, but its traffic is matched by the
// first zone's rules. A renamed zone that interfaces name in their own
// zone option (the network config's, not this page's)
function hintZone(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const was = text(ctx.before?.name);
	const named = Object.entries(ctx.context?.ifaceZones ?? {}).filter(([, z]) => z === was).map(([i]) => i);
	if (was && text(v.name) !== was && named.length)
		return {
			name: t('sewr.core.firewall.zone_named_elsewhere', '{count, plural, one {{names} names zone {zone} in the network config (option zone): change it there in LuCI, or it won\'t be in this zone} other {{names} name zone {zone} in the network config (option zone): change it there in LuCI, or they won\'t be in this zone}}', { count: named.length, names: formatList(named, 'unit'), zone: was }),
		};
	const hints = hintHelpers(v, ctx, ['helper']);
	if (!moves(ctx)('network')) return hints;
	const zones = ctx.section('zones'), me = zones[ctx.index];
	const had = uciList(ctx.before?.network);
	for (const n of uciList(v.network)) {
		if (had.includes(n)) continue;
		const other = zones.find(z => z.key !== me?.key && uciList(z.values.network).includes(n));
		if (other) return { ...hints, network: t('sewr.core.firewall.is_in_zone_too_remove', '{network} is in zone {zone} too: remove it there, or traffic from it may be treated as that zone\'s', { network: n, zone: text(other.values.name) }) };
	}
	return hints;
}

// An IP set as fw4 takes it: a field to match, IPv4 or IPv6 for addresses
// and networks, entries with a value per field, of the set's family
function checkIpset(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const errors: FormErrors = {};
	const m = moves(ctx);
	const sets = ctx.section('ipsets'), me = sets[ctx.index];
	const name = text(v.name);
	if (m('name') && name && sets.some(z => z.key !== me?.key && text(z.values.name) === name)) errors.name = t('sewr.core.firewall.another_ip_set_is_called', 'Another IP set is called {name}', { name });
	const types = uciList(v.match).map(parseSetType);
	if ((m('match') || m('family')) && !types.length) errors.match = t('sewr.core.firewall.give_the_field_s_it', 'Give the field(s) it matches (e.g. src_ip)');
	const family = text(v.family) || 'ipv4';
	const any = sectionFamily(family) === undefined;
	if ((m('match') || m('family')) && any && types.some(tv => tv?.type === 'ip' || tv?.type === 'net'))
		errors.family = t('sewr.core.firewall.addresses_and_networks_need_ipv4', 'Addresses and networks need IPv4 or IPv6: a set holds one family');
	if ((m('entry') || m('match') || m('family')) && types.length && types.every(Boolean)) {
		for (const e of uciList(v.entry)) {
			const parts = e.trim().split(/\s+/);
			const bad = parts.length !== types.length
				? t('sewr.core.firewall.give_values_between_spaces', '{count, plural, one {{entry}: give one value ({match})} other {{entry}: give # values, between spaces ({match})}}', { count: types.length, entry: e, match: uciList(v.match).join(' ') })
				: parts.map((p, i) => setEntryError(p, types[i]!.type, any ? undefined : sectionFamily(family) as 'ipv4' | 'ipv6')).find(Boolean);
			if (bad) {
				errors.entry = bad;
				break;
			}
		}
	}
	// more entries than its size: nft refuses the whole ruleset
	const size = Number(text(v.maxelem));
	if ((m('maxelem') || m('entry')) && size > 0 && uciList(v.entry).length > size)
		errors.maxelem = t('sewr.core.firewall.more_entries_than_size', 'It has {count} entries: nft refuses a set with more than its size', { count: uciList(v.entry).length });
	return errors;
}

// one value of an entry, for a field of the set (fw4's parse_ipsetentry)
function setEntryError(p: string, type: string, family?: 'ipv4' | 'ipv6'): string | undefined {
	const ip = (s: string) => (family === 'ipv6' ? isIPv6(s) : isIPv4(s));
	if (type === 'mac') return validators.mac(p) && t('sewr.core.firewall.isn_t_a_mac_address', '{entry} isn\'t a MAC address', { entry: p });
	if (type === 'port') return isPortRange(p) ? undefined : t('sewr.core.firewall.isn_t_a_port_or', '{entry} isn\'t a port or range', { entry: p });
	const ok = type === 'net' ? ip(p) || cidr(p, ip, family === 'ipv6' ? 128 : 32) : ip(p);
	return ok ? undefined : t('sewr.core.firewall.isn_t_an_as_the', '{type, select, net {{entry} isn\'t an {family} address or network, as the set\'s family} other {{entry} isn\'t an {family} address, as the set\'s family}}', { entry: p, family: family === 'ipv6' ? 'IPv6' : 'IPv4', type });
}

// a timeout takes the set's own entries out too, until the firewall
// loads them again (nft gives every element the set's timeout)
function hintIpset(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const m = moves(ctx);
	return Number(text(v.timeout)) > 0 && (uciList(v.entry).length || text(v.loadfile)) && (m('timeout') || m('entry') || m('loadfile'))
		? { timeout: t('sewr.core.firewall.own_entries_expire', 'Its own entries expire after this too, and come back only when the firewall reloads') } : {};
}

// what names an IP set (as edited)
function ipsetUsers(ctx: { section(id: string): RowRef[] }, set: string): string[] {
	const named = (r: RowRef) => parseSetMatch(text(r.values.ipset)).name === set;
	return [
		...ctx.section('forwards').filter(named).map(r => sectionTitle('port_forward', text(r.values.name))),
		...ctx.section('rules').filter(named).map(r => sectionTitle('rule', text(r.values.name))),
	];
}

function checkRemoveIpset(_name: string, values: FormValues, ctx: CheckContext<FirewallContext>): string | undefined {
	const users = text(values.name) ? ipsetUsers(ctx, text(values.name)) : [];
	return users.length ? t('sewr.core.firewall.matches_it_change_or_remove', '{count, plural, one {Can\'t be removed: {users} matches it. Change or remove it first.} other {Can\'t be removed: {users} match it. Change or remove them first.}}', { count: users.length, users: users.join(', ') }) : undefined;
}

// what names a zone, by section (as edited), for removing it
export function zoneUsers(ctx: { section(id: string): RowRef[] }, zone: string): string[] {
	const named = (r: RowRef, options: string[]) => options.some(o => uciList(r.values[o]).includes(zone));
	const title = (r: RowRef, kind: SectionKind) => sectionTitle(kind, text(r.values.name));
	return [
		...ctx.section('forwards').filter(r => named(r, ['src', 'dest', 'reflection_zone'])).map(r => title(r, 'port_forward')),
		...ctx.section('snats').filter(r => named(r, ['src', 'dest'])).map(r => title(r, 'snat')),
		...ctx.section('rules').filter(r => named(r, ['src', 'dest'])).map(r => title(r, 'rule')),
		...ctx.section('nats').filter(r => named(r, ['src'])).map(r => title(r, 'nat')),
		...ctx.section('forwardings').filter(r => named(r, ['src', 'dest']))
			.map(r => t('sewr.core.firewall.the_forwarding', 'the forwarding {from} → {to}', { from: text(r.values.src), to: text(r.values.dest) })),
	];
}

// the files of the custom rules that go into a zone's chains
const zoneIncludes = (ctx: { section(id: string): RowRef[] }, zone: string): string[] =>
	ctx.section('includes').filter(r => inChain(r.values) && chainZone(text(r.values.chain))?.[1] === zone).map(r => text(r.values.path));

// A zone can't go while something names it (fw4 would skip those) or
// custom rules go into its chains (fw4 would leave them out)
function checkRemoveZone(_name: string, values: FormValues, ctx: CheckContext<FirewallContext>): string | undefined {
	const zone = text(values.name);
	const users = zone ? zoneUsers(ctx, zone) : [], files = zone ? zoneIncludes(ctx, zone) : [];
	const said = [
		users.length ? t('sewr.core.firewall.names_change_or_remove_it', '{count, plural, one {Can\'t be removed: {users} names {zone}. Change or remove it first.} other {Can\'t be removed: {users} name {zone}. Change or remove them first.}}', { count: users.length, users: users.join(', '), zone }) : '',
		files.length ? t('sewr.core.firewall.zone_includes_change_first', '{count, plural, one {Can\'t be removed: the custom rules in {files} go into one of {zone}\'s chains. Change or remove that include first.} other {Can\'t be removed: the custom rules in {files} go into {zone}\'s chains. Change or remove those includes first.}}', { count: files.length, files: formatList(files, 'unit'), zone }) : '',
	].filter(Boolean);
	return said.length ? said.join(' ') : undefined;
}

function checkForwarding(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const errors = checkZoneRefs(v, ctx, ['src', 'dest']);
	if (text(v.src) && text(v.src) === text(v.dest)) errors.dest = t('sewr.core.firewall.a_zone_forwards_within_itself', 'A zone forwards within itself by its own forward policy');
	return errors;
}

function checkRedirect(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const errors = checkZoneRefs(v, ctx, ['src', 'dest']);
	// fw4: a DNAT needs a source zone, and not any zone
	if (text(v.src) === '*' && moves(ctx)('src')) errors.src = t('sewr.core.firewall.a_port_forward_comes_in', 'A port forward comes in from one zone');
	return { ...checkSetMatch(v, ctx), ...checkHelpers(v, ctx, ['helper']), ...checkLimit(v, ctx), ...checkLog(v, ctx), ...errors, ...checkFamily(v, ctx, ['src_ip', 'src_dip', 'dest_ip']) };
}

// A forward to the router itself, or to an address the internal zone
// doesn't have, does what it says, but likely not what was meant
function hintRedirect(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const m = moves(ctx);
	const hints = hintHelpers(v, ctx, ['helper']);
	if (!(m('dest_ip') || m('src_dport') || m('dest_port'))) return hints;
	if (!text(v.dest_ip)) return { ...hints, dest_ip: t('sewr.core.firewall.empty_connections_go_to_the', 'Empty: connections go to the router itself (on the internal port)') };
	return hints;
}

// fw4: a helper's rule needs a source zone and the helper; a mark's the
// mark to set or XOR (set_mark is taken over set_xmark: one of them)
function checkTarget(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const m = moves(ctx), target = text(v.target).toUpperCase();
	if (target === 'HELPER') {
		if ((m('target') || m('src')) && (!text(v.src) || text(v.src) === '*')) return { src: t('sewr.core.firewall.a_helper_is_assigned_to', 'A helper is assigned to traffic from one zone') };
		if (!text(v.set_helper) && (m('target') || m('set_helper'))) return { set_helper: t('sewr.core.common.required', 'Required') };
	}
	// fw4: don't track needs a source zone (its rules go in the zone's
	// notrack chain), DSCP the class to set
	if (target === 'NOTRACK' && (m('target') || m('src')) && (!text(v.src) || text(v.src) === '*'))
		return { src: t('sewr.core.firewall.notrack_from_one_zone', 'Untracked traffic is chosen per zone: pick the zone it comes from') };
	if (target === 'DSCP' && !text(v.set_dscp) && (m('target') || m('set_dscp'))) return { set_dscp: t('sewr.core.common.required', 'Required') };
	if (target === 'MARK' && (m('target') || m('set_mark') || m('set_xmark'))) {
		if (!text(v.set_mark) && !text(v.set_xmark)) return { set_mark: t('sewr.core.firewall.give_a_mark_to_set', 'Give a mark to set, or one to XOR') };
		if (text(v.set_mark) && text(v.set_xmark)) return { set_xmark: t('sewr.core.firewall.give_one_a_mark_to', 'Give one: a mark to set or one to XOR (fw4 takes the set one)') };
	}
	return {};
}

function checkRule(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	return {
		...checkSetMatch(v, ctx), ...checkHelpers(v, ctx, ['helper', 'set_helper']), ...checkLimit(v, ctx), ...checkTarget(v, ctx), ...checkLog(v, ctx),
		...checkZoneRefs(v, ctx, ['src', 'dest']), ...checkFamily(v, ctx, ['src_ip', 'dest_ip']),
	};
}

// A rule that accepts everything from a zone: likely a port or address left out
function hintRule(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const m = moves(ctx);
	const hints = hintHelpers(v, ctx, ['helper', 'set_helper']);
	if (!['target', 'src', 'dest', 'dest_port', 'src_ip', 'proto', 'src_mac', 'device', 'dscp'].some(m)) return hints;
	const open = text(v.target).toUpperCase() === 'ACCEPT' && text(v.src) && !text(v.dest_port) && !uciList(v.src_ip).length && !uciList(v.dest_ip).length
		&& !text(v.ipset) && !uciList(v.icmp_type).length && !uciList(v.src_mac).length && !text(v.device) && !text(v.dscp);
	if (!open) return hints;
	const zone = (z: string) => (z === '*' ? 'any' : 'zone');
	return { ...hints, dest_port: t('sewr.core.firewall.no_port_or_address_this', 'No port or address: this accepts all {protocol} traffic from {from, select, any {every zone} other {zone {from_zone}}} to {to, select, router {the router} any {every zone} other {zone {to_zone}}}', {
		protocol: protoLabel(v.proto), from: zone(text(v.src)), from_zone: text(v.src), to: text(v.dest) === '' ? 'router' : zone(text(v.dest)), to_zone: text(v.dest),
	}) };
}

function checkNat(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const errors = checkZoneRefs(v, ctx, ['src']);
	const m = moves(ctx);
	// fw4: SNAT needs an address or a port to rewrite to
	if (text(v.target) === 'SNAT' && !text(v.snat_ip) && !text(v.snat_port) && (m('target') || m('snat_ip') || m('snat_port')))
		errors.snat_ip = t('sewr.core.firewall.give_an_address_or_a', 'Give an address or a port to rewrite to');
	return { ...checkLimit(v, ctx), ...checkLog(v, ctx), ...errors, ...checkFamily(v, ctx, ['src_ip', 'dest_ip', 'snat_ip']) };
}

// --- includes

const positionOf = (v: FormValues) => includePosition(text(v.position));
const inChain = (v: FormValues) => text(v.type) === 'nftables' && positionOf(v).startsWith('chain-');


// An include as fw4 takes it: an nftables file not in /etc/nftables.d; a
// chain fw4's ruleset has (it leaves the include out otherwise)
function checkInclude(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const errors: FormErrors = {};
	const m = moves(ctx);
	if ((m('path') || m('type')) && text(v.type) === 'nftables' && inNftablesD(text(v.path)))
		errors.path = t('sewr.core.firewall.include_twice', 'fw4 includes the files in /etc/nftables.d anyway: this would put it in twice. Use another directory (e.g. /etc/sewr/nftables)');
	if (inChain(v) && (m('chain') || m('position') || m('type'))) {
		const chain = text(v.chain);
		if (!chain) errors.chain = t('sewr.core.common.required', 'Required');
		else if (!includeChains(zoneNames(ctx), positionOf(v)).includes(chain))
			errors.chain = t('sewr.core.firewall.no_such_chain', 'fw4\'s ruleset has no chain {chain} {position, select, start {to put this at the start of} other {to put this in}}: it would leave the include out', { chain, position: positionOf(v) === 'chain-prepend' ? 'start' : 'end' });
	}
	return errors;
}

// A zone's NAT chain is there only while the zone needs it; a script runs
// as root, unchecked; /etc/firewall.user is fw3's (iptables), which fw4
// runs only when told it's written for it
function hintInclude(v: FormValues, ctx: CheckContext<FirewallContext>): FormErrors {
	const m = moves(ctx);
	const zc = chainZone(text(v.chain));
	if (inChain(v) && zc && ['dstnat', 'srcnat'].includes(zc[0]) && (m('chain') || m('position')))
		return { chain: t('sewr.core.firewall.nat_chain_while', '{chain, select, dstnat {fw4 has this chain only while zone {zone} has port forwards} other {fw4 has this chain only while zone {zone} masquerades or has NAT rules}}', { chain: zc[0], zone: zc[1] }) };
	if (text(v.type) !== 'nftables' && text(v.path) === '/etc/firewall.user' && (m('path') || m('type') || m('fw4_compatible')))
		return { path: t('sewr.core.firewall.firewall_user', 'fw3\'s custom rules: iptables commands, which don\'t work with fw4. Write them as nftables rules in a file of their own instead') };
	if (text(v.type) !== 'nftables' && (m('path') || m('type')))
		return { path: t('sewr.core.firewall.script_runs_as_root', 'Runs as root after every firewall start; nothing checks it') };
	return {};
}

// --- summaries

const zoneRef = (z: UciValue | undefined, device = t('sewr.core.firewall.the_router', 'the router')) => (text(z) === '*' ? t('sewr.core.firewall.any_zone', 'any zone') : text(z) || device);
const off = (v: FormValues) => (v.enabled === '0' ? t('sewr.core.firewall.rule_off', 'off') : '');
const join = (parts: string[]) => parts.filter(Boolean).join(' · ');

function zoneSummary(v: FormValues): string {
	return join([
		uciList(v.network).join(', ')
			|| [uciList(v.device).length ? t('sewr.core.firewall.summary_devices', 'devices {devices}', { devices: uciList(v.device).join(', ') }) : '',
				uciList(v.subnet).length ? t('sewr.core.firewall.summary_subnets', 'subnets {subnets}', { subnets: uciList(v.subnet).join(', ') }) : '']
				.filter(Boolean).join(', ')
			|| t('sewr.core.firewall.no_networks', 'no networks'),
		t('sewr.core.firewall.zone_policies', 'in {input}, out {output}, within {forward}', { input: policyLabel(text(v.input) || '…'), output: policyLabel(text(v.output) || '…'), forward: policyLabel(text(v.forward) || '…') }),
		v.masq === '1' || v.masq6 === '1' ? t('sewr.core.firewall.masquerading_family', '{family, select, both {masquerading IPv4 and IPv6} ipv6 {masquerading IPv6} other {masquerading}}', { family: v.masq === '1' && v.masq6 === '1' ? 'both' : v.masq6 === '1' ? 'ipv6' : 'ipv4' }) : '',
		text(v.log) && text(v.log) !== '0' ? t('sewr.core.firewall.summary_logging', 'logging') : '',
		uciList(v.helper).length ? t('sewr.core.firewall.summary_helpers', 'helpers {helpers}', { helpers: uciList(v.helper).join(', ') }) : '',
	]);
}

// where a port forward sends it: the address (none: the router) and port
// (none: the one it came to)
function redirectTarget(v: FormValues): string {
	const int = text(v.dest_port) || text(v.src_dport);
	return `${text(v.dest_ip) || t('sewr.core.firewall.the_router', 'the router')}${int ? `:${int}` : ''}`;
}

function redirectSummary(v: FormValues): string {
	const ext = text(v.src_dport);
	return join([
		ext ? t('sewr.core.firewall.forward_port_summary', '{protocol} port {port} from {zone} → {target}', { protocol: protoLabel(v.proto), port: ext, zone: zoneRef(v.src), target: redirectTarget(v) })
			: t('sewr.core.firewall.forward_summary', '{protocol} from {zone} → {target}', { protocol: protoLabel(v.proto), zone: zoneRef(v.src), target: redirectTarget(v) }),
		...moreSummary(v),
		off(v),
	]);
}

// what a rule, forward or NAT rule matches besides, and when
function moreSummary(v: FormValues): string[] {
	const tv = [
		uciList(v.weekdays).join(' '), text(v.start_time) || text(v.stop_time) ? `${text(v.start_time) || '00:00'}–${text(v.stop_time) || '23:59'}` : '',
		text(v.start_date) || text(v.stop_date) ? t('sewr.core.firewall.date_range', '{start} to {stop}', { start: text(v.start_date) || '…', stop: text(v.stop_date) || '…' }) : '',
	].filter(Boolean).join(', ');
	return [
		uciList(v.icmp_type).length ? uciList(v.icmp_type).join(', ') : '',
		uciList(v.src_mac).length ? t('sewr.core.firewall.summary_mac', 'from {macs}', { macs: uciList(v.src_mac).join(', ') }) : '',
		text(v.device) ? t('sewr.core.firewall.summary_device', '{direction, select, out {out through {device}} other {in through {device}}}', { direction: ['out', 'egress'].includes(text(v.direction)) ? 'out' : 'in', device: text(v.device) }) : '',
		text(v.dscp) ? t('sewr.core.firewall.summary_dscp', 'DSCP {dscp}', { dscp: text(v.dscp) }) : '',
		text(v.ipset) ? t('sewr.core.firewall.summary_set', 'set {set}', { set: text(v.ipset) }) : '',
		text(v.mark) ? t('sewr.core.common.summary_mark', 'mark {mark}', { mark: text(v.mark) }) : '',
		text(v.helper) ? t('sewr.core.firewall.summary_helper', 'helper {helper}', { helper: text(v.helper) }) : '',
		text(v.limit) ? (text(v.limit_burst) ? t('sewr.core.firewall.at_most_burst', 'at most {limit} (burst {burst})', { limit: text(v.limit), burst: text(v.limit_burst) }) : t('sewr.core.firewall.at_most', 'at most {limit}', { limit: text(v.limit) })) : '',
		tv && v.utc_time === '1' ? t('sewr.core.firewall.summary_utc', '{time} UTC', { time: tv }) : tv,
		v.log === '1' ? t('sewr.core.firewall.summary_logged', 'logged') : '',
	];
}

function ruleAction(v: FormValues): string {
	const target = text(v.target).toUpperCase();
	if (target === 'HELPER') return t('sewr.core.firewall.helper_for', 'helper {helper} for', { helper: text(v.set_helper) || '?' });
	if (target === 'NOTRACK') return t('sewr.core.firewall.notrack_action', 'don\'t track');
	if (target === 'DSCP') return t('sewr.core.firewall.dscp_on', 'DSCP {dscp} on', { dscp: text(v.set_dscp) || '?' });
	if (target === 'MARK') return text(v.set_xmark) && !text(v.set_mark) ? t('sewr.core.firewall.xor_mark_on', 'XOR mark {mark} on', { mark: text(v.set_xmark) }) : t('sewr.core.firewall.mark_on', 'mark {mark} on', { mark: text(v.set_mark) || '?' });
	return target ? t('sewr.core.firewall.rule_action', '{target, select, ACCEPT {accept} REJECT {reject} DROP {drop} other {{target_word}}}', { target, target_word: target.toLowerCase() }) : t('sewr.core.firewall.no_action', 'no action');
}

function ruleSummary(v: FormValues): string {
	const ports = text(v.dest_port);
	return join([
		ports ? t('sewr.core.firewall.rule_port_summary', '{action} {protocol} port {port} from {from} to {to}', { action: ruleAction(v), protocol: protoLabel(v.proto), port: ports, from: zoneRef(v.src), to: zoneRef(v.dest) })
			: t('sewr.core.firewall.rule_summary', '{action} {protocol} from {from} to {to}', { action: ruleAction(v), protocol: protoLabel(v.proto), from: zoneRef(v.src), to: zoneRef(v.dest) }),
		...moreSummary(v),
		text(v.family) === 'ipv4' ? 'IPv4' : text(v.family) === 'ipv6' ? 'IPv6' : '',
		off(v),
	]);
}

function ipsetSummary(v: FormValues): string {
	const n = uciList(v.entry).length;
	return join([
		t('sewr.core.firewall.ipset_fields_family', '{fields}, {family}', { fields: uciList(v.match).join(' ') || t('sewr.core.firewall.no_fields', 'no fields'), family: setFamily(text(v.family) || 'ipv4') }),
		n ? t('sewr.core.firewall.entry_count', '{count, plural, one {# entry} other {# entries}}', { count: n }) : '',
		Number(text(v.maxelem)) > 0 ? t('sewr.core.firewall.summary_size', 'at most {size}', { size: text(v.maxelem) }) : '',
		Number(text(v.timeout)) > 0 ? t('sewr.core.firewall.summary_timeout', 'entries expire after {duration}', { duration: formatDuration(Number(text(v.timeout))) }) : '',
		text(v.loadfile) ? t('sewr.core.firewall.summary_from_file', 'from {file}', { file: text(v.loadfile) }) : '',
		text(v.comment),
		off(v),
	]);
}

// an include: what it is and where it goes
function includeSummary(v: FormValues): string {
	const position = includePosition(text(v.position));
	return join([
		text(v.type) === 'nftables'
			? t('sewr.core.firewall.include_where', '{position, select, ruleset_prepend {before fw4\'s table} ruleset_append {after fw4\'s table} table_prepend {in fw4\'s table, first} chain_prepend {at the start of chain {chain}} chain_append {at the end of chain {chain}} other {in fw4\'s table, last}}', { position: position.replace('-', '_'), chain: text(v.chain) || '?' })
			: t('sewr.core.firewall.include_script_summary', 'a script run after the firewall starts'),
		off(v),
	]);
}

// what a NAT rule does to what it matches
function natAction(v: FormValues): string {
	const target = text(v.target);
	return target === 'SNAT' ? t('sewr.core.firewall.rewrite_to', 'rewrite to {address}', { address: [text(v.snat_ip), text(v.snat_port)].filter(Boolean).join(':') }) : target === 'ACCEPT' ? t('sewr.core.firewall.no_rewriting', 'no rewriting') : t('sewr.core.firewall.masquerade', 'masquerade');
}

function natSummary(v: FormValues): string {
	return join([
		t('sewr.core.firewall.nat_summary', '{has_from, select, yes {{has_to, select, yes {{action} out of {zone} from {from} to {to}} other {{action} out of {zone} from {from}}}} other {{has_to, select, yes {{action} out of {zone} to {to}} other {{action} out of {zone}}}}}', { action: natAction(v), zone: zoneRef(v.src, t('sewr.core.firewall.any_zone', 'any zone')), has_from: text(v.src_ip) ? 'yes' : 'no', from: text(v.src_ip), has_to: text(v.dest_ip) ? 'yes' : 'no', to: text(v.dest_ip) }),
		...moreSummary(v),
		off(v),
	]);
}

// the rules' columns: what each matches, and the rest of its summary
// (more: what it matches besides, when, whether it's off)
const also = (v: FormValues, ...more: string[]) => join([...moreSummary(v), ...more, off(v)]);
const portOf = (p: UciValue | undefined) => (text(p) ? t('sewr.core.common.summary_port', 'port {port}', { port: text(p) }) : '');

const redirectColumns: RowColumns = perLocale((): RowColumns => ({
	title: t('sewr.core.common.name', 'Name'),
	cells: [
		{ header: t('sewr.core.common.protocol', 'Protocol'), cell: v => protoLabel(v.proto) },
		{ header: t('sewr.core.firewall.from_label', 'From'), cell: v => [zoneRef(v.src), portOf(v.src_dport)].filter(Boolean).join(' ') },
		{ header: t('sewr.core.firewall.to_label', 'To'), cell: redirectTarget },
		{ header: t('sewr.core.firewall.also', 'Also'), cell: v => also(v) },
	],
}));

const ruleColumns: RowColumns = perLocale((): RowColumns => ({
	title: t('sewr.core.common.name', 'Name'),
	cells: [
		{ header: t('sewr.core.firewall.action', 'Action'), cell: ruleAction },
		{ header: t('sewr.core.common.protocol', 'Protocol'), cell: v => [protoLabel(v.proto), portOf(v.dest_port)].filter(Boolean).join(' ') },
		{ header: t('sewr.core.firewall.from_label', 'From'), cell: v => zoneRef(v.src) },
		{ header: t('sewr.core.firewall.to_label', 'To'), cell: v => zoneRef(v.dest) },
		{ header: t('sewr.core.firewall.also', 'Also'), cell: v => also(v, text(v.family) === 'ipv4' ? 'IPv4' : text(v.family) === 'ipv6' ? 'IPv6' : '') },
	],
}));

const natColumns: RowColumns = perLocale((): RowColumns => ({
	title: t('sewr.core.common.name', 'Name'),
	cells: [
		{ header: t('sewr.core.firewall.does', 'Does'), cell: natAction },
		{ header: t('sewr.core.firewall.out_of_label', 'Out of'), cell: v => zoneRef(v.src, t('sewr.core.firewall.any_zone', 'any zone')) },
		{ header: t('sewr.core.firewall.from_label', 'From'), cell: v => text(v.src_ip) },
		{ header: t('sewr.core.firewall.to_label', 'To'), cell: v => text(v.dest_ip) },
		{ header: t('sewr.core.firewall.also', 'Also'), cell: v => also(v) },
	],
}));

// --- the page

const enabled = perLocale(() => ({ option: 'enabled', label: t('sewr.core.common.on', 'On'), type: 'flag', default: '1' } as const));
const name = (placeholder: string) => ({ option: 'name', label: t('sewr.core.common.name', 'Name'), type: 'text', placeholder } as const);
const ports = { proto: withPorts };

type FwField = Field<FirewallContext>;

// the groups a row's rarer fields are folded into (field-groups.ts)
const GROUPS = perLocale(() => ({
	matches: { id: 'matches', label: t('sewr.core.firewall.group_matches', 'More matches') },
	limit: { id: 'limit', label: t('sewr.core.firewall.group_limit', 'Rate limiting') },
	time: { id: 'time', label: t('sewr.core.firewall.group_time', 'Time restrictions') },
	log: { id: 'log', label: t('sewr.core.firewall.group_log', 'Logging and counting') },
	nat: { id: 'nat', label: t('sewr.core.firewall.group_nat', 'Masquerading (NAT)') },
	loopback: { id: 'loopback', label: t('sewr.core.firewall.group_loopback', 'NAT loopback') },
	devices: { id: 'devices', label: t('sewr.core.firewall.group_devices', 'Devices and subnets') },
	helpers: { id: 'helpers', label: t('sewr.core.firewall.group_helpers', 'Connection helpers') },
}));
type GroupId = keyof typeof GROUPS;
// fields in a group
const inGroup = (g: GroupId, ...fields: FwField[]): FwField[] => fields.map(f => ({ ...f, group: GROUPS[g] }));
const isSet = (v: UciValue) => uciList(v).length > 0;
const withIcmp = (v: UciValue) => uciList(v).some(p => ['icmp', 'icmpv6', 'ipv6-icmp', '1', '58'].includes(p.toLowerCase()));

// a zone reference, which follows the zone when it's renamed
const zoneRefField = (option: string, label: string, more: Partial<FwField>): FwField => ({ option, label, type: 'select', tracked: true, ...more });

const icmpField: FwField = perLocale((): FwField => ({
	option: 'icmp_type', label: t('sewr.core.firewall.icmp_types', 'ICMP types'), type: 'list', validate: icmpType, placeholder: t('sewr.core.common.placeholder_any', 'any'), depends: { proto: withIcmp }, clearWhenHidden: true,
	help: aside('example', t('sewr.core.firewall.example.icmp_types_help', 'e.g. echo-request, destination-unreachable, packet-too-big, or a number (3/4 with a code); none: all of them')),
}));
const setMatchField: FwField = perLocale((): FwField => ({
	option: 'ipset', label: t('sewr.core.firewall.ip_set', 'IP set'), type: 'text', validate: setMatch, placeholder: t('sewr.core.common.placeholder_none', 'none'), suggestions: ipsetChoices,
	help: aside('explain', t('sewr.core.firewall.explain.only_traffic_in_this_set', 'Only traffic in this set (its addresses, ports or MACs); after its name, src or dest per field to match the other way round; ! for not in it')),
}));
const helperMatch = (invert: boolean): FwField => ({
	option: 'helper', label: t('sewr.core.firewall.conntrack_helper', 'Conntrack helper'), type: 'text', validate: helperName(invert), placeholder: t('sewr.core.common.placeholder_any', 'any'), suggestions: helperChoices,
	help: aside('explain', t('sewr.core.firewall.explain.only_connections_this_helper_looks', '{invert, select, yes {Only connections this helper looks after (e.g. FTP\'s data connections); ! for all but} other {Only connections this helper looks after (e.g. FTP\'s data connections)}}', { invert: invert ? 'yes' : 'no' })),
});
const markMatchField: FwField = perLocale((): FwField => ({
	option: 'mark', label: t('sewr.core.common.firewall_mark', 'Firewall mark'), type: 'text', validate: markMatch, placeholder: t('sewr.core.common.placeholder_any', 'any'),
	help: aside('explain', t('sewr.core.firewall.explain.only_packets_with_this_mark', 'Only packets with this mark (with /mask: these bits of it); ! for all but')),
}));
// a rate in words: "10 a second"
const rateChoice = (count: number, unit: string) => t('sewr.core.firewall.rate_choice', '{unit, select, second {{count} a second} minute {{count} a minute} hour {{count} an hour} other {{count} a day}}', { count, unit });
const limitFields: FwField[] = perLocaleList((): FwField[] => ([
	{
		option: 'limit', label: t('sewr.core.firewall.rate_limit', 'Rate limit'), type: 'text', validate: limit, placeholder: t('sewr.core.common.placeholder_unlimited', 'unlimited'),
		suggestions: [['10/second', rateChoice(10, 'second')], ['60/minute', rateChoice(60, 'minute')], ['3/hour', rateChoice(3, 'hour')], ['500/day', rateChoice(500, 'day')]],
		help: aside('explain', t('sewr.core.firewall.explain.matches_at_most_this_many', 'Matches at most this many packets; the others go on to the next rules')),
	},
	{
		option: 'limit_burst', label: t('sewr.core.firewall.rate_limit_burst', 'Rate limit burst'), type: 'text', validate: count, placeholder: '5', depends: { limit: isSet }, clearWhenHidden: true,
		help: aside('explain', t('sewr.core.firewall.explain.how_many_packets_match_at', 'How many packets match at once before the rate holds')),
	},
]));
const timeFields: FwField[] = perLocaleList((): FwField[] => ([
	{ option: 'weekdays', label: t('sewr.core.firewall.week_days', 'Week days'), type: 'text', validate: weekdays, placeholder: t('sewr.core.firewall.every_day', 'every day'), help: aside('example', t('sewr.core.firewall.example.e_g_mon_tue_wed', 'e.g. Mon Tue Wed Thu Fri; ! for all but')) },
	{
		option: 'monthdays', label: t('sewr.core.firewall.days_of_the_month', 'Days of the month'), type: 'text', validate: monthdays, depends: { monthdays: isSet }, clearWhenHidden: true,
		note: () => t('sewr.core.firewall.no_monthdays', 'fw4 doesn\'t support days of the month: it ignores them. Empty this to remove them.'),
	},
	{ option: 'start_time', label: t('sewr.core.firewall.from_time_of_day', 'From (time of day)'), type: 'text', validate: time, placeholder: '00:00', help: aside('hint', t('sewr.core.firewall.hint.time_help', 'hh:mm or hh:mm:ss')) },
	{ option: 'stop_time', label: t('sewr.core.firewall.until_time_of_day', 'Until (time of day)'), type: 'text', validate: time, placeholder: '23:59:59' },
	{ option: 'start_date', label: t('sewr.core.firewall.from_date', 'From (date)'), type: 'text', validate: date, placeholder: 'yyyy-mm-dd' },
	{ option: 'stop_date', label: t('sewr.core.firewall.until_date', 'Until (date)'), type: 'text', validate: date, placeholder: 'yyyy-mm-dd' },
	{ option: 'utc_time', label: t('sewr.core.firewall.times_in_utc', 'Times in UTC'), type: 'flag', help: aside('explain', t('sewr.core.firewall.explain.off_the_router_s_local', 'Off: the router\'s local time')) },
]));

// an option fw4 reads but doesn't use (fw3's, or one it doesn't support):
// shown only where set, to remove it (as days of the month)
const ignored = (option: string, label: string): FwField => ({
	option, label, type: 'text', depends: { [option]: isSet }, clearWhenHidden: true,
	note: () => t('sewr.core.firewall.ignored_by_fw4', 'fw4 doesn\'t use this: it changes nothing. Empty it to remove it.'),
});
const extraField = () => ignored('extra', t('sewr.core.firewall.extra_arguments_field', 'Extra iptables arguments'));

// source MAC addresses (rules and forwards; fw4 matches them as ether saddr)
const srcMacField = (): FwField => ({
	option: 'src_mac', label: t('sewr.core.firewall.from_mac_addresses', 'From MAC addresses'), type: 'list', validate: macMatch, placeholder: t('sewr.core.common.placeholder_any', 'any'),
	suggestions: ctx => ctx.context?.macs ?? [], help: aside('explain', t('sewr.core.firewall.explain.from_mac_help', 'Only traffic from these devices (on the router\'s own networks); ! for all but')),
});

// logging what matches (log: fw4 logs with the section's name as the
// prefix), at most a rate of log lines (rules and forwards: the zone's
// limit otherwise, if it has one); counting it
const logFields = (withLimit: boolean): FwField[] => [
	{ option: 'log', label: t('sewr.core.firewall.log_matches', 'Log what it matches'), type: 'flag', help: aside('explain', t('sewr.core.firewall.explain.log_matches_help', 'To the system log, the name first')) },
	...(withLimit ? [{
		option: 'log_limit', label: t('sewr.core.firewall.log_limit', 'Log at most'), type: 'text', validate: rate, placeholder: t('sewr.core.firewall.the_zone_s_limit', 'the zone\'s limit, if any'),
		suggestions: [['10/minute', rateChoice(10, 'minute')], ['1/second', rateChoice(1, 'second')]], depends: { log: '1' }, clearWhenHidden: true,
	} as FwField] : []),
	{ option: 'counter', label: t('sewr.core.firewall.count_packets', 'Count packets'), type: 'flag', default: '1', help: aside('explain', t('sewr.core.firewall.explain.count_packets_help', 'nft counts what it matches (nft list ruleset shows it)')) },
];

export const firewallSettings: FormDef<FirewallContext> = perLocale((): FormDef<FirewallContext> => ({
	config: 'firewall',
	context: loadFirewallContext,
	sections: [
		{
			id: 'defaults',
			title: t('sewr.core.firewall.general_settings', 'General settings'),
			help: aside('explain', t('sewr.core.firewall.explain.what_a_zone_does_with', 'What a zone does with traffic its own policies don\'t cover, and protections for the whole router.')),
			section: '@defaults[0]',
			fields: [
				{ option: 'input', label: t('sewr.core.firewall.incoming_to_the_router', 'Incoming (to the router)'), type: 'select', required: true, choices: POLICIES },
				{ option: 'output', label: t('sewr.core.firewall.outgoing_from_the_router', 'Outgoing (from the router)'), type: 'select', required: true, choices: POLICIES },
				{ option: 'forward', label: t('sewr.core.firewall.forwarded_between_networks', 'Forwarded (between networks)'), type: 'select', required: true, choices: POLICIES },
				// fw4 takes synflood_protect, or the older syn_flood the default config has
				{ option: 'syn_flood', label: t('sewr.core.firewall.syn_flood_protection', 'SYN-flood protection'), type: 'flag', depends: { synflood_protect: '' } },
				{ option: 'synflood_protect', label: t('sewr.core.firewall.syn_flood_protection', 'SYN-flood protection'), type: 'flag', default: '', depends: { synflood_protect: ['0', '1'] } },
				{
					option: 'synflood_rate', label: t('sewr.core.firewall.syn_flood_rate', 'SYN-flood rate'), type: 'text', validate: rate, placeholder: '25/second',
					depends: [{ synflood_protect: '1' }, { synflood_protect: '', syn_flood: '1' }], clearWhenHidden: true,
					help: aside('explain', t('sewr.core.firewall.explain.syn_flood_rate_help', 'New TCP connections over this rate are dropped')),
				},
				{
					option: 'synflood_burst', label: t('sewr.core.firewall.syn_flood_burst', 'SYN-flood burst'), type: 'text', validate: count, placeholder: '50',
					depends: [{ synflood_protect: '1' }, { synflood_protect: '', syn_flood: '1' }], clearWhenHidden: true,
				},
				{ option: 'drop_invalid', label: t('sewr.core.firewall.drop_invalid_packets', 'Drop invalid packets'), type: 'flag' },
				{
					option: 'auto_helper', label: t('sewr.core.firewall.conntrack_helpers_by_port', 'Conntrack helpers by port'), type: 'flag', default: '1',
					help: aside('explain', t('sewr.core.firewall.explain.off_no_zone_assigns_helpers', 'Off: no zone assigns helpers (FTP, SIP…) automatically; a zone\'s own list still does')),
				},
				{ option: 'tcp_reject_code', label: t('sewr.core.firewall.reject_tcp_with', 'Reject TCP with'), type: 'select', default: 'tcp-reset', choices: REJECT_CODES },
				{
					option: 'any_reject_code', label: t('sewr.core.firewall.reject_other_with', 'Reject other traffic with'), type: 'select', default: 'port-unreachable',
					choices: () => REJECT_CODES.filter(([c]) => c !== 'tcp-reset'),
				},
				{
					option: 'flow_offloading', label: t('sewr.core.firewall.software_flow_offloading', 'Software flow offloading'), type: 'flag',
					help: sentences(aside('explain', t('sewr.core.firewall.explain.flow_offloading_help', 'Routes established connections past the firewall.')), protect('warning', t('sewr.core.firewall.flow_offloading_needs', 'Needs the kernel\'s flow offload module (kmod-nft-offload), or the firewall won\'t load; doesn\'t work with QoS/SQM.'))),
				},
				{
					option: 'flow_offloading_hw', label: t('sewr.core.firewall.hardware_flow_offloading', 'Hardware flow offloading'), type: 'flag', depends: { flow_offloading: '1' }, clearWhenHidden: true,
					help: aside('explain', t('sewr.core.firewall.explain.hw_offloading_help', 'Where the router\'s hardware can (fw4 falls back to software otherwise)')),
				},
				{
					option: 'auto_includes', label: t('sewr.core.firewall.packages_rules', 'Packages\' nftables rules'), type: 'flag', default: '1',
					help: aside('explain', t('sewr.core.firewall.explain.packages_rules_help', 'Includes the .nft files packages put in /usr/share/nftables.d (those in /etc/nftables.d always are)')),
				},
				// fw3's: fw4 reads them, and changes nothing by them
				...['tcp_syncookies', 'tcp_ecn', 'tcp_window_scaling', 'accept_redirects', 'accept_source_route', 'custom_chains', 'disable_ipv6'].map(o => ignored(o, o)),
			],
		},
		{
			id: 'zones',
			title: t('sewr.core.firewall.zones', 'Zones'),
			help: aside('explain', t('sewr.core.firewall.explain.networks_grouped_by_how_much', 'Networks grouped by how much they\'re trusted. Incoming: connections to the router; within: between the zone\'s own networks; forwards between zones are allowed below each zone.')),
			type: 'zone',
			rowTitle: v => text(v.name) || t('sewr.core.firewall.new_zone', 'New zone'),
			summary: zoneSummary,
			add: { label: t('sewr.core.firewall.add_a_zone', 'Add a zone'), values: { input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' } },
			remove: true,
			// its forwardings go with it, and come back with it
			onRemove: removeZone,
			onRestore: restoreZone,
			checkRemove: checkRemoveZone,
			empty: t('sewr.core.firewall.no_zones_fw4_applies_the', 'No zones: fw4 applies the general settings to everything.'),
			check: checkZone,
			hint: hintZone,
			// a rename takes what names the zone along
			onChange: zoneChanged,
			fields: [
				{
					option: 'name', label: t('sewr.core.common.name', 'Name'), type: 'text', required: true, validate: zoneName, placeholder: aside('example', t('sewr.core.common.example.placeholder_eg_guest', 'e.g. guest')),
					help: aside('explain', t('sewr.core.firewall.explain.rules_forwards_and_forwardings_name', 'Rules, forwards and forwardings name the zone by this: renamed, they follow')),
				},
				{
					option: 'network', label: t('sewr.core.firewall.zone_networks', 'Networks'), type: 'list', choices: ctx => (ctx.context?.networks ?? []).map((n): Choice => [n, n]),
					help: aside('explain', t('sewr.core.firewall.explain.the_interfaces_whose_traffic_is', 'The interfaces whose traffic is this zone\'s')),
				},
				{ option: 'input', label: t('sewr.core.firewall.incoming_to_the_router', 'Incoming (to the router)'), type: 'select', choices: zonePolicyChoices('input') },
				{ option: 'output', label: t('sewr.core.firewall.outgoing_from_the_router', 'Outgoing (from the router)'), type: 'select', choices: zonePolicyChoices('output') },
				{ option: 'forward', label: t('sewr.core.firewall.within_the_zone', 'Within the zone'), type: 'select', choices: zonePolicyChoices('forward'), help: aside('explain', t('sewr.core.firewall.explain.between_the_zone_s_networks', 'Between the zone\'s networks')) },
				...inGroup('devices', {
					option: 'device', label: t('sewr.core.common.devices', 'Devices'), type: 'list', validate: zoneDevice, placeholder: t('sewr.core.common.placeholder_none', 'none'),
					help: aside('explain', t('sewr.core.firewall.explain.zone_devices_help', 'Devices that aren\'t an interface\'s (e.g. a VPN\'s tun0); tun+ for every tun device; ! for all but')),
				},
				{
					option: 'subnet', label: t('sewr.core.firewall.subnets', 'Subnets'), type: 'list', validate: addressMatch, placeholder: t('sewr.core.common.placeholder_none', 'none'),
					help: aside('explain', t('sewr.core.firewall.explain.zone_subnets_help', 'Traffic from or to these addresses is this zone\'s too, whatever its device; ! for all but')),
				},
				{ option: 'family', label: t('sewr.core.firewall.address_family', 'Address family'), type: 'select', choices: FAMILIES }),
				...inGroup('nat', { option: 'masq', label: t('sewr.core.firewall.masquerade_nat_what_leaves_through', 'Masquerade (NAT) what leaves through it'), type: 'flag', help: aside('explain', t('sewr.core.firewall.explain.for_the_wan_zone_its', 'For the WAN zone: its devices share the router\'s address')) },
				{ option: 'masq6', label: t('sewr.core.firewall.masquerade_ipv6', 'Masquerade IPv6 too'), type: 'flag', help: aside('explain', t('sewr.core.firewall.explain.masquerade_ipv6_help', 'NAT66: for an upstream that gives the router one IPv6 address and no prefix')) },
				{
					option: 'masq_src', label: t('sewr.core.firewall.masquerade_from', 'Masquerade only from'), type: 'list', validate: addressMatch, placeholder: t('sewr.core.common.placeholder_any', 'any'),
					depends: [{ masq: '1' }, { masq6: '1' }], clearWhenHidden: true, help: aside('hint', t('sewr.core.firewall.hint.masquerade_from_help', 'Source addresses or subnets; ! for all but')),
				},
				{
					option: 'masq_dest', label: t('sewr.core.firewall.masquerade_to', 'Masquerade only to'), type: 'list', validate: addressMatch, placeholder: t('sewr.core.common.placeholder_any', 'any'),
					depends: [{ masq: '1' }, { masq6: '1' }], clearWhenHidden: true, help: aside('hint', t('sewr.core.firewall.hint.masquerade_to_help', 'Destination addresses or subnets; ! for all but')),
				},
				{
					option: 'masq_allow_invalid', label: t('sewr.core.firewall.allow_invalid', 'Let invalid packets out'), type: 'flag', depends: [{ masq: '1' }, { masq6: '1' }], clearWhenHidden: true,
					help: aside('explain', t('sewr.core.firewall.explain.allow_invalid_help', 'Off: packets conntrack calls invalid are dropped as they leave, so none leaves unmasqueraded (unless the general settings drop them all). On: for asymmetric routing')),
				},
				{ option: 'mtu_fix', label: t('sewr.core.firewall.mss_clamping', 'MSS clamping'), type: 'flag', help: aside('explain', t('sewr.core.firewall.explain.fits_tcp_to_the_link', 'Fits TCP to the link\'s MTU (e.g. PPPoE)')) }),
				...inGroup('helpers', {
					option: 'auto_helper', label: t('sewr.core.firewall.conntrack_helpers_by_port', 'Conntrack helpers by port'), type: 'flag', default: '1',
					help: aside('explain', t('sewr.core.firewall.explain.assigns_helpers_ftp_sip_by', 'Assigns helpers (FTP, SIP…) by their ports to the zone\'s traffic, unless it masquerades or the general settings turn it off')),
				},
				{
					option: 'helper', label: t('sewr.core.firewall.conntrack_helpers', 'Conntrack helpers'), type: 'list', choices: helperChoices, depends: [{ auto_helper: '0' }, { helper: isSet }],
					help: aside('explain', t('sewr.core.firewall.explain.these_helpers_whatever_the_automatic', 'These helpers, whatever the automatic assignment')),
				}),
				...inGroup('log', {
					option: 'log', label: t('sewr.core.firewall.zone_log', 'Log'), type: 'select', choices: ZONE_LOG, aliases: { '0': '' },
					help: aside('explain', t('sewr.core.firewall.explain.zone_log_help', 'To the system log: traffic the zone\'s policies drop or reject, and what MSS clamping changes')),
				},
				{
					option: 'log_limit', label: t('sewr.core.firewall.log_limit', 'Log at most'), type: 'text', validate: rate, placeholder: t('sewr.core.common.placeholder_unlimited', 'unlimited'),
					suggestions: [['10/minute', rateChoice(10, 'minute')], ['1/second', rateChoice(1, 'second')]], depends: { log: v => !['', '0'].includes(text(v)) }, clearWhenHidden: true,
					help: aside('explain', t('sewr.core.firewall.explain.zone_log_limit_help', 'Also for the zone\'s rules that log without a limit of their own')),
				},
				{ option: 'counter', label: t('sewr.core.firewall.count_packets', 'Count packets'), type: 'flag', default: '1', help: aside('explain', t('sewr.core.firewall.explain.count_packets_help', 'nft counts what it matches (nft list ruleset shows it)')) }),
				ignored('custom_chains', 'custom_chains'), ignored('extra_src', t('sewr.core.firewall.extra_source_arguments', 'Extra iptables source arguments')),
				ignored('extra_dest', t('sewr.core.firewall.extra_destination_arguments', 'Extra iptables destination arguments')), extraField(),
			],
		},
		{
			// shown in their zones (see setForwarding)
			id: 'forwardings',
			title: t('sewr.core.firewall.forwardings', 'Forwardings'),
			type: 'forwarding',
			rowTitle: v => `${text(v.src) || '?'} → ${text(v.dest) || '?'}`,
			add: { label: t('sewr.core.firewall.add_a_forwarding', 'Add a forwarding') },
			remove: true,
			check: checkForwarding,
			fields: [
				zoneRefField('src', t('sewr.core.firewall.from_label', 'From'), { required: true, choices: zoneChoices() }),
				zoneRefField('dest', t('sewr.core.firewall.to_label', 'To'), { required: true, choices: zoneChoices() }),
				enabled,
				{ option: 'family', label: t('sewr.core.firewall.address_family', 'Address family'), type: 'text', hidden: true },
			],
		},
		{
			id: 'forwards',
			title: t('sewr.core.firewall.port_forwards', 'Port forwards'),
			help: aside('explain', t('sewr.core.firewall.explain.connections_from_outside_usually_the', 'Connections from outside (usually the internet) to a port of the router, passed on to a device inside.')),
			type: 'redirect',
			// SNAT redirects are fw3's NAT rules (LuCI's migration makes them nat sections)
			filter: s => str(s.target).toUpperCase() !== 'SNAT',
			rowTitle: v => text(v.name) || t('sewr.core.firewall.unnamed_forward', 'Unnamed forward'),
			summary: redirectSummary,
			columns: redirectColumns,
			add: { label: t('sewr.core.firewall.add_a_port_forward', 'Add a port forward'), values: { target: 'DNAT', src: 'wan', dest: 'lan' } },
			remove: true,
			sortable: true,
			locked: redirectLock,
			empty: t('sewr.core.firewall.no_port_forwards', 'No port forwards.'),
			check: checkRedirect,
			hint: hintRedirect,
			fields: [
				name(aside('example', t('sewr.core.firewall.example.e_g_game_server', 'e.g. Game server'))),
				{ option: 'proto', label: t('sewr.core.common.protocol', 'Protocol'), type: 'select', default: 'tcp udp', choices: PROTOS, aliases: PROTO_ALIASES },
				zoneRefField('src', t('sewr.core.firewall.from_zone', 'From zone'), { required: true, choices: zoneChoices() }),
				{
					option: 'src_dport', label: t('sewr.core.firewall.external_port', 'External port'), type: 'text', required: true, validate: onePortMatch, placeholder: aside('example', t('sewr.core.common.example.placeholder_eg_ports', 'e.g. {port} or {range}', { port: 8080, range: '8000-8010' })),
					depends: ports, clearWhenHidden: true,
				},
				zoneRefField('dest', t('sewr.core.firewall.to_zone', 'To zone'), { choices: zoneChoices({ device: t('sewr.core.firewall.where_the_address_is', 'Where the address is') }) }),
				{
					option: 'dest_ip', label: t('sewr.core.firewall.internal_address', 'Internal address'), type: 'text', validate: 'ipaddr', placeholder: aside('example', t('sewr.core.common.example.placeholder_eg_address', 'e.g. {address}', { address: '192.168.1.20' })),
					suggestions: ctx => ctx.context?.hosts ?? [], help: aside('explain', t('sewr.core.firewall.explain.the_device_to_pass_connections', 'The device to pass connections on to; a static lease keeps its address')),
				},
				{
					option: 'dest_port', label: t('sewr.core.firewall.internal_port', 'Internal port'), type: 'text', validate: 'portrange', placeholder: t('sewr.core.firewall.the_external_one', 'the external one'),
					depends: ports, clearWhenHidden: true,
				},
				...inGroup('loopback', {
					option: 'reflection', label: t('sewr.core.firewall.also_from_inside_nat_loopback', 'Also from inside (NAT loopback)'), type: 'flag', default: '1',
					help: aside('explain', t('sewr.core.firewall.explain.devices_inside_reach_the_device', 'Devices inside reach the device at the router\'s external address too')),
				},
				{
					option: 'reflection_src', label: t('sewr.core.firewall.reflection_source', 'Loopback source address'), type: 'select', default: 'internal', depends: { reflection: '1' }, clearWhenHidden: true,
					choices: [['internal', t('sewr.core.firewall.reflection_internal', 'The router\'s internal address')], ['external', t('sewr.core.firewall.reflection_external', 'The router\'s external address')]],
					help: aside('explain', t('sewr.core.firewall.explain.reflection_source_help', 'What the device inside sees looped-back connections come from')),
				},
				{
					option: 'reflection_zone', label: t('sewr.core.firewall.reflection_zones_field', 'Reflection zones'), type: 'list', tracked: true, choices: zoneChoices(), depends: { reflection: '1' },
					help: aside('explain', t('sewr.core.firewall.explain.reflection_zones_help', 'The zones whose devices reach it so; none: the internal zone\'s')),
				}),
				...inGroup('matches', { option: 'src_ip', label: t('sewr.core.firewall.from_address', 'From address'), type: 'text', validate: addressMatch, placeholder: t('sewr.core.common.placeholder_any', 'any') },
				srcMacField(),
				{ option: 'src_port', label: t('sewr.core.firewall.from_port', 'From port'), type: 'text', validate: onePortMatch, placeholder: t('sewr.core.common.placeholder_any', 'any'), depends: ports, clearWhenHidden: true },
				{
					option: 'src_dip', label: t('sewr.core.firewall.external_address', 'External address'), type: 'text', validate: addressMatch, placeholder: t('sewr.core.common.placeholder_any', 'any'),
					help: aside('explain', t('sewr.core.firewall.explain.external_address_help', 'Only connections to this address of the router (where it has several)')),
				},
				{ option: 'family', label: t('sewr.core.firewall.address_family', 'Address family'), type: 'select', choices: FAMILIES },
				setMatchField,
				helperMatch(false),
				markMatchField),
				...inGroup('limit', ...limitFields),
				...inGroup('time', ...timeFields),
				...inGroup('log', ...logFields(true)),
				extraField(),
				enabled,
				{ option: 'target', label: t('sewr.core.firewall.rule_target', 'Target'), type: 'text', hidden: true },
			],
		},
		{
			id: 'rules',
			title: t('sewr.core.firewall.traffic_rules', 'Traffic rules'),
			help: aside('explain', t('sewr.core.firewall.explain.exceptions_to_the_zones_policies', 'Exceptions to the zones\' policies, in order: the first rule that matches decides. To the router: e.g. a VPN port open from the internet.')),
			type: 'rule',
			rowTitle: v => text(v.name) || t('sewr.core.firewall.unnamed_rule', 'Unnamed rule'),
			summary: ruleSummary,
			columns: ruleColumns,
			add: { label: t('sewr.core.firewall.add_a_rule', 'Add a rule'), values: { src: 'wan', target: 'ACCEPT' } },
			remove: true,
			sortable: true,
			locked: ruleLock,
			empty: t('sewr.core.firewall.no_traffic_rules', 'No traffic rules.'),
			check: checkRule,
			hint: hintRule,
			fields: [
				name(aside('example', t('sewr.core.firewall.example.e_g_allow_wireguard', 'e.g. Allow WireGuard'))),
				{ option: 'proto', label: t('sewr.core.common.protocol', 'Protocol'), type: 'select', default: 'tcp udp', choices: RULE_PROTOS, aliases: PROTO_ALIASES },
				zoneRefField('src', t('sewr.core.firewall.from_label', 'From'), { choices: zoneChoices({ any: t('sewr.core.firewall.any_zone_choice', 'Any zone'), device: t('sewr.core.firewall.the_router_itself', 'The router itself') }) }),
				{ option: 'src_ip', label: t('sewr.core.firewall.from_addresses', 'From addresses'), type: 'list', validate: addressMatch, placeholder: t('sewr.core.common.placeholder_any', 'any') },
				{ option: 'src_port', label: t('sewr.core.firewall.from_ports', 'From ports'), type: 'text', validate: portMatch, placeholder: t('sewr.core.common.placeholder_any', 'any'), depends: ports, clearWhenHidden: true },
				zoneRefField('dest', t('sewr.core.firewall.to_label', 'To'), { choices: zoneChoices({ any: t('sewr.core.firewall.any_zone_choice', 'Any zone'), device: t('sewr.core.firewall.the_router_itself', 'The router itself') }) }),
				{ option: 'dest_ip', label: t('sewr.core.firewall.to_addresses', 'To addresses'), type: 'list', validate: addressMatch, placeholder: t('sewr.core.common.placeholder_any', 'any') },
				{
					option: 'dest_port', label: t('sewr.core.firewall.to_ports', 'To ports'), type: 'text', validate: portMatch, placeholder: t('sewr.core.common.placeholder_any', 'any'), depends: ports, clearWhenHidden: true,
					help: aside('example', t('sewr.core.firewall.example.dest_ports_help', 'e.g. {port}, or {ports}', { port: 51820, ports: '80 443' })),
				},
				icmpField,
				...inGroup('matches', { option: 'family', label: t('sewr.core.firewall.address_family', 'Address family'), type: 'select', choices: FAMILIES },
				srcMacField(),
				{
					option: 'device', label: t('sewr.core.firewall.device_field', 'Device'), type: 'text', validate: ruleDevice, placeholder: t('sewr.core.common.placeholder_any', 'any'),
					help: aside('explain', t('sewr.core.firewall.explain.rule_device_help', 'Only traffic through this network device (e.g. eth1, wg0; tun* for every tun device)')),
				},
				{
					option: 'direction', label: t('sewr.core.firewall.device_direction', 'Through the device'), type: 'select', depends: { device: isSet }, clearWhenHidden: true,
					choices: [['', t('sewr.core.firewall.device_in', 'Coming in')], ['out', t('sewr.core.firewall.device_out', 'Going out')]], aliases: { in: '', ingress: '', egress: 'out' },
				},
				{ option: 'dscp', label: t('sewr.core.firewall.dscp_match', 'DSCP class'), type: 'text', validate: dscpMatch, placeholder: t('sewr.core.common.placeholder_any', 'any'), suggestions: DSCP_CHOICES,
					help: aside('explain', t('sewr.core.firewall.explain.dscp_match_help', 'Only packets marked with this class (or value 0 to 63); ! for all but')) },
				setMatchField,
				helperMatch(true),
				markMatchField),
				{ option: 'target', label: t('sewr.core.firewall.action', 'Action'), type: 'select', required: true, choices: RULE_TARGETS },
				{
					option: 'set_dscp', label: t('sewr.core.firewall.dscp_to_set', 'DSCP class to set'), type: 'text', validate: dscpSet, suggestions: DSCP_CHOICES, depends: { target: 'DSCP' }, clearWhenHidden: true,
					help: aside('explain', t('sewr.core.firewall.explain.dscp_to_set_help', 'A class (e.g. CS1 for background, EF for voice) or a value 0 to 63')),
				},
				{ option: 'set_helper', label: t('sewr.core.firewall.helper_to_assign', 'Helper to assign'), type: 'select', choices: helperChoices, depends: { target: 'HELPER' }, clearWhenHidden: true },
				{
					option: 'set_mark', label: t('sewr.core.firewall.mark_to_set', 'Mark to set'), type: 'text', validate: markSet, depends: { target: 'MARK' }, clearWhenHidden: true,
					help: aside('explain', t('sewr.core.firewall.explain.with_mask_only_these_bits', 'With /mask: only these bits of it change (e.g. 0x1/0xff)')),
				},
				{
					option: 'set_xmark', label: t('sewr.core.firewall.mark_to_xor', 'Mark to XOR'), type: 'text', validate: markSet, depends: { target: 'MARK' }, clearWhenHidden: true,
					help: aside('explain', t('sewr.core.firewall.explain.instead_of_setting_one_xors', 'Instead of setting one: XORs the mark with this (with /mask: these bits cleared first)')),
				},
				...inGroup('limit', ...limitFields),
				...inGroup('time', ...timeFields),
				...inGroup('log', ...logFields(true)),
				extraField(),
				enabled,
			],
		},
		{
			id: 'nats',
			title: t('sewr.core.firewall.nat_rules', 'NAT rules'),
			help: aside('explain', t('sewr.core.firewall.explain.which_source_address_traffic_leaving', 'Which source address traffic leaving through a zone gets. A zone\'s masquerading covers the usual case.')),
			type: 'nat',
			rowTitle: v => text(v.name) || t('sewr.core.firewall.unnamed_nat_rule', 'Unnamed NAT rule'),
			summary: natSummary,
			columns: natColumns,
			add: { label: t('sewr.core.firewall.add_a_nat_rule', 'Add a NAT rule'), values: { src: 'wan', target: 'MASQUERADE' } },
			remove: true,
			sortable: true,
			locked: natLock,
			empty: t('sewr.core.firewall.no_nat_rules', 'No NAT rules.'),
			check: checkNat,
			fields: [
				name(aside('example', t('sewr.core.firewall.example.e_g_vpn_source_address', 'e.g. VPN source address'))),
				{ option: 'proto', label: t('sewr.core.common.protocol', 'Protocol'), type: 'select', default: 'all', choices: NAT_PROTOS, aliases: PROTO_ALIASES },
				zoneRefField('src', t('sewr.core.firewall.leaving_through_zone', 'Leaving through zone'), { required: true, choices: zoneChoices({ any: t('sewr.core.firewall.any_zone_choice', 'Any zone') }) }),
				{ option: 'src_ip', label: t('sewr.core.firewall.from_address', 'From address'), type: 'text', validate: addressMatch, placeholder: t('sewr.core.common.placeholder_any', 'any') },
				{ option: 'dest_ip', label: t('sewr.core.firewall.to_address', 'To address'), type: 'text', validate: addressMatch, placeholder: t('sewr.core.common.placeholder_any', 'any') },
				{ option: 'src_port', label: t('sewr.core.firewall.from_port', 'From port'), type: 'text', validate: onePortMatch, placeholder: t('sewr.core.common.placeholder_any', 'any'), depends: ports, clearWhenHidden: true },
				{ option: 'dest_port', label: t('sewr.core.firewall.to_port', 'To port'), type: 'text', validate: onePortMatch, placeholder: t('sewr.core.common.placeholder_any', 'any'), depends: ports, clearWhenHidden: true },
				...inGroup('matches', {
					option: 'device', label: t('sewr.core.firewall.out_through_device', 'Leaving through device'), type: 'text', validate: ruleDevice, placeholder: t('sewr.core.common.placeholder_any', 'any'),
					help: aside('explain', t('sewr.core.firewall.explain.nat_device_help', 'Only traffic leaving through this network device (e.g. wg0)')),
				},
				{ option: 'family', label: t('sewr.core.firewall.address_family', 'Address family'), type: 'select', choices: FAMILIES },
				markMatchField),
				{ option: 'target', label: t('sewr.core.firewall.action', 'Action'), type: 'select', default: 'MASQUERADE', choices: NAT_TARGETS },
				{
					option: 'snat_ip', label: t('sewr.core.firewall.rewrite_to_address', 'Rewrite to address'), type: 'text', validate: 'ipaddr', depends: { target: 'SNAT' }, clearWhenHidden: true,
				},
				{
					option: 'snat_port', label: t('sewr.core.firewall.rewrite_to_port', 'Rewrite to port'), type: 'text', validate: 'portrange', placeholder: t('sewr.core.common.placeholder_unchanged', 'unchanged'),
					depends: { target: 'SNAT', proto: withPorts }, clearWhenHidden: true,
				},
				...inGroup('limit', ...limitFields),
				...inGroup('time', ...timeFields),
				...inGroup('log', ...logFields(false)),
				ignored('ipset', t('sewr.core.firewall.ip_set', 'IP set')), ignored('connlimit_ports', 'connlimit_ports'), extraField(),
				enabled,
			],
		},
		{
			id: 'ipsets',
			title: t('sewr.core.firewall.ip_sets', 'IP sets'),
			help: aside('explain', t('sewr.core.firewall.explain.lists_of_addresses_networks_mac', 'Lists of addresses, networks, MAC addresses or ports that rules and port forwards match in one go (their IP set option).')),
			type: 'ipset',
			rowTitle: v => text(v.name) || t('sewr.core.firewall.new_ip_set', 'New IP set'),
			summary: ipsetSummary,
			add: { label: t('sewr.core.firewall.add_an_ip_set', 'Add an IP set'), values: { family: 'ipv4' } },
			remove: true,
			checkRemove: checkRemoveIpset,
			empty: t('sewr.core.firewall.no_ip_sets', 'No IP sets.'),
			check: checkIpset,
			hint: hintIpset,
			fields: [
				{
					option: 'name', label: t('sewr.core.common.name', 'Name'), type: 'text', required: true, fixed: true, validate: ipsetName, placeholder: aside('example', t('sewr.core.common.example.placeholder_eg_blocklist', 'e.g. blocklist')),
					help: sentences(aside('explain', t('sewr.core.firewall.explain.rules_match_the_set_by', 'Rules match the set by this.')), protect('warning', t('sewr.core.common.cant_change_later', 'It can\'t change later.'))),
				},
				{ option: 'comment', label: t('sewr.core.firewall.comment', 'Comment'), type: 'text' },
				{ option: 'family', label: t('sewr.core.firewall.family', 'Family'), type: 'select', default: 'ipv4', choices: SET_FAMILIES, aliases: { '4': 'ipv4', '6': 'ipv6', inet: 'ipv4', all: 'any', '*': 'any' } },
				{
					option: 'match', label: t('sewr.core.firewall.fields', 'Fields'), type: 'list', validate: setType, placeholder: aside('example', t('sewr.core.common.example.placeholder_eg_src_ip', 'e.g. {option}', { option: 'src_ip' })),
					help: aside('explain', t('sewr.core.firewall.explain.what_each_entry_is_in', 'What each entry is, in order: ip, net (a network), mac or port, with src_ or dest_ for which of the packet\'s (src_ip, dest_net, src_mac, dest_port)')),
				},
				{
					option: 'entry', label: t('sewr.core.firewall.entries', 'Entries'), type: 'list', placeholder: aside('example', t('sewr.core.common.example.placeholder_eg_address', 'e.g. {address}', { address: '192.0.2.10' })),
					help: aside('hint', t('sewr.core.firewall.hint.a_value_per_field_between', 'A value per field, between spaces (for src_ip dest_port: 192.0.2.10 443)')),
				},
				{
					option: 'loadfile', label: t('sewr.core.firewall.entries_from_a_file', 'Entries from a file'), type: 'text', validate: 'abspath', placeholder: t('sewr.core.common.placeholder_none', 'none'),
					help: aside('explain', t('sewr.core.firewall.explain.a_file_on_the_router', 'A file on the router with an entry a line, read when the firewall starts')),
				},
				{
					option: 'maxelem', label: t('sewr.core.firewall.set_size', 'Size'), type: 'text', validate: count, placeholder: t('sewr.core.common.placeholder_unlimited', 'unlimited'),
					help: aside('explain', t('sewr.core.firewall.explain.set_size_help', 'At most this many entries, its own and those rules or other programs add')),
				},
				{
					option: 'timeout', label: t('sewr.core.firewall.set_timeout', 'Entries\' timeout'), type: 'text', validate: seconds, placeholder: t('sewr.core.firewall.no_timeout', 'none'),
					help: aside('explain', t('sewr.core.firewall.explain.set_timeout_help', 'Seconds each entry stays, the set\'s own too (until the firewall reloads them); 0: entries stay unless added with a timeout of their own')),
				},
				ignored('counters', t('sewr.core.firewall.counters_field', 'Counters')), ignored('reload_set', 'reload_set'),
				enabled,
			],
		},
		{
			id: 'includes',
			title: t('sewr.core.firewall.custom_rules', 'Custom rules'),
			help: sentences(
				aside('explain', t('sewr.core.firewall.explain.custom_rules_files', 'Files of nftables rules fw4 puts into its ruleset where each says, in order. Files in /etc/nftables.d are included anyway, in fw4\'s table.')),
				protect('warning', t('sewr.core.firewall.custom_rules_one_bad_rule', 'A rule that doesn\'t load keeps the whole ruleset from loading: the check before applying says so.'))),
			type: 'include',
			rowTitle: v => text(v.path) || t('sewr.core.firewall.new_include', 'New include'),
			summary: includeSummary,
			add: { label: t('sewr.core.firewall.add_an_include', 'Add an include'), values: { type: 'nftables', position: 'chain-append', chain: 'input' } },
			remove: true,
			sortable: true,
			empty: t('sewr.core.firewall.no_includes', 'No custom rules.'),
			check: checkInclude,
			hint: hintInclude,
			fields: [
				{ option: 'type', label: t('sewr.core.firewall.include_type', 'Type'), type: 'select', default: 'script', choices: INCLUDE_TYPES },
				{
					option: 'path', label: t('sewr.core.firewall.include_path', 'File'), type: 'text', required: true, validate: 'abspath', placeholder: aside('example', t('sewr.core.common.example.placeholder_eg_path', 'e.g. {path}', { path: '/etc/sewr/nftables/rules.nft' })),
					help: aside('explain', t('sewr.core.firewall.explain.include_path_help', 'A file on the router; fw4 skips the include while it isn\'t there')),
				},
				{
					option: 'position', label: t('sewr.core.firewall.include_position', 'Where'), type: 'select', default: 'table-append', choices: POSITIONS, aliases: POSITION_ALIASES,
					depends: { type: 'nftables' }, clearWhenHidden: true,
				},
				{
					option: 'chain', label: t('sewr.core.firewall.include_chain', 'Chain'), type: 'text', validate: chainName, depends: { type: 'nftables', position: ['chain-prepend', 'chain-append', ...Object.keys(POSITION_ALIASES).filter(a => a.startsWith('chain-'))] },
					clearWhenHidden: true,
					suggestions: ctx => includeChains(zoneNames(ctx), POSITION_ALIASES[text(ctx.values.position)] ?? text(ctx.values.position)).map((c): Choice => [c, c]),
					help: aside('explain', t('sewr.core.firewall.explain.include_chain_help', 'One of fw4\'s: input, forward, output, dstnat, srcnat, mangle_…, raw_…, or a zone\'s (input_lan, forward_wan…)')),
				},
				{
					option: 'fw4_compatible', label: t('sewr.core.firewall.fw4_compatible', 'Written for fw4'), type: 'flag', default: '1', depends: { type: v => text(v) !== 'nftables' }, clearWhenHidden: true,
					help: aside('explain', t('sewr.core.firewall.explain.fw4_compatible_help', 'fw4 runs the script only if so (iptables commands of fw3 don\'t work with it)')),
				},
				ignored('family', t('sewr.core.firewall.address_family', 'Address family')), ignored('reload', 'reload'),
				enabled,
			],
		},
		{
			// fw3's NAT rules (redirects with an SNAT target): never shown,
			// loaded for the zones they name
			id: 'snats',
			title: t('sewr.core.firewall.snat_redirects', 'SNAT redirects'),
			type: 'redirect',
			filter: s => str(s.target).toUpperCase() === 'SNAT',
			rowTitle: v => text(v.name) || t('sewr.core.firewall.unnamed_snat_redirect', 'Unnamed SNAT redirect'),
			fields: [
				{ option: 'name', label: t('sewr.core.common.name', 'Name'), type: 'text', hidden: true },
				{ option: 'src', label: t('sewr.core.firewall.from_label', 'From'), type: 'text', hidden: true, tracked: true },
				{ option: 'dest', label: t('sewr.core.firewall.to_label', 'To'), type: 'text', hidden: true, tracked: true },
			],
		},
	],
}));

export const FIREWALL = Object.fromEntries(firewallSettings.sections.map((s, i) => [s.id!, i])) as
	Record<'defaults' | 'zones' | 'forwardings' | 'forwards' | 'rules' | 'nats' | 'ipsets' | 'includes' | 'snats', number>;

// --- forwardings, per zone

// a forwarding as the form edits it
const isOn = (v: FormValues) => v.enabled !== '0';

// The zones a zone forwards to (dir 'dest': forwardings from it) or from
// (dir 'src'), as edited
export function forwardsOf(form: FormState<FirewallContext>, zone: string, dir: 'src' | 'dest'): string[] {
	const other = dir === 'dest' ? 'src' : 'dest';
	return form.state.sections[FIREWALL.forwardings].rows
		.filter(r => !r.removed && isOn(r.values) && text(r.values[other]) === zone)
		.map(r => text(r.values[dir]));
}

// Allows forwarding from one zone to another, or stops it: an existing
// forwarding is taken back (an off one switched on), a new one added; to
// stop, every forwarding between them goes
export function setForwarding(form: FormState<FirewallContext>, src: string, dest: string, on: boolean): void {
	const i = FIREWALL.forwardings;
	const rows = () => form.state.sections[i].rows;
	const between = (r: { values: FormValues }) => text(r.values.src) === src && text(r.values.dest) === dest;
	if (!on) {
		// from the end: a new row goes at once, moving those after it
		for (let j = rows().length - 1; j >= 0; j--) if (!rows()[j].removed && between(rows()[j])) form.remove(i, j);
		return;
	}
	if (rows().some(r => !r.removed && between(r) && isOn(r.values))) return;
	const off = rows().findIndex(r => !r.removed && between(r));
	if (off >= 0) return form.change(i, 'enabled', '1', off);
	const removed = rows().findIndex(r => r.removed && between(r));
	if (removed >= 0) {
		form.restore(i, removed);
		if (!isOn(rows()[removed].values)) form.change(i, 'enabled', '1', removed);
		return;
	}
	form.add(i, { src, dest });
}

// the forwardings each removed zone took with it (by the zone's row key),
// so undoing the removal brings back only those
const tookAlong = new WeakMap<FormState<FirewallContext>, Map<string, string[]>>();

// Removes a zone with its forwardings, as LuCI does (they mean nothing
// without it); the forwards, rules and NAT rules naming it keep it (see
// checkRemoveZone)
function removeZone(form: FormState<FirewallContext>, row: number): void {
	const z = form.state.sections[FIREWALL.zones].rows[row];
	const zone = text(z?.values.name);
	form.remove(FIREWALL.zones, row);
	if (!z || !zone) return;
	const i = FIREWALL.forwardings;
	const rows = () => form.state.sections[i].rows;
	const took: string[] = [];
	for (let j = rows().length - 1; j >= 0; j--) {
		const r = rows()[j];
		if (r.removed || (text(r.values.src) !== zone && text(r.values.dest) !== zone)) continue;
		// a new one goes for good
		if (r.name !== undefined) took.push(r.key);
		form.remove(i, j);
	}
	if (!tookAlong.has(form)) tookAlong.set(form, new Map());
	tookAlong.get(form)!.set(z.key, took);
}

// Takes a removed zone back, with the forwardings its removal took (to and
// from zones that aren't removed); not ones removed before
function restoreZone(form: FormState<FirewallContext>, row: number): void {
	const z = form.state.sections[FIREWALL.zones].rows[row];
	form.restore(FIREWALL.zones, row);
	if (!z) return;
	const took = tookAlong.get(form)?.get(z.key) ?? [];
	tookAlong.get(form)?.delete(z.key);
	const live = new Set(form.state.sections[FIREWALL.zones].rows.filter(x => !x.removed).map(x => text(x.values.name)));
	form.state.sections[FIREWALL.forwardings].rows.forEach((r, j) => {
		if (r.removed && took.includes(r.key) && live.has(text(r.values.src)) && live.has(text(r.values.dest))) form.restore(FIREWALL.forwardings, j);
	});
}

// --- renaming a zone

// what names a zone, by section: the options that follow it
const ZONE_REFS: [section: keyof typeof FIREWALL, options: string[]][] = [
	['forwardings', ['src', 'dest']], ['forwards', ['src', 'dest', 'reflection_zone']], ['rules', ['src', 'dest']], ['nats', ['src']], ['snats', ['src', 'dest']],
];

// the references that followed a zone's rename so far (section.row
// key.option), by the zone's row key: they go on following it while they
// name it, whatever other zone has the name it had meanwhile
const following = new WeakMap<FormState<FirewallContext>, Map<string, string>>();

// A saved zone's new name, as LuCI's renameZone does it: the forwardings,
// forwards, rules (and NAT rules, SNAT redirects, reflection zones) that
// name it name the new one. While typing, a name another zone has too
// takes only those that followed this one.
function zoneChanged(form: FormState<FirewallContext>, row: number, option: string, was: UciValue | undefined): void {
	if (option !== 'name') return;
	const z = form.state.sections[FIREWALL.zones].rows[row];
	const from = text(was), to = text(z?.values.name);
	if (!z || z.name === undefined || from === to) return;
	if (!following.has(form)) following.set(form, new Map());
	const follows = following.get(form)!;
	const shared = !from || form.state.sections[FIREWALL.zones].rows.some(x => x.key !== z.key && !x.removed && text(x.values.name) === from);
	for (const [id, options] of ZONE_REFS) {
		const i = FIREWALL[id];
		form.state.sections[i].rows.forEach((r, j) => {
			for (const o of options) {
				const at = `${i}.${r.key}.${o}`;
				const mine = follows.get(at) === z.key || !shared;
				const v = r.values[o];
				if (Array.isArray(v)) {
					if (!v.includes(from) || !mine) continue;
					form.change(i, o, v.map(x => (x === from ? to : x)), j);
				} else if (text(v) === from && mine) form.change(i, o, to, j);
				else continue;
				follows.set(at, z.key);
			}
		});
	}
	// an include in one of the zone's chains (input_lan: input_guest)
	const inc = FIREWALL.includes;
	form.state.sections[inc].rows.forEach((r, j) => {
		const at = `${inc}.${r.key}.chain`;
		const zc = chainZone(text(r.values.chain));
		if (!zc || zc[1] !== from || !(follows.get(at) === z.key || !shared)) return;
		form.change(inc, 'chain', `${zc[0]}_${to}`, j);
		follows.set(at, z.key);
	});
}
