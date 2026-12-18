import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACL_FROM, accessKey, type Ubus, ubusAccess, Uci, uciAccess } from '../src/client.ts';
import { extGuardsNeeds, extListNeeds } from '../src/access.ts';
import { BUILT_IN_ACCESS, driftNeeds, healthMore, healthNeeds, noticesNeeds, searchFormChecks } from '../src/page-access.ts';
import { pageChecks, PAGES } from '../src/pages.ts';
import { Changes, syncNeeds } from '../src/changes.ts';
import { anyExtensions, type ExtFiles, extListStep, loadExtListOnly, loadFollowUp, loadStartup } from '../src/startup.ts';
import { extTexts } from '../src/views/ext-list.ts';
import { board, denied, endpoint, notFound, router, uciRouter } from './router.ts';
import { Ubus as UbusClient } from '../src/client.ts';
import { apartCall } from '../src/load.ts';
import { UserActivity } from '../src/activity.ts';
import { loadHealthCount } from '../src/health-checks.ts';
import { Notices } from '../src/notices.ts';
import { loadOverviewUpgrades } from '../src/packages-common.ts';
import { AccountPrefsStore } from '../src/prefs.ts';
import { ROUTER_NOTICE_IDS, RouterNotices, type RouterNoticesGrants, routerNoticesGrants } from '../src/router-notices.ts';
import { SessionJob } from '../src/session-job.ts';
import { UPDATE_NOTICE_IDS } from '../src/update-notices.ts';

// the extensions' list as the shell's follow-up gets it (only it allowed)
const listExtensions = async (u: Ubus, files: ExtFiles = new Map()) => (await loadFollowUp(u, new Map([[accessKey(extListNeeds[0]), true]]), files)).ext;
// the list's files with their texts, as the checker takes them (views/ext-list.ts)
const listTexts = async (u: Ubus, files: ExtFiles) => extTexts(await listExtensions(u, files), files);

const checks = [ubusAccess('sewr-monitor', 'stats'), uciAccess('dhcp', 'read'), ...syncNeeds, ubusAccess('sewr-ext', 'list')];

function setup() {
	const r = uciRouter();
	r.override = c => (c.object === 'system' && c.method === 'board' ? { result: [0, board] }
		: c.object === 'sewr-ext' ? { result: [0, { files: [] }] } : undefined);
	r.grants.add('ubus:uci:changes');
	r.grants.add('ubus:sewr:pending');
	r.grants.add('ubus:sewr-ext:list');
	return r;
}

// the shell's startup is two requests: the board with every access check,
// then what they allow; the first page's loads come on top
test('startup: two requests, the board with the access checks, then the extensions\' list, staged changes and a waiting apply', async () => {
	const r = setup();
	const s = await loadStartup(r.ubus, checks, true);
	assert.deepEqual(s.board, { hostname: 'router', model: 'TP-Link Archer A7 v5' });
	assert.equal(s.access.get('ubus:uci:changes'), true);
	assert.equal(s.access.get('uci:dhcp:read'), false);
	const f = await loadFollowUp(r.ubus, s.access, new Map());
	assert.deepEqual(r.requests, [
		['system.board', 'session.access', 'session.access', 'session.access', 'session.access', 'session.access'],
		['sewr-ext.list', 'uci.changes', 'sewr.pending'],
	]);
	assert.equal(anyExtensions(f.ext), false);
	// the staged changes from those replies: nothing asked again
	const changes = new Changes(new Uci(r.ubus), { timeout: 30 });
	await changes.sync(f.sync, changes.syncMark());
	assert.equal(r.requests.length, 2);
	assert.equal(changes.state.count, 0);
});

// every check a shell asks at sign-in (the web's startupChecks, the
// terminal's checks: the catalogue's pages, the built-in definitions',
// the bar's, the notices')
const signInChecks = [...pageChecks(PAGES), ...BUILT_IN_ACCESS, ...searchFormChecks, ...syncNeeds, ...extListNeeds, ...extGuardsNeeds, ...driftNeeds, ...healthMore, ...noticesNeeds];

