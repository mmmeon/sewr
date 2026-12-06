// The notices every page shows (core's notices.ts): raised by id, sorted by
// urgency then newest, dismissed for good or for as long as they're raised,
// timed ones gone by themselves, kinds turned off.
import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { extLoadNotice, memoryDismissals, NOTICE_IDS, noticeLine, Notices, parseDismissed, reachNotices } from '../src/notices.ts';

const clock = () => {
	let t = 1000;
	return { now: () => t, tick: () => void (t += 10) };
};
const ids = (n: Notices) => n.state.notices.map(x => x.id);

test('sorted by tone (bad, warn, running, ok, info), then newest; the same id updates', () => {
	const c = clock();
	const n = new Notices(undefined, c.now);
	for (const [id, tone] of [['a', 'info'], ['b', 'warn'], ['c', 'ok'], ['d', 'bad'], ['e', 'running'], ['f', 'warn']] as const) {
		n.raise({ id, tone, title: id });
		c.tick();
	}
	assert.deepEqual(ids(n), ['d', 'f', 'b', 'e', 'c', 'a']);
	// raised again unchanged: its place stays; changed: newest of its tone
	n.raise({ id: 'b', tone: 'warn', title: 'b' });
	assert.deepEqual(ids(n), ['d', 'f', 'b', 'e', 'c', 'a']);
	n.raise({ id: 'b', tone: 'warn', title: 'b again' });
	assert.deepEqual(ids(n), ['d', 'b', 'f', 'e', 'c', 'a']);
	assert.equal(n.state.notices.length, 6);
	assert.equal(n.state.notices[1].title, 'b again');
	assert.equal(n.state.notices[0].kind, 'd');
	n.clear('d');
	n.clear('nothing');
	assert.deepEqual(ids(n), ['b', 'f', 'e', 'c', 'a']);
});

test('the line: the most urgent that isn\'t info, and how many more (info counted)', () => {
	const n = new Notices();
	assert.deepEqual(noticeLine(n.state.notices), { top: undefined, rest: [] });
	n.raise({ id: 'up', tone: 'info', title: 'upgrades' });
	assert.deepEqual(noticeLine(n.state.notices).rest.length, 1);
	n.raise({ id: 'w', tone: 'warn', title: 'warned' });
	const l = noticeLine(n.state.notices);
	assert.equal(l.top?.id, 'w');
	assert.equal(l.rest.length, 1);
	assert.deepEqual(l.rest.map(r => r.id), ['up'], 'the rest, the line\'s left out');
});

test('dismissed: until-dismissed by its key, kept by the store (a new key shows again); others until cleared', () => {
	const store = memoryDismissals();
	const n = new Notices(store);
	n.raise({ id: 'ver', tone: 'warn', title: 'versions differ', lasts: 'until-dismissed', dismissKey: 'ver:1/2' });
	n.raise({ id: 'reach', tone: 'warn', title: 'can\'t reach' });
	n.dismiss('ver');
	n.dismiss('reach');
	assert.deepEqual(ids(n), []);
	assert.ok(store.dismissed('ver:1/2'));
	// a new client with the same store: still dismissed
	const again = new Notices(store);
	again.raise({ id: 'ver', tone: 'warn', title: 'versions differ', lasts: 'until-dismissed', dismissKey: 'ver:1/2' });
	assert.deepEqual(ids(again), []);
	again.raise({ id: 'ver', tone: 'warn', title: 'versions differ', lasts: 'until-dismissed', dismissKey: 'ver:1/3' });
	assert.deepEqual(ids(again), ['ver']);
	// raised while dismissed: hidden; cleared, then raised: shown
	n.raise({ id: 'reach', tone: 'warn', title: 'can\'t reach', detail: 'more' });
	assert.deepEqual(ids(n), []);
	n.clear('reach');
	n.raise({ id: 'reach', tone: 'warn', title: 'can\'t reach' });
	assert.deepEqual(ids(n), ['reach']);
});

test('a kind turned off isn\'t shown; on again, it is', () => {
	const n = new Notices();
	n.raise({ id: 'ext:load', tone: 'warn', title: 'x' });
	n.raise({ id: 'reach', tone: 'warn', title: 'y' });
	n.setOff('ext', true);
	assert.deepEqual(ids(n), ['reach']);
	n.setOff('ext', false);
	assert.deepEqual(ids(n).sort(), ['ext:load', 'reach']);
});

test('a timed one goes by itself; raised again, its time starts over', () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		const n = new Notices();
		n.raise({ id: 'back', tone: 'ok', title: 'answers again', lasts: { ms: 5000 } });
		mock.timers.tick(4000);
		n.raise({ id: 'back', tone: 'ok', title: 'answers again', lasts: { ms: 5000 } });
		mock.timers.tick(4000);
		assert.deepEqual(ids(n), ['back']);
		mock.timers.tick(1000);
		assert.deepEqual(ids(n), []);
	} finally {
		mock.timers.reset();
	}
});

