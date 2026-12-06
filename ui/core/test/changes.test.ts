import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ApplyState, type Clock, type SyncMark, Ubus, Uci } from '../src/client.ts';
import { Changes } from '../src/changes.ts';
import { ConfirmGuard } from '../src/snapshot.ts';
import { uciRouter } from './router.ts';

// time that moves only when the code under test sleeps; at(ms, fn) runs fn
// once that much time has passed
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

function phases(changes: Changes) {
	const seen: string[] = [];
	changes.subscribe(s => {
		const a: ApplyState = s.apply;
		const p = a.phase === 'confirming' ? `confirming${a.own ? '' : ' (other)'}${a.unreachable ? ' (unreachable)' : ''}` : a.phase;
		if (seen.at(-1) !== p) seen.push(p);
	});
	return seen;
}

// a router with the host name staged, and Changes on it
async function setup(opts: { timeout?: number; retryMs?: number; confirmBy?: 'client' | 'user' } = {}) {
	const c = clock();
	const r = uciRouter(c.now);
	const uci = new Uci(r.ubus);
	await uci.set('system', 'cfg01e48a', { hostname: 'router' });
	let expired = 0;
	const changes = new Changes(uci, { clock: c, timeout: 30, onExpired: () => expired++, ...opts });
	return { c, r, uci, changes, seen: phases(changes), expired: () => expired };
}

const message = (a: ApplyState) => (a.phase === 'failed' ? a.message : '');
const count = (calls: string[], key: string) => calls.filter(x => x === key).length;

test('apply, then confirm once the plugin\'s holdoff is over', async () => {
	const { c, r, changes, seen } = await setup();
	let confirmedAt = 0;
	r.onCall = x => {
		if (x.method === 'confirm') confirmedAt = c.t;
	};
	await changes.apply();
	assert.deepEqual(seen, ['applying', 'confirming', 'applied']);
	assert.equal(confirmedAt, 1_004_250); // the holdoff and a margin
	assert.equal(changes.state.count, 0);
	assert.equal(r.slot, null);
	assert.equal(count(r.calls, 'sewr.confirm'), 1);
	changes.dismiss();
	assert.equal(changes.state.apply.phase, 'idle');
});

test('sync: replies asked for while an apply was confirming are dropped once it has ended', async () => {
	const { c, r, changes } = await setup();
	let since: SyncMark | undefined;
	c.at(1000, () => since = changes.syncMark());
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	// what the follow-up got back while it was still waiting
	const stale = {
		changes: { ok: true as const, data: { changes: {} } },
		pending: { ok: true as const, data: { pending: true, own: true, token: 'token1', remaining: 85, holdoff: 0 } },
	};
	await changes.sync(stale, since);
	assert.equal(changes.state.apply.phase, 'applied');
	assert.equal(count(r.calls, 'sewr.confirm'), 1);
});

test('cut off after apply: the router rolls back, the changes are staged again', async () => {
	const { c, r, changes, seen } = await setup();
	const reach: boolean[] = [];
	r.ubus.watch(ok => reach.at(-1) !== ok && reach.push(ok));
	c.at(1, () => r.down = true);
	c.at(60_000, () => r.down = false);
	await changes.apply();
	assert.deepEqual(seen, ['applying', 'confirming', 'confirming (unreachable)', 'waiting', 'rolled-back']);
	assert.deepEqual(changes.state.apply, { phase: 'rolled-back', reason: 'timeout' });
	assert.equal(changes.state.count, 1);
	assert.deepEqual(reach, [true, false, true]);
});

test('a confirm whose reply got lost ends as applied (the plugin remembers)', async () => {
	const { r, changes } = await setup();
	r.loseReply = 'sewr.confirm';
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.equal(count(r.calls, 'sewr.confirm'), 2);
});

test('undo during the holdoff stages the changes again', async () => {
	const { c, r, changes } = await setup();
	let undone: Promise<void> | undefined;
	c.at(1000, () => undone = changes.rollback());
	await changes.apply();
	await undone;
	assert.deepEqual(changes.state.apply, { phase: 'rolled-back', reason: 'requested' });
	assert.equal(changes.state.count, 1);
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
});

test('undo without an answer claims nothing until the router answers', async () => {
	const { c, r, changes, seen } = await setup();
	let undone: Promise<void> | undefined;
	c.at(1000, () => {
		r.down = true;
		undone = changes.rollback();
	});
	c.at(50_000, () => r.down = false);
	await changes.apply();
	await undone;
	assert.ok(!seen.slice(0, -1).includes('rolled-back'), seen.join());
	assert.ok(seen.includes('waiting'), seen.join());
	// the router's timer ran out first
	assert.deepEqual(changes.state.apply, { phase: 'rolled-back', reason: 'timeout' });
	assert.equal(changes.state.count, 1);
});

test('undo after a confirm already landed says applied', async () => {
	const { c, r, changes } = await setup();
	let undone: Promise<void> | undefined;
	c.at(4000, () => {
		r.loseReply = 'sewr.confirm';
	});
	// the confirm landed but its reply didn't; then the user hits Undo
	c.at(5000, () => undone = changes.rollback());
	await changes.apply();
	await undone;
	assert.equal(changes.state.apply.phase, 'applied');
});

