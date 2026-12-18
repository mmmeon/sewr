// Channel scan: nearby networks seen by one of the router's radios, when
// asked (never by itself), by channel, with how busy each channel is
// (core's ChannelScan and words, views/scan.ts).

import {
	type BandUse, bandUses, ChannelScan, channelLabel, channelText, HIDDEN_SSID, NO_NETWORKS, NO_SCAN_DEVICES, networksTitle, SCAN_WORDS, scanErrorText,
	scanColumns, scanLoadErrorText, scannedText, scanNote, type ScanRow, scanRows, WEB_CLIENT,
} from '@sewr/core';
import { useContext, useEffect } from 'preact/hooks';
import type { ScreenProps } from '../pages.ts';
import { Dot, Heads, None, PagePending } from '../parts.tsx';
import { Reachable, useController, useStore } from '../hooks.ts';
import { t } from '@sewr/core';

export default function ScanScreen({ ubus, onExpired }: ScreenProps) {
	const scan = useController(() => new ChannelScan(ubus), [ubus], { expired: onExpired });
	const { devices, loadError, scanning, result, error } = useStore(scan);
	useEffect(() => void scan.load(), [scan]);
	// the router back after it didn't answer: the radios listed again if
	// they weren't (the page stays meanwhile, so nothing else would)
	const reach = useContext(Reachable);
	useEffect(() => {
		if (!reach) return;
		let was = reach.getState().reachable;
		return reach.subscribe(({ reachable }) => {
			if (reachable && !was && !scan.state.devices) void scan.load();
			was = reachable;
		});
	}, [reach, scan]);

	if (loadError && !devices) {
		return <main class="page"><p class="error" data-state="bad" role="alert">{scanLoadErrorText(loadError)}{' '}
			<button class="link" onClick={() => void scan.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p></main>;
	}
	if (!devices) return <PagePending title={SCAN_WORDS.title} />;
	return (
		<main class="page">
			<section class="card">
				<h2>{SCAN_WORDS.title}</h2>
				{!devices.length ? <p class="muted" data-state="empty">{NO_SCAN_DEVICES()}</p> : <>
					<p class="notice" data-state="warn">{scanNote(WEB_CLIENT)}</p>
					<div class="controls">
						<select aria-label={SCAN_WORDS.device} value={scan.device} onChange={e => scan.choose((e.target as HTMLSelectElement).value)} disabled={scanning}>
							{devices.map(d => <option key={d} value={d}>{d}</option>)}
						</select>
						<button type="button" onClick={() => void scan.scan()} disabled={scanning}>{scanning ? <><span class="spinner" /> {SCAN_WORDS.scanning}</> : SCAN_WORDS.scan}</button>
					</div>
					{error && <p class="error" data-state="bad" role="alert">{scanErrorText(error)}</p>}
				</>}
			</section>
			{result && <>
				{bandUses(result).map(b => (
					<section class="card" key={b.band}>
						<h2>{b.title}</h2>
						<Occupancy band={b} />
					</section>
				))}
				<section class="card">
					<h2>{networksTitle(result)}</h2>
					<p class="muted small">{scannedText(result)}</p>
					<Networks rows={scanRows(result.list)} />
				</section>
			</>}
		</main>
	);
}

function Occupancy({ band: { use, own, most, note } }: { band: BandUse }) {
	return <>
		<p class="muted small">{note}</p>
		<div class="channel-bars" role="list">
			{use.map(c => (
				<div class="channel-bar" role="listitem" key={c.channel} data-own={c.channel === own || undefined} aria-label={channelLabel(c)}>
					<span class="mono">{c.channel}</span>
					<span class="bar" style={{ '--value': `${(c.networks / most) * 100}%` }} data-state={c.networks ? undefined : 'empty'} />
					<span class="muted">{channelText(c)}</span>
				</div>
			))}
		</div>
	</>;
}

function Networks({ rows }: { rows: ScanRow[] }) {
	if (!rows.length) return <p class="muted" data-state="empty">{NO_NETWORKS()}</p>;
	return (
		<table class="stack">
			<Heads columns={scanColumns} />
			<tbody>
				{rows.map(n => (
					<tr key={n.key}>
						<td data-label={t('sewr.core.common.wifi_network', 'Network')}>{n.ssid ?? <span class="muted">{HIDDEN_SSID()}</span>}{n.mode && <span class="muted"> · {n.mode}</span>}</td>
						<td data-label={t('sewr.core.common.channel', 'Channel')}>{n.channel} <span class="muted">· {n.detail}</span></td>
						<td data-label={t('sewr.core.common.signal', 'Signal')}>{!n.signal ? <None /> : <><Dot tone={n.signal.tone} label={n.signal.level} /> {n.signal.text}</>}</td>
						<td data-label={t('sewr.core.views.scan.security', 'Security')}>{n.cells.security}</td>
						<td data-label="BSSID" class="mono">{n.cells.bssid}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}
