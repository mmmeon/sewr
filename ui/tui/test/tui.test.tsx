// The terminal client against core's fake router (core/test/router.ts):
// the navigation, the settings form, the bar's apply with the user's
// confirm, and a session that ends and is signed in again.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey, adminAccess, ANONYMOUS_SID, ASIDE_KINDS, extGuardsNeeds, extListNeeds, PAGES, pageChecks, rebootNeeds, type Session, syncNeeds, Ubus, Uci } from '@sewr/core';
import { board, denied, info, type Section, uciRouter } from '../../core/test/router.ts';
import { Box, Text } from 'ink';
import stringWidth from 'string-width';
import { App } from '../src/app.tsx';
import { wrapText } from '../src/cursor.tsx';
import { Login } from '../src/login.tsx';
import { BUILT_IN_CHECKS } from '../src/pages.ts';
import { Shell } from '../src/shell.tsx';
import { KEY, terminal } from './terminal.ts';

const led = { '.anonymous': true, '.type': 'led', '.name': 'cfg02e1e8', name: 'WAN', sysfs: 'green:wan', trigger: 'none' };

// a router whose session may do everything but what's denied
function setup(denied: string[] = [], more: Record<string, Section[]> = {}) {
	const r = uciRouter(Date.now, {
		...more,
		system: [
			{ '.anonymous': true, '.type': 'system', '.name': 'cfg01e48a', hostname: 'OpenWrt', zonename: 'UTC', timezone: 'GMT0', log_size: '128' },
			{ '.anonymous': false, '.type': 'timeserver', '.name': 'ntp', enabled: '1', enable_server: '0', server: ['0.openwrt.pool.ntp.org'] },
			led,
		],
	});
	for (const c of [...pageChecks(PAGES), ...BUILT_IN_CHECKS, ...rebootNeeds, ...syncNeeds]) if (!denied.includes(accessKey(c))) r.grants.add(accessKey(c));
	r.override = c => (c.object === 'system' && c.method === 'board' ? { result: [0, board] }
		: c.object === 'log' && c.method === 'read' ? { result: [0, { log: [{ id: 1, time: 1791239000123, priority: 30, source: 1, msg: 'dnsmasq[1]: started' }] }] }
		: c.object === 'sewr-monitor' && c.method === 'processes' ? { result: [0, { self: 2, cpu: 'cpu  1 0 0 1 0 0 0 0', users: [], truncated: false, processes: [{ pid: 500, uid: 0, comm: 'sleep', state: 'S', ppid: 1, flags: 0, utime: 0, stime: 0, start: '77', rss: 4096, cmd: 'sleep 600' }] }] }
		: c.object === 'sewr-monitor' && c.method === 'conntrack' ? { result: [0, { text: 'ipv4 2 tcp 6 100 ESTABLISHED src=192.168.1.10 dst=1.1.1.1 sport=1 dport=443 src=1.1.1.1 dst=192.168.1.10 sport=443 dport=1 [ASSURED] mark=0 zone=0 use=2\n', count: 1, limit: 100, truncated: false, max: 262144 }] }
		: c.object === 'sewr-monitor' && c.method === 'dmesg' ? { result: [0, { text: '<6>[   12.500000] br-lan: port 1 entered forwarding state\n<4>[   20.000000] spi-nor: odd\n', uptime: '30.00 10.00\n' }] }
		: undefined);
	return r;
}

const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };

function shell(r: ReturnType<typeof setup>, quit = () => {}) {
	return terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={quit} />, { columns: 110, rows: 44 });
}

// The delays of the timers set while fn runs (the page's polls among them)
async function timersSet(fn: () => Promise<void>): Promise<number[]> {
	const real = globalThis.setTimeout, delays: number[] = [];
	globalThis.setTimeout = ((f: () => void, ms?: number, ...a: unknown[]) => {
		delays.push(ms ?? 0);
		return (real as unknown as (...x: unknown[]) => unknown)(f, ms, ...a);
	}) as typeof setTimeout;
	try {
		await fn();
	} finally {
		globalThis.setTimeout = real;
	}
	return delays;
}

// the System page, its form loaded
async function system(t: ReturnType<typeof shell>) {
	await t.until(/Status\s+Network\s+System/); // rpcd answered
	await t.press(KEY.tab, KEY.tab); // Status, Network, System
	await t.until('Host name');
	await t.until('OpenWrt');
}

// a frame's text as one line, without the boxes' borders
const flat = (f: string) => f.replace(/[│╭╮╰╯─]/g, '').replace(/\s+/g, ' ');

// saved: the bar has the changes, and the form has loaded them (Apply waits until then)
const staged = (t: ReturnType<typeof shell>, text: string) => t.until(f => f.includes(text) && !f.includes('save or reset'));

// sewr's own definitions poll as the code pages did (pollInterval): their
// own poll (the System log's and Processes' 5 s, the Kernel log's 10 s,
// Connections' 20 s), or -i if that's longer (the Processes code page polled
// at -i alone)
for (const [title, key, line, own] of [
	['System log', '5', 'dnsmasq[1]: started', 5000], ['Kernel log', '6', 'br-lan: port 1 entered forwarding state', 10_000], ['Processes', '7', 'sleep 600', 5000],
	['Connections', '9', '192.168.1.10', 20_000],
] as const) {
	test(`${title}: polled every ${own / 1000} s, or at -i when that is longer`, async () => {
		for (const [intervalMs, poll, not] of [[60_000, 60_000, own], [1000, own, 1000]]) {
			const r = setup();
			const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={intervalMs} onQuit={() => {}} />, { columns: 110, rows: 44 });
			try {
				// (the pages are in: Connections, 9, is past the bar's width, its key opens it all the same)
				await t.until(/7 Processes/);
				const delays = await timersSet(async () => {
					await t.press(key);
					await t.until(line);
					await new Promise(res => setImmediate(res));
				});
				assert.ok(delays.includes(poll), `${intervalMs}: ${delays.join(' ')}`);
				assert.ok(!delays.includes(not), `${intervalMs}: ${delays.join(' ')}`);
			} finally {
				t.unmount();
			}
		}
	});
}

test('navigation: pages by group; pages the ACL doesn\'t grant are left out, and the page list says why', async () => {
	const r = setup(['ubus:sewr-monitor:processes', 'ubus:sewr-monitor:conntrack']);
	const t = shell(r);
	try {
		let f = await t.until('not allowed');
		assert.match(f, /router · TP-Link Archer A7 v5 · root/);
		assert.match(f, /Status\s+Network\s+System/);
		assert.match(f, /1 Overview .* 2 Graphs .* 3 Wireless clients .* 4 Channel scan .* 5 System log .* 6 Kernel log .* 7 Routing/);
		assert.doesNotMatch(f, /Processes|Connections/);
		// sewr's own definition: the sign-in asked its call (log read), so its rows show
		await t.press('5');
		f = await t.until('dnsmasq[1]: started');
		assert.match(f, /daemon\.info/);
		assert.match(f, /Severity\s+All/);
		// the Kernel log too (sewr-monitor dmesg): its note, its lines newest first, Severity
		await t.press(KEY.right);
		f = await t.until('br-lan: port 1 entered forwarding state');
		assert.match(f, /Newest 64 KiB of dmesg/);
		assert.ok(f.indexOf('spi-nor: odd') < f.indexOf('br-lan: port 1'), f);
		assert.match(f, /kern\.warn\s+spi-nor: odd/);
		assert.match(f, /Severity\s+All/);
		await t.press('g');
		f = await t.until('Not shown');
		assert.match(f.replace(/\s+/g, ' '), /Not shown \(no access\): Processes, Connections\. ACL groups: private-sewr-watch-processes, private-sewr-watch-hosts\./);
		await t.press(KEY.down, KEY.down, KEY.down, KEY.enter); // past Routing and Health: the first Network page
		await t.until('Bridges');
	} finally {
		t.unmount();
	}
});

test('navigation: the pages in the groups the login has them in (the web\'s settings), the rest in sewr\'s', async () => {
	const r = setup();
	const was = r.override!;
	// (asides: the terminal keeps the login's for the tests after this one)
	r.override = c => (c.object === 'sewr' && c.method === 'prefs' ? { result: [0, { user: 'root', prefs: { asides: [...ASIDE_KINDS], menu: { groups: [{ name: 'Daily', pages: ['/log', '/system'] }] } } }] } : was(c));
	const t = shell(r);
	try {
		await t.until(/Daily\s+Status\s+Network\s+System/);
	} finally {
		t.unmount();
	}
});

