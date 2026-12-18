// The controllers behind both UIs' hooks: polling (visibility, the router
// unreachable), access checks, loads, the probe, reachability, waiting for
// a restart, a countdown, confirmations, signing in; and the hooks
// adapter on a tiny hooks runtime.

import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { ANONYMOUS_SID, Store, Ubus, ubusAccess, UbusError, Uci } from '../src/client.ts';
import { cached, clearCache } from '../src/page-cache.ts';
import { FormState } from '../src/form-state.ts';
import { systemSettings } from '../src/system.ts';
import { AccessController } from '../src/access-controller.ts';
import {
	alwaysVisible, Confirm, Countdown, DismissApplied, LoadController, PollController, Probe, Reachability, secondsLeft, SignIn, StagedRisk, type Visibility,
} from '../src/controllers.ts';
import { bindHooks, type HooksApi, loadHook } from '../src/hooks.ts';
import { RestartWatch } from '../src/restart-watch.ts';
import { PollChains, pollWhileVisible } from '../src/poll-chains.ts';
import { Changes } from '../src/changes.ts';
import { type SnapshotData, StagedSnapshots } from '../src/snapshot.ts';
import { endpoint, uciRouter } from './router.ts';

const settle = () => new Promise(r => setImmediate(r));

// a loader whose loads end when the test says
function loader<T>() {
	const pending: { resolve(v: T): void; reject(e: unknown): void }[] = [];
	return { pending, load: () => new Promise<T>((resolve, reject) => pending.push({ resolve, reject })) };
}

// a page whose visibility the test sets
function page(visible = true): Visibility & { set(v: boolean): void } {
	const fns = new Set<() => void>();
	return {
		visible: () => visible,
		subscribe: fn => (fns.add(fn), () => void fns.delete(fn)),
		set(v) {
			visible = v;
			fns.forEach(f => f());
		},
	};
}

class Up extends Store<{ reachable: boolean }> {
	constructor() {
		super({ reachable: true });
	}

	set(reachable: boolean) {
		this.setState({ reachable });
	}
}

const sessionGone = () => new UbusError('rpc', -32002, 'Access denied');

function withTimers(fn: () => Promise<void>) {
	return async () => {
		mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
		try {
			await fn();
		} finally {
			mock.timers.reset();
		}
	};
}

// --- polling

test('poll: now, then every interval; data replaces an error, prev is the load before', withTimers(async () => {
	const l = loader<number>();
	const c = new PollController(l, 5000, { expired: () => assert.fail('expired') });
	c.start();
	assert.equal(l.pending.length, 1);
	l.pending[0].resolve(1);
	await settle();
	assert.deepEqual(c.state, { data: 1, prev: undefined });
	mock.timers.tick(5000);
	l.pending[1].reject(new Error('down'));
	await settle();
	assert.deepEqual(c.state, { data: 1, prev: undefined, error: 'down' });
	mock.timers.tick(5000);
	l.pending[2].resolve(2);
	await settle();
	assert.deepEqual(c.state, { data: 2, prev: 1 }, 'the error goes with new data');
	c.stop();
	mock.timers.tick(60_000);
	assert.equal(l.pending.length, 3, 'nothing after stop');
}));

test('poll: a hidden page makes no requests and loads at once when shown again', withTimers(async () => {
	const l = loader<number>();
	const p = page(false);
	const c = new PollController(l, 5000, { expired: () => {}, visibility: p });
	c.start();
	assert.equal(l.pending.length, 0, 'hidden from the start: nothing');
	p.set(true);
	assert.equal(l.pending.length, 1);
	l.pending[0].resolve(1);
	await settle();
	p.set(false);
	mock.timers.tick(60_000);
	assert.equal(l.pending.length, 1);
	p.set(true);
	assert.equal(l.pending.length, 2, 'shown: at once, not after the interval');
	c.stop();
	p.set(true);
	assert.equal(l.pending.length, 2, 'stopped: visibility no longer heard');
}));

test('poll: stops while the router is unreachable and starts again at once when it answers', withTimers(async () => {
	const l = loader<number>();
	const up = new Up();
	const c = new PollController(l, 5000, { expired: () => {}, reachable: up, visibility: alwaysVisible });
	c.start();
	l.pending[0].resolve(1);
	await settle();
	up.set(false);
	mock.timers.tick(60_000);
	assert.equal(l.pending.length, 1, 'no polls while unreachable');
	up.set(true);
	assert.equal(l.pending.length, 2, 'at once');
	// a load out while the router goes: it still says how it went, and
	// nothing follows it
	up.set(false);
	l.pending[1].resolve(9);
	await settle();
	assert.equal(c.state.data, 9);
	mock.timers.tick(60_000);
	assert.equal(l.pending.length, 2);
	c.stop();
}));

// a real client whose router goes away: Ubus tells its watchers (and so
// Reachability, and so the poll) before the failed call throws
function flakyRouter() {
	const link = { up: true, calls: 0 };
	const fetch = async () => {
		link.calls++;
		if (!link.up) throw new TypeError('connection refused');
		return new Response(JSON.stringify([{ jsonrpc: '2.0', id: 1, result: [0, { uptime: link.calls }] }]));
	};
	const ubus = new Ubus({ url: 'http://r/ubus', fetch });
	const reach = new Reachability(f => ubus.watch(f), async () => false, { backoff: { baseMs: 100_000, maxMs: 100_000 } });
	return { link, ubus, reach };
}

