// The Monitoring pages in the terminal, each on its own against core's
// fake router: the graphs and the signal per client in braille, the
// channel scan, ending a process (sewr's own definition: asked first, naming it), Connections
// (sewr's own definition: the hosts named), and the upgrades on the overview;
// and the braille itself.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey, type ChartSeries, checkBuiltIns, pluginPageChecks, Store } from '@sewr/core';
import type { ReactNode } from 'react';
import { router } from '../../core/test/router.ts';
import * as proc from '../../core/test/proc.ts';
import { scanReply } from '../../core/test/scan-reply.ts';
import { plot } from '../src/chart.tsx';
import { loadSettings, parseSettings } from '../src/settings.ts';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Live } from '../src/hooks.ts';
import { cycle, type KeyGate, Keys, type Question } from '../src/keys.ts';
import { views } from '../src/pages.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { pageWindow } from '../src/shell.tsx';
import { KEY, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

// a page on its own, with the shell's keys (questions: in asked)
function page(path: string, r: ReturnType<typeof router>, over: Parameters<typeof viewProps>[1] = {}, size = { columns: 110, rows: 44 }) {
	const View = views[path];
	const asked: Question[] = [];
	const gate: KeyGate = { modal: false, captured: false };
	const node: ReactNode = (
		<Keys.Provider value={{ gate, capture: () => {}, ask: q => (asked.push(q), () => {}) }}>
			<View {...viewProps(r.ubus, { width: size.columns - 2, height: size.rows - 8, ...over })} />
		</Keys.Provider>
	);
	return { t: terminal(node, size), asked };
}

// down until the cursor's line matches
async function downTo(t: ReturnType<typeof terminal>, line: RegExp) {
	for (let i = 0; i < 80; i++) {
		if (t.frame().split('\n').some(l => l.includes('›') && line.test(l))) return;
		await t.press(KEY.down);
	}
	throw new Error(`the cursor never got to ${line}\n${t.frame()}`);
}

const braille = (f: string) => [...f].filter(c => c >= '⠁' && c <= '⣿').length;

// --- the braille

test('braille: a line dot to dot, broken past the gap; a point alone a dot; a cell the first series\' colour', () => {
	const at = (points: [number, number][], slot = 1): ChartSeries => ({ key: String(slot), label: '', slot, points });
	const opts = { start: 0, end: 10, domain: [0, 10] as [number, number], gap: 5, width: 5, height: 2 };
	// along the top: the top row of every cell's dots
	const top = plot([at([[0, 10], [10, 10]])], { ...opts, gap: 10 });
	assert.deepEqual(top.map(r => r.map(c => c.char).join('')), ['⠉⠉⠉⠉⠉', '     ']);
	// too far apart: two dots, nothing between
	const apart = plot([at([[0, 0], [10, 0]])], { ...opts, gap: 2 });
	assert.deepEqual(apart[1].map(c => c.char).join(''), '⡀   ⢀');
	// two series in a cell: the first one's colour
	const both = plot([at([[0, 10]], 1), at([[0, 10]], 2)], opts);
	assert.equal(both[0][0].slot, 1);
	// points before the window left out, values past the axis at its ends
	const clip = plot([at([[-5, 3], [10, 99]])], opts);
	assert.deepEqual(clip[0].map(c => c.char).join(''), '    ⠈');
});

test('the page line: the current page in view, ‹ › for the pages past either end', () => {
	const titles = [' 1 Overview ', ' 2 Graphs ', ' 3 Wireless clients ', ' 4 Channel scan ', ' 5 System log '];
	assert.deepEqual(pageWindow(titles, 0, 200), { start: 0, end: 5 });
	assert.deepEqual(pageWindow(titles, 0, 40), { start: 0, end: 2 });
	const end = pageWindow(titles, 4, 40);
	assert.equal(end.end, 5);
	assert.ok(end.start > 0);
	assert.ok(titles.slice(end.start, end.end).join('').length + 1 <= 40);
});

// --- Graphs

// the router's counters going up by the second
function statsRouter() {
	let uptime = 1000, lan = 1_000_000;
	return router({
		'sewr-monitor.stats': () => {
			uptime += 3;
			lan += 3 * 2048;
			const netdev = proc.netdevRouter.replace(/br-lan: 1600000000/, `br-lan: ${lan}`);
			return { result: [0, { uptime: `${uptime}.00 1.00\n`, loadavg: proc.loadavgRouter, meminfo: proc.meminfoRouter, cpu: proc.statCpuP13, netdev }] };
		},
	});
}

test('Graphs: traffic, load, memory and CPU in braille, two a row; d charts another device, a lists them all', async () => {
	const r = statsRouter();
	const { t } = page('/graphs', r);
	try {
		await t.until('Memory used');
		await t.press('r');
		let f = await t.until(/in 2\.00 KiB\/s/);
		assert.match(f, /Traffic .*Load/, 'two a row');
		assert.match(f, /Memory used .*CPU/);
		assert.match(f, /d device 1\/6/);
		assert.match(f, /^lan \(br-lan\) /m, 'the device under its chart');
		assert.match(f, /1, 5, 15 minutes: 1\.62 1\.21 1\.09/);
		assert.match(f, /−10 min +now/);
		assert.match(f, /kept in\s+sewr until\s+you\s+sign\s+out, begun\s+with\s+the\s+router.s\s+own\s+samples/);
		assert.ok(braille(f) > 2, 'the lines drawn');
		await t.press('d');
		f = await t.until('d device 2/6');
		assert.match(f, /Traffic +● in – +● out –|Traffic +● in 0 B\/s/);
		await t.press('D', 'v');
		f = await t.until('All devices');
		assert.match(f, /lan \(br-lan\) +2\.00 KiB\/s/);
		assert.doesNotMatch(f, /Memory used/);
		assert.equal(r.requests.flat().filter(c => c === 'network.interface.dump').length, 1, 'the names asked once');
	} finally {
		t.unmount();
	}
});

test('Graphs: device names that failed to load are asked again once the router is back', async () => {
	const r = statsRouter();
	r.override = c => (c.object === 'network.interface' && c.method === 'dump' && !back ? { result: [4] } : undefined);
	let back = false;
	const live = new (class extends Store<{ reachable: boolean }> {
		set(reachable: boolean) {
			this.setState({ reachable });
		}
	})({ reachable: true });
	const Graphs = views['/graphs'];
	const node: ReactNode = (
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
			<Live.Provider value={live}>
				<Graphs {...viewProps(r.ubus, { width: 108, height: 36 })} />
			</Live.Provider>
		</Keys.Provider>
	);
	const t = terminal(node, { columns: 110, rows: 44 });
	try {
		await t.until('Memory used');
		await t.press('r');
		let f = await t.until('d device 1/');
		assert.doesNotMatch(f, /lan \(br-lan\)/, 'no names yet');
		back = true;
		live.set(false);
		live.set(true);
		f = await t.until(/^lan \(br-lan\) /m);
		assert.equal(r.calls.filter(c => c === 'network.interface.dump').length, 2);
		// names there: not asked again
		live.set(false);
		live.set(true);
		await new Promise(res => setTimeout(res, 50));
		assert.equal(r.calls.filter(c => c === 'network.interface.dump').length, 2);
	} finally {
		t.unmount();
	}
});

test('Graphs: a narrow terminal has one chart a row', async () => {
	const { t } = page('/graphs', statsRouter(), {}, { columns: 70, rows: 60 });
	try {
		const f = await t.until('CPU');
		assert.doesNotMatch(f, /Traffic .*Load/);
	} finally {
		t.unmount();
	}
});

test('Graphs at 80×24: the page fits the rows the shell gives it, the keys line in view; n pages through every chart', async () => {
	// the shell's frame at 80×24 leaves the page 19 rows (its header, the keys line, a row to spare)
	const height = 19;
	const { t } = page('/graphs', statsRouter(), { height, width: 78 }, { columns: 80, rows: 24 });
	try {
		await t.until('r refresh');
		await t.press('r');
		const seen = new Set<string>();
		let f = await t.until(/n charts 1\/\d/);
		const pages = Number(f.match(/n charts 1\/(\d)/)![1]);
		for (let i = 0; i < pages; i++) {
			f = await t.until(`n charts ${i + 1}/${pages}`);
			const lines = f.replace(/\n+$/, '').split('\n');
			assert.ok(lines.length <= height, `${lines.length} rows:\n${f}`);
			assert.match(lines.at(-1)!, /v all devices · r refresh$/);
			for (const title of ['Traffic', 'Load', 'Memory used', 'CPU']) if (lines.some(l => l.startsWith(title))) seen.add(title);
			await t.press('n');
		}
		assert.deepEqual([...seen].sort(), ['CPU', 'Load', 'Memory used', 'Traffic']);
		await t.until('n charts 1/');
	} finally {
		t.unmount();
	}
});

test('Graphs in two columns on a short page: slim too, the keys line in view; n only pages charts', async () => {
	const height = 9;
	const { t } = page('/graphs', statsRouter(), { height, width: 108 }, { columns: 110, rows: 30 });
	try {
		await t.until('r refresh');
		await t.press('r');
		let f = await t.until(/n charts 1\/2/);
		let lines = f.replace(/\n+$/, '').split('\n');
		assert.ok(lines.length <= height, `${lines.length} rows:\n${f}`);
		assert.match(lines.at(-1)!, /r refresh$/);
		assert.match(f, /Traffic .*Load/, 'still two a row');
		// the table: n leaves the charts' page as it is
		await t.press('v', 'n', 'v');
		f = await t.until(/n charts \d\/2/);
		assert.match(f, /n charts 1\/2/);
		lines = f.replace(/\n+$/, '').split('\n');
		assert.ok(lines.length <= height);
	} finally {
		t.unmount();
	}
});

test('braille: points and axes that aren\'t numbers draw nothing, and don\'t hang', () => {
	const at = (points: [number, number][]): ChartSeries => ({ key: 'a', label: '', slot: 1, points });
	const opts = { start: 0, end: 10, domain: [0, 10] as [number, number], gap: 10, width: 5, height: 2 };
	const text = (rows: { char: string }[][]) => rows.map(r => r.map(c => c.char).join('')).join('|');
	assert.equal(text(plot([at([[0, 5], [5, Number.NaN], [10, 5]])], opts)), text(plot([at([[0, 5], [10, 5]])], opts)));
	assert.equal(text(plot([at([[0, 5], [10, 5]])], { ...opts, domain: [Number.NaN, Number.NaN] })), '     |     ');
	assert.equal(text(plot([at([[0, 5], [Number.POSITIVE_INFINITY, 5]])], { ...opts, end: Number.NaN })), '     |     ');
});

test('chart forms: an area filled down to where it starts, bars in eighths of a row, a pair\'s out side hanging below zero', () => {
	const rows = (r: { char: string }[][]) => r.map(x => x.map(c => c.char).join(''));
	const opts = { start: 0, end: 10, gap: 10, width: 5, height: 2 };
	// a level at 5 of 10 as an area: the lower row full, nothing above
	const area = rows(plot([{ key: 'a', label: '', slot: 1, points: [[0, 0, 5], [10, 0, 5]] }], { ...opts, domain: [0, 10], form: 'area' }));
	assert.deepEqual(area.map(r => r.replace(/[⠀-⣿]/g, '#')), ['     ', '#####']);
	assert.match(area[1], /^⣿+$/);
	// bars: 5 of 10 fills the lower row; 3 of 10 is 4.8 eighths of it: ▅
	const bar = (v: number) => rows(plot([{ key: 'b', label: '', slot: 1, points: [[10, 0, v]] }], { ...opts, domain: [0, 10], form: 'bars', bar: [-2, 0] }));
	assert.deepEqual(bar(5), ['     ', '    █']);
	assert.deepEqual(bar(3), ['     ', '    ▅']);
	// a pair: in up from the middle, out down from it
	const pair = rows(plot([
		{ key: 'in', label: '', slot: 1, points: [[10, 0, 10]] },
		{ key: 'out', label: '', slot: 2, out: true, points: [[10, 0, -2.5]] },
	], { ...opts, domain: [-10, 10], form: 'bars', bar: [-2, 0] }));
	assert.deepEqual(pair, ['    █', '    ▔']);
});

test('settings: tui.toml\'s chart, the flag over it; a value that isn\'t a form refused, naming the line', () => {
	assert.deepEqual(parseSettings('# mine\nchart = "area" # filled\n'), { chart: 'area' });
	assert.throws(() => parseSettings('chart = "pie"'), /line 1: chart is one of line, area, bars/);
	assert.throws(() => parseSettings('colour = "red"'), /no setting "colour"/);
	assert.throws(() => parseSettings('chart = area'), /isn't a string/);
	const dir = mkdtempSync(join(tmpdir(), 'sewr-settings-'));
	mkdirSync(join(dir, 'sewr'));
	writeFileSync(join(dir, 'sewr', 'tui.toml'), 'chart = "bars"\n');
	assert.deepEqual(loadSettings({ env: { XDG_CONFIG_HOME: dir } }), { chart: 'bars' });
	assert.deepEqual(loadSettings({ env: { XDG_CONFIG_HOME: dir }, chart: 'line' }), { chart: 'line' });
	assert.throws(() => loadSettings({ env: { XDG_CONFIG_HOME: dir }, chart: 'pie' }), /--chart: chart is one of/);
	assert.deepEqual(loadSettings({ env: { XDG_CONFIG_HOME: join(dir, 'none') } }), {});
});

test('cycle: the next entry, or the one before (a key\'s capital), round the ends', () => {
	assert.deepEqual([cycle(['a', 'b', 'c'], 2), cycle(['a', 'b', 'c'], 0, true), cycle(['a', 'b', 'c'], 0)], ['a', 'c', 'b']);
});

// --- Wireless clients

test('Wireless clients: each one\'s signal over time under the list, once there are two polls', async () => {
	let signal = -50;
	const r = router({
		'iwinfo.assoclist': (p: any) => ({
			result: [0, { results: p.device === 'phy0-ap0' ? [{ mac: 'AA:BB:CC:00:00:01', signal: signal -= 2 }, { mac: 'AA:BB:CC:00:00:09', signal: -80 }] : [] }],
		}),
	});
	const { t } = page('/wireless', r);
	try {
		let f = await t.until('2 clients on');
		assert.doesNotMatch(f, /Signal over time/);
		await t.press('r');
		f = await t.until('Signal over time');
		assert.match(f, /● laptop -54 dBm +● aa:bb:cc:00:00:09 -80 dBm/);
		assert.match(f, /-30 dBm┤/);
		assert.match(f, /-90 dBm┤/);
		assert.ok(braille(f) >= 2);
	} finally {
		t.unmount();
	}
});

// --- Channel scan

test('Channel scan: the interface picked, a scan when asked; bars per band with the radio\'s own channel, the networks', async () => {
	let reply: object = { result: [0, scanReply] };
	const seen: string[] = [];
	const r = router({ 'sewr-monitor.scan': (p: any) => (seen.push(p.device), reply) });
	const { t } = page('/wireless/scan', r);
	try {
		let f = await t.until('[ Scan ]');
		assert.match(f, /nothing else: sewr, LuCI and other\s+tools wait/);
		assert.match(f, /Interface +phy0-ap0/);
		assert.equal(seen.length, 0, 'never by itself');
		await t.press(KEY.enter, 'phy1', KEY.enter); // picked by typing
		await t.until(/Interface +phy1-ap0/);
		await t.press(KEY.enter, 'phy0', KEY.enter);
		await t.until(/Interface +phy0-ap0/);
		await t.press(KEY.down, KEY.enter); // Scan
		f = await t.until('2.4 GHz: channels');
		assert.deepEqual(seen, ['phy0-ap0']);
		assert.match(f, /^ +1 █+ +1 · -48 dBm/m);
		assert.match(f, /\* this radio's channel/);
		// down to the networks: the bars and the rows scroll
		await downTo(t, /aa:bb:cc:00:10:03/);
		f = t.frame();
		assert.match(f, /6 networks seen by phy0-ap0/);
		assert.match(f, /\(hidden\) +11 · 2\.4 GHz +-86 dBm +open/);
		reply = { result: [0, { refused: 'interval', wait: 21 }] };
		await t.press('s');
		f = await t.until('Scan failed');
		assert.match(f, /try again in 21 s/);
	} finally {
		t.unmount();
	}
});

test('Channel scan: no radio up says so', async () => {
	const { t } = page('/wireless/scan', router({ 'iwinfo.devices': { result: [0, { devices: [] }] } }));
	try {
		await t.until('No wireless interface is up');
	} finally {
		t.unmount();
	}
});

// --- Processes

const processesReply = {
	self: 310, cpu: proc.statCpuP13, users: [{ uid: 0, name: 'root' }, { uid: 81, name: 'ubus' }], truncated: false,
	processes: [
		{ pid: 1, uid: 0, comm: 'procd', state: 'S', ppid: 0, flags: 4194560, utime: 0, stime: 1, start: '5', rss: 272 * 4096, cmd: '/sbin/procd' },
		{ pid: 310, uid: 0, comm: 'rpcd', state: 'R', ppid: 1, flags: 4194304, utime: 5, stime: 2, start: '5131329', rss: 956 * 4096, cmd: '/sbin/rpcd -s /var/run/ubus/ubus.sock -t 30' },
		{ pid: 388, uid: 81, comm: 'uhttpd', state: 'S', ppid: 1, flags: 4194560, utime: 0, stime: 0, start: '5131338', rss: 425 * 4096, cmd: '/usr/sbin/uhttpd -f -h /www' },
		{ pid: 500, uid: 0, comm: 'sleep', state: 'S', ppid: 1, flags: 4194560, utime: 0, stime: 0, start: '77', rss: 4096, cmd: 'sleep 600' },
		{ pid: 7, uid: 0, comm: 'kworker/0:1', state: 'I', ppid: 2, flags: 69238880, utime: 0, stime: 31, start: '12', rss: 0, cmd: '' },
	],
};

// sewr's own definition (core's built-in-defs.ts), as the shell shows it:
// the package pages' view with the session's answers for its calls
function processes(r: ReturnType<typeof router>, kill = true) {
	const { page } = checkBuiltIns().find(b => b.info.path === '/processes')!;
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), c.function !== 'kill' || kill]));
	const asked: Question[] = [];
	const t = terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: q => (asked.push(q), () => {}) }}>
			<PluginPageView {...viewProps(r.ubus, { width: 108, height: 36 })} page={page} answers={answers} />
		</Keys.Provider>,
		{ columns: 110, rows: 44 },
	);
	return { t, asked };
}

