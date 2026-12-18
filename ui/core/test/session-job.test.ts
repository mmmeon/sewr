import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Notices } from '../src/notices.ts';
import { sessionIdleMs, UserActivity } from '../src/activity.ts';
import { JOB_NOTICE, jobGrant, jobNotice, SessionJob } from '../src/session-job.ts';
import { endpoint } from './router.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const id = '7'.repeat(32);
const running = { id, action: 'update', started: 1, running: true };
const done = { ...running, running: false, code: 0, ended: 3 };

// the job's replies: the last one stays
function jobRouter(replies: any[]) {
	let at = 0;
	const r = endpoint(c => {
		if (c.object !== 'sewr-packages') return undefined;
		if (c.method === 'stop') return { result: [0, { job: { ...running, running: false, stopped: true } }] };
		const job = replies[Math.min(at++, replies.length - 1)];
		const output = job ? `line ${at}\n` : '';
		return { result: [0, { job, output, offset: 0, next: output.length, size: output.length, generation: at }] };
	});
	return { ...r, jobCalls: () => r.calls.filter(c => c === 'sewr-packages.job').length };
}

test('user activity: there while focused and within the idle time; back on input after it, or focus regained', () => {
	let now = 0;
	const a = new UserActivity(1000, () => now);
	let back = 0;
	a.onBack(() => back++);
	assert.equal(a.active(), true);
	now = 999;
	a.input();
	assert.equal(back, 0);
	now = 2500;
	assert.equal(a.active(), false);
	a.input();
	assert.equal(a.active(), true);
	assert.equal(back, 1);
	a.focus(false);
	assert.equal(a.active(), false);
	a.input(); // (not focused: still away)
	assert.equal(back, 1);
	a.focus(true);
	assert.equal(a.active(), true);
	assert.equal(back, 2);
});

test('session job: one check on start; no job running, no more polls', async () => {
	const r = jobRouter([done]);
	const notices = new Notices();
	const j = new SessionJob(r.ubus, notices, new UserActivity(60_000), { mayStop: true, expired: () => {}, output: () => {}, intervalMs: 10 });
	j.start();
	await sleep(300);
	assert.equal(r.jobCalls(), 1);
	// an old job isn't a notice
	assert.deepEqual(notices.state.notices, []);
	j.check();
	await sleep(200);
	assert.equal(r.jobCalls(), 2);
	j.stop();
});

test('session job: Packages opened while the first poll is under way adds no second round', async () => {
	const r = jobRouter([done]);
	const j = new SessionJob(r.ubus, new Notices(), new UserActivity(60_000), { mayStop: true, expired: () => {}, output: () => {}, intervalMs: 10 });
	j.start();
	j.check();
	await sleep(300);
	assert.equal(r.jobCalls(), 1);
	j.stop();
});

test('session job: fast while it runs, its progress the newest line; ended, a notice until dismissed (per job) or Packages opened', async () => {
	const r = jobRouter([running, running, done]);
	const notices = new Notices();
	let outputs = 0;
	const j = new SessionJob(r.ubus, notices, new UserActivity(60_000), { mayStop: true, expired: () => {}, output: () => outputs++, intervalMs: 10 });
	const seen: string[] = [];
	notices.subscribe(() => notices.state.notices[0] && seen.push(`${notices.state.notices[0].tone}:${notices.state.notices[0].progress ?? ''}`));
	j.start();
	await sleep(400);
	assert.equal(r.jobCalls(), 3); // running twice, then ended: no more
	assert.ok(seen.includes('running:line 1'));
	const [n] = notices.state.notices;
	assert.equal(n.id, JOB_NOTICE);
	assert.equal(n.tone, 'ok');
	assert.equal(n.title, 'Updated the package lists');
	assert.equal(n.lasts, 'until-dismissed');
	assert.equal(n.dismissKey, `job:${id}`);
	assert.deepEqual(n.actions?.map(a => a.label), ['Output', 'Packages']);
	notices.run(n.id, 'output');
	assert.equal(outputs, 1);
	// checked again: still there
	j.check();
	await sleep(200);
	assert.equal(notices.state.notices.length, 1);
	// Packages opened: gone, and not back on the next check
	j.seen();
	assert.deepEqual(notices.state.notices, []);
	j.check();
	await sleep(200);
	assert.deepEqual(notices.state.notices, []);
	j.stop();
});

