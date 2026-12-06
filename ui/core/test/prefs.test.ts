// A login's preferences on the router (prefs.ts): read and changed a key
// at a time from a fresh read, the notices' dismissals and kinds the
// account's while the router keeps them (each write to the client's own
// too), the client's own put there the first time, and a router without
// them leaving the client's own.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { memoryDismissals, Notices } from '../src/notices.ts';
import { accountDismissals, AccountPrefsStore, DISMISSED_MAX, parseAccountPrefs, seedAccountPrefs } from '../src/prefs.ts';
import { UserActivity } from '../src/activity.ts';
import { RouterNotices, type RouterNoticesGrants } from '../src/router-notices.ts';
import { router } from './router.ts';

// a router keeping one login's record, as sewr prefs and prefs_set do
function prefsRouter(start: Record<string, unknown> = {}) {
	let record: Record<string, unknown> = { ...start };
	const r = router({
		'sewr.prefs': () => ({ result: [0, { user: 'alice', prefs: record }] }),
		'sewr.notices': { result: [0, { clock_set: true, reboot_pending: false }] },
		'sewr.prefs_set': (p: { set?: Record<string, unknown>; unset?: string[] }) => {
			record = { ...record, ...p.set };
			for (const k of p.unset ?? []) delete record[k];
			return { result: [0, { user: 'alice', prefs: record }] };
		},
	});
	return { r, record: () => record, change: (k: string, v: unknown) => void (record = { ...record, [k]: v }) };
}

test('prefs: what the client knows of the record; anything else left out', () => {
	assert.deepEqual(parseAccountPrefs({ appearance: { scheme: 'dark', look: 'reference' }, notices_off: ['firmware', 3], dismissed: 'x', other: 1 }),
		{ appearance: { scheme: 'dark', look: 'reference' }, notices_off: ['firmware'] });
	assert.deepEqual(parseAccountPrefs({ appearance: { scheme: 'odd' } }), { appearance: { scheme: 'auto' } });
	assert.deepEqual(parseAccountPrefs(null), {});
});

test('prefs: read, then a key changed from a fresh read: another client\'s change to another key kept', async () => {
	const { r, record, change } = prefsRouter({ notices_off: ['clock'] });
	const p = new AccountPrefsStore(r.ubus);
	assert.equal(p.state.status, 'loading');
	await p.load();
	assert.deepEqual(p.state, { status: 'ok', user: 'alice', prefs: { notices_off: ['clock'] } });
	change('dismissed', ['job:1']); // the terminal, meanwhile
	const done = p.update('notices_off', o => [...o ?? [], 'drift']);
	assert.deepEqual(p.state.prefs.notices_off, ['clock', 'drift'], 'at once here');
	assert.equal(await done, true);
	assert.deepEqual(record(), { notices_off: ['clock', 'drift'], dismissed: ['job:1'] });
	assert.deepEqual(p.state.prefs.dismissed, ['job:1'], 'the reply brings the other key in');
	await p.update('dismissed', () => undefined);
	assert.deepEqual(record(), { notices_off: ['clock', 'drift'] });
});

test('prefs: a router without them (an older sewr, no grant) is none; nothing written there', async () => {
	for (const reply of [{ error: { code: -32000, message: 'Object not found' } }, { error: { code: -32002, message: 'Access denied' } }, { result: [2] }]) {
		const r = router({ 'sewr.prefs': reply });
		const p = new AccountPrefsStore(r.ubus);
		await p.load();
		assert.equal(p.state.status, 'none');
		assert.equal(await p.update('notices_off', () => ['x']), false);
		assert.ok(!r.calls.includes('sewr.prefs_set'));
	}
	// no answer: as it was (asked again later)
	const r = router({ 'sewr.prefs': undefined });
	r.down = true;
	const p = new AccountPrefsStore(r.ubus);
	await p.load().catch(() => {});
	assert.equal(p.state.status, 'loading');
});