test('poll: the load that finds the router gone still says so, then polls stop', withTimers(async () => {
	const { link, ubus, reach } = flakyRouter();
	reach.start();
	const c = new PollController({ load: () => ubus.call('system', 'info') }, 5000, { expired: () => {}, reachable: reach });
	c.start();
	await settle();
	assert.deepEqual(c.state.data, { uptime: 1 });
	link.up = false;
	c.refresh();
	await settle();
	assert.equal(reach.state.reachable, false);
	assert.match(c.state.error ?? '', /connection refused/, 'the error of the load that found it gone');
	assert.deepEqual(c.state.data, { uptime: 1 }, 'the data before stays');
	mock.timers.tick(60_000);
	assert.equal(link.calls, 2, 'no polls while unreachable');
	c.stop();
	reach.stop();
}));

test('poll: a page opened as the router goes says why, not "loading" for good', withTimers(async () => {
	const { link, ubus, reach } = flakyRouter();
	reach.start();
	link.up = false;
	const c = new PollController({ load: () => ubus.call('system', 'info') }, 5000, { expired: () => {}, reachable: reach });
	c.start();
	await settle();
	assert.match(c.state.error ?? '', /connection refused/);
	assert.equal(c.state.data, undefined);
	link.up = true;
	await ubus.call('session', 'access', {}); // the probe, say: it answers
	assert.equal(reach.state.reachable, true);
	await settle();
	assert.deepEqual(c.state, { data: { uptime: 3 }, prev: undefined }, 'loads at once, the error gone');
	c.stop();
	reach.stop();
}));

test('poll: hidden while a load is out, its answer is dropped', withTimers(async () => {
	const l = loader<number>();
	const p = page(true);
	const c = new PollController(l, 5000, { expired: () => {}, visibility: p });
	c.start();
	p.set(false);
	l.pending[0].reject(new Error('late'));
	await settle();
	assert.deepEqual(c.state, {}, 'hidden: nothing from before');
	c.stop();
}));

test('poll: one load at a time, refresh() while one is out does nothing', withTimers(async () => {
	const l = loader<number>();
	const c = new PollController(l, 5000, { expired: () => {} });
	c.start();
	c.refresh();
	c.refresh();
	assert.equal(l.pending.length, 1);
	l.pending[0].resolve(1);
	await settle();
	c.refresh();
	assert.equal(l.pending.length, 2, 'refresh loads now once the last ended');
	c.stop();
}));

test('poll: a session that\'s gone stops it and says so', withTimers(async () => {
	const l = loader<number>();
	let expired = 0;
	const c = new PollController(l, 5000, { expired: () => expired++ });
	c.start();
	l.pending[0].reject(sessionGone());
	await settle();
	assert.equal(expired, 1);
	mock.timers.tick(60_000);
	assert.equal(l.pending.length, 1);
	c.stop();
}));

test('poll chains: hidden they stop, shown they load now and go on', () => {
	const due: (() => void)[] = [];
	const loads: string[] = [];
	const chains = new PollChains(id => (loads.push(id), Promise.resolve()), { set: fn => due.push(fn), clear: () => {} });
	const p = page(true);
	let shown = 0;
	const stop = pollWhileVisible(chains, [['a', 5]], p, () => shown++);
	assert.equal(due.length, 1);
	p.set(false);
	p.set(true);
	assert.equal(shown, 1);
	stop();
	p.set(true);
	assert.equal(shown, 1, 'stopped: not heard');
});

test('poll chains: a word that changes nothing loads nothing; hidden at the start, nothing polls until shown', () => {
	const due: (() => void)[] = [];
	const chains = new PollChains(() => Promise.resolve(), { set: fn => due.push(fn), clear: () => {} });
	const p = page(true);
	let shown = 0;
	const stop = pollWhileVisible(chains, [['a', 5]], p, () => shown++);
	p.set(true); // (the web's "answers again" notice: the router was already answering)
	assert.equal(shown, 0);
	assert.equal(due.length, 1);
	stop();

	const hiddenDue: (() => void)[] = [];
	const later = new PollChains(() => Promise.resolve(), { set: fn => hiddenDue.push(fn), clear: () => {} });
	const q = page(false);
	let shownLater = 0;
	const off = pollWhileVisible(later, [['a', 5]], q, () => shownLater++);
	assert.equal(hiddenDue.length, 0, 'no poll while hidden from the start');
	q.set(true);
	assert.equal(shownLater, 1);
	assert.equal(hiddenDue.length, 1);
	off();
});

// --- access

const checks = [ubusAccess('sewr-monitor', 'processes'), ubusAccess('sewr-monitor', 'kill')];

function accessRouter(allowedCalls: string[]) {
	return endpoint(c => (c.object === 'session' && c.method === 'access'
		? { result: [0, { access: allowedCalls.includes(`${c.params.object}.${c.params.function}`) }] } : undefined));
}

