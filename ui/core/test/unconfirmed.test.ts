// An apply left unconfirmed by a restart (docs/external-tools.md, C, "The
// notice"): what sewr notices' unconfirmed_apply is read as, the notice's
// words for each cause (configs, those changed since, when, who), its
// dismissal for that apply only, its place beside other warnings, and that
// it costs no request of its own: the part comes with sewr notices' reply,
// and a router whose sewr predates it is asked nothing more. The replies
// are what the router's sewr answers (api/ubus/sewr.json, notices), hostile
// names included.
import assert from 'node:assert/strict';
import { afterEach, beforeEach, mock, test } from 'node:test';
import { UserActivity } from '../src/activity.ts';
import { formatClock, formatWhen } from '../src/format.ts';
import { memoryDismissals, Notices } from '../src/notices.ts';
import { parseRouterChecks, RouterNotices, type RouterNoticesGrants, sayRouterChecks } from '../src/router-notices.ts';
import { parseUnconfirmed, sayUnconfirmed, UNCONFIRMED_NOTICE, type UnconfirmedApply, unconfirmedText } from '../src/unconfirmed.ts';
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
const T1 = 'a'.repeat(31) + '1', T2 = 'a'.repeat(31) + '2';
// the part as the router sends it
const part = (o: Record<string, unknown> = {}) => ({ token: T1, cause: 'reboot', configs: ['firewall', 'network'], changed: [], ...o });
const read = (o: Record<string, unknown> = {}) => parseUnconfirmed(part(o)) as UnconfirmedApply;
// noon today, this client's clock
const NOON = new Date(new Date().setHours(12, 0, 0, 0)).getTime();
const shown = (n: Notices) => n.state.notices.find(x => x.id === UNCONFIRMED_NOTICE);

test('parse: null is none; no part, or one without a token or cause this client knows, is nothing', () => {
	assert.equal(parseUnconfirmed(null), null);
	assert.equal(parseUnconfirmed(undefined), undefined);
	assert.equal(parseUnconfirmed('x'), undefined);
	assert.equal(parseUnconfirmed(part({ token: 'nope' })), undefined);
	assert.equal(parseUnconfirmed(part({ cause: 'power' })), undefined);
	assert.deepEqual(parseUnconfirmed(part({ applied_age: 120, login: 'root', client: 'web', extra: 1 })),
		{ token: T1, cause: 'reboot', configs: ['firewall', 'network'], changed: [], appliedAge: 120, login: 'root', client: 'web' });
	// the parse within sewr notices' reply: its part, or none
	assert.deepEqual(parseRouterChecks({ clock_set: true, reboot_pending: false, unconfirmed_apply: part() })?.unconfirmed, read());
	assert.equal(parseRouterChecks({ clock_set: true, reboot_pending: false, unconfirmed_apply: null })?.unconfirmed, null);
	assert.equal('unconfirmed' in parseRouterChecks({ clock_set: true, reboot_pending: false })!, false);
});

test('parse: hostile names from the router are left out, never shown', () => {
	const u = parseUnconfirmed(part({
		configs: ['network', 'fire wall', '<b>x</b>', 'a\u202eb', 'x'.repeat(65), 7, 'network', 'dhcp'],
		changed: ['fire wall', 'dhcp', 'wireless'], // (wireless: not one of its configs)
		applied_age: -5,
		login: 'ro\u202eot',
		client: 'Web<script>',
	}))!;
	assert.deepEqual(u, { token: T1, cause: 'reboot', configs: ['network', 'dhcp'], changed: ['dhcp'] });
	for (const login of ['a\u0007b', 'a\nb', 'a\tb', 'a\u200bb', 'a\u200db', 'a\u2028b', 'x'.repeat(65), '界'.repeat(22), '', 5])
		assert.equal(parseUnconfirmed(part({ login }))!.login, undefined, JSON.stringify(login));
	// plain text, if odd, is taken as it is: drawn as text by both clients
	assert.equal(parseUnconfirmed(part({ login: '<b>&amp;"\'' }))!.login, '<b>&amp;"\'');
	assert.equal(parseUnconfirmed(part({ login: '界'.repeat(21) }))!.login, '界'.repeat(21));
	assert.equal(parseUnconfirmed(part({ configs: Array.from({ length: 100 }, (_, i) => `c${i}`) }))!.configs.length, 64);
});

