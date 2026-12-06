// Files as both clients share them: an upload read a chunk at a time, the
// backup page's controllers (download, restore, reset, the keep list) and
// the firmware page's (upload, check, hashes, keep and force, flashing and
// waiting through the reboot), against fakes of the plugins (nothing is
// flashed or reset). A plugin page's data is in plugin-page.test.ts.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mock, test } from 'node:test';
import { sha256Hex } from '../src/firmware.ts';
import { type ChunkReader, Ubus, UPLOAD_CHUNK, uploadChunks } from '../src/client.ts';
import { TERMINAL_CLIENT, WEB_CLIENT } from '../src/views/common.ts';
import { resetFollowText, restoreFollowText } from '../src/views/restart.ts';
import {
	BackupDownload, BackupRestore, checkedText, confirmNameText, KeepEditor, keptText, downloadNotice, OUTSIDE_ETC, outsideText, keepView, ResetAction, resetQuestion, restartingTitle, restoreAsked, restoreQuestion,
} from '../src/views/backup.ts';
import { OutsideError, type OutsideFile, restoreUpload } from '../src/backup.ts';
import { sizeText } from '../src/format.ts';
import {
	firmwareChoice, firmwareFacts, flashAsked, FirmwareUpgrade, forceQuestion, hashNote, type ImageFile, loadFirmwareBoard, otherUploadText, pastedNote, type Started, upgradeNotes, upgradeQuestion,
	UpgradeWatch, verdictText, waitingText,
} from '../src/views/firmware.ts';
import { loadFirmwareInfo } from '../src/firmware.ts';
import { filesRouter, gzBytes } from './files-router.ts';
import { denied, endpoint } from './router.ts';

// flashing as a page does: with what its question asked about (flashAsked)
const flashAs = (f: FirmwareUpgrade, typed: string, hostname: string, version: string) => {
	const info = { hostname, packages: false, rom: false };
	return f.flash(typed, info, version, flashAsked(f.state, info));
};

const until = async (ok: () => boolean, ms = 2000) => {
	const end = Date.now() + ms;
	while (!ok()) {
		if (Date.now() > end) throw new Error('timed out');
		await new Promise(r => setTimeout(r, 2));
	}
};

// a file read a chunk at a time, the reads seen
function reader(bytes: Uint8Array, reads: [number, number][] = []): ChunkReader {
	return { size: bytes.length, read: async (offset, length) => (reads.push([offset, length]), bytes.slice(offset, offset + length)) };
}

// --- an upload read as it's sent

test('upload: a file read a chunk at a time, each read once in order; one that gets shorter is stopped', async () => {
	const bytes = gzBytes(UPLOAD_CHUNK * 2 + 9);
	const r = filesRouter();
	const reads: [number, number][] = [];
	const id = await uploadChunks(r.ubus, 'sewr-backup', 'upload', reader(bytes, reads), { refused: () => {} });
	assert.deepEqual(reads, [[0, UPLOAD_CHUNK], [UPLOAD_CHUNK, UPLOAD_CHUNK], [UPLOAD_CHUNK * 2, 9]]);
	// hashes, not the bytes: a failing compare of arrays this big diffs them in full
	assert.ok(sha256Hex(r.files.uploads.get(id) ?? new Uint8Array()) === sha256Hex(bytes), 'the bytes uploaded');
	const short: ChunkReader = { size: bytes.length, read: async (offset, length) => bytes.slice(offset, offset + Math.min(length, 100)) };
	await assert.rejects(uploadChunks(r.ubus, 'sewr-backup', 'upload', short, { refused: () => {} }), /changed while it was uploaded/);
});

// --- what's said after a restore or reset

