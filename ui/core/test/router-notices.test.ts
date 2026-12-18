import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { Notices } from '../src/notices.ts';
import { UserActivity } from '../src/activity.ts';
import { DriftCheck } from '../src/drift.ts';
import { loadHealthCount } from '../src/health-checks.ts';
import { parseRouterChecks, ROUTER_NOTICE_IDS as ID, RouterNotices, type RouterNoticesGrants, routerNoticesGrants, sayDrift, sayHealth, sayRouterChecks } from '../src/router-notices.ts';
import { SessionJob } from '../src/session-job.ts';
import type { ExternalRollbacks } from '../src/external.ts';
import { accessKey } from '../src/client.ts';
import { driftAccess, healthNeeds, noticesAccess } from '../src/page-access.ts';
import { endpoint } from './router.ts';

// time passes only as a test says (mock.timers), a millisecond at a time,
// what each one set off settled (the fake router's replies, the timers
// they set) before the next: the same order as real time, without its load
beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'setInterval'] }));
afterEach(() => mock.timers.reset());
const settle = async () => {
	for (let i = 0; i < 20; i++) await new Promise(r => setImmediate(r));
};
const sleep = async (ms: number) => {
	await settle();
	for (let i = 0; i < ms; i++) {
		mock.timers.tick(1);
		await settle();
	}
};
const ids = (n: Notices) => n.state.notices.map(x => x.id).sort();
const all: RouterNoticesGrants = { notices: true, health: false, drift: false, driftSeen: false, upgradable: false, upgradeAll: false, firmwareOptIn: false, firmwareUpgrade: false };
const jid = 'a'.repeat(32);

test('sewr notices: parsed, a missing part left missing; not a reply, undefined', () => {
	assert.deepEqual(parseRouterChecks({ clock_set: true, reboot_pending: false }), { clockSet: true, rebootPending: false });
	assert.deepEqual(parseRouterChecks({ clock_set: false, reboot_pending: true, root_password: null, initramfs: true, job: null }),
		{ clockSet: false, rebootPending: true, rootPassword: null, initramfs: true, job: null });
	assert.deepEqual(parseRouterChecks({ clock_set: true, reboot_pending: false, job: { id: jid, running: true, extra: 1 } })?.job, { id: jid, running: true });
	assert.equal(parseRouterChecks({ clock_set: 'yes', reboot_pending: false }), undefined);
	assert.equal(parseRouterChecks(null), undefined);
});

test('router checks as notices: raised while they hold, cleared after; a part missing raises nothing', () => {
	const n = new Notices();
	sayRouterChecks(n, { clockSet: false, rebootPending: true, rootPassword: false, initramfs: true });
	assert.deepEqual(ids(n), [ID.clock, ID.initramfs, ID.reboot, ID.rootPassword].sort());
	const root = n.state.notices.find(x => x.id === ID.rootPassword)!;
	assert.equal(root.tone, 'bad');
	assert.deepEqual(root.actions, [{ label: 'Administration', go: { path: '/admin' } }]);
	assert.equal(n.state.notices.find(x => x.id === ID.initramfs)!.tone, 'bad');
	assert.equal(n.state.notices.find(x => x.id === ID.reboot)!.tone, 'warn');
	assert.equal(n.state.notices.find(x => x.id === ID.clock)!.actions![0].go!.path, '/system');
	// (bad first)
	assert.equal(n.state.notices[0].tone, 'bad');
	sayRouterChecks(n, { clockSet: true, rebootPending: false, rootPassword: true });
	assert.deepEqual(ids(n), []);
	// no grant (missing) and unreadable (null) say nothing
	sayRouterChecks(n, { clockSet: true, rebootPending: false, rootPassword: null });
	assert.deepEqual(ids(n), []);
});

test('health as a notice: bad with a problem, warn with warnings only, gone with none', () => {
	const n = new Notices();
	const f = (severity: 'problem' | 'warning') => ({ severity, text: 'x' }) as any;
	sayHealth(n, [f('warning'), f('warning')]);
	assert.equal(n.state.notices[0].tone, 'warn');
	assert.equal(n.state.notices[0].title, 'Health: 2 warnings.');
	sayHealth(n, [f('problem'), f('warning')]);
	assert.equal(n.state.notices[0].tone, 'bad');
	assert.equal(n.state.notices[0].title, 'Health: 1 problem, 1 warning.');
	assert.deepEqual(n.state.notices[0].actions, [{ label: 'Health', go: { path: '/health' } }]);
	sayHealth(n, []);
	assert.deepEqual(ids(n), []);
});

