import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Notices } from '../src/notices.ts';
import { UserActivity } from '../src/activity.ts';
import { loadUpgradeCount } from '../src/packages-common.ts';
import { parseRouterChecks, RouterNotices, type RouterNoticesGrants } from '../src/router-notices.ts';
import {
	changeFirmwareCheck, FIRMWARE_CHECK_WORDS as F, firmwareCheckSetting, firmwareNotices, fnv1a, type FirmwarePart, parseFirmwarePart, releaseNewer, releaseNotesUrl, sayFirmware, sayUpgrades, UPDATE_NOTICE_IDS as ID,
	upgradesFromLists, upgradesFromPart,
} from '../src/update-notices.ts';
import { endpoint } from './router.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const ids = (n: Notices) => n.state.notices.map(x => x.id).sort();
const grants: RouterNoticesGrants = { notices: true, health: false, drift: false, driftSeen: false, upgradable: true, upgradeAll: true, firmwareOptIn: true, firmwareUpgrade: false };

// what sewr-app-owut's check keeps for 25.12.5 on x86/64 (packages/sewr/tests/owut's fixture, as sewr notices passes it)
const check = { ran: Math.floor(Date.now() / 1000) - 3600, installed: '25.12.5', newest: '25.12.6', branch: '25.12', snapshot: false, latest: { '24.10': '24.10.8', '25.12': '25.12.6' }, blocked: false, missing: [] };
const fw = (c: object | null, enabled: boolean | null = true): FirmwarePart => parseFirmwarePart({ check: c, enabled } as any)!;

test('releases compared as owut does: rc before the release, a snapshot never newer', () => {
	assert.ok(releaseNewer('25.12.6', '25.12.5'));
	assert.ok(releaseNewer('25.12.0-rc1', '24.10.8'));
	assert.ok(releaseNewer('25.12.0', '25.12.0-rc5'));
	assert.ok(!releaseNewer('25.12.0-rc5', '25.12.0'));
	assert.ok(!releaseNewer('25.12.5', '25.12.5'));
	assert.ok(!releaseNewer('SNAPSHOT', '25.12.5'));
	assert.ok(!releaseNewer('25.12.6', 'SNAPSHOT'));
	assert.equal(releaseNotesUrl('25.12.6'), 'https://openwrt.org/releases/25.12/notes-25.12.6');
});

test('the hash is the router\'s (FNV-1a, 32 bits)', () => {
	assert.equal(fnv1a(''), '811c9dc5');
	assert.equal(fnv1a('a'), 'e40c292c');
});

test('sewr notices: upgrades and firmware parsed; null kept (no list, not installed); missing left missing', () => {
	const c = parseRouterChecks({ clock_set: true, reboot_pending: false, upgrades: { count: 2, mtime: 5, hash: 'abcd0123' }, firmware: { check, enabled: true } })!;
	assert.deepEqual(c.upgrades, { count: 2, mtime: 5, hash: 'abcd0123' });
	assert.equal(c.firmware?.check?.newest, '25.12.6');
	const d = parseRouterChecks({ clock_set: true, reboot_pending: false, upgrades: null, firmware: null })!;
	assert.equal(d.upgrades, null);
	assert.equal(d.firmware, null);
	const e = parseRouterChecks({ clock_set: true, reboot_pending: false })!;
	assert.ok(!('upgrades' in e) && !('firmware' in e));
	assert.deepEqual(parseFirmwarePart({ check: { failed: 'owut: x', failed_at: 9, series: { branch: '26.06', version: '26.06.0', board: null } }, enabled: false } as any),
		{ check: { failed: 'owut: x', failedAt: 9, series: { branch: '26.06', version: '26.06.0', board: null } }, enabled: false });
});

test('upgrades: info, until dismissed for this set; Packages and Upgrade all (on Packages, asked there)', () => {
	const n = new Notices();
	sayUpgrades(n, upgradesFromPart({ count: 3, mtime: 1, hash: 'abcd0123' }), true);
	const [u] = n.state.notices;
	assert.equal(u.tone, 'info');
	assert.equal(u.title, '3 package upgrades available.');
	assert.equal(u.lasts, 'until-dismissed');
	assert.equal(u.dismissKey, 'upgrades:abcd0123');
	assert.deepEqual(u.actions, [{ label: 'Packages', go: { path: '/packages' } }, { label: 'Upgrade all', go: { path: '/packages', query: { upgrade: 'all' } } }]);
	n.dismiss(ID.upgrades);
	assert.deepEqual(ids(n), []);
	// another set: shown again
	sayUpgrades(n, upgradesFromPart({ count: 4, mtime: 2, hash: 'abcd0124' }), false);
	assert.deepEqual(n.state.notices[0].actions!.map(a => a.label), ['Packages']);
	sayUpgrades(n, upgradesFromPart({ count: 0, mtime: 3, hash: '811c9dc5' }), true);
	assert.deepEqual(ids(n), []);
	// the lists' upgrades: the same set in another order, the same key
	assert.equal(upgradesFromLists(['b 2', 'a 1']).key, upgradesFromLists(['a 1', 'b 2']).key);
	assert.notEqual(upgradesFromLists(['a 1']).key, upgradesFromLists(['a 2']).key);
});

