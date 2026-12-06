// Display formatting shared by the web UI and the TUI.

import { t } from './i18n.ts';
import { fixed, formatDate } from './intl.ts';

const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];

// n in the largest unit (each base times the last) it shows at least 1 of,
// as rounded: 1023.6 B is "1.00 KiB", not "1024 B"; the decimals too: 9.996 is "10.0", not "10.00"
function scaled(n: number, base: number, units: string[]): string {
	// (where it rounds to as toFixed does: the digits are the locale's)
	// the digits after the point it's shown with, and its value so rounded
	const places = (n: number, i: number) => (i === 0 ? 0 : Number(n.toFixed(2)) < 10 ? 2 : Number(n.toFixed(1)) < 100 ? 1 : 0);
	const rounded = (n: number, i: number) => Number(n.toFixed(places(n, i)));
	let i = 0;
	while (rounded(n, i) >= base && i < units.length - 1) {
		n /= base;
		i++;
	}
	return `${fixed(n, places(n, i))} ${units[i]}`;
}

export function formatBytes(n: number): string {
	if (!Number.isFinite(n) || n < 0) return '–';
	return scaled(n, 1024, units);
}

// a file's size as the Backup and Firmware pages say it (the web's
// wording from before formatBytes: "900 bytes", "4.9 KiB", "68 KiB",
// "3.0 MiB"; a file of a few KiB said to a tenth)
export const sizeText = (n: number) => (n < 1024 ? t('sewr.core.format.bytes', '{bytes} bytes', { bytes: n }) : n < 1048576 ? `${fixed((n / 1024), n < 10240 ? 1 : 0)} KiB` : `${fixed((n / 1048576), 1)} MiB`);

// bytes per second: "1.20 MiB/s"
export const formatRate = (n: number) => `${formatBytes(n)}/s`;

// 93784 → "1d 2h 3m"; under a minute → "42s"
export function formatDuration(seconds: number): string {
	if (!Number.isFinite(seconds) || seconds < 0) return '–';
	seconds = Math.floor(seconds);
	if (seconds < 60) return `${seconds}s`;
	const d = Math.floor(seconds / 86400);
	const h = Math.floor((seconds % 86400) / 3600);
	const m = Math.floor((seconds % 3600) / 60);
	return [d && `${d}d`, (d || h) && `${h}h`, `${m}m`].filter(Boolean).join(' ');
}

export function formatPercent(part: number, whole: number): string {
	return whole > 0 ? `${Math.round((part / whole) * 100)}%` : '–';
}

export function formatLoad(load: [number, number, number]): string {
	return load.map(l => fixed(l, 2)).join(' ');
}

const bands: Record<string, string> = { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz', '60g': '60 GHz' };

export function formatBand(band: string | undefined): string {
	return band ? bands[band] ?? band : '';
}

// dBm → rough quality bucket, for a status shape next to the number
export function signalLevel(dbm: number): 'good' | 'fair' | 'poor' {
	return dbm >= -65 ? 'good' : dbm >= -75 ? 'fair' : 'poor';
}

// a reading in dBm
export const dbmText = (dbm: number) => `${dbm} dBm`;

// bits per second, as line speeds are said (1000s)
export function formatBps(n: number): string {
	if (!Number.isFinite(n) || n < 0) return '–';
	return scaled(n, 1000, ['bit/s', 'kbit/s', 'Mbit/s', 'Gbit/s']);
}

// epoch seconds as a short date (13 Oct), a time of day (14:05), or both
export const formatDay = (tv: number) => formatDate(new Date(tv * 1000), { day: 'numeric', month: 'short' });
export const formatClock = (tv: number) => formatDate(new Date(tv * 1000), { hour: '2-digit', minute: '2-digit' });
export const formatWhen = (tv: number) => `${formatDay(tv)} ${formatClock(tv)}`;
