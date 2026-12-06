// The Firewall page's UI pass in a real browser, against the dev
// container, on a custom rule the fixture commits (e2e/firewall-fixture.ts):
//
// - Traffic rules: a rule's rarer fields in groups, folded away with how
//   many are set; an error in one (a rate limit that isn't one) opens it;
//   the form reset.
// - Custom rules: the include's Edit the file opens its text (focus in
//   it), as the fixture wrote it; an edit, then Check with fw4 (fw4 makes
//   the ruleset with the text in the check's own file, none written in
//   /etc/sewr/nftables; the container's nft can't check: said so); Stage the new file… asked with the text's size, its
//   file and the check said; an edit under the question takes it back;
//   the yes writes it to a new file the row then names (the form only:
//   nothing staged on the router, the committed config unchanged);
//   its row removed with the text edited keeps the text (said), the
//   removal undone brings it back below the row; leaving with the text
//   edited asks (Stay); Close the editor with the
//   text edited asks, then focus is back on Edit the file; the form reset.
//
//   pnpm e2e:firewall
//   SEWR_URL=http://127.0.0.1:8188 ROUTER_SH='podman exec -i sewr-dev sh -c' node e2e/firewall.ts
//
// Nothing is saved or applied. At the end, passed, failed or interrupted
// (Ctrl-C or SIGTERM: it stops at the next wait; a second quits at once,
// without cleaning up), it closes its browser session and puts back what
// the fixture kept: /etc/config/firewall and /etc/sewr/nftables.
// localhost and the dev container only.

import { execFileSync } from 'node:child_process';
import { committedPath, includeFiles, putFirewallFixture, removeFirewallFixture, stagedFirewall, TEST_FILE, TEST_TEXT } from './firewall-fixture.ts';
import { isLocal, routerShell, shellGate } from './gate.ts';