test('drift as a notice: warn while configs differ, Seen (asked) where the session may; gone once none does', () => {
	const n = new Notices();
	const d = { watching: true as const, since: 1, key: 'f'.repeat(32), added: [], changed: ['network', 'dhcp'], removed: [], unsure: ['dhcp'], unreadable: [] };
	let seen = 0;
	sayDrift(n, d, () => seen++);
	const [x] = n.state.notices;
	assert.equal(x.tone, 'warn');
	assert.equal(x.title, '2 configs changed outside sewr\'s Apply: dhcp, network.');
	assert.equal(x.detail, 'Maybe by sewr\'s Apply: dhcp.');
	assert.deepEqual(x.actions!.map(a => a.label), ['Overview', 'Seen']);
	assert.ok(x.actions![1].ask);
	n.run(ID.drift, 'seen');
	assert.equal(seen, 1);
	sayDrift(n, d);
	assert.deepEqual(n.state.notices[0].actions!.map(a => a.label), ['Overview']);
	sayDrift(n, { ...d, changed: [] });
	assert.deepEqual(ids(n), []);
	sayDrift(n, { watching: false });
	assert.deepEqual(ids(n), []);
});

test('grants: each from the session\'s access answers', () => {
	const access = new Map([[accessKey(noticesAccess), true], [accessKey(driftAccess.read), true], [accessKey(driftAccess.seen), false],
		...healthNeeds.read.map(c => [accessKey(c), true] as [string, boolean])]);
	assert.deepEqual(routerNoticesGrants(access), { notices: true, health: true, drift: true, driftSeen: false, upgradable: false, upgradeAll: false, firmwareOptIn: false, firmwareUpgrade: false });
	assert.deepEqual(routerNoticesGrants(undefined), { notices: false, health: false, drift: false, driftSeen: false, upgradable: false, upgradeAll: false, firmwareOptIn: false, firmwareUpgrade: false });
});

// a router answering sewr notices with reply() (and the job, for the session's job)
function noticesRouter(reply: () => object) {
	return endpoint(c => {
		if (c.object === 'sewr' && c.method === 'notices') return reply();
		if (c.object === 'sewr-packages' && c.method === 'job') return { result: [0, { job: null, output: '', offset: 0, next: 0, size: 0, generation: 0 }] };
		return undefined;
	});
}
const count = (r: { calls: string[] }, m = 'sewr.notices') => r.calls.filter(c => c === m).length;

test('router notices: asked on start, then each interval while the user is there; not while away, and again when back', async () => {
	const r = noticesRouter(() => ({ result: [0, { clock_set: false, reboot_pending: false }] }));
	const n = new Notices();
	let now = 0;
	const a = new UserActivity(1000, () => now);
	const s = new RouterNotices(r.ubus, n, a, { grants: all, access: undefined, expired: () => {}, intervalMs: 20 });
	s.start();
	await sleep(110);
	const busy = count(r);
	assert.ok(busy >= 3, `asked ${busy} times`);
	assert.deepEqual(ids(n), [ID.clock]);
	now = 5000; // away
	await sleep(30);
	const away = count(r);
	await sleep(100);
	assert.equal(count(r), away);
	a.input(); // back
	await sleep(10);
	assert.equal(count(r), away + 1);
	s.stop();
	assert.deepEqual(ids(n), []);
	await sleep(60);
	assert.equal(count(r), away + 1);
});

test('router notices: an older sewr (method not found) turns it off for the session, silently', async () => {
	const r = noticesRouter(() => ({ result: [3] }));
	const n = new Notices();
	const s = new RouterNotices(r.ubus, n, new UserActivity(60_000), { grants: all, access: undefined, expired: () => assert.fail('not expired'), intervalMs: 10 });
	s.start();
	await sleep(80);
	assert.equal(count(r), 1);
	s.check();
	s.applied();
	await sleep(30);
	assert.equal(count(r), 1);
	assert.deepEqual(ids(n), []);
	s.stop();
});

test('router notices: without the grant, never asked', async () => {
	const r = noticesRouter(() => ({ result: [0, { clock_set: true, reboot_pending: false }] }));
	const s = new RouterNotices(r.ubus, new Notices(), new UserActivity(60_000), { grants: { ...all, notices: false }, access: undefined, expired: () => {}, intervalMs: 10 });
	s.start();
	s.check();
	await sleep(50);
	assert.equal(count(r), 0);
	s.stop();
});

