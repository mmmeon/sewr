// The Health page in the terminal, against core's fake router: the
// findings, problems first, a row each; one opened shows its text, what
// its fix stages and Stage fix, which stages it (the bar shows it), or
// why it isn't offered; a login that may not stage gets no Stage fix; in
// the shell at 80×24, 60×24 and 50×20 every frame fits, the page's keys
// line and the bar's in view. The Overview's count is a fact, h opens the
// page, and the rows the Overview counts are the rows it draws.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey, ANONYMOUS_SID, type ExtShared, healthMore, NO_EXTENSIONS, PAGES, pageChecks, type Session, syncNeeds } from '@sewr/core';
import stringWidth from 'string-width';
import { configs, type Sec } from '../../core/test/fixtures/health-default.ts';
import { healthRouter } from '../../core/test/fixtures/health-router.ts';
import { board, info } from '../../core/test/router.ts';
import { Keys, type KeyGate } from '../src/keys.ts';
import { views } from '../src/pages.ts';
import { Shell } from '../src/shell.tsx';
import { KEY, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

// a guest zone with DHCP and DNS rules and input ACCEPT (no fix, and
// why), zone wan taking every connection (no fix), root's key and
// passwords on (a fix the log doesn't allow yet; signedIn: it does)
const GUEST: Record<string, Sec[]> = {
	network: [['interface', 'guest', { device: 'br-guest', proto: 'static', ipaddr: '192.168.3.1', netmask: '255.255.255.0' }]],
	firewall: [
		['zone', 'cfg0edc81', { name: 'guest', network: ['guest'], input: 'ACCEPT', output: 'ACCEPT', forward: 'REJECT' }],
		['rule', 'cfg1092bd', { name: 'Guest-DNS', src: 'guest', dest_port: '53', target: 'ACCEPT' }],
		['rule', 'cfg1192bd', { name: 'Guest-DHCP', src: 'guest', proto: 'udp', dest_port: '67-68', target: 'ACCEPT' }],
	],
};
const KEYS = { keys: [{ line: 1, type: 'ssh-ed25519', key: 'AAAAC3NzaC1lZDI1NTE5AAAAINcBHPmNZJBihEym7fY6twr7y4+7kv5Jq6JLOK1agh9M', comment: 'me' }] };
const FP = 'SHA256:FzEpfVDWu995DzFYg1pBkPmldQ3g+y6Hj+yr30N+VPw'; // the key's, as dropbear logs it

function setup(signedIn = false) {
	const r = healthRouter(configs({ firewall: { cfg03dc81: { input: 'ACCEPT' } } }, GUEST), {
		'sewr-system.keys': KEYS,
		...signedIn ? {
			'log.read': { log: [{ id: 1, priority: 85, time: 0, msg: `dropbear[1340]: Pubkey auth succeeded for 'root' with ssh-ed25519 key ${FP} from 192.0.2.10:50022` }] },
			'sewr-monitor.processes': { processes: [{ pid: 1300, ppid: 1, comm: 'dropbear', cmd: '/usr/sbin/dropbear -F -p 22', start: '1', service: 'dropbear' }], truncated: false, services: true },
		} : {},
	});
	// (the firewall's write: the guest zone's reason why there's no fix shows)
	r.grants.add('uci:firewall:write');
	return r;
}
// the shell's access answers: everything the router grants
const ext = (r: ReturnType<typeof setup>): ExtShared => ({ ...NO_EXTENSIONS, access: new Map([...r.grants].map(k => [k, true])) });

// down (or up) until the cursor's line matches
async function downTo(t: ReturnType<typeof terminal>, line: RegExp, key = KEY.down) {
	for (let i = 0; i < 40; i++) {
		if (t.frame().split('\n').some(l => l.includes('›') && line.test(l))) return;
		await t.press(key);
	}
	assert.fail(`no ${line} under the cursor:\n${t.frame()}`);
}

const View = views['/health'];
const Overview = views['/'];

test('Health: the findings, problems first; one opened says why it matters, and why it has no fix or what its fix would stage', async () => {
	const r = setup();
	const gate: KeyGate = { modal: false, captured: false };
	const props = viewProps(r.ubus, { height: 30, ext: ext(r) });
	assert.ok(View, 'a view for /health');
	const t = terminal(<Keys.Provider value={{ gate, capture: () => {}, ask: () => () => {} }}><View {...props} /></Keys.Provider>, { columns: 100, rows: 34 });
	try {
		let f = await t.until(/✗ Zone “wan” masquerades, so it faces the internet/);
		assert.match(f, /What sewr can tell for certain is wrong/);
		assert.ok(f.indexOf('✗ Zone “wan”') < f.indexOf('! Zone “guest”'), 'problems first');
		assert.match(f, /! SSH on port 22 lets root sign in with a password/);
		assert.match(f, /r check again/);
		// zone wan: no fix, the page it's set on
		await downTo(t, /Zone “wan” masquerades/);
		await t.press(KEY.enter);
		f = await t.until(/\[ Open Firewall \]/);
		assert.match(f.replace(/\s+/g, ' '), /anyone there can reach SSH and the web interface and every other service the router listens on there\./);
		assert.doesNotMatch(f, /Stage fix/);
		// SSH's: withheld, and why
		await t.press(KEY.enter);
		await downTo(t, /SSH on port 22/);
		await t.press(KEY.enter);
		f = await t.until(/No fix offered: The system log doesn't show root/);
		// what it would stage, under why not
		assert.match(f.replace(/\s+/g, ' '), /Would stage: root's password sign-in off for SSH on port 22/);
		// the guest zone's: never a fix, and why
		await downTo(t, /Zone “guest” takes/, KEY.up);
		await t.press(KEY.enter);
		f = await t.until(/No fix offered: sewr can't be sure/);
		assert.match(f.replace(/\s+/g, ' '), /No fix offered: sewr can't be sure that no one, perhaps you, reaches the router from this zone in a way it can't see; set input on the Firewall page, where the apply rolls back if it cuts you off\./);
		assert.doesNotMatch(f, /Stage fix|Would stage: input/);
	} finally {
		t.unmount();
	}
});

test('Health: Stage fix stages root\'s password sign-in off once the log shows its key', async () => {
	const r = setup(true);
	const gate: KeyGate = { modal: false, captured: false };
	const props = viewProps(r.ubus, { height: 30, ext: ext(r) });
	const t = terminal(<Keys.Provider value={{ gate, capture: () => {}, ask: () => () => {} }}><View {...props} /></Keys.Provider>, { columns: 100, rows: 34 });
	try {
		await t.until(/SSH on port 22 lets root/);
		await downTo(t, /SSH on port 22/);
		await t.press(KEY.enter);
		const f = await t.until(/\[ Stage fix \]/);
		assert.match(f.replace(/\s+/g, ' '), /Stages root's password sign-in off for SSH on port 22/);
		await downTo(t, /\[ Stage fix \]/);
		await t.press(KEY.enter);
		await t.until(/Staged: apply it from the bar\./);
		assert.deepEqual(r.changes('dropbear'), [['set', 'main', 'RootPasswordAuth', '0']]);
		assert.equal(props.changes.state.count, 1);
	} finally {
		t.unmount();
	}
});

test('Health: a login that may not stage sees the findings and no Stage fix', async () => {
	const r = setup();
	const gate: KeyGate = { modal: false, captured: false };
	const t = terminal(<Keys.Provider value={{ gate, capture: () => {}, ask: () => () => {} }}><View {...viewProps(r.ubus, { height: 30, writable: false, ext: ext(r) })} /></Keys.Provider>, { columns: 100, rows: 34 });
	try {
		await t.until(/Zone “guest” takes/);
		await downTo(t, /Zone “guest” takes/);
		await t.press(KEY.enter);
		await t.until(/\[ Open Firewall \]/);
		assert.doesNotMatch(t.frame(), /Stage fix|No fix offered/);
	} finally {
		t.unmount();
	}
});

test('Health: nothing wrong says so, with nothing to move through; a page the session may not open gets no button', async () => {
	const r = healthRouter(configs());
	const gate: KeyGate = { modal: false, captured: false };
	const t = terminal(<Keys.Provider value={{ gate, capture: () => {}, ask: () => () => {} }}><View {...viewProps(r.ubus, { height: 30, ext: ext(r) })} /></Keys.Provider>, { columns: 100, rows: 34 });
	try {
		const f = await t.until(/Nothing wrong that sewr can tell\./);
		await t.until(/r check again/);
		assert.doesNotMatch(t.frame(), /↑\/↓ move/);
		void f;
	} finally {
		t.unmount();
	}
	const g = setup(true);
	const u = terminal(<Keys.Provider value={{ gate, capture: () => {}, ask: () => () => {} }}><View {...viewProps(g.ubus, { height: 30, ext: ext(g), allowed: p => p !== '/admin' })} /></Keys.Provider>, { columns: 100, rows: 34 });
	try {
		await u.until(/SSH on port 22 lets root/);
		await downTo(u, /SSH on port 22/);
		await u.press(KEY.enter);
		await u.until(/\[ Stage fix \]/);
		assert.doesNotMatch(u.frame(), /Open Administration/);
	} finally {
		u.unmount();
	}
});

// --- in the shell

const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };

// every frame drawn fits the terminal: a row to spare, no line wider than it
function fits(frames: string[], columns: number, rows: number, size: string) {
	for (const f of frames) {
		const lines = f.split('\n');
		assert.ok(lines.length < rows, `${size}: ${lines.length} rows of ${rows}:\n${f}`);
		for (const l of lines) assert.ok(stringWidth(l) <= columns, `${size}: wider than ${columns}: ${l}`);
	}
}

function shellRouter() {
	const r = setup(true);
	for (const c of [...pageChecks(PAGES), ...syncNeeds, ...healthMore]) r.grants.add(accessKey(c));
	const health = r.override!;
	r.override = c => (c.object === 'system' && c.method === 'board' ? { result: [0, board] } : c.object === 'sewr-ext' ? { result: [0, { files: [] }] } : health(c));
	return r;
}

test('Health in the shell at 80×24, 60×24 and 50×20: last in Status; opened and its fix staged; every frame fits, the page\'s and the bar\'s keys in view', async () => {
	for (const [columns, rows] of [[80, 24], [60, 24], [50, 20]] as const) {
		const r = shellRouter();
		const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns, rows });
		const size = `${columns}x${rows}`;
		try {
			await t.until(/Status\s+Network\s+System/);
			// the Overview's count, its key
			let f = await t.until(/Health 1 problem, 2 warnings \(H\)/, 5000);
			await t.press('H');
			f = await t.until(/r check again/, 5000);
			assert.match(f, /✗ Zone “wan”/, size);
			// the tenth page of Status: no number, as no key opens it
			assert.doesNotMatch(f, /10 Health/, size);
			await downTo(t, /SSH on port 22/);
			await t.press(KEY.enter);
			await downTo(t, /\[ Stage fix \]/);
			await t.press(KEY.enter);
			// (the page's keys in view, cut at 50 columns after Enter's)
			f = await t.until(g => g.includes('1 unapplied change') && /r check/.test(g) && /Staged: apply it from the bar/.test(g.replace(/\s+/g, ' ')), 5000);
			assert.match(f, /a apply/, size);
			fits(t.frames(), columns, rows, size);
		} finally {
			t.unmount();
		}
	}
});

// the Overview's rows: the count is a fact among the System facts, so
// what's counted is what's drawn (the leases fill what's left: a row
// miscounted makes them one more or one less)
test('Overview: the Health count is a fact; the rows counted are the rows drawn at 80, 60 and 50 columns', async () => {
	const leases = (n: number) => ({ data: Array.from({ length: n }, (_, i) => `1791240000 00:00:5e:00:53:${(i + 16).toString(16)} 192.0.2.${i + 10} host${i} *`).join('\n') + '\n' });
	for (const columns of [80, 60, 50]) {
		const r = healthRouter(configs({ firewall: { cfg03dc81: { input: 'ACCEPT' } } }, GUEST), {
			'system.board': board, 'system.info': info, 'file.read': leases(30), 'network.interface.dump': { interface: [] },
		});
		const height = 20;
		const gate: KeyGate = { modal: false, captured: false };
		const t = terminal(<Keys.Provider value={{ gate, capture: () => {}, ask: () => () => {} }}><Overview {...viewProps(r.ubus, { width: columns - 2, height, ext: ext(r) })} /></Keys.Provider>, { columns, rows: 40 });
		try {
			await t.until(/Health 1 problem, 1 warning \(H\)/, 5000);
			await new Promise(res => setTimeout(res, 50));
			const lines = t.frame().split('\n');
			assert.equal(lines.length, height, `${columns} columns: ${lines.length} rows drawn of ${height}:\n${t.frame()}`);
		} finally {
			t.unmount();
		}
	}
});
