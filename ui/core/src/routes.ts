// Static routes (/etc/config/network: `route` and `route6` sections), as
// LuCI's routes page has them (luci-mod-network's view/network/routes.js),
// with netifd's option names: the interface a route belongs to, its target
// network, gateway, metric, MTU, on-link and on/off, and its route
// protocol (which LuCI leaves out). netifd adds a route
// when its interface is up, in the main table unless it says another.
//
// Its routing table, route type and source address too, and the IP rules
// (`rule` and `rule6` sections: which table a packet looks up, by its
// source, destination, interfaces, mark and the rest LuCI shows). A route
// or rule with an option LuCI's list hasn't is read-only here but for
// on/off, so nothing it says is lost or changed unseen.
//
// The routing tables' names (/etc/iproute2/rt_tables) come from
// `sewr-monitor tables`, offered as suggestions; without it (an older sewr,
// no grant) only the kernel's own names are.
//
// The live routes are netifd's (network.interface dump): those it set up
// per interface, static ones and those a protocol brought (DHCP's default
// route); not the kernel's whole table (no `ip route` over ubus).

import type { CheckContext, Choice, FormDef, FormErrors, FormValues, Lock, Validator } from './form.ts';
import { cidr, isDefaultRoute, isIPv4, isIPv6, parsePrefix6, prefix6Text, routeTarget, subnetText } from './ip.ts';
import { call, type Json, uciText as text, uciList, Ubus, type Uci, type UciSection, type UciValue } from './client.ts';
import { type Section, unavailable } from './load.ts';
import { gatewayOutside, type Links } from './static-subnets.ts';
import { perLocale, perLocaleList, t } from './i18n.ts';
import { formatList } from './intl.ts';
import { RESERVED_TABLES, type RouteTable, tableId, U32 } from './route-table.ts';
import { aside, protect } from './locale.ts';

// --- what the page loads besides the form

export interface RoutesContext {
	interfaces: string[];                  // the network config's interfaces, loopback too
	// their settings (proto, ipaddr, netmask, device; ifname and type where
	// set), for what's on the link of a route's gateway (gatewayOutside)
	statics: Record<string, FormValues>;
	// the named tables (rt_tables, without the kernel's own), undefined when
	// the router didn't say
	tables?: RouteTable[];
}

export { RESERVED_TABLES, type RouteTable };

