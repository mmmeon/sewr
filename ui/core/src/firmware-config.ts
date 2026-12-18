// A flash with another router's settings: a configuration backup (a
// .tar.gz, as sysupgrade -b, LuCI or sewr made it) uploaded beside the
// image (sewr-firmware's config_upload), checked as the Backup page's
// restore checks one (check_config: the same refusals, files outside /etc
// said), with what of it is another router's (its host name, board, MAC
// addresses, ports, switch, radios, LAN address), and then flashed with
// it: startUpgrade's choice.config (sysupgrade -f). The new image's first
// boot extracts it in / as it is: on other hardware, ports, switch
// settings, radios and MAC addresses that don't fit leave the router
// unreachable on the LAN. LuCI offers no such flash.
//
// The plugin checks everything here again; these checks are for saying
// what's wrong before sending.

import { refusal, sourceSize, type Ubus, UbusError, UbusStatus, uploadChunks, type UploadOptions, type UploadSource } from './client.ts';
import { archiveInfo, type ArchiveInfo } from './backup.ts';
import { BUSY, CONFIG_GONE, ConfigRecheckError, FirmwareError, type FirmwareInfo, mib, UPGRADING } from './firmware.ts';
import { atMost, uploadFailed } from './upload.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';
import { formatList } from './intl.ts';

// what the router takes at most (CONFIG_MAX, as sewr-backup's uploads)
export const CONFIG_MAX = 2 * 1024 * 1024;

const tooBig = (max: number) => protect('error', t('sewr.core.firmware.config_too_big', '{max, select, none {Too big for a settings backup} other {Too big for a settings backup (at most {max})}}', { max: atMost(max) }));

function refused(r: any): void {
	if (refusal(r) === 'upgrading') throw new FirmwareError(UPGRADING());
	if (refusal(r) === 'busy') throw new FirmwareError(BUSY());
}

// What's wrong with a file to send as the settings backup; undefined if
// it may be one. head: its first bytes (a gzip starts 1f 8b), where read.
// With info: over the router's limit, or more RAM than it has free (it
// takes twice its size: sysupgrade copies it to /tmp; the one an upload
// replaces frees its bytes once, its copy isn't made yet).
export function configError(size: number, info?: Pick<FirmwareInfo, 'config' | 'memAvailable' | 'reserve'>, head?: Uint8Array): string | undefined {
	if (!size) return t('sewr.core.common.file_empty', 'The file is empty');
	const max = info?.config?.max || CONFIG_MAX;
	if (size > max) return tooBig(max);
	if (head && head.length >= 2 && (head[0] !== 0x1f || head[1] !== 0x8b)) return t('sewr.core.backup.not_a_tar_gz_file', 'Not a .tar.gz file (a backup made by sewr, LuCI or sysupgrade -b)');
	const c = info?.config;
	const replaced = c?.otherUpload ? c.otherUploadSize : c?.upload?.received ?? 0;
	const free = info?.memAvailable === undefined || replaced === undefined ? undefined : info.memAvailable + replaced;
	if (free !== undefined && free - 2 * size < info!.reserve) {
		return t('sewr.core.firmware.config_no_ram', 'The router doesn\'t have the RAM for this settings backup beside the image: it takes {needed} (sysupgrade copies it), {free} is free and the upgrade needs {reserve} besides.', { needed: mib(2 * size), free: mib(Math.max(0, free)), reserve: mib(info!.reserve) });
	}
	return undefined;
}

