// Checks before applying: what the staged network, DHCP, firewall and
// Wi-Fi settings get wrong as a whole (subnets that overlap, a DHCP range
// outside its subnet, a zone that isn't there...), said with apply-notes in
// the pending-changes bar. Only what the staged changes bring: the checks
// run on the configs as committed too (the sewr plugin's `committed`: rpcd
// shows a session its own staged changes in uci get), and what they find
// there isn't said. Without the committed configs (an older sewr, a login
// not granted them) nothing is said. They cover settings in the forms
// sewr's own pages write: a section edited elsewhere in other forms isn't
// checked (see ALLOWED). They never hold an apply. Loaded as
// apply-notes is (the web: once something is staged), read with the site
// (apply-notes.ts, loadNetworkSite).

import { comesUp, dhcpRange, macs, overlaps, staticSubnets } from './static-subnets.ts';
import { clash, instanceOf, leasesShare, servedTwiceOrNot, wildcardBlocked } from './dhcp-instances.ts';
import { inSubnet, ipStr, isIPv4, isIPv6, subnetSize, subnetText } from './ip.ts';
import { NOT_PLAIN, SectionTitle, sectionTitle, shownLine } from './format-value.ts';
import { uciList, uciText as text, type UciChanges, type UciSection, type UciValue } from './client.ts';
import type { FormValues } from './form.ts';
import type { ApplyNote } from './apply-notes.ts';
import { PREFLIGHT_CONFIGS, preflightKey } from './changes.ts';
import { allowed, allowedIn, byIndex, ofType, okOf, on, raw, ROUTING_ALLOWED, zoneRef, zoneTitle, ZoneTitle } from './uci-forms.ts';
import { INCLUDE_POSITIONS, includeChains, includePosition, inNftablesD } from './fw4-chains.ts';
import { type Client } from './views/common.ts';
import { formatList } from './intl.ts';
import { RESERVED_TABLES, tableId } from './route-table.ts';

export interface Finding {
	id: string;                      // the same finding in the committed and staged configs has the same
	severity: 'warning' | 'problem'; // problem: it won't work as set; warning: it may be meant so
	configs: string[];               // the configs it's about
	text: string;
}

// configs as `uci get` gives them: sections by name; a config that couldn't
// be read is missing, and the checks that need it are left out
export type { PreflightConfigs } from './uci-forms.ts';
import type { PreflightConfigs } from './uci-forms.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

// what the checks look at, read together: the configs as staged and as
// committed, and the staged changes; with firewall changes, fw4's own
// check of the staged firewall config (sewr-firewall check), if it could
// run
export interface Preflight {
	staged: PreflightConfigs;
	committed: PreflightConfigs;
	changes: UciChanges;
	fw4?: Fw4Check;
}

// fw4's ruleset from the staged firewall config, checked by nft: whether
// it passes (undefined: nft couldn't check, as in a container), nft's (or
// fw4's) errors and fw4's warnings, as lines; busy: another check was
// running, so nothing was checked
export interface Fw4Check {
	ok?: boolean;
	errors: string[];
	warnings: string[];
	busy?: true;
}

// sewr-firewall check's answer; undefined where it couldn't check (an
// error, an older sewr)
export function parseFw4Check(r: unknown): Fw4Check | undefined {
	const x = r as { ok?: unknown; errors?: unknown; warnings?: unknown; refused?: unknown } | undefined;
	const lines = (v: unknown) => (Array.isArray(v) ? v.filter((l): l is string => typeof l === 'string') : []);
	if (x?.refused === 'busy') return { errors: [], warnings: [], busy: true };
	if (x?.refused === 'unavailable') return { errors: [], warnings: lines(x.warnings) };
	return typeof x?.ok === 'boolean' ? { ok: x.ok, errors: lines(x.errors), warnings: lines(x.warnings) } : undefined;
}

// fw4's warnings that say a section is left out or read otherwise than
// set ("Section @rule[3] (x) skipped due to invalid options", "specifies
// unreachable path '…', ignoring section", "must specify a source zone…",
// "references unknown set…"); not one off on purpose ("is disabled,
// ignoring section"), nor fw4's notes ("Automatically including…",
// options it doesn't know or calls deprecated)
// (anchored on fw4's fixed endings: a section's name and comment are the user's)
const FW4_MEANT = /^Automatically including|^Section \S+ .*(?:\bis disabled, ignoring section|\bspecifies unknown option '[^']*'|\boption '[^']*' is deprecated by fw4)$/;
const FW4_LEFT_OUT = /ignoring section|skipped due to invalid options|, skipping$|[Ss]kipping invalid|ignoring invalid|must (not )?specify|must not (use|have)|is mandatory but not set|specifies invalid value|references unknown set|has no (source|destination|'src_dip'|datatypes)|defaulting to|disabling reflection|is not supported|not supported by fw4|requires kernel|resolves to multiple addresses|unavailable ct helper|Unable to load file/;
// at most this many said (the bar lists them with the rest)
const FW4_WARNINGS_MAX = 5;

