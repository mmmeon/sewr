// StagedChanges with a health probe (ChangesOptions' health): sampled
// before applying (with what's applied), then after the holdoff, again
// and again a gap apart until one sample has every check that passed
// before passing, or the window ends. The web's way (confirmBy 'client')
// confirms by itself unless a check failed in every sample of the window;
// the terminal's (confirmBy 'user') shows the result beside its question.
// The probe here is scripted: one sample per call, in order, the last one
// again after that (core's health.ts makes the real one).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uciRouter } from '../../core/test/router.ts';
import { type ApplyState, type ChangesOptions, type Clock, type HealthAsk, type HealthSample, inFlight, StagedChanges, Uci } from '../src/index.ts';

function clock() {
	const start = 1_000_000;
	const events: [number, () => void][] = [];
	const c: Clock & { t: number; at(ms: number, fn: () => void): void } = {
		t: start,
		now: () => c.t,
		sleep: async ms => {
			c.t += ms;
			for (const e of events.filter(([t]) => t <= c.t)) {
				events.splice(events.indexOf(e), 1);
				e[1]();
			}
		},
		at: (ms, fn) => events.push([start + ms, fn]),
	};
	return c;
}

const ALL = ['route:wan', 'dns', 'service:dnsmasq'];
const ok = (ids = ALL): HealthSample => ({ checks: Object.fromEntries(ids.map(id => [id, true])) });
// every check of ALL passing but those failing
const failing = (...ids: string[]): HealthSample => ({ checks: Object.fromEntries(ALL.map(id => [id, !ids.includes(id)])) });
// every check of ALL passing but those left out
const without = (...ids: string[]): HealthSample => ({ checks: Object.fromEntries(ALL.filter(id => !ids.includes(id)).map(id => [id, true])) });

type Script = HealthSample | (() => HealthSample | Promise<HealthSample>);

// a router with the host name staged, StagedChanges on it with a probe
// answering samples in order (then the last one again); taken: when each
// was asked for (ms since the start), asks: what it was asked
async function setup(samples: Script[], opts: ChangesOptions = {}) {
	const c = clock();
	const r = uciRouter(c.now);
	const uci = new Uci(r.ubus);
	await uci.set('system', 'cfg01e48a', { hostname: 'router' });
	const taken: number[] = [];
	const asks: HealthAsk[] = [];
	const health = async (ask: HealthAsk) => {
		const s = samples[Math.min(taken.length, samples.length - 1)];
		taken.push(c.t - 1_000_000);
		asks.push(ask);
		return typeof s === 'function' ? s() : s;
	};
	let expired = 0;
	const changes = new StagedChanges(uci, { clock: c, timeout: 90, health, healthGapMs: 5000, onExpired: () => expired++, ...opts });
	c.at(600_000, () => changes.stop());
	const seen: ApplyState[] = [];
	changes.subscribe(s => {
		if (JSON.stringify(seen.at(-1)) !== JSON.stringify(s.apply)) seen.push(s.apply);
	});
	return { c, r, changes, taken, asks, seen, expired: () => expired };
}

const confirmedAt = (r: ReturnType<typeof uciRouter>, c: ReturnType<typeof clock>) => {
	let at = 0;
	r.onCall = x => {
		if (x.method === 'confirm' && !at) at = c.t - 1_000_000;
	};
	return () => at;
};
const healthOf = (seen: ApplyState[]) => seen.flatMap(a => (a.phase === 'confirming' && a.health ? [a.health] : []));
const asked = (seen: ApplyState[]) => seen.some(a => a.phase === 'confirming' && a.asking);
const count = (calls: string[], key: string) => calls.filter(x => x === key).length;
const memoryOf = () => {
	const m = new Map<string, string[]>();
	return { m, memory: { get: (t: string) => m.get(t), set: (t: string, b: string[]) => void m.set(t, b), delete: (t: string) => void m.delete(t) } };
};

test('no checks available: as without a probe, confirmed once the holdoff is over', async () => {
	const { c, r, changes, taken, seen } = await setup([{ checks: {} }]);
	const at = confirmedAt(r, c);
	await changes.apply();
	assert.deepEqual(seen.map(a => a.phase), ['applying', 'confirming', 'applied']);
	assert.equal(at(), 4250);
	assert.deepEqual(taken, [0]); // only before applying
	assert.deepEqual(healthOf(seen), []);
});

