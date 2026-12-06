// Wireless interfaces and their clients, through rpcd's iwinfo plugin.
//
// Not network.wireless status: since netifd's wireless moved to ucode, its
// methods reject arguments they don't declare, and uhttpd adds
// ubus_rpc_session to every call, so over /ubus it always answers "invalid
// argument". iwinfo only lists interfaces that are up.

import { call, type Call, type Json, type Result } from './client.ts';
import { type Section, unavailable } from './load.ts';

export interface WifiInfo {
	ifname: string;
	phy?: string;
	up: boolean;        // iwinfo answered for it
	ssid: string;
	mode: string;
	band?: '2g' | '5g' | '6g' | '60g';
	channel?: number;
	frequency?: number; // MHz
	signal?: number;    // dBm, client mode
	bitrate?: number;   // kbit/s
	txpower?: number;   // dBm
	clients?: number;
}

export interface Station {
	mac: string;
	ifname: string;   // the access point it's associated with
	ssid: string;
	band?: WifiInfo['band'];
	signal?: number;  // dBm
	noise?: number;   // dBm
	inactive?: number;  // ms since last frame
	connected?: number; // seconds
	rxRate?: number;  // kbit/s, last frame from the station
	txRate?: number;  // kbit/s, last frame to it
	rxBytes?: number;
	txBytes?: number;
	hostname?: string; // from DHCP leases
	ip?: string;
}

// Wireless details (SSID, channel, mode, rate) hardly change but iwinfo.info
// costs ~100 ms per interface on an ath79 router, so it is reloaded at most
// this often; the client lists (assoclist) are reloaded every time.
export const WIFI_INFO_MAX_AGE_MS = 60_000;

const infoCall = (device: string) => call('iwinfo', 'info', { device });
const assocCall = (device: string) => call('iwinfo', 'assoclist', { device });

export interface WifiReplies {
	devices: Result;  // iwinfo.devices
	ifnames: string[];
	iw: Map<string, [info: Result, assoclist: Result]>;
}

// Plans the iwinfo calls of one load and remembers what it learnt for the
// next: the interface names (so known interfaces go into the main batch)
// and their details (reused for WIFI_INFO_MAX_AGE_MS). One load at a time:
//
//   const calls = wifi.calls()        → add to the load's main batch
//   const more = wifi.read(replies)   → calls for new interfaces, or []
//   const r = wifi.finish(moreReplies)
export class WifiSource {
	#now: () => number;
	#ifnames: string[] = [];
	#info = new Map<string, Result>();
	#infoAt = 0;
	// this load
	#round: string[] = [];
	#stale = false;
	#devices?: Result;
	#current: string[] = [];
	#missing: string[] = [];
	#assoc = new Map<string, Result>();

	constructor(opts: { now?: () => number } = {}) {
		this.#now = opts.now ?? Date.now;
	}

	// a load needs a second request until the interfaces are known
	get known(): boolean {
		return this.#ifnames.length > 0;
	}

	calls(): Call[] {
		this.#round = this.#ifnames.slice();
		this.#stale = this.#now() - this.#infoAt >= WIFI_INFO_MAX_AGE_MS;
		return [
			call('iwinfo', 'devices'),
			...this.#round.flatMap(d => this.#stale ? [infoCall(d), assocCall(d)] : [assocCall(d)]),
		];
	}

	read(replies: Result[]): Call[] {
		const [devices, ...rest] = replies;
		this.#devices = devices;
		this.#assoc = new Map();
		let i = 0;
		for (const d of this.#round) {
			if (this.#stale) this.#info.set(d, rest[i++]);
			this.#assoc.set(d, rest[i++]);
		}
		if (this.#stale && this.#round.length) this.#infoAt = this.#now();

		this.#current = devices.ok ? ((devices.data as Json).devices ?? []) : [];
		this.#missing = this.#current.filter(n => !this.#assoc.has(n));
		return this.#missing.flatMap(d => [infoCall(d), assocCall(d)]);
	}

	finish(more: Result[] = []): WifiReplies {
		this.#missing.forEach((d, i) => {
			this.#info.set(d, more[2 * i]);
			this.#assoc.set(d, more[2 * i + 1]);
		});
		if (this.#missing.length && !this.#round.length) this.#infoAt = this.#now();
		this.#ifnames = this.#current;
		for (const n of this.#info.keys()) if (!this.#current.includes(n)) this.#info.delete(n);

		return {
			devices: this.#devices!,
			ifnames: this.#current,
			iw: new Map(this.#current.map(n => [n, [this.#info.get(n)!, this.#assoc.get(n)!]])),
		};
	}
}

export function band(mhz: number | undefined): WifiInfo['band'] {
	if (!mhz) return undefined;
	return mhz < 3000 ? '2g' : mhz < 5925 ? '5g' : mhz < 7200 ? '6g' : '60g';
}

export function parseWireless({ devices, ifnames, iw }: WifiReplies): Section<WifiInfo[]> {
	if (!devices.ok) return unavailable(devices.error);
	const data = ifnames.map((ifname): WifiInfo => {
		const [info, assoc] = iw.get(ifname) ?? [];
		const d: Json = info?.ok ? info.data : {};
		return {
			ifname,
			phy: d.phy,
			up: !!info?.ok,
			ssid: d.ssid ?? '',
			mode: d.mode ?? '',
			band: band(d.frequency),
			channel: d.channel,
			frequency: d.frequency,
			// in client mode the signal of the AP we're connected to
			signal: (d.mode === 'Client' && d.signal) || undefined,
			bitrate: d.bitrate,
			txpower: d.txpower,
			clients: assoc?.ok && d.mode !== 'Client' ? ((assoc.data as Json).results ?? []).length : undefined,
		};
	});
	return { status: 'ok', data: data.sort((a, b) => (a.phy ?? '').localeCompare(b.phy ?? '') || a.ifname.localeCompare(b.ifname)) };
}

// the clients of every access point, strongest signal first
// a reading in dBm: a number other than 0 (0: the driver has none)
const dbm = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v !== 0 ? v : undefined);

export function parseStations({ devices, ifnames, iw }: WifiReplies): Section<Station[]> {
	if (!devices.ok) return unavailable(devices.error);
	const data = ifnames.flatMap(ifname => {
		const [info, assoc] = iw.get(ifname) ?? [];
		if (!assoc?.ok) return [];
		const d: Json = info?.ok ? info.data : {};
		if (d.mode === 'Client') return [];
		return ((assoc.data as Json).results ?? []).map((s: Json): Station => ({
			mac: String(s.mac ?? '').toLowerCase(),
			ifname,
			ssid: d.ssid ?? '',
			band: band(d.frequency),
			signal: dbm(s.signal),
			noise: dbm(s.noise),
			inactive: s.inactive,
			connected: s.connected_time,
			rxRate: s.rx?.rate || undefined,
			txRate: s.tx?.rate || undefined,
			rxBytes: s.rx?.bytes,
			txBytes: s.tx?.bytes,
		}));
	});
	return { status: 'ok', data: data.sort((a: Station, b: Station) => (b.signal ?? -999) - (a.signal ?? -999)) };
}
