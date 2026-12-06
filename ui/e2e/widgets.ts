// The widgets on the fixture's page in a real browser, against the dev
// container, with packages/sewr/tests/widgets.sh's fixture left in place:
//
//   ROUTER_SH='podman exec -i sewr-dev sh -c' KEEP=1 packages/sewr/tests/widgets.sh http://127.0.0.1:8188
//   SEWR_URL=http://127.0.0.1:8188 ROUTER_SH='podman exec -i sewr-dev sh -c' node e2e/widgets.ts
//
// A job followed, tabs, a file saved, kept across tabs and in conflict, a
// download, a QR code, Generate and a computed field, and what a read-only
// login (wreader) sees. It changes only the fixture's files in /tmp and
// staged values of its config, which it reverts. localhost only.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isLocal, routerShell, shellGate } from './gate.ts';

const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
if (!isLocal(base)) throw new Error(`${base} isn't localhost`);
let session = `sewr-e2e-widgets-${process.pid}`;
const routerSh = routerShell();
const wrongShell = shellGate(routerSh);
if (wrongShell) throw new Error(wrongShell);
const router = (cmd: string) => execFileSync(routerSh[0], [...routerSh.slice(1), cmd], { encoding: 'utf8' });

function ab(a: string[]): any {
	const r = JSON.parse(execFileSync('agent-browser', ['--session', session, '--json', ...a], { encoding: 'utf8', timeout: 60_000 }));
	if (r.success === false) throw new Error(`agent-browser ${a[0]}: ${r.error}`);
	return r.data;
}
const js = (expr: string): any => ab(['eval', `(() => { ${expr} })()`]).result;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function waitFor(what: string, expr: string, ms = 15_000) {
	for (const end = Date.now() + ms; ;) {
		const v = js(expr);
		if (v) return v;
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}; page: ${String(js('return document.querySelector("main")?.innerText')).slice(0, 600)}`);
		await sleep(250);
	}
}
const ok = (what: string) => console.log(`ok   ${what}`);
const has = (t: string) => `return document.querySelector("main")?.innerText.includes(${JSON.stringify(t)})`;
const click = (label: string) => {
	if (!js(`const b = [...document.querySelectorAll('main button')].find(x => x.textContent.trim() === ${JSON.stringify(label)} && !x.disabled); if (b) b.click(); return !!b`)) throw new Error(`no button "${label}"`);
};
const type = (selector: string, value: string) => js(`const t = document.querySelector(${JSON.stringify(selector)}); t.value = ${JSON.stringify(value)}; t.dispatchEvent(new Event('input', { bubbles: true })); return true`);

async function signIn(user: string) {
	ab(['open', `${base}/ui/`]);
	await waitFor('the sign-in', `return !!document.querySelector('input[type=password]') || !!document.querySelector('nav')`);
	if (js(`return !!document.querySelector('input[type=password]')`)) {
		js(`const u = document.querySelector('form input:not([type=password])'); u.value = ${JSON.stringify(user)}; u.dispatchEvent(new Event('input', { bubbles: true })); return true`);
		js(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Sign in').click(); return true`);
	}
	await waitFor('the page list', `return !!document.querySelector('nav a')`);
	ab(['open', `${base}/ui/#/p/widgets`]);
	await waitFor('the fixture\'s page', has('Signal'));
}

function closeBrowser() {
	try {
		execFileSync('agent-browser', ['--session', session, 'close'], { stdio: 'ignore', timeout: 30_000 });
	} catch {
		console.error(`close the browser session ${session}`);
	}
}