test('the probe is asked with what\'s applied before, and with what passed then after', async () => {
	const { changes, asks } = await setup([{ checks: { ...ok().checks, 'service:x': false } }, ok()]);
	await changes.apply();
	assert.deepEqual(asks, [{ changes: { system: [['set', 'cfg01e48a', 'hostname', 'router']] } }, { before: ALL }]);
});

test('checks that failed before only: as without a probe', async () => {
	const { c, r, changes, taken } = await setup([{ checks: { dns: false, 'service:x': false } }]);
	const at = confirmedAt(r, c);
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.equal(at(), 4250);
	assert.deepEqual(taken, [0]);
});

test('all pass: one sample after the holdoff, then confirmed at once', async () => {
	const { c, r, changes, taken, seen } = await setup([ok()]);
	const at = confirmedAt(r, c);
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.deepEqual(taken, [0, 4250]);
	assert.equal(at(), 4250);
	assert.deepEqual(healthOf(seen), [{ checking: true }]);
	assert.ok(!asked(seen));
});

test('a check failing a while (a service restarting) and then passing: confirmed after the sample it passes in', async () => {
	const { c, r, changes, taken, seen } = await setup([ok(), failing('service:dnsmasq'), failing('service:dnsmasq'), ok()]);
	const at = confirmedAt(r, c);
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.deepEqual(taken, [0, 4250, 9250, 14250]);
	assert.equal(at(), 14250);
	assert.ok(!asked(seen));
});

test('a check that fails in every sample of the window has stopped: not confirmed, the user asked, until the router\'s timer', async () => {
	const { r, changes, taken, seen } = await setup([ok(), failing('dns')]);
	await changes.apply();
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
	// every 5 s from the holdoff while a sample (10 s at most) still ends by
	// 44 s after applying (the holdoff and 40 s); then on while it asks
	assert.deepEqual(taken.slice(0, 7), [0, 4250, 9250, 14250, 19250, 24250, 29250]);
	assert.ok(taken.length > 7 && taken.at(-1)! <= 70_000);
	const a = seen.find(x => x.phase === 'confirming' && x.asking);
	assert.deepEqual(a, { phase: 'confirming', deadline: 1_090_000, own: true, unreachable: false, asking: true, health: { stopped: ['dns'], working: ['route:wan', 'service:dnsmasq'] } });
	assert.deepEqual(changes.state.apply, { phase: 'rolled-back', reason: 'timeout', asked: true });
	assert.equal(r.last?.result, 'timed-out');
});

test('a check failing and passing by turns, or uncertain in some samples: not stopped', async () => {
	const { r, changes, seen } = await setup([ok(), failing('dns'), without('dns', 'service:dnsmasq'), failing('service:dnsmasq'), failing('dns')]);
	await changes.apply();
	// dns and dnsmasq each passed in some sample: confirmed at the window's end
	assert.equal(r.last?.result, 'confirmed');
	assert.ok(!asked(seen));
});

test('uncertain in every sample: nothing stopped, confirmed when the window ends', async () => {
	const { c, r, changes, seen } = await setup([ok(), without('dns')]);
	const at = confirmedAt(r, c);
	await changes.apply();
	assert.equal(r.last?.result, 'confirmed');
	assert.ok(at() > 29250 && at() <= 45_000, `confirmed at ${at()}`);
	assert.ok(!asked(seen));
});

test('a probe that never settles: each sample ends at its limit as no answer, and the apply is still confirmed in time', async () => {
	const { r, changes, taken } = await setup([ok(), () => new Promise<HealthSample>(() => {})], { healthSampleMs: 5 });
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.equal(r.last?.result, 'confirmed');
	assert.ok(taken.length > 2);
});

test('a before sample that never settles: applied without checks', async () => {
	const { c, r, changes } = await setup([() => new Promise<HealthSample>(() => {})], { healthSampleMs: 5 });
	const at = confirmedAt(r, c);
	await changes.apply();
	assert.equal(r.last?.result, 'confirmed');
	assert.equal(at(), 4250);
});

test('a probe that throws counts for nothing', async () => {
	let n = 0;
	const { r, changes } = await setup([() => {
		if (n++) throw new Error('x');
		return ok();
	}]);
	await changes.apply();
	assert.equal(r.last?.result, 'confirmed');
});