test('form: text with an inline error, a time zone picked by typing, a flag and a list entry; Save stages them', async () => {
	const r = setup();
	const t = shell(r);
	try {
		await system(t);
		// the host name: typed into, an error once left
		await t.press(KEY.enter, KEY.backspace, KEY.backspace, KEY.backspace, KEY.backspace, KEY.backspace, KEY.backspace, KEY.backspace);
		await t.type('bad name');
		await t.press(KEY.enter);
		await t.until('Not a valid host name');
		await t.press(KEY.enter);
		await t.press(...Array(8).fill(KEY.backspace));
		await t.type('lab');
		await t.press(KEY.enter);
		await t.until(f => !f.includes('Not a valid host name') && f.includes('lab'));
		// the time zone: typed to filter, Enter picks
		await t.press(KEY.down, KEY.enter);
		await t.until('type to filter');
		await t.type('berl');
		await t.until('Europe/Berlin');
		await t.press(KEY.enter);
		await t.until(/Time zone\s+Europe\/Berlin/);
		// NTP off, a second server
		await t.press(KEY.down, KEY.down);
		await t.until(/› Set the clock from NTP servers\s+\[x\]/);
		await t.press(KEY.enter);
		await t.until(/Set the clock from NTP servers\s+\[ \]/);
		await t.press(KEY.down, KEY.down, KEY.enter, KEY.down, KEY.enter);
		await t.type('time.example');
		await t.press(KEY.enter, KEY.escape);
		await t.until(/NTP servers\s+0\.openwrt\.pool\.ntp\.org, time\.example/);
		assert.match(t.frame(), /unsaved edits/);
		// a field being typed into keeps the shell's keys: q is text there
		await t.press(KEY.up, KEY.up, KEY.up, KEY.up, KEY.up, KEY.enter);
		await t.type('q');
		await t.press(KEY.enter);
		await t.until(/Host name \*\s+labq/);
		await t.press('s');
		await staged(t, 'unapplied changes');
		assert.deepEqual(r.changes('system').filter(([op]) => op === 'set').map(([, , o, v]) => [o, v]), [
			['hostname', 'labq'], ['zonename', 'Europe/Berlin'], ['timezone', 'CET-1CEST,M3.5.0,M10.5.0/3'], ['enabled', '0'],
		]);
		assert.ok(r.changes('system').some(([op, , o, v]) => op === 'list-add' && o === 'server' && v === 'time.example'));
	} finally {
		t.unmount();
	}
});

test('apply: the countdown waits for y, then the changes are kept', async () => {
	const r = setup();
	const t = shell(r);
	try {
		await system(t);
		await t.press(KEY.enter, KEY.backspace, KEY.backspace, KEY.backspace);
		await t.type('Box');
		await t.press(KEY.enter, 's');
		await staged(t, '1 unapplied change');
		assert.match(t.frame(), /a apply · x revert… · L list/);
		// a field being typed into has the keys: the bar's are text there
		await t.press(KEY.enter);
		let f = await t.until('leave the field first');
		assert.doesNotMatch(f, /^ a apply/m);
		await t.press(KEY.escape);
		await t.until(/^ a apply · x revert… · L list/m);
		await t.press('L');
		await t.until('system.cfg01e48a.hostname = \'OpenBox\'');
		await t.press('a');
		f = await t.until('y keep the changes');
		assert.match(f.replace(/\s+/g, ' '), /Applied\. Check that everything works, then keep the changes: the router puts the old settings back in \d+ s unless you do\. If sewr quits or loses the connection first, the router rolls back by itself\. If the router restarts before you confirm, these changes are kept\./);
		assert.ok(r.slot);
		// y counts once the bar has asked for a moment: one held or typed ahead doesn't keep them
		await new Promise(res => setTimeout(res, 50));
		await t.press('y');
		await t.until('press y again');
		assert.ok(r.slot);
		await new Promise(res => setTimeout(res, 600));
		// a y pasted with its newline (one read) is text, not the answer
		await t.press('y\r');
		await new Promise(res => setTimeout(res, 50));
		assert.ok(r.slot);
		assert.match(t.frame(), /y keep the changes/);
		await t.press('y');
		f = await t.until('Changes applied.', 8000);
		assert.equal(r.slot, null);
		assert.equal(r.last?.result, 'confirmed');
	} finally {
		t.unmount();
	}
});

test('a page short of rows during an apply: the note above the form whole, nothing drawn over its lines', async () => {
	const r = setup();
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 50, rows: 20 });
	try {
		await system(t);
		await t.press(KEY.enter, KEY.backspace, KEY.backspace, KEY.backspace);
		await t.type('Box');
		await t.press(KEY.enter, 's');
		await staged(t, '1 unapplied change');
		await t.press('a');
		const f = await t.until('y keep the changes');
		await new Promise(res => setTimeout(res, 100));
		for (const g of [f, t.frame()]) {
			const page = g.split('\n').slice(3, 3 + pageRows(g));
			assert.match(flat(page.join('\n')), /An apply is under way: changes wait until it's done\./, g);
			// the scroll markers on lines of their own
			for (const l of page.filter(x => /more/.test(x))) assert.match(l, /^\s+[↑↓] \d+ more\s*$/, g);
			fits(t, 50, 20);
		}
	} finally {
		t.unmount();
	}
});

test('a list with room for two lines: one, and a row saying how many more (Startup at 50x20 during an apply)', async () => {
	const r = setup();
	const names = ['boot', 'cron', 'dnsmasq', 'dropbear', 'firewall', 'log', 'network', 'odhcpd', 'rpcd', 'sysntpd', 'uhttpd'];
	const before = r.override!;
	r.override = c => (c.object === 'rc' && c.method === 'list' ? { result: [0, Object.fromEntries(names.map((n, i) => [n, { start: 10 + i, enabled: true, running: true }]))] } : before(c));
	r.staged.push(['system', 'set', 'cfg01e48a', 'hostname', 'Box']);
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 50, rows: 20 });
	try {
		await t.until(/Status\s+Network\s+System/);
		await t.press(KEY.tab, KEY.tab, '3');
		await t.until('dnsmasq');
		await t.press('a');
		await t.until(f => /keep the changes|Apply them anyway/.test(f));
		if (/Apply them anyway/.test(t.frame())) {
			await new Promise(res => setTimeout(res, 600));
			await t.press('y');
		}
		const f = await t.until('y keep the changes');
		const page = f.split('\n').slice(3, 3 + pageRows(f));
		assert.equal(page.filter(l => /^\s+[›\s] [▸▾] /.test(l)).length, 1, f);
		assert.ok(page.some(l => /^\s+↓ \d+ more$/.test(l)), f);
		// (a row as wide as the terminal or wider is cut by the page's own layout: not checked here)
		assert.ok(t.frames().every(g => g.split('\n').length < 20));
	} finally {
		t.unmount();
	}
});

test('a page shorter than its notes: they\'re drawn whole, the list\'s lines not over them (Wireless at 50x14)', async () => {
	const r = setup();
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 50, rows: 14 });
	try {
		await t.until(/Status\s+Network\s+System/);
		await t.press(KEY.tab, '2');
		const drawn = (g: string) => g.includes('Radios') && !g.includes('Loading…');
		await t.until(drawn);
		await new Promise(res => setTimeout(res, 200));
		for (const f of t.frames().filter(drawn)) {
			const page = flat(f.split('\n').slice(3).join('\n'));
			assert.match(page, /This router has no \/etc\/config\/wireless: the system found no Wi-Fi hardware, so there's nothing to set up here\./, f);
			assert.doesNotMatch(f, /more\S/, f);
		}
		fits(t, 50, 14);
	} finally {
		t.unmount();
	}
});

// Routing with many rules and routes in other tables, in a terminal of
// columns x rows: its frames once it's drawn
async function routing(columns: number, rows: number) {
	const r = setup();
	const before = r.override!;
	const rules = Array.from({ length: 20 }, (_, n) => `${100 + n}:\tfrom 10.${n}.0.0/16 lookup t${n}`).join('\n');
	const routes = Array.from({ length: 20 }, (_, n) => `default via 10.8.0.${n + 1} dev wg0 table t${n} proto static`).join('\n');
	r.override = c => (c.object === 'sewr-monitor' && c.method === 'routes' ? { result: [0, { ipv4: { text: '', truncated: false }, ipv6: { text: '', truncated: false } }] }
		: c.object === 'sewr-monitor' && c.method === 'policy' ? { result: [0, { rules: { text: `${rules}\n`, truncated: false }, routes: { text: `${routes}\n`, truncated: false } }] }
		: c.object === 'sewr-monitor' && c.method === 'neighbours' ? { result: [0, { text: '', truncated: false }] }
		: before(c));
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns, rows });
	try {
		await t.until(/Status\s+Network\s+System/);
		await t.press('8');
		// (laid out first: the headings, loading, then the tables)
		const drawn = (f: string) => f.includes('Policy routing') && !f.includes('Loading…');
		await t.until(drawn);
		await new Promise(res => setTimeout(res, 100));
		fits(t, columns, rows);
		return t.frames().filter(drawn);
	} finally {
		t.unmount();
	}
}

