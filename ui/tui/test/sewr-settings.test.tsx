// sewr settings in the terminal (sewr-settings.tsx): each kind of notice
// turned on or off, the account's where the router keeps its preferences
// (prefs_set), else for as long as sewr runs; dismissed ones shown again;
// Start watching the configs asked first, then drift_seen; the daily
// firmware check turned off (set_check); the router's two only where the
// session may, and the firmware check only with sewr-app-owut.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey, accountDismissals, ASIDE_KINDS, setAsides, AccountPrefsStore, driftNeeds, type ExtShared, memoryDismissals, NO_EXTENSIONS, NOTICE_KINDS, Notices, owutAccess } from '@sewr/core';
import { notFound, router } from '../../core/test/router.ts';
import { type KeyGate, Keys, type Question } from '../src/keys.ts';
import { views } from '../src/pages.ts';
import { KEY, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const END = '\x1b[F';
// a frame's text with its wrapping undone
const flat = (f: string) => f.replace(/\s+/g, ' ');
const KEY32 = 'a'.repeat(32);

// the session's answers: drift and its Seen, owut-sewr's status and set_check
const access = (o: { drift?: boolean; owut?: boolean }): ExtShared => ({
	...NO_EXTENSIONS,
	access: new Map([
		...(o.drift ? driftNeeds.map(c => [accessKey(c), true] as const) : []),
		...(o.owut ? [owutAccess.status, owutAccess.setCheck].map(c => [accessKey(c), true] as const) : []),
	]),
});

// a router keeping one login's record, as sewr prefs and prefs_set do
function prefsReplies(start: Record<string, unknown>) {
	let record: Record<string, unknown> = { ...start };
	const sent: unknown[] = [];
	return {
		sent,
		replies: {
			'sewr.prefs': () => ({ result: [0, { user: 'alice', prefs: record }] }),
			'sewr.prefs_set': (p: { set?: Record<string, unknown>; unset?: string[] }) => {
				sent.push(p);
				record = { ...record, ...p.set };
				for (const k of p.unset ?? []) delete record[k];
				return { result: [0, { user: 'alice', prefs: record }] };
			},
		},
	};
}

async function page(r: ReturnType<typeof router>, ext: ExtShared, o: { loadPrefs?: boolean } = {}) {
	const View = views['/settings'];
	const asked: Question[] = [];
	const gate: KeyGate = { modal: false, captured: false };
	const prefs = new AccountPrefsStore(r.ubus);
	if (o.loadPrefs) await prefs.load();
	const notices = new Notices(accountDismissals(prefs, memoryDismissals()));
	const t = terminal(
		<Keys.Provider value={{ gate, capture: () => {}, ask: q => (asked.push(q), () => {}) }}>
			<View {...viewProps(r.ubus, { width: 98, height: 36, ext, notices, prefs })} />
		</Keys.Provider>,
		{ columns: 100, rows: 40 },
	);
	return { t, asked, notices, prefs };
}

test('sewr settings: a kind turned off reaches the account (prefs_set); dismissed ones shown again', async () => {
	const p = prefsReplies({ dismissed: ['job:1'], asides: [...ASIDE_KINDS] });
	const r = router(p.replies);
	const { t, notices } = await page(r, NO_EXTENSIONS, { loadPrefs: true });
	try {
		const f = await t.until(g => flat(g).includes('Kept on the router for alice: the web and the terminal follow them.'));
		for (const k of NOTICE_KINDS) assert.ok(f.includes(`[x] ${k.label}`), k.label);
		assert.match(f, /enter turn on or off/);
		assert.match(f, /1 notice dismissed/);
		// the cursor starts on the first kind
		await t.press(KEY.enter);
		await t.until(() => p.sent.length === 1);
		assert.deepEqual(p.sent[0], { set: { notices_off: [NOTICE_KINDS[0].kind] } });
		assert.ok(notices.isOff(NOTICE_KINDS[0].kind));
		await t.until(`[ ] ${NOTICE_KINDS[0].label}`);
		// on again
		await t.press(KEY.enter);
		await t.until(() => p.sent.length === 2);
		assert.deepEqual(p.sent[1], { set: { notices_off: [] } });
		// Show them again: the last line the cursor goes to
		await t.press(END);
		await t.until('enter show them again');
		await t.press(KEY.enter);
		await t.until('No notices dismissed.');
		assert.deepEqual(p.sent[2], { unset: ['dismissed'] });
	} finally {
		t.unmount();
	}
});

test('sewr settings: a router that keeps no preferences: kinds for as long as sewr runs, nothing written there', async () => {
	const r = router({ 'sewr.prefs': notFound });
	const { t, notices } = await page(r, NO_EXTENSIONS, { loadPrefs: true });
	try {
		const f = await t.until(g => flat(g).includes('This router\'s sewr keeps no preferences, so these last until sewr quits.'));
		assert.doesNotMatch(f, /dismissed/);
		await t.press(KEY.enter);
		await t.until(`[ ] ${NOTICE_KINDS[0].label}`);
		assert.ok(notices.isOff(NOTICE_KINDS[0].kind));
		assert.ok(!r.calls.includes('sewr.prefs_set'));
	} finally {
		t.unmount();
	}
});

test('sewr settings: without the grants, neither the configs\' watch nor the firmware check, and neither asked', async () => {
	const r = router({
		'sewr.drift': { result: [0, { watching: false }] },
		'owut-sewr.status': { result: [0, { enabled: true }] },
	});
	const { t } = await page(r, NO_EXTENSIONS);
	try {
		const f = await t.until('tui.toml');
		await new Promise(res => setTimeout(res, 50));
		assert.doesNotMatch(t.frame(), /Configuration changes|Firmware check/);
		assert.match(f, /This terminal's own settings are in .*tui\.toml\./);
		assert.ok(!r.calls.includes('sewr.drift'));
		assert.ok(!r.calls.includes('owut-sewr.status'));
	} finally {
		t.unmount();
	}
	// may ask owut-sewr, which isn't there (no sewr-app-owut): nothing said of it
	const r2 = router({ 'owut-sewr.status': notFound });
	const p2 = await page(r2, access({ owut: true }));
	try {
		await p2.t.until(() => r2.calls.includes('owut-sewr.status'));
		await new Promise(res => setTimeout(res, 50));
		assert.doesNotMatch(p2.t.frame(), /Firmware check/);
	} finally {
		p2.t.unmount();
	}
	// may ask drift of a sewr without it (an older one): no section, not "Checking…" for ever
	const r3 = router({ 'sewr.drift': notFound });
	const p3 = await page(r3, access({ drift: true }));
	try {
		await p3.t.until(() => r3.calls.includes('sewr.drift'));
		await new Promise(res => setTimeout(res, 50));
		assert.doesNotMatch(p3.t.frame(), /Configuration changes|Checking/);
	} finally {
		p3.t.unmount();
	}
});

test('sewr settings: nothing watched yet: Start watching asks, then drift_seen, and says it watches', async () => {
	const sent: unknown[] = [];
	const r = router({
		'sewr.drift': { result: [0, { watching: false }] },
		'sewr.drift_seen': (p: unknown) => (sent.push(p), { result: [0, { watching: true, since: 1791239158, key: KEY32, added: [], changed: [], removed: [], unsure: [], unreadable: [] }] }),
	});
	const { t, asked } = await page(r, access({ drift: true }));
	try {
		await t.press('t');
		const f = await t.until('sewr isn\'t watching the configs for changes made outside its Apply.');
		assert.match(f, /Configuration changes/);
		assert.match(f, /\[ Start watching… \]/);
		assert.doesNotMatch(f, /\[x\] /, 'the Notices tab\'s kinds are not shown');
		await t.press(END);
		await t.until('enter start watching');
		await t.press(KEY.enter);
		assert.equal(asked.length, 1);
		assert.equal(asked[0].yes, 'Start watching');
		assert.match(asked[0].text, /^Start watching the configs\?/);
		assert.deepEqual(sent, [], 'not before it\'s answered');
		asked[0].onYes();
		const g = await t.until('sewr now watches the configs.');
		assert.match(g, /sewr watches the configs: the Overview lists those changed other than by its Apply\./);
		assert.doesNotMatch(g, /Start watching/);
		assert.deepEqual(sent, [{ key: '' }]);
	} finally {
		t.unmount();
	}
});

test('sewr settings: the firmware check on: Turn off sends set_check, says so, and the opt-in notice goes', async () => {
	const sent: unknown[] = [];
	let enabled = true;
	const r = router({
		'owut-sewr.status': () => ({ result: [0, { enabled }] }),
		'owut-sewr.set_check': (p: { enabled: boolean }) => (sent.push(p), enabled = p.enabled, { result: [0, {}] }),
	});
	const { t, notices } = await page(r, access({ owut: true }));
	notices.raise({ id: 'firmware-opt-in', tone: 'info', title: 'Check for new firmware?', lasts: 'until-dismissed' });
	try {
		await t.press('t');
		const f = await t.until('On: the router checks once a day.');
		assert.match(f, /Firmware check/);
		assert.doesNotMatch(f, /\[x\] /, 'the Notices tab\'s kinds are not shown');
		await t.press(END);
		await t.until('enter turn off');
		await t.press(KEY.enter);
		const g = await t.until('Turned off.');
		assert.deepEqual(sent, [{ enabled: false }]);
		await t.until('Off: the router doesn\'t check.');
		assert.match(g, /\[ Turn on \]|Turned off/);
		assert.equal(notices.state.notices.some(n => n.id === 'firmware-opt-in'), false);
	} finally {
		t.unmount();
	}
});

test('sewr settings: Extra text: none shown until turned on, kept for the account (prefs_set asides); hints and explanations go and come', async () => {
	const p = prefsReplies({});
	const r = router(p.replies);
	const { t } = await page(r, NO_EXTENSIONS, { loadPrefs: true });
	try {
		// the router keeps none for alice yet: all four off, and no key hints
		await t.until('Kept on the router for alice');
		await t.press('t');
		let f = await t.until('[ ] Explanations');
		for (const label of ['Hints', 'Examples', 'Advice']) assert.match(f, new RegExp(`\\[ \\] ${label}`));
		assert.doesNotMatch(f, /enter turn on or off|r refresh/);
		// the cursor starts on Explanations; Hints is the next
		await t.press(KEY.down);
		await t.press(KEY.enter);
		await t.until(() => p.sent.length === 1);
		assert.deepEqual(p.sent[0], { set: { asides: ['hint'] } });
		f = await t.until('[x] Hints');
		await t.until('r refresh');
		// off again: the hints go
		await t.press(KEY.enter);
		await t.until(() => p.sent.length === 2);
		assert.deepEqual(p.sent[1], { set: { asides: [] } });
		await t.until(g => g.includes('[ ] Hints') && !g.includes('r refresh'));
	} finally {
		t.unmount();
		setAsides(ASIDE_KINDS);
	}
});