test('firmware: a newer release on the branch, info until dismissed for that version, Firmware and its release notes', () => {
	const [x, ...rest] = firmwareNotices(fw(check), false);
	assert.equal(rest.length, 0);
	assert.equal(x.id, ID.firmware);
	assert.equal(x.tone, 'info');
	assert.equal(x.title, 'New firmware 25.12.6 available.');
	assert.equal(x.dismissKey, 'firmware:25.12.6');
	assert.deepEqual(x.actions, [{ label: 'Firmware', go: { path: '/firmware' } }, { label: 'Release notes', href: 'https://openwrt.org/releases/25.12/notes-25.12.6' }]);
	// up to date: nothing
	assert.deepEqual(firmwareNotices(fw({ ...check, installed: '25.12.6' }), false), []);
	// turned off: nothing (the file goes then anyway)
	assert.deepEqual(firmwareNotices(fw(check, false), false), []);
});

test('firmware: a snapshot is never offered one', () => {
	assert.deepEqual(firmwareNotices(fw({ ...check, installed: 'SNAPSHOT', newest: 'SNAPSHOT', snapshot: true, series: { branch: '25.12', version: '25.12.6', board: true } }), false), []);
});

test('firmware: a newer series only when the board is in it', () => {
	const old = { ...check, installed: '24.10.5', newest: '24.10.8', branch: '24.10' };
	const on = firmwareNotices(fw({ ...old, series: { branch: '25.12', version: '25.12.6', board: true } }), false);
	assert.deepEqual(on.map(x => x.id), [ID.firmware, ID.series]);
	const s = on[1];
	assert.equal(s.title, 'New firmware release series: 25.12.6.');
	assert.equal(s.dismissKey, 'firmware:25.12.6');
	assert.match(s.detail!, /notes-25\.12\.6$/);
	assert.deepEqual(firmwareNotices(fw({ ...old, series: { branch: '25.12', version: '25.12.6', board: null } }), false).map(x => x.id), [ID.firmware]);
	assert.deepEqual(firmwareNotices(fw({ ...old, series: { branch: '25.12', version: '25.12.6', board: false } }), false).map(x => x.id), [ID.firmware]);
});

test('firmware: blocked by owut\'s checks, warn with the missing packages, until dismissed for that release', () => {
	const xs = firmwareNotices(fw({ ...check, blocked: true, missing: ['owut', 'uhttpd'] }), false);
	const b = xs.find(x => x.id === ID.blocked)!;
	assert.equal(b.tone, 'warn');
	assert.equal(b.title, 'Firmware 25.12.6: owut\'s checks would block the upgrade.');
	assert.match(b.detail!, /2 installed packages have no build in it: owut, uhttpd\./);
	assert.equal(b.dismissKey, 'firmware-blocked:25.12.6');
});

