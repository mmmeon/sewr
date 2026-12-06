import { JobOutput, Ubus, UbusError } from '../src/client.ts';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { filterPackages, loadAfterJob, loadInstalled, removalRisk, searchPackages, searchTermError, packageRisk, startAction, upgradeKind, upgradesTogether } from '../src/packages.ts';
import { jobOutcome, jobPoller, jobTitle, JobWatch, type PackageJob, loadJob, stopJob } from '../src/package-job.ts';
import { formatBytes } from '../src/format.ts';
import { loadUpgradeCount, packageNameError } from '../src/packages-common.ts';
import { TERMINAL_CLIENT, WEB_CLIENT } from '../src/views/common.ts';
import {
	jobMeta, packageActionKey, upgradeManyQuestion, upgradePick, neededByText, onlyAskedLabel, packageActionQuestion, PackageActions, packageButtonLabel, packageDetail, packagesSummary, PackageSearch,
	searchResultText, searchTermShown, START_NONE,
} from '../src/views/packages.ts';
import { endpoint } from './router.ts';

// sewr-packages list and upgradable in the dev container (trimmed)
const list = {
	packages: [
		{ name: 'apk-mbedtls', version: '3.0.5-r3', description: 'apk package manager (mbedtls)', size: 232023, world: true },
		{ name: 'ca-bundle', version: '20260601-r1', description: 'System CA certificates as a bundle', size: 230000, world: true, required_by: [] },
		{ name: 'libgcc1', version: '14.3.0-r5', description: 'GCC support library', size: 90000, required_by: ['libc', 'libpthread', '-x'] },
		{ name: 'whois', version: '5.6.4-r1', description: 'Intelligent WHOIS client', size: 78426, world: true },
		{ name: 'bad name', version: '1' },
	],
	lists: { updated: 1791867000, now: 1791867060 },
};
const upgradable = {
	packages: [{ name: 'ca-bundle', version: '20260816-r1', feed: 'base' }, { name: 'gone', version: '2' }],
	lists: { updated: 1791867000 },
};

const router = (over: Record<string, (p: any) => object> = {}) => endpoint(c => {
	if (c.object !== 'sewr-packages') return undefined;
	if (over[c.method]) return over[c.method](c.params);
	if (c.method === 'list') return { result: [0, list] };
	if (c.method === 'upgradable') return { result: [0, upgradable] };
	return undefined;
});

test('packages: installed, with upgrades, in one request; odd names dropped', async () => {
	const r = router();
	const l = await loadInstalled(r.ubus);
	assert.deepEqual(r.requests, [['sewr-packages.list', 'sewr-packages.upgradable']]);
	assert.deepEqual(l.packages.map(p => p.name), ['apk-mbedtls', 'ca-bundle', 'libgcc1', 'whois']);
	assert.deepEqual(l.packages[1], { name: 'ca-bundle', version: '20260601-r1', description: 'System CA certificates as a bundle', size: 230000, world: true, requiredBy: [], upgrade: '20260816-r1', upgradeFeed: 'base' });
	assert.equal(l.packages[2].world, false);
	assert.deepEqual(l.packages[2].requiredBy, ['libc', 'libpthread']);
	assert.deepEqual(l.packages[0].requiredBy, []);
	assert.equal(l.lists.updated, 1791867000);
	assert.deepEqual(l.upgrades.map(p => p.name), ['ca-bundle']); // only installed ones
	assert.equal(l.upgradesError, undefined);
});

test('packages: a failed upgradable still lists what is installed', async () => {
	const l = await loadInstalled(router({ upgradable: () => ({ result: [9] }) }).ubus);
	assert.equal(l.packages.length, 4);
	assert.deepEqual(l.upgrades, []);
	assert.match(l.upgradesError!, /unknown error/);
});

test('packages: without lists, no upgrades are known', async () => {
	const l = await loadInstalled(router({ upgradable: () => ({ result: [0, { packages: [], lists: { updated: null } }] }) }).ubus);
	assert.equal(l.lists.updated, undefined);
	assert.deepEqual(l.upgrades, []);
});

test('packages: lists age by the router\'s clock', async () => {
	const l = await loadInstalled(router({ upgradable: () => ({ result: [9] }) }).ubus);
	assert.deepEqual(l.lists, { updated: 1791867000, age: 60 });
});

test('packages: the overview count', async () => {
	assert.deepEqual(await loadUpgradeCount(router().ubus), { count: 2, listed: true, upgrades: ['ca-bundle 20260816-r1', 'gone 2'] });
	assert.deepEqual(await loadUpgradeCount(router({ upgradable: () => ({ result: [0, { packages: [], lists: { updated: null } }] }) }).ubus), { count: 0, listed: false, upgrades: [] });
});

test('packages: names the plugin takes', () => {
	for (const ok of ['whois', 'luci-app-firewall', 'libstdcpp6', 'kmod-nf-nat6', 'p7zip+x', 'python3-a_b', 'A1', '0ad']) assert.equal(packageNameError(ok), undefined, ok);
	for (const bad of ['', '-v', '--allow-untrusted', '.x', '_x', 'a b', 'a;b', '$(id)', 'a\nb', 'a/b', '../x', 'x=1', 'x>1', 'x<1', 'x~1', 'x@edge', '!x',
		'foo.apk', 'foo.APK', 'x.adb', 'ä', 'a'.repeat(129), 'a\u0000b', '`id`', "a'b"]) assert.ok(packageNameError(bad), JSON.stringify(bad));
	assert.equal(packageNameError('a'.repeat(128)), undefined);
});

