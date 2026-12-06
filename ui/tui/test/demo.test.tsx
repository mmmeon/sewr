// sewr --demo: the terminal client against core's demo router (the
// recordings, a uci in memory), signed in at once, saying it's the demo:
// every page opens, a change is staged, applied and kept, and what would
// act on the world is refused in the demo's words.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { test } from 'node:test';
import { DEMO_NOT_DONE } from '@sewr/core/demo';
import { App } from '../src/app.tsx';
import { DEMO_ORIGIN, startDemo } from '../src/demo.ts';
import { pages } from '../src/pages.ts';
import { KEY, terminal } from './terminal.ts';

type T = ReturnType<typeof terminal>;

const demo = async (columns = 80, rows = 24) => {
	const { ubus, session } = await startDemo();
	return terminal(<App ubus={ubus} origin={DEMO_ORIGIN} user="root" intervalMs={3_600_000} session={session} demo />, { columns, rows });
};
// the header's row: the groups, then the demo's mark and the router at its end
const header = (f: string) => f.split('\n')[0];
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
// a frame's text as one line
const flat = (f: string) => f.replace(/[│╭╮╰╯─]/g, '').replace(/\s+/g, ' ');

// the frame once it has stayed the same a moment, loaded
async function still(t: T, ms = 20_000) {
	let last = '', same = 0;
	const end = Date.now() + ms;
	for (;;) {
		await sleep(50);
		const f = t.frame();
		same = f === last ? same + 1 : 0;
		last = f;
		if (same >= 6 && !/Loading/.test(f)) return f;
		if (Date.now() > end) throw new Error(`never still:\n${f}`);
	}
}

// the n-th page (1-9) of a group: tabs after Status's (Tab: the next
// group's first page)
async function go(t: T, tabs: number, n: number, until: string | RegExp) {
	await t.until(/Status\s+Network\s+System/);
	for (let i = 0; i < 4 && !/^ {1,2}1 Overview /.test(t.frame().split('\n')[1]); i++) await t.press(KEY.tab);
	await t.until(f => /^ {1,2}1 Overview /.test(f.split('\n')[1]));
	for (let i = 0; i < tabs; i++) await t.press(KEY.tab);
	await t.press(String(n));
	await t.until(until);
}

// down (then up) until the cursor's line matches
async function downTo(t: T, line: RegExp) {
	for (let i = 0; i < 120; i++) {
		if (t.frame().split('\n').some(l => l.includes('›') && line.test(l))) return;
		await t.press(i < 60 ? KEY.down : KEY.up);
	}
	throw new Error(`the cursor never got to ${line}\n${t.frame()}`);
}

// a question of the shell's answered: y once it has been up a moment
async function yes(t: T, question: string | RegExp) {
	await t.until(question);
	await sleep(700);
	await t.press('y');
}

test('demo: no sign-in; the header says it\'s the demo', async () => {
	const t = await demo();
	try {
		const f = await t.until(/Status\s+Network\s+System/);
		assert.doesNotMatch(f, /Password/);
		assert.match(header(f), / DEMO · OpenWrt( · .*)? · root$/);
	} finally {
		t.unmount();
	}
});