test('unreachable after applying: today\'s path (no answer, then the router\'s rollback), nothing claimed', async () => {
	const { c, r, changes, taken, seen } = await setup([ok(), { checks: {}, unreachable: true }]);
	c.at(1, () => r.down = true);
	c.at(120_000, () => r.down = false);
	await changes.apply();
	assert.deepEqual(taken, [0, 4250]);
	const phases = seen.map(a => (a.phase === 'confirming' ? `confirming${a.unreachable ? ' (unreachable)' : ''}` : a.phase)).filter((p, i, l) => p !== l[i - 1]);
	assert.deepEqual(phases, ['applying', 'confirming', 'confirming (unreachable)', 'waiting', 'rolled-back']);
	assert.deepEqual(changes.state.apply, { phase: 'rolled-back', reason: 'timeout' });
	assert.ok(!asked(seen));
});

test('keep anyway: confirm() keeps what stopped', async () => {
	const { c, r, changes, seen } = await setup([ok(), failing('service:dnsmasq')]);
	let kept: Promise<void> | undefined;
	c.at(50_000, () => {
		assert.ok(changes.state.apply.phase === 'confirming' && changes.state.apply.asking);
		kept = changes.confirm();
	});
	await changes.apply();
	await kept;
	assert.equal(r.last?.result, 'confirmed');
	assert.deepEqual(healthOf(seen).at(-1), { stopped: ['service:dnsmasq'], working: ['route:wan', 'dns'] });
});

test('undo now: rollback() undoes it, the changes staged again', async () => {
	const { c, r, changes } = await setup([ok(), failing('dns')]);
	let undone: Promise<void> | undefined;
	c.at(50_000, () => undone = changes.rollback());
	await changes.apply();
	await undone;
	assert.deepEqual(changes.state.apply, { phase: 'rolled-back', reason: 'requested' });
	assert.equal(changes.state.count, 1);
	assert.equal(r.last?.result, 'rolled-back');
});

test('undo while the health is checked stops the checks', async () => {
	const { c, r, changes, taken } = await setup([ok(), failing('dns')]);
	let undone: Promise<void> | undefined;
	c.at(5000, () => undone = changes.rollback());
	await changes.apply();
	await undone;
	assert.deepEqual(changes.state.apply, { phase: 'rolled-back', reason: 'requested' });
	assert.deepEqual(taken, [0, 4250]);
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
});

test('the session ends mid-check: the checks say nothing, and the apply ends as today (session-ended)', async () => {
	let r: ReturnType<typeof uciRouter> | undefined;
	const s = await setup([ok(), () => {
		r!.expired = true;
		return { checks: {} };
	}]);
	r = s.r;
	await s.changes.apply();
	assert.equal(s.changes.state.apply.phase === 'failed' && s.changes.state.apply.reason, 'session-ended');
	assert.equal(s.expired(), 1);
});

test('the reply to apply lost: the checks still hold the confirm', async () => {
	const { r, changes, seen } = await setup([ok(), failing('route:wan', 'service:dnsmasq')]);
	r.loseReply = 'sewr.apply';
	await changes.apply();
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
	assert.deepEqual(healthOf(seen).at(-1), { stopped: ['route:wan', 'service:dnsmasq'], working: ['dns'] });
});

test('too little time left for a sample before the window ends: confirmed at once, as today', async () => {
	// a 30 s rollback leaves 10 s before the user's 20 s: less than a sample may take
	const { c, r, changes, taken } = await setup([ok(), failing(...ALL)], { timeout: 30 });
	const at = confirmedAt(r, c);
	await changes.apply();
	assert.deepEqual(taken, [0]);
	assert.equal(at(), 4250);
	assert.equal(changes.state.apply.phase, 'applied');
});

test('the user confirms (terminal): the result shows beside the question, y still needed', async () => {
	const { c, r, changes, seen } = await setup([ok(), failing('dns')], { confirmBy: 'user' });
	let kept: Promise<void> | undefined;
	c.at(70_000, () => kept = changes.confirm());
	await changes.apply();
	await kept;
	const health = seen.filter(a => a.phase === 'confirming' && a.asking).map(a => a.phase === 'confirming' && a.health);
	assert.deepEqual(health[0], { checking: true });
	assert.deepEqual(health.at(-1), { stopped: ['dns'], working: ['route:wan', 'service:dnsmasq'] });
	assert.equal(r.last?.result, 'confirmed');
});

test('the user confirms, nothing stopped: what still works, and still waits for y', async () => {
	const { r, changes, seen } = await setup([ok()], { confirmBy: 'user' });
	await changes.apply();
	assert.deepEqual(healthOf(seen).at(-1), { stopped: [], working: ALL });
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
	assert.deepEqual(changes.state.apply, { phase: 'rolled-back', reason: 'timeout' });
});

