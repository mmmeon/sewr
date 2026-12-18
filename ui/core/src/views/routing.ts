// Routing: the kernel's routing tables and, with the private-sewr-watch-hosts grant,
// its neighbours (ARP and IPv6) named from the DHCP leases. And the Routes
// page's routes netifd has set up now (live routes).

import type { Section } from '../load.ts';
import type { KernelRoute, Neighbour, NeighbourState, PolicyRoute, PolicyRule, Routing } from '../netstate.ts';
import type { LiveRoute } from '../routes.ts';
import { around, type Column, mapSection, NONE, statsText, type Tone, type ViewRow } from './common.ts';
import { perLocaleList, t } from '../i18n.ts';
import { aside, protect } from '../locale.ts';

export const ROUTING_POLL_MS = 10_000;
export const LIVE_ROUTES_POLL_MS = 10_000;

const isDefault = (target: string) => target === '0.0.0.0/0' || target === '::/0';
export const DEFAULT_NOTE = () => t('sewr.core.views.routing.default_note', '(default)');

export type RouteColumn = 'target' | 'via' | 'device' | 'metric';

export const routeColumns: Column<RouteColumn>[] = perLocaleList((): Column<RouteColumn>[] => ([
	{ key: 'target', header: t('sewr.core.views.routing.route_target', 'Target') },
	{ key: 'via', header: t('sewr.core.views.routing.via', 'Via') },
	{ key: 'device', header: t('sewr.core.common.device', 'Device') },
	{ key: 'metric', header: t('sewr.core.routes.metric', 'Metric') },
]));

export interface RouteRow extends ViewRow<RouteColumn> {
	target: string;
	isDefault: boolean; // said after it: DEFAULT_NOTE
	via: string;
	viaWord: boolean;   // via is a word (unreachable, directly), not an address
}

export const routeRows = (items: KernelRoute[]): RouteRow[] => items.map((r, i) => {
	const via = r.reject ? t('sewr.core.views.routing.unreachable', 'unreachable') : r.gateway ?? t('sewr.core.views.routing.directly', 'directly');
	const d = isDefault(r.target);
	return {
		key: `${r.target}/${r.dev}/${i}`, target: r.target, isDefault: d, via, viaWord: !!r.reject || !r.gateway,
		cells: { target: d ? `${r.target} ${DEFAULT_NOTE()}` : r.target, via, device: r.dev, metric: String(r.metric) },
	};
});

// --- IPv4 policy routing: the rules, and the tables besides main

export type RuleColumn = 'priority' | 'rule';

export const ruleColumns: Column<RuleColumn>[] = perLocaleList((): Column<RuleColumn>[] => ([
	{ key: 'priority', header: t('sewr.core.routes.priority', 'Priority') },
	{ key: 'rule', header: t('sewr.core.views.routing.rule', 'Rule') },
]));

export interface RuleRow extends ViewRow<RuleColumn> {
	rule: PolicyRule;
	tone?: Tone; // off: detached or unresolved
}

export const ruleRows = (items: PolicyRule[]): RuleRow[] => items.map((r, i) => ({
	key: `${r.priority}/${i}`, rule: r, ...(r.off ? { tone: 'off' as Tone } : {}),
	cells: { priority: String(r.priority), rule: r.rule },
}));

export type TableRouteColumn = 'table' | RouteColumn;

export const tableRouteColumns: Column<TableRouteColumn>[] = perLocaleList((): Column<TableRouteColumn>[] => ([{ key: 'table', header: t('sewr.core.routes.table', 'Table') }, ...routeColumns]));

export interface TableRouteRow extends ViewRow<TableRouteColumn> {
	route: PolicyRoute;
	isDefault: boolean;
	via: string;
	viaWord: boolean;
}

export const tableRouteRows = (items: PolicyRoute[]): TableRouteRow[] => items.map((r, i) => {
	const via = r.type ?? r.gateway ?? t('sewr.core.views.routing.directly', 'directly');
	const d = isDefault(r.target);
	return {
		key: `${r.table}/${r.target}/${r.dev}/${i}`, route: r, isDefault: d, via, viaWord: !!r.type || !r.gateway,
		cells: { table: r.table, target: d ? `${r.target} ${DEFAULT_NOTE()}` : r.target, via, device: r.dev ?? NONE, metric: String(r.metric ?? 0) },
	};
});

