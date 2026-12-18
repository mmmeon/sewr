// Live graphs: traffic per network device, load, memory and CPU, from one
// call to the sewr-monitor plugin per poll (`stats`: /proc/net/dev,
// /proc/loadavg, /proc/meminfo, /proc/stat's cpu line and /proc/uptime as
// the files have them; parsed here, so the router only reads files).
// The window is kept in the client (RollingWindow); rpcd keeps the last
// 10 minutes too (history), so a page that opens has the trend at once.

import { call, type Call, type Json, type Loader, type LoadStats, Requests, type Result, Ubus } from './client.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

export interface DeviceCounters {
	rx: number; // bytes
	tx: number;
}

// with the packets: they tell a byte counter that wrapped from one that
// started again
export interface NetDevCounters extends DeviceCounters {
	rxPackets?: number;
	txPackets?: number;
}

export interface StatsSample extends LoadStats {
	uptime: number;  // s, the router's: rates are taken over its time
	load: [number, number, number];
	memory: { total: number; available: number }; // bytes
	cpu?: { busy: number; total: number };      // jiffies, all CPUs
	devices: Map<string, NetDevCounters>;
}

// /proc/uptime: "51685.41 600469.02"
export const parseUptime = (s: string) => Number.parseFloat(s) || 0;

// /proc/loadavg: "0.24 0.31 0.29 1/57 1234"
export function parseLoadavg(s: string): [number, number, number] {
	const [a, b, c] = s.trim().split(/\s+/).map(Number);
	return [a || 0, b || 0, c || 0];
}

// /proc/meminfo, in bytes; MemAvailable is missing before Linux 3.14
export function parseMeminfo(s: string): { total: number; available: number } {
	const kb: Record<string, number> = {};
	for (const m of s.matchAll(/^(\w+):\s+(\d+) kB$/gm)) kb[m[1]] = Number(m[2]);
	const available = kb.MemAvailable ?? (kb.MemFree ?? 0) + (kb.Buffers ?? 0) + (kb.Cached ?? 0);
	return { total: (kb.MemTotal ?? 0) * 1024, available: available * 1024 };
}

// /proc/stat's first line: "cpu  user nice system idle iowait irq softirq
// steal guest guest_nice" (guest time is in user already)
export function parseCpu(line: string): { busy: number; total: number } | undefined {
	const f = line.trim().split(/\s+/);
	if (f[0] !== 'cpu' || f.length < 5) return undefined;
	const n = f.slice(1, 9).map(Number);
	if (n.some(x => !Number.isFinite(x))) return undefined;
	const total = n.reduce((a, b) => a + b, 0);
	const idle = n[3] + (n[4] ?? 0);
	return { busy: total - idle, total };
}

// /proc/net/dev: two header lines, then "  name: rx_bytes rx_packets …
// (8 fields) tx_bytes tx_packets …"
export function parseNetDev(s: string): Map<string, NetDevCounters> {
	const out = new Map<string, NetDevCounters>();
	for (const line of s.split('\n')) {
		const m = line.match(/^\s*([^\s:]+):\s*(.*)$/);
		if (!m) continue;
		const f = m[2].trim().split(/\s+/).map(Number);
		if (f.length < 16 || f.some(x => !Number.isFinite(x))) continue;
		out.set(m[1], { rx: f[0], tx: f[8], rxPackets: f[1], txPackets: f[9] });
	}
	return out;
}

export function parseStats(r: Json, stats: LoadStats): StatsSample {
	return {
		uptime: parseUptime(String(r?.uptime ?? '')),
		load: parseLoadavg(String(r?.loadavg ?? '')),
		memory: parseMeminfo(String(r?.meminfo ?? '')),
		cpu: parseCpu(String(r?.cpu ?? '')),
		devices: parseNetDev(String(r?.netdev ?? '')),
		...stats,
	};
}

// What rpcd sampled before a page opened (sewr-monitor's history: every
// interval s while it runs, the last 10 minutes), oldest first: the
// samples as stats would have had them, as numbers.
export interface StatsHistory {
	interval: number; // s
	samples: StatsSample[];
}

export const historyCall = () => call('sewr-monitor', 'history');

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const nums = (v: unknown, n: number): v is number[] => Array.isArray(v) && v.length >= n && v.slice(0, n).every(num);

