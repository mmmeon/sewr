// Live graphs: traffic of a network device, load, memory and CPU, from
// one call to the router every GRAPHS_POLL_MS while this page is open and
// the tab is visible (usePoll stops when it's hidden or left), and the
// Overview's. The last GRAPHS_SPAN_S are kept in this tab (core's
// graphsHistory, the Overview's tiles' too), begun with the samples rpcd
// kept before (sewr-monitor's history, asked with the first poll). #/graphs?device=… charts that device's traffic (a tile's link).

import { deviceColumns, type DeviceRow, GRAPHS_POLL_MS, graphsHistory, graphsNote, loadDeviceNames, OVERVIEW_POLL_MS, StatsLoader, t, WEB_CLIENT } from '@sewr/core';
import { useEffect, useState } from 'preact/hooks';
import { LineChart } from '../chart.tsx';
import { hashParts, type ScreenProps } from '../pages.ts';
import { Footer, Heads, LoadError, None, Pending, TableFrame } from '../parts.tsx';
import { usePoll } from '../hooks.ts';

export default function GraphsScreen({ ubus, onExpired }: ScreenProps) {
	// one window for every series (device:rx and device:tx, load, mem, cpu), the Overview's too
	const history = graphsHistory(ubus, Math.max(GRAPHS_POLL_MS, OVERVIEW_POLL_MS));
	const { data, error } = usePoll(() => new StatsLoader(ubus, history), [ubus], onExpired, GRAPHS_POLL_MS);
	const [device, setDevice] = useState(() => hashParts().query.get('device') ?? undefined);
	const [names, setNames] = useState<Map<string, string[]>>(new Map());

	// the interfaces each device carries (lan → br-lan), once: names for the list
	useEffect(() => void loadDeviceNames(ubus).then(setNames), [ubus]);

	if (!data) return <main class="page"><LoadError error={error} />{!error && <>
		<Pending title={t('sewr.web.screens.graphs.live_graphs', 'Live graphs')} />
		<Pending title={t('sewr.core.common.all_devices', 'All devices')}><TableFrame columns={deviceColumns} /></Pending>
	</>}</main>;

	// each sample into the window as it's drawn (the same one again adds nothing)
	history.add(data);
	const v = history.view(data, names, WEB_CLIENT, device);
	return (
		<main class="page">
			<LoadError error={error} />
			<section class="card">
				<h2>{t('sewr.web.screens.graphs.live_graphs', 'Live graphs')}</h2>
				{graphsNote(GRAPHS_POLL_MS, WEB_CLIENT) && <p class="muted small">{graphsNote(GRAPHS_POLL_MS, WEB_CLIENT)}</p>}
				<div class="charts">
					{v.charts.map(c => (
						<div key={c.key}>
							<h3>{c.title}</h3>
							{c.key === 'traffic' && <div class="controls">
								<select aria-label={t('sewr.core.common.device', 'Device')} value={v.shown} onChange={e => setDevice((e.target as HTMLSelectElement).value)}>
									{v.devices.map(d => <option key={d.device} value={d.device}>{d.label}</option>)}
								</select>
							</div>}
							<LineChart {...c} />
							{c.note && <p class="muted small">{c.note}</p>}
						</div>
					))}
				</div>
			</section>
			<section class="card">
				<h2>{t('sewr.core.common.all_devices', 'All devices')}</h2>
				<DeviceTable rows={v.rows} />
			</section>
			<Footer text={v.footer} />
		</main>
	);
}

function DeviceTable({ rows }: { rows: DeviceRow[] }) {
	return (
		<table class="stack">
			<Heads columns={deviceColumns} />
			<tbody>
				{rows.map(r => (
					<tr key={r.key}>
						<td data-label={t('sewr.core.common.device', 'Device')}>{r.cells.device}</td>
						<td data-label={t('sewr.core.views.graphs.in', 'In')}>{r.rate ? r.rate.rx : <None />}</td>
						<td data-label={t('sewr.core.views.graphs.out', 'Out')}>{r.rate ? r.rate.tx : <None />}</td>
						<td data-label={t('sewr.core.views.graphs.received', 'Received')}>{r.cells.received}</td>
						<td data-label={t('sewr.core.views.graphs.sent', 'Sent')}>{r.cells.sent}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}