test('confirmed, then reloading the changes fails: applied at once, the reload retried', async () => {
	const { c, r, changes } = await setup();
	let n = 0;
	c.at(1, () => r.drop = x => x.method === 'changes' && n++ < 2);
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.equal(changes.state.count, 0);
});

test('confirmed, then reloading the changes times out for minutes: retried until it gets through', async () => {
	const { c, r, changes } = await setup();
	let timingOut = true;
	c.at(1, () => r.override = x => (x.method === 'changes' && timingOut ? { result: [7] } : undefined)); // TIMEOUT
	c.at(300_000, () => timingOut = false);
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.equal(changes.state.count, 0);
	assert.equal(changes.state.error, undefined);
	assert.ok(c.t >= 1_300_000, `reloaded at ${c.t - 1_000_000} ms`);
});

test('an error status from uci changes after the end still ends confirming', async () => {
	for (const undo of [false, true]) {
		const { c, r, changes } = await setup();
		let n = 0;
		c.at(1, () => r.override = x => x.method === 'changes' && n++ < 2 ? { result: [9] } : undefined);
		let undone: Promise<void> | undefined;
		if (undo) c.at(1000, () => undone = changes.rollback());
		await changes.apply();
		await undone;
		assert.equal(changes.state.apply.phase, undo ? 'rolled-back' : 'applied');
	}
});

test('after an undo answered, no countdown while the changes reload waits for the router', async () => {
	const { c, r, changes } = await setup();
	let undone: Promise<void> | undefined;
	c.at(1000, () => {
		r.drop = x => x.method === 'changes';
		undone = changes.rollback();
	});
	let atDeadline = '';
	c.at(40_000, () => atDeadline = changes.state.apply.phase);
	c.at(60_000, () => r.drop = undefined);
	await changes.apply();
	await undone;
	assert.equal(atDeadline, 'rolled-back');
});

test('a passing status on confirm (uhttpd timeout while services reload) is retried', async () => {
	const { r, changes } = await setup();
	let n = 0;
	r.override = x => x.method === 'confirm' && n++ < 2 ? { result: [7] } : undefined;
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.equal(r.slot, null);
});

test('the router answers in the last second before its timer: confirmed for real', async () => {
	const { c, r, uci, changes } = await setup({ retryMs: 700 });
	c.at(1, () => r.down = true);
	c.at(29_300, () => r.down = false);
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	c.t += 10_000;
	assert.deepEqual(await uci.changes(), {});
	assert.equal(r.slot, null);
});

test('a lost apply reply: the router says it applied, so confirm it', async () => {
	const { r, changes } = await setup();
	r.loseReply = 'sewr.apply';
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.equal(r.slot, null);
});