test('demo: every page opens at 80x24, the demo\'s mark on each, nothing failing', async () => {
	const t = await demo(80, 24);
	try {
		await t.until(/Status\s+Network\s+System/);
		const first = await still(t);
		assert.match(first, /DHCP leases/);
		// every page of the catalog, and the speed test the recordings' definitions add
		for (let n = 0; n < pages.length + 1; n++) {
			await t.press(KEY.right);
			const f = await still(t);
			assert.match(header(f), / DEMO · /, `page ${n + 2}`);
			assert.ok(f.split('\n').length <= 23, `page ${n + 2} fits:\n${f}`);
			assert.doesNotMatch(f, /TypeError|Error:|undefined|NaN|\[object/, `page ${n + 2}:\n${f}`);
			assert.doesNotMatch(f, /Can't reach the router|Your session ended/, `page ${n + 2}:\n${f}`);
		}
		// round to the first page
		assert.match(t.frame(), /DHCP leases/);
	} finally {
		t.unmount();
	}
});

// words for a router without a call, or a guard it can't tell: in the
// demo, it's the demo that doesn't have it
const NOT_THE_ROUTER = /older than this sewr|older version|not available on this router|not configured on this router|can't tell whether|has no reboot call/i;

test('demo: every page whole (a tall terminal), nothing said of the router that\'s the demo\'s doing', async () => {
	const t = await demo(140, 220);
	try {
		await t.until(/Status\s+Network\s+System/);
		let f = await still(t);
		for (let n = 0; n < pages.length + 1; n++) {
			assert.doesNotMatch(flat(f), NOT_THE_ROUTER, `page ${n + 1}:\n${f}`);
			// the demo's words as the page's, not after a call's name
			assert.doesNotMatch(flat(f), /(?<![\w/.-])[a-z-]+\.[a-z_]+: not (in|done)/, `page ${n + 1}:\n${f}`);
			await t.press(KEY.right);
			f = await still(t);
		}
		// the Interfaces page opens on its rows, no additions said to be left out
		await go(t, 1, 1, /Interfaces/);
		f = await still(t);
		assert.doesNotMatch(f, /An addition from/);
		// the speed test page, its settings (a config nothing was recorded of) not in the demo
		await go(t, 3, 1, /Speed test/);
		f = await still(t);
		assert.match(flat(f), /Run a test/);
		assert.match(flat(f), /Not in the demo\./);
	} finally {
		t.unmount();
	}
});

// sewr's own definitions take the recorded replies as the code pages did:
// the Kernel log's sewr-monitor dmesg was recorded (the container may not
// read the buffer: the plugin's error, said as the code page said it)
test('demo: the Kernel log (sewr\'s own definition) through the recorded sewr-monitor dmesg', async () => {
	const recording = JSON.parse(readFileSync(new URL('../../core/src/demo/recorded.json', import.meta.url), 'utf8'));
	const calls = Object.values(recording.pages as Record<string, { object: string; method: string }[]>).flat();
	assert.ok(calls.some(c => c.object === 'sewr-monitor' && c.method === 'dmesg'));
	const t = await demo(140, 40);
	try {
		await go(t, 0, 6, /Newest 64 KiB of dmesg/);
		const f = flat(await still(t));
		assert.match(f, /Can't load this: the router can't read it \(dmesg: klogctl: Operation not permitted\)/);
		assert.match(header(t.frame()), / DEMO · /);
	} finally {
		t.unmount();
	}
});

// Connections' sewr-monitor conntrack was recorded (the container has no
// connection tracking: the code page's reason), with the leases and the
// interfaces it names by
test('demo: Connections (sewr\'s own definition) through the recorded sewr-monitor conntrack', async () => {
	const recording = JSON.parse(readFileSync(new URL('../../core/src/demo/recorded.json', import.meta.url), 'utf8'));
	assert.deepEqual(recording.pages['/connections'].map((c: { object: string; method: string }) => `${c.object}.${c.method}`).sort(),
		['dhcp.ipv4leases', 'file.read', 'network.interface.dump', 'sewr-monitor.conntrack']);
	const t = await demo(140, 40);
	try {
		await go(t, 0, 9, /Bytes of hardware-offloaded flows aren't counted/);
		const f = flat(await still(t));
		// something the router hasn't got: said once, muted, nothing else of it drawn
		assert.match(f, /Not shown: no connection tracking \(nf_conntrack\) on this router\./);
		assert.doesNotMatch(f, /Can't load this/);
		assert.doesNotMatch(f, /Where traffic goes|Per host/);
	} finally {
		t.unmount();
	}
});

// Processes' sewr-monitor processes was recorded (two polls); kill is the
// demo's to refuse, said on the row
test('demo: Processes (sewr\'s own definition) through the recorded sewr-monitor processes; End refused by the demo', async () => {
	const recording = JSON.parse(readFileSync(new URL('../../core/src/demo/recorded.json', import.meta.url), 'utf8'));
	assert.equal(recording.pages['/processes'].filter((c: { object: string; method: string }) => c.object === 'sewr-monitor' && c.method === 'processes').length, 2);
	const t = await demo(140, 40);
	try {
		await go(t, 0, 7, /CPU is the share of all cores/);
		let f = flat(await still(t));
		assert.match(f, /Processes 9 · Kernel threads 0 · Listed all/);
		assert.match(f, /\/sbin\/rpcd -s/);
		await downTo(t, /sleep/);
		await t.press(KEY.enter);
		await t.until('[ End ]');
		await t.press(KEY.down, KEY.enter);
		await t.until(/End sleep \(\d+\)/);
		await sleep(700);
		await t.press('y');
		f = flat(await still(t));
		assert.match(f, /End: .*demo/i);
	} finally {
		t.unmount();
	}
});

test('demo: a host name staged, applied and kept: the router has it (the backup\'s file named by it)', async () => {
	const t = await demo(80, 24);
	try {
		await go(t, 2, 1, /Host name \*\s+OpenWrt/);
		await downTo(t, /Host name/);
		await t.press(KEY.enter, '\x15');
		await t.type('demo-box');
		await t.press(KEY.enter, 's');
		await t.until(f => /1 unapplied change/.test(f) && !/save or reset/.test(f));
		assert.match(header(t.frame()), / DEMO · OpenWrt · /);
		await t.press('a');
		let f = await t.until('y keep the changes', 15_000);
		await sleep(700);
		await t.press('y');
		f = await t.until('Changes applied.', 15_000);
		await t.press('o');
		await t.until(f => !/Changes applied\.|unapplied change/.test(f));
		f = await still(t);
		assert.match(f, /Host name \*\s+demo-box/);
		// the router's name, as the Backup page names its file by
		await go(t, 2, 5, /Save to\s+\.\/backup-demo-box-/);
	} finally {
		t.unmount();
	}
});

test('demo: an apply not kept rolls back: the old name back, the change staged again', async () => {
	const t = await demo(100, 30);
	try {
		await go(t, 2, 1, /Host name \*\s+OpenWrt/);
		await downTo(t, /Host name/);
		await t.press(KEY.enter, '\x15');
		await t.type('demo-undo');
		await t.press(KEY.enter, 's');
		await t.until(f => /1 unapplied change/.test(f) && !/save or reset/.test(f));
		await t.press('a');
		await t.until(/u undo now/, 15_000);
		await t.press('u');
		await t.until(/The old settings are back\. The changes are still staged/, 15_000);
		await t.press('o');
		await t.until(/1 unapplied change/);
		await go(t, 2, 5, /Save to\s+\.\/backup-OpenWrt-/);
	} finally {
		t.unmount();
	}
});

// what each refused action says: the demo's words, not after the call's
// name (the page's own words before them)
const refused = (call: string) => (f: string) => flat(f).includes(DEMO_NOT_DONE) && !flat(f).includes(`${call}: `);

test('demo: a reboot is refused in the demo\'s words, nothing pretended', async () => {
	const t = await demo(100, 30);
	try {
		await go(t, 2, 1, /b restart the router/);
		await t.press('b');
		await yes(t, /Restart the router/);
		const f = await t.until(refused('system.reboot'));
		assert.doesNotMatch(f, /Restarting|restarted|waiting/i);
	} finally {
		t.unmount();
	}
});

test('demo: a diagnostic, a service\'s restart, the package lists\' update: refused in the demo\'s words', async () => {
	const t = await demo(100, 40);
	try {
		await go(t, 1, 7, /Host name or address/);
		await downTo(t, /Host name or address/);
		await t.press(KEY.enter);
		await t.type('openwrt.org');
		await t.press(KEY.enter);
		await downTo(t, /\[ Run \]/);
		await t.press(KEY.enter);
		await t.until(refused('sewr-diag.run'));

		await go(t, 2, 3, /cron\s+● running/);
		await downTo(t, /cron/);
		await t.press(KEY.enter);
		await t.until(/\[ Restart \]/);
		await t.press(KEY.down, KEY.enter);
		const f = await t.until(refused('rc.init'));
		assert.doesNotMatch(f, /cron restarted/);

		await go(t, 2, 7, /\[ Update lists \]/);
		await downTo(t, /\[ Update lists \]/);
		await t.press(KEY.enter);
		await t.until(refused('sewr-packages.start'));
	} finally {
		t.unmount();
	}
});

test('demo: a firmware image is refused before any of it is sent; so is a backup to restore', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'sewr-demo-'));
	const t = await demo(100, 60);
	try {
		const img = join(dir, 'openwrt-sysupgrade.bin');
		await writeFile(img, new Uint8Array(4096));
		await go(t, 2, 6, /Firmware image/);
		await downTo(t, /Firmware image/);
		await t.press(KEY.enter, '\x15', img, KEY.enter);
		let f = await t.until(refused('sewr-firmware.upload'));
		assert.doesNotMatch(f, /passed the router's checks/);

		const backup = join(dir, 'backup.tar.gz');
		await writeFile(backup, gzipSync(new Uint8Array(512)));
		await go(t, 2, 5, /Backup file/);
		await downTo(t, /Backup file/);
		await t.press(KEY.enter, '\x15', backup, KEY.enter);
		await downTo(t, /Upload and check/);
		await t.press(KEY.enter);
		f = await t.until(refused('sewr-backup.upload'));
		assert.doesNotMatch(f, /passed the router's checks/);
	} finally {
		t.unmount();
		await rm(dir, { recursive: true, force: true });
	}
});

test('demo: --demo with a router\'s options (a host, -k) is a usage error, as nothing would take them', () => {
	const main = fileURLToPath(new URL('../src/main.tsx', import.meta.url));
	const register = fileURLToPath(new URL('./register.ts', import.meta.url));
	for (const args of [['--demo', '192.0.2.1'], ['--demo', '-k'], ['--demo', '--insecure']]) {
		const r = spawnSync(process.execPath, ['--import', register, main, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
		assert.equal(r.status, 2, args.join(' '));
		assert.match(r.stderr, /^usage: sewr/, args.join(' '));
	}
});