test('startup: every page\'s checks from the session\'s whole ACL, one session.access with the board; the same answers as asked one by one', async () => {
	assert.ok(new Set(signInChecks.map(accessKey)).size >= ACL_FROM);
	const r = setup();
	r.grants.add('ubus:sewr-monitor:stats');
	r.grants.add('uci:dhcp:read');
	const s = await loadStartup(r.ubus, signInChecks, true);
	await loadFollowUp(r.ubus, s.access, new Map());
	assert.deepEqual(r.requests, [['system.board', 'session.access'], ['sewr-ext.list', 'uci.changes', 'sewr.pending']]);
	assert.equal(s.board?.hostname, 'router');
	// an rpcd that doesn't hand out the ACL: asked one by one, a request more
	const old = setup();
	old.grants = r.grants;
	old.aclRefused = true;
	const each = await loadStartup(old.ubus, signInChecks, true);
	assert.equal(old.requests.length, 2);
	assert.deepEqual(old.requests[0], ['system.board', 'session.access']);
	assert.equal(old.requests[1].length, new Set(signInChecks.map(accessKey)).size);
	assert.deepEqual(s.access, each.access);
	assert.equal(s.access.get('ubus:sewr-monitor:stats'), true);
	assert.equal(s.access.get('uci:dhcp:write'), false);
	assert.equal([...s.access.values()].filter(Boolean).length, 5);
});

test('startup keeps the session\'s ACL: a page\'s access answered from it at once, nothing asked; gone with the session\'s memory', async () => {
	const { AccessController } = await import('../src/access-controller.ts');
	const { clearCache } = await import('../src/page-cache.ts');
	clearCache();
	const r = setup();
	r.ubus.sid = '0123456789abcdef0123456789abcdef'; // signed in (an anonymous session's isn't kept)
	r.grants.add('ubus:sewr-monitor:stats');
	await loadStartup(r.ubus, signInChecks, true);
	const asked = r.requests.length;
	const page = [ubusAccess('sewr-monitor', 'stats'), uciAccess('dhcp', 'write')];
	const c = new AccessController(r.ubus, page, { expired: () => assert.fail() });
	assert.equal(c.known, true);
	assert.equal(c.may(page[0]), true);
	assert.equal(c.may(page[1]), false);
	c.start();
	await new Promise(res => setTimeout(res, 0));
	assert.equal(r.requests.length, asked);
	c.stop();
	// signed out (or in again): asked of rpcd
	clearCache();
	const again = new AccessController(r.ubus, page, { expired: () => assert.fail() });
	assert.equal(again.known, false);
	again.start();
	await new Promise(res => setTimeout(res, 0));
	assert.equal(r.requests.length, asked + 1);
	assert.equal(again.may(page[0]), true);
	again.stop();
});

test('startup: again after a reconnect without the board; nothing the session may not use is asked', async () => {
	const r = setup();
	r.grants.clear();
	const s = await loadStartup(r.ubus, checks, false);
	const f = await loadFollowUp(r.ubus, s.access, new Map());
	assert.deepEqual(r.requests, [['session.access', 'session.access', 'session.access', 'session.access', 'session.access']]);
	assert.equal(s.board, undefined);
	assert.deepEqual(f, {});
});

test('startup: an extensions\' list that fails on its own leaves the staged changes\' replies; a gone session throws', async () => {
	const r = setup();
	r.override = c => (c.object === 'sewr-ext' ? { result: [7] } : undefined); // rpcd: timeout
	const s = await loadStartup(r.ubus, checks, false);
	const f = await loadFollowUp(r.ubus, s.access, new Map());
	assert.equal(f.ext, undefined);
	assert.equal(f.extFailed, true, 'failed, not none: pages loaded before stay');
	assert.ok(f.sync?.changes.ok && f.sync.pending.ok);
	// none installed, or not allowed: none, not failed
	r.override = c => (c.object === 'sewr-ext' ? notFound : undefined);
	assert.equal((await loadFollowUp(r.ubus, s.access, new Map())).extFailed, undefined);
	r.override = c => (c.object === 'sewr-ext' ? denied : undefined);
	await assert.rejects(loadFollowUp(r.ubus, s.access, new Map()), (e: any) => e.accessDenied);
});

// uci.changes alone (another ACL group grants it, sewr-settings not):
// rpcd would refuse sewr.pending with "Access denied", which reads as
// the session gone, so neither is asked
test('startup: the staged changes are asked for only with both their calls allowed', async () => {
	const r = setup();
	r.grants.delete('ubus:sewr:pending');
	r.override = c => (c.object === 'sewr' && c.method === 'pending' ? denied
		: c.object === 'sewr-ext' ? { result: [0, { files: [] }] } : undefined);
	const s = await loadStartup(r.ubus, checks, false);
	const f = await loadFollowUp(r.ubus, s.access, new Map());
	assert.equal(f.sync, undefined);
	assert.deepEqual(r.requests[1], ['sewr-ext.list']);
});

