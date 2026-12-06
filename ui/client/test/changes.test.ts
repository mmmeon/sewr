// StagedChanges' failures as codes: each way an apply ends as failed sets
// its reason, in the client's default words or a client's own (say).
// The scenarios run on core's fake router (core/test/router.ts: uci and
// the sewr object, with a clock that moves when the code sleeps); core's
// changes.test.ts runs the procedure itself through sewr's Changes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uciRouter } from '../../core/test/router.ts';
import { type ApplyFailure, type ChangesOptions, changesSay, type Clock, StagedChanges, Uci } from '../src/index.ts';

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

// a router with the host name staged, and StagedChanges on it
async function setup(opts: ChangesOptions = {}) {
	const c = clock();
	const r = uciRouter(c.now);
	const uci = new Uci(r.ubus);
	await uci.set('system', 'cfg01e48a', { hostname: 'router' });
	const changes = new StagedChanges(uci, { clock: c, timeout: 30, ...opts });
	c.at(600_000, () => changes.stop());
	return { c, r, changes };
}

const reason = (s: StagedChanges): ApplyFailure | undefined => (s.state.apply.phase === 'failed' ? s.state.apply.reason : undefined);
const message = (s: StagedChanges) => (s.state.apply.phase === 'failed' ? s.state.apply.message : '');

