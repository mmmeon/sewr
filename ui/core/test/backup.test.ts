import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	archiveProblem, BackupError, backupFileName, checkUpload, discardBackupUpload, downloadBackup, factoryReset, keepErrors, keepLineError, loadKeep, loadPackageList, makeBackup, OutsideError,
	PACKAGE_LIST_NOTE, pathsText, readChunks, reinstallOffer, restoreUpload, saveKeep, UPLOAD_MAX, uploadBackup, uploadError,
} from '../src/backup.ts';
import { UPLOAD_CHUNK } from '../src/client.ts';
import { fromBase64 } from '../src/sha256.ts';
import { sha256Hex } from '../src/firmware.ts';
import { gzBytes } from './files-router.ts';
import { denied, endpoint } from './router.ts';

// each call's arguments, as sent
const sentArgs = (r: { bodies: any[] }) => r.bodies.flatMap(b => (Array.isArray(b) ? b : [b]).map((x: any) => x.params[3] ?? {}));

const files = [{ path: 'etc/config/network', type: 'file', size: 434 }, { path: 'etc/localtime', type: 'symlink', size: 0, target: '/tmp/TZ' }];

test('backup: made, then read in chunks until the end, checked against its size', async () => {
	const bytes = gzBytes(600_000);
	const r = endpoint(({ object, method, params }) => {
		if (`${object}.${method}` === 'sewr-backup.backup') return { result: [0, { id: 'b1', size: bytes.length, files, rejected: [], valid: true }] };
		if (`${object}.${method}` === 'sewr-backup.backup_read') {
			assert.equal(params.id, 'b1');
			const part = bytes.subarray(params.offset, params.offset + 262144);
			const next = params.offset + part.length;
			return { result: [0, { data: Buffer.from(part).toString('base64'), offset: params.offset, next, size: bytes.length, end: next >= bytes.length }] };
		}
		return undefined;
	});
	const b = await makeBackup(r.ubus);
	assert.deepEqual(b.info, { size: 600_000, files, rejected: [], kept: [], outside: [], older: true, packages: false, valid: true });
	const seen: number[] = [];
	const out = await downloadBackup(r.ubus, b, n => seen.push(n));
	// lengths and hashes: a failing compare of 600 kB would print them whole
	assert.ok(out.length === bytes.length && sha256Hex(out) === sha256Hex(bytes), 'the backup\'s bytes');
	assert.deepEqual(seen, [262144, 524288, 600_000]);
	assert.deepEqual(r.calls, ['sewr-backup.backup', 'sewr-backup.backup_read', 'sewr-backup.backup_read', 'sewr-backup.backup_read']);
});