test('firmware: packages from another feed are said as left out and reinstalled, not blocking; Upgrade offered', () => {
	const feed = 'https://feed.example/packages.adb';
	const part = parseFirmwarePart({ check: { ...check, reinstall: [{ name: 'blocky', feed }, { name: 'sewr-web', feed }, { name: 7, feed }, 'x'] }, enabled: true } as any)!;
	assert.deepEqual(part.check!.reinstall, [{ name: 'blocky', feed }, { name: 'sewr-web', feed }]);
	const xs = firmwareNotices(part, false, Date.now() / 1000, true);
	assert.deepEqual(xs.map(x => x.id), [ID.firmware]);
	const f = xs[0];
	assert.match(f.detail!, /^2 packages come from other feeds, which the build server doesn't take: the upgrade leaves them out of the image and reinstalls them from their feeds after the restart \(blocky, sewr-web\)\. Release notes: /);
	assert.equal(f.actions?.[0].label, 'Upgrade…');
	const one = firmwareNotices(fw({ ...check, reinstall: [{ name: 'blocky', feed }] }), false)[0];
	assert.match(one.detail!, /^blocky comes from another feed, which the build server doesn't take: the upgrade leaves it out of the image and reinstalls it from that feed after the restart\. /);
});

test('the opt-in: only while unset and the session may write it; Yes and No answer', () => {
	const n = new Notices();
	const said: boolean[] = [];
	sayFirmware(n, fw(null, null), true, yes => said.push(yes));
	assert.deepEqual(ids(n), [ID.optIn]);
	const o = n.state.notices[0];
	assert.equal(o.title, 'Check for new firmware?');
	assert.deepEqual(o.actions, [{ label: 'Yes', run: 'yes' }, { label: 'No', run: 'no' }]);
	n.run(ID.optIn, 'yes');
	n.run(ID.optIn, 'no');
	assert.deepEqual(said, [true, false]);
	sayFirmware(n, fw(null, false), true, () => {});
	assert.deepEqual(ids(n), []);
	sayFirmware(n, fw(null, null), false, () => {});
	assert.deepEqual(ids(n), []);
	// no sewr-app-owut: nothing, what was raised goes
	sayFirmware(n, fw(check), true, () => {});
	assert.deepEqual(ids(n), [ID.firmware]);
	sayFirmware(n, null, true, () => {});
	assert.deepEqual(ids(n), []);
});

// a router answering sewr notices with reply(), sewr-packages upgradable and owut-sewr set_check
function router(reply: () => object, lists = { updated: 100, now: 200 }) {
	let enabled: boolean | null = null;
	const r = endpoint(c => {
		if (c.object === 'sewr' && c.method === 'notices') return { result: [0, { clock_set: true, reboot_pending: false, ...reply(), firmware: { check: null, enabled } }] };
		if (c.object === 'sewr-packages' && c.method === 'upgradable') return { result: [0, { packages: [{ name: 'a', version: '2' }, { name: 'b', version: '3' }], lists }] };
		if (c.object === 'owut-sewr' && c.method === 'set_check') {
			enabled = (c.params as any).enabled;
			return { result: [0, { enabled }] };
		}
		return undefined;
	});
	return r;
}

test('router notices: apk-upgradable\'s list when there; without it the lists sewr reads, while fresh', async () => {
	let part: object | null = { count: 5, mtime: 1, hash: 'abcd0123' };
	const r = router(() => ({ upgrades: part }));
	const n = new Notices();
	const s = new RouterNotices(r.ubus, n, new UserActivity(60_000), { grants: { ...grants, firmwareOptIn: false, firmwareUpgrade: false }, access: undefined, expired: () => {}, intervalMs: 10_000 });
	s.start();
	await sleep(30);
	assert.equal(n.state.notices.find(x => x.id === ID.upgrades)?.title, '5 package upgrades available.');
	assert.equal(r.calls.filter(c => c === 'sewr-packages.upgradable').length, 0);
	part = null;
	s.check();
	await sleep(30);
	const u = n.state.notices.find(x => x.id === ID.upgrades)!;
	assert.equal(u.title, '2 package upgrades available.');
	assert.equal(u.dismissKey, upgradesFromLists(['a 2', 'b 3']).key);
	assert.equal(r.calls.filter(c => c === 'sewr-packages.upgradable').length, 1);
	// the Overview's load raises it too (here: lists too old)
	s.stop();
	const old = router(() => ({ upgrades: null }), { updated: 0, now: 200_000 });
	const m = new Notices();
	const t = new RouterNotices(old.ubus, m, new UserActivity(60_000), { grants: { ...grants, firmwareOptIn: false, firmwareUpgrade: false }, access: undefined, expired: () => {}, intervalMs: 10_000 });
	t.start();
	await sleep(30);
	assert.deepEqual(ids(m), []);
	await loadUpgradeCount(old.ubus);
	assert.deepEqual(ids(m), []);
	t.stop();
});

test('router notices: the opt-in\'s Yes calls set_check and asks again (the notice goes)', async () => {
	const r = router(() => ({}));
	const n = new Notices();
	const s = new RouterNotices(r.ubus, n, new UserActivity(60_000), { grants, access: undefined, expired: () => {}, intervalMs: 10_000 });
	s.start();
	await sleep(30);
	assert.deepEqual(ids(n), [ID.optIn]);
	n.run(ID.optIn, 'yes');
	await sleep(30);
	assert.ok(r.calls.includes('owut-sewr.set_check'));
	assert.deepEqual(ids(n), []);
	s.stop();
});

test('firmware: a check failing three days, or none good for a week, is said (warn, until dismissed for that day)', () => {
	const day = 86400, now = 100 * day;
	const failing = (x: object) => firmwareNotices(fw({ ...check, ...x }), false, now).find(n => n.id === ID.failed);
	// a fresh failure after a good check: not yet
	assert.equal(failing({ ran: now - day, failed: 'owut: ERROR: x', failed_at: now - 100 }), undefined);
	// failing three days since the last good one
	const f = failing({ ran: now - 3 * day, failed: 'owut: ERROR: no route', failed_at: now - 100 })!;
	assert.equal(f.tone, 'warn');
	assert.equal(f.title, 'Firmware check failing: owut: ERROR: no route');
	assert.equal(f.dismissKey, `firmware-failed:${Math.floor((now - 3 * day) / day)}`);
	assert.deepEqual(f.actions, [{ label: 'Firmware', go: { path: '/firmware' } }]);
	// never a good one: not on the first failure (a moment's DNS or WAN), but three days of them
	assert.equal(failing({ ran: undefined, installed: undefined, failed: 'timed out after 600 s', failed_at: now - 5, failed_since: now - 5 }), undefined);
	const n = failing({ ran: undefined, installed: undefined, failed: 'timed out after 600 s', failed_at: now - 5, failed_since: now - 3 * day })!;
	assert.equal(n.title, 'Firmware check failing: timed out after 600 s');
	// keyed on when the failures began: a dismissal holds while they go on
	assert.equal(n.dismissKey, `firmware-failed:${Math.floor((now - 3 * day) / day)}`);
	assert.equal(failing({ ran: undefined, installed: undefined, failed: 'x', failed_at: now + 2 * day, failed_since: now - 3 * day })!.dismissKey, n.dismissKey);
	// a failure older than the good check that followed: nothing
	assert.equal(failing({ ran: now - day, failed: 'x', failed_at: now - 2 * day }), undefined);
	// no good check for a week, whatever the cause (a lost cron line)
	const s = failing({ ran: now - 8 * day })!;
	assert.equal(s.title, 'Firmware check hasn\'t run for 8 days.');
	assert.equal(s.dismissKey, `firmware-failed:stale-${Math.floor((now - 8 * day) / day)}`);
	assert.equal(failing({ ran: now - 6 * day }), undefined);
	// turned off: nothing
	assert.equal(firmwareNotices(fw({ ...check, ran: now - 30 * day }, false), false, now).length, 0);
});

test('the check\'s age by the router\'s clock (sewr notices\' now), not the client\'s', async () => {
	const day = 86400, routerNow = Math.floor(Date.now() / 1000) - 30 * day;
	assert.equal(parseRouterChecks({ clock_set: true, reboot_pending: false, now: routerNow })?.now, routerNow);
	const r = endpoint(c => (c.object === 'sewr' && c.method === 'notices'
		? { result: [0, { clock_set: true, now: routerNow, reboot_pending: false, firmware: { check: { ...check, ran: routerNow - day }, enabled: true } }] } : undefined));
	const n = new Notices();
	const s = new RouterNotices(r.ubus, n, new UserActivity(60_000), { grants: { ...grants, firmwareOptIn: false, firmwareUpgrade: false }, access: undefined, expired: () => {}, intervalMs: 10_000 });
	s.start();
	await sleep(30);
	assert.ok(ids(n).includes(ID.firmware));
	assert.ok(!ids(n).includes(ID.failed), 'a day old by the router\'s clock: not stale');
	s.stop();
});

test('firmware check setting: what sewr settings says of it, and the switch only where the session may write it', () => {
	assert.deepEqual(firmwareCheckSetting(null, true), { text: F.unset, action: { label: F.turnOn, on: true } });
	assert.deepEqual(firmwareCheckSetting(false, true), { text: F.off, action: { label: F.turnOn, on: true } });
	assert.deepEqual(firmwareCheckSetting(true, true), { text: F.on, action: { label: F.turnOff, on: false } });
	assert.deepEqual(firmwareCheckSetting(true, false), { text: F.on });
});

test('firmware check setting: the switch\'s write and what came of it', async () => {
	const answer = (reply: object) => endpoint(c => (c.object === 'owut-sewr' && c.method === 'set_check' ? reply : undefined)).ubus;
	assert.deepEqual(await changeFirmwareCheck(answer({ result: [0, { enabled: true, started: true }] }), true), { ok: true, text: F.turnedOn });
	assert.deepEqual(await changeFirmwareCheck(answer({ result: [0, { enabled: true, started: false }] }), true), { ok: true, text: F.turnedOnLater });
	assert.deepEqual(await changeFirmwareCheck(answer({ result: [0, { enabled: false }] }), false), { ok: true, text: F.turnedOff });
	assert.deepEqual(await changeFirmwareCheck(answer({ result: [8] }), true), { ok: false, text: F.unsupported });
	assert.equal((await changeFirmwareCheck(answer({ result: [9] }), true)).ok, false);
});
