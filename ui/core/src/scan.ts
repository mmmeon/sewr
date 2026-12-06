// Channel scan: rpcd's iwinfo scan of one wireless interface, through the
// sewr-monitor plugin's `scan` (the sewr-scan group, as write access):
// one scan at a time and at most one per 30 s, as rpcd runs the scan in
// its own process and answers nothing else for its whole duration, and on
// drivers that can't add a second interface iwinfo takes the access point
// down, scans, brings it back up and makes hostapd reload: every client
// of that radio disconnects. The page offers only the interfaces `iwinfo
// devices` lists (the plugin checks it again), and scans when asked, never
// by itself. Nearby networks by channel, and how busy each channel is.

import { type Json, refusal, Ubus, UbusError, UbusStatus } from './client.ts';
import { PageError } from './errors.ts';
import { band, type WifiInfo } from './wifi.ts';
import { t } from './i18n.ts';

export interface ScanResult {
	ssid?: string;       // absent: a hidden network
	bssid: string;
	mode: string;        // Master, Ad-Hoc, Mesh Point, …
	band?: WifiInfo['band'];
	channel: number;
	mhz: number;         // the primary channel's centre
	signal?: number;     // dBm
	quality?: number;    // of qualityMax
	qualityMax?: number;
	encryption: string;  // "WPA2 PSK (CCMP)", "open", …
	width: number;       // MHz the network uses: 20, 40, 80, 160
	low: number;         // MHz, the lowest edge it occupies
	high: number;        // MHz, the highest
}

// a channel number in a band → its centre (MHz)
export function channelMhz(ch: number, b: WifiInfo['band']): number {
	if (b === '2g') return ch === 14 ? 2484 : 2407 + 5 * ch;
	if (b === '6g') return ch === 2 ? 5935 : 5950 + 5 * ch;
	if (b === '60g') return 56160 + 2160 * ch;
	return 5000 + 5 * ch;
}

// rpcd's encryption object: { enabled, wpa: [1,2,3], authentication:
// ['psk','sae',…], ciphers: ['ccmp',…], wep? }
export function encryptionText(e: Json): string {
	if (!e || e.enabled === false) return 'open';
	if (e.wep) return 'WEP';
	const wpa = Array.isArray(e.wpa) ? e.wpa : [];
	const ver = wpa.map((v: number) => (v === 1 ? 'WPA' : `WPA${v}`)).join('/');
	const auth = Array.isArray(e.authentication) ? e.authentication.map((a: string) => a.toUpperCase()).join('/') : '';
	const ciphers = Array.isArray(e.ciphers) ? e.ciphers.map((c: string) => c.toUpperCase()).join(', ') : '';
	return [ver || 'encrypted', auth].filter(Boolean).join(' ') + (ciphers ? ` (${ciphers})` : '');
}

// rpcd's reply: { results: [{ ssid, bssid, mode, band (2, 5, 6; newer
// rpcd), channel, mhz, signal, quality, quality_max, ht_operation?:
// { primary_channel, secondary_channel_offset: "no secondary" | "above" |
// "below", channel_width: 20 | 2040 }, vht_operation?: { channel_width:
// 40 (20 or 40) | 80 | 160 | 8080, center_freq_1, center_freq_2 }
// (channel numbers), encryption }] }
export function parseScan(r: Json): ScanResult[] {
	const list: Json[] = Array.isArray(r?.results) ? r.results : [];
	return list.flatMap((x): ScanResult[] => {
		const mhz = Number(x?.mhz), channel = Number(x?.channel);
		if (!(mhz > 0) || !(channel > 0)) return [];
		const b = x.band === 2 ? '2g' : x.band === 5 ? '5g' : x.band === 6 ? '6g' : x.band === 60 ? '60g' : band(mhz);
		let width = 20, centre = mhz;
		const ht = x.ht_operation, vht = x.vht_operation;
		if (ht && ht.channel_width === 2040 && (ht.secondary_channel_offset === 'above' || ht.secondary_channel_offset === 'below')) {
			width = 40;
			centre = mhz + (ht.secondary_channel_offset === 'above' ? 10 : -10);
		}
		if (vht && (vht.channel_width === 80 || vht.channel_width === 160 || vht.channel_width === 8080) && vht.center_freq_1 > 0) {
			// 80+80: the primary 80 MHz segment
			width = vht.channel_width === 160 ? 160 : 80;
			centre = channelMhz(Number(vht.center_freq_1), b);
			// some drivers put the 160 MHz centre in center_freq_2 and the
			// primary 80's in center_freq_1
			if (vht.channel_width === 80 && vht.center_freq_2 > 0 && Math.abs(Number(vht.center_freq_2) - Number(vht.center_freq_1)) === 8) {
				width = 160;
				centre = channelMhz(Number(vht.center_freq_2), b);
			}
		}
		const signal = typeof x.signal === 'number' && x.signal < 0 ? x.signal : undefined;
		return [{
			...(typeof x.ssid === 'string' && x.ssid ? { ssid: x.ssid } : {}),
			bssid: String(x.bssid ?? '').toLowerCase(),
			mode: String(x.mode ?? ''),
			band: b,
			channel, mhz,
			...(signal !== undefined ? { signal } : {}),
			...(typeof x.quality === 'number' ? { quality: x.quality, qualityMax: x.quality_max } : {}),
			encryption: encryptionText(x.encryption),
			width,
			low: centre - width / 2,
			high: centre + width / 2,
		}];
	}).sort((a, b) => a.mhz - b.mhz || (b.signal ?? -999) - (a.signal ?? -999));
}