test('startup: a gone session throws', async () => {
	const r = setup();
	r.expired = true;
	await assert.rejects(loadStartup(r.ubus, checks, true), (e: any) => e.accessDenied);
});

test('startup: replies from before an apply began or ended since are dropped', async () => {
	const r = setup();
	const uci = new Uci(r.ubus);
	await uci.set('system', 'cfg01e48a', { hostname: 'other' });
	const changes = new Changes(uci, { timeout: 30 });
	const since = changes.syncMark();
	const f = await loadFollowUp(r.ubus, (await loadStartup(r.ubus, checks, false)).access, new Map());
	changes.reset(); // what an apply, a confirm or a new login does to it
	const before = r.requests.length;
	await changes.sync(f.sync, since);
	assert.equal(changes.state.count, 0, 'not taken');
	assert.equal(r.requests.length, before, 'nor asked again');
	await changes.sync(f.sync, changes.syncMark());
	assert.equal(changes.state.count, 1);
	changes.stop();
});

// a Save while the follow-up is on its way: its refresh, asked after, is
// newer than the follow-up's reply, however they come back
test('startup: the follow-up\'s reply to the staged changes doesn\'t replace a newer one\'s', async () => {
	const r = setup();
	const uci = new Uci(r.ubus);
	const changes = new Changes(uci, { timeout: 30 });
	const s = await loadStartup(r.ubus, checks, false);
	const since = changes.syncMark();
	const f = await loadFollowUp(r.ubus, s.access, new Map());
	await uci.set('system', 'cfg01e48a', { hostname: 'other' });
	await changes.refresh();
	assert.equal(changes.state.count, 1);
	await changes.sync(f.sync, since);
	assert.equal(changes.state.count, 1, 'the older reply dropped');
	changes.stop();
});

test('startup: staged changes and an apply waiting, from the follow-up\'s replies', async () => {
	const r = setup();
	const uci = new Uci(r.ubus);
	await uci.set('system', 'cfg01e48a', { hostname: 'other' });
	const s = await loadStartup(r.ubus, checks, false);
	const f = await loadFollowUp(r.ubus, s.access, new Map());
	const before = r.requests.length;
	const changes = new Changes(uci, { timeout: 30 });
	await changes.sync(f.sync, changes.syncMark());
	assert.equal(r.requests.length, before);
	assert.equal(changes.state.count, 1);
	changes.stop();
});

test('extensions\' list: none where the plugin is missing or not allowed; a gone session throws', async () => {
	const list = { files: [{ name: 'big.json', error: 'larger than 65536 bytes' }], skipped: ['UPPER.json'], version: 'dev' };
	assert.deepEqual(await listExtensions(router({ 'sewr-ext.list': { result: [0, list] } }).ubus), list);
	assert.equal(await listExtensions(router({ 'sewr-ext.list': notFound }).ubus), undefined);
	assert.equal(await listExtensions(router({ 'sewr-ext.list': { result: [6] } }).ubus), undefined);
	await assert.rejects(listExtensions(router({ 'sewr-ext.list': denied }).ubus), (e: any) => e.accessDenied);
	assert.equal(anyExtensions(undefined), false);
	assert.equal(anyExtensions({ files: [] }), false);
	assert.equal(anyExtensions({ files: [], skipped: ['UPPER.json'] }), true);
	assert.equal(anyExtensions(list), true);
});

