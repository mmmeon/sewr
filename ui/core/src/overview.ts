// The status overview: system, interfaces, wireless and DHCP leases, from
// core ubus objects only (no LuCI rpcd plugins), in one batched request per
// refresh. The first load needs a second request for the wireless details
// (see WifiSource).

import { type Lease, leaseCalls, parseLeases } from './leases.ts';
import { call, type Json, type Loader, type LoadStats, Requests, Ubus, unwrap } from './client.ts';
import type { Seeded } from './monitor.ts';
import { type Section, unavailable } from './load.ts';
import type { SlotAsk } from './views/ext-recheck.ts';
import { parseWireless, type WifiInfo, WifiSource } from './wifi.ts';

export interface SystemInfo {
	hostname: string;
	model: string;
	cpu: string;
	firmware: string;
	kernel: string;
	target: string;
	localtime: number; // unix seconds, router's clock
	uptime: number;    // seconds
	load: [number, number, number];
	memory: { total: number; available: number }; // bytes
	storage?: { total: number; used: number };     // bytes, root filesystem
}

export interface InterfaceInfo {
	name: string;
	up: boolean;
	proto: string;
	device?: string;
	ipv4: string[]; // address/prefix
	ipv6: string[];
	uptime?: number;
	rx?: number; // bytes
	tx?: number;
}

export interface Overview extends LoadStats {
	stats?: Json; // sewr-monitor's stats as they came (the tiles parse them, in a chunk of their own); none where they can't be read
	system: SystemInfo;
	interfaces: Section<InterfaceInfo[]>;
	wireless: Section<WifiInfo[]>;
	leases: Section<Lease[]>;
}

// the router's name and model, for the header of both UIs
export interface Board {
	hostname: string;
	model: string;
}

export const boardCall = () => call('system', 'board');

export const parseBoard = (b: Json): Board => ({ hostname: b.hostname, model: b.model || b.system || '' });

export async function loadBoard(ubus: Ubus): Promise<Board> {
	const [r] = await ubus.batch<Json>([boardCall()]);
	return parseBoard(unwrap(r));
}

// what a load may carry for the status.card slot (views/ext-recheck.ts's
// SlotCheck): calls for its first request, and what takes their replies
export interface LoadExtra {
	ask(): SlotAsk;
}

// how many loads may try the check, for one opening or reload
const CHECK_TRIES = 2;

export class OverviewLoader implements Loader<Overview> {
	readonly ubus: Ubus;
	#devices: string[] = []; // L3 devices of the last interface dump
	#wifi: WifiSource;
	#now: () => number;
	#extra?: LoadExtra;
	// The slot's check: the next load carries it while #carry says so (on
	// opening and after again(), each a generation). A failed try (the load,
	// or the check's own follow-up) leaves one more, on the next load,
	// usually a poll, then it's dropped till
	// the next generation: the check shares the batch, so one that wedges
	// it would otherwise keep the Overview from ever loading.
	#carry = true;
	#generation = 0;
	#history?: Seeded;
	#failed = 0;

	// history: the graphs' window, given rpcd's samples with the first load (monitor.ts' Seeded)
	constructor(ubus: Ubus, opts: { now?: () => number; extra?: LoadExtra; history?: Seeded } = {}) {
		this.ubus = ubus;
		this.#history = opts.history;
		this.#wifi = new WifiSource(opts);
		this.#now = opts.now ?? Date.now;
		this.#extra = opts.extra;
	}

	// the next load is a reload: it checks the extensions again, as a poll
	// doesn't but for a failed try's retry
	again(): void {
		this.#generation++;
		this.#carry = true;
		this.#failed = 0;
	}

	#tryFailed(generation: number) {
		if (generation === this.#generation) this.#carry = ++this.#failed < CHECK_TRIES;
	}