// sewr-monitor's history (api/ubus/sewr-monitor.json); a sample that isn't
// one, or not later than the one before, is left out
export function parseStatsHistory(r: Json): StatsHistory {
	const interval = num(r?.interval) && r.interval > 0 ? r.interval : 0;
	const samples: StatsSample[] = [];
	for (const s of Array.isArray(r?.samples) ? r.samples : []) {
		if (!num(s?.uptime) || s.uptime <= (samples.at(-1)?.uptime ?? 0) || !nums(s.load, 3) || !nums(s.memory, 2)) continue;
		const devices = new Map<string, NetDevCounters>();
		for (const [name, c] of Object.entries(s.devices && typeof s.devices === 'object' ? s.devices : {}))
			if (nums(c, 4)) devices.set(name, { rx: c[0], rxPackets: c[1], tx: c[2], txPackets: c[3] });
		samples.push({
			uptime: s.uptime, load: [s.load[0], s.load[1], s.load[2]], memory: { total: s.memory[0], available: s.memory[1] },
			...nums(s.cpu, 2) ? { cpu: { busy: s.cpu[0], total: s.cpu[1] } } : {},
			devices, fetchedAt: 0, requestMs: 0, requests: 0,
		});
	}
	return { interval, samples };
}

// A window that takes the history once, in the batch of the first load
// that asks (views/graphs.ts' GraphsHistory): the call while it wants it,
// and the reply (an error too: it isn't asked again)
export interface Seeded {
	seedCall(): Call | undefined;
	seed(r: Result<Json>): void;
}

// one call per poll, and the history with the first while history wants it
export class StatsLoader implements Loader<StatsSample> {
	readonly ubus: Ubus;
	readonly history?: Seeded;

	constructor(ubus: Ubus, history?: Seeded) {
		this.ubus = ubus;
		this.history = history;
	}

	async load(): Promise<StatsSample> {
		const req = new Requests(this.ubus);
		const seed = this.history?.seedCall();
		const [r, h] = await req.batch([call('sewr-monitor', 'stats'), ...seed ? [seed] : []]);
		if (h) this.history!.seed(h);
		if (!r.ok) throw r.error;
		return parseStats(r.data, req.stats(Date.now()));
	}
}

export interface Rates {
	devices: Map<string, DeviceCounters>; // bytes per second
	cpu?: number;                          // percent busy, all CPUs together
}

// A counter's growth from p to c: a 32-bit one (some drivers' and older
// kernels') wraps to 0 past 2^32 - 1, so c < p below 2^32 counts on from
// 2^32, as long as that comes to less than 2^31 (a wrap goes from near
// the top to near 0). A counter that started again from 0, its device
// recreated (pppoe-wan, wg0 reconnecting), can look like one from above
// 2^31: restarted says so (the packet count beside it went back too,
// which a wrap of the bytes doesn't do). Any other step back is undefined.
export function counterDelta(p: number, c: number, restarted = false): number | undefined {
	if (c >= p) return c - p;
	const wrapped = c + 2 ** 32 - p;
	return !restarted && p < 2 ** 32 && wrapped < 2 ** 31 ? wrapped : undefined;
}

const wentBack = (p?: number, c?: number) => p !== undefined && c !== undefined && c < p;

// Rates between two samples over the router's own time; a device whose
// counters went backwards (it was recreated) is left out, and nothing
// comes from samples across a restart (uptime went back).
export function sampleRates(prev: StatsSample | undefined, cur: StatsSample): Rates {
	const out: Rates = { devices: new Map() };
	if (!prev) return out;
	const dt = cur.uptime - prev.uptime;
	if (!(dt > 0)) return out;
	for (const [name, c] of cur.devices) {
		const p = prev.devices.get(name);
		const rx = p && counterDelta(p.rx, c.rx, wentBack(p.rxPackets, c.rxPackets));
		const tx = p && counterDelta(p.tx, c.tx, wentBack(p.txPackets, c.txPackets));
		if (rx === undefined || tx === undefined) continue;
		out.devices.set(name, { rx: rx / dt, tx: tx / dt });
	}
	if (prev.cpu && cur.cpu && cur.cpu.total > prev.cpu.total && cur.cpu.busy >= prev.cpu.busy)
		out.cpu = Math.min(100, (100 * (cur.cpu.busy - prev.cpu.busy)) / (cur.cpu.total - prev.cpu.total));
	return out;
}

export type ChartPoint = [t: number, v: number];

// a line of a chart
export interface ChartSeries {
	key: string;
	label: string;
	slot: number;       // 1–8: its colour
	points: ChartPoint[];
	out?: boolean;      // a pair's out side (sent), drawn below zero when filled
}

// The last spanS seconds of values by key, at times t (s, any clock that
// only goes forward; a time before the last starts over: the router
// restarted). Kept in memory, in the browser.
export class RollingWindow {
	readonly spanS: number;
	#times: number[] = [];
	#values: Map<string, (number | undefined)[]> = new Map();