test('extensions\' list: a file\'s text is sent once per key, kept in memory for the run, and dropped when the router stops listing it', async () => {
	const texts: Record<string, string> = { 'a.json': 'A1', 'b.json': 'B1' };
	const keys: Record<string, string> = { 'a.json': '1:1', 'b.json': '1:2' };
	const sent: any[] = [];
	// the plugin: a file's text only when the client doesn't have it by its key
	const r = router({
		'sewr-ext.list': (p: any) => {
			sent.push(p);
			const have = new Map((p.have ?? []).map((h: any) => [h.name, h.key]));
			return { result: [0, { files: Object.keys(texts).map(name => (have.get(name) === keys[name] ? { name, key: keys[name] } : { name, key: keys[name], text: texts[name] })) }] };
		},
	});
	const files: ExtFiles = new Map();
	const first = await listTexts(r.ubus, files);
	assert.deepEqual(sent[0], { have: [] });
	assert.deepEqual(first.map(f => f.text), ['A1', 'B1']);
	// again: nothing sent, the texts from memory
	const again = await listTexts(r.ubus, files);
	assert.deepEqual(sent[1].have, [{ name: 'a.json', key: '1:1' }, { name: 'b.json', key: '1:2' }]);
	assert.deepEqual(again, [{ name: 'a.json', key: '1:1', text: 'A1' }, { name: 'b.json', key: '1:2', text: 'B1' }]);
	// a.json changed (another key): its text sent; b.json removed: forgotten
	texts['a.json'] = 'A2';
	keys['a.json'] = '2:1';
	delete texts['b.json'];
	const third = await listTexts(r.ubus, files);
	assert.deepEqual(third, [{ name: 'a.json', key: '2:1', text: 'A2' }]);
	assert.deepEqual([...files.keys()], ['a.json']);
	// listed without text but not had by that key (a reply crossing another): an error for the file, not a stale text
	const odd = router({ 'sewr-ext.list': { result: [0, { files: [{ name: 'a.json', key: '3:1' }] }] } });
	assert.deepEqual(await listTexts(odd.ubus, files), [{ name: 'a.json', error: 'listed without its text' }]);
	assert.equal(files.size, 0);
	// at most 64 had are sent
	for (let i = 0; i < 70; i++) files.set(`f${i}.json`, { key: '1', text: 'x' });
	await listExtensions(r.ubus, files);
	assert.equal(sent.at(-1).have.length, 64);
});

test('the extensions\' list on its own: listed, missing (an older sewr), or failed (what was listed stands)', async () => {
	const list = { files: [{ name: 'demo.json', key: '1', text: '{}' }] };
	assert.deepEqual(await loadExtListOnly(router({ 'sewr-ext.list': { result: [0, list] } }).ubus, new Map()), { ext: list });
	assert.deepEqual(await loadExtListOnly(router().ubus, new Map()), {});
	assert.deepEqual(await loadExtListOnly(router({ 'sewr-ext.list': { result: [6] } }).ubus, new Map()), { extDenied: true });
	const warn = console.warn;
	console.warn = () => {};
	try {
		assert.deepEqual(await loadExtListOnly(router({ 'sewr-ext.list': { result: [9] } }).ubus, new Map()), { extFailed: true });
	} finally {
		console.warn = warn;
	}
	await assert.rejects(loadExtListOnly(endpoint(() => denied).ubus, new Map()));
});

test('the extensions as new answers have them: none when the list is denied (what was listed before goes), kept when it failed, loaded when it has any', () => {
	const yes = new Map([[accessKey(extListNeeds[0]), true]]);
	const no = new Map([[accessKey(extListNeeds[0]), false]]);
	const listed = { files: [{ name: 'demo.json', key: '1', text: '{}' }] };
	assert.equal(extListStep(no, { ext: listed }), 'none');
	assert.equal(extListStep(no, {}), 'none');
	assert.equal(extListStep(yes, { extFailed: true }), 'keep');
	assert.equal(extListStep(yes, {}), 'none');
	assert.equal(extListStep(yes, { ext: { files: [] } }), 'none');
	assert.equal(extListStep(yes, { ext: listed }), 'load');
	// ext.d refused by the router (not a directory only root may change):
	// loaded, so the list says so, not read as no extensions (AUDIT A-7)
	assert.equal(extListStep(yes, { ext: { refused: 'unsafe_dir', version: 'dev' } }), 'load');
	assert.equal(extListStep(yes, { ext: { files: [], skipped: ['x.json'] } }), 'load');
});

// the Overview's configs changed outside sewr: their two access checks
// ride the first request (the shells add driftNeeds to theirs); drift
// itself is the Overview's, asked once those answers allow it
test('startup: the drift checks ride the first request, two session.access more, and nothing asks drift', async () => {
	const r = setup();
	r.grants.add('ubus:sewr:drift');
	const s = await loadStartup(r.ubus, [...checks, ...driftNeeds], true);
	await loadFollowUp(r.ubus, s.access, new Map());
	assert.deepEqual(r.requests, [
		['system.board', 'session.access', 'session.access', 'session.access', 'session.access', 'session.access', 'session.access', 'session.access'],
		['sewr-ext.list', 'uci.changes', 'sewr.pending'],
	]);
	assert.equal(s.access.get('ubus:sewr:drift'), true);
	assert.equal(s.access.get('ubus:sewr:drift_seen'), false);
});

