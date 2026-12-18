// The kernel's routing tables and, with the private-sewr-watch-hosts grant, its
// neighbours (ARP and IPv6) named from the DHCP leases (core's
// routingView). One request every ROUTING_POLL_MS while open and visible.

import {
	DEFAULT_NOTE, loadRouting, monitorAccess, neighbourColumns, type NeighbourRow, NONE_LISTED, routeColumns, type RouteRow, ROUTING_POLL_MS, routingView,
	ruleColumns, type RuleRow, tableRouteColumns, type TableRouteRow,
} from '@sewr/core';
import { usePoll } from '../hooks.ts';
import { useAccess } from '../screen-hooks.ts';
import type { ScreenProps } from '../pages.ts';
import { Card, Dot, Footer, Heads, LoadError, None, Pending } from '../parts.tsx';
import { t } from '@sewr/core';

export default function RoutingScreen({ ubus, onExpired }: ScreenProps) {
	const access = useAccess(ubus, [monitorAccess.neighbours], onExpired);
	if (!access.known) return <main class="page"><RoutingPending /></main>;
	return <Routing ubus={ubus} onExpired={onExpired} hosts={access.may(monitorAccess.neighbours)} />;
}

function Routing({ ubus, onExpired, hosts }: Pick<ScreenProps, 'ubus' | 'onExpired'> & { hosts: boolean }) {
	const { data, error, stale } = usePoll(() => ({ load: () => loadRouting(ubus, hosts) }), [ubus, hosts], onExpired, ROUTING_POLL_MS, { session: ubus, key: `routing:${hosts}` });
	const v = data && routingView(data);
	return (
		<main class="page" aria-busy={stale || undefined}>
			<LoadError error={error} />
			{!v ? <RoutingPending /> : <>
				<Card title={t('sewr.core.pages.title.routes', 'Routes')} section={v.routes}>
					{r => <>
						<p class="muted small">{r.note} {v.staticHint[0]}{v.staticHint[1] && <a href="#/routes">{v.staticHint[1]}</a>}{v.staticHint[2]}</p>
						{r.truncated && <p class="notice" data-state="warn">{r.truncated}</p>}
						<RouteTable title="IPv4" rows={r.ipv4} />
						<RouteTable title="IPv6" rows={r.ipv6} />
					</>}
				</Card>
				<Card title={t('sewr.core.common.policy_routing', 'Policy routing')} section={v.policy}>
					{p => <>
						{p.note && <p class="muted small">{p.note}</p>}
						{p.errors.map(e => <p key={e} class="notice" data-state="warn">{e}</p>)}
						{p.truncated && <p class="notice" data-state="warn">{p.truncated}</p>}
						<h3>{t('sewr.core.routes.ipv4_rules', 'IPv4 rules')}</h3>
						<Rules rows={p.rules} />
						<h3>{t('sewr.core.common.other_tables', 'Other tables')}</h3>
						{p.tablesNote && <p class="muted small">{p.tablesNote}</p>}
						<TableRoutes rows={p.tables} />
					</>}
				</Card>
				{v.neighbours ? <Card title={t('sewr.core.common.neighbours', 'Neighbours')} section={v.neighbours}>
					{n => <>
						{n.note && <p class="muted small">{n.note}</p>}
						{n.source && <p class="notice" data-state="warn">{n.source}</p>}
						{n.truncated && <p class="notice" data-state="warn">{n.truncated}</p>}
						<Neighbours rows={n.rows} />
					</>}
				</Card> : <section class="card"><h2>{t('sewr.core.common.neighbours', 'Neighbours')}</h2>
					<p class="muted">{v.noNeighbours[0]}<code>{v.noNeighbours[1]}</code>{v.noNeighbours[2]}</p></section>}
				<Footer text={v.footer} />
			</>}
		</main>
	);
}

