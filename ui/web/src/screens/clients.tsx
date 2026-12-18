import { clientColumns, PENDING, clientKeys, type ClientRow, CLIENTS_LIST, CLIENTS_POLL_MS, ClientsLoader, clientsView, NO_CLIENTS, SignalHistory, SSID_MISSING, t } from '@sewr/core';
import { Fragment } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { LineChart } from '../chart.tsx';
import { usePoll } from '../hooks.ts';
import { Card, Dot, Footer, Heads, LoadError, None, TableFrame } from '../parts.tsx';
import { ExtrasBelow, ExtrasCells, type Extras, extrasHeads, ExtrasNotes, useExtras } from '../extras.tsx';
import type { ScreenProps } from '../pages.ts';

export default function ClientsScreen(props: ScreenProps) {
	const { ubus, onExpired } = props;
	const { data, error, refresh, stale } = usePoll(() => new ClientsLoader(ubus), [ubus], onExpired, CLIENTS_POLL_MS, { session: ubus, key: 'clients' });
	// the signal chart: from the same polls as the list (not a cached one), kept in this page only
	const [history] = useState(() => new SignalHistory(CLIENTS_POLL_MS));
	const [, setTick] = useState(0);
	useEffect(() => {
		if (!data || stale) return;
		history.add(data);
		setTick(tv => tv + 1);
	}, [data]);

	const v = data && clientsView(data);
	const shown = v?.stations.status === 'ok' ? v.stations.data.rows : undefined;
	const extras = useExtras(props, CLIENTS_LIST, shown?.map(s => clientKeys(s)), { done: refresh });
	return (
		<main class="page" aria-busy={stale || undefined}>
			<LoadError error={error} />
			<Card title={t('sewr.core.pages.title.wireless_clients', 'Wireless clients')} section={v?.stations ?? PENDING} frame={<TableFrame columns={clientColumns} />}>
				{s => <Stations rows={s.rows} summary={s.summary} extras={extras} />}
			</Card>
			{v && <>
				<ExtrasNotes extras={extras} />
				{v.stations.status === 'ok' && <SignalChart history={history} />}
				<Footer text={v.footer} />
			</>}
		</main>
	);
}

function Stations({ rows, summary, extras }: { rows: ClientRow[]; summary: string; extras: Extras }) {
	if (!rows.length) return <p class="muted" data-state="empty">{NO_CLIENTS()}</p>;
	return <>
		<p class="muted">{summary}</p>
		<table class="stack">
			<Heads columns={extrasHeads(clientColumns, extras)} />
			<tbody>
				{rows.map(s => <Fragment key={s.key}>
					<tr>
						<td data-label={t('sewr.core.views.clients.client_column', 'Client')}>
							{s.nameIsMac ? <span class="mono">{s.name}</span> : s.name}
							{s.mac && <div class="muted small">
								{s.address && <>{s.address} · </>}<span class="mono">{s.mac}</span>
							</div>}
						</td>
						<td data-label={t('sewr.core.common.wifi_network', 'Network')}>
							{s.ssid ?? <span class="muted">{SSID_MISSING()}</span>}
							{s.band && <span class="muted"> · {s.band}</span>}
						</td>
						<td data-label={t('sewr.core.common.signal', 'Signal')}>
							{!s.signal ? <None /> : <><Dot tone={s.signal.tone} label={s.signal.level} /> {s.signal.text}</>}
						</td>
						<td data-label={t('sewr.core.common.rate', 'Rate')}>{s.rate}</td>
						<td data-label={t('sewr.core.common.traffic', 'Traffic')}>{s.traffic ?? <None />}</td>
						<td data-label={t('sewr.core.views.clients.connected', 'Connected')}>{s.connected ?? <None />}</td>
						<ExtrasCells extras={extras} row={clientKeys(s)} />
					</tr>
					<ExtrasBelow extras={extras} row={clientKeys(s)} span={clientColumns.length} />
				</Fragment>)}
			</tbody>
		</table>
	</>;
}

// the signal of each client over time; eight at most (colours follow the
// client while it's charted), the strongest now first
function SignalChart({ history }: { history: SignalHistory }) {
	const c = history.chart();
	if (!c) return null;
	return (
		<section class="card">
			<h2>{t('sewr.core.common.signal_over_time', 'Signal over time')}</h2>
			{c.note && <p class="muted small">{c.note}</p>}
			<LineChart label={t('sewr.web.screens.clients.signal_per_client', 'Signal per client')} {...c} height={180} />
		</section>
	);
}