test('Processes (sewr\'s own definition): the counts, kernel threads hidden, the filter; End and Kill, End asked first naming the process', async () => {
	const kills: Record<string, unknown>[] = [];
	const r = router({
		'sewr-monitor.processes': { result: [0, processesReply] },
		'sewr-monitor.kill': (p: any) => (kills.push({ ...p }), { result: [0, { killed: true }] }),
	});
	const { t, asked } = processes(r);
	try {
		let f = await t.until('sleep 600');
		assert.match(f, /Processes\s+5/);
		assert.match(f, /Kernel threads\s+1/);
		assert.match(f, /Kernel threads\s+Hidden/);
		assert.match(f, /4 of 5 rows/);
		assert.doesNotMatch(f, /kworker/);
		// the filter
		await t.press(KEY.enter);
		await t.type('sle');
		await t.press(KEY.enter);
		f = await t.until(f => !f.includes('uhttpd -f'));
		assert.match(f, /sleep 600/);
		// End, asked first, naming the process
		await downTo(t, /sleep 600/);
		await t.press(KEY.enter);
		await t.until('[ End ]');
		assert.match(t.frame(), /\[ End \]\s+\[ Kill \]/);
		await t.press(KEY.down, KEY.enter);
		await t.until(() => asked.length === 1);
		assert.deepEqual([asked[0].text.trim(), asked[0].yes, asked[0].strong], ['Send TERM to this process? It asks it to end. A service procd watches may be started again.', 'End sleep (500)', undefined]);
		asked[0].onYes();
		await t.until('TERM sent.');
		assert.deepEqual([...kills], [{ pid: 500, signal: 'TERM', start: '77' }]);
	} finally {
		t.unmount();
	}
});