test('backup: busy, failed, a short or replaced download', async () => {
	const reply = (backup: object, read?: object) => endpoint(({ method }) => (method === 'backup' ? backup : read));
	await assert.rejects(makeBackup(reply({ result: [0, { refused: 'busy', what: 'command' }] }).ubus), /busy/);
	await assert.rejects(makeBackup(reply({ result: [0, { refused: 'busy', what: 'session' }] }).ubus),
		/Another session's backup is on the router, not yet downloaded: try again once it is \(or in 5 minutes\)/);
	await assert.rejects(makeBackup(reply({ result: [0, { refused: 'too_big', size: 20000000, max: 16777216 }] }).ubus), /too big to download here \(20000000 bytes\)/);
	// a backup its own lister can't read: kept as one, the reason in words (AUDIT A-22)
	const odd = await makeBackup(reply({ result: [0, { id: 'b2', size: 10, invalid: 'too_slow' }] }).ubus);
	assert.match(archiveProblem(odd.info)!, /took too long to read/);
	await assert.rejects(makeBackup(reply({ result: [9] }).ubus), /sysupgrade -b/);
	await assert.rejects(makeBackup(reply(denied).ubus), (e: any) => e.accessDenied);
	const b = { id: 'x', info: { size: 10, files: [], rejected: [], kept: [], outside: [], older: false, packages: false, valid: false } };
	await assert.rejects(downloadBackup(reply({}, { result: [4] }).ubus, b), /isn't on the router any more/);
	await assert.rejects(downloadBackup(reply({}, { result: [0, { data: 'AAAA', offset: 0, next: 3, size: 10, end: true }] }).ubus, b), /incomplete \(3 of 10/);
	// the old reply (size: the chunk's bytes, no next) isn't read as a part
	await assert.rejects(downloadBackup(reply({}, { result: [0, { data: 'AAAA', offset: 0, size: 3, end: true }] }).ubus, b), /can't read/);
	// a size other than the backup's isn't this backup's
	await assert.rejects(downloadBackup(reply({}, { result: [0, { data: 'AAAA', offset: 0, next: 3, size: 3, end: true }] }).ubus, b), /can't read/);
	await assert.rejects(downloadBackup(reply({}, { result: [0, { data: 'A!', offset: 0, end: true }] }).ubus, b), BackupError);
	await assert.rejects(downloadBackup(reply({}, { result: [0, { data: '', offset: 0, next: 0, size: 10, end: false }] }).ubus, b), /more than the download holds/);
});

test('backup: a file name for the download', () => {
	assert.equal(backupFileName('router', new Date(2026, 9, 2)), 'backup-router-2026-10-02.tar.gz');
	assert.equal(backupFileName('my router/x', new Date(2026, 0, 31)), 'backup-my_router_x-2026-01-31.tar.gz');
	assert.equal(backupFileName('', new Date(2026, 0, 31)), 'backup-router-2026-01-31.tar.gz');
});

test('upload: refused before sending: empty, too big, not gzip', () => {
	assert.match(uploadError(new Uint8Array())!, /empty/);
	assert.match(uploadError(gzBytes(UPLOAD_MAX + 1))!, /Too big/);
	assert.match(uploadError(new TextEncoder().encode('etc/config/network'))!, /Not a .tar.gz/);
	assert.equal(uploadError(gzBytes(UPLOAD_MAX)), undefined);
});

test('upload: chunks of UPLOAD_CHUNK, each under uhttpd\'s 64 KiB, the id carried from the first', async () => {
	const bytes = gzBytes(UPLOAD_CHUNK * 2 + 5);
	const got: Uint8Array[] = [];
	let size = 0;
	const r = endpoint(({ method, params }) => {
		if (method === 'upload_info') return { result: [0, { max: UPLOAD_MAX, chunk: UPLOAD_CHUNK, idle: 300 }] };
		assert.equal(params.offset, size);
		assert.equal(params.offset ? params.id : undefined, params.offset ? 'u1' : undefined);
		// the whole size with the first chunk, as every upload takes it
		assert.equal(params.size, params.offset ? undefined : bytes.length);
		const d = fromBase64(params.data)!;
		got.push(d);
		size += d.length;
		return { result: [0, { id: 'u1', received: size, max: UPLOAD_MAX }] };
	});
	assert.equal(await uploadBackup(r.ubus, bytes), 'u1');
	assert.deepEqual(got.map(g => g.length), [UPLOAD_CHUNK, UPLOAD_CHUNK, 5]);
	for (const body of r.bodies) assert.ok(JSON.stringify(body).length < 60_000);
	assert.ok(sha256Hex(Uint8Array.from(got.flatMap(g => [...g]))) === sha256Hex(bytes), 'the bytes uploaded');
});

test('upload: busy, too big on the router, replaced, refused', async () => {
	const bytes = gzBytes(100);
	await assert.rejects(uploadBackup(endpoint(() => ({ result: [0, { refused: 'busy', what: 'command' }] })).ubus, bytes), /busy/);
	await assert.rejects(uploadBackup(endpoint(() => ({ result: [0, { refused: 'too_big', max: 1048576 }] })).ubus, bytes), /at most 1 MiB/);
	await assert.rejects(uploadBackup(endpoint(() => ({ result: [0, { refused: 'later' }] })).ubus, bytes), /refused/);
	await assert.rejects(uploadBackup(endpoint(() => ({ result: [4] })).ubus, bytes), /Another upload replaced/);
	await assert.rejects(uploadBackup(endpoint(() => ({ result: [0, { id: 'u', received: 99 }] })).ubus, bytes), /didn't take/);
	await assert.rejects(uploadBackup(endpoint(() => ({ result: [0, { id: 'u', size: 100 }] })).ubus, bytes), /didn't take/);
	await assert.rejects(uploadBackup(endpoint(() => ({ result: [0, {}] })).ubus, new Uint8Array([1, 2])), /Not a .tar.gz/);
});

test('check: what the router says of the archive, and what the page says of it', async () => {
	const ok = await checkUpload(endpoint(() => ({ result: [0, { size: 900, files, rejected: [], valid: true }] })).ubus, 'u1');
	assert.equal(ok.valid, true);
	assert.equal(archiveProblem(ok), undefined);
	const bad = await checkUpload(endpoint(() => ({ result: [0, { size: 900, files, rejected: [{ path: '../x', why: 'dotdot' }], valid: true }] })).ubus, 'u1');
	assert.equal(bad.valid, false); // rejected entries make it invalid whatever the reply says
	assert.match(archiveProblem(bad)!, /one entry is refused/);
	assert.equal(bad.rejected[0].why, 'path with ..');
	const notTar = await checkUpload(endpoint(() => ({ result: [0, { size: 9, invalid: 'not_gzip' }] })).ubus, 'u1');
	assert.match(archiveProblem(notTar)!, /not a gzip file/);
	const tarSaid = await checkUpload(endpoint(() => ({ result: [0, { size: 9, invalid: 'not_tar', detail: 'tar: invalid magic' }] })).ubus, 'u1');
	assert.match(archiveProblem(tarSaid)!, /not a tar archive \(tar: invalid magic\)/);
	await assert.rejects(checkUpload(endpoint(() => ({ result: [0, { refused: 'busy', what: 'command' }] })).ubus, 'u1'), /busy/);
	await assert.rejects(checkUpload(endpoint(() => ({ result: [0, { refused: 'incomplete', received: 5, size: 9 }] })).ubus, 'u1'), /incomplete \(5 of 9 bytes\)/);
	await assert.rejects(checkUpload(endpoint(() => ({ result: [4] })).ubus, 'u1'), /upload the file again/);
});

test('check: files outside /etc nothing covers (outside), with whether the router has them and whose; directories and volatile paths refused', async () => {
	const out = [...files, { path: 'usr/bin/x', type: 'file', size: 10 }, { path: 'root/y', type: 'file', size: 1 }];
	const outside = [{ path: 'usr/bin/x', exists: true, package: 'busybox' }, { path: 'root/y', exists: false, package: '' }, { exists: true }];
	const ok = await checkUpload(endpoint(() => ({ result: [0, { size: 900, files: out, rejected: [], kept: [], outside, valid: true }] })).ubus, 'u1');
	assert.equal(ok.valid, true);
	assert.deepEqual(ok.outside, [{ path: 'usr/bin/x', exists: true, package: 'busybox' }, { path: 'root/y', exists: false }]);
	assert.equal(archiveProblem(ok), undefined);
	// a directory outside /etc, a path under /tmp: refused, said as such
	const bad = await checkUpload(endpoint(() => ({ result: [0, { size: 900, files, rejected: [{ path: 'usr/sbin', why: 'outside_etc' }, { path: 'tmp/x', why: 'volatile' }], kept: [], outside: [], valid: false }] })).ubus, 'u1');
	assert.deepEqual(bad.rejected.map(r => r.why), ['a directory outside /etc', 'under /proc, /sys, /dev, /tmp or /var (or led there by the router\'s symlinks)']);
	assert.match(archiveProblem(bad)!, /2 entries are refused \(below\)\. Backups made by sysupgrade -b don't have such entries\.$/);
	// the packages' list (sysupgrade -k) in it
	const k = await checkUpload(endpoint(() => ({ result: [0, { size: 900, files: [...files, { path: 'etc/backup/installed_packages.txt', type: 'file', size: 30 }], rejected: [], kept: [], outside: [], valid: true }] })).ubus, 'u1');
	assert.equal(k.packages, true);
	assert.equal(ok.packages, false);
	assert.equal(pathsText(Array.from({ length: 22 }, (_, i) => `opt/${i}`)).endsWith('/opt/19 and 2 more'), true);
});

test('check: files outside /etc the keep list covers pass (kept); an older router refuses others, saying what to do', async () => {
	const out = [...files, { path: 'usr/bin/fw4-reload', type: 'file', size: 10 }];
	const ok = await checkUpload(endpoint(() => ({ result: [0, { size: 900, files: out, rejected: [], kept: ['usr/bin/fw4-reload', 7], valid: true }] })).ubus, 'u1');
	assert.equal(ok.valid, true);
	assert.deepEqual(ok.kept, ['usr/bin/fw4-reload']); // a non-string dropped
	assert.equal(archiveProblem(ok), undefined);
	// an older router: no kept
	const old = await checkUpload(endpoint(() => ({ result: [0, { size: 900, files, rejected: [], valid: true }] })).ubus, 'u1');
	assert.deepEqual(old.kept, []);
	const bad = await checkUpload(endpoint(() => ({ result: [0, { size: 900, files, rejected: [{ path: 'usr/lib/x.lua', why: 'outside_etc' }], kept: [], valid: false }] })).ubus, 'u1');
	assert.equal(bad.rejected[0].why, 'outside /etc, not in Files kept');
	assert.equal(bad.rejected[0].code, 'outside_etc');
	assert.match(archiveProblem(bad)!, /one entry is refused.*Files kept \(\/etc\/sysupgrade\.conf, or a package's list in \/lib\/upgrade\/keep\.d\) lists them: add them there.*sysupgrade -r/);
	const dots = await checkUpload(endpoint(() => ({ result: [0, { size: 900, files, rejected: [{ path: '../x', why: 'dotdot' }], valid: false }] })).ubus, 'u1');
	assert.doesNotMatch(archiveProblem(dots)!, /add them there/);
});

test('restore: rebooting, refused, failed part way; no answer counts as rebooting', async () => {
	const r = (reply: object) => endpoint(() => reply).ubus;
	assert.equal(await restoreUpload(r({ result: [0, { restored: true, rebooting: true }] }), 'u1', 'router'), 'rebooting');
	await assert.rejects(restoreUpload(r({ result: [0, { refused: 'later' }] }), 'u1', 'router'), /refused/);
	await assert.rejects(restoreUpload(r({ result: [0, { refused: 'not_kept', paths: ['rwm/upper/etc/luks.key'] }] }), 'u1', 'router'),
		/Files kept changed since the check, and no longer lists \/rwm\/upper\/etc\/luks\.key: nothing was restored.*sysupgrade -r/);
	await assert.rejects(restoreUpload(r({ result: [0, { restored: false, failed: true, output: 'tar: short read' }] }), 'u1', 'router'), /some files may have been replaced.*short read/);
	await assert.rejects(restoreUpload(r({ result: [0, { refused: 'outside', paths: ['usr/bin/x'] }] }), 'u1', 'router'),
		(e: any) => e instanceof OutsideError && /files outside \/etc that Files kept doesn't list changed since the check \(now one: \/usr\/bin\/x\): nothing was restored. Check the backup again/.test(e.message));
	// outside: the paths shown, only when there are some
	const sent = endpoint(() => ({ result: [0, { restored: true, rebooting: true }] }));
	await restoreUpload(sent.ubus, 'u1', 'router', { outside: ['usr/bin/x', 'root/y'] });
	await restoreUpload(sent.ubus, 'u1', 'router');
	assert.deepEqual(sentArgs(sent).map((p: any) => p.outside), [['usr/bin/x', 'root/y'], undefined]);
	const down = endpoint(() => ({}));
	down.down = true;
	assert.equal(await restoreUpload(down.ubus, 'u1', 'router'), 'rebooting');
});

test('restore: the host name sent; rpcd timing out counts as rebooting; restarting and unchecked said', async () => {
	const r = endpoint(({ params }) => (params.hostname === 'router' ? { result: [0, { restored: true, rebooting: true }] } : { result: [0, { refused: 'hostname' }] }));
	assert.equal(await restoreUpload(r.ubus, 'u1', 'router'), 'rebooting');
	// INVALID_ARGUMENT is a malformed call now, not a wrong name
	await assert.rejects(restoreUpload(endpoint(() => ({ result: [2] })).ubus, 'u1', 'router'), (e: any) => !/router's name/.test(e.message));
	assert.deepEqual(r.bodies[0][0].params[3], { id: 'u1', hostname: 'router' });
	await assert.rejects(restoreUpload(r.ubus, 'u1', 'Router'), /isn't the router's name/);
	await assert.rejects(restoreUpload(r.ubus, 'u1', ''), /router's name/);
	assert.equal(r.calls.length, 2); // no call without a name
	assert.equal(await restoreUpload(endpoint(() => ({ result: [7] })).ubus, 'u1', 'router'), 'rebooting');
	await assert.rejects(restoreUpload(endpoint(() => ({ result: [0, { refused: 'restarting', rebooting: false }] })).ubus, 'u1', 'router'), /didn't restart.*Restart the router/);
	await assert.rejects(restoreUpload(endpoint(() => ({ result: [0, { refused: 'restarting', rebooting: true }] })).ubus, 'u1', 'router'), /restarting/);
	await assert.rejects(restoreUpload(endpoint(() => ({ result: [0, { refused: 'unchecked' }] })).ubus, 'u1', 'router'), /check/i);
	await assert.rejects(makeBackup(endpoint(() => ({ result: [0, { refused: 'restarting', rebooting: false }] })).ubus), /Restart the router/);
	// discarding an upload while busy: not done, said (AUDIT A-5: it was read as done)
	await assert.rejects(discardBackupUpload(endpoint(() => ({ result: [0, { refused: 'busy', what: 'command' }] })).ubus, 'u1'), /busy/);
	await discardBackupUpload(endpoint(() => ({ result: [0, { discarded: true }] })).ubus, 'u1');
});

test('factory reset: rpcd timing out counts as done', async () => {
	await factoryReset(endpoint(() => ({ result: [7] })).ubus, 'router');
});

test('factory reset: the host name sent; not supported, wrong name, failed', async () => {
	const r = endpoint(({ params }) => (params.hostname === 'router' ? { result: [0, { reset: true }] } : { result: [0, { refused: 'hostname' }] }));
	await factoryReset(r.ubus, 'router');
	await assert.rejects(factoryReset(r.ubus, 'Router'), /isn't the router's name/);
	await assert.rejects(factoryReset(endpoint(() => ({ result: [8] })).ubus, 'router'), /can't be reset this way/);
	await assert.rejects(factoryReset(endpoint(() => ({ result: [0, { reset: false, output: 'no' }] })).ubus, 'router'), /failed.*no/);
});

test('sysupgrade.conf: absolute paths or globs without spaces; lines the file has are kept', () => {
	for (const ok of ['', '# comment', '#', '/etc/openvpn/', '/etc/*.pem', '/root/.ssh/authorized_keys']) assert.equal(keepLineError(ok), undefined, ok);
	for (const bad of ['etc/x', ' /etc/x', '/etc/a b', '/etc -exec rm {} ;', '/etc/../root', '/etc/x\t', '-delete', '/etc/x\r', `/${'a'.repeat(1100)}`,
		'/', '/*', '/*/x', '/p*/x', '/proc/net', '/sys', '/dev/null', '/tmp/x', '/var/run/x', '/./proc/kcore', '/./tmp', '/.', '/etc//x', '/etc/./x', '//tmp/x'])
		assert.notEqual(keepLineError(bad), undefined, JSON.stringify(bad));
	assert.deepEqual(keepErrors('/etc/a b\n/etc/ok\nnew bad', '/etc/a b\n'), [{ line: 3, error: 'A path starting with / (or a comment starting with #)' }]);
});

test('sysupgrade.conf: saved with its version; a conflict or a refused line is said', async () => {
	const r = endpoint(({ params }) => (params.version === 'v1' ? { result: [0, { changed: true, version: 'v2' }] } : { result: [0, { refused: 'conflict' }] }));
	assert.equal(await saveKeep(r.ubus, '/etc/x\n', 'v1'), 'v2');
	await assert.rejects(saveKeep(r.ubus, '/etc/x\n', 'v0'), /changed on the router/);
	await assert.rejects(saveKeep(endpoint(() => ({ result: [0, { refused: 'invalid_line', line: 2 }] })).ubus, 'x', 'v'), /line 2/);
	// after a restore the latch answers first: said as such, not "refused (restarting)"
	await assert.rejects(saveKeep(endpoint(() => ({ result: [0, { refused: 'restarting', rebooting: true }] })).ubus, 'x', 'v'), /restarting after a restore/);
	// a list the router won't read: said, never an empty list to save over
	await assert.rejects(loadKeep(endpoint(() => ({ result: [0, { refused: 'unreadable', max: 16384 }] })).ubus), /can't read/);
});

test('backup with the packages\' list: packages: true sent only when asked; no package database, an older router', async () => {
	const r = endpoint(() => ({ result: [0, { id: 'b1', size: 10, files: [{ path: 'etc/backup/installed_packages.txt', type: 'file', size: 3 }], rejected: [], kept: [], outside: [], valid: true }] }));
	assert.equal((await makeBackup(r.ubus, { packages: true })).info.packages, true);
	await makeBackup(r.ubus);
	assert.deepEqual(sentArgs(r).map((p: any) => p.packages), [true, undefined]);
	await assert.rejects(makeBackup(endpoint(() => ({ result: [0, { refused: 'no_packages' }] })).ubus, { packages: true }), /no package database to list/);
	await assert.rejects(makeBackup(endpoint(() => ({ result: [2] })).ubus, { packages: true }), /can't add the list of installed packages/);
	await assert.rejects(makeBackup(endpoint(() => ({ result: [2] })).ubus), (e: any) => !/installed packages/.test(e.message));
});

test('the packages\' list a restore left: read, and what to offer (added after the image ticked)', async () => {
	const none = await loadPackageList(endpoint(() => ({ result: [0, { exists: false }] })).ubus);
	assert.deepEqual(none, { exists: false, packages: [], skipped: 0 });
	const list = await loadPackageList(endpoint(() => ({ result: [0, { exists: true, time: 1790000000, skipped: 1, packages: [
		{ name: 'base-files', from: 'rom', installed: true }, { name: 'tcpdump', from: 'overlay', installed: false }, { name: 'luci', from: 'rom', installed: false },
		{ name: 'htop', from: 'unknown', installed: false }, { name: 'odd', from: 'elsewhere', installed: false }, { from: 'rom' },
	] }] })).ubus);
	assert.equal(list.packages.length, 4);
	assert.equal(list.time, 1790000000);
	assert.deepEqual(reinstallOffer(list), { added: ['tcpdump'], other: ['luci', 'htop'] });
	await assert.rejects(loadPackageList(endpoint(() => ({ result: [0, { refused: 'unreadable', max: 262144 }] })).ubus), /over 256 KiB/);
	assert.match(PACKAGE_LIST_NOTE(), /installs nothing/);
});

test('chunks handed on as they come (write): nothing kept', async () => {
	const bytes = gzBytes(300_000);
	const r = endpoint(({ params }) => {
		const part = bytes.subarray(params.offset, params.offset + 262144);
		const next = params.offset + part.length;
		return { result: [0, { data: Buffer.from(part).toString('base64'), offset: params.offset, next, size: bytes.length, end: next >= bytes.length }] };
	});
	const got: number[] = [];
	const out = await readChunks(r.ubus, 'flash_read', { index: 2 }, bytes.length, { gone: () => new Error('gone'), write: c => void got.push(c.length) });
	assert.equal(out.length, 0);
	assert.deepEqual(got, [262144, 300_000 - 262144]);
	assert.deepEqual(sentArgs(r).map((p: any) => [p.index, p.offset]), [[2, 0], [2, 262144]]);
});
