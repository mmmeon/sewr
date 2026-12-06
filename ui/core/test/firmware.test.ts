import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { discardBackupUpload, uploadBackup } from '../src/backup.ts';
import {
	checkFirmware, choiceError, ConfigOutsideError, ConfigRecheckError, discardFirmware, expectedHash, FirmwareError, imageError, imageNameHint, loadFirmwareInfo, loadUpgradeStatus, sha256Hex, startUpgrade, upgradeOptions, UpgradeRefused, uploadFirmware, waitState,
} from '../src/firmware.ts';
import { firmwareError } from '../src/firmware-common.ts';
import { checkConfig, configError, discardConfig, OTHER_ROUTER_NOTE, settingsNotes, uploadConfig } from '../src/firmware-config.ts';
import { UbusError, UPLOAD_CHUNK } from '../src/client.ts';
import { fromBase64, toHex } from '../src/sha256.ts';
import { denied, endpoint } from './router.ts';

// info's and upload_info's replies in one (an endpoint answers both alike)
const info = {
	now: 1700000000, hostname: 'router', supported: true, mem_available: 60 * 1048576, reserve: 12 * 1048576, max: 128 * 1048576, chunk: UPLOAD_CHUNK, idle: 600, upgrading: false,
};
const verdict = {
	size: 100, sha256: 'a'.repeat(64), md5: 'b'.repeat(32), valid: true, forceable: true, allow_backup: true,
	tests: [{ name: 'fwtool_signature', passed: true }, { name: 'fwtool_device_match', passed: true }], messages: '',
};
const check = (over: object = {}) => checkFirmware(endpoint(() => ({ result: [0, { ...verdict, ...over }] })).ubus, 'u1');

test('info: what the router says, with its own upload', async () => {
	const i = await loadFirmwareInfo(endpoint(() => ({ result: [0, { ...info, upload: { id: 'u1', received: 10, size: 20, checked: false } }] })).ubus);
	assert.equal(i.hostname, 'router');
	assert.equal(i.memAvailable, 60 * 1048576);
	assert.equal(i.chunk, UPLOAD_CHUNK);
	assert.equal(i.now, 1700000000); // the router's clock
	assert.deepEqual(i.upload, { id: 'u1', received: 10, size: 20, checked: false });
	assert.equal(i.otherUpload, false);
	// the router's from info, the upload's from upload_info
	const split = await loadFirmwareInfo(endpoint(({ method }) => ({ result: [0, method === 'info' ? { hostname: 'r', supported: true, upgrading: false } : { max: 5, chunk: 4096, reserve: 1 }] })).ubus);
	assert.deepEqual([split.hostname, split.supported, split.max, split.chunk], ['r', true, 5, 4096]);
	const none = await loadFirmwareInfo(endpoint(() => ({ result: [0, { hostname: 'r' }] })).ubus);
	assert.equal(none.supported, false);
	assert.equal(none.memAvailable, undefined);
});

test('image: refused before sending: empty, over the limit, more than the RAM the router has free', async () => {
	const i = await loadFirmwareInfo(endpoint(() => ({ result: [0, info] })).ubus);
	assert.match(imageError(0, i)!, /empty/);
	assert.match(imageError(129 * 1048576, i)!, /at most 128 MiB/);
	// 60 MiB available, 12 MiB to keep: 48 MiB fit
	assert.equal(imageError(48 * 1048576, i), undefined);
	assert.match(imageError(48 * 1048576 + 1, i)!, /RAM.*48\.0 MiB/);
	assert.equal(imageError(10 * 1048576), undefined);
});

test('image: the RAM of the image an upload replaces counts as free, this session\'s or another\'s; one of a size not known leaves it to the router', async () => {
	// 60 MiB available with this session's 20 MiB image in /tmp: the router
	// drops it first, so 68 MiB fit
	const mine = await loadFirmwareInfo(endpoint(() => ({ result: [0, { ...info, upload: { id: 'u1', received: 20 * 1048576, size: 20 * 1048576, checked: true } }] })).ubus);
	assert.equal(imageError(68 * 1048576, mine), undefined);
	assert.match(imageError(68 * 1048576 + 1, mine)!, /RAM.*68\.0 MiB/);
	const other = await loadFirmwareInfo(endpoint(() => ({ result: [0, { ...info, other_upload: { received: 20 * 1048576 } }] })).ubus);
	assert.equal(imageError(68 * 1048576, other), undefined);
	assert.match(imageError(68 * 1048576 + 1, other)!, /RAM.*68\.0 MiB/);
	// there is one, its size not said
	const unknown = await loadFirmwareInfo(endpoint(() => ({ result: [0, { ...info, other_upload: {} }] })).ubus);
	assert.equal(imageError(100 * 1048576, unknown), undefined);
	assert.match(imageError(129 * 1048576, unknown)!, /at most 128 MiB/);
});

