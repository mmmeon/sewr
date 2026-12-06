// The Backup page's packages' list, reinstall offer and files outside /etc,
// in a real browser against the dev container (e2e/backup-fixture.ts puts
// what it needs there):
//
//   pnpm e2e:backup
//   SEWR_URL=http://127.0.0.1:8188 ROUTER_SH='podman exec -i sewr-dev sh -c' node e2e/backup.ts
//
// A backup made with the installed packages' list (sysupgrade -k: the
// download says it has it). Then a list
// naming packages the router doesn't have: the two added after the image
// offered ticked, the image's own unticked, the one installed not
// offered; Install ticked… asked (focus on its Cancel), a tick changed
// under the question taking it back; simulated (Simulate only): the job
// on the card, focus back on Install ticked…, nothing installed; Forget
// this list asked, then the list gone from the router and the card with
// it (focus on the page). An
// archive with a file outside /etc nothing covers: the check lists it
// (not on the router now), the restore's question names it, and is
// cancelled: nothing is restored. No raw flash section (the container
// has no /proc/mtd).
//
// At the end, passed, failed or interrupted (Ctrl-C or SIGTERM: it stops
// at the next wait; a second quits at once, without cleaning up), it
// closes its browser session and puts the router back: the list as it
// was, the package job files as they were, the backup plugin's uploads
// and backups the run left removed. localhost and the dev container only.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isLocal, routerShell, shellGate } from './gate.ts';
import { backupFiles, LIST, LIST_TEXT, listText, OFFERED, OUTSIDE_PATH, outsideArchive, putBackupFixture, removeBackupFixture } from './backup-fixture.ts';
import { installed } from './package-fixture.ts';

const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
if (!isLocal(base)) throw new Error(`${base} isn't localhost`);
const session = `sewr-e2e-backup-${process.pid}`;
const routerSh = routerShell();
const wrongShell = shellGate(routerSh);
if (wrongShell) throw new Error(wrongShell);
const router = (cmd: string, input?: string) => execFileSync(routerSh[0], [...routerSh.slice(1), cmd], { encoding: 'utf8', input });
const tmp = mkdtempSync(join(tmpdir(), 'sewr-e2e-backup-'));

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
			console.error('e2e: quitting without cleaning up: check /etc/backup/installed_packages.txt, /var/run/rpcd/sewr-backup and /var/run/rpcd/sewr-packages (/tmp/sewr-e2e-backup has what was there)');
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
	js(`location.hash = '#/backup'; return true`);
	await waitFor('the Backup page', `return !!${CARD('Download a backup')}`);
}

async function main() {
	putBackupFixture(router);
	ab(['open', `${base}/ui/`]);
	await waitFor('the sign-in', `return !!document.querySelector('input[type=password]') || !!document.querySelector('nav')`);
	if (js(`return !!document.querySelector('input[type=password]')`)) {
		js(`const u = document.querySelector('form input:not([type=password])'); u.value = 'root'; u.dispatchEvent(new Event('input', { bubbles: true })); return true`);
		js(`document.querySelector('form').requestSubmit(); return true`);
	}
	await waitFor('the shell', `return !!document.querySelector('nav')`);
	await open();

	// --- a backup with the installed packages' list
	tick('Include the package list');
	await click('Download backup', byText('Download backup'));
	await see('It has the list of installed packages', 60_000);

	// --- the list a restore leaves: what it has and the router doesn't, offered
	router(`cat > ${LIST}`, LIST_TEXT);
	await open();
	await see('Packages from the backup');
	await see('has 3 packages the router doesn\'t have');
	expect('the added ones ticked', OFFERED.map(ticked), [true, true]);
	expect('the image\'s own unticked', ticked('sewr-e2e-rom'), false);
	expect('the installed one not offered', !!js(`return !!${checkbox('dropbear')}`), false);
	tick('Simulate only');
	await click('Install ticked…', byText('Install ticked…'));
	await see('Simulate installing 2 packages now?');
	await waitFor('focus on the question\'s Cancel', `return document.activeElement?.textContent === 'Cancel' && !!document.activeElement.closest('.confirm')`);
	ok('asked: focus on the question\'s Cancel');
	// a tick changed under the question takes it back
	tick('sewr-e2e-rom');
	await waitFor('the question gone with the tick', `return !document.querySelector('.confirm')`);
	ok('a tick changed under the question takes it back');
	tick('sewr-e2e-rom');
	await click('Install ticked…', byText('Install ticked…'));
	await confirmClick('Simulate installing 2 packages', byText('Simulate installing 2 packages'), 'document.querySelector(".confirm")');
	await waitFor('the job on the card, ended', `const c = ${CARD('Packages from the backup')}; return c?.querySelector('#package-job') && /sewr-e2e-added-a and sewr-e2e-added-b/.test(c.innerText) && !c.querySelector('#package-job .spinner')`, 90_000);
	ok('the simulation\'s job shown on the card');
	await waitFor('focus back on Install ticked…', `return document.activeElement?.textContent === 'Install ticked…'`);
	ok('focus back on Install ticked…, not the page');
	expect('simulated: nothing installed', OFFERED.map(n => installed(router, n)), [false, false]);
	// forgotten: asked first, then the list gone from the router, the card with it, focus on the page
	await click('Forget this list…', byText('Forget this list…'));
	await see('Forget the list of installed packages?');
	await confirmClick('Forget the list', byText('Forget the list'), 'document.querySelector(".confirm")');
	await waitFor('the card gone', `return !${CARD('Packages from the backup')}`);
	expect('forgotten: the list on the router', listText(router), 'none\n');
	await waitFor('focus on the page', `return document.activeElement === document.querySelector('main')`);
	ok('the card gone with the list, focus on the page, not the body');

	// --- a file outside /etc nothing covers: listed in the check, named in the question, cancelled
	const before = backupFiles(router).length;
	ab(['upload', 'input[type=file]', outsideArchive(tmp)]);
	await click('Upload and check', byText('Upload and check'));
	await see('outside /etc and not in Files kept (listed below)', 30_000);
	await see(`/${OUTSIDE_PATH} not on the router now`);
	await click('Restore and restart…', byText('Restore and restart…'));
	await see(`Outside /etc, not in Files kept: /${OUTSIDE_PATH}.`);
	await click('the question\'s Cancel', byText('Cancel'), 'document.querySelector(".confirm")');
	await waitFor('the question gone', `return !document.querySelector('.confirm')`);
	ok('the restore\'s question names it; cancelled, nothing restored');
	expect('the upload on the router', backupFiles(router).length > before, true);

	// --- no /proc/mtd here: no raw flash section
	expect('a raw flash section', !!js(`return !!${CARD('Raw flash (for professionals)')}`), false);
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
		if (removeBackupFixture(router)) console.log(`put back ${LIST}`);
		for (const name of OFFERED) if (installed(router, name)) {
			failed = true;
			console.log(`FAIL ${name} is installed: remove it (apk del ${name})`);
		}
	} catch (e) {
		failed = true;
		console.log(`FAIL putting the router back: ${(e as Error).message}`);
	}
}
if (!failed) console.log('all good');
process.exit(interrupted ? 130 : failed ? 1 : 0);
