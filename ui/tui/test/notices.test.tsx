// The notices in the terminal (notices.tsx): one row above the keys line,
// cut to it, the most urgent with how many more; ! lists them in the
// page's place, Enter does an action, d dismisses, Escape closes. And the
// file an earlier terminal kept dismissals in (dismissals.ts: read, never written).
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { accessKey, ANONYMOUS_SID, memoryDismissals, noticesAccess, owutAccess, PAGES, pageChecks, rebootNeeds, type Session, syncNeeds } from '@sewr/core';
import stringWidth from 'string-width';
import { board, uciRouter } from '../../core/test/router.ts';
import { legacyDismissals, legacyDismissalsFile } from '../src/dismissals.ts';
import { goto } from '../src/keys.ts';
import { Shell } from '../src/shell.tsx';
import { KEY, terminal } from './terminal.ts';

const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };

// a router whose session may do everything but list other packages' pages (so the shell says so)
function setup() {
	const r = uciRouter(Date.now, { system: [{ '.anonymous': true, '.type': 'system', '.name': 'cfg01e48a', hostname: 'OpenWrt', zonename: 'UTC', timezone: 'GMT0' }] });
	for (const c of [...pageChecks(PAGES), ...rebootNeeds, ...syncNeeds]) r.grants.add(accessKey(c));
	r.override = c => (c.object === 'system' && c.method === 'board' ? { result: [0, board] } : undefined);
	return r;
}

const DENIED = /Your account may not list the pages other packages add/;
// the rows above the keys line (the last)
const rowOf = (f: string) => f.split('\n').at(-2) ?? '';

test('the row: the most urgent (info only counted), cut to one line, · n more; ! lists them, Enter goes, d dismisses, Escape closes', async () => {
	const r = setup();
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} dismissals={memoryDismissals()} />, { columns: 80, rows: 30 });
	try {
		// an info one only counts, in the keys line (no row of its own)
		let f = await t.until(/! 1$/m);
		assert.doesNotMatch(f, /notice/);
		assert.doesNotMatch(f, DENIED);
		// a newer one first, the other counted
		goto('/nowhere');
		f = await t.until('No page /nowhere here');
		assert.match(rowOf(f), /^ No page \/nowhere here\. g lists them\. · 1 more$/);
		// cut to the row, never wrapped
		goto(`/${'x'.repeat(100)}`);
		f = await t.until('/xxxx');
		assert.match(rowOf(f), /^ No page \/x+… · 1 more$/);
		assert.equal(stringWidth(rowOf(f)), 79);
		await t.until(g => !g.includes('No page /'), 5000);
		await t.press('!');
		f = await t.until('enter do it');
		// whole, wrapped, with its action; the page hidden
		assert.match(f.replace(/\s+/g, ' '), /Your account may not list the pages other packages add \(sewr-ext list in the sewr group\), or the router's sewr is too old to have them\./);
		assert.match(f, /\[ Packages \]/);
		assert.doesNotMatch(f, /q quit/);
		for (const l of f.split('\n')) assert.ok(stringWidth(l) <= 80, l);
		await t.press(KEY.enter);
		f = await t.until(g => /\[?\s*\d? ?Packages/.test(g.split('\n')[1] ?? '') && !g.includes('enter do it'));
		// (Packages' filter takes typing: back to the Overview)
		goto(PAGES[0].path);
		await t.until(g => !/Packages/.test(g.split('\n')[1] ?? ''));
		await t.press('!');
		await t.until('enter do it');
		await t.press('d');
		await t.until('Nothing needs your attention.');
		await t.press('!');
		f = await t.until(g => !g.includes('Nothing needs') && /q quit/.test(g));
		assert.doesNotMatch(f, DENIED);
		assert.doesNotMatch(f, /! \d/);
	} finally {
		t.unmount();
	}
});

