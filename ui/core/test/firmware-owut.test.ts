import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TERMINAL_CLIENT } from '../src/views/common.ts';
import { JobWatch, jobOutcome, jobTitle, type PackageJob, stopJob } from '../src/package-job.ts';
import { jobNotice } from '../src/session-job.ts';
import { jobOutputLabel, jobWaiting } from '../src/views/packages.ts';
import { jobPage, jobStoppable, STOP_JOB, STOP_OWUT, stopJobQuestion } from '../src/views/package-job.ts';
import { OWUT_NOT_RESTARTED, OWUT_PACKAGES_KEPT, PACKAGES_GONE, type Started, upgradeNotes, UpgradeWatch } from '../src/views/firmware.ts';
import { OWUT_ROOTFS_NOTE, owutHandedOver, owutOffer, owutOfferText, owutOptionsError, owutQuestion, owutRootfsSizeOffered, OwutUpgrade, startOwutUpgrade } from '../src/views/firmware-owut.ts';
import { loadOwutStatus, type OwutStatus } from '../src/firmware-common.ts';
import { firmwareNotices, owutUpgradeWanted, parseFirmwarePart, UPDATE_NOTICE_IDS as ID } from '../src/update-notices.ts';
import { owutGrant, owutNeeds } from '../src/page-access.ts';
import { accessKey } from '../src/client.ts';
import { denied, endpoint } from './router.ts';

const until = async (ok: () => boolean, ms = 2000) => {
	const end = Date.now() + ms;
	while (!ok()) {
		if (Date.now() > end) throw new Error('timed out');
		await new Promise(r => setTimeout(r, 2));
	}
};

const id = 'a'.repeat(32);
const owutJob = { id, action: 'owut_upgrade', name: '25.12.6', started: 1, running: true };
const status = (over: Partial<OwutStatus> = {}): OwutStatus => ({ enabled: true, installed: '25.12.5', newest: '25.12.6', blocked: false, missing: [], checked: '3 h ago', configured: {}, ...over });

test('owut status: the card\'s flat fields read back, the missing packages a list; none without sewr-app-owut', async () => {
	const r = endpoint(c => (c.object === 'owut-sewr' && c.method === 'status'
		? { result: [0, { enabled: true, setting: 'on', installed: '25.12.5', newest: '25.12.6', blocked: true, missing: 'owut uhttpd', checked: '3 h ago', ran: 5 }] } : undefined));
	const s = await loadOwutStatus(r.ubus);
	assert.deepEqual(s, { enabled: true, installed: '25.12.5', newest: '25.12.6', blocked: true, missing: ['owut', 'uhttpd'], checked: '3 h ago', configured: {} });	// no owut-sewr (root's session may call what isn't there): nothing to show
	assert.equal(await loadOwutStatus(endpoint(() => undefined).ubus), undefined);
});