test('the words: a reboot, with its hedge; the configs, the time and who only as the router says them', () => {
	const at = NOON / 1000 - 600;
	assert.deepEqual(unconfirmedText(read(), undefined, NOON), {
		title: 'The router restarted while an apply made with sewr (firewall, network) was waiting for its confirm. Its changes were kept.',
		detail: 'Check them, and change them back if they\'re wrong. If it was confirmed or undone in the last seconds before the restart (in sewr, LuCI or another tool, or by its own countdown running out), ignore this.',
	});
	const t = unconfirmedText(read({ applied_age: 600, changed: ['firewall'], login: 'root', client: 'web' }), at, NOON);
	assert.equal(t.title, `The router restarted while an apply made with sewr (firewall, network, ${formatClock(at)}) was waiting for its confirm. Its changes were kept.`);
	assert.equal(t.detail, 'Check them, and change them back if they\'re wrong. firewall has changed since. It was made by root with the web page. If it was confirmed or undone in the last seconds before the restart (in sewr, LuCI or another tool, or by its own countdown running out), ignore this.');
	assert.match(unconfirmedText(read({ changed: ['firewall', 'network'] }), undefined, NOON).detail, /firewall and network have changed since\./);
	assert.match(unconfirmedText(read({ login: 'root' }), undefined, NOON).detail, / It was made by root\. If/);
	assert.match(unconfirmedText(read({ client: 'terminal' }), undefined, NOON).detail, / It was made with the terminal\. If/);
	assert.match(unconfirmedText(read({ client: 'ansible' }), undefined, NOON).detail, / It was made with ansible\. If/);
	// no configs it could read: none named, nor pointed at
	const none = unconfirmedText(read({ configs: [] }), undefined, NOON);
	assert.match(none.title, /^The router restarted while an apply made with sewr was waiting/);
	assert.match(none.detail, /^Check the router's settings, and change back what's wrong\. If it was/);
	assert.doesNotMatch(none.detail, /Check them/);
	// many: three, then how many more
	const many = read({ configs: ['a', 'b', 'c', 'd', 'e', 'f'], changed: ['a', 'b', 'c', 'd', 'e'] });
	assert.match(unconfirmedText(many, at, NOON).title, new RegExp(`\\(a, b, c, 3 more configs, ${formatClock(at)}\\)`));
	assert.match(unconfirmedText(many, at, NOON).detail, /a, b, c and 2 more configs have changed since\./);
});

test('the words: an rpcd restart, no hedge', () => {
	const t = unconfirmedText(read({ cause: 'rpcd_restart', configs: ['network'], changed: ['network'], login: 'admin', client: 'terminal' }), undefined, NOON);
	assert.equal(t.title, 'rpcd restarted while an apply made with sewr (network) was waiting for its confirm. Nothing rolls it back now: its changes stay.');
	assert.equal(t.detail, 'Check them, and change them back if they\'re wrong. network has changed since. It was made by admin with the terminal.');
	assert.doesNotMatch(t.detail, /ignore this/);
});

test('the time: of this client\'s clock less the router\'s age; its day too when it wasn\'t today; none without an age', () => {
	const n = new Notices();
	sayUnconfirmed(n, read({ applied_age: 3600 }), NOON);
	assert.ok(shown(n)!.title.includes(`(firewall, network, ${formatClock(NOON / 1000 - 3600)})`), shown(n)!.title);
	const n2 = new Notices();
	const age = 2 * 86400 + 60;
	sayUnconfirmed(n2, read({ applied_age: age }), NOON);
	assert.ok(shown(n2)!.title.includes(`(firewall, network, ${formatWhen(NOON / 1000 - age)})`), shown(n2)!.title);
	// just before midnight yesterday: another day
	const n3 = new Notices();
	sayUnconfirmed(n3, read({ applied_age: 12 * 3600 + 60 }), NOON);
	assert.ok(shown(n3)!.title.includes(formatWhen(NOON / 1000 - 12 * 3600 - 60)), shown(n3)!.title);
	const n4 = new Notices();
	sayUnconfirmed(n4, read(), NOON);
	assert.doesNotMatch(shown(n4)!.title, /\d:\d\d/);
});

