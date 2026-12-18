// Network interfaces (/etc/config/network): the logical interfaces
// (`interface` sections, named: lan, wan, guest…) with their protocol, and
// the bridges (`device` sections of type bridge) with their ports. What a
// home network needs from LuCI's interfaces page (view/network/
// interfaces.js and the protocol handlers, protocol/{static,dhcp,dhcpv6,
// pppoe}.js), with their option names and rules. Other protocols are
// packages' (the interfaces.proto slot: proto-slot.ts), a tunnel's peers
// among them: a protocol's child list, shown in its interface's row. Other
// `device` sections with a type (VLANs here, a macvlan or a bond from a
// package: device-slot.ts) are a section of their own; those with none are
// a port's settings (its MAC address, MTU, link, how it behaves as a
// bridge's port), a section of their own too. What netifd reads of every
// device, and a bridge's own options, are device-options.ts'.
//
// Like LuCI, a protocol switch removes the old protocol's options
// (clearWhenHidden): LuCI's form removes every option whose field the new
// protocol doesn't show. The route metric and "bring up at boot" stay, as
// they mean the same for every protocol.
//
// The live state is netifd's (network.interface dump). Stopping and
// starting an interface is immediate (network.interface down/up with the
// interface's name, as /sbin/ifup does), not staged: nothing rolls it back.

import { type AccessCheck, call, type Json, uciText as text, uciList, Ubus, UbusError, type Uci, type UciSection, type UciValue } from './client.ts';
import { demoText, errorText } from './errors.ts';
import type { CheckContext, Choice, Field, FormDef, FormErrors, FormValues, Named, RepeatedSection, RowRef, Validator } from './form.ts';
import type { FormState } from './form-state.ts';
import { isHostname, NAME, TYPE, validators } from './form.ts';
import { shownText } from './format-value.ts';
import type { Action, CallSpec, Item, SlotSource } from './plugin-page.ts';
import type { PanelAction } from './views/panels.ts';
import {
	ip6Num, ip6Str, isIPv4, isIPv6, ipNum, parsePrefix6, parseSubnet, prefix6Text, randomULA, subnetSize,
	subnetText,
} from './ip.ts';
import { onBridge } from './interface-state.ts';
import { type ContextMore, moreContext } from './context-more.ts';
import { CHILD_PROTO } from './protocols.ts';
import { withGroups } from './field-groups.ts';
import { bridgeOptions, checkBridgeOptions, deviceOptions, hintDeviceOptions, linkOptions, portOptions, setsPortOptions } from './device-options.ts';
import { comesUp, overlaps, staticSubnets } from './static-subnets.ts';
import { type RouteTable } from './route-table.ts';
import { loadedTables, routeValidators, ruleMatch, tableChoices, unknownTable } from './routes.ts';
import { perLocale, perLocaleList, t } from './i18n.ts';
import { formatList } from './intl.ts';
import { inSentence, protect } from './locale.ts';
import { aside } from './locale.ts';
import { sentences } from './sentences.ts';

// --- what the page loads besides the form

