// The History page in the terminal, against core's fake router: the
// applies listed (newest first), one opened shows its changes (secrets as
// ••••) and Undo, which stages the reverse (the bar shows it) or says why
// it can't; in the shell at 80×24, 60×24 and 50×20 every frame fits, the
// page's keys line and the bar's in view.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey, ANONYMOUS_SID, NO_EXTENSIONS, PAGES, pageChecks, type Session, syncNeeds } from '@sewr/core';
import stringWidth from 'string-width';
import { board, ntpSection, systemSection, uciRouter } from '../../core/test/router.ts';
import { Keys, type KeyGate } from '../src/keys.ts';
import { views } from '../src/pages.ts';
import { Shell } from '../src/shell.tsx';
import { KEY, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const ID = (n: number) => `0000000${n}-${String(n).repeat(32)}`;
const hostname = {
	config: 'system', op: 'changed', section: 'cfg01e48a', type: 'system', anonymous: true,
	options: { hostname: ['OpenWrt', 'router'] },
	after: { hostname: 'router', timezone: 'GMT0', zonename: 'UTC', ttylogin: '0', log_size: '128', urandom_seed: '0' },
};

// the router as the last apply left it (the host name router), with two records:
// that apply (from the web) and one before it that set a Wi-Fi key (terminal)
function setup() {
	const r = uciRouter(Date.now, { system: [{ ...systemSection, hostname: 'router' }, ntpSection] });
	for (const c of [...pageChecks(PAGES), ...syncNeeds]) r.grants.add(accessKey(c));
	r.history = {
		records: [
			{ id: ID(2), time: 1_700_000_100, login: 'root', client: 'web', changes: [hostname] },
			{ id: ID(1), time: 1_700_000_000, login: 'admin', client: 'terminal', changes: [{ config: 'wireless', op: 'changed', section: 'wifinet0', type: 'wifi-iface', anonymous: false, options: { key: ['old-secret-1', 'new-secret-2'] } }] },
			// one that can never be undone (it removed a section), and one that can't be read
			{ id: ID(4), time: 1_699_999_000, login: 'root', client: 'web', changes: [{ config: 'dhcp', op: 'removed', section: 'cfg05fe63', type: 'host', anonymous: true, options: { name: ['h', null] } }] },
			{ id: ID(3), error: 'unreadable' },
		],
		keep: { records: 20, bytes: 65536 },
	};
	r.override = c => (`${c.object}.${c.method}` === 'system.board' ? { result: [0, board] } : noPackages(c));
	return r;
}

// sewr-ext list: the router lists no package's definitions (so History
// shows values with the extensions' list null)
const noPackages = (c: { object: string; method: string }) => (c.object === 'sewr-ext' && c.method === 'list' ? { result: [0, { files: [] }] } : undefined);

// down (or up) until the cursor's line matches
async function downTo(t: ReturnType<typeof terminal>, line: RegExp, key = KEY.down) {
	for (let i = 0; i < 30; i++) {
		if (t.frame().split('\n').some(l => l.includes('›') && line.test(l))) return;
		await t.press(key);
	}
	assert.fail(`no ${line} under the cursor:\n${t.frame()}`);
}

const View = views['/history'];

test('History: the applies, newest first; one opened shows its changes, a secret as ••••; Undo stages the reverse', async () => {
	const r = setup();
	const gate: KeyGate = { modal: false, captured: false };
	const props = viewProps(r.ubus, { height: 30 });
	assert.ok(View, 'a view for /history');
	const t = terminal(<Keys.Provider value={{ gate, capture: () => {}, ask: () => () => {} }}><View {...props} /></Keys.Provider>, { columns: 100, rows: 34 });
	try {
		let f = await t.until(/root with the web page/);
		assert.match(f, /Applies made and kept through sewr/);
		assert.match(f, /admin with the terminal/);
		assert.ok(f.indexOf('root with the web page') < f.indexOf('admin with the terminal'), 'newest first');
		assert.doesNotMatch(f, /secret-1|secret-2/);
		// the older one opened: its change, the key masked
		await downTo(t, /admin with the terminal/);
		await t.press(KEY.enter);
		f = await t.until(/wireless\.wifinet0\.key: •••• → ••••/);
		assert.doesNotMatch(f, /secret-[12]/);
		// its undo: refused (no wireless config to find it in), said why
		await downTo(t, /\[ Undo this apply \]/);
		await t.press(KEY.enter);
		f = await t.until(/Can't undo it exactly, so nothing is staged/);
		assert.match(f, /wireless couldn't be read/);
		assert.equal(props.changes.state.count, 0);
		// the newest one's undo: the host name staged back
		await downTo(t, /root with the web page/, KEY.up);
		await t.press(KEY.enter);
		await t.until(/system\.cfg01e48a\.hostname: 'OpenWrt' → 'router'/);
		await downTo(t, /\[ Undo this apply \]/);
		await t.press(KEY.enter);
		await t.until(/Its reverse is staged in system: apply it from the bar\./);
		assert.deepEqual(r.changes('system'), [['set', 'cfg01e48a', 'hostname', 'OpenWrt']]);
		assert.equal(props.changes.state.count, 1);
	} finally {
		t.unmount();
	}
});

test('History: a session that may read it but not stage gets no Undo', async () => {
	const r = setup();
	const gate: KeyGate = { modal: false, captured: false };
	const t = terminal(<Keys.Provider value={{ gate, capture: () => {}, ask: () => () => {} }}><View {...viewProps(r.ubus, { height: 30, writable: false })} /></Keys.Provider>, { columns: 100, rows: 34 });
	try {
		await t.until(/root with the web page/);
		await t.press(KEY.enter);
		await t.until(/hostname: 'OpenWrt' → 'router'/);
		assert.doesNotMatch(t.frame(), /\[ Undo/);
	} finally {
		t.unmount();
	}
});

// --- in the shell, at the sizes the terminal client is used at

const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };

// every frame drawn fits the terminal: a row to spare, no line wider than it
function fits(frames: string[], columns: number, rows: number) {
	for (const f of frames) {
		const lines = f.split('\n');
		assert.ok(lines.length < rows, `${lines.length} rows of ${rows}:\n${f}`);
		for (const l of lines) assert.ok(stringWidth(l) <= columns, `wider than ${columns}: ${l}`);
	}
}

test('History in the shell at 80×24, 60×24 and 50×20: listed under System, opened and undone; every frame fits, the page\'s and the bar\'s keys in view', async () => {
	for (const [columns, rows] of [[80, 24], [60, 24], [50, 20]] as const) {
		const r = setup();
		const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns, rows });
		const size = `${columns}x${rows}`;
		try {
			await t.until(/Status\s+Network\s+System/);
			await t.press(KEY.tab, KEY.tab);
			await t.until('Host name');
			// System's pages, History last: the number keys of the others stay
			await t.press('8');
			let f = await t.until(/root with the web page/);
			assert.match(f, /r refresh/, size);
			await t.press(KEY.enter);
			// wrapped where it's longer than the width, the new value whole
			f = await t.until(/system\.cfg01e48a\.hostname:/);
			assert.match(f.replace(/\n\s+/g, ' '), /system\.cfg01e48a\.hostname: 'OpenWrt' → 'router'/, size);
			await downTo(t, /\[ Undo this apply \]/);
			await t.press(KEY.enter);
			f = await t.until(f => f.includes('1 unapplied change') && /reverse is staged/.test(f.replace(/\s+/g, ' ')), 5000);
			assert.match(f, /a apply/, size);
			assert.match(f, /r refresh/, size);
			fits(t.frames(), columns, rows);
		} finally {
			t.unmount();
		}
	}
});

test('History: one that can never be undone says why instead of an Undo; an unreadable one has its marker, and doesn\'t open', async () => {
	const r = setup();
	const gate: KeyGate = { modal: false, captured: false };
	const t = terminal(<Keys.Provider value={{ gate, capture: () => {}, ask: () => () => {} }}><View {...viewProps(r.ubus, { height: 30 })} /></Keys.Provider>, { columns: 100, rows: 34 });
	try {
		let f = await t.until(/✗ This record couldn't be read/);
		await downTo(t, /dhcp: 1 section|1 section in dhcp/);
		await t.press(KEY.enter);
		f = await t.until(/Can't be undone here: dhcp\.cfg05fe63: the apply removed this host section/);
		const opened = f.slice(f.indexOf('1 section in dhcp'));
		assert.doesNotMatch(opened.slice(0, opened.indexOf('✗')), /\[ Undo/);
		await downTo(t, /✗ This record/);
		await t.press(KEY.enter);
		assert.doesNotMatch(t.frame(), /▾ ✗/);
	} finally {
		t.unmount();
	}
});

test('History at 50 columns: a refusal\'s reasons wrap under their own indent', async () => {
	// changed since: the reason is longer than the width
	const r = uciRouter(Date.now, { system: [{ ...systemSection, hostname: 'someone-else' }, ntpSection] });
	r.history = { records: [{ id: ID(2), time: 1_700_000_100, login: 'root', client: 'web', changes: [hostname] }], keep: { records: 20, bytes: 65536 } };
	r.override = noPackages;
	const gate: KeyGate = { modal: false, captured: false };
	const t = terminal(<Keys.Provider value={{ gate, capture: () => {}, ask: () => () => {} }}><View {...viewProps(r.ubus, { height: 30, width: 50 })} /></Keys.Provider>, { columns: 50, rows: 34 });
	try {
		await t.until(/root with the web page/);
		await t.press(KEY.enter);
		await downTo(t, /\[ Undo this apply \]/);
		await t.press(KEY.enter);
		const f = await t.until(/Can't undo it exactly/);
		const lines = f.split('\n');
		const at = lines.findIndex(l => l.includes('system.cfg01e48a.hostname is'));
		assert.ok(at > 0, f);
		assert.match(lines[at], /^ {2}\S/, f);
		// the rest of the reason on the next rows, under its indent
		assert.match(lines[at + 1], /^ {4}\S/, f);
		assert.match(lines.slice(at, at + 4).join(' ').replace(/\s+/g, ' '), /someone-else' now, not 'router' as the apply left it\./, f);
	} finally {
		t.unmount();
	}
});

test('History waits for the extensions\' list before showing values (a package\'s secret fields are masked once it\'s in)', async () => {
	const r = setup();
	const gate: KeyGate = { modal: false, captured: false };
	const t = terminal(<Keys.Provider value={{ gate, capture: () => {}, ask: () => () => {} }}><View {...viewProps(r.ubus, { height: 30, ext: { ...NO_EXTENSIONS, list: undefined } })} /></Keys.Provider>, { columns: 100, rows: 34 });
	try {
		await new Promise(res => setTimeout(res, 300));
		assert.doesNotMatch(t.frame(), /root with the web page/);
	} finally {
		t.unmount();
	}
});

test('History: the extensions\' list unknown and the router\'s failing: every value masked, said', async () => {
	const r = setup();
	r.override = c => (c.object === 'sewr-ext' ? { result: [9] } : undefined);
	const gate: KeyGate = { modal: false, captured: false };
	const t = terminal(<Keys.Provider value={{ gate, capture: () => {}, ask: () => () => {} }}><View {...viewProps(r.ubus, { height: 30 })} /></Keys.Provider>, { columns: 100, rows: 34 });
	try {
		await t.until(/Every value is hidden/);
		await t.press(KEY.enter);
		const f = await t.until(/system\.cfg01e48a\.hostname: •••• → ••••/);
		assert.doesNotMatch(f, /'router'/);
	} finally {
		t.unmount();
	}
});
