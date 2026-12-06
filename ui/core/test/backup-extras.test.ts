// The Backup page's parts beyond making and restoring: a backup with the
// installed packages' list, the files outside /etc as the check lists
// them, the packages the list has and the router doesn't offered for
// install (exactly those the question named), and raw flash, downloaded
// a partition at a time into what the client gives (none listed: no
// section; no such method: none either).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../src/client.ts';
import type { PackageJob } from '../src/package-job.ts';
import { BackupDownload, checkedText, outsideListText, outsideRows, packageListText } from '../src/views/backup.ts';
import { forgetAfterInstall, forgetQuestion, fromText, PackageReinstall, REINSTALL_KEY, REINSTALL_WORDS, reinstallIntroOf, reinstallQuestion, reinstallRows } from '../src/views/backup-packages.ts';
import { FlashBackup, flashButtonText, flashProgressText, flashRowText, type FlashSink } from '../src/views/backup-flash.ts';
import { type JobFollow, PackageActions } from '../src/views/packages.ts';
import { archiveFiles, filesRouter } from './files-router.ts';
import { endpoint } from './router.ts';

const client = { kind: 'web' as const };

class Watch extends Store<{ job?: PackageJob }> implements JobFollow {
	constructor() {
		super({});
	}
	poll = async () => {};
	expect = () => {};
	expectNext = () => {};
}

test('download: with the installed packages\' list once ticked (sysupgrade -k), said with what it holds', async () => {
	const asked: any[] = [];
	const r = filesRouter({}, {
		'sewr-backup.backup': (p: any) => {
			asked.push(p);
			return { result: [0, { id: 'b1', size: 300_000, files: [...archiveFiles, ...(p.packages ? [{ path: 'etc/backup/installed_packages.txt', type: 'file', size: 90 }] : [])], rejected: [], valid: true }] };
		},
	});
	const d = new BackupDownload(r.ubus);
	d.start();
	await d.run(() => 'a.tar.gz');
	assert.deepEqual(asked[0], {});
	assert.equal(packageListText(d.state.done!.backup.info), '');
	d.setPackages(true);
	assert.equal(d.state.done, undefined, 'what was said of the last one goes');
	await d.run(() => 'b.tar.gz');
	assert.deepEqual(asked[1], { packages: true });
	assert.match(packageListText(d.state.done!.backup.info), /It has the list of installed packages/);
	// refused where the router has no package database
	const none = filesRouter({}, { 'sewr-backup.backup': { result: [0, { refused: 'no_packages' }] } });
	const n = new BackupDownload(none.ubus);
	n.start();
	n.setPackages(true);
	await n.run(() => 'c');
	assert.match(n.state.error!, /no package database to list/);
});