// the page laid out before its reply: its cards' headings
const RoutingPending = () => <>
	<Pending title={t('sewr.core.pages.title.routes', 'Routes')} />
	<Pending title={t('sewr.core.common.policy_routing', 'Policy routing')} />
	<Pending title={t('sewr.core.common.neighbours', 'Neighbours')} />
</>;

function RouteTable({ title, rows }: { title: string; rows: RouteRow[] }) {
	return <>
		<h3>{title}</h3>
		{!rows.length ? <p class="muted" data-state="empty">{NONE_LISTED()}</p> : <table class="stack">
			<Heads columns={routeColumns} />
			<tbody>
				{rows.map(r => (
					<tr key={r.key}>
						<td data-label={t('sewr.core.views.routing.route_target', 'Target')} class="addr">{r.target}{r.isDefault && <> <span class="muted">{DEFAULT_NOTE()}</span></>}</td>
						<td data-label={t('sewr.core.views.routing.via', 'Via')} class="addr">{r.viaWord ? <span class="muted">{r.via}</span> : r.via}</td>
						<td data-label={t('sewr.core.common.device', 'Device')}>{r.cells.device}</td>
						<td data-label={t('sewr.core.routes.metric', 'Metric')}>{r.cells.metric}</td>
					</tr>
				))}
			</tbody>
		</table>}
	</>;
}

function Rules({ rows }: { rows: RuleRow[] }) {
	if (!rows.length) return <p class="muted" data-state="empty">{NONE_LISTED()}</p>;
	return (
		<table class="stack">
			<Heads columns={ruleColumns} />
			<tbody>
				{rows.map(r => (
					<tr key={r.key}>
						<td data-label={t('sewr.core.routes.priority', 'Priority')}>{r.cells.priority}</td>
						<td data-label={t('sewr.core.views.routing.rule', 'Rule')} class="mono">{r.tone ? <span class="muted">{r.cells.rule}</span> : r.cells.rule}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

function TableRoutes({ rows }: { rows: TableRouteRow[] }) {
	if (!rows.length) return <p class="muted" data-state="empty">{NONE_LISTED()}</p>;
	return (
		<table class="stack">
			<Heads columns={tableRouteColumns} />
			<tbody>
				{rows.map(r => (
					<tr key={r.key}>
						<td data-label={t('sewr.core.routes.table', 'Table')}>{r.cells.table}</td>
						<td data-label={t('sewr.core.views.routing.route_target', 'Target')} class="addr">{r.route.target}{r.isDefault && <> <span class="muted">{DEFAULT_NOTE()}</span></>}</td>
						<td data-label={t('sewr.core.views.routing.via', 'Via')} class="addr">{r.viaWord ? <span class="muted">{r.via}</span> : r.via}</td>
						<td data-label={t('sewr.core.common.device', 'Device')}>{r.cells.device}</td>
						<td data-label={t('sewr.core.routes.metric', 'Metric')}>{r.cells.metric}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

function Neighbours({ rows }: { rows: NeighbourRow[] }) {
	if (!rows.length) return <p class="muted" data-state="empty">{NONE_LISTED()}</p>;
	return (
		<table class="stack">
			<Heads columns={neighbourColumns} />
			<tbody>
				{rows.map(r => (
					<tr key={r.key}>
						<td data-label={t('sewr.core.common.address', 'Address')} class="addr">{r.neighbour.ip}{r.routerNote && <span class="muted"> {r.routerNote}</span>}</td>
						<td data-label={t('sewr.core.common.host', 'Host')}>{r.neighbour.hostname ?? <None />}</td>
						<td data-label="MAC" class="mono">{r.neighbour.mac ?? <None />}</td>
						<td data-label={t('sewr.core.common.device', 'Device')}>{r.cells.device}</td>
						<td data-label={t('sewr.core.views.routing.neighbour_state', 'State')}><Dot tone={r.tone} label={r.cells.state} /> {r.cells.state}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}