// the page's lines in a frame: after the header, the pages and the blank line, up to the keys line
const pageLines = (f: string) => {
	const lines = f.split('\n').map(l => l.trim());
	return lines.slice(3, lines.findIndex(l => l.startsWith('q quit')));
};

test('Routing laid out before its reply (80x24): its headings, each loading, then filled in place', async () => {
	const r = setup();
	let release!: () => void;
	const held = new Promise<void>(res => (release = res));
	// sewr-monitor's replies wait until released
	const hold = (u: typeof r.ubus) => {
		const batch = u.batch.bind(u), made = u.with.bind(u);
		u.batch = (async (calls: Parameters<typeof batch>[0]) => {
			if (calls.some(c => c.object === 'sewr-monitor')) await held;
			return batch(calls);
		}) as typeof u.batch;
		u.with = o => hold(made(o));
		return u;
	};
	hold(r.ubus);
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 80, rows: 24 });
	try {
		await t.until(/Status\s+Network\s+System/);
		await t.press('8');
		const f = await t.until('Neighbours');
		assert.deepEqual(pageLines(f).filter(l => !/no password/.test(l) && l), ['Routes', 'Loading…', 'Policy routing', 'Loading…', 'Neighbours', 'Loading…'], f);
		release();
		const filled = await t.until(/updated/);
		assert.match(filled, /Routes\n.*Not shown: not available on this router\./);
		assert.doesNotMatch(filled, /Loading…/);
		fits(t, 80, 24);
	} finally {
		t.unmount();
	}
});

test('Routing fits 80x24: each table some of its rows and how many more, its last line in view', async () => {
	for (const f of await routing(80, 24)) {
		const page = pageLines(f).filter(l => !/no password/.test(l));
		// each heading and label on a line of its own, none drawn over
		for (const h of ['Routes', 'IPv4', 'IPv6', 'Policy routing', 'IPv4 rules', 'Other tables']) assert.ok(page.includes(h), `${h}:\n${f}`);
		assert.deepEqual(page.filter(l => /^… \d+ more$/.test(l)), ['… 18 more', '… 18 more'], f);
		// short of rows: the blank lines between the sections and the footer gave way, not the end
		assert.match(page.filter(l => l).at(-1)!, /private-sewr-watch-hosts grant\.$/, f);
	}
});

test('a page taller than its rows is cut at the bottom, not shrunk: no line drawn over another (Routing at 60x14)', async () => {
	for (const f of await routing(60, 14)) {
		const page = pageLines(f).filter(l => !/no password/.test(l));
		// the page's first lines whole, in order, as many as there's room for
		const want = ['Routes', 'IPv4', 'None.', 'IPv6', 'None.', 'Policy routing', 'IPv4 rules', 'Priority  Rule'];
		assert.ok(page.length >= 5, f);
		assert.deepEqual(page.slice(0, Math.min(page.length, want.length)), want.slice(0, Math.min(page.length, want.length)), f);
		assert.doesNotMatch(f, /IPv4es|rulesting/, f);
	}
});

// a router whose committed configs have what the checks before applying
// look at (core's preflight)
function checkedRouter() {
	const conf = (type: string, name: string, options: Record<string, string>) => ({ '.anonymous': !/^[a-z]+$/.test(name), '.type': type, '.name': name, ...options });
	const r = uciRouter(Date.now, {
		system: [{ '.anonymous': true, '.type': 'system', '.name': 'cfg01e48a', hostname: 'OpenWrt' }],
		network: [
			conf('interface', 'lan', { proto: 'static', ipaddr: '192.168.1.1/24' }),
		],
		dhcp: [
			conf('dhcp', 'lan', { interface: 'lan', start: '100', limit: '150' }),
			conf('host', 'cfg02fe2c', { name: 'laptop', mac: '00:00:5e:00:53:01', ip: '192.168.1.20' }),
			conf('host', 'cfg03fe2c', { name: 'printer', mac: '00:00:5e:00:53:02', ip: '192.168.1.21' }),
		],
		firewall: [
			conf('zone', 'cfg00dc81', { name: 'lan', network: 'lan' }),
			conf('zone', 'cfg01dc81', { name: 'wan', network: 'lan6' }),
			conf('rule', 'cfg0292bd', { name: 'Allow-Ping', src: 'wan', proto: 'icmp', target: 'ACCEPT' }),
		],
		wireless: [conf('wifi-device', 'radio0', { type: 'mac80211', band: '5g' }),
			conf('wifi-iface', 'default_radio0', { device: 'radio0', mode: 'ap', ssid: 'Home', encryption: 'psk2', key: 'a passphrase' })],
	});
	for (const c of [...pageChecks(PAGES), ...syncNeeds]) r.grants.add(accessKey(c));
	// (the overview has its system part: the page fills its rows)
	r.override = c => (c.object === 'system' ? { result: [0, c.method === 'board' ? board : info] } : undefined);
	return r;
}

test('the bar says what the staged settings get wrong that the committed ones didn\'t (core\'s preflight)', async () => {
	const r = checkedRouter();
	await new Uci(r.ubus).set('dhcp', 'lan', { start: '250' });
	const t = shell(r);
	try {
		const f = flat(await t.until('DHCP range'));
		// in full, not cut at the width; zone wan's missing lan6 was there already
		assert.match(f, /1 unapplied change lan's DHCP range \(from 250, 150 addresses\) doesn't fit in its subnet, 192\.168\.1\.0\/24: it would end past 192\.168\.1\.254, the subnet's last address\./);
		assert.doesNotMatch(f, /lan6/);
		assert.match(f, /a apply · x revert/, 'it doesn\'t hold the apply');
	} finally {
		t.unmount();
	}
});

// the rows the page has in a frame: between the shell's three top rows and the bar's border
const pageRows = (f: string) => f.split('\n').findIndex(l => /^\s*─{10}/.test(l)) - 3;

test('the bar\'s findings take only the rows the page leaves; its open list the page\'s rows too, changes then findings', async () => {
	const r = checkedRouter();
	const uci = new Uci(r.ubus);
	await uci.set('network', 'lan', { ipaddr: '192.168.5.1/24' }); // both leases left behind
	await uci.set('firewall', 'cfg0292bd', { src: 'dmz' });
	await uci.set('wireless', 'default_radio0', { encryption: 'none' });
	for (const [columns, rows] of [[80, 24], [60, 24], [50, 20], [120, 45]]) {
		const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns, rows });
		try {
			// (Health's warning is a notice: its row above the keys line counts)
			let f = await t.until(g => /Health: 1 warning/.test(g) && /unapplied changes/.test(g));
			await new Promise(res => setTimeout(res, 100));
			f = t.frame();
			fits(t, columns, rows);
			assert.ok(pageRows(f) >= 8, `${columns}x${rows}: the page has ${pageRows(f)} rows:\n${f}`);
			// what isn't shown is counted, and where it's listed said; at
			// 50x20 the page's 8 rows, the notice row and the apply notes
			// leave the findings no row, not even the count's (L still lists them)
			assert.match(flat(f), /L lists \d more/, `${columns}x${rows}`);
			if (columns === 50) {
				// short of rows (the Health notice's row among them): the count
				// stays, the last apply note gives way to it and is counted
				assert.match(f, /^ L lists 3 more problems, 1 more warning and 1 m…$/m, f); // (cut at the width: the count first)
				assert.doesNotMatch(f, /Applying reloads the firewall/, f);
				assert.match(f, /Applying restarts lan/, f);
			}
			else assert.doesNotMatch(flat(f), /more notes?\./, `${columns}x${rows}: with room, no apply note gives way`);
			if (columns === 120) {
				assert.match(flat(f), /The static lease of laptop, 192\.168\.1\.20, isn't in a subnet with a DHCP server \(192\.168\.5\.0\/24\)\./);
				assert.match(flat(f), /Rule “Allow-Ping” names zone “dmz”, which doesn't exist: the firewall skips it\./);
				assert.match(flat(f), /L lists 1 more warning\./);
			}
			// the list: it may take the page's rows; the changes, then the
			// findings (the bar's go meanwhile), wrapped and indented
			await t.press('L');
			f = await t.until(g => /hide the list/.test(g));
			await new Promise(res => setTimeout(res, 100));
			f = t.frame();
			// (the list open, the bar has room: every apply note in it again)
			if (columns === 50) assert.match(f, /Applying reloads the firewall/, f);
			fits(t, columns, rows);
			assert.doesNotMatch(flat(f), /L lists \d/);
			const lines = f.split('\n');
			const firstChange = lines.findIndex(l => /^ {3}(network|firewall|wireless)\./.test(l));
			const firstFinding = lines.findIndex(l => /^ {3}The static lease of laptop/.test(l));
			assert.ok(firstChange > 0, `${columns}x${rows}: a change in the list:\n${f}`);
			if (columns === 80 && rows === 24) {
				// all of it: the three changes and the four findings
				assert.equal(lines.filter(l => /^ {3}(network|firewall|wireless)\./.test(l)).length, 3, f);
				for (const re of [/The static lease of laptop/, /The static lease of printer/, /Rule “Allow-Ping” names zone “dmz”/, /The Wi-Fi network Home has no password now/])
					assert.match(flat(f), re, f);
				assert.doesNotMatch(f, /… \d+ more/);
				// the page hides meanwhile, rather than show a few rows of itself
				// (what's left above the bar blank: the bar is at the bottom)
				assert.deepEqual(f.split('\n').slice(3, 3 + pageRows(f)).filter(l => l.trim()), [], f);
			}
			if (firstFinding > 0) {
				assert.ok(firstChange < firstFinding, `${columns}x${rows}: the changes before the findings:\n${f}`);
				// a finding wrapped: its next row indented as its first
				assert.match(lines[firstFinding + 1], /^ {3}\S/, `${columns}x${rows}:\n${f}`);
			} else assert.match(flat(f), /… \d+ more/, `${columns}x${rows}: what doesn't fit counted`);
		} finally {
			t.unmount();
		}
	}
	// a terminal tall enough has the whole list
	const tall = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 80, rows: 60 });
	try {
		await tall.until('L lists 1');
		await tall.press('L');
		const f = flat(await tall.until('no password now'));
		assert.match(f, /The Wi-Fi network Home has no password now: anyone in range can join it\./);
		assert.match(f, /network\.lan\.ipaddr/);
		fits(tall, 80, 60);
	} finally {
		tall.unmount();
	}
});

