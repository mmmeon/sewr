// Packages beyond list/search/start: a package's details, apk's options,
// upgrading everything, an uploaded .apk and the feeds. The replies are
// the shapes the sewr-packages plugin gave in the dev container
// (through packages/sewr/tests/harness.uc), trimmed.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { JobOutput } from '../src/client.ts';
import {
	actionOptions, checkPackageUpload, dependencyParts, dependentsOf, feedErrors, feedLineError, loadFeeds, loadPackageInfo, discardUpload, packageFileError, packageRisk, saveFeed, startAction, uploadPackage,
} from '../src/packages.ts';
import { jobOk, jobOutcome, jobTitle, loadJob, type PackageJob } from '../src/package-job.ts';
import { packagesAccess } from '../src/page-access.ts';
import { TERMINAL_CLIENT, WEB_CLIENT } from '../src/views/common.ts';
import { detailLines, FeedsEditor, filesNote, PackageActions, PackageDetails, PackageUpload, packageActionQuestion, packageButtonLabel, upgradePick, uploadVerdictText } from '../src/views/packages.ts';
import { endpoint } from './router.ts';

const uhttpd = {
	package: {
		name: 'uhttpd', version: '2026.06.16~7b1bec45-r1', installed: true, description: 'uHTTPd is a tiny single threaded HTTP server.',
		depends: ['libblobmsg-json20260213', 'libc', 'libjson-c5'], provides: ['uhttpd-any'], install_if: [], required_by: ['luci-light', 'uhttpd-mod-ubus'],
		license: 'ISC', origin: 'feeds/base/network/services/uhttpd', maintainer: 'A Maintainer <maintainer@example.org>', size: 70289, file_size: 30082,
		files: ['/etc/config/uhttpd', '/etc/init.d/uhttpd', '/usr/sbin/uhttpd', 'relative'],
	},
	lists: { updated: 1790630707, now: 1793731770 },
};
const whois = {
	package: {
		name: 'whois', version: '5.6.4-r1', installed: false, description: 'This client is intelligent…', depends: ['libc'], provides: ['whois-any'],
		install_if: [], required_by: [], license: 'GPL-2.0-only', url: 'https://github.com/rfc1036/whois', size: 78426, file_size: 26005,
	},
	lists: { updated: 1790630707, now: 1793731988 },
};
const checked = {
	size: 1259, sha256: '753c9109058c51c36086e02dff18dcb4ec83f0d5888ef6f213a60df83a997700', signature: 'untrusted', messages: 'the upload: UNTRUSTED signature',
	package: {
		name: 'sewr-def-veth', version: '0.1.0-r1', arch: 'noarch', license: 'MIT', origin: 'packages/sewr-def-veth', description: 'Virtual Ethernet pairs.',
		size: 729, depends: ['kmod-veth>=0', 'libc', 'sewr>=0.1.0', '!sewr-web<0.1.0'], provides: ['sewr-def-veth-any'],
	},
	valid: true, trusted: false,
};
const feeds = {
	files: [
		{ id: 'customfeeds', path: '/etc/apk/repositories.d/customfeeds.list', text: '# add your custom package feeds here\n', version: '37-1', exists: true },
		{ id: 'distfeeds', path: '/etc/apk/repositories.d/distfeeds.list', text: 'https://downloads.openwrt.org/releases/25.12.5/packages/x86_64/base/packages.adb\n', version: '81-2', exists: true },
		{ id: 7 },
	],
	max: 16384,
};

const router = (over: Record<string, (p: any) => object>) => endpoint(c => (c.object === 'sewr-packages' && over[c.method] ? over[c.method](c.params) : undefined));