const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
if (!isLocal(base)) throw new Error(`${base} isn't localhost`);
const session = `sewr-e2e-firewall-${process.pid}`;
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
			console.error('e2e: quitting without cleaning up: check /etc/config/firewall and /etc/sewr/nftables (kept in /tmp/sewr-e2e-firewall)');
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
function expect(what: string, got: string, want: string) {
	if (got !== want) throw new Error(`${what}: the router has ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
	ok(`${what}: ${JSON.stringify(got)}`);
}
// a field's value typed (input events, as typing sends)
const type = (sel: string, v: string) => js(`const i = ${sel}; i.value = ${JSON.stringify(v)}; i.dispatchEvent(new Event('input', { bubbles: true })); return true`);
const tab = async (label: string) => {
	await click(`the ${label} tab`, `b.getAttribute('role') === 'tab' && ${byText(label)}`);
	await waitFor(`the ${label} tab chosen`, `return [...document.querySelectorAll('[role=tab]')].some(b => b.textContent.trim() === ${JSON.stringify(label)} && b.getAttribute('aria-selected') === 'true')`);
};
const shown = 'main';

const editor = 'document.querySelector(\'.include-file\')';
const area = `${editor}?.querySelector('textarea')`;
const confirmIn = (scope: string) => `${scope}?.querySelector('.confirm')`;

async function main() {
	putFirewallFixture(router);
	ab(['open', `${base}/ui/`]);
	await waitFor('the sign-in', `return !!document.querySelector('input[type=password]') || !!document.querySelector('nav')`);
	if (js(`return !!document.querySelector('input[type=password]')`)) {
		js(`const u = document.querySelector('form input:not([type=password])'); u.value = 'root'; u.dispatchEvent(new Event('input', { bubbles: true })); return true`);
		js(`document.querySelector('form').requestSubmit(); return true`);
	}
	await waitFor('the shell', `return !!document.querySelector('nav')`);
	js(`location.hash = '#/firewall'; return true`);
	await see('Zones');
	if (js(has('edited on the router itself for now'))) throw new Error('the page still says custom rules\' files are edited on the router itself');
	await see('Left to LuCI: renaming an IP set.');

	// --- a rule's fields in groups; an error opens its group
	await tab('Traffic rules');
	await click('the first rule', 'b.classList.contains(\'row-toggle\')', `document.querySelector('${shown}')`);
	const row = `document.querySelector('${shown} .row')`;
	await waitFor('its groups', `return ${row}.querySelectorAll('details.field-group').length === 4`);
	const groups = js(`return [...${row}.querySelectorAll('details.field-group > summary')].map(s => s.textContent).join(' | ')`);
	if (groups !== 'More matches · 1 set | Rate limiting | Time restrictions | Logging and counting') throw new Error(`its groups: ${groups}`);
	if (js(`return [...${row}.querySelectorAll('details.field-group')].some(d => d.open)`)) throw new Error('a group is open at first');
	ok(`a rule's groups, folded: ${groups}`);
	type(`${row}.querySelector('[data-option=limit] input')`, 'often');
	await click('Save', 'b.type === \'submit\'', 'document.querySelector(\'main form.settings\')');
	await waitFor('the rate limit group opened by its error', `return ${row}.querySelector('details[data-group=limit]')?.open && !!${row}.querySelector('[data-option=limit] .field-error')`);
	ok('an error in a folded group opens it');
	await click('Reset', byText('Reset'), 'document.querySelector(\'main form.settings\')');
	await waitFor('the form as it was', `return !document.querySelector('[data-option=limit] .field-error')`);

	// --- the include's file
	await tab('Custom rules');
	await see(TEST_FILE);
	const files = includeFiles(router).length;
	await click('the include', 'b.classList.contains(\'row-toggle\')', `document.querySelector('${shown}')`);
	await click('Edit the file', byText('Edit the file'), `document.querySelector('${shown}')`);
	await waitFor('the text, focused', `return document.activeElement === ${area} && ${area}.value === ${JSON.stringify(TEST_TEXT)}`);
	ok('Edit the file: the file\'s text, focused');
	await see('nftables rules at the end of fw4\'s chain input, after its own rules.');
	await see('A wrong rule can cut you off from the router.');
	type(area, 'tcp dport 2223 counter accept\n');
	await see('Changed here, not staged yet');
	await click('Check with fw4', byText('Check with fw4'), editor);
	await waitFor('the check', `return /nft can't check it on this router|nft takes the firewall's ruleset/.test(${editor}.innerText)`, 60_000);
	ok(`checked: ${js(`return [...${editor}.querySelectorAll('[role=status] p')].map(p => p.textContent).join(' ')`)}`);
	expect('checked: no file written in /etc/sewr/nftables', String(includeFiles(router).length), String(files));
	// asked; an edit under the question takes it back
	await click('Stage the new file…', byText('Stage the new file…'), editor);
	await waitFor('the question', `return !!${confirmIn(editor)}`);
	const q = js(`return ${confirmIn(editor)}.innerText`) as string;
	if (!/Stage this text as the include's file\? One line \(30 bytes\), into a new file in place of /.test(q) || !q.includes(TEST_FILE) || !/nft can't check it|nft takes/.test(q)) throw new Error(`the question: ${q}`);
	ok('asked with the text\'s size, its file and the check');
	type(area, 'tcp dport 2224 counter accept\n');
	await waitFor('the question gone with the edit', `return !${confirmIn(editor)}`);
	ok('an edit under the question takes it back');
	if (!js(has('Checked before the last edit: check again.'))) throw new Error('the check isn\'t said as stale');
	type(area, 'tcp dport 2223 counter accept\n');
	await click('Stage the new file…', byText('Stage the new file…'), editor);
	await waitFor('the question', `return !!${confirmIn(editor)}`);
	await sleep(600);
	await click('the question\'s yes', byText('Stage the new file'), confirmIn(editor));
	await see('Written to a new file, now this include\'s file');
	expect('staged: a new file in /etc/sewr/nftables', String(includeFiles(router).length), String(files + 1));
	const path = js(`return [...document.querySelectorAll('${shown} [data-option=path] input')][0]?.value`) as string;
	if (!/^\/etc\/sewr\/nftables\/[0-9a-f]{32}\.nft$/.test(path) || path === TEST_FILE) throw new Error(`the row's file: ${path}`);
	ok(`the row's file set to ${path} (the form only)`);
	expect('the committed include\'s file', committedPath(router), TEST_FILE);
	expect('staged on the router', stagedFirewall(router), '');
	expect('the new file\'s text', router(`cat ${path}`), 'tcp dport 2223 counter accept\n');

	// --- its row removed with the text edited: the text kept, said; the removal undone, the editor back below it
	type(area, 'tcp dport 2226 counter accept\n');
	await click('the include\'s Remove', byText('Remove'), `document.querySelector('${shown} .row')`);
	await see('The include this text is for is gone');
	if (js(`return ${area}.value`) !== 'tcp dport 2226 counter accept\n') throw new Error('the text went with its row');
	await click('Undo', byText('Undo'), `document.querySelector('${shown} .row')`);
	await waitFor('the editor below its row again', `return !!document.querySelector('${shown} .row .include-file textarea') && document.querySelector('${shown} .row .include-file textarea').value === 'tcp dport 2226 counter accept\\n'`);
	ok('its row removed with the text edited: the text kept and said; undone, back below the row');

	// --- leaving and closing with the text edited ask first
	type(area, 'tcp dport 2225 counter accept\n');
	js(`location.hash = '#/dns'; return true`);
	await see('Leave Firewall? Its unsaved edits are lost.');
	await click('Stay', byText('Stay'));
	await waitFor('still on the page', `return !!${area}`);
	ok('leaving with the text edited asks');
	await click('Close the editor', byText('Close the editor'), editor);
	await waitFor('the close question', `return /Close the editor\\?/.test(${confirmIn(editor)}?.innerText ?? '')`);
	await sleep(600);
	await click('the question\'s yes', byText('Close'), confirmIn(editor));
	await waitFor('focus back on Edit the file', `return document.activeElement?.textContent === 'Edit the file'`);
	ok('closing with the text edited asks; focus back on Edit the file');
	await click('Reset', byText('Reset'), 'document.querySelector(\'main form.settings\')');
	await waitFor('the row\'s file as it was', `return [...document.querySelectorAll('${shown} [data-option=path] input')][0]?.value === ${JSON.stringify(TEST_FILE)}`);
	ok('the form reset: the row names the fixture\'s file again');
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
		if (removeFirewallFixture(router)) console.log('put back the firewall config and /etc/sewr/nftables');
	} catch (e) {
		failed = true;
		console.log(`FAIL putting the router back: ${(e as Error).message}`);
	}
}
if (!failed) console.log('all good');
process.exit(interrupted ? 130 : failed ? 1 : 0);