test('Processes (sewr\'s own definition): a kill whose process the list loaded after it no longer has: what came of it said at the table', async () => {
	let ended = false;
	// (another process after it: its place in the list)
	const more = { ...processesReply, processes: [...processesReply.processes, { ...processesReply.processes[3], pid: 501, start: '78', cmd: 'sleep 900' }] };
	const r = router({
		'sewr-monitor.processes': () => ({ result: [0, ended ? { ...more, processes: more.processes.filter(p => p.pid !== 500) } : more] }),
		'sewr-monitor.kill': () => (ended = true, { result: [0, { killed: true }] }),
	});
	const { t, asked } = processes(r);
	try {
		await t.until('sleep 600');
		await downTo(t, /sleep 600/);
		await t.press(KEY.enter);
		await t.until('[ End ]');
		await t.press(KEY.down, KEY.enter);
		await t.until(() => asked.length === 1);
		asked[0].onYes();
		const f = await t.until('End sleep (500): TERM sent.');
		assert.doesNotMatch(f, /sleep 600/);
		// what was open went with its row: not the next process's, its End under the cursor
		assert.match(f, /sleep 900/);
		assert.doesNotMatch(f, /\[ End \]|PID: 501/);
	} finally {
		t.unmount();
	}
});

test('Processes (sewr\'s own definition): uhttpd forced, pid 1 none; without the kill grant, only the list', async () => {
	const kills: Record<string, unknown>[] = [];
	const r = router({
		'sewr-monitor.processes': { result: [0, processesReply] },
		'sewr-monitor.kill': (p: any) => (kills.push({ ...p }), { result: [0, { killed: true }] }),
	});
	const { t, asked } = processes(r);
	try {
		await t.until('sleep 600');
		// pid 1: none
		await downTo(t, /\/sbin\/procd/);
		await t.press(KEY.enter);
		await t.until('PID: 1');
		assert.doesNotMatch(t.frame(), /\[ (Force )?(End|Kill|end|kill) \]/);
		// rpcd itself: none, its note in the opened row
		await t.press(KEY.enter);
		await downTo(t, /\/sbin\/rpcd/);
		await t.press(KEY.enter);
		await t.until('(answers sewr: not killed from here)');
		assert.doesNotMatch(t.frame(), /\[ (Force )?(End|Kill|end|kill) \]/);
		await t.press(KEY.enter);
		await downTo(t, /uhttpd -f/);
		await t.press(KEY.enter);
		await t.until('[ Force end ]');
		assert.match(t.frame(), /\[ Force end \]\s+\[ Force kill \]/);
		assert.doesNotMatch(t.frame(), /\[ End \]/);
		await t.press(KEY.down, KEY.enter);
		await t.until(() => asked.length === 1);
		assert.equal(asked[0].yes, 'Force end uhttpd (388)');
		assert.equal(asked[0].strong, true);
		assert.match(asked[0].text, /The router depends on this process/);
		asked[0].onYes();
		await t.until('TERM sent.');
		assert.deepEqual([...kills], [{ pid: 388, signal: 'TERM', start: '5131338', force: true }]);
	} finally {
		t.unmount();
	}
	const r2 = router({ 'sewr-monitor.processes': { result: [0, processesReply] } });
	const no = processes(r2, false);
	try {
		await no.t.until('sleep 600');
		await downTo(no.t, /sleep 600/);
		await no.t.press(KEY.enter);
		await no.t.until('PID: 500');
		assert.doesNotMatch(no.t.frame(), /\[ End \]/);
	} finally {
		no.t.unmount();
	}
});

