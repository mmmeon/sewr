// The Firmware page's choices beyond keep and force, as both clients use
// them (views/firmware.ts, views/firmware-owut.ts): -k and -u under keep,
// another router's settings backup instead (uploaded, checked, flashed
// only as asked), the wait watching the backup's LAN address, and owut's
// options typed, asked about and sent.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { loadFirmwareInfo, type FirmwareInfo } from '../src/firmware.ts';
import { OTHER_ROUTER_NOTE } from '../src/firmware-config.ts';
import { TERMINAL_CLIENT, WEB_CLIENT } from '../src/views/common.ts';
import {
	backAt, backupFirstText, CONFIG_FIRST, configFileHelp, lanProbeable, lanWatch, startedFromStatus, configCheckedText, firmwareChoice, FirmwareUpgrade, FLASH_ASKED_CHANGED, flashAsked, flashQuestion, type ImageFile, upgradeBack, upgradeNotes, upgradeSeenText, UpgradeWatch,
} from '../src/views/firmware.ts';
import { OWUT_ASKED_CHANGED, OWUT_ROOTFS_NOTE, owutAsked, owutConfiguredText, owutDraftOptions, owutNames, owutOffer, owutQuestion, OwutUpgrade } from '../src/views/firmware-owut.ts';
import { type OwutStatus } from '../src/firmware-common.ts';
import { JobWatch } from '../src/package-job.ts';
import { filesRouter, gzBytes } from './files-router.ts';
import { denied, endpoint } from './router.ts';

const until = async (ok: () => boolean, ms = 2000) => {
	const end = Date.now() + ms;
	while (!ok()) {
		if (Date.now() > end) throw new Error('timed out');
		await new Promise(r => setTimeout(r, 2));
	}
};

const image = new Uint8Array(1000).fill(7);
const imageFile = (name: string): ImageFile => ({ name, size: image.length, open: async () => ({ data: image, hash: async () => undefined }) });
const backupFile = (name: string, bytes = gzBytes(600)) => ({ name, read: async () => bytes });

async function page(o: Parameters<typeof filesRouter>[0] = {}) {
	const r = filesRouter({ firmwareInfo: { packages: true, rom: true }, ...o });
	const info: FirmwareInfo = await loadFirmwareInfo(r.ubus);
	const f = new FirmwareUpgrade(r.ubus);
	f.start();
	await f.upload(imageFile('openwrt-sysupgrade.bin'), info);
	return { r, info, f };
}

test('keep: -k and -u offered where the router has what they need, sent as asked; anything changed since and nothing is sent', async () => {
	const { r, info, f } = await page();
	assert.deepEqual(firmwareChoice(f.state, info).opts, { keep: true, force: false, blocked: false, packages: true, unchanged: true, config: true });
	f.setPackages(true);
	f.setUnchanged(true);
	assert.deepEqual(firmwareChoice(f.state, info).choice, { keep: true, force: false, packages: true, unchanged: true });
	// without the router's say: not offered, not sent
	assert.deepEqual(firmwareChoice(f.state, { packages: false, rom: false }).choice, { keep: true, force: false });
	const q = flashQuestion(f.state, info, 0, 'v1')!;
	assert.match(q.detail, /The settings are kept\. The list of installed packages goes with them \(sysupgrade -k\)\. Kept files that are the same as in \/rom are left out \(sysupgrade -u\)\./);
	assert.equal(q.warn, undefined);
	// changed under the question: refused, said, nothing sent
	f.setUnchanged(false);
	await f.flash('router', info, 'v1', q.asked);
	assert.equal(f.state.error, FLASH_ASKED_CHANGED());
	assert.equal(r.files.upgrades.length, 0);
	// none given at all: the same
	await f.flash('router', info, 'v1', undefined);
	assert.equal(r.files.upgrades.length, 0);
	await f.flash('router', info, 'v1', flashAsked(f.state, info));
	assert.deepEqual(r.files.upgrades.map(u => [u.keep, u.packages, u.unchanged, u.config]), [[true, true, undefined, undefined]]);
	// keep off: -k goes with it
	assert.deepEqual(firmwareChoice({ ...f.state, keep: false }, info).choice, { keep: false, force: false });
});