test('the user confirms while the health is still checked: kept, the checks stop', async () => {
	const { c, r, changes, taken } = await setup([ok()], { confirmBy: 'user' });
	let kept: Promise<void> | undefined;
	c.at(1000, () => kept = changes.confirm());
	await changes.apply();
	await kept;
	assert.equal(r.last?.result, 'confirmed');
	assert.deepEqual(taken, [0]);
});

test('what passed before is kept by the token while the apply waits, and forgotten once it has ended', async () => {
	const { m, memory } = memoryOf();
	const kept: string[][] = [];
	const { c, changes } = await setup([ok(), failing('dns')], { healthMemory: memory });
	c.at(10_000, () => kept.push(...m.values()));
	await changes.apply();
	assert.deepEqual(kept, [ALL]);
	assert.equal(m.size, 0);
});

test('another tab of the session that finds what passed before never confirms by itself: it asks, unchecked, and follows the apply to its end', async () => {
	const { m, memory } = memoryOf();
	const a = await setup([ok(), failing('dns')], { healthMemory: memory });
	let bAsked = 0;
	const b = new StagedChanges(new Uci(a.r.ubus), { clock: a.c, timeout: 90, healthMemory: memory, health: async () => {
		bAsked++;
		return ok();
	} });
	a.c.at(600_000, () => b.stop());
	let synced: Promise<void> | undefined;
	a.c.at(1000, () => synced = b.sync());
	const bSeen: ApplyState[] = [];
	b.subscribe(s => bSeen.push(s.apply));
	await a.changes.apply();
	await synced;
	assert.equal(count(a.r.calls, 'sewr.confirm'), 0);
	assert.equal(bAsked, 0, 'the other tab samples nothing');
	assert.ok(bSeen.some(x => x.phase === 'confirming' && x.own && x.asking && !x.health));
	assert.equal(a.r.last?.result, 'timed-out');
	assert.equal(m.size, 0);
});

test('another tab that finds what passed before, while the applying one confirms: it ends as applied', async () => {
	const { memory } = memoryOf();
	const a = await setup([ok(), failing('dns'), ok()], { healthMemory: memory });
	const b = new StagedChanges(new Uci(a.r.ubus), { clock: a.c, timeout: 90, healthMemory: memory, health: async () => ok() });
	a.c.at(600_000, () => b.stop());
	let synced: Promise<void> | undefined;
	a.c.at(1000, () => synced = b.sync());
	await a.changes.apply();
	await synced;
	assert.equal(a.r.last?.result, 'confirmed');
	assert.equal(b.state.apply.phase, 'applied');
});

test('without what passed before (another client, no memory), the session\'s apply is confirmed as without a probe', async () => {
	const a = await setup([ok(), failing('dns')]);
	const b = new StagedChanges(new Uci(a.r.ubus), { clock: a.c, timeout: 90, health: async () => failing('dns') });
	a.c.at(600_000, () => b.stop());
	let synced: Promise<void> | undefined;
	a.c.at(1000, () => synced = b.sync());
	await a.changes.apply();
	await synced;
	assert.equal(a.r.last?.result, 'confirmed');
});

test('a memory that throws or holds something else: kept here only, nothing recalled', async () => {
	const bad = { get: () => ['', 3] as never, set: () => {
		throw new Error('full');
	}, delete: () => {
		throw new Error('x');
	} };
	const { r, changes } = await setup([ok(), failing('dns')], { healthMemory: bad });
	await changes.apply();
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
	assert.deepEqual(changes.state.apply, { phase: 'rolled-back', reason: 'timeout', asked: true });
});

test('a check failing in one certain sample only (an interface torn down to restart, then coming up): not stopped', async () => {
	// W1: wan down at the first sample, coming up (uncertain) for the rest of the window, back at 45 s
	const at = () => s.taken.at(-1)!;
	const s = await setup([() => (at() === 0 ? ok() : at() < 5000 ? failing('route:wan') : at() < 45_000 ? without('route:wan') : ok())]);
	await s.changes.apply();
	assert.ok(!asked(s.seen), JSON.stringify(healthOf(s.seen)));
	assert.equal(s.r.last?.result, 'confirmed');
});

