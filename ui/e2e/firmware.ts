// The Firmware page's options in a real browser against the dev container
// (e2e/firmware-fixture.ts puts what it needs there), stopping at every
// question and never flashing:
//
//   node e2e/firmware.ts
//   SEWR_URL=http://127.0.0.1:8188 ROUTER_SH='podman exec -i sewr-dev sh -c' node e2e/firmware.ts
//
// owut's check saying a newer release is blocked by a package with no
// build: typed under Packages to remove, the release offered; with a
// package to add and a root size, Upgrade to… asked (focus on its
// Cancel), the options named; the root size edited under the question
// takes it back; cancelled: no job started. An image the router's check
// fails (forced, asked first): keep with the packages' list and without
// unchanged files, Upgrade… asked naming -k and -u, unticking -u under it
// takes it back. Instead of keep, another router's settings backup
// uploaded and checked: its file outside /etc listed, its device and LAN
// address said, the warning said strongly; the question says them too;
// a wrong name typed leaves Flash and restart disabled; cancelled. The
// router's name is never typed: nothing here can flash. Then both
// uploads removed from the page, and the router not upgrading.
//
// At the end, passed, failed or interrupted (Ctrl-C or SIGTERM: it stops
// at the next wait; a second quits at once, without cleaning up), it
// closes its browser session and puts the router back: owut's check file
// and setting as they were, the firmware plugin's uploads the run left
// removed. localhost and the dev container only.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isLocal, routerShell, shellGate } from './gate.ts';
import { BACKUP_LAN, BACKUP_OUTSIDE, firmwareUploads, junkImage, MISSING, NEWEST, otherBackup, putFirmwareFixture, removeFirmwareFixture, upgrading } from './firmware-fixture.ts';
import { lastJob } from './package-fixture.ts';

const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
if (!isLocal(base)) throw new Error(`${base} isn't localhost`);
const session = `sewr-e2e-firmware-${process.pid}`;
const routerSh = routerShell();
const wrongShell = shellGate(routerSh);
if (wrongShell) throw new Error(wrongShell);
const router = (cmd: string, input?: string) => execFileSync(routerSh[0], [...routerSh.slice(1), cmd], { encoding: 'utf8', input });
const tmp = mkdtempSync(join(tmpdir(), 'sewr-e2e-firmware-'));

// --- stopping: the first signal stops at the next wait (the clean-up
// still runs), a second quits at once

class Interrupted extends Error {}
let interrupted = 0;
const stopIfInterrupted = () => {
	if (interrupted) throw new Interrupted('interrupted');
};

let opened = false;
function ab(a: string[]): any {
	opened = true;
	const r = JSON.parse(execFileSync('setsid', ['--wait', 'agent-browser', '--session', session, '--json', ...a], { encoding: 'utf8', timeout: 60_000 }));
	if (r.success === false) throw new Error(`agent-browser ${a[0]}: ${r.error}`);
	return r.data;
}
function closeBrowser() {
	if (!opened) return;
	opened = false;
	try {
		execFileSync('setsid', ['--wait', 'agent-browser', '--session', session, 'close'], { stdio: 'ignore', timeout: 30_000 });
	} catch { /* gone already */ }
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
	process.on(sig, () => {
		if (++interrupted > 1) {
			console.error('e2e: quitting without cleaning up: check /var/run/sewr-owut.json, attendedsysupgrade.client.login_check_for_upgrades and /var/run/rpcd/sewr-firmware (/tmp/sewr-e2e-firmware has what was there)');
			closeBrowser();
			process.exit(130);
		}
		console.error(`e2e: ${sig}: stopping, then cleaning up (${sig} again to quit at once)`);
	});
}