// The staged firewall config that nft refuses as fw4 makes it: applied,
// the firewall's reload fails (the running rules stay), and at the next
// boot the router starts without one. nft's first error said (an include's
// file's when it's in one), as nft gives it. With it, fw4's warnings of
// what it leaves out (warnings: it may be meant), and a check that didn't
// run because another was running.
function fw4Refused(c: Fw4Check | undefined): Finding[] {
	if (!c) return [];
	if (c.busy) return [{
		id: 'fw4-busy', severity: 'warning', configs: ['firewall'],
		text: t('sewr.core.preflight.fw4_busy', 'fw4\'s check of these firewall changes didn\'t run: another check was running at the time.'),
	}];
	const warned = [...new Set(c.warnings.filter(w => FW4_LEFT_OUT.test(w) && !FW4_MEANT.test(w)))].slice(0, FW4_WARNINGS_MAX).map((w): Finding => ({
		id: `fw4-warning:${w}`, severity: 'warning', configs: ['firewall'],
		text: t('sewr.core.preflight.fw4_warning', 'fw4 warns about the firewall config as staged: {warning}.', { warning: shown(w) }),
	}));
	if (c.ok !== false) return warned;
	const error = c.errors.find(l => /\bError:/.test(l)) ?? c.errors[0];
	return [{
		id: 'fw4-check', severity: 'problem', configs: ['firewall'],
		text: t('sewr.core.preflight.fw4_refused', '{said, select, yes {nft refuses the firewall\'s ruleset with these changes: {error}. Applied, the running rules stay; at the next boot the router starts without a firewall.} other {fw4 can\'t make the firewall\'s ruleset with these changes. Applied, the running rules stay; at the next boot the router starts without a firewall.}}', { said: error ? 'yes' : 'no', error: shown(error ?? '') }),
	}, ...warned];
}

// --- the checks

const opt = (s: UciSection | undefined, o: string) => s?.[o] as UciValue | undefined;
const val = (s: UciSection | undefined, o: string) => text(opt(s, o));
const options = (s: UciSection) => s as unknown as FormValues;
// a value from the configs in a sentence: one that isn't plain text as
// NOT_PLAIN, so the rest of the sentence still shows
const shown = (s: string) => (shownLine(s) ? s : NOT_PLAIN());
// a text's first letter as a sentence starts it, in the UI's language
const pairs = <T>(list: T[]) => list.flatMap((a, i) => list.slice(i + 1).map((b): [T, T] => [a, b]));

// an interface's static subnets, if netifd brings it up (allowed only)
const upSubnets = (s: UciSection | undefined) => (s?.['.type'] === 'interface' && allowed(s) && comesUp(options(s)) ? staticSubnets(options(s)) : []);

// Two interfaces with overlapping subnets, on different devices (more
// addresses on one device aren't a split; one without a device may be on
// any, Wi-Fi's: two on one wifi-iface share it).
function overlapping(c: PreflightConfigs): Finding[] {
	const up = okOf(c.network, 'interface').map(s => ({ name: s['.name'], device: val(s, 'device'), nets: upSubnets(s) })).filter(i => i.nets.length);
	return pairs(up).flatMap(([a, b]) => {
		const hit = a.nets.flatMap(x => b.nets.filter(y => overlaps(x, y)).map(y => [x, y]))[0];
		if (!hit || !a.device || !b.device || a.device === b.device) return [];
		return [{
			id: `overlap:${[a.name, b.name].sort().join(':')}`, severity: 'problem', configs: ['network'],
			text: t('sewr.core.preflight.and_have_overlapping_subnets_and', '{first} and {second} have overlapping subnets ({first_subnet} and {second_subnet}): the router sends traffic for the shared addresses through only one of them.', { first: a.name, second: b.name, first_subnet: subnetText(hit[0]), second_subnet: subnetText(hit[1]) }),
		}];
	});
}

// The DHCPv4 servers: a dhcp section not ignored (nor its dhcpv4
// disabled, which dnsmasq's init script takes alike) on an interface with a
// static subnet, its first one (as the DHCP page's checks take it; dnsmasq
// takes the interface's first address, netifd keeps them in the config's
// order). One with a netmask of its own (dnsmasq's subnet then) isn't
// read. all: whether every server is known (every dhcp section read here,
// and every interface one not ignored names), else one not read may serve
// a subnet too.
function servers(c: PreflightConfigs) {
	const serving = okOf(c.dhcp, 'dhcp').filter(s => val(s, 'ignore') !== '1' && val(s, 'dhcpv4') !== 'disabled');
	const list = serving.flatMap(s => {
		const iface = val(s, 'interface'), net = upSubnets(c.network?.[iface])[0];
		return net && !val(s, 'netmask') ? [{ s, iface, net }] : [];
	});
	const ifaceRead = (s: UciSection) => { const i = c.network?.[val(s, 'interface')]; return (i?.['.type'] !== 'interface' || allowed(i)) && !val(s, 'netmask'); };
	return { list, all: ofType(c.dhcp, 'dhcp').every(allowed) && serving.every(ifaceRead) };
}