test('an apply that never reached the router fails, nothing claimed rolled back', async () => {
	const { r, changes } = await setup();
	let n = 0;
	r.drop = x => x.method === 'apply' && n++ < 1;
	await changes.apply();
	assert.match(message(changes.state.apply), /didn't take the changes/);
	assert.equal(changes.state.count, 1);
});

test('a lost apply reply, cut off past the deadline: the router says it timed out', async () => {
	const { c, r, changes } = await setup();
	r.loseReply = 'sewr.apply';
	c.at(1, () => r.down = true);
	c.at(45_000, () => r.down = false);
	await changes.apply();
	assert.deepEqual(changes.state.apply, { phase: 'rolled-back', reason: 'timeout' });
	assert.equal(changes.state.count, 1);
});

test('busy: another session\'s apply is shown, not confirmed', async () => {
	const { c, r, changes, seen } = await setup();
	r.otherApply();
	c.at(10_000, () => r.luciConfirm());
	await changes.apply();
	assert.ok(seen.includes('failed') && seen.includes('confirming (other)'), seen.join());
	assert.equal(changes.state.apply.phase, 'idle');
	assert.equal(count(r.calls, 'sewr.confirm') + count(r.calls, 'sewr.rollback'), 0);
	assert.equal(changes.state.count, 1); // ours, still staged
});

test('sync after a reload confirms this session\'s apply, not before the holdoff', async () => {
	const { c, r, uci, changes } = await setup();
	await uci.apply(30);
	let confirmedAt = 0;
	r.onCall = x => {
		if (x.method === 'confirm') confirmedAt = c.t;
	};
	c.t += 1000;
	await changes.sync();
	assert.equal(confirmedAt, 1_004_250);
	assert.equal(changes.state.apply.phase, 'applied');
});

test('sync shows another session\'s apply until it ends', async () => {
	const { c, r, changes, seen } = await setup();
	r.otherApply(30);
	await changes.sync();
	assert.deepEqual(seen, ['idle', 'confirming (other)', 'idle']);
	assert.ok(c.t >= 1_030_000);
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
});

test('LuCI confirmed our apply (no record): what we applied isn\'t staged again, so applied', async () => {
	const { c, r, changes } = await setup();
	c.at(1000, () => r.luciConfirm());
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
});

test('an expired session while confirming ends the apply and makes no more calls', async () => {
	const { c, r, changes, expired } = await setup();
	c.at(1, () => r.expired = true);
	await changes.apply();
	const calls = r.calls.length;
	await c.sleep(60_000);
	assert.equal(expired(), 1);
	assert.equal(changes.state.apply.phase, 'failed');
	assert.equal(r.calls.length, calls);
});

test('the session ending during an apply tells onExpired so (what it applied isn\'t lost staged changes)', async () => {
	const c = clock();
	const r = uciRouter(c.now);
	const uci = new Uci(r.ubus);
	await uci.set('system', 'cfg01e48a', { hostname: 'router' });
	const told: (boolean | undefined)[] = [];
	const changes = new Changes(uci, { clock: c, timeout: 30, confirmBy: 'user', onExpired: (applying, ended) => told.push(applying && !ended) });
	c.at(3000, () => r.expired = true);
	await changes.apply();
	assert.deepEqual(told, [true]);
	assert.equal(changes.state.apply.phase, 'failed');
	await changes.revert(); // idle now: a session ending then has nothing applying
	assert.deepEqual(told, [true, false]);
});

test('the session ending while the changes reload after an apply ended tells how it ended (not under way): confirmed, or rolled back', async () => {
	for (const [how, method] of [['applied', 'confirm'], ['rolled-back', 'rollback']] as const) {
		const c = clock();
		const r = uciRouter(c.now);
		const uci = new Uci(r.ubus);
		await uci.set('system', 'cfg01e48a', { hostname: 'router' });
		const told: [boolean, string | undefined][] = [];
		const changes = new Changes(uci, { clock: c, timeout: 30, confirmBy: 'user', onExpired: (applying, ended) => told.push([applying, ended?.phase]) });
		// the user keeps it, or undoes it; the session is gone by the reload after it
		let done: Promise<void> | undefined;
		c.at(3000, () => done = method === 'confirm' ? changes.confirm() : changes.rollback());
		r.onCall = x => {
			if (x.method === method) r.expired = true;
		};
		await changes.apply();
		await done;
		assert.equal(changes.state.apply.phase, how);
		assert.deepEqual(told, [[false, how]], how);
	}
});

test('reset() (a new session) stops following an apply: no more calls, nothing claimed', async () => {
	const { c, r, changes } = await setup({ confirmBy: 'user' });
	c.at(3000, () => changes.reset());
	await changes.apply();
	const calls = r.calls.length;
	await c.sleep(120_000);
	assert.equal(r.calls.length, calls);
	assert.equal(changes.state.apply.phase, 'idle');
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
});

test('stop() while confirming (signed out) ends the loop quietly', async () => {
	const { c, r, changes, expired } = await setup();
	c.at(1, () => r.down = true);
	c.at(2000, () => {
		changes.stop();
		r.down = false;
		r.expired = true;
	});
	await changes.apply();
	const calls = r.calls.length;
	await changes.refresh();
	assert.equal(expired(), 0);
	assert.equal(r.calls.length, calls + 1);
});

test('no apply while a save is staging', async () => {
	const { r, changes } = await setup();
	let release!: () => void;
	const staging = changes.staging(() => new Promise<void>(res => release = res));
	assert.equal(changes.state.staging, true);
	await changes.apply();
	assert.equal(count(r.calls, 'sewr.apply'), 0);
	release();
	await staging;
	assert.equal(changes.state.staging, false);
});

// reverting would drop part of what the save stages, or leave its error
// against a section gone
test('no revert while a save is staging', async () => {
	const { r, changes } = await setup();
	await changes.refresh();
	let release!: () => void;
	const staging = changes.staging(() => new Promise<void>(res => release = res));
	await changes.revert();
	assert.equal(count(r.calls, 'uci.revert'), 0);
	assert.equal(changes.state.count, 1);
	release();
	await staging;
	await changes.revert();
	assert.equal(changes.state.count, 0);
});

test('revert drops every staged config; a failed one keeps its error', async () => {
	const { r, changes } = await setup();
	await changes.refresh();
	let n = 0;
	r.drop = x => x.method === 'revert' && n++ < 1;
	await changes.revert();
	assert.match(changes.state.error ?? '', /request failed/);
	assert.equal(changes.state.count, 1);
	await changes.revert();
	assert.equal(changes.state.count, 0);
	assert.equal(changes.state.error, undefined);
});

test('refreshes whose replies cross: the newer one\'s changes stay, and no older one\'s error', async () => {
	const r = uciRouter();
	// the reply to uci changes is held back until released (then lost, if lose)
	let hold: Promise<void> | undefined, lose = false;
	const fetch = async (url: string, init: RequestInit) => {
		const held = String(init.body).includes('"changes"') ? hold : undefined, lost = lose;
		const res = await r.fetch(url, init);
		if (held) {
			await held;
			if (lost) throw new TypeError('fetch failed');
		}
		return res;
	};
	// holds the next one back; returns its release
	const later = () => {
		let release!: () => void;
		hold = new Promise<void>(res => release = res);
		return release;
	};
	const uci = new Uci(new Ubus({ url: '/ubus', fetch }));
	await uci.set('system', 'cfg01e48a', { hostname: 'one' });
	const changes = new Changes(uci);
	let release = later();
	const older = changes.refresh(); // one change staged
	hold = undefined;
	await uci.set('system', 'ntp', { enabled: '0' });
	assert.equal(await changes.refresh(), true);
	assert.equal(changes.state.count, 2);
	release();
	await older;
	assert.equal(changes.state.count, 2);
	// an older one that fails after a newer one got through
	release = later();
	lose = true;
	const failing = changes.refresh();
	hold = undefined;
	lose = false;
	await changes.refresh();
	release();
	await failing;
	assert.equal(changes.state.error, undefined);
});

test('stopped (signed out) while sync is on its way: no confirm goes out', async () => {
	const { r, uci, changes } = await setup();
	await uci.apply(30);
	r.onCall = x => {
		if (x.method === 'pending') changes.stop();
	};
	await changes.sync();
	await changes.sync();
	await changes.apply();
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
	assert.equal(count(r.calls, 'sewr.pending'), 1);
});

// --- third review

test('this session\'s apply without the token (no confirm access) is only shown', async () => {
	const { r, uci, changes, seen } = await setup();
	await uci.apply(30);
	r.mayConfirm = false;
	await changes.sync();
	assert.ok(seen.includes('confirming (other)'), seen.join());
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
});

test('a wait the router gets wrong (a clock step) is capped', async () => {
	const { c, r, changes } = await setup();
	let n = 0;
	r.override = x => x.method === 'confirm' && n++ < 1 ? { result: [0, { confirmed: false, wait: 100_000 }] } : undefined;
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.ok(c.t - 1_000_000 < 20_000, String(c.t - 1_000_000));
});

test('a negative remaining (a clock step) still gives a deadline, not one in the past', async () => {
	const { r, uci, changes } = await setup();
	await uci.apply(30);
	r.override = x => x.method === 'pending' ? { result: [0, { pending: true, own: true, token: r.slot!.token, remaining: -50, holdoff: 0 }] } : undefined;
	const deadlines: number[] = [];
	changes.subscribe(s => s.apply.phase === 'confirming' && deadlines.push(s.apply.deadline));
	await changes.sync();
	assert.ok(deadlines[0] >= 1_000_000, String(deadlines[0]));
	assert.equal(changes.state.apply.phase, 'applied');
});

test('a lost apply reply, then followed: what was applied still tells a rollback from a confirm', async () => {
	const { c, r, changes } = await setup();
	r.loseReply = 'sewr.apply';
	// rolled back with no record, before this client's confirm gets there
	c.at(2000, () => r.unrecordedRollback());
	await changes.apply();
	assert.deepEqual(changes.state.apply, { phase: 'rolled-back', reason: 'timeout' });
	assert.equal(changes.state.count, 1);
});

// --- fourth review

test('apply answered TIMEOUT but rpcd carried it out: followed and confirmed', async () => {
	const { c, r, changes } = await setup();
	let n = 0;
	r.override = x => {
		if (x.method !== 'apply' || n++ > 0) return undefined;
		r.applied = r.staged;
		r.staged = [];
		r.slot = { token: 'late', session: 'mine', deadline: c.now() + 30_000, sent: c.now() };
		return { result: [7] };
	};
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.equal(r.slot, null);
});

test('apply answered TIMEOUT and never carried out: the changes are still staged', async () => {
	const { r, changes } = await setup();
	let n = 0;
	r.override = x => (x.method === 'apply' && n++ < 1 ? { result: [7] } : undefined);
	await changes.apply();
	assert.match(message(changes.state.apply), /didn't take the changes/);
	assert.equal(changes.state.count, 1);
});

test('an apply the plugin recorded as not applied reads as not taken', async () => {
	const { c, r, changes } = await setup();
	c.at(1000, () => {
		r.ended[r.slot!.token] = 'not-applied';
		r.unrecordedRollback();
	});
	await changes.apply();
	assert.match(message(changes.state.apply), /didn't take the changes/);
});

test('recorded not applied, but what this client applied isn\'t staged again: applied', async () => {
	const { c, r, changes } = await setup();
	c.at(1000, () => {
		r.ended[r.slot!.token] = 'not-applied';
		r.slot = null;
		r.applied = [];
	});
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
});

test('another apply waits and ours is staged again: rolled back by the timer, and another apply waits', async () => {
	const { c, r, changes } = await setup();
	c.at(1000, () => {
		// ours never happened; another session's apply waits now
		r.unrecordedRollback();
		r.otherApply();
	});
	await changes.apply();
	assert.match(message(changes.state.apply), /rolled back \(the router's timer ran out\) and another apply now waits/);
	assert.equal(changes.state.count, 1);
});

// --- keeping another session's apply (a new address: a new login there)

// a client of another session ('b') on the same router, sharing its clock
function second(c: ReturnType<typeof clock>, r: ReturnType<typeof uciRouter>) {
	const changes = new Changes(new Uci(new Ubus({ url: '/ubus', fetch: r.fetch, sid: 'b' })), { clock: c, timeout: 30 });
	return { changes, seen: phases(changes) };
}

// the token of the apply offered to keep
const offered = (changes: Changes) => {
	const a = changes.state.apply;
	return a.phase === 'confirming' && a.keep === 'offered' ? a.token! : '';
};

// presses keep once it's offered
function keepWhenOffered(changes: Changes) {
	let kept: Promise<void> | undefined;
	changes.subscribe(s => {
		if (!kept && s.apply.phase === 'confirming' && s.apply.keep === 'offered') kept = Promise.resolve().then(() => changes.keep(offered(changes)));
	});
	return () => kept;
}

test('another session\'s apply is offered to keep, not confirmed until asked', async () => {
	const { c, r, changes } = await setup();
	r.otherApply(30);
	const offered: (string | undefined)[] = [];
	changes.subscribe(s => s.apply.phase === 'confirming' && offered.push(s.apply.keep));
	await changes.sync();
	assert.ok(offered.length && offered.every(k => k === 'offered'), offered.join());
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
	assert.ok(c.t >= 1_030_000);
	// undo is the applying session's alone
	assert.equal(count(r.calls, 'sewr.rollback'), 0);
});

test('keep confirms another session\'s apply after the holdoff: applied', async () => {
	const { c, r, changes, seen } = await setup();
	r.otherApply(30);
	const times: number[] = [];
	r.onCall = x => x.method === 'confirm' && times.push(c.t);
	let kept: Promise<void> | undefined;
	let undone: Promise<void> | undefined;
	c.at(1000, () => {
		undone = changes.rollback(); // not ours: nothing sent
		kept = changes.keep('other');
	});
	await changes.sync();
	await undone;
	await kept;
	assert.deepEqual(seen, ['idle', 'confirming (other)', 'applied']);
	assert.deepEqual(times, [1_004_250]);
	assert.equal(count(r.calls, 'sewr.rollback'), 0);
	assert.equal(r.slot, null);
	assert.equal(r.ended.other, 'confirmed');
	assert.equal(changes.state.count, 1); // what's staged here stays staged
});

test('keep: the router\'s holdoff holds even if the client thinks it\'s over', async () => {
	const { c, r, changes } = await setup();
	r.otherApply(30);
	let n = 0;
	r.override = x => (x.method === 'pending' && n++ < 1 ? { result: [0, { pending: true, own: false, token: 'other', remaining: 30, holdoff: 0 }] } : undefined);
	const answers: string[] = [];
	r.onCall = x => x.method === 'confirm' && answers.push(`${c.t - 1_000_000}:${r.slot ? 'waiting' : 'confirmed'}`);
	const kept = keepWhenOffered(changes);
	await changes.sync();
	await kept();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.deepEqual(answers.at(-1), '4000:confirmed');
	assert.ok(answers.length >= 2, answers.join());
});

test('no token (no confirm access): another session\'s apply is only shown', async () => {
	const { c, r, changes } = await setup();
	r.otherApply(30);
	r.mayConfirm = false;
	let state: unknown;
	c.at(1000, () => {
		state = changes.state.apply;
		void changes.keep('other');
	});
	await changes.sync();
	assert.deepEqual(state, { phase: 'confirming', deadline: 1_030_000, own: false, unreachable: false });
	assert.equal(offered(changes), '');
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
	assert.equal(changes.state.apply.phase, 'idle');
});

test('kept from another session: the applying client, cut off, learns it was confirmed', async () => {
	const { c, r, changes, seen } = await setup();
	const b = second(c, r);
	const kept = keepWhenOffered(b.changes);
	let synced: Promise<void> | undefined;
	// the applying client loses the router right after the apply (its new
	// address); the other session's page reaches it
	r.onCall = x => {
		if (x.method !== 'apply') return;
		r.drop = y => y.sid !== 'b';
		c.at(c.t - 1_000_000 + 1000, () => synced = b.changes.sync());
		c.at(c.t - 1_000_000 + 20_000, () => r.drop = undefined);
	};
	await changes.apply();
	await synced;
	await kept();
	assert.deepEqual(b.seen, ['idle', 'confirming (other)', 'applied']);
	assert.equal(b.changes.state.apply.phase, 'applied');
	assert.ok(seen.includes('confirming (unreachable)'), seen.join());
	assert.equal(changes.state.apply.phase, 'applied');
	assert.equal(changes.state.count, 0);
	assert.equal(r.slot, null);
	assert.equal(r.last?.result, 'confirmed');
	assert.equal(r.last?.session, 'mine');
});

test('kept from another session while the applying client\'s apply reply was lost: confirmed, via last', async () => {
	const { c, r, changes } = await setup();
	const b = second(c, r);
	const kept = keepWhenOffered(b.changes);
	let synced: Promise<void> | undefined;
	r.loseReply = 'sewr.apply';
	r.onCall = x => {
		if (x.method !== 'apply') return;
		r.drop = y => y.sid !== 'b';
		c.at(1000, () => synced = b.changes.sync());
		c.at(20_000, () => r.drop = undefined);
	};
	const pendings: unknown[] = [];
	const onCall = r.onCall;
	r.onCall = x => {
		onCall(x);
		if (x.method === 'pending' && x.sid !== 'b' && !r.slot) pendings.push(r.last?.result);
	};
	await changes.apply();
	await synced;
	await kept();
	assert.equal(b.changes.state.apply.phase, 'applied');
	assert.equal(changes.state.apply.phase, 'applied');
	assert.deepEqual(pendings, ['confirmed']);
	assert.equal(count(r.calls, 'sewr.confirm'), 1); // the other session's only
});

test('kept from another session, but the applying session undid it first: the old settings are back', async () => {
	const { c, r, uci } = await setup();
	await uci.apply(30);
	const b = second(c, r);
	c.at(1000, () => void uci.rollback(r.slot!.token));
	let kept: Promise<void> | undefined;
	c.at(1500, () => kept = b.changes.keep(offered(b.changes)));
	// b offered before the undo; its keep finds the apply ended
	await b.changes.sync();
	await kept;
	assert.deepEqual(b.changes.state.apply, { phase: 'rolled-back', reason: 'requested', other: true });
	assert.equal(r.staged.length, 1); // staged again in the applying session
});

test('keep with the token of an apply no longer offered confirms nothing', async () => {
	const { c, r, changes } = await setup();
	r.otherApply(30);
	let kept: Promise<void> | undefined;
	c.at(1000, () => {
		assert.equal(offered(changes), 'other');
		kept = changes.keep('stale');
	});
	await changes.sync();
	await kept;
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
	assert.equal(changes.state.apply.phase, 'idle');
});

test('keep: a new apply took the slot and pending fails once: retried, the new one shown', async () => {
	const { c, r, changes, seen } = await setup();
	r.otherApply(30);
	let kept: Promise<void> | undefined;
	let n = 0;
	c.at(1000, () => {
		kept = changes.keep('other');
		// the kept apply ends unrecorded, another waits; the next pending is lost
		r.slot = { token: 'third', session: 'third', deadline: c.now() + 20_000, sent: c.now() };
		r.drop = x => x.method === 'pending' && n++ < 1;
	});
	await changes.sync();
	await kept;
	assert.ok(seen.includes('confirming (other)'), seen.join());
	assert.equal(changes.state.apply.phase, 'idle'); // the third one ran out
	assert.equal(count(r.calls, 'sewr.confirm'), 1);
	assert.ok(n >= 2, String(n));
});

test('keep: the session expires while asking what waits now: expired, no loop', async () => {
	const { c, r, changes, expired } = await setup();
	r.otherApply(30);
	let kept: Promise<void> | undefined;
	c.at(1000, () => {
		kept = changes.keep('other');
		r.slot = { token: 'third', session: 'third', deadline: c.now() + 20_000, sent: c.now() };
		r.onCall = x => {
			if (x.method === 'confirm') r.expired = true;
		};
	});
	await changes.sync();
	await kept;
	assert.equal(expired(), 1);
	const calls = r.calls.length;
	await c.sleep(30_000);
	assert.equal(r.calls.length, calls);
});

test('the keep offer\'s guard: the second click of a double click on Apply, or a click at Apply\'s spot, doesn\'t keep', () => {
	// as the bar uses it: revealed when the offer appears, at the Apply click that brought it
	const guard = new ConfirmGuard();
	const apply = { x: 900, y: 1060 };
	guard.reveal(10_000, apply);
	assert.equal(guard.accept(10_023, 2, apply), false);           // the double click's second click
	assert.equal(guard.check(10_023, 1, { x: 600, y: 900 }), 'soon');
	assert.equal(guard.accept(12_000, 1, { x: 905, y: 1062 }), false); // Apply's spot, later
	assert.equal(guard.accept(12_000, 2, { x: 600, y: 900 }), false);  // a double click on Keep
	assert.equal(guard.accept(12_000, 1, { x: 600, y: 900 }), true);   // deliberate
	assert.equal(guard.accept(12_100, 1, { x: 600, y: 900 }), false);  // once
});

test('cut off for long: 1 s retries until the rollback deadline, then backing off to 15 s', async () => {
	const { c, r, changes, seen } = await setup();
	const sleeps: [number, number][] = []; // [time since start, ms]
	const sleep = c.sleep;
	c.sleep = ms => (sleeps.push([c.t - 1_000_000, ms]), sleep(ms));
	c.at(1, () => r.down = true);
	c.at(300_000, () => r.down = false);
	await changes.apply();
	assert.deepEqual(changes.state.apply, { phase: 'rolled-back', reason: 'timeout' });
	assert.ok(seen.includes('waiting'), seen.join());
	const before = sleeps.filter(([t]) => t > 1000 && t < 29_000).map(([, ms]) => ms);
	const after = sleeps.filter(([t]) => t >= 31_000 && t < 300_000).map(([, ms]) => ms);
	assert.ok(before.length > 10 && before.every(ms => ms <= 1000), `before the deadline: ${before.join()}`);
	assert.ok(after.length < 30, `after the deadline: ${after.length} tries`);
	assert.equal(Math.max(...after), 15_000);
	assert.ok(after.every(ms => ms <= 15_000));
});

test('an apply whose reply was lost keeps 1 s retries for 5 s past its deadline (the router\'s may be later)', async () => {
	const { c, r, changes } = await setup();
	const sleeps: [number, number][] = [];
	const sleep = c.sleep;
	c.sleep = ms => (sleeps.push([c.t - 1_000_000, ms]), sleep(ms));
	// the apply's reply never comes and the link goes with it (#lost)
	r.loseReply = 'sewr.apply';
	r.onCall = x => {
		if (x.method === 'apply') r.down = true;
	};
	c.at(120_000, () => r.down = false);
	await changes.apply();
	const grace = sleeps.filter(([t]) => t >= 30_000 && t < 34_500).map(([, ms]) => ms);
	assert.ok(grace.length >= 4 && grace.every(ms => ms <= 1000), `just past the deadline: ${grace.join()}`);
	const later = sleeps.filter(([t]) => t >= 40_000 && t < 120_000).map(([, ms]) => ms);
	assert.ok(Math.max(...later) > 1000, `then backing off: ${later.join()}`);
});

test('reloading the staged changes while the router is gone backs off to 15 s', async () => {
	const { c, r, changes } = await setup();
	const sleeps: number[] = [];
	const sleep = c.sleep;
	c.sleep = ms => (sleeps.push(ms), sleep(ms));
	let undone: Promise<void> | undefined;
	// the undo is answered, then the link goes: the reload after it waits
	r.onCall = x => {
		if (x.method === 'rollback') r.down = true;
	};
	c.at(1000, () => undone = changes.rollback());
	c.at(200_000, () => r.down = false);
	await changes.apply();
	await undone;
	assert.equal(changes.state.count, 1);
	const long = sleeps.filter(ms => ms > 1000);
	assert.ok(long.length > 0 && Math.max(...long) === 15_000, sleeps.join());
	assert.ok(sleeps.length < 40, `${sleeps.length} sleeps`);
});

// an error that won't pass (the plugin replaced, a bug in it): retried
// until well past the deadline, then the apply ends as failed, so edits
// aren't held off for good. Stopped at 10 min if it never ends.
async function wontPass(opts: { confirmBy?: 'client' | 'user' }, start: (s: Awaited<ReturnType<typeof setup>>) => Promise<void>) {
	const s = await setup(opts);
	let atDeadline = '';
	s.c.at(40_000, () => atDeadline = s.changes.state.apply.phase);
	s.c.at(600_000, () => s.changes.stop());
	await start(s);
	assert.notEqual(atDeadline, 'failed');
	assert.match(message(s.changes.state.apply), /Couldn't tell how/);
	assert.ok(s.c.t < 1_100_000, `ended at ${s.c.t - 1_000_000} ms`);
	return s;
}

test('a confirm that keeps getting an error that won\'t pass ends as failed past the deadline', async () => {
	await wontPass({}, async ({ r, changes }) => {
		r.override = x => (x.method === 'confirm' ? { result: [3] } : undefined); // METHOD_NOT_FOUND
		await changes.apply();
	});
});

test('confirmed by the user: asking what waits keeps getting an error that won\'t pass: failed past the deadline', async () => {
	await wontPass({ confirmBy: 'user' }, async ({ r, changes }) => {
		r.onCall = x => {
			if (x.method === 'apply') r.override = y => (y.method === 'pending' ? { result: [9] } : undefined); // UNKNOWN_ERROR
		};
		await changes.apply();
	});
});

test('an apply whose reply was lost, then pending keeps getting an error that won\'t pass: failed past the deadline', async () => {
	await wontPass({}, async ({ r, changes }) => {
		r.loseReply = 'sewr.apply';
		r.override = x => (x.method === 'pending' ? { result: [2] } : undefined); // INVALID_ARGUMENT
		await changes.apply();
	});
});

// uhttpd's timeout passes while services reload, not for good (rpcd
// stuck): it ends the apply too, later than other errors
test('a confirm that keeps timing out ends as failed, later than other errors', async () => {
	const s = await setup({});
	let past = '';
	s.c.at(100_000, () => past = s.changes.state.apply.phase);
	s.c.at(600_000, () => s.changes.stop());
	s.r.override = x => (x.method === 'confirm' ? { result: [7] } : undefined); // TIMEOUT
	await s.changes.apply();
	assert.notEqual(past, 'failed', 'a timeout passes for a while past the deadline');
	assert.match(message(s.changes.state.apply), /Couldn't tell how/);
	assert.ok(s.c.t < 1_300_000, `ended at ${s.c.t - 1_000_000} ms`);
});

test('another session\'s apply, and pending keeps getting an error that won\'t pass: failed past its deadline', async () => {
	await wontPass({}, async ({ r, changes }) => {
		r.otherApply(30);
		let n = 0;
		r.override = x => (x.method === 'pending' && n++ > 0 ? { result: [9] } : undefined);
		await changes.sync();
	});
});

test('the apply has ended, and loading what\'s staged keeps getting an error that won\'t pass: failed', async () => {
	const { c, r, changes } = await setup({ confirmBy: 'user' });
	c.at(5000, () => {
		r.unrecordedRollback();
		r.override = x => (x.method === 'changes' ? { result: [9] } : undefined);
	});
	c.at(600_000, () => changes.stop());
	await changes.apply();
	assert.match(message(changes.state.apply), /Couldn't tell how/);
	assert.ok(c.t < 1_100_000, `ended at ${c.t - 1_000_000} ms`);
});

// --- confirmed by the user (confirmBy 'user', the terminal)

const asking = (a: ApplyState) => a.phase === 'confirming' && a.asking === true;

test('confirmed by the user: nothing is confirmed until confirm(), which waits for the holdoff', async () => {
	const { c, r, changes, seen } = await setup({ confirmBy: 'user' });
	let confirmedAt = 0;
	r.onCall = x => {
		if (x.method === 'confirm') confirmedAt = c.t;
	};
	let kept: Promise<void> | undefined;
	let wasAsking = false;
	// the user says yes at once (within the plugin's 4 s holdoff)
	c.at(1500, () => {
		wasAsking = asking(changes.state.apply);
		kept = changes.confirm();
	});
	await changes.apply();
	await kept;
	assert.ok(wasAsking);
	assert.deepEqual(seen, ['applying', 'confirming', 'applied']);
	assert.equal(confirmedAt, 1_004_250);
	assert.equal(count(r.calls, 'sewr.confirm'), 1);
	assert.equal(changes.state.count, 0);
});

test('confirmed by the user: no confirm, so the router\'s timer rolls back and the changes are staged again', async () => {
	const { c, r, changes } = await setup({ confirmBy: 'user' });
	await changes.apply();
	assert.deepEqual(changes.state.apply, { phase: 'rolled-back', reason: 'timeout' });
	assert.equal(changes.state.count, 1);
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
	assert.ok(count(r.calls, 'sewr.pending') > 5); // asked meanwhile whether it still waits
	assert.ok(c.t >= 1_030_000 && c.t < 1_040_000);
});

test('confirmed by the user: cut off while asking shows no answer; back after the deadline, rolled back', async () => {
	const { c, r, changes, seen } = await setup({ confirmBy: 'user' });
	c.at(3000, () => r.down = true);
	c.at(50_000, () => r.down = false);
	await changes.apply();
	assert.deepEqual(seen, ['applying', 'confirming', 'confirming (unreachable)', 'waiting', 'checking', 'rolled-back']);
	assert.equal(changes.state.count, 1);
});

test('confirmed by the user: undo now while asking puts the old settings back', async () => {
	const { c, changes } = await setup({ confirmBy: 'user' });
	let undone: Promise<void> | undefined;
	c.at(6000, () => undone = changes.rollback());
	await changes.apply();
	await undone;
	assert.deepEqual(changes.state.apply, { phase: 'rolled-back', reason: 'requested' });
	assert.equal(changes.state.count, 1);
});

test('confirmed by the user: confirm() does nothing unless an apply of this session asks', async () => {
	const { r, changes } = await setup({ confirmBy: 'user' });
	await changes.confirm();
	r.otherApply(30);
	const synced = changes.sync();
	await changes.confirm();
	await synced;
	assert.equal(count(r.calls, 'sewr.confirm'), 0);
});

test('confirmed by the user: sync after a restart of the client asks again rather than confirming', async () => {
	const { c, r, uci, changes } = await setup({ confirmBy: 'user' });
	await uci.apply(30);
	c.t += 1000;
	let wasAsking = false;
	let kept: Promise<void> | undefined;
	c.at(10_000, () => {
		wasAsking = asking(changes.state.apply);
		kept = changes.confirm();
	});
	await changes.sync();
	await kept;
	assert.ok(wasAsking);
	assert.equal(count(r.calls, 'sewr.confirm'), 1);
	assert.equal(changes.state.apply.phase, 'applied');
});

// `sewr pending` answering busy (the plugin's queue left it unrun) says
// nothing of what waits: each loop asks again, none reads it as nothing
// pending
test('pending busy while this session\'s apply waits for the user: still confirming, not applied', async () => {
	const { c, r, changes } = await setup({ confirmBy: 'user' });
	c.at(500, () => r.queued.add('sewr.pending'));
	let phase = '';
	c.at(6000, () => {
		phase = changes.state.apply.phase;
		changes.reset();
	});
	await changes.apply();
	assert.equal(phase, 'confirming');
	assert.ok(r.slot, 'the apply still waits on the router');
});

test('pending busy after a lost apply reply: asked again, the apply found and confirmed', async () => {
	const { r, changes } = await setup();
	r.loseReply = 'sewr.apply';
	r.queued.add('sewr.pending');
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.equal(count(r.calls, 'sewr.confirm'), 1);
	assert.equal(r.slot, null);
});

test('pending busy when another apply waits: it\'s still shown, and still watched', async () => {
	const { c, r, changes, seen } = await setup();
	r.otherApply();
	r.queued.add('sewr.pending');
	c.at(3000, () => r.queued.add('sewr.pending'));
	let phase = '';
	c.at(8000, () => phase = changes.state.apply.phase);
	c.at(10_000, () => r.luciConfirm());
	await changes.apply();
	assert.ok(seen.includes('confirming (other)'), seen.join());
	assert.equal(phase, 'confirming');
	assert.equal(changes.state.apply.phase, 'idle');
});

test('sync: pending busy, then another session\'s apply is shown', async () => {
	const { c, r, changes, seen } = await setup();
	r.otherApply();
	r.queued.add('sewr.pending');
	c.at(10_000, () => r.luciConfirm());
	await changes.sync();
	assert.ok(seen.includes('confirming (other)'), seen.join());
	assert.equal(changes.state.error, undefined);
});

test('sync: pending busy every time: said in plain words, nothing followed, never applied', async () => {
	const { r, changes, seen } = await setup();
	r.otherApply();
	r.queued.add('sewr.pending');
	r.onCall = x => {
		if (x.object === 'sewr' && x.method === 'pending') r.queued.add('sewr.pending');
	};
	await changes.sync();
	assert.match(changes.state.error ?? '', /couldn't tell whether an apply waits/);
	assert.doesNotMatch(changes.state.error ?? '', /sewr\.pending|queue/);
	assert.ok(!seen.includes('confirming (other)') && !seen.includes('applied'), seen.join());
	assert.equal(changes.state.apply.phase, 'idle');
	assert.equal(count(r.calls, 'sewr.pending'), 4);
});