test('a dismissed note stays dismissed when the pages other packages add are listed again (the router back)', async () => {
	const r = setup();
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} dismissals={memoryDismissals()} />, { columns: 80, rows: 30 });
	try {
		await t.until(/! 1$/m);
		await t.press('!');
		await t.until(DENIED);
		await t.press('d');
		await t.until('Nothing needs your attention.');
		await t.press(KEY.escape);
		await t.until(g => /q quit/.test(g));
		const lists = r.calls.filter(c => c === 'session.access').length;
		r.down = true;
		await r.ubus.call('system', 'board').catch(() => {});
		await t.until('Can\'t reach the router');
		r.down = false;
		await t.until('The router answers again.', 8000);
		await t.until(() => r.calls.filter(c => c === 'session.access').length > lists + 1);
		await new Promise(res => setTimeout(res, 300));
		await t.press('!');
		const f = await t.until('esc back');
		assert.doesNotMatch(f, DENIED);
	} finally {
		t.unmount();
	}
});

test('the router lost: one notice, its title the same while probed (trying… its progress), Try now offered', async () => {
	const r = setup();
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} dismissals={memoryDismissals()} />, { columns: 100, rows: 30 });
	try {
		await t.until(/! 1$/m);
		r.down = true;
		await r.ubus.call('system', 'board').catch(() => {});
		await t.until('Can\'t reach the router');
		await t.press('!');
		await t.until('[ Try now ]');
		await t.press(KEY.enter); // a probe now
		await new Promise(res => setTimeout(res, 300));
		r.down = false;
		await t.until('The router answers again.', 8000);
		const said = t.frames().flatMap(f => f.split('\n')).filter(l => l.includes('Can\'t reach the router.')).map(l => l.trim());
		assert.ok(said.length > 1);
		for (const l of said) assert.match(l, /^Can't reach the router\. Trying again every few seconds\.( trying…)?( · 1 more)?$/);
	} finally {
		t.unmount();
	}
});

test('at 40 columns the keys line keeps ! n at its end, the other keys cut before it', async () => {
	const r = setup();
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} dismissals={memoryDismissals()} />, { columns: 40, rows: 20 });
	try {
		await t.until(/q quit/);
		await new Promise(res => setTimeout(res, 300));
		const keys = t.frame().split('\n').at(-1) ?? '';
		assert.match(keys, /^ q quit.*… · ! 1$/, keys);
		for (const g of t.frames()) {
			const lines = g.split('\n');
			assert.ok(lines.length < 20);
			for (const l of lines) assert.ok(stringWidth(l) <= 40, l);
		}
	} finally {
		t.unmount();
	}
});

test('! while a field is typed into is the field\'s', async () => {
	const r = setup();
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} dismissals={memoryDismissals()} />, { columns: 110, rows: 44 });
	try {
		await t.until(/! 1$/m);
		await t.press(KEY.tab, KEY.tab);
		await t.until(/Host name \*\s+OpenWrt/);
		await t.press(KEY.enter);
		await t.type('!');
		const f = await t.until('OpenWrt!');
		assert.doesNotMatch(f, /enter do it/);
	} finally {
		t.unmount();
	}
});

test('dismissals: none on disk; an earlier terminal\'s file read for this router (for the account), never written', () => {
	const dir = mkdtempSync(join(tmpdir(), 'sewr-dismissed-'));
	assert.equal(legacyDismissalsFile({ XDG_STATE_HOME: '/s' }), '/s/sewr/dismissed.json');
	assert.match(legacyDismissalsFile({}), /\.local\/state\/sewr\/dismissed\.json$/);
	const path = join(dir, 'dismissed.json');
	assert.deepEqual(legacyDismissals('https://a', path), { off: [], dismissed: [] }, 'none there');
	const text = '{"routers": {"https://a": ["k"], "https://b": ["j"]}, "off": ["ext-note"]}';
	writeFileSync(path, text);
	assert.deepEqual(legacyDismissals('https://a', path), { off: ['ext-note'], dismissed: ['k'] });
	assert.deepEqual(legacyDismissals('https://c', path), { off: ['ext-note'], dismissed: [] });
	assert.equal(readFileSync(path, 'utf8'), text, 'left as it was');
	writeFileSync(path, '{ not json');
	assert.deepEqual(legacyDismissals('https://a', path), { off: [], dismissed: [] });
});

// --- the package job (one watch for the session, the shell's)