const js = (expr: string): any => ab(['eval', `(() => { ${expr} })()`]).result;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const mainText = () => String(js('return document.body.innerText')).replace(/\s+/g, ' ');
async function waitFor(what: string, expr: string, ms = 15_000) {
	for (const end = Date.now() + ms; ;) {
		stopIfInterrupted();
		const v = js(expr);
		if (v) return v;
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}; page: ${mainText().slice(-1500)}`);
		await sleep(250);
	}
}
const ok = (what: string) => console.log(`ok   ${what}`);
const has = (t: string) => `return document.body.innerText.includes(${JSON.stringify(t)})`;
const see = async (t: string, ms?: number) => {
	await waitFor(`“${t}”`, has(t), ms);
	ok(`shows “${t}”`);
};
// an enabled button matching cond (b: the button) in scope, focused and clicked (as a click would)
const click = async (what: string, cond: string, scope = 'document') => {
	const find = `[...${scope}.querySelectorAll('button')].find(b => ${cond} && !b.disabled)`;
	await waitFor(what, `return !!${find}`);
	js(`const b = ${find}; b.focus(); b.click(); return true`);
};
// a confirmation's button: clicked once it has been up a moment (a click
// right after it showed isn't taken: ConfirmGuard)
const confirmClick = async (what: string, cond: string, scope: string) => {
	await waitFor(what, `return !!${scope}`);
	await sleep(800);
	await click(what, cond, scope);
};
const byText = (t: string) => `b.textContent.trim() === ${JSON.stringify(t)}`;
function expect(what: string, got: unknown, want: unknown) {
	if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
	ok(`${what}: ${JSON.stringify(got)}`);
}


const checkbox = (label: string) => `[...document.querySelectorAll('label')].find(l => l.textContent.includes(${JSON.stringify(label)}))?.querySelector('input')`;
const tick = (label: string) => js(`const i = ${checkbox(label)}; i.focus(); i.click(); return true`);
const ticked = (label: string): boolean => js(`return !!${checkbox(label)}?.checked`);
const CARD = (title: string) => `[...document.querySelectorAll('section.card')].find(s => s.querySelector('h2')?.textContent === ${JSON.stringify(title)})`;

async function open() {
	js(`location.hash = '#/overview'; return true`);
	await sleep(300);
	js(`location.hash = '#/firmware'; return true`);
	await waitFor('the Firmware page', `return !!${CARD('Upgrade')}`);
}

const OWUT = 'document.querySelector("#owut-upgrade")';
// a text input by its label, typed into as a user would (its input event)
const type = (label: string, value: string) => js(`const l = [...document.querySelectorAll('label')].find(l => l.textContent.trim() === ${JSON.stringify(label)}); const i = document.getElementById(l.htmlFor); i.focus(); i.value = ${JSON.stringify(value)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true`);
const confirmText = (scope: string) => String(js(`return ${scope}?.querySelector('.confirm')?.innerText ?? ''`)).replace(/\s+/g, ' ');

async function main() {
	putFirmwareFixture(router);
	const job = lastJob(router);
	const uploadsBefore = firmwareUploads(router);
	ab(['open', `${base}/ui/`]);
	await waitFor('the sign-in', `return !!document.querySelector('input[type=password]') || !!document.querySelector('nav')`);
	if (js(`return !!document.querySelector('input[type=password]')`)) {
		js(`const u = document.querySelector('form input:not([type=password])'); u.value = 'root'; u.dispatchEvent(new Event('input', { bubbles: true })); return true`);
		js(`document.querySelector('form').requestSubmit(); return true`);
	}
	await waitFor('the shell', `return !!document.querySelector('nav')`);
	await open();

	// --- owut: the release blocked, the package to remove unblocks it; asked with the options
	await see(`${NEWEST} is available, but owut's checks would block the upgrade`);
	await see('Or leave it out of the new image');
	expect('Upgrade to… while blocked', !!js(`return [...${OWUT}.querySelectorAll('button')].some(b => b.textContent.startsWith('Upgrade to'))`), false);
	type('Packages to remove', MISSING);
	type('Packages to add', 'tcpdump');
	type('Root size (MB)', '512');
	await click(`Upgrade to ${NEWEST}…`, byText(`Upgrade to ${NEWEST}…`), OWUT);
	await waitFor('the owut question', `return !!${OWUT}.querySelector('.confirm')`);
	const oq = confirmText(OWUT);
	expect('the question names the options', [`Added to it: tcpdump.`, `Left out of it: ${MISSING}.`, 'Its root is 512 MB.'].every(t => oq.includes(t)), true);
	await waitFor('focus on the question\'s Cancel', `return document.activeElement?.textContent === 'Cancel' && !!document.activeElement.closest('.confirm')`);
	ok('asked: focus on the question\'s Cancel');
	type('Root size (MB)', '600');
	await waitFor('the question gone with the edit', `return !${OWUT}.querySelector('.confirm')`);
	ok('the root size edited under the question takes it back');
	await click(`Upgrade to ${NEWEST}…`, byText(`Upgrade to ${NEWEST}…`), OWUT);
	await click('the question\'s Cancel', byText('Cancel'), `${OWUT}.querySelector('.confirm')`);
	await waitFor('focus back on Upgrade to…', `return document.activeElement?.textContent === 'Upgrade to ${NEWEST}…'`);
	ok('cancelled: focus back on Upgrade to…');
	expect('cancelled: the router\'s last job', lastJob(router), job);

	// --- an image the check fails: forced, keep with -k and without -u
	const card = CARD('Upgrade');
	ab(['upload', 'input[type=file][accept^=".bin"]', junkImage(tmp)]);
	await click('Upload and check', byText('Upload and check'), card);
	await see('it failed the router\'s checks', 30_000);
	await click('Force…', byText('Force…'), card);
	await confirmClick('Allow force', byText('Allow force'), `${card}.querySelector('.confirm')`);
	await see('Force is on');
	tick('Include the package list');
	tick('Skip unchanged files');
	await click('Upgrade…', byText('Upgrade…'), card);
	await waitFor('the flash question', `return !!${card}.querySelector('.confirm')`);
	expect('the question names -k and -u', /goes with them \(sysupgrade -k\).*left out \(sysupgrade -u\)/.test(confirmText(card)), true);
	tick('Skip unchanged files');
	await waitFor('the question gone with the tick', `return !${card}.querySelector('.confirm')`);
	ok('unticking -u under the question takes it back');

	// --- instead of keep: another router's settings backup
	tick('Use a settings backup');
	expect('keep unticked with it', ticked('Keep settings'), false);
	await see('Upload and check the settings backup first');
	await see('The new firmware starts with the backup\'s settings as they are');
	ab(['upload', 'input[type=file][accept^=".tar"]', otherBackup(tmp)]);
	await click('the settings backup\'s Upload and check', byText('Upload and check'), `${card}.querySelector('[role=group]')`);
	await see('backup-sewr-e2e-other.tar.gz', 30_000);
	await see(`/${BACKUP_OUTSIDE} not on the router now`);
	await see('Its network settings use sewr-e2e-eth9');
	await see(`The router comes back at ${BACKUP_LAN}`);
	await click('Upgrade…', byText('Upgrade…'), card);
	await waitFor('the flash question', `return !!${card}.querySelector('.confirm')`);
	const fq = confirmText(card);
	expect('the question: the backup, its file outside /etc, the warning', [`replaced by those in backup-sewr-e2e-other.tar.gz`, `/${BACKUP_OUTSIDE}`, 'nothing adapted to this router'].every(t => fq.includes(t)), true);
	expect('the warning said strongly', !!js(`return [...${card}.querySelectorAll('.confirm strong')].some(s => s.textContent.includes('nothing adapted to this router'))`), true);
	// a wrong name: Flash and restart stays disabled (the right one is never typed here)
	js(`const i = ${card}.querySelector('.confirm input'); i.focus(); i.value = 'not-this-router'; i.dispatchEvent(new Event('input', { bubbles: true })); return true`);
	expect('Flash and restart with another name', !!js(`return [...${card}.querySelectorAll('.confirm button')].find(b => b.textContent === 'Flash and restart')?.disabled`), true);
	await click('the question\'s Cancel', byText('Cancel'), `${card}.querySelector('.confirm')`);
	await waitFor('the question gone', `return !${card}.querySelector('.confirm')`);
	expect('cancelled: upgrading', upgrading(router), 'false');

	// --- both removed from the page
	await click('Remove the settings backup', byText('Remove the settings backup'), card);
	await click('Remove the image', byText('Remove the image'), card);
	await waitFor('the image gone', `return !${card}.innerText.includes('SHA-256')`);
	await sleep(500);
	expect('the uploads on the router', firmwareUploads(router), uploadsBefore);
}

let failed = false;
try {
	await main();
} catch (e) {
	failed = true;
	console.log(e instanceof Interrupted ? 'stopped (interrupted)' : `FAIL ${(e as Error).message}`);
} finally {
	closeBrowser();
	rmSync(tmp, { recursive: true, force: true });
	try {
		removeFirmwareFixture(router);
		if (upgrading(router) !== 'false') {
			failed = true;
			console.log('FAIL the router says it is upgrading');
		}
	} catch (e) {
		failed = true;
		console.log(`FAIL putting the router back: ${(e as Error).message}`);
	}
}
if (!failed) console.log('all good');
process.exit(interrupted ? 130 : failed ? 1 : 0);