// --- Connections

// sewr's own definition as the shell shows it: the counts, the note, where
// traffic goes (from the next poll), per host grouped and named, the list
// with names from the leases (odhcpd's over dnsmasq's file)
test('Connections (sewr\'s own definition): the counts, per host named, the list named from the leases; the flow from the next poll', async () => {
	const line = (src: string, dst: string, dport: number, bytes: number) =>
		`ipv4 2 tcp 6 100 ESTABLISHED src=${src} dst=${dst} sport=5000 dport=${dport} packets=1 bytes=${bytes} src=${dst} dst=203.0.113.5 sport=${dport} dport=5000 packets=1 bytes=${bytes} [ASSURED] mark=0 zone=0 use=2`;
	const r = router({
		'sewr-monitor.conntrack': { result: [0, { text: `${line('192.0.2.50', '1.1.1.1', 443, 5000)}\n${line('192.0.2.51', '9.9.9.9', 853, 100)}\n`, count: 2, limit: 16384, truncated: false, max: 262144 }] },
		'dhcp.ipv4leases': { result: [0, { device: { 'br-lan': { leases: [{ mac: 'aabbcc000002', hostname: 'phone', address: '192.0.2.51', valid: 60 }] } } }] },
	});
	const { page } = checkBuiltIns().find(b => b.info.path === '/connections')!;
	const t = terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
			<PluginPageView {...viewProps(r.ubus, { width: 108, height: 60 })} page={page} answers={new Map(pluginPageChecks(page).map(c => [accessKey(c), true]))} />
		</Keys.Provider>,
		{ columns: 110, rows: 70 },
	);
	try {
		const f = await t.until(f => f.includes('Per host') && f.includes('9.9.9.9'));
		assert.match(f, /Tracked\s+2/);
		assert.match(f, /At most\s+16384/);
		assert.match(f, /Listed\s+2\n/);
		assert.match(f, /Bytes of hardware-offloaded flows aren't counted/);
		assert.match(f, /Shown from the next poll: a rate takes two\./);
		// the laptop from dnsmasq's file, the phone from odhcpd's
		assert.match(f, /laptop.*9\.77 KiB/);
		assert.match(f, /phone/);
		assert.match(f, /1\.1\.1\.1/);
		assert.match(f, /established/);
	} finally {
		t.unmount();
	}
});