test('packages: search terms', () => {
	for (const ok of ['curl', 'ip', 'luci-app', 'lib.so', 'c++']) assert.equal(searchTermError(ok), undefined, ok);
	for (const bad of ['', 'a', '-v', 'a b', '*', 'a*', '$(x)', 'a'.repeat(65), 'é']) assert.ok(searchTermError(bad), bad);
});

test('packages: search sends only a checked term', async () => {
	const r = router({ search: p => ({ result: [0, { packages: [{ name: 'whois', version: '5.6.4-r1', description: 'WHOIS' }, { name: '-x', version: '1' }], descriptions: true, lists: { updated: 5 } }] }) });
	await assert.rejects(searchPackages(r.ubus, 'a b'), /letters/);
	assert.deepEqual(r.calls, []);
	const s = await searchPackages(r.ubus, ' whois ');
	assert.deepEqual(r.bodies[0][0].params[3], { term: 'whois' });
	assert.deepEqual(s, { packages: [{ name: 'whois', version: '5.6.4-r1', description: 'WHOIS' }], descriptions: true, tooMany: false, listed: true });
	const many = await searchPackages(router({ search: () => ({ result: [0, { packages: [], too_many: true, lists: { updated: 5 } }] }) }).ubus, 'ee');
	assert.equal(many.tooMany, true);
});

test('packages: filter by name or description', () => {
	const ps = list.packages.slice(0, 4).map(p => ({ ...p, world: !!p.world, description: p.description ?? '', requiredBy: [] }));
	assert.deepEqual(filterPackages(ps, '').map(p => p.name), ['apk-mbedtls', 'ca-bundle', 'libgcc1', 'whois']);
	assert.deepEqual(filterPackages(ps, 'CA').map(p => p.name), ['ca-bundle']);
	assert.deepEqual(filterPackages(ps, 'support').map(p => p.name), ['libgcc1']);
	assert.deepEqual(filterPackages(ps, ' who ').map(p => p.name), ['whois']);
});

