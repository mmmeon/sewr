// Outside tools' pending rollbacks in the terminal (outside.ts; core's
// external.ts; docs/external-tools.md, A, "Showing it"): the notice line
// with the countdown, the bar saying Apply is blocked instead of offering
// it, an apply the router refuses for one said once and not tried again,
// a clock time only where the router's clock is set, a label the router
// passes drawn as text within the row, and a router whose sewr predates
// them as before.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey, ANONYMOUS_SID, noticesAccess, PAGES, pageChecks, rebootNeeds, type Session, syncNeeds, Uci } from '@sewr/core';
import stringWidth from 'string-width';
import { board, uciRouter } from '../../core/test/router.ts';
import { Shell } from '../src/shell.tsx';
import { KEY, terminal } from './terminal.ts';

const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };

const rb = (o: Record<string, unknown> = {}) => ({
	tool: 'deploy', label: 'Deploy tool', id: 'run1', state: 'waiting', age: 5, remaining: 42, remaining_max: 900, blocks: true, configs: ['firewall', 'network'], ...o,
});

// a router whose session may do everything; external: what pending adds
// (null: none, as a router whose sewr predates them); staged: the host name
// staged before sign-in; notices: what sewr notices answers (by default the
// clock set, and external's list where there is one)
async function setup(external: Record<string, unknown> | null, { staged = false, notices }: { staged?: boolean; notices?: object } = {}) {
	const r = uciRouter(Date.now, { system: [{ '.anonymous': true, '.type': 'system', '.name': 'cfg01e48a', hostname: 'OpenWrt', zonename: 'UTC', timezone: 'GMT0' }] });
	for (const c of [...pageChecks(PAGES), ...rebootNeeds, ...syncNeeds, noticesAccess]) r.grants.add(accessKey(c));
	const said = notices ?? { clock_set: true, reboot_pending: false, ...(external?.external ? { external: external.external } : {}) };
	r.override = c => (c.object === 'system' && c.method === 'board' ? { result: [0, board] }
		: c.object === 'sewr' && c.method === 'notices' ? { result: [0, said] } : undefined);
	r.external = external;
	if (staged) await new Uci(r.ubus).set('system', 'cfg01e48a', { hostname: 'x' });
	// (r.calls: every call, as the fake router logs them)
	return r;
}

const shell = (r: Awaited<ReturnType<typeof setup>>, columns = 100) =>
	terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns, rows: 30 });

// the notice row: the row above the keys line (the last)
const rowOf = (f: string) => f.split('\n').at(-2) ?? '';