test('apply: edits made while Apply checks the staged changes hold it, and the bar says so', async () => {
	const r = setup();
	// requests wait while hold is set (the check before applying)
	let hold: Promise<void> | undefined;
	const fetch = async (url: string, init: RequestInit) => {
		await hold;
		return r.fetch(url, init);
	};
	const t = terminal(<Shell ubus={new Ubus({ url: '/ubus', fetch })} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 110, rows: 44 });
	try {
		await system(t);
		await t.press(KEY.enter);
		await t.type('x');
		await t.press(KEY.enter, 's');
		await staged(t, '1 unapplied change');
		let release!: () => void;
		hold = new Promise(res => release = res);
		await t.press('a');
		await t.press(KEY.enter);
		await t.type('y');
		await t.press(KEY.enter);
		await t.until('save or reset this page');
		hold = undefined;
		release();
		await t.until('Not applied: this page\'s edits changed while the changes were checked.');
		assert.equal(r.calls.filter(c => c === 'sewr.apply').length, 0);
	} finally {
		t.unmount();
	}
});

test('revert isn\'t offered while a Save is staging: the question would leave it out', async () => {
	const r = setup();
	const t = shell(r);
	try {
		await system(t);
		await t.press(KEY.enter);
		await t.type('x');
		await t.press(KEY.enter, 's');
		await staged(t, '1 unapplied change');
		await t.press(KEY.down, KEY.enter);
		await t.type('berl');
		await t.press(KEY.enter);
		await t.until(/Time zone\s+Europe\/Berlin/);
		await t.burst('s', 'x');
		await staged(t, '3 unapplied changes');
		await new Promise(res => setTimeout(res, 100));
		assert.doesNotMatch(t.frame(), /Revert/);
	} finally {
		t.unmount();
	}
});

// every frame drawn fits the terminal: a row to spare, no line wider than it
function fits(t: ReturnType<typeof terminal>, columns: number, rows: number) {
	for (const f of t.frames()) {
		const lines = f.split('\n');
		assert.ok(lines.length < rows, `${lines.length} rows of ${rows}:\n${f}`);
		for (const l of lines) assert.ok(stringWidth(l) <= columns, `wider than ${columns}: ${l}`);
	}
}

test('the frame fits the terminal: the bar\'s list, a question over it, the page list', async () => {
	const r = setup();
	for (let i = 0; i < 40; i++) r.staged.push(['system', 'set', 'cfg01e48a', `opt${i}`, `v${i}`]);
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 80, rows: 30 });
	try {
		await t.until('40 unapplied changes');
		await t.press(KEY.tab, KEY.tab);
		await t.until('Host name');
		await t.press('L');
		// (the list takes the page's rows too: more than fit them)
		let f = await t.until('opt0');
		assert.match(f, /… \d+ more/);
		await t.press('x');
		await t.until('Revert 40 unapplied changes?');
		await t.press(KEY.escape);
		await t.until(f => !f.includes('Revert 40'));
		await t.press('L', 'g');
		// it scrolls: the cursor's page (this one) in view
		f = await t.until('esc back');
		assert.match(f, /↑ \d+ more[\s\S]*System\n {2,}System/);
		await t.press(...Array(25).fill(KEY.up));
		f = await t.until(/Status\n {2,}Overview/);
		assert.match(f, /↓ \d+ more/);
		fits(t, 80, 30);
	} finally {
		t.unmount();
	}
});

test('while the bar\'s open list hides the page, the page has no keys: nothing changes or is staged, and l closes the list', async () => {
	const r = setup();
	for (let i = 0; i < 40; i++) r.staged.push(['system', 'set', 'cfg01e48a', `opt${i}`, `v${i}`]);
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 80, rows: 30 });
	try {
		await t.until('40 unapplied changes');
		await t.press(KEY.tab, KEY.tab);
		await t.until('Host name');
		await t.press('L');
		let f = await t.until('hide the list');
		assert.doesNotMatch(f, /Host name/, 'the page hides');
		// a flag flipped and saved, a field opened: none of it
		await t.press(...Array(5).fill(KEY.down), KEY.enter, 's');
		await new Promise(res => setTimeout(res, 200));
		await t.press(KEY.enter);
		await new Promise(res => setTimeout(res, 100));
		assert.equal(r.changes('system').length, 40, 'nothing staged');
		// l is the bar's still: the list closes, the page as it was
		await t.press('L');
		f = await t.until(g => g.includes('Host name') && !g.includes('hide the list'));
		assert.doesNotMatch(f, /unsaved edits|type to filter|enter done/);
		assert.equal(r.changes('system').length, 40);
	} finally {
		t.unmount();
	}
});

test('the page list (g) over the bar\'s open list: the frame whole, the menu\'s rows all there', async () => {
	const r = setup();
	for (let i = 0; i < 40; i++) r.staged.push(['system', 'set', 'cfg01e48a', `opt${i}`, `v${i}`]);
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 80, rows: 30 });
	try {
		await t.until('40 unapplied changes');
		await t.press('L');
		await t.until('hide the list');
		await t.press('g');
		const f = await t.until('esc back');
		await new Promise(res => setTimeout(res, 100));
		const lines = t.frame().split('\n');
		fits(t, 80, 30);
		assert.match(lines[0], /router · TP-Link Archer A7 v5 · root/, t.frame());
		const menuEnd = lines.findIndex(l => /esc back/.test(l));
		const border = lines.findIndex(l => /^\s*─{10}/.test(l));
		assert.ok(menuEnd > 0 && border > menuEnd, `the menu above the bar:\n${t.frame()}`);
		// the menu its rows (the page's), scrolled within them
		assert.ok(border - 3 >= 8, `the menu's rows:\n${f}`);
		assert.ok(lines.slice(3, menuEnd).some(l => l.trim() === 'Status') && lines.slice(3, menuEnd).some(l => /more/.test(l)), `the menu:\n${f}`);
		assert.ok(lines.some(l => /40 unapplied changes/.test(l)), t.frame());
	} finally {
		t.unmount();
	}
});

test('the bar\'s list masks secret values: no key or password in any frame', async () => {
	const r = setup();
	const secret = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=';
	r.staged.push(['system', 'set', 'cfg01e48a', 'private_key', secret], ['system', 'set', 'cfg01e48a', 'password', 'hunter22'],
		['system', 'set', 'cfg01e48a', 'hostname', 'shown']);
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 100, rows: 40 });
	try {
		await t.until('3 unapplied changes');
		await t.press(KEY.tab, KEY.tab);
		await t.until('Host name');
		await t.press('L');
		const f = await t.until("hostname = 'shown'");
		assert.match(f, /private_key = ••••/);
		for (const fr of t.frames()) assert.ok(!fr.includes(secret) && !fr.includes('hunter22'));
	} finally {
		t.unmount();
	}
});