// the Health page's checks (its count on the Overview): what it reads
// beyond its own needs rides the first request too (the shells add
// healthMore), each check once; nothing asks the page's reads
test('startup: the Health page\'s checks ride the first request, each once, and nothing reads health', async () => {
	const r = setup();
	const s = await loadStartup(r.ubus, [...checks, ...healthNeeds.read, ...healthNeeds.write, ...healthMore, ...healthMore], true);
	await loadFollowUp(r.ubus, s.access, new Map());
	assert.equal(r.requests.length, 2);
	assert.deepEqual(r.requests[0], ['system.board', ...Array(5 + 3 + 5).fill('session.access')]);
	assert.deepEqual(r.requests[1], ['sewr-ext.list', 'uci.changes', 'sewr.pending']);
});

// --- what the session asks right after sign-in, beyond the shell's two
// requests: the session's job, the login's preferences and the router's
// notices (one request), Health's count and the lists' upgrades (each
// once, the Overview's load and the notices' sharing one in flight)

// a router answering what the shell and the Overview ask after sign-in;
// hold(call) keeps a request with that call unanswered until released
function afterSignIn(answer: (c: { object: string; method: string }) => object | undefined = () => undefined) {
	const r = endpoint(c => answer(c) ?? (
		c.object === 'sewr' && c.method === 'notices' ? { result: [0, { clock_set: false, reboot_pending: false, job: null, upgrades: null }] }
		: c.object === 'sewr' && c.method === 'prefs' ? { result: [0, { user: 'root', prefs: {} }] }
		: c.object === 'sewr' && c.method === 'committed' ? { result: [0, { configs: {} }] }
		: c.object === 'system' && c.method === 'info' ? { result: [0, { uptime: 1, memory: { total: 1, free: 1 }, root: { total: 100_000, used: 10_000, free: 90_000 } }] }
		: c.object === 'sewr-packages' && c.method === 'upgradable' ? { result: [0, { packages: [{ name: 'a', version: '2' }], lists: { updated: 100, now: 200 } }] }
		: c.object === 'sewr-packages' && c.method === 'job' ? { result: [0, {}] }
		: undefined));
	const held = new Map<string, () => void>();
	const gates = new Map<string, Promise<void>>();
	const hold = (key: string) => gates.set(key, new Promise<void>(res => held.set(key, res)));
	const release = (key: string) => {
		held.get(key)?.();
		gates.delete(key);
	};
	const fetch = async (url: string, init: RequestInit) => {
		const body = String(init.body);
		for (const [key, gate] of gates) if (body.includes(`"${key.split('.')[0]}","${key.split('.')[1]}"`)) await gate;
		return r.fetch(url, init);
	};
	// as the shells make theirs: the same moment's calls in one request
	return Object.assign(r, { ubus: new UbusClient({ url: '/ubus', fetch, merge: { apart: apartCall } }), hold, release });
}

const grants: RouterNoticesGrants = { ...routerNoticesGrants(undefined), notices: true, health: true, upgradable: true };
const sleep = (ms: number) => new Promise(res => setTimeout(res, ms));
const asked = (r: { calls: string[] }, call: string) => r.calls.filter(c => c === call).length;

test('after sign-in: the session\'s job, the login\'s preferences and the router\'s notices go in one request', async () => {
	const r = afterSignIn();
	const n = new Notices();
	const a = new UserActivity(60_000);
	const job = new SessionJob(r.ubus, n, a, { mayStop: false, expired: () => {}, output: () => {} });
	const prefs = new AccountPrefsStore(r.ubus);
	const s = new RouterNotices(r.ubus, n, a, { grants: { ...grants, health: false, upgradable: false }, access: undefined, expired: () => {}, job, prefs });
	// as the shells start them, in one go
	job.start();
	void prefs.load();
	s.start();
	await sleep(30);
	assert.deepEqual(r.requests, [['sewr-packages.job', 'sewr.prefs', 'sewr.notices']]);
	assert.ok(job.watch.answered);
	assert.equal(prefs.state.status, 'ok');
	assert.ok(n.state.notices.some(x => x.id === ROUTER_NOTICE_IDS.clock));
	s.stop();
	job.stop();
});