export type NeighbourColumn = 'address' | 'host' | 'mac' | 'device' | 'state';

export const neighbourColumns: Column<NeighbourColumn>[] = perLocaleList((): Column<NeighbourColumn>[] => ([
	{ key: 'address', header: t('sewr.core.common.address', 'Address') },
	{ key: 'host', header: t('sewr.core.common.host', 'Host') },
	{ key: 'mac', header: 'MAC' },
	{ key: 'device', header: t('sewr.core.common.device', 'Device') },
	{ key: 'state', header: t('sewr.core.views.routing.neighbour_state', 'State') },
]));

// how a neighbour's state looks: answering, unsure, failing, nothing
export const neighbourTone: Record<NeighbourState, Tone> = {
	reachable: 'good', permanent: 'good', noarp: 'good', stale: 'warn', delay: 'warn', probe: 'warn', failed: 'bad', incomplete: 'bad', none: 'off', unknown: 'off',
};

export interface NeighbourRow extends ViewRow<NeighbourColumn> {
	neighbour: Neighbour;
	routerNote?: string; // "(router)"
	tone: Tone;
}

// a neighbour's state (the kernel's NUD state) in words
export const neighbourStateText = (s: NeighbourState) => t('sewr.core.views.routing.neighbour_state_words', '{state, select, reachable {reachable} stale {stale} delay {delay} probe {probe} failed {failed} incomplete {incomplete} permanent {permanent} noarp {no ARP} none {none} other {unknown}}', { state: s });

export const neighbourRows = (items: Neighbour[]): NeighbourRow[] => items.map(n => ({
	key: `${n.ip}/${n.dev}`, neighbour: n, routerNote: n.router ? t('sewr.core.views.routing.router_note', '(router)') : undefined, tone: neighbourTone[n.state],
	cells: { address: n.router ? t('sewr.core.views.routing.router', '{ip} (router)', { ip: n.ip }) : n.ip, host: n.hostname ?? NONE, mac: n.mac ?? NONE, device: n.dev, state: neighbourStateText(n.state) },
}));

export const NONE_LISTED = () => t('sewr.core.common.none_listed', 'None.');

export interface RoutingView {
	routes: Section<{ ipv4: RouteRow[]; ipv6: RouteRow[]; note: string; truncated?: string }>;
	// IPv4's rules and other tables (an older sewr: unavailable)
	policy: Section<{ rules: RuleRow[]; tables: TableRouteRow[]; note: string; tablesNote: string; errors: string[]; truncated?: string }>;
	// undefined: not loaded, without the grant (noNeighbours says why)
	neighbours?: Section<{ rows: NeighbourRow[]; note: string; source?: string; truncated?: string }>;
	noNeighbours: readonly [before: string, group: string, after: string]; // the ACL group as code
	staticHint: readonly [before: string, link: string, after: string]; // where static routes are set: a link to the Routes page ('' while explanations are hidden)
	footer: string;
}

export const routingView = (data: Routing): RoutingView => ({
	routes: mapSection(data.routes, r => ({
		ipv4: routeRows(r.ipv4),
		ipv6: routeRows(r.ipv6),
		note: aside('explain', r.hidden6
			? t('sewr.core.views.routing.explain.what_the_kernel_routes_hidden', 'What the kernel routes by now: IPv4\'s main table (its other tables below), and IPv6\'s from every table, policy routing\'s included (the router\'s own addresses, multicast and cached routes left out: {hidden}).', { hidden: r.hidden6 })
			: t('sewr.core.views.routing.explain.what_the_kernel_routes_by', 'What the kernel routes by now: IPv4\'s main table (its other tables below), and IPv6\'s from every table, policy routing\'s included (the router\'s own addresses, multicast and cached routes left out).')),
		truncated: r.truncated ? protect('warning', t('sewr.core.views.routing.the_tables_are_longer_than', 'The tables are longer than the router hands over; only the start is shown.')) : undefined,
	})),
	policy: mapSection(data.policy, p => ({
		rules: ruleRows(p.rules),
		tables: tableRouteRows(p.routes),
		note: aside('explain', t('sewr.core.views.routing.explain.which_table_a_packet_looks', 'Which table a packet looks up (IPv4): the rules in priority order, the first that matches and finds a route wins.')),
		tablesNote: aside('explain', t('sewr.core.views.routing.explain.ipv4_s_tables_besides_main', 'IPv4\'s tables besides main and local (the router\'s own addresses).')),
		errors: p.errors,
		truncated: p.truncated ? protect('warning', t('sewr.core.views.routing.more_than_the_router_hands', 'More than the router hands over; only the start is shown.')) : undefined,
	})),
	neighbours: data.neighbours && mapSection(data.neighbours, n => ({
		rows: neighbourRows(n.list),
		note: aside('explain', t('sewr.core.views.routing.explain.neighbours_note', 'The devices the router has talked to directly lately, with what it knows of each (ARP for IPv4, neighbour discovery for IPv6); names from the DHCP leases.')),
		source: n.note,
		truncated: n.truncated ? protect('warning', t('sewr.core.views.routing.more_neighbours_than_the_router', 'More neighbours than the router hands over; only the start is shown.')) : undefined,
	})),
	noNeighbours: around(group => protect('state', t('sewr.core.views.routing.neighbours_need_grant', 'Not shown: the neighbour table lists every device on the LAN, which needs the {group} grant.', { group })), 'private-sewr-watch-hosts'),
	staticHint: around(page => aside('explain', t('sewr.core.views.routing.explain.static_routes_are_set_on', 'Static routes are set on the {page} page.', { page })), t('sewr.core.pages.title.routes', 'Routes')),
	footer: statsText(data),
});