test('package details: installed (files) and in the lists only; none; a bad name never sent', async () => {
	const r = router({ info: p => ({ result: [0, p.name === 'uhttpd' ? uhttpd : p.name === 'whois' ? whois : { not_found: true, lists: {} }] }) });
	const u = (await loadPackageInfo(r.ubus, 'uhttpd'))!;
	assert.deepEqual([u.installed, u.files, u.requiredBy, u.fileSize, u.license], [true, ['/etc/config/uhttpd', '/etc/init.d/uhttpd', '/usr/sbin/uhttpd'], ['luci-light', 'uhttpd-mod-ubus'], 30082, 'ISC']);
	assert.equal(filesNote(u), undefined);
	const w = (await loadPackageInfo(r.ubus, 'whois'))!;
	assert.deepEqual([w.installed, w.files, w.url], [false, undefined, 'https://github.com/rfc1036/whois']);
	assert.match(filesNote(w)!, /once it's installed/);
	assert.ok(detailLines(w).some(l => l.text === '5.6.4-r1 (in the lists, not installed)'));
	assert.ok(!detailLines(w).some(l => l.label === 'Needed by'));
	assert.equal(await loadPackageInfo(r.ubus, 'nope'), undefined);
	await assert.rejects(loadPackageInfo(r.ubus, '-r'), /name/);
	assert.equal(r.calls.length, 3);
	assert.match(filesNote({ ...u, files: u.files!.slice(0, 2), filesCount: 2500 })!, /first 2 of 2500/);
	assert.match(filesNote({ ...u, files: undefined, filesTooMany: true })!, /Too many/);
});

test('PackageDetails: one at a time, toggled', async () => {
	const r = router({ info: () => ({ result: [0, uhttpd] }) });
	const d = new PackageDetails(r.ubus);
	d.start();
	await d.toggle('uhttpd');
	assert.equal(d.state.info?.name, 'uhttpd');
	await d.toggle('uhttpd');
	assert.deepEqual([d.state.name, d.state.info], [undefined, undefined]);
});

test('dependencies as apk says them', () => {
	assert.deepEqual(dependencyParts('kmod-veth>=0'), { name: 'kmod-veth', constraint: '>=0', conflict: false });
	assert.deepEqual(dependencyParts('!sewr-web<0.1.0'), { name: 'sewr-web', constraint: '<0.1.0', conflict: true });
	assert.deepEqual(dependencyParts('libc'), { name: 'libc', constraint: '', conflict: false });
});

test('options: only those an action takes are sent; untrusted through start_untrusted', async () => {
	assert.deepEqual(actionOptions('update', { simulate: true }), {});
	assert.deepEqual(actionOptions('remove', { simulate: true, overwrite: true, dependents: true }), { simulate: true, dependents: true });
	const job = { id: 'a'.repeat(32), action: 'install', name: 'whois', started: 1, running: true, opts: { simulate: true, overwrite: true } };
	const r = router({
		start: p => ({ result: [0, p.action === 'install_file' ? { refused: 'untrusted' } : p.action === 'remove' ? { refused: 'kept', kept: ['apk-mbedtls'] } : { started: true, job: { ...job, action: p.action } }] }),
		start_untrusted: () => ({ result: [0, { started: true, job: { ...job, action: 'install_file', name: 'sewr-def-veth', file: true, opts: { simulate: true, untrusted: true } } }] }),
	});
	const s = await startAction(r.ubus, 'install', 'whois', { simulate: true, overwrite: true, dependents: true, untrusted: true });
	assert.deepEqual(r.bodies[0][0].params[3], { action: 'install', name: 'whois', simulate: true, overwrite: true });
	assert.deepEqual(s.job.opts, { simulate: true, overwrite: true });
	await startAction(r.ubus, 'update', undefined, { simulate: true });
	assert.deepEqual(r.bodies[1][0].params[3], { action: 'update' });
	await startAction(r.ubus, 'upgrade_all', undefined, { simulate: true });
	assert.deepEqual(r.bodies[2][0].params[3], { action: 'upgrade_all', simulate: true });
	const id = 'b'.repeat(32);
	await assert.rejects(startAction(r.ubus, 'install_file', id), /allow untrusted/);
	const u = await startAction(r.ubus, 'install_file', id, { untrusted: true, simulate: true });
	// start_untrusted installs an upload only: no action, the upload by its id
	assert.deepEqual([r.calls.at(-1), r.bodies.at(-1)[0].params[3]], ['sewr-packages.start_untrusted', { upload: id, simulate: true }]);
	await assert.rejects(startAction(r.ubus, 'install_file', id, { simulate: true }), /allow untrusted/);
	assert.deepEqual(r.bodies.at(-1)[0].params[3], { action: 'install_file', upload: id, simulate: true });
	assert.equal(jobTitle(u.job), 'Simulating installing sewr-def-veth (uploaded)');
	await assert.rejects(startAction(r.ubus, 'install_file', '../x'), /No uploaded package/);
	await assert.rejects(startAction(r.ubus, 'remove', 'libc', { dependents: true }), /would remove apk-mbedtls/);
});

test('simulated jobs and upgrading everything, in words', () => {
	const j = (o: Partial<PackageJob>): PackageJob => ({ id: 'x', action: 'install', name: 'whois', started: 1, running: false, code: 0, ...o });
	assert.equal(jobTitle(j({ opts: { simulate: true } })), 'Simulated installing whois');
	assert.equal(jobTitle(j({ opts: { simulate: true }, code: 2 })), 'Simulation failed: installing whois');
	assert.match(jobOutcome(j({ opts: { simulate: true }, code: 2 })), /would fail.*Nothing changed/);
	assert.equal(jobTitle(j({ action: 'upgrade_all', name: undefined })), 'Upgraded all packages');
	assert.equal(jobTitle(j({ action: 'remove', name: 'uhttpd', opts: { dependents: true }, running: true })), 'Removing uhttpd and what needs it');
});

test('a job whose exit status is only packages an earlier run left broken: done, and why apk says otherwise', async () => {
	const j = (o: Partial<PackageJob>): PackageJob => ({ id: 'x', action: 'upgrade', names: ['sewr', 'sewr-web'], started: 1, running: false, code: 1, earlier: ['base-files'], ...o });
	assert.equal(jobTitle(j({})), 'Upgraded sewr and sewr-web');
	assert.match(jobOutcome(j({})), /^Done\. apk's exit status 1 is base-files, left broken by an earlier apk run, not this one: apk counts it as an error .*; base-files can't write \/rom, which is read-only\)\.$/);
	assert.match(jobOutcome(j({ earlier: ['a', 'b'], code: 2 })), /exit status 2 is a and b, .* counts them .* until they're fixed \(apk fix over SSH, where what failed can work now\)\.$/);
	assert.match(jobOutcome(j({ opts: { simulate: true } })), /^Simulated: nothing changed\. .*base-files, left broken/);
	assert.equal(jobTitle(j({ opts: { simulate: true } })), 'Simulated upgrading sewr and sewr-web');
	// without them, or stopped, lost, still running, a failure as before
	assert.deepEqual([j({ earlier: undefined }), j({ stopped: true }), j({ lost: true }), j({ running: true }), j({ code: -1 })].map(jobOk), [false, false, false, false, false]);
	assert.deepEqual([j({}), j({ code: 0, earlier: undefined })].map(jobOk), [true, true]);
	assert.match(jobOutcome(j({ earlier: undefined })), /exit status 1: its output says why/);
	// read from the router: names only, at most what it sends
	const r = endpoint(c => c.object === 'sewr-packages' && c.method === 'job'
		? { result: [0, { job: { id: 'y'.repeat(32), action: 'upgrade', name: 'sewr', started: 1, running: false, code: 1, ended: 2, earlier: ['base-files', 'a b', 3] }, output: '', offset: 0, next: 0, size: 0, now: 3 }] }
		: undefined);
	assert.deepEqual((await loadJob(r.ubus, new JobOutput()))?.earlier, ['base-files']);
});

test('what is asked: simulating asks nothing, removing with dependents names them, untrusted strongly', () => {
	assert.equal(packageRisk('remove', 'dropbear', WEB_CLIENT, { opts: { simulate: true } }).ask, false);
	assert.equal(packageRisk('remove', 'sewr', WEB_CLIENT, { opts: { simulate: true } }).refused, true);
	const pkgs = [{ name: 'libc', requiredBy: ['a', 'apk-mbedtls'] }, { name: 'a', requiredBy: ['b'] }, { name: 'b', requiredBy: ['a'] }];
	assert.deepEqual(dependentsOf(pkgs, 'libc'), ['a', 'apk-mbedtls', 'b']);
	assert.equal(packageRisk('remove', 'libc', WEB_CLIENT, { opts: { dependents: true }, dependents: dependentsOf(pkgs, 'libc') }).refused, true);
	const q = packageActionQuestion('remove', 'uhttpd', TERMINAL_CLIENT, { opts: { dependents: true }, dependents: ['luci-light', 'uhttpd-mod-ubus'] })!;
	assert.equal(q.label, 'Remove uhttpd and what needs it');
	assert.match(q.detail, /luci-light and uhttpd-mod-ubus/);
	assert.equal(q.strong, true); // uhttpd is what the page talks through
	assert.equal(packageRisk('upgrade_all', undefined, WEB_CLIENT).ask, true);
	assert.equal(packageRisk('install_file', 'x', WEB_CLIENT, { opts: { untrusted: true } }).strong, true);
	assert.equal(packageButtonLabel('install', 'whois', WEB_CLIENT, false, { opts: { simulate: true } }), 'Simulate install');
	assert.equal(upgradePick([{ name: 'a' }, { name: 'b' }], ['a', 'b'], WEB_CLIENT, { simulate: true }).question, undefined);
});

test('feeds: lines the plugin takes, loading, saving only as loaded', async () => {
	for (const ok of ['', '# x', 'https://example.org/x/packages.adb', '@t v3 https://example.org/y/packages.adb main', '/mnt/repo/packages.adb', 'file:///a'])
		assert.equal(feedLineError(ok), undefined, ok);
	for (const bad of ['--allow-untrusted', 'example.org/x', 'https://a b;c', 'v3', 'https://a\u0000']) assert.ok(feedLineError(bad), bad);
	assert.deepEqual(feedErrors('old bad\nnew bad\n', 'old bad\n').map(e => e.line), [2]);
	let version = '37-1';
	const r = router({
		feeds: () => ({ result: [0, feeds] }),
		set_feed: p => ({ result: [0, p.version !== version ? { refused: 'conflict' } : (version = '99-3', { changed: true, version })] }),
	});
	const l = await loadFeeds(r.ubus);
	assert.deepEqual(l.map(f => f.id), ['customfeeds', 'distfeeds']);
	const odd = await loadFeeds(router({ feeds: () => ({ result: [0, { files: [{ id: 'customfeeds', path: '/etc/apk/repositories.d/customfeeds.list', error: 'unreadable' }], max: 16384 }] }) }).ubus);
	assert.deepEqual(odd.map(f => [f.id, f.unreadable]), [['customfeeds', true]]);
	await assert.rejects(saveFeed(router({ set_feed: () => ({ result: [0, { refused: 'invalid_line', line: 3 }] }) }).ubus, 'customfeeds', 'x', '1'), /line 3/);
	assert.equal(await saveFeed(r.ubus, 'customfeeds', 'https://e.org/packages.adb', '37-1'), '99-3');
	assert.deepEqual(r.bodies.at(-1)[0].params[3], { id: 'customfeeds', text: 'https://e.org/packages.adb', version: '37-1' }); // the file by feeds' id
	await assert.rejects(saveFeed(r.ubus, 'customfeeds', 'x', '37-1'), /changed on the router/);
	version = '37-1';
	const e = new FeedsEditor(r.ubus);
	e.start();
	await e.load();
	e.edit('customfeeds', 'not a url');
	await e.save('customfeeds');
	assert.equal(r.calls.filter(c => c.endsWith('set_feed')).length, 2); // an error: not sent
	e.edit('customfeeds', '# mine\nhttps://e.org/packages.adb');
	await e.save('customfeeds');
	assert.deepEqual([e.state.results.customfeeds?.ok, e.text('customfeeds')], [true, '# mine\nhttps://e.org/packages.adb\n']);
});

test('an upload the router refuses: too big, no room; never read as taken', async () => {
	const up = (reply: object) => uploadPackage(router({ upload: () => reply }).ubus, new Uint8Array(100));
	await assert.rejects(up({ result: [0, { refused: 'too_big', max: 33554432 }] }), /at most 32 MiB/);
	await assert.rejects(up({ result: [0, { refused: 'no_room', needed: 1048576, available: 9437184, reserve: 8388608 }] }), /ran out of RAM.*9\.0 MiB free/);
	await assert.rejects(up({ result: [0, { refused: 'later' }] }), /refused/);
});

test('an upload checked or removed while a job installs it, or incomplete: said, never taken as done', async () => {
	const job = { id: 'c'.repeat(32), action: 'install_file', name: 'x', file: true, started: 1, running: true };
	const id = 'd'.repeat(32);
	const busy = { result: [0, { refused: 'busy', what: 'job', job }] };
	await assert.rejects(checkPackageUpload(router({ check_upload: () => busy }).ubus, id), /installing the upload/);
	await assert.rejects(discardUpload(router({ discard: () => busy }).ubus, id), /installing the upload/);
	await assert.rejects(checkPackageUpload(router({ check_upload: () => ({ result: [0, { refused: 'incomplete', received: 5, size: 9 }] }) }).ubus, id), /isn't complete/);
	await assert.rejects(startAction(router({ start: () => ({ result: [0, { refused: 'unchecked' }] }) }).ubus, 'install_file', id), /check it again/);
	await assert.rejects(startAction(router({ start: () => ({ result: [0, { refused: 'invalid' }] }) }).ubus, 'install_file', id), /as a package/);
	await assert.rejects(startAction(router({ start: () => ({ result: [0, { refused: 'incomplete', received: 5, size: 9 }] }) }).ubus, 'install_file', id), /isn't complete/);
});

test('an uploaded package: uploaded, checked, untrusted only when allowed and granted, installed through the actions', async () => {
	const ids: string[] = [];
	const job = { id: 'c'.repeat(32), action: 'install_file', name: 'sewr-def-veth', file: true, started: 1, running: true };
	const r = router({
		upload: p => ({ result: [0, { id: 'd'.repeat(32), received: p.offset + Buffer.from(p.data, 'base64').length, max: 33554432 }] }),
		check_upload: () => ({ result: [0, checked] }),
		discard: () => ({ result: [0, { discarded: true }] }),
		start_untrusted: p => (ids.push(p.upload), { result: [0, { started: true, job }] }),
	});
	const watch = { state: { job: undefined }, poll: async () => {}, expect: () => {}, expectNext: () => {} };
	const actions = new PackageActions(r.ubus, watch);
	actions.start();
	let changed = 0;
	const up = new PackageUpload(r.ubus, { expired: () => {}, changed: () => changed++ });
	up.start();
	const bytes = new Uint8Array(1259).fill(7);
	const info = { max: 33554432, chunk: 36864, reserve: 8388608, memAvailable: 1 << 30, otherUpload: false };
	assert.match(packageFileError(10, 'x.ipk', info)!, /Not an .apk/);
	await up.upload({ name: 'veth.apk', size: bytes.length, open: async () => ({ data: bytes, hash: async () => checked.sha256 }) }, info);
	assert.equal(up.state.checked?.signature, 'untrusted');
	assert.equal(uploadVerdictText(up.state.checked!, 'veth.apk').tone, 'warn');
	assert.match(up.blocked(false)!, /may not install/);
	assert.match(up.blocked(true)!, /Allow untrusted/);
	assert.equal(await up.install(actions, true), false);
	up.allowUntrusted(true);
	assert.equal(up.blocked(true), undefined);
	assert.equal(await up.install(actions, true), true);
	assert.deepEqual(ids, ['d'.repeat(32)]);
	assert.equal(up.state.uploaded, undefined); // the router removes it once apk is done
	assert.ok(changed >= 2);
	const c = await checkPackageUpload(r.ubus, 'd'.repeat(32));
	assert.deepEqual(c.package?.depends, checked.package.depends);
});

test('the new calls\' grants: details and upload limits read, uploads write, the feeds private, untrusted installs a group of their own', () => {
	const acl = JSON.parse(readFileSync(new URL('../../../packages/sewr/root/usr/share/rpcd/acl.d/sewr.json', import.meta.url), 'utf8'));
	const grants = (m: string) => Object.entries<any>(acl).flatMap(([g, x]) => (['read', 'write'] as const).filter(h => x[h]?.ubus?.['sewr-packages']?.includes(m)).map(h => `${g}:${h}`));
	for (const m of [packagesAccess.info.function, 'upload_info']) assert.deepEqual(grants(m), ['sewr-packages:read'], m);
	assert.deepEqual(grants(packagesAccess.feeds.function), ['private-sewr-secret-feeds:read']);
	assert.deepEqual(grants(packagesAccess.setFeed.function), ['private-sewr-secret-feeds:write']);
	for (const m of ['upload', 'check_upload', 'discard']) assert.deepEqual(grants(m), ['sewr-packages:write'], m);
	assert.deepEqual(grants(packagesAccess.untrusted.function), ['sewr-packages-untrusted:write']);
});