test('access: rpcd\'s answers; may() and ok', async () => {
	const r = accessRouter(['sewr-monitor.processes']);
	const c = new AccessController(r.ubus, checks, { expired: () => assert.fail() });
	assert.equal(c.known, false);
	assert.equal(c.may(checks[0]), false, 'false until answered');
	assert.equal(c.ok, undefined);
	c.start();
	await settle();
	assert.equal(c.known, true);
	assert.equal(c.may(checks[0]), true);
	assert.equal(c.may(...checks), false);
	assert.equal(c.ok, false);
	assert.deepEqual(r.requests, [['session.access', 'session.access']], 'one request');
});

test('access: without retry a failure counts as nothing allowed', async () => {
	const r = accessRouter([]);
	r.down = true;
	const c = new AccessController(r.ubus, checks, { expired: () => assert.fail() });
	c.start();
	await settle();
	assert.equal(c.known, true);
	assert.equal(c.may(checks[0]), false);
	assert.equal(c.state.error?.kind, 'unreachable');
});

test('access: a session that\'s gone means signing in again, never answers', async () => {
	const r = accessRouter([]);
	r.expired = true;
	let expired = 0;
	const c = new AccessController(r.ubus, checks, { expired: () => expired++, retry: { baseMs: 3000, maxMs: 15_000 } });
	c.start();
	await settle();
	assert.equal(expired, 1);
	assert.equal(c.known, false);
	assert.equal(c.state.error?.kind, 'expired');
});

// the page stays on screen while the user signs in again (the terminal):
// asked again once the shell says pages may load
test('access: a session found gone is asked again once signed in again (reachable)', async () => {
	const r = accessRouter(['sewr-monitor.processes']);
	r.expired = true;
	const live = new Up();
	let expired = 0;
	const c = new AccessController(r.ubus, checks, { expired: () => expired++, retry: { baseMs: 3000, maxMs: 15_000 }, reachable: live });
	c.start();
	await settle();
	assert.equal(expired, 1);
	live.set(false); // the shell: signing in
	r.expired = false;
	live.set(true);
	await settle();
	assert.equal(c.may(checks[0]), true);
	assert.equal(c.state.error, undefined);
	// answered: the next time the router answers again asks nothing
	const asked = r.requests.length;
	live.set(false);
	live.set(true);
	await settle();
	assert.equal(r.requests.length, asked);
	c.stop();
	r.expired = true;
	live.set(false);
	live.set(true);
	await settle();
	assert.equal(r.requests.length, asked, 'stopped: not listening');
});

test('access: with retry, unreachable and other errors are said apart and asked again, backing off', withTimers(async () => {
	const r = accessRouter(['sewr-monitor.processes', 'sewr-monitor.kill']);
	r.down = true;
	const c = new AccessController(r.ubus, checks, { expired: () => assert.fail(), retry: { baseMs: 3000, maxMs: 15_000 } });
	c.start();
	await settle();
	assert.deepEqual(c.state.error && { kind: c.state.error.kind, retryMs: c.state.error.retryMs }, { kind: 'unreachable', retryMs: 3000 });
	assert.equal(c.known, false);
	r.down = false;
	r.override = () => ({ error: { code: -32000, message: 'Object not found' } });
	mock.timers.tick(3000);
	await settle();
	assert.deepEqual(c.state.error && { kind: c.state.error.kind, retryMs: c.state.error.retryMs }, { kind: 'failed', retryMs: 6000 });
	r.override = undefined;
	mock.timers.tick(5999);
	await settle();
	assert.equal(c.known, false);
	mock.timers.tick(1);
	await settle();
	assert.equal(c.ok, true);
	assert.equal(c.state.error, undefined);
	c.stop();
}));

test('access: stopped and started again while asking: only the new ask counts, one retry chain', withTimers(async () => {
	const r = accessRouter(['sewr-monitor.processes']);
	r.down = true;
	const c = new AccessController(r.ubus, checks, { expired: () => {}, retry: { baseMs: 3000, maxMs: 15_000 } });
	c.start(); // its ask fails after the restart: dropped
	c.stop();
	c.start(); // this one's failure: a retry in 3 s
	await settle();
	r.down = false;
	mock.timers.tick(3000);
	await settle();
	mock.timers.tick(3000);
	await settle();
	assert.equal(r.requests.length, 1, 'one retry, not two');
	assert.equal(c.ok, false);
	c.stop();
}));

test('access: reachable said twice while asking after an expired session: the first ask dropped, one retry chain', withTimers(async () => {
	const r = accessRouter(['sewr-monitor.processes']);
	r.expired = true;
	const live = new Up();
	const c = new AccessController(r.ubus, checks, { expired: () => {}, retry: { baseMs: 3000, maxMs: 15_000 }, reachable: live });
	c.start();
	await settle();
	assert.equal(c.state.error?.kind, 'expired');
	r.expired = false;
	r.down = true;
	live.set(true); // two asks, the first dropped
	live.set(true);
	await settle();
	assert.equal(c.state.error?.kind, 'unreachable');
	r.down = false;
	const asked = r.requests.length;
	mock.timers.tick(3000);
	await settle();
	mock.timers.tick(60_000);
	await settle();
	assert.equal(r.requests.length, asked + 1, 'one retry, not two');
	assert.equal(c.ok, false);
	c.stop();
}));

