// ASCII mode through the whole client: every page at 80x24, 60x24 and
// 50x20 against core's fake router (with names outside ASCII in its
// settings), drawn with ASCII only, each frame fitting the terminal, and
// each page's frame the one Unicode mode draws, a stand-in for each
// character: the rows counted are the rows drawn.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey, ANONYMOUS_SID, type Chart, PAGES, pageChecks, pluginPageChecks, type PluginPage, qrMatrix, rebootNeeds, type Session, syncNeeds, Uci } from '@sewr/core';
import stringWidth from 'string-width';
import { menuPage } from '../../core/test/ext-helpers.ts';
import { board, devices, dump, info, iwinfoDevices, iwinfoInfo, router, uciRouter } from '../../core/test/router.ts';
import * as proc from '../../core/test/proc.ts';
import { QR_UNSTYLED, qrLines, qrRows } from '../src/action-panel.tsx';
import { nameLines } from '../src/backup.tsx';
import { BrailleChart } from '../src/chart.tsx';
import { asciiText } from '../src/glyphs.ts';
import { Keys } from '../src/keys.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { Glyphs, stylesShown } from '../src/ink-text.tsx';
import { pages } from '../src/pages.ts';
import { Shell } from '../src/shell.tsx';
import { qrFromFrame, quietZone, zbar } from './qr-read.ts';
import { KEY, notAscii, styled, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const conf = (type: string, name: string, options: Record<string, unknown>) => ({ '.anonymous': !/^[a-z]+$/.test(name), '.type': type, '.name': name, ...options });

// a router whose names aren't all ASCII: the board's, a lease's, a network's, a rule's
async function setup() {
	const r = uciRouter(Date.now, {
		system: [conf('system', 'cfg01e48a', { hostname: 'Küche', zonename: 'UTC', timezone: 'GMT0', log_size: '128' })],
		network: [conf('interface', 'lan', { proto: 'static', ipaddr: '192.168.1.1/24', device: 'br-lan' }), conf('interface', 'wan', { proto: 'dhcp', device: 'eth0.2' })],
		dhcp: [
			conf('dhcp', 'lan', { interface: 'lan', start: '100', limit: '150' }),
			conf('host', 'cfg02fe2c', { name: 'Jürgens-Laptop', mac: '00:00:5e:00:53:01', ip: '192.168.1.20' }),
			conf('host', 'cfg03fe2c', { name: 'プリンター', mac: '00:00:5e:00:53:02', ip: '192.168.1.21' }),
		],
		firewall: [
			conf('zone', 'cfg00dc81', { name: 'lan', network: 'lan', input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' }),
			conf('zone', 'cfg01dc81', { name: 'wan', network: 'wan', input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', masq: '1' }),
			conf('rule', 'cfg0292bd', { name: 'Ping “ICMP” 🏓', src: 'wan', proto: 'icmp', target: 'ACCEPT' }),
		],
		wireless: [conf('wifi-device', 'radio0', { type: 'mac80211', band: '5g' }),
			conf('wifi-iface', 'default_radio0', { device: 'radio0', mode: 'ap', ssid: 'Café · Wi-Fi 🏠', encryption: 'psk2', key: 'a passphrase', network: 'lan' })],
	});
	for (const c of [...pageChecks(PAGES), ...rebootNeeds, ...syncNeeds]) r.grants.add(accessKey(c));
	// the same counters every time: the charts' lines don't move between runs
	const stats = { uptime: '1000.00 1.00\n', loadavg: proc.loadavgRouter, meminfo: proc.meminfoRouter, cpu: proc.statCpuP13, netdev: proc.netdevRouter };
	const replies: Record<string, unknown> = {
		'system.board': { ...board, hostname: 'café-router' }, 'system.info': info, 'network.interface.dump': dump, 'iwinfo.devices': iwinfoDevices,
		'sewr-monitor.stats': stats,
	};
	r.override = c => {
		const k = `${c.object}.${c.method}`;
		if (k === 'network.device.status') return { result: [0, c.params?.name ? (devices as any)[c.params.name] ?? {} : devices] };
		if (k === 'iwinfo.info') return { result: [0, iwinfoInfo[c.params?.device]] };
		return k in replies ? { result: [0, replies[k]] } : undefined;
	};
	// a change staged: the bar, its arrows and quotes
	await new Uci(r.ubus).set('system', 'cfg01e48a', { hostname: 'Küche-2' });
	return r;
}

// what changes from run to run: how long a load took and when, other numbers digit by digit
const digits = (s: string) => s.replace(/\d+ (requests?), \d+ ms/g, 'n $1, n ms').replace(/updated [\d:]+ ?[AP]?M?/g, 'updated t').replace(/\d/g, '#');
const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };
const tick = (ms: number) => new Promise(r => setTimeout(r, ms));

// the frame once it's the same for a moment and nothing is loading
async function settled(t: ReturnType<typeof terminal>) {
	let last = '', same = 0;
	for (let n = 0; n < 200 && same < 4; n++) {
		await tick(25);
		const f = t.frame();
		same = f === last && !/Loading/.test(f) ? same + 1 : 0;
		last = f;
	}
	return last;
}

// every page in turn with →, back to the first: each one's frame, and every frame drawn
async function sweep(ascii: boolean, columns: number, rows: number) {
	const r = await setup();
	const t = terminal(<Glyphs ascii={ascii}><Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} /></Glyphs>, { columns, rows });
	try {
		await t.until(/unapplied change/);
		const shots: string[] = [];
		for (let n = 0; n < pages.length; n++) {
			shots.push(await settled(t));
			await t.press(KEY.right);
		}
		// back on the first page: the bar's list, and a question over it (its border)
		await t.press('L');
		shots.push(await settled(t));
		await t.press('x');
		shots.push(await settled(t));
		return { shots, frames: t.frames(), raws: t.raws() };
	} finally {
		t.unmount();
	}
}

for (const [columns, rows] of [[80, 24], [60, 24], [50, 20]]) {
	// (with colours and inverse, as a terminal has them: the styles' codes
	// are in the lines ASCII mode maps, and stay codes)
	test(`ASCII mode at ${columns}x${rows}: every page drawn with ASCII only, fitting the terminal, the frame Unicode mode draws`, () => styled(async () => {
		const [u, a] = await Promise.all([sweep(false, columns, rows), sweep(true, columns, rows)]);
		// Unicode mode had characters past ASCII to stand in for, and styles
		assert.ok(u.shots.some(s => /[^\x00-\x7f]/.test(s)));
		assert.ok(a.raws.some(r => /\x1b\[2m/.test(r)), 'dim text');
		// no code shown as text
		for (const f of a.frames) assert.doesNotMatch(f, /\[[0-9;]*m/, f);
		// the keys: ^/v, not ^v (Ctrl-V)
		assert.ok(a.shots.some(s => /\^\/v move/.test(s)));
		for (const s of a.shots) assert.doesNotMatch(s, /\^v /, s);
		assert.equal(a.shots.length, pages.length + 2);
		assert.equal(new Set(a.shots.slice(0, pages.length)).size, pages.length, 'a page each');
		for (const [k, s] of a.shots.entries()) {
			assert.deepEqual(notAscii(s), [], `${k}:\n${s}`);
			assert.equal(digits(s), digits(asciiText(u.shots[k])), `page ${k} at ${columns}x${rows}`);
		}
		for (const f of a.frames) {
			assert.deepEqual(notAscii(f), [], f);
			const lines = f.split('\n');
			assert.ok(lines.length < rows, `${lines.length} rows of ${rows}:\n${f}`);
			for (const l of lines) assert.ok(stringWidth(l) <= columns, `wider than ${columns}: ${l}`);
		}
		assert.deepEqual(a.raws.flatMap(notAscii), []);
		// the question's border: classic
		assert.match(a.shots.at(-1)!, /^ ?\+-+\+ *$/m);
	}));
}

// --- the router's name typed to confirm

test('the router\'s name to type: in ASCII mode a name past ASCII says to start sewr with --unicode to read it', () => {
	const help = (hostname: string, ascii: boolean) => {
		const [e] = nameLines('k', hostname, '', () => {}, { ascii });
		return 'field' in e ? e.field.field.help ?? '' : '';
	};
	assert.match(help('Küche', true), /--unicode/);
	assert.doesNotMatch(help('Küche', false), /--unicode/);
	assert.doesNotMatch(help('router', true), /--unicode/);
});

// --- a chart

test('a chart in ASCII: the braille a coarse plot of . : | #, the axes and labels where they were', async () => {
	const wave = Array.from({ length: 61 }, (_, k): [number, number] => [k * 10, 50 + 45 * Math.sin(k / 4)]);
	const chart: Chart = { series: [{ key: 'a', label: 'in', slot: 1, points: wave }, { key: 'b', label: 'flat', slot: 2, points: wave.map(([t]): [number, number] => [t, 5]) }], end: 600, span: 600, domain: [0, 100], format: v => `${v}%`, gap: 30 };
	const draw = (ascii: boolean) => terminal(<Glyphs ascii={ascii}><BrailleChart chart={chart} width={40} height={6} /></Glyphs>, { columns: 50, rows: 12 });
	const u = draw(false), a = draw(true);
	try {
		const fu = await u.until('now'), fa = await a.until('now');
		assert.equal(fa, asciiText(fu));
		assert.deepEqual(notAscii(a.raw()), []);
		const lines = fa.split('\n');
		assert.equal(lines.length, 7, 'six rows and the time axis');
		assert.match(lines[0], /^100%\+/);
		assert.match(lines[5], /^  0%\+/);
		assert.match(lines[2], /^    \|/);
		assert.match(lines[6], /^     -10 min +now$/);
		const plot = lines.slice(0, 6).map(l => l.slice(5)).join('');
		for (const c of ['.', ':', '|']) assert.ok(plot.includes(c), `${c} in the plot:\n${fa}`);
		assert.match(plot, /^[ .:|#]+$/);
		// the flat line along the bottom row
		assert.match(lines[5], /\.{8}/);
	} finally {
		u.unmount();
		a.unmount();
	}
});

// --- a QR code

const WIDGETS = readFileSync(new URL('../../core/test/fixtures/widgets.json', import.meta.url), 'utf8');
// (ASCII: zbar guesses a text's character set, and takes UTF-8's for another)
const JOIN = 'WIFI:T:WPA;S:Kitchen;P:a passphrase;;';

function qrPage(): PluginPage {
	const d = JSON.parse(WIDGETS);
	d.contribute[0].blocks = [{ type: 'qr', source: 'state', field: 'join', title: 'Join' }];
	delete d.contribute[0].form;
	return menuPage('widgets.json', d);
}

function drawQr(ascii: boolean, size: { columns: number; rows: number }) {
	const r = router({
		'widgets-sewr.status': { result: [0, { signal: -67, join: JOIN }] },
		'widgets-sewr.get_job': { result: [0, { job: null }] },
	});
	const page = qrPage();
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
	return terminal(
		<Glyphs ascii={ascii}>
			<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
				<PluginPageView {...viewProps(r.ubus, { width: size.columns - 2, height: size.rows - 2 })} page={page} answers={answers} />
			</Keys.Provider>
		</Glyphs>,
		size,
	);
}

test('a QR code\'s lines in ASCII: a module row a line, two columns a module, # dark; too big for the room, said', () => {
	const m = [[true, false], [false, true]];
	assert.deepEqual(qrRows(m, true, 1), ['        ', '  ##    ', '    ##  ', '        ']);
	const big = qrRows((qrMatrix(JOIN) as { matrix: boolean[][] }).matrix, true);
	const said = qrLines(big, 60, 20);
	assert.ok('tooSmall' in said);
	assert.match(asciiText(said.tooSmall), new RegExp(`it needs ${big[0].length}x${big.length}, there's 60x20`));
});

test('a QR code in ASCII: spaces, dark ones in inverse, black on white; read back, the code core makes, and a scanner reads it', async t => {
	assert.equal(stylesShown(), false, 'no styles in a test terminal');
	await styled(async () => {
		assert.equal(stylesShown(), true);
		const qr = drawQr(true, { columns: 100, rows: 60 });
		try {
			await qr.until('Join');
			await qr.until(() => qrFromFrame(qr.raw()).length > 20);
			assert.deepEqual(notAscii(qr.raw()), []);
			const drawn = qrFromFrame(qr.raw());
			assert.deepEqual(drawn, quietZone((qrMatrix(JOIN) as { matrix: boolean[][] }).matrix));
			const read = zbar(drawn);
			if (read === undefined) t.diagnostic('zbarimg isn\'t installed: the code wasn\'t scanned');
			else assert.equal(read, JOIN);
		} finally {
			qr.unmount();
		}
	});
});

test('a QR code in ASCII where the terminal draws no styles: said, not drawn as blank spaces', async () => {
	const r = router({ 'widgets-sewr.status': { result: [0, { signal: -67, join: JOIN }] }, 'widgets-sewr.get_job': { result: [0, { job: null }] } });
	const page = qrPage();
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
	const t = terminal(
		<Glyphs ascii styled={false}>
			<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
				<PluginPageView {...viewProps(r.ubus, { width: 98, height: 58 })} page={page} answers={answers} />
			</Keys.Provider>
		</Glyphs>,
		{ columns: 100, rows: 60 },
	);
	try {
		const f = await t.until('no inverse video');
		assert.match(f.replace(/\s+/g, ' '), new RegExp(QR_UNSTYLED().replace(/[.()]/g, '\\$&')));
	} finally {
		t.unmount();
	}
});

test('a QR code in Unicode mode is the half blocks as before', async () => {
	const qr = drawQr(false, { columns: 100, rows: 60 });
	try {
		const f = await qr.until('█');
		assert.match(f, /[▀▄]/);
	} finally {
		qr.unmount();
	}
});