// a range dnsmasq's ipcalc.sh would wrap or cut short (dhcpRange); unset,
// start and limit are dnsmasq's defaults. Static leases only
// (dynamicdhcp 0): the init script still works the range out, and a start
// past its end leaves no range at all, not even for them; cut short, it
// doesn't matter.
function dhcpRanges(c: PreflightConfigs): Finding[] {
	return servers(c).list.flatMap(({ s, iface, net }) => {
		const start = val(s, 'start') || '100', limit = val(s, 'limit') || '150';
		const { errors } = dhcpRange(net, start, limit);
		if (val(s, 'dynamicdhcp') === '0') delete errors.limit;
		if (!errors.start && !errors.limit) return [];
		const last = subnetSize(net) - 2;
		return [{
			id: `dhcp-range:${s['.name']}`, severity: 'problem', configs: ['dhcp', 'network'],
			text: `${t('sewr.core.preflight.s_dhcp_range_from_addresses', '{interface}\'s DHCP range (from {start}, {count} addresses) doesn\'t fit in its subnet, {subnet}:', { interface: iface, start: shown(start), count: shown(limit), subnet: subnetText(net) })} `
				+ (errors.start ? t('sewr.core.preflight.its_hosts_are_1_to', 'its hosts are 1 to {last}, and {start} isn\'t one of them.', { last, start: shown(start) }) : t('sewr.core.preflight.it_would_end_past_the', 'it would end past {last}, the subnet\'s last address.', { last: ipStr(net.network + last) })),
		}];
	});
}

function leases(c: PreflightConfigs): Finding[] {
	// (one without an address or a name dnsmasq leaves out)
	const hosts = okOf(c.dhcp, 'host').filter(h => val(h, 'ip') || val(h, 'name'));
	const { list, all } = servers(c);
	const served = list.map(x => x.net);
	const subnetOf = (h: UciSection) => { const ip = val(h, 'ip'); return isIPv4(ip) ? served.find(n => inSubnet(n, ip)) : undefined; };
	const label = (h: UciSection, other: 'mac' | 'ip') => shown(val(h, 'name') || (other === 'mac' ? macs(options(h))[0] : val(h, 'ip')) || h['.name']);
	const found: Finding[] = [];
	// (two leases that can apply to one request: one dnsmasq instance's, one
	// bound to none is every one's; match tags that differ are each their own)
	const share = (a: UciSection, b: UciSection) => leasesShare(options(a), options(b));
	for (const [a, b] of pairs(hosts)) {
		if (!share(a, b)) continue;
		const mac = macs(options(a)).find(m => macs(options(b)).includes(m));
		// (only in one subnet: one MAC with a lease in each of two, dnsmasq
		// gives the one of the subnet asked from)
		const na = subnetOf(a);
		if (mac && na && na === subnetOf(b)) found.push({
			id: `lease-mac:${[a['.name'], b['.name']].sort().join(':')}`, severity: 'problem', configs: ['dhcp'],
			text: t('sewr.core.preflight.the_static_leases_of_and', 'The static leases of {first} and {second} have the same MAC address, {mac}.', { first: label(a, 'ip'), second: label(b, 'ip'), mac: shown(mac) }),
		});
		const ip = val(a, 'ip');
		if (isIPv4(ip) && ip === val(b, 'ip')) found.push({
			id: `lease-ip:${[a['.name'], b['.name']].sort().join(':')}`, severity: 'problem', configs: ['dhcp'],
			text: t('sewr.core.preflight.the_static_leases_of', 'The static leases of {first} and {second} have the same address, {ip}.', { first: label(a, 'mac'), second: label(b, 'mac'), ip }),
		});
	}
	// a lease's address in no subnet with a DHCP server (as the DHCP page
	// checks it); only when every server and interface is read here
	if (served.length && all) for (const h of hosts) {
		const ip = val(h, 'ip');
		if (!isIPv4(ip) || served.some(n => inSubnet(n, ip))) continue;
		found.push({
			id: `lease-subnet:${h['.name']}`, severity: 'problem', configs: ['dhcp', 'network'],
			text: t('sewr.core.preflight.the_static_lease_of_isn', 'The static lease of {label}, {ip}, isn\'t in a subnet with a DHCP server ({subnets}).', { label: label(h, 'mac'), ip, subnets: served.map(subnetText).join(', ') }),
		});
	}
	return found;
}

// --- dnsmasq's instances, odhcpd as the main DHCPv4 server

// an instance in a sentence: its name, or UCI's for an unnamed one
const instanceName = (s: UciSection) => (s['.anonymous']
	? t('sewr.core.preflight.unnamed_instance', 'the unnamed dnsmasq instance ({name})', { name: s['.name'] })
	: t('sewr.core.preflight.named_instance', 'the dnsmasq instance {name}', { name: shown(s['.name']) }));