test('access: stopped, a retry waiting is dropped', withTimers(async () => {
	const r = accessRouter([]);
	r.down = true;
	const c = new AccessController(r.ubus, checks, { expired: () => {}, retry: { baseMs: 3000, maxMs: 15_000 } });
	c.start();
	await settle();
	c.stop();
	r.down = false;
	mock.timers.tick(60_000);
	await settle();
	assert.equal(r.requests.length, 0);
	assert.equal(c.known, false);
}));

// --- loads

test('load: data, an error over it, and the newest load function', async () => {
	let n = 0;
	const c = new LoadController(async () => {
		if (n === 1) throw new Error('no');
		return ++n;
	}, { describe: e => `failed: ${(e as Error).message}`, expired: () => assert.fail() });
	await c.reload();
	assert.deepEqual(c.state, { data: 1 });
	await c.reload();
	assert.deepEqual(c.state, { data: 1, error: 'failed: no' }, 'data stays');
	c.load = async () => 42;
	await c.reload();
	assert.deepEqual(c.state, { data: 42 }, 'the error goes');
	c.setData(7);
	assert.deepEqual(c.state, { data: 7 });
});

test('load: only the latest load counts; nothing after stop, not even an expired session', async () => {
	const l = loader<number>();
	let expired = 0;
	const c = new LoadController(l.load, { describe: e => String(e), expired: () => expired++ });
	c.start();
	const first = c.reload(), second = c.reload();
	l.pending[1].resolve(2);
	l.pending[0].resolve(1);
	await Promise.all([first, second]);
	assert.deepEqual(c.state, { data: 2 }, 'the older answer, later, is dropped');
	const third = c.reload();
	c.stop();
	l.pending[2].reject(sessionGone());
	await third;
	assert.equal(expired, 0, 'stopped: the page is gone');
	assert.deepEqual(c.state, { data: 2 });
	const fourth = c.reload();
	c.stop();
	l.pending[3].resolve(4);
	await fourth;
	assert.deepEqual(c.state, { data: 2 });
	c.start();
	const fifth = c.reload();
	l.pending[4].resolve(5);
	await fifth;
	assert.deepEqual(c.state, { data: 5 }, 'started again: loads count again');
});

test('load: a session that\'s gone is no error', async () => {
	let expired = 0;
	const c = new LoadController(() => Promise.reject(sessionGone()), { describe: () => 'x', expired: () => expired++ });
	await c.reload();
	assert.equal(expired, 1);
	assert.deepEqual(c.state, {});
});

// --- the probe

test('probe: 3 s, doubling while unanswered up to 15 s, back to 3 s once answered; one at a time', withTimers(async () => {
	const answers: ((a: boolean) => void)[] = [];
	const p = new Probe(() => new Promise<boolean>(r => answers.push(r)));
	const seen: boolean[] = [];
	p.subscribe(s => seen.push(s.probing));
	p.start();
	mock.timers.tick(2999);
	assert.equal(answers.length, 0);
	mock.timers.tick(1);
	assert.equal(answers.length, 1);
	assert.equal(p.state.probing, true);
	p.now();
	assert.equal(answers.length, 1, 'now() while a request is out: nothing');
	const waits = [6000, 12_000, 15_000, 15_000];
	for (const w of waits) {
		answers.at(-1)!(false);
		await settle();
		mock.timers.tick(w - 1);
		const before: number = answers.length;
		mock.timers.tick(1);
		assert.equal(answers.length, before + 1, `next after ${w} ms`);
	}
	answers.at(-1)!(true);
	await settle();
	mock.timers.tick(3000);
	assert.equal(answers.length, waits.length + 2, 'answered: 3 s again');
	assert.deepEqual(seen.slice(0, 2), [true, false]);
	p.stop();
}));

test('probe: now() and coming back online ask at once and start the backoff over; a rejection is no answer', withTimers(async () => {
	let online!: () => void;
	let unsubscribed = false;
	let asked = 0;
	const p = new Probe(() => (asked++, Promise.reject(new Error('x'))), { baseMs: 3000, maxMs: 15_000 }, fn => {
		online = fn;
		return () => void (unsubscribed = true);
	});
	p.now();
	assert.equal(asked, 0, 'not started: nothing');
	p.start();
	p.now();
	assert.equal(asked, 1);
	await settle();
	assert.equal(p.state.probing, false);
	mock.timers.tick(5999);
	assert.equal(asked, 1, 'no answer: 6 s');
	online();
	assert.equal(asked, 2);
	await settle();
	p.stop();
	assert.equal(unsubscribed, true);
	mock.timers.tick(60_000);
	assert.equal(asked, 2);
}));

test('probe: an answer after stop changes nothing', withTimers(async () => {
	let answer!: (a: boolean) => void;
	const p = new Probe(() => new Promise<boolean>(r => (answer = r)));
	p.start();
	mock.timers.tick(3000);
	assert.equal(p.state.probing, true);
	p.stop();
	assert.equal(p.state.probing, false);
	answer(true);
	await settle();
	assert.equal(p.state.probing, false);
}));

// --- reachability