test('the time: worked out again when it first comes, or when the router\'s age moves it by more than 2 minutes; jitter never changes the words', () => {
	const n = new Notices();
	const title = () => shown(n)!.title;
	// before NTP: no age, no time; the age once the clock is set: the time
	sayUnconfirmed(n, read(), NOON);
	assert.doesNotMatch(title(), /\d:\d\d/);
	sayUnconfirmed(n, read({ applied_age: 3660 }), NOON + 60_000);
	assert.ok(title().includes(`(firewall, network, ${formatClock(NOON / 1000 - 3600)})`), title());
	// a reply a minute and a half off (rounding, the reply's time on the way): the same words
	const before = title();
	sayUnconfirmed(n, read({ applied_age: 3660 + 90 }), NOON + 60_000);
	assert.equal(title(), before);
	sayUnconfirmed(n, read({ applied_age: 3660 - 120 }), NOON + 60_000);
	assert.equal(title(), before);
	// a reply without it again: the time stays
	sayUnconfirmed(n, read(), NOON + 120_000);
	assert.equal(title(), before);
	// corrected (the router's clock set since): the new time
	sayUnconfirmed(n, read({ applied_age: 7200 + 180 }), NOON + 180_000);
	assert.ok(title().includes(`(firewall, network, ${formatClock(NOON / 1000 - 7200)})`), title());
	// another apply: worked out afresh
	sayUnconfirmed(n, read({ token: T2, applied_age: 60 }), NOON);
	assert.ok(title().includes(formatClock(NOON / 1000 - 60)), title());
});

test('the time at midnight: the day added to the words, the same notice (not new, not said again)', () => {
	let clock = NOON;
	const n = new Notices(memoryDismissals(), () => clock);
	const evening = NOON + 12 * 3600_000 - 60_000; // 23:59
	sayUnconfirmed(n, read({ applied_age: 3600 }), NOON);
	const x = shown(n)!;
	assert.equal(n.fresh().length, 1);
	clock = evening + 120_000;
	// the next day, 00:01: the apply was yesterday
	sayUnconfirmed(n, read({ applied_age: 3600 + 12 * 3600 + 60 }), evening + 120_000);
	assert.ok(shown(n)!.title.includes(formatWhen(NOON / 1000 - 3600)), shown(n)!.title);
	assert.notEqual(shown(n)!.title, x.title);
	assert.equal(shown(n)!.raised, x.raised);
	assert.equal(n.fresh().length, 0, 'not announced again');
});

test('the notice: warn, until dismissed for that apply; a reply a second off doesn\'t make it new; a later apply\'s shows again; none clears it', () => {
	const store = memoryDismissals();
	const n = new Notices(store);
	sayUnconfirmed(n, read({ applied_age: 100 }), NOON);
	const x = shown(n)!;
	assert.equal(x.tone, 'warn');
	assert.equal(x.lasts, 'until-dismissed');
	assert.equal(x.dismissKey, `unconfirmed:${T1}`);
	assert.equal(x.kind, 'unconfirmed');
	assert.equal(x.actions, undefined);
	assert.equal(n.fresh().length, 1);
	// the next minute's reply: the same apply, its age a minute and a second on (the clock time as first worked out)
	sayUnconfirmed(n, read({ applied_age: 161 }), NOON + 60_000);
	assert.equal(shown(n)!.title, x.title);
	assert.equal(shown(n)!.raised, x.raised);
	assert.equal(n.fresh().length, 0, 'not announced again');
	n.dismiss(UNCONFIRMED_NOTICE);
	assert.equal(shown(n), undefined);
	assert.ok(store.dismissed(`unconfirmed:${T1}`));
	// still there on the router: stays dismissed, in another client too (the login's store)
	sayUnconfirmed(n, read({ applied_age: 221 }), NOON + 120_000);
	assert.equal(shown(n), undefined);
	const other = new Notices(store);
	sayUnconfirmed(other, read(), NOON);
	assert.equal(shown(other), undefined);
	// a later apply left unconfirmed: another token, shown
	sayUnconfirmed(n, read({ token: T2, cause: 'rpcd_restart' }), NOON);
	assert.match(shown(n)!.title, /^rpcd restarted/);
	assert.equal(shown(n)!.dismissKey, `unconfirmed:${T2}`);
	// gone from the router (30 days, or replaced by none): cleared
	sayUnconfirmed(n, null, NOON);
	assert.equal(shown(n), undefined);
	sayUnconfirmed(n, read({ token: T2 }), NOON);
	sayUnconfirmed(n, undefined, NOON);
	assert.equal(shown(n), undefined);
});

