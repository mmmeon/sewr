// Raw flash backups: the partitions /proc/mtd lists, each downloaded whole
// from /dev/mtdblockN, as LuCI 25.12's "Save mtdblock contents" does,
// through the sewr-backup rpcd plugin (flash_list, flash_read: chunks of
// 256 KiB as base64, read from the device on each call, nothing kept on
// the router). Read only: sewr never writes a partition back.

import { type Ubus, UbusStatus } from './client.ts';
import { BackupError, readChunks } from './backup.ts';
import { t } from './i18n.ts';
import { aside, protect } from './locale.ts';
import { sentences } from './sentences.ts';

export interface FlashPartition {
	index: number;      // N of mtdN
	name: string;       // as /proc/mtd has it
	size: number;       // bytes
	erasesize: number;
	readable: boolean;  // /dev/mtdblockN is there
	mounted?: 'rw' | 'ro';
}

// The router's flash partitions (none on a router without raw flash: x86,
// eMMC).
export async function loadFlash(ubus: Ubus): Promise<FlashPartition[]> {
	const r = await ubus.call<any>('sewr-backup', 'flash_list');
	return Array.isArray(r?.partitions) ? r.partitions.filter((p: any) => Number.isInteger(p?.index) && p.index >= 0 && typeof p.name === 'string' && Number.isInteger(p.size) && p.size >= 0)
		.map((p: any): FlashPartition => ({
			index: p.index, name: p.name, size: p.size, erasesize: Number(p.erasesize) || 0, readable: p.readable === true,
			...(p.mounted === 'rw' || p.mounted === 'ro' ? { mounted: p.mounted } : {}),
		})) : [];
}

// What to know before downloading one, or undefined.
export function flashNote(p: FlashPartition): string | undefined {
	if (!p.readable) return protect('state', t('sewr.core.flash.no_block_device', 'The router has no /dev/mtdblock{index} for it (a kernel without mtdblock?): it can\'t be read here.', { index: p.index }));
	if (p.mounted === 'rw') return protect('warning', t('sewr.core.flash.mounted_rw', 'It\'s mounted read-write (the settings overlay?): what\'s written while it downloads makes a copy that may not read back.'));
	return undefined;
}

// said wherever raw flash is offered
export const FLASH_INTRO = () => sentences(aside('explain', t('sewr.core.flash.explain.intro', 'A partition\'s raw contents, as LuCI\'s "Save mtdblock contents" downloads them: for recovering a router with a flasher, or keeping its calibration data.')), protect('warning', t('sewr.core.flash.keep_private', 'It can hold the settings with their passwords and keys: keep it private. sewr never writes flash: putting one back is mtd over SSH, or a flasher.')));

// <host>.mtd<N>.<name>.bin, as LuCI names it (the name's runs of other
// characters than letters and digits as -)
export function flashFileName(hostname: string, p: Pick<FlashPartition, 'index' | 'name'>): string {
	const host = hostname.replace(/[^A-Za-z0-9._-]+/g, '_') || 'router';
	return `${host}.mtd${p.index}.${p.name.replace(/[^a-zA-Z0-9]+/g, '-')}.bin`;
}

// The partition's bytes, in the plugin's chunks. progress: bytes so far;
// signal: checked between chunks; write: each chunk handed on as it comes
// (a file being written) instead of kept, the bytes returned then empty.
export async function downloadFlash(ubus: Ubus, p: FlashPartition, opts: { progress?: (bytes: number) => void; signal?: AbortSignal; write?: (chunk: Uint8Array) => Promise<void> | void } = {}): Promise<Uint8Array> {
	if (!p.readable) throw new BackupError(flashNote(p)!);
	return readChunks(ubus, 'flash_read', { index: p.index }, p.size, {
		...opts,
		gone: () => new BackupError(t('sewr.core.flash.gone', 'The router no longer has mtd{index} as it was listed: list the partitions again', { index: p.index })),
		failed: e => (e.hasStatus(UbusStatus.UNKNOWN_ERROR) ? new BackupError(t('sewr.core.flash.read_failed', 'Reading the partition failed on the router (a flash error; the system log may say where)')) : undefined),
	});
}
