// Administration's newer parts in a real browser, against the dev
// container, on a throwaway normal user (e2e/admin-fixture.ts):
//
// - Other users: the user's Set password opens its form (focus on its
//   first field); Save password… asks first, and a submit while asked
//   (Enter) sends nothing; an edit takes the question back; the yes sets
//   it (the router's shadow line has a hash; never shown or printed);
//   focus goes back to Set password. Lock… asked, then locked.
// - SSH: OpenSSH's keys aren't offered (the container has no
//   openssh-server); a key added to dropbear's and removed, asked first.
// - Web content: HTTP authentication, an entry with the test user's
//   password staged (a new file in /etc/uhttpd-sewr with $p$ of the user,
//   set in the form's file field, never saved); an entry over this page
//   asked about strongly, cancelled; a new document root asked before Save
//   (a real Enter in its field asks, and again keeps the question: nothing
//   staged), cancelled, the form reset.
//
//   pnpm e2e:admin
//   SEWR_URL=http://127.0.0.1:8188 ROUTER_SH='podman exec -i sewr-dev sh -c' node e2e/admin.ts
//
// root's password never changes (its shadow line is checked the same at
// the end). Nothing is staged in uhttpd's config. At the end, passed,
// failed or interrupted (Ctrl-C or SIGTERM: it stops at the next wait; a
// second quits at once, without cleaning up), it closes its browser
// session and puts back what the fixture kept: the users' files, root's
// ~/.ssh, dropbear's keys, /etc/uhttpd-sewr and /etc/httpd.conf.
// localhost and the dev container only.

import { execFileSync } from 'node:child_process';
import { authEntry, authFiles, putAdminFixture, removeAdminFixture, rootShadow, TEST_USER, testUserState } from './admin-fixture.ts';
import { isLocal, routerShell, shellGate } from './gate.ts';

const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
if (!isLocal(base)) throw new Error(`${base} isn't localhost`);
const session = `sewr-e2e-admin-${process.pid}`;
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
			console.error('e2e: quitting without cleaning up: check /etc/passwd, /etc/shadow, /etc/group, /root/.ssh, /etc/dropbear/authorized_keys, /etc/uhttpd-sewr (kept in /tmp/sewr-e2e-admin)');
			closeBrowser();
			process.exit(130);
		}
		console.error(`e2e: ${sig}: stopping, then cleaning up (${sig} again to quit at once)`);
	});
}

