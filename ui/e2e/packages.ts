// Packages' install from a URL and with LuCI's translations, in a real
// browser against the dev container (e2e/package-fixture.ts puts what it
// needs there):
//
//   pnpm e2e:packages
//   SEWR_URL=http://127.0.0.1:8188 ROUTER_SH='podman exec -i sewr-dev sh -c' node e2e/packages.ts
//
// A URL the router refuses said in the field; an http URL asked first, a
// submit while asked (Enter in the field) starting nothing, an edit taking
// the question back; its yes downloading the file from the router's own
// uhttpd (a job in the job panel), checked as an upload (not a package:
// nothing to install), its upload removed (no file left on the router).
// A download that runs (a CGI script that only waits): focus on its Stop…
// (the field it came from disabled), Upload and check disabled meanwhile
// with the reason (the router's own refusal is packages.sh's), then the
// download stopped. luci-app-firewall's
// install asked with its German translation ticked (luci.main.lang de),
// focus on the question's Cancel and back on Install… when it's cancelled,
// then simulated (Simulate only): the job installs nothing, and neither
// package is installed after.
//
// At the end, passed, failed or interrupted (Ctrl-C or SIGTERM: it stops
// at the next wait; a second quits at once, without cleaning up), it
// closes its browser session and removes the fixture (the files, the
// waiting download, the plugin's job files and uploads as they were
// before the run, /etc/config/luci as it was). localhost and the dev
// container only.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isLocal, routerShell, shellGate } from './gate.ts';
import { FETCH_URL, installed, lastJob, luciConfig, putPackageFixture, removePackageFixture, SLOW_URL, uploadFiles } from './package-fixture.ts';

const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
if (!isLocal(base)) throw new Error(`${base} isn't localhost`);
const session = `sewr-e2e-packages-${process.pid}`;
const routerSh = routerShell();
const wrongShell = shellGate(routerSh);
if (wrongShell) throw new Error(wrongShell);
const router = (cmd: string, input?: string) => execFileSync(routerSh[0], [...routerSh.slice(1), cmd], { encoding: 'utf8', input });
const tmp = mkdtempSync(join(tmpdir(), 'sewr-e2e-packages-'));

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
			console.error('e2e: quitting without cleaning up: check /www/sewr-e2e-fetch, /www/cgi-bin/sewr-e2e-slow and /etc/config/luci');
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
const URL_INPUT = `document.querySelector('input[name=url]')`;
const typeUrl = (v: string) => js(`const i = ${URL_INPUT}; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true`);
function expect(what: string, got: unknown, want: unknown) {
	if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
	ok(`${what}: ${JSON.stringify(got)}`);
}

const luciBefore = luciConfig(router);