	// Throws the UbusError of system.board/info if those fail: with the
	// package's ACL that means the session is gone (error.accessDenied) or
	// the router is unreachable.
	//
	// When wireless needs a second request (first load), everything else
	// goes to onPartial first, with wireless 'loading'. Both carry the same
	// fetchedAt, so rates between them come out empty instead of from a
	// fraction of a second.
	async load(onPartial?: (o: Overview) => void): Promise<Overview> {
		const req = new Requests(this.ubus);
		const known = this.#wifi.known;
		// all devices the first time; then only the interfaces' own, which is
		// about half the work on a router with many devices
		const deviceCalls = this.#devices.length
			? this.#devices.map(name => call('network.device', 'status', { name }))
			: [call('network.device', 'status')];
		const wifiCalls = this.#wifi.calls();
		const generation = this.#generation;
		const extra = this.#carry ? this.#extra?.ask() : undefined;
		const seed = this.#history?.seedCall();

		const failed = (e: unknown) => {
			if (extra?.calls.length) this.#tryFailed(generation);
			return e;
		};
		const results = await req.batch([
			call('system', 'board'),
			call('system', 'info'),
			call('network.interface', 'dump'),
			...leaseCalls(),
			...deviceCalls,
			...wifiCalls,
			call('sewr-monitor', 'stats'),
			...seed ? [seed] : [],
			...extra?.calls ?? [],
		]).catch(e => {
			throw failed(e);
		});
		const [board, info, ifaces, leaseFile, dhcp] = results;
		if (!board.ok) throw failed(board.error);
		if (!info.ok) throw failed(info.error);
		const deviceReplies = results.slice(5, 5 + deviceCalls.length);
		const wifiReplies = results.slice(5 + deviceCalls.length, 5 + deviceCalls.length + wifiCalls.length);
		const stats = results[5 + deviceCalls.length + wifiCalls.length];
		const after = 6 + deviceCalls.length + wifiCalls.length + (seed ? 1 : 0);
		if (seed) this.#history!.seed(results[after - 1]);
		if (extra) {
			if (generation === this.#generation) this.#carry = false;
			void extra.take(results.slice(after))?.then(ok => ok || this.#tryFailed(generation));
		}

		const devices: Record<string, unknown> = {};
		if (this.#devices.length) {
			this.#devices.forEach((name, i) => {
				const r = deviceReplies[i];
				if (r.ok) devices[name] = r.data;
			});
		} else if (deviceReplies[0].ok) {
			Object.assign(devices, deviceReplies[0].data);
		}
		this.#devices = ifaces.ok ? l3Devices(ifaces.data) : [];

		const fetchedAt = Date.now();
		const snapshot = (wireless: Section<WifiInfo[]>): Overview => ({
			system: parseSystem(board.data, info.data),
			interfaces: ifaces.ok
				? { status: 'ok', data: parseInterfaces(ifaces.data, devices) }
				: unavailable(ifaces.error),
			wireless,
			leases: parseLeases([leaseFile, dhcp], this.#now()),
			...(stats.ok ? { stats: stats.data } : {}),
			...req.stats(fetchedAt),
		});

		const more = this.#wifi.read(wifiReplies);
		if (!more.length) return snapshot(parseWireless(this.#wifi.finish()));
		// later, a new interface just waits for the second request
		if (!known) onPartial?.(snapshot({ status: 'loading' }));
		return snapshot(parseWireless(this.#wifi.finish(await req.batch(more))));
	}
}

// bytes per second per interface between two loads; interfaces whose
// counters went backwards (device restarted) are left out
export function interfaceRates(prev: Overview | undefined, cur: Overview): Map<string, { rx: number; tx: number }> {
	const rates = new Map<string, { rx: number; tx: number }>();
	if (!prev || prev.interfaces.status !== 'ok' || cur.interfaces.status !== 'ok') return rates;
	const dt = (cur.fetchedAt - prev.fetchedAt) / 1000;
	if (dt <= 0) return rates;
	const before = new Map(prev.interfaces.data.map(i => [i.name, i]));
	for (const i of cur.interfaces.data) {
		const p = before.get(i.name);
		if (p?.rx == null || p.tx == null || i.rx == null || i.tx == null || i.rx < p.rx || i.tx < p.tx) continue;
		rates.set(i.name, { rx: (i.rx - p.rx) / dt, tx: (i.tx - p.tx) / dt });
	}
	return rates;
}

export function parseSystem(board: Json, info: Json): SystemInfo {
	const root = info.root;
	return {
		hostname: board.hostname ?? '',
		model: board.model ?? board.system ?? '',
		cpu: board.system ?? '',
		firmware: board.release?.description ?? '',
		kernel: board.kernel ?? '',
		target: board.release?.target ?? '',
		localtime: info.localtime ?? 0,
		uptime: info.uptime ?? 0,
		load: (info.load ?? [0, 0, 0]).map((l: number) => l / 65536) as [number, number, number],
		memory: {
			total: info.memory?.total ?? 0,
			// "available" is the kernel's estimate; older procd lacks it
			available: info.memory?.available
				?? (info.memory?.free ?? 0) + (info.memory?.buffered ?? 0) + (info.memory?.cached ?? 0),
		},
		// procd reports filesystems in KiB
		storage: root ? { total: root.total * 1024, used: root.used * 1024 } : undefined,
	};
}

// the devices whose counters the interface list shows
export function l3Devices(dump: Json): string[] {
	const names = (dump.interface ?? [])
		.filter((i: Json) => i.interface !== 'loopback')
		.map((i: Json) => i.l3_device ?? i.device)
		.filter((n: unknown): n is string => typeof n === 'string');
	return [...new Set<string>(names)];
}

export function parseInterfaces(dump: Json, devices: Json): InterfaceInfo[] {
	return (dump.interface ?? [])
		.filter((i: Json) => i.interface !== 'loopback')
		.map((i: Json): InterfaceInfo => {
			const device = i.l3_device ?? i.device;
			const stats = device ? devices[device]?.statistics : undefined;
			const v6 = [
				...(i['ipv6-address'] ?? []),
				...(i['ipv6-prefix-assignment'] ?? []).map((p: Json) => p['local-address']).filter(Boolean),
			];
			return {
				name: i.interface,
				up: !!i.up,
				proto: i.proto ?? '',
				device,
				ipv4: (i['ipv4-address'] ?? []).map((a: Json) => `${a.address}/${a.mask}`),
				ipv6: v6.map((a: Json) => `${a.address}/${a.mask}`),
				uptime: i.up ? i.uptime : undefined,
				rx: stats?.rx_bytes,
				tx: stats?.tx_bytes,
			};
		})
		.sort((a: InterfaceInfo, b: InterfaceInfo) => a.name.localeCompare(b.name));
}