test('reachability: from every answer; probes only while unreachable', withTimers(async () => {
	let tell!: (r: boolean) => void;
	let probes = 0;
	const r = new Reachability(fn => ((tell = fn), () => {}), () => (probes++, Promise.resolve(false)));
	r.start();
	tell(true);
	assert.deepEqual(r.state, { reachable: true, probing: false });
	tell(false);
	assert.equal(r.state.reachable, false);
	mock.timers.tick(3000);
	assert.equal(probes, 1);
	assert.equal(r.state.probing, true);
	await settle();
	tell(true);
	assert.equal(r.state.reachable, true);
	assert.equal(r.state.probing, false);
	mock.timers.tick(60_000);
	assert.equal(probes, 1, 'no probes while it answers');
	r.stop();
}));

test('reachability: probeNow asks at once while unreachable', withTimers(async () => {
	let tell!: (r: boolean) => void;
	let probes = 0;
	const r = new Reachability(fn => ((tell = fn), () => {}), () => (probes++, Promise.resolve(false)));
	r.start();
	r.probeNow();
	assert.equal(probes, 0, 'reachable: no probe');
	tell(false);
	r.probeNow();
	assert.equal(probes, 1);
	r.stop();
}));

// --- a restart

test('restart watch: the session gone with the restart; still up long after', withTimers(async () => {
	const params: unknown[] = [];
	const r = endpoint(c => (c.object === 'session' ? (params.push(c.params), { result: [0, { access: true }] }) : undefined));
	let now = 0;
	const messages: (string | undefined)[] = [];
	const w = new RestartWatch(r.ubus, m => messages.push(m), 'Restarted.', { now: () => now, stillUpMs: 10_000 });
	w.start();
	mock.timers.tick(3000);
	await settle();
	assert.equal(w.state.stillUp, false);
	now = 10_001;
	mock.timers.tick(3000);
	await settle();
	assert.equal(w.state.stillUp, true);
	w.stop();
	w.start();
	assert.equal(w.state.stillUp, false, 'started again: over');
	r.expired = true;
	mock.timers.tick(3000);
	await settle();
	assert.deepEqual(messages, ['Restarted.']);
	w.stop();
	assert.ok(r.calls.every(c => c === 'session.access'));
	assert.deepEqual(params[0], { scope: 'ubus', object: 'session', function: 'access' });
}));

// --- countdown

test('countdown: seconds left, ticking each second while there\'s a deadline', withTimers(async () => {
	let now = 1_000_000;
	const c = new Countdown(() => now);
	assert.equal(secondsLeft(undefined, now), 0);
	assert.equal(secondsLeft(now + 90_000, now), 90);
	assert.equal(secondsLeft(now + 89_001, now), 90, 'rounded up');
	assert.equal(secondsLeft(now - 5000, now), 0, 'never below 0');
	let ticks = 0;
	c.subscribe(() => ticks++);
	c.track(now + 90_000);
	now += 1000;
	mock.timers.tick(1000);
	assert.equal(secondsLeft(now + 89_000, c.state.now), 89);
	c.track(undefined);
	const t = ticks;
	mock.timers.tick(10_000);
	assert.equal(ticks, t, 'no deadline: no ticks');
	c.stop();
}));

// --- confirmations: ConfirmGuard's rules (500 ms, 40 px, a double click)

test('confirm: not within 500 ms, not a double click, not within 40 px of the click that showed it', () => {
	const c = new Confirm<string>();
	c.ask('x', 1000, { x: 100, y: 100 });
	assert.equal(c.state.asking, 'x');
	assert.equal(c.accept(1499, 1, { x: 300, y: 300 }), false, 'too soon');
	assert.equal(c.state.hint, true);
	assert.equal(c.accept(1600, 2, { x: 300, y: 300 }), false, 'a double click');
	assert.equal(c.accept(1600, 1, { x: 120, y: 120 }), false, 'near (28 px)');
	assert.equal(c.state.asking, 'x', 'still asking');
	assert.equal(c.accept(1600, 1, { x: 140, y: 100 }), true, '40 px away');
	assert.deepEqual(c.state, { asking: undefined, hint: false });
	assert.equal(c.accept(5000, 1), false, 'once per showing');
});

test('confirm: from the keyboard (no position) after 500 ms; ask again hides; show again keeps the hint', () => {
	const c = new Confirm<string>();
	c.ask('x', 0);
	assert.equal(c.accept(500, 0), true);
	c.ask('x', 1000);
	c.ask('x', 1100);
	assert.equal(c.state.asking, undefined, 'the same button again hides it');
	assert.equal(c.accept(5000), false, 'hidden');
	c.ask('x', 2000);
	c.accept(2100);
	assert.equal(c.state.hint, true);
	c.show('x', 2200);
	assert.equal(c.state.hint, true, 'shown again for the same thing: the hint stays');
	assert.equal(c.accept(2600), false, 'shown again: 500 ms from then');
	c.show('y', 3000);
	assert.deepEqual(c.state, { asking: 'y', hint: false }, 'another question: no hint');
	c.cancel();
	assert.deepEqual(c.state, { asking: undefined, hint: false });
});