// --- the overview's upgrades

test('Overview: the upgrades the lists have, asked once, where Packages may be opened; p opens it', async () => {
	const opened: string[] = [];
	const upgradable = { result: [0, { lists: { updated: 1, now: 100 }, packages: [{ name: 'curl', version: '8.1' }, { name: 'dnsmasq', version: '2.90' }] }] };
	const r = router({ 'sewr-packages.upgradable': upgradable });
	const { t } = page('/', r, { open: p => void opened.push(p) });
	try {
		await t.until('2 upgrades available (p)');
		await t.press('r');
		await t.press('p');
		assert.deepEqual(opened, ['/packages']);
		assert.equal(r.requests.flat().filter(c => c === 'sewr-packages.upgradable').length, 1);
	} finally {
		t.unmount();
	}
	// not allowed to open Packages: not asked
	const r2 = router({ 'sewr-packages.upgradable': upgradable });
	const p2 = page('/', r2, { allowed: path => path !== '/packages' });
	try {
		const f = await p2.t.until('Interfaces');
		assert.doesNotMatch(f, /upgrade/);
		assert.equal(r2.requests.flat().filter(c => c === 'sewr-packages.upgradable').length, 0);
	} finally {
		p2.t.unmount();
	}
});

test('Processes (sewr\'s own definition): the counts on one line; an opened row\'s command wrapped, not cut; why a row has no kill; a choice\'s list moves nothing above it', async () => {
	const long = `/usr/bin/long ${'--option value '.repeat(12)}--last`;
	const reply = { ...processesReply, processes: [...processesReply.processes, { ...processesReply.processes[3], pid: 600, start: '90', cmd: long }] };
	const { t } = processes(router({ 'sewr-monitor.processes': { result: [0, reply] } }));
	try {
		let f = await t.until('sleep 600');
		assert.match(f, /Processes 6 · Kernel threads 1 · Listed all/);
		// the choice's list: under the lines, the lines above it where they were
		const at = (s: string, x: string) => s.split('\n').findIndex(l => l.includes(x));
		const rows = at(f, '5 of 6 rows'), least = at(f, 'Kernel threads   Hidden');
		await t.press(KEY.down, KEY.enter);
		f = await t.until('Kernel threads: type to filter');
		assert.deepEqual([at(f, '5 of 6 rows'), at(f, 'Kernel threads   Hidden')], [rows, least]);
		assert.ok(at(f, 'Kernel threads: type to filter') > rows);
		await t.press(KEY.escape);
		// the long command, all of it, over lines of its own
		await downTo(t, /\/usr\/bin\/long/);
		await t.press(KEY.enter);
		f = await t.until('--last');
		const lines = f.split('\n'), from = lines.findIndex(l => l.includes('Command: /usr/bin/long'));
		assert.ok(from >= 0, f);
		assert.equal(lines.slice(from, from + 4).map(l => l.trim()).join(' ').replace(/\s+/g, ' ').match(/Command: (.*--last)/)?.[1], long.replace(/\s+/g, ' '));
		assert.doesNotMatch(lines[from], /…/);
		// pid 1: why there's no End or Kill
		await t.press(KEY.enter, KEY.up, KEY.up, KEY.up, KEY.up);
		await t.until(/› ▸\s+1\s/);
		await t.press(KEY.enter);
		await t.until('(pid 1: not killed from here)');
	} finally {
		t.unmount();
	}
});

