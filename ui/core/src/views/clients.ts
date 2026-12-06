// Wireless clients: every station with its network, signal, rates and
// traffic; and the web's chart of each one's signal over time, from the
// page's own polls.

import type { Clients } from '../clients.ts';
import { formatBand, formatBytes, formatDuration } from '../format.ts';
import type { Section } from '../load.ts';
import { type Chart, chartGap } from '../chart-stats.ts';
import { RollingWindow, Slots } from '../monitor.ts';
import type { Station } from '../wifi.ts';
import { type Column, mapSection, NONE, type SignalReading, signalView, statsText, type ViewRow } from './common.ts';
import { NO_SSID } from './overview.ts';
import { perLocale, t } from '../i18n.ts';
import { fixed } from '../intl.ts';
import { aside } from '../locale.ts';
import { sentences } from '../sentences.ts';

export const CLIENTS_POLL_MS = 5000;

export type ClientColumn = 'client' | 'network' | 'signal' | 'rate' | 'traffic' | 'connected';

export const clientColumns: Column<ClientColumn>[] = perLocale((): Column<ClientColumn>[] => ([
	{ key: 'client', header: t('sewr.core.views.clients.client_column', 'Client') },
	{ key: 'network', header: t('sewr.core.common.wifi_network', 'Network') },
	{ key: 'signal', header: t('sewr.core.common.signal', 'Signal') },
	{ key: 'rate', header: t('sewr.core.common.rate', 'Rate') },
	{ key: 'traffic', header: t('sewr.core.common.traffic', 'Traffic') },
	{ key: 'connected', header: t('sewr.core.views.clients.connected', 'Connected') },
]));

export const NO_CLIENTS = () => t('sewr.core.views.clients.no_clients', 'No clients connected.');

// what packages add to the list (views/list-extras.ts), and what a row's known by
export const CLIENTS_LIST = { column: 'wireless.clients.column', action: 'wireless.clients.action' };
export const clientKeys = (r: ClientRow) => ({ mac: r.fullMac });

export interface ClientRow extends ViewRow<ClientColumn> {
	name: string;     // host name, else address, else MAC
	nameIsMac: boolean;
	address?: string; // shown under the name, if it's another one
	mac?: string;     // shown under the name, if it's another one
	fullMac: string;  // its MAC, shown or not
	ssid?: string;    // undefined: none (NO_SSID)
	band?: string;
	signal?: SignalReading;
	rate: string;
	traffic?: string;
	connected?: string;
}

const mbit = (kbit?: number) => (kbit ? fixed((kbit / 1000), kbit < 10000 ? 1 : 0) : NONE);

export function clientRows(items: Station[]): ClientRow[] {
	return items.map(s => {
		const name = s.hostname ?? s.ip ?? s.mac;
		const named = !!(s.hostname || s.ip);
		const address = s.hostname && s.ip ? s.ip : undefined;
		const band = s.band ? formatBand(s.band) : undefined;
		const signal = s.signal == null ? undefined : signalView(s.signal);
		const rate = `↓ ${mbit(s.rxRate)} · ↑ ${mbit(s.txRate)} Mbit/s`;
		const traffic = s.rxBytes == null ? undefined : `↓ ${formatBytes(s.rxBytes)} · ↑ ${formatBytes(s.txBytes ?? 0)}`;
		const connected = s.connected == null ? undefined : formatDuration(s.connected);
		return {
			key: `${s.ifname}/${s.mac}`, fullMac: s.mac, name, nameIsMac: !named, address, mac: named ? s.mac : undefined, ssid: s.ssid || undefined, band, signal, rate, traffic, connected,
			cells: {
				client: [name, address, named ? s.mac : undefined].filter(Boolean).join(' · '),
				network: `${s.ssid || NO_SSID()}${band ? ` · ${band}` : ''}`,
				signal: signal?.text ?? NONE,
				rate,
				traffic: traffic ?? NONE,
				connected: connected ?? NONE,
			},
		};
	});
}

// "3 clients on 2 networks"
export function clientsSummary(items: Station[]): string {
	const networks = new Set(items.map(s => s.ifname)).size;
	return t('sewr.core.views.clients.clients_on', '{count, plural, one {# client on {networks}} other {# clients on {networks}}}', { count: items.length, networks: t('sewr.core.views.clients.networks', '{count, plural, one {# network} other {# networks}}', { count: networks }) });
}

export interface ClientsView {
	stations: Section<{ rows: ClientRow[]; summary: string }>;
	footer: string;
}

export const clientsView = (data: Clients): ClientsView => ({
	stations: mapSection(data.stations, items => ({ rows: clientRows(items), summary: clientsSummary(items) })),
	footer: statsText(data),
});

// --- the signal over time

export const SIGNAL_SPAN_S = 600;
const CHARTED = 8;

// the domain in dBm, in tens; a value as dBm
export interface SignalChart extends Chart {
	note: string;
}

// Each client's signal, from the page's polls (pollMs apart), the last
// SIGNAL_SPAN_S; kept in the page only. Eight clients at most, the
// strongest now first; a client's colour follows it while it's charted.
export class SignalHistory {
	#win = new RollingWindow(SIGNAL_SPAN_S);
	#names = new Map<string, string>(); // client → its name, for those in the window
	#slots = new Slots(CHARTED);
	#pollMs: number;

	constructor(pollMs = CLIENTS_POLL_MS) {
		this.#pollMs = pollMs;
	}

	// a poll's clients (a section that isn't there adds nothing)
	add(data: Clients): void {
		if (data.stations.status !== 'ok') return;
		const values = new Map<string, number | undefined>();
		for (const s of data.stations.data) {
			if (Number.isFinite(s.signal)) values.set(s.mac, s.signal);
			this.#names.set(s.mac, s.hostname ?? s.ip ?? s.mac);
		}
		this.#win.add(data.fetchedAt / 1000, values);
		// only the clients still charted keep a name
		const charted = new Set(this.#win.keys());
		for (const mac of this.#names.keys()) if (!charted.has(mac)) this.#names.delete(mac);
	}

	// the chart, once there are two polls
	chart(): SignalChart | undefined {
		const win = this.#win;
		if (win.length < 2) return undefined;
		const keys = win.keys().sort((a, b) => (win.latest(b) ?? -999) - (win.latest(a) ?? -999));
		const slot = this.#slots.assign(keys);
		const series = keys.filter(k => slot.has(k)).map(k => ({ key: k, label: this.#names.get(k) ?? k, slot: slot.get(k)!, points: win.series(k) }));
		const values = series.flatMap(s => s.points.map(p => p[1]));
		const lo = Math.floor(Math.min(-90, ...values) / 10) * 10, hi = Math.ceil(Math.max(-30, ...values) / 10) * 10;
		const more = keys.length - series.length;
		return {
			series, end: win.last!, span: SIGNAL_SPAN_S, domain: [lo, hi], format: formatDbm, gap: chartGap(this.#pollMs),
			note: sentences(
				aside('explain', `${t('sewr.core.views.clients.explain.each_client_s_signal_at', 'Each client\'s signal at the router, from these polls (every {seconds} s while they\'re shown), the last {minutes} minutes;', { seconds: this.#pollMs / 1000, minutes: SIGNAL_SPAN_S / 60 })} ${t('sewr.core.views.clients.explain.kept_here_only_until_you', 'kept here only, until you leave.')}`),
				more > 0 ? t('sewr.core.views.clients.more_clients_not_charted_eight', '{more} more clients not charted (eight at most).', { more }) : '',
			),
		};
	}
}

export const formatDbm = (v: number) => `${Math.round(v)} dBm`;
