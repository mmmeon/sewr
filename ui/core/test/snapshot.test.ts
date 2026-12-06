import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConfirmGuard, endStoredSession, mergeRisk, pruneSnapshots, type SnapshotData, snapshotKey, StagedSnapshots } from '../src/snapshot.ts';
import { Uci } from '../src/client.ts';
import { uciRouter } from './router.ts';

// localStorage, as far as it's used
function storage(entries: Record<string, string> = {}) {
	const m = new Map(Object.entries(entries));
	return {
		map: m,
		keys: () => [...m.keys()],
		get: (k: string) => m.get(k) ?? null,
		remove: (k: string) => void m.delete(k),
	};
}

const day = 86_400_000;
const data = (seen?: number) => JSON.stringify({ configs: { dhcp: '[]' }, ...(seen === undefined ? {} : { seen }) });

test('snapshots of other sessions are pruned only when long unused; the stored login only by its own session', () => {
	const now = 10 * day;
	const s = storage({
		[snapshotKey('mine')]: data(now - 2 * day),
		[snapshotKey('live')]: data(now - 60_000),      // another tab's session, in use
		[snapshotKey('dead')]: data(now - 2 * day),     // not seen for two days
		[snapshotKey('old')]: data(),                    // no timestamp: unknown age, kept until seen
		'sewr.session': '{"sid":"live"}',
	});
	pruneSnapshots(s, snapshotKey('mine'), now);
	assert.deepEqual(s.keys().sort(), [snapshotKey('live'), snapshotKey('mine'), snapshotKey('old'), 'sewr.session'].sort());

	// a tab whose session ended (sign-out, expiry) clears the stored login only
	// if it's still its own: another tab may have signed in since
	let stored: { sid: string } | undefined = { sid: 'live' };
	const login = { get: () => stored, set: (v: { sid: string } | undefined) => void (stored = v) };
	endStoredSession(login, 'stale');
	assert.deepEqual(stored, { sid: 'live' });
	endStoredSession(login, 'live');
	assert.equal(stored, undefined);
});

const memory = () => {
	let v: SnapshotData | undefined;
	return { get: () => v, set: (x: SnapshotData | undefined) => void (v = x) };
};

test('a check that can\'t read the config is no change: not risky, said as unchecked', async () => {
	const r = uciRouter(Date.now, { dhcp: [{ '.anonymous': true, '.type': 'host', '.name': 'cfg05fe63', name: 'a' }] });
	const uci = new Uci(r.ubus);
	const snapshots = new StagedSnapshots(memory());
	await snapshots.record(uci, 'dhcp');
	r.override = c => (c.method === 'get' ? { result: [7] } : undefined); // timeout
	assert.deepEqual(await snapshots.check(uci), { changed: [], unchecked: ['dhcp'] });
	// a Save that can't check first doesn't mark the config risky (nor, unread, takes a new snapshot)
	await snapshots.around(uci, 'dhcp', async () => undefined);
	r.override = undefined;
	assert.deepEqual(await snapshots.check(uci), { changed: [], unchecked: [] });
	// no answer at all
	r.down = true;
	assert.deepEqual(await snapshots.check(uci), { changed: [], unchecked: ['dhcp'] });
	r.down = false;
});

test('a Save that couldn\'t check first takes the state after it as the snapshot: its own changes aren\'t found as changed', async () => {
	const r = uciRouter();
	const uci = new Uci(r.ubus);
	const snapshots = new StagedSnapshots(memory());
	await snapshots.around(uci, 'system', () => uci.set('system', 'cfg01e48a', { hostname: 'one' }));
	assert.deepEqual(await snapshots.check(uci), { changed: [], unchecked: [] });
	// the check before the second Save gets no answer once
	let fail = true;
	r.override = c => (c.method === 'get' && fail ? (fail = false, { result: [7] }) : undefined);
	await snapshots.around(uci, 'system', () => uci.set('system', 'cfg01e48a', { hostname: 'two' }));
	r.override = undefined;
	assert.deepEqual(await snapshots.check(uci), { changed: [], unchecked: [] });
});

test('applying anyway: a click right after the confirmation shows, a double click, or one where it was revealed, doesn\'t confirm', () => {
	const guard = new ConfirmGuard(500, 40);
	assert.equal(guard.check(1000, 1, { x: 300, y: 700 }), 'hidden'); // not shown yet
	guard.reveal(1000, { x: 900, y: 850 }); // clicked "Apply anyway…" there
	assert.equal(guard.check(1004, 1, { x: 300, y: 700 }), 'soon'); // the second click of a double click, 4 ms later
	assert.equal(guard.check(1600, 2, { x: 300, y: 700 }), 'double'); // a double click later on
	assert.equal(guard.check(3000, 1, { x: 920, y: 830 }), 'near'); // a second tap where it was revealed, 2 s later
	assert.equal(guard.check(3000, 1, { x: 300, y: 700 }), undefined);
	assert.equal(guard.check(3000, 0), undefined); // the keyboard: no position
	// one use: accepted, it's disarmed until shown again
	assert.equal(guard.accept(3000, 1, { x: 300, y: 700 }), true);
	assert.equal(guard.accept(3100, 1, { x: 300, y: 700 }), false);
	guard.reveal(4000); // revealed from the keyboard: no position to keep away from
	assert.equal(guard.accept(4600, 1, { x: 905, y: 850 }), true);
	guard.reveal(5000, { x: 1, y: 1 });
	guard.hide();
	assert.equal(guard.check(6000, 1, { x: 300, y: 700 }), 'hidden');
});

test('applying anyway: the guard\'s clock is performance.now()', () => {
	const guard = new ConfirmGuard();
	guard.reveal();
	assert.equal(guard.check(undefined, 1, { x: 500, y: 500 }), 'soon');
	assert.equal(guard.check(performance.now() + 600, 1, { x: 500, y: 500 }), undefined);
});

test('the warning before applying: a clean check clears "couldn\'t check", never "changed"', () => {
	assert.equal(mergeRisk(undefined, 'unchecked'), 'unchecked');
	assert.equal(mergeRisk('unchecked', undefined), undefined);
	assert.equal(mergeRisk('changed', undefined), 'changed');
	assert.equal(mergeRisk('changed', 'unchecked'), 'changed');
	assert.equal(mergeRisk('unchecked', 'changed'), 'changed');
});