test('the frame fits a small terminal, a question and a long note wrapped in it', async () => {
	const r = setup();
	r.staged.push(['system', 'set', 'cfg01e48a', 'hostname', 'x']);
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 30, rows: 16 });
	try {
		await t.until('1 unapplied change');
		await t.press(KEY.tab, KEY.tab);
		await t.until('Host name');
		await t.press('x');
		await t.until('Revert');
		await t.press(KEY.escape);
		await t.press('q');
		await t.until('Quit sewr?');
		fits(t, 30, 16);
	} finally {
		t.unmount();
	}
});

test('the frame fits a small terminal while the sign-in is asked for: its password and keys in view, a wrong password\'s error too', async () => {
	const r = setup();
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 40, rows: 16 });
	try {
		await t.until(/Status\s+Network\s+System/); // rpcd answered
		await t.press(KEY.tab, KEY.tab);
		await t.until(/Host name \*\s+Op/);
		await t.press(KEY.enter);
		await t.type('x');
		await t.press(KEY.enter, 's');
		await staged(t, '1 unapplied change');
		r.expired = true;
		await t.press(KEY.tab, KEY.tab, KEY.tab);
		let f = await t.until('enter sign in', 8000);
		assert.match(f, /Password/);
		assert.match(f, /1 unapplied change/);
		await new Promise(res => setTimeout(res, 50)); // the sign-in takes keys once it's on screen
		r.expired = false;
		r.override = c => (c.object === 'session' && c.method === 'login' ? { result: [6] } : undefined); // a wrong password
		await t.type('pw');
		await t.press(KEY.enter);
		f = await t.until('wrong username');
		assert.match(f, /Password/);
		assert.match(f, /enter sign in/);
		assert.match(f, /1 unapplied change/);
		fits(t, 40, 16);
	} finally {
		t.unmount();
	}
});

test('the sign-in in place of the page takes the keys line\'s rows, and a wrong password\'s error the bar\'s list\'s', async () => {
	const r = setup();
	for (let i = 0; i < 12; i++) r.staged.push(['system', 'set', 'cfg01e48a', `opt${i}`, `v${i}`]);
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 40, rows: 20 });
	try {
		await t.until('12 unapplied changes');
		await t.press(KEY.tab, KEY.tab);
		await t.until('Host name');
		await t.press('L');
		await t.until('opt0');
		r.expired = true;
		await t.press(KEY.backTab); // to Network: the next group, Plugins, opens on sewr's own settings, which ask the router nothing
		// the shell's keys line isn't shown under the sign-in: its row is the list's
		let f = await t.until('enter sign in', 8000);
		assert.match(f, /User\s+root\n\s+Password/);
		assert.match(f, /opt0/);
		await new Promise(res => setTimeout(res, 50)); // the sign-in takes keys once it's on screen
		r.expired = false;
		r.override = c => (c.object === 'session' && c.method === 'login' ? { result: [6] } : undefined); // a wrong password
		await t.type('pw');
		await t.press(KEY.enter);
		// the error's row is the list's: the sign-in keeps its blank lines
		f = await t.until('wrong username');
		assert.match(f, /Password\s*\n\s*\n\s+wrong username/);
		assert.doesNotMatch(f, /opt0/);
		fits(t, 40, 20);
	} finally {
		t.unmount();
	}
});

test('the first sign-in fits a small terminal too, a wrong password\'s error with it', async () => {
	const r = setup();
	r.override = c => (c.object === 'session' && c.method === 'login' ? { result: [6] } : undefined); // a wrong password
	const t = terminal(<App ubus={r.ubus} origin="https://192.0.2.1" user="root" intervalMs={60_000} />, { columns: 40, rows: 7 });
	try {
		await t.until('enter sign in');
		await t.press('p', 'w', KEY.enter);
		const f = await t.until('wrong username');
		assert.match(f, /Password[\s\S]*enter sign in/);
		fits(t, 40, 7);
	} finally {
		t.unmount();
	}
});

test('text wraps by the columns it takes: wide characters two', () => {
	const lines = wrapText('路由器 名称 是 很长的名字的路由器 ok', 8);
	for (const l of lines) assert.ok(stringWidth(l) <= 8, l);
	// (a space that fits stays at the line's end, as Ink draws it)
	assert.deepEqual(lines, ['路由器 ', '名称 是 ', '很长的名', '字的路由', '器 ok']);
});

test('text wraps into the rows Ink draws it in: a full line\'s space on the next', async () => {
	const texts = ['3 unapplied changes · save or reset this page\'s edits to apply · settings are edited elsewhere', '路由器 名称 是 很长的名字的路由器 ok'];
	const cases = texts.flatMap(text => Array.from({ length: 50 }, (_, k) => ({ text, width: k + 4 })));
	const t = terminal(<Box flexDirection="column">{cases.map((c, k) => <Box key={k} flexDirection="column"><Text>---</Text><Box width={c.width}><Text wrap="wrap">{c.text}</Text></Box></Box>)}</Box>, { columns: 100, rows: 5000 });
	try {
		const drawn = (await t.until('---')).split('---').slice(1).map(r => r.replace(/^\n|\n$/g, '').split('\n').length);
		const wrong = cases.filter((c, k) => wrapText(c.text, c.width).length !== drawn[k]).map(c => `${c.width}: ${wrapText(c.text, c.width).length} ${c.text.slice(0, 10)}`);
		assert.deepEqual(wrong, []);
	} finally {
		t.unmount();
	}
});

test('quit while an apply waits asks first and says the router rolls back by itself', async () => {
	const r = setup();
	let quit = 0;
	const t = shell(r, () => quit++);
	try {
		await system(t);
		await t.press(KEY.enter);
		await t.type('2');
		await t.press(KEY.enter, 's');
		await staged(t, '1 unapplied change');
		await t.press('a');
		await t.until('y keep the changes');
		await t.press('q');
		const f = await t.until('Quit sewr?');
		assert.match(flat(f), /Quitting now leaves the applied changes unconfirmed: the router undoes them in \d+ s\./);
		await t.press('n');
		await t.until(f => !f.includes('Quit sewr?'));
		assert.equal(quit, 0);
		await t.press('u');
		await t.until('The old settings are back.', 5000);
	} finally {
		t.unmount();
	}
});

test('Ctrl-C asks before quitting, also while a field is typed into; a second one quits', async () => {
	const r = setup();
	let quit = 0;
	const t = shell(r, () => quit++);
	try {
		await system(t);
		await t.press(KEY.enter);
		await t.type('x');
		await t.press('\x03');
		const f = await t.until('Quit sewr?');
		assert.match(flat(f), /Quit sewr\? System has unsaved edits\./);
		await t.press('n');
		await t.until(f => !f.includes('Quit sewr?'));
		await t.type('y'); // the field has the keys again
		await t.until(/Host name \*\s+OpenWrtxy/);
		await t.press('\x03');
		await t.until('Quit sewr?');
		assert.equal(quit, 0);
		await t.press('\x03');
		await t.until(() => quit === 1);
	} finally {
		t.unmount();
	}
});

// Ink hands a Ctrl or Alt chord to every listener as its letter
test('Ctrl chords aren\'t the page\'s, the bar\'s or the shell\'s keys: no save, apply, revert, page list or quit', async () => {
	const r = setup();
	const t = shell(r);
	try {
		await system(t);
		await t.press(KEY.enter);
		await t.type('x');
		await t.press(KEY.enter);
		await t.until('unsaved edits');
		await t.press('\x13', '\x1bs'); // Ctrl-S, Alt-S
		await new Promise(res => setTimeout(res, 100));
		assert.doesNotMatch(t.frame(), /unapplied change/);
		await t.press('s');
		await staged(t, '1 unapplied change');
		await t.press('\x01', '\x18', '\x07', '\x11'); // Ctrl-A, Ctrl-X, Ctrl-G, Ctrl-Q
		await new Promise(res => setTimeout(res, 100));
		assert.doesNotMatch(t.frame(), /Revert 1 unapplied change\?|keep the changes|choose · enter open|Quit sewr\?/);
		assert.equal(r.calls.filter(c => c === 'sewr.apply').length, 0);
		await t.press('x'); // the letter is still the bar's
		await t.until('Revert 1 unapplied change?');
	} finally {
		t.unmount();
	}
});