// /etc/iproute2/rt_tables: "ID NAME" a line, # comments (netifd takes a
// line's first two words, the ID in decimal); as LuCI reads it, without
// table 0 (unspec) and the kernel's own
export function parseRtTables(text: string): RouteTable[] {
	return text.split('\n').flatMap(line => {
		const m = line.trim().match(/^(\d+)\s+(\S+)(\s+#.*)?$/);
		return m && +m[1] > 0 && !RESERVED_TABLES.some(tv => tv.name === m[2]) ? [{ id: +m[1], name: m[2] }] : [];
	});
}

// sewr-monitor tables' reply: { text, truncated } or { missing: true } (no
// file); undefined for no answer (an older sewr, no grant)
export const loadedTables = (r: { ok: boolean; data?: Json } | undefined): RouteTable[] | undefined =>
	(r?.ok ? parseRtTables(String(r.data?.text ?? '')) : undefined);

export async function loadRouteTables(ubus: Ubus): Promise<RouteTable[] | undefined> {
	const [r] = await ubus.batch<Json>([call('sewr-monitor', 'tables')]).catch(() => [undefined]);
	return loadedTables(r);
}

export async function loadRoutesContext(uci: Uci): Promise<RoutesContext> {
	const [list, tables] = await Promise.all([
		uci.sections('network', 'interface').catch(() => [] as UciSection[]),
		loadRouteTables(uci.ubus),
	]);
	return {
		...(tables ? { tables } : {}),
		interfaces: list.map(s => s['.name']),
		statics: Object.fromEntries(list.map(s => [s['.name'], {
			proto: typeof s.proto === 'string' ? s.proto : '',
			ipaddr: uciList(s.ipaddr as UciValue | undefined),
			netmask: typeof s.netmask === 'string' ? s.netmask : '',
			device: typeof s.device === 'string' ? s.device : '',
			// (a legacy ifname, a type: where it is isn't known)
			...Object.fromEntries(['ifname', 'type'].filter(o => s[o] !== undefined).map(o => [o, s[o] as UciValue])),
		}])),
	};
}

// --- validators

// a route's IPv4 target: a network with /prefix, or an address alone (the
// netmask option, else a host route)
const target4: Validator = s => (isIPv4(s) || cidr(s, isIPv4, 32) ? undefined : t('sewr.core.routes.not_an_ipv4_network_e', 'Not an IPv4 network (e.g. 10.0.0.0/8) or address'));
const target6: Validator = s => (isIPv6(s) || cidr(s, isIPv6, 128) ? undefined : t('sewr.core.routes.not_an_ipv6_network_e', 'Not an IPv6 network (e.g. fd00:1::/64) or address'));

// a routing table as netifd resolves it (strtoul, base 0): a number (1 and
// up, 32 bits; hexadecimal with 0x, never a leading 0, which reads as
// octal), or a name (the kernel's own, or rt_tables')
const table: Validator = s => (/^0x[0-9a-f]+$/i.test(s) ? ((tableId(s) ?? 0) >= 1 ? undefined : t('sewr.core.routes.not_a_table_number', 'A table number is 1 to 4294967295'))
	: /^\d+$/.test(s) ? (/^0./.test(s) ? t('sewr.core.routes.table_leading_zero', 'No leading 0: netifd reads it as an octal number') : (tableId(s) ?? 0) >= 1 ? undefined : t('sewr.core.routes.not_a_table_number', 'A table number is 1 to 4294967295'))
	: /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(s) ? undefined : t('sewr.core.routes.a_table_number_or_a', 'A table number, or a name (letters, digits, _ . -)'));

// a firewall mark and mask as netifd reads them (strtoul, base 0): 0x1f,
// 31 or 0x1/0xf
const num32 = (s: string) => (/^0x[0-9a-f]{1,8}$/i.test(s) || (/^\d{1,10}$/.test(s) && +s <= U32));
const fwmark: Validator = s => {
	const [m, mask, more] = s.split('/');
	return more === undefined && num32(m) && (mask === undefined || num32(mask)) ? undefined : t('sewr.core.routes.a_mark_optionally_with_a', 'A mark, optionally with a mask, e.g. 0xff or 0x1/0xf');
};

// a UID or a range of them: 1000, 1000-1005
const uidrange: Validator = s => {
	const m = s.match(/^(\d{1,10})(?:-(\d{1,10}))?$/);
	return m && +m[1] <= U32 && (m[2] === undefined || (+m[2] <= U32 && +m[1] <= +m[2])) ? undefined : t('sewr.core.routes.a_user_id_or_a', 'A user ID or a range of them, e.g. 1000 or 1000-1005');
};

// a port or a range as LuCI's portrange: 80, 8000-8080
const portrange: Validator = s => {
	const m = s.match(/^(\d{1,5})(?:-(\d{1,5}))?$/);
	return m && +m[1] <= 65535 && (m[2] === undefined || (+m[2] <= 65535 && +m[1] <= +m[2])) ? undefined : t('sewr.core.routes.a_port_or_a_range', 'A port or a range, e.g. 80 or 8000-8080');
};

// an IP protocol: a number, or a name (/etc/protocols)
const ipproto: Validator = s => (/^\d+$/.test(s) ? (+s <= 255 ? undefined : t('sewr.core.routes.not_a_protocol_number', 'A protocol number is 0 to 255'))
	: /^[a-z][a-z0-9-]*$/i.test(s) ? undefined : t('sewr.core.routes.a_protocol_number_or_name', 'A protocol number or name, e.g. 6 or tcp'));

// an address, or a network (a rule's source and destination, a route's
// source: LuCI's ip4addr, which takes a prefix too)
const addr4: Validator = s => (isIPv4(s) || cidr(s, isIPv4, 32) ? undefined : t('sewr.core.routes.not_an_ipv4_address_or', 'Not an IPv4 address or network (e.g. 192.168.1.0/24)'));
const addr6: Validator = s => (isIPv6(s) || cidr(s, isIPv6, 128) ? undefined : t('sewr.core.routes.not_an_ipv6_address_or', 'Not an IPv6 address or prefix (e.g. fd00::/64)'));

// a route's protocol as netifd resolves it (strtoul, base 0): 0 to 255
// (hexadecimal with 0x; a leading 0 reads as octal), or a name: the
// kernel's (unspec, kernel, boot, static) or rt_protos'
const routeProto: Validator = s => (/^0x[0-9a-f]+$/i.test(s) ? (s.length <= 4 ? undefined : t('sewr.core.routes.not_a_route_protocol_number', 'A protocol number is 0 to 255'))
	: /^\d+$/.test(s) ? (/^0./.test(s) ? t('sewr.core.routes.proto_leading_zero', 'No leading 0: netifd reads it as an octal number') : +s <= 255 ? undefined : t('sewr.core.routes.not_a_route_protocol_number', 'A protocol number is 0 to 255'))
	: /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(s) ? undefined : t('sewr.core.routes.a_route_protocol_number_or', 'A number, or a name (letters, digits, _ . -)'));

export const routeValidators = { target4, target6, table, fwmark, uidrange, portrange, ipproto, addr4, addr6, routeProto };

// --- what a route is (its target network: routeTarget, in ip.ts)

const targetText = (v: FormValues, v6: boolean) => {
	const tv = routeTarget(v, v6);
	return tv ? `${tv[0]}/${tv[1]}` : text(v.target) || '?';
};

// the main table, as netifd takes it ('' is main too)
const MAIN = ['', 'main', '254'];
const UNICAST = ['', 'unicast'];

// --- locks: options this page doesn't edit

// what this page shows of a route and a rule: LuCI's lists
export const ROUTE_EDITED = ['interface', 'target', 'netmask', 'gateway', 'metric', 'mtu', 'onlink', 'disabled', 'table', 'type', 'source', 'proto'];
export const RULE_EDITED = ['priority', 'action', 'in', 'src', 'ipproto', 'out', 'dest', 'lookup', 'goto', 'mark', 'sport', 'dport', 'tos', 'uidrange',
	'suppress_prefixlength', 'invert', 'disabled'];

const lockFor = (edited: string[], what: string) => (o: Record<string, UciValue>): Lock | undefined => {
	const found = Object.keys(o).filter(k => !edited.includes(k)).map(k => t('sewr.core.common.the_option', 'the option {option}', { option: k }));
	return found.length
		? { reason: t('sewr.core.routes.has_unedited', 'This {what} also has {options}, which sewr doesn\'t edit: change it in LuCI. Here it can be switched on or off.', { what, options: formatList(found, 'unit') }), editable: ['disabled'] }
		: undefined;
};

// A route or rule with an option this page doesn't edit is read-only but for on/off
export const routeLock = lockFor(ROUTE_EDITED, 'route');
export const ruleLock = lockFor(RULE_EDITED, 'rule');

// --- checks

const moves = (ctx: CheckContext) => (o: string) => !ctx.changed || o in ctx.changed;
const on = (v: FormValues) => v.disabled !== '1';

// an IPv6 prefix as one text, the bits after the prefix cleared (the
// kernel does): fd97:0::/64 and FD97::/64 are one target
const ipv6Key = (addr: string, prefix: number) => prefix6Text(parsePrefix6(`${addr}/${prefix}`)!);

// what makes two routes one to netifd and the kernel: the target (as one
// network), metric, table and type; not the gateway or interface
function routeKey(v: FormValues, v6: boolean): string | undefined {
	const tv = routeTarget(v, v6);
	if (!tv) return undefined;
	return JSON.stringify([v6 ? ipv6Key(...tv) : `${tv[0]}/${tv[1]}`, text(v.metric) || '0', MAIN.includes(text(v.table)) ? 'main' : text(v.table), text(v.type) || 'unicast']);
}

// Another route that's on (as edited) with the same target and metric:
// netifd sets up only one, the later one on the same interface (the earlier
// takes over once the later is off or gone), on another interface the one
// whose interface came up last. Said, not blocking: nothing breaks, the
// other just has no effect while both are on.
function sameRoute(v: FormValues, ctx: CheckContext<RoutesContext>, v6: boolean): string | undefined {
	const key = routeKey(v, v6);
	if (!on(v) || !key) return undefined;
	const other = ctx.rows.findIndex((r, i) => i !== ctx.index && on(r) && routeKey(r, v6) === key);
	if (other < 0) return undefined;
	const o = ctx.rows[other], what = text(v.metric) ? t('sewr.core.routes.target_and_metric', '{target}, metric {metric}', { target: targetText(v, v6), metric: text(v.metric) }) : targetText(v, v6);
	return text(o.interface) === text(v.interface)
		? protect('warning', t('sewr.core.routes.another_route_on_has_this', 'Another route on {interface} has this target and metric ({what}): netifd uses only the later one in the list (the earlier one while the later is off)', { interface: text(v.interface), what }))
		: protect('warning', t('sewr.core.routes.the_route_on_has_this', 'The route on {interface} has this target and metric ({what}): only one is used, that of the interface that came up last', { interface: text(o.interface), what }));
}

// Said, not blocking: the same target and metric as another route, an IPv4 target with host bits (netifd drops them), a
// gateway outside every subnet on the interface's device without on-link
// (the kernel adds no route through it), an interface the network config doesn't have
const hintRoute = (v6: boolean) => (v: FormValues, ctx: CheckContext<RoutesContext>): FormErrors => {
	const hints: FormErrors = {};
	const m = moves(ctx);
	const iface = text(v.interface);
	const same = ['target', 'netmask', 'metric', 'disabled', 'table', 'interface'].some(m) ? sameRoute(v, ctx, v6) : undefined;
	if (same) hints.target = same;
	if (iface && m('interface') && ctx.context && !ctx.context.interfaces.includes(iface))
		hints.interface = t('sewr.core.routes.there_s_no_interface_netifd', 'There\'s no interface {iface}: netifd skips this route', { iface });
	const tv = routeTarget(v, v6);
	if (!v6 && tv && !hints.target && (m('target') || m('netmask')) && text(v.target).split('/')[0] !== tv[0])
		hints.target = t('sewr.core.routes.the_route_is_for_the', 'The route is for the network {address}/{length}', { address: tv[0], length: tv[1] });
	const gw = text(v.gateway);
	// (the interfaces as loaded, the routes as edited)
	const links = (c: RoutesContext): Links => ({ interfaces: c.statics, routes: ctx.rows });
	const outside = !v6 && ctx.context && ['gateway', 'interface', 'onlink', 'disabled'].some(m) ? gatewayOutside(v, links(ctx.context)) : undefined;
	if (outside) hints.gateway = t('sewr.core.routes.not_in_a_subnet_on', 'Not in a subnet on {iface}\'s device ({subnets}): the kernel adds no route through it unless it\'s on-link', { iface, subnets: formatList(outside.map(subnetText), 'disjunction') });
	const type = text(v.type);
	if (REJECTS.includes(type) && gw && gw !== '0.0.0.0' && gw !== '::' && ['type', 'gateway'].some(m))
		hints.gateway = t('sewr.core.routes.a_route_goes_nowhere_the', 'A {type} route goes nowhere: the kernel takes no gateway for it and refuses the route', { type });
	const tableHint = unknownTable(text(v.table), ctx.context);
	if (tableHint && m('table')) hints.table = tableHint;
	return hints;
};

// the route types that drop or hand back a packet rather than send it on
const REJECTS = ['unreachable', 'prohibit', 'blackhole', 'throw'];

// a table name neither the kernel's nor in rt_tables (when the router said
// which it has): netifd can't resolve it and skips the route or rule
export function unknownTable(tv: string, ctx?: { tables?: RouteTable[] }): string | undefined {
	if (!tv || tableId(tv) !== undefined || !ctx?.tables || RESERVED_TABLES.some(r => r.name === tv) || ctx.tables.some(r => r.name === tv)) return undefined;
	return protect('warning', t('sewr.core.routes.there_s_no_table_in', 'There\'s no table {table} in /etc/iproute2/rt_tables: netifd skips this', { table: tv }));
}

// --- summaries

function routeSummary(v6: boolean) {
	return (v: FormValues, ctx?: RoutesContext): string => [
		REJECTS.includes(text(v.type)) ? text(v.type)
			: t('sewr.core.routes.summary_via', 'via {gateway}', { gateway: text(v.gateway) && text(v.gateway) !== '0.0.0.0' && text(v.gateway) !== '::' ? text(v.gateway) : t('sewr.core.routes.the_link', 'the link') }),
		!text(v.interface) ? t('sewr.core.routes.no_interface', 'no interface')
			: ctx && !ctx.interfaces.includes(text(v.interface)) ? t('sewr.core.routes.summary_on_missing', 'on {interface}, which isn\'t there (netifd skips it)', { interface: text(v.interface) })
			: t('sewr.core.routes.summary_on', 'on {interface}', { interface: text(v.interface) }),
		text(v.metric) ? t('sewr.core.routes.summary_metric', 'metric {metric}', { metric: text(v.metric) }) : '',
		!MAIN.includes(text(v.table)) ? t('sewr.core.routes.action_table', 'table {table}', { table: text(v.table) }) : '',
		!UNICAST.includes(text(v.type)) && !REJECTS.includes(text(v.type)) ? text(v.type) : '',
		!text(v.source) ? '' : v6 ? t('sewr.core.routes.summary_from', 'from {source}', { source: text(v.source) }) : t('sewr.core.routes.summary_source', 'source {source}', { source: text(v.source) }),
		v.disabled === '1' ? t('sewr.core.routes.route_off', 'off') : '',
	].filter(Boolean).join(' · ');
}

const rowTitle = (v6: boolean) => (v: FormValues) => {
	if (!text(v.target)) return t('sewr.core.routes.new_route', 'New route');
	return isDefaultRoute(v, v6) ? t('sewr.core.routes.default_route', 'Default route ({target})', { target: targetText(v, v6) }) : targetText(v, v6);
};

// --- the page

const interfaceChoices = (ctx: { context?: RoutesContext }): Choice[] => (ctx.context?.interfaces ?? []).map((n): Choice => [n, n]);

// the tables to suggest: the kernel's own and rt_tables' (with their numbers)
export const tableChoices = (ctx: { context?: { tables?: RouteTable[] } }): Choice[] =>
	[...RESERVED_TABLES, ...(ctx.context?.tables ?? [])].map((tv): Choice => [tv.name, `${tv.name} (${tv.id})`]);

// LuCI's route types; '' is unicast
const ROUTE_TYPES: Choice[] = [
	['', 'unicast'], ['local', 'local'], ['broadcast', 'broadcast'], ['multicast', 'multicast'], ['unreachable', 'unreachable'],
	['prohibit', 'prohibit'], ['blackhole', 'blackhole'], ['anycast', 'anycast'], ['throw', 'throw'],
];
// a route that says unicast keeps saying it
const typeChoices = (ctx: { values: FormValues }): Choice[] =>
	text(ctx.values.type) === 'unicast' ? [['unicast', 'unicast'], ...ROUTE_TYPES.slice(1)] : ROUTE_TYPES;

const fields = (v6: boolean): FormDef<RoutesContext>['sections'][number]['fields'] => [
	{
		option: 'interface', label: t('sewr.core.common.interface', 'Interface'), type: 'select', required: true, choices: interfaceChoices,
		help: aside('explain', t('sewr.core.routes.explain.the_route_is_there_while', 'The route is there while this interface is up')),
	},
	{
		option: 'type', label: t('sewr.core.routes.route_type', 'Route type'), type: 'select', choices: typeChoices,
		help: aside('explain', t('sewr.core.routes.explain.type_help', 'unicast: to a gateway or the link; unreachable, prohibit, blackhole: dropped (with an error back, or silently); throw: on to the next rule; local, broadcast, multicast, anycast: the kernel\'s own kinds')),
	},
	{
		option: 'target', label: t('sewr.core.routes.target_network', 'Target network'), type: 'text', required: true, validate: v6 ? target6 : target4,
		placeholder: v6 ? aside('example', t('sewr.core.routes.example.target_example_v6', 'e.g. fd00:1::/64, ::/0 for all')) : aside('example', t('sewr.core.routes.example.target_example_v4', 'e.g. 10.0.0.0/8, 0.0.0.0/0 for all')),
	},
	...(v6 ? [] : [{
		option: 'netmask', label: t('sewr.core.common.netmask', 'Netmask'), type: 'text', validate: 'netmask', placeholder: '255.255.255.255', clearWhenHidden: true,
		depends: { target: (tv: UciValue) => !text(tv).includes('/') }, help: aside('explain', t('sewr.core.routes.explain.for_a_target_without_prefix', 'For a target without /prefix; none: a single address')),
	} as const]),
	{
		option: 'gateway', label: t('sewr.core.common.gateway', 'Gateway'), type: 'text', validate: v6 ? 'ipv6' : 'ipv4', placeholder: aside('example', t('sewr.core.common.example.placeholder_eg_address', 'e.g. {address}', { address: v6 ? 'fe80::1' : '192.168.1.2' })),
		help: aside('explain', t('sewr.core.routes.explain.the_router_that_leads_there', '{family, select, ipv6 {The router that leads there; empty: the interface\'s own gateway if it has one, else the target is on the link} other {The router that leads there; empty: the interface\'s own gateway if it has one, else the target is on the link (0.0.0.0: on the link)}}', { family: v6 ? 'ipv6' : 'ipv4' })),
	},
	{ option: 'metric', label: t('sewr.core.routes.metric', 'Metric'), type: 'number', min: 0, placeholder: '0', help: aside('explain', t('sewr.core.routes.explain.of_routes_to_the_same', 'Of routes to the same target, the lowest is used')) },
	{ option: 'mtu', label: 'MTU', type: 'number', min: 64, max: 9000, placeholder: t('sewr.core.common.the_interfaces', 'the interface\'s'), help: aside('explain', t('sewr.core.routes.explain.larger_packets_on_this_route', 'Larger packets on this route are fragmented')) },
	{
		option: 'table', label: t('sewr.core.routes.routing_table', 'Routing table'), type: 'text', validate: table, suggestions: tableChoices, placeholder: 'main',
		help: aside('explain', t('sewr.core.routes.explain.a_number_or_a_name', 'A number, or a name from /etc/iproute2/rt_tables (main, local and default are the kernel\'s). Packets look in a table other than main only through an IP rule')),
	},
	{
		option: 'source', label: t('sewr.core.routes.source_address', 'Source address'), type: 'text', validate: v6 ? addr6 : addr4,
		help: v6 ? aside('explain', t('sewr.core.routes.explain.only_for_packets_from_this', 'Only for packets from this prefix (source routing)')) : aside('explain', t('sewr.core.routes.explain.the_address_the_router_sends', 'The address the router sends from to this target')),
	},
	{
		option: 'proto', label: t('sewr.core.routes.route_protocol', 'Route protocol'), type: 'text', validate: routeProto, placeholder: 'static',
		suggestions: [['static', 'static (4)'], ['boot', 'boot (3)'], ['kernel', 'kernel (2)'], ['unspec', 'unspec (0)']],
		help: aside('explain', t('sewr.core.routes.explain.route_protocol_help', 'What the kernel marks the route as made by (ip route\'s proto): a number, or a name netifd knows or finds in /etc/iproute2/rt_protos. A routing daemon tells its own routes by it')),
	},
	{ option: 'onlink', label: t('sewr.core.routes.gateway_on_the_link', 'Gateway on the link'), type: 'flag', help: aside('explain', t('sewr.core.routes.explain.even_if_it_isn_t', 'Even if it isn\'t in the interface\'s subnets (e.g. a provider\'s gateway outside them)')) },
	{ option: 'disabled', label: t('sewr.core.common.off', 'Off'), type: 'flag' },
];

// --- IP rules (policy routing)

// LuCI's rule types ('action'); '' is unicast: look up the table
const RULE_ACTIONS: Choice[] = perLocaleList((): Choice[] => [['', t('sewr.core.routes.rule_unicast', 'unicast (look up a table)')], ['unreachable', 'unreachable'], ['prohibit', 'prohibit'], ['blackhole', 'blackhole'], ['throw', 'throw']]);
const actionChoices = (ctx: { values: FormValues }): Choice[] =>
	text(ctx.values.action) === 'unicast' ? [['unicast', t('sewr.core.routes.rule_unicast', 'unicast (look up a table)')], ...RULE_ACTIONS.slice(1)] : RULE_ACTIONS;
const anyInterface = (ctx: { context?: RoutesContext }): Choice[] => [['', t('sewr.core.routes.any_interface', 'any')], ...interfaceChoices(ctx)];

// a rule's priority, a number if it has one
const prio = (v: FormValues) => (/^\d+$/.test(text(v.priority)) ? +text(v.priority) : undefined);

// A rule does something: it looks up a table, jumps, or drops (else netifd
// has nothing to tell the kernel); a jump goes to a later priority (the
// kernel refuses one back, or to itself)
const checkRule = (v: FormValues): FormErrors => {
	const errors: FormErrors = {};
	if (!text(v.lookup) && !text(v.goto) && ['', 'unicast'].includes(text(v.action)))
		errors.lookup = t('sewr.core.routes.a_rule_needs_a_table', 'A rule needs a table to look up, a rule to jump to, or a type other than unicast');
	const p = prio(v), g = text(v.goto);
	if (/^\d+$/.test(g) && p !== undefined && +g <= p) errors.goto = t('sewr.core.routes.a_jump_goes_to_a', 'A jump goes to a later rule: a priority above this one\'s ({priority})', { priority: p });
	return errors;
};

// Said, not blocking: a jump to a priority no rule here has, an unknown
// table name, a table with a type that drops (unused), two rules with one
// priority, an interface that isn't there
const hintRule = (v: FormValues, ctx: CheckContext<RoutesContext>): FormErrors => {
	const hints: FormErrors = {};
	const m = moves(ctx);
	const g = text(v.goto);
	if (/^\d+$/.test(g) && m('goto') && !ctx.rows.some((r, i) => i !== ctx.index && prio(r) === +g))
		hints.goto = t('sewr.core.routes.no_rule_here_has_priority', 'No rule here has priority {priority}: the jump goes on at the next rule after it', { priority: g });
	const tv = unknownTable(text(v.lookup), ctx.context);
	if (tv && m('lookup')) hints.lookup = tv;
	else if (text(v.lookup) && REJECTS.includes(text(v.action)) && ['lookup', 'action'].some(m))
		hints.lookup = t('sewr.core.routes.a_rule_looks_up_no', 'A {action} rule looks up no table: this one is unused', { action: text(v.action) });
	const p = prio(v);
	if (p !== undefined && on(v) && m('priority') && ctx.rows.some((r, i) => i !== ctx.index && on(r) && prio(r) === p))
		hints.priority = t('sewr.core.routes.another_rule_has_priority_both', 'Another rule has priority {priority}: both are kept, in the order they were added', { priority: p });
	for (const o of ['in', 'out'])
		if (text(v[o]) && m(o) && ctx.context && !ctx.context.interfaces.includes(text(v[o])))
			hints[o] = t('sewr.core.routes.theres_no_interface_netifd', 'There\'s no interface {interface}: netifd skips this rule', { interface: text(v[o]) });
	return hints;
};

// what a rule matches: "from 10.0.0.0/8 in lan mark 0x1", or every packet
export function ruleMatch(v: FormValues): string {
	const parts = [
		text(v.src) && t('sewr.core.routes.match_from', 'from {source}', { source: text(v.src) }),
		text(v.dest) && t('sewr.core.routes.match_to', 'to {destination}', { destination: text(v.dest) }),
		text(v.in) && t('sewr.core.routes.match_in', 'in {interface}', { interface: text(v.in) }),
		text(v.out) && t('sewr.core.routes.match_out', 'out {interface}', { interface: text(v.out) }),
		text(v.ipproto) && t('sewr.core.routes.match_protocol', 'protocol {protocol}', { protocol: text(v.ipproto) }),
		text(v.sport) && t('sewr.core.routes.source_port', 'source port {port}', { port: text(v.sport) }),
		text(v.dport) && t('sewr.core.common.summary_port', 'port {port}', { port: text(v.dport) }),
		text(v.mark) && t('sewr.core.common.summary_mark', 'mark {mark}', { mark: text(v.mark) }),
		text(v.tos) && t('sewr.core.routes.match_tos', 'TOS {tos}', { tos: text(v.tos) }),
		text(v.uidrange) && t('sewr.core.routes.match_user', 'user {users}', { users: text(v.uidrange) }),
	].filter(Boolean);
	const what = parts.length ? parts.join(' ') : t('sewr.core.routes.every_packet', 'every packet');
	return v.invert === '1' ? t('sewr.core.routes.match_not', 'not {match}', { match: what }) : what;
}

// what a rule does: "table vpn", "jump to 100", "blackhole"
export function ruleAction(v: FormValues): string {
	const action = text(v.action);
	if (REJECTS.includes(action)) return action;
	return [
		text(v.lookup) ? t('sewr.core.routes.action_table', 'table {table}', { table: text(v.lookup) }) : '',
		text(v.goto) ? t('sewr.core.routes.jump_to', 'jump to {priority}', { priority: text(v.goto) }) : '',
		text(v.suppress_prefixlength) ? t('sewr.core.routes.suppress_prefix', 'ignoring its routes of /{length} or shorter', { length: text(v.suppress_prefixlength) }) : '',
	].filter(Boolean).join(', ') || t('sewr.core.routes.action_nothing', 'nothing');
}

const ruleTitle = (v: FormValues) => `${ruleMatch(v)} → ${ruleAction(v)}`;
const ruleSummary = (v: FormValues, ctx?: RoutesContext): string => [
	prio(v) !== undefined ? t('sewr.core.routes.summary_priority', 'priority {priority}', { priority: prio(v)! }) : t('sewr.core.routes.priority_auto', 'priority auto'),
	...['in', 'out'].map(o => (text(v[o]) && ctx && !ctx.interfaces.includes(text(v[o])) ? t('sewr.core.routes.isn_t_there_netifd_skips', '{interface} isn\'t there (netifd skips it)', { interface: text(v[o]) }) : '')),
	v.disabled === '1' ? t('sewr.core.routes.rule_off', 'off') : '',
].filter(Boolean).join(' · ');

const ruleFields = (v6: boolean): FormDef<RoutesContext>['sections'][number]['fields'] => [
	{ option: 'priority', label: t('sewr.core.routes.priority', 'Priority'), type: 'number', min: 0, max: U32, placeholder: t('sewr.core.common.placeholder_auto', 'auto'), help: aside('explain', t('sewr.core.routes.explain.rules_go_lowest_first_without', 'Rules go lowest first; without one, the kernel puts it just before the last it has')) },
	{
		option: 'action', label: t('sewr.core.routes.rule_type', 'Rule type'), type: 'select', choices: actionChoices,
		help: aside('explain', t('sewr.core.routes.explain.unicast_look_up_the_table', 'unicast: look up the table; unreachable, prohibit, blackhole: drop (with an error back, or silently); throw: stop, as if no table had a route')),
	},
	{ option: 'in', label: t('sewr.core.routes.incoming_interface', 'Incoming interface'), type: 'select', choices: anyInterface, help: aside('explain', t('sewr.core.routes.explain.packets_that_came_in_on', 'Packets that came in on it (loopback: the router\'s own)')) },
	{ option: 'src', label: t('sewr.core.routes.rule_source', 'Source'), type: 'text', validate: v6 ? addr6 : addr4, placeholder: t('sewr.core.common.placeholder_any', 'any'), help: aside('explain', t('sewr.core.routes.explain.packets_from_this_address_or', 'Packets from this address or network')) },
	{ option: 'out', label: t('sewr.core.routes.outgoing_interface', 'Outgoing interface'), type: 'select', choices: anyInterface, help: aside('explain', t('sewr.core.routes.explain.packets_the_router_sends_from', 'Packets the router sends from a socket bound to it')) },
	{ option: 'dest', label: t('sewr.core.routes.destination', 'Destination'), type: 'text', validate: v6 ? addr6 : addr4, placeholder: t('sewr.core.common.placeholder_any', 'any'), help: aside('explain', t('sewr.core.routes.explain.packets_to_this_address_or', 'Packets to this address or network')) },
	{
		option: 'ipproto', label: t('sewr.core.routes.ip_protocol', 'IP protocol'), type: 'text', validate: ipproto, placeholder: t('sewr.core.common.placeholder_any', 'any'),
		suggestions: [['tcp', 'tcp (6)'], ['udp', 'udp (17)'], v6 ? ['ipv6-icmp', 'ipv6-icmp (58)'] : ['icmp', 'icmp (1)']],
	},
	{ option: 'sport', label: t('sewr.core.routes.rule_source_port', 'Source port'), type: 'text', validate: portrange, placeholder: '0-65535' },
	{ option: 'dport', label: t('sewr.core.routes.destination_port', 'Destination port'), type: 'text', validate: portrange, placeholder: '0-65535' },
	{
		option: 'lookup', label: t('sewr.core.routes.table', 'Table'), type: 'text', validate: table, suggestions: tableChoices,
		help: aside('explain', t('sewr.core.routes.explain.the_routing_table_to_look', 'The routing table to look up: a number, or a name from /etc/iproute2/rt_tables (main, local and default are the kernel\'s)')),
	},
	{ option: 'goto', label: t('sewr.core.routes.jump_to_rule', 'Jump to rule'), type: 'number', min: 0, max: U32, placeholder: t('sewr.core.common.placeholder_none', 'none'), help: aside('explain', t('sewr.core.routes.explain.go_on_at_the_rule', 'Go on at the rule with this priority')) },
	{ option: 'mark', label: t('sewr.core.common.firewall_mark', 'Firewall mark'), type: 'text', validate: fwmark, placeholder: '0x1/0xf', help: aside('explain', t('sewr.core.routes.explain.the_mark_optionally_with_a', 'The mark, optionally with a mask: 0xff matches mark 255, 0x0/0x1 any even mark')) },
	{ option: 'tos', label: t('sewr.core.routes.type_of_service', 'Type of service'), type: 'number', min: 0, max: 255, placeholder: t('sewr.core.common.placeholder_any', 'any') },
	{ option: 'uidrange', label: t('sewr.core.routes.user_id', 'User ID'), type: 'text', validate: uidrange, placeholder: '1000-1005', help: aside('explain', t('sewr.core.routes.explain.the_router_s_own_packets', 'The router\'s own packets, sent by these users')) },
	{
		option: 'suppress_prefixlength', label: t('sewr.core.routes.ignore_routes_of_prefix_length', 'Ignore routes of prefix length'), type: 'number', min: 0, max: v6 ? 128 : 32, placeholder: v6 ? '64' : '24',
		help: aside('explain', t('sewr.core.routes.explain.a_route_the_table_gives', 'A route the table gives with this prefix length or shorter is ignored: 0 ignores its default route')),
	},
	{ option: 'invert', label: t('sewr.core.routes.invert_the_match', 'Invert the match'), type: 'flag', help: aside('explain', t('sewr.core.routes.explain.the_rule_is_for_the', 'The rule is for the packets that don\'t match')) },
	{ option: 'disabled', label: t('sewr.core.common.off', 'Off'), type: 'flag' },
];

const ruleSection = (v6: boolean): FormDef<RoutesContext>['sections'][number] => ({
	id: v6 ? 'rules6' : 'rules',
	title: v6 ? t('sewr.core.routes.ipv6_rules', 'IPv6 rules') : t('sewr.core.routes.ipv4_rules', 'IPv4 rules'),
	...(v6 ? {} : {
		help: aside('explain', t('sewr.core.routes.explain.policy_routing_which_routing_table', 'Policy routing: which routing table a packet looks up, by where it comes from, where it goes and its marks. Rules go by priority, lowest first; the kernel\'s own (local at 0, main at 32766, default at 32767) stay.')),
	}),
	type: v6 ? 'rule6' : 'rule',
	rowTitle: ruleTitle,
	summary: ruleSummary,
	add: { label: v6 ? t('sewr.core.routes.add_an_ipv6_rule', 'Add an IPv6 rule') : t('sewr.core.routes.add_an_ipv4_rule', 'Add an IPv4 rule') },
	remove: true,
	sortable: true,
	locked: ruleLock,
	empty: v6 ? t('sewr.core.routes.no_ipv6_rules', 'No IPv6 rules.') : t('sewr.core.routes.no_ipv4_rules', 'No IPv4 rules.'),
	check: checkRule,
	hint: hintRule,
	fields: ruleFields(v6),
});

export const routeSettings: FormDef<RoutesContext> = perLocale((): FormDef<RoutesContext> => ({
	config: 'network',
	context: loadRoutesContext,
	sections: [
		{
			id: 'routes',
			title: t('sewr.core.routes.ipv4_routes', 'IPv4 routes'),
			help: aside('explain', t('sewr.core.routes.explain.networks_the_router_reaches_through', 'Networks the router reaches through another router (a gateway), or directly on an interface\'s link.')),
			type: 'route',
			rowTitle: rowTitle(false),
			summary: routeSummary(false),
			add: { label: t('sewr.core.routes.add_an_ipv4_route', 'Add an IPv4 route'), values: { interface: 'lan' } },
			remove: true,
			sortable: true,
			locked: routeLock,
			empty: t('sewr.core.routes.no_static_ipv4_routes', 'No static IPv4 routes.'),
			hint: hintRoute(false),
			fields: fields(false),
		},
		{
			id: 'routes6',
			title: t('sewr.core.routes.ipv6_routes', 'IPv6 routes'),
			type: 'route6',
			rowTitle: rowTitle(true),
			summary: routeSummary(true),
			add: { label: t('sewr.core.routes.add_an_ipv6_route', 'Add an IPv6 route'), values: { interface: 'lan' } },
			remove: true,
			sortable: true,
			locked: routeLock,
			empty: t('sewr.core.routes.no_static_ipv6_routes', 'No static IPv6 routes.'),
			hint: hintRoute(true),
			fields: fields(true),
		},
		ruleSection(false),
		ruleSection(true),
	],
}));

// --- the live routes

export interface LiveRoute {
	interface: string;
	device?: string;
	v6: boolean;
	target: string;   // address/prefix
	gateway?: string; // none: on the link
	metric?: number;
	table?: string;
	mtu?: number;
}

const unset = (a: unknown) => !a || a === '0.0.0.0' || a === '::';

// the routes netifd has set up, per interface, by family, then target
export function parseLiveRoutes(dump: Json): LiveRoute[] {
	const out: LiveRoute[] = [];
	for (const i of dump?.interface ?? []) for (const r of i.route ?? []) {
		if (typeof r?.target !== 'string') continue;
		out.push({
			interface: i.interface,
			device: i.l3_device ?? i.device,
			v6: r.target.includes(':'),
			target: `${r.target}/${r.mask ?? (r.target.includes(':') ? 128 : 32)}`,
			...(unset(r.nexthop) ? {} : { gateway: r.nexthop }),
			...(typeof r.metric === 'number' ? { metric: r.metric } : {}),
			...(r.table !== undefined && !MAIN.includes(String(r.table)) ? { table: String(r.table) } : {}),
			...(typeof r.mtu === 'number' ? { mtu: r.mtu } : {}),
		});
	}
	return out.sort((a, b) => Number(a.v6) - Number(b.v6) || a.target.localeCompare(b.target, undefined, { numeric: true }));
}

// netifd's routes now; throws when the session is gone
export async function loadLiveRoutes(ubus: Ubus): Promise<Section<LiveRoute[]>> {
	const [r] = await ubus.batch<Json>([call('network.interface', 'dump')]);
	if (!r.ok && r.error.accessDenied) throw r.error;
	return r.ok ? { status: 'ok', data: parseLiveRoutes(r.data) } : unavailable(r.error);
}