// dnsmasq's instances (dhcp-instances.ts), only when every one is read
// here: two listening on one address or interface (dnsmasq doesn't start
// the second, nor its DNS and DHCP), one binding every address beside
// others, an interface's DHCP served by two or by none. An entry naming an
// instance there isn't (it applies to none). odhcpd as the main DHCPv4
// server with an interface whose DHCP is on but whose DHCPv4 service
// isn't (no IPv4 address there).
function dhcpInstances(c: PreflightConfigs): Finding[] {
	const found: Finding[] = [];
	const all = ofType(c.dhcp, 'dnsmasq');
	const odhcpd = c.dhcp?.odhcpd;
	const main = odhcpd?.['.type'] === 'odhcpd' && allowed(odhcpd) && val(odhcpd, 'maindhcp') === '1';
	const servers = okOf(c.dhcp, 'dhcp');
	if (all.length && all.every(allowed)) {
		const list = all.map(s => ({ s, i: instanceOf(s['.name'], options(s)) }));
		const subnets = Object.fromEntries(okOf(c.network, 'interface').flatMap(n => { const net = upSubnets(n)[0]; return net ? [[n['.name'], net]] : []; }));
		const serverValues = servers.map(options);
		if (list.length > 1) for (const { s, i } of list) if (i.wildcard && wildcardBlocked(i, list.filter(x => x.s !== s).map(x => x.i), serverValues, main)) found.push({
			id: `dnsmasq-wildcard:${s['.name']}`, severity: 'problem', configs: ['dhcp'],
			text: t('sewr.core.preflight.dnsmasq_wildcard', 'With more than one dnsmasq instance, {instance} binds every address (its non-wildcard setting is off): one of them doesn\'t start, nor its DNS and DHCP.', { instance: instanceName(s) }),
		});
		for (const [a, b] of pairs(list)) {
			const hit = clash(a.i, b.i, subnets);
			if (hit) found.push({
				id: `dnsmasq-clash:${a.s['.name']}:${b.s['.name']}`, severity: 'problem', configs: ['dhcp'],
				text: t('sewr.core.preflight.dnsmasq_clash', 'Both {first} and {second} listen on {on}: dnsmasq doesn\'t start the second, nor its DNS and DHCP.', {
					first: instanceName(a.s), second: instanceName(b.s), on: hit.on === undefined ? t('sewr.core.preflight.every_interface', 'every interface') : shown(hit.on),
				}),
			});
		}
		const { twice, none } = servedTwiceOrNot(list.map(x => x.i), serverValues, main, subnets);
		for (const [iface, names] of twice) found.push({
			id: `dhcp-twice:${iface}`, severity: 'warning', configs: ['dhcp'],
			text: t('sewr.core.preflight.dhcp_served_twice', 'More than one dnsmasq instance serves DHCP on {iface} ({instances}): set the server\'s instance.', { iface: shown(iface), instances: formatList(names.map(shown)) }),
		});
		for (const iface of none) found.push({
			id: `dhcp-unserved:${iface}`, severity: 'warning', configs: ['dhcp'],
			text: t('sewr.core.preflight.dhcp_unserved', '{iface} has DHCP on, but no dnsmasq instance listens there: devices on it get no address.', { iface: shown(iface) }),
		});
		const names = new Set(all.map(x => x['.name']));
		for (const x of [...servers, ...okOf(c.dhcp, 'host'), ...okOf(c.dhcp, 'boot')]) {
			const inst = val(x, 'instance');
			if (inst && !names.has(inst)) found.push({
				id: `instance-missing:${x['.name']}`, severity: 'warning', configs: ['dhcp'],
				text: t('sewr.core.preflight.instance_missing', '{what} names the dnsmasq instance {instance}, which doesn\'t exist: it applies to none.', {
					what: x['.type'] === 'dhcp' ? t('sewr.core.preflight.dhcp_server_of', 'The DHCP server of {iface}', { iface: shown(val(x, 'interface')) })
						: x['.type'] === 'host' ? t('sewr.core.preflight.static_lease_of', 'The static lease of {host}', { host: shown(val(x, 'name') || val(x, 'ip') || macs(options(x))[0] || x['.name']) })
						: t('sewr.core.preflight.boot_entry', 'The boot entry {file}', { file: shown(val(x, 'filename')) }),
					instance: shown(inst),
				}),
			});
		}
	}
	if (main) for (const x of servers) {
		if (val(x, 'ignore') === '1' || val(x, 'dhcpv4') === 'server' || !val(x, 'interface')) continue;
		found.push({
			id: `odhcpd-dhcpv4-off:${x['.name']}`, severity: 'warning', configs: ['dhcp'],
			text: t('sewr.core.preflight.odhcpd_dhcpv4_off', 'odhcpd is the main DHCPv4 server, and {iface}\'s DHCPv4 service isn\'t on: devices on it get no IPv4 address.', { iface: shown(val(x, 'interface')) }),
		});
	}
	return found;
}

// --- zones and port forwards

// The zones as preflight takes them (for the check against fw4,
// preflight-fw4.sh): on (read here: fw4 takes the forms the page writes)
// or unknown. None is taken as off or left out.
export const firewallZoneStates = (c: PreflightConfigs) =>
	ofType(c.firewall, 'zone').filter(z => raw(z, 'name')).map(z => ({ name: raw(z, 'name'), state: allowed(z) ? 'on' as const : 'unknown' as const }));