test('quitting signs out with polls stopped: a session the sign-out ends isn\'t asked for again', async () => {
	const r = setup();
	let quit = 0;
	// the Overview, polling often; the sign-out takes its time
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={50} onQuit={() => {
		quit++;
		r.expired = true;
	}} />, { columns: 110, rows: 44 });
	try {
		await t.until(/Status\s+Network\s+System/);
		await t.press('q');
		await t.until('Signing out…');
		await new Promise(res => setTimeout(res, 300));
		assert.equal(quit, 1);
		assert.doesNotMatch(t.frame(), /Sign in again/);
	} finally {
		t.unmount();
	}
});

test('a router that doesn\'t answer the sign-out doesn\'t hold up quitting for long', async () => {
	const r = setup();
	r.override = c => (c.object === 'session' && c.method === 'login' ? { result: [0, { ubus_rpc_session: '1'.repeat(32), expires: 3600 }] }
		: c.object === 'system' && c.method === 'board' ? { result: [0, board] } : undefined);
	r.mine = () => true;
	// session.destroy gets no answer, until the request gives up
	const fetch = (url: string, init: RequestInit) => (String(init.body).includes('"destroy"')
		? new Promise<Response>((_, no) => init.signal!.addEventListener('abort', () => no(init.signal!.reason)))
		: r.fetch(url, init));
	const ubus = new Ubus({ url: '/ubus', fetch });
	const t = terminal(<App ubus={ubus} origin="https://192.0.2.1" user="root" intervalMs={60_000} />, { columns: 110, rows: 44 });
	// the process stays up (as a terminal's would: Ink ends the app once nothing else does)
	const running = setInterval(() => {}, 1000);
	try {
		await t.until('enter sign in');
		await t.press('p', 'w', KEY.enter);
		await t.until(/Status\s+Network\s+System/);
		const start = Date.now();
		await t.press('q');
		await t.until('Signing out…');
		await t.exited();
		assert.ok(Date.now() - start < 5000);
	} finally {
		clearInterval(running);
		t.unmount();
	}
});

test('Escape at the sign-in asks before dropping the changes it would stage again', async () => {
	const r = setup();
	let quit = 0;
	const t = shell(r, () => quit++);
	try {
		await system(t);
		await t.press(KEY.enter);
		await t.type('x');
		await t.press(KEY.enter, 's');
		await staged(t, '1 unapplied change');
		r.expired = true;
		await t.press(KEY.tab, KEY.tab, KEY.tab); // the page polls nothing: going round the groups reloads
		await t.until('Sign in again', 8000);
		await new Promise(res => setTimeout(res, 50)); // the sign-in takes keys once it's on screen
		await t.press(KEY.escape);
		const f = await t.until('Quit sewr?');
		assert.match(flat(f), /Quit sewr\? Signing out drops 1 unapplied change\./);
		await t.press('n'); // not the password's
		await t.until(f => !f.includes('Quit sewr?'));
		assert.equal(quit, 0);
		await t.type('pw');
		await t.until(/Password\s+••\s*$/m);
	} finally {
		t.unmount();
	}
});

test('a session that ends asks for the password over the page and stages the changes again', async () => {
	const r = setup();
	r.realNames = true;
	const t = shell(r);
	try {
		await system(t);
		await t.press(KEY.enter);
		await t.type('x');
		await t.press(KEY.enter, 's');
		await staged(t, '1 unapplied change');
		// rpcd drops the session and its staged changes
		r.expired = true;
		await t.press(KEY.tab, KEY.tab, KEY.tab); // the page polls nothing: going round the groups reloads
		await t.until('Sign in again', 8000);
		r.expired = false;
		r.staged = [];
		const next = '1'.repeat(32);
		r.mine = sid => sid === next || /^0+$/.test(sid);
		r.override = c => (c.object === 'session' && c.method === 'login' ? { result: [0, { ubus_rpc_session: next, expires: 3600 }] }
			: c.object === 'system' && c.method === 'board' ? { result: [0, board] } : undefined);
		await t.type('pw');
		await t.press(KEY.enter);
		await t.until('Your unapplied changes to system were staged again.', 5000);
		await staged(t, '1 unapplied change');
		assert.deepEqual(r.changes('system'), [['set', 'cfg01e48a', 'hostname', 'OpenWrtx']]);
		// the notice's Changes: the bar's list, as L opens it
		await t.press('!');
		await t.until('[ Changes ]');
		await t.press(KEY.enter);
		const f = await t.until('L hide the list');
		assert.match(f, /hostname = 'OpenWrtx'/);
		assert.doesNotMatch(f, /enter do it/);
		// reverted: nothing to list, so no Changes offered (it would only close the list)
		await t.press('x');
		await t.until('Revert 1 unapplied change?');
		await new Promise(res => setTimeout(res, 600));
		await t.press('y');
		await t.until(g => !/\d unapplied change/.test(g));
		await t.press('!');
		const g = await t.until('esc back');
		assert.match(flat(g), /Your unapplied changes to system were staged again\./);
		assert.doesNotMatch(g, /\[ Changes \]/);
	} finally {
		t.unmount();
	}
});

test('LEDs: a row opens with Enter, d removes it on Save', async () => {
	const r = setup();
	const t = shell(r);
	try {
		await system(t);
		for (let i = 0; i < 10; i++) await t.press(KEY.down); // past General, Time synchronisation and Logging
		let f = await t.until('› ▸ WAN');
		assert.match(f, /\+ Add LED/);
		await t.press(KEY.enter);
		await t.until(/▾ WAN/);
		await t.press('d');
		f = await t.until('Removed when you save');
		await t.press('s');
		await staged(t, '1 unapplied change');
		assert.deepEqual(r.changes('system'), [['remove', 'cfg02e1e8']]);
	} finally {
		t.unmount();
	}
});

// a new login the fake router takes as this client's (another session id)
function relogin(r: ReturnType<typeof setup>) {
	const next = '1'.repeat(32);
	r.expired = false;
	r.mine = sid => sid === next || /^0+$/.test(sid);
	const before = r.override;
	r.override = c => (c.object === 'session' && c.method === 'login' ? { result: [0, { ubus_rpc_session: next, expires: 3600 }] } : before?.(c));
}

test('a form whose first load found the session gone loads once signed in again', async () => {
	const r = setup();
	const t = shell(r);
	try {
		await t.until(/Status\s+Network\s+System/); // rpcd answered
		r.expired = true;
		await t.press(KEY.tab); // Interfaces: its form's load finds the session gone
		await t.until('Sign in again', 8000);
		relogin(r);
		await new Promise(res => setTimeout(res, 50)); // the sign-in takes keys once it's on screen
		await t.press(KEY.enter);
		await t.until(/Interfaces\n[^\n]*\n[\s\S]*Bridges/, 5000);
	} finally {
		t.unmount();
	}
});

test('unsaved edits survive the router going away and back, and a new login', async () => {
	const r = setup();
	const t = shell(r);
	try {
		await system(t);
		await t.press(KEY.enter);
		await t.type('z');
		await t.press(KEY.enter);
		await t.until(/Host name \*\s+OpenWrtz/);
		// a request that gets no answer: the shell probes until the router answers
		r.down = true;
		await r.ubus.call('system', 'board').catch(() => {});
		await t.until('Can\'t reach the router');
		r.down = false;
		await t.until(f => !f.includes('Can\'t reach the router'), 8000);
		await new Promise(res => setTimeout(res, 100));
		assert.match(t.frame(), /Host name \*\s+OpenWrtz/);
		// the session ends (Save finds out); signed in again, the edit is still there
		r.expired = true;
		await t.press('s');
		await t.until('Sign in again');
		relogin(r);
		await new Promise(res => setTimeout(res, 50)); // the sign-in takes keys once it's on screen
		await t.press(KEY.enter);
		await t.until(f => !f.includes('Sign in again') && !f.includes('Signed in.'));
		await new Promise(res => setTimeout(res, 100));
		assert.match(t.frame(), /Host name \*\s+OpenWrtz/);
		assert.match(t.frame(), /unsaved edits/);
	} finally {
		t.unmount();
	}
});