test('confirm: a hint that goes after a while', withTimers(async () => {
	const c = new Confirm<true>({ hintMs: 2500 });
	c.ask(true, 0);
	c.accept(10);
	assert.equal(c.state.hint, true);
	mock.timers.tick(2000);
	c.accept(20);
	mock.timers.tick(500);
	assert.equal(c.state.hint, false, 'from the first refused click, not extended');
	c.accept(30);
	c.cancel();
	assert.equal(c.state.hint, false);
	mock.timers.tick(5000);
	assert.equal(c.state.hint, false);
}));

// --- an apply's good result, and a snapshot in use

class FakeChanges extends Store<{ apply: { phase: string } }> {
	dismissed = 0;
	constructor() {
		super({ apply: { phase: 'idle' } });
	}

	go(phase: string) {
		this.setState({ apply: { phase } });
	}

	dismiss() {
		this.dismissed++;
	}
}

test('dismiss applied: a good result goes after 5 s, unless it went another way; not once stopped', withTimers(async () => {
	const c = new FakeChanges();
	const d = new DismissApplied(c as never);
	d.start();
	c.go('applying');
	c.go('applied');
	mock.timers.tick(4999);
	assert.equal(c.dismissed, 0);
	mock.timers.tick(1);
	assert.equal(c.dismissed, 1);
	c.go('idle');
	c.go('applied');
	mock.timers.tick(1000);
	c.go('applying');
	mock.timers.tick(10_000);
	assert.equal(c.dismissed, 1, 'went another way: not dismissed');
	c.go('applied');
	d.stop();
	mock.timers.tick(10_000);
	assert.equal(c.dismissed, 1, 'stopped');
	const e = new DismissApplied(c as never);
	e.start();
	mock.timers.tick(5000);
	assert.equal(c.dismissed, 2, 'applied when it starts: dismissed too');
	e.stop();
}));

test('snapshots: touched every 10 minutes while started', withTimers(async () => {
	let sets = 0;
	const s = new StagedSnapshots({ get: () => ({ configs: { dhcp: '[]' } }), set: () => (sets++, true) });
	s.start();
	s.start();
	mock.timers.tick(599_999);
	assert.equal(sets, 0);
	mock.timers.tick(1);
	assert.equal(sets, 1, 'one interval, however often started');
	s.stop();
	mock.timers.tick(3_600_000);
	assert.equal(sets, 1);
}));

// --- signing in

test('sign in: busy, the session, or why it failed', async () => {
	const r = endpoint(c => (c.object === 'session' && c.method === 'login'
		? c.params.password === 'right' ? { result: [0, { ubus_rpc_session: 'abc', expires: 300, data: { username: 'root' } }] } : { result: [6] }
		: undefined));
	const s = new SignIn(r.ubus);
	const states: unknown[] = [];
	s.subscribe(x => states.push(x));
	assert.equal(await s.submit('root', 'wrong'), undefined);
	assert.equal(s.state.busy, false);
	assert.ok(s.state.error);
	const session = await s.submit('root', 'right');
	assert.equal(session?.sid, 'abc');
	assert.deepEqual(states.at(-1), { busy: true }, 'busy until the page changes; the error gone');
});

test('sign in: a second submit while one is under way (Enter twice) signs in once', async () => {
	let logins = 0;
	const r = endpoint(c => (c.object === 'session' && c.method === 'login'
		? (logins++, { result: [0, { ubus_rpc_session: 'abc', expires: 300, data: { username: 'root' } }] })
		: undefined));
	const s = new SignIn(r.ubus);
	const [a, b] = await Promise.all([s.submit('root', 'right'), s.submit('root', 'right')]);
	assert.equal(a?.sid, 'abc');
	assert.equal(b, undefined);
	assert.equal(logins, 1);
	// once it's done, another may
	assert.equal((await s.submit('root', 'right'))?.sid, 'abc');
	assert.equal(logins, 2);
});

// --- the hooks adapter, on a tiny runtime: one component, re-rendered by hand

function runtime() {
	let slots: unknown[] = [];
	let i = 0;
	let effects: (() => void)[] = [];
	let dirty = false;
	const cleanups = new Map<number, () => void>();
	const api: HooksApi = {
		useState<S>(initial: S | (() => S)) {
			const k = i++;
			if (!(k in slots)) slots[k] = typeof initial === 'function' ? (initial as () => S)() : initial;
			return [slots[k] as S, (next: S | ((p: S) => S)) => {
				slots[k] = typeof next === 'function' ? (next as (p: S) => S)(slots[k] as S) : next;
				dirty = true;
			}];
		},
		useEffect(effect, deps) {
			const k = i++;
			const prev = slots[k] as readonly unknown[] | undefined;
			if (prev && deps && prev.length === deps.length && prev.every((d, j) => Object.is(d, deps[j]))) return;
			slots[k] = deps;
			effects.push(() => {
				cleanups.get(k)?.();
				const c = effect();
				if (c) cleanups.set(k, c);
				else cleanups.delete(k);
			});
		},
		useRef<T>(initial: T) {
			const k = i++;
			if (!(k in slots)) slots[k] = { current: initial };
			return slots[k] as { current: T };
		},
	};
	return {
		hooks: (base => ({ ...base, useLoad: loadHook(base) }))(bindHooks(api)),
		render<T>(component: () => T): T {
			i = 0;
			effects = [];
			dirty = false;
			const out = component();
			effects.forEach(e => e());
			return out;
		},
		get dirty() {
			return dirty;
		},
		unmount() {
			cleanups.forEach(c => c());
			cleanups.clear();
			slots = [];
		},
	};
}