	constructor(spanS: number) {
		this.spanS = spanS;
	}

	get length(): number {
		return this.#times.length;
	}

	get last(): number | undefined {
		return this.#times.at(-1);
	}

	get first(): number | undefined {
		return this.#times[0];
	}

	// each time with its values, oldest first
	entries(): [number, Map<string, number | undefined>][] {
		return this.#times.map((tv, i) => [tv, new Map([...this.#values].map(([k, list]) => [k, list[i]]))]);
	}

	add(tv: number, values: Record<string, number | undefined> | Map<string, number | undefined>): void {
		const last = this.last;
		if (last !== undefined && tv <= last) {
			if (tv === last) return;
			this.clear();
		}
		const entries = values instanceof Map ? [...values] : Object.entries(values);
		const n = this.#times.length;
		this.#times.push(tv);
		for (const [k, v] of entries) {
			let list = this.#values.get(k);
			if (!list) this.#values.set(k, list = new Array(n).fill(undefined));
			list.push(v);
		}
		for (const list of this.#values.values()) if (list.length < n + 1) list.push(undefined);
		// drop what's older than the span
		let drop = 0;
		while (drop < this.#times.length && this.#times[drop] < tv - this.spanS) drop++;
		if (drop) {
			this.#times.splice(0, drop);
			for (const [k, list] of this.#values) {
				list.splice(0, drop);
				if (list.every(v => v === undefined)) this.#values.delete(k);
			}
		}
	}

	clear(): void {
		this.#times = [];
		this.#values = new Map();
	}

	keys(): string[] {
		return [...this.#values.keys()];
	}

	// the points a key has (times without a value left out)
	series(key: string): ChartPoint[] {
		const list = this.#values.get(key) ?? [];
		const out: ChartPoint[] = [];
		list.forEach((v, i) => {
			if (v !== undefined) out.push([this.#times[i], v]);
		});
		return out;
	}

	// the newest value of a key
	latest(key: string): number | undefined {
		const list = this.#values.get(key);
		return list ? [...list].reverse().find(v => v !== undefined) : undefined;
	}
}

// Colour slots (1..max) for a chart's series: a key keeps its slot while
// it's charted, so a colour follows its entity, never its rank; a key
// past max gets none (it isn't charted) until a slot is free again.
export class Slots {
	readonly max: number;
	#slots = new Map<string, number>();

	constructor(max = 8) {
		this.max = max;
	}

	// keys: those with data now, in the order to take free slots
	assign(keys: string[]): Map<string, number> {
		const want = new Set(keys);
		for (const k of this.#slots.keys()) if (!want.has(k)) this.#slots.delete(k);
		const used = new Set(this.#slots.values());
		for (const k of keys) {
			if (this.#slots.has(k)) continue;
			let s = 1;
			while (used.has(s)) s++;
			if (s > this.max) continue;
			this.#slots.set(k, s);
			used.add(s);
		}
		return new Map(this.#slots);
	}
}

// Health's check of memory: what it says when less than a tenth is
// available (the kernel's estimate of what can be had without swapping)
export const MEMORY_LOW = 0.1;
export function memoryLow(total: number, available: number): string | undefined {
	if (!(total > 0) || !(available >= 0) || available >= total * MEMORY_LOW) return undefined;
	return protect('warning', t('sewr.core.monitor.only_of_the_router_s', 'Only {percent}% of the router\'s memory is available: programs may be stopped by the kernel to free some.', { percent: Math.round((100 * available) / total) }));
}

// for one chart: a "nice" top of the y axis at or above max (1, 2, 2.5,
// 5 × a power of ten), so the axis label is a round number
export function niceMax(max: number): number {
	if (!(max > 0)) return 1;
	const p = 10 ** Math.floor(Math.log10(max));
	for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= max) return m * p;
	return 10 * p;
}

// a round number at or under a positive one
export function niceBelow(min: number): number {
	const p = 10 ** Math.floor(Math.log10(min));
	return [10, 5, 2.5, 2, 1].map(m => m * p).find(x => x <= min) ?? p;
}

// the same for byte rates, in powers of 1024 (1, 2, 5 × 1024^n), so an axis
// reads "2 MiB/s"
export function niceBytes(max: number): number {
	if (!(max > 1024)) return 1024;
	let unit = 1;
	while (max >= unit * 1024) unit *= 1024;
	for (const m of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1024]) if (m * unit >= max) return m * unit;
	return 1024 * unit;
}