test('Processes (sewr\'s own definition): the cursor stays on its process as a poll reorders the rows by CPU; those at 0% keep their order', async c => {
	// (Date mocked: a load 20 s after the one before has rates of its own)
	c.mock.timers.enable({ apis: ['Date'], now: Date.now() });
	const later = () => c.mock.timers.setTime(Date.now() + 20_000);
	// each poll: the CPUs' ticks grow by 1000, each process's by its share then
	const shares = [[0, 0, 0, 0, 0], [300, 100, 2, 1, 3], [100, 500, 3, 2, 1]];
	let poll = 0;
	const reply = () => {
		const k = Math.min(poll++, shares.length - 1), sum = (n: number) => shares.slice(0, k + 1).reduce((t, s) => t + s[n], 0);
		return { result: [0, {
			self: 310, cpu: `cpu  ${1000 * k} 0 0 0 0 0 0 0 0 0`, users: [{ uid: 0, name: 'root' }], truncated: false,
			processes: ['a', 'b', 'c', 'd', 'e'].map((x, n) => ({ pid: 600 + n, uid: 0, comm: 'sleep', state: 'S', ppid: 1, flags: 4194560, utime: sum(n), stime: 0, start: String(90 + n), rss: 4096, cmd: `sleep ${x}` })),
		}] };
	};
	const { t } = processes(router({ 'sewr-monitor.processes': reply }));
	const order = (f: string) => [...f.matchAll(/sleep ([a-e])/g)].map(m => m[1]).join('');
	try {
		await t.until('sleep e');
		later();
		await t.press('r');
		let f = await t.until(f => order(f) === 'abcde' && f.includes('30%'));
		await downTo(t, /sleep b/);
		later();
		await t.press('r');
		f = await t.until(f => order(f) === 'bacde' && f.includes('50%'));
		assert.match(f.split('\n').find(l => l.includes('›'))!, /sleep b/);
	} finally {
		t.unmount();
	}
});

