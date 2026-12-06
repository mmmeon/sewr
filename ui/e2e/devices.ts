// Interfaces' devices and definitions past what one list carries, in a real
// browser, against the dev container, with packages/sewr/tests/devices.sh's stand-ins
// left in place:
//
//   ROUTER_SH='podman exec -i sewr-dev sh -c' KEEP=1 packages/sewr/tests/devices.sh http://127.0.0.1:8188
//   SEWR_URL=http://127.0.0.1:8188 ROUTER_SH='podman exec -i sewr-dev sh -c' node e2e/devices.ts
//
// Twelve pages that came through `get`; a VLAN and a MAC VLAN added, their
// checks, staged, through a reload, offered to an interface; a type no
// definition gives; what the `module` guard hides, and shows again on the
// next open; a phone's width; a read-only login. It stages nothing it doesn't
// revert. localhost only.

import { execFileSync } from 'node:child_process';
import { isLocal, routerShell, shellGate } from './gate.ts';

const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
if (!isLocal(base)) throw new Error(`${base} isn't localhost`);
let session = `sewr-e2e-devices-${process.pid}`;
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
const mainText = () => String(js('return document.body.innerText')).replace(/\s+/g, ' ');
async function waitFor(what: string, expr: string, ms = 15_000) {
	for (const end = Date.now() + ms; ;) {
		const v = js(expr);
		if (v) return v;
		if (Date.now() > end) throw new Error(`timed out waiting for ${what}; page: ${mainText().slice(0, 800)}`);
		await sleep(250);
	}
}
const ok = (what: string) => console.log(`ok   ${what}`);
const has = (t: string) => `return document.body.innerText.includes(${JSON.stringify(t)})`;
const see = async (t: string, ms?: number) => {
	await waitFor(`“${t}”`, has(t), ms);
	ok(`shows “${t}”`);
};
const button = (label: string) => `[...document.querySelectorAll('button')].find(x => x.textContent.trim() === ${JSON.stringify(label)} && !x.disabled)`;
// the ext-load notice's Try now, in the notices opened by their summary
// (the notice needn't be the most urgent, the summary's)
const tryExtLoadNow = async () => {
	await waitFor('the notices', `return !!document.querySelector('.notices summary')`, 10_000);
	js(`const d = document.querySelector('.notices details'); if (!d.open) d.querySelector('summary').click(); return true`);
	await click('Try now');
};
const click = async (label: string) => {
	await waitFor(`a button “${label}”`, `return !!${button(label)}`);
	js(`${button(label)}.click(); return true`);
};
const go = async (path: string, t: string) => {
	js(`location.hash = ${JSON.stringify(`#${path}`)}; return true`);
	try {
		await see(t);
	} catch (e) {
		throw new Error(`${(e as Error).message.slice(0, 200)}; hash ${js('return location.hash')}, wanted ${path}`);
	}
};

const openRow = async (t: string) => {
	const find = `[...document.querySelectorAll('.row-toggle')].find(b => b.textContent.includes(${JSON.stringify(t)}))`;
	await waitFor(`a row “${t}”`, `return !!${find}`);
	js(`if (${find}.getAttribute('aria-expanded') !== 'true') ${find}.click(); return true`);
};

async function signIn(user: string) {
	ab(['open', `${base}/ui/`]);
	await waitFor('the sign-in', `return !!document.querySelector('input[type=password]') || !!document.querySelector('nav')`);
	if (js(`return !!document.querySelector('input[type=password]')`)) {
		js(`const u = document.querySelector('form input:not([type=password])'); u.value = ${JSON.stringify(user)}; u.dispatchEvent(new Event('input', { bubbles: true })); return true`);
		js(`document.querySelector('form').requestSubmit(); return true`);
	}
	await waitFor('the shell', `return !!document.querySelector('nav')`);
}


const rel = () => router('cat /proc/sys/kernel/osrelease').trim();
const control = (label: string) => `[...document.querySelectorAll('select,input')].find(x => (x.closest('label') ?? x.parentElement).innerText.trim().replace(/ \\*$/, '').startsWith(${JSON.stringify(label)}))`;
const set = async (label: string, value: string) => {
	await waitFor(`a field “${label}”`, `return !!${control(label)}`);
	js(`const x = ${control(label)}; const p = Object.getOwnPropertyDescriptor(x.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value'); p.set.call(x, ${JSON.stringify(value)}); x.dispatchEvent(new Event(x.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); x.dispatchEvent(new Event('blur')); x.dispatchEvent(new Event('focusout', { bubbles: true })); return true`);
	await sleep(120);
};
const options = (label: string): string[] => js(`return [...${control(label)}.options].map(o => o.textContent)`);
// what the session has staged, as rpcd keeps it
const staged = () => router('cat /var/run/rpcd/uci-*/network 2>/dev/null || true');

const PLUGIN = '/usr/share/sewr/rpcd/sewr-ext';
const unfail = () => router(`[ -s /tmp/sewr-ext.link ] && { rm -f ${PLUGIN}; ln -s "$(cat /tmp/sewr-ext.link)" ${PLUGIN}; rm -f /tmp/sewr-ext.link /tmp/sewr-ext.real /tmp/sewr-ext.new /tmp/zz-get-fails; /etc/init.d/rpcd restart; } || true`);

async function main() {
	await signIn('root');
	ok('signed in');

	// --- pages past what one list carries
	await waitFor('the twelve pages', `const n = [...document.querySelectorAll('nav a')].map(a => a.textContent); return Array.from({ length: 12 }, (_, i) => 'Big ' + (10 + i)).every(t => n.includes(t))`, 30_000);
	ok('every definition in the menu, those past 256 KiB too');
	await go('/p/zz-big-21', 'The page of big 21');
	await see('Host');

	// --- devices
	await go('/interfaces', 'Add a device');
	await see('vrf0');
	await see('vrf, set up in LuCI');
	await click('Add a device');
	await waitFor('the type', `return !!${control('Type')}`);
	const types = options('Type');
	if (!['VLAN (802.1q)', 'VLAN (802.1ad)', 'MAC VLAN', 'Virtual Ethernet'].every(t => types.includes(t))) throw new Error(`types: ${types}`);
	if (types.includes('Bond')) throw new Error('Bond offered without its module');
	ok('built-ins and the packages\' types, not the one without its module');
	await set('Name', 'br-lan');
	await see('Another bridge is called br-lan');
	await set('Name', 'eth0.10');
	await set('Built on', 'eth0');
	await set('VLAN ID', '10');
	if (!options('Built on').some(o => o.startsWith('br-lan'))) throw new Error('a bridge can\'t be built on');
	await see('VLAN (802.1q) · on eth0 · VLAN 10');
	// offered to an interface as it's typed
	await openRow('lan');
	await waitFor('the device offered to an interface', `return ${control('Device')}?.tagName === 'SELECT' && [...${control('Device')}.options].some(o => o.textContent === 'eth0.10 (VLAN (802.1q))')`);
	ok('a device not yet saved is offered to an interface');
	await openRow('lan');

	await click('Add a device');
	await sleep(200);
	const last = (label: string) => `[...document.querySelectorAll('select,input')].filter(x => (x.closest('label') ?? x.parentElement).innerText.trim().replace(/ \\*$/, '').startsWith(${JSON.stringify(label)})).at(-1)`;
	const setLast = async (label: string, value: string) => {
		js(`const x = ${last(label)}; const p = Object.getOwnPropertyDescriptor(x.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype, 'value'); p.set.call(x, ${JSON.stringify(value)}); x.dispatchEvent(new Event(x.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true })); return true`);
		await sleep(120);
	};
	await setLast('Type', 'macvlan');
	await waitFor('the macvlan\'s own field', `return !!${last('Mode')}`);
	await setLast('Name', 'mac0');
	await setLast('Built on', 'eth0');
	await setLast('Mode', 'bridge');
	await click('Save');
	await see('Bridge (MAC VLANs reach each other directly)');
	await waitFor('it staged', `return !document.querySelector('[aria-invalid=true]')`);
	await sleep(600);
	const delta = staged();
	for (const line of [`ifname='eth0'`, `vid='10'`, `type='8021q'`, `name='eth0.10'`, `type='macvlan'`, `name='mac0'`, `mode='bridge'`]) if (!delta.includes(line)) throw new Error(`not staged: ${line}: ${delta}`);
	ok('rpcd has the options as netifd reads them');

	// staged: a reload still has them
	ab(['reload']);
	await waitFor('the shell', `return !!document.querySelector('nav')`);
	await go('/interfaces', 'eth0.10');
	await see('MAC VLAN · on eth0');
	ok('both devices through a reload, staged');
	await openRow('eth0.10');
	await waitFor('its type fixed', `return ${control('Type')}?.disabled || ${control('Type')}?.readOnly || !${control('Type')}`);
	ok('a saved device\'s type and name stay');
	await openRow('eth0.10');

	// what the module says, on the next open
	router(`: > /lib/modules/${rel()}/bonding.ko`);
	await go('/overview', 'Overview').catch(() => undefined);
	await go('/interfaces', 'Add a device');
	await click('Add a device');
	await waitFor('Bond in the choice', `const x = ${last('Type')}; return !!x && [...x.options].some(o => o.textContent === 'Bond')`);
	ok('a module that came shows its type on the next open');
	router(`rm -f /lib/modules/${rel()}/bonding.ko`);
	const bases = () => Number(js(`return [...document.querySelectorAll('select,input')].filter(x => (x.closest('label') ?? x.parentElement).innerText.trim().startsWith('Built on')).length`));
	const before = bases();
	await setLast('Type', 'bonding');
	await waitFor('the bond\'s policy', `return !!${last('Policy')}`);
	if (bases() !== before - 1) throw new Error('a bond has a base');
	await see('Ports');
	ok('a bond has its policy and ports');

	// a phone
	ab(['set', 'viewport', '390', '800']);
	await sleep(400);
	if (js('return document.documentElement.scrollWidth > innerWidth + 1')) throw new Error('sideways scroll at 390 px');
	ok('no sideways scroll at 390 px');
	ab(['set', 'viewport', '1280', '800']);

	// a get that fails: the pages stay out, it's said, and a try brings them
	ab(['close']);
	session = `${session}-f`;
	router(`p=${PLUGIN}; cp -L $p /tmp/sewr-ext.real; sed "s|const name = req.args.name;|if (access('/tmp/zz-get-fails')) return fail(req, 9); const name = req.args.name;|" /tmp/sewr-ext.real > /tmp/sewr-ext.new
		ls -l $p | sed 's/.* -> //' > /tmp/sewr-ext.link; rm $p; cp /tmp/sewr-ext.new $p; chmod 644 $p; : > /tmp/zz-get-fails; /etc/init.d/rpcd restart`);
	await sleep(2000);
	await signIn('root');
	await see('couldn\'t all be loaded');
	if (js(`return [...document.querySelectorAll('nav a')].some(a => a.textContent.startsWith('Big '))`)) throw new Error('a list shown with files missing');
	ok('a failed get: said, and no page shown from a part of the list');
	router('rm -f /tmp/zz-get-fails');
	await tryExtLoadNow();
	await waitFor('the pages', `return [...document.querySelectorAll('nav a')].filter(a => a.textContent.startsWith('Big ')).length === 12 && !document.body.innerText.includes('couldn\\'t all be loaded')`, 20_000);
	ok('tried again: every page, and nothing more said');

	// failed again: no try while the tab is hidden, one on its return; then
	// nothing to load ends it
	router(': > /tmp/zz-get-fails');
	ab(['close']);
	session = `${session}-h`;
	await signIn('root');
	await see('couldn\'t all be loaded');
	js(`window.lists = 0; const f = window.fetch; window.fetch = (u, i) => { if (String(i?.body).includes('"sewr-ext","list"')) window.lists++; return f(u, i); };
		window.seen = 'hidden'; Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => window.seen }); document.dispatchEvent(new Event('visibilitychange')); return true`);
	await sleep(33_000);
	if (js('return window.lists') !== 0) throw new Error('a retry in a hidden tab');
	ok('no retry while hidden, past the 30 s');
	js(`window.seen = 'visible'; document.dispatchEvent(new Event('visibilitychange')); return true`);
	await waitFor('a retry on return', 'return window.lists > 0', 10_000);
	ok('a retry on the tab\'s return');
	router('mv /usr/share/sewr/ext.d /usr/share/sewr/ext.d.e2e');
	await tryExtLoadNow();
	await waitFor('the words gone', `return !document.body.innerText.includes('couldn\\'t all be loaded')`, 10_000);
	ok('Try now with nothing to load: the words go');
	router('mv /usr/share/sewr/ext.d.e2e /usr/share/sewr/ext.d');
	unfail();
	await sleep(2000);

	// a read-only login
	ab(['close']);
	session = `${session}-r`;
	await signIn('dreader');
	await go('/interfaces', 'Devices');
	await see('vrf0');
	if (js(has('Add a device'))) throw new Error('a read-only login can add one');
	ok('a read-only login sees devices, adds none');
	await waitFor('its pages', `return [...document.querySelectorAll('nav a')].some(a => a.textContent === 'Big 21')`);
	ok('a read-only login has the pages past the list too');
	console.log('all ok');
}

main().catch(e => {
	console.error(`FAIL ${(e as Error).message}`);
	process.exitCode = 1;
}).finally(() => {
	try {
		router(`rm -f /lib/modules/${rel()}/bonding.ko /var/run/rpcd/uci-*/network; [ -d /usr/share/sewr/ext.d.e2e ] && mv /usr/share/sewr/ext.d.e2e /usr/share/sewr/ext.d; true`);
		unfail();
		ab(['close']);
	} catch {
		// the browser went first
	}
});
