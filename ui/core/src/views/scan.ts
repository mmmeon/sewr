// Channel scan as both clients show it: the radios' interfaces to scan
// through, a scan when asked (never by itself) with the channel the radio
// is on, how busy each channel of a band is, and the networks seen
// (ChannelScan: one at a time, what came of the last).

import { callError } from '../errors.ts';
import { formatBand } from '../format.ts';
import { type Json, type Ubus } from '../client.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import { type ChannelUse, channelUse, loadScanDevices, runScan, type ScanResult } from '../scan.ts';
import { band, type WifiInfo } from '../wifi.ts';
import { type Client, type Column, NONE, type SignalReading, signalView, type ViewRow } from './common.ts';
import { perLocaleList, t } from '../i18n.ts';
import { formatTime } from '../intl.ts';
import { aside, protect } from '../locale.ts';
import { sentences } from '../sentences.ts';

export const scanNote = (client: Client) => sentences(
	aside('explain', t('sewr.core.views.scan.explain.scan_note', 'A scan takes a few seconds on 2.4 GHz and can take 20 s or more on 5 GHz (many channels, some only listened on). At most one scan every 30 s.')),
	protect('warning', t('sewr.core.views.scan.scan_blocks_router', 'Until it\'s done the router answers nothing else: {client, select, web {this page} other {sewr}}, LuCI and other tools wait. Where the driver can\'t scan beside a running access point, the router takes that radio\'s networks down for the scan and brings them back: every client on that radio disconnects and has to reconnect.', { client: client.kind })));
export const NO_SCAN_DEVICES = () => t('sewr.core.views.scan.no_scan_devices', 'No wireless interface is up: a radio scans through one of its interfaces.');
export const NO_NETWORKS = () => t('sewr.core.common.none_listed', 'None.');
export const HIDDEN_SSID = () => t('sewr.core.views.scan.hidden_ssid', '(hidden)');
export const SCAN_WORDS = { get title() { return t('sewr.core.pages.title.channel_scan', 'Channel scan'); }, get device() { return t('sewr.core.common.interface', 'Interface'); }, get scan() { return t('sewr.core.views.scan.scan_words.scan', 'Scan'); }, get scanning() { return t('sewr.core.views.scan.scan_words.scanning', 'Scanning…'); } };
export const scanLoadErrorText = (error: string) => t('sewr.core.views.scan.can_t_list_the_radios', 'Can\'t list the radios: {error}', { error });
export const scanErrorText = (error: string) => t('sewr.core.views.scan.scan_failed', 'Scan failed: {error}', { error });

type Band = NonNullable<WifiInfo['band']>;

export interface ScanOutcome {
	device: string;
	list: ScanResult[];
	own?: { band?: WifiInfo['band']; channel?: number }; // the scanning radio's channel
	at: Date;
}

interface State {
	devices?: string[];
	loadError?: string;
	loading?: boolean; // the list asked for
	device?: string;  // the one chosen (else the first)
	scanning: boolean;
	result?: ScanOutcome;
	error?: string;
}

// The interfaces to scan through (load), the one chosen, and a scan
// through it with the channel its radio is on (iwinfo info, beside it).
export class ChannelScan extends PageActions<State> {
	#again = false;

	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { scanning: false }, on);
	}

	// the interface a scan goes through
	get device(): string | undefined {
		return this.state.device ?? this.state.devices?.[0];
	}

	// the list; asked for again while it loads (the router back, signed in
	// again), once more if that load ends without it
	async load(): Promise<void> {
		if (this.state.loading) {
			this.#again = true;
			return;
		}
		this.set({ loadError: undefined, loading: true });
		await this.guard(async () => this.set({ devices: await loadScanDevices(this.ubus) }), e => ({ loadError: callError(e) }));
		this.set({ loading: false });
		if (!this.#again) return;
		this.#again = false;
		if (!this.state.devices && !this.stopped) await this.load();
	}

	choose(device: string): void {
		if (!this.state.scanning) this.set({ device });
	}

	async scan(): Promise<void> {
		const dev = this.device, devices = this.state.devices;
		if (!dev || !devices || this.state.scanning) return;
		this.set({ scanning: true, error: undefined });
		await this.guard(async () => {
			const [list, info] = await Promise.all([runScan(this.ubus, dev, devices), this.ubus.call<Json>('iwinfo', 'info', { device: dev }).catch(() => undefined)]);
			const own = info?.frequency ? { band: band(info.frequency), channel: info.channel } : undefined;
			this.set({ result: { device: dev, list, own, at: new Date() } });
		}, e => ({ error: callError(e) }));
		this.set({ scanning: false });
	}
}

