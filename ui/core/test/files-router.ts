// A fake of the sewr-backup and sewr-firmware plugins (their replies'
// shapes, as the plugins answer), on core's fake router: backups made and
// read in chunks, uploads, checks, the keep list, and what a restore, a
// reset or an upgrade would be asked to do, recorded. Nothing runs: a
// flash, a restore and a reset only say they started.
import { fromBase64 } from '../src/sha256.ts';
import { sha256Hex } from '../src/firmware.ts';
import { router } from './router.ts';

export const archiveFiles = [
	{ path: 'etc/config/network', type: 'file', size: 434 },
	{ path: 'etc/config/system', type: 'file', size: 211 },
	{ path: 'etc/localtime', type: 'symlink', size: 0, target: '/tmp/TZ' },
];

// a .tar.gz's first bytes, then n bytes in all
export const gzBytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => (i === 0 ? 0x1f : i === 1 ? 0x8b : i % 251));

const READ_CHUNK = 262144;

export interface FilesOptions {
	hostname?: string;
	backup?: Uint8Array;           // what sysupgrade -b makes
	keep?: string;                 // /etc/sysupgrade.conf
	resetSupported?: boolean;
	check?: (bytes: Uint8Array) => object; // the firmware check's verdict (its tests, valid, …)
	restoreCheck?: (bytes: Uint8Array) => object;
	upgrade?: (args: any) => object | undefined; // the upgrade's reply instead of { started: true }
	status?: () => object | undefined;           // status's reply while upgrading
	firmware?: object;             // more of firmware.upload_info's reply
	firmwareInfo?: object;         // more of firmware.info's reply (packages, rom)
	configCheck?: (bytes: Uint8Array) => object; // check_config's reply for a settings backup (beside the archive's own)
	backupLimits?: { max?: number; chunk?: number }; // backup's upload_info
	packageList?: object;          // package_list's reply (none: no list)
	flash?: object[];              // flash_list's partitions (none: none)
}