const js = (expr: string): any => ab(['eval', `(() => { ${expr} })()`]).result;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
const mainText = () => String(js('return document.querySelector(\'main\')?.innerText ?? document.body.innerText')).replace(/\s+/g, ' ');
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
	const find = `[...${scope}.querySelectorAll('button')].find(b => ${cond} && !b.disabled && b.offsetParent !== null)`;
	await waitFor(what, `return !!${find}`);
	js(`${find}.click(); return true`);
};
const byText = (t: string) => `b.textContent.trim() === ${JSON.stringify(t)}`;
const byLabel = (t: string) => `b.getAttribute('aria-label') === ${JSON.stringify(t)}`;
function expect(what: string, got: string, want: string) {
	if (got !== want) throw new Error(`${what}: the router has ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
	ok(`${what}: ${JSON.stringify(got)}`);
}
// a field's value typed (input events, as typing sends)
const type = (sel: string, v: string) => js(`const i = ${sel}; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true`);
const choose = (sel: string, v: string) => js(`const i = ${sel}; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('change', { bubbles: true })); return true`);
const tab = async (label: string) => {
	await click(`the ${label} tab`, `b.getAttribute('role') === 'tab' && ${byText(label)}`);
	await waitFor(`the ${label} tab chosen`, `return [...document.querySelectorAll('[role=tab]')].some(b => b.textContent.trim() === ${JSON.stringify(label)} && b.getAttribute('aria-selected') === 'true')`);
};
const shown = '[role=tabpanel]:not([hidden])';
const userForm = `document.querySelector(${JSON.stringify(`form[aria-label="Set the password of ${TEST_USER}"]`)})`;
const confirmIn = (scope: string) => `${scope}.querySelector('.confirm')`;

const ED = 'AAAAC3NzaC1lZDI1NTE5AAAAIGWibj9byW3kP7wCRi9buIH4I4VXQCyPxOH5Y+zjydXG';
const PASSWORD = `e2e-${process.pid}-pw`;

async function main() {
	const root = rootShadow(router);
	putAdminFixture(router);
	ab(['open', `${base}/ui/`]);
	await waitFor('the sign-in', `return !!document.querySelector('input[type=password]') || !!document.querySelector('nav')`);
	if (js(`return !!document.querySelector('input[type=password]')`)) {
		js(`const u = document.querySelector('form input:not([type=password])'); u.value = 'root'; u.dispatchEvent(new Event('input', { bubbles: true })); return true`);
		js(`document.querySelector('form').requestSubmit(); return true`);
	}
	await waitFor('the shell', `return !!document.querySelector('nav')`);
	js(`location.hash = '#/admin'; return true`);
	await see('Other users');
	await see(`uid 1999 · no login shell (/bin/false): no SSH · no password`);
	if (js(has('Done on the router itself for now'))) throw new Error('the page still says what\'s done on the router itself');

	// --- another user's password: asked first, a submit while asked sends nothing
	await click('its Set password', byLabel(`Set the password of ${TEST_USER}`));
	await waitFor('its form, focus on its first field', `return document.activeElement === ${userForm}?.querySelector('input[type=password]')`);
	ok('the form open, its first field focused');
	type(`${userForm}.querySelectorAll('input[type=password]')[0]`, PASSWORD);
	type(`${userForm}.querySelectorAll('input[type=password]')[1]`, PASSWORD);
	js(`${userForm}.requestSubmit(); return true`); // Enter: asks
	await see(`Set ${TEST_USER}'s password now?`);
	if (js(`return ${confirmIn(userForm)}.innerText.includes(${JSON.stringify(PASSWORD)})`)) throw new Error('the question shows the password');
	js(`${userForm}.requestSubmit(); return true`); // Enter again while asked
	await sleep(1500);
	expect('a submit while asked: its password', testUserState(router), 'none');
	// an edit under the question takes it back
	type(`${userForm}.querySelectorAll('input[type=password]')[1]`, `${PASSWORD}x`);
	await waitFor('the question gone with the edit', `return !${confirmIn(userForm)}`);
	ok('an edit under the question takes it back');
	type(`${userForm}.querySelectorAll('input[type=password]')[1]`, PASSWORD);
	await click('Save password…', byText('Save password…'), userForm);
	await waitFor('the question', `return !!${confirmIn(userForm)}`);
	await sleep(600);
	await click('the question\'s yes', byText(`Set ${TEST_USER}'s password`), confirmIn(userForm));
	await see(`${TEST_USER}'s password changed.`);
	expect('set: its password', testUserState(router), 'set');
	await waitFor('focus back on its Set password', `return document.activeElement?.getAttribute('aria-label') === ${JSON.stringify(`Set the password of ${TEST_USER}`)}`);
	ok('focus back on its Set password');
	await see('uid 1999 · no login shell (/bin/false): no SSH · password set');

	// --- HTTP authentication (Web content): an entry with the user's password staged
	await tab('Web content');
	await see('HTTP authentication');
	const auth = `[...document.querySelectorAll('${shown} section.card')].find(s => s.querySelector('h2')?.textContent === 'HTTP authentication')`;
	const adding = `${auth}.querySelector('form[aria-label="Add an entry"]')`;
	const before = authFiles(router);
	type(`${adding}.querySelectorAll('input')[0]`, '/sewr-e2e-private');
	type(`${adding}.querySelectorAll('input')[1]`, 'e2e');
	choose(`${adding}.querySelector('select')`, 'system');
	await waitFor('the users to choose from', `return [...${adding}.querySelectorAll('select')[1]?.options ?? []].some(o => o.value === ${JSON.stringify(TEST_USER)})`);
	if (js(`return [...${adding}.querySelectorAll('select')[1].options].some(o => o.value === 'root')`)) throw new Error('root is offered');
	ok('root isn\'t offered for a user\'s password');
	choose(`${adding}.querySelectorAll('select')[1]`, TEST_USER);
	await click('Add', byText('Add'), adding);
	await see(`${TEST_USER}'s password`);
	await click('Stage the new file', byText('Stage the new file'), auth);
	await see('Written to a new file, now the web server\'s authentication file above');
	const written = authFiles(router).filter(f => !before.includes(f));
	if (written.length !== 1) throw new Error(`files written: ${written.join(', ') || 'none'}`);
	expect('the new file\'s entry', authEntry(router, written[0], '/sewr-e2e-private'), `e2e $p$${TEST_USER}`);
	await waitFor('the form\'s file field set to it', `return [...document.querySelectorAll('${shown} input')].some(i => i.value === ${JSON.stringify(`/etc/uhttpd-sewr/${written[0]}`)})`);
	ok('the web server\'s authentication file set to it (not saved)');
	// an entry over this page: asked strongly, cancelled
	type(`${adding}.querySelectorAll('input')[0]`, '/');
	type(`${adding}.querySelectorAll('input')[1]`, 'everyone');
	type(`${adding}.querySelectorAll('input[type=password]')[0]`, PASSWORD);
	type(`${adding}.querySelectorAll('input[type=password]')[1]`, PASSWORD);
	await click('Add', byText('Add'), adding);
	await see('This page (/ui/) is under it');
	await click('Stage the new file', byText('Stage the new file'), auth);
	await see('Ask for a password on this page too?');
	if (js(`return ${confirmIn(auth)}.dataset.state`) !== 'bad') throw new Error('the question isn\'t said strongly');
	await click('the question\'s Cancel', byText('Cancel'), confirmIn(auth));
	await waitFor('the question gone', `return !${confirmIn(auth)}`);
	expect('cancelled: files written', String(authFiles(router).filter(f => !before.includes(f)).length), '1');
	await click('Undo these changes', byText('Undo these changes'), auth);
	// a new document root: asked before Save, cancelled; the form reset
	// (a real Enter in the field: the form's Save, which asks; Enter again keeps the question, saving nothing)
	js(`const i = [...document.querySelectorAll('${shown} input')].find(i => i.value === '/www'); i.dataset.e2e = 'home'; return true`);
	type(`document.querySelector('[data-e2e=home]')`, '/tmp');
	ab(['focus', '[data-e2e=home]']);
	ab(['press', 'Enter']);
	await see('Save changes that can cut this page off?');
	ab(['focus', '[data-e2e=home]']);
	ab(['press', 'Enter']);
	await sleep(1500);
	if (!js(`return !!document.querySelector('${shown} .confirm')`)) throw new Error('a second Enter took the question away');
	if (js(has('unapplied change'))) throw new Error('Enter in the field staged the change');
	ok('Enter in the field asks, and saves nothing');
	await click('the question\'s Cancel', byText('Cancel'), `document.querySelector('${shown} .confirm')`);
	await click('Reset', byText('Reset'), `document.querySelector('${shown}')`);
	await waitFor('the form as it was', `return ![...document.querySelectorAll('${shown} input')].some(i => i.value === '/tmp')`);
	ok('a new document root asked before Save; cancelled and reset');

	// --- the user locked (asked first)
	await tab('Passwords');
	await click('Lock…', byLabel(`Lock ${TEST_USER}`));
	await see(`Lock ${TEST_USER}'s password now?`);
	await sleep(600);
	await click('the question\'s yes', byText(`Lock ${TEST_USER}`), 'document.querySelector(\'.confirm\')');
	await see(`${TEST_USER} is locked: no sign-in with its password.`);
	expect('locked: its password', testUserState(router), 'locked');

	// --- SSH: no OpenSSH here; a key added and removed (asked first)
	await tab('SSH');
	await see('SSH keys');
	if (js(has('SSH keys for OpenSSH'))) throw new Error('OpenSSH\'s keys offered without openssh-server');
	ok('OpenSSH\'s keys not offered (no openssh-server)');
	type(`document.querySelector('${shown} textarea')`, `ssh-ed25519 ${ED} sewr-e2e@test`);
	await click('Add key', byText('Add key'));
	await see('It works for SSH at once.');
	await click('its Remove', byLabel('Remove key sewr-e2e@test'));
	await see('Remove this key now?');
	await sleep(600);
	await click('the question\'s yes', byText('Remove key'), 'document.querySelector(\'.confirm\')');
	await see('Removed Ed25519 key');
	expect('root\'s password', rootShadow(router) === root ? 'unchanged' : 'changed', 'unchanged');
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
		if (removeAdminFixture(router)) console.log('put back the users\' files, keys and HTTP authentication files');
	} catch (e) {
		failed = true;
		console.log(`FAIL putting the router back: ${(e as Error).message}`);
	}
}
if (!failed) console.log('all good');
process.exit(interrupted ? 130 : failed ? 1 : 0);
