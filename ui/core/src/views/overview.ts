// The overview: the system's facts, the interfaces with their traffic
// (and its rate since the last poll), the wireless networks and the DHCP
// leases.

import { formatBand, formatBytes, formatDuration, formatLoad, formatPercent, formatRate } from '../format.ts';
import { type InterfaceInfo, interfaceRates, type Overview, type SystemInfo } from '../overview.ts';
import type { WifiInfo } from '../wifi.ts';
import { type Column, mapSection, NONE, type SignalReading, signalView, statsText, type Tone, upDown, type ViewRow } from './common.ts';
import { type LeaseRow, leaseRows } from './leases.ts';
import type { Section } from '../load.ts';
import { perLocaleList, t } from '../i18n.ts';
import { fixed, formatDateTime } from '../intl.ts';

export const OVERVIEW_POLL_MS = 5000;

export interface Meter {
	used: number;
	total: number;
	high: number;  // where it's nearly full
	text: string;  // "12.0 MiB of 64.0 MiB (19%)"
	percent: string;
}

export interface Fact {
	label: string;
	value: string;
	fixed?: boolean; // what the device is (model, firmware), not its state now
	meter?: Meter; // value is its text
}

const meter = (used: number, total: number): Meter => ({
	used, total, high: total * 0.9, percent: formatPercent(used, total),
	text: t('sewr.core.views.overview.of', '{used} of {total} ({percent})', { used: formatBytes(used), total: formatBytes(total), percent: formatPercent(used, total) }),
});

export function systemFacts(s: SystemInfo): Fact[] {
	const mem = meter(s.memory.total - s.memory.available, s.memory.total);
	const disk = s.storage && meter(s.storage.used, s.storage.total);
	return [
		{ label: t('sewr.core.views.overview.model', 'Model'), value: s.model, fixed: true },
		{ label: t('sewr.core.pages.title.firmware', 'Firmware'), value: s.firmware, fixed: true },
		{ label: t('sewr.core.views.overview.kernel', 'Kernel'), value: s.kernel, fixed: true },
		{ label: t('sewr.core.views.overview.uptime', 'Uptime'), value: formatDuration(s.uptime) },
		{ label: t('sewr.core.common.load', 'Load'), value: formatLoad(s.load) },
		{ label: t('sewr.core.views.overview.memory', 'Memory'), value: mem.text, meter: mem },
		...disk ? [{ label: t('sewr.core.views.overview.storage', 'Storage'), value: disk.text, meter: disk }] : [],
		{ label: t('sewr.core.views.overview.local_time', 'Local time'), value: formatDateTime(new Date(s.localtime * 1000), { timeZone: 'UTC' }) },
	];
}

// package upgrades, as a fact (none: nothing to say)
export const upgradesFact = (count: number | undefined): Fact | undefined =>
	count ? { label: t('sewr.core.pages.title.packages', 'Packages'), value: t('sewr.core.views.overview.upgrades_available', '{count, plural, one {One upgrade available} other {# upgrades available}}', { count }) } : undefined;

// an interface's protocol in the Overview's column: the words of the
// built-ins that are words (static, none), the rest as netifd names them
// (dhcp, pppoe, wireguard)
export const protoText = (proto: string) => t('sewr.core.views.overview.proto', '{proto, select, static {static} none {none} other {{proto}}}', { proto });

export type InterfaceColumn = 'interface' | 'protocol' | 'addresses' | 'traffic' | 'uptime';

export const interfaceColumns: Column<InterfaceColumn>[] = perLocaleList(() => ([
	{ key: 'interface', header: t('sewr.core.common.interface', 'Interface') },
	{ key: 'protocol', header: t('sewr.core.common.protocol', 'Protocol') },
	{ key: 'addresses', header: t('sewr.core.common.addresses', 'Addresses') },
	{ key: 'traffic', header: t('sewr.core.common.traffic', 'Traffic') },
	{ key: 'uptime', header: t('sewr.core.views.overview.uptime', 'Uptime') },
]));

// one way of an interface's traffic: the bytes so far, and per second
export interface Flow {
	arrow: '↓' | '↑';
	total: string;
	rate?: string; // "3.00 KiB/s"
}

export interface InterfaceRow extends ViewRow<InterfaceColumn> {
	name: string;
	up: boolean;
	state: 'up' | 'down';
	tone: Tone;
	device?: string;
	addresses: string[];
	traffic?: [Flow, Flow]; // undefined: the device's counters aren't known
	uptime?: string;
}

const flowParts = (f: Flow) => [`${f.arrow} ${f.total}`, f.rate ? ` · ${f.rate}` : ''];
// the traffic's segments, both ways (the second a space after the first)
const trafficParts = ([down, up]: [Flow, Flow]) => {
	const [a, b] = flowParts(down), [c, d] = flowParts(up);
	return [a, b, ` ${c}`, d];
};