test('packages: starting an action', async () => {
	const job = { id: 'a'.repeat(32), action: 'install', name: 'whois', started: 100, running: true };
	const r = router({ start: p => ({ result: [0, p.name === 'busy' ? { refused: 'busy', what: 'job', job } : p.name === 'sewr' ? { refused: 'kept' } : { started: true, job: { ...job, name: p.name } }] }) });
	await assert.rejects(startAction(r.ubus, 'install', '-v'), /name/);
	await assert.rejects(startAction(r.ubus, 'remove', 'sewr'), /never removes/);
	await assert.rejects(startAction(r.ubus, 'remove', 'apk-mbedtls'), /never removes/);
	assert.deepEqual(r.calls, []); // neither was sent
	const started = await startAction(r.ubus, 'install', 'whois');
	assert.deepEqual(r.bodies[0][0].params[3], { action: 'install', name: 'whois' });
	assert.deepEqual(started, { started: true, job: { ...job, name: 'whois' } });
	assert.deepEqual(await startAction(r.ubus, 'install', 'busy'), { started: false, job });
	await startAction(r.ubus, 'update');
	assert.deepEqual(r.bodies[2][0].params[3], { action: 'update' });
	const old = router({ start: () => ({ result: [0, { refused: 'kept' }] }) });
	await assert.rejects(startAction(old.ubus, 'remove', 'rpcd'), /refused/);
	const needed = router({ start: () => ({ result: [0, { refused: 'required', required_by: ['luci-base', 'rpcd-mod-file', 'rpcd-mod-iwinfo', 'rpcd-mod-luci', 'rpcd-mod-ucode', 'x y'] }] }) });
	await assert.rejects(startAction(needed.ubus, 'remove', 'rpcd'), /rpcd is needed by luci-base, rpcd-mod-file, rpcd-mod-iwinfo, rpcd-mod-luci and 1 more: remove those first/);
	const gone = router({ start: () => ({ result: [0, { refused: 'not_installed' }] }) });
	await assert.rejects(startAction(gone.ubus, 'remove', 'whois'), /isn't installed/);
	await assert.rejects(startAction(router({ start: () => ({ result: [0, { refused: 'later' }] }) }).ubus, 'remove', 'whois'), /refused/);
	// started, but the job file not read back yet: started, the job asked for (AUDIT A-22: it said "didn't start")
	const late = router({ start: () => ({ result: [0, { started: true, job: null }] }), job: () => ({ result: [0, { job: { ...job, name: 'nano' }, output: '', offset: 0, next: 0, size: 0, generation: 0, now: 101 }] }) });
	const l = await startAction(late.ubus, 'install', 'nano');
	assert.equal(l.started, true);
	assert.equal(l.job.name, 'nano');
});

test('packages: job output by offset, with the job\'s id; a new job starts over', async () => {
	const id1 = '1'.repeat(32), id2 = '2'.repeat(32);
	let reply: any = { job: { id: id1, action: 'update', started: 1, running: true }, output: '$ apk update\n', offset: 0, next: 13, size: 13, now: 5 };
	const r = router({ job: () => ({ result: [0, reply] }) });
	const out = new JobOutput();
	let j = await loadJob(r.ubus, out);
	assert.deepEqual(r.bodies[0][0].params[3], { id: '', offset: 0, generation: 0 });
	assert.equal(j?.running, true);
	assert.equal(j?.elapsed, 4);
	assert.equal(out.text, '$ apk update\n');
	assert.equal(out.more, false);
	reply = { job: { id: id1, action: 'update', started: 1, running: false, code: 0, ended: 3 }, output: 'OK: 11247 distinct packages available\n', offset: 13, next: 52, size: 52 };
	j = await loadJob(r.ubus, out);
	assert.deepEqual(r.bodies[1][0].params[3], { id: id1, offset: 13, generation: 0 });
	assert.equal(j?.code, 0);
	assert.equal(j?.elapsed, 2); // ended - started
	assert.equal(out.text, '$ apk update\nOK: 11247 distinct packages available\n');
	// another job: the router sends it from its start (it got id1)
	reply = { job: { id: id2, action: 'install', name: 'x', started: 9, running: false, code: 1, ended: 20 }, output: 'new', offset: 0, next: 3, size: 70000 };
	j = await loadJob(r.ubus, out);
	assert.deepEqual(r.bodies[2][0].params[3], { id: id1, offset: 52, generation: 0 });
	assert.equal(out.id, id2);
	assert.equal(out.text, 'new');
	assert.equal(out.more, true); // ended, but there's more of its output: ask again
	reply = { job: reply.job, output: ' tail', offset: 3, next: 70000, size: 70000 };
	await loadJob(r.ubus, out);
	assert.deepEqual(r.bodies[3][0].params[3], { id: id2, offset: 3, generation: 0 });
	assert.equal(out.text, 'new tail');
	assert.equal(out.more, false);
	// output cut to its tail on the router: from the start again
	reply = { job: reply.job, output: '[cut]\nend', offset: 0, next: 9, size: 9 };
	await loadJob(r.ubus, out);
	assert.equal(out.text, '[cut]\nend');
	reply = { job: null };
	assert.equal(await loadJob(r.ubus, out), undefined);
	assert.equal(out.text, '');
	assert.equal(out.id, undefined);
});

test('packages: output cut on the router: a client behind the cut starts over', async () => {
	const id = '3'.repeat(32);
	const running = { id, action: 'upgrade', name: 'x', started: 1, running: true };
	let reply: any = { job: running, output: 'a'.repeat(100), offset: 0, next: 100, size: 100, generation: 0 };
	const r = router({ job: () => ({ result: [0, reply] }) });
	const out = new JobOutput();
	await loadJob(r.ubus, out);
	assert.equal(out.text.length, 100);
	// cut meanwhile: the router answers generation 1 from the start of the cut file
	reply = { job: running, output: '[sewr: cut]\nb', offset: 0, next: 15, size: 15, generation: 1 };
	await loadJob(r.ubus, out);
	assert.deepEqual(r.bodies[1][0].params[3], { id, offset: 100, generation: 0 });
	assert.equal(out.text, '[sewr: cut]\nb');
	assert.equal(out.generation, 1);
	reply = { job: running, output: 'c', offset: 15, next: 16, size: 16, generation: 1 };
	await loadJob(r.ubus, out);
	assert.deepEqual(r.bodies[2][0].params[3], { id, offset: 15, generation: 1 });
	assert.equal(out.text, '[sewr: cut]\nbc');
	// a reply of another generation that isn't from the start is never appended
	reply = { job: running, output: 'zzz', offset: 16, next: 19, size: 19, generation: 2 };
	await loadJob(r.ubus, out);
	assert.equal(out.text, '');
	assert.equal(out.next, 0);
	assert.equal(out.generation, 2);
	assert.equal(out.more, true);
});

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

test('packages: the job poller polls while it runs, fetches the rest at once, says ended once', async () => {
	const id = '4'.repeat(32);
	const replies: any[] = [
		{ job: { id, action: 'install', name: 'x', started: 1, running: true }, output: 'a', offset: 0, next: 1, size: 1 },
		{ job: { id, action: 'install', name: 'x', started: 1, running: false, code: 0, ended: 2 }, output: 'b', offset: 1, next: 2, size: 3 },
		{ job: { id, action: 'install', name: 'x', started: 1, running: false, code: 0, ended: 2 }, output: 'c', offset: 2, next: 3, size: 3 },
	];
	const r = router({ job: () => ({ result: [0, replies.length > 1 ? replies.shift() : replies[0]] }) });
	let ended = 0, text = '';
	const p = jobPoller(r.ubus, { state: s => void (text = s.text), error: () => {}, expired: () => {}, ended: () => void ended++ }, 5);
	await p.poll();
	await sleep(60);
	p.stop();
	assert.equal(text, 'abc');
	assert.equal(ended, 1);
	assert.equal(r.calls.length, 3); // running, ended with more, the rest; then no more polls
});

test('packages: a job poller stopped during a poll (another ubus client) changes nothing and polls no more', async () => {
	let release!: () => void;
	const gate = new Promise<void>(res => (release = res));
	let calls = 0;
	const fetch = async (_u: string, init: RequestInit) => {
		calls++;
		await gate;
		const body = JSON.parse(init.body as string);
		const list: any[] = Array.isArray(body) ? body : [body];
		const replies = list.map(c => ({ jsonrpc: '2.0', id: c.id, result: [0, { job: { id: 'a'.repeat(32), action: 'update', started: 1, running: true }, output: 'x', offset: 0, next: 1, size: 1 }] }));
		return new Response(JSON.stringify(Array.isArray(body) ? replies : replies[0]));
	};
	const states: unknown[] = [];
	const p = jobPoller(new Ubus({ url: '/ubus', fetch }), { state: s => void states.push(s), error: () => {}, expired: () => {}, ended: () => {} }, 5);
	const first = p.poll();
	p.stop();
	release();
	await first;
	await sleep(40);
	assert.deepEqual(states, []);
	assert.equal(calls, 1);
});

test('packages: a job watch stopped and started again polls again, with its state', async () => {
	const job = { job: { id: 'b'.repeat(32), action: 'update', started: 1, running: false, code: 0, ended: 2 }, output: 'done', offset: 0, next: 4, size: 4 };
	const r = router({ job: () => ({ result: [0, job] }) });
	const w = new JobWatch(r.ubus, { expired: () => {}, ended: () => {} }, 5);
	w.start();
	await sleep(20);
	assert.equal(w.state.text, 'done');
	w.stop();
	const before = r.calls.length;
	w.start();
	await sleep(20);
	assert.equal(r.calls.length, before + 1, 'started again: it polls');
	w.stop();
});

test('packages: one query at a time on the router: busy is said', async () => {
	const busy = { result: [0, { refused: 'busy', what: 'limit' }] };
	await assert.rejects(loadInstalled(router({ list: () => busy }).ubus), /busy/);
	const l = await loadInstalled(router({ upgradable: () => busy }).ubus);
	assert.equal(l.packages.length, 4);
	assert.match(l.upgradesError!, /busy/);
	await assert.rejects(searchPackages(router({ search: () => busy }).ubus, 'curl'), /busy/);
	await assert.rejects(loadUpgradeCount(router({ upgradable: () => busy }).ubus), /busy/);
	await assert.rejects(startAction(router({ start: () => busy }).ubus, 'remove', 'whois'), /busy/);
	// a running job is another kind of busy: that job
	const job = { id: 'a'.repeat(32), action: 'update', started: 1, running: true };
	assert.deepEqual(await startAction(router({ start: () => ({ result: [0, { refused: 'busy', what: 'job', job }] }) }).ubus, 'update'), { started: false, job });
});

test('packages: stopping', async () => {
	const job = { id: 'a'.repeat(32), action: 'install', name: 'x', started: 1, running: false, code: null, stopped: true, ended: 5 };
	const r = router({ stop: () => ({ result: [0, { stopped: true, job }] }) });
	const j = await stopJob(r.ubus);
	assert.equal(j?.stopped, true);
	assert.equal(j?.code, undefined);
	assert.equal(jobTitle(j!), 'Stopped installing x');
	assert.match(jobOutcome(j!), /half installed/);
	assert.match(jobOutcome({ ...j!, action: 'update' }), /update the lists again/);
	await assert.rejects(stopJob(router({ stop: () => ({ result: [0, { refused: 'starting', job }] }) }).ubus), /starting/);
	await assert.rejects(stopJob(router({ stop: () => ({ result: [0, { refused: 'later' }] }) }).ubus), /refused/);
	// none runs: NO_DATA (nothing to act on), not an error
	assert.equal(await stopJob(router({ stop: () => ({ result: [5] }) }).ubus), undefined);
	// a job still running: how long it has run, by the router's clock (now)
	const running = { ...job, running: true, stopped: undefined, ended: undefined, code: undefined, started: 100 };
	assert.equal((await stopJob(router({ stop: () => ({ result: [0, { refused: 'starting', job: running, now: 130 }] }) }).ubus).catch(() => 'refused')), 'refused');
	assert.equal((await stopJob(router({ stop: () => ({ result: [0, { stopped: true, job: running, now: 130 }] }) }).ubus))?.elapsed, 30);
	const s = await startAction(router({ start: () => ({ result: [0, { started: true, job: running, now: 104 }] }) }).ubus, 'install', 'x');
	assert.equal(s.job.elapsed, 4);
});

test('packages: what asks before removing, and how strongly', () => {
	assert.equal(removalRisk('sewr', WEB_CLIENT).refused, true);
	assert.equal(removalRisk('apk-openssl', WEB_CLIENT).refused, true);
	for (const n of ['rpcd', 'rpcd-mod-file', 'uhttpd', 'uhttpd-mod-ubus', 'ucode', 'ucode-mod-fs', 'libucode20230711', 'libubus20251202', 'ubusd', 'dropbear',
		'firewall4', 'netifd', 'base-files', 'busybox', 'procd', 'kernel', 'kmod-nft-core', 'libc', 'uci', 'libubox20260213', 'nftables-json', 'fstools']) {
		const r = removalRisk(n, WEB_CLIENT);
		assert.ok(r.strong && !r.refused, n);
	}
	assert.match(removalRisk('uhttpd', WEB_CLIENT).text, /this page/);
	assert.match(removalRisk('dropbear', WEB_CLIENT).text, /SSH/);
	const w = removalRisk('whois', WEB_CLIENT);
	assert.ok(!w.strong && !w.refused);
	assert.match(w.text, /only it needed/);
});

test('packages: what asks before upgrading', () => {
	assert.equal(packageRisk('upgrade', 'whois', WEB_CLIENT).ask, false);
	assert.equal(packageRisk('install', 'whois', WEB_CLIENT).ask, false);
	assert.equal(packageRisk('update', undefined, WEB_CLIENT).ask, false);
	const u = packageRisk('upgrade', 'uhttpd', WEB_CLIENT);
	assert.ok(u.ask && !u.strong);
	assert.match(u.text!, /reconnect/);
	assert.ok(packageRisk('upgrade', 'kmod-nft-core', WEB_CLIENT).strong);
	assert.ok(packageRisk('remove', 'whois', WEB_CLIENT).ask);
});

test('packages: an upgrade\'s feed: a name or \'\', else none said (a router too old to say)', async () => {
	const ups = [{ name: 'ca-bundle', version: '2', feed: '' }, { name: 'whois', version: '6', feed: 'a/b' }, { name: 'libgcc1', version: '3', feed: 7 }];
	const l = await loadInstalled(router({ upgradable: () => ({ result: [0, { packages: ups, lists: { updated: 1 } }] }) }).ubus);
	assert.deepEqual(l.upgrades.map(p => [p.name, p.upgrade, p.upgradeFeed]), [['ca-bundle', '2', ''], ['libgcc1', '3', undefined], ['whois', '6', undefined]]);
	assert.ok(!('upgradeFeed' in l.upgrades[2]));
});

test('packages: an upgrade by where it comes from', () => {
	const kind = (name: string, upgradeFeed?: string) => upgradeKind({ name, ...(upgradeFeed !== undefined ? { upgradeFeed } : {}) });
	assert.deepEqual(
		[kind('sewr', ''), kind('luci-base', 'luci'), kind('tcpdump', 'packages'), kind('bird2', 'routing'), kind('asterisk', 'telephony'), kind('ffmpeg', 'video')],
		['addon', 'luci', 'apps', 'apps', 'apps', 'apps']);
	assert.deepEqual([kind('rpcd', 'base'), kind('ath10k-firmware', 'target'), kind('odd', 'other'), kind('whois')], ['system', 'system', 'system', 'system']);
	// base-files, the kernel and its modules come with the firmware, whichever feed has them
	assert.deepEqual([kind('base-files', 'base'), kind('kernel', 'target'), kind('kmod-wg', 'kmods'), kind('kmod-x', '')], ['firmware', 'firmware', 'firmware', 'firmware']);
	assert.deepEqual(['addon', 'luci', 'apps', 'system', 'firmware'].map(k => upgradesTogether({ name: k === 'firmware' ? 'kernel' : 'x', upgradeFeed: { addon: '', luci: 'luci', apps: 'packages', system: 'base', firmware: '' }[k] })),
		[true, true, true, false, false]);

	const risk = (name: string, upgradeFeed?: string) => packageRisk('upgrade', name, WEB_CLIENT, { pkg: { name, ...(upgradeFeed !== undefined ? { upgradeFeed } : {}) } });
	// add-ons, LuCI and the application feeds: asked about only for what they restart
	assert.deepEqual([risk('whois', '').ask, risk('luci-app-firewall', 'luci').ask, risk('tcpdump', 'packages').ask], [false, false, false]);
	assert.match(risk('sewr', '').text!, /reconnect/);
	// the system's: OpenWrt's advice, the way to a new release, what it restarts too
	const r = risk('rpcd', 'base');
	assert.ok(r.ask && !r.strong);
	assert.match(r.text!, /^rpcd comes from OpenWrt's base feed\. OpenWrt advises against .*\(Attended Sysupgrade, owut\).* reconnect/);
	assert.match(risk('ath10k-firmware', 'target').text!, /feed for this router's target/);
	assert.match(risk('whois').text!, /may be one of OpenWrt's own .*doesn't say which feed/);
	// the firmware's: strong, and why
	const b = risk('base-files', 'base');
	assert.ok(b.ask && b.strong);
	assert.match(b.text!, /\/rom.*\.apk-new.*openwrt_release/);
	assert.ok(risk('kmod-wg', 'kmods').strong);
	// a simulation asks nothing
	assert.equal(packageRisk('upgrade', 'base-files', WEB_CLIENT, { opts: { simulate: true }, pkg: { name: 'base-files', upgradeFeed: 'base' } }).ask, false);
	assert.ok(packageRisk('remove', 'rpcd', WEB_CLIENT).strong);
});

test('packages view: the summary, a package\'s line, the questions, a search said', async () => {
	const l = await loadInstalled(router().ubus);
	assert.match(packagesSummary(l), /^4 installed · one upgrade\. Package lists updated /);
	assert.equal(packagesSummary({ ...l, lists: {} }), '4 installed. No package lists yet (they\'re kept in RAM, so a restart drops them): update them to see upgrades and search the feeds.');
	assert.equal(packagesSummary({ ...l, lists: { updated: 1, age: 3700 } }).endsWith('updated 1h 1m ago.'), true, packagesSummary({ ...l, lists: { updated: 1, age: 3700 } }));
	assert.equal(onlyAskedLabel(l), 'Only packages asked for (3 of 4; the rest are dependencies)');
	assert.deepEqual(packageDetail(l.packages[1]), { version: '20260601-r1', upgrade: '20260816-r1', rest: ' · 225 KiB' });
	assert.deepEqual(packageDetail(l.packages[2]).rest, ' · ' + formatBytes(90000) + ' · dependency');
	assert.deepEqual(packageDetail({ name: 'whois', version: '5.7' }, '5.6.4-r1'), { version: '5.7', rest: ' · installed (5.6.4-r1)' });
	assert.equal(neededByText(l.packages[2]), 'Needed by libc and libpthread.');
	assert.equal(neededByText(l.packages[3]), undefined);
	assert.equal(packageActionQuestion('install', 'whois', TERMINAL_CLIENT), undefined);
	const q = packageActionQuestion('remove', 'rpcd', TERMINAL_CLIENT)!;
	assert.deepEqual([q.label, q.ask, q.strong, q.refused], ['Remove rpcd', 'Remove rpcd now?', true, false]);
	assert.match(q.detail, /^sewr talks to the router through rpcd/);
	const no = packageActionQuestion('remove', 'sewr', TERMINAL_CLIENT)!;
	assert.deepEqual([no.ask, no.refused, no.strong], ['sewr stays.', true, true]);
	assert.equal(packageButtonLabel('remove', 'whois', WEB_CLIENT, false), 'Remove…');
	assert.equal(packageButtonLabel('install', 'whois', WEB_CLIENT, false), 'Install');
	assert.equal(packageButtonLabel('install', 'whois', WEB_CLIENT, true), 'Install…');
	const found = { packages: [{ name: 'a', version: '1' }, { name: 'b', version: '1' }], descriptions: false, tooMany: false, listed: true, term: 'ab' };
	assert.deepEqual(searchResultText(found), { text: '2 packages match "ab" (too many to show their descriptions).' });
	assert.deepEqual(searchResultText({ ...found, packages: [], descriptions: true }), { text: 'Nothing matches "ab".' });
	assert.deepEqual(searchResultText({ ...found, tooMany: true }), { text: 'Too many packages match "ab": search for something longer.', notice: true });
	assert.equal(searchTermShown('a', false), undefined);
	assert.equal(searchTermShown(' a ', true), 'At least 2 characters');
	assert.equal(jobMeta({ id: 'x', action: 'install', started: 1, running: true, elapsed: 75 }), ' · 1m');
	assert.match(jobMeta({ id: 'x', action: 'install', started: 1, running: false, elapsed: 5, ended: 6 }), /^ · took 5s · ended /);
});

test('PackageActions: one start at a time, the job watched; another running, a refusal, a stop said', async () => {
	const job = { id: 'a'.repeat(32), action: 'install', name: 'whois', started: 100, running: true };
	let start: object = { result: [0, { started: true, job }] };
	let stop: object = { result: [0, { job: { ...job, running: false } }] };
	const r = router({ start: () => start, stop: () => stop });
	const expected: string[] = [];
	let polls = 0, expired = 0;
	const watch = { state: { job: job as PackageJob | undefined }, poll: async () => void polls++, expect: (id: string) => void expected.push(id), expectNext: () => {} };
	const a = new PackageActions(r.ubus, watch, { expired: () => expired++ });
	a.start();
	const going = a.act('install', 'whois');
	assert.equal(a.state.starting, 'install:whois');
	assert.equal(await a.act('remove', 'whois'), false);
	assert.equal(await going, true);
	assert.deepEqual([a.state.starting, expected, polls], [undefined, [job.id], 1]);
	start = { result: [0, { refused: 'busy', what: 'job', job }] };
	assert.equal(await a.act('update'), false);
	assert.deepEqual(a.state.error, { key: 'update:', text: 'Another action runs on the router: Installing whois. Wait for it to end.' });
	start = { result: [0, { refused: 'not_installed' }] };
	await a.act('remove', 'gone');
	assert.deepEqual(a.state.error, { key: 'remove:gone', text: 'gone isn\'t installed (any more)' });
	a.clear();
	a.say('remove:sewr', 'sewr stays.');
	assert.deepEqual(a.state.error, { key: 'remove:sewr', text: 'sewr stays.' });
	// only the job asked about, running as last seen
	await a.stopJob('another');
	assert.deepEqual([a.state.stopError, r.calls.filter(c => c === 'sewr-packages.stop').length], ['It had ended already: nothing was stopped.', 0]);
	await a.stopJob(job.id);
	assert.deepEqual([a.state.stopping, a.state.stopError], [false, undefined]);
	stop = { result: [0, { refused: 'starting', job }] };
	await a.stopJob(job.id);
	assert.equal(a.state.stopError, 'Couldn\'t stop it: It is just starting: try again in a moment');
	r.expired = true;
	assert.equal(await a.act('install', 'x'), false);
	assert.equal(expired, 1);
	assert.equal(a.state.starting, undefined);
});

test('PackageSearch: a checked term only, the later search wins', async () => {
	const r = router({ search: p => ({ result: [0, { packages: [{ name: p.term, version: '1' }], descriptions: true, lists: { updated: 1 } }] }) });
	const s = new PackageSearch(r.ubus, { expired: () => {} });
	s.start();
	assert.equal(await s.search('a'), false);
	assert.deepEqual(r.calls, []);
	const first = s.search('whois');
	assert.equal(s.state.searching, true);
	await Promise.all([first, s.search(' tcpdump ')]);
	assert.deepEqual([s.state.searching, s.state.result?.term, s.state.result?.packages.map(p => p.name)], [false, 'tcpdump', ['tcpdump']]);
});

test('packages: upgrading several at once', async () => {
	const job = { id: 'a'.repeat(32), action: 'upgrade', started: 100, running: true };
	const r = router({ start: p => ({ result: [0, { started: true, job: p.names ? { ...job, names: p.names } : { ...job, name: p.name } }] }) });
	await assert.rejects(startAction(r.ubus, 'upgrade', []), /No package/);
	await assert.rejects(startAction(r.ubus, 'upgrade', ['a', '-v']), /name: -v/);
	await assert.rejects(startAction(r.ubus, 'upgrade', ['a', 'a']), /twice/);
	await assert.rejects(startAction(r.ubus, 'remove', ['a', 'b']), /Only an install or an upgrade/);
	assert.deepEqual(r.calls, []);
	const s = await startAction(r.ubus, 'upgrade', ['ca-bundle', 'whois']);
	assert.deepEqual(r.bodies[0][0].params[3], { action: 'upgrade', names: ['ca-bundle', 'whois'] });
	assert.deepEqual(s.job.names, ['ca-bundle', 'whois']);
	assert.equal(jobTitle(s.job), 'Upgrading ca-bundle and whois');
	assert.equal(jobTitle({ ...s.job, running: false, code: 0, names: ['a', 'b', 'c', 'd'] }), 'Upgraded a, b, c and 1 more');
	await startAction(r.ubus, 'upgrade', ['whois']);
	assert.deepEqual(r.bodies[1][0].params[3], { action: 'upgrade', name: 'whois' });
	assert.equal(packageActionKey('upgrade', ['a', 'b']), 'upgrade:*');
	assert.equal(packageActionKey('upgrade', ['a']), 'upgrade:a');
	const q = upgradeManyQuestion([{ name: 'whois' }, { name: 'uhttpd' }, { name: 'kmod-nft-core' }], WEB_CLIENT);
	assert.equal(q.ask, 'Upgrade 3 packages now?');
	assert.match(q.detail, /uhttpd and kmod-nft-core are part of the system/);
	assert.match(q.detail, /Kernel modules/);
	const plain = upgradeManyQuestion([{ name: 'a', upgradeFeed: '' }, { name: 'b', upgradeFeed: 'luci' }], WEB_CLIENT).detail;
	assert.doesNotMatch(plain, /part of the system|application feeds/);
	// what apk brings along is said every time
	assert.match(plain, /apk upgrades what they need too.*simulate first/);
	assert.match(upgradeManyQuestion([{ name: 'a', upgradeFeed: '' }, { name: 'tcpdump', upgradeFeed: 'packages' }], WEB_CLIENT).detail,
		/tcpdump comes from OpenWrt's application feeds, built for this release/);
});

test('packages: upgrades picked together', () => {
	const ups = [{ name: 'a', upgradeFeed: 'luci' }, { name: 'uhttpd', upgradeFeed: '' }, { name: 'rpcd', upgradeFeed: 'base' }, { name: 'base-files', upgradeFeed: 'base' },
		{ name: 'old' }, { name: 'whois', upgradeFeed: 'packages' }];
	const none = upgradePick(ups, [], WEB_CLIENT);
	assert.deepEqual([none.names, none.question], [[], undefined]);
	const one = upgradePick(ups, ['whois', 'gone'], WEB_CLIENT);
	assert.deepEqual([one.names, one.key, one.question], [['whois'], 'upgrade:whois', undefined]);
	assert.match(upgradePick(ups, ['uhttpd'], WEB_CLIENT).question!.detail, /reconnect/);
	const two = upgradePick(ups, new Set(['whois', 'a']), WEB_CLIENT);
	assert.deepEqual([two.names, two.key, two.question?.ask], [['a', 'whois'], 'upgrade:*', 'Upgrade 2 packages now?']);
	// the system's, the firmware's and a router's that doesn't say where: never picked together
	assert.deepEqual(upgradePick(ups, ups.map(p => p.name), WEB_CLIENT).names, ['a', 'uhttpd', 'whois']);
	assert.deepEqual(upgradePick(ups, ['rpcd', 'base-files', 'old'], WEB_CLIENT).names, []);
});

test('PackageActions: a start rpcd gave up on (TIMEOUT, uncertain) follows the next job: it may still start', async () => {
	const old = { id: 'a'.repeat(32), action: 'install', name: 'x', started: 1, running: false, code: 0 } as PackageJob;
	const r = router({ start: () => ({ result: [7] }) });
	const next: (string | undefined)[] = [];
	let polls = 0;
	const watch = { state: { job: old as PackageJob | undefined }, poll: async () => void polls++, expect: () => {}, expectNext: (p?: string) => void next.push(p) };
	const a = new PackageActions(r.ubus, watch);
	a.start();
	assert.equal(await a.act('install', 'whois'), false);
	assert.deepEqual([next, polls], [[old.id], 1]);
	assert.match(a.state.error!.text, /may have started/);
	// start_untrusted too
	const u = router({ start_untrusted: () => ({ result: [7] }) });
	const b = new PackageActions(u.ubus, watch);
	b.start();
	assert.equal(await b.act('install_file', 'b'.repeat(32), { untrusted: true }), false);
	assert.deepEqual([next.length, polls], [2, 2]);
});

test('PackageActions: a start without a proper answer follows the next job', async () => {
	const old = { id: 'a'.repeat(32), action: 'install', name: 'x', started: 1, running: false, code: 0 } as PackageJob;
	const ubus = new Ubus({ url: 'http://r/ubus', fetch: async () => new Response('<html>restarting</html>') });
	const next: (string | undefined)[] = [];
	let polls = 0;
	const watch = { state: { job: old as PackageJob | undefined }, poll: async () => void polls++, expect: () => {}, expectNext: (p?: string) => void next.push(p) };
	const a = new PackageActions(ubus, watch);
	a.start();
	assert.equal(await a.act('upgrade', ['a', 'b']), false);
	assert.deepEqual([next, polls], [[old.id], 1]);
	assert.equal(a.state.error?.key, 'upgrade:*');
	assert.match(a.state.error!.text, /may have started.*response is not JSON/);
});

test('jobPoller: expectNext ends on the next job that is not the one before', async () => {
	const old = { id: 'a'.repeat(32), action: 'install', name: 'x', started: 1, running: false, code: 0 };
	const fresh = { id: 'b'.repeat(32), action: 'upgrade', names: ['a', 'b'], started: 2, running: false, code: 0, ended: 3 };
	let reply: object = { job: old, output: '', offset: 0, next: 0, size: 0 };
	const r = router({ job: () => ({ result: [0, reply] }) });
	let ended = 0;
	const p = jobPoller(r.ubus, { state: () => {}, error: () => {}, expired: () => {}, ended: () => ended++ }, 10);
	p.expectNext(old.id);
	await p.poll();
	assert.equal(ended, 0); // still the one before
	reply = { job: fresh, output: '', offset: 0, next: 0, size: 0 };
	await p.poll();
	assert.equal(ended, 1);
	p.stop();
});

test('jobPoller: after a start rpcd gave up on, the next job is asked for again, backing off: one appearing on the third poll is shown; none in the window is said', async () => {
	const old = { id: 'a'.repeat(32), action: 'install', name: 'x', started: 1, running: false, code: 0 };
	const fresh = { id: 'b'.repeat(32), action: 'install', name: 'y', started: 2, running: true };
	let polls = 0;
	const r = router({ job: () => ({ result: [0, { job: ++polls >= 3 ? fresh : old, output: '', offset: 0, next: 0, size: 0 }] }) });
	const seen: (string | undefined)[] = [];
	let none = 0;
	const p = jobPoller(r.ubus, { state: s => void seen.push(s.job?.id), error: () => {}, expired: () => {}, ended: () => {} }, 5);
	p.expectNext(old.id, () => none++);
	await p.poll();
	for (let i = 0; i < 100 && !seen.includes(fresh.id); i++) await new Promise(ok => setTimeout(ok, 5));
	p.stop();
	assert.ok(seen.includes(fresh.id), 'the new job shown');
	assert.ok(polls >= 3 && none === 0);

	// none comes: polls back off (not one every interval), then none() once
	let calls = 0;
	const q = jobPoller(router({ job: () => (calls++, { result: [0, { job: old, output: '', offset: 0, next: 0, size: 0 }] }) }).ubus,
		{ state: () => {}, error: () => {}, expired: () => {}, ended: () => {} }, 5);
	let said = 0, saidAt = 0;
	const t0 = Date.now();
	q.expectNext(old.id, () => (said++, saidAt = Date.now() - t0));
	await q.poll();
	for (let i = 0; i < 100 && !said; i++) await new Promise(ok => setTimeout(ok, 5));
	await new Promise(ok => setTimeout(ok, 30));
	q.stop();
	assert.equal(said, 1);
	assert.ok(calls > 2 && calls < 200 / 5, `${calls} polls in the 200 ms window`);
	// the window is 40 intervals, not more: said by its end (the last poll at it)
	assert.ok(saidAt >= 195 && saidAt < 260, `said after ${saidAt} ms`);

	// an error streak doesn't keep it open: the window ends on time
	let failed = 0;
	const e = jobPoller(router({ job: () => (failed++, { result: [9] }) }).ubus, { state: () => {}, error: () => {}, expired: () => {}, ended: () => {} }, 5);
	let ended = 0, endedAt = 0;
	const t1 = Date.now();
	e.expectNext(old.id, () => (ended++, endedAt = Date.now() - t1));
	await e.poll();
	for (let i = 0; i < 100 && !ended; i++) await new Promise(ok => setTimeout(ok, 5));
	e.stop();
	assert.equal(ended, 1);
	assert.ok(endedAt < 260 && failed > 1, `ended after ${endedAt} ms, ${failed} polls`);
});

test('PackageActions: no new job after an unanswered start: said plainly', async () => {
	const r = router({ start: () => ({ result: [7] }) });
	const watch = { state: { job: undefined }, poll: async () => {}, expect: () => {}, expectNext: (_p?: string, none?: () => void) => none?.() };
	const a = new PackageActions(r.ubus, watch);
	a.start();
	await a.act('install', 'whois');
	assert.equal(a.state.error?.text, START_NONE());
});

test('loadInstalled: asked again while rpcd reloads (a cut-off batch, objects gone)', async () => {
	const ok = JSON.stringify([{ jsonrpc: '2.0', id: 1, result: [0, { packages: [{ name: 'whois', version: '1' }], lists: { updated: 5 } }] },
		{ jsonrpc: '2.0', id: 2, result: [0, { packages: [], lists: { updated: 5 } }] }]);
	const gone = JSON.stringify([{ jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'Object not found' } }, { jsonrpc: '2.0', id: 2, error: { code: -32000, message: 'Object not found' } }]);
	const answers = [ok.slice(0, 60), gone, ok];
	let n = 0;
	// ids count up per request: answer with the ids asked
	const ubus = new Ubus({ url: 'http://r/ubus', fetch: async (_u, init) => {
		const ids = JSON.parse(String(init!.body)).map((c: any) => c.id);
		const text = answers[n++].replace(/"id":1/, `"id":${ids[0]}`).replace(/"id":2/, `"id":${ids[1]}`);
		return new Response(text);
	} });
	const l = await loadInstalled(ubus, { delayMs: 1 });
	assert.deepEqual([n, l.packages.map(p => p.name)], [3, ['whois']]);
	n = 0;
	answers.splice(0, 3, gone, gone);
	await assert.rejects(loadInstalled(ubus, { retries: 1, delayMs: 1 }), /Object not found/);
	assert.equal(n, 2);
});

test('jobPoller: rpcd reloading during a job is retried without an error', async () => {
	const id = 'c'.repeat(32);
	let gone = true;
	const r = router({ job: () => (gone ? { error: { code: -32000, message: 'Object not found' } } : { result: [0, { job: { id, action: 'upgrade', name: 'x', started: 1, running: false, code: 0, ended: 2 }, output: '', offset: 0, next: 0, size: 0 }] }) });
	const errors: string[] = [];
	let ended = 0;
	const p = jobPoller(r.ubus, { state: () => {}, error: e => void errors.push(e), expired: () => {}, ended: () => ended++ }, 5);
	p.expect(id);
	await p.poll();
	gone = false;
	await new Promise(ok => setTimeout(ok, 30));
	assert.deepEqual([errors, ended], [[], 1]);
	p.stop();
});

test('after a job: short, quiet tries a lost request is asked again on; the last gets the usual wait, for a router slow to list', async () => {
	const inner = router({}).ubus;
	const clients: unknown[] = [], tried: unknown[] = [];
	const ubus = {
		with: (o: { timeoutMs?: number }) => {
			clients.push(o);
			return { batch: (c: never) => (tried.push(o), o.timeoutMs ? Promise.reject(new UbusError('network', 0, 'timed out')) : inner.batch(c)) };
		},
	} as unknown as Ubus;
	const l = await loadAfterJob(ubus, 1);
	assert.ok(l.packages.length > 0);
	assert.deepEqual(clients, [{ timeoutMs: 6000, quiet: true }, { quiet: true }]);
	assert.deepEqual(tried, [{ timeoutMs: 6000, quiet: true }, { timeoutMs: 6000, quiet: true }, { timeoutMs: 6000, quiet: true }, { quiet: true }]);
});
