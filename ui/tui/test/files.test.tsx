// Files and plugins in the terminal: local files (paths, never written
// over unasked, read a chunk at a time), the Backup and Firmware pages
// against core's fakes of their plugins (nothing is restored, reset or
// flashed: the fakes only record what was asked), and a plugin page the
// router lists, in the shell. Byte arrays are compared by hash or length:
// a failing compare of big ones would print them whole.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { accessKey, ANONYMOUS_SID, formatDay, pluginPageChecks, type Session, sha256Hex, Store, Ubus, UPLOAD_CHUNK } from '@sewr/core';
import { parsePage as parsePluginPage, v2 } from '../../core/test/ext-helpers.ts';
import { type ReactNode, useState } from 'react';
import { filesRouter, gzBytes } from '../../core/test/files-router.ts';
import { board, denied, info, router, uciRouter } from '../../core/test/router.ts';
import { chartRows } from '../src/chart.tsx';
import { PluginPageView } from '../src/plugin-page.tsx';
import { backupFile, imageFile, localPath, pathKind, saveFile } from '../src/files.ts';
import { Live } from '../src/hooks.ts';
import { type KeyGate, Keys, type Question } from '../src/keys.ts';
import { views } from '../src/pages.ts';
import { Ask, Shell } from '../src/shell.tsx';
import { sewrFloor, sewrVersion } from '../sewr-floor.ts';
import { KEY, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const CTRL_U = '\x15';
const hash = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

// a directory of the test's own, removed after
async function scratch(fn: (dir: string) => Promise<void>) {
	const dir = await mkdtemp(join(tmpdir(), 'sewr-files-'));
	try {
		await fn(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

class LiveGate extends Store<{ reachable: boolean }> {
	constructor() {
		super({ reachable: true });
	}

	set(reachable: boolean) {
		this.setState({ reachable });
	}
}

// a page on its own, with the shell's keys (questions answered by the test)
function page(path: string, ubus: ReturnType<typeof filesRouter>['ubus'], over: Parameters<typeof viewProps>[1] = {}) {
	const View = views[path];
	const asked: Question[] = [];
	const gate: KeyGate = { modal: false, captured: false };
	const node: ReactNode = (
		<Keys.Provider value={{ gate, capture: () => {}, ask: q => (asked.push(q), () => {}) }}>
			<Live.Provider value={new LiveGate()}>
				<View {...viewProps(ubus, { height: 40, width: 110, ...over })} />
			</Live.Provider>
		</Keys.Provider>
	);
	return { t: terminal(node, { columns: 112, rows: 50 }), asked };
}

// the fakes, the session allowed everything
const allowed = { 'session.access': { result: [0, { access: true }] } };

// down (then up; up first: up then down) until the cursor's line matches
async function downTo(t: ReturnType<typeof terminal>, line: RegExp, up = false) {
	for (let i = 0; i < 160; i++) {
		if (t.frame().split('\n').some(l => l.includes('›') && line.test(l))) return;
		await t.press((i < 80) !== up ? KEY.down : KEY.up);
	}
	throw new Error(`the cursor never got to ${line}\n${t.frame()}`);
}

// a text field's value typed over (Enter starts, the text pasted, Enter ends)
async function typeInto(t: ReturnType<typeof terminal>, line: RegExp, text: string, up = false) {
	await downTo(t, line, up);
	await t.press(KEY.enter, CTRL_U, text, KEY.enter);
}

// --- local files

test('local files: ~ and relative paths; never written over unasked, readable by its owner only; read whole to a byte past the limit, or a chunk at a time and hashed', async () => {
	assert.equal(localPath('~', '/w', '/home/me'), '/home/me');
	assert.equal(localPath('~/b.tar.gz', '/w', '/home/me'), '/home/me/b.tar.gz');
	assert.equal(localPath('  x/b.tar.gz ', '/w', '/home/me'), '/w/x/b.tar.gz');
	assert.equal(localPath('/etc/b', '/w', '/home/me'), '/etc/b');
	assert.equal(localPath('~other/b', '/w', '/home/me'), '/w/~other/b');
	await scratch(async dir => {
		const p = join(dir, 'b.tar.gz');
		await saveFile(p, gzBytes(500));
		assert.equal((await stat(p)).mode & 0o777, 0o600);
		await assert.rejects(saveFile(p, gzBytes(10)), /is there already/);
		assert.equal((await stat(p)).size, 500, 'left as it was');
		await saveFile(p, gzBytes(10), true);
		assert.equal((await stat(p)).size, 10);
		await assert.rejects(saveFile(join(dir, 'no', 'b'), gzBytes(1)), /There's no/);

		await writeFile(p, gzBytes(100));
		const b = backupFile(p);
		assert.equal(b.name, 'b.tar.gz');
		assert.equal((await b.read(40)).length, 41); // one more than the max: too big, said so
		await assert.rejects(backupFile(join(dir, 'gone')).read(40), /There's no .*gone/);
		await assert.rejects(backupFile(dir).read(40), /is a directory/);
		// the router's max past the 2 MiB assumed: a 3 MiB file read whole
		await writeFile(p, gzBytes(3 * 1048576));
		assert.equal((await backupFile(p).read(4 * 1048576)).length, 3 * 1048576);

		const img = join(dir, 'fw.bin');
		const bytes = Uint8Array.from({ length: UPLOAD_CHUNK * 3 + 5 }, (_, i) => (i * 13) % 256);
		await writeFile(img, bytes);
		const f = await imageFile(img);
		assert.equal(f.size, bytes.length);
		const o = await f.open();
		assert.ok(!(o.data instanceof Uint8Array), 'read as it goes');
		const reader = o.data as Exclude<typeof o.data, Uint8Array>;
		let read = 0;
		for (let at = 0; at < f.size; at += UPLOAD_CHUNK) read += (await reader.read(at, Math.min(UPLOAD_CHUNK, f.size - at))).length;
		assert.equal(read, bytes.length);
		assert.ok(await o.hash() === hash(bytes), 'the hash of what was read');
		await o.close?.();
		await assert.rejects(imageFile(join(dir, 'none.bin')), /There's no/);
	});
});

// --- Backup

test('Backup: saved to the path typed, a file there replaced only once asked; what it holds said', async () => {
	await scratch(async dir => {
		const r = filesRouter({}, allowed);
		const { t, asked } = page('/backup', r.ubus);
		try {
			await t.until(/Save to\s+\.\/backup-router-\d{4}-\d\d-\d\d\.tar\.gz/);
			const to = join(dir, 'router.tar.gz');
			await typeInto(t, /Save to/, to);
			await t.until(`Saved ${to} (293 KiB, 3 files).`);
			assert.ok(hash(new Uint8Array(await readFile(to))) === sha256Hex(r.files.backup), 'the backup\'s bytes');
			await downTo(t, /3 files/);
			await t.press(KEY.enter);
			await t.until(/\/etc\/config\/network 434 bytes/);
			// again: the file is there, so it's asked first (not strongly), and replaced on yes
			await typeInto(t, /Save to/, to);
			await t.until(() => asked.length === 1);
			assert.match(asked[0].text, /^Replace .*router\.tar\.gz\? A file of that name is there already/);
			assert.ok(!asked[0].strong);
			assert.equal(r.calls.filter(c => c === 'sewr-backup.backup').length, 1, 'nothing made before the answer');
			asked[0].onYes();
			await t.until(() => r.calls.filter(c => c === 'sewr-backup.backup').length === 2);
			await t.until(`Saved ${to}`);
		} finally {
			t.unmount();
		}
	});
});

test('Backup: a restore read from a file, checked, then restored with the router\'s name typed and asked strongly; the page waits for the restart', async () => {
	await scratch(async dir => {
		const r = filesRouter({}, allowed);
		const { t, asked } = page('/backup', r.ubus);
		try {
			await t.until('Restore a backup');
			await typeInto(t, /Backup file/, join(dir, 'missing.tar.gz'));
			await t.until(/Couldn't check the file: There's no .*missing\.tar\.gz/);
			const file = join(dir, 'backup-router.tar.gz');
			await writeFile(file, gzBytes(70_000));
			await typeInto(t, /Backup file/, file);
			await t.until(/backup-router\.tar\.gz \(68 KiB\): 3 files, all under \/etc/);
			assert.equal(r.files.uploads.size, 1);
			// the button waits for the name
			await downTo(t, /Restore and restart…/);
			await t.press(KEY.enter);
			assert.equal(asked.length, 0);
			await typeInto(t, /Router's name/, 'route', true);
			await t.until('Not the router\'s name');
			assert.equal(r.calls.includes('sewr-backup.restore'), false);
			await typeInto(t, /Router's name/, 'router', true);
			await downTo(t, /Restore and restart…/, true);
			await t.press(KEY.enter);
			await t.until(() => asked.length === 1);
			assert.ok(asked[0].strong);
			assert.equal(asked[0].yes, 'Restore and restart');
			assert.match(asked[0].text, /^Restore backup-router\.tar\.gz and restart the router now\? Its 3 files replace the router's/);
			assert.equal(r.files.restored.length, 0, 'not before yes');
			asked[0].onYes();
			const f = await t.until('The settings are restored.');
			assert.equal(r.files.restored.length, 1);
			assert.match(f.replace(/\s+/g, ' '), /sewr can't follow: start sewr with that address and sign in there/);
			assert.doesNotMatch(f, /Files kept/, 'nothing else on the page');
		} finally {
			t.unmount();
		}
	});
});

test('Backup: files outside /etc that Files kept lists are said and asked about; ones it doesn\'t list refuse, saying what to do', async () => {
	await scratch(async dir => {
		const r = filesRouter({ restoreCheck: () => ({ kept: ['rwm/upper/etc/luks.key'] }) }, allowed);
		const { t, asked } = page('/backup', r.ubus);
		try {
			await t.until('Restore a backup');
			const file = join(dir, 'backup-router.tar.gz');
			await writeFile(file, gzBytes(500));
			await typeInto(t, /Backup file/, file);
			await t.until(/3\s+files,\s+1\s+of\s+them\s+is\s+outside\s+\/etc,\s+kept\s+by\s+\/etc\/sysupgrade\.conf,\s+\/lib\/upgrade\/keep\.d\s+or\s+a\s+package's\s+settings\s+files/);
			await t.until(/Outside\s+\/etc,\s+kept\s+by\s+\/etc\/sysupgrade\.conf,\s+\/lib\/upgrade\/keep\.d\s+or\s+a\s+package's\s+settings\s+files:\s+\/rwm\/upper\/etc\/luks\.key\./);
			await typeInto(t, /Router's name/, 'router', true);
			await downTo(t, /Restore and restart…/, true);
			await t.press(KEY.enter);
			await t.until(() => asked.length === 1);
			assert.match(asked[0].text, /Outside \/etc, kept by \/etc\/sysupgrade\.conf, \/lib\/upgrade\/keep\.d or a package's settings files: \/rwm\/upper\/etc\/luks\.key\.$/);
		} finally {
			t.unmount();
		}
		// the router dropped its check (Files kept changed): the page asks for a new one
		const gone = filesRouter({ restoreCheck: () => ({ kept: ['rwm/upper/etc/luks.key'] }) }, { ...allowed, 'sewr-backup.restore': { result: [0, { refused: 'not_kept', paths: ['rwm/upper/etc/luks.key'] }] } });
		const p3 = page('/backup', gone.ubus);
		try {
			await p3.t.until('Restore a backup');
			const file = join(dir, 'b3.tar.gz');
			await writeFile(file, gzBytes(500));
			await typeInto(p3.t, /Backup file/, file);
			await p3.t.until(/1\s+of\s+them\s+is\s+outside/);
			await typeInto(p3.t, /Router's name/, 'router', true);
			await downTo(p3.t, /Restore and restart…/, true);
			await p3.t.press(KEY.enter);
			await p3.t.until(() => p3.asked.length === 1);
			p3.asked[0].onYes();
			const f = await p3.t.until(/no\s+longer\s+lists/);
			assert.doesNotMatch(f, /Restore and restart…/);
		} finally {
			p3.t.unmount();
		}
		// files outside /etc nothing covers: named, asked, restored with outside: true
		const out = filesRouter({ restoreCheck: () => ({ outside: [{ path: 'usr/lib/x.lua', exists: false }] }) }, allowed);
		const p4 = page('/backup', out.ubus);
		try {
			await p4.t.until('Restore a backup');
			const file = join(dir, 'b4.tar.gz');
			await writeFile(file, gzBytes(500));
			await typeInto(p4.t, /Backup file/, file);
			await p4.t.until(/1\s+of\s+them\s+is\s+outside\s+\/etc\s+and\s+not\s+in\s+Files\s+kept/);
			await typeInto(p4.t, /Router's name/, 'router', true);
			await downTo(p4.t, /Restore and restart…/, true);
			await p4.t.press(KEY.enter);
			await p4.t.until(() => p4.asked.length === 1);
			assert.match(p4.asked[0].text, /Outside \/etc, not in Files kept: \/usr\/lib\/x\.lua\. sysupgrade -r restores such a file too/);
			p4.asked[0].onYes();
			await p4.t.until(() => out.files.restored.length === 1);
		} finally {
			p4.t.unmount();
		}
		// an older router refuses them
		const no = filesRouter({ restoreCheck: () => ({ rejected: [{ path: 'usr/lib/x.lua', why: 'outside_etc' }], outside: undefined, valid: false }) }, allowed);
		const p2 = page('/backup', no.ubus);
		try {
			await p2.t.until('Restore a backup');
			const file = join(dir, 'odd.tar.gz');
			await writeFile(file, gzBytes(500));
			await typeInto(p2.t, /Backup file/, file);
			const f = await p2.t.until(/outside \/etc, not in Files kept/);
			assert.match(f.replace(/\s+/g, ' '), /won't restore this archive/);
			assert.doesNotMatch(f, /Restore and restart…/);
		} finally {
			p2.t.unmount();
		}
	});
});

test('Backup: factory reset only with the name typed, asked strongly; where the terminal can\'t follow said its way', async () => {
	const r = filesRouter({}, allowed);
	const { t, asked } = page('/backup', r.ubus);
	try {
		await t.until(/Erases every setting/);
		await typeInto(t, /Router's name/, 'router');
		await downTo(t, /Factory reset…/);
		await t.press(KEY.enter);
		await t.until(() => asked.length === 1);
		assert.ok(asked[0].strong);
		assert.equal(asked[0].yes, 'Erase and restart');
		assert.equal(r.files.reset, 0);
		asked[0].onYes();
		const f = (await t.until('erasing its settings')).replace(/\s+/g, ' ');
		assert.equal(r.files.reset, 1);
		assert.match(f, /once your device has an address from the router again, start sewr with http:\/\/192\.168\.1\.1\/ and sign in there/);
		assert.doesNotMatch(f, /open http/);
	} finally {
		t.unmount();
	}
});

test('Backup: the files kept, a line each: one added and saved; a line the router can\'t use stops the save', async () => {
	const r = filesRouter({}, allowed);
	const { t } = page('/backup', r.ubus);
	try {
		await t.until(/\/etc\/sysupgrade\.conf\s+# files kept, \/etc\/openvpn\//);
		await downTo(t, /\/etc\/sysupgrade\.conf/);
		// Enter opens the lines; the last one adds
		await t.press(KEY.enter, KEY.down, KEY.down, KEY.enter, 'tmp/x', KEY.enter, KEY.escape);
		await t.until('Line 3: A path starting with /');
		await downTo(t, /Save list/);
		await t.press(KEY.enter);
		assert.equal(r.calls.includes('sewr-backup.set_keep'), false);
		await downTo(t, /\/etc\/sysupgrade\.conf/);
		await t.press(KEY.enter, KEY.down, KEY.down, KEY.enter, CTRL_U, '/root/.ssh/', KEY.enter, KEY.escape);
		await t.until(/\/etc\/sysupgrade\.conf\s+# files kept, \/etc\/openvpn\/, \/root\/\.ssh\//);
		await downTo(t, /Save list/);
		await t.press(KEY.enter);
		await t.until('Saved: the next backup');
		assert.equal(r.files.keep.text, '# files kept\n/etc/openvpn/\n/root/.ssh/\n');
	} finally {
		t.unmount();
	}
});

test('Backup: with the installed packages\' list once ticked; a check lists the files outside /etc nothing covers', async () => {
	await scratch(async dir => {
		const r = filesRouter({ restoreCheck: () => ({ outside: [{ path: 'usr/bin/x', exists: true, package: 'busybox' }, { path: 'root/notes', exists: false }] }) }, allowed);
		const { t, asked } = page('/backup', r.ubus);
		try {
			await t.until(/Include the package list\s+\[ \]/);
			await downTo(t, /Include the package list/);
			await t.press(KEY.enter);
			await t.until(/Include the package list\s+\[x\]/);
			const to = join(dir, 'with-list.tar.gz');
			await typeInto(t, /Save to/, to, true);
			await t.until(/It has the list of installed packages/);
			assert.deepEqual(r.files.backupArgs.at(-1), { packages: true });
			// the check's list of files outside /etc, each said
			const file = join(dir, 'b.tar.gz');
			await writeFile(file, gzBytes(500));
			await typeInto(t, /Backup file/, file);
			const f = await t.until(/\/root\/notes not on the router now/);
			assert.match(f, /\/usr\/bin\/x replaces the router's, a file of busybox/);
			assert.match(f.replace(/\s+/g, ' '), /Outside \/etc and not in Files kept \(sysupgrade -r restores such files too/);
			// the restore sends exactly those
			await typeInto(t, /Router's name/, 'router', true);
			await downTo(t, /Restore and restart…/, true);
			await t.press(KEY.enter);
			await t.until(() => asked.length === 1);
			asked[0].onYes();
			await t.until(() => r.files.restored.length === 1);
		} finally {
			t.unmount();
		}
	});
});

test('Backup: the packages a restored list has and the router doesn\'t, added ones ticked; installed as asked', async () => {
	const r = filesRouter({
		packageList: { exists: true, time: 1700000000, packages: [{ name: 'tcpdump', from: 'overlay', installed: false }, { name: 'kmod-x', from: 'rom', installed: false }, { name: 'dropbear', from: 'rom', installed: true }], skipped: 0 },
	}, allowed);
	const { t, asked } = page('/backup', r.ubus);
	try {
		const f = await t.until('Packages from the backup');
		assert.match(f.replace(/\s+/g, ' '), /has 2 packages the router doesn't have/);
		await t.until(/Packages to install\s+tcpdump/);
		await downTo(t, /Install ticked…/);
		await t.press(KEY.enter);
		await t.until(() => asked.length === 1);
		assert.match(asked[0].text, /^Install tcpdump now\? tcpdump\. apk installs what they need too/);
		assert.equal(asked[0].yes, 'Install tcpdump');
		assert.equal(r.files.installs.length, 0, 'not before yes');
		asked[0].onYes();
		await t.until(() => r.files.installs.length === 1);
		assert.deepEqual(r.files.installs[0], { action: 'install', name: 'tcpdump' });
		await t.until(/Installed tcpdump/);
		// forgotten, asked first (its time the confirmation): gone from the page
		await downTo(t, /\[ Forget this list… \]/);
		await t.press(KEY.enter);
		await t.until(() => asked.length === 2);
		assert.match(asked[1].text, /^Forget the list of installed packages\?/);
		assert.equal(r.files.forgotten.length, 0, 'not before yes');
		asked[1].onYes();
		await t.until(() => r.files.forgotten.length === 1);
		await t.until(f => !/Packages from the backup/.test(f));
	} finally {
		t.unmount();
	}
});

test('Backup: raw flash where the router has it: each partition saved to a file as it comes, never over one unasked; one it can\'t read said', async () => {
	await scratch(async dir => {
		const r = filesRouter({ flash: [{ index: 0, name: 'u-boot', size: 300_000, erasesize: 65536, readable: true, mounted: 'ro' }, { index: 5, name: 'art', size: 65536, erasesize: 65536, readable: false },
			{ index: 6, name: 'big', size: 128 * 1048576, erasesize: 65536, readable: true }] }, allowed);
		const { t, asked } = page('/backup', r.ubus);
		try {
			await t.until('Raw flash (for professionals)');
			await t.until(/mtd5: art 64 KiB · not readable here/);
			await typeInto(t, /Save in/, dir);
			await downTo(t, /mtd0: u-boot 293 KiB, mounted read-only/);
			await t.press(KEY.enter, KEY.down, KEY.enter);
			const to = join(dir, 'router.mtd0.u-boot.bin');
			await t.until(`Saved ${to} (293 KiB).`);
			const bytes = new Uint8Array(await readFile(to));
			assert.ok(bytes.length === 300_000 && bytes.every((b, i) => b === i % 251), 'the partition\'s bytes');
			assert.equal((await stat(to)).mode & 0o777, 0o600);
			assert.deepEqual((await readdir(dir)).sort(), ['router.mtd0.u-boot.bin'], 'nothing left beside it');
			// a big one stopped from its row: said, nothing left of it
			await downTo(t, /mtd6: big/);
			await t.press(KEY.enter, KEY.down, KEY.enter);
			await t.until(/\[ Stop the download \]/);
			await t.press(KEY.enter);
			await t.until('Stopped: nothing was saved.', 20_000);
			assert.deepEqual((await readdir(dir)).sort(), ['router.mtd0.u-boot.bin'], 'no part of it left');
			// again: asked first
			await downTo(t, /\[ Download mtd0 \]/);
			await t.press(KEY.enter);
			await t.until(() => asked.length === 1);
			assert.match(asked[0].text, /^Replace .*router\.mtd0\.u-boot\.bin\?/);
		} finally {
			t.unmount();
		}
	});
});

// --- Firmware

test('Firmware: an image read from a file and checked; flashing waits for the name and is asked strongly; then the page waits through the reboot', async () => {
	await scratch(async dir => {
		const r = filesRouter({}, allowed);
		const { t, asked } = page('/firmware', r.ubus, { onExpired: m => void (expired = m) });
		let expired: string | undefined;
		try {
			let f = await t.until(/Running\s+OpenWrt 25\.12\.5/);
			assert.match(f, /RAM free\s+60\.0 MiB \(an image is kept in RAM until the upgrade\)/);
			const img = join(dir, 'openwrt-sysupgrade.bin');
			const bytes = Uint8Array.from({ length: UPLOAD_CHUNK * 2 + 100 }, (_, i) => (i * 7) % 256);
			await writeFile(img, bytes);
			await typeInto(t, /Firmware image/, img);
			f = await t.until(/openwrt-sysupgrade\.bin \(72 KiB\): it passed the router's checks/);
			assert.match(f, /The same as the file you chose/);
			assert.ok(r.files.image !== undefined && hash(r.files.image.bytes) === hash(bytes), 'the image on the router');
			// a pasted hash that isn't the image's blocks flashing
			await typeInto(t, /Download page's SHA-256/, '0'.repeat(64));
			await t.until('Doesn\'t match: this isn\'t that image.');
			await typeInto(t, /Download page's SHA-256/, `${hash(bytes)}  openwrt-sysupgrade.bin`);
			await t.until('Matches.');
			await typeInto(t, /Router's name/, 'router');
			await downTo(t, /Upgrade…/);
			await t.press(KEY.enter);
			await t.until(() => asked.length === 1);
			assert.ok(asked[0].strong);
			assert.equal(asked[0].yes, 'Flash and restart');
			assert.match(asked[0].text, /^Flash openwrt-sysupgrade\.bin and restart the router now\? The settings are kept\./);
			assert.equal(r.files.upgrades.length, 0);
			asked[0].onYes();
			await t.until('Upgrading the firmware');
			assert.deepEqual(r.files.upgrades.map(u => [u.keep, u.force]), [[true, false]]);
			assert.match(t.frame(), /Don't power off or unplug the router/);
		} finally {
			t.unmount();
		}
		void expired;
	});
});

test('Firmware: an image that failed the checks needs force, asked strongly first; a file that isn\'t there said', async () => {
	await scratch(async dir => {
		const r = filesRouter({ check: () => ({ valid: false, forceable: true, tests: [{ name: 'fwtool_signature', passed: true }, { name: 'fwtool_device_match', passed: false }] }) }, allowed);
		const { t, asked } = page('/firmware', r.ubus);
		try {
			await t.until('Firmware image');
			await typeInto(t, /Firmware image/, join(dir, 'nope.bin'));
			await t.until(/Couldn't upload the image: There's no .*nope\.bin/);
			const img = join(dir, 'x-sysupgrade.bin');
			await writeFile(img, Uint8Array.from({ length: 5000 }, (_, i) => i % 256));
			await typeInto(t, /Firmware image/, img);
			const f = await t.until(/failed the router's checks: Made for this device \(fwtool\)/);
			assert.match(f, /failed: Made for this device/);
			await downTo(t, /Force…/);
			await t.press(KEY.enter);
			await t.until(() => asked.length === 1);
			assert.ok(asked[0].strong);
			assert.match(asked[0].text, /^Flash an image that failed the router's checks\? These failed: fwtool_device_match/);
			asked[0].onYes();
			await t.until('Force is on');
		} finally {
			t.unmount();
		}
	});
});

// a page on its own with the shell's question (Ask: y and n typed, as
// the shell takes them; taking it back closes it)
function askingPage(path: string, ubus: ReturnType<typeof filesRouter>['ubus'], over: Parameters<typeof viewProps>[1] = {}) {
	const View = views[path];
	function Page() {
		const [q, setQ] = useState<Question>();
		const gate: KeyGate = { modal: !!q, captured: false };
		return (
			<Keys.Provider value={{ gate, capture: () => {}, ask: nq => {
				setQ(nq);
				return () => setQ(cur => (cur === nq ? undefined : cur));
			} }}>
				<Live.Provider value={new LiveGate()}>
					<View {...viewProps(ubus, { height: 30, width: 110, ...over })} />
				</Live.Provider>
				{q && <Ask question={q} width={110} maxRows={14} onDone={() => setQ(undefined)} />}
			</Keys.Provider>
		);
	}
	return { t: terminal(<Page />, { columns: 112, rows: 50 }) };
}

test('Firmware: with another router\'s settings backup, the flash question says the warning first; n flashes nothing, y flashes what was asked', async () => {
	await scratch(async dir => {
		const settings = { hostname: 'other', macs: [], devices: ['eth9'], radios: [], lan: '192.168.42.1' };
		const r = filesRouter({ firmwareInfo: { packages: true, rom: true }, configCheck: () => ({ outside: [{ path: 'root/notes', exists: false }], settings }) }, allowed);
		const { t } = askingPage('/firmware', r.ubus);
		try {
			await t.until('Firmware image');
			const img = join(dir, 'openwrt-sysupgrade.bin');
			await writeFile(img, Uint8Array.from({ length: 5000 }, (_, i) => i % 256));
			await typeInto(t, /Firmware image/, img);
			await t.until(/it passed the router's checks/);
			await downTo(t, /Use a settings backup/);
			await t.press(KEY.enter);
			await t.until(/Use a settings backup\s+\[x\]/);
			const cfg = join(dir, 'backup-other.tar.gz');
			await writeFile(cfg, gzBytes(600));
			await typeInto(t, /Settings backup\s/, cfg);
			await t.until(/Its network settings use eth9/);
			await typeInto(t, /Router's name/, 'router');
			await downTo(t, /\[ Upgrade… \]/);
			await t.press(KEY.enter);
			let f = await t.until(/y Flash and restart · n cancel/);
			assert.match(f.replace(/[│╭╮╰╯─]/g, '').replace(/\s+/g, ' '), /Flash openwrt-sysupgrade\.bin and restart the router now\? Its network settings use eth9.*nothing adapted to this router/);
			// n: nothing flashed
			await t.press('n');
			await t.until(f => !f.includes('n cancel'));
			assert.equal(r.files.upgrades.length, 0);
			// y (once it has been up a moment): flashed as asked
			await downTo(t, /\[ Upgrade… \]/);
			await t.press(KEY.enter);
			await t.until('n cancel');
			await new Promise(res => setTimeout(res, 700));
			await t.press('y');
			f = await t.until('Upgrading the firmware');
			assert.deepEqual(r.files.upgrades.map(u => [u.keep, typeof u.config, u.outside]), [[false, 'string', ['root/notes']]]);
			assert.match(f.replace(/\s+/g, ' '), /settings backup's settings at http:\/\/192\.168\.42\.1\/, and sewr watches for it there/);
		} finally {
			t.unmount();
		}
	});
});

// owut-sewr's check and upgrade, and the job it runs (sewr-packages job): what's set
function owutRouter(check: object, output: () => string) {
	const id = 'c'.repeat(32);
	const st = { started: undefined as string | undefined };
	const job = () => (st.started ? { id, action: 'owut_upgrade', name: st.started, started: 1, running: true } : null);
	const r = filesRouter({}, {
		...allowed,
		'owut-sewr.status': { result: [0, { enabled: true, setting: 'on', installed: '25.12.5', newest: '25.12.6', checked: '3 h ago', ...check }] },
		'owut-sewr.upgrade': (p: any) => {
			st.started = p.version;
			return { result: [0, { started: true, job: job(), now: 2 }] };
		},
		'sewr-packages.job': () => {
			const o = st.started ? output() : '';
			return { result: [0, { job: job(), output: o, offset: 0, next: o.length, size: o.length, generation: 0, now: 2 }] };
		},
	});
	return { ...r, st };
}

test('Firmware with sewr-app-owut: the newer release offered, asked strongly; owut\'s job followed (Stop asked), then the wait once it hands the image over', async () => {
	let out = '$ owut upgrade -v -V 25.12.6\nStatus:   queued - 2 ahead of you\n';
	const r = owutRouter({ blocked: false }, () => out);
	const { t, asked } = page('/firmware', r.ubus);
	try {
		let f = await t.until(/25\.12\.6 is available \(25\.12\.5 runs now\) \(checked 3 h ago\)/);
		assert.match(f, /Upgrade by owut/);
		assert.match(f, /Release notes: https:\/\/openwrt\.org\/releases\/25\.12\/notes-25\.12\.6/);
		await downTo(t, /Upgrade to 25\.12\.6…/);
		await t.press(KEY.enter);
		await t.until(() => asked.length === 1);
		assert.ok(asked[0].strong);
		assert.equal(asked[0].yes, 'Upgrade and restart');
		assert.match(asked[0].text, /^Upgrade the firmware to 25\.12\.6 with owut and restart the router\?/);
		assert.equal(r.st.started, undefined, 'nothing started before Yes');
		asked[0].onYes();
		await t.until(/Upgrading the firmware to 25\.12\.6 \(owut\)/);
		assert.equal(r.st.started, '25.12.6');
		await t.until(/Status:\s+queued - 2 ahead of you/);
		await downTo(t, /Stop…/);
		await t.press(KEY.enter);
		await t.until(() => asked.length === 2);
		assert.ok(asked[1].strong);
		assert.match(asked[1].text, /^Stop the firmware upgrade now\?/);
		// not stopped: owut checks the image and hands it over, and the page waits
		out += 'Image saved : /tmp/firmware.bin\n  Checks complete, image is valid.\n';
		f = await t.until(/Don't power off or unplug the router/);
		assert.match(f.replace(/\s+/g, ' '), /owut built the image with the packages installed here/);
		assert.equal(r.calls.includes('sewr-firmware.upgrade'), false, 'sewr-firmware flashed nothing');
	} finally {
		t.unmount();
	}
});

test('Firmware with sewr-app-owut: an upgrade owut\'s checks would block isn\'t offered, its reasons are; without sewr-app-owut, nothing of it', async () => {
	const r = owutRouter({ blocked: true, missing: 'owut uhttpd' }, () => '');
	const { t } = page('/firmware', r.ubus);
	try {
		const f = await t.until(/owut's checks would block the upgrade/);
		assert.match(f.replace(/\s+/g, ' '), /2 installed packages have no build in it: owut, uhttpd\./);
		assert.doesNotMatch(f, /Upgrade to 25\.12\.6/);
	} finally {
		t.unmount();
	}
	// root's session may call anything: owut-sewr not there says nothing
	const none = filesRouter({}, allowed);
	const p = page('/firmware', none.ubus);
	try {
		await p.t.until('Firmware image');
		await new Promise(res => setTimeout(res, 30));
		assert.ok(none.calls.includes('owut-sewr.status'), 'asked');
		assert.doesNotMatch(p.t.frame(), /owut|firmware check/);
	} finally {
		p.t.unmount();
	}
});

// --- pages other packages add

// written as one page (core's test helper v2 makes it format 2)
const pluginPage = {
	id: 'demo', title: 'Demo',
	intro: 'A page from another package.',
	sources: { info: { object: 'system', method: 'info', parse: { as: 'json' } } },
	actions: { go: { label: 'Run now', confirm: 'Run the demo now?', call: { object: 'file', method: 'exec', params: { command: '/usr/bin/demo', params: ['run'] } }, done: 'Started' } },
	blocks: [
		{ type: 'values', title: 'Status', source: 'info', items: [{ label: 'Uptime', field: 'uptime', format: 'seconds' }] },
		{ type: 'actions', actions: ['go'] },
	],
};
const pluginDef = JSON.stringify(v2(pluginPage));
// the router's list of definitions (sewr-ext list)
const listed = (...files: [string, string][]) => ({ result: [0, { files: files.map(([name, text], i) => ({ name, key: `1:${i}`, text })), version: 'dev' }] });

test('plugin pages: the router\'s listed in a group of their own; a page\'s values and its button, asked first', async () => {
	const runs: unknown[] = [];
	const r = uciRouter(Date.now, {});
	r.override = c => {
		const key = `${c.object}.${c.method}`;
		if (key === 'session.access') return { result: [0, { access: true }] };
		if (key === 'system.board') return { result: [0, board] };
		if (key === 'system.info') return { result: [0, info] };
		if (key === 'sewr-ext.list') return listed(['demo.json', pluginDef], ['bad.json', '{']);
		if (key === 'file.exec') return (runs.push(c.params), { result: [0, { code: 0 }] });
		return undefined;
	};
	const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 110, rows: 44 });
	try {
		await t.until(/Status\s+Network\s+System\s+Plugins/);
		// Plugins is there from the start, for sewr's own settings: the router's page once it's listed
		await t.press(KEY.backTab);
		await t.until(/1 Demo\s+2 sewr/);
		await t.press('1');
		let f = await t.until('A page from another package.');
		assert.match(f, /1 Demo/);
		assert.match(f, /Uptime\s+724636s/);
		await downTo(t, /Run now/);
		await t.press(KEY.enter);
		f = await t.until('Run the demo now?');
		assert.equal(runs.length, 0);
		await new Promise(res => setTimeout(res, 700)); // y counts once the question has been seen a moment
		await t.press('y');
		await t.until('Started');
		assert.equal(runs.length, 1);
		// a refused definition is said in the list of pages
		await t.press('g');
		f = await t.until('was refused');
		assert.match(f.replace(/\s+/g, ' '), /ext\.d\/bad\.json was refused/);
	} finally {
		t.unmount();
	}
});

test('plugin pages: the notices say what the router\'s sewr is to this terminal: too old, without extensions, or the account may not list them', async () => {
	const run = async (reply: (c: { params: any }) => object | undefined, mayList = true) => {
		const r = uciRouter(Date.now, {});
		r.override = c => {
			const key = `${c.object}.${c.method}`;
			if (key === 'session.access') return { result: [0, { access: mayList || c.params.object !== 'sewr-ext' }] };
			if (key === 'system.board') return { result: [0, board] };
			if (key === 'sewr-ext.list') return reply(c);
			return undefined;
		};
		const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };
		const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 160, rows: 44 });
		try {
			await t.until(/Status\s+Network\s+System/);
			await new Promise(res => setTimeout(res, 50));
			// (the notices' list: info ones only count, in the keys line)
			await t.press('!');
			await t.until('esc back');
			await new Promise(res => setTimeout(res, 50));
			return t.frame().replace(/\s+/g, ' ');
		} finally {
			t.unmount();
		}
	};
	// the floor is sewr-web's SEWR_DEPENDS, what's newer is past packages/sewr/Makefile's version
	assert.match(await run(() => ({ result: [0, { files: [], version: '0.0.9-r1' }] })), new RegExp(`The router's sewr \\(0\\.0\\.9-r1\\) is older than this terminal needs \\(${sewrFloor().replace(/\./g, '\\.')} or later\\)`));
	// (newer: a later minor while sewr is 0.x, else a later major)
	const [major, minor] = sewrVersion().split('.').map(Number);
	const newer = major === 0 ? `0.${minor + 1}.0-r1` : `${major + 1}.0.0-r1`;
	assert.match(await run(() => ({ result: [0, { files: [], version: newer }] })), /newer than this terminal knows/);
	assert.doesNotMatch(await run(() => ({ result: [0, { files: [], version: `${sewrFloor()}-r1` }] })), /router's sewr/);
	const fine = await run(() => ({ result: [0, { files: [], version: 'dev' }] }));
	assert.doesNotMatch(fine, /router's sewr/);
	assert.match(await run(() => undefined), /has no extensions/);
	assert.match(await run(() => undefined, false), /may not list the pages other packages add/);
	// allowed by the answers, refused by rpcd (status 6): not "no extensions"
	const refused = await run(() => ({ result: [6] }));
	assert.match(refused, /may not list the pages other packages add/);
	assert.doesNotMatch(refused, /has no extensions/);
});

// --- the bar

test('the bar: http sent to https said with the router\'s https address, not sewr\'s port for http', async () => {
	const r = uciRouter(Date.now, { uhttpd: [{ '.anonymous': false, '.type': 'uhttpd', '.name': 'main', redirect_https: '0' }] });
	r.override = c => (c.object === 'session' && c.method === 'access' ? { result: [0, { access: true }] }
		: c.object === 'system' && c.method === 'board' ? { result: [0, board] } : undefined);
	r.staged.push(['uhttpd', 'set', 'main', 'redirect_https', '1'] as never);
	const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };
	// wide: the bar's note on one line, not cut
	const t = terminal(<Shell ubus={r.ubus} origin="http://192.0.2.1:8080" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 300, rows: 44 });
	try {
		const f = (await t.until(/within \d+ s/)).replace(/\s+/g, ' ');
		assert.match(f, /Start sewr with https:\/\/192\.0\.2\.1 \(-k for the router's own certificate\) and sign in there within \d+ s/);
		assert.doesNotMatch(f, /:8080/);
	} finally {
		t.unmount();
	}
});

// --- from the review

test('local files: a replaced backup is its owner\'s only; a write that fails leaves the file that was there, and nothing besides', async () => {
	await scratch(async dir => {
		const p = join(dir, 'b.tar.gz');
		await writeFile(p, gzBytes(300), { mode: 0o644 });
		await saveFile(p, gzBytes(50), true);
		assert.equal((await stat(p)).mode & 0o777, 0o600);
		assert.equal((await stat(p)).size, 50);
		const before = hash(new Uint8Array(await readFile(p)));
		// the disk fills half way through
		const failing = async (h: { write: (b: Uint8Array) => Promise<unknown> }, b: Uint8Array) => {
			await h.write(b.subarray(0, 10));
			throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
		};
		await assert.rejects(saveFile(p, gzBytes(500), true, { write: failing }), /No room left/);
		assert.ok(hash(new Uint8Array(await readFile(p))) === before, 'the old backup as it was');
		assert.deepEqual(await readdir(dir), ['b.tar.gz']);
		await assert.rejects(saveFile(join(dir, 'new.tar.gz'), gzBytes(500), false, { write: failing }), /No room left/);
		assert.deepEqual(await readdir(dir), ['b.tar.gz'], 'no part of a new one left');
	});
});

test('local files: where hard links don\'t work (vfat, some network mounts) the backup is copied in instead; a replaced symlink stays a link', async () => {
	await scratch(async dir => {
		for (const code of ['EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EMLINK']) {
			const p = join(dir, `b-${code}.tar.gz`);
			const noLinks = async () => {
				throw Object.assign(new Error('link'), { code });
			};
			await saveFile(p, gzBytes(700), false, { link: noLinks });
			assert.ok(hash(new Uint8Array(await readFile(p))) === hash(gzBytes(700)), `${code}: the backup`);
			assert.equal((await stat(p)).mode & 0o777, 0o600);
			// still not over a file that's there
			await assert.rejects(saveFile(p, gzBytes(10), false, { link: noLinks }), /is there already/);
			assert.equal((await stat(p)).size, 700);
		}
		assert.deepEqual((await readdir(dir)).filter(f => f.endsWith('.part')), [], 'no temporary file left');
		// the copy fails half way (the disk full): no part of it left at the path
		const noLinks = async () => {
			throw Object.assign(new Error('link'), { code: 'EPERM' });
		};
		const halfCopy = async (h: { write: (b: Uint8Array) => Promise<unknown> }, b: Uint8Array) => {
			await h.write(b.subarray(0, 100));
			throw Object.assign(new Error('no space'), { code: 'ENOSPC' });
		};
		const before = await readdir(dir);
		await assert.rejects(saveFile(join(dir, 'full.tar.gz'), gzBytes(700), false, { link: noLinks, copy: halfCopy }), /No room left/);
		assert.deepEqual(await readdir(dir), before, 'nothing left of it');
		// failing before its file was made (out of file handles), another's
		// file that came there meanwhile stays
		const theirs = join(dir, 'theirs.tar.gz');
		const othersFirst = async (path: string): Promise<never> => {
			await writeFile(path, 'theirs');
			throw Object.assign(new Error('too many open files'), { code: 'EMFILE' });
		};
		await assert.rejects(saveFile(theirs, gzBytes(700), false, { link: noLinks, create: othersFirst }));
		assert.equal(await readFile(theirs, 'utf8'), 'theirs');
		assert.deepEqual((await readdir(dir)).filter(f => f.endsWith('.part')), [], 'no temporary file left');

		const real = join(dir, 'real.tar.gz');
		const ln = join(dir, 'latest.tar.gz');
		await writeFile(real, gzBytes(20), { mode: 0o644 });
		await symlink(real, ln);
		await saveFile(ln, gzBytes(900), true);
		assert.ok((await lstat(ln)).isSymbolicLink(), 'the link stays a link');
		assert.equal((await stat(real)).size, 900);
		assert.equal((await stat(real)).mode & 0o777, 0o600);

		// a link to a file not there (yet): in the way, asked; then the file where it points
		const gone = join(dir, 'gone.tar.gz');
		const dangling = join(dir, 'dangling.tar.gz');
		await symlink('gone.tar.gz', dangling);
		assert.equal(await pathKind(dangling), 'file');
		await saveFile(dangling, gzBytes(300), true);
		assert.ok((await lstat(dangling)).isSymbolicLink(), 'the dangling link stays a link');
		assert.equal((await stat(gone)).size, 300);
		assert.equal((await stat(gone)).mode & 0o777, 0o600);
	});
});

test('Backup: a directory as the place to save says so, nothing asked or made', async () => {
	await scratch(async dir => {
		const r = filesRouter({}, allowed);
		const { t, asked } = page('/backup', r.ubus);
		try {
			await t.until('Save to');
			await typeInto(t, /Save to/, dir);
			await t.until(`${dir} is a directory`);
			assert.equal(asked.length, 0);
			assert.equal(r.calls.includes('sewr-backup.backup'), false);
		} finally {
			t.unmount();
		}
	});
});

test('Firmware: an image chosen as the page goes isn\'t uploaded', async () => {
	await scratch(async dir => {
		const r = filesRouter({}, allowed);
		const { t } = page('/firmware', r.ubus);
		const img = join(dir, 'a-sysupgrade.bin');
		await writeFile(img, Uint8Array.from({ length: 3000 }, (_, i) => i % 256));
		await t.until('Firmware image');
		await downTo(t, /Firmware image/);
		await t.press(KEY.enter, CTRL_U, img);
		// Enter, and the page goes while the file is looked at
		const typed = t.burst(KEY.enter);
		t.unmount();
		await typed;
		await new Promise(res => setTimeout(res, 100));
		assert.equal(r.calls.includes('sewr-firmware.upload'), false);
		assert.equal(r.files.image, undefined);
	});
});

// the shell on a page of the System group (n: its number), each request
// of an upload's after the first held until let go (held: how many wait)
async function heldUploads(r: ReturnType<typeof filesRouter>, method: string, n: string, onQuit: () => void) {
	let release = () => {};
	const gate = { held: 0, go: () => release() };
	const wait = new Promise<void>(res => (release = res));
	const fetch = async (url: string, init: RequestInit) => {
		const body = JSON.parse(init.body as string);
		if ([body].flat().some((c: any) => `${c.params[1]}.${c.params[2]}` === method && c.params[3].offset)) {
			gate.held++;
			await wait;
		}
		return r.fetch(url, init);
	};
	const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };
	const t = terminal(<Shell ubus={new Ubus({ url: '/ubus', fetch })} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={onQuit} />, { columns: 110, rows: 44 });
	await t.until(/Status\s+Network\s+System/);
	await t.press(KEY.tab, KEY.tab, n);
	return { t, gate };
}

test('quitting while an image is uploaded asks first; then the upload stops and its part is removed before signing out', async () => {
	await scratch(async dir => {
		const r = filesRouter({}, allowed);
		const discardedAtQuit: string[][] = [];
		const { t, gate } = await heldUploads(r, 'sewr-firmware.upload', '6', () => void discardedAtQuit.push([...r.files.discarded]));
		try {
			const img = join(dir, 'a-sysupgrade.bin');
			await writeFile(img, Uint8Array.from({ length: UPLOAD_CHUNK * 3 }, (_, i) => i % 256));
			await t.until('Firmware image');
			await typeInto(t, /Firmware image/, img);
			await t.until(() => gate.held > 0);
			await t.press('q');
			const f = await t.until('Quit sewr?');
			assert.match(f.replace(/\s+/g, ' '), /Quit sewr\? A firmware image is being uploaded: quitting stops it\./);
			await new Promise(res => setTimeout(res, 700)); // y counts once the question has been seen a moment
			await t.press('y');
			await t.until('Signing out');
			assert.equal(discardedAtQuit.length, 0, 'not signed out while the upload waits');
			gate.go();
			await t.until(() => discardedAtQuit.length === 1);
			assert.deepEqual(discardedAtQuit[0], ['f1'], 'the router\'s part removed first');
			assert.equal(r.files.image, undefined);
		} finally {
			t.unmount();
		}
	});
});

test('quitting while a backup to restore is uploaded, changes staged, asks naming both; then its part is removed before signing out', async () => {
	await scratch(async dir => {
		const r = filesRouter({}, { ...allowed, 'uci.changes': { result: [0, { changes: { system: [['set', 'cfg01e48a', 'hostname', 'x']] } }] } });
		const discardedAtQuit: string[][] = [];
		const { t, gate } = await heldUploads(r, 'sewr-backup.upload', '5', () => void discardedAtQuit.push([...r.files.discarded]));
		try {
			const file = join(dir, 'b.tar.gz');
			await writeFile(file, gzBytes(200_000));
			await t.until('Backup file');
			await typeInto(t, /Backup file/, file);
			await t.until(() => gate.held > 0);
			await t.press('q');
			const f = await t.until('Quit sewr?');
			assert.match(f.replace(/[│─]/g, '').replace(/\s+/g, ' '), /Quit sewr\? Signing out drops 1 unapplied change\. A backup to restore is being uploaded: quitting stops it\./);
			await new Promise(res => setTimeout(res, 700));
			await t.press('y');
			await t.until('Signing out');
			gate.go();
			await t.until(() => discardedAtQuit.length === 1);
			assert.deepEqual(discardedAtQuit[0], ['u1']);
			assert.equal(r.files.uploads.size, 0);
		} finally {
			t.unmount();
		}
	});
});

test('quitting while a backup is downloaded asks first; it isn\'t saved once the download ends', async () => {
	await scratch(async dir => {
		const r = filesRouter({}, allowed);
		let quit = 0;
		const { t, gate } = await heldUploads(r, 'sewr-backup.backup_read', '5', () => void quit++);
		try {
			const to = join(dir, 'router.tar.gz');
			await t.until('Save to');
			await typeInto(t, /Save to/, to);
			await t.until(() => gate.held > 0);
			await t.until('Downloading');
			await t.press('q');
			const f = await t.until('Quit sewr?');
			assert.match(f.replace(/\s+/g, ' '), /A backup is being saved: quitting stops it\./);
			await new Promise(res => setTimeout(res, 700));
			await t.press('y');
			await t.until(() => quit === 1);
			gate.go();
			await new Promise(res => setTimeout(res, 200));
			assert.deepEqual(await readdir(dir), [], 'nothing written');
		} finally {
			t.unmount();
		}
	});
});

test('Firmware: another path typed takes the checked image away (and its Upgrade)', async () => {
	await scratch(async dir => {
		const r = filesRouter({}, allowed);
		const { t } = page('/firmware', r.ubus);
		try {
			await t.until('Firmware image');
			const img = join(dir, 'a-sysupgrade.bin');
			await writeFile(img, Uint8Array.from({ length: 3000 }, (_, i) => i % 256));
			await typeInto(t, /Firmware image/, img);
			await t.until(/it passed the router's checks/);
			// typed, not sent: Tab leaves the field
			await downTo(t, /Firmware image/, true);
			await t.press(KEY.enter, CTRL_U, join(dir, 'b-sysupgrade.bin'), KEY.tab);
			await t.until(f => !/it passed the router's checks/.test(f) && !/Upgrade…/.test(f));
			await t.until(() => r.files.image === undefined);
		} finally {
			t.unmount();
		}
	});
});

test('chart rows: a span of days says where it starts as a date, not in minutes', () => {
	const end = 1_800_000_000;
	const chart = {
		series: [{ key: 'a', label: 'A', slot: 1, points: [[end - 6 * 86400, 1], [end, 2]] as [number, number][] }],
		end, span: 7 * 86400, domain: [0, 2] as [number, number], gap: 7 * 86400, format: (v: number) => String(v),
	};
	const t = terminal(<>{chartRows(chart, 60, 3, formatDay)}</>, { columns: 70, rows: 10 });
	try {
		const f = t.frame();
		assert.ok(f.includes(formatDay(end - 7 * 86400)), 'the start as a date');
		assert.doesNotMatch(f, /min/);
	} finally {
		t.unmount();
	}
});

test('plugin page: a first load the session\'s end cut short loads once signed in again', async () => {
	let deny = true;
	const r = router({
		'system.info': () => (deny ? denied : { result: [0, info] }),
		'file.exec': { result: [0, { code: 0 }] },
	});
	const parsed = parsePluginPage('demo.json', pluginDef);
	if (!parsed.ok) assert.fail(parsed.error);
	const live = new LiveGate();
	let expired = 0;
	const gate: KeyGate = { modal: false, captured: false };
	const t = terminal((
		<Keys.Provider value={{ gate, capture: () => {}, ask: () => () => {} }}>
			<Live.Provider value={live}>
				<PluginPageView {...viewProps(r.ubus, { onExpired: () => void expired++ })} page={parsed.page} answers={new Map(pluginPageChecks(parsed.page).map(c => [accessKey(c), true]))} />
			</Live.Provider>
		</Keys.Provider>
	), { columns: 100, rows: 30 });
	try {
		await t.until(() => expired === 1);
		await t.until('Loading…');
		deny = false;
		live.set(false);
		live.set(true);
		await t.until(/Uptime\s+724636s/);
	} finally {
		t.unmount();
	}
});

test('plugin pages: signed in again without the list allowed, they go', async () => {
	const r = uciRouter(Date.now, {});
	let listAllowed = true;
	const override = (c: { object: string; method: string; params: any }) => {
		const key = `${c.object}.${c.method}`;
		if (key === 'session.access') return { result: [0, { access: listAllowed || c.params.object !== 'sewr-ext' }] };
		if (key === 'session.login') return { result: [0, { ubus_rpc_session: ANONYMOUS_SID, expires: 3600 }] };
		if (key === 'system.board') return { result: [0, board] };
		if (key === 'system.info') return { result: [0, info] };
		if (key === 'sewr-ext.list') return listed(['demo.json', pluginDef]);
		return undefined;
	};
	r.override = override;
	const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 110, rows: 44 });
	try {
		await t.until(/Status\s+Network\s+System\s+Plugins/);
		await t.press(KEY.backTab);
		await t.until(/1 Demo\s+2 sewr/);
		await t.press('1');
		await t.until('A page from another package.');
		r.expired = true;
		await t.press('r');
		await t.until('Sign in again', 8000);
		r.expired = false;
		listAllowed = false;
		await new Promise(res => setTimeout(res, 50));
		await t.type('pw');
		await t.press(KEY.enter);
		await t.until(f => /Status\s+Network\s+System\s+Plugins/.test(f) && !/Sign in again/.test(f) && !/A page from another package/.test(f), 5000);
		// Plugins stays, with sewr's own settings alone
		if (!/1 sewr/.test(t.frame())) await t.press(KEY.backTab);
		assert.doesNotMatch(await t.until(/1 sewr/), /Demo/);
	} finally {
		t.unmount();
	}
});

test('plugin pages: in the group their definition names, by their order; numbered as listed there', async () => {
	const def = (id: string, title: string, more: object) => JSON.stringify(v2({ ...pluginPage, id, title, intro: `The ${title} page.`, ...more }));
	const r = uciRouter(Date.now, {});
	r.override = c => {
		const key = `${c.object}.${c.method}`;
		if (key === 'session.access') return { result: [0, { access: true }] };
		if (key === 'system.board') return { result: [0, board] };
		if (key === 'system.info') return { result: [0, info] };
		if (key === 'sewr-ext.list') return listed(['ddns.json', def('ddns', 'Dynamic DNS', { group: 'Services' })], ['traffic.json', def('traffic', 'Traffic', { group: 'Status', order: 0 })]);
		return undefined;
	};
	const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 110, rows: 44 });
	try {
		let f = await t.until(/Status\s+Network\s+System\s+Services\s+Plugins/);
		// Traffic before the Overview: 1 opens it
		assert.match(f, /1 Traffic\s+2 Overview/);
		await t.press('1');
		await t.until('The Traffic page.');
		// neither is in Plugins, the last group: only sewr's own settings
		await t.press(KEY.backTab);
		f = await t.until(/1 sewr/);
		assert.doesNotMatch(f, /Traffic|Dynamic DNS/);
		// the one before it, Services, is Dynamic DNS's
		await t.press(KEY.backTab);
		f = await t.until('The Dynamic DNS page.');
		assert.match(f, /1 Dynamic DNS/);
	} finally {
		t.unmount();
	}
});

test('plugin page: a secret field in its form is masked, as the settings pages mask one', async () => {
	const def = JSON.stringify({
		...pluginPage, actions: undefined, blocks: [{ type: 'form' }],
		form: { config: 'demo', sections: [{ title: 'Account', section: 'main', fields: [
			{ option: 'username', label: 'Username', type: 'text' },
			{ option: 'password', label: 'Password', type: 'text', secret: true },
		] }] },
	});
	const parsed = parsePluginPage('demo.json', def);
	if (!parsed.ok) assert.fail(parsed.error);
	const r = uciRouter(Date.now, { demo: [{ '.name': 'main', '.type': 'demo', '.anonymous': false, username: 'alice', password: 's3cret-token' }] as any });
	const gate: KeyGate = { modal: false, captured: false };
	const t = terminal((
		<Keys.Provider value={{ gate, capture: () => {}, ask: () => () => {} }}>
			<Live.Provider value={new LiveGate()}>
				<PluginPageView {...viewProps(r.ubus)} page={parsed.page} answers={new Map(pluginPageChecks(parsed.page).map(c => [accessKey(c), true]))} />
			</Live.Provider>
		</Keys.Provider>
	), { columns: 100, rows: 30 });
	try {
		await t.until(/Username\s+alice/);
		await t.until(/Password\s+•+/);
		assert.ok(!t.frame().includes('s3cret'), t.frame());
	} finally {
		t.unmount();
	}
});