test('owut offer: off, none yet, current, the newer release, or blocked with owut\'s reasons', () => {
	assert.equal(owutOffer(status({ enabled: false })).kind, 'off');
	assert.equal(owutOffer(status({ enabled: null })).kind, 'off');
	assert.equal(owutOffer(status({ installed: undefined, newest: undefined })).kind, 'none');
	assert.equal(owutOffer(status({ installed: 'SNAPSHOT', newest: 'SNAPSHOT', snapshot: true })).kind, 'none');
	assert.deepEqual(owutOffer(status({ newest: '25.12.5' })), { kind: 'current', installed: '25.12.5' });
	assert.deepEqual(owutOffer(status()), { kind: 'upgrade', version: '25.12.6', installed: '25.12.5' });
	const b = owutOffer(status({ blocked: true, missing: ['owut', 'uhttpd'] }));
	assert.deepEqual(b, { kind: 'blocked', version: '25.12.6', installed: '25.12.5', missing: ['owut', 'uhttpd'] });
	// what the packages to remove cover is no longer missing (as the router has it): all of it, the upgrade; some, the rest
	assert.deepEqual(owutOffer(status({ blocked: true, missing: ['owut', 'uhttpd'] }), ['uhttpd', 'owut']), { kind: 'upgrade', version: '25.12.6', installed: '25.12.5' });
	assert.deepEqual(owutOffer(status({ blocked: true, missing: ['owut', 'uhttpd'] }), ['owut']), { kind: 'blocked', version: '25.12.6', installed: '25.12.5', missing: ['uhttpd'] });
	assert.equal(owutOffer(status({ blocked: true, missing: [] }), ['owut']).kind, 'blocked');
	const said = owutOfferText(b, status());
	assert.equal(said.tone, 'warn');
	assert.match(said.text, /25\.12\.6 is available, but owut's checks would block the upgrade \(checked 3 h ago\): 2 installed packages have no build in it: owut, uhttpd\./);
	assert.match(owutOfferText(owutOffer(status()), status()).text, /^25\.12\.6 is available \(25\.12\.5 runs now\)/);
	const q = owutQuestion({ version: '25.12.6', installed: '25.12.5', staged: 2 });
	assert.equal(q.strong, true);
	assert.match(q.ask, /Upgrade the firmware to 25\.12\.6 with owut and restart the router\?/);
	assert.match(q.detail, /Stop ends it until then.*keeping the settings.*Your unapplied changes are lost\. \(Now 25\.12\.5\.\)/);
});

test('owut: packages from other feeds read, said as left out and reinstalled, in the offer and the question', async () => {
	const feed = 'https://feed.example/packages.adb';
	const r = endpoint(c => (c.object === 'owut-sewr' && c.method === 'status'
		? { result: [0, { enabled: true, installed: '25.12.5', newest: '25.12.6', blocked: false, reinstall: 'blocky sewr-web', reinstall_feeds: feed, checked: '3 h ago' }] } : undefined));
	const s = (await loadOwutStatus(r.ubus))!;
	assert.deepEqual([s.reinstall, s.reinstallFeeds], [['blocky', 'sewr-web'], [feed]]);
	const o = owutOffer(s);
	assert.equal(o.kind, 'upgrade');
	assert.match(owutOfferText(o, s).text, /runs now\) \(checked 3 h ago\)\. Left out of the new image, since the sysupgrade server takes no other feed, and reinstalled from https:\/\/feed\.example\/packages\.adb after the restart: 2 packages, blocky and sewr-web\.$/);
	const q = owutQuestion({ version: '25.12.6', installed: '25.12.5', staged: 0, reinstall: s.reinstall, reinstallFeeds: s.reinstallFeeds });
	assert.match(q.detail, /built with the packages installed here from OpenWrt's feeds,.*reinstalled from https:\/\/feed\.example\/packages\.adb after the restart: 2 packages, blocky and sewr-web\./);
	assert.doesNotMatch(q.detail, /sewr included/);
	// one the upgrade removes for good isn't reinstalled
	const q1 = owutQuestion({ version: '25.12.6', installed: '25.12.5', staged: 0, options: { remove: ['blocky'] }, reinstall: s.reinstall, reinstallFeeds: s.reinstallFeeds });
	assert.match(q1.detail, /Left out of it: blocky\. Left out of the new image, since the sysupgrade server takes no other feed, and reinstalled from \S+ after the restart: sewr-web\./);
	assert.match(owutQuestion({ version: '25.12.6', installed: '25.12.5', staged: 0 }).detail, /\(sewr included\)/);
});

test('owut upgrade: the version sent; started, its job; busy, the job that runs; refusals said', async () => {
	let reply: any = { started: true, job: owutJob, now: 5 };
	let sent: unknown;
	const r = endpoint(c => {
		if (c.object !== 'owut-sewr' || c.method !== 'upgrade') return undefined;
		sent = c.params;
		return reply === 'denied' ? { result: [6] } : { result: [0, reply] };
	});
	const s = await startOwutUpgrade(r.ubus, '25.12.6');
	assert.equal(s.started, true);
	assert.equal(s.job.action, 'owut_upgrade');
	assert.equal(s.job.name, '25.12.6');
	assert.deepEqual(sent, { version: '25.12.6' });
	reply = { refused: 'busy', what: 'job', job: { id, action: 'upgrade_all', started: 1, running: true } };
	const busy = await startOwutUpgrade(r.ubus, '25.12.6');
	assert.equal(busy.started, false);
	assert.equal(busy.job.action, 'upgrade_all');
	reply = { refused: 'blocked', missing: ['owut'] };
	await assert.rejects(startOwutUpgrade(r.ubus, '25.12.6'), /owut's checks would block it: no build of owut/);
	reply = { refused: 'changed', newest: '25.12.7' };
	await assert.rejects(startOwutUpgrade(r.ubus, '25.12.6'), /now says 25\.12\.7/);
	reply = { refused: 'current' };
	await assert.rejects(startOwutUpgrade(r.ubus, '25.12.6'), /already runs that release/);
	reply = 'denied';
	await assert.rejects(startOwutUpgrade(r.ubus, '25.12.6'), /sewr-firmware's write/);
});

test('owut options: sent as owut-sewr takes them; refused before sending as it would; its refusals said', async () => {
	let reply: any = { started: true, job: owutJob, now: 5 };
	let sent: any;
	const r = endpoint(c => {
		if (c.object !== 'owut-sewr' || c.method !== 'upgrade') return undefined;
		sent = c.params;
		return reply === 'invalid' ? { result: [2] } : { result: [0, reply] };
	});
	await startOwutUpgrade(r.ubus, '25.12.6', { add: ['luci', 'curl'], remove: ['owut'], rootfsSize: 512 });
	assert.deepEqual(sent, { version: '25.12.6', add: ['luci', 'curl'], remove: ['owut'], rootfs_size: 512 });
	await startOwutUpgrade(r.ubus, '25.12.6', { add: [], remove: [] });
	assert.deepEqual(sent, { version: '25.12.6' });
	reply = { refused: 'configured', option: 'add', value: ['luci-app-x', 'curl'] };
	await assert.rejects(startOwutUpgrade(r.ubus, '25.12.6', { add: ['luci'] }), /sets packages to add already \(luci-app-x and curl\), and owut takes them only once/);
	reply = { refused: 'not_installed', names: ['nope'] };
	await assert.rejects(startOwutUpgrade(r.ubus, '25.12.6', { remove: ['nope'] }), /nope isn't installed, so owut can't remove it/);
	reply = { refused: 'no_rootfs_size', sutype: 'sysupgrade' };
	await assert.rejects(startOwutUpgrade(r.ubus, '25.12.6', { rootfsSize: 300 }), /fixed flash layout \(sysupgrade\)/);
	reply = { refused: 'rootfs_size_max', max: 512 };
	await assert.rejects(startOwutUpgrade(r.ubus, '25.12.6', { rootfsSize: 600 }), /at most 512 MB/);
	reply = 'invalid';
	await assert.rejects(startOwutUpgrade(r.ubus, '25.12.6', { add: ['x'] }), /doesn't take these options/);

	const st = status({ sutype: 'combined', rootfsMax: 512 });
	assert.equal(owutOptionsError({ add: ['luci'], remove: ['owut'], rootfsSize: 512 }, st), undefined);
	assert.match(owutOptionsError({ add: ['bad name'] }, st)!, /"bad name" isn't a package name/);
	assert.match(owutOptionsError({ add: ['x.apk'] }, st)!, /isn't a package name/);
	assert.match(owutOptionsError({ remove: ['a', 'a'] }, st)!, /a is there twice/);
	assert.match(owutOptionsError({ add: ['a'], remove: ['a'] }, st)!, /a can't be both added and removed/);
	assert.match(owutOptionsError({ add: Array.from({ length: 33 }, (_, i) => `p${i}`) }, st)!, /At most 32/);
	assert.match(owutOptionsError({ add: ['a'] }, status({ configured: { add: ['b'] } }))!, /adds packages already \(b\)/);
	assert.equal(owutOptionsError({ remove: ['a'] }, status({ configured: { add: ['b'] } })), undefined);
	assert.match(owutOptionsError({ rootfsSize: 0 }, st)!, /whole number of MB, at least 1/);
	assert.match(owutOptionsError({ rootfsSize: 513 }, st)!, /at most 512 MB/);
	assert.equal(owutOptionsError({ rootfsSize: 1024 }, status({ sutype: 'sdcard' })), undefined);
	assert.match(owutOptionsError({ rootfsSize: 100 }, status({ sutype: 'sysupgrade' }))!, /fixed flash layout/);
	assert.match(owutOptionsError({ rootfsSize: 100 }, status())!, /run it again/);
	assert.deepEqual([owutRootfsSizeOffered(st), owutRootfsSizeOffered(status({ sutype: 'sysupgrade' })), owutRootfsSizeOffered(status())], ['yes', 'no', 'unknown']);
	assert.match(OWUT_ROOTFS_NOTE(), /whole disk image/);
});

test('owut status: what the options need, and the owut section\'s own', async () => {
	const r = endpoint(c => (c.object === 'owut-sewr' && c.method === 'status'
		? { result: [0, { enabled: true, setting: 'on', sutype: 'combined-efi', fstype: 'ext4', rootfs_max: 1024, configured: { add: ['luci'], rootfs_size: '256' } }] } : undefined));
	const s = await loadOwutStatus(r.ubus);
	assert.deepEqual([s!.sutype, s!.fstype, s!.rootfsMax, s!.configured], ['combined-efi', 'ext4', 1024, { add: ['luci'], rootfsSize: '256' }]);
});

// the job's replies: running with output, then what's set
function jobRouter() {
	const st: { job: object | null; output: string } = { job: null, output: '' };
	const r = endpoint(c => {
		if (c.object === 'owut-sewr' && c.method === 'upgrade') {
			st.job = owutJob;
			return { result: [0, { started: true, job: owutJob, now: 5 }] };
		}
		if (c.object !== 'sewr-packages' || c.method !== 'job') return undefined;
		return { result: [0, { job: st.job, output: st.output, offset: 0, next: st.output.length, size: st.output.length, generation: 0, now: 9 }] };
	});
	return { ...r, st };
}

test('owut upgrade on the page: started as the session\'s job, followed; once owut hands the image over, the wait\'s start (by owut, the version before)', async () => {
	const r = jobRouter();
	const watch = new JobWatch(r.ubus, { expired: () => {}, ended: () => {} }, 5);
	watch.start();
	const o = new OwutUpgrade(r.ubus, watch, () => 'OpenWrt 25.12.5');
	o.start();
	const s = status();
	await o.upgrade(o.asked(s).asked!, s);
	assert.equal(o.state.error, undefined);
	r.st.output = '$ owut upgrade -v -V 25.12.6\nStatus:   queued\n';
	await until(() => watch.state.job?.action === 'owut_upgrade' && watch.state.text.includes('queued'));
	assert.equal(o.state.started, undefined, 'building: no wait yet');
	r.st.output += 'Image saved : /tmp/firmware.bin\n  Checks complete, image is valid.\n';
	await until(() => o.state.started !== undefined);
	assert.deepEqual({ ...o.state.started!, asked: 0 }, { keep: true, answer: 'started', was: 'OpenWrt 25.12.5', asked: 0, by: 'owut' });
	o.stop();
	watch.stop();
});

test('owut upgrade on the page: one stopped, or failed, never starts the wait', () => {
	const said = 'Checks complete, image is valid.\n';
	assert.equal(owutHandedOver(said), true);
	assert.equal(owutHandedOver('Installing /tmp/firmware.bin and rebooting...\n'), true);
	assert.equal(owutHandedOver('There are no changes to upgrade (see \'--force\')\n'), false);
	for (const job of [{ ...owutJob, running: false, stopped: true }, { ...owutJob, running: false, code: 1 }]) {
		const watch = new (class extends JobWatch {
			show(s: { job: PackageJob; text: string }) {
				this.setState(s);
			}
		})(endpoint(() => undefined).ubus, { expired: () => {}, ended: () => {} });
		const o = new OwutUpgrade(endpoint(() => undefined).ubus, watch, () => '');
		watch.show({ job: job as PackageJob, text: said });
		o.start();
		assert.equal(o.state.started, undefined);
		o.stop();
	}
});

test('owut\'s job in words: its title, how it ended, Stop owut asked, followed on Firmware', () => {
	const j = owutJob as PackageJob;
	assert.equal(jobTitle(j), 'Upgrading the firmware to 25.12.6 (owut)');
	assert.equal(jobTitle({ ...j, running: false, stopped: true }), 'Stopped the firmware upgrade to 25.12.6');
	assert.equal(jobTitle({ ...j, running: false, code: 1 }), 'Couldn\'t upgrade the firmware to 25.12.6');
	assert.match(jobOutcome({ ...j, running: false, code: 1 }), /owut ended with exit status 1 before flashing.*keeps running its firmware/);
	assert.match(jobOutcome({ ...j, running: false, code: 0 }), /without flashing.*nothing to upgrade/);
	assert.match(jobOutcome({ ...j, running: false, stopped: true }), /before owut flashed anything/);
	assert.equal(stopJobQuestion(j), STOP_OWUT);
	assert.equal(stopJobQuestion({ ...j, action: 'update' }), STOP_JOB);
	assert.deepEqual(jobPage(j), { label: 'Firmware', go: { path: '/firmware' } });
	assert.deepEqual(jobPage(undefined), { label: 'Packages', go: { path: '/packages' } });
	assert.equal(jobOutputLabel(j), 'owut\'s output');
	assert.equal(jobWaiting(j), 'Waiting for owut…');
	const n = jobNotice(j, 'Status:   queued\n', true);
	assert.equal(n.title, 'Upgrading the firmware to 25.12.6 (owut)');
	assert.deepEqual(n.actions?.map(a => a.label), ['Output', 'Stop owut', 'Firmware']);
	assert.match(n.actions![1].ask!.text, /^Stop the firmware upgrade now\? owut ends at once/);
});

test('the new firmware notice: Upgrade… (Firmware, owut\'s question asked there) for a session that may; never for a blocked one', () => {
	const check = { ran: Math.floor(Date.now() / 1000) - 60, installed: '25.12.5', newest: '25.12.6', branch: '25.12', snapshot: false, blocked: false, missing: [] };
	const fw = (c: object) => parseFirmwarePart({ check: c, enabled: true } as any)!;
	const [x] = firmwareNotices(fw(check), false, Date.now() / 1000, true);
	assert.equal(x.id, ID.firmware);
	assert.deepEqual(x.actions?.map(a => a.label), ['Upgrade…', 'Firmware', 'Release notes']);
	assert.deepEqual(x.actions?.[0].go, { path: '/firmware', query: { owut: 'upgrade' } });
	assert.equal(owutUpgradeWanted(x.actions?.[0].go?.query), true);
	assert.equal(owutUpgradeWanted({}), false);
	assert.deepEqual(firmwareNotices(fw(check), false, Date.now() / 1000, false)[0].actions?.map(a => a.label), ['Firmware', 'Release notes']);
	const blocked = firmwareNotices(fw({ ...check, blocked: true, missing: ['owut'] }), false, Date.now() / 1000, true);
	assert.deepEqual(blocked.find(n => n.id === ID.firmware)?.actions?.map(a => a.label), ['Firmware', 'Release notes']);
});

test('owut\'s grants: upgrading takes owut-sewr\'s write, sewr-firmware\'s upgrade and the job\'s read; stopping the job\'s stop', () => {
	const all = new Map(owutNeeds.map(a => [accessKey(a), true]));
	assert.deepEqual(owutGrant(all), { see: true, upgrade: true, stop: true });
	const noFlash = new Map(owutNeeds.map(a => [accessKey(a), a.object !== 'sewr-firmware']));
	assert.deepEqual(owutGrant(noFlash), { see: true, upgrade: false, stop: false });
	assert.deepEqual(owutGrant(undefined), { see: false, upgrade: false, stop: false });
});

test('the wait after owut: the router may answer longer before it\'s said not to have started; the packages come back', async () => {
	let now = 0;
	const probe = async (started: Started) => {
		const r = endpoint(() => ({ result: [0, { upgrading: false }] }));
		const w = new UpgradeWatch(r.ubus, started, TERMINAL_CLIENT, { expired: () => {}, failed: () => {} }, { probeMs: 5, now: () => now });
		now = 0;
		w.start();
		now = 20_000;
		await until(() => r.calls.length >= 2);
		await new Promise(res => setTimeout(res, 10));
		const seen = w.getState().seen;
		w.stop();
		return seen;
	};
	const base = { keep: true, answer: 'started' as const, was: '' };
	assert.equal(await probe(base), 'idle');
	assert.equal(await probe({ ...base, by: 'owut' }), 'answering');
	const notes = (s: Started) => upgradeNotes({ seen: 'gone', elapsed: 0 }, s, TERMINAL_CLIENT).map(n => n.text);
	assert.ok(notes(base).includes(PACKAGES_GONE()));
	assert.ok(notes({ ...base, by: 'owut' }).includes(OWUT_PACKAGES_KEPT()));
	assert.ok(!notes({ ...base, by: 'owut' }).includes(PACKAGES_GONE()));

	// back, the session gone: said with the packages kept
	let expired = '';
	const r = endpoint(() => denied);
	const w = new UpgradeWatch(r.ubus, { ...base, was: 'OpenWrt 25.12.5', by: 'owut' }, TERMINAL_CLIENT, { expired: m => (expired = m ?? ''), failed: () => {} }, { probeMs: 5 });
	w.start();
	await until(() => expired !== '');
	assert.match(expired, /it ran OpenWrt 25\.12\.5 before\)\. owut built the image with the packages installed here/);
});

test('after owut hands the image over, Stop is offered nowhere (the notice, Packages, Firmware), and the router refusing it is said', async () => {
	const j = owutJob as PackageJob;
	const over = 'Status:   started\n  Checks complete, image is valid.\n';
	assert.equal(jobStoppable(j, 'Status:   queued\n'), true);
	assert.equal(jobStoppable(j, over), false);
	assert.equal(jobStoppable({ ...j, flashing: true }, ''), false);
	assert.equal(jobStoppable({ ...j, action: 'update' }, over), true, 'apk\'s job: its output says nothing of owut');
	assert.equal(jobStoppable({ ...j, running: false }, ''), false);
	assert.deepEqual(jobNotice(j, over, true).actions?.map(a => a.label), ['Output', 'Firmware']);
	const r = endpoint(c => (c.method === 'stop' ? { result: [0, { refused: 'flashing', job: owutJob, now: 2 }] } : undefined));
	await assert.rejects(stopJob(r.ubus), /handed the image to sysupgrade: it can't be stopped now/);
});

test('the wait starts after owut\'s check while it runs, once lost (sysupgrade ended the runner) or when it says flashing; ended without, never; and is said so', () => {
	const over = '  Checks complete, image is valid.\n';
	const seen = (job: object, text: string) => {
		const watch = new (class extends JobWatch {
			show(s: { job: PackageJob; text: string }) {
				this.setState(s);
			}
		})(endpoint(() => undefined).ubus, { expired: () => {}, ended: () => {} });
		const o = new OwutUpgrade(endpoint(() => undefined).ubus, watch, () => 'v');
		watch.show({ job: job as PackageJob, text });
		o.start();
		const s = o.state.started;
		o.stop();
		return s?.by;
	};
	assert.equal(seen(owutJob, over), 'owut');
	// ended after the check, the runner saying nothing took the image: no wait
	assert.equal(seen({ ...owutJob, running: false, code: 0, ended: 3 }, over), undefined);
	assert.equal(seen({ ...owutJob, running: false, code: 0, ended: 3, handoverFailed: true }, `${over}Installing /tmp/f.bin and rebooting...\n`), undefined);
	assert.equal(seen({ ...owutJob, running: false, lost: true }, over), 'owut');
	assert.equal(seen({ ...owutJob, running: false, code: 0, flashing: true }, ''), 'owut');
	assert.equal(seen({ ...owutJob, running: false, lost: true }, 'Status:   queued\n'), undefined, 'lost before it: not');
	const f = { ...owutJob, running: false, code: 0, flashing: true } as PackageJob;
	assert.equal(jobTitle(f), 'Flashing the firmware to 25.12.6: the router restarts');
	assert.match(jobOutcome(f), /handed the image to sysupgrade, which flashes it and restarts the router/);
	const no = { ...owutJob, running: false, code: 0, handoverFailed: true } as PackageJob;
	assert.equal(jobTitle(no), 'Couldn\'t upgrade the firmware to 25.12.6');
	assert.match(jobOutcome(no), /sysupgrade, which didn't take it.*keeps running its firmware/);
});

test('the wait started while owut ran, given up once its job ends without sysupgrade taking the image', () => {
	const over = '  Checks complete, image is valid.\n';
	const watch = new (class extends JobWatch {
		show(s: { job: PackageJob; text: string }) {
			this.setState(s);
		}
	})(endpoint(() => undefined).ubus, { expired: () => {}, ended: () => {} });
	const o = new OwutUpgrade(endpoint(() => undefined).ubus, watch, () => 'v');
	o.start();
	watch.show({ job: owutJob as PackageJob, text: over });
	assert.equal(o.state.started?.by, 'owut');
	watch.show({ job: { ...owutJob, running: false, code: 0, ended: 3, handoverFailed: true } as PackageJob, text: over });
	assert.equal(o.state.started, undefined);
	assert.match(o.state.error!, /^The upgrade didn't happen: owut handed the image to sysupgrade, which didn't take it/);
	// a lost runner (sysupgrade ended it) isn't given up on
	const o2 = new OwutUpgrade(endpoint(() => undefined).ubus, watch, () => 'v');
	watch.show({ job: { ...owutJob, id: 'b'.repeat(32) } as PackageJob, text: over });
	o2.start();
	watch.show({ job: { ...owutJob, id: 'b'.repeat(32), running: false, lost: true } as PackageJob, text: over });
	assert.equal(o2.state.started?.by, 'owut');
	o.stop();
	o2.stop();
});

test('owut\'s wait given up (the router never restarted): the page as before with why, that job never waited for again; one that ended before the page opened is waited for only if it says flashing', async () => {
	const over = '  Checks complete, image is valid.\n';
	const flashed = { ...owutJob, running: false, code: 0, ended: 3, flashing: true };
	const r = endpoint(c => (c.method === 'job' ? { result: [0, { job: flashed, output: over, offset: 0, next: over.length, size: over.length, generation: 0, now: 9 }] } : undefined));
	// open with the job already over: one that says flashing is waited for, one that doesn't isn't
	for (const [job, waits] of [[flashed, true], [{ ...owutJob, running: false, code: 0, ended: 3 }, false]] as const) {
		const rr = endpoint(c => (c.method === 'job' ? { result: [0, { job, output: over, offset: 0, next: over.length, size: over.length, generation: 0, now: 9 }] } : undefined));
		const w1 = new JobWatch(rr.ubus, { expired: () => {}, ended: () => {} });
		w1.start();
		await until(() => w1.answered);
		const o1 = new OwutUpgrade(rr.ubus, w1, () => '');
		o1.start();
		assert.equal(o1.state.started?.by, waits ? 'owut' : undefined);
		o1.stop();
		w1.stop();
	}
	// seen running here, then given up on: cleared, said, not entered again
	const w2 = new (class extends JobWatch {
		show(s: { job: PackageJob; text: string }) {
			this.setState(s);
		}
	})(r.ubus, { expired: () => {}, ended: () => {} });
	const o2 = new OwutUpgrade(r.ubus, w2, () => '');
	o2.start();
	w2.show({ job: { ...owutJob } as PackageJob, text: over });
	assert.equal(o2.state.started?.by, 'owut');
	o2.gaveUp(OWUT_NOT_RESTARTED());
	assert.equal(o2.state.started, undefined);
	assert.match(o2.state.error!, /^The upgrade didn't happen: owut handed the image to sysupgrade, but the router still answers/);
	w2.show({ job: flashed as PackageJob, text: over });
	assert.equal(o2.state.started, undefined, 'not again');
	o2.stop();
});

test('owut\'s wait: the router still answering is said at 90 s, given up on at 180 s, not a wait forever', async () => {
	let now = 0;
	let failed = '';
	const r = endpoint(() => ({ result: [0, { upgrading: false }] }));
	const w = new UpgradeWatch(r.ubus, { keep: true, answer: 'started', was: '', by: 'owut' }, TERMINAL_CLIENT, { expired: () => {}, failed: why => (failed = why) }, { probeMs: 5, now: () => now });
	w.start();
	now = 91_000;
	await until(() => w.getState().seen === 'idle');
	assert.equal(failed, '', 'not given up at 90 s');
	now = 181_000;
	await until(() => failed !== '');
	assert.equal(failed, OWUT_NOT_RESTARTED());
	const n = r.calls.length;
	await new Promise(res => setTimeout(res, 20));
	assert.equal(r.calls.length, n, 'stopped');
});

test('owut: offered only when the check says not blocked; the hand-over line only at a line\'s start; an exit status after it said as such', () => {
	assert.equal(owutOffer(status({ blocked: undefined })).kind, 'blocked');
	assert.equal(owutHandedOver('  Checks complete, image is valid.\n'), true);
	assert.equal(owutHandedOver('x\nInstalling /tmp/firmware.bin and rebooting...\n'), true);
	assert.equal(owutHandedOver('ERROR: not "Checks complete, image is valid." here\n'), false);
	assert.match(jobOutcome({ ...owutJob, running: false, code: 1, flashing: true } as PackageJob), /handed the image to sysupgrade, then ended with exit status 1: sysupgrade may still flash it/);
});
