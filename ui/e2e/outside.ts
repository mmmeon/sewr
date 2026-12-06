// End-to-end check of outside tools' rollbacks in the web's bar
// (docs/external-tools.md, A, "Showing it") against the dev container, in
// a real browser driven by the agent-browser CLI, as smoke.ts:
//
//   ROUTER_SH='podman exec -i sewr-dev sh -c' pnpm e2e:outside
//
//   SEWR_URL      the router, default http://127.0.0.1:8188
//   SEWR_SHOTS    a directory for screenshots (none: none taken)
//   ROUTER_SH     needed: runs the helper (/usr/libexec/sewr/external-rollback)
//                 and flock on the router
//
// Dev container only (localhost and its board name: gate.ts). It signs in
// as root, stages a host name on System, then: arms a rollback with the
// helper and presses Apply (refused, naming the tool);
// the bar's line, Apply aria-disabled and described by the block, a click,
// Enter and Space on it applying nothing; waiting with a deadline (the countdown, going
// down), restoring, ended confirmed (Apply back); a failed run; a block
// arriving while Apply has focus (focus stays on it); the lock held
// (busy: refused, no name). It reads the status region's text as each
// first appears, and runs axe on the page when /www/axe/axe.min.js is
// there (web/dev/axe-check.js). It clicks only Sign in, Save, Apply, OK,
// Revert and Sign out (and presses Enter and Space on the blocked Apply),
// and at the end, or on Ctrl-C, removes its files and the lock
// holder, reverts what it staged and closes its browser session.

import { Ubus } from '../core/src/client.ts';
import { browserCheck, Interrupted } from './browser.ts';
import { devGate, shellGate } from './gate.ts';

const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
const sh = process.env.ROUTER_SH;
if (!sh) {
	console.error('e2e:outside: ROUTER_SH is needed (a shell command on the router)');
	process.exit(2);
}
const HELPER = '/usr/libexec/sewr/external-rollback';
const DIR = '/var/run/sewr/external';
const HOLD = '/tmp/sewr-e2e-outside.hold';

const b = browserCheck({
	name: 'e2e:outside', sh, shots: process.env.SEWR_SHOTS, onTimeoutMs: 30_000,
	clickable: ['Sign in', 'Save', 'Apply', 'OK', 'Revert', 'Sign out'],
	leftOver: 'check the router for e2e.json, the lock holder and the staged host name',
});
const { log, ok, fail, check, sleep, nap, on, ab, js, bar, said, waitFor, clickButton, fill, screenshot, axe } = b;
const phase = (): string => js(`return document.querySelector('section.changes')?.dataset.phase ?? ''`);
const BAR_HAS = (re: RegExp) => `return ${re}.test(document.querySelector('section.changes')?.textContent ?? '')`;
const APPLY = `[...document.querySelectorAll('section.changes button')].find(b => b.textContent.trim() === 'Apply')`;