// the 20 MHz channels the page charts per band (2.4 GHz: 1–13; 5 GHz: the
// usual ones; 6 GHz: those the scan saw)
const CH5 = [36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144, 149, 153, 157, 161, 165];

export interface ChannelUse {
	channel: number;
	mhz: number;
	networks: number;  // networks occupying it (any of their width)
	primary: number;   // networks whose primary channel it is
	strongest?: number; // dBm of the strongest of them
}

// How busy each channel of a band is: a network counts on every channel
// its width covers (a 2.4 GHz network also on the channels within 20 MHz of
// its centre, as their spectrum overlaps)
export function channelUse(list: ScanResult[], b: WifiInfo['band'], own?: number[]): ChannelUse[] {
	const nets = list.filter(n => n.band === b);
	let channels = b === '2g' ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13] : b === '5g' ? CH5 : [];
	const seen = [...nets.map(n => n.channel), ...(own ?? [])].filter(c => !channels.includes(c));
	channels = [...channels, ...new Set(seen)].sort((x, y) => x - y);
	return channels.map(channel => {
		const mhz = channelMhz(channel, b);
		const lo = mhz - 10, hi = mhz + 10;
		const on = nets.filter(n => n.low < hi && n.high > lo);
		const signals = on.map(n => n.signal).filter((s): s is number => s !== undefined);
		return {
			channel, mhz, networks: on.length, primary: nets.filter(n => n.channel === channel).length,
			...(signals.length ? { strongest: Math.max(...signals) } : {}),
		};
	});
}

// Scans on device (an interface iwinfo lists); the request may take a while
export async function runScan(ubus: Ubus, device: string, devices: string[]): Promise<ScanResult[]> {
	if (!devices.includes(device)) throw new PageError(t('sewr.core.scan.not_a_wireless_interface_of', 'Not a wireless interface of this router'));
	let r: Json;
	try {
		r = await ubus.with({ timeoutMs: 45_000 }).call('sewr-monitor', 'scan', { device });
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.INVALID_ARGUMENT)) throw new PageError(t('sewr.core.scan.isn_t_one_the_router', '{device} isn\'t one the router lists now', { device }));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) throw new PageError(t('sewr.core.scan.is_gone', '{device} is gone', { device }));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_SUPPORTED)) throw new PageError(t('sewr.core.scan.can_t_scan', '{device} can\'t scan', { device }));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.TIMEOUT)) throw new PageError(t('sewr.core.scan.the_scan_took_too_long', 'The scan took too long'));
		throw e;
	}
	const no = refusal(r);
	if (no === 'busy') throw new PageError(t('sewr.core.scan.another_scan_is_running_here', 'Another scan is running (here or elsewhere): try again when it\'s done'));
	if (no === 'interval') throw new PageError(t('sewr.core.scan.the_router_scans_at_most', 'The router scans at most every 30 s: try again in {seconds} s', { seconds: typeof r.wait === 'number' ? r.wait : 30 }));
	if (no === 'not_listed') throw new PageError(t('sewr.core.scan.isn_t_one_the_router', '{device} isn\'t one the router lists now', { device }));
	if (no) throw new PageError(t('sewr.core.scan.the_router_refused_the_scan', 'The router refused the scan ({no})', { no }));
	return parseScan(r);
}

// the interfaces to offer: iwinfo devices
export async function loadScanDevices(ubus: Ubus): Promise<string[]> {
	const r = await ubus.call<{ devices?: string[] }>('iwinfo', 'devices');
	return (r?.devices ?? []).filter(d => typeof d === 'string').sort();
}
