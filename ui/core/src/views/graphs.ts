// Live graphs as both clients show them: traffic of a network device,
// load, memory and CPU, from the polls of whichever page asks for them
// (Graphs' StatsLoader, the Overview's batch), the last GRAPHS_SPAN_S kept
// in the client, one window per router signed in to (graphsHistory),
// begun with what rpcd sampled before (sewr-monitor's history); the devices by the interfaces they carry (lan → br-lan),
// and every device's rates and totals. The web draws the charts in SVG,
// the terminal in braille. The Overview's tiles (overviewTiles) are the
// same window: a value, its trend, and Health's state where it has one.

import { type Chart, chartGap } from '../chart-stats.ts';
import { formatBytes, formatPercent, formatRate } from '../format.ts';
import { type Call, type Json, type Result, type Ubus } from '../client.ts';
import { type ChartSeries, historyCall, memoryLow, niceBytes, niceMax, parseStatsHistory, parseStats, RollingWindow, type Rates, sampleRates, type Seeded, type StatsSample } from '../monitor.ts';
import type { LoadStats } from '../client.ts';
import { type Client, type Column, NONE, statsText, type ViewRow } from './common.ts';
import { perLocaleList, t } from '../i18n.ts';
import { fixed } from '../intl.ts';
import { aside } from '../locale.ts';

export const GRAPHS_POLL_MS = 3000;
export const GRAPHS_SPAN_S = 600;

export const graphsNote = (pollMs: number, client: Client) =>
	aside('explain', t('sewr.core.views.graphs.explain.graphs_note', 'Every {seconds} s while the page is shown (one request each), and with the Overview\'s; the last {minutes} minutes, kept in {client, select, web {this page} other {sewr}} until you sign out, begun with the router\'s own samples from before. Traffic is per network device, as the kernel counts it.', { seconds: pollMs / 1000, minutes: GRAPHS_SPAN_S / 60, client: client.kind }));

// the interfaces each device carries (network.interface dump: lan →
// br-lan), loopback left out
export function deviceNames(dump: Json): Map<string, string[]> {
	const m = new Map<string, string[]>();
	for (const i of dump?.interface ?? []) {
		const dev = i?.l3_device ?? i?.device;
		if (typeof dev === 'string' && i.interface !== 'loopback') m.set(dev, [...m.get(dev) ?? [], i.interface]);
	}
	return m;
}

// once a visit: names for the devices (none if it can't be asked)
export const loadDeviceNames = (ubus: Ubus): Promise<Map<string, string[]>> =>
	ubus.call<Json>('network.interface', 'dump').then(deviceNames, () => new Map());

// a device as the page names it: "lan (br-lan)", or the device alone
export const deviceLabel = (names: Map<string, string[]>, d: string) => (names.has(d) ? `${names.get(d)!.join(', ')} (${d})` : d);

// the devices to chart (not lo): those an interface carries first, by name
export function graphDevices(data: StatsSample, names: Map<string, string[]>): string[] {
	return [...data.devices.keys()].filter(d => d !== 'lo')
		.sort((a, b) => Number(!names.has(a)) - Number(!names.has(b)) || a.localeCompare(b));
}

// the device charted: the one chosen while it's there, else lan's, else the first
export function shownDevice(data: StatsSample, names: Map<string, string[]>, chosen?: string): string | undefined {
	if (chosen && data.devices.has(chosen)) return chosen;
	const lan = [...names].find(([, i]) => i.includes('lan'))?.[0];
	return lan && data.devices.has(lan) ? lan : graphDevices(data, names)[0];
}

export type GraphKey = 'traffic' | 'load' | 'mem' | 'cpu';

// a chart: what it shows (title; label for screen readers) and a line under it
export interface GraphChart extends Chart {
	key: GraphKey;
	title: string;
	label: string;
	note?: string;
}

export type DeviceColumn = 'device' | 'in' | 'out' | 'received' | 'sent';