async function main() {
	putPackageFixture(router, luciBefore);
	ab(['open', `${base}/ui/`]);
	await waitFor('the sign-in', `return !!document.querySelector('input[type=password]') || !!document.querySelector('nav')`);
	if (js(`return !!document.querySelector('input[type=password]')`)) {
		js(`const u = document.querySelector('form input:not([type=password])'); u.value = 'root'; u.dispatchEvent(new Event('input', { bubbles: true })); return true`);
		js(`document.querySelector('form').requestSubmit(); return true`);
	}
	await waitFor('the shell', `return !!document.querySelector('nav')`);
	js(`location.hash = '#/packages?tab=install'; return true`);
	await waitFor('the URL field', `return !!${URL_INPUT}`);

	// --- a URL the router refuses: said in the field once left
	typeUrl('ftp://127.0.0.1/x.apk');
	js(`${URL_INPUT}.dispatchEvent(new Event('blur')); ${URL_INPUT}.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); return true`);
	await see('A URL starting with https:// (or http://), without a #fragment');

	// --- http: asked first; Enter while asked starts nothing; an edit takes it back
	const before = lastJob(router);
	typeUrl(FETCH_URL);
	js(`${URL_INPUT}.form.requestSubmit(); return true`);
	await see('Download over http now?');
	js(`${URL_INPUT}.form.requestSubmit(); return true`);
	await sleep(1500);
	expect('a submit while asked: the router\'s last job', lastJob(router), before);
	typeUrl(`${FETCH_URL}?x`);
	await waitFor('the question gone with the edit', `return !document.body.innerText.includes('Download over http now?')`);
	ok('an edit under the question takes it back');
	typeUrl(FETCH_URL);
	await click('Download and check…', byText('Download and check…'));
	await see('Download over http now?');
	await confirmClick('Download over http', byText('Download over http'), 'document.querySelector(".confirm")');
	await see('x.apk: apk doesn\'t read it as a package', 30_000);
	await see('Downloaded from');
	expect('downloaded: the upload\'s files on the router', uploadFiles(router).length, 1);
	await click('Remove the upload', byText('Remove the upload'));
	await waitFor('the check gone', `return !document.body.innerText.includes('Downloaded from')`);
	expect('removed: the upload\'s files on the router', uploadFiles(router).length, 0);

	// --- a download that runs: focus off the disabled field, onto its Stop;
	// Upload and check disabled meanwhile, saying why
	typeUrl(SLOW_URL);
	await click('Download and check…', byText('Download and check…'));
	await confirmClick('Download over http', byText('Download over http'), 'document.querySelector(".confirm")');
	await see('The router downloads it as the action above shows, then checks it.');
	await waitFor('focus on the download\'s Stop', `return document.activeElement?.hasAttribute('data-stop')`);
	ok('the download started: focus on its Stop…, not the page');
	const file = join(tmp, 'x.apk');
	writeFileSync(file, 'abcd');
	ab(['upload', 'input[type=file]', file]);
	await waitFor('Upload and check disabled, saying why', `const b = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Upload and check'); return b?.disabled && document.getElementById(b.getAttribute('aria-describedby'))?.textContent.includes('A download is running: wait for it to end, or stop it, then upload')`);
	ok('Upload and check disabled while the download runs, saying why');
	await click('Stop…', byText('Stop…'), 'document.getElementById("package-job")');
	await confirmClick('Stop the download', byText('Stop the download'), 'document.querySelector("#package-job .confirm")');
	await see('Stopped downloading sewr-e2e-slow', 20_000);
	expect('stopped: the upload\'s files on the router', uploadFiles(router).length, 0);

	// --- luci-app-firewall: asked with its translation ticked, simulated
	js(`const s = [...document.querySelectorAll('label')].find(l => l.textContent.includes('Simulate only')).querySelector('input'); if (!s.checked) s.click(); return true`);
	js(`const i = document.querySelector('form.package-search input'); i.value = 'luci-app-firewall'; i.dispatchEvent(new Event('input', { bubbles: true })); return true`);
	await click('Search', `b.type === 'submit'`, 'document.querySelector("form.package-search")');
	await click('Install luci-app-firewall', `b.getAttribute('aria-label') === 'Install luci-app-firewall'`);
	await waitFor('the install\'s question', `return !!document.querySelector('.confirm') && !document.querySelector('.confirm').innerText.includes('Looking for its translations')`);
	const asked = js(`return document.querySelector('.confirm').innerText`);
	if (!/With its translation\s+luci-i18n-firewall-de/.test(String(asked))) throw new Error(`the install's question: ${JSON.stringify(asked)}`);
	ok('asked: with its translation, luci-i18n-firewall-de');
	await waitFor('the translation ticked', `return [...document.querySelectorAll('.confirm label')].find(l => l.textContent.includes('With its translation'))?.querySelector('input').checked`);
	await waitFor('focus on the question\'s Cancel', `return document.activeElement?.textContent === 'Cancel' && !!document.activeElement.closest('.confirm')`);
	ok('the translation ticked by default, focus on the question\'s Cancel');
	await click('the question\'s Cancel', byText('Cancel'), 'document.querySelector(".confirm")');
	await waitFor('focus back on Install…', `return !document.querySelector('.confirm') && document.activeElement?.getAttribute('aria-label') === 'Install luci-app-firewall'`);
	ok('cancelled: focus back on Install…');
	await click('Install luci-app-firewall', `b.getAttribute('aria-label') === 'Install luci-app-firewall'`);
	await confirmClick('Simulate installing luci-app-firewall and its translation', byText('Simulate installing luci-app-firewall and its translation'), 'document.querySelector(".confirm")');
	await see('Simulated installing luci-app-firewall and luci-i18n-firewall-de', 90_000);
	expect('simulated: luci-app-firewall installed', installed(router, 'luci-app-firewall'), false);
	expect('simulated: luci-i18n-firewall-de installed', installed(router, 'luci-i18n-firewall-de'), false);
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
		if (removePackageFixture(router, luciBefore)) console.log('put back /etc/config/luci');
		for (const name of ['luci-app-firewall', 'luci-i18n-firewall-de']) if (installed(router, name)) {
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