test('session job: dismissed, the ended notice stays away', async () => {
	const r = jobRouter([running, done]);
	const notices = new Notices();
	const j = new SessionJob(r.ubus, notices, new UserActivity(60_000), { mayStop: false, expired: () => {}, output: () => {}, intervalMs: 10 });
	j.start();
	await sleep(300);
	notices.dismiss(JOB_NOTICE);
	j.check();
	await sleep(200);
	assert.deepEqual(notices.state.notices, []);
	j.stop();
});

test('session job: no polls while the user is away and no job runs; the next input catches up', async () => {
	let now = 0;
	const activity = new UserActivity(1000, () => now);
	const r = jobRouter([done]);
	const j = new SessionJob(r.ubus, new Notices(), activity, { mayStop: true, expired: () => {}, output: () => {}, intervalMs: 10 });
	now = 5000; // idle
	j.start();
	await sleep(200);
	assert.equal(r.jobCalls(), 1);
	// one expected (a job started here): looked for, idle or not
	j.watch.expectNext(id);
	j.check();
	await sleep(200);
	assert.ok(r.jobCalls() > 3);
	j.stop();
});

test('session job: a running job is polled while the user is away or the window unfocused (owut\'s hand-over seen)', async () => {
	let now = 0;
	const activity = new UserActivity(1000, () => now);
	const r = jobRouter([running, running, running, running, running, done]);
	const j = new SessionJob(r.ubus, new Notices(), activity, { mayStop: true, expired: () => {}, output: () => {}, intervalMs: 10 });
	now = 5000; // idle
	activity.focus(false);
	j.start();
	await sleep(300);
	// polled to its end, then no more
	assert.equal(j.watch.state.job?.running, false);
	const at = r.jobCalls();
	await sleep(200);
	assert.equal(r.jobCalls(), at);
	j.stop();
});

test('session job: a running job keeps an idle session polling only up to the keepalive, then the idle pause', async () => {
	let now = 0;
	const activity = new UserActivity(1000, () => now);
	const r = jobRouter([running]);
	const j = new SessionJob(r.ubus, new Notices(), activity, { mayStop: true, expired: () => {}, output: () => {}, intervalMs: 10, keepaliveMs: 10_000 });
	now = 5000; // idle, within the keepalive
	j.start();
	await sleep(150);
	assert.ok(r.jobCalls() > 3);
	now = 20_000; // past it
	await sleep(50);
	const at = r.jobCalls();
	await sleep(200);
	assert.equal(r.jobCalls(), at);
	j.stop();
});

test('session job: Stop is asked first (strongly), and stops the job seen running', async () => {
	const r = jobRouter([running]);
	const notices = new Notices();
	const j = new SessionJob(r.ubus, notices, new UserActivity(60_000), { mayStop: true, expired: () => {}, output: () => {}, intervalMs: 10 });
	j.start();
	await sleep(200);
	const stop = notices.state.notices[0].actions?.find(a => a.run === 'stop');
	assert.ok(stop?.ask?.strong);
	assert.match(stop.ask.text, /^Stop apk now\?/);
	notices.run(JOB_NOTICE, 'stop');
	await sleep(200);
	assert.equal(r.calls.filter(c => c === 'sewr-packages.stop').length, 1);
	j.stop();
	// without the stop grant: no Stop
	assert.equal(jobNotice(running as any, '', false).actions?.some(a => a.run === 'stop'), false);
});

test('the idle time: a minute short of the session\'s timeout (at least 30 s), so the last poll comes before rpcd ends it', () => {
	assert.equal(sessionIdleMs(300), 240_000);
	assert.equal(sessionIdleMs(3600), 3_540_000);
	assert.equal(sessionIdleMs(60), 30_000);
	assert.equal(sessionIdleMs(0), 240_000); // not said: rpcd's default
});

test('the job\'s grant: none without Packages\' read calls; stop only with its own', () => {
	const key = (m: string) => `ubus:sewr-packages:${m}`;
	assert.equal(jobGrant(undefined), '');
	assert.equal(jobGrant(new Map()), '');
	const reads = ['list', 'upgradable', 'search', 'job'];
	const keys = (ms: string[]) => new Map(ms.map(m => [key(m), true]));
	assert.equal(jobGrant(keys(reads)), 'watch');
	assert.equal(jobGrant(keys([...reads, 'stop'])), 'stop');
});