// a port forward's external ports ([first, last]) and protocols (unset:
// both, as the page's default)
function forwardPorts(r: UciSection): { ports: [number, number]; protos: string[] } {
	const [a, b = a] = raw(r, 'src_dport').split('-').map(Number);
	return { ports: [a, b], protos: raw(r, 'proto') ? raw(r, 'proto').split(' ') : ['tcp', 'udp'] };
}

// Two port forwards that take the same traffic: from one zone, of one
// family (an IPv6 internal address makes a forward IPv6; fw4 takes one
// with none as IPv4), on a port and protocol both take: fw4 passes it on
// by the first in order. Only forwards read here with an external port
// (one without takes its internal port, or all: none to name), from (and
// to) zones read here. One without a dest zone fw4 gives the zone of its address, by the
// running addresses: compared only when every zone is read here (none
// then has a family or subnets that bear on it). The id names the first:
// a move that makes the other one win is new.
function forwards(c: PreflightConfigs): Finding[] {
	const zonesRead = ofType(c.firewall, 'zone').every(allowed);
	const list = okOf(c.firewall, 'redirect').filter(r => on(r) && raw(r, 'src_dport') && typeof zoneRef(c, raw(r, 'src')) === 'object'
		&& (raw(r, 'dest') ? typeof zoneRef(c, raw(r, 'dest')) === 'object' : !raw(r, 'dest_ip') || zonesRead))
		.map(r => ({ r, ...forwardPorts(r), family: isIPv6(raw(r, 'dest_ip')) ? 6 : 4 }));
	return pairs(list).flatMap(([a, b]) => {
		if (raw(a.r, 'src') !== raw(b.r, 'src') || a.family !== b.family) return [];
		const protos = a.protos.filter(p => b.protos.includes(p));
		const first = Math.max(a.ports[0], b.ports[0]), last = Math.min(a.ports[1], b.ports[1]);
		if (!protos.length || first > last) return [];
		const winner = raw(a.r, 'name');
		return [{
			id: `forward-port:${a.r['.name']}:${b.r['.name']}`, severity: 'problem', configs: ['firewall'],
			text: t('sewr.core.preflight.forwards_take_the_same_ports', '{first_forward} and {second_forward} both take {protocols} {range, select, one {port {first_port}} other {ports {first_port}-{last_port}}} from {zone}: only {named, select, yes {“{winner}”} other {the first one}} gets them.', {
				first_forward: SectionTitle('port_forward', winner), second_forward: sectionTitle('port_forward', raw(b.r, 'name')), protocols: formatList(protos.map(p => p.toUpperCase())),
				range: first === last ? 'one' : 'range', first_port: first, last_port: last, zone: zoneTitle(raw(a.r, 'src')), named: winner && shownLine(winner) ? 'yes' : 'no', winner,
			}),
		}];
	});
}

// A rule, forwarding or port forward (read here) naming a zone there isn't
// at all (fw4 skips it); a zone naming a network there isn't (network
// unread: not known); a network in more than one zone (zones read here;
// as the Firewall page hints it).
function zones(c: PreflightConfigs): Finding[] {
	const all = okOf(c.firewall, 'zone');
	const names = new Set(ofType(c.firewall, 'zone').map(z => raw(z, 'name')));
	const found: Finding[] = [];
	const what = (s: UciSection) => (s['.type'] === 'forwarding'
		? t('sewr.core.preflight.the_forwarding_from_to', 'The forwarding from {from} to {to}', { from: raw(s, 'src') ? zoneTitle(raw(s, 'src')) : t('sewr.core.firewall.the_router', 'the router'), to: raw(s, 'dest') ? zoneTitle(raw(s, 'dest')) : t('sewr.core.firewall.the_router', 'the router') })
		: SectionTitle(s['.type'] === 'redirect' ? 'port_forward' : 'rule', raw(s, 'name')));
	const named = [...okOf(c.firewall, 'rule'), ...okOf(c.firewall, 'forwarding'), ...okOf(c.firewall, 'redirect')].sort(byIndex);
	for (const s of named) {
		if (!on(s)) continue;
		for (const o of ['src', 'dest']) {
			const z = raw(s, o);
			if (!z || z === '*' || names.has(z)) continue;
			found.push({
				id: `zone-missing:${s['.name']}:${o}`, severity: 'problem', configs: ['firewall'],
				text: t('sewr.core.preflight.names_which_doesn_t_exist', '{what} names {zone}, which doesn\'t exist: the firewall skips it.', { what: what(s), zone: zoneTitle(z) }),
			});
		}
	}
	const holders = new Map<string, UciSection[]>();
	for (const z of all) for (const n of new Set(uciList(opt(z, 'network')))) {
		holders.set(n, [...holders.get(n) ?? [], z]);
		if (c.network && c.network[n]?.['.type'] !== 'interface') found.push({
			id: `zone-network:${z['.name']}:${n}`, severity: 'warning', configs: ['firewall', 'network'],
			text: t('sewr.core.preflight.names_the_network_which_doesn', '{zone} names the network {network}, which doesn\'t exist.', { zone: ZoneTitle(val(z, 'name')), network: shown(n) }),
		});
	}
	for (const [n, zs] of holders) if (zs.length > 1) found.push({
		id: `zone-twice:${n}`, severity: 'warning', configs: ['firewall'],
		text: t('sewr.core.preflight.the_network_is_in_traffic', 'The network {network} is in {zones}: traffic from it may be treated as {zone}\'s.', { network: shown(n), zones: formatList(zs.map(z => zoneTitle(val(z, 'name')))), zone: zoneTitle(val(zs[0], 'name')) }),
	});
	return found;
}

