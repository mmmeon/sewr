// An apply left unconfirmed by a restart in the terminal (core's
// unconfirmed.ts; docs/external-tools.md, C, "The notice"): a warn notice
// on the notice line, its detail in the list (!), d dismissing it for
// that apply; names the router passes drawn as text, cut to the row; and
// a router whose sewr predates it as before, asked nothing more.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey, ANONYMOUS_SID, memoryDismissals, noticesAccess, PAGES, pageChecks, rebootNeeds, type Session, syncNeeds } from '@sewr/core';
import stringWidth from 'string-width';
import { board, uciRouter } from '../../core/test/router.ts';
import { Shell } from '../src/shell.tsx';
import { KEY, terminal } from './terminal.ts';

const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };
const TOKEN = 'b'.repeat(32);
const part = (o: Record<string, unknown> = {}) => ({ token: TOKEN, cause: 'reboot', configs: ['firewall', 'network'], changed: ['firewall'], ...o });

// a router whose session may do everything; unconfirmed: sewr notices'
// part (undefined: none, as a router whose sewr predates it, which has no
// boot_id either)
function setup(unconfirmed?: object | null) {
	const r = uciRouter(Date.now, { system: [{ '.anonymous': true, '.type': 'system', '.name': 'cfg01e48a', hostname: 'OpenWrt', zonename: 'UTC', timezone: 'GMT0' }] });
	for (const c of [...pageChecks(PAGES), ...rebootNeeds, ...syncNeeds, noticesAccess]) r.grants.add(accessKey(c));
	const said = { clock_set: true, reboot_pending: false, ...(unconfirmed !== undefined ? { boot_id: '6f1c0e2a-0000-4000-8000-000000000000', unconfirmed_apply: unconfirmed } : {}) };
	r.override = c => (c.object === 'system' && c.method === 'board' ? { result: [0, board] }
		: c.object === 'sewr' && c.method === 'notices' ? { result: [0, said] } : undefined);
	return r;
}

const shell = (r: ReturnType<typeof setup>, columns = 100, dismissals = memoryDismissals()) =>
	terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} dismissals={dismissals} />, { columns, rows: 30 });
const rowOf = (f: string) => f.split('\n').at(-2) ?? '';

test('a reboot: the notice on the row, its detail in the list with the hedge; d dismisses it for that apply', async () => {
	const dismissals = memoryDismissals();
	const r = setup(part({ login: 'root', client: 'web' }));
	const t = shell(r, 100, dismissals);
	try {
		let f = await t.until(/The router restarted while an apply made with sewr/);
		assert.match(rowOf(f), /^ The router restarted while an apply made with sewr \(firewall, network\) was waiting/);
		assert.ok(stringWidth(rowOf(f)) <= 100);
		await t.press('!');
		f = await t.until('enter do it');
		const flat = f.replace(/\s+/g, ' ');
		assert.match(flat, /The router restarted while an apply made with sewr \(firewall, network\) was waiting for its confirm\. Its changes were kept\./);
		assert.match(flat, /Check them, and change them back if they're wrong\. firewall has changed since\. It was made by root with the web page\. If it was confirmed or undone in the last seconds before the restart \(in sewr, LuCI or another tool, or by its own countdown running out\), ignore this\./);
		await t.press('d', KEY.escape);
		f = await t.until(g => !g.includes('enter do it') && !/The router restarted/.test(g));
		assert.ok(dismissals.dismissed(`unconfirmed:${TOKEN}`));
	} finally {
		t.unmount();
	}
	// a client started later with the login's dismissals: not shown again
	const again = shell(setup(part()), 100, dismissals);
	try {
		await again.until(/^ (?!.*restarted).*$/m);
		await new Promise(res => setTimeout(res, 300));
		assert.doesNotMatch(again.frame(), /restarted/);
	} finally {
		again.unmount();
	}
});

test('an rpcd restart: no hedge; no time or who without them', async () => {
	const r = setup(part({ cause: 'rpcd_restart', changed: [] }));
	const t = shell(r, 200);
	try {
		await t.until(/rpcd restarted while/);
		await t.press('!');
		const flat = (await t.until('enter do it')).replace(/\s+/g, ' ');
		assert.match(flat, /rpcd restarted while an apply made with sewr \(firewall, network\) was waiting for its confirm\. Nothing rolls it back now: its changes stay\. Check them, and change them back if they're wrong\./);
		assert.doesNotMatch(flat, /ignore this|made by|changed since|\d:\d\d \(/);
	} finally {
		t.unmount();
	}
});

test('names the router passes: control and bidi characters never reach the terminal; what\'s plain text is drawn as text', async () => {
	const r = setup(part({ configs: ['network', 'evil\u001b[2J', 'x\u202ey'], changed: ['network'], login: 'a\u001b]0;pwned\u0007', client: 'web\u001b' }));
	const t = shell(r, 200);
	try {
		await t.until(/The router restarted/);
		await t.press('!');
		const f = await t.until('enter do it');
		assert.doesNotMatch(f, /evil|pwned|\u202e|\u001b\]/);
		assert.match(f.replace(/\s+/g, ' '), /apply made with sewr \(network\) was waiting/);
		assert.doesNotMatch(f, /It was made/);
	} finally {
		t.unmount();
	}
	const plain = setup(part({ login: '<b>界&amp;</b>"%s' }));
	const u = shell(plain, 200);
	try {
		await u.until(/The router restarted/);
		await u.press('!');
		const flat = (await u.until('enter do it')).replace(/\s+/g, ' ');
		assert.ok(flat.includes('It was made by <b>界&amp;</b>"%s.'), flat);
	} finally {
		u.unmount();
	}
});

test('a router whose sewr predates it, or none to show: as before, and the same requests either way', async () => {
	const calls: string[][] = [];
	for (const p of [undefined, null, part()]) {
		const r = setup(p);
		const t = shell(r);
		try {
			await t.until(/a apply|! \d|·/);
			await new Promise(res => setTimeout(res, 500));
			if (p) assert.match(t.frame(), /The router restarted/);
			else assert.doesNotMatch(t.frame(), /restarted|unconfirmed/i);
			calls.push([...r.calls].sort());
		} finally {
			t.unmount();
		}
	}
	// (sewr notices once on sign-in, nothing more for the part)
	assert.deepEqual(calls[1], calls[0]);
	assert.deepEqual(calls[2], calls[0]);
	assert.equal(calls[0].filter(c => c === 'sewr.notices').length, 1);
});