test('Processes (sewr\'s own definition): a question about a row is taken back once the row is gone', async () => {
	let gone = false;
	const r = router({ 'sewr-monitor.processes': () => ({ result: [0, gone ? { ...processesReply, processes: processesReply.processes.filter(p => p.pid !== 500) } : processesReply] }) });
	const { page: p } = checkBuiltIns().find(b => b.info.path === '/processes')!;
	const asked: Question[] = [], takenBack: string[] = [];
	const t = terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: q => (asked.push(q), () => takenBack.push(q.yes)) }}>
			<PluginPageView {...viewProps(r.ubus, { width: 108, height: 36 })} page={p} answers={new Map(pluginPageChecks(p).map(c => [accessKey(c), true]))} />
		</Keys.Provider>,
		{ columns: 110, rows: 44 },
	);
	try {
		await t.until('sleep 600');
		await downTo(t, /sleep 600/);
		await t.press(KEY.enter);
		await t.until('[ End ]');
		await t.press(KEY.down, KEY.enter);
		await t.until(() => asked.length === 1);
		assert.deepEqual(takenBack, []);
		gone = true;
		await t.press('r');
		await t.until(f => !f.includes('sleep 600'));
		await t.until(() => takenBack.length === 1);
		assert.deepEqual(takenBack, ['End sleep (500)']);
	} finally {
		t.unmount();
	}
});