export const deviceColumns: Column<DeviceColumn>[] = perLocaleList((): Column<DeviceColumn>[] => ([
	{ key: 'device', header: t('sewr.core.common.device', 'Device') },
	{ key: 'in', header: t('sewr.core.views.graphs.in', 'In') },
	{ key: 'out', header: t('sewr.core.views.graphs.out', 'Out') },
	{ key: 'received', header: t('sewr.core.views.graphs.received', 'Received') },
	{ key: 'sent', header: t('sewr.core.views.graphs.sent', 'Sent') },
]));

export interface DeviceRow extends ViewRow<DeviceColumn> {
	rate?: { rx: string; tx: string }; // none before two polls, or after counters went back
}

// every device but lo, by name: its rates now and its totals
export function deviceRows(data: StatsSample, rates: Rates['devices'], names: Map<string, string[]>): DeviceRow[] {
	return [...data.devices].filter(([d]) => d !== 'lo').sort(([a], [b]) => a.localeCompare(b)).map(([d, c]) => {
		const r = rates.get(d);
		const rate = r && { rx: formatRate(r.rx), tx: formatRate(r.tx) };
		return {
			key: d, rate,
			cells: { device: deviceLabel(names, d), in: rate?.rx ?? NONE, out: rate?.tx ?? NONE, received: formatBytes(c.rx), sent: formatBytes(c.tx) },
		};
	});
}

export interface GraphsView {
	devices: { device: string; label: string }[];
	shown?: string;   // the device whose traffic is charted
	charts: GraphChart[];
	rows: DeviceRow[];
	footer: string;
}

const parsedReplies = new WeakMap<object, StatsSample>();

// Every series of the page in one window, a sample at a time (the same
// sample again adds nothing, so a client may add each one as it draws
// it); the charts and the table from it, with the rates of the last.
// pollMs: the longest time between two polls of the pages that feed it;
// rates come only from two samples that close, and a sample older than the
// last (a page's late answer) is left out. The history rpcd kept comes
// first, once (Seeded: in the batch of the first load that asks), and its
// samples' interval counts as a poll's.
export class GraphsHistory implements Seeded {
	#win = new RollingWindow(GRAPHS_SPAN_S);
	#pollMs: number;
	#last?: StatsSample;
	#rates: Rates = { devices: new Map() };
	#seeded = false;

	constructor(pollMs = GRAPHS_POLL_MS) {
		this.#pollMs = pollMs;
	}

	get last(): StatsSample | undefined {
		return this.#last;
	}

	// the last sample's CPU busy (%), and a device's rates
	get cpu(): number | undefined {
		return this.#rates.cpu;
	}

	rate(device: string): { rx: number; tx: number } | undefined {
		return this.#rates.devices.get(device);
	}

	// sewr-monitor's stats as another page's batch had them (the
	// Overview's), parsed once: the same reply again adds nothing
	addReply(reply: Json, load: LoadStats): void {
		let sample = parsedReplies.get(reply);
		if (!sample) parsedReplies.set(reply, sample = parseStats(reply, load));
		this.add(sample);
	}