test('image: names that look like the wrong kind of image', () => {
	assert.match(imageNameHint('openwrt-25.12.5-ath79-generic-tplink_archer-a7-v5-squashfs-factory.bin')!, /factory/);
	assert.match(imageNameHint('openwrt-x86-64-generic-initramfs-kernel.bin')!, /initramfs/);
	assert.match(imageNameHint('backup-router-2026-10-12.tar.gz')!, /backup/);
	assert.equal(imageNameHint('openwrt-25.12.5-ath79-generic-tplink_archer-a7-v5-squashfs-sysupgrade.bin'), undefined);
	assert.equal(imageNameHint('openwrt-25.12.5-x86-64-generic-squashfs-combined-efi.img.gz'), undefined);
});

test('upload: chunks, the whole size with the first, the id carried; cancelled between chunks', async () => {
	const bytes = Uint8Array.from({ length: UPLOAD_CHUNK * 2 + 7 }, (_, i) => i % 253);
	let size = 0;
	const r = endpoint(({ method, params }) => {
		if (method === 'upload_info') return { result: [0, info] };
		assert.equal(method, 'upload');
		assert.equal(params.offset, size);
		if (params.offset === 0) assert.equal(params.size, bytes.length);
		else {
			assert.equal(params.id, 'u1');
			assert.equal(params.size, undefined);
		}
		size += fromBase64(params.data)!.length;
		return { result: [0, { id: 'u1', received: size, max: info.max }] };
	});
	const seen: number[] = [];
	assert.equal(await uploadFirmware(r.ubus, bytes, { progress: n => seen.push(n) }), 'u1');
	assert.deepEqual(seen, [UPLOAD_CHUNK, UPLOAD_CHUNK * 2, bytes.length]);
	for (const body of r.bodies) assert.ok(JSON.stringify(body).length < 60_000);

	const stop = new AbortController();
	size = 0;
	await assert.rejects(uploadFirmware(r.ubus, bytes, { progress: () => stop.abort(), signal: stop.signal }), /cancelled/i);
	assert.equal(size, UPLOAD_CHUNK);
});