test('prefs: the notices\' kinds and dismissals the account\'s while the router keeps them, each write the client\'s too', async () => {
	const { r, record } = prefsRouter({ notices_off: ['firmware'] });
	const p = new AccountPrefsStore(r.ubus);
	const local = memoryDismissals();
	local.setOff('clock', true);
	const n = new Notices(accountDismissals(p, local));
	p.subscribe(() => n.recheck());
	n.raise({ id: 'clock', tone: 'warn', title: 'Clock' });
	n.raise({ id: 'firmware', tone: 'info', title: 'New firmware' });
	assert.deepEqual(n.state.notices.map(x => x.id), ['firmware'], 'before the read: the client\'s own');
	await p.load();
	assert.deepEqual(n.state.notices.map(x => x.id), ['clock'], 'then the account\'s');
	n.setOff('clock', true);
	assert.deepEqual(n.state.notices, []);
	await new Promise(res => setTimeout(res, 10));
	assert.deepEqual(record().notices_off, ['firmware', 'clock']);
	assert.equal(local.off('clock'), true);
	n.raise({ id: 'job', tone: 'ok', title: 'Done', lasts: 'until-dismissed', dismissKey: 'job:7' });
	n.dismiss('job');
	await new Promise(res => setTimeout(res, 10));
	assert.deepEqual(record().dismissed, ['job:7']);
	assert.equal(local.dismissed('job:7'), true);
});

test('prefs: the client\'s own put in the account\'s record the first time, where it has none; dismissals kept to the newest', async () => {
	const { r, record } = prefsRouter({ notices_off: [] });
	const p = new AccountPrefsStore(r.ubus);
	await p.load();
	await seedAccountPrefs(p, { off: ['drift'], dismissed: Array.from({ length: DISMISSED_MAX + 5 }, (_, i) => `k${i}`) });
	assert.deepEqual(record().notices_off, [], 'the account\'s own (none turned off) kept');
	assert.equal((record().dismissed as string[]).length, DISMISSED_MAX);
	assert.equal((record().dismissed as string[])[0], 'k5');
});

test('prefs: asked with the router\'s notices while the router keeps them: another client\'s change comes in', async () => {
	const { r, change } = prefsRouter({ notices_off: [] });
	const all: RouterNoticesGrants = { notices: true, health: false, drift: false, driftSeen: false, upgradable: false, upgradeAll: false, firmwareOptIn: false, firmwareUpgrade: false };
	const p = new AccountPrefsStore(r.ubus);
	await p.load();
	const n = new Notices();
	const s = new RouterNotices(r.ubus, n, new UserActivity(60_000), { grants: all, access: undefined, expired: () => {}, intervalMs: 20, prefs: p });
	change('notices_off', ['reboot']); // the terminal
	s.start();
	await new Promise(res => setTimeout(res, 30));
	s.stop();
	assert.ok(r.requests.some(q => q.includes('sewr.notices') && q.includes('sewr.prefs')), 'one request');
	assert.deepEqual(p.state.prefs.notices_off, ['reboot']);
});

test('asides: none until turned on; the account\'s while the router keeps them (the local copy following), else the client\'s own; each change to both', async () => {
	const { ASIDE_KINDS, aside, asideShown, setAsides, wording } = await import('../src/locale.ts');
	const { accountAsides } = await import('../src/prefs.ts');
	assert.deepEqual(parseAccountPrefs({ asides: ['hint', 'other', 'explain'] }), { asides: ['hint', 'explain'] });
	try {
		// before the router answers: the client's own (none kept: none shown)
		let kept: string[] | undefined;
		const local = { get: () => kept as never, set: (v: string[]) => void (kept = v) };
		const { r, record } = prefsRouter({ asides: ['explain'] });
		const p = new AccountPrefsStore(r.ubus);
		const a = accountAsides(p, local);
		assert.deepEqual(a.shown(), []);
		assert.equal(aside('explain', 'What it is.'), '');
		// the account's, and the local copy follows it
		await p.load();
		assert.deepEqual(a.shown(), ['explain']);
		assert.equal(aside('explain', 'What it is.'), 'What it is.');
		assert.equal(aside('hint', 'Press Enter.'), '');
		assert.deepEqual(kept, ['explain']);
		// turned on here: on the router and locally, worded again (the version)
		const v = wording.version;
		a.set('example', true);
		assert.ok(wording.version > v);
		assert.ok(asideShown('example'));
		await new Promise(res => setTimeout(res, 20));
		assert.deepEqual(record().asides, ['explain', 'example']);
		assert.deepEqual(kept, ['explain', 'example']);
		a.stop();
		// a router that keeps none: the client's own only
		const none = accountAsides(undefined, local);
		none.set('explain', false);
		assert.deepEqual(none.shown(), ['example']);
		assert.ok(!asideShown('explain'));
	} finally {
		setAsides(ASIDE_KINDS);
	}
});