test('after the window, the web samples on while it asks: everything back, it says so and confirms (the user hasn\'t acted)', async () => {
	let n = 0;
	const { r, changes, seen, taken } = await setup([() => (n++ === 0 ? ok() : taken.at(-1)! < 50_000 ? failing('dns') : ok())]);
	await changes.apply();
	assert.ok(asked(seen));
	assert.deepEqual(healthOf(seen).at(-1), { stopped: [], working: ALL });
	assert.equal(r.last?.result, 'confirmed');
	assert.ok(taken.at(-1)! >= 50_000 && taken.at(-1)! < 60_000, `last sample at ${taken.at(-1)}`);
});

test('after the window, nothing back: samples stop leaving the user 10 s and a sample\'s time before the rollback', async () => {
	const { r, changes, taken } = await setup([ok(), failing('dns')]);
	await changes.apply();
	assert.equal(r.last?.result, 'timed-out');
	// deadline 90 s: the last sample starts by 70 s (90 - 10 - 10)
	assert.ok(taken.at(-1)! <= 70_000 && taken.at(-1)! > 60_000, `last sample at ${taken.at(-1)}`);
});

test('after the window, something back but not all: the line says what\'s still stopped; no confirm', async () => {
	let n = 0;
	const { r, changes, seen, taken } = await setup([() => (n++ === 0 ? ok() : taken.at(-1)! < 50_000 ? failing('dns', 'service:dnsmasq') : failing('dns'))]);
	await changes.apply();
	assert.deepEqual(healthOf(seen).at(-1), { stopped: ['dns'], working: ['route:wan', 'service:dnsmasq'] });
	assert.equal(r.last?.result, 'timed-out');
});

test('the terminal: everything back after the window updates its line, and still waits for y', async () => {
	let n = 0;
	const { r, changes, seen, taken } = await setup([() => (n++ === 0 ? ok() : taken.at(-1)! < 50_000 ? failing('dns') : ok())], { confirmBy: 'user' });
	await changes.apply();
	assert.deepEqual(healthOf(seen).at(-1), { stopped: [], working: ALL });
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
	assert.equal(r.last?.result, 'timed-out');
});

test('a tab that only asks and ends on its own (its session gone) leaves the record to the applying tab', async () => {
	const { m, memory } = memoryOf();
	// the applying client: the user's word, no probe; its token's record kept
	const a = await setup([], { confirmBy: 'user', health: undefined });
	const b = new StagedChanges(new Uci(a.r.ubus), { clock: a.c, timeout: 90, healthMemory: memory, health: async () => ok(), onExpired: () => {} });
	a.c.at(600_000, () => b.stop());
	let synced: Promise<void> | undefined;
	a.c.at(1000, () => {
		m.set(a.r.slot!.token, ALL);
		synced = b.sync();
	});
	a.c.at(10_000, () => a.r.expired = true);
	await a.changes.apply();
	await synced;
	assert.equal(b.state.apply.phase === 'failed' && b.state.apply.reason, 'session-ended');
	assert.deepEqual([...m.keys()], ['token1']);
});

test('the applying tab reloaded (the memory says the apply is this client\'s): checks it and confirms by itself', async () => {
	const { m, memory } = memoryOf();
	const mine = { ...memory, mine: (t: string) => m.has(t) };
	const a = await setup([], { confirmBy: 'user', health: undefined });
	let sampled = 0;
	const b = new StagedChanges(new Uci(a.r.ubus), { clock: a.c, timeout: 90, healthMemory: mine, health: async () => {
		sampled++;
		return ok();
	} });
	a.c.at(600_000, () => b.stop());
	let synced: Promise<void> | undefined;
	a.c.at(1000, () => {
		m.set(a.r.slot!.token, ALL);
		synced = b.sync();
	});
	await a.changes.apply();
	await synced;
	assert.ok(sampled > 0);
	assert.equal(a.r.last?.result, 'confirmed');
	assert.equal(m.size, 0);
});

// --- two loops at once (the asking and its samples): a clock with a timer
// queue, which runs them in the order of their times (the clock above adds
// every sleep, whichever loop sleeps)