export function interfaceRows(items: InterfaceInfo[], rates: Map<string, { rx: number; tx: number }>): InterfaceRow[] {
	return items.map(i => {
		const rate = rates.get(i.name);
		const addresses = [...i.ipv4, ...i.ipv6];
		const traffic: [Flow, Flow] | undefined = i.rx == null ? undefined : [
			{ arrow: '↓', total: formatBytes(i.rx), rate: rate && formatRate(rate.rx) },
			{ arrow: '↑', total: formatBytes(i.tx ?? 0), rate: rate && formatRate(rate.tx) },
		];
		const uptime = i.uptime == null ? undefined : formatDuration(i.uptime);
		const parts = traffic && trafficParts(traffic);
		return {
			key: i.name, name: i.name, up: i.up, ...upDown(i.up), device: i.device, addresses, traffic, uptime,
			...parts ? { parts: { traffic: parts } } : {},
			cells: {
				interface: `${i.up ? '●' : '○'} ${i.name}${i.device ? ` (${i.device})` : ''}`,
				protocol: protoText(i.proto),
				addresses: addresses.join(', ') || NONE,
				traffic: parts ? parts.join('') : NONE, // (its parts joined, as a cell's always is)
				uptime: uptime ?? NONE,
			},
		};
	});
}

export type WifiColumn = 'network' | 'mode' | 'radio' | 'channel' | 'clients' | 'rate';

export const wifiColumns: Column<WifiColumn>[] = perLocaleList(() => ([
	{ key: 'network', header: t('sewr.core.common.wifi_network', 'Network') },
	{ key: 'mode', header: t('sewr.core.common.mode', 'Mode') },
	{ key: 'radio', header: t('sewr.core.common.radio', 'Radio') },
	{ key: 'channel', header: t('sewr.core.common.channel', 'Channel') },
	{ key: 'clients', header: t('sewr.core.views.overview.clients_signal', 'Clients / signal') },
	{ key: 'rate', header: t('sewr.core.common.rate', 'Rate') },
]));

export const SSID_MISSING = () => t('sewr.core.views.overview.no_ssid', '(no SSID)');

// iwinfo's mode, in words (Master: an access point)
const MODES: Record<string, string> = { get 'Master'() { return t('sewr.core.wireless.access_point', 'Access point'); }, get 'Client'() { return t('sewr.core.views.overview.modes.sta', 'Client'); }, get 'Ad-Hoc'() { return t('sewr.core.views.overview.modes.ad_hoc', 'Ad hoc'); }, get 'Mesh Point'() { return t('sewr.core.views.overview.modes.mesh_point', 'Mesh point'); }, get 'Monitor'() { return t('sewr.core.views.overview.modes.monitor', 'Monitor'); } };
export const wifiModeText = (mode: string) => MODES[mode] ?? mode;

export interface WifiRow extends ViewRow<WifiColumn> {
	up: boolean;
	state: 'up' | 'down';
	tone: Tone;
	ssid?: string;      // undefined: none (SSID_MISSING)
	mode: string;       // in words (wifiModeText)
	radio: string;
	band?: string;
	channel?: string;
	frequency?: string; // "2437 MHz"
	signal?: SignalReading;    // client mode
	clients?: string;   // an access point's
	rate?: string;
}

export function wifiRows(items: WifiInfo[]): WifiRow[] {
	return items.map(w => {
		const band = w.band ? formatBand(w.band) : undefined;
		const frequency = w.frequency ? `${w.frequency} MHz` : undefined;
		const channel = w.channel == null ? undefined : String(w.channel);
		const signal = w.signal != null ? signalView(w.signal) : undefined;
		const clients = w.clients == null ? undefined : String(w.clients);
		const rate = w.bitrate ? t('sewr.core.views.overview.mbit_s', '{mbits} Mbit/s', { mbits: fixed((w.bitrate / 1000), 0) }) : undefined;
		const radio = w.phy ?? w.ifname;
		return {
			key: w.ifname, up: w.up, ...upDown(w.up), ssid: w.ssid || undefined, mode: wifiModeText(w.mode), radio, band, channel, frequency, signal, clients, rate,
			parts: { channel: [channel ?? NONE, frequency ? ` · ${frequency}` : ''] },
			cells: {
				network: `${w.up ? '●' : '○'} ${w.ssid || SSID_MISSING()}`,
				mode: wifiModeText(w.mode) || NONE,
				radio: band ? `${radio} · ${band}` : radio,
				channel: `${channel ?? NONE}${frequency ? ` · ${frequency}` : ''}`,
				clients: signal?.text ?? clients ?? NONE,
				rate: rate ?? NONE,
			},
		};
	});
}

export const NO_INTERFACES = () => t('sewr.core.common.no_interfaces', 'No interfaces.');
export const NO_WIRELESS = () => t('sewr.core.views.overview.no_wireless', 'No wireless networks.');

export interface OverviewView {
	facts: Fact[];
	interfaces: Section<InterfaceRow[]>;
	wireless: Section<WifiRow[]>;
	leases: Section<LeaseRow[]>;
	footer: string;
}

// prev: the poll before, for the rates
export function overviewView(data: Overview, prev?: Overview): OverviewView {
	const rates = interfaceRates(prev, data);
	return {
		facts: systemFacts(data.system),
		interfaces: mapSection(data.interfaces, items => interfaceRows(items, rates)),
		wireless: mapSection(data.wireless, wifiRows),
		leases: mapSection(data.leases, leaseRows),
		footer: statsText(data),
	};
}