test('check: the files outside /etc nothing covers listed, each with what restoring it does', () => {
	const outside = [{ path: 'usr/bin/x', exists: true, package: 'busybox' }, { path: './root/notes', exists: false }];
	const info = { size: 500, files: archiveFiles as any, rejected: [], kept: [], outside, older: false, packages: true, valid: true };
	assert.match(checkedText('b.tar.gz', info).text, /2 of them are outside \/etc and not in Files kept \(listed below\)/);
	assert.match(outsideListText(2), /^Outside \/etc and not in Files kept \(sysupgrade -r restores such files too/);
	assert.deepEqual(outsideRows(outside).map(r => [r.path, r.note]), [
		['/usr/bin/x', 'replaces the router\'s, a file of busybox'],
		['/root/notes', 'not on the router now'],
	]);
});

const list = (packages: [string, string, boolean][], time?: number) => ({ result: [0, { exists: true, ...(time ? { time } : {}), packages: packages.map(([name, from, installed]) => ({ name, from, installed })), skipped: 0 }] });

test('reinstall: the packages the list has and the router doesn\'t, added ones ticked; installed exactly as asked', async () => {
	const calls: any[] = [];
	let pkgs: [string, string, boolean][] = [['tcpdump', 'overlay', false], ['dropbear', 'rom', true], ['kmod-x', 'rom', false], ['luci-app-x', 'overlay', false], ['odd', 'unknown', false]];
	const r = endpoint(c => {
		if (c.object === 'sewr-backup' && c.method === 'package_list') return list(pkgs, 1_700_000_000);
		if (c.object === 'sewr-packages' && c.method === 'start') {
			calls.push(c.params);
			return { result: [0, { started: true, job: { id: 'c'.repeat(32), action: 'install', started: 2, running: true, names: c.params.names } }] };
		}
		return undefined;
	});
	const p = new PackageReinstall(r.ubus);
	p.start();
	await p.load();
	assert.deepEqual(reinstallRows(p.state).map(x => [x.name, x.picked]), [['tcpdump', true], ['luci-app-x', true], ['kmod-x', false], ['odd', false]]);
	assert.match(reinstallIntroOf(p.state), /^A list written .* has 4 packages the router doesn't have: those ticked are installed by name.* Those added after the firmware image are ticked/);
	assert.equal(fromText('rom'), 'came with the image');
	const actions = new PackageActions(r.ubus, new Watch());
	const q = reinstallQuestion(p.state, client, actions.options('install'))!;
	assert.deepEqual(q.names, ['tcpdump', 'luci-app-x']);
	assert.equal(q.ask, 'Install 2 packages now?');
	assert.match(q.detail, /^tcpdump and luci-app-x\. apk installs what they need too/);
	// a question that isn't what's ticked now: nothing sent
	p.pick('kmod-x', true);
	assert.equal(await p.install(actions, client, q.names), false);
	assert.equal(calls.length, 0);
	assert.equal(p.state.error, REINSTALL_WORDS.askedChanged, 'said, not silent');
	const q2 = reinstallQuestion(p.state, client)!;
	assert.deepEqual(q2.names, ['tcpdump', 'luci-app-x', 'kmod-x'], 'in the offer\'s order');
	assert.equal(await p.install(actions, client, q2.names), true);
	assert.deepEqual(calls[0].names, ['tcpdump', 'luci-app-x', 'kmod-x']);
	// simulated: said so
	actions.setOption('simulate', true);
	assert.equal(reinstallQuestion(p.state, client, actions.options('install'))!.label, 'Simulate installing 3 packages');
	// after the job: those installed drop out, the others keep their ticks
	pkgs = pkgs.map(([n, f, i]) => [n, f, i || n === 'tcpdump']);
	p.pick('odd', false);
	await p.load();
	assert.deepEqual(p.state.picked, ['luci-app-x', 'kmod-x']);
	// none ticked: nothing to ask
	p.pick('luci-app-x', false);
	p.pick('kmod-x', false);
	assert.equal(reinstallQuestion(p.state, client), undefined);
	assert.equal(REINSTALL_KEY, 'install:*');
	// simulated: said so in the detail too
	assert.match(reinstallQuestion({ list: p.state.list, picked: ['kmod-x'] }, client, { simulate: true })!.detail, /apk says what it would install.*nothing changes/);
	assert.equal(REINSTALL_WORDS.starting(true), 'Simulating…');
});

test('reinstall: none added: nothing ticked, and said so', async () => {
	const at = (reply: object) => endpoint(c => (c.method === 'package_list' ? { result: [0, reply] } : undefined)).ubus;
	const rom = new PackageReinstall(at({ exists: true, time: 100, packages: [{ name: 'kmod-x', from: 'rom', installed: false }], skipped: 0 }));
	rom.start();
	await rom.load();
	assert.deepEqual(rom.state.picked, []);
	assert.match(reinstallIntroOf(rom.state), /has one package the router doesn't have.*It came with the firmware image .*so it isn't ticked/);
	assert.match(reinstallIntroOf({ list: { exists: true, packages: [{ name: 'a', from: 'rom', installed: false }, { name: 'b', from: 'unknown', installed: false }], skipped: 0 }, picked: [] }), /None of them was added after the firmware image, so nothing is ticked/);
	assert.doesNotMatch(reinstallIntroOf(rom.state), /Those added after/);
	assert.match(reinstallIntroOf({ list: { exists: true, packages: [{ name: 'a', from: 'rom', installed: true }], skipped: 0 }, picked: [] }), /^A list of installed packages .* has no package the router doesn't have\.$/);
});

test('reinstall: the list forgotten only as asked (its time); refused, it\'s read again', async () => {
	const calls: any[] = [];
	let reply: object = { removed: true };
	const r = endpoint(c => {
		if (c.method === 'package_list') return list([['tcpdump', 'overlay', false]], 1_700_000_000);
		if (c.method === 'forget_package_list') return (calls.push(c.params), { result: [0, reply] });
		return undefined;
	});
	const p = new PackageReinstall(r.ubus);
	p.start();
	await p.load();
	const q = forgetQuestion(p.state.list!);
	assert.equal(q.ask, 'Forget the list of installed packages?');
	await p.forget(1);
	assert.equal(calls.length, 0);
	assert.equal(p.state.error, REINSTALL_WORDS.listChanged);
	reply = { refused: 'changed', time: 5 };
	await p.forget(q.time);
	assert.deepEqual(calls[0], { time: 1_700_000_000 });
	assert.match(p.state.error!, /Another list of installed packages is on the router now/);
	assert.equal(p.state.list?.exists, true, 'read again');
	reply = { removed: true };
	await p.forget(q.time);
	assert.equal(p.state.list?.exists, false);
	assert.equal(p.state.error, undefined);
});

test('reinstall: forgetting the list offered after the install this page started went through, not after a simulation or a failure', () => {
	const j = (over: object) => ({ id: 'j', action: 'install' as const, started: 1, running: false, code: 0, ...over });
	assert.equal(forgetAfterInstall(j({}), true), true);
	assert.equal(forgetAfterInstall(j({}), false), false, 'another\'s job');
	assert.equal(forgetAfterInstall(j({ opts: { simulate: true } }), true), false);
	assert.equal(forgetAfterInstall(j({ code: 1 }), true), false);
	assert.equal(forgetAfterInstall(j({ running: true }), true), false);
	assert.equal(forgetAfterInstall(undefined, true), false);
});

test('reinstall: no list, no method (an older sewr), or a failure to read it', async () => {
	const none = new PackageReinstall(endpoint(() => ({ result: [0, { exists: false }] })).ubus);
	none.start();
	await none.load();
	assert.equal(none.state.list?.exists, false);
	assert.deepEqual(reinstallRows(none.state), []);
	const older = new PackageReinstall(endpoint(() => ({ result: [3] })).ubus);
	older.start();
	await older.load();
	assert.equal(older.state.absent, true);
	assert.equal(older.state.loadError, undefined);
	const bad = new PackageReinstall(endpoint(() => ({ result: [0, { refused: 'unreadable', max: 262144 }] })).ubus);
	bad.start();
	await bad.load();
	assert.match(bad.state.loadError!, /can't read \/etc\/backup\/installed_packages\.txt/);
});

const parts = [
	{ index: 0, name: 'u-boot', size: 300_000, erasesize: 65536, readable: true, mounted: 'ro' },
	{ index: 5, name: 'art', size: 65536, erasesize: 65536, readable: false },
];

function flashRouter(over: (p: any) => object | undefined = () => undefined) {
	const bytes = new Uint8Array(300_000).map((_, i) => i % 251);
	return endpoint(({ object, method, params }) => {
		if (object !== 'sewr-backup') return undefined;
		if (method === 'flash_list') return { result: [0, { partitions: parts }] };
		if (method !== 'flash_read') return undefined;
		const o = over(params);
		if (o) return o;
		const part = bytes.subarray(params.offset, params.offset + 262144);
		const next = params.offset + part.length;
		return { result: [0, { data: Buffer.from(part).toString('base64'), offset: params.offset, next, size: bytes.length, end: next >= bytes.length }] };
	});
}

function sink() {
	const got: Uint8Array[] = [];
	const s = { closed: false, discarded: false };
	const to: FlashSink = { write: c => void got.push(c), close: () => (s.closed = true, 'r.mtd0.u-boot.bin'), discard: () => void (s.discarded = true) };
	return { to, got, s };
}

test('flash: the partitions listed, each downloaded into what the client gives, one at a time', async () => {
	const r = flashRouter();
	const f = new FlashBackup(r.ubus);
	f.start();
	await f.load();
	assert.deepEqual(f.state.partitions!.map(p => flashRowText(p)), [
		{ name: 'mtd0: u-boot', detail: '293 KiB, mounted read-only' },
		{ name: 'mtd5: art', detail: '64 KiB' },
	]);
	const k = sink();
	const run = f.run(0, () => k.to);
	assert.equal(f.state.running, 0);
	assert.equal(await f.run(0, () => k.to), false, 'one at a time');
	assert.equal(await run, true);
	assert.equal(k.got.reduce((n, c) => n + c.length, 0), 300_000);
	assert.ok(k.s.closed && !k.s.discarded);
	assert.deepEqual(f.state.done, { index: 0, name: 'r.mtd0.u-boot.bin', size: 300_000 });
	assert.equal(flashButtonText(f.state, 0), 'Download mtd0');
	assert.equal(flashProgressText(f.state, 0), undefined);
	// one the router can't read: said, nothing asked
	let opened = 0;
	assert.equal(await f.run(5, () => (opened++, k.to)), false);
	assert.equal(opened, 0);
	assert.match(f.state.error!.text, /Couldn't download mtd5: The router has no \/dev\/mtdblock5/);
	// the client said no: nothing started
	assert.equal(await f.run(0, () => undefined), false);
	assert.equal(f.state.running, undefined);
});

test('flash: a failed read removes what was written; leaving stops it; none listed or no method: no section', async () => {
	const r = flashRouter(p => (p.offset ? { result: [9] } : undefined));
	const f = new FlashBackup(r.ubus);
	f.start();
	await f.load();
	const k = sink();
	assert.equal(await f.run(0, () => k.to), false);
	assert.ok(k.s.discarded && !k.s.closed);
	assert.match(f.state.error!.text, /Reading the partition failed/);
	const left = new FlashBackup(flashRouter().ubus);
	left.start();
	await left.load();
	const k2 = sink();
	const run = left.run(0, () => k2.to);
	left.stop();
	assert.equal(await run, false);
	assert.ok(k2.s.discarded);
	// stopped from the page: said, the page still on
	const st = new FlashBackup(flashRouter().ubus);
	st.start();
	await st.load();
	const k3 = sink();
	const going = st.run(0, () => k3.to);
	assert.equal(flashButtonText(st.state, 0), 'Stop the download');
	assert.match(flashProgressText(st.state, 0)!, /^Downloading…/);
	st.cancel();
	assert.equal(await going, false);
	assert.ok(k3.s.discarded && !k3.s.closed);
	assert.equal(st.state.error?.text, 'Stopped: nothing was saved.');
	assert.equal(await st.run(0, () => sink().to), true, 'and another can start');
	const empty = new FlashBackup(endpoint(() => ({ result: [0, { partitions: [] }] })).ubus);
	empty.start();
	await empty.load();
	assert.deepEqual(empty.state.partitions, []);
	const older = new FlashBackup(endpoint(() => ({ result: [3] })).ubus);
	older.start();
	await older.load();
	assert.equal(older.state.absent, true);
});