function queued() {
	const start = 1_000_000;
	const timers: { t: number; fn: () => void }[] = [];
	let scheduled = false;
	const tick = () => {
		scheduled = false;
		if (!timers.length) return;
		timers.sort((x, y) => x.t - y.t);
		const x = timers.shift()!;
		c.t = Math.max(c.t, x.t);
		try {
			x.fn();
		} catch (e) {
			// the test's own: thrown where the test runner sees it (it fails),
			// the timers going on (nothing stalls)
			setImmediate(() => {
				throw e;
			});
		}
		kick();
	};
	const kick = () => {
		if (!scheduled) {
			scheduled = true;
			setImmediate(tick);
		}
	};
	const c: Clock & { t: number; at(ms: number, fn: () => void): void } = {
		t: start,
		now: () => c.t,
		sleep: ms => new Promise<void>(res => {
			timers.push({ t: c.t + ms, fn: res });
			kick();
		}),
		at: (ms, fn) => {
			timers.push({ t: start + ms, fn });
			kick();
		},
	};
	return c;
}

const dnsDown = failing('dns');

for (const reloadAt of [40_000, 55_000, 62_000])
	test(`the applying tab reloaded at ${reloadAt / 1000} s while something stays stopped: it asks, and never confirms`, async () => {
		const c = queued();
		const r = uciRouter(c.now);
		await new Uci(r.ubus).set('system', 'cfg01e48a', { hostname: 'router' });
		const { m, memory } = memoryOf();
		const mineSet = new Set<string>();
		const mine = { ...memory, set: (t: string, b: string[]) => { m.set(t, b); mineSet.add(t); }, mine: (t: string) => mineSet.has(t) };
		const health = async () => (c.t === 1_000_000 ? ok() : dnsDown);
		const a = new StagedChanges(new Uci(r.ubus), { clock: c, timeout: 90, health, healthMemory: mine, onExpired: () => {} });
		let b: StagedChanges | undefined;
		let synced: Promise<void> | undefined;
		const bSeen: ApplyState[] = [];
		c.at(reloadAt, () => {
			a.stop();
			b = new StagedChanges(new Uci(r.ubus), { clock: c, timeout: 90, health, healthMemory: mine, onExpired: () => {} });
			b.subscribe(s => bSeen.push(s.apply));
			synced = b.sync();
		});
		c.at(600_000, () => b?.stop());
		void a.apply();
		while (!synced || b?.state.apply.phase === 'confirming' || b?.state.apply.phase === 'checking') await new Promise(res => setTimeout(res, 5));
		await synced;
		assert.equal(count(r.calls, 'sewr.confirm'), 0, `confirmed after a reload at ${reloadAt}`);
		assert.ok(bSeen.some(x => x.phase === 'confirming' && x.own && x.asking), JSON.stringify(bSeen.at(-1)));
		assert.equal(r.last?.result, 'timed-out');
	});

test('the applying tab reloaded, everything back: confirmed by itself after a sample with everything passing', async () => {
	const c = queued();
	const r = uciRouter(c.now);
	await new Uci(r.ubus).set('system', 'cfg01e48a', { hostname: 'router' });
	const { m, memory } = memoryOf();
	const mineSet = new Set<string>();
	const mine = { ...memory, set: (t: string, b: string[]) => { m.set(t, b); mineSet.add(t); }, mine: (t: string) => mineSet.has(t) };
	const health = async () => (c.t === 1_000_000 || c.t > 1_064_000 ? ok() : dnsDown);
	const a = new StagedChanges(new Uci(r.ubus), { clock: c, timeout: 90, health, healthMemory: mine, onExpired: () => {} });
	let b: StagedChanges | undefined;
	let synced: Promise<void> | undefined;
	c.at(62_000, () => {
		a.stop();
		b = new StagedChanges(new Uci(r.ubus), { clock: c, timeout: 90, health, healthMemory: mine, onExpired: () => {} });
		synced = b.sync();
	});
	c.at(600_000, () => b?.stop());
	void a.apply();
	while (!synced || b?.state.apply.phase === 'confirming' || b?.state.apply.phase === 'checking') await new Promise(res => setTimeout(res, 5));
	await synced;
	assert.equal(r.last?.result, 'confirmed');
	assert.equal(b!.state.apply.phase, 'applied');
});