test('restart words: where the client can\'t follow, each client\'s way of opening the router again', () => {
	assert.match(resetFollowText(WEB_CLIENT), /open http:\/\/192\.168\.1\.1\/ and sign in there/);
	assert.match(resetFollowText(TERMINAL_CLIENT), /start sewr with http:\/\/192\.168\.1\.1\/ and sign in there/);
	assert.doesNotMatch(resetFollowText(TERMINAL_CLIENT), /\bopen\b/);
	assert.match(restoreFollowText(TERMINAL_CLIENT), /sewr can't follow: start sewr with that address/);
	assert.match(restoreFollowText(WEB_CLIENT), /this page can't follow: open that address/);
});

// --- backup

test('backup download: made, downloaded in chunks, handed to the client\'s save, which says where it went', async () => {
	const r = filesRouter();
	const d = new BackupDownload(r.ubus);
	d.start();
	const phases: string[] = [];
	d.subscribe(() => phases.push(d.state.phase));
	let got: Uint8Array | undefined;
	assert.equal(await d.run(bytes => ((got = bytes), '/home/me/backup.tar.gz')), true);
	assert.ok(got !== undefined && sha256Hex(got) === sha256Hex(r.files.backup), 'the backup\'s bytes saved');
	assert.equal(d.state.done?.name, '/home/me/backup.tar.gz');
	assert.deepEqual([...new Set(phases)], ['making', 'downloading', 'saving', 'idle']);
	assert.equal(d.state.progress, r.files.backup.length);
	assert.deepEqual(r.files.backupsDiscarded, [], 'read to its end: nothing to discard');
	// a save that fails says why; one at a time
	await d.run(() => {
		throw new Error('EACCES: permission denied');
	});
	assert.match(d.state.error!, /Couldn't make the backup: EACCES/);
	assert.equal(d.state.done, undefined);
	const twice = [d.run(() => 'a'), d.run(() => 'b')];
	assert.deepEqual(await Promise.all(twice), [true, false]);
});

test('backup download: a gone session signs in again, nothing said on the page', async () => {
	let gone = 0;
	const d = new BackupDownload(endpoint(() => denied).ubus, { expired: () => gone++ });
	d.start();
	await d.run(() => 'x');
	assert.equal(gone, 1);
	assert.equal(d.state.error, undefined);
});

test('restore: checked first; refused before uploading for a file that isn\'t one; restored only with the router\'s name', async () => {
	const r = filesRouter();
	const c = new BackupRestore(r.ubus);
	c.start();
	await c.check(undefined);
	assert.match(c.state.error!, /Choose a backup file/);
	await c.check({ name: 'notes.txt', read: async () => new TextEncoder().encode('hello') });
	assert.match(c.state.error!, /Not a .tar.gz/);
	assert.equal(r.files.uploads.size, 0, 'nothing sent');
	await c.check({ name: 'x.tar.gz', read: async () => Promise.reject(new Error('ENOENT: no such file')) });
	assert.match(c.state.error!, /Couldn't check the file: ENOENT/);

	await c.check({ name: 'backup-router.tar.gz', read: async () => gzBytes(70_000) });
	assert.equal(c.state.checked?.info.files.length, 3);
	assert.equal(c.state.progress, 70_000);
	assert.match(checkedText(c.state.checked!.name, c.state.checked!.info).text, /backup-router\.tar\.gz \(68 KiB\): 3 files, all under \/etc/);
	// the name typed wrong, or none from the router: nothing asked of it
	await c.restore('Router', 'router', restoreAsked(c.state.checked!));
	await c.restore('', '', restoreAsked(c.state.checked!));
	assert.equal(r.calls.filter(x => x === 'sewr-backup.restore').length, 0);
	// a question about another upload, or other files outside /etc: nothing sent
	await c.restore('router', 'router', { id: 'u0', outside: [] });
	await c.restore('router', 'router', { id: c.state.checked!.id, outside: ['usr/bin/x'] });
	assert.equal(r.calls.filter(x => x === 'sewr-backup.restore').length, 0);
	assert.match(c.state.error!, /The check changed since you were asked: nothing was restored/);
	await c.restore('router', 'router', restoreAsked(c.state.checked!));
	assert.equal(c.state.restarting, true);
	assert.deepEqual(r.files.restored, [c.state.checked!.id]);
	const q = restoreQuestion('backup-router.tar.gz', 3);
	assert.ok(q.strong);
	assert.match(`${q.ask} ${q.detail}`, /Restore backup-router\.tar\.gz and restart the router now\? Its 3 files replace/);
});

test('restore: the router\'s own max (upload_info) where it gives one, the file read up to it; 2 MiB where it can\'t be asked', async () => {
	const r = filesRouter({ backupLimits: { max: 4 * 1048576 } });
	const c = new BackupRestore(r.ubus);
	c.start();
	const asked: number[] = [];
	const three = gzBytes(3 * 1048576);
	await c.check({ name: 'big.tar.gz', read: async max => (asked.push(max), three) });
	assert.equal(c.state.error, undefined);
	assert.deepEqual(asked, [4 * 1048576]);
	assert.equal(c.state.checked?.info.files.length, 3);
	const none = filesRouter({}, { 'sewr-backup.upload_info': { result: [9] } });
	const c2 = new BackupRestore(none.ubus);
	c2.start();
	await c2.check({ name: 'big.tar.gz', read: async max => (asked.push(max), three) });
	assert.match(c2.state.error!, /at most 2 MiB/);
	assert.equal(asked.at(-1), 2 * 1048576);
	assert.equal(none.files.uploads.size, 0, 'nothing sent');
});

test('restore: files outside /etc the keep list covers: said when checked and in the question, then restored', async () => {
	const kept = ['rwm/upper/etc/luks.key', 'usr/bin/fw4-reload'];
	const r = filesRouter({ restoreCheck: () => ({ kept }) });
	const c = new BackupRestore(r.ubus);
	c.start();
	await c.check({ name: 'backup-router.tar.gz', read: async () => gzBytes(500) });
	assert.deepEqual(c.state.checked?.info.kept, kept);
	const said = checkedText(c.state.checked!.name, c.state.checked!.info);
	assert.equal(said.bad, false);
	assert.match(said.text, /3 files, 2 of them are outside \/etc, kept by \/etc\/sysupgrade\.conf, \/lib\/upgrade\/keep\.d or a package's settings files/);
	const q = restoreQuestion('backup-router.tar.gz', 3, c.state.checked!.info.kept);
	assert.match(q.detail, /Outside \/etc, kept by \/etc\/sysupgrade\.conf, \/lib\/upgrade\/keep\.d or a package's settings files: \/rwm\/upper\/etc\/luks\.key and \/usr\/bin\/fw4-reload\.$/);
	assert.doesNotMatch(restoreQuestion('x', 3).detail, /Outside/);
	const many = Array.from({ length: 25 }, (_, i) => `opt/f${i}`);
	assert.match(keptText(many), /\/opt\/f19 and 5 more\.$/);
	await c.restore('router', 'router', restoreAsked(c.state.checked!));
	assert.equal(c.state.restarting, true);
	assert.equal(r.calls.filter(x => x === 'sewr-backup.restore').length, 1);
});

test('restore: files outside /etc nothing covers: named when checked and in the question, then restored with outside: true', async () => {
	const outside = [{ path: 'usr/bin/x', exists: true, package: 'busybox' }, { path: 'root/notes', exists: false }];
	const r = filesRouter({ restoreCheck: () => ({ outside }) });
	const c = new BackupRestore(r.ubus);
	c.start();
	await c.check({ name: 'backup-router.tar.gz', read: async () => gzBytes(500) });
	assert.deepEqual(c.state.checked?.info.outside, outside);
	const said = checkedText(c.state.checked!.name, c.state.checked!.info);
	assert.equal(said.bad, false);
	assert.match(said.text, /3 files, 2 of them are outside \/etc and not in Files kept \(listed below\)/);
	const q = restoreQuestion('backup-router.tar.gz', 3, [], c.state.checked!.info.outside);
	assert.match(q.detail, /Outside \/etc, not in Files kept: \/usr\/bin\/x and \/root\/notes\. sysupgrade -r restores such files too; restoring here writes them once you confirm\. One of them replaces a file the router has now\. Some are files of installed packages \(busybox\)/);
	assert.equal(outsideText([]), '');
	assert.match(outsideText([{ path: 'usr/bin/x', exists: false, package: 'busybox' }]), /It is a file of an installed package \(busybox\): restoring puts the backup's copy over/);
	assert.match(outsideText([{ path: 'a', exists: false, package: 'p1' }, { path: 'b', exists: false, package: 'p2' }]), /All are files of installed packages \(p1 and p2\)/);
	await c.restore('router', 'router', restoreAsked(c.state.checked!));
	assert.equal(c.state.restarting, true);
	assert.deepEqual(r.files.restored, [c.state.checked!.id]);
	// unconfirmed (another client's call): the router refuses, nothing restored
	const c2 = new BackupRestore(r.ubus);
	c2.start();
	await c2.check({ name: 'backup-router.tar.gz', read: async () => gzBytes(500) });
	await assert.rejects(restoreUpload(r.ubus, c2.state.checked!.id, 'router'),
		(e: any) => e instanceof OutsideError && /changed since the check \(now 2: \/usr\/bin\/x and \/root\/notes\)/.test(e.message));
	assert.equal(r.files.restored.length, 1);
});

test('restore: refused as not_kept or unchecked, the router dropped its check: so does the page (check again)', async () => {
	for (const reply of [{ refused: 'not_kept', paths: ['rwm/upper/etc/luks.key'] }, { refused: 'unchecked' }]) {
		const r = filesRouter({ restoreCheck: () => ({ kept: ['rwm/upper/etc/luks.key'] }) }, { 'sewr-backup.restore': { result: [0, reply] } });
		const c = new BackupRestore(r.ubus);
		c.start();
		await c.check({ name: 'backup-router.tar.gz', read: async () => gzBytes(500) });
		assert.ok(c.state.checked);
		await c.restore('router', 'router', restoreAsked(c.state.checked!));
		assert.equal(c.state.checked, undefined, reply.refused);
		assert.match(c.state.error!, reply.refused === 'not_kept' ? /no longer lists \/rwm\/upper\/etc\/luks\.key/ : /check it again/);
	}
	// another refusal (busy) leaves the check as it was
	const b = filesRouter({}, { 'sewr-backup.restore': { result: [0, { refused: 'busy', what: 'command' }] } });
	const c = new BackupRestore(b.ubus);
	c.start();
	await c.check({ name: 'backup-router.tar.gz', read: async () => gzBytes(500) });
	await c.restore('router', 'router', restoreAsked(c.state.checked!));
	assert.ok(c.state.checked);
});

test('download: the notice for refused entries, or files outside /etc nothing covers', () => {
	const info = (rejected: { path: string; why: string; code: string }[], outside: OutsideFile[] = []) => ({ size: 1, files: [], rejected, kept: [], outside, older: false, packages: false, valid: !rejected.length });
	assert.equal(downloadNotice(info([])), undefined);
	assert.equal(downloadNotice(info([], [{ path: 'usr/x', exists: true }])), OUTSIDE_ETC());
	assert.match(OUTSIDE_ETC(), /names them and asks first/);
	const other = downloadNotice(info([{ path: 'etc/s', why: 'w', code: 'setuid' }]));
	assert.ok(other && other !== OUTSIDE_ETC());
	assert.doesNotMatch(other, /outside \/etc/);
});

test('restore: an upload that fails part way is removed; one the router refuses isn\'t restored', async () => {
	let chunks = 0;
	const r = filesRouter({ restoreCheck: () => ({ rejected: [{ path: 'usr/bin/x', why: 'outside_etc' }], outside: undefined }) }, {
		'sewr-backup.upload': (p: any) => (++chunks === 2 ? { result: [9] } : { result: [0, { id: 'u9', received: p.offset + 36864 }] }),
	});
	const c = new BackupRestore(r.ubus);
	c.start();
	await c.check({ name: 'big.tar.gz', read: async () => gzBytes(UPLOAD_CHUNK * 3) });
	assert.match(c.state.error!, /tmp full/);
	assert.deepEqual(r.files.discarded, ['u9']);

	// an older router, which refuses files outside /etc Files kept doesn't list
	const refused = filesRouter({ restoreCheck: () => ({ rejected: [{ path: 'usr/bin/x', why: 'outside_etc' }], outside: undefined }) });
	const c2 = new BackupRestore(refused.ubus);
	c2.start();
	await c2.check({ name: 'odd.tar.gz', read: async () => gzBytes(500) });
	assert.match(checkedText('odd.tar.gz', c2.state.checked!.info).text, /won't restore this archive: one entry is refused.*add them there/);
	await c2.restore('router', 'router', restoreAsked(c2.state.checked!));
	assert.equal(refused.calls.includes('sewr-backup.restore'), false);
});

test('factory reset: only with the router\'s name typed; asked strongly, the unapplied changes said', async () => {
	const r = filesRouter();
	const reset = new ResetAction(r.ubus);
	reset.start();
	await reset.run('routerx', 'router');
	await reset.run('', '');
	assert.equal(r.files.reset, 0);
	await reset.run('router', 'router');
	assert.equal(r.files.reset, 1);
	assert.equal(reset.state.restarting, true);
	assert.ok(resetQuestion(0).strong);
	assert.doesNotMatch(resetQuestion(0).detail, /unapplied/);
	assert.match(resetQuestion(2).detail, /unapplied changes are lost/);
	assert.deepEqual(confirmNameText('router'), { label: 'Type the router\'s name, router, to confirm' });
	assert.match(confirmNameText('')!.error!, /couldn't be read/);
	assert.match(confirmNameText(undefined, { denied: true }).error!, /reset_info/);
});

test('files kept: loaded, its errors stop a save, saved with its version; a conflict said', async () => {
	const r = filesRouter();
	const k = new KeepEditor(r.ubus);
	k.start();
	await k.load();
	assert.equal(k.state.text, '# files kept\n/etc/openvpn/\n');
	assert.equal(keepView(k.state).dirty, false);
	k.edit(`${k.state.text}tmp/x\n`);
	assert.deepEqual(keepView(k.state).errors.map(e => e.line), [3]);
	await k.save();
	assert.equal(r.calls.includes('sewr-backup.set_keep'), false);
	k.edit('# files kept\n/etc/openvpn/\n/root/.ssh');
	await k.save();
	assert.equal(k.state.result?.ok, true);
	assert.equal(k.state.text, '# files kept\n/etc/openvpn/\n/root/.ssh\n');
	assert.equal(r.files.keep.version, 'v2');
	r.files.keep.version = 'v9';
	k.edit('/etc/x');
	await k.save();
	assert.match(k.state.result!.text, /changed on the router since it was loaded/);
	k.undo();
	assert.equal(k.state.text, '# files kept\n/etc/openvpn/\n/root/.ssh\n');
});

test('files kept: the limit counts the line break the router adds at the end', () => {
	const list = { text: '', version: 'v1', exists: true };
	const line = (n: number) => `#${'x'.repeat(n - 1)}`;
	assert.equal(keepView({ list, text: `${line(16383)}\n` }).tooLong, false, 'at the limit with its line break');
	assert.equal(keepView({ list, text: line(16383) }).tooLong, false, 'the router adds the one that fits');
	assert.equal(keepView({ list, text: line(16384) }).tooLong, true, 'the line break added goes over');
	assert.equal(keepView({ list, text: `${line(16384)}\n` }).tooLong, true);
});

test('sizes said as bytes, KiB or MiB', () => {
	assert.equal(sizeText(900), '900 bytes');
	assert.equal(sizeText(5000), '4.9 KiB');
	assert.equal(sizeText(3 * 1048576), '3.0 MiB');
});

// --- firmware

// an image file read a chunk at a time, hashed as it's read (as the terminal does);
// held: each read after the first waits for it (an upload stopped half way)
function imageFile(name: string, bytes: Uint8Array, opts: { corrupt?: boolean; held?: Promise<void> } = {}): ImageFile {
	return {
		name, size: bytes.length,
		open: async () => {
			const h = createHash('sha256');
			const data: ChunkReader = {
				size: bytes.length,
				read: async (offset, length) => {
					if (offset) await opts.held;
					const part = bytes.slice(offset, offset + length);
					h.update(part);
					return opts.corrupt && offset === 0 ? part.map((b, i) => (i === 5 ? b ^ 1 : b)) : part;
				},
			};
			return { data, hash: async () => h.digest('hex') };
		},
	};
}

const image = Uint8Array.from({ length: UPLOAD_CHUNK * 2 + 100 }, (_, i) => (i * 7) % 256);

test('firmware: uploaded a chunk at a time and checked; the file\'s hash the router\'s; flashed only with the router\'s name', async () => {
	const r = filesRouter();
	const info = await loadFirmwareInfo(r.ubus);
	let changed = 0;
	const f = new FirmwareUpgrade(r.ubus, { expired: () => {}, changed: () => changed++ });
	f.start();
	await f.upload(imageFile('openwrt-sysupgrade.bin', image), info);
	assert.equal(f.state.checked?.sha256, sha256Hex(image));
	assert.equal(f.state.uploaded?.localHash, sha256Hex(image));
	let c = firmwareChoice(f.state);
	assert.equal(c.blocked, false);
	assert.deepEqual(c.choice, { keep: true, force: false });
	assert.match(verdictText(f.state.uploaded!.name, f.state.checked!).text, /openwrt-sysupgrade\.bin \(72 KiB\): it passed/);
	assert.deepEqual(hashNote(f.state.uploaded!, c.transferBad), { text: 'The same as the file you chose.', tone: 'off' });
	// a pasted hash: unreadable waits, a wrong one blocks, the right one matches
	f.setExpected('abc');
	assert.equal(firmwareChoice(f.state).blocked, true);
	assert.match(waitingText(firmwareChoice(f.state))!, /paste a whole hash/);
	f.setExpected('0'.repeat(64));
	assert.equal(pastedNote(f.state.expected, firmwareChoice(f.state))?.bad, true);
	f.setExpected(`${sha256Hex(image)} *openwrt-sysupgrade.bin`);
	c = firmwareChoice(f.state);
	assert.deepEqual(pastedNote(f.state.expected, c), { text: 'Matches.', bad: false });
	// keep off, then the name typed wrong: nothing flashed
	f.setKeep(false);
	await flashAs(f, 'Router', 'router', 'OpenWrt 25.12.5');
	assert.equal(r.files.upgrades.length, 0);
	const q = upgradeQuestion({ name: 'openwrt-sysupgrade.bin', choice: firmwareChoice(f.state).choice, staged: 1, sha256: f.state.checked!.sha256, version: 'OpenWrt 25.12.5' });
	assert.ok(q.strong);
	assert.match(q.detail, /Every setting is erased.*unapplied changes are lost.*every package installed since.*SHA-256 [0-9a-f]{64}; now OpenWrt 25\.12\.5/);
	await flashAs(f, 'router', 'router', 'OpenWrt 25.12.5');
	assert.deepEqual(r.files.upgrades.map(u => [u.keep, u.force, u.hostname]), [[false, false, 'router']]);
	assert.deepEqual(f.state.started, { keep: false, answer: 'started', was: 'OpenWrt 25.12.5' });
	assert.equal(changed, 1, 'once, for the upload');
});

test('firmware: a damaged transfer blocks flashing; an image that failed the checks needs force, asked first', async () => {
	const r = filesRouter({ check: () => ({ valid: false, forceable: true, tests: [{ name: 'fwtool_signature', passed: true }, { name: 'fwtool_device_match', passed: false }] }) });
	const info = await loadFirmwareInfo(r.ubus);
	const f = new FirmwareUpgrade(r.ubus);
	f.start();
	await f.upload(imageFile('x-sysupgrade.bin', image, { corrupt: true }), info);
	const bad = firmwareChoice(f.state);
	assert.equal(bad.transferBad, true);
	assert.equal(bad.blocked, true);
	assert.equal(hashNote(f.state.uploaded!, true).tone, 'bad');
	assert.equal(waitingText(bad), undefined, 'the hash note says it');

	await f.upload(imageFile('x-sysupgrade.bin', image), info);
	let c = firmwareChoice(f.state);
	assert.equal(c.opts?.force, true);
	assert.match(c.problem!, /failed the checks/);
	assert.match(verdictText('x', f.state.checked!).text, /failed the router's checks: Made for this device/);
	const q = forceQuestion(c.failedTests);
	assert.ok(q.strong);
	assert.match(q.detail, /fwtool_device_match/);
	await flashAs(f, 'router', 'router', '');
	assert.equal(r.files.upgrades.length, 0, 'not without force');
	f.allowForce();
	c = firmwareChoice(f.state);
	assert.equal(c.blocked, false);
	await flashAs(f, 'router', 'router', '');
	assert.deepEqual(r.files.upgrades.map(u => u.force), [true]);
});

test('firmware: the router\'s re-check refusing (the image changed) takes the check away; cancelled and failed uploads removed', async () => {
	const r = filesRouter({ upgrade: () => ({ refused: 'image_changed' }) });
	const info = await loadFirmwareInfo(r.ubus);
	let changed = 0;
	const f = new FirmwareUpgrade(r.ubus, { expired: () => {}, changed: () => changed++ });
	f.start();
	await f.upload(imageFile('a-sysupgrade.bin', image), info);
	await flashAs(f, 'router', 'router', '');
	assert.match(f.state.error!, /changed since it was checked: check it again/);
	assert.equal(f.state.checked, undefined);
	assert.ok(f.state.uploaded, 'Check again offered');
	await f.check();
	assert.ok(f.state.checked);

	// cancelled after the first chunk: what reached the router removed
	let go = () => {};
	const file = imageFile('b-sysupgrade.bin', image, { held: new Promise(res => (go = res)) });
	const going = f.upload(file, info);
	await until(() => f.state.progress > 0);
	assert.ok(r.files.image !== undefined && r.files.image.bytes.length === UPLOAD_CHUNK, 'one chunk on the router');
	f.cancel();
	go();
	await going;
	assert.equal(f.state.error, 'Upload cancelled.');
	assert.ok(r.files.image === undefined, 'the image removed');
	assert.ok(changed >= 1, 'the info reloaded');

	// too big for the RAM free: said, nothing sent
	const calls = r.calls.length;
	await f.upload({ name: 'huge.bin', size: 100 * 1048576, open: () => assert.fail('not read') }, info);
	assert.match(f.state.error!, /RAM/);
	assert.equal(r.calls.length, calls);
});

test('firmware: an image from an earlier visit checked or removed; leaving the page stops an upload', async () => {
	const r = filesRouter();
	const f = new FirmwareUpgrade(r.ubus);
	f.start();
	await f.upload(imageFile('a.bin', image), await loadFirmwareInfo(r.ubus));
	const again = new FirmwareUpgrade(r.ubus);
	again.start();
	const info = await loadFirmwareInfo(r.ubus);
	assert.ok(info.upload);
	await again.checkEarlier(info.upload!);
	assert.equal(again.state.uploaded?.name, '');
	assert.equal(hashNote(again.state.uploaded!, false).tone, 'warn');
	await again.discard(info.upload);
	assert.ok(r.files.image === undefined, 'the image removed');

	const g = new FirmwareUpgrade(r.ubus);
	g.start();
	let go = () => {};
	const going = g.upload(imageFile('c.bin', image, { held: new Promise(res => (go = res)) }), info);
	await until(() => g.state.progress > 0);
	assert.ok(r.files.image !== undefined, 'a part on the router');
	g.stop();
	go();
	await going;
	assert.ok(r.files.image === undefined, 'the router\'s part removed');
});

test('upgrade watch: answering, gone, back with the session gone (signed in again with what to check)', async () => {
	let reply: () => object = () => ({ result: [0, { upgrading: true }] });
	const r = endpoint(() => reply());
	let expired: string | undefined;
	const w = new UpgradeWatch(r.ubus, { keep: true, answer: 'started', was: 'OpenWrt 24.10' }, TERMINAL_CLIENT, { expired: m => (expired = m), failed: () => assert.fail() }, { probeMs: 5 });
	w.start();
	await until(() => r.calls.length >= 2);
	assert.equal(w.getState().seen, 'answering');
	r.down = true;
	await until(() => w.getState().seen === 'gone');
	r.down = false;
	reply = () => denied;
	await until(() => expired !== undefined);
	assert.match(expired!, /came back after the firmware upgrade \(it ran OpenWrt 24\.10 before\).*Sign in again/);
	const n = r.calls.length;
	await new Promise(res => setTimeout(res, 20));
	assert.equal(r.calls.length, n, 'stopped');
});

test('upgrade watch: started again, it begins anew: the gone clock reset, a probe from before the stop ignored', async () => {
	const r = endpoint(() => ({ result: [0, { upgrading: true }] }));
	const w = new UpgradeWatch(r.ubus, { keep: true, answer: 'started', was: '' }, TERMINAL_CLIENT, { expired: () => {}, failed: () => {} }, { probeMs: 5 });
	r.down = true;
	w.start();
	await until(() => w.getState().goneFor !== undefined);
	w.stop();
	w.start();
	assert.equal(w.getState().seen, 'answering');
	assert.ok(w.getState().goneFor === undefined, 'the gone clock reset');
	assert.ok(w.getState().elapsed === 0, 'elapsed from the new start');
	await new Promise(res => setTimeout(res, 8));
	assert.ok(w.getState().goneFor === undefined || w.getState().goneFor! < 8, 'counted from the new start');
	w.stop();

	// a probe out when stopped, answering after the start again: not this run's
	let release: (() => void) | undefined;
	let held = 0;
	const fetch = async (_url: string, init: RequestInit) => {
		const body = JSON.parse(init.body as string);
		const reply = (over: object) => new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: [0, over] }));
		if (held++ === 0) {
			await new Promise<void>(res => (release = res));
			return reply({ upgrading: false, failed: { code: 1, output: 'old' } });
		}
		return reply({ upgrading: true });
	};
	let failed: string | undefined;
	const v = new UpgradeWatch(new Ubus({ url: '/ubus', fetch }), { keep: true, answer: 'started', was: '' }, TERMINAL_CLIENT, { expired: () => {}, failed: m => (failed = m) }, { probeMs: 200 });
	v.start();
	await until(() => release !== undefined);
	v.stop();
	v.start();
	release!();
	await new Promise(res => setTimeout(res, 20));
	assert.ok(failed === undefined, 'the old probe\'s answer ignored');
	await until(() => held >= 2, 1000);
	v.stop();
});

test('upgrade watch: a sysupgrade that failed said; back without sewr; what\'s said where the client can\'t follow', async () => {
	const r = endpoint(() => ({ result: [0, { upgrading: false, failed: { code: 1, output: 'Image check failed' } }] }));
	let why = '';
	const w = new UpgradeWatch(r.ubus, { keep: true, answer: 'started', was: '' }, TERMINAL_CLIENT, { expired: () => {}, failed: m => (why = m) }, { probeMs: 5 });
	w.start();
	await until(() => !!why);
	assert.match(why, /Image check failed\. Nothing was flashed/);
	const notes = (keep: boolean, seen: 'gone' | 'no-plugin', goneFor?: number) =>
		upgradeNotes({ seen, elapsed: 1000, goneFor }, { keep, answer: 'started', was: '' }, TERMINAL_CLIENT).map(n => n.text).join(' ');
	assert.match(notes(false, 'gone'), /start sewr with http:\/\/192\.168\.1\.1\/ and sign in there/);
	assert.match(notes(true, 'no-plugin'), /Install sewr again/);
	assert.match(notes(true, 'gone', 11 * 60_000), /taking longer than usual/);
});

// --- what the clients share besides

test('firmware facts and other sessions\' images said with their size; the page as new once the router is back', async () => {
	const r = filesRouter({ firmware: { other_upload: { received: 5 * 1048576 } } });
	const info = await loadFirmwareInfo(r.ubus);
	assert.equal(otherUploadText(info.otherUploadSize), 'Another session has an image on the router (5.0 MiB in RAM); uploading one replaces it.');
	assert.equal(otherUploadText(), 'Another session has an image on the router; uploading one replaces it.');
	const board = await loadFirmwareBoard(r.ubus);
	assert.deepEqual(board, { version: 'OpenWrt 25.12.5 r33051-f5dae5ece4', device: 'TP-Link Archer A7 v5', target: 'ath79/generic' });
	assert.deepEqual(firmwareFacts(board, info).map(x => `${x.label}: ${x.value}${x.note ? ` (${x.note})` : ''}`),
		['Running: OpenWrt 25.12.5 r33051-f5dae5ece4', 'Device: TP-Link Archer A7 v5', 'Target: ath79/generic', 'RAM free: 60.0 MiB (an image is kept in RAM until the upgrade)']);
	assert.deepEqual(firmwareFacts(undefined, info).slice(0, 2).map(x => x.value), ['…', '…']);

	const f = new FirmwareUpgrade(r.ubus);
	f.start();
	await f.upload(imageFile('a-sysupgrade.bin', image), info);
	f.setExpected('abc');
	await flashAs(f, 'router', 'router', 'v1');
	assert.equal(f.state.started, undefined, 'the pasted hash waits');
	f.setExpected('');
	await flashAs(f, 'router', 'router', 'v1');
	assert.ok(f.state.started);
	f.restarted();
	assert.ok(f.state.started === undefined && f.state.checked === undefined && f.state.uploaded === undefined && f.state.expected === '');

	const restore = new BackupRestore(r.ubus);
	restore.start();
	await restore.check({ name: 'b.tar.gz', read: async () => gzBytes(500) });
	await restore.restore('router', 'router', restoreAsked(restore.state.checked!));
	assert.equal(restore.state.restarting, true);
	restore.done();
	assert.ok(restore.state.restarting === undefined && restore.state.checked === undefined);
	const reset = new ResetAction(r.ubus);
	reset.start();
	await reset.run('router', 'router');
	reset.done();
	assert.equal(reset.state.restarting, undefined);
	assert.equal(restartingTitle('restore'), 'Restoring');
	assert.equal(restartingTitle('reset'), 'Factory reset');
});

// --- from the review

test('restore: leaving the page stops an upload under way; what reached the router is removed', async () => {
	const r = filesRouter();
	const c = new BackupRestore(r.ubus);
	c.start();
	// the page goes once the first chunk is in
	c.subscribe(s => {
		if (s.phase === 'uploading' && s.progress > 0) c.stop();
	});
	await c.check({ name: 'b.tar.gz', read: async () => gzBytes(UPLOAD_CHUNK * 3) });
	assert.equal(r.calls.filter(x => x === 'sewr-backup.upload').length, 1, 'no chunk after');
	assert.ok(r.files.uploads.size === 0, 'the partial upload removed');
	assert.equal(r.files.discarded.length, 1);
});

test('backup download: leaving the page stops it between chunks, nothing saved, the router\'s copy removed; one asked for after doesn\'t start', async () => {
	const r = filesRouter({ backup: gzBytes(600_000) }); // three chunks
	const d = new BackupDownload(r.ubus);
	d.start();
	d.subscribe(s => {
		if (s.phase === 'downloading' && s.progress > 0) d.stop();
	});
	let saved = 0;
	await d.run(() => (saved++, 'x'));
	assert.equal(r.calls.filter(x => x === 'sewr-backup.backup_read').length, 1, 'no chunk after');
	assert.equal(saved, 0, 'not saved');
	await until(() => r.files.made === undefined);
	assert.deepEqual(r.files.backupsDiscarded, ['b1'], 'the router\'s copy removed, not left until it expires');

	const late = new BackupDownload(r.ubus);
	late.start();
	late.stop();
	const calls = r.calls.length;
	assert.equal(await late.run(() => (saved++, 'x')), false);
	assert.equal(r.calls.length, calls, 'nothing asked of the router');
	assert.equal(saved, 0);
});

test('upgrade watch: asks less often while the router doesn\'t answer, and sees it back soon after', async () => {
	const r = endpoint(() => ({ result: [0, { upgrading: true }] }));
	const w = new UpgradeWatch(r.ubus, { keep: true, answer: 'started', was: '' }, TERMINAL_CLIENT, { expired: () => {}, failed: () => {} }, { probeMs: 5 });
	w.start();
	try {
		await until(() => r.bodies.length >= 2);
		// gone: every request fails (dropped before it's answered)
		r.drop = () => true;
		await until(() => w.getState().seen === 'gone');
		const before = r.bodies.length;
		await new Promise(res => setTimeout(res, 300));
		const asked = r.bodies.length - before;
		assert.ok(asked < 25, `asked ${asked} times in 300 ms at a 5 ms probe: backing off`);
		assert.ok(w.getState().elapsed >= 300, 'the time shown still goes on');
		r.drop = undefined;
		await until(() => w.getState().seen === 'answering', 200);
	} finally {
		w.stop();
	}
});

test('upgrade watch: what\'s said once back, each client\'s way (the web page keeps working until it\'s reloaded)', async () => {
	const said: Record<string, string> = {};
	for (const [name, client] of [['web', WEB_CLIENT], ['terminal', TERMINAL_CLIENT]] as const) {
		const r = endpoint(() => denied);
		const w = new UpgradeWatch(r.ubus, { keep: true, answer: 'started', was: 'v1' }, client, { expired: m => void (said[name] = m ?? ''), failed: () => {} }, { probeMs: 5 });
		w.start();
		try {
			await until(() => name in said);
		} finally {
			w.stop();
		}
	}
	assert.match(said.web, /This page keeps working until it's reloaded: sign in again, and check the version on the Overview\.$/);
	assert.match(said.terminal, /Sign in again, and check the version on the Overview\.$/);
	const back = (client: typeof WEB_CLIENT) => upgradeNotes({ seen: 'no-plugin', elapsed: 0 }, { keep: true, answer: 'started', was: '' }, client)[0].text;
	assert.match(back(WEB_CLIENT), /then reload this page\.$/);
	assert.match(back(TERMINAL_CLIENT), /then start sewr with the router's address and sign in there\.$/);
});

test('upgrade watch: while the router doesn\'t answer it\'s asked every 6, 12, then 15 s, counted from when each was sent; a new start asks at once', async () => {
	mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'], now: 0 });
	const settle = async () => {
		for (let i = 0; i < 5; i++) await new Promise(r => setImmediate(r));
	};
	const r = endpoint(() => ({ result: [0, { upgrading: true }] }));
	r.drop = () => true;
	const w = new UpgradeWatch(r.ubus, { keep: true, answer: 'started', was: '' }, TERMINAL_CLIENT, undefined, { now: () => Date.now() });
	const sent: number[] = [];
	const run = async (ms: number) => {
		for (let t = 0; t < ms; t += 1000) {
			mock.timers.tick(1000);
			await settle();
			while (r.bodies.length > sent.length) sent.push(Date.now());
		}
	};
	try {
		w.start();
		await run(60_000);
		assert.deepEqual(sent.slice(0, 5), [3000, 9000, 21000, 36000, 51000]);
		w.stop();
		const before = sent.length;
		w.start();
		await run(3000);
		assert.equal(sent.length, before + 1, 'asked at the first tick again');
	} finally {
		w.stop();
		mock.timers.reset();
	}
});

test('upgrade watch: a failure of an earlier attempt isn\'t this one\'s (the router says when each started)', async () => {
	const watch = async (started: Started, replies: object[]) => {
		let i = 0;
		const r = endpoint(() => ({ result: [0, replies[Math.min(i++, replies.length - 1)]] }));
		let failed: string | undefined;
		const w = new UpgradeWatch(r.ubus, started, TERMINAL_CLIENT, { expired: () => {}, failed: m => (failed = m) }, { probeMs: 5 });
		w.start();
		try {
			await until(() => failed !== undefined || i >= replies.length + 2);
		} finally {
			w.stop();
		}
		return failed;
	};
	const old = { upgrading: false, now: 1000, failed: { code: 1, output: 'old', since: 900 } };
	// started (the router said when): only that attempt's failure
	assert.equal(await watch({ keep: true, answer: 'started', was: '', since: 990 }, [old]), undefined);
	assert.match((await watch({ keep: true, answer: 'started', was: '', since: 990 }, [{ upgrading: true, since: 990 },
		{ upgrading: false, now: 1000, failed: { code: 1, output: 'new', since: 990 } }]))!, /^new\. Nothing was flashed/);
	// no answer: a failure from before it was asked isn't its own; one after is
	const asked = Date.now();
	assert.equal(await watch({ keep: true, answer: 'unknown', was: '', asked }, [old]), undefined);
	assert.match((await watch({ keep: true, answer: 'unknown', was: '', asked }, [{ upgrading: false, now: 1000, failed: { code: 1, output: 'new', since: 1000 } }]))!, /^new\./);
	// no answer, then seen upgrading: that attempt's
	assert.equal(await watch({ keep: true, answer: 'unknown', was: '' }, [{ upgrading: true, since: 990 }, old]), undefined);
	// an older plugin (no start said): any failure
	assert.match((await watch({ keep: true, answer: 'unknown', was: '', asked }, [{ upgrading: false, failed: { code: 1, output: 'any' } }]))!, /^any\./);
});

test('upgrade watch: the version before as the page has it by the end (read after the watch started)', async () => {
	const r = endpoint(() => denied);
	let started: Started = { keep: true, answer: 'unknown', was: '' };
	let said: string | undefined;
	const w = new UpgradeWatch(r.ubus, () => started, TERMINAL_CLIENT, { expired: m => (said = m), failed: () => {} }, { probeMs: 5 });
	started = { ...started, was: 'OpenWrt 24.10' };
	w.start();
	try {
		await until(() => said !== undefined);
	} finally {
		w.stop();
	}
	assert.match(said!, /it ran OpenWrt 24\.10 before/);
});

test('firmware: an upload that went through, and another file chosen, reload the router\'s info (what it says of uploads)', async () => {
	const r = filesRouter();
	const info = await loadFirmwareInfo(r.ubus);
	let changed = 0;
	const f = new FirmwareUpgrade(r.ubus, { expired: () => {}, changed: () => changed++ });
	f.start();
	await f.upload(imageFile('a-sysupgrade.bin', image), info);
	assert.ok(f.state.checked);
	assert.equal(changed, 1, 'uploaded: reloaded');
	f.choose();
	await until(() => changed === 2);
	assert.ok(r.files.image === undefined, 'the image dropped first');
	// nothing on the router to drop: nothing to reload
	f.choose();
	await new Promise(res => setTimeout(res, 10));
	assert.equal(changed, 2);
});

test('firmware: an upload asked for after the page left sends nothing', async () => {
	const r = filesRouter();
	const info = await loadFirmwareInfo(r.ubus);
	const f = new FirmwareUpgrade(r.ubus);
	f.start();
	f.stop();
	await f.upload(imageFile('a-sysupgrade.bin', image), info);
	assert.equal(r.calls.filter(c => c.startsWith('sewr-firmware.')).length, 2, 'only the info loaded (info, upload_info)');
});

test('firmware: busy and a name the router doesn\'t take keep the check; an upgrade under way already reloads the info', async () => {
	let reply: object | undefined = { refused: 'busy', what: 'command' };
	const r = filesRouter({ upgrade: () => reply });
	const info = await loadFirmwareInfo(r.ubus);
	let changed = 0;
	const f = new FirmwareUpgrade(r.ubus, { expired: () => {}, changed: () => changed++ });
	f.start();
	await f.upload(imageFile('a-sysupgrade.bin', image), info);
	changed = 0;
	await flashAs(f, 'router', 'router', '');
	assert.match(f.state.error!, /busy/);
	assert.ok(f.state.checked, 'busy: still checked');

	const renamed = filesRouter({ hostname: 'other' });
	const g = new FirmwareUpgrade(renamed.ubus);
	g.start();
	await g.upload(imageFile('a-sysupgrade.bin', image), await loadFirmwareInfo(renamed.ubus));
	await flashAs(g, 'router', 'router', '');
	assert.match(g.state.error!, /isn't the router's name/);
	assert.ok(g.state.checked, 'another name: still checked');

	reply = { refused: 'upgrading' };
	await flashAs(f, 'router', 'router', '');
	assert.match(f.state.error!, /already under way/);
	assert.equal(changed, 1, 'the info reloaded: the page watches the upgrade');
	assert.equal(f.state.started, undefined);

	reply = { refused: 'image_changed' };
	await flashAs(f, 'router', 'router', '');
	assert.equal(f.state.checked, undefined, 'the image changed: checked again');
});