test('the notice line: the rollback with its countdown, counting down; no key to confirm or undo it', async () => {
	const r = await setup({ external: [rb()] });
	const t = shell(r, 140);
	try {
		let f = await t.until(/0:4\d {2}Deploy tool will roll back firewall and network unless it confirms\. sewr can't confirm or undo it\./);
		// the countdown first on the row
		assert.match(rowOf(f), /^ 0:4\d {2}Deploy tool will roll back/);
		const first = Number(/0:(\d\d) {2}Deploy/.exec(f)![1]);
		f = await t.until(g => { const m = /0:(\d\d) {2}Deploy/.exec(g); return !!m && Number(m[1]) < first; }, 2500);
		assert.doesNotMatch(f, /keep|undo now/i);
		// in the list too, whole
		await t.press('!');
		f = await t.until('enter do it');
		assert.match(f.replace(/\s+/g, ' '), /0:\d\d Deploy tool will roll back firewall and network unless it confirms\. sewr can't confirm or undo it\./);
	} finally {
		t.unmount();
	}
});

test('the bar: Apply blocked and by what, instead of offering it; a pressed a sends nothing', async () => {
	const r = await setup({ external: [rb()] }, { staged: true });
	r.externalBlocks = 'deploy';
	const t = shell(r);
	try {
		const f = await t.until('Applying is blocked');
		assert.match(f, /1 unapplied change/);
		assert.match(f, /Applying is blocked: Deploy tool's rollback is pending, which sewr can't confirm or undo\./);
		assert.match(f, /x revert… · L list/);
		assert.doesNotMatch(f, /a apply/);
		await t.press('a');
		await new Promise(res => setTimeout(res, 100));
		assert.equal(r.calls.filter(c => c === 'sewr.apply').length, 0);
	} finally {
		t.unmount();
	}
});

test('an apply refused for an outside tool (pending, then busy while one arms): said once, never tried again', async () => {
	for (const arming of [false, true]) {
		const r = await setup(null, { staged: true });
		const t = shell(r);
		try {
			await t.until(/a apply · x revert…/);
			// (nothing showed it yet: the tool came after sign-in)
			if (arming) r.externalArming = true;
			else r.externalBlocks = 'deploy';
			await t.press('a');
			const f = await t.until('Not applied');
			assert.match(f.replace(/\s+/g, ' '), arming
				? /Not applied: an outside tool has a rollback of its own pending, which sewr can't confirm or undo\. Try again once it has ended\./
				: /Not applied: an outside tool \(deploy\) has a rollback of its own pending, which sewr can't confirm or undo\. Try again once it has ended\./);
			await new Promise(res => setTimeout(res, 2500));
			assert.equal(r.calls.filter(c => c === 'sewr.apply').length, 1, `arming: ${arming}`);
			// the router asked once more, for what's there
			assert.ok(r.calls.filter(c => c === 'sewr.pending').length >= 2);
		} finally {
			t.unmount();
		}
	}
});

test('the deadline not known yet: by a clock time, this client\'s, whether or not the router\'s clock is set', async () => {
	const part = [rb({ remaining: undefined, after: 90, remaining_max: 600 })];
	for (const clockSet of [true, false]) {
		const r = await setup({ external: part }, { notices: { clock_set: clockSet, reboot_pending: false, external: part } });
		const t = shell(r, 200);
		try {
			// (in the list: an unset clock's own notice, newer, may hold the row)
			await t.until(/! \d/);
			await t.press('!');
			const f = (await t.until('after its apply finishes')).replace(/\s+/g, ' ');
			assert.match(f, /Deploy tool will roll back firewall and network 90 s after its apply finishes, by \d\d?:\d\d( [AP]M)? at the latest, unless it confirms\./);
		} finally {
			t.unmount();
		}
	}
});

test('a notice dismissed (d) goes with its run: the next run shows; and it keeps its place beside "can\'t reach the router"', async () => {
	// (another tool restoring keeps the asking fast throughout)
	const other = rb({ tool: 'other', label: undefined, id: 'o1', state: 'restoring', remaining: undefined, remaining_max: 20 });
	const r = await setup({ external: [rb({ remaining: 25 }), other] });
	const t = shell(r, 140);
	try {
		await t.until(/0:2\d {2}Deploy tool/);
		await t.press('!');
		await t.until('enter do it');
		// (the cursor on the first: the warning, Deploy tool's)
		await t.press('d', KEY.escape);
		await t.until(g => !g.includes('enter do it') && !/Deploy tool will/.test(g));
		await new Promise(res => setTimeout(res, 2500));
		assert.doesNotMatch(t.frame(), /Deploy tool will/);
		// the run ends; a new run of the same tool
		r.external = { external: [other] };
		await new Promise(res => setTimeout(res, 2500));
		r.external = { external: [rb({ id: 'run2', remaining: 25 }), other] };
		let f = await t.until(/0:2\d {2}Deploy tool will roll back/, 5000);
		assert.match(rowOf(f), /^ 0:\d\d {2}Deploy tool will roll back/);
		// the router unreachable: its notice is newer, so first; the countdown's raises keep their time
		r.down = true;
		f = await t.until(g => /Can't reach the router/.test(rowOf(g)), 20_000);
		await new Promise(res => setTimeout(res, 1500));
		assert.match(rowOf(t.frame()), /Can't reach the router/);
	} finally {
		r.down = false;
		t.unmount();
	}
});

test('the countdown leads the row, so a long label and many configs never cut it off at 80 columns', async () => {
	const label = '<b>界界&amp;</b>"\'%s{0}\\' + 'x'.repeat(18);
	const r = await setup({ external: [rb({ label, remaining: 3725, configs: ['firewall', 'network', 'dhcp', 'wireless', 'system', 'dropbear'] })] });
	const t = shell(r, 80);
	try {
		const f = await t.until(/^ 1:02:\d\d {2}/m);
		assert.ok(rowOf(f).startsWith(` 1:02:`), rowOf(f));
		assert.ok(rowOf(f).includes(label.slice(0, 10)), rowOf(f));
		assert.ok(stringWidth(rowOf(f)) <= 80);
	} finally {
		t.unmount();
	}
});

test('labels the router passes: drawn as text, the row cut at the width; more than shown counted; ended ones and failures', async () => {
	const label = '<b>界界&amp;</b>"\'%s{0}\\' + 'x'.repeat(18);
	const r = await setup({
		external: [rb({ label }), rb({ tool: 'b', label: undefined, state: 'failed', blocks: false, remaining: undefined }), rb({ tool: 'c', label: undefined, state: 'confirmed', blocks: false })],
		external_more: 9,
	});
	const t = shell(r, 80);
	try {
		await t.until(/^ b's rollback failed/m);
		await t.press('!');
		const f = await t.until('enter do it');
		const flat = f.replace(/\s+/g, ' ');
		assert.ok(flat.includes(`${label} will roll back firewall and network unless`), flat);
		assert.match(flat, /b's rollback failed: firewall and network may be half restored\. Check with the tool\./);
		assert.match(flat, /c kept its changes\./);
		assert.match(flat, /9 more outside rollbacks aren't listed\./);
		for (const l of f.split('\n')) assert.ok(stringWidth(l) <= 80, l);
		await t.press(KEY.escape);
		const g = await t.until(x => !x.includes('enter do it'));
		assert.ok(stringWidth(rowOf(g)) <= 80);
	} finally {
		t.unmount();
	}
});

test('a router whose sewr predates outside rollbacks: as before (Apply offered, no notice, pending asked no more than before)', async () => {
	const r = await setup(null, { staged: true });
	const t = shell(r);
	try {
		const f = await t.until(/a apply · x revert…/);
		assert.doesNotMatch(f, /outside|rollback|blocked/i);
		await new Promise(res => setTimeout(res, 300));
		// only the bar's own (sewr notices has no part: nothing more asked)
		assert.equal(r.calls.filter(c => c === 'sewr.pending').length, 1);
	} finally {
		t.unmount();
	}
});