test('settings backup: instead of keep (each takes the other back), uploaded and checked; waits until it is; flashed with its files outside /etc and the warning as asked', async () => {
	const settings = { hostname: 'other', board: 'tplink,archer-a7-v5', router_board: 'qemu', macs: [{ section: 'lan_dev', mac: '00:11:22:33:44:55', here: false }], devices: [], radios: [], lan: '192.168.2.1' };
	const { r, info, f } = await page({ configCheck: () => ({ outside: [{ path: 'root/notes', exists: false }], settings }) });
	f.setUseConfig(true);
	assert.equal(f.state.keep, false);
	f.setUseConfig(false);
	assert.equal(f.state.keep, true, 'unticked: keep again');
	// keep off before ticking it: off again after
	f.setKeep(false);
	f.setUseConfig(true);
	f.setUseConfig(false);
	assert.equal(f.state.keep, false, 'unticked: keep as it was');
	f.setUseConfig(true);
	let c = firmwareChoice(f.state, info);
	assert.equal(c.blocked, true);
	assert.equal(c.problem, CONFIG_FIRST());
	assert.equal(flashAsked(f.state, info), undefined);
	await f.uploadConfig(backupFile('backup-other.tar.gz'), info);
	assert.equal(f.state.config.error, undefined);
	assert.ok(f.state.config.checked && f.state.config.uploaded);
	assert.match(configCheckedText('backup-other.tar.gz', f.state.config.checked!).text, /backup-other\.tar\.gz \(600 bytes\): 3 files\. The new firmware starts with them/);
	c = firmwareChoice(f.state, info);
	assert.deepEqual(c.choice, { keep: false, force: false, config: { id: f.state.config.uploaded!.id, outside: ['root/notes'] } });
	const q = flashQuestion(f.state, info, 0, 'v1')!;
	assert.match(q.detail, /replaced by those in backup-other\.tar\.gz \(sysupgrade -f\).*Outside \/etc, not in Files kept: \/root\/notes.*settings of other, not of this router.*comes back at 192\.168\.2\.1/);
	assert.deepEqual(q.warn?.at(-1), OTHER_ROUTER_NOTE());
	assert.ok(q.warn!.some(w => /made on a tplink,archer-a7-v5/.test(w)) && q.warn!.some(w => /00:11:22:33:44:55/.test(w)), 'the other hardware said strongly');
	assert.deepEqual(q.asked.config?.outside, ['root/notes']);
	assert.ok(q.asked.config?.said.includes(OTHER_ROUTER_NOTE()), 'the warning is part of what is confirmed');
	// keep ticked under the question: the backup untick, the question stale
	f.setKeep(true);
	assert.equal(f.state.useConfig, false);
	await f.flash('router', info, 'v1', q.asked);
	assert.equal(f.state.error, FLASH_ASKED_CHANGED());
	f.setUseConfig(true);
	await f.flash('router', info, 'v1', q.asked);
	assert.deepEqual(r.files.upgrades.map(u => [u.keep, u.config, u.outside]), [[false, q.asked.config!.id, ['root/notes']]]);
	assert.deepEqual(f.state.started?.config, { lan: '192.168.2.1' });
});