// Uploads the settings backup in chunks: its id on the router, for
// checkConfig and startUpgrade's choice.config. limits: the router's
// (loadFirmwareInfo's config.max, the chunk); not given, they're asked.
export async function uploadConfig(ubus: Ubus, bytes: UploadSource, o: Pick<UploadOptions, 'progress' | 'signal' | 'onId' | 'limits'> = {}): Promise<string> {
	const bad = configError(sourceSize(bytes), undefined, bytes instanceof Uint8Array ? bytes.subarray(0, 2) : undefined);
	if (bad) throw new FirmwareError(bad);
	let limits = o.limits;
	if (!limits) {
		try {
			const u = await ubus.call<any>('sewr-firmware', 'upload_info');
			limits = { max: Number(u?.config?.max) || CONFIG_MAX, chunk: Number(u?.chunk) || 0 };
		} catch {
			limits = { max: CONFIG_MAX, chunk: 0 };
		}
	}
	return uploadChunks(ubus, 'sewr-firmware', 'config_upload', bytes, {
		...o,
		limits,
		failed: uploadFailed(why => new FirmwareError(why), 'file', true),
		refused: r => {
			refused(r);
			const no = refusal(r);
			if (no === 'too_big') throw new FirmwareError(tooBig(Number(r.max) || 0));
			if (no === 'no_room') {
				throw new FirmwareError(r.tmp
					? t('sewr.core.firmware.config_no_tmp', '/tmp (RAM) hasn\'t the room for the settings backup: {free} free, it takes {needed} (sysupgrade copies it) and the upgrade {reserve} besides. The upload was removed.', { free: mib(Number(r.available) || 0), needed: mib(Number(r.needed) || 0), reserve: mib(Number(r.reserve) || 0) })
					: t('sewr.core.firmware.config_out_of_ram', 'The router ran out of RAM for the settings backup: {free} free, it takes {needed} (sysupgrade copies it) and the upgrade {reserve} besides. The upload was removed.', { free: mib(Number(r.available) || 0), needed: mib(Number(r.needed) || 0), reserve: mib(Number(r.reserve) || 0) }));
			}
			if (no) throw new FirmwareError(t('sewr.core.firmware.the_router_refused_the_upload', 'The router refused the upload ({no})', { no }));
		},
	});
}

export async function discardConfig(ubus: Ubus, id: string): Promise<void> {
	let r: any;
	try {
		r = await ubus.call('sewr-firmware', 'discard_config', { id });
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) return;
		throw e;
	}
	refused(r);
	if (refusal(r)) throw new FirmwareError(t('sewr.core.backup.the_router_refused_to_remove', 'The router refused to remove the upload ({refusal})', { refusal: refusal(r) }));
}

// --- what a settings backup says of the router it came from

export interface SettingsFrom {
	hostname?: string;     // its host name
	board?: string;        // its board.json's model id, where the backup has one
	routerBoard?: string;  // this router's
	macs: { section: string; mac: string; here: boolean }[];  // MAC addresses its network settings set; here: this router has it
	devices: string[];     // network devices it names that this router hasn't
	switch: boolean;       // it has swconfig switch settings
	routerSwitch: boolean; // this router's settings have some
	radios: { section: string; path: string; here: boolean }[]; // its radios; here: this router has that path
	lan?: string;          // its LAN's static address: where the router comes back
}

export interface ConfigCheck extends ArchiveInfo {
	settings?: SettingsFrom; // a valid backup's (absent: invalid, or the router couldn't read them)
}

const str = (v: unknown): v is string => typeof v === 'string' && v !== '';

function settingsFrom(s: any): SettingsFrom | undefined {
	if (!s || typeof s !== 'object') return undefined;
	const list = (v: unknown) => (Array.isArray(v) ? v : []);
	return {
		...(str(s.hostname) ? { hostname: s.hostname } : {}),
		...(str(s.board) ? { board: s.board } : {}),
		...(str(s.router_board) ? { routerBoard: s.router_board } : {}),
		macs: list(s.macs).filter((m: any) => str(m?.mac)).map((m: any) => ({ section: String(m.section ?? ''), mac: m.mac, here: m.here === true })),
		devices: list(s.devices).filter(str),
		switch: s.switch === true,
		routerSwitch: s.router_switch === true,
		radios: list(s.radios).filter((r: any) => str(r?.path)).map((r: any) => ({ section: String(r.section ?? ''), path: r.path, here: r.here === true })),
		...(str(s.lan) ? { lan: s.lan } : {}),
	};
}