test('its place: after the bad ones, among the warnings by when each was raised', () => {
	let now = 1000;
	const n = new Notices(memoryDismissals(), () => now);
	sayRouterChecks(n, { clockSet: false, rebootPending: false, rootPassword: false });
	now = 2000;
	sayUnconfirmed(n, read(), NOON);
	now = 3000;
	sayRouterChecks(n, { clockSet: false, rebootPending: true, rootPassword: false });
	assert.deepEqual(n.state.notices.map(x => x.id), ['root-password', 'reboot', UNCONFIRMED_NOTICE, 'clock']);
});

const all: RouterNoticesGrants = { notices: true, health: false, drift: false, driftSeen: false, upgradable: false, upgradeAll: false, firmwareOptIn: false, firmwareUpgrade: false };

// a router answering sewr notices with reply()
function noticesRouter(reply: () => object) {
	return endpoint(c => (c.object === 'sewr' && c.method === 'notices' ? { result: [0, reply()] } : undefined));
}

test('router notices: the part raises it; the requests are sewr notices\' alone, as many as without it', async () => {
	const counts: number[] = [];
	for (const withPart of [false, true]) {
		let reply: Record<string, unknown> = { clock_set: true, reboot_pending: false, boot_id: '6f1c0e2a-0000-4000-8000-000000000000', ...(withPart ? { unconfirmed_apply: part({ applied_age: 30 }) } : {}) };
		const r = noticesRouter(() => reply);
		const n = new Notices();
		const s = new RouterNotices(r.ubus, n, new UserActivity(60_000), { grants: all, access: undefined, expired: () => {}, intervalMs: 20 });
		s.start();
		await sleep(110);
		if (withPart) {
			assert.match(shown(n)!.title, /^The router restarted while an apply made with sewr \(firewall, network, /);
			// the router says none now: cleared
			reply = { clock_set: true, reboot_pending: false, unconfirmed_apply: null };
			await sleep(50);
			assert.equal(shown(n), undefined);
		} else {
			assert.equal(shown(n), undefined);
			await sleep(50);
		}
		s.stop();
		assert.equal(shown(n), undefined);
		assert.deepEqual([...new Set(r.calls)], ['sewr.notices'], 'nothing but sewr notices asked');
		counts.push(r.calls.length);
	}
	// (the same timer either way: a request or so either side of it)
	assert.ok(Math.abs(counts[0] - counts[1]) <= 1, `asked ${counts[0]} times without the part, ${counts[1]} with it`);
});

test('router notices: a router whose sewr predates it (no part, no boot_id) shows nothing new, and is asked nothing more', async () => {
	const r = noticesRouter(() => ({ clock_set: true, reboot_pending: false }));
	const n = new Notices();
	const s = new RouterNotices(r.ubus, n, new UserActivity(60_000), { grants: all, access: undefined, expired: () => {}, intervalMs: 60_000 });
	s.start();
	await sleep(30);
	s.applied();
	await sleep(30);
	assert.deepEqual(n.state.notices, []);
	assert.deepEqual(r.calls, ['sewr.notices', 'sewr.notices']);
	s.stop();
});