async function main() {
	b.open(`${base}/ui/index.html`);
	await waitFor('the sign-in form', `return !!document.querySelector('main.login input[name=password]')`);
	fill('main.login input[name=username]', 'root');
	fill('main.login input[name=password]', '');
	clickButton('Sign in', 'main.login');
	await waitFor('the navigation', `return document.querySelectorAll('nav[aria-label=Pages] a').length > 0`);
	await nap(3000);
	check(said() === '', `the status regions are there and empty before anything: ${JSON.stringify(said())}`);
	check(js(`return document.querySelectorAll('p.sr-only[role=status]').length`) >= 3, 'the bar\'s status regions, the outside one included, are in the page from the start');

	log('stage a host name');
	js(`location.hash = '/system'; return 1;`);
	await waitFor('the System form', `return document.querySelector('form.settings') && !document.querySelector('main .loading')`);
	js(`const l = [...document.querySelectorAll('label')].find(l => l.firstChild?.textContent?.trim() === 'Host name');
		document.getElementById(l.htmlFor).setAttribute('data-e2e', 'host'); return 1;`);
	fill('[data-e2e="host"]', `sewr-e2e-outside-${process.pid}`);
	clickButton('Save', 'form.settings');
	await waitFor('one change staged', `return /(^|\\D)1 unapplied change(?!s)/.test(document.querySelector('section.changes')?.textContent ?? '') && ${APPLY} && !${APPLY}.disabled`);

	log('armed after the page loaded, then Apply: refused, naming the tool');
	on(`${HELPER} set e2e r1 armed --latest +600 --label 'E2E tool' --configs 'system network'`);
	clickButton('Apply', 'section.changes');
	await waitFor('the refusal', `return document.querySelector('section.changes')?.dataset.phase === 'failed'`);
	const refusal = bar();
	check(/Not applied: an outside tool \(e2e\) has a rollback of its own pending, which sewr can't confirm or undo\. Try again once it has ended\./.test(refusal), `the refusal says so: ${refusal}`);
	screenshot('refused-pending-external');
	await nap(5000);
	check(phase() === 'failed', 'still the refusal 5 s later (the bar\'s phase is still failed)');
	clickButton('OK', 'section.changes');

	log('armed: the line, Apply aria-disabled and described, a click applying nothing');
	await waitFor('the blocked Apply', `return ${APPLY}?.getAttribute('aria-disabled') === 'true'`, 30_000);
	const line = bar();
	check(/E2E tool will roll back system and network unless it confirms, by \d\d?:\d\d( [AP]M)? at the latest\. sewr can't confirm or undo it\./.test(line), `the armed line: ${line}`);
	const desc = js(`return document.getElementById(${APPLY}.getAttribute('aria-describedby'))?.textContent`);
	check(desc === 'Applying is blocked: E2E tool\'s rollback is pending, which sewr can\'t confirm or undo.', `Apply described by: ${desc}`);
	log(`  said: ${said()}`);
	screenshot('armed-blocked');
	axe('armed, Apply blocked');
	clickButton('Apply', 'section.changes');
	await nap(3000);
	check(phase() === 'idle' && /1 unapplied change/.test(bar()), `the blocked Apply applied nothing (phase ${phase()})`);
	// the keys too: Enter and Space on the focused button act as a click
	for (const key of ['Enter', 'Space']) {
		js(`${APPLY}.focus(); return 1;`);
		ab(['press', key]);
		await nap(3000);
		check(phase() === 'idle' && /1 unapplied change/.test(bar()), `${key} on the blocked Apply applied nothing (phase ${phase()})`);
	}
	check(on(`uci -q get system.@system[0].hostname`) !== `sewr-e2e-outside-${process.pid}`, 'the host name on the router unchanged');

	log('waiting with a deadline: the countdown');
	on(`${HELPER} set e2e r1 waiting --deadline +120 --latest +600`);
	const first = await waitFor<string>('the countdown', `return /in (\\d+:\\d\\d) unless/.exec(document.querySelector('section.changes')?.textContent ?? '')?.[1]`, 30_000);
	log(`  said: ${said()}`);
	await nap(3000);
	const later = /in (\d+:\d\d) unless/.exec(bar())?.[1];
	const secs = (t?: string) => (t ? t.split(':').reduce((a, x) => a * 60 + Number(x), 0) : NaN);
	check(secs(later) < secs(first) && secs(first) <= 120, `counting down: ${first} then ${later}`);
	screenshot('waiting-countdown');

	log('restoring');
	on(`${HELPER} set e2e r1 restoring`);
	await waitFor('restoring', BAR_HAS(/E2E tool is rolling back system and network\./), 30_000);
	ok('E2E tool is rolling back system and network.');
	screenshot('restoring');

	log('ended: confirmed, Apply back');
	on(`${HELPER} end e2e r1 confirmed`);
	await waitFor('the end', BAR_HAS(/E2E tool kept its changes\./), 30_000);
	await waitFor('Apply back', `return ${APPLY} && !${APPLY}.hasAttribute('aria-disabled')`);
	ok('E2E tool kept its changes; Apply offered again');
	screenshot('confirmed');

	log('a failed run (learnt from the minute\'s notices)');
	on(`${HELPER} set e2e r2 armed --latest +600 --label 'E2E tool' --configs 'system'; ${HELPER} end e2e r2 failed`);
	await waitFor('the failure', BAR_HAS(/E2E tool's rollback failed: system may be half restored\. Check with the tool\./), 90_000);
	ok('E2E tool\'s rollback failed: system may be half restored. Check with the tool.');
	log(`  said: ${said()}`);
	screenshot('failed');
	on(`rm -f ${DIR}/e2e.json`);
	await waitFor('the failure gone', `return !/rollback failed/.test(document.querySelector('section.changes')?.textContent ?? '')`, 90_000);

	log('a block arriving while Apply has focus');
	js(`${APPLY}.focus(); return 1;`);
	on(`${HELPER} set e2e r3 armed --latest +600 --label 'E2E tool' --configs 'system'`);
	await waitFor('the blocked Apply', `return ${APPLY}?.getAttribute('aria-disabled') === 'true'`, 90_000);
	const focus = js(`const a = document.activeElement; return a === ${APPLY} ? 'Apply (aria-disabled)' : a?.tagName + ' ' + (a?.textContent ?? '').trim().slice(0, 40)`);
	check(focus === 'Apply (aria-disabled)', `focus when the block came: ${focus}`);
	log(`  said: ${said()}`);
	screenshot('blocked-with-focus');
	on(`${HELPER} end e2e r3 cleared; rm -f ${DIR}/e2e.json`);
	await waitFor('Apply back', `return ${APPLY} && !${APPLY}.hasAttribute('aria-disabled')`, 30_000);

	log('the lock held: busy, refused, no name');
	// (setsid makes flock a process group of its own, with the sleep it
	// runs: cleanup kills the group, as the sleep alone would keep the lock)
	on(`setsid flock -x ${DIR}/.lock sleep 20 >/dev/null 2>&1 < /dev/null & echo $! > ${HOLD}`);
	await nap(500);
	clickButton('Apply', 'section.changes');
	await waitFor('the refusal', `return document.querySelector('section.changes')?.dataset.phase === 'failed'`);
	const busy = bar();
	check(/Not applied: an outside tool has a rollback of its own pending, which sewr can't confirm or undo\. Try again once it has ended\./.test(busy), `busy: ${busy}`);
	screenshot('refused-busy-external');
	await nap(4000);
	check(phase() === 'failed', 'still the refusal 4 s later (the bar\'s phase is still failed)');
	clickButton('OK', 'section.changes');
}

{
	const gate = await devGate(base, false, async () => {
		const u = new Ubus({ url: `${base}/ubus` });
		await u.login('root', '');
		return u;
	});
	await gate.ubus?.logout().catch(() => {});
	if (gate.refuse) {
		console.error(`e2e:outside: ${gate.refuse}: dev container only`);
		process.exit(2);
	}
	// the shell writes to the router too: it must be that one, the dev container
	const wrongShell = shellGate(sh.split(' ').filter(Boolean), gate.board?.hostname);
	if (wrongShell) {
		console.error(`e2e:outside: ${wrongShell}`);
		process.exit(2);
	}
}
try {
	await main();
} catch (e) {
	// interrupted: also a step that failed because of it
	if (e instanceof Interrupted || b.interrupted()) log(`  stopped (interrupted)${e instanceof Interrupted ? '' : `: ${(e as Error).message}`}`);
	else fail((e as Error).message);
} finally {
	try {
		// the holder's whole process group (flock and its sleep), then wait for the lock to be free
		const free = on(`[ ! -f ${HOLD} ] || kill -TERM -- -$(cat ${HOLD}) 2>/dev/null; rm -f ${HOLD} ${DIR}/e2e.json;
			i=0; while ! flock -n -x ${DIR}/.lock true && [ $i -lt 10 ]; do i=$((i+1)); sleep 1; done;
			flock -n -x ${DIR}/.lock true && echo free || echo held`);
		if (free !== 'free') console.error(`e2e:outside: the lock ${DIR}/.lock is still held on the router`);
	} catch {}
	if (b.opened()) {
		try {
			js(`const r = [...document.querySelectorAll('section.changes button')].find(b => b.textContent.trim() === 'Revert'); r?.click(); return 1;`);
			await sleep(1500);
			clickButton('Sign out', 'header');
		} catch {}
		b.closeBrowser();
	}
}
b.finish();