function jobSetup(packages = true) {
	const r = setup();
	if (!packages) for (const k of [...r.grants]) if (k.includes('sewr-packages')) r.grants.delete(k);
	const id = '9'.repeat(32);
	const s = { running: true, stops: 0 };
	r.override = c => {
		if (c.object === 'system' && c.method === 'board') return { result: [0, board] };
		if (c.object !== 'sewr-packages') return undefined;
		if (c.method === 'list') return { result: [0, { packages: [], lists: { updated: 1, now: 2 } }] };
		if (c.method === 'upgradable') return { result: [0, { packages: [], lists: { updated: 1 } }] };
		if (c.method === 'stop') return (s.stops++, { result: [0, { job: { id, action: 'update', started: 1, running: false, stopped: true } }] });
		if (c.method !== 'job') return undefined;
		const output = s.running ? 'fetch https://downloads.openwrt.org/x\n' : 'fetch https://downloads.openwrt.org/x\nOK: 1 distinct packages available\n';
		return { result: [0, { job: { id, action: 'update', started: 1, running: s.running, ...(s.running ? {} : { code: 0, ended: 5 }) }, output, offset: 0, next: output.length, size: output.length, generation: output.length, now: 6 }] };
	};
	return Object.assign(r, { s, jobCalls: () => r.calls.filter(c => c === 'sewr-packages.job').length });
}

test('the package job: running, a notice with its newest line; Output in the list shows its output; Stop asks first; ended, until dismissed', async () => {
	const r = jobSetup();
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} dismissals={memoryDismissals()} />, { columns: 100, rows: 30 });
	try {
		let f = await t.until('Updating the package lists… fetch https://downloads.openwrt.org/x');
		await t.press('!');
		await t.until('[ Stop apk ]');
		await t.press(KEY.down, KEY.enter);
		f = await t.until('Stop apk now?');
		assert.equal(r.s.stops, 0);
		await new Promise(res => setTimeout(res, 200));
		await t.press('n');
		await t.until(g => !g.includes('Stop apk now?'));
		await t.press(KEY.up, KEY.enter);
		f = await t.until('esc back');
		assert.match(f, /fetch https:\/\/downloads\.openwrt\.org\/x/);
		r.s.running = false;
		f = await t.until('OK: 1 distinct packages available', 4000);
		assert.match(f, /Done \(exit status 0\)\./);
		await t.press(KEY.escape);
		await t.until('enter do it');
		// ended: it lasts, polls stop
		f = await t.until(/Updated the package lists/);
		const calls = r.jobCalls();
		await new Promise(res => setTimeout(res, 1500));
		assert.equal(r.jobCalls(), calls);
		await t.press('d');
		await t.until(g => !g.includes('Updated the package lists'));
	} finally {
		t.unmount();
	}
});

test('the package job: a session without Packages has no job notice and asks nothing of it', async () => {
	const r = jobSetup(false);
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} dismissals={memoryDismissals()} />, { columns: 100, rows: 30 });
	try {
		await t.until(/! 1$/m);
		await new Promise(res => setTimeout(res, 500));
		assert.equal(r.jobCalls(), 0);
		assert.doesNotMatch(t.frame(), /package lists/);
	} finally {
		t.unmount();
	}
});

test('the package job: the session ending on Packages leaves the sign-in, not a crash', async () => {
	const r = jobSetup();
	r.s.running = false;
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} dismissals={memoryDismissals()} />, { columns: 100, rows: 30 });
	try {
		await t.until(/! 1$/m);
		goto('/packages');
		await t.until('[ Output ]');
		r.expired = true;
		await t.press('r');
		await t.until('Password');
		await new Promise(res => setTimeout(res, 300));
		assert.match(t.frame(), /Password/);
	} finally {
		t.unmount();
	}
});

test('the package job: Packages opened at once polls through the shell\'s one watch', async () => {
	const r = jobSetup();
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} dismissals={memoryDismissals()} />, { columns: 100, rows: 30 });
	try {
		// as soon as the shell takes it
		for (let i = 0; i < 100 && !t.frame().includes('[ Output ]'); i++) {
			goto('/packages');
			await new Promise(res => setTimeout(res, 20));
		}
		await t.until('[ Output ]');
		const at = r.jobCalls();
		await new Promise(res => setTimeout(res, 3000));
		// one watch, once a second (two: twice)
		assert.ok(r.jobCalls() - at <= 4, `${r.jobCalls() - at} polls in 3 s`);
	} finally {
		t.unmount();
	}
});