test('after sign-in: in that request each call\'s failure is its own caller\'s', async () => {
	// the preferences refused (no grant), the notices timing out: the job known, each of the others as alone
	const r = afterSignIn(c => (c.object === 'sewr' && c.method === 'prefs' ? { result: [6] }
		: c.object === 'sewr' && c.method === 'notices' ? { result: [7] } : undefined));
	const n = new Notices();
	const a = new UserActivity(60_000);
	let expired = 0;
	const job = new SessionJob(r.ubus, n, a, { mayStop: false, expired: () => expired++, output: () => {} });
	const prefs = new AccountPrefsStore(r.ubus);
	const s = new RouterNotices(r.ubus, n, a, { grants: { ...grants, health: false, upgradable: false }, access: undefined, expired: () => expired++, job, prefs, intervalMs: 60_000 });
	job.start();
	void prefs.load();
	s.start();
	await sleep(30);
	assert.deepEqual(r.requests, [['sewr-packages.job', 'sewr.prefs', 'sewr.notices']]);
	assert.equal(prefs.state.status, 'none', 'the refusal the preferences\' own');
	assert.ok(job.watch.answered);
	assert.equal(job.watch.state.error, undefined);
	assert.equal(expired, 0);
	assert.deepEqual(n.state.notices, [], 'the notices\' failure theirs: nothing said, asked again next time');
	// the session gone: each caller hears it from its own call
	const g = afterSignIn(c => (c.object === 'sewr' && c.method === 'notices' ? denied : undefined));
	let gone = 0;
	const job2 = new SessionJob(g.ubus, n, a, { mayStop: false, expired: () => assert.fail('the job\'s call answered'), output: () => {} });
	const s2 = new RouterNotices(g.ubus, n, a, { grants: { ...grants, health: false, upgradable: false }, access: undefined, expired: () => gone++, job: job2 });
	job2.start();
	s2.start();
	await sleep(30);
	assert.deepEqual(g.requests, [['sewr-packages.job', 'sewr.notices']]);
	assert.equal(gone, 1);
	assert.ok(job2.watch.answered);
	s2.stop();
	job2.stop();
	s.stop();
	job.stop();
});

test('after sign-in: Health\'s count once, the notices\' load and the Overview\'s sharing it; a later load asks again', async () => {
	const r = afterSignIn();
	const n = new Notices();
	const s = new RouterNotices(r.ubus, n, new UserActivity(60_000), { grants: { ...grants, notices: false, upgradable: false }, access: undefined, expired: () => {} });
	r.hold('sewr.committed');
	s.start();
	const overview = loadHealthCount(r.ubus, undefined);
	await sleep(10);
	r.release('sewr.committed');
	assert.deepEqual(await overview, []);
	await sleep(10);
	assert.equal(asked(r, 'sewr.committed'), 1);
	// nothing kept: the next load (a reload, after an apply) asks the router
	await loadHealthCount(r.ubus, undefined);
	assert.equal(asked(r, 'sewr.committed'), 2);
	s.applied();
	await sleep(10);
	assert.equal(asked(r, 'sewr.committed'), 3);
	s.stop();
});

test('after sign-in: the lists\' upgrades once, whether the Overview\'s load is under way or done when the notices say they\'re wanted', async () => {
	// under way
	const r = afterSignIn();
	const n = new Notices();
	const s = new RouterNotices(r.ubus, n, new UserActivity(60_000), { grants: { ...grants, health: false }, access: undefined, expired: () => {} });
	r.hold('sewr-packages.upgradable');
	const overview = loadOverviewUpgrades(r.ubus);
	s.start();
	await sleep(10);
	r.release('sewr-packages.upgradable');
	assert.equal(await overview, 1);
	await sleep(10);
	assert.equal(asked(r, 'sewr-packages.upgradable'), 1);
	assert.ok(n.state.notices.some(x => x.id === UPDATE_NOTICE_IDS.upgrades));
	// nothing kept: after an apply they're asked again
	s.applied();
	await sleep(10);
	assert.equal(asked(r, 'sewr-packages.upgradable'), 2);
	s.stop();

	// done before the notices' reply
	const q = afterSignIn();
	const m = new Notices();
	const t = new RouterNotices(q.ubus, m, new UserActivity(60_000), { grants: { ...grants, health: false }, access: undefined, expired: () => {} });
	q.hold('sewr.notices');
	t.start();
	await sleep(1); // (the notices' request sent: asked in the same moment, the load would go in it)
	assert.equal(await loadOverviewUpgrades(q.ubus), 1);
	q.release('sewr.notices');
	await sleep(10);
	assert.equal(asked(q, 'sewr-packages.upgradable'), 1);
	assert.ok(m.state.notices.some(x => x.id === UPDATE_NOTICE_IDS.upgrades));
	t.stop();
});