// sections whose key (undefined: none) is another's too, by key
function twice(list: UciSection[], key: (x: UciSection) => string | undefined): [string, UciSection[]][] {
	const by = new Map<string, UciSection[]>();
	for (const x of list) {
		const k = key(x);
		if (k !== undefined) by.set(k, [...by.get(k) ?? [], x]);
	}
	return [...by].filter(([, l]) => l.length > 1);
}

// The same VLAN ID twice on a device: two bridge VLANs of a bridge, or two
// VLAN devices of a tag protocol (802.1Q, 802.1ad) on a device; a bridge
// VLAN and a VLAN device with the same ID are apart. A port in more than
// one bridge.
function devices(c: PreflightConfigs): Finding[] {
	const found: Finding[] = [];
	const bridgeKey = (v: UciSection) => (val(v, 'device') && val(v, 'vlan') ? `${val(v, 'device')}:${val(v, 'vlan')}` : undefined);
	for (const [k, [v]] of twice(okOf(c.network, 'bridge-vlan'), bridgeKey))
		found.push({ id: `vlan-twice:${k}`, severity: 'problem', configs: ['network'], text: t('sewr.core.preflight.has_bridge_vlan_twice', '{device} has bridge VLAN {vlan} twice.', { device: shown(val(v, 'device')), vlan: shown(val(v, 'vlan')) }) });
	const all = okOf(c.network, 'device');
	const tagged = all.filter(d => ['8021q', '8021ad'].includes(val(d, 'type')));
	const deviceKey = (d: UciSection) => (val(d, 'ifname') && val(d, 'vid') ? `${val(d, 'type')}:${val(d, 'ifname')}:${val(d, 'vid')}` : undefined);
	for (const [k, [d]] of twice(tagged, deviceKey))
		found.push({
			id: `vlan-twice:${k}`, severity: 'problem', configs: ['network'],
			text: t('sewr.core.preflight.has_two_vlan_devices_with', '{device} has two {vlan_type} VLAN devices with ID {vid}.', { device: shown(val(d, 'ifname')), vlan_type: val(d, 'type') === '8021ad' ? '802.1ad' : '802.1Q', vid: shown(val(d, 'vid')) }),
		});
	// (a bridge only when an interface that comes up uses it, or a VLAN of
	// it: netifd sets up the others' ports only then)
	const used = (name: string) => okOf(c.network, 'interface').some(i => comesUp(options(i))
		&& (val(i, 'device') === name || val(i, 'device').startsWith(`${name}.`)));
	const bridges = new Map<string, UciSection[]>();
	for (const b of all.filter(d => val(d, 'type') === 'bridge' && val(d, 'name') && used(val(d, 'name'))))
		for (const p of new Set(uciList(opt(b, 'ports')))) bridges.set(p, [...bridges.get(p) ?? [], b]);
	for (const [p, list] of bridges) if (list.length > 1) found.push({
		id: `port-twice:${p}`, severity: 'problem', configs: ['network'],
		text: t('sewr.core.preflight.is_a_port_of_more', '{port} is a port of more than one bridge ({bridges}): it can be in only one.', { port: shown(p), bridges: list.map(b => shown(val(b, 'name'))).join(', ') }),
	});
	return found;
}

// Custom rules (fw4 include sections of nftables files, on) that fw4
// leaves out or puts in twice: one going into a chain fw4's ruleset
// doesn't have (a zone's that isn't there, a chain fw4 doesn't make), or a
// file in /etc/nftables.d, which fw4 includes anyway. Only the forms fw4
// reads one way: type nftables, a position by its name or LuCI's short
// one, on unless enabled is 0 or 1 (another value isn't judged).
function includes(c: PreflightConfigs): Finding[] {
	const names = ofType(c.firewall, 'zone').map(z => raw(z, 'name')).filter(Boolean);
	return ofType(c.firewall, 'include').flatMap((s): Finding[] => {
		const position = includePosition(raw(s, 'position'));
		if (raw(s, 'type') !== 'nftables' || !['', '1'].includes(raw(s, 'enabled')) || !(INCLUDE_POSITIONS as readonly string[]).includes(position) || !raw(s, 'path')) return [];
		const file = shown(raw(s, 'path'));
		if (inNftablesD(raw(s, 'path')))
			return [{
				id: `include-twice:${s['.name']}`, severity: 'problem', configs: ['firewall'],
				text: t('sewr.core.preflight.include_twice', 'The custom rules in {file} are in /etc/nftables.d, which fw4 includes anyway: they\'d be in the ruleset twice.', { file }),
			}];
		const chain = raw(s, 'chain');
		if (!position.startsWith('chain-') || includeChains(names, position).includes(chain)) return [];
		return [{
			id: `include-chain:${s['.name']}`, severity: 'problem', configs: ['firewall'],
			text: t('sewr.core.preflight.include_no_chain', '{has_chain, select, yes {The custom rules in {file} go into chain {chain}, which fw4\'s ruleset doesn\'t have there: the firewall leaves them out.} other {The custom rules in {file} name no chain to go into: the firewall leaves them out.}}', { file, chain: shown(chain), has_chain: chain ? 'yes' : 'no' }),
		}];
	});
}