class Counter extends Store<number> {
	started = 0;
	stopped = 0;
	readonly name: string;
	constructor(name: string) {
		super(0);
		this.name = name;
	}

	inc() {
		this.setState(this.state + 1);
	}

	start() {
		this.started++;
	}

	stop() {
		this.stopped++;
	}
}

test('hooks: useStore renders the state and asks for a render on a new one', () => {
	const rt = runtime();
	const s = new Counter('a');
	assert.equal(rt.render(() => rt.hooks.useStore(s)), 0);
	s.inc();
	assert.equal(rt.dirty, true);
	assert.equal(rt.render(() => rt.hooks.useStore(s)), 1);
	rt.unmount();
	s.inc();
	assert.equal(rt.dirty, false, 'unsubscribed');
});

test('hooks: useController makes one per deps, started while in use, the old one stopped', () => {
	const rt = runtime();
	const made: Counter[] = [];
	const use = (dep: string) => rt.render(() => rt.hooks.useController(() => {
		const c = new Counter(dep);
		made.push(c);
		return c;
	}, [dep]));
	const a = use('a');
	assert.equal(use('a'), a, 'same deps: the same one');
	assert.equal(a.started, 1);
	const b = use('b');
	assert.notEqual(b, a);
	assert.deepEqual([a.stopped, b.started], [1, 1]);
	rt.unmount();
	assert.equal(b.stopped, 1);
	assert.equal(made.length, 2);
});

test('hooks: useLoad loads while run, again on a dep, with the newest load', async () => {
	const rt = runtime();
	const loads: string[] = [];
	const use = (run: boolean, dep: number, tag: string) => rt.render(() =>
		rt.hooks.useLoad(async () => (loads.push(tag), tag), String, () => {}, run, [dep]));
	use(false, 1, 'a');
	assert.deepEqual(loads, []);
	use(true, 1, 'b');
	use(true, 1, 'c');
	use(true, 2, 'd');
	await settle();
	assert.deepEqual(loads, ['b', 'd']);
	assert.equal(use(true, 2, 'e').data, 'd');
	rt.unmount();
});

// --- staged changes' risk

test('staged risk: reports merge, a clean check clears "couldn\'t check", nothing staged clears all', async () => {
	const r = uciRouter();
	const uci = new Uci(r.ubus);
	const changes = new Changes(uci);
	const kept: (SnapshotData | undefined)[] = [];
	const snapshots = new StagedSnapshots({ get: () => kept.at(-1), set: v => void kept.push(v) });
	const risk = new StagedRisk(changes, snapshots);
	risk.start();
	await uci.set('system', 'cfg01e48a', { hostname: 'router' });
	await changes.refresh();
	risk.report('unchecked');
	assert.equal(risk.state.risk, 'unchecked');
	assert.equal(await risk.check(uci), true); // no snapshot: nothing to find
	assert.equal(risk.state.risk, undefined);
	await snapshots.record(uci, 'system');
	await uci.set('system', 'ntp', { enabled: '0' }); // the config read differently now
	assert.equal(await risk.check(uci), false);
	assert.equal(risk.state.risk, 'changed');
	risk.report(undefined);
	assert.equal(risk.state.risk, 'changed');
	await changes.revert();
	assert.equal(risk.state.risk, undefined);
	assert.equal(kept.at(-1), undefined);
	risk.stop();
});

// --- this session's cache of the pages' data (page-cache.ts)

const SID_A = 'a'.repeat(32);
const SID_B = 'b'.repeat(32);

test('page cache: a revisit renders the last data, stale, before its load answers, then the fresh data', async () => {
	clearCache();
	const session = { sid: SID_A };
	const slot = { session, key: 'services' };
	const visit = () => {
		const rt = runtime();
		const l = loader<string[]>();
		const render = () => rt.render(() => rt.hooks.useLoad(l.load, String, () => {}, true, [], slot));
		return { rt, l, render };
	};
	const first = visit();
	assert.equal(first.render().data, undefined);
	first.l.pending[0].resolve(['dnsmasq']);
	await settle();
	assert.deepEqual(first.render().data, ['dnsmasq']);
	first.rt.unmount();

	const again = visit();
	const shown = again.render();
	assert.deepEqual(shown.data, ['dnsmasq']);
	assert.equal(shown.stale, true);
	assert.equal(again.l.pending.length, 1); // its own load asked all the same
	again.l.pending[0].resolve(['dnsmasq', 'odhcpd']);
	await settle();
	const fresh = again.render();
	assert.deepEqual(fresh.data, ['dnsmasq', 'odhcpd']);
	assert.ok(!fresh.stale);
	again.rt.unmount();

	// a load that fails leaves the copy shown, still stale
	const failing = new LoadController(() => Promise.reject(new Error('timeout')), { describe: String, expired: () => {} }, slot);
	await failing.reload();
	assert.deepEqual(failing.state.data, ['dnsmasq', 'odhcpd']);
	assert.equal(failing.state.stale, true);
	assert.match(failing.state.error!, /timeout/);
	// a loader without a slot isn't kept
	assert.equal(new LoadController(async () => 1, { describe: String, expired: () => {} }).state.data, undefined);
	clearCache();
});