// --- what netifd has set up (the Routes page)

export type LiveRouteColumn = 'target' | 'gateway' | 'interface' | 'metric';

export const liveRouteColumns: Column<LiveRouteColumn>[] = perLocaleList((): Column<LiveRouteColumn>[] => ([
	{ key: 'target', header: t('sewr.core.views.routing.route_target', 'Target') },
	{ key: 'gateway', header: t('sewr.core.common.gateway', 'Gateway') },
	{ key: 'interface', header: t('sewr.core.common.interface', 'Interface') },
	{ key: 'metric', header: t('sewr.core.routes.metric', 'Metric') },
]));

export interface LiveRouteRow extends ViewRow<LiveRouteColumn> {
	route: LiveRoute;
	isDefault: boolean;
	gateway: string;
	onLink: boolean;      // gateway is the words "on the link"
	deviceNote?: string;  // "(eth0)"
	tableNote?: string;   // "· table 100"
	metric: string;
	mtuNote?: string;     // "· MTU 1400"
}

export const liveRouteRows = (routes: LiveRoute[]): LiveRouteRow[] => routes.map(r => {
	const d = isDefault(r.target), gateway = r.gateway ?? t('sewr.core.views.routing.on_the_link', 'on the link');
	const deviceNote = r.device ? `(${r.device})` : undefined, tableNote = r.table ? `· ${t('sewr.core.routes.action_table', 'table {table}', { table: r.table })}` : undefined;
	const metric = String(r.metric ?? 0), mtuNote = r.mtu ? `· MTU ${r.mtu}` : undefined;
	return {
		key: `${r.interface}${r.target}${r.gateway}${r.metric}${r.table}`, route: r, isDefault: d, gateway, onLink: !r.gateway,
		deviceNote, tableNote, metric, mtuNote,
		cells: {
			target: d ? `${r.target} ${DEFAULT_NOTE()}` : r.target,
			gateway,
			interface: [r.interface, deviceNote, tableNote].filter(Boolean).join(' '),
			metric: [metric, mtuNote].filter(Boolean).join(' '),
		},
	};
});

// what packages add to the list (views/list-extras.ts: columns only), and what a row's matched by
export const ROUTES_LIST = { column: 'routes.column' };
export const routeKeys = ({ route: r }: Pick<LiveRouteRow, 'route'>) => ({ target: r.target, interface: r.interface, table: r.table === undefined ? '' : String(r.table) });

export const LIVE_ROUTES_TITLE = () => t('sewr.core.views.routing.live_routes_title', 'Routes now');
export const LIVE_ROUTES_NOTE = () => aside('explain', t('sewr.core.views.routing.explain.live_routes_note', 'What netifd has set up: static routes of interfaces that are up, and those the interfaces\' protocols brought. Not shown: the subnets of the interfaces\' own addresses.'));

// said below the page (LuCI's routes page has nothing more)
export const ROUTES_FOOT_NOTE = () => aside('explain', t('sewr.core.views.routing.explain.routes_foot_note', 'Routes on an interface come and go with it.'));