	add(data: StatsSample): void {
		const prev = this.#last;
		if (data === prev) return;
		const gap = chartGap(this.#pollMs);
		// late: an answer older than the last (a restart's uptime goes back further)
		if (prev && data.uptime <= prev.uptime && prev.uptime - data.uptime < gap) return;
		this.#last = data;
		const r = this.#rates = sampleRates(prev && data.uptime - prev.uptime <= gap ? prev : undefined, data);
		this.#win.add(data.uptime, values(data, r));
	}

	// the history call, until a reply (or an error) was taken
	seedCall(): Call | undefined {
		return this.#seeded ? undefined : historyCall();
	}

	// rpcd's samples before the window's first (none if it can't be had:
	// an older sewr, a login without the grant), then the window as it was
	seed(reply: Result<Json>): void {
		if (this.#seeded) return;
		this.#seeded = true;
		if (!reply.ok) return;
		const { interval, samples } = parseStatsHistory(reply.data);
		if (!samples.length) return;
		this.#pollMs = Math.max(this.#pollMs, interval * 1000);
		const gap = chartGap(this.#pollMs);
		const before = this.#win.first ?? this.#last?.uptime ?? Infinity;
		const old = this.#win;
		this.#win = new RollingWindow(GRAPHS_SPAN_S);
		let prev: StatsSample | undefined, rates: Rates = { devices: new Map() };
		for (const s of samples.filter(x => x.uptime < before)) {
			rates = sampleRates(prev && s.uptime - prev.uptime <= gap ? prev : undefined, s);
			this.#win.add(s.uptime, values(s, rates));
			prev = s;
		}
		for (const [tv, v] of old.entries()) this.#win.add(tv, v);
		// nothing polled yet: the next poll's rates come from the last of them
		if (!this.#last && prev) [this.#last, this.#rates] = [prev, rates];
	}

	// chosen: the device the user picked (if it's still there); client: whose requests the CPU counts
	// data: the sample added last
	view(data: StatsSample, names: Map<string, string[]>, client: Client, chosen?: string): GraphsView {
		const w = this.#win;
		const end = w.last ?? data.uptime, span = GRAPHS_SPAN_S, gap = chartGap(this.#pollMs);
		const series = (key: string, label: string, slot: number): ChartSeries => ({ key, label, slot, points: w.series(key) });
		const top = (s: ChartSeries[]) => Math.max(0, ...s.flatMap(x => x.points.filter(p => p[0] >= end - span).map(p => p[1])));
		const shown = shownDevice(data, names, chosen);
		const used = data.memory.total - data.memory.available;
		const chart = (c: Omit<GraphChart, 'end' | 'span' | 'gap'>): GraphChart => ({ ...c, end, span, gap });
		const traffic = shown ? [series(`${shown}:rx`, t('sewr.core.views.graphs.in_series', 'in'), 1), { ...series(`${shown}:tx`, t('sewr.core.views.graphs.out_series', 'out'), 2), out: true }] : [];
		const load = [series('load', t('sewr.core.views.graphs.load_series', 'load, 1 min'), 1)];
		const charts = [
			...shown ? [chart({
				key: 'traffic', title: t('sewr.core.common.traffic', 'Traffic'), label: t('sewr.core.views.graphs.traffic_of', 'Traffic of {device}', { device: deviceLabel(names, shown) }), series: traffic, shape: 'pair',
				domain: [0, niceBytes(top(traffic))], format: formatRate,
			})] : [],
			chart({
				key: 'load', title: t('sewr.core.common.load', 'Load'), label: t('sewr.core.views.graphs.load_1_minute', 'Load (1 minute)'), series: load, domain: [0, niceMax(Math.max(1, top(load)))],
				format: v => fixed(v, 2), note: t('sewr.core.views.graphs.load_minutes', '1, 5, 15 minutes: {load}', { load: data.load.map(l => fixed(l, 2)).join(' ') }),
			}),
			chart({
				key: 'mem', title: t('sewr.core.views.graphs.memory_used', 'Memory used'), label: t('sewr.core.views.graphs.memory_used', 'Memory used'), series: [series('mem', t('sewr.core.views.graphs.used_series', 'used'), 1)], domain: [0, data.memory.total],
				format: v => formatBytes(v),
				note: t('sewr.core.views.graphs.of_the_rest_is_free', '{used} of {total} ({percent}); the rest is free or cache the kernel can drop', { used: formatBytes(used), total: formatBytes(data.memory.total), percent: formatPercent(used, data.memory.total) }),
			}),
			chart({
				key: 'cpu', title: t('sewr.core.views.graphs.cpu', 'CPU'), label: t('sewr.core.views.graphs.cpu_busy', 'CPU busy'), series: [series('cpu', t('sewr.core.views.graphs.busy_series', 'busy'), 1)], domain: [0, 100], format: v => `${Math.round(v)}%`,
				note: aside('explain', t('sewr.core.views.graphs.explain.all_cores_together_over_each', 'All cores together, over each interval ({client, select, web {this page} other {sewr}}\'s own requests included)', { client: client.kind })),
			}),
		];
		return {
			devices: graphDevices(data, names).map(device => ({ device, label: deviceLabel(names, device) })),
			shown, charts,
			rows: deviceRows(data, data === this.#last ? this.#rates.devices : new Map(), names),
			footer: statsText(data),
		};
	}
}

// what a sample adds to the window: load, memory used, CPU busy and each device's rates
function values(data: StatsSample, r: Rates): Map<string, number | undefined> {
	const out = new Map<string, number | undefined>([
		['load', data.load[0]],
		['mem', data.memory.total - data.memory.available],
		['cpu', r.cpu],
	]);
	for (const [dev, v] of r.devices) {
		out.set(`${dev}:rx`, v.rx);
		out.set(`${dev}:tx`, v.tx);
	}
	return out;
}

// One window per session (its Ubus and session id: signed in again, as
// anyone, it starts empty), for every page of the client that polls:
// Graphs, the Overview. pollMs: the longest time between their polls (the
// first asked for sets it).
const shared = new WeakMap<object, { sid: string; h: GraphsHistory }>();
export function graphsHistory(ubus: { sid: string }, pollMs: number): GraphsHistory {
	let s = shared.get(ubus);
	if (s?.sid !== ubus.sid) shared.set(ubus, s = { sid: ubus.sid, h: new GraphsHistory(pollMs) });
	return s.h;
}

// A tile: a value now, its trend, and its state: on the Overview, over
// the window, Health's where Health has a check (memory), path its chart
// on Graphs; a package's tile block (views/plugin-page.ts' pluginTile)
// says its own.
export interface Tile {
	key: string;
	title: string;
	value: string;
	chart?: Chart;
	state?: { severity: 'problem' | 'warning'; text: string };
	path?: string;
}

// load, memory, CPU, then each interface's device's traffic (once a
// device; those up, by the interfaces' order), from the window
export function overviewTiles(h: GraphsHistory, interfaces: { name: string; up: boolean; device?: string }[], client: Client): Tile[] {
	const data = h.last;
	if (!data) return [];
	const names = new Map<string, string[]>();
	for (const i of interfaces) if (i.up && i.device && data.devices.has(i.device)) names.set(i.device, [...names.get(i.device) ?? [], i.name]);
	const v = h.view(data, names, client);
	const chart = (key: string) => v.charts.find(c => c.key === key)!;
	const cpu = h.cpu;
	const used = data.memory.total - data.memory.available;
	const low = memoryLow(data.memory.total, data.memory.available);
	const out: Tile[] = [
		{ key: 'load', title: t('sewr.core.common.load', 'Load'), value: fixed(data.load[0], 2), chart: chart('load'), path: '/graphs' },
		{
			key: 'mem', title: t('sewr.core.views.graphs.memory_used', 'Memory used'), value: `${formatBytes(used)} (${formatPercent(used, data.memory.total)})`, chart: chart('mem'), path: '/graphs',
			...(low ? { state: { severity: 'warning' as const, text: low } } : {}),
		},
		{ key: 'cpu', title: t('sewr.core.views.graphs.cpu', 'CPU'), value: cpu === undefined ? NONE : `${Math.round(cpu)}%`, chart: chart('cpu'), path: '/graphs' },
	];
	for (const [dev, ifs] of names) {
		const one = h.view(data, names, client, dev).charts.find(c => c.key === 'traffic')!;
		const r = h.rate(dev);
		out.push({
			key: `traffic:${dev}`, title: t('sewr.core.views.graphs.interfaces_traffic', '{interfaces} traffic', { interfaces: ifs.join(', ') }), value: r ? `↓ ${formatRate(r.rx)} ↑ ${formatRate(r.tx)}` : NONE,
			chart: { ...one, shape: 'pair' }, path: `/graphs?device=${encodeURIComponent(dev)}`,
		});
	}
	return out;
}