// What the uploaded settings backup holds, whether the new image would
// take it (archiveProblem says why not), and what of it is another
// router's.
export async function checkConfig(ubus: Ubus, id: string): Promise<ConfigCheck> {
	let r: any;
	try {
		r = await ubus.with({ timeoutMs: 45_000 }).call('sewr-firmware', 'check_config', { id });
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) throw new ConfigRecheckError(CONFIG_GONE());
		throw e;
	}
	refused(r);
	if (refusal(r) === 'incomplete') throw new FirmwareError(t('sewr.core.backup.the_upload_is_incomplete_of', 'The upload is incomplete ({received} of {size} bytes): upload the file again', { received: r.received, size: r.size }));
	if (refusal(r)) throw new FirmwareError(t('sewr.core.backup.the_router_refused_to_check', 'The router refused to check it ({refusal})', { refusal: refusal(r) }));
	const settings = settingsFrom(r?.settings);
	return { ...archiveInfo(r), ...(settings ? { settings } : {}) };
}

// What goes wrong with a settings backup from other hardware, said where
// it's offered
export const OTHER_ROUTER_NOTE = () => protect('warning', t('sewr.core.firmware.other_router_note', 'The new firmware starts with the backup\'s settings as they are, nothing adapted to this router: on other hardware, port and interface names, switch (VLAN) settings, radios and MAC addresses that don\'t fit can leave it unreachable on the LAN until it\'s fixed over SSH, through failsafe mode or by a reset. LuCI doesn\'t offer this, and doesn\'t warn of another router\'s backup on a restore either.'));

// What of the backup is another router's, a sentence each (none: nothing
// says it is); hostname: this router's
export function settingsNotes(s: SettingsFrom, hostname: string): { text: string; warn?: boolean }[] {
	const out: { text: string; warn?: boolean }[] = [];
	if (s.hostname && s.hostname !== hostname) out.push({ text: protect('state', t('sewr.core.firmware.settings_of_other', 'These are the settings of {name}, not of this router ({here}).', { name: s.hostname, here: hostname })) });
	if (s.board && s.routerBoard && s.board !== s.routerBoard) out.push({ text: t('sewr.core.firmware.other_board', 'It was made on a {board}; this router is a {here}.', { board: s.board, here: s.routerBoard }), warn: true });
	if (!s.board) out.push({ text: protect('state', t('sewr.core.firmware.no_board', 'It doesn\'t say which hardware it came from (a backup keeps /etc/board.json only when Files kept lists it).')) });
	const macs = s.macs.filter(m => !m.here);
	if (macs.length) out.push({ text: t('sewr.core.firmware.other_macs', '{count, plural, one {It sets a MAC address this router hasn\'t ({macs}): if the router it came from still runs on the same network, the two lose each other\'s traffic.} other {It sets # MAC addresses this router hasn\'t ({macs}): if the router they came from still runs on the same network, the two lose each other\'s traffic.}}', { count: macs.length, macs: formatList(macs.map(m => m.mac)) }), warn: true });
	if (s.devices.length) out.push({ text: t('sewr.core.firmware.other_devices', '{count, plural, one {Its network settings use {devices}, which this router hasn\'t: what\'s on it stays down, and the LAN may not come up.} other {Its network settings use {devices}, which this router hasn\'t: what\'s on them stays down, and the LAN may not come up.}}', { count: s.devices.length, devices: formatList(s.devices) }), warn: true });
	if (s.switch && !s.routerSwitch) out.push({ text: protect('state', t('sewr.core.firmware.switch_extra', 'It has switch (swconfig) settings, which this router doesn\'t use.')) });
	if (!s.switch && s.routerSwitch) out.push({ text: t('sewr.core.firmware.switch_missing', 'It has no switch (swconfig) settings, which this router has: its ports may not be in the LAN.'), warn: true });
	const radios = s.radios.filter(r => !r.here);
	if (radios.length) out.push({ text: t('sewr.core.firmware.other_radios', '{count, plural, one {Its radio isn\'t on this router (another device path): its Wi-Fi stays off until it\'s set up again.} other {# of its radios aren\'t on this router (other device paths): their Wi-Fi stays off until it\'s set up again.}}', { count: radios.length }), warn: true });
	if (s.lan) out.push({ text: protect('state', t('sewr.core.firmware.comes_back_at', 'The router comes back at {lan}, the backup\'s LAN address.', { lan: s.lan })) });
	return out;
}