test('upload: the router\'s refusals said', async () => {
	const up = (reply: object) => uploadFirmware(endpoint(() => reply).ubus, new Uint8Array(10));
	await assert.rejects(up({ result: [0, { refused: 'no_room', needed: 30 * 1048576, available: 35 * 1048576, reserve: 12 * 1048576 }] }), /RAM.*35\.0 MiB free.*30\.0 MiB/);
	await assert.rejects(up({ result: [0, { refused: 'too_big', max: 134217728 }] }), /at most 128 MiB/);
	await assert.rejects(up({ result: [0, { refused: 'busy', what: 'command' }] }), /busy/);
	await assert.rejects(up({ result: [0, { refused: 'upgrading' }] }), /upgrade is under way/);
	await assert.rejects(up({ result: [4] }), /Another upload replaced/);
	await assert.rejects(up({ result: [9] }), /\/tmp full/);
	await assert.rejects(up({ result: [0, { id: 'u', received: 3 }] }), /didn't take/);
	// the old reply ({ id, size }) isn't a chunk taken
	await assert.rejects(up({ result: [0, { id: 'u', size: 10 }] }), /didn't take/);
	await assert.rejects(up(denied), (e: any) => e.accessDenied);
	await assert.rejects(uploadFirmware(endpoint(() => ({})).ubus, new Uint8Array()), /empty/);
});

test('check: the verdict, the tests that failed by name, the hashes', async () => {
	const c = await check({
		valid: false, messages: 'Device x not supported',
		tests: [{ name: 'fwtool_signature', passed: true }, { name: 'fwtool_device_match', passed: false }, { name: 'nand_check', passed: false }, { name: 7, passed: false }],
	});
	assert.equal(c.valid, false);
	assert.equal(c.allowBackup, true);
	assert.deepEqual(c.tests.filter(t => !t.passed).map(t => t.name), ['fwtool_device_match', 'nand_check']);
	assert.match(c.tests.find(t => t.name === 'fwtool_device_match')!.label, /this device/);
	assert.equal(c.tests.find(t => t.name === 'nand_check')!.label, 'nand_check');
	assert.equal(c.tests.length, 3); // an entry without a name left out
	// the old map isn't read as tests
	assert.equal((await check({ tests: { fwtool_signature: true } })).tests.length, 0);
	assert.equal(c.messages, 'Device x not supported');
	assert.equal(c.sha256, 'a'.repeat(64));
	await assert.rejects(checkFirmware(endpoint(() => ({ result: [0, { refused: 'incomplete', received: 5, size: 10 }] })).ubus, 'u1'), /incomplete \(5 of 10/);
	await assert.rejects(checkFirmware(endpoint(() => ({ result: [4] })).ubus, 'u1'), /upload the image again/);
	await assert.rejects(checkFirmware(endpoint(() => ({ result: [0, { refused: 'busy', what: 'command' }] })).ubus, 'u1'), /busy/);
	await assert.rejects(checkFirmware(endpoint(() => ({ result: [0, { refused: 'upgrading' }] })).ubus, 'u1'), /under way/);
	// a verdict without the booleans isn't one
	await assert.rejects(checkFirmware(endpoint(() => ({ result: [0, { size: 1 }] })).ubus, 'u1'), /didn't check/);
});

test('options: keep only where a backup is allowed; force only for an invalid image that can be forced', async () => {
	const none = { packages: false, unchanged: false, config: false };
	assert.deepEqual(upgradeOptions(await check()), { keep: true, force: false, blocked: false, ...none });
	assert.deepEqual(upgradeOptions(await check({ allow_backup: false })), { keep: false, force: false, blocked: false, ...none });
	assert.deepEqual(upgradeOptions(await check({ valid: false })), { keep: true, force: true, blocked: false, ...none });
	assert.deepEqual(upgradeOptions(await check({ valid: false, forceable: false })), { keep: true, force: false, blocked: true, ...none });

	assert.equal(choiceError(await check(), { keep: true, force: false }), undefined);
	assert.match(choiceError(await check({ allow_backup: false }), { keep: true, force: false })!, /settings can't be kept/);
	assert.match(choiceError(await check(), { keep: false, force: true })!, /isn't needed/);
	assert.match(choiceError(await check({ valid: false }), { keep: false, force: false })!, /failed the checks/);
	assert.equal(choiceError(await check({ valid: false }), { keep: false, force: true }), undefined);
	assert.match(choiceError(await check({ valid: false, forceable: false }), { keep: false, force: true })!, /can't be flashed/);
});

test('options: -k, -u and a settings backup where the router has what they need and the image takes a backup', async () => {
	const all = { packages: true, rom: true, config: { max: 2097152, otherUpload: false } };
	assert.deepEqual(upgradeOptions(await check(), all), { keep: true, force: false, blocked: false, packages: true, unchanged: true, config: true });
	assert.deepEqual(upgradeOptions(await check({ allow_backup: false }), all), { keep: false, force: false, blocked: false, packages: false, unchanged: false, config: false });
	assert.deepEqual(upgradeOptions(await check(), { packages: false, rom: false }), { keep: true, force: false, blocked: false, packages: false, unchanged: false, config: false });
	const c = await check();
	assert.equal(choiceError(c, { keep: true, force: false, packages: true, unchanged: true }, all), undefined);
	assert.match(choiceError(c, { keep: false, force: false, packages: true })!, /go with keeping the settings/);
	assert.match(choiceError(c, { keep: false, force: false, unchanged: true })!, /go with keeping the settings/);
	assert.match(choiceError(c, { keep: true, force: false, config: { id: 'c1', outside: [] } })!, /not both/);
	assert.equal(choiceError(c, { keep: false, force: false, config: { id: 'c1', outside: [] } }), undefined);
	assert.match(choiceError(await check({ allow_backup: false }), { keep: false, force: false, config: { id: 'c1', outside: [] } })!, /not a settings backup either/);
	assert.match(choiceError(c, { keep: true, force: false, packages: true }, { packages: false, rom: true })!, /no package database/);
	assert.match(choiceError(c, { keep: true, force: false, unchanged: true }, { packages: true, rom: false })!, /no \/rom/);
	const i = await loadFirmwareInfo(endpoint(({ method }) => ({ result: [0, method === 'info' ? { hostname: 'r', supported: true, upgrading: false, packages: true, rom: false } : { ...info, config: { max: 2097152, upload: { id: 'c1', received: 5, size: 5, checked: true } } }] })).ubus);
	assert.deepEqual([i.packages, i.rom, i.config], [true, false, { max: 2097152, upload: { id: 'c1', received: 5, size: 5, checked: true }, otherUpload: false }]);
	const old = await loadFirmwareInfo(endpoint(() => ({ result: [0, info] })).ubus);
	assert.deepEqual([old.packages, old.rom, old.config], [false, false, undefined], 'an older router: none of them');
});

test('upgrade: -k, -u and a settings backup sent as the router takes them; their refusals said', async () => {
	const c = await check();
	const r = endpoint(({ params }) => ({ result: [0, { started: true, keep: params.keep, force: false, config: !!params.config }] }));
	await startUpgrade(r.ubus, 'u1', 'router', c, { keep: true, force: false, packages: true, unchanged: true });
	assert.deepEqual(r.bodies[0][0].params[3], { id: 'u1', hostname: 'router', keep: true, force: false, packages: true, unchanged: true });
	assert.deepEqual(await startUpgrade(r.ubus, 'u1', 'router', c, { keep: false, force: false, config: { id: 'c1', outside: ['usr/bin/x'] } }), { answer: 'started', config: true });
	assert.deepEqual(r.bodies[1][0].params[3], { id: 'u1', hostname: 'router', keep: false, force: false, config: 'c1', outside: ['usr/bin/x'] });
	await startUpgrade(r.ubus, 'u1', 'router', c, { keep: false, force: false, config: { id: 'c1', outside: [] } });
	assert.deepEqual(r.bodies[2][0].params[3], { id: 'u1', hostname: 'router', keep: false, force: false, config: 'c1' }, 'no outside for a backup with none');
	const go = (reply: object, choice: object = { keep: false, force: false, config: { id: 'c1', outside: [] } }) => startUpgrade(endpoint(() => reply).ubus, 'u1', 'router', c, choice as any);
	await assert.rejects(go({ result: [0, { refused: 'no_packages' }] }, { keep: true, force: false, packages: true }), /no package database/);
	await assert.rejects(go({ result: [0, { refused: 'no_rom' }] }, { keep: true, force: false, unchanged: true }), /no \/rom/);
	await assert.rejects(go({ result: [0, { refused: 'config_gone' }] }), (e: unknown) => e instanceof ConfigRecheckError && /upload it again/.test((e as Error).message));
	await assert.rejects(go({ result: [0, { refused: 'config_unchecked' }] }), (e: unknown) => e instanceof ConfigRecheckError && /check it again/.test((e as Error).message));
	await assert.rejects(go({ result: [0, { refused: 'not_kept', paths: ['usr/bin/x'] }] }), (e: unknown) => e instanceof ConfigRecheckError && /no longer lists \/usr\/bin\/x/.test((e as Error).message));
	await assert.rejects(go({ result: [0, { refused: 'outside', paths: ['usr/bin/x', 'usr/bin/y'] }] }), (e: unknown) => e instanceof ConfigOutsideError && /it has 2: \/usr\/bin\/x and \/usr\/bin\/y/.test((e as Error).message));
	assert.deepEqual(await loadUpgradeStatus(endpoint(() => ({ result: [0, { upgrading: true, since: 5, keep: false, config: true, now: 9 }] })).ubus), { upgrading: true, keep: false, config: true, since: 5, now: 9 });
});

test('settings backup: refused before sending; uploaded apart from the image; checked, with what of it is another router\'s', async () => {
	const i = { reserve: 12 * 1048576, memAvailable: 16 * 1048576, config: { max: 2097152, otherUpload: false } };
	assert.match(configError(0)!, /empty/);
	assert.match(configError(2097153, i)!, /at most 2 MiB/);
	assert.match(configError(10, undefined, Uint8Array.of(0x50, 0x4b))!, /Not a \.tar\.gz/);
	// 16 MiB available, 12 kept, twice its size: 2 MiB fit, a byte more doesn't
	assert.equal(configError(2 * 1048576, i), undefined);
	assert.match(configError(2 * 1048576 + 1, { ...i, config: { max: 4194304, otherUpload: false } })!, /RAM.*sysupgrade copies it/);
	assert.equal(configError(2 * 1048576 + 1, { ...i, config: { max: 4194304, upload: { id: 'c', received: 1048576, size: 1048576, checked: false }, otherUpload: false } }), undefined, 'the one it replaces counts as free');

	const r = endpoint(({ method, params }) => {
		if (method === 'upload_info') return { result: [0, { ...info, config: { max: 2097152 } }] };
		if (method === 'config_upload') return { result: [0, { id: 'c1', received: params.offset + 2, max: 2097152 }] };
		if (method === 'check_config') return { result: [0, {
			size: 100, valid: true, files: [{ path: 'etc/config/network', type: 'file', size: 50 }], rejected: [], kept: [], outside: [{ path: 'usr/bin/x', exists: false }],
			settings: { hostname: 'other', board: 'tplink,archer-c7-v2', router_board: 'x86-generic', macs: [{ section: 'cfg01', mac: 'aa:bb:cc:dd:ee:01', here: false }, { section: 'wan', mac: '02:00:00:00:00:01', here: true }],
				devices: ['lan1', 'lan2'], switch: true, router_switch: false, radios: [{ section: 'radio0', path: 'platform/x', here: false }], lan: '192.168.9.1' },
		}] };
		if (method === 'discard_config') return { result: [0, { discarded: true }] };
		return undefined;
	});
	assert.equal(await uploadConfig(r.ubus, Uint8Array.of(0x1f, 0x8b)), 'c1');
	assert.ok(r.calls.includes('sewr-firmware.config_upload') && !r.calls.includes('sewr-firmware.upload'), 'its own method, never the image\'s');
	await assert.rejects(uploadConfig(r.ubus, Uint8Array.of(1, 2)), /Not a \.tar\.gz/);
	const cc = await checkConfig(r.ubus, 'c1');
	assert.equal(cc.valid, true);
	assert.deepEqual(cc.outside, [{ path: 'usr/bin/x', exists: false }]);
	assert.equal(cc.settings!.lan, '192.168.9.1');
	const notes = settingsNotes(cc.settings!, 'router').map(n => n.text);
	assert.deepEqual(notes, [
		'These are the settings of other, not of this router (router).',
		'It was made on a tplink,archer-c7-v2; this router is a x86-generic.',
		'It sets a MAC address this router hasn\'t (aa:bb:cc:dd:ee:01): if the router it came from still runs on the same network, the two lose each other\'s traffic.',
		'Its network settings use lan1 and lan2, which this router hasn\'t: what\'s on them stays down, and the LAN may not come up.',
		'It has switch (swconfig) settings, which this router doesn\'t use.',
		'Its radio isn\'t on this router (another device path): its Wi-Fi stays off until it\'s set up again.',
		'The router comes back at 192.168.9.1, the backup\'s LAN address.',
	]);
	assert.deepEqual(settingsNotes({ hostname: 'router', board: 'b', routerBoard: 'b', macs: [], devices: [], switch: false, routerSwitch: false, radios: [] }, 'router'), [], 'its own: nothing to say');
	assert.match(settingsNotes({ macs: [], devices: [], switch: false, routerSwitch: true, radios: [] }, 'r').map(n => n.text).join(' '), /doesn't say which hardware.*no switch \(swconfig\) settings/);
	assert.match(OTHER_ROUTER_NOTE(), /LuCI doesn't offer this/);
	const bad = await checkConfig(endpoint(() => ({ result: [0, { size: 10, valid: false, files: [], rejected: [{ path: '/x', why: 'absolute' }], kept: [], outside: [], settings: null }] })).ubus, 'c1');
	assert.equal(bad.settings, undefined);
	assert.equal(bad.rejected[0].code, 'absolute');
	await assert.rejects(checkConfig(endpoint(() => ({ result: [4] })).ubus, 'c1'), (e: unknown) => e instanceof ConfigRecheckError);
	await discardConfig(r.ubus, 'c1');
	await discardConfig(endpoint(() => ({ result: [4] })).ubus, 'c1');
});

test('upgrade: the name, keep and force sent; started; nothing sent for a choice the check rules out', async () => {
	const c = await check();
	const r = endpoint(({ params }) => (params.hostname === 'router' ? { result: [0, { started: true, keep: params.keep, force: params.force }] } : { result: [0, { refused: 'hostname' }] }));
	assert.deepEqual(await startUpgrade(r.ubus, 'u1', 'router', c, { keep: true, force: false }), { answer: 'started' });
	assert.deepEqual(r.bodies[0][0].params[3], { id: 'u1', hostname: 'router', keep: true, force: false });
	await assert.rejects(startUpgrade(r.ubus, 'u1', 'Router', c, { keep: true, force: false }), /isn't the router's name/);
	await assert.rejects(startUpgrade(r.ubus, 'u1', '', c, { keep: true, force: false }), /router's name/);
	// refused before asking: the router's check stays
	await assert.rejects(startUpgrade(r.ubus, 'u1', 'router', c, { keep: false, force: true }), (e: unknown) => e instanceof UpgradeRefused && e.why === 'choice' && /isn't needed/.test(e.message));
	await assert.rejects(startUpgrade(r.ubus, 'u1', 'router', await check({ allow_backup: false }), { keep: true, force: false }), /settings can't be kept/);
	assert.equal(r.calls.length, 2);
});

test('upgrade: the router\'s refusals said; no answer is unknown, not started', async () => {
	const c = await check();
	const go = (reply: object) => startUpgrade(endpoint(() => reply).ubus, 'u1', 'router', c, { keep: true, force: false });
	await assert.rejects(go({ result: [0, { refused: 'image_changed' }] }), /changed since it was checked/);
	await assert.rejects(go({ result: [0, { refused: 'unchecked' }] }), /check it again/);
	await assert.rejects(go({ result: [0, { refused: 'no_backup' }] }), /settings can't be kept/);
	await assert.rejects(go({ result: [0, { refused: 'force_refused' }] }), /force/i);
	// forceable says whether force would do (the router's word for it, not only the check's)
	await assert.rejects(go({ result: [0, { refused: 'invalid', forceable: false }] }), /failed the checks.*not even with force/);
	await assert.rejects(go({ result: [0, { refused: 'invalid', forceable: true }] }), /failed the checks.*only with force/);
	// the router's revalidation timed out: nothing flashed, said so (not "may be upgrading")
	await assert.rejects(go({ result: [0, { refused: 'timeout' }] }), /nothing was flashed/);
	await assert.rejects(go({ result: [0, { refused: 'busy', what: 'command' }] }), (e: unknown) => e instanceof UpgradeRefused && e.why === 'busy');
	await assert.rejects(go({ result: [0, { refused: 'hostname' }] }), (e: unknown) => e instanceof UpgradeRefused && e.why === 'name');
	// INVALID_ARGUMENT is a malformed call, not "that isn't the router's name" (AUDIT A-2)
	await assert.rejects(go({ result: [2] }), (e: unknown) => !(e instanceof UpgradeRefused) && !/router's name/.test((e as Error).message));
	await assert.rejects(go({ result: [0, { refused: 'later' }] }), /refused/);
	await assert.rejects(go({ result: [0, { started: false, failed: true, output: 'Image check failed.' }] }), /sysupgrade stopped.*Image check failed/);
	await assert.rejects(go({ result: [0, { refused: 'upgrading' }] }), /already under way/);
	await assert.rejects(go({ result: [8] }), /sysupgrade/);
	await assert.rejects(go({ result: [4] }), /upload the image again/);
	await assert.rejects(go(denied), (e: any) => e.accessDenied);
	assert.deepEqual(await go({ result: [7] }), { answer: 'unknown' });
	assert.deepEqual(await go({ result: [0, { started: true, keep: true, force: false, since: 1700, now: 1700 }] }), { answer: 'started', since: 1700, now: 1700 }, 'the attempt: when the router started it, by its clock');
	const down = endpoint(() => ({}));
	down.down = true;
	assert.deepEqual(await startUpgrade(down.ubus, 'u1', 'router', c, { keep: true, force: false }), { answer: 'unknown' });
});

test('status: upgrading, or how it failed', async () => {
	assert.deepEqual(await loadUpgradeStatus(endpoint(() => ({ result: [0, { upgrading: true, since: 5, keep: true, now: 9 }] })).ubus), { upgrading: true, keep: true, since: 5, now: 9 });
	assert.deepEqual(await loadUpgradeStatus(endpoint(() => ({ result: [0, { upgrading: false, failed: { code: 1, output: 'no space' } }] })).ubus),
		{ upgrading: false, failed: { code: 1, output: 'no space' } });
	// the attempt a failure was of: when it started
	assert.deepEqual(await loadUpgradeStatus(endpoint(() => ({ result: [0, { upgrading: false, now: 30, failed: { code: 1, output: 'x', since: 20 } }] })).ubus),
		{ upgrading: false, now: 30, failed: { code: 1, output: 'x', since: 20 } });
	assert.deepEqual(await loadUpgradeStatus(endpoint(() => ({ result: [0, {}] })).ubus), { upgrading: false });
});

test('discard: removed, or gone already', async () => {
	await discardFirmware(endpoint(() => ({ result: [0, { discarded: true }] })).ubus, 'u1');
	await discardFirmware(endpoint(() => ({ result: [4] })).ubus, 'u1');
	await assert.rejects(discardFirmware(endpoint(() => ({ result: [0, { refused: 'busy', what: 'command' }] })).ubus, 'u1'), /busy/);
});

test('hashes: of the file chosen, and one pasted from the download page', () => {
	assert.equal(sha256Hex(new TextEncoder().encode('abc')), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
	const h = 'c'.repeat(64);
	assert.equal(expectedHash(h), h);
	assert.equal(expectedHash(` ${h.toUpperCase()} `), h);
	assert.equal(expectedHash(`${h} *openwrt-x86-64-generic-squashfs-combined-efi.img.gz`), h);
	assert.equal(expectedHash('sha256:' + h), h);
	assert.equal(expectedHash('c'.repeat(63)), undefined);
	assert.equal(expectedHash(''), undefined);
});

test('errors: NOT_SUPPORTED said as no sysupgrade', () => {
	assert.match(firmwareError(new FirmwareError('x')), /^x$/);
});

test('upload: the id is reported as soon as the router gives it, so a cancelled or failed upload can be removed', async () => {
	const bytes = new Uint8Array(UPLOAD_CHUNK * 3);
	let n = 0;
	const r = endpoint(({ method }) => (method === 'upload_info' ? { result: [0, {}] } : ++n === 2 ? { result: [9] } : { result: [0, { id: 'u1', received: UPLOAD_CHUNK }] }));
	const ids: string[] = [];
	await assert.rejects(uploadFirmware(r.ubus, bytes, { onId: id => ids.push(id) }), /tmp full/);
	assert.deepEqual(ids, ['u1']);
	const stop = new AbortController();
	n = 0;
	const seen: string[] = [];
	await assert.rejects(uploadFirmware(r.ubus, bytes, { onId: id => seen.push(id), progress: () => stop.abort(), signal: stop.signal }), /cancelled/i);
	assert.deepEqual(seen, ['u1']);
});

test('upload: /tmp too small said as such', async () => {
	const reply = { result: [0, { refused: 'no_room', tmp: true, needed: 30 * 1048576, available: 20 * 1048576, reserve: 4 * 1048576 }] };
	await assert.rejects(uploadFirmware(endpoint(() => reply).ubus, new Uint8Array(10)), /\/tmp.*20\.0 MiB free/);
});

test('upload: in the router\'s chunks (at most UPLOAD_CHUNK), a file over its max refused unsent', async () => {
	const bytes = new Uint8Array(10_000);
	const sizes: number[] = [];
	const r = endpoint(({ method, params }) => {
		if (method === 'upload_info') return { result: [0, { max: 20_000, chunk: 4096 }] };
		const n = fromBase64(params.data)!.length;
		sizes.push(n);
		return { result: [0, { id: 'u1', received: params.offset + n }] };
	});
	assert.equal(await uploadFirmware(r.ubus, bytes), 'u1');
	assert.deepEqual(sizes, [4096, 4096, 1808]);
	// the limits given (loadFirmwareInfo's): not asked again; a chunk past UPLOAD_CHUNK isn't taken
	sizes.length = 0;
	const calls = r.calls.length;
	await uploadFirmware(r.ubus, new Uint8Array(UPLOAD_CHUNK + 1), { limits: { max: 0, chunk: 1048576 } });
	assert.deepEqual(sizes, [UPLOAD_CHUNK, 1]);
	assert.equal(r.calls.length, calls + 2);
	sizes.length = 0;
	// a limit under 1 MiB said in a unit that shows it
	await assert.rejects(uploadFirmware(r.ubus, new Uint8Array(30_000)), /at most 19 KiB\)/);
	await assert.rejects(uploadBackup(r.ubus, Uint8Array.from({ length: 30_000 }, (_, i) => (i === 0 ? 0x1f : i === 1 ? 0x8b : 0))), /Too big/);
	assert.deepEqual(sizes, []);
});

test('backup upload: the router\'s max where it says one, larger than the 2 MiB assumed', async () => {
	const big = Uint8Array.from({ length: 3 * 1048576 }, (_, i) => (i === 0 ? 0x1f : i === 1 ? 0x8b : 0));
	let chunks = 0;
	const r = endpoint(({ method, params }) => (method === 'upload_info' ? { result: [0, { max: 4 * 1048576, chunk: 1048576 }] }
		: (chunks++, { result: [0, { id: 'b1', received: params.offset + fromBase64(params.data)!.length }] })));
	assert.equal(await uploadBackup(r.ubus, big), 'b1');
	assert.ok(chunks > 0);
	// no word from the router: 2 MiB, as the plugin has it
	await assert.rejects(uploadBackup(endpoint(() => ({ result: [9] })).ubus, big), /at most 2 MiB/);
});

test('upload: the page\'s chunk is the plugins\' (sewr.upload\'s CHUNK)', () => {
	const uc = readFileSync(new URL('../../../packages/sewr/root/usr/share/ucode/sewr/upload.uc', import.meta.url), 'utf8');
	assert.equal(Number(/export const CHUNK = (\d+);/.exec(uc)?.[1]), UPLOAD_CHUNK);
});

test('waiting: what an error while the router upgrades means', () => {
	assert.equal(waitState(new UbusError('network', 0, 'request failed')), 'gone');
	assert.equal(waitState(new UbusError('http', 502, 'Bad gateway')), 'gone');
	assert.equal(waitState(new UbusError('http', 404, 'Not Found')), 'no-ubus');
	assert.equal(waitState(new UbusError('protocol', 0, 'response is not JSON')), 'no-ubus');
	assert.equal(waitState(new UbusError('rpc', -32002, 'Access denied')), 'session-gone');
	assert.equal(waitState(new UbusError('rpc', -32000, 'Object not found', { object: 'sewr-firmware', method: 'status' })), 'no-plugin');
	assert.equal(waitState(new Error('x')), 'gone');
});

test('backup upload: the id reported, and a discard for a cancelled one', async () => {
	const gz = Uint8Array.from({ length: UPLOAD_CHUNK + 5 }, (_, i) => (i === 0 ? 0x1f : i === 1 ? 0x8b : 0));
	let n = 0;
	const r = endpoint(({ method }) => (method === 'discard' ? { result: [0, { discarded: true }] } : method === 'upload_info' ? { result: [0, {}] }
		: ++n === 2 ? { result: [9] } : { result: [0, { id: 'b1', received: UPLOAD_CHUNK }] }));
	const ids: string[] = [];
	await assert.rejects(uploadBackup(r.ubus, gz, undefined, id => ids.push(id)), /tmp full/);
	assert.deepEqual(ids, ['b1']);
	await discardBackupUpload(r.ubus, 'b1');
	assert.equal(r.calls.at(-1), 'sewr-backup.discard');
	await discardBackupUpload(endpoint(() => ({ result: [4] })).ubus, 'b1');
});

test('hex: bytes as lower-case hex', () => {
	assert.equal(toHex(Uint8Array.from([0, 15, 255])), '000fff');
});

test('an earlier upload, in words: its size whole, or how much came of it and why Check waits', async () => {
	const { earlierUploadText } = await import('../src/views/firmware.ts');
	const { earlierPackageText } = await import('../src/views/packages.ts');
	assert.match(earlierUploadText({ id: 'u', received: 2048, size: 2048, checked: false }), /\(2\.0 KiB\) is still on the router\.$/);
	const part = earlierUploadText({ id: 'u', received: 1024, size: 4096, checked: false });
	assert.match(part, /1\.0 KiB of 4\.0 KiB, incomplete/);
	assert.match(part, /can't be checked/);
	assert.match(earlierPackageText({ id: 'u', received: 10, size: 20, checked: false }), /10 bytes of 20 bytes, incomplete.*can't be checked/);
});

test('limits in words: whole units as such, the rest rounded down, none without a number', async () => {
	const { limitText, atMost } = await import('../src/upload.ts');
	assert.equal(limitText(128 * 1048576), '128 MiB');
	assert.equal(limitText(1048576 - 1), '1023 KiB');
	assert.equal(limitText(1048576 + 1), '1.0 MiB');
	assert.equal(limitText(1.99 * 1048576), '1.9 MiB');
	assert.equal(limitText(1073741824), '1 GiB');
	assert.equal(limitText(1.5 * 1073741824), '1.5 GiB');
	assert.equal(limitText(20_000), '19 KiB');
	assert.equal(limitText(512), '512 bytes');
	for (const n of [0, -1, NaN]) assert.equal(limitText(n), undefined);
	assert.equal(atMost(0), 'none');
	// a too_big without its max: too big, no number
	await assert.rejects(uploadFirmware(endpoint(() => ({ result: [0, { refused: 'too_big' }] })).ubus, new Uint8Array(10)), (e: Error) => e.message === 'Too big for the router');
	await assert.rejects(uploadBackup(endpoint(() => ({ result: [0, { refused: 'too_big' }] })).ubus, Uint8Array.from([0x1f, 0x8b, 0])), (e: Error) => e.message === 'Too big for a configuration backup');
});