test('page cache: a poll starts from the copy, with no prev from it, and keeps its own loads', async () => {
	clearCache();
	const slot = { session: { sid: SID_A }, key: 'overview' };
	const poll = (l: ReturnType<typeof loader<number>>) => new PollController(l, 60_000, { expired: () => {}, cache: slot });
	const l1 = loader<number>();
	const c1 = poll(l1);
	c1.start();
	l1.pending[0].resolve(1);
	await settle();
	c1.stop();

	const l2 = loader<number>();
	const c2 = poll(l2);
	assert.deepEqual(c2.state, { data: 1, stale: true });
	c2.start();
	l2.pending[0].resolve(2);
	await settle();
	// (a rate needs two of this poll's own: the copy isn't the last poll)
	assert.deepEqual(c2.state, { data: 2 });
	c2.refresh();
	l2.pending[1].resolve(3);
	await settle();
	assert.deepEqual(c2.state, { data: 3, prev: 2 });
	c2.stop();
	assert.deepEqual(poll(loader<number>()).state, { data: 3, stale: true });
	clearCache();
});

test('page cache: a page opened again knows its access at once, asked again all the same, its answers kept as they were', async () => {
	clearCache();
	const r = accessRouter(['sewr-monitor.processes']);
	r.ubus.sid = SID_A;
	const first = new AccessController(r.ubus, checks, { expired: () => assert.fail() });
	first.start();
	await settle();
	first.stop();

	const again = new AccessController(r.ubus, checks, { expired: () => assert.fail() });
	assert.equal(again.known, true);
	assert.equal(again.may(checks[0]), true);
	const shown = again.state.answers;
	let changes = 0;
	again.subscribe(() => changes++);
	again.start();
	await settle();
	assert.equal(r.requests.length, 2); // asked again
	assert.equal(again.state.answers, shown); // the same answers: nothing loads again
	assert.equal(changes, 0);
	again.stop();

	// a re-ask that fails keeps them (a session's answers don't change)
	r.down = true;
	const down = new AccessController(r.ubus, checks, { expired: () => assert.fail() });
	down.start();
	await settle();
	assert.equal(down.may(checks[0]), true);
	assert.equal(down.state.error?.kind, 'unreachable');
	clearCache();
	assert.equal(new AccessController(r.ubus, checks, { expired: () => assert.fail() }).known, false);
});

test('page cache: gone on sign-out, and never another session\'s', async () => {
	clearCache();
	const session = { sid: SID_A };
	const slot = { session, key: 'clients' };
	const load = (v: number) => new LoadController(async () => v, { describe: String, expired: () => {} }, slot).reload();
	await load(1);
	assert.equal(cached(slot), 1);
	clearCache(); // signed out (or the session expired)
	assert.equal(cached(slot), undefined);
	assert.deepEqual(new LoadController(async () => 2, { describe: String, expired: () => {} }, slot).state, {});

	await load(1);
	session.sid = SID_B; // signed in again
	assert.equal(cached(slot), undefined);
	await load(2);
	session.sid = SID_A;
	assert.equal(cached(slot), undefined); // the other session's went with a new one's
	session.sid = SID_B;
	assert.equal(cached(slot), 2);

	// a load that began before a sign-out isn't kept after it
	const l = loader<number>();
	const c = new LoadController(l.load, { describe: String, expired: () => {} }, slot);
	const done = c.reload();
	session.sid = ANONYMOUS_SID;
	clearCache();
	l.pending[0].resolve(3);
	await done;
	session.sid = SID_B;
	assert.equal(cached(slot), undefined);
	clearCache();
});

test('page cache: a settings form shows its cached config but takes no edits until its own read is in', async () => {
	clearCache();
	const r = uciRouter();
	r.ubus.sid = SID_A;
	const form = () => new FormState(new Uci(r.ubus), systemSettings, { cache: { session: r.ubus, key: systemSettings } });
	const first = form();
	assert.equal(first.state.loaded, false);
	assert.equal(await first.load(), true);
	assert.ok(!first.state.stale);

	const calls = r.calls.length;
	const again = form();
	assert.equal(r.calls.length, calls); // nothing asked for the copy
	assert.equal(again.state.loaded, true);
	assert.equal(again.state.stale, true);
	assert.equal(again.state.sections[0].rows[0].values.hostname, 'OpenWrt');
	again.change(0, 'hostname', 'router');
	assert.equal(again.state.dirty, false);
	assert.equal(await again.save(), false);

	await new Uci(r.ubus).set('system', 'cfg01e48a', { hostname: 'changed' });
	assert.equal(await again.load(), true);
	assert.ok(!again.state.stale);
	assert.equal(again.state.sections[0].rows[0].values.hostname, 'changed');
	assert.equal(again.state.notice, undefined);
	again.change(0, 'hostname', 'router');
	assert.equal(again.state.dirty, true);
	clearCache();
});