test('failed: the apply call fails (error)', async () => {
	const { r, changes } = await setup();
	r.override = x => (x.method === 'apply' ? { result: [3] } : undefined); // METHOD_NOT_FOUND
	await changes.apply();
	assert.equal(reason(changes), 'error');
	assert.match(message(changes), /^Couldn't apply: sewr\.apply: method not found$/);
});

test('failed: another apply waits (busy)', async () => {
	const { r, changes } = await setup();
	r.otherApply();
	let failed: ApplyFailure | undefined;
	changes.subscribe(() => failed ??= reason(changes));
	r.onCall = x => (x.method === 'pending' && failed ? changes.stop() : undefined);
	await changes.apply();
	assert.equal(failed, 'busy');
});

// an outside tool's rollback (docs/external-tools.md, A): apply refused,
// said as such, and nothing asked again or retried (the bar shows it)
test('failed: an outside tool\'s rollback blocks (external): said with the tool, asked nothing more', async () => {
	const { r, changes } = await setup();
	r.externalBlocks = 'deploy';
	const asked: string[] = [];
	r.onCall = x => void asked.push(x.method);
	await changes.apply();
	assert.equal(reason(changes), 'external');
	assert.equal(message(changes), 'Not applied: an outside tool (deploy) has a rollback of its own pending, which sewr can\'t confirm or undo. Try again once it has ended.');
	assert.deepEqual(asked.filter(m => m === 'apply' || m === 'pending'), ['apply']);
	// still staged
	assert.equal(changes.state.count, 1);
	assert.deepEqual(r.changes('system').length, 1);
});

test('failed: an outside tool arms its rollback (busy, what external): said so, not retried', async () => {
	const { r, changes } = await setup();
	r.externalArming = true;
	const asked: string[] = [];
	r.onCall = x => void asked.push(x.method);
	await changes.apply();
	assert.equal(reason(changes), 'external');
	assert.equal(message(changes), 'Not applied: an outside tool has a rollback of its own pending, which sewr can\'t confirm or undo. Try again once it has ended.');
	assert.deepEqual(asked.filter(m => m === 'apply' || m === 'pending'), ['apply']);
});

test('failed: the tool\'s name, as the router gave it, goes to a client\'s own words only (never into the defaults)', async () => {
	const { r, changes } = await setup({ say: (what, detail) => `${what}: ${detail}` });
	r.override = x => (x.method === 'apply' ? { result: [0, { refused: 'pending', external: 'x\u001b[2Jy' }] } : undefined);
	await changes.apply();
	assert.equal(reason(changes), 'external');
	assert.equal(message(changes), 'external: x\u001b[2Jy');
	assert.equal(changesSay('external', 'x\u001b[2Jy'), changesSay('external'));
	// a refusal whose external isn't a string: no name
	r.override = x => (x.method === 'apply' ? { result: [0, { refused: 'pending', external: { a: 1 } }] } : undefined);
	assert.deepEqual(await new Uci(r.ubus).apply(30), { status: 'external', tool: undefined });
});

test('a router whose sewr predates outside rollbacks: refused pending is another apply (busy), as before', async () => {
	const { r, changes } = await setup();
	r.override = x => (x.method === 'apply' ? { result: [0, { refused: 'pending' }] } : undefined);
	r.onCall = x => (x.method === 'pending' ? changes.stop() : undefined);
	await changes.apply();
	assert.equal(reason(changes), 'busy');
});

test('failed: the apply never reached the router (not-taken)', async () => {
	const { r, changes } = await setup();
	let n = 0;
	r.drop = x => x.method === 'apply' && n++ < 1;
	await changes.apply();
	assert.equal(reason(changes), 'not-taken');
});

test('failed: ours rolled back by the timer, another apply waits (timed-out-other)', async () => {
	const { c, r, changes } = await setup();
	c.at(1000, () => {
		r.unrecordedRollback();
		r.otherApply();
	});
	await changes.apply();
	assert.equal(reason(changes), 'timed-out-other');
});

test('failed: ended outside sewr (ended-elsewhere)', async () => {
	const { r, changes } = await setup();
	r.override = x => (x.method === 'confirm' ? { result: [0, { ended: 'ended' }] } : undefined);
	await changes.apply();
	assert.equal(reason(changes), 'ended-elsewhere');
});

test('failed: another session\'s apply kept, which the router never carried out (not-taken-other)', async () => {
	const { c, r, changes } = await setup();
	r.otherApply(30);
	r.override = x => (x.method === 'confirm' ? { result: [0, { ended: 'not-applied' }] } : undefined);
	let kept: Promise<void> | undefined;
	c.at(1000, () => kept = changes.keep('other'));
	await changes.sync();
	await kept;
	assert.equal(reason(changes), 'not-taken-other');
});

test('failed: the session ended while confirming (session-ended)', async () => {
	const { c, r, changes } = await setup({ onExpired: () => {} });
	c.at(1, () => r.expired = true);
	await changes.apply();
	assert.equal(reason(changes), 'session-ended');
});

test('failed: confirm keeps getting an error that won\'t pass (unknown-end)', async () => {
	const { r, changes } = await setup();
	r.override = x => (x.method === 'confirm' ? { result: [3] } : undefined);
	await changes.apply();
	assert.equal(reason(changes), 'unknown-end');
	assert.match(message(changes), /\(sewr\.confirm: method not found\)/);
});

test('failed: another session\'s apply, pending keeps failing (unknown-end-other)', async () => {
	const { r, changes } = await setup();
	r.otherApply(30);
	let n = 0;
	r.override = x => (x.method === 'pending' && n++ > 0 ? { result: [9] } : undefined);
	await changes.sync();
	assert.equal(reason(changes), 'unknown-end-other');
});

test('failed: what\'s staged can\'t be loaded after the apply ended (unloaded)', async () => {
	const { c, r, changes } = await setup({ confirmBy: 'user' });
	c.at(5000, () => {
		r.unrecordedRollback();
		r.override = x => (x.method === 'changes' ? { result: [9] } : undefined);
	});
	await changes.apply();
	assert.equal(reason(changes), 'unloaded');
});

test('say: a client\'s own words, for failures and for pending-busy', async () => {
	const say = (what: string, detail?: string) => `${what}${detail ? `: ${detail}` : ''}`;
	const a = await setup({ say });
	let n = 0;
	a.r.drop = x => x.method === 'apply' && n++ < 1;
	await a.changes.apply();
	assert.equal(message(a.changes), 'not-taken');

	const b = await setup({ say });
	b.r.otherApply();
	b.r.queued.add('sewr.pending');
	b.r.onCall = x => (x.object === 'sewr' && x.method === 'pending' ? b.r.queued.add('sewr.pending') : undefined);
	await b.changes.sync();
	assert.equal(b.changes.state.error, 'pending-busy');
});

test('changesSay: the defaults, the detail in its place', () => {
	assert.equal(changesSay('error', 'x $& y'), 'Couldn\'t apply: x $& y');
	assert.match(changesSay('pending-busy'), /too busy/);
	assert.match(changesSay('unknown-end-other', 'z'), /^Couldn't tell how the apply ended \(z\): .*undone it/);
	assert.equal(changesSay('external', 'deploy'), 'Not applied: an outside tool (deploy) has a rollback of its own pending, which sewr can\'t confirm or undo. Try again once it has ended.');
	assert.equal(changesSay('external'), 'Not applied: an outside tool has a rollback of its own pending, which sewr can\'t confirm or undo. Try again once it has ended.');
});

// the history (api/ubus/sewr.json, history): the apply says which client
// made it; a router's sewr from before the history refuses the argument
test('apply: the client\'s name goes with the apply, for the router\'s history', async () => {
	const { r, changes } = await setup({ client: 'web' });
	const sent: unknown[] = [];
	r.onCall = x => void (x.method === 'apply' && sent.push(x.params));
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.deepEqual(sent, [{ timeout: 30, client: 'web' }]);
});

test('apply: without a client\'s name, none is sent', async () => {
	const { r, changes } = await setup();
	const sent: unknown[] = [];
	r.onCall = x => void (x.method === 'apply' && sent.push(x.params));
	await changes.apply();
	assert.deepEqual(sent, [{ timeout: 30 }]);
});

test('apply: a router whose sewr doesn\'t take the client\'s name (INVALID_ARGUMENT, nothing applied) gets the apply again without it', async () => {
	const { r, changes } = await setup({ client: 'terminal' });
	const sent: unknown[] = [];
	r.onCall = x => void (x.method === 'apply' && sent.push(x.params));
	r.override = x => (x.method === 'apply' && 'client' in (x.params as object) ? { result: [2] } : undefined);
	await changes.apply();
	assert.equal(changes.state.apply.phase, 'applied');
	assert.deepEqual(sent, [{ timeout: 30, client: 'terminal' }, { timeout: 30 }]);
});

test('apply: a timeout the router refuses is refused, once sent again without the client\'s name', async () => {
	const { r } = await setup();
	const uci = new Uci(r.ubus);
	const sent: unknown[] = [];
	r.onCall = x => void (x.method === 'apply' && sent.push(x.params));
	r.override = x => (x.method === 'apply' ? { result: [2] } : undefined);
	await assert.rejects(uci.apply(30, 'web'), (e: Error & { code?: string }) => e.code === 'timeout_refused');
	assert.deepEqual(sent, [{ timeout: 30, client: 'web' }, { timeout: 30 }]);
});