test('settings backup: one the router won\'t take blocks, said; another file chosen removes it; removed, nothing left', async () => {
	const { r, info, f } = await page({ configCheck: () => ({ valid: false, rejected: [{ path: 'dev/x', why: 'a device', code: 'device' }] }) });
	f.setUseConfig(true);
	await f.uploadConfig(backupFile('bad.tar.gz'), info);
	const c = firmwareChoice(f.state, info);
	assert.equal(c.blocked, true);
	assert.match(c.problem!, /won't restore this archive/);
	assert.equal(configCheckedText('bad.tar.gz', f.state.config.checked!).bad, true);
	const id = f.state.config.uploaded!.id;
	f.chooseConfig();
	assert.equal(f.state.config.uploaded, undefined);
	await until(() => r.files.discarded.includes(id));
	// not a .tar.gz: said, nothing sent
	const calls = r.calls.length;
	await f.uploadConfig(backupFile('x.txt', new Uint8Array([1, 2, 3])), info);
	assert.match(f.state.config.error!, /Not a \.tar\.gz/);
	assert.equal(r.calls.length, calls);
	await f.uploadConfig(backupFile('good.tar.gz'), info);
	await f.discardConfig();
	assert.equal(r.files.config, undefined);
});

test('the backup\'s LAN address: watched where it isn\'t this one; once it answers there, said with where to sign in; /ubus here still asked', async () => {
	assert.equal(backAt('192.168.2.1', '192.168.2.1'), undefined);
	assert.equal(backAt(undefined, '192.168.1.1'), undefined);
	assert.equal(backAt('192.168.2.1', '127.0.0.1'), 'http://192.168.2.1/');
	let reply: () => object = () => ({ result: [0, { upgrading: true }] });
	const r = endpoint(() => reply());
	const probed: string[] = [];
	let up = false;
	let expired: string | undefined;
	const started = { keep: false, answer: 'started' as const, was: 'v1', config: { lan: '192.168.2.1' } };
	const w = new UpgradeWatch(r.ubus, started, WEB_CLIENT, { expired: m => (expired = m), failed: () => assert.fail() },
		{ probeMs: 5, elsewhere: { url: 'http://192.168.2.1/', probe: async url => (probed.push(url), up) } });
	watches.push(w);
	w.start();
	await until(() => r.calls.length >= 1);
	assert.equal(probed.length, 0, 'not while it answers here');
	r.down = true;
	await until(() => probed.length >= 3);
	assert.equal(w.getState().seen, 'gone');
	assert.match(upgradeNotes(w.getState(), started, WEB_CLIENT, 'http://192.168.2.1/')[0].text, /comes back with the settings backup's settings at http:\/\/192\.168\.2\.1\/.*watches for it there.*open http:\/\/192\.168\.2\.1\/ and sign in with the backup's root password/);
	up = true;
	await until(() => w.getState().seen === 'elsewhere');
	assert.equal(upgradeBack('elsewhere'), false, 'not back: it may still be starting');
	assert.match(upgradeSeenText('elsewhere', WEB_CLIENT, 'http://192.168.2.1/'), /Something answers at http:\/\/192\.168\.2\.1\/.*which didn't before/);
	assert.match(upgradeNotes(w.getState(), started, TERMINAL_CLIENT, 'http://192.168.2.1/')[0].text, /Start sewr with http:\/\/192\.168\.2\.1\/ and sign in there with the settings backup's root password/);
	const n = probed.length;
	await new Promise(res => setTimeout(res, 120));
	assert.equal(probed.length, n, 'the address there not asked again');
	assert.equal(w.getState().seen, 'elsewhere', 'kept while /ubus here is gone');
	// /ubus here still asked: back here, the session gone, signed in again with the backup's password
	r.down = false;
	reply = () => denied;
	await until(() => expired !== undefined);
	assert.match(expired!, /came back after the firmware upgrade.*root password is now the settings backup's/);
	w.stop();
	// the same address, or none said
	assert.match(upgradeNotes({ seen: 'gone', elapsed: 0 }, started, WEB_CLIENT)[0].text, /at this address with the settings backup's settings.*backup's root password/);
	assert.match(upgradeNotes({ seen: 'gone', elapsed: 0 }, { ...started, config: {} }, WEB_CLIENT)[0].text, /name no fixed LAN address/);
	// not watched (a public address, or a page over https): where to look, no promise to follow
	assert.match(upgradeNotes({ seen: 'gone', elapsed: 0 }, started, WEB_CLIENT, 'http://192.168.2.1/', false)[0].text, /at http:\/\/192\.168\.2\.1\/, where this page can't follow it/);
});

// watches a test started, stopped after it however it ended (their timers would keep the run going)
const watches: UpgradeWatch[] = [];
afterEach(() => {
	for (const w of watches.splice(0)) w.stop();
});

// a watch of the backup's address on a router whose /ubus here goes and
// comes back as told; probes there answer as told
function lanWatchRig() {
	let here = true;
	const r = endpoint(() => ({ result: [0, { upgrading: true }] }));
	const st = { there: [] as boolean[], probes: 0, set here(v: boolean) { here = v; r.down = !v; } };
	r.down = false;
	const w = new UpgradeWatch(r.ubus, { keep: false, answer: 'started', was: '', config: { lan: '192.168.2.1' } }, WEB_CLIENT, { expired: () => {}, failed: () => {} },
		{ probeMs: 5, elsewhere: { url: 'http://192.168.2.1/', probe: async () => (st.probes++, st.there.length ? st.there.shift()! : false) } });
	void here;
	watches.push(w);
	return { r, w, st };
}

test('the backup\'s LAN address: an answer counts only after three misses in a row while /ubus here is gone; /ubus answering in between starts them again', async () => {
	// one miss (a probe that timed out), then an answer: an old router there, not the end
	let { w, st } = lanWatchRig();
	st.there = [false, true];
	st.here = false;
	w.start();
	await until(() => st.probes >= 4);
	assert.equal(w.getState().seen, 'gone', 'a miss then an answer: not the router');
	w.stop();
	// two misses, /ubus here answering, two misses and an answer: not enough in a row
	({ w, st } = lanWatchRig());
	st.there = [false, false];
	st.here = false;
	w.start();
	await until(() => st.probes >= 2);
	st.here = true;
	await until(() => w.getState().seen === 'answering' && w.getState().goneFor === undefined);
	st.there = [false, false, true];
	st.here = false;
	await until(() => st.probes >= 5);
	await new Promise(res => setTimeout(res, 60));
	assert.equal(w.getState().seen, 'gone', 'misses before /ubus answered don\'t count');
	w.stop();
	// three misses, then an answer while /ubus here is still gone: seen there
	({ w, st } = lanWatchRig());
	st.there = [false, false, false, true];
	st.here = false;
	w.start();
	await until(() => w.getState().seen === 'elsewhere');
	assert.equal(st.probes, 4);
	w.stop();
});

test('the backup\'s LAN address: something answering there from the start isn\'t the router coming back; only LAN addresses are asked, never from https', async () => {
	const r = endpoint(() => ({ result: [0, { upgrading: true }] }));
	r.down = true;
	let probes = 0;
	const w = new UpgradeWatch(r.ubus, { keep: false, answer: 'started', was: '', config: { lan: '192.168.2.1' } }, WEB_CLIENT, { expired: () => {}, failed: () => {} },
		{ probeMs: 5, elsewhere: { url: 'http://192.168.2.1/', probe: async () => (probes++, true) } });
	w.start();
	await until(() => probes >= 3);
	assert.equal(w.getState().seen, 'gone', 'up all along: not counted');
	w.stop();
	assert.deepEqual(['10.1.2.3', '172.16.0.1', '172.31.9.9', '192.168.0.1', '169.254.1.1', '100.64.0.1', '100.127.255.1'].map(lanProbeable), [true, true, true, true, true, true, true]);
	assert.deepEqual(['8.8.8.8', '172.32.0.1', '100.128.0.1', '192.169.0.1', '300.1.1.1', 'router.lan', '192.168.09.1', '010.0.0.1'].map(lanProbeable), [false, false, false, false, false, false, false, false]);
	const started = { keep: false, answer: 'unknown' as const, was: '', config: { lan: '192.168.2.1' } };
	assert.deepEqual(lanWatch(started, '127.0.0.1'), { at: 'http://192.168.2.1/', watched: true });
	assert.deepEqual(lanWatch(started, '127.0.0.1', true), { at: 'http://192.168.2.1/', watched: false });
	assert.deepEqual(lanWatch({ ...started, config: { lan: '203.0.113.5' } }, '127.0.0.1'), { at: 'http://203.0.113.5/', watched: false });
	assert.deepEqual(lanWatch(started, '192.168.2.1'), { watched: false });
	// opened again while it runs: what the router says
	assert.deepEqual(startedFromStatus({ keep: false, config: true, lan: '192.168.2.1' }, 'v1'), { keep: false, answer: 'unknown', was: 'v1', config: { lan: '192.168.2.1' } });
	const unread = startedFromStatus(undefined, 'v1');
	assert.deepEqual(unread, { keep: true, answer: 'unknown', was: 'v1', unread: true });
	const said = upgradeNotes({ seen: 'gone', elapsed: 0 }, unread, WEB_CLIENT)[0].text;
	assert.match(said, /Whether it keeps the settings couldn't be read/);
	assert.doesNotMatch(said, /with its settings/);
});

test('the backup first: with a settings backup ticked, its own words, the same before and after its check; the limit said is the router\'s, else 2 MiB', () => {
	assert.match(backupFirstText(false, true).intro, /replaced by the settings backup's, none of this router's kept/);
	assert.match(configFileHelp(), /at most 2\.0 MiB/);
	assert.match(configFileHelp({ config: { max: 1048576, otherUpload: false } }), /at most 1\.0 MiB/);
	assert.match(configFileHelp({ config: { max: 0, otherUpload: false } }), /at most 2\.0 MiB/);
});

// --- owut's options

const status = (over: Partial<OwutStatus> = {}): OwutStatus => ({ enabled: true, installed: '25.12.5', newest: '25.12.6', blocked: false, missing: [], checked: '3 h ago', configured: {}, sutype: 'combined', rootfsMax: 2048, ...over });

test('owut options as typed: names split, empty ones left out, a root size read whole', () => {
	assert.deepEqual(owutNames(' a, b  c,'), ['a', 'b', 'c']);
	assert.deepEqual(owutDraftOptions({ add: '', remove: '', rootfs: '' }), {});
	assert.deepEqual(owutDraftOptions({ add: 'tcpdump', remove: 'ppp ppp-mod-pppoe', rootfs: ' 512 ' }), { add: ['tcpdump'], remove: ['ppp', 'ppp-mod-pppoe'], rootfsSize: 512 });
	assert.ok(Number.isNaN(owutDraftOptions({ add: '', remove: '', rootfs: '1.5' }).rootfsSize));
	assert.deepEqual(owutConfiguredText({}), []);
	assert.deepEqual(owutAsked('25.12.6', {}, { add: ['luci'] }), { version: '25.12.6', add: [], remove: [], configured: { add: ['luci'] } });
	assert.match(owutQuestion({ version: '25.12.6', installed: '25.12.5', staged: 0, configured: { add: ['luci'] } }).detail, /adds luci to every image owut builds/);
	assert.deepEqual(owutConfiguredText({ add: ['luci'], rootfsSize: '300' }), [
		'The owut section of /etc/config/attendedsysupgrade adds luci to every image owut builds.',
		'The owut section of /etc/config/attendedsysupgrade sets the root size to 300 MB.',
	]);
	const q = owutQuestion({ version: '25.12.6', installed: '25.12.5', staged: 0, options: { add: ['tcpdump'], remove: ['ppp'], rootfsSize: 512 } });
	assert.match(q.detail, /Added to it: tcpdump\. Left out of it: ppp\. Its root is 512 MB\./);
	assert.ok(q.detail.includes(OWUT_ROOTFS_NOTE()));
});

test('owut options on the page: a blocked release offered once the packages to remove cover what blocks it; sent as asked, else refused and said', async () => {
	const sent: any[] = [];
	const r = endpoint(c => {
		if (c.object === 'owut-sewr' && c.method === 'upgrade') {
			sent.push(c.params);
			return { result: [0, { started: true, job: { id: 'a'.repeat(32), action: 'owut_upgrade', name: '25.12.6', started: 1, running: true }, now: 5 }] };
		}
		if (c.object === 'sewr-packages' && c.method === 'job') return { result: [0, { now: 9 }] };
		return undefined;
	});
	const watch = new JobWatch(r.ubus, { expired: () => {}, ended: () => {} }, 5);
	const o = new OwutUpgrade(r.ubus, watch, () => 'v1');
	o.start();
	const s = status({ blocked: true, missing: ['uhttpd-mod-lua'] });
	assert.equal(owutOffer(s).kind, 'blocked');
	assert.equal(o.asked(s).asked, undefined, 'nothing to ask while blocked');
	o.setRemove('uhttpd-mod-lua');
	o.setAdd('tcpdump');
	o.setRootfs('512');
	const { asked } = o.asked(s);
	assert.deepEqual(asked, owutAsked('25.12.6', { add: ['tcpdump'], remove: ['uhttpd-mod-lua'], rootfsSize: 512 }));
	// changed under the question: refused, said, nothing sent
	o.setRootfs('');
	await o.upgrade(asked!, s);
	assert.equal(o.state.error, OWUT_ASKED_CHANGED());
	// options owut-sewr won't take: said where they're typed, nothing sent
	o.setRootfs('99999');
	await o.upgrade(asked!, s);
	assert.match(o.state.error!, /at most 2048 MB/);
	assert.equal(sent.length, 0);
	// a file's name, however written: refused
	o.setRootfs('512');
	o.setAdd('x.APK');
	assert.match(o.asked(s).problem!, /"x\.APK" isn't a package name/);
	o.setAdd('tcpdump');
	o.setRootfs('512');
	await o.upgrade(asked!, s);
	assert.equal(o.state.error, undefined);
	assert.deepEqual(sent, [{ version: '25.12.6', add: ['tcpdump'], remove: ['uhttpd-mod-lua'], rootfs_size: 512 }]);
	o.stop();
	watch.stop();
});