// A routing table as netifd resolves a number (strtoul, base 0): its
// number as text; a name as it is; main, local and default (or their
// numbers) the kernel's own: undefined
function tableKey(s: string): string | undefined {
	const n = tableId(s);
	const key = n !== undefined ? String(n) : s;
	return !key || RESERVED_TABLES.some(r => key === r.name || key === String(r.id)) ? undefined : key;
}

// a rule in a sentence: by its priority, else its section's name
const ruleParams = (s: UciSection) => ({ numbered: val(s, 'priority') ? 'yes' : 'no', priority: shown(val(s, 'priority')), section: shown(s['.name']) });

// Static routes and IP rules netifd leaves out, or that look in vain
// (those the Routing page writes, on): a route on an interface the network
// config hasn't, a rule naming one as its incoming or outgoing interface
// (warnings: netifd adds either when that interface comes up, and a
// protocol can create one at runtime; none said for X_4 and X_6 where X is
// there). A rule that looks
// up a table no static route, interface (ip4table, ip6table) or device
// (a VRF's table) of the config puts routes in: a warning, as something
// else may (a package's own routes); said only where every route of its
// family is one read here, and the tables are written alike (a name and a
// number of one table can't be told apart without rt_tables).
function routing(c: PreflightConfigs): Finding[] {
	if (!c.network) return [];
	const read = (type: string) => ofType(c.network, type).filter(s => allowedIn(ROUTING_ALLOWED, s) && val(s, 'disabled') !== '1');
	const there = (name: string) => c.network?.[name]?.['.type'] === 'interface';
	// (a protocol can make an interface at runtime: wan_6 of a PPPoE wan's
	// IPv6, wwan_4 and wwan_6 of a mobile one's; netifd attaches what waits
	// for it then)
	const maybe = (name: string) => there(name) || /^.+_[46]$/.test(name) && there(name.slice(0, -2));
	const found: Finding[] = [];
	for (const type of ['route', 'route6']) for (const s of read(type)) {
		const iface = val(s, 'interface');
		if (iface && !maybe(iface)) found.push({
			id: `route-interface:${s['.name']}`, severity: 'warning', configs: ['network'],
			text: t('sewr.core.preflight.route_no_interface', 'The static route to {target} is on interface {interface}, which the network settings don\'t have: netifd leaves the route out unless a protocol creates the interface at runtime.', { target: shown(val(s, 'target') || '?'), interface: shown(iface) }),
		});
	}
	for (const type of ['rule', 'rule6']) for (const s of read(type)) for (const o of ['in', 'out']) {
		const iface = val(s, o);
		if (iface && !maybe(iface)) found.push({
			id: `rule-interface:${s['.name']}:${o}`, severity: 'warning', configs: ['network'],
			text: t('sewr.core.preflight.rule_no_interface', '{numbered, select, yes {The IP rule with priority {priority} names interface {interface}, which the network settings don\'t have: netifd doesn\'t add the rule unless a protocol creates the interface at runtime.} other {An IP rule without a priority ({section}) names interface {interface}, which the network settings don\'t have: netifd doesn\'t add the rule unless a protocol creates the interface at runtime.}}', { ...ruleParams(s), interface: shown(iface) }),
		});
	}
	for (const [type, routes, option] of [['rule', 'route', 'ip4table'], ['rule6', 'route6', 'ip6table']] as const) {
		const all = ofType(c.network, routes);
		if (all.some(r => !allowedIn(ROUTING_ALLOWED, r))) continue;
		const used = [
			...all.filter(r => val(r, 'disabled') !== '1').map(r => val(r, 'table')),
			...ofType(c.network, 'interface').map(i => val(i, option)),
			...ofType(c.network, 'device').map(d => val(d, 'table')),
		].map(tableKey).filter((k): k is string => !!k);
		for (const s of read(type)) {
			const key = tableKey(val(s, 'lookup'));
			if (!key || !['', 'unicast'].includes(val(s, 'action')) || used.includes(key)) continue;
			// (a name and a number: maybe one table)
			const numeric = /^\d+$/.test(key);
			if (used.some(u => /^\d+$/.test(u) !== numeric)) continue;
			found.push({
				id: `rule-table:${s['.name']}`, severity: 'warning', configs: ['network'],
				text: t('sewr.core.preflight.rule_empty_table', '{numbered, select, yes {The IP rule with priority {priority} looks up table {table}, which no static route, interface or device of the network settings puts routes in: unless something else does, what it matches finds no route there and goes on to the next rule.} other {An IP rule without a priority ({section}) looks up table {table}, which no static route, interface or device of the network settings puts routes in: unless something else does, what it matches finds no route there and goes on to the next rule.}}', { ...ruleParams(s), table: shown(val(s, 'lookup')) }),
			});
		}
	}
	return found;
}