test('router notices: the session gone, expired', async () => {
	const r = noticesRouter(() => ({ error: { code: -32002, message: 'Access denied' } }));
	let expired = 0;
	const s = new RouterNotices(r.ubus, new Notices(), new UserActivity(60_000), { grants: all, access: undefined, expired: () => expired++, intervalMs: 10 });
	s.start();
	await sleep(50);
	assert.equal(expired, 1);
	s.stop();
});

test('router notices: a job running that the session\'s job doesn\'t know of is asked for (then polled fast)', async () => {
	let running = false;
	const r = noticesRouter(() => ({ result: [0, { clock_set: true, reboot_pending: false, job: running ? { id: jid, running: true } : null }] }));
	const n = new Notices();
	const a = new UserActivity(60_000);
	const job = new SessionJob(r.ubus, n, a, { mayStop: false, expired: () => {}, output: () => {}, intervalMs: 10 });
	job.start();
	const s = new RouterNotices(r.ubus, n, a, { grants: all, access: undefined, expired: () => {}, job, intervalMs: 20 });
	s.start();
	await sleep(60);
	const before = count(r, 'sewr-packages.job');
	assert.equal(before, 1); // (the job's own start; nothing runs)
	running = true;
	await sleep(60);
	assert.ok(count(r, 'sewr-packages.job') > before);
	s.stop();
	job.stop();
});

test('router notices: health loaded on start and after an apply; the Overview\'s loads and drift reads raise them too', async () => {
	const health = { committed: 0 };
	const r = endpoint(c => {
		if (c.object === 'sewr' && c.method === 'notices') return { result: [0, { clock_set: true, reboot_pending: false }] };
		if (c.object === 'sewr' && c.method === 'committed') {
			health.committed++;
			return { result: [0, { configs: {} }] };
		}
		if (c.object === 'system' && c.method === 'info') return { result: [0, { uptime: 1, memory: { total: 1, free: 1 }, root: { total: 100, used: 99, free: 1 } }] };
		if (c.object === 'sewr' && c.method === 'drift') return { result: [0, { watching: true, since: 1, key: 'e'.repeat(32), added: ['x'], changed: [], removed: [], unsure: [], unreadable: [] }] };
		if (c.object === 'sewr' && c.method === 'drift_seen') return { result: [0, { watching: true, since: 2, key: 'd'.repeat(32), added: [], changed: [], removed: [], unsure: [], unreadable: [] }] };
		return undefined;
	});
	const n = new Notices();
	const s = new RouterNotices(r.ubus, n, new UserActivity(60_000), {
		grants: { notices: true, health: true, drift: true, driftSeen: true, upgradable: false, upgradeAll: false, firmwareOptIn: false, firmwareUpgrade: false }, access: undefined, expired: () => {}, intervalMs: 10_000,
	});
	s.start();
	await sleep(50);
	assert.equal(health.committed, 1);
	s.applied();
	await sleep(50);
	assert.equal(health.committed, 2);
	// the Overview's count, another ubus's ignored
	await loadHealthCount(r.ubus, undefined);
	assert.equal(health.committed, 3);
	// the Overview's drift check: its read raises the notice, Seen here clears it
	const overview = new DriftCheck(r.ubus, { expired: () => {} });
	await overview.load();
	assert.ok(ids(n).includes(ID.drift));
	n.run(ID.drift, 'seen');
	await sleep(30);
	assert.ok(!ids(n).includes(ID.drift));
	assert.ok(r.calls.includes('sewr.drift_seen'));
	s.stop();
});

test('router notices: the outside rollbacks\' part goes to the store; a router without it tells nothing', async () => {
	const part = [{ tool: 'deploy', id: 'r1', state: 'waiting', age: 1, remaining: 30, remaining_max: 60, blocks: true, configs: [] }];
	let reply: object = { clock_set: true, reboot_pending: false, external: part };
	const r = noticesRouter(() => ({ result: [0, reply] }));
	const told: unknown[] = [];
	const external = { fromNotices: (p: unknown) => void told.push(p) } as unknown as ExternalRollbacks;
	const s = new RouterNotices(r.ubus, new Notices(), new UserActivity(60_000), { grants: all, access: undefined, expired: () => {}, intervalMs: 60_000, external });
	s.start();
	await sleep(20);
	reply = { clock_set: false, reboot_pending: false, external: null };
	s.check();
	await sleep(20);
	reply = { clock_set: false, reboot_pending: false };
	s.check();
	await sleep(20);
	assert.deepEqual(told, [part, null, undefined]);
	s.stop();
	assert.deepEqual(parseRouterChecks({ clock_set: true, reboot_pending: false, external: 'x' }), { clockSet: true, rebootPending: false });
});
