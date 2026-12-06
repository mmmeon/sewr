// Routes: the static IPv4 and IPv6 routes (network config), and below them
// the routes netifd has set up now, static ones and those the interfaces'
// protocols brought (a DHCP default route; core's liveRouteRows).

import {
	DEFAULT_NOTE, LIVE_ROUTES_NOTE, LIVE_ROUTES_POLL_MS, LIVE_ROUTES_TITLE, liveRouteColumns, type LiveRouteRow, liveRouteRows, loadLiveRoutes, type Loader, mapSection,
	NONE_LISTED, routeKeys, routeSettings, ROUTES_FOOT_NOTE, ROUTES_LIST, type Section, t, type LiveRoute,
} from '@sewr/core';
import { usePoll } from '../hooks.ts';
import type { ScreenProps } from '../pages.ts';
import { Card, Heads } from '../parts.tsx';
import { ExtrasCells, type Extras, extrasHeads, ExtrasNotes, useExtras } from '../extras.tsx';
import { SettingsFormView, useSettingsForm } from '../settings.tsx';

export default function RoutesScreen(props: ScreenProps) {
	const settings = useSettingsForm(routeSettings, props);
	const live = usePoll((): Loader<Section<LiveRoute[]>> => ({ load: () => loadLiveRoutes(props.ubus) }), [props.ubus], props.onExpired, LIVE_ROUTES_POLL_MS);

	const shown = live.data?.status === 'ok' ? liveRouteRows(live.data.data) : undefined;
	const extras = useExtras(props, ROUTES_LIST, shown?.map(routeKeys));
	return (
		<main class="page">
			<SettingsFormView settings={settings} writable={props.writable} elsewhere={props.editingElsewhere} deciding={!props.lockKnown} />
			{live.data && <Card title={LIVE_ROUTES_TITLE()} section={mapSection(live.data, liveRouteRows)}>
				{rows => <LiveRoutes rows={rows} extras={extras} />}
			</Card>}
			<ExtrasNotes extras={extras} />
			{ROUTES_FOOT_NOTE() && <p class="muted small">{ROUTES_FOOT_NOTE()}</p>}
		</main>
	);
}

function LiveRoutes({ rows, extras }: { rows: LiveRouteRow[]; extras: Extras }) {
	return <>
		{LIVE_ROUTES_NOTE() && <p class="muted">{LIVE_ROUTES_NOTE()}</p>}
		{!rows.length ? <p class="muted" data-state="empty">{NONE_LISTED()}</p> : <table class="stack">
			<Heads columns={extrasHeads(liveRouteColumns, extras)} />
			<tbody>
				{rows.map(r => (
					<tr key={r.key}>
						<td data-label={t('sewr.core.views.routing.route_target', 'Target')} class="addr">{r.route.target}{r.isDefault && <> <span class="muted">{DEFAULT_NOTE()}</span></>}</td>
						<td data-label={t('sewr.core.common.gateway', 'Gateway')} class="addr">{r.onLink ? <span class="muted">{r.gateway}</span> : r.gateway}</td>
						<td data-label={t('sewr.core.common.interface', 'Interface')}>{r.route.interface}{r.deviceNote && <span class="muted"> {r.deviceNote}</span>}{r.tableNote && <span class="muted"> {r.tableNote}</span>}</td>
						<td data-label={t('sewr.core.routes.metric', 'Metric')}>{r.metric}{r.mtuNote && <span class="muted"> {r.mtuNote}</span>}</td>
						<ExtrasCells extras={extras} row={routeKeys(r)} />
					</tr>
				))}
			</tbody>
		</table>}
	</>;
}