test('a session that ends while an apply waits stages nothing again: the apply is the router\'s to settle', async () => {
	const r = setup();
	r.realNames = true;
	const t = shell(r);
	try {
		await system(t);
		await t.press(KEY.enter);
		await t.type('q');
		await t.press(KEY.enter, 's');
		await staged(t, '1 unapplied change');
		await t.press('a');
		await t.until('y keep the changes');
		// the apply's own polls find the session gone first
		r.expired = true;
		await t.until('Sign in again', 8000);
		assert.match(t.frame().replace(/\s+/g, ' '), /An apply was under way: the router puts the old settings back unless it's confirmed in time \(if the router or rpcd restarted meanwhile, the applied changes stay instead\)/);
		relogin(r);
		await new Promise(res => setTimeout(res, 50)); // the sign-in takes keys once it's on screen
		await t.press(KEY.enter);
		await t.until(f => !f.includes('Sign in again') && !f.includes('Signed in.'));
		// a new session: the old one's apply isn't this one's to confirm
		await t.until('wasn\'t confirmed before your session ended');
		await new Promise(res => setTimeout(res, 300));
		assert.doesNotMatch(t.frame(), /Your unapplied changes/);
		assert.deepEqual(r.changes('system'), []);
	} finally {
		t.unmount();
	}
});

test('a session that ends while an apply waits, then a restart (nothing waits now): no "puts the old settings back" after signing in again', async () => {
	const r = setup();
	r.realNames = true;
	const t = shell(r);
	try {
		await system(t);
		await t.press(KEY.enter);
		await t.type('q');
		await t.press(KEY.enter, 's');
		await staged(t, '1 unapplied change');
		await t.press('a');
		await t.until('y keep the changes');
		r.expired = true;
		await t.until('Sign in again', 8000);
		// the router (or rpcd) restarted meanwhile: rpcd forgot the apply, its changes stay
		r.luciConfirm();
		relogin(r);
		await new Promise(res => setTimeout(res, 50)); // the sign-in takes keys once it's on screen
		await t.press(KEY.enter);
		await t.until(f => !f.includes('Sign in again') && !f.includes('Signed in.'));
		// the first pending after signing in has been asked, and said nothing waits
		await t.until(f => !/another session|keep them/.test(f));
		await new Promise(res => setTimeout(res, 500));
		assert.doesNotMatch(t.frame(), /wasn't confirmed before your session ended|puts the old settings back/);
		assert.ok(r.calls.filter(c => c === 'sewr.pending').length > 0);
	} finally {
		t.unmount();
	}
});

// an apply that ended just before the session did (in the reload after
// it): kept, nothing to stage again and nothing to say; undone, the
// changes rpcd put back in the old session are staged again
for (const [how, key, method] of [['kept', 'y', 'confirm'], ['undone', 'u', 'rollback']] as const) {
	test(`a session that ends right after an apply was ${how}: ${how === 'kept' ? 'nothing to stage again' : 'its changes staged again'}`, async () => {
		const r = setup();
		r.realNames = true;
		const t = shell(r);
		try {
			await system(t);
			await t.press(KEY.enter);
			await t.type('q');
			await t.press(KEY.enter, 's');
			await staged(t, '1 unapplied change');
			await t.press('a');
			await t.until('y keep the changes');
			await new Promise(res => setTimeout(res, 600)); // y counts once it has been asked a moment
			r.onCall = x => {
				// once it has gone through (one sent a moment early is answered "wait")
				if (x.method === method && !r.slot) r.expired = true;
			};
			await t.press(key);
			await t.until('Sign in again', 8000);
			r.onCall = undefined;
			r.staged = []; // rpcd drops the session with what it staged
			relogin(r);
			// the old session stays gone (what was asked with it meanwhile too)
			const next = r.override;
			r.override = c => (/^0+$/.test(c.sid) && c.method !== 'login' ? denied : next?.(c));
			await new Promise(res => setTimeout(res, 50));
			await t.press(KEY.enter);
			await t.until(f => !f.includes('Sign in again') && !f.includes('Signed in.'));
			await new Promise(res => setTimeout(res, 300));
			const f = t.frame();
			assert.doesNotMatch(f, /wasn't confirmed before your session ended/);
			if (how === 'kept') {
				assert.doesNotMatch(f, /Your unapplied changes/);
				assert.deepEqual(r.changes('system'), []);
			} else {
				assert.match(flat(f), /Your unapplied changes to system were staged again\./);
				assert.deepEqual(r.changes('system'), [['set', 'cfg01e48a', 'hostname', 'OpenWrtq']]);
			}
		} finally {
			t.unmount();
		}
	});
}

// the password of each login tried
function logins(r: ReturnType<typeof setup>) {
	const tried: string[] = [];
	r.onCall = c => {
		if (c.object === 'session' && c.method === 'login') tried.push(c.params.password);
	};
	return tried;
}

test('sign-in: a password sent at once with its newline signs in; pasted, one line; Ctrl-U clears it', async () => {
	const r = setup();
	const tried = logins(r);
	r.override = c => (c.object === 'session' && c.method === 'login' ? { result: [6] } : undefined); // a wrong password
	const t = terminal(<Login ubus={r.ubus} origin="https://192.0.2.1" user="root" onLogin={() => {}} onQuit={() => {}} />);
	try {
		await t.until('enter sign in');
		// a terminal without bracketed paste: the text and its newline in one
		// read, the text then Enter (sign in)
		await t.press('hunter2\r');
		await t.until('wrong username or password');
		await t.press('\x1b[200~s3cret\n\x1b[201~');
		await t.until(/Password\s+••••••/);
		await t.press('\x15', 'p', 'w', KEY.enter);
		await t.until(() => tried.length === 2);
		assert.deepEqual(tried, ['hunter2', 'pw']);
	} finally {
		t.unmount();
	}
});

test('sign-in: Enter again while signing in signs in once and keeps the password as typed', async () => {
	const r = setup();
	const tried = logins(r);
	r.override = c => (c.object === 'session' && c.method === 'login' ? { result: [6] } : undefined); // a wrong password
	let release = () => {};
	const held = new Promise<void>(res => (release = res));
	const fetch = async (url: string, init: RequestInit) => {
		if (String(init.body).includes('"login"')) await held;
		return r.fetch(url, init);
	};
	const t = terminal(<Login ubus={new Ubus({ url: '/ubus', fetch })} origin="https://192.0.2.1" user="root" onLogin={() => {}} onQuit={() => {}} />);
	try {
		await t.until('enter sign in');
		await t.type('pw');
		// both before the frame says it's signing in
		await t.burst(KEY.enter, KEY.enter);
		await t.until('Signing in…');
		await new Promise(res => setTimeout(res, 50));
		assert.match(t.frame(), /Password\s+••/, 'the password as typed');
		release();
		await t.until('wrong username or password');
		assert.deepEqual(tried, ['pw']);
	} finally {
		t.unmount();
	}
});

test('a paste while the sign-in is asked for goes into the password, not the field hidden under it', async () => {
	const r = setup();
	const tried = logins(r);
	const t = shell(r);
	try {
		await system(t);
		await t.press(KEY.enter); // the host name, being typed into
		await t.until('esc undo');
		// the router away and back, the session gone meanwhile: access is asked again
		r.down = true;
		await r.ubus.call('system', 'board').catch(() => {});
		await t.until('Can\'t reach the router');
		r.expired = true;
		r.down = false;
		await t.until('Sign in again', 8000);
		await new Promise(res => setTimeout(res, 50)); // the sign-in takes keys once it's on screen
		await t.press('\x1b[200~hunter2\x1b[201~');
		await t.until(/Password\s+•••••••/);
		relogin(r);
		await t.press(KEY.enter);
		await t.until(f => !f.includes('Sign in again') && !f.includes('Signed in.'));
		assert.deepEqual(tried, ['hunter2']);
		await t.until(/Host name \*\s+OpenWrt$/m);
		assert.doesNotMatch(t.frame(), /hunter2|unsaved edits/);
	} finally {
		t.unmount();
	}
});

test('a load of definitions that fails is said, and asked again', async () => {
	const page = (id: string) => JSON.stringify({ sewr: 2, id, sources: { b: { object: 'system', method: 'board', parse: { as: 'json' } } }, contribute: [{ slot: 'menu', title: `Page ${id}`, blocks: [{ type: 'values', source: 'b', items: [{ label: 'Host', field: 'hostname' }] }] }] });
	const r = setup();
	for (const c of [...extListNeeds, ...extGuardsNeeds]) r.grants.add(accessKey(c));
	r.grants.add(accessKey({ scope: 'ubus', object: 'system', function: 'board' }));
	const base = r.override!;
	let broken = true;
	r.override = c => (c.object === 'sewr-ext' && c.method === 'list' ? { result: [0, { files: [{ name: 'a.json', key: '1', text: page('a') }, { name: 'b.json', key: '2', more: true }], version: 'dev' }] }
		: c.object === 'sewr-ext' && c.method === 'get' ? (broken ? { result: [9] } : { result: [0, { name: 'b.json', key: '2', text: page('b') }] })
		: base(c));
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} extRetryMs={40} />, { columns: 110, rows: 44 });
	try {
		await t.until(/couldn't all be loaded/);
		broken = false;
		await t.until(f => !/couldn't all be loaded/.test(f) && /Plugins/.test(f));
		assert.ok(r.calls.filter(c => c === 'sewr-ext.get').length >= 2);
	} finally {
		t.unmount();
	}
});

let lists = 100;

// a router whose list says one thing while broken, then another; get always fails
function failing(after: () => object) {
	const page = (id: string) => JSON.stringify({ sewr: 2, id, contribute: [{ slot: 'menu', title: `Page ${id}`, blocks: [{ type: 'text', text: 'x' }] }] });
	const r = setup();
	for (const c of [...extListNeeds, ...extGuardsNeeds]) r.grants.add(accessKey(c));
	r.grants.add(accessKey({ scope: 'ubus', object: 'system', function: 'board' }));
	const base = r.override!;
	const state = { broken: true };
	const key = String(++lists); // (the shell keeps texts by key for the process)
	r.override = c => (c.object === 'sewr-ext' && c.method === 'list' ? (state.broken ? { result: [0, { files: [{ name: 'a.json', key: '1', text: page('a') }, { name: 'b.json', key, more: true }], version: 'dev' }] } : after())
		: c.object === 'sewr-ext' && c.method === 'get' ? { result: [9] }
		: base(c));
	return { r, state };
}

test('the words of a failed load take a row of their own: a full page still fits', async () => {
	const { r } = failing(() => ({ result: [0, { files: [] }] }));
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} extRetryMs={3_600_000} />, { columns: 110, rows: 20 });
	try {
		await t.until(/couldn't all be loaded/);
		await t.press(KEY.tab, KEY.tab);
		await t.until('Host name');
		const f = t.frame();
		assert.ok(f.split('\n').length <= 20, `${f.split('\n').length} rows`);
		// a row too many scrolls the header under the next frame's
		assert.match(f, /^ Status\s+Network\s+System\s+Plugins\s+router · TP-Link Archer A7 v5 · root$/m);
		assert.match(f, /q quit/);
	} finally {
		t.unmount();
	}
});

for (const [what, reply] of [['nothing listed now', { result: [0, { files: [] }] }], ['the list denied now', { result: [6] }], ['the plugin gone', undefined]] as const) test(`a failed load, then ${what}: nothing more is said`, async () => {
	const { r, state } = failing(() => reply ?? { error: { code: -32000, message: 'Object not found' } });
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} extRetryMs={40} />, { columns: 110, rows: 44 });
	try {
		await t.until(/couldn't all be loaded/);
		state.broken = false;
		await t.until(f => !/couldn't all be loaded/.test(f));
	} finally {
		t.unmount();
	}
});

test('search (/): typing filters the pages and settings, Enter opens the page with the cursor on the setting', async () => {
	const r = setup();
	const t = shell(r);
	try {
		await t.until(/Status\s+Network\s+System/);
		await t.press('/');
		await t.until('type to search');
		await t.type('ntp serv');
		await t.until(/NTP servers · setting · System › System/);
		// q is text here, not quit
		await t.type('q');
		await t.until('Nothing found.');
		await t.press(KEY.backspace);
		await t.until(/NTP servers · setting/);
		await t.press(KEY.enter);
		const f = await t.until(/› NTP servers/);
		assert.match(f, /Host name/);
		// Escape goes back to the page
		await t.press('/');
		await t.until('type to search');
		await t.press(KEY.escape);
		await t.until(x => !x.includes('type to search') && x.includes('Host name'));
	} finally {
		t.unmount();
	}
});

test('search: a setting of a page\'s other form (uhttpd on Administration) moves the cursor there; the same result again moves it back', async () => {
	const r = setup([], {
		uhttpd: [
			{ '.anonymous': false, '.type': 'uhttpd', '.name': 'main', listen_http: ['0.0.0.0:80'] },
			{ '.anonymous': false, '.type': 'cert', '.name': 'defaults', days: '397' },
		],
	});
	for (const c of Object.values(adminAccess)) r.grants.add(accessKey(c));
	const t = shell(r);
	try {
		await t.until(/Status\s+Network\s+System/);
		await t.press('/');
		await t.type('valid for');
		await t.until(/Valid for \(days\) · setting/);
		await t.press(KEY.enter);
		await t.until(/› Valid for \(days\)/);
		await t.press(KEY.down, KEY.down);
		await t.until(f => !/› Valid for \(days\)/.test(f));
		await t.press('/');
		await t.type('valid for');
		await t.until(/Valid for \(days\) · setting/);
		await t.press(KEY.enter);
		await t.until(/› Valid for \(days\)/);
	} finally {
		t.unmount();
	}
});

test('search: without uhttpd read, its settings aren\'t found', async () => {
	const r = setup();
	for (const c of Object.values(adminAccess)) if (c !== adminAccess.webRead && c !== adminAccess.webWrite) r.grants.add(accessKey(c));
	const t = shell(r);
	try {
		await t.until(/Status\s+Network\s+System/);
		await t.press('/');
		await t.type('valid for');
		const f = await t.until('Never forward plain names');
		assert.doesNotMatch(f, /Valid for \(days\)/);
	} finally {
		t.unmount();
	}
});

test('go-tos: g and a key goes to that page (and the page list shows the keys); one not here is said', async () => {
	const { buildKeymap } = await import('../src/keymap.ts');
	const r = setup();
	const map = buildKeymap({ vim: true, goto: { nowhere: ['gn'] } });
	const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns: 100, rows: 30, map });
	try {
		await t.until('Overview');
		await t.press('g', 'i');
		await t.until(/› .*Interfaces|Interfaces/);
		await t.until(g => /\[?Interfaces/.test(g.split('\n')[1] ?? '') && !/Model/.test(g));
		await t.press('g', 'f');
		await t.until(g => !/lan\b.*Interfaces/.test(g) && /Firewall/.test(g.split('\n')[1] ?? ''));
		await t.press('g', 'n');
		await t.until('No page /nowhere here. g lists them.');
		// the page list: g alone, once the wait for a second key is over
		await t.press('g');
		const f = await t.until(/Interfaces\s+gi/, 3000);
		assert.match(f, /Firewall\s+gf/);
		// a go-to there too: the list closes, the page opens
		await t.press('g', 'd');
		await t.until(g => /DHCP/.test(g.split('\n')[1] ?? '') && !/Interfaces\s+gi/.test(g));
	} finally {
		t.unmount();
	}
});

test('the bar never takes more rows than it has: a finding that fits once a note gave way still leaves its count a row', async () => {
	const r = checkedRouter();
	const uci = new Uci(r.ubus);
	await uci.set('dhcp', 'lan', { start: '250' }); // one finding, one row this wide
	await uci.set('wireless', 'default_radio0', { ssid: 'Home2' }); // apply notes
	await uci.set('firewall', 'cfg0292bd', { name: 'Allow-Ping2' });
	const columns = 220;
	let gave = 0;
	for (let rows = 14; rows <= 26; rows++) {
		const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns, rows });
		try {
			await t.until(g => /Health: /.test(g));
			await new Promise(res => setTimeout(res, 600)); // (the findings: once the site is read)
			await new Promise(res => setTimeout(res, 100));
			fits(t, columns, rows);
			if (/more notes?\./.test(t.frame())) gave++;
			// (a bar over its rows draws its lines over each other)
			assert.match(t.frame(), /^ \d unapplied changes$/m, `${rows} rows:\n${t.frame()}`);
			assert.doesNotMatch(t.frame(), /L lists [^\n]*doesn't fit/, `${rows} rows:\n${t.frame()}`);
		} finally {
			t.unmount();
		}
	}
	assert.ok(gave > 0, 'a size where a note gave way');
});

test('a password given signs in at once; refused, it is asked for', async () => {
	for (const ok of [true, false]) {
		const r = setup();
		const tried = logins(r);
		r.override = c => (c.object === 'session' && c.method === 'login'
			? { result: ok ? [0, { ubus_rpc_session: '1'.repeat(32), expires: 3600 }] : [6] } : undefined);
		let signedIn = 0;
		const t = terminal(<Login ubus={r.ubus} origin="https://192.0.2.1" user="root" password="hunter2" onLogin={() => signedIn++} onQuit={() => {}} />);
		try {
			if (ok) {
				await t.until(() => signedIn === 1);
			} else {
				await t.until('wrong username');
				assert.doesNotMatch(t.frame(), /•|hunter2/); // emptied for the next try
				assert.equal(signedIn, 0);
			}
			assert.deepEqual(tried, ['hunter2']);
		} finally {
			t.unmount();
		}
	}
});
