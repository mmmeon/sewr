// Startup's start order in a real browser, against the dev container: a
// test init script put in /etc/init.d (enabled, e2e/startup-script.ts),
// its order changed on the page (its START= line and S## link moved,
// checked through ROUTER_SH), then set back to the package's (the script
// byte for byte as it was); network's order changed, Save asked first, and
// a submit while asked (Enter in the field) sending nothing, an edit
// taking the question back, the form cancelled (focus back on its Change
// order):
//
//   pnpm e2e:startup
//   SEWR_URL=http://127.0.0.1:8188 ROUTER_SH='podman exec -i sewr-dev sh -c' node e2e/startup.ts
//
// At the end, passed, failed or interrupted (Ctrl-C or SIGTERM: it stops
// at the next wait; a second quits at once, without cleaning up), it
// closes its browser session, disables and removes the script and its
// links, and puts the order's record (/etc/sewr/startup-order.json) back
// as it was (removed if it wasn't there). localhost and the dev
// container only.

import { execFileSync } from 'node:child_process';
import { isLocal, routerShell, shellGate } from './gate.ts';
import { ORDER_RECORD, orderRecord, putTestScript, removeTestScript, TEST_SCRIPT, TEST_TEXT, testLinks, testScriptText, testStartLine } from './startup-script.ts';

const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
if (!isLocal(base)) throw new Error(`${base} isn't localhost`);
const session = `sewr-e2e-startup-${process.pid}`;
const routerSh = routerShell();
const wrongShell = shellGate(routerSh);
if (wrongShell) throw new Error(wrongShell);
const router = (cmd: string, input?: string) => execFileSync(routerSh[0], [...routerSh.slice(1), cmd], { encoding: 'utf8', input });

// --- stopping: the first signal stops at the next wait (the clean-up
// still runs), a second quits at once

class Interrupted extends Error {}
let interrupted = 0;
const stopIfInterrupted = () => {
	if (interrupted) throw new Interrupted('interrupted');
};

// agent-browser in a session of its own (setsid): a Ctrl-C at the
// terminal reaches only this script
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
			console.error(`e2e: quitting without cleaning up: check /etc/init.d/${TEST_SCRIPT} and ${ORDER_RECORD}`);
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
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}; page: ${mainText().slice(0, 800)}`);
		await sleep(250);
	}
}
const ok = (what: string) => console.log(`ok   ${what}`);
const has = (t: string) => `return document.body.innerText.includes(${JSON.stringify(t)})`;
const see = async (t: string) => {
	await waitFor(`“${t}”`, has(t));
	ok(`shows “${t}”`);
};
// an enabled button matching cond (b: the button) in scope, clicked
const click = async (what: string, cond: string, scope = 'document') => {
	const find = `[...${scope}.querySelectorAll('button')].find(b => ${cond} && !b.disabled)`;
	await waitFor(what, `return !!${find}`);
	js(`${find}.click(); return true`);
};
const byText = (t: string) => `b.textContent.trim() === ${JSON.stringify(t)}`;
const form = (name: string) => `document.querySelector(${JSON.stringify(`form[aria-label="Change the order of ${name}"]`)})`;
function expect(what: string, got: string, want: string) {
	if (got !== want) throw new Error(`${what}: the router has ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
	ok(`${what}: ${JSON.stringify(got)}`);
}
async function openForm(name: string) {
	await click(`${name}'s Change order`, `b.getAttribute('aria-label') === ${JSON.stringify(`Change the order of ${name}`)}`);
	await waitFor(`${name}'s order form`, `return !!${form(name)}`);
	await waitFor('its first field focused', `return document.activeElement === ${form(name)}.querySelector('input')`);
	ok(`${name}'s order form open, its first field focused`);
}
const typeStart = (name: string, v: string) => js(`const i = ${form(name)}.querySelector('input'); i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true`);

const recordBefore = orderRecord(router);

async function main() {
	putTestScript(router);
	ab(['open', `${base}/ui/`]);
	await waitFor('the sign-in', `return !!document.querySelector('input[type=password]') || !!document.querySelector('nav')`);
	if (js(`return !!document.querySelector('input[type=password]')`)) {
		js(`const u = document.querySelector('form input:not([type=password])'); u.value = 'root'; u.dispatchEvent(new Event('input', { bubbles: true })); return true`);
		js(`document.querySelector('form').requestSubmit(); return true`);
	}
	await waitFor('the shell', `return !!document.querySelector('nav')`);
	js(`location.hash = '#/services'; return true`);
	await see(TEST_SCRIPT);

	// --- the test script: changed, then set back
	await openForm(TEST_SCRIPT);
	await see('A new order is written into the script itself');
	typeStart(TEST_SCRIPT, '71');
	await click('Save order', byText('Save order'), form(TEST_SCRIPT));
	await see(`Order set: ${TEST_SCRIPT} takes its new place at the next boot.`);
	expect('changed: its START= line', testStartLine(router), 'START=71');
	expect('changed: its links', testLinks(router), `K30${TEST_SCRIPT} S71${TEST_SCRIPT}`);
	await see('Its order was changed here: the package\'s is start 70.');
	await click('Set back to the package\'s order', byText('Set back to the package\'s order'));
	await waitFor('the package\'s order back', `return !document.body.innerText.includes('Its order was changed here')`);
	expect('set back: the script', testScriptText(router), TEST_TEXT);
	expect('set back: its links', testLinks(router), `K30${TEST_SCRIPT} S70${TEST_SCRIPT}`);

	// --- network: asked first; a submit while asked (Enter) sends nothing
	const networkStart = router('grep \'^START=\' /etc/init.d/network').trim();
	const record = orderRecord(router);
	await openForm('network');
	typeStart('network', '21');
	await click('Save order', byText('Save order'), form('network'));
	await see('Change the order of network now?');
	js(`${form('network')}.requestSubmit(); return true`);
	await sleep(1500);
	expect('network, a submit while asked: its START= line', router('grep \'^START=\' /etc/init.d/network').trim(), networkStart);
	expect('network, a submit while asked: the order\'s record', orderRecord(router), record);
	if (js(has('Order set: network'))) throw new Error('the page says network\'s order was set');
	// an edit under the question takes it back (its yes was for 21)
	typeStart('network', '99');
	await waitFor('the question gone with the edit', `return !${form('network')}.querySelector('.confirm')`);
	ok('an edit under the question takes it back');
	await click('the form\'s Cancel', byText('Cancel'), `${form('network')}.querySelector('.actions:not(.confirm .actions)')`);
	await waitFor('the form gone, focus on its Change order', `return !${form('network')} && document.activeElement?.getAttribute('aria-label') === 'Change the order of network'`);
	ok('the form cancelled: focus back on network\'s Change order');
	expect('network after all that: its START= line', router('grep \'^START=\' /etc/init.d/network').trim(), networkStart);
}

let failed = false;
try {
	await main();
} catch (e) {
	failed = true;
	console.log(e instanceof Interrupted ? 'stopped (interrupted)' : `FAIL ${(e as Error).message}`);
} finally {
	closeBrowser();
	try {
		if (removeTestScript(router, recordBefore)) console.log(`put back ${ORDER_RECORD}`);
	} catch (e) {
		failed = true;
		console.log(`FAIL putting the router back: ${(e as Error).message}`);
	}
}
if (!failed) console.log('all good');
process.exit(interrupted ? 130 : failed ? 1 : 0);