export function filesRouter(o: FilesOptions = {}, overrides: Record<string, unknown> = {}) {
	const hostname = o.hostname ?? 'router';
	const s = {
		backup: o.backup ?? gzBytes(300_000),
		uploads: new Map<string, Uint8Array>(),  // backup uploads
		checked: new Set<string>(),
		image: undefined as { id: string; bytes: Uint8Array; size: number; checked: boolean } | undefined,
		config: undefined as { id: string; bytes: Uint8Array; size: number } | undefined, // the settings backup beside it
		keep: { text: o.keep ?? '# files kept\n/etc/openvpn/\n', version: 'v1' },
		restored: [] as string[],   // upload ids a restore was asked for
		outside: new Map<string, string[]>(), // an upload's files outside /etc nothing covers (as checked)
		reset: 0,                   // factory resets asked for
		upgrades: [] as any[],      // upgrade calls that would have flashed
		upgrading: false,
		discarded: [] as string[],
		made: undefined as string | undefined, // the backup on the router, until read to its end or discarded
		backupsDiscarded: [] as string[],
		backupArgs: [] as any[],    // what each backup call asked (packages)
		installs: [] as any[],      // sewr-packages starts asked for
		job: undefined as any,      // the package job, once one started
		packageList: o.packageList as any,    // the list (forget_package_list removes it)
		forgotten: [] as any[],     // forget_package_list calls
	};
	// a partition's bytes from offset (i % 251 at each i)
	const flashBytes = (offset: number, n: number) => Uint8Array.from({ length: n }, (_, i) => (offset + i) % 251);
	let n = 0;
	const verdict = (bytes: Uint8Array) => ({
		size: bytes.length, sha256: sha256Hex(bytes), md5: 'b'.repeat(32), valid: true, forceable: true, allow_backup: true,
		tests: [{ name: 'fwtool_signature', passed: true }, { name: 'fwtool_device_match', passed: true }], messages: '', ...o.check?.(bytes),
	});
	const append = (to: Uint8Array | undefined, p: any) => {
		const d = fromBase64(p.data)!;
		const before = to ?? new Uint8Array();
		if (p.offset !== before.length) return undefined;
		const out = new Uint8Array(before.length + d.length);
		out.set(before);
		out.set(d, before.length);
		return out;
	};
	const r = router({
		'sewr-backup.reset_info': { result: [0, { supported: o.resetSupported ?? true, hostname }] },
		'sewr-backup.backup': (p: any) => {
			s.backupArgs.push(p);
			s.made = 'b1';
			const files = p?.packages ? [...archiveFiles, { path: 'etc/backup/installed_packages.txt', type: 'file', size: 90 }] : archiveFiles;
			return { result: [0, { id: 'b1', size: s.backup.length, files, rejected: [], valid: true }] };
		},
		'sewr-backup.backup_discard': (p: any) => {
			s.backupsDiscarded.push(p.id);
			if (s.made !== p.id) return { result: [4] };
			s.made = undefined;
			return { result: [0, { discarded: true }] };
		},
		'sewr-backup.backup_read': (p: any) => {
			const part = s.backup.subarray(p.offset, p.offset + READ_CHUNK);
			if (p.offset + part.length >= s.backup.length) s.made = undefined;
			const next = p.offset + part.length;
			return { result: [0, { data: Buffer.from(part).toString('base64'), offset: p.offset, next, size: s.backup.length, end: next >= s.backup.length }] };
		},
		'sewr-backup.upload_info': () => ({ result: [0, { max: 2 * 1048576, chunk: 36864, idle: 300, ...o.backupLimits }] }),
		'sewr-backup.upload': (p: any) => {
			const id = p.offset ? p.id : `u${++n}`;
			if (p.offset && !s.uploads.has(id)) return { result: [4] };
			if (!p.offset && typeof p.size !== 'number') return { result: [2] };
			const bytes = append(p.offset ? s.uploads.get(id) : undefined, p);
			if (!bytes) return { result: [2] };
			s.uploads.set(id, bytes);
			s.checked.delete(id);
			return { result: [0, { id, received: bytes.length, max: 2 * 1048576 }] };
		},
		'sewr-backup.discard': (p: any) => {
			s.discarded.push(p.id);
			return s.uploads.delete(p.id) ? { result: [0, { discarded: true }] } : { result: [4] };
		},
		'sewr-backup.check_upload': (p: any) => {
			const bytes = s.uploads.get(p.id);
			if (!bytes) return { result: [4] };
			const v: any = { size: bytes.length, files: archiveFiles, rejected: [], kept: [], outside: [], valid: true, ...o.restoreCheck?.(bytes) };
			if (v.valid && !v.rejected.length) s.checked.add(p.id);
			s.outside.set(p.id, (v.outside ?? []).map((f: any) => f.path));
			return { result: [0, v] };
		},
		'sewr-backup.restore': (p: any) => {
			if (!s.uploads.has(p.id)) return { result: [4] };
			if (p.hostname !== hostname) return { result: [0, { refused: 'hostname' }] };
			if (!s.checked.has(p.id)) return { result: [0, { refused: 'unchecked' }] };
			const outside = s.outside.get(p.id) ?? [];
			if ([...outside].sort().join('\n') !== [...(p.outside ?? [])].sort().join('\n')) return { result: [0, { refused: 'outside', paths: outside }] };
			s.restored.push(p.id);
			return { result: [0, { restored: true, rebooting: true }] };
		},
		'sewr-backup.factory_reset': (p: any) => {
			if (p.hostname !== hostname) return { result: [0, { refused: 'hostname' }] };
			s.reset++;
			return { result: [0, { reset: true }] };
		},
		'sewr-backup.keep': () => ({ result: [0, { text: s.keep.text, version: s.keep.version, exists: true, max: 16384 }] }),
		'sewr-backup.set_keep': (p: any) => {
			if (p.version !== s.keep.version) return { result: [0, { refused: 'conflict' }] };
			s.keep = { text: p.text && !p.text.endsWith('\n') ? `${p.text}\n` : p.text, version: `v${Number(s.keep.version.slice(1)) + 1}` };
			return { result: [0, { version: s.keep.version }] };
		},

		'sewr-backup.package_list': () => ({ result: [0, s.packageList ?? { exists: false }] }),
		'sewr-backup.forget_package_list': (p: any) => {
			s.forgotten.push(p);
			if (!s.packageList?.exists) return { result: [0, { removed: false }] };
			if (p.time !== undefined && p.time !== s.packageList.time) return { result: [0, { refused: 'changed', time: s.packageList.time }] };
			s.packageList = undefined;
			return { result: [0, { removed: true }] };
		},
		'sewr-backup.flash_list': () => ({ result: [0, { partitions: o.flash ?? [] }] }),
		'sewr-backup.flash_read': (p: any) => {
			const part = (o.flash ?? []).find((x: any) => x.index === p.index) as any;
			if (!part) return { result: [4] };
			const bytes = flashBytes(p.offset, Math.max(0, Math.min(READ_CHUNK, part.size - p.offset)));
			const next = p.offset + bytes.length;
			return { result: [0, { data: Buffer.from(bytes).toString('base64'), offset: p.offset, next, size: part.size, end: next >= part.size }] };
		},
		// a package job that ends at once (nothing installed)
		'sewr-packages.start': (p: any) => {
			s.installs.push(p);
			s.job = { id: 'f'.repeat(32), action: p.action, ...(p.names ? { names: p.names } : { name: p.name }), ...(p.simulate ? { opts: { simulate: true } } : {}), started: 1700000000, running: false, code: 0, ended: 1700000001, elapsed: 1 };
			return { result: [0, { started: true, job: s.job, now: 1700000002 }] };
		},
		'sewr-packages.job': () => ({ result: [0, s.job ? { job: s.job, now: 1700000002, output: 'OK\n', offset: 0, next: 3, size: 3 } : { now: 1700000002 }] }),

		'sewr-firmware.info': () => ({ result: [0, { hostname, supported: true, upgrading: s.upgrading, now: 1700000000, ...o.firmwareInfo }] }),
		'sewr-firmware.config_upload': (p: any) => {
			if (!p.offset) s.config = { id: `c${++n}`, bytes: new Uint8Array(), size: p.size };
			else if (s.config?.id !== p.id) return { result: [4] };
			const bytes = append(s.config!.bytes, p);
			if (!bytes) return { result: [2] };
			s.config = { ...s.config!, bytes };
			return { result: [0, { id: s.config.id, received: bytes.length, max: 2 * 1048576 }] };
		},
		'sewr-firmware.check_config': (p: any) => {
			if (!s.config || s.config.id !== p.id) return { result: [4] };
			return { result: [0, { valid: true, size: s.config.size, files: archiveFiles, rejected: [], kept: [], outside: [], ...o.configCheck?.(s.config.bytes) }] };
		},
		'sewr-firmware.discard_config': (p: any) => {
			s.discarded.push(p.id);
			if (s.config?.id !== p.id) return { result: [4] };
			s.config = undefined;
			return { result: [0, { discarded: true }] };
		},
		'sewr-firmware.upload_info': () => ({
			result: [0, {
				max: 128 * 1048576, chunk: 36864, idle: 600, reserve: 12 * 1048576, mem_available: 60 * 1048576,
				...(s.image ? { upload: { id: s.image.id, received: s.image.bytes.length, size: s.image.size, checked: s.image.checked } } : {}),
				config: { max: 2 * 1048576, ...(s.config ? { upload: { id: s.config.id, received: s.config.bytes.length, size: s.config.size } } : {}) },
				...o.firmware,
			}],
		}),
		'sewr-firmware.upload': (p: any) => {
			if (!p.offset) s.image = { id: `f${++n}`, bytes: new Uint8Array(), size: p.size, checked: false };
			else if (s.image?.id !== p.id) return { result: [4] };
			const bytes = append(s.image!.bytes, p);
			if (!bytes) return { result: [2] };
			s.image = { ...s.image!, bytes, checked: false };
			return { result: [0, { id: s.image.id, received: bytes.length, max: 128 * 1048576 }] };
		},
		'sewr-firmware.check_upload': (p: any) => {
			const img = s.image;
			if (!img || img.id !== p.id) return { result: [4] };
			if (img.bytes.length !== img.size) return { result: [0, { refused: 'incomplete', received: img.bytes.length, size: img.size }] };
			img.checked = true;
			return { result: [0, verdict(img.bytes)] };
		},
		'sewr-firmware.discard': (p: any) => {
			s.discarded.push(p.id);
			if (s.image?.id !== p.id) return { result: [4] };
			s.image = undefined;
			return { result: [0, { discarded: true }] };
		},
		'sewr-firmware.upgrade': (p: any) => {
			if (!s.image || s.image.id !== p.id) return { result: [4] };
			if (p.hostname !== hostname) return { result: [0, { refused: 'hostname' }] };
			if (!s.image.checked) return { result: [0, { refused: 'unchecked' }] };
			const other = o.upgrade?.(p);
			if (other) return { result: [0, other] };
			s.upgrades.push(p);
			s.upgrading = true;
			return { result: [0, { started: true, keep: p.keep, force: p.force }] };
		},
		'sewr-firmware.status': () => ({ result: [0, o.status?.() ?? { upgrading: s.upgrading }] }),
		...overrides,
	});
	return Object.assign(r, { files: s });
}