// --- the router's notices (sewr notices)

// down (then up) until the cursor's line matches
async function downTo(t: ReturnType<typeof terminal>, line: RegExp) {
	for (let i = 0; i < 60; i++) {
		if (t.frame().split('\n').some(l => l.includes('›') && line.test(l))) return;
		await t.press(i < 20 ? KEY.down : KEY.up);
	}
	throw new Error(`the cursor never got to ${line}\n${t.frame()}`);
}

function routerNoticesSetup(reply: () => object) {
	const r = setup();
	r.grants.add(accessKey(noticesAccess));
	r.override = c => {
		if (c.object === 'system' && c.method === 'board') return { result: [0, board] };
		if (c.object === 'sewr' && c.method === 'notices') return reply();
		return undefined;
	};
	return Object.assign(r, { noticeCalls: () => r.calls.filter(c => c === 'sewr.notices').length });
}

test('the router\'s notices: root without a password first (bad), a reboot pending listed', async () => {
	const r = routerNoticesSetup(() => ({ result: [0, { clock_set: true, reboot_pending: true, root_password: false }] }));
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} dismissals={memoryDismissals()} />, { columns: 100, rows: 30 });
	try {
		const f = await t.until(/Root has no password/);
		assert.match(rowOf(f), /Root has no password.*· \d more/);
		await t.press('!');
		const list = await t.until('[ Administration ]');
		assert.match(list, /Reboot needed: the kernel or a kernel module was upgraded\./);
		assert.equal(r.noticeCalls(), 1);
	} finally {
		t.unmount();
	}
});

test('the router\'s notices: an older sewr (no notices method) says nothing and isn\'t asked again', async () => {
	const r = routerNoticesSetup(() => ({ result: [3] }));
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} dismissals={memoryDismissals()} />, { columns: 100, rows: 30 });
	try {
		await t.until(/! 1$/m);
		await new Promise(res => setTimeout(res, 300));
		await t.press('x', 'x');
		await new Promise(res => setTimeout(res, 200));
		assert.equal(r.noticeCalls(), 1);
		assert.doesNotMatch(t.frame(), /password|Reboot/);
	} finally {
		t.unmount();
	}
});

test('the router\'s notices: new firmware and upgrades counted (info), listed with Firmware, release notes in the detail; the opt-in\'s Yes saved', async () => {
	let enabled: boolean | null = null;
	const r = routerNoticesSetup(() => ({ result: [0, {
		clock_set: true, reboot_pending: false, upgrades: { count: 3, mtime: 1, hash: 'abcd0123' },
		firmware: { enabled, check: enabled ? { installed: '25.12.5', newest: '25.12.6', branch: '25.12', snapshot: false, blocked: false, missing: [] } : null },
	}] }));
	r.grants.add(accessKey(owutAccess.setCheck));
	const over = r.override!;
	r.override = c => {
		if (c.object === 'owut-sewr' && c.method === 'set_check') {
			enabled = (c.params as { enabled: boolean }).enabled;
			return { result: [0, { enabled }] };
		}
		return over(c);
	};
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} dismissals={memoryDismissals()} />, { columns: 100, rows: 40 });
	try {
		await t.until(/! 3$/m);
		await t.press('!');
		let f = await t.until('Check for new firmware?');
		assert.match(f, /3 package upgrades available\./);
		assert.match(f, /\[ Upgrade all \]/);
		await downTo(t, /\[ Yes \]/);
		await t.press(KEY.enter);
		f = await t.until('New firmware 25.12.6 available.');
		assert.match(f, /Release notes: https:\/\/openwrt\.org\/releases\/25\.12\/notes-25\.12\.6/);
		assert.doesNotMatch(f, /\[ Release notes \]/);
		assert.doesNotMatch(f, /Check for new firmware\?/);
		assert.equal(enabled, true);
	} finally {
		t.unmount();
	}
});