try {
	router('rm -f /tmp/widgets-notes; rm -rf /tmp/widgets-sewr; uci revert widgets; touch /tmp/widgets-notes.fails');
	ab(['open', `${base}/ui/`]);
	await signIn('root');
	await waitFor('no job yet', has('It hasn\'t run yet.'));
	if (!js(`return [...document.querySelectorAll('main h2')].some(h => h.textContent === 'Sections' && h.getClientRects().length)`)) throw new Error('no tabs title');
	ok('the tabs\' title shows');
	click('Run the job');
	await waitFor('it running', has('Running…'));
	if (!js(`return [...document.querySelectorAll('main button')].find(x => x.textContent.trim() === 'Run the job').disabled`)) throw new Error('Run stays on while it runs');
	await waitFor('its end', has('Finished.'), 15_000);
	if (js(`return /\\x1b/.test(document.querySelector('pre[role=log]').textContent)`)) throw new Error('an escape in the output');
	ok('a job followed to its end, Run off meanwhile');

	const tab = (name: string) => js(`[...document.querySelectorAll('[role=tab]')].find(b => b.textContent === ${JSON.stringify(name)}).click(); return true`);
	tab('Files');
	// a first read that failed: no text, and a way out
	await waitFor('the failed first read', has('The fixture can\'t read it now'));
	router('rm /tmp/widgets-notes.fails');
	click('Load it again');
	await waitFor('the notes', `return !!document.querySelector('textarea.proto-text')`);
	type('textarea.proto-text', 'mine\n');
	tab('Code');
	await waitFor('the QR code', `return !!document.querySelector('svg.proto-qr path')`);
	ok('a QR code');
	tab('Files');
	await waitFor('the edits back', `return document.querySelector('textarea.proto-text')?.value === 'mine\\n'`);
	ok('a first read that failed, then Load it again; an edit kept across tabs');
	click('Save the notes');
	await waitFor('it saved', has('Saved on the router.'));
	if (router('cat /tmp/widgets-notes') !== 'mine\n') throw new Error('not on the router');
	ok('saved at once, on the router');

	// changed behind its back: refused, the text kept, then dropped
	await sleep(1100); // (the fixture's version has the file's mtime in seconds)
	router('printf "theirs\\n" > /tmp/widgets-notes');
	type('textarea.proto-text', 'late\n');
	click('Save the notes');
	await waitFor('the conflict', has('The file changed on the router since it was loaded.'));
	if (router('cat /tmp/widgets-notes') !== 'theirs\n') throw new Error('a conflict wrote');
	if (!js(`return document.querySelector('textarea.proto-text').value === 'late\\n'`)) throw new Error('a conflict lost the edits');
	click('Drop the edits');
	await waitFor('the file again', `return document.querySelector('textarea.proto-text')?.value === 'theirs\\n'`);
	ok('a conflict: nothing written, the text kept until dropped');

	// a read that fails after a good one: the text stays, no Save until it answers
	await sleep(1100);
	type('textarea.proto-text', 'saved\n');
	router('touch /tmp/widgets-notes.fails');
	click('Save the notes');
	await waitFor('the failed read', has('The fixture can\'t read it now'));
	if (js(`return document.querySelector('textarea.proto-text').value`) !== 'saved\n') throw new Error('a failed read blanked the text');
	type('textarea.proto-text', 'more\n');
	await waitFor('Save off', `return [...document.querySelectorAll('main button')].find(x => x.textContent.trim() === 'Save the notes').disabled`);
	router('rm /tmp/widgets-notes.fails');
	click('Load it again');
	await waitFor('Save back', `return ![...document.querySelectorAll('main button')].find(x => x.textContent.trim() === 'Save the notes').disabled`);
	click('Drop the edits');
	await waitFor('the text', `return document.querySelector('textarea.proto-text')?.value === 'saved\\n'`);
	ok('a failed read: the text stays, said, no Save until it answers');

	click('Make a backup');
	await waitFor('its question', has('Make a backup now?'));
	await sleep(600);
	js(`[...document.querySelectorAll('.confirm-inline button')].find(b => b.textContent.trim() !== 'Cancel').click(); return true`);
	await sleep(600);
	js(`const b = [...document.querySelectorAll('.confirm-inline button')].find(b => b.textContent.trim() !== 'Cancel'); if (b) b.click(); return true`);
	await waitFor('it saved', has('Saved as backup-127.0.0.1.bin.'));
	ok('a button\'s download after its confirm, the router\'s address in its call');

	click('Download the export');
	await waitFor('the download', has('Saved as export.txt.'));
	ok('a download under the block\'s name, not the reply\'s ../evil.html');

	// files picked on the web: CR LF made LF, bytes as base64
	const dir = mkdtempSync(join(tmpdir(), 'sewr-e2e-'));
	writeFileSync(join(dir, 'm.txt'), 'one\r\ntwo\n');
	writeFileSync(join(dir, 'c.der'), Buffer.from([0, 1, 255]));
	ab(['upload', 'input[aria-label="Message: a file"]', join(dir, 'm.txt')]);
	ab(['upload', 'input[aria-label="Certificate (DER): a file"]', join(dir, 'c.der')]);
	await waitFor('the files in', `const t = [...document.querySelectorAll('fieldset textarea')].map(x => x.value); return t[0] === 'one\\ntwo\\n' && t[1] === 'AAH/'`);
	ok('a CR LF file and a binary file picked into the form');

	js(`[...document.querySelectorAll('main button')].find(x => x.textContent.trim() === 'Generate').click(); return true`);
	await waitFor('the key', `return [...document.querySelectorAll('main input')].some(i => i.value === 'k-fixture')`);
	await waitFor('the computed field', `return [...document.querySelectorAll('main input')].some(i => i.value === 'public-of-k-fixture')`);
	ok('Generate, then its computed field');

	ab(['set', 'viewport', '390', '800']);
	await sleep(400);
	for (const name of ['Job', 'Files', 'Code']) {
		tab(name);
		await sleep(200);
		if (js(`return document.documentElement.scrollWidth > innerWidth`)) throw new Error(`sideways scroll on ${name} at 390 px`);
	}
	ok('no sideways scroll at 390 px');

	// another browser: another login
	closeBrowser();
	session += '-reader';
	await signIn('wreader');
	tab('Files');
	await waitFor('the read-only note', has('This account may read the file, not write it.'));
	if (js(`return [...document.querySelectorAll('main button')].some(x => x.textContent.trim() === 'Save the notes')`)) throw new Error('a Save for a read-only login');
	if (!js(`return document.querySelector('textarea.proto-text').readOnly`)) throw new Error('its text can be typed in');
	if (js(`return [...document.querySelectorAll('main button')].some(x => x.textContent.trim() === 'Make a backup')`)) throw new Error('a button it may not call');
	ok('a read-only login: the text, no Save, said');
	console.log('all passed');
} finally {
	closeBrowser();
	router('uci revert widgets; rm -f /tmp/widgets-notes.fails');
}