test('Processes (sewr\'s own definition): a question about a row is taken back once the filter hides the row', async () => {
	const r = router({ 'sewr-monitor.processes': { result: [0, processesReply] } });
	const { page: p } = checkBuiltIns().find(b => b.info.path === '/processes')!;
	const asked: Question[] = [], takenBack: string[] = [];
	const t = terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: q => (asked.push(q), () => takenBack.push(q.yes)) }}>
			<PluginPageView {...viewProps(r.ubus, { width: 108, height: 36 })} page={p} answers={new Map(pluginPageChecks(p).map(c => [accessKey(c), true]))} />
		</Keys.Provider>,
		{ columns: 110, rows: 44 },
	);
	try {
		await t.until('sleep 600');
		await downTo(t, /sleep 600/);
		await t.press(KEY.enter);
		await t.until('[ End ]');
		await t.press(KEY.down, KEY.enter);
		await t.until(() => asked.length === 1);
		assert.deepEqual(takenBack, []);
		// the filter, typed: the row isn't drawn any more
		for (let i = 0; i < 80 && !/›.*Filter/.test(t.frame()); i++) await t.press(KEY.up);
		await t.press(KEY.enter);
		await t.type('rpcd');
		await t.press(KEY.enter);
		await t.until(f => !f.includes('sleep 600'));
		await t.until(() => takenBack.length === 1);
		assert.deepEqual(takenBack, ['End sleep (500)']);
	} finally {
		t.unmount();
	}
});