// --- what a scan found

export interface BandUse {
	band: Band;
	title: string;    // "2.4 GHz: channels"
	note: string;
	use: ChannelUse[];
	own?: number;     // the channel the radio is on, in this band
	most: number;     // the most networks on one channel (a bar's full length)
}

// each band the scan saw, with how busy its channels are
export function bandUses(r: ScanOutcome): BandUse[] {
	const bands = [...new Set(r.list.map(n => n.band).filter((b): b is Band => !!b))].sort();
	return bands.map(b => {
		const own = r.own?.band === b ? r.own.channel : undefined;
		const use = channelUse(r.list, b, own ? [own] : []);
		return {
			band: b, title: t('sewr.core.views.scan.channels', '{band}: channels', { band: formatBand(b) }), own, use, most: Math.max(1, ...use.map(c => c.networks)),
			note: sentences(aside('explain', t('sewr.core.views.scan.explain.networks_on_each_20_mhz', 'Networks on each 20 MHz channel, wider ones counted on every channel they cover.')), own ? protect('state', t('sewr.core.views.scan.this_radio_is_on', 'This radio is on {own}.', { own })) : ''),
		};
	});
}

// a channel's bar: what's said beside it, and for screen readers
export const channelText = (c: ChannelUse) => (c.networks ? `${c.networks}${c.strongest !== undefined ? ` · ${c.strongest} dBm` : ''}` : NONE);
export const channelLabel = (c: ChannelUse) => t('sewr.core.views.scan.channel_networks', '{strongest, select, none {Channel {channel}: {networks} networks} other {Channel {channel}: {networks} networks, strongest {strongest} dBm}}', { channel: c.channel, networks: c.networks, strongest: c.strongest ?? 'none' });

export const networksTitle = (r: ScanOutcome) => t('sewr.core.views.scan.networks_seen_by', '{count} networks seen by {device}', { count: r.list.length, device: r.device });
export const scannedText = (r: ScanOutcome) => sentences(
	protect('state', t('sewr.core.views.scan.scanned_at', 'Scanned at {time}.', { time: formatTime(r.at) })),
	aside('explain', t('sewr.core.views.scan.explain.own_networks_among_them', 'The router\'s own networks may be among them (through its other radio).')));

export type ScanColumn = 'network' | 'channel' | 'signal' | 'security' | 'bssid';

export const scanColumns: Column<ScanColumn>[] = perLocaleList((): Column<ScanColumn>[] => ([
	{ key: 'network', header: t('sewr.core.common.wifi_network', 'Network') },
	{ key: 'channel', header: t('sewr.core.common.channel', 'Channel') },
	{ key: 'signal', header: t('sewr.core.common.signal', 'Signal') },
	{ key: 'security', header: t('sewr.core.views.scan.security', 'Security') },
	{ key: 'bssid', header: 'BSSID' },
]));

export interface ScanRow extends ViewRow<ScanColumn> {
	ssid?: string;    // undefined: hidden (HIDDEN_SSID)
	mode?: string;    // when not an access point (Ad-Hoc, Mesh Point)
	channel: string;  // its number
	detail: string;   // band, and width past 20 MHz
	signal?: SignalReading;
}

export const scanRows = (list: ScanResult[]): ScanRow[] => list.map(n => {
	const mode = n.mode !== 'Master' ? n.mode : undefined;
	const detail = `${formatBand(n.band)}${n.width > 20 ? `, ${n.width} MHz` : ''}`;
	const signal = n.signal === undefined ? undefined : signalView(n.signal);
	return {
		key: n.bssid + n.channel, ssid: n.ssid, mode, channel: String(n.channel), detail, signal,
		cells: {
			network: `${n.ssid ?? HIDDEN_SSID()}${mode ? ` · ${mode}` : ''}`,
			channel: `${n.channel} · ${detail}`,
			signal: signal?.text ?? NONE,
			security: n.encryption,
			bssid: n.bssid,
		},
	};
});
