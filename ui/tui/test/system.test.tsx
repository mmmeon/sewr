// The System settings pages beyond System in the terminal, each on its own
// against core's fake router: what each lists, its actions (asked first
// with core's words where core says so) and what they did.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey, type AccessCheck, Store } from '@sewr/core';
import type { ReactNode } from 'react';
import { denied, type FakeCall, type Section, uciRouter } from '../../core/test/router.ts';
import { Live } from '../src/hooks.ts';
import { type KeyGate, Keys, type Question } from '../src/keys.ts';
import { views } from '../src/pages.ts';
import { KEY, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

// a router whose session may do everything; answer: the page's plugin calls
function setup(answer: (c: FakeCall) => object | undefined, configs: Record<string, Section[]> = {}, grants: AccessCheck[] = []) {
	const r = uciRouter(Date.now, configs);
	for (const c of grants) r.grants.add(accessKey(c));
	r.override = answer;
	return r;
}

// the shell's word on whether pages may load (signed in, the router answering)
class LiveGate extends Store<{ reachable: boolean }> {
	constructor() {
		super({ reachable: true });
	}

	set(reachable: boolean) {
		this.setState({ reachable });
	}
}

// a page on its own, with the shell's keys (questions answered by the
// test; taken back: in dismissed) and its word on loading (live)
function page(path: string, r: ReturnType<typeof setup>, over: Parameters<typeof viewProps>[1] = {}) {
	const View = views[path];
	const asked: Question[] = [];
	const dismissed = new Set<Question>();
	const gate: KeyGate = { modal: false, captured: false };
	const live = new LiveGate();
	const node: ReactNode = (
		<Keys.Provider value={{ gate, capture: () => {}, ask: q => (asked.push(q), () => void dismissed.add(q)) }}>
			<Live.Provider value={live}>
				<View {...viewProps(r.ubus, { height: 34, ...over })} />
			</Live.Provider>
		</Keys.Provider>
	);
	return { t: terminal(node, { columns: 110, rows: 44 }), asked, dismissed, live };
}

// the session ends during the page's first load (denied: the call that
// finds it gone, once), then the shell lets pages load again
async function signedInAgain(p: ReturnType<typeof page>, expired: () => number) {
	await p.t.until(() => expired() > 0);
	p.live.set(false);
	p.live.set(true);
}

// down (then up) until the cursor's line matches
async function downTo(t: ReturnType<typeof terminal>, line: RegExp) {
	for (let i = 0; i < 120; i++) {
		if (t.frame().split('\n').some(l => l.includes('›') && line.test(l))) return;
		await t.press(i < 40 ? KEY.down : KEY.up);
	}
	throw new Error(`the cursor never got to ${line}\n${t.frame()}`);
}


// --- Startup

const rc = {
	cron: { start: 50, enabled: true, running: true },
	dnsmasq: { start: 19, enabled: true, running: false },
	uhttpd: { start: 50, enabled: true, running: true },
	umount: { stop: 90, enabled: true },
};

test('Startup: the scripts and their state; an action done at once, one that can cut sewr off asked first (strong)', async () => {
	const sent: unknown[] = [];
	const r = setup(c => (c.object === 'rc' && c.method === 'list' ? { result: [0, rc] }
		: c.object === 'rc' && c.method === 'init' ? (sent.push(c.params), { result: [0] })
		: undefined), {}, [{ scope: 'ubus', object: 'rc', function: 'init' }]);
	const { t, asked } = page('/services', r);
	try {
		let f = await t.until(/cron\s+● running\s+starts at boot \(50\)/);
		assert.match(f, /The init scripts in \/etc\/init\.d/);
		assert.match(f, /dnsmasq\s+● stopped\s+starts at boot \(19\)/);
		assert.match(f, /umount\s+starts at boot/);
		assert.match(f, /umount\s+starts at boot\s+stop 90/);
		assert.doesNotMatch(f, /rc\.local/); // not granted: not shown
		// cron: restart at once
		await t.press(KEY.enter);
		f = await t.until(/\[ Restart \]/);
		assert.match(f, /\[ Stop \][\s\S]*\[ Disable \]/);
		await t.press(KEY.down, KEY.enter);
		await t.until('cron restarted.');
		assert.deepEqual(sent, [{ name: 'cron', action: 'restart' }]);
		assert.equal(asked.length, 0);
		// uhttpd: stopping it is asked first, strongly
		await downTo(t, /uhttpd/);
		await t.press(KEY.enter, KEY.down, KEY.down, KEY.down, KEY.enter);
		await t.until(() => asked.length === 1);
		assert.deepEqual([asked[0].yes, asked[0].strong], ['Stop uhttpd', true]);
		assert.match(asked[0].text, /^Stop uhttpd now\? sewr talks to the router through uhttpd: stopping it cuts sewr \(and LuCI\) off/);
		asked[0].onYes();
		await t.until('uhttpd stopped.');
		assert.deepEqual(sent.at(-1), { name: 'uhttpd', action: 'stop' });
	} finally {
		t.unmount();
	}
});

test('Startup: by start order (t); a reload; /etc/rc.local edited and saved with its version', async () => {
	const sent: unknown[] = [];
	let file = '# Put your custom commands here\n\nexit 0\n';
	const r = setup(c => (c.object === 'rc' && c.method === 'list' ? { result: [0, rc] }
		: c.object === 'rc' && c.method === 'init' ? (sent.push(c.params), { result: [0] })
		: c.object === 'sewr-system' && c.method === 'rc_local' ? { result: [0, { text: file, version: `v${file.length}`, exists: true, max: 32768 }] }
		: c.object === 'sewr-system' && c.method === 'set_rc_local' ? (sent.push(c.params), file = (c.params as any).text, { result: [0, { changed: true, version: `v${file.length}` }] })
		: undefined), {}, [{ scope: 'ubus', object: 'rc', function: 'init' }, { scope: 'ubus', object: 'sewr-system', function: 'rc_local' },
		{ scope: 'ubus', object: 'sewr-system', function: 'set_rc_local' }]);
	const { t } = page('/services', r);
	try {
		let f = await t.until('# Put your custom commands here');
		assert.match(f, /# Put your custom commands here/);
		await t.press('t');
		f = await t.until('By start order (t)');
		assert.ok(f.indexOf('dnsmasq') < f.indexOf('cron') && f.indexOf('uhttpd') < f.indexOf('umount'), f);
		// dnsmasq first now; cron: reload
		await downTo(t, /▸ cron/);
		await t.press(KEY.enter);
		await t.until(/\[ Reload \]/);
		await t.press(KEY.down, KEY.down, KEY.enter);
		await t.until('cron reloaded.');
		assert.deepEqual(sent, [{ name: 'cron', action: 'reload' }]);
		// rc.local: a line added before exit 0, saved
		await downTo(t, /\/etc\/rc\.local/);
		await t.press(KEY.enter, KEY.down, KEY.down, KEY.down, KEY.enter);
		await t.type('logger late');
		await t.press(KEY.enter, KEY.escape);
		await t.until('Line 3 exits: the commands after it never run');
		await downTo(t, /Save \/etc\/rc\.local/);
		await t.press(KEY.enter);
		await t.until('Saved. It runs at the next boot.');
		assert.deepEqual(sent.at(-1), { text: '# Put your custom commands here\n\nexit 0\nlogger late\n', version: 'v40' }); // the blank line kept (a file's lines)
	} finally {
		t.unmount();
	}
});

test('Startup: no actions without rc init; a failed load says why', async () => {
	const r = setup(c => (c.object === 'rc' && c.method === 'list' ? { result: [0, rc] } : undefined));
	const { t } = page('/services', r);
	try {
		await t.until(/cron\s+● running/);
		await t.press(KEY.enter);
		assert.doesNotMatch(t.frame(), /\[ Restart \]/);
	} finally {
		t.unmount();
	}
	const broken = setup(c => (c.object === 'rc' ? { result: [2] } : undefined));
	const p = page('/services', broken);
	try {
		await p.t.until(/Can't list the services: .*\(r to retry\)/);
	} finally {
		p.t.unmount();
	}
});

// --- Scheduled tasks

function cronRouter(start: string) {
	const s = { file: start, deny: 0 }; // deny: crontab reads that find the session gone
	const r = setup(c => {
		if (c.object !== 'sewr-cron') return undefined;
		if (c.method === 'crontab') return s.deny-- > 0 ? denied : { result: [0, { text: s.file, version: `v${s.file.length}`, exists: true }] };
		if (c.params.version !== `v${s.file.length}`) return { result: [0, { refused: 'conflict' }] };
		s.file = c.params.text;
		return { result: [0, { changed: true, version: `v${s.file.length}`, restarted: true }] };
	}, {}, [{ scope: 'ubus', object: 'sewr-cron', function: 'set_crontab' }]);
	return Object.assign(r, { s });
}

test('Scheduled tasks: a task added from a preset (errors once tried), one switched off, one removed after asking', async () => {
	const r = cronRouter('# keep me\n17 * * * * /usr/bin/x\n');
	const { t, asked } = page('/cron', r);
	try {
		let f = await t.until(/hourly at :17 · \/usr\/bin\/x/);
		assert.match(f, /Commands cron runs on a schedule, as root/);
		assert.match(f, /One comment is kept as it is\./);
		assert.match(f, /\[ Add task \]/);
		// n: a new task, the cursor on its preset, picked from a list
		await t.press('n');
		f = await t.until(/› Schedule\s+Daily at 04:00/);
		assert.match(f, /Runs daily at 04:00\./);
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.until(/Schedule\s+Weekly, Monday 04:00/);
		await t.until('Runs at 04:00 on Monday.');
		// Add without a command: its error
		await downTo(t, /\[ Add task \]/);
		await t.press(KEY.enter);
		await t.until('Enter a command');
		assert.equal(r.s.file, '# keep me\n17 * * * * /usr/bin/x\n');
		await downTo(t, /Command/);
		await t.press(KEY.enter);
		await t.type('date');
		await t.press(KEY.enter);
		await t.until('Task added.');
		assert.equal(r.s.file, '# keep me\n17 * * * * /usr/bin/x\n0 4 * * 1 date\n');
		// the first task switched off
		await t.press(KEY.up);
		await downTo(t, /hourly at :17/);
		await t.press(KEY.enter, KEY.down, KEY.down, KEY.enter);
		await t.until('Task switched off.');
		// the row stays open, the cursor on the same button, now the other way
		assert.match(t.frame(), /›\s+\[ Turn on \]/);
		assert.match(r.s.file, /^# keep me\n#17 \* \* \* \* \/usr\/bin\/x\n/);
		assert.match(t.frame(), /hourly at :17 · off/);
		// the new one removed, asked first
		await downTo(t, /at 04:00 on Monday/);
		await t.press(KEY.enter, KEY.down, KEY.down, KEY.down, KEY.enter);
		await t.until(() => asked.length === 1);
		assert.equal(asked[0].text, 'Remove this task? Cron stops running it at once. ("Turn off" keeps it in the file, commented out.)');
		asked[0].onYes();
		await t.until('Task removed.');
		assert.equal(r.s.file, '# keep me\n#17 * * * * /usr/bin/x\n');
	} finally {
		t.unmount();
	}
});

test('Scheduled tasks: another user\'s crontab, chosen at the top; its own words; the user sent', async () => {
	const files: Record<string, string> = { root: '17 * * * * /usr/bin/x\n', nobody: '0 4 * * * /usr/bin/y\n' };
	const seen: unknown[] = [];
	const r = setup(c => {
		if (c.object !== 'sewr-cron') return undefined;
		const p = c.params as any;
		if (c.method === 'users') return { result: [0, { users: [{ name: 'root', uid: 0, crontab: true }, { name: 'nobody', uid: 65534, crontab: true }, { name: 'ftp', uid: 55, crontab: false }], unknown: [] }] };
		seen.push([c.method, p.user]);
		const f = files[p.user ?? 'root'] ?? '';
		return { result: [0, { text: f, version: `v${f.length}`, exists: true }] };
	}, {}, [{ scope: 'ubus', object: 'sewr-cron', function: 'set_crontab' }, { scope: 'ubus', object: 'sewr-cron', function: 'users' }]);
	const { t } = page('/cron', r);
	try {
		let f = await t.until(/Crontab of\s+root/);
		assert.match(f, /hourly at :17/);
		await t.press(KEY.up, KEY.up);
		await t.until(/› Crontab of/);
		await t.press(KEY.enter);
		f = await t.until('ftp (no crontab yet)');
		await t.press(KEY.down, KEY.enter);
		f = await t.until(/daily at 04:00 · \/usr\/bin\/y/);
		assert.match(f, /Commands cron runs on a schedule, as nobody \(nobody's crontab, \/etc\/crontabs\/nobody\)/);
		assert.doesNotMatch(f, /hourly at :17/);
		assert.deepEqual(seen, [['crontab', undefined], ['crontab', 'nobody']]);
	} finally {
		t.unmount();
	}
});

test('Scheduled tasks: an edit in the task\'s place, Esc on a part puts it back, Cancel leaves the file', async () => {
	const r = cronRouter('17 * * * * /usr/bin/x\n');
	const { t } = page('/cron', r);
	try {
		await t.until(/hourly at :17/);
		await t.press(KEY.enter, KEY.down, KEY.enter);
		let f = await t.until(/Edit task/);
		assert.match(f, /› Schedule\s+as below/);
		await t.press(KEY.down, KEY.enter, '\x15');
		await t.type('99');
		f = await t.until(/Out of range: 0–59/);
		await t.press(KEY.escape);
		await t.until(/Minute\s+17/);
		await downTo(t, /\[ Cancel \]/);
		await t.press(KEY.enter);
		await t.until(f => !f.includes('Edit task'));
		assert.equal(r.s.file, '17 * * * * /usr/bin/x\n');
		assert.equal(r.calls.filter(c => c === 'sewr-cron.set_crontab').length, 0);
	} finally {
		t.unmount();
	}
});

// --- Diagnostics

test('Diagnostics: a tool chosen, a wrong target said, a pasted one run with Enter, its output under it', async () => {
	const runs: unknown[] = [];
	const r = setup(c => (c.object !== 'sewr-diag' ? undefined
		: c.method === 'tools' ? { result: [0, { tools: ['ping', 'ping6', 'nslookup'], count: 3, hops: 20 }] }
		: (runs.push(c.params), { result: [0, { code: 0, stdout: 'Server: 127.0.0.1\nName: openwrt.org\nAddress: 192.0.2.80\n', target: c.params.target }] })));
	const { t } = page('/diagnostics', r);
	try {
		let f = await t.until(/› Tool\s+Ping \(IPv4\)/);
		assert.match(f, /3 echo requests, 1 s apart/);
		assert.match(f, /Host name or address\s+e\.g\. openwrt\.org or 192\.168\.1\.10/);
		// the tools in a list: down to the next, Enter takes it
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.until(/Tool\s+Ping \(IPv6\)/);
		await t.press(KEY.down, KEY.enter);
		await t.type('192.0.2.1');
		await t.press(KEY.down, KEY.enter);
		f = await t.until('An IPv4 address: use the IPv4 tool');
		assert.deepEqual(runs, []);
		// typed into, the list filters
		await t.press(KEY.up, KEY.up, KEY.enter);
		await t.type('dns');
		await t.press(KEY.enter);
		await t.until(/Tool\s+DNS lookup/);
		await t.press(KEY.down, KEY.enter, '\x15', '\x1b[200~openwrt.org\n\x1b[201~', KEY.enter);
		f = await t.until('Address: 192.0.2.80');
		assert.deepEqual(runs, [{ tool: 'nslookup', target: 'openwrt.org' }]);
		assert.match(f, /DNS lookup \(nslookup\) to openwrt\.org · done in \d\.\d s/);
		assert.match(f, /Each tool runs on the router with fixed settings/);
	} finally {
		t.unmount();
	}
});

test('Diagnostics: no tools on the router', async () => {
	const r = setup(c => (c.object === 'sewr-diag' ? { result: [0, { tools: [] }] } : undefined));
	const { t } = page('/diagnostics', r);
	try {
		await t.until('This router has none of the tools (ping, traceroute, nslookup).');
	} finally {
		t.unmount();
	}
});

// --- Packages

const installed = {
	packages: [
		{ name: 'ca-bundle', version: '20260601-r1', description: 'System CA certificates as a bundle', size: 230000, world: true },
		{ name: 'libgcc1', version: '14.3.0-r5', description: 'GCC support library', size: 90000, required_by: ['libc'] },
		{ name: 'whois', version: '5.6.4-r1', description: 'Intelligent WHOIS client', size: 78426, world: true },
		{ name: 'sewr', version: '1.0-r1', description: 'sewr', size: 400000, world: true },
	],
	lists: { updated: 1791867000, now: 1791867600 },
};

function packagesRouter(upgrades: object[] = [{ name: 'ca-bundle', version: '20260816-r1', feed: '' }]) {
	const jobs: { id: string; action: string; name?: string; names?: string[] }[] = [];
	const s = { hold: false, stops: 0 }; // hold: the job runs on; stops: stop calls
	const r = setup(c => {
		if (c.object !== 'sewr-packages') return undefined;
		const p = c.params;
		if (c.method === 'list') return { result: [0, installed] };
		if (c.method === 'upgradable') return { result: [0, { packages: upgrades, lists: installed.lists }] };
		if (c.method === 'search') return { result: [0, { packages: [{ name: 'whois', version: '5.6.4-r1' }, { name: 'whoisd', version: '1.0-r1', description: 'A WHOIS server' }], descriptions: true, lists: installed.lists }] };
		if (c.method === 'stop') return (s.stops++, { result: [0, { stopped: true, job: jobs.at(-1) }] });
		if (c.method === 'start') {
			const job = { id: String(jobs.length + 1).repeat(32), action: p.action, name: p.name, ...(p.names ? { names: p.names } : {}), started: 100, running: true };
			jobs.push(job);
			return { result: [0, { started: true, job }] };
		}
		if (c.method === 'job') {
			const j = jobs.at(-1);
			if (!j) return { result: [0, { job: null }] };
			const output = `(1/1) ${j.action} ${j.name}\nOK: 5 MiB in 12 packages\n`;
			if (s.hold) return { result: [0, { job: { ...j, running: true }, output: '', offset: 0, next: 0, size: 0, now: 104 }] };
			return { result: [0, { job: { ...j, running: false, code: 0, ended: 103 }, output: p.id === j.id ? '' : output, offset: p.id === j.id ? p.offset : 0, next: output.length, size: output.length, now: 104 }] };
		}
		return undefined;
	}, {}, [{ scope: 'ubus', object: 'sewr-packages', function: 'start' }, { scope: 'ubus', object: 'sewr-packages', function: 'stop' }]);
	return Object.assign(r, { jobs, s });
}

test('Packages: the summary, an upgrade started at once and its output; a search, and installing from it', async () => {
	const r = packagesRouter();
	const { t } = page('/packages', r, { height: 40 });
	try {
		let f = await t.until(/4 installed · one upgrade\. Package lists updated 10m ago\./);
		assert.match(f, /\[ Update lists \]/);
		await downTo(t, /ca-bundle 20260601-r1 → 20260816-r1/);
		await t.press(KEY.enter);
		f = await t.until('System CA certificates as a bundle');
		await t.press(KEY.down, KEY.enter);
		f = await t.until(/Upgraded ca-bundle · took 3s · ended /);
		assert.deepEqual(r.jobs.map(j => [j.action, j.name]), [['upgrade', 'ca-bundle']]);
		// on the page: its line and how it ended; the output opens from Output
		assert.match(f, /Done \(exit status 0\)\./);
		assert.ok(!f.includes('OK: 5 MiB in 12 packages'));
		await downTo(t, /\[ Output \]/);
		await t.press(KEY.enter);
		f = await t.until('OK: 5 MiB in 12 packages');
		assert.match(f, /Done \(exit status 0\)\./);
		await t.press(KEY.escape);
		await t.until(/\[ Output \]/);
		// search: whois is installed, whoisd can be (on the Install tab)
		await t.press('t');
		assert.doesNotMatch(t.frame(), /ca-bundle 20260601-r1 → 20260816-r1/);
		await downTo(t, /Name or description/);
		await t.press(KEY.enter);
		await t.type('whois');
		await t.press(KEY.enter);
		f = await t.until('2 packages match "whois".');
		assert.match(f, /whois 5\.6\.4-r1 · installed/);
		await downTo(t, /whoisd 1\.0-r1/);
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.until(() => r.jobs.length === 2);
		assert.deepEqual(r.jobs.map(j => [j.action, j.name]).at(-1), ['install', 'whoisd']);
	} finally {
		t.unmount();
	}
});

test('Packages: add-ons and the application feeds upgrade together; the system\'s own one at a time, with OpenWrt\'s advice', async () => {
	const r = packagesRouter([
		{ name: 'ca-bundle', version: '20260816-r1', feed: 'base' }, { name: 'sewr', version: '1.1-r1', feed: '' }, { name: 'whois', version: '5.7-r1', feed: 'packages' },
	]);
	const { t, asked } = page('/packages', r, { height: 60 });
	try {
		let f = await t.until(/4 installed · 3 upgrades/);
		assert.doesNotMatch(f, /Upgrade everything/);
		// all at once: sewr and whois, not ca-bundle (base)
		await downTo(t, /Upgrade all 2…/);
		await t.press(KEY.enter);
		await t.until(() => asked.length === 1);
		assert.match(asked[0].text, /^Upgrade 2 packages now\? sewr and whois\. apk upgrades what they need too.* whois comes from OpenWrt's application feeds/);
		assert.doesNotMatch(asked[0].text, /ca-bundle/);
		asked[0].onYes();
		await t.until(() => r.jobs.length === 1);
		assert.deepEqual(r.jobs[0].names, ['sewr', 'whois']);
		// ca-bundle: its own button, asked with OpenWrt's advice
		await downTo(t, /ca-bundle 20260601-r1 → 20260816-r1/);
		await t.press(KEY.enter);
		await t.until('System CA certificates as a bundle');
		await t.press(KEY.down, KEY.enter);
		await t.until(() => asked.length === 2);
		assert.match(asked[1].text, /^Upgrade ca-bundle now\? ca-bundle comes from OpenWrt's base feed\. OpenWrt advises against/);
		assert.equal(r.jobs.length, 1);
	} finally {
		t.unmount();
	}
});

test('Packages opened by the upgrades notice\'s Upgrade all: asked at once, never started before Yes', async () => {
	const r = packagesRouter([
		{ name: 'ca-bundle', version: '20260816-r1', feed: 'base' }, { name: 'sewr', version: '1.1-r1', feed: '' }, { name: 'whois', version: '5.7-r1', feed: 'packages' },
	]);
	const { t, asked } = page('/packages', r, { height: 60, query: { upgrade: 'all' } });
	try {
		await t.until(() => asked.length === 1);
		assert.match(asked[0].text, /^Upgrade 2 packages now\? sewr and whois\./);
		assert.equal(r.jobs.length, 0);
		asked[0].onYes();
		await t.until(() => r.jobs.length === 1);
		assert.deepEqual(r.jobs[0].names, ['sewr', 'whois']);
		await t.until(/Upgraded/);
		assert.equal(asked.length, 1);
	} finally {
		t.unmount();
	}
});

test('Packages: removing asks first; what sewr never removes is said, nothing sent; a needed one can\'t be removed', async () => {
	const r = packagesRouter();
	const { t, asked } = page('/packages', r, { height: 40 });
	try {
		await t.until(/4 installed/);
		// the Installed tab: two tabs on from Upgrades
		await t.press('t', 't');
		// all packages: libgcc1, a dependency others need
		await downTo(t, /Shown\s+Only packages asked for \(3 of 4; the rest are dependencies\)/);
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.until(/Shown\s+All 4 packages/);
		await downTo(t, /libgcc1 14\.3\.0-r5 · 87\.9 KiB · dependency/);
		await t.press(KEY.enter);
		await t.until('Needed by libc.');
		await t.press(KEY.down, KEY.enter);
		assert.deepEqual([asked.length, r.jobs.length], [0, 0]);
		// sewr: refused, said where it was asked
		await downTo(t, /sewr 1\.0-r1/);
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.until('sewr stays. sewr doesn\'t remove itself.');
		assert.deepEqual([asked.length, r.jobs.length], [0, 0]);
		// whois: asked, then started
		await downTo(t, /whois 5\.6\.4-r1/);
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.until(() => asked.length === 1);
		assert.deepEqual([asked[0].yes, asked[0].strong], ['Remove whois', false]);
		assert.match(asked[0].text, /^Remove whois now\? Its files go; configuration files you changed stay\./);
		asked[0].onYes();
		await t.until('Removed whois');
		assert.deepEqual(r.jobs.map(j => [j.action, j.name]), [['remove', 'whois']]);
	} finally {
		t.unmount();
	}
});

// --- Administration

const ED = 'AAAAC3NzaC1lZDI1NTE5AAAAIGWibj9byW3kP7wCRi9buIH4I4VXQCyPxOH5Y+zjydXG';
const ED_FP = 'SHA256:Wqmg5Lx+KGE2XIOxcYEzalnaGOqVy9/tU61RAjKsKPg';

function adminRouter(grants: AccessCheck[] = ADMIN_ALL) {
	const s = { passwords: [] as string[], keys: [] as { line: number; type: string; key: string; comment: string }[], deny: 0 };
	const r = setup(c => {
		if (c.object !== 'sewr-system') return undefined;
		const p = c.params;
		if (c.method === 'set_password') return (s.passwords.push(p.password), { result: [0, { set: true }] });
		if (c.method === 'keys') return s.deny-- > 0 ? denied : { result: [0, { keys: s.keys, other: 1 }] };
		if (c.method === 'add_key') {
			const [type, key, comment = ''] = p.line.split(' ');
			s.keys = [...s.keys, { line: s.keys.length + 1, type, key, comment }];
			return { result: [0, { added: true }] };
		}
		if (c.method === 'remove_key') {
			const n = s.keys.length;
			s.keys = s.keys.filter(k => k.key !== p.key);
			return { result: [0, { removed: n - s.keys.length }] };
		}
		if (c.method === 'cert') return { result: [0, { https: true, path: '/etc/uhttpd.crt', missing: true }] };
		return undefined;
	}, {
		dropbear: [{ '.anonymous': true, '.type': 'dropbear', '.name': 'cfg014dd4', enable: '1', PasswordAuth: 'on', RootPasswordAuth: 'on', Port: '22' }],
		uhttpd: [{ '.anonymous': false, '.type': 'uhttpd', '.name': 'main', listen_http: ['0.0.0.0:80'], listen_https: ['0.0.0.0:443'], redirect_https: '0' }],
		network: [{ '.anonymous': false, '.type': 'interface', '.name': 'lan', device: 'br-lan', proto: 'static' }],
	}, grants);
	return Object.assign(r, { s });
}

const ADMIN_ALL: AccessCheck[] = [
	...['keys', 'add_key', 'remove_key', 'set_password', 'cert'].map(f => ({ scope: 'ubus', object: 'sewr-system', function: f })),
	{ scope: 'uci', object: 'uhttpd', function: 'read' }, { scope: 'uci', object: 'uhttpd', function: 'write' },
];

test('Administration: the password typed masked and set at once; a key pasted and added, then removed after asking', async () => {
	const r = adminRouter();
	const { t, asked } = page('/admin', r, { height: 40 });
	try {
		let f = await t.until(/› New password/);
		assert.match(f, /The password of root, for signing in here/);
		assert.doesNotMatch(f, /SSH on port 22/); // the SSH tab's
		await t.press(KEY.enter);
		await t.type('hunter22');
		f = await t.until(/New password\s+••••••••/);
		assert.doesNotMatch(f, /hunter/);
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.type('hunter23');
		await t.press(KEY.enter);
		await t.until('The passwords don\'t match');
		// Enter at the end of the second sets it
		await t.press(KEY.enter, KEY.backspace, '2', KEY.enter);
		await t.until('Password changed.');
		assert.deepEqual(r.s.passwords, ['hunter22']);
		assert.match(t.frame(), /New password\n.*New password again\s+\(\* to show\)\n/); // emptied
		// a key, pasted with its newline (the SSH tab)
		await t.press('t');
		f = await t.until(/No keys: SSH takes only passwords\./);
		assert.match(f, /SSH on port 22/);
		assert.doesNotMatch(f, /New password/);
		await downTo(t, /Add a public key/);
		await t.press(KEY.enter, `\x1b[200~ssh-ed25519 ${ED} me@laptop\n\x1b[201~`);
		f = await t.until(`Ed25519 · ${ED_FP} · me@laptop`);
		await t.press(KEY.enter, KEY.down, KEY.enter);
		f = await t.until(`Added Ed25519 key ${ED_FP}. It works for SSH at once.`);
		assert.deepEqual(r.s.keys.map(k => k.comment), ['me@laptop']);
		assert.match(f, /me@laptop · Ed25519 · SHA256:/);
		assert.match(f, /One other line in the file/);
		await downTo(t, /me@laptop · Ed25519/);
		await t.press(KEY.enter);
		await t.until(() => asked.length === 1);
		assert.deepEqual([asked[0].yes, asked[0].strong], ['Remove key', true]); // the last one
		assert.match(asked[0].text, /It's the last key/);
		asked[0].onYes();
		await t.until(`Removed Ed25519 key ${ED_FP}.`);
		assert.deepEqual(r.s.keys, []);
	} finally {
		t.unmount();
	}
});

test('Administration: the SSH and web servers\' settings saved together; the certificate; without uhttpd access no web server', async () => {
	const r = adminRouter();
	// (tall enough for the certificate below the web server's three sections)
	const { t } = page('/admin', r, { height: 90, query: { tab: 'ssh' } });
	try {
		await t.until(/SSH on port 22/);
		await downTo(t, /SSH on port 22/);
		await t.press(KEY.enter);
		await downTo(t, /Port\s+22/);
		await t.press(KEY.enter, '\x15');
		await t.type('2222');
		await t.press(KEY.enter);
		// the Web tab; the SSH form, in a tab left, is saved still
		await t.press('t');
		assert.doesNotMatch(t.frame(), /SSH on port 22/);
		await downTo(t, /Send http visitors to https/);
		let f = await t.until(/HTTPS addresses\s+0\.0\.0\.0:443/);
		assert.match(f, /No certificate in \/etc\/uhttpd\.crt yet/);
		await t.press(KEY.enter);
		await t.until(/Send http visitors to https\s+\[x\]/);
		await t.press('s');
		await t.until(f => !f.includes('unsaved edits'));
		assert.deepEqual(r.changes('dropbear').map(c => c.slice(2)), [['Port', '2222']]);
		assert.deepEqual(r.changes('uhttpd').map(c => c.slice(2)), [['redirect_https', '1']]);
	} finally {
		t.unmount();
	}
	const plain = adminRouter(ADMIN_ALL.filter(c => c.object !== 'uhttpd'));
	const p = page('/admin', plain, { height: 40, query: { tab: 'ssh' } });
	try {
		await p.t.until(/SSH on port 22/);
		assert.doesNotMatch(p.t.frame(), /Web server/);
		assert.ok(!plain.bodies.flat().some((b: any) => b.params[3]?.config === 'uhttpd')); // never loaded
	} finally {
		p.t.unmount();
	}
});

// --- what the review found

test('a first load the session\'s end cut short loads once signed in again: Scheduled tasks, SSH keys', async () => {
	let expired = 0;
	const r = cronRouter('17 * * * * /usr/bin/x\n');
	r.s.deny = 1;
	const p = page('/cron', r, { onExpired: () => expired++ });
	try {
		await signedInAgain(p, () => expired);
		await p.t.until(/hourly at :17/);
	} finally {
		p.t.unmount();
	}
	expired = 0;
	const a = adminRouter();
	a.s.deny = 1; // (the SSH form's context and the key list: one call for both)
	const q = page('/admin', a, { height: 40, query: { tab: 'ssh' }, onExpired: () => expired++ });
	try {
		await signedInAgain(q, () => expired);
		await q.t.until('No keys: SSH takes only passwords.');
	} finally {
		q.t.unmount();
	}
});

test('a page\'s access check that found the session gone is asked again once signed in: Startup\'s actions', async () => {
	let expired = 0;
	const r = setup(c => (c.object === 'rc' && c.method === 'list' ? { result: [0, rc] } : c.object === 'rc' ? { result: [0] } : undefined),
		{}, [{ scope: 'ubus', object: 'rc', function: 'init' }]);
	r.expired = true;
	const p = page('/services', r, { onExpired: () => expired++ });
	try {
		await p.t.until(() => expired > 0);
		r.expired = false;
		p.live.set(false);
		p.live.set(true);
		await p.t.until(/cron\s+● running/);
		await p.t.press(KEY.enter);
		await p.t.until(/\[ Restart \]/);
	} finally {
		p.t.unmount();
	}
});

test('Packages: a Stop question about a job that has ended is taken back, and its yes stops nothing', async () => {
	const r = packagesRouter();
	r.s.hold = true;
	const { t, asked, dismissed } = page('/packages', r, { height: 40 });
	try {
		await t.until(/4 installed/);
		await downTo(t, /ca-bundle 20260601-r1 → 20260816-r1/);
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.until('Upgrading ca-bundle');
		await downTo(t, /\[ Stop… \]/);
		await t.press(KEY.enter);
		await t.until(() => asked.length === 1);
		r.s.hold = false;
		await t.until('Upgraded ca-bundle', 4000);
		await t.until(() => dismissed.has(asked[0]));
		asked[0].onYes();
		await new Promise(res => setTimeout(res, 100));
		assert.equal(r.s.stops, 0);
	} finally {
		t.unmount();
	}
});

test('Scheduled tasks: the task after one removed doesn\'t open in its place', async () => {
	const r = cronRouter('17 * * * * /usr/bin/x\n0 4 * * * date\n');
	const { t, asked } = page('/cron', r);
	try {
		await t.until(/hourly at :17/);
		await t.press(KEY.enter);
		await downTo(t, /\[ Remove… \]/);
		await t.press(KEY.enter);
		await t.until(() => asked.length === 1);
		asked[0].onYes();
		await t.until('Task removed.');
		assert.match(t.frame(), /▸ daily at 04:00 · date/);
	} finally {
		t.unmount();
	}
});

test('Administration: a Save where one form doesn\'t validate stages the other and says so, until reset', async () => {
	const r = adminRouter();
	// (tall enough for the certificate below the web server's three sections)
	const { t } = page('/admin', r, { height: 90, query: { tab: 'ssh' } });
	try {
		await t.until(/SSH on port 22/);
		await downTo(t, /SSH on port 22/);
		await t.press(KEY.enter);
		await downTo(t, /Port\s+22/);
		await t.press(KEY.enter, '\x15', 'x', KEY.enter);
		await t.press('t');
		await downTo(t, /Send http visitors to https/);
		await t.press(KEY.enter, 's');
		await t.until('Web server: staged. SSH servers: not saved, see the messages there.');
		assert.deepEqual(r.changes('uhttpd').map(c => c.slice(2)), [['redirect_https', '1']]);
		assert.deepEqual(r.changes('dropbear'), []);
		await t.press('R');
		await t.until(f => !f.includes('Web server: staged.'));
	} finally {
		t.unmount();
	}
});

test('Administration: a login added through its draft, at once; a key\'s options edited and saved', async () => {
	const sent: { method: string; params: any }[] = [];
	const s = { keys: [{ line: 1, type: 'ssh-ed25519', key: ED, comment: 'me@x' }] as any[], logins: [{ section: 'root', username: 'root', password: 'system', user: 'root', read: ['*'], write: ['*'] }] as any[] };
	const r = setup(c => {
		if (c.object === 'sewr-logins') {
			if (c.method === 'list') return { result: [0, { logins: s.logins, users: ['root'], groups: [{ name: 'sewr', description: 'Status pages. The board and the log.', read: true, write: false }, { name: 'long-one', description: `Long ${'words '.repeat(30)}finish.`, read: true, write: false }] }] };
			sent.push({ method: c.method, params: c.params });
			if (c.method === 'set') {
				s.logins = [...s.logins, { section: 'cfgnew', username: c.params.username, password: 'system', user: c.params.user, read: c.params.read, write: c.params.write }];
				return { result: [0, { section: 'cfgnew' }] };
			}
			return undefined;
		}
		if (c.object !== 'sewr-system') return undefined;
		if (c.method === 'keys') return { result: [0, { keys: s.keys, other: 0 }] };
		if (c.method === 'set_key_options') {
			sent.push({ method: c.method, params: c.params });
			s.keys = [{ ...s.keys[0], options: c.params.options }];
			return { result: [0, { lines: 1 }] };
		}
		if (c.method === 'cert') return { result: [0, { https: false }] };
		return undefined;
	}, {
		dropbear: [{ '.anonymous': true, '.type': 'dropbear', '.name': 'cfg014dd4', enable: '1', Port: '22' }],
		network: [],
	}, [
		...['keys', 'set_key_options'].map(f => ({ scope: 'ubus', object: 'sewr-system', function: f })),
		...['list', 'set', 'remove'].map(f => ({ scope: 'ubus', object: 'sewr-logins', function: f })),
	]);
	const { t } = page('/admin', r, { height: 40 });
	try {
		await t.until(/root\s+root's password · administrator/);
		await downTo(t, /Add a login/);
		await t.press(KEY.enter);
		await downTo(t, /Username/);
		await t.press(KEY.enter);
		await t.type('carol');
		await t.press(KEY.enter);
		await downTo(t, /May read/);
		await t.press(KEY.enter);
		await t.type('sewr*');
		await t.press(KEY.enter);
		await t.until(/1 group: sewr/);
		await downTo(t, /Save login/);
		await t.press(KEY.enter);
		await t.until('Added the login carol. It works for the next sign-in.');
		assert.deepEqual(sent.pop(), { method: 'set', params: { username: 'carol', user: 'root', read: ['sewr*'], write: [] } });
		await t.until(/carol\s+root's password · reads sewr\*/);
		// a group's summary; the rest of its description once its row is opened
		assert.match(t.frame(), /ACL groups on this router \(2\)/);
		await downTo(t, /sewr\s+Status pages\./);
		assert.doesNotMatch(t.frame(), /The board and the log/);
		await t.press(KEY.enter);
		await t.until(/Status pages\. The board and the log\./);
		// one sentence wider than its cell: opens to the whole of it, wrapped
		assert.doesNotMatch(t.frame(), /finish\./);
		await downTo(t, /long-one\s+Long words/);
		await t.press(KEY.enter);
		await t.until(/finish\./);

		// the keys are on the SSH tab
		assert.doesNotMatch(t.frame(), /Options of key me@x/);
		await t.press('t');
		await downTo(t, /Options of key me@x/);
		await t.press(KEY.enter);
		await downTo(t, /No terminal/);
		await t.press(KEY.enter);
		await t.until(/No terminal \(commands only\)\s+\[x\]/);
		await downTo(t, /Save options/);
		await t.press(KEY.enter);
		await t.until(/The options of Ed25519 key SHA256:\S+ set: they apply at its/);
		assert.deepEqual(sent.pop(), { method: 'set_key_options', params: { key: ED, options: 'no-pty' } });
		await t.until(/me@x · Ed25519 · .* · Options: no-pty/);
	} finally {
		t.unmount();
	}
});

test('Administration: another user\'s password set and locked, each asked first and only as asked; OpenSSH\'s keys beside dropbear\'s', async () => {
	const sent: [string, string][] = [];
	let users = [
		{ name: 'root', uid: 0, gid: 0, home: '/root', shell: '/bin/ash', login: true, password: 'set', kind: 'root' },
		{ name: 'daemon', uid: 1, gid: 1, home: '/var', shell: '/bin/false', login: false, password: 'none', kind: 'system' },
		{ name: 'bob', uid: 1000, gid: 1000, home: '/home/bob', shell: '/bin/ash', login: true, password: 'set', kind: 'user' },
	];
	const r = setup(c => {
		if (c.object !== 'sewr-system') return undefined;
		const p = c.params;
		if (c.method === 'users') return { result: [0, { users }] };
		if (c.method === 'set_user_password') return (sent.push(['set', p.user]), { result: [0, { set: true }] });
		if (c.method === 'lock_user') return (sent.push(['lock', p.user]), users = users.map(u => (u.name === p.user ? { ...u, password: 'locked' } : u)), { result: [0, { locked: true }] });
		if (c.method === 'keys') return p.server === 'openssh'
			? { result: [0, { keys: [{ line: 1, type: 'ssh-ed25519', key: ED, comment: 'ops', options: 'from="10.0.0.0/8"' }], other: 0, server: 'openssh', environment: false }] }
			: { result: [0, { keys: [], other: 0, servers: ['dropbear', 'openssh'] }] };
		return undefined;
	}, { dropbear: [{ '.anonymous': true, '.type': 'dropbear', '.name': 'cfg014dd4', enable: '1', Port: '22' }], network: [] },
	['users', 'set_user_password', 'lock_user', 'keys', 'set_key_options'].map(f => ({ scope: 'ubus', object: 'sewr-system', function: f })));
	const { t, asked, dismissed } = page('/admin', r, { height: 40 });
	try {
		let f = await t.until(/bob\s+uid 1000 · shell \/bin\/ash · password set/);
		assert.match(f, /One system account or other name for root \(no password set here\)/);
		assert.doesNotMatch(f, /daemon:/); // under it, closed
		assert.doesNotMatch(f, /root\s+uid 0/); // root's is its own form (none here: no set_password)
		await downTo(t, /bob\s+uid 1000/);
		await t.press(KEY.enter);
		await downTo(t, /Set password/);
		await t.press(KEY.enter);
		await downTo(t, /New password(?! again)/);
		await t.press(KEY.enter);
		await t.type('pa55word');
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.type('pa55word');
		await t.press(KEY.enter);
		await t.until(() => asked.length === 1);
		assert.equal(asked[0].yes, 'Set bob\'s password');
		assert.doesNotMatch(asked[0].text, /pa55/);
		assert.deepEqual(sent, []); // nothing before yes
		asked[0].onYes();
		await t.until('bob\'s password changed.');
		assert.deepEqual(sent, [['set', 'bob']]);
		// (bob's row stays open: its Lock… under it)
		await downTo(t, /Lock…/);
		await t.press(KEY.enter);
		await t.until(() => asked.length === 2);
		assert.equal(asked[1].yes, 'Lock bob');
		asked[1].onYes();
		await t.until('bob is locked: no sign-in with its password.');
		assert.deepEqual(sent, [['set', 'bob'], ['lock', 'bob']]);
		await t.until(/bob\s+uid 1000 · shell \/bin\/ash · locked/);
		assert.equal(dismissed.size, 0);
		// the SSH tab: OpenSSH's keys, with its options
		await t.press('t');
		f = await t.until(/SSH keys for OpenSSH/);
		assert.match(f, /No keys: SSH takes only passwords\./);
		assert.match(f, /ops · Ed25519 · SHA256:.* · Options: only from 10\.0\.0\.0\/8/);
	} finally {
		t.unmount();
	}
});

test('Administration: HTTP authentication on the Web content tab; an entry over sewr\'s pages staged only once asked; another ubus socket asked before Save, a document root not', async () => {
	const writes: any[] = [];
	const r = setup(c => {
		if (c.object !== 'sewr-system') return undefined;
		if (c.method === 'web_auth') return { result: [0, { path: c.params.path || '/etc/httpd.conf', version: '1-a', exists: true, entries: [{ path: '/cgi-bin/x', user: 'admin', password: 'hash' }], other: 0, httpauth: 0 }] };
		if (c.method === 'write_web_auth') return (writes.push(c.params), { result: [0, { path: '/etc/uhttpd-sewr/0123456789abcdef0123456789abcdef.conf' }] });
		if (c.method === 'cert') return { result: [0, { https: false }] };
		return undefined;
	}, {
		dropbear: [{ '.anonymous': true, '.type': 'dropbear', '.name': 'cfg014dd4', enable: '1', Port: '22' }],
		uhttpd: [{ '.anonymous': false, '.type': 'uhttpd', '.name': 'main', listen_http: ['0.0.0.0:80'], home: '/www', ubus_prefix: '/ubus' }],
		network: [],
	}, [
		...['web_auth', 'write_web_auth', 'cert'].map(f => ({ scope: 'ubus', object: 'sewr-system', function: f })),
		{ scope: 'uci', object: 'uhttpd', function: 'read' }, { scope: 'uci', object: 'uhttpd', function: 'write' },
	]);
	const { t, asked, dismissed } = page('/admin', r, { height: 90, query: { tab: 'content' } });
	try {
		let f = await t.until(/\/cgi-bin\/x\s+admin\s+a password of its own/);
		assert.match(f, /Document root\s+\/www/);
		assert.doesNotMatch(f, /HTTPS addresses|Script timeout/); // the other tabs'
		await downTo(t, /Address\s*$/);
		await t.press(KEY.enter);
		await t.type('/');
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.type('eve');
		await t.press(KEY.enter);
		await downTo(t, /New password(?! again)/);
		await t.press(KEY.enter);
		await t.type('s3cret-pw');
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.type('s3cret-pw');
		await t.press(KEY.enter);
		f = await t.until(/\/\s+eve\s+a new password/);
		assert.match(f, /sewr's web pages \(\/ui\/\) are under it/);
		await downTo(t, /Stage the new file/);
		await t.press(KEY.enter);
		await t.until(() => asked.length === 1);
		assert.equal(asked[0].yes, 'Stage the new file');
		assert.ok(asked[0].strong);
		assert.match(asked[0].text, /^Ask for a password on sewr's web pages too\?/);
		assert.equal(writes.length, 0);
		// removing the entry takes the question back
		await downTo(t, /\/\s+eve\s+a new password/);
		await t.press(KEY.enter);
		await downTo(t, /Remove/);
		await t.press(KEY.enter);
		await t.until(() => dismissed.has(asked[0]));
		asked[0].onYes(); // a yes left over sends nothing
		await t.until('The entries changed since you were asked: nothing was written. Ask again.');
		assert.equal(writes.length, 0);
		// another document root doesn't cut sewr off here: saved without asking
		await downTo(t, /Document root/);
		await t.press(KEY.enter, '\x15');
		await t.type('/srv');
		await t.press(KEY.enter, 's');
		await t.until(f2 => !f2.includes('unsaved edits'));
		assert.equal(asked.length, 1);
		assert.deepEqual(r.changes('uhttpd').map(c => c.slice(2)), [['home', '/srv']]);
		// another ubus socket does (Web limits): Save asks first
		await t.press('t');
		await downTo(t, /ubus socket/);
		await t.press(KEY.enter);
		await t.type('/tmp/other.sock');
		await t.press(KEY.enter, 's');
		await t.until(() => asked.length === 2);
		assert.equal(asked[1].yes, 'Save the web server\'s settings');
		assert.match(asked[1].text, /^Save changes that can cut sewr off\? The ubus socket changes: one ubusd doesn't listen on cuts the router's API off\. Applying rolls them back unless sewr can still confirm in time\.$/);
		assert.equal(r.changes('uhttpd').length, 1);
		asked[1].onYes();
		await t.until(f2 => !f2.includes('unsaved edits'));
		assert.deepEqual(r.changes('uhttpd').map(c => c.slice(2)), [['home', '/srv'], ['ubus_socket', '/tmp/other.sock']]);
	} finally {
		t.unmount();
	}
});