const CHECKS = [overlapping, dhcpRanges, leases, dhcpInstances, forwards, zones, includes, devices, routing];
const run = (c: PreflightConfigs) => CHECKS.flatMap(check => check(c));

// What the checks find in one set of configs as they are (the Health
// page's, on the committed ones): problems first. A config missing is
// left out, as are the checks that need it.
export const configFindings = (c: PreflightConfigs): Finding[] =>
	run(c).sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'problem' ? -1 : 1));

// a Wi-Fi network anyone in range can join: no encryption, or OWE
const keyless = (s: UciSection) => ['', 'none', 'owe'].includes(val(s, 'encryption'));

// An access point that had a key committed and has none staged: a warning,
// as a guest network is open on purpose. A new one isn't said, nor one
// that was open already (none to OWE).
function lostKeys(committed: PreflightConfigs, staged: PreflightConfigs): Finding[] {
	return okOf(staged.wireless, 'wifi-iface').flatMap(s => {
		const was = committed.wireless?.[s['.name']];
		// (off, or its radio off: not up; all of them read here)
		const radio = staged.wireless?.[val(s, 'device')];
		if (!allowed(was) || !allowed(radio) || keyless(was) || !keyless(s) || val(s, 'disabled') === '1' || val(radio, 'disabled') === '1'
			|| !['', 'ap'].includes(val(s, 'mode'))) return [];
		return [{
			id: `wifi-open:${s['.name']}`, severity: 'warning', configs: ['wireless'],
			text: t('sewr.core.preflight.the_wi_fi_network_has', 'The Wi-Fi network {ssid} has no password now: anyone in range can join it.', { ssid: shown(val(s, 'ssid') || s['.name']) }),
		}];
	});
}

const memo = new WeakMap<Preflight, Finding[]>();

// What's wrong in the staged configs that isn't in the committed ones:
// problems first. A config missing from either side is left out of both.
export function preflight(p: Preflight): Finding[] {
	const known = memo.get(p);
	if (known) return known;
	const both = PREFLIGHT_CONFIGS.filter(c => p.staged[c] && p.committed[c]);
	const pick = (c: PreflightConfigs): PreflightConfigs => Object.fromEntries(both.map(name => [name, c[name]]));
	const staged = pick(p.staged), committed = pick(p.committed);
	const there = new Set(run(committed).map(f => f.id));
	const found = [...run(staged).filter(f => !there.has(f.id)), ...lostKeys(committed, staged), ...(p.staged.firewall ? fw4Refused(p.fw4) : [])]
		.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'problem' ? -1 : 1));
	memo.set(p, found);
	return found;
}

// The findings for the changes staged now (changes): none while what was
// read is of other changes (being read again), or wasn't read.
export const preflightFindings = (changes: UciChanges, p: Preflight | undefined): Finding[] =>
	(p && preflightKey(p.changes) === preflightKey(changes) ? preflight(p) : []);

// the bar shows this many at most; then how many more, and where they're listed
export const FINDINGS_SHOWN = 3;

// a finding as a note: a problem as a warning, a warning as a plain note
export const findingNote = (f: Finding): ApplyNote => ({ id: f.id, text: f.text, warn: f.severity === 'problem' });

// The note for findings the bar doesn't show (more), and apply notes that
// gave way to them (the terminal's): where the client lists them first,
// so a line cut short still says it, then how many.
export function findingsSummary(more: Finding[], client: Client, gave = 0): ApplyNote {
	const problems = more.filter(f => f.severity === 'problem').length, warnings = more.length - problems;
	const counts = [
		problems ? t('sewr.core.common.more_problems', '{count, plural, one {# more problem} other {# more problems}}', { count: problems }) : '',
		warnings ? t('sewr.core.common.more_warnings', '{count, plural, one {# more warning} other {# more warnings}}', { count: warnings }) : '',
		gave ? t('sewr.core.preflight.more_notes', '{count, plural, one {# more note} other {# more notes}}', { count: gave }) : '',
	];
	return { id: 'preflight:more', text: protect('warning', t('sewr.core.preflight.findings_more', '{client, select, web {Review lists} other {L lists}} {counts}.', { client: client.kind, counts: formatList(counts.filter(Boolean)) })), warn: problems > 0 };
}

// The findings as notes for the pending-changes bar: the first three, then
// the summary of the rest.
export function preflightNotes(changes: UciChanges, p: Preflight | undefined, client: Client): ApplyNote[] {
	const found = preflightFindings(changes, p);
	const more = found.slice(FINDINGS_SHOWN);
	return [...found.slice(0, FINDINGS_SHOWN).map(findingNote), ...(more.length ? [findingsSummary(more, client)] : [])];
}
