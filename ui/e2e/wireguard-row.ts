// A protocol's row buttons on a real package, in a real browser, against
// the dev container with sewr-app-wireguard's files, a stand-in for wg
// (packages/sewr/tests/wg-stub.uc) and an interface wg0 with a peer in place:
//
//   SEWR_URL=http://127.0.0.1:8188 node e2e/wireguard-row.ts
//
// Import's panel and the fill it does, Export's panel and its text. It
// stages nothing it doesn't drop. localhost only.

import { execFileSync } from 'node:child_process';
import { isLocal } from './gate.ts';

const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
if (!isLocal(base)) throw new Error(`${base} isn't localhost`);
const session = `sewr-e2e-wg-${process.pid}`;
function ab(a: string[]): any {
	const r = JSON.parse(execFileSync('agent-browser', ['--session', session, '--json', ...a], { encoding: 'utf8', timeout: 60_000 }));
	if (r.success === false) throw new Error(`agent-browser ${a[0]}: ${r.error}`);
	return r.data;
}
const js = (expr: string): any => ab(['eval', `(() => { ${expr} })()`]).result;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function waitFor(what: string, expr: string, ms = 15_000) {
	for (const end = Date.now() + ms; ;) {
		if (js(expr)) return console.log(`ok   ${what}`);
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}; page: ${String(js('return document.body.innerText')).replace(/\s+/g, ' ').slice(-700)}`);
		await sleep(250);
	}
}
const button = (t: string) => `[...document.querySelectorAll('button')].find(x => x.textContent.trim() === ${JSON.stringify(t)} && !x.disabled)`;
const click = async (t: string) => {
	await waitFor(`a button “${t}”`, `return !!${button(t)}`);
	js(`${button(t)}.click(); return true`);
};
const openRow = async (t: string) => {
	const find = `[...document.querySelectorAll('.row-toggle')].find(b => b.textContent.includes(${JSON.stringify(t)}))`;
	await waitFor(`a row “${t}”`, `return !!${find}`);
	js(`if (${find}.getAttribute('aria-expanded') !== 'true') ${find}.click(); return true`);
};

const KEY = 'YWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWFhYWE=';
try {
	ab(['open', `${base}/ui/`]);
	await waitFor('the sign-in', `return !!document.querySelector('input[type=password]')`);
	js(`const u = document.querySelector('form input:not([type=password])'); u.value = 'root'; u.dispatchEvent(new Event('input', { bubbles: true })); return true`);
	js(`[...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Sign in').click(); return true`);
	await waitFor('the shell', `return !!document.querySelector('nav a')`);
	js(`location.hash = '#/interfaces'; return true`);
	await openRow('wg0');
	await click('Import a .conf…');
	await waitFor('its panel', `return !!document.querySelector('.action-panel textarea')`);
	js(`const t = document.querySelector('.action-panel textarea'); t.value = ${JSON.stringify(`[Interface]\nPrivateKey = ${KEY}\nAddress = 10.9.0.2/32\n\n[Peer]\nPublicKey = ${KEY}\nAllowedIPs = 0.0.0.0/0\n`)}; t.dispatchEvent(new Event('input', { bubbles: true })); return true`);
	await click('Import a .conf');
	await waitFor('what it did', `return document.body.innerText.includes('Peers: 1 added') && document.body.innerText.includes('Nothing is staged until you save.')`);
	await click('Reset');
	await sleep(500);
	await openRow('wg0');
	await openRow('Phone');
	await click('Export configuration…');
	await waitFor('Export\'s panel, the router\'s address in it', `return [...document.querySelectorAll('.action-panel input')].some(x => x.value === '127.0.0.1')`);
	await click('Export configuration');
	await waitFor('its text', `return document.querySelector('.proto-text')?.value.includes('[Peer]')`);
	// (Import's panel is open above it)
	js(`[...document.querySelectorAll('.action-panel')].find(p => p.querySelector('.proto-text')).querySelectorAll('button.link').forEach(b => b.textContent.trim() === 'Close' && b.click()); return true`);
	await waitFor('the panel gone, its text with it', `return !document.querySelector('.proto-text')`);
	console.log('all good');
} catch (e) {
	console.log(`FAIL ${(e as Error).message}`);
	process.exitCode = 1;
} finally {
	try {
		ab(['close']);
	} catch { /* gone */ }
}