export interface InterfacesContext {
	zones: Record<string, string[]>;   // the firewall zones each interface is in
	refs: Record<string, string[]>;    // what else names each interface (Wi-Fi networks, DHCP, zones, aliases)
	dhcp: Record<string, boolean>;     // interfaces with a DHCP section: whether its server is on
	names: string[];                   // every section of the network config (named ones can't take these)
	vlans: Record<string, string[]>;   // bridge VLANs (bridge-vlan sections) per bridge, as loaded
	devices: Record<string, string[]>; // other sections of the network config built on a device, by that device (none of the form's)
	zoneList?: { name: string; networks: string[] }[]; // the firewall zones, in file order, if they could be read
	ports?: string[];                  // the devices a bridge can take as ports (netifd's), if it answered
	protos?: string[];                 // the protocols netifd has handlers for, if it answered
	vlan?: boolean | null;             // whether the kernel has VLANs (sewr-ext guards' module 8021q), if answered
	classes?: Record<string, string[]>; // the classes of the IPv6 prefixes netifd has, and the interfaces with them, if it answered
	tables?: RouteTable[];             // the named routing tables (rt_tables, without the kernel's own), if the router said
	// whether the session may make these calls (a package protocol's: its
	// buttons, computed fields, status), as the extensions' answers say now
	may?: (alts: AccessCheck[][]) => boolean;
	sourceRows?: (file: string, source: string) => Record<string, string>[] | undefined; // a contribution's sources as loaded
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const list = (v: unknown) => uciList(v as UciValue | undefined);

// netifd's devices that can be a bridge's port: not bridges, Wi-Fi (the
// wireless config puts those in), tunnels or the loopback
export function bridgePorts(status: Json): string[] {
	return Object.entries(status ?? {})
		.filter(([name, d]: [string, Json]) => name !== 'lo' && d?.type !== 'bridge'
			&& !['bridge', 'wlan', 'wireguard', 'ppp', 'tun', 'loopback'].includes(d?.devtype))
		.map(([name]) => name)
		.sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
}

// What a screen's load also asks in its context's request (the extensions'
// check again: views/ext-recheck.ts): per load, its calls and what takes
// their replies.
export type { ContextMore } from './context-more.ts';

// The context in one request: the network config's sections, the other
// configs that name interfaces, netifd's devices and protocols (and more's
// calls). A part that fails is left out.
export async function loadInterfacesContext(uci: Uci, more?: ContextMore): Promise<InterfacesContext> {
	const asked = more?.ask();
	const extra = asked?.calls ?? [];
	const [net, zones, wifi, dhcp, devices, protos, dump, modules, tables, ...rest] = await uci.ubus.batch<Json>([
		call('uci', 'get', { config: 'network' }),
		call('uci', 'get', { config: 'firewall', type: 'zone' }),
		call('uci', 'get', { config: 'wireless', type: 'wifi-iface' }),
		call('uci', 'get', { config: 'dhcp', type: 'dhcp' }),
		call('network.device', 'status'),
		call('network', 'get_proto_handlers'),
		call('network.interface', 'dump'),
		call('sewr-ext', 'guards', { guards: [{ kind: 'module', value: '8021q' }] }),
		call('sewr-monitor', 'tables'),
		...extra,
	]);
	if (extra.length) asked!.take(rest);
	const sections = (r: typeof net): UciSection[] => (r.ok ? Object.values(r.data?.values ?? {}) as UciSection[] : [])
		.sort((a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0));
	const ctx: InterfacesContext = { zones: {}, refs: {}, dhcp: {}, names: [], vlans: {}, devices: {}, ...moreContext(more) };
	const refer = (iface: string, what: string) => {
		const l = (ctx.refs[iface] ??= []);
		if (!l.includes(what)) l.push(what);
	};
	for (const s of sections(net)) {
		ctx.names.push(s['.name']);
		if (s['.type'] === 'bridge-vlan' && str(s.device)) {
			// (the form's own rows now: usersOf counts them as edited)
			(ctx.vlans[str(s.device)] ??= []).push(str(s.vlan));
		}
		// an alias: another interface on this one's device
		const alias = str(s.device).match(/^@(.+)$/);
		if (s['.type'] === 'interface' && alias) refer(alias[1], t('sewr.core.interfaces.alias_user', 'interface {name} (its device is @{device})', { name: s['.name'], device: alias[1] }));
		// a static route (netifd skips one whose interface isn't there)
		if ((s['.type'] === 'route' || s['.type'] === 'route6') && str(s.interface))
			refer(str(s.interface), t('sewr.core.interfaces.the_static_route_to', 'the static route to {target}', { target: str(s.target) || '?' }));
		// an IP rule's incoming and outgoing interfaces
		if (s['.type'] === 'rule' || s['.type'] === 'rule6')
			for (const o of ['in', 'out']) if (str(s[o])) refer(str(s[o]), t('sewr.core.interfaces.rule_user', 'the IP rule {rule}', { rule: ruleMatch(s as FormValues) }));
	}
	if (zones.ok) ctx.zoneList = sections(zones).map(z => ({ name: str(z.name) || z['.name'], networks: list(z.network) }));
	for (const z of sections(zones)) for (const n of list(z.network)) {
		(ctx.zones[n] ??= []).push(str(z.name) || z['.name']);
		refer(n, t('sewr.core.interfaces.firewall_zone', 'firewall zone {zone}', { zone: str(z.name) || z['.name'] }));
	}
	for (const w of sections(wifi)) for (const n of list(w.network)) refer(n, t('sewr.core.interfaces.wi_fi_network', 'Wi-Fi network “{ssid}”', { ssid: str(w.ssid) || w['.name'] }));
	for (const d of sections(dhcp)) {
		const n = str(d.interface);
		if (!n) continue;
		ctx.dhcp[n] = str(d.ignore) !== '1';
		refer(n, t('sewr.core.interfaces.its_dhcp_settings', 'its DHCP server settings'));
	}
	if (devices.ok) ctx.ports = bridgePorts(devices.data);
	if (modules.ok && (typeof modules.data?.answers?.[0] === 'boolean' || modules.data?.answers?.[0] === null)) ctx.vlan = modules.data.answers[0];
	if (protos.ok && protos.data && typeof protos.data === 'object') ctx.protos = Object.keys(protos.data);
	const named = loadedTables(tables);
	if (named) ctx.tables = named;
	if (dump.ok) {
		ctx.classes = {};
		for (const i of dump.data?.interface ?? []) for (const p of i['ipv6-prefix'] ?? []) {
			if (typeof p?.class !== 'string' || !p.class) continue;
			const l = (ctx.classes[p.class] ??= []);
			if (!l.includes(i.interface)) l.push(i.interface);
		}
	}
	return ctx;
}

// --- validators

// an interface's IPv4 address as netifd takes it: with a /prefix or a
// /netmask, or alone (the netmask option then gives the subnet); not the
// subnet's network or broadcast address
const ipv4Address: Validator = s => {
	const [addr, mask, more] = s.split('/');
	if (more !== undefined || !isIPv4(addr)) return t('sewr.core.interfaces.not_an_ipv4_address_e', 'Not an IPv4 address (e.g. 192.168.1.1/24)');
	if (mask === undefined) return undefined;
	const net = parseSubnet(s);
	if (!net) return t('sewr.core.interfaces.not_an_address_with_a', 'Not an address with a prefix or netmask (e.g. 192.168.1.1/24)');
	if (net.prefix <= 30) {
		const off = ipNum(addr) - net.network;
		if (off === 0) return t('sewr.core.interfaces.that_s_the_network_address', 'That\'s the network address of {subnet}', { subnet: subnetText(net) });
		if (off === subnetSize(net) - 1) return t('sewr.core.interfaces.that_s_the_broadcast_address', 'That\'s the broadcast address of {subnet}', { subnet: subnetText(net) });
	}
	return undefined;
};

// what DHCP asks with: a host name, or '*' for none
const sentHostname: Validator = s => (s === '*' || isHostname(s) ? undefined : t('sewr.core.interfaces.not_a_host_name_or', 'Not a host name (or * to send none)'));

// a Linux network device name: at most 15 characters, no spaces, / or :
const deviceName: Validator = validators.netdev;

// an interface's IPv6 address as netifd takes it: with a /prefix (netifd
// assumes /128 without one), not a prefix's all-zero address
const ipv6Address: Validator = s => {
	const [addr, len, more] = s.split('/');
	if (more !== undefined || !isIPv6(addr)) return t('sewr.core.interfaces.not_an_ipv6_address_e', 'Not an IPv6 address (e.g. 2001:db8::1/64)');
	if (len === undefined) return undefined;
	const p = parsePrefix6(s);
	if (!p) return t('sewr.core.interfaces.not_an_address_with', 'Not an address with a prefix length (e.g. 2001:db8::1/64)');
	return p.exact && p.length < 127
		? t('sewr.core.interfaces.that_s_where_the_prefix', 'That\'s where the prefix starts ({prefix}): give the router\'s address in it, e.g. {address}/{length}', { prefix: prefix6Text(p), address: ip6Str(p.network + 1n), length: p.length }) : undefined;
};

// a prefix routed to the router (a static IPv6 uplink): the prefix itself
const ipv6Prefix: Validator = s => {
	const p = parsePrefix6(s);
	if (!p) return t('sewr.core.interfaces.not_an_ipv6_prefix_e', 'Not an IPv6 prefix (e.g. 2001:db8:1::/48)');
	if (!p.exact) return t('sewr.core.interfaces.not_where_the_prefix_starts', 'Not where the prefix starts: {prefix}', { prefix: prefix6Text(p) });
	return p.length > 64 ? t('sewr.core.interfaces.at_most_64_interfaces_get', 'At most /64: interfaces get /64s or larger from it') : undefined;
};

// The ULA prefix (network.globals): fd00::/8 (RFC 4193), at most /64 so
// interfaces can get parts of it, without host bits. Not 'auto': netifd
// doesn't take it, only base-files' uci-defaults replaces it at first boot.
const ulaPrefix: Validator = s => {
	if (s === 'auto') return t('sewr.core.interfaces.auto_first_boot', '“auto” is only replaced at first boot: use Generate');
	const p = parsePrefix6(s);
	if (!p) return t('sewr.core.interfaces.not_an_ipv6_prefix', 'Not an IPv6 prefix (e.g. fd12:3456:789a::/48)');
	if (!/^fd[0-9a-f]{2}:/i.test(s)) return t('sewr.core.interfaces.not_a_ula_prefix_those', 'Not a ULA prefix: those start with fd (fd00::/8)');
	if (p.length < 8 || p.length > 64) return t('sewr.core.interfaces.between_8_and_64_usually', 'Between /8 and /64; usually /48');
	return p.exact ? undefined : t('sewr.core.interfaces.not_where_the_prefix_starts', 'Not where the prefix starts: {prefix}', { prefix: prefix6Text(p) });
};

// the part an interface takes from each prefix, as a hexadecimal subprefix
// ID (netifd's ip6hint)
const ip6Hint: Validator = s => (/^(0x)?[0-9a-fA-F]{1,8}$/.test(s) ? undefined : t('sewr.core.interfaces.not_a_hexadecimal_number_e', 'Not a hexadecimal number (e.g. 10)'));

// the interface ID of the router's own address in a prefix: eui64, random,
// or a fixed one (::1) with nothing in the prefix's half (LuCI's ip6hostid)
const ip6IfaceId: Validator = s => {
	if (s === 'eui64' || s === 'random') return undefined;
	const n = ip6Num(s);
	return n === undefined || n >> 64n !== 0n ? t('sewr.core.interfaces.eui64_random_or_an_interface', 'eui64, random, or an interface ID like ::1 or ::1:2') : undefined;
};

// A bridge VLAN's port as netifd reads it: the port, and after a colon t
// (tagged; untagged without) and * (its primary VLAN, the PVID); u is
// LuCI's word for untagged, which netifd skips
export interface VlanPort { port: string; tagged: boolean; pvid: boolean }
export function parseVlanPort(s: string): VlanPort | undefined {
	const m = /^([^\s:/]{1,15})(?::([ut*]*))?$/.exec(s);
	if (!m) return undefined;
	const flags = m[2] ?? '';
	if ((flags.includes('t') && flags.includes('u')) || new Set(flags).size !== flags.length) return undefined;
	return { port: m[1], tagged: flags.includes('t'), pvid: flags.includes('*') };
}
// as LuCI writes them: untagged bare, the rest after a colon
export const vlanPortSpec = (p: VlanPort) => (p.tagged || p.pvid ? `${p.port}:${p.tagged ? 't' : ''}${p.pvid ? '*' : ''}` : p.port);
const vlanPort: Validator = s => (parseVlanPort(s) ? undefined : t('sewr.core.interfaces.not_a_port_with_its', 'Not a port with its tagging (e.g. lan1, lan1:t or lan1:*)'));

export const interfaceValidators = { vlanPort, ipv4Address, sentHostname, deviceName, ipv6Address, ipv6Prefix, ulaPrefix, ip6Hint, ip6IfaceId };

// --- the page

// A protocol in the interfaces' protocol choice, with its own fields in an
// interface's editor (the interfaces.proto slot: proto-slot.ts checks a
// package's; sewr's own are below, of the same shape, with the code a
// definition can't have). Each shows only while it's chosen (the form's
// variants): its fields hold their own values, whatever another
// protocol's name the same option. What else an interface shows of the
// slot's options (device, DNS, routes, IPv6) follows from device, peer
// and prefixes.
// A protocol's child list: sections of the type PROTO_INTERFACE shown in
// its interface's row (a tunnel's peers: wireguard_wg0), added once the
// interface is saved, removed with it.
export interface ChildList {
	title: string;
	help?: string;
	empty?: string;
	add?: { label: string; values?: FormValues };
	remove: boolean;
	sortable?: boolean;
	named?: Named<InterfacesContext>; // its sections have names, a new row asks for one
	fields: Field<InterfacesContext>[];
	rowTitle: (v: FormValues, name?: string) => string;
	summary?: (v: FormValues) => string | undefined;
	// checks across rows (unique, differsFrom): the other rows of the same
	// interface as edited, and the interface's values
	check?: (v: FormValues, siblings: FormValues[], parent?: FormValues) => FormErrors;
}

// A protocol's live state under each of its rows: a source made with the
// interfaces' own state (its reply's `rows` list, the element whose
// `match` is the interface's name), shown in values and table blocks.
export type StatusBlock = { type: 'values'; title?: string; items: Item[] } | { type: 'table'; title?: string; rows: string; columns: Item[]; empty?: string };
export interface ProtoStatus {
	call: CallSpec;
	rows: string;
	match: string;
	blocks: StatusBlock[];
	checks: AccessCheck[][]; // what the session must be allowed for it: any of these, whole
}

// A button on a protocol's rows: on its child rows, on its own rows, or on
// every interface's (an import, switching it to the protocol).
export interface ProtoAction extends PanelAction {
	on: 'children' | 'rows' | 'all';
	button: Action;          // as the definition has it: what it needs, what it's busy with
	checks: AccessCheck[][];
}

export interface Protocol {
	proto: string;
	label: string;
	device: 'needs' | 'own'; // runs on a device sewr offers (bridges, ports), or makes its own (a tunnel's, a modem's in a field of its own)
	peer: boolean;           // its peer hands out DNS servers and a default route
	prefixes?: boolean;      // it gets delegated IPv6 prefixes; undefined: PREFIXED decides
	fields: Field<InterfacesContext>[]; // its own
	summary?: (v: FormValues) => string | undefined; // the closed row's line after its label
	builtIn?: true;          // sewr's own (the slot's order puts them first)
	// whether the choice offers it (undefined: unless netifd answered
	// without its handler)
	offered?: (ctx?: InterfacesContext) => boolean;
	children?: ChildList;    // a package's (below)
	status?: ProtoStatus;
	rowActions?: ProtoAction[];
	file?: string;           // a package's: its definition's file
	sources?: Map<string, SlotSource>; // what the screen loads for it (its buttons' needs, choices from a source)
	// checks across its rows (unique, differsFrom): its other interfaces as edited
	check?: (v: FormValues, siblings: FormValues[]) => FormErrors;
}

// A kind of device in the devices' type choice, with its own fields (the
// devices.type slot: device-slot.ts checks a package's). What it's built on
// is the slot's: one device (`ifname`), several (`ports`) or none.
export interface DeviceType {
	type: string;
	label: string;
	on: 'none' | 'base' | 'ports';
	fields: Field<InterfacesContext>[]; // its own
	summary?: (v: FormValues) => string | undefined; // the closed row's line after its label and what it's on
	builtIn?: true;          // sewr's own (the slot's order puts them first)
	offered?: (ctx?: InterfacesContext) => boolean; // whether the choice offers it (undefined: it's there, or a guard would have hidden it)
	peer?: string;           // an option naming a second device it makes (a veth's other end)
	file?: string;           // a package's: its definition's file
	// checks across its rows (unique, differsFrom): its other devices as
	// edited; moved: whether an edit changes an option
	check?: (v: FormValues, siblings: FormValues[], moved: (option: string) => boolean) => FormErrors;
}

// A VLAN's QoS map entry as netifd reads it (sscanf "%u:%u"): from:to, the
// VLAN priority 0 to 7 on its side (the kernel keeps only its last 3 bits)
const qosMap = (way: 'ingress' | 'egress'): Validator => s => {
	const m = /^(\d{1,10}):(\d{1,10})$/.exec(s);
	const vlan = m && (way === 'ingress' ? +m[1] : +m[2]), other = m && (way === 'ingress' ? +m[2] : +m[1]);
	return m && vlan! <= 7 && other! <= 0xffffffff ? undefined
		: way === 'ingress' ? t('sewr.core.interfaces.not_an_ingress_qos_entry', 'A VLAN priority 0 to 7, a colon and a priority, e.g. 3:5')
			: t('sewr.core.interfaces.not_an_egress_qos_entry', 'A priority, a colon and a VLAN priority 0 to 7, e.g. 5:3');
};

// one entry per priority it maps from (netifd's later entry wins)
const qosTwice = (v: FormValues, moved: (o: string) => boolean): FormErrors => {
	const errors: FormErrors = {};
	for (const o of ['ingress_qos_mapping', 'egress_qos_mapping']) {
		if (!moved(o)) continue;
		const from = uciList(v[o]).map(e => e.split(':')[0].replace(/^0+(?=\d)/, ''));
		const twice = from.find((f, i) => from.indexOf(f) !== i);
		if (twice !== undefined) errors[o] = protect('error', t('sewr.core.interfaces.qos_twice', 'Priority {priority} is mapped twice', { priority: twice }));
	}
	return errors;
};

const VLAN = (type: string, label: string): DeviceType => ({
	type, label, on: 'base', builtIn: true,
	// the kernel's: 8021q (both kinds), built in on a default image
	offered: ctx => ctx?.vlan !== false,
	summary: v => (text(v.vid) ? `VLAN ${shownText(text(v.vid))}` : undefined),
	check: (v, siblings, moved): FormErrors => ({
		...qosTwice(v, moved),
		...((moved('ifname') || moved('vid')) && siblings.some(s => text(s.ifname) === text(v.ifname) && text(s.vid) === text(v.vid)) ? { vid: t('sewr.core.interfaces.another_device_on_has_this', 'Another device on {device} has this VLAN', { device: shownText(text(v.ifname)) }) } : {}),
	}),
	// (fixed: the same name mustn't come to mean another VLAN; as LuCI)
	fields: [
		{ option: 'vid', label: t('sewr.core.interfaces.vlan_id', 'VLAN ID'), type: 'number', required: true, fixed: true, min: 1, max: 4094, placeholder: '10' },
		{
			option: 'ingress_qos_mapping', label: t('sewr.core.interfaces.ingress_qos_mapping', 'Incoming priority map'), type: 'list', validate: qosMap('ingress'), placeholder: '3:5',
			help: aside('explain', t('sewr.core.interfaces.explain.ingress_qos_help', 'A frame\'s VLAN priority (0 to 7), a colon and the priority the router gives the packet')),
		},
		{
			option: 'egress_qos_mapping', label: t('sewr.core.interfaces.egress_qos_mapping', 'Outgoing priority map'), type: 'list', validate: qosMap('egress'), placeholder: '5:3',
			help: aside('explain', t('sewr.core.interfaces.explain.egress_qos_help', 'A packet\'s priority in the router, a colon and the VLAN priority (0 to 7) its frame goes out with')),
		},
	],
});

// sewr's own (rule 8: what a default image has); bridge has its section, so
// it's no choice here, but a package can't take the type
export const builtInDevices: DeviceType[] = perLocaleList((): DeviceType[] => ([
	{ type: 'bridge', label: t('sewr.core.interfaces.bridge_label', 'Bridge'), on: 'ports', builtIn: true, offered: () => false, fields: [] },
	VLAN('8021q', 'VLAN (802.1q)'),
	VLAN('8021ad', t('sewr.core.interfaces.vlan_802_1ad', 'VLAN (802.1ad)')),
]));

export const deviceTypeChoices = (ctx: InterfacesContext | undefined, types: DeviceType[], own?: string): Choice[] =>
	types.filter(tv => tv.type === own || tv.offered?.(ctx) !== false).map((tv): Choice => [tv.type, tv.label]);

const is = (...protos: string[]) => ({ proto: protos });

const STATIC: Protocol = perLocale((): Protocol => ({
	proto: 'static', label: t('sewr.core.interfaces.static_address', 'Static address'), device: 'needs', peer: false, builtIn: true,
	// netifd's own: no handler script
	offered: () => true,
	summary: v => [...uciList(v.ipaddr), ...uciList(v.ip6addr)].join(', '),
	fields: [
		{
			option: 'ipaddr', label: t('sewr.core.interfaces.ipv4_addresses', 'IPv4 addresses'), type: 'list', required: true, validate: ipv4Address, placeholder: '192.168.1.1/24',
			help: aside('explain', t('sewr.core.interfaces.explain.the_router_s_address_with', 'The router\'s address with the subnet\'s prefix, e.g. 192.168.1.1/24')),
		},
		{
			option: 'netmask', label: t('sewr.core.common.netmask', 'Netmask'), type: 'text', validate: 'netmask', placeholder: '255.255.255.0', clearWhenHidden: true,
			depends: { ipaddr: v => uciList(v).some(a => !a.includes('/')) }, help: aside('explain', t('sewr.core.interfaces.explain.for_an_address_without_prefix', 'For an address without /prefix')),
		},
		{
			option: 'gateway', label: t('sewr.core.common.gateway', 'Gateway'), type: 'text', validate: 'ipv4',
			help: aside('explain', t('sewr.core.interfaces.explain.only_where_another_router_leads', 'Only where another router leads on (a static WAN); empty on a LAN')),
		},
		{
			option: 'ip6addr', label: t('sewr.core.interfaces.ipv6_addresses', 'IPv6 addresses'), type: 'list', validate: ipv6Address, placeholder: '2001:db8::1/64',
			help: aside('explain', t('sewr.core.interfaces.explain.fixed_ones_with_the_prefix', 'Fixed ones, with the prefix length. A LAN doesn\'t need any: it gets its addresses from the prefixes (IPv6 assignment below)')),
		},
		{
			option: 'ip6gw', label: t('sewr.core.interfaces.ipv6_gateway', 'IPv6 gateway'), type: 'text', validate: 'ipv6',
			help: aside('explain', t('sewr.core.interfaces.explain.only_on_a_static_ipv6', 'Only on a static IPv6 uplink; empty on a LAN')),
		},
	],
}));

// sewr's own protocols (rule 8 of docs/extensions.md: netifd's and the
// default packages'), in the choice's order
export const builtInProtocols: Protocol[] = perLocaleList((): Protocol[] => ([
	STATIC,
	{
		proto: 'dhcp', label: t('sewr.core.interfaces.dhcp_client', 'DHCP client'), device: 'needs', peer: true, builtIn: true,
		fields: [{ option: 'hostname', label: t('sewr.core.interfaces.host_name_to_send', 'Host name to send'), type: 'text', validate: sentHostname, placeholder: t('sewr.core.interfaces.the_router_s', 'the router\'s'), help: aside('hint', t('sewr.core.interfaces.hint.sends_none', '* sends none')) }],
	},
	{
		proto: 'dhcpv6', label: t('sewr.core.interfaces.dhcpv6_client', 'DHCPv6 client'), device: 'needs', peer: true, builtIn: true,
		fields: [
			{
				option: 'reqaddress', label: t('sewr.core.interfaces.ask_for_an_ipv6_address', 'Ask for an IPv6 address'), type: 'select', default: 'try',
				choices: [['try', t('sewr.core.interfaces.if_one_is_offered', 'If one is offered')], ['force', t('sewr.core.interfaces.always_fail_without', 'Always (fail without)')], ['none', t('sewr.core.common.choice_no', 'No')]],
			},
			{
				option: 'reqprefix', label: t('sewr.core.interfaces.ask_for_an_ipv6_prefix', 'Ask for an IPv6 prefix'), type: 'select', default: 'auto',
				choices: [['auto', t('sewr.core.common.automatic', 'Automatic')], ['no', t('sewr.core.common.choice_no', 'No')], ...['48', '52', '56', '60', '64'].map((p): Choice => [p, `/${p}`])],
				help: aside('explain', t('sewr.core.interfaces.explain.for_the_lan_s_ipv6', 'For the LAN\'s IPv6 addresses')),
			},
		],
	},
	{
		proto: 'pppoe', label: 'PPPoE', device: 'needs', peer: true, builtIn: true,
		fields: [
			{ option: 'username', label: t('sewr.core.interfaces.user_name', 'User name'), type: 'text' },
			{ option: 'password', label: t('sewr.core.common.password', 'Password'), type: 'text', secret: true, raw: true },
			{ option: 'service', label: t('sewr.core.interfaces.service_name', 'Service name'), type: 'text', placeholder: t('sewr.core.common.placeholder_any', 'any'), help: aside('explain', t('sewr.core.interfaces.explain.only_if_the_provider_gives', 'Only if the provider gives one')) },
			{ option: 'ac', label: t('sewr.core.interfaces.access_concentrator', 'Access concentrator'), type: 'text', placeholder: t('sewr.core.common.placeholder_any', 'any'), help: aside('explain', t('sewr.core.interfaces.explain.only_if_the_provider_gives', 'Only if the provider gives one')) },
		],
	},
	{ proto: 'none', label: t('sewr.core.interfaces.unmanaged_no_address', 'Unmanaged (no address)'), device: 'needs', peer: false, builtIn: true, offered: () => true, fields: [] },
]));

// The protocols this router can run, of those given: those netifd has a
// handler for, or every one when it doesn't answer (but a protocol's own
// rule: static, none).
export function protoChoices(ctx?: InterfacesContext, protocols: Protocol[] = builtInProtocols): Choice[] {
	return protocols.filter(p => (p.offered ? p.offered(ctx) : !ctx?.protos || ctx.protos.includes(p.proto))).map((p): Choice => [p.proto, p.label]);
}

const bridgeName = (r: RowRef) => text(r.values.name);
type Sections = { section(id: string): RowRef[] };
// the bridges and devices, as edited: what has ports and what's named
const made = (ctx: Sections) => [...ctx.section('bridges'), ...ctx.section('devices')];
// of those, the one with a port (other than skip)
const bridgeOf = (holders: RowRef[], port: string, skip?: RowRef) => holders.find(b => b !== skip && uciList(b.values.ports).includes(port));
// A device with what it stands on, as edited: a row's base and (ports) its
// ports, a VLAN no row names its device (eth0.2: eth0); nothing past stop.
function underneath(rows: RowRef[], start: string, o: { ports?: boolean; stop?: RowRef } = {}): Set<string> {
	const seen = new Set<string>();
	const todo = [start];
	while (todo.length) {
		const d = todo.pop()!;
		if (!d || seen.has(d)) continue;
		seen.add(d);
		const r = rows.find(x => bridgeName(x) === d);
		if (r && r !== o.stop) todo.push(text(r.values.ifname), ...(o.ports !== false ? uciList(r.values.ports) : []));
		else if (!r) todo.push(/\.\d+$/.test(d) ? d.replace(/\.\d+$/, '') : '');
	}
	return seen;
}

// the devices an interface can run on: the bridges and devices (as edited),
// and the ports netifd has
const deviceChoices = (types: DeviceType[]) => (ctx: Sections & { context?: InterfacesContext }): Choice[] => {
	const bridges = ctx.section('bridges');
	const devices = ctx.section('devices');
	const names = made(ctx).map(bridgeName).filter(Boolean);
	return [
		...bridges.map(bridgeName).filter(Boolean).flatMap((b): Choice[] => [[b, t('sewr.core.interfaces.bridge', '{name} (bridge)', { name: b })],
			// its VLANs (netifd's br-lan.10 for bridge VLAN 10)
			...ctx.section('vlans').filter(v => text(v.values.device) === b && text(v.values.vlan))
				.map((v): Choice => [`${b}.${text(v.values.vlan)}`, t('sewr.core.interfaces.bridge_vlan', '{device} (VLAN {vlan} of {bridge})', { device: `${b}.${text(v.values.vlan)}`, vlan: text(v.values.vlan), bridge: b })])]),
		...devices.filter(d => bridgeName(d)).map((d): Choice => {
			const tv = text(d.values.type);
			return [bridgeName(d), `${bridgeName(d)} (${types.find(x => x.type === tv)?.label ?? (shownText(tv) || t('sewr.core.interfaces.device_type_unset', 'device'))})`];
		}),
		...(ctx.context?.ports ?? []).filter(p => !names.includes(p)).map((p): Choice => {
			const b = bridgeOf(made(ctx), p);
			return [p, b ? t('sewr.core.interfaces.a_port_of', '{port} (a port of {bridge})', { port: p, bridge: bridgeName(b) }) : p];
		}),
	];
};

// the devices one can be built on: not itself; those it can have as a
// port: no bridge either
type Row = Sections & { values: FormValues; context?: InterfacesContext };
const baseChoices = (types: DeviceType[]) => (ctx: Row): Choice[] => deviceChoices(types)(ctx).filter(([d]) => !underneath(made(ctx), d).has(text(ctx.values.name)));
const portChoices = (types: DeviceType[]) => (ctx: Row): Choice[] => {
	const bridges = ctx.section('bridges').map(bridgeName);
	// (nor a bridge's VLAN: that's the bridge's own)
	const vlans = ctx.section('vlans').map(v => `${text(v.values.device)}.${text(v.values.vlan)}`);
	return baseChoices(types)(ctx).filter(([d]) => !bridges.includes(d) && !vlans.includes(d)).map(([d]): Choice => {
		const named = ctx.section('devices').find(x => bridgeName(x) === d);
		return [d, named ? t('sewr.core.interfaces.device', '{name} (device)', { name: d }) : d];
	});
};

// an interface's closed row: its protocol (and what that says), device, zones, IPv6, boot
const interfaceSummary = (protocols: Protocol[]) => (v: FormValues, ctx?: InterfacesContext, name?: string): string | undefined => {
	const proto = text(v.proto);
	const p = protocols.find(x => x.proto === proto);
	const zones = name ? ctx?.zones[name] : undefined;
	return [
		p?.label ?? (proto ? shownText(proto) : t('sewr.core.interfaces.no_protocol', 'no protocol')),
		p?.summary?.(v) ?? '',
		shownText(text(v.device)),
		zones?.length ? t('sewr.core.interfaces.summary_zone', 'zone {zones}', { zones: zones.map(shownText).join(', ') }) : '',
		text(v.ip6assign) ? t('sewr.core.interfaces.summary_ip6assign', 'IPv6 /{length}', { length: shownText(text(v.ip6assign)) }) : '',
		v.auto === '0' ? t('sewr.core.interfaces.not_at_boot', 'not at boot') : '',
	].filter(Boolean).join(' · ');
};

// whether an edit changes an option (a new row: all of them)
const moves = (ctx: CheckContext) => (o: string) => !ctx.changed || o in ctx.changed;

// A static interface's addresses: an address without a prefix needs the
// netmask; no subnet another enabled static interface has (as edited); the
// gateway not its own address. A device that's a bridge's port is the
// bridge's. A protocol no definition gives (known: those that are) keeps
// its options here, so it's switched in LuCI, which removes them.
const checkInterface = (known: string[]) => (v: FormValues, ctx: CheckContext<InterfacesContext>): FormErrors => {
	const errors: FormErrors = {};
	const moved = moves(ctx);
	const proto = text(v.proto);
	if (ctx.before && moved('proto') && !known.includes(text(ctx.before.proto)))
		errors.proto = t('sewr.core.interfaces.sewr_doesn_t_know_the', 'sewr doesn\'t know the settings of {protocol}: switch it in LuCI, which removes them', { protocol: text(ctx.before.proto) || t('sewr.core.interfaces.this_protocol', 'this protocol') });
	if (proto === 'static' && (moved('ipaddr') || moved('netmask') || moved('proto') || moved('auto'))) {
		const addrs = uciList(v.ipaddr);
		if (addrs.some(a => !a.includes('/')) && !text(v.netmask)) errors.netmask = t('sewr.core.interfaces.needed_for_an_address_without', 'Needed for an address without /prefix');
		const mine = comesUp(v) ? staticSubnets(v) : [];
		const me = ctx.section('interfaces')[ctx.index];
		for (const other of ctx.section('interfaces')) {
			if (other.key === me?.key || !comesUp(other.values)) continue;
			const hit = staticSubnets(other.values).find(o => mine.some(m => overlaps(m, o)));
			if (hit) {
				errors.ipaddr = t('sewr.core.interfaces.overlaps', 'Overlaps {interface} ({subnet})', { interface: other.name ?? (text(other.values[NAME]) || t('sewr.core.interfaces.another_interface', 'another interface')), subnet: subnetText(hit) });
				break;
			}
		}
	}
	const gw = text(v.gateway);
	if (proto === 'static' && gw && (moved('gateway') || moved('ipaddr')) && uciList(v.ipaddr).some(a => a.split('/')[0] === gw))
		errors.gateway = t('sewr.core.interfaces.that_s_this_interface_s', 'That\'s this interface\'s own address');
	const gw6 = text(v.ip6gw);
	if (proto === 'static' && gw6 && (moved('ip6gw') || moved('ip6addr')) && uciList(v.ip6addr).some(a => a.split('/')[0].toLowerCase() === gw6.toLowerCase()))
		errors.ip6gw = t('sewr.core.interfaces.that_s_this_interface_s', 'That\'s this interface\'s own address');
	const device = text(v.device);
	if (device && moved('device')) {
		const b = bridgeOf(made(ctx), device);
		if (b) errors.device = t('sewr.core.interfaces.is_a_port_of_use', '{device} is a port of {bridge}: use {bridge}', { device, bridge: bridgeName(b) });
		// (a VLAN on a bridge's port can work; on a bond's, the bond has the port)
		else for (const d of underneath(ctx.section('devices'), device, { ports: false })) {
			const h = bridgeOf(ctx.section('devices'), d);
			if (h) errors.device = t('sewr.core.interfaces.is_a_port_of', '{device} is a port of {bridge}', { device: d, bridge: bridgeName(h) });
		}
	}
	return errors;
};

// A gateway outside the interface's subnets: netifd passes it on, but
// the kernel adds no route through an address it can't reach on the link
// (LuCI takes it too). A routing table rt_tables doesn't name (when the
// router said which it has). IPv6 assignment: a length the ULA prefix can't give,
// a hint outside it or with bits the length drops, another interface's
// hint for the same length (netifd gives one of them another part).
function hintInterface(v: FormValues, ctx: CheckContext<InterfacesContext>): FormErrors {
	const hints: FormErrors = {};
	const gw = text(v.gateway), moved = moves(ctx);
	if (text(v.proto) === 'static' && isIPv4(gw) && (moved('gateway') || moved('ipaddr') || moved('netmask'))) {
		const nets = staticSubnets(v);
		if (nets.length && !nets.some(n => ipNum(gw) - n.network >= 0 && ipNum(gw) - n.network < subnetSize(n)))
			hints.gateway = t('sewr.core.interfaces.not_in_the_router_can', 'Not in {subnets}: the router can\'t reach it directly, so no route goes through it (unless a static route leads there)', { subnets: formatList(nets.map(subnetText), 'disjunction') });
	}
	// (netifd logs it and keeps the routes in main)
	for (const o of ['ip4table', 'ip6table'])
		if (moved(o) && unknownTable(text(v[o]), ctx.context))
			hints[o] = t('sewr.core.interfaces.no_such_table', 'There\'s no table {table} in /etc/iproute2/rt_tables: netifd ignores it and keeps the routes in main', { table: text(v[o]) });
	const length = text(v.ip6assign);
	if (!/^\d+$/.test(length) || !(moved('ip6assign') || moved('ip6hint') || moved('ip6class'))) return hints;
	const n = Number(length);
	const ula = parsePrefix6(text(ctx.section('globals')[0]?.values.ula_prefix));
	const classes = uciList(v.ip6class);
	const fromUla = ula && (!classes.length || classes.includes('local'));
	if (fromUla && n < ula.length) hints.ip6assign = t('sewr.core.interfaces.the_ula_prefix_is_a', 'The ULA prefix is a /{length}: it has no /{assign_length} to give', { length: ula.length, assign_length: n });
	const hint = text(v.ip6hint);
	if (!/^(0x)?[0-9a-fA-F]{1,8}$/.test(hint)) return hints;
	const id = parseInt(hint, 16);
	const dropped = 64 - n;
	if (dropped > 0 && id % 2 ** dropped) hints.ip6hint = t('sewr.core.interfaces.a_drops_its_last_bits', 'A /{length} drops its last {dropped} bits: it\'s {hint} then', { length: n, dropped, hint: (id - (id % 2 ** dropped)).toString(16) });
	else if (fromUla && !hints.ip6assign && id >= 2 ** (64 - ula.length))
		hints.ip6hint = t('sewr.core.interfaces.more_than_the_ula_prefix', 'More than the ULA prefix (/{length}) has: at most {max}', { length: ula.length, max: (2 ** (64 - ula.length) - 1).toString(16) });
	if (!hints.ip6hint) {
		// the parts as subnet IDs in the /64s: [start, end)
		const part = (len: number, h: number) => [h - (h % 2 ** (64 - len)), h - (h % 2 ** (64 - len)) + 2 ** (64 - len)];
		const [a, b] = part(n, id);
		const me = ctx.section('interfaces')[ctx.index];
		const other = ctx.section('interfaces').find(o => {
			const len = text(o.values.ip6assign), h = text(o.values.ip6hint);
			if (o.key === me?.key || !comesUp(o.values) || !/^\d+$/.test(len) || Number(len) > 64 || !/^(0x)?[0-9a-fA-F]{1,8}$/.test(h)) return false;
			const [c, d] = part(Number(len), parseInt(h, 16));
			return a < d && c < b;
		});
		if (other) hints.ip6hint = t('sewr.core.interfaces.overlaps_the_part_asks_for', 'Overlaps the part {interface} asks for: netifd gives one of them another part', { interface: ifaceLabel(other) });
	}
	return hints;
}

function checkName(name: string, ctx: CheckContext<InterfacesContext>): string | undefined {
	if (name.length > 15) return t('sewr.core.interfaces.at_most_15_characters', 'At most 15 characters');
	if (name === 'loopback') return t('sewr.core.interfaces.loopback_is_the_router_s', 'loopback is the router\'s own interface');
	if (ctx.context?.names.includes(name)) return t('sewr.core.interfaces.is_already_a_section_of', '{name} is already a section of the network settings', { name });
	return undefined;
}

// what removing an interface leaves naming it (LuCI removes those too)
export function removeNote(name: string, ctx?: InterfacesContext): string | undefined {
	const refs = ctx?.refs[name];
	if (!refs?.length) return undefined;
	return t('sewr.core.interfaces.still_named_by_those_stay', 'Still named by {refs}. Those stay as they are: change them on their pages, or they refer to an interface that isn\'t there.', { refs: refs.join(', ') });
}

const ifaceLabel = (r: RowRef) => r.name ?? (text(r.values[NAME]) || t('sewr.core.interfaces.a_new_interface', 'a new interface'));

// A bridge or device can't go while something runs on it or on its peer: an
// interface (as edited) on it or one of its VLANs (br-lan.1), a device built
// on it or holding it as a port, or bridge VLAN settings of it.
function usersOf(names: string[], name: string, ctx: CheckContext<InterfacesContext>): string[] {
	const on = (device: string) => names.some(n => onBridge(device, n));
	return [
		...ctx.section('interfaces').filter(i => on(text(i.values.device))).map(i => t('sewr.core.interfaces.user_interface', 'interface {interface}', { interface: ifaceLabel(i) })),
		...ctx.section('devices').filter(d => bridgeName(d) !== name && on(text(d.values.ifname))).map(d => t('sewr.core.interfaces.user_device', 'device {device}', { device: bridgeName(d) || d.name })),
		...made(ctx).filter(d => bridgeName(d) !== name && uciList(d.values.ports).some(p => names.includes(p))).map(d => t('sewr.core.interfaces.its_port', '{bridge}, its port', { bridge: bridgeName(d) })),
		...ctx.section('vlans').filter(v => names.includes(text(v.values.device))).map(v => t('sewr.core.interfaces.its_vlan', 'its VLAN {vlan}', { vlan: text(v.values.vlan) || '?' })),
		...Object.entries(ctx.context?.devices ?? {}).filter(([d]) => on(d)).flatMap(([, what]) => what),
	];
}

const checkRemoveBridge = (types: DeviceType[]) => (_section: string, values: FormValues, ctx: CheckContext<InterfacesContext>): string | undefined => {
	const name = text(values.name);
	if (!name) return undefined;
	const users = usersOf([name, peerOf(types, values)].filter(Boolean), name, ctx);
	return users.length
		? ctx.section('vlans').some(v => [name, peerOf(types, values)].includes(text(v.values.device)))
			? t('sewr.core.interfaces.in_use_vlans', '{count, plural, one {Can\'t be removed: {users} runs on {name}. Give it another device first (or remove the VLANs).} other {Can\'t be removed: {users} run on {name}. Give them another device first (or remove the VLANs).}}', { count: users.length, users: formatList(users, 'unit'), name })
			: t('sewr.core.interfaces.in_use', '{count, plural, one {Can\'t be removed: {users} runs on {name}. Give it another device first.} other {Can\'t be removed: {users} run on {name}. Give them another device first.}}', { count: users.length, users: formatList(users, 'unit'), name })
		: undefined;
};

// the second device a row makes, if its type has one
const peerOf = (types: DeviceType[], v: FormValues) => {
	const p = types.find(tv => tv.type === text(v.type))?.peer;
	return p ? text(v[p]) : '';
};

// A new bridge's or device's name: one no other of them or port has (an
// existing one's is fixed: other devices and settings name it in ways this
// page doesn't follow), and no peer's. Its ports: in no other of them, and
// no interface's own device (what stands on it isn't among its choices). Of a device (a bond):
// nor under an interface or a holder through a chain (a bridge's ports are
// left at that: a VLAN on a bridge's port can work). Only what an edit
// changes: what's already so stays, and refuses no Save.
function checkPorts(v: FormValues, ctx: CheckContext<InterfacesContext>, me: RowRef | undefined, types: DeviceType[], chains: boolean): FormErrors {
	const errors: FormErrors = {};
	const name = text(v.name);
	const holders = made(ctx);
	const ifaces = ctx.section('interfaces');
	const others = holders.filter(b => b !== me);
	const nameError = (n: string) => {
		const other = others.find(b => bridgeName(b) === n);
		if (other) return t('sewr.core.interfaces.another_is_called', '{type, select, bridge {Another bridge is called {name}} other {Another device is called {name}}}', { type: other.values.type === 'bridge' ? 'bridge' : 'device', name: n });
		if (others.some(b => peerOf(types, b.values) === n)) return t('sewr.core.interfaces.another_device_has_the_peer', 'Another device has the peer {peer}', { peer: n });
		// (netifd would apply that typeless section to the new device: a bridge loses its ports)
		if (ctx.section('ports').some(r => text(r.values.name) === n)) return t('sewr.core.interfaces.has_port_settings', '{name} has port settings below: remove them first, or the new device would take them', { name: n });
		return ctx.context?.ports?.includes(n) ? t('sewr.core.interfaces.is_a_port', '{name} is a port', { name: n }) : undefined;
	};
	if (!ctx.before && name) {
		const e = nameError(name);
		if (e) errors.name = e;
	}
	const peerOption = types.find(tv => tv.type === text(v.type))?.peer;
	const peer = peerOption ? text(v[peerOption]) : '';
	if (peerOption && moves(ctx)(peerOption)) {
		// the name a saved peer goes by, as what runs on it has it
		const old = text(ctx.before?.[peerOption]);
		const users = old && old !== peer ? usersOf([old], name, ctx) : [];
		const e = users.length ? t('sewr.core.interfaces.cant_be_changed_run', '{count, plural, one {Can\'t be changed: {users} runs on {name}} other {Can\'t be changed: {users} run on {name}}}', { count: users.length, users: users.join(', '), name: old })
			: peer ? nameError(peer) : undefined;
		if (e) errors[peerOption] = e;
	}
	const had = uciList(ctx.before?.ports);
	for (const p of uciList(v.ports)) {
		if (had.includes(p)) continue;
		const b = bridgeOf(holders, p, me);
		const i = ifaces.find(x => text(x.values.device) === p);
		const through = chains ? ifaces.find(x => underneath(holders, text(x.values.device), { stop: me }).has(p)) : undefined;
		const held = chains ? others.find(h => uciList(h.values.ports).some(q => underneath(holders, q, { stop: me }).has(p))) : undefined;
		if (b) errors.ports = t('sewr.core.interfaces.is_already_in', '{port} is already in {bridge}', { port: p, bridge: bridgeName(b) });
		else if (i) errors.ports = t('sewr.core.interfaces.uses_directly', '{interface} uses {port} directly', { interface: ifaceLabel(i), port: p });
		else if (through) errors.ports = t('sewr.core.interfaces.uses_through', '{interface} uses {port} through {device}', { interface: ifaceLabel(through), port: p, device: text(through.values.device) });
		else if (held) errors.ports = t('sewr.core.interfaces.is_under', '{port} is under {bridge}', { port: p, bridge: bridgeName(held) });
		if (errors.ports) break;
	}
	return errors;
}

const checkBridge = (types: DeviceType[]) => (v: FormValues, ctx: CheckContext<InterfacesContext>) => checkPorts(v, ctx, ctx.section('bridges')[ctx.index], types, false);

// A device: as a bridge, with its type's checks against its other devices.
const checkDevice = (types: DeviceType[]) => (v: FormValues, ctx: CheckContext<InterfacesContext>): FormErrors => {
	const tv = types.find(x => x.type === text(v.type));
	return { ...tv?.check?.(v, ctx.rows.filter((x, k) => k !== ctx.index && text(x.type) === tv.type), moves(ctx)), ...checkPorts(v, ctx, ctx.section('devices')[ctx.index], types, true) };
};

// a device's closed row: its type, what it's on, what its type says; one of
// a type no definition gives keeps what it has here
const deviceSummary = (types: DeviceType[]) => (v: FormValues): string | undefined => {
	const tv = types.find(x => x.type === text(v.type));
	if (!tv) return text(v.type) ? t('sewr.core.interfaces.set_up_in_luci', '{type}, set up in LuCI', { type: shownText(text(v.type)) }) : undefined;
	return [tv.label, tv.on === 'base' ? t('sewr.core.interfaces.summary_on_device', 'on {device}', { device: shownText(text(v.ifname)) || '?' }) : tv.on === 'ports' ? uciList(v.ports).map(shownText).join(', ') || t('sewr.core.interfaces.no_ports', 'no ports') : '', tv.summary?.(v) ?? ''].filter(Boolean).join(' · ');
};

function bridgeSummary(v: FormValues, ctx?: InterfacesContext): string | undefined {
	const vlans = ctx?.vlans[text(v.name)] ?? [];
	return [
		uciList(v.ports).join(', ') || t('sewr.core.interfaces.no_ports', 'no ports'),
		filtering(v.vlan_filtering, vlans.length > 0) ? (vlans.length ? t('sewr.core.interfaces.vlan_filtering_vlans', 'VLAN filtering (VLAN {vlans})', { vlans: vlans.join(', ') }) : t('sewr.core.interfaces.vlan_filtering', 'VLAN filtering')) : '',
	].filter(Boolean).join(' · ');
}

// whether a bridge filters VLANs: as set, else (netifd) when it has VLANs
const filtering = (option: UciValue | undefined, vlans: boolean) => (text(option) === '' ? vlans : text(option) === '1');

// --- bridge VLANs (bridge-vlan sections), in their bridge's row, as LuCI's
// device dialog has them: an ID unique on the bridge, the router in it or
// not (local), each port not a member, untagged or tagged, and a port's
// primary VLAN (PVID: where its untagged frames go) in one VLAN at most

const vlanBridge = (ctx: Sections, v: FormValues) => ctx.section('bridges').find(b => bridgeName(b) === text(v.device));

// a port's four ways, as choices: one of them at most (exclusive by port)
const vlanPortChoices = (ctx: Row): Choice[] => uciList(vlanBridge(ctx, ctx.values)?.values.ports).flatMap((p): Choice[] => [
	[p, t('sewr.core.interfaces.untagged', '{port}: untagged', { port: p })], [`${p}:*`, t('sewr.core.interfaces.untagged_its_primary_vlan', '{port}: untagged, its primary VLAN', { port: p })], [`${p}:t`, t('sewr.core.interfaces.tagged', '{port}: tagged', { port: p })], [`${p}:t*`, t('sewr.core.interfaces.tagged_its_primary_vlan', '{port}: tagged, its primary VLAN', { port: p })],
]);
const portOf = (spec: string) => parseVlanPort(spec)?.port ?? spec;

function checkVlan(v: FormValues, ctx: CheckContext<InterfacesContext>): FormErrors {
	const errors: FormErrors = {};
	const moved = moves(ctx);
	const me = ctx.section('vlans')[ctx.index];
	const others = ctx.section('vlans').filter(o => o.key !== me?.key && text(o.values.device) === text(v.device));
	if ((moved('vlan') || moved('device')) && others.some(o => text(o.values.vlan) === text(v.vlan))) errors.vlan = t('sewr.core.interfaces.has_another_vlan', '{device} has another VLAN {vlan}', { device: text(v.device), vlan: text(v.vlan) });
	if (moved('ports') || moved('device')) {
		const had = new Set(uciList(ctx.before?.ports));
		const ports = uciList(vlanBridge(ctx, v)?.values.ports);
		for (const spec of uciList(v.ports)) {
			const p = parseVlanPort(spec);
			if (!p || had.has(spec)) continue;
			if (!ports.includes(p.port)) {
				errors.ports = t('sewr.core.interfaces.isn_t_a_port_of', '{port} isn\'t a port of {device}', { port: p.port, device: text(v.device) });
				break;
			}
			const twice = p.pvid ? others.find(o => uciList(o.values.ports).some(x => parseVlanPort(x)?.port === p.port && parseVlanPort(x)?.pvid)) : undefined;
			if (twice) {
				errors.ports = t('sewr.core.interfaces.s_primary_vlan_is_already', '{port}\'s primary VLAN is {vlan} already: a port has one', { port: p.port, vlan: text(twice.values.vlan) });
				break;
			}
		}
	}
	return errors;
}

// what netifd does with them: nothing while the bridge's filtering is off
function hintVlan(v: FormValues, ctx: CheckContext<InterfacesContext>): FormErrors {
	const b = vlanBridge(ctx, v);
	return b && text(b.values.vlan_filtering) === '0' ? { vlan: t('sewr.core.interfaces.vlan_filtering_is_off_on', 'VLAN filtering is off on {bridge}: its VLANs do nothing until it\'s on', { bridge: bridgeName(b) }) } : {};
}

function vlanSection(): RepeatedSection<InterfacesContext> {
	return {
		id: 'vlans',
		title: t('sewr.core.interfaces.vlans_title', 'VLANs'),
		help: aside('explain', t('sewr.core.interfaces.explain.which_ports_carry_each_vlan', 'Which ports carry each VLAN, tagged or untagged (with VLAN filtering). An interface uses VLAN 10 of br-lan as the device br-lan.10.')),
		type: 'bridge-vlan',
		rowTitle: v => (text(v.vlan) ? `VLAN ${shownText(text(v.vlan))}` : t('sewr.core.interfaces.new_vlan', 'New VLAN')),
		summary: v => [uciList(v.ports).map(shownText).join(', ') || t('sewr.core.interfaces.no_ports', 'no ports'), v.local === '0' ? t('sewr.core.interfaces.not_the_router_s', 'not the router\'s') : ''].filter(Boolean).join(' · '),
		add: { label: t('sewr.core.interfaces.add_a_vlan', 'Add a VLAN') },
		remove: true,
		empty: t('sewr.core.interfaces.no_vlans_the_bridge_passes', 'No VLANs: the bridge passes every frame as it is.'),
		check: checkVlan,
		hint: hintVlan,
		parent: {
			section: 'bridges',
			of: (v, parent) => !!bridgeName(parent) && text(v.device) === bridgeName(parent),
			add: parent => (parent.name === undefined ? t('sewr.core.interfaces.vlans_can_be_added_once', 'VLANs can be added once the bridge is saved') : { device: bridgeName(parent) }),
		},
		fields: [
			{ option: 'device', label: t('sewr.core.interfaces.bridge_label', 'Bridge'), type: 'text', hidden: true },
			{ option: 'vlan', label: t('sewr.core.interfaces.vlan_id', 'VLAN ID'), type: 'number', required: true, min: 1, max: 4094, placeholder: '10' },
			{
				option: 'ports', label: t('sewr.core.interfaces.ports', 'Ports'), type: 'list', validate: vlanPort, choices: vlanPortChoices, exclusive: portOf,
				help: aside('explain', t('sewr.core.interfaces.explain.untagged_frames_leave_without_a', 'Untagged: frames leave without a VLAN tag (a computer). Tagged: with it (another switch). A port\'s primary VLAN takes its untagged frames in; a port has one')),
			},
			{ option: 'local', label: t('sewr.core.interfaces.the_router_is_in_it', 'The router is in it'), type: 'flag', default: '1', help: aside('explain', t('sewr.core.interfaces.explain.off_the_bridge_only_switches', 'Off: the bridge only switches it between ports, for no interface of the router')) },
		],
	};
}

// an option with a value
const isSet = (v: UciValue) => uciList(v).length > 0;

// protocols that can get IPv6 prefixes, where no definition says: DHCPv6,
// PPP and mobile uplinks (with DHCPv6 on top), tunnels to an IPv6 provider
const PREFIXED = ['dhcpv6', 'pppoe', 'pppoa', 'ppp', '3g', 'qmi', 'mbim', 'ncm', '6in4', '6rd', '6to4', 'map'];

// protocols whose handler takes sourcefilter (LuCI's has_sourcefilter):
// DHCPv6, PPP and mobile uplinks
const SOURCE_FILTERED = ['dhcpv6', 'ppp', 'pppoe', 'pppoa', 'pptp', '3g', 'qmi', 'mbim', 'ncm', 'directip', 'modemmanager'];

// netifd reads these as an int
const S32 = 2147483647;

// whether a protocol gets prefixes: its own word, else PREFIXED
const prefixed = (protocols: Protocol[], proto: string) => protocols.find(p => p.proto === proto)?.prefixes ?? PREFIXED.includes(proto);

// the prefix classes an interface can take its part from: the ULA prefix
// (local), or the prefixes another interface gets (named by it): an uplink
// that can get one, or a static one with prefixes routed to it, as edited
const prefixClasses = (protocols: Protocol[]) => (ctx: { name?: string; values: FormValues; section(id: string): RowRef[]; context?: InterfacesContext }): Choice[] => {
	const me = ctx.name ?? text(ctx.values[NAME]);
	const sources = ctx.section('interfaces').filter(r => {
		const proto = text(r.values.proto);
		return ifaceLabel(r) !== me && (prefixed(protocols, proto) || uciList(r.values.ip6prefix).length > 0);
	});
	const choices: Choice[] = [['local', t('sewr.core.interfaces.local_the_ula_prefix', 'local (the ULA prefix)')], ...sources.map((r): Choice => [ifaceLabel(r), t('sewr.core.interfaces.its_delegated_prefixes', '{interface} (its delegated prefixes)', { interface: ifaceLabel(r) })])];
	// the classes netifd's prefixes have now (a protocol can name its own)
	for (const [c, ifaces] of Object.entries(ctx.context?.classes ?? {}).sort(([a], [b]) => a.localeCompare(b)))
		if (!choices.some(([x]) => x === c)) choices.push([c, t('sewr.core.interfaces.a_prefix_of_now', '{prefix} (a prefix of {ifaces} now)', { prefix: c, ifaces: ifaces.join(', ') })]);
	return choices;
};

// --- port settings: `device` sections without a type, named after a
// device netifd has (an Ethernet or switch port), as LuCI's device dialog
// writes them: its MAC address and MTU, its link, how it behaves as a
// bridge's port and what every device takes. netifd reads a section of
// a bridge's or device's name as that device's, so none is offered.

// the devices a row can be for: netifd's ports, but those a bridge or
// device row makes and those another row has
const portSettingChoices = (ctx: Row & { key?: string }): Choice[] => {
	const own = text(ctx.values.name);
	const made_ = made(ctx).map(bridgeName);
	const taken = ctx.section('ports').map(r => text(r.values.name)).filter(n => n !== own);
	return (ctx.context?.ports ?? []).filter(p => p === own || (!made_.includes(p) && !taken.includes(p))).map((p): Choice => {
		const b = bridgeOf(ctx.section('bridges'), p);
		return [p, b ? t('sewr.core.interfaces.a_port_of', '{port} (a port of {bridge})', { port: p, bridge: bridgeName(b) }) : p];
	});
};

// one row a device; not a bridge's or device's (theirs are in their row)
function checkPortRow(v: FormValues, ctx: CheckContext<InterfacesContext>): FormErrors {
	const name = text(v.name);
	if (!name || !moves(ctx)('name')) return {};
	const me = ctx.section('ports')[ctx.index];
	if (made(ctx).some(r => bridgeName(r) === name)) return { name: t('sewr.core.interfaces.port_settings_in_its_row', '{name}\'s settings are in its own row above', { name }) };
	if (ctx.section('ports').some(r => r.key !== me?.key && text(r.values.name) === name)) return { name: t('sewr.core.interfaces.port_settings_twice', 'Another row has {name}\'s settings', { name }) };
	return {};
}

// a bridge port's settings on a device no bridge (as edited) has: they do
// nothing until one does
function hintPortRow(v: FormValues, ctx: CheckContext<InterfacesContext>): FormErrors {
	const name = text(v.name);
	const hints = hintDeviceOptions(v);
	if (name && setsPortOptions(v) && !bridgeOf(ctx.section('bridges'), name))
		hints.name = t('sewr.core.interfaces.not_a_bridge_port', '{name} is in no bridge: its settings as a bridge\'s port do nothing until it is', { name });
	return hints;
}

const portSummary = (v: FormValues): string | undefined => {
	const shown = ['name', 'macaddr', 'mtu'];
	const more = Object.keys(v).filter(o => !o.startsWith('.') && !shown.includes(o) && uciList(v[o]).length > 0).length;
	return [
		shownText(text(v.macaddr)),
		text(v.mtu) ? `MTU ${shownText(text(v.mtu))}` : '',
		more ? t('sewr.core.interfaces.more_settings', '{count, plural, one {# setting} other {# settings}}', { count: more }) : '',
	].filter(Boolean).join(' · ') || t('sewr.core.interfaces.no_settings', 'nothing set');
};

function portSection(): RepeatedSection<InterfacesContext> {
	return {
		id: 'ports',
		title: t('sewr.core.interfaces.port_settings', 'Port settings'),
		help: aside('explain', t('sewr.core.interfaces.explain.port_settings_help', 'Settings of a port the router has (an Ethernet or switch port): its MAC address and MTU, its link, and how it behaves as a bridge\'s port.')),
		type: 'device',
		filter: s => !str(s.type),
		rowTitle: v => text(v.name) || t('sewr.core.interfaces.new_port_settings', 'New port settings'),
		summary: portSummary,
		add: { label: t('sewr.core.interfaces.add_port_settings', 'Add settings for a port') },
		remove: true,
		empty: t('sewr.core.interfaces.no_port_settings', 'No port settings: each port as the kernel has it.'),
		check: checkPortRow,
		hint: hintPortRow,
		fields: [
			{
				// (one netifd hasn't now can be named: a USB adapter not plugged in)
				option: 'name', label: t('sewr.core.interfaces.port', 'Port'), type: 'text', required: true, validate: deviceName, suggestions: portSettingChoices, placeholder: 'eth1',
				help: aside('explain', t('sewr.core.interfaces.explain.port_name_help', 'A bridge\'s or device\'s own settings are in its row above')),
			},
			{ option: 'macaddr', label: t('sewr.core.interfaces.mac_address', 'MAC address'), type: 'text', validate: 'mac', placeholder: t('sewr.core.common.placeholder_automatic', 'automatic') },
			{ option: 'mtu', label: 'MTU', type: 'number', min: 576, max: 9200, placeholder: t('sewr.core.common.placeholder_automatic', 'automatic') },
			...linkOptions<InterfacesContext>(),
			...portOptions<InterfacesContext>(),
			...deviceOptions<InterfacesContext>(),
		],
	};
}

// --- protocols' child lists (a tunnel's peers)

// A child list's section type: PROTO_INTERFACE, PROTO of a-z and 0-9 (at
// most 16), never switch (the network config's own switch_vlan and
// switch_port), so no two protocols' types meet and none is a built-in one;
// at most 48 characters in all.
const CHILD_TYPE = /^(?=.{1,48}$)([a-z0-9]{1,16})_([A-Za-z0-9_]{1,32})$/;
export const childProto = (type: string): string | undefined => {
	const m = CHILD_TYPE.exec(type);
	return m && m[1] !== 'switch' ? m[1] : undefined;
};
export const childType = (proto: string, iface: string) => `${proto}_${iface}`;

// Every child list's rows, of every protocol: one section, whatever
// protocols the form has (its place stays the same when another comes),
// its rows' fields and checks their protocol's (by the type's PROTO: the
// section's variants), shown in their interface's row while it has that
// protocol (parent), as that protocol's list says (view). A row's type is
// its interface's name: rows are added once the interface is saved. Rows
// of a protocol no definition gives are loaded and never shown or edited;
// they're only deleted, with their interface.
function childSection(protocols: Protocol[]): RepeatedSection<InterfacesContext> {
	const lists = new Map(protocols.flatMap(p => (p.children ? [[p.proto, p.children] as const] : [])));
	const of = (v: FormValues) => lists.get(childProto(text(v[TYPE])) ?? '');
	const ifaceOf = (v: FormValues) => text(v[TYPE]).replace(/^[a-z0-9]+_/, '');
	return {
		id: 'children',
		title: t('sewr.core.interfaces.rows_of_a_protocol', 'Rows of a protocol'), // shown only in an interface's row, as its protocol says (view)
		type: 'child',
		types: tv => childProto(tv) !== undefined,
		rowTitle: (v, name) => of(v)?.rowTitle(v, name) ?? text(v[TYPE]),
		summary: v => of(v)?.summary?.(v),
		add: { label: t('sewr.core.interfaces.add', 'Add') },
		remove: true,
		// (rpcd's add takes any name: one of another section would be that section)
		named: v => {
			const n = of(v)?.named;
			return n && { ...n, validate: (name, ctx) => (ctx.context?.names.includes(name) || ctx.section('interfaces').some(r => (r.name ?? text(r.values[NAME])) === name) ? t('sewr.core.interfaces.is_already_a_section_of', '{name} is already a section of the network settings', { name }) : undefined) };
		},
		// a list without remove keeps its rows (but with their interface)
		onRemove: (form, row) => {
			const i = sectionOf(form, 'children');
			const r = form.state.sections[i]?.rows[row];
			if (r && of(r.values)?.remove !== false) form.remove(i, row);
		},
		check: (v, ctx) => {
			const c = of(v);
			if (!c?.check) return {};
			const type = text(v[TYPE]);
			const siblings = ctx.rows.filter((x, k) => k !== ctx.index && text(x[TYPE]) === type);
			const parent = ctx.section('interfaces').find(r => (r.name ?? text(r.values[NAME])) === ifaceOf(v));
			return c.check(v, siblings, parent?.values);
		},
		parent: {
			section: 'interfaces',
			of: (v, parent) => !!parent.name && text(v[TYPE]) === childType(text(parent.values.proto), parent.name),
			add: parent => {
				const proto = text(parent.values.proto);
				const c = lists.get(proto);
				return parent.name ? { [TYPE]: childType(proto, parent.name), ...c?.add?.values } : (c?.title ? t('sewr.core.interfaces.can_be_added_once_the', '{title} can be added once the interface is saved', { title: c.title }) : t('sewr.core.interfaces.these_can_be_added', 'These can be added once the interface is saved'));
			},
			shown: parent => lists.has(text(parent.values.proto)),
			// its interface switched to another protocol: there if it switches back
			held: (v, parents) => {
				const parent = parents.find(r => r.name === ifaceOf(v));
				return parent && text(parent.values.proto) !== childProto(text(v[TYPE])) ? parent : undefined;
			},
			heldHint: v => ({ option: 'proto', text: (of(v)?.title ? t('sewr.core.interfaces.unsaved_changes_to_its_are', 'Unsaved changes to its {title} are dropped if you save with this protocol.', { title: inSentence(of(v)!.title!) }) : t('sewr.core.interfaces.unsaved_changes_to_its_rows', 'Unsaved changes to its rows are dropped if you save with this protocol.')) }),
			view: parent => {
				const c = lists.get(text(parent.values.proto));
				return { title: c?.title ?? '', help: c?.help, empty: c?.empty, add: c?.add ? { label: c.add.label } : undefined, remove: !!c?.remove, sortable: !!c?.sortable };
			},
		},
		fields: [{ option: TYPE, label: t('sewr.core.interfaces.type', 'Type'), type: 'text', hidden: true }],
		variants: { option: TYPE, key: tv => childProto(tv) ?? '', after: () => TYPE, fields: new Map([...lists].map(([p, c]) => [p, c.fields])) },
	};
}

// An interface's rows of child lists go with it (they mean nothing
// without it), whatever its protocol now, of every protocol given (those
// of every definition that isn't refused: views/interfaces.ts), and come
// back with it: only those its removal took (by row key), not ones removed
// before. A new row goes for good.
const tookAlong = new WeakMap<FormState<any>, Map<string, string[]>>();

// the interface's rows of these protocols' child lists removed, noted as
// its own (added to what it took already)
function takeChildren(form: FormState<any>, name: string, key: string, protos: string[]): void {
	const children = sectionOf(form, 'children');
	if (children < 0) return;
	const types = new Set(protos.map(p => childType(p, name)));
	const rows = () => form.state.sections[children].rows;
	const took: string[] = [];
	for (let j = rows().length - 1; j >= 0; j--) {
		const c = rows()[j];
		if (c.removed || !types.has(text(c.values[TYPE]))) continue;
		if (c.name !== undefined) took.push(c.key);
		form.remove(children, j);
	}
	if (!tookAlong.has(form)) tookAlong.set(form, new Map());
	const by = tookAlong.get(form)!;
	by.set(key, [...(by.get(key) ?? []), ...took]);
}

// An interface's rows of child lists: of the protocols given, and of its
// own, which go by its row, not by any list: as edited and as loaded (a
// switch in this edit), whatever is installed. Sewr's own have no child
// lists, so a section of theirs is no one's child.
function takeOwn(form: FormState<any>, r: RowRef, protos: string[]): void {
	const i = sectionOf(form, 'interfaces');
	const own = [text(r.values.proto), text(form.loadedValues(i, r.name!)?.proto)].filter(p => CHILD_PROTO.test(p) && !builtInProtocols.some(b => b.proto === p));
	takeChildren(form, r.name!, r.key, [...own, ...protos]);
}

function removeWithChildren(form: FormState<any>, row: number, protos: string[]): void {
	const i = sectionOf(form, 'interfaces');
	const r = form.state.sections[i].rows[row];
	form.remove(i, row);
	if (!r?.name) return;
	// a removal of its own: not what an earlier one, since discarded, took
	tookAlong.get(form)?.delete(r.key);
	takeOwn(form, r, protos);
}

// A removal kept over a load: rows that came back (a revert of what a
// Save that stopped part way staged) go with it again.
function retakeChildren(form: FormState<any>, protos: string[]): void {
	for (const r of form.state.sections[sectionOf(form, 'interfaces')].rows) if (r.removed && r.name) takeOwn(form, r, protos);
}

function restoreWithChildren(form: FormState<any>, row: number): void {
	const i = sectionOf(form, 'interfaces'), children = sectionOf(form, 'children');
	const r = form.state.sections[i].rows[row];
	form.restore(i, row);
	if (!r || children < 0) return;
	const took = tookAlong.get(form)?.get(r.key) ?? [];
	tookAlong.get(form)?.delete(r.key);
	form.state.sections[children].rows.forEach((c, j) => {
		if (c.removed && took.includes(c.key)) form.restore(children, j);
	});
}

// The page's form with the protocols given (sewr's own, then those of
// packages that show: views/interfaces.ts), in the choice's order; more:
// what its context's request also asks (views/ext-recheck.ts); along:
// the protocols whose child lists' rows go with a removed interface
// besides those given (a package's guarded out or left out, or not yet
// the form's): asked at each removal, as a form being edited keeps the
// protocols it was built with; types: the kinds of device, likewise.
export function interfaceForm(protocols: Protocol[], more?: ContextMore, along: () => string[] = () => [], types: DeviceType[] = builtInDevices): FormDef<InterfacesContext> {
	const childProtos = () => [...new Set([...protocols.filter(p => p.children).map(p => p.proto), ...along()])];
	const known = protocols.map(p => p.proto);
	// those that run on a device sewr offers; whose peer hands out DNS and a route
	const deviced = protocols.filter(p => p.device === 'needs').map(p => p.proto);
	const peer = protocols.filter(p => p.peer).map(p => p.proto);
	// an interface that takes a part of each IPv6 prefix
	const assigned = { proto: known, ip6assign: isSet };
	// the devices shown with fields: a type no definition gives keeps its options
	const kinds = types.filter(tv => tv.type !== 'bridge');
	const typed = (on?: DeviceType['on']) => ({ type: kinds.filter(tv => !on || tv.on === on).map(tv => tv.type) });
	const offeredTypes = (context?: InterfacesContext) => deviceTypeChoices(context, kinds);
	const def: FormDef<InterfacesContext> = {
		config: 'network',
		context: uci => loadInterfacesContext(uci, more),
		onCarried: form => retakeChildren(form, childProtos()),
		sections: [
			{
				id: 'interfaces',
				title: t('sewr.core.common.interfaces', 'Interfaces'),
				help: aside('explain', t('sewr.core.interfaces.explain.the_router_s_networks_the', 'The router\'s networks: the LAN it serves, the WAN it connects through, others like a guest network.')),
				type: 'interface',
				filter: s => s['.name'] !== 'loopback',
				rowTitle: (v, name) => name ?? (text(v[NAME]) || t('sewr.core.interfaces.new_interface', 'New interface')),
				summary: interfaceSummary(protocols),
				add: { label: t('sewr.core.interfaces.add_an_interface', 'Add an interface'), values: { proto: 'static' } },
				named: {
					label: t('sewr.core.common.name', 'Name'), placeholder: aside('example', t('sewr.core.common.example.placeholder_eg_guest', 'e.g. guest')), validate: checkName,
					help: sentences(aside('explain', t('sewr.core.interfaces.explain.letters_digits_and_at_most', 'Letters, digits and _, at most 15. Other settings (Wi-Fi, DHCP, firewall) name it by this.')), protect('warning', t('sewr.core.common.cant_change_later', 'It can\'t change later.'))),
				},
				remove: true,
				removeNote,
				// its rows of protocols' child lists (a tunnel's peers) go with it
				onRemove: (form, row) => removeWithChildren(form, row, childProtos()),
				onRestore: (form, row) => restoreWithChildren(form, row),
				empty: t('sewr.core.common.no_interfaces', 'No interfaces.'),
				check: (v, ctx) => {
					const p = protocols.find(x => x.proto === text(v.proto));
					return { ...p?.check?.(v, ctx.rows.filter((x, k) => k !== ctx.index && text(x.proto) === p.proto)), ...checkInterface(known)(v, ctx) };
				},
				hint: hintInterface,
				fields: withGroups([
					{ option: 'proto', label: t('sewr.core.common.protocol', 'Protocol'), type: 'select', required: true, choices: ctx => protoChoices(ctx.context, protocols) },
					{
						// gone on a switch to one that makes its own (a tunnel's), as LuCI does
						option: 'device', label: t('sewr.core.common.device', 'Device'), type: 'select', required: true, depends: is(...deviced), clearWhenHidden: true,
						choices: deviceChoices(types), help: aside('explain', t('sewr.core.interfaces.explain.the_bridge_device_or_port', 'The bridge, device or port it runs on')),
					},
					// static's own fields come here, the other protocols' after the routed prefixes (variants)
					{
						option: 'ip6prefix', label: t('sewr.core.interfaces.ipv6_prefixes_routed_here', 'IPv6 prefixes routed here'), type: 'list', validate: ipv6Prefix, placeholder: '2001:db8:1::/48',
						// netifd takes them on any protocol: kept on a switch
						depends: [is('static'), { proto: known, ip6prefix: isSet }], help: aside('explain', t('sewr.core.interfaces.explain.on_a_static_ipv6_uplink', 'On a static IPv6 uplink: the prefixes the provider routes to the router, for the LAN\'s addresses')),
					},
					// what the peer hands out
					{
						option: 'peerdns', label: t('sewr.core.interfaces.use_the_dns_servers_the', 'Use the DNS servers the provider sends'), type: 'flag', default: '1', depends: is(...peer),
						clearWhenHidden: true,
					},
					{
						option: 'dns', label: t('sewr.core.interfaces.dns_servers', 'DNS servers'), type: 'list', validate: 'ipaddr', placeholder: '9.9.9.9', clearWhenHidden: true,
						depends: [is('static'), { proto: peer, peerdns: '0' }], help: aside('explain', t('sewr.core.interfaces.explain.for_the_router_s_own', 'For the router\'s own lookups (and so its DHCP clients\')')),
					},
					{
						option: 'defaultroute', label: t('sewr.core.interfaces.route_internet_traffic_through_it', 'Route internet traffic through it'), type: 'flag', default: '1', depends: is(...peer),
						clearWhenHidden: true, help: aside('explain', t('sewr.core.interfaces.explain.the_default_route_the_provider', 'The default route the provider sends')),
					},
					{
						option: 'metric', label: t('sewr.core.interfaces.route_metric', 'Route metric'), type: 'number', min: 0, placeholder: '0', depends: is('static', ...peer),
						help: aside('explain', t('sewr.core.interfaces.explain.with_more_than_one_uplink', 'With more than one uplink, the lowest is used first')),
					},
					// (netifd reads these on any protocol: shown where DNS servers come
					// in, or where set)
					{
						option: 'dns_metric', label: t('sewr.core.interfaces.dns_weight', 'DNS weight'), type: 'number', min: 0, max: S32, placeholder: '0',
						depends: [is('static', ...peer), { proto: known, dns_metric: isSet }],
						help: aside('explain', t('sewr.core.interfaces.explain.dns_weight_help', 'The router\'s own lookups ask the DNS servers of the interface with the lowest weight first')),
					},
					{
						option: 'dns_search', label: t('sewr.core.interfaces.dns_search_domains', 'DNS search domains'), type: 'list', validate: 'hostname', placeholder: 'example.net',
						depends: [is('static', ...peer), { proto: known, dns_search: isSet }],
						help: aside('explain', t('sewr.core.interfaces.explain.dns_search_help', 'Domains the router\'s own lookups try a short name in')),
					},
					// source routing: the interface's routes in a table of their own (any
					// protocol); an IPv6 uplink's routes only for its own prefixes
					{
						option: 'ip4table', label: t('sewr.core.interfaces.ipv4_routing_table', 'IPv4 routing table'), type: 'text', validate: routeValidators.table, suggestions: tableChoices, placeholder: 'main',
						depends: { proto: known },
						help: aside('explain', t('sewr.core.interfaces.explain.ip4table_help', 'Its IPv4 routes go into this table instead of main, with a rule for packets from its addresses to look it up. A number, or a name from /etc/iproute2/rt_tables')),
					},
					{
						option: 'ip6table', label: t('sewr.core.interfaces.ipv6_routing_table', 'IPv6 routing table'), type: 'text', validate: routeValidators.table, suggestions: tableChoices, placeholder: 'main',
						depends: { proto: known },
						help: aside('explain', t('sewr.core.interfaces.explain.ip6table_help', 'Its IPv6 routes go into this table instead of main, with a rule for packets from its prefixes to look it up')),
					},
					{
						option: 'sourcefilter', label: t('sewr.core.interfaces.ipv6_source_routing', 'IPv6 source routing'), type: 'flag', default: '1', clearWhenHidden: true,
						depends: is(...known.filter(p => SOURCE_FILTERED.includes(p))),
						help: aside('explain', t('sewr.core.interfaces.explain.sourcefilter_help', 'Its IPv6 routes are only for packets from the prefixes it got, so several uplinks each carry their own. Off: for every source')),
					},
					// IPv6 prefixes: parts of the ULA prefix and the delegated ones for
					// the interface (any protocol, as LuCI has them; shown on a static
					// one, or where set)
					{
						option: 'ip6assign', label: t('sewr.core.interfaces.ipv6_assignment_length', 'IPv6 assignment length'), type: 'number', min: 48, max: 64, placeholder: t('sewr.core.common.placeholder_none', 'none'),
						depends: [is('static'), { proto: known, ip6assign: isSet }],
						help: aside('explain', t('sewr.core.interfaces.explain.a_part_of_this_size', 'A part of this size of the ULA prefix and of each prefix the provider delegates, for the devices on this network: 64 gives a /64 of each. Empty: no IPv6 addresses from prefixes')),
					},
					{
						option: 'ip6hint', label: t('sewr.core.interfaces.ipv6_assignment_hint', 'IPv6 assignment hint'), type: 'text', validate: ip6Hint, placeholder: t('sewr.core.common.placeholder_any', 'any'), depends: assigned,
						help: aside('explain', t('sewr.core.interfaces.explain.which_part_as_a_hexadecimal', 'Which part, as a hexadecimal subnet ID: 10 with a length of 64 is …:10::/64 of each prefix')),
					},
					{
						option: 'ip6class', label: t('sewr.core.interfaces.only_from_these_prefixes', 'Only from these prefixes'), type: 'list', choices: prefixClasses(protocols), depends: assigned,
						help: aside('explain', t('sewr.core.interfaces.explain.none_checked_from_every_prefix', 'None checked: from every prefix. A delegated prefix is named by the interface that got it')),
					},
					{
						option: 'ip6ifaceid', label: t('sewr.core.interfaces.router_s_ipv6_interface_id', 'Router\'s IPv6 interface ID'), type: 'text', validate: ip6IfaceId, placeholder: '::1',
						depends: [assigned, { proto: known, ip6ifaceid: isSet }],
						help: aside('explain', t('sewr.core.interfaces.explain.its_own_address_in_each', 'Its own address in each part: ::1, another fixed ID like ::1:2, eui64 (from the MAC address) or random')),
					},
					{
						option: 'ip6weight', label: t('sewr.core.interfaces.ipv6_preference', 'IPv6 preference'), type: 'number', min: 0, max: S32, placeholder: '0',
						depends: [assigned, { proto: known, ip6weight: isSet }],
						help: aside('explain', t('sewr.core.interfaces.explain.ip6weight_help', 'Where prefixes are too small for every interface\'s part, those with a higher preference get theirs first')),
					},
					{
						option: 'delegate', label: t('sewr.core.interfaces.pass_its_ipv6_prefixes_on', 'Pass its IPv6 prefixes on to other interfaces'), type: 'flag', default: '1',
						depends: [is(...known.filter(p => prefixed(protocols, p))), { proto: known, ip6prefix: isSet }, { proto: known, delegate: '0' }],
						help: aside('explain', t('sewr.core.interfaces.explain.off_the_prefixes_it_gets', 'Off: the prefixes it gets aren\'t split among the LAN interfaces')),
					},
					{
						// netifd's default: on for static, off for the rest
						option: 'force_link', label: t('sewr.core.interfaces.force_link', 'Up without a link'), type: 'select', depends: { proto: known },
						choices: [['', t('sewr.core.interfaces.force_link_auto', 'Automatic (on for a static address)')], ['1', t('sewr.core.common.on', 'On')], ['0', t('sewr.core.common.off', 'Off')]],
						help: aside('explain', t('sewr.core.interfaces.explain.force_link_help', 'On: its addresses and routes are set even while the cable is out, and a link coming and going doesn\'t restart it')),
					},
					{ option: 'auto', label: t('sewr.core.interfaces.bring_up_at_boot', 'Bring up at boot'), type: 'flag', default: '1' },
					{ option: 'disabled', label: t('sewr.core.interfaces.disabled', 'Disabled'), type: 'flag', hidden: true },
				], [
					[{ id: 'dns', label: t('sewr.core.interfaces.group_dns', 'More DNS settings') }, ['dns_metric', 'dns_search']],
					[{ id: 'tables', label: t('sewr.core.interfaces.group_source_routing', 'Source routing') }, ['ip4table', 'ip6table', 'sourcefilter']],
					[{ id: 'ip6assign', label: t('sewr.core.interfaces.group_ip6assign', 'More IPv6 assignment settings') }, ['ip6hint', 'ip6class', 'ip6ifaceid', 'ip6weight']],
				]),
				// static's before the routed prefixes, the others' after (as the form
				// had them); one with a device field of its own, where the slot's was
				variants: {
					option: 'proto', fields: new Map(protocols.map(p => [p.proto, p.fields])),
					after: p => (p === 'static' || protocols.find(x => x.proto === p)?.fields.some(f => f.option === 'device') ? 'device' : 'ip6prefix'),
				},
			},
			{
				id: 'bridges',
				title: t('sewr.core.interfaces.bridges', 'Bridges'),
				help: aside('explain', t('sewr.core.interfaces.explain.devices_that_join_ports_into', 'Devices that join ports into one network (the LAN ports into br-lan). Wi-Fi networks join through their interface.')),
				type: 'device',
				filter: s => s.type === 'bridge',
				rowTitle: v => text(v.name) || t('sewr.core.interfaces.new_bridge', 'New bridge'),
				summary: bridgeSummary,
				add: { label: t('sewr.core.interfaces.add_a_bridge', 'Add a bridge'), values: { type: 'bridge' } },
				remove: true,
				empty: t('sewr.core.interfaces.no_bridges', 'No bridges.'),
				check: (v, ctx) => ({ ...checkBridgeOptions(v, moves(ctx)), ...checkBridge(types)(v, ctx) }),
				hint: hintDeviceOptions,
				checkRemove: checkRemoveBridge(types),
				fields: [
					{
						option: 'name', label: t('sewr.core.common.name', 'Name'), type: 'text', required: true, fixed: true, validate: deviceName, placeholder: 'br-guest',
						help: sentences(aside('explain', t('sewr.core.interfaces.explain.interfaces_use_it_by_this', 'Interfaces use it by this name.')), protect('warning', t('sewr.core.common.cant_change_later', 'It can\'t change later.'))),
					},
					{ option: 'type', label: t('sewr.core.interfaces.type', 'Type'), type: 'text', hidden: true },
					{
						option: 'ports', label: t('sewr.core.interfaces.ports', 'Ports'), type: 'list', choices: portChoices(types),
						help: aside('explain', t('sewr.core.interfaces.explain.with_vlan_filtering_a_new', 'With VLAN filtering, a new port is in no VLAN until a VLAN below has it')),
					},
					{
						// netifd: on while the bridge has VLANs, unless set
						option: 'vlan_filtering', label: t('sewr.core.interfaces.vlan_filtering', 'VLAN filtering'), type: 'select',
						choices: [['', t('sewr.core.interfaces.automatic_on_while_it_has', 'Automatic (on while it has VLANs)')], ['1', t('sewr.core.common.on', 'On')], ['0', t('sewr.core.common.off', 'Off')]],
						help: aside('explain', t('sewr.core.interfaces.explain.each_port_passes_only_the', 'Each port passes only the VLANs below, tagged or not')),
					},
					{ option: 'macaddr', label: t('sewr.core.interfaces.mac_address', 'MAC address'), type: 'text', validate: 'mac', placeholder: t('sewr.core.common.placeholder_automatic', 'automatic') },
					{ option: 'mtu', label: 'MTU', type: 'number', min: 576, max: 9200, placeholder: t('sewr.core.common.placeholder_automatic', 'automatic') },
					...bridgeOptions<InterfacesContext>(),
					...deviceOptions<InterfacesContext>(),
				],
			},
			{
				id: 'devices',
				title: t('sewr.core.common.devices', 'Devices'),
				help: aside('explain', t('sewr.core.interfaces.explain.devices_made_from_others_for', 'Devices made from others, for interfaces and bridges to use: a VLAN on a port, and what packages add.')),
				type: 'device',
				filter: s => !!str(s.type) && s.type !== 'bridge',
				rowTitle: v => text(v.name) || t('sewr.core.interfaces.new_device', 'New device'),
				summary: deviceSummary(types),
				add: {
					label: t('sewr.core.interfaces.add_a_device', 'Add a device'), values: context => ({ type: offeredTypes(context)[0]?.[0] ?? '' }),
					note: context => (offeredTypes(context).length ? undefined : t('sewr.core.interfaces.no_kind_of_device_can', 'No kind of device can be made on this router.')),
				},
				remove: true,
				empty: t('sewr.core.interfaces.no_devices', 'No devices.'),
				check: checkDevice(types),
				hint: hintDeviceOptions,
				checkRemove: checkRemoveBridge(types),
				fields: [
					// (a row keeps its own, whatever's offered now)
					{ option: 'type', label: t('sewr.core.interfaces.type', 'Type'), type: 'select', required: true, fixed: true, choices: ctx => deviceTypeChoices(ctx.context, kinds, text(ctx.values.type)) },
					{
						option: 'name', label: t('sewr.core.common.name', 'Name'), type: 'text', required: true, fixed: true, validate: deviceName, placeholder: 'eth0.10',
						help: sentences(aside('explain', t('sewr.core.interfaces.explain.interfaces_use_it_by_this', 'Interfaces use it by this name.')), protect('warning', t('sewr.core.common.cant_change_later', 'It can\'t change later.'))),
					},
					{ option: 'ifname', label: t('sewr.core.interfaces.built_on', 'Built on'), type: 'select', required: true, fixed: true, depends: typed('base'), choices: baseChoices(types), help: sentences(aside('explain', t('sewr.core.interfaces.explain.the_bridge_device_or', 'The bridge, device or port under it.')), protect('warning', t('sewr.core.common.cant_change_later', 'It can\'t change later.'))) },
					{ option: 'ports', label: t('sewr.core.interfaces.ports', 'Ports'), type: 'list', depends: typed('ports'), choices: portChoices(types) },
					{ option: 'macaddr', label: t('sewr.core.interfaces.mac_address', 'MAC address'), type: 'text', validate: 'mac', placeholder: t('sewr.core.common.placeholder_automatic', 'automatic'), depends: typed() },
					{ option: 'mtu', label: 'MTU', type: 'number', min: 576, max: 9200, placeholder: t('sewr.core.common.placeholder_automatic', 'automatic'), depends: typed() },
					// (a device can be a bridge's port)
					...[...deviceOptions<InterfacesContext>(), ...portOptions<InterfacesContext>()]
						.map(f => ({ ...f, depends: f.depends ? (Array.isArray(f.depends) ? f.depends : [f.depends]).map(d => ({ ...d, ...typed() })) : typed() })),
				],
				variants: { option: 'type', fields: new Map(kinds.map(tv => [tv.type, tv.fields])), after: () => 'ports' },
			},
			{
				id: 'globals',
				title: t('sewr.core.interfaces.ipv6_ula_prefix', 'IPv6 ULA prefix'),
				help: aside('explain', t('sewr.core.interfaces.explain.ula_prefix_help', 'Private IPv6 addresses, like 192.168.x.x for IPv4: each interface with an IPv6 assignment length gets a part of it, and keeps it whatever the provider delegates.')),
				section: '@globals[0]',
				fields: [
					{
						option: 'ula_prefix', label: t('sewr.core.interfaces.ula_prefix', 'ULA prefix'), type: 'text', validate: ulaPrefix, placeholder: t('sewr.core.common.placeholder_none', 'none'),
						generate: { label: t('sewr.core.interfaces.generate', 'Generate'), value: () => randomULA() },
						note: x => (x === 'auto' ? t('sewr.core.interfaces.the_router_has_no_ula', 'The router has no ULA prefix: “auto” is only replaced at first boot. Use Generate.') : undefined),
						help: sentences(aside('explain', t('sewr.core.interfaces.explain.fd_and_40_random_bits', 'fd and 40 random bits, as a /48 (RFC 4193): Generate makes one up. Empty: none.')), protect('warning', t('sewr.core.interfaces.ula_change_changes_addresses', 'Changing it changes every address from it.'))),
					},
				],
			},
			portSection(),
			// protocols' child lists, shown in their interface's row
			childSection(protocols),
			// bridge VLANs, shown in their bridge's row
			vlanSection(),
		],
	};
	builtWith.set(def, protocols);
	return def;
}

// the protocols a form's definition was built with
const builtWith = new WeakMap<object, Protocol[]>();
export const protocolsOf = (def: FormDef<InterfacesContext>): Protocol[] => builtWith.get(def) ?? [];

export const interfaceSettings = interfaceForm(builtInProtocols);

// a section's place in the form, by its id (the child lists' hooks find each other by it)
export const sectionOf = (form: { def: FormDef<any> }, id: string) => form.def.sections.findIndex(s => s.id === id);

// --- the live state

export type InterfaceAction = 'start' | 'restart' | 'stop';

// Starts, restarts (down, then up) or stops an interface now. netifd's
// network.interface object takes the name (as /sbin/ifup calls it); a
// stopped interface stays down until started again (or the next boot).
export async function interfaceAction(ubus: Ubus, name: string, action: InterfaceAction): Promise<void> {
	const methods = action === 'start' ? ['up'] : action === 'stop' ? ['down'] : ['down', 'up'];
	const replies = await ubus.batch(methods.map(m => call('network.interface', m, { interface: name })));
	for (const r of replies) if (!r.ok) throw r.error;
}

// a UbusError's few words, for the up/down buttons
export const actionError = (e: unknown) => demoText(e) ?? (e instanceof UbusError && e.forbidden ? t('sewr.core.common.not_allowed', 'not allowed for this account') : errorText(e));

// --- an interface's firewall zone, set from its row (as LuCI's interface
// dialog does): staged in the firewall config, apart from the form's Save
// (the form edits only the network config). An interface is in one zone:
// the others' network lists lose it, as LuCI's zone select does.

export const NO_ZONE = '';

// the zone choices for an interface: none, and the zones as loaded
export function zoneChoices(ctx: InterfacesContext | undefined): Choice[] {
	return [[NO_ZONE, t('sewr.core.interfaces.none_no_firewall_zone', 'None (no firewall zone)')], ...(ctx?.zoneList ?? []).map((z): Choice => [z.name, shownText(z.name)])];
}

// The changes that put iface in zone (NO_ZONE: in none), by zone section,
// against the zones as they are now (read again: their sections are
// anonymous, their names are what's stable). None: it's so already. A
// string: why it can't be.
export function zoneChanges(zones: UciSection[], iface: string, zone: string): { section: string; network: string[] }[] | string {
	const nameOf = (z: UciSection) => str(z.name) || z['.name'];
	if (zone !== NO_ZONE && !zones.some(z => nameOf(z) === zone)) return protect('error', t('sewr.core.interfaces.there_s_no_firewall_zone', 'There\'s no firewall zone {zone} any more', { zone }));
	return zones.flatMap(z => {
		const nets = list(z.network), has = nets.includes(iface), mine = nameOf(z) === zone;
		if (mine && !has) return [{ section: z['.name'], network: [...nets, iface] }];
		if (!mine && has) return [{ section: z['.name'], network: nets.filter(n => n !== iface) }];
		return [];
	});
}

// stages them (an emptied list removes the option); why not, if it can't
export async function assignZone(uci: Uci, iface: string, zone: string): Promise<string | undefined> {
	const changes = zoneChanges(await uci.sections('firewall', 'zone'), iface, zone);
	if (typeof changes === 'string') return changes;
	for (const c of changes) await uci.set('firewall', c.section, { network: c.network });
	return undefined;
}