test('fresh: those not info raised since the last read, once; not an update that says the same, nor one dismissed', () => {
	const n = new Notices();
	n.raise({ id: 'a', tone: 'warn', title: 'a' });
	n.raise({ id: 'b', tone: 'info', title: 'b' });
	n.raise({ id: 'c', tone: 'bad', title: 'c' });
	n.raise({ id: 'd', tone: 'warn', title: 'd' });
	n.raise({ id: 'e', tone: 'ok', title: 'e' });
	n.dismiss('d');
	assert.deepEqual(n.fresh().map(x => x.id), ['c', 'a', 'e']);
	assert.deepEqual(n.fresh(), []);
	const raised = n.state.notices.find(x => x.id === 'a')!.raised;
	n.raise({ id: 'a', tone: 'warn', title: 'a', progress: 'line' });
	assert.deepEqual(n.fresh(), []);
	assert.equal(n.state.notices.find(x => x.id === 'a')!.raised, raised);
	n.raise({ id: 'a', tone: 'bad', title: 'a' });
	assert.deepEqual(n.fresh().map(x => x.id), ['a']);
});

test('actions: run reaches the source\'s handler with the action\'s name', () => {
	const n = new Notices();
	const ran: string[] = [];
	n.raise({ id: 'reach', tone: 'warn', title: 'x', actions: [{ label: 'Try now', run: 'probe' }] }, name => ran.push(name));
	n.run('reach', 'probe');
	n.run('other', 'probe');
	assert.deepEqual(ran, ['probe']);
	n.clear('reach');
	n.run('reach', 'probe');
	assert.deepEqual(ran, ['probe']);
});

test('recheck: dismissals changed elsewhere (another tab) are shown as they now say', () => {
	const kept = new Set<string>();
	const store = { dismissed: (k: string) => kept.has(k), dismiss: (k: string) => void kept.add(k), off: () => false, setOff: () => {} };
	const n = new Notices(store);
	n.raise({ id: 'a', tone: 'warn', title: 'a', lasts: 'until-dismissed', dismissKey: 'k' });
	kept.add('k');
	assert.equal(n.state.notices.length, 1);
	n.recheck();
	assert.equal(n.state.notices.length, 0);
});

test('parseDismissed: what storage or a file held, its shape checked; anything else is none', () => {
	const none = { routers: {}, off: [] };
	for (const x of [null, undefined, 'x', 3, [], { routers: [], off: [] }, { routers: 'a', off: [] }, { routers: null }])
		assert.deepEqual(parseDismissed(x), none, JSON.stringify(x));
	assert.deepEqual(parseDismissed({ routers: { a: ['k', 2, null], b: 'k', c: [] }, off: ['x', {}] }), { routers: { a: ['k'], c: [] }, off: ['x'] });
	assert.deepEqual(parseDismissed({ routers: { a: ['k'] }, off: 'x' }), { routers: { a: ['k'] }, off: [] });
});

test('reachNotices: warn while unreachable, Try now disabled while probing; ok once back, only after being down', () => {
	const n = new Notices();
	let probed = 0;
	const say = reachNotices(n, () => probed++);
	say(true, false);
	assert.equal(n.state.notices.length, 0, 'answering from the start: nothing');
	say(false, false);
	let r = n.state.notices[0];
	assert.equal(r.id, NOTICE_IDS.reach);
	assert.equal(r.tone, 'warn');
	assert.equal(r.title, 'Can\'t reach the router. Trying again every few seconds.');
	assert.deepEqual(r.actions, [{ label: 'Try now', run: 'probe', disabled: false }]);
	n.run(r.id, 'probe');
	assert.equal(probed, 1);
	say(false, true);
	r = n.state.notices[0];
	assert.equal(r.actions?.[0].disabled, true);
	assert.equal(r.progress, 'trying…');
	say(false, false, true);
	assert.match(n.state.notices[0].title, /^This device is offline/);
	say(true, false);
	assert.equal(n.state.notices[0].tone, 'ok');
	assert.equal(n.state.notices[0].title, 'The router answers again.');
	n.stop();
});

test('extLoadNotice: raised while it fails, Try now; cleared after', () => {
	const n = new Notices();
	let tried = 0;
	extLoadNotice(n, true, () => tried++);
	assert.equal(n.state.notices[0].id, NOTICE_IDS.extLoad);
	n.run(NOTICE_IDS.extLoad, 'retry');
	assert.equal(tried, 1);
	extLoadNotice(n, false, () => tried++);
	assert.equal(n.state.notices.length, 0);
});