for (const how of ['undone in another tab', 'confirmed in LuCI', 'undone here'] as const)
	test(`asking about what stopped, the apply ${how}: no confirm once this client sees it end, one end`, async () => {
		const c = queued();
		const r = uciRouter(c.now);
		await new Uci(r.ubus).set('system', 'cfg01e48a', { hostname: 'router' });
		let ended = false;
		// the old settings back: everything passes again
		const health = async () => (c.t === 1_000_000 || ended ? ok() : dnsDown);
		const a = new StagedChanges(new Uci(r.ubus), { clock: c, timeout: 90, health, onExpired: () => {} });
		c.at(600_000, () => a.stop());
		const seen: ApplyState[] = [];
		a.subscribe(s => seen.push(s.apply));
		c.at(40_300, () => {
			ended = true;
			if (how === 'undone in another tab') void new Uci(r.ubus).rollback(r.slot!.token);
			else if (how === 'confirmed in LuCI') r.luciConfirm();
			else void a.rollback();
		});
		await a.apply();
		await new Promise(res => setTimeout(res, 300));
		assert.equal(count(r.calls, 'sewr.confirm'), 0);
		// it ended once: no confirming after the end
		const end = seen.findIndex(x => !inFlight(x));
		assert.ok(end > 0 && seen.slice(end).every(x => !inFlight(x)), seen.map(x => x.phase).join());
		assert.ok(!seen.some(x => x.phase === 'confirming' && x.health && 'stopped' in x.health && !x.health.stopped.length), 'never "everything back"');
	});

test('the user\'s click while it samples on stops the confirm by itself (Keep: one confirm, the user\'s)', async () => {
	const c = queued();
	const r = uciRouter(c.now);
	await new Uci(r.ubus).set('system', 'cfg01e48a', { hostname: 'router' });
	const health = async () => (c.t === 1_000_000 || c.t > 1_050_000 ? ok() : dnsDown);
	const a = new StagedChanges(new Uci(r.ubus), { clock: c, timeout: 90, health, onExpired: () => {} });
	c.at(600_000, () => a.stop());
	let kept: Promise<void> | undefined;
	c.at(45_000, () => kept = a.confirm());
	await a.apply();
	await kept;
	await new Promise(res => setTimeout(res, 300));
	assert.equal(count(r.calls, 'sewr.confirm'), 1);
	assert.equal(a.state.apply.phase, 'applied');
});

for (const [what, record] of [['another apply\'s record', { token: 'tokenOther', before: ALL }], ['no record', undefined]] as const)
	for (const reloadAt of [10_000, 40_000, 60_000])
		test(`the applying tab reloaded at ${reloadAt / 1000} s, its mark there but ${what}: it asks, unchecked, and never confirms`, async () => {
			const c = queued();
			const r = uciRouter(c.now);
			await new Uci(r.ubus).set('system', 'cfg01e48a', { hostname: 'router' });
			let kept: { token: string; before: string[] } | undefined;
			let mark: string | undefined;
			const memory = {
				get: (t: string) => (kept?.token === t ? kept.before : undefined),
				set: (t: string, b: string[]) => {
					kept = { token: t, before: b };
					mark = t;
				},
				delete: (t: string) => {
					if (kept?.token === t) kept = undefined;
					if (mark === t) mark = undefined;
				},
				mine: (t: string) => mark === t,
			};
			let sampled = 0;
			const health = async () => (c.t === 1_000_000 ? ok() : (sampled++, dnsDown));
			const a = new StagedChanges(new Uci(r.ubus), { clock: c, timeout: 90, health, healthMemory: memory, onExpired: () => {} });
			let b: StagedChanges | undefined;
			let synced: Promise<void> | undefined;
			const bSeen: ApplyState[] = [];
			c.at(reloadAt, () => {
				a.stop();
				kept = record && { ...record, before: [...record.before] };
				sampled = 0;
				b = new StagedChanges(new Uci(r.ubus), { clock: c, timeout: 90, health, healthMemory: memory, onExpired: () => {} });
				b.subscribe(x => bSeen.push(x.apply));
				synced = b.sync();
			});
			c.at(600_000, () => b?.stop());
			void a.apply();
			while (!synced || b?.state.apply.phase === 'confirming' || b?.state.apply.phase === 'checking') await new Promise(res => setTimeout(res, 5));
			await synced;
			assert.equal(count(r.calls, 'sewr.confirm'), 0);
			assert.equal(sampled, 0, 'the reloaded tab samples nothing');
			assert.ok(bSeen.some(x => x.phase === 'confirming' && x.own && x.asking && !x.health), JSON.stringify(bSeen.at(-1)));
			assert.equal(r.last?.result, 'timed-out');
		});

for (const undoAt of [39_000, 39_200, 44_000])
	test(`undone in another tab at ${undoAt / 1000} s, before this one has seen it end: it sends no confirm`, async () => {
		const c = queued();
		const r = uciRouter(c.now);
		await new Uci(r.ubus).set('system', 'cfg01e48a', { hostname: 'router' });
		let undone = false;
		const health = async () => (c.t === 1_000_000 || undone ? ok() : dnsDown);
		const a = new StagedChanges(new Uci(r.ubus), { clock: c, timeout: 90, health, onExpired: () => {} });
		c.at(600_000, () => a.stop());
		c.at(undoAt, () => {
			undone = true;
			if (r.slot) void new Uci(r.ubus).rollback(r.slot.token);
		});
		await a.apply();
		await new Promise(res => setTimeout(res, 300));
		assert.equal(count(r.calls, 'sewr.confirm'), 0);
		assert.deepEqual(a.state.apply, { phase: 'rolled-back', reason: 'requested' });
	});

for (const undoAt of [8000, 12_000])
	test(`undone in another tab at ${undoAt / 1000} s, in the window: the clean sample after it sends no confirm`, async () => {
		const c = queued();
		const r = uciRouter(c.now);
		await new Uci(r.ubus).set('system', 'cfg01e48a', { hostname: 'router' });
		let undone = false;
		const health = async () => (c.t === 1_000_000 || undone ? ok() : dnsDown);
		const a = new StagedChanges(new Uci(r.ubus), { clock: c, timeout: 90, health, onExpired: () => {} });
		c.at(600_000, () => a.stop());
		c.at(undoAt, () => {
			undone = true;
			if (r.slot) void new Uci(r.ubus).rollback(r.slot.token);
		});
		await a.apply();
		assert.equal(count(r.calls, 'sewr.confirm'), 0);
		assert.deepEqual(a.state.apply, { phase: 'rolled-back', reason: 'requested' });
	});

test('the applying tab reloaded, undone in another tab while it checks: no confirm', async () => {
	const c = queued();
	const r = uciRouter(c.now);
	await new Uci(r.ubus).set('system', 'cfg01e48a', { hostname: 'router' });
	const { m, memory } = memoryOf();
	const mineSet = new Set<string>();
	const mine = { ...memory, set: (t: string, b: string[]) => { m.set(t, b); mineSet.add(t); }, mine: (t: string) => mineSet.has(t) };
	let undone = false;
	const health = async () => (c.t === 1_000_000 || undone ? ok() : dnsDown);
	const a = new StagedChanges(new Uci(r.ubus), { clock: c, timeout: 90, health, healthMemory: mine, onExpired: () => {} });
	let b: StagedChanges | undefined;
	let synced: Promise<void> | undefined;
	c.at(10_000, () => {
		a.stop();
		b = new StagedChanges(new Uci(r.ubus), { clock: c, timeout: 90, health, healthMemory: mine, onExpired: () => {} });
		synced = b.sync();
	});
	c.at(15_000, () => {
		undone = true;
		if (r.slot) void new Uci(r.ubus).rollback(r.slot.token);
	});
	c.at(600_000, () => b?.stop());
	void a.apply();
	while (!synced || b?.state.apply.phase === 'confirming' || b?.state.apply.phase === 'checking') await new Promise(res => setTimeout(res, 5));
	await synced;
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
	assert.deepEqual(b!.state.apply, { phase: 'rolled-back', reason: 'requested' });
});

test('the check before confirming gets no answer: confirmed as before', async () => {
	const { r, changes } = await setup([ok()]);
	// the pending asked right before the confirm is lost
	r.drop = x => x.method === 'pending' && count(r.calls, 'sewr.confirm') === 0;
	await changes.apply();
	assert.equal(r.last?.result, 'confirmed');
});

test('a clean sample too close to the rollback to ask first (2 s before its 10 s margin): confirmed without asking', async () => {
	const c = queued();
	const r = uciRouter(c.now);
	await new Uci(r.ubus).set('system', 'cfg01e48a', { hostname: 'router' });
	let cleanAt = 0;
	const health = async () => {
		if (c.t === 1_000_000) return ok();
		if (c.t < 1_079_000) return dnsDown;
		cleanAt ||= c.t;
		return ok();
	};
	// a question asked right then would hear "no longer waits"
	r.override = x => (x.method === 'pending' && c.t === cleanAt ? { result: [0, { pending: false }] } : undefined);
	const a = new StagedChanges(new Uci(r.ubus), { clock: c, timeout: 90, health, healthSampleMs: 500, onExpired: () => {} });
	c.at(600_000, () => a.stop());
	await a.apply();
	assert.equal(cleanAt - 1_000_000, 79_250);
	assert.equal(r.last?.result, 'confirmed');
});
