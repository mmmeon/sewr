// The Monitoring pages' view models, as both clients use them: the
// graphs' history and charts, the channel scan's controller and what it
// found, and what ending a process asks first.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { agoText, chartGap, NOW_TEXT } from '../src/chart-stats.ts';
import { ClientsLoader } from '../src/clients.ts';
import { LoadController } from '../src/controllers.ts';
import { formatRate } from '../src/format.ts';
import { memoryLow, parseStatsHistory, StatsLoader, type StatsSample } from '../src/monitor.ts';
import { loadOverviewUpgrades } from '../src/packages-common.ts';
import { SignalHistory } from '../src/views/clients.ts';
import { TERMINAL_CLIENT, WEB_CLIENT } from '../src/views/common.ts';
import { deviceNames, deviceRows, graphDevices, GraphsHistory, graphsHistory, graphsNote, loadDeviceNames, overviewTiles, shownDevice } from '../src/views/graphs.ts';
import { bandUses, ChannelScan, channelLabel, channelText, networksTitle, scanNote, scanRows } from '../src/views/scan.ts';
import { parseScan } from '../src/scan.ts';
import { denied, router } from './router.ts';
import { scanReply } from './scan-reply.ts';

const stats = { fetchedAt: 0, requestMs: 0, requests: 1 };

const sample = (uptime: number, lan: number, cpu: [number, number], used = 40): StatsSample => ({
	uptime, load: [0.5, 0.25, 0.1], memory: { total: 100 * 1024 * 1024, available: (100 - used) * 1024 * 1024 }, cpu: { busy: cpu[0], total: cpu[1] },
	devices: new Map([['lo', { rx: 1, tx: 1 }], ['br-lan', { rx: lan, tx: lan / 2 }], ['eth0', { rx: 10, tx: 10 }], ['wg0', { rx: 0, tx: 0 }]]),
	...stats,
});

const dump = {
	interface: [
		{ interface: 'lan', l3_device: 'br-lan' }, { interface: 'loopback', l3_device: 'lo' }, { interface: 'wan', device: 'eth0' },
		{ interface: 'wan6', l3_device: 'eth0' },
	],
};

test('graphs: devices by the interfaces they carry, lan\'s charted unless one was chosen', async () => {
	const names = deviceNames(dump);
	assert.deepEqual([...names], [['br-lan', ['lan']], ['eth0', ['wan', 'wan6']]]);
	const s = sample(100, 0, [0, 0]);
	assert.deepEqual(graphDevices(s, names), ['br-lan', 'eth0', 'wg0']);
	assert.equal(shownDevice(s, names), 'br-lan');
	assert.equal(shownDevice(s, names, 'wg0'), 'wg0');
	assert.equal(shownDevice(s, names, 'gone'), 'br-lan');
	assert.equal(shownDevice(s, new Map()), 'br-lan', 'without names: the first by name');
	const r = router({ 'network.interface.dump': { result: [0, dump] } });
	assert.deepEqual([...await loadDeviceNames(r.ubus)].length, 2);
	assert.equal((await loadDeviceNames(router({ 'network.interface.dump': denied }).ubus)).size, 0);
});

test('graphs: the window from the polls, the charts\' axes and lines, the table\'s rates', () => {
	const names = deviceNames(dump);
	const h = new GraphsHistory(3000);
	const a = sample(100, 3000, [10, 100]), b = sample(103, 6000, [40, 200], 50);
	h.add(a);
	h.add(b);
	h.add(b); // the same sample again: nothing more
	const v = h.view(b, names, TERMINAL_CLIENT);
	assert.equal(v.shown, 'br-lan');
	assert.deepEqual(v.devices.map(d => d.label), ['lan (br-lan)', 'wan, wan6 (eth0)', 'wg0']);
	const by = new Map(v.charts.map(c => [c.key, c]));
	assert.deepEqual([...by.keys()], ['traffic', 'load', 'mem', 'cpu']);
	const t = by.get('traffic')!;
	assert.equal(t.label, 'Traffic of lan (br-lan)');
	assert.deepEqual(t.series.map(s => [s.label, s.slot, s.points]), [['in', 1, [[103, 1000]]], ['out', 2, [[103, 500]]]]);
	assert.deepEqual([t.end, t.span, t.gap, t.domain], [103, 600, 9, [0, 1024]]);
	assert.equal(t.format(2048), '2.00 KiB/s');
	assert.deepEqual(by.get('cpu')!.series[0].points, [[103, 30]]);
	assert.match(by.get('cpu')!.note!, /sewr's own requests/);
	assert.deepEqual(by.get('load')!.domain, [0, 1]);
	assert.equal(by.get('load')!.note, '1, 5, 15 minutes: 0.50 0.25 0.10');
	assert.match(by.get('mem')!.note!, /^50\.0 MiB of 100 MiB \(50%\)/);
	assert.deepEqual(v.rows.map(r => r.cells), [
		{ device: 'lan (br-lan)', in: '1000 B/s', out: '500 B/s', received: '5.86 KiB', sent: '2.93 KiB' },
		{ device: 'wan, wan6 (eth0)', in: '0 B/s', out: '0 B/s', received: '10 B', sent: '10 B' },
		{ device: 'wg0', in: '0 B/s', out: '0 B/s', received: '0 B', sent: '0 B' },
	]);
	assert.equal(deviceRows(a, new Map(), names)[0].cells.in, '–', 'before two polls: no rate');
	// another device chosen
	assert.equal(h.view(b, names, WEB_CLIENT, 'eth0').charts[0].label, 'Traffic of wan, wan6 (eth0)');
	assert.match(graphsNote(3000, WEB_CLIENT), /^Every 3 s .* the last 10 minutes, kept in this page until you sign out, begun with the router.s own samples/);
});

// --- the channel scan

test('channel scan: the radios to scan through, a scan through the one chosen with its own channel, a failure said', async () => {
	let reply: object = { result: [0, scanReply] };
	const r = router({ 'sewr-monitor.scan': () => reply });
	const scan = new ChannelScan(r.ubus);
	assert.equal(scan.device, undefined);
	await scan.scan(); // nothing to scan through yet
	await scan.load();
	assert.deepEqual(scan.state.devices, ['phy0-ap0', 'phy1-ap0']);
	assert.equal(scan.device, 'phy0-ap0');
	scan.choose('phy1-ap0');
	assert.equal(scan.device, 'phy1-ap0');
	scan.choose('phy0-ap0');
	const going = scan.scan();
	assert.equal(scan.state.scanning, true);
	scan.choose('phy1-ap0'); // not while it scans
	await going;
	const s = scan.state;
	assert.deepEqual([s.scanning, s.error, s.result?.device, s.result?.list.length], [false, undefined, 'phy0-ap0', 6]);
	assert.deepEqual(s.result?.own, { band: '5g', channel: 36 });
	reply = { result: [0, { refused: 'interval', wait: 12 }] };
	await scan.scan();
	assert.match(scan.state.error!, /12 s/);
	assert.equal(scan.state.result?.device, 'phy0-ap0', 'the last result stays');
});

test('channel scan: a session gone says so, once; a list that can\'t load says why', async () => {
	let expired = 0;
	const r = router({ 'iwinfo.devices': denied });
	const scan = new ChannelScan(r.ubus, { expired: () => expired++ });
	await scan.load();
	assert.equal(expired, 1);
	const r2 = router({ 'iwinfo.devices': { error: { code: -32000, message: 'Object not found' } } });
	const s2 = new ChannelScan(r2.ubus);
	await s2.load();
	assert.ok(s2.state.loadError);
});

test('channel scan: bands with how busy each channel is, the radio\'s own; the networks as rows', () => {
	const list = parseScan(scanReply);
	const uses = bandUses({ device: 'phy0-ap0', list, own: { band: '5g', channel: 36 }, at: new Date(0) });
	assert.deepEqual(uses.map(u => [u.band, u.title, u.own]), [['2g', '2.4 GHz: channels', undefined], ['5g', '5 GHz: channels', 36]]);
	assert.match(uses[1].note, /This radio is on 36\.$/);
	const ch6 = uses[0].use.find(c => c.channel === 6)!;
	assert.equal(channelText(ch6), '1 · -71 dBm');
	assert.equal(channelLabel({ channel: 2, mhz: 0, networks: 0, primary: 0 }), 'Channel 2: 0 networks');
	assert.equal(channelText({ channel: 2, mhz: 0, networks: 0, primary: 0 }), '–');
	assert.ok(uses[0].most >= 1);
	assert.equal(networksTitle({ device: 'phy0-ap0', list, at: new Date(0) }), '6 networks seen by phy0-ap0');
	const rows = scanRows(list);
	const hidden = rows.find(x => !x.ssid)!;
	assert.deepEqual(hidden.cells, { network: '(hidden)', channel: '11 · 2.4 GHz', signal: '-86 dBm', security: 'open', bssid: 'aa:bb:cc:00:10:03' });
	const old = rows.find(x => x.ssid === 'old')!;
	assert.equal(old.cells.network, 'old · Ad-Hoc');
	assert.equal(rows.find(x => x.ssid === 'wide')!.cells.channel, '100 · 5 GHz, 160 MHz');
	assert.match(scanNote(TERMINAL_CLIENT), /nothing else: sewr, LuCI/);
});

// --- what the review found

test('a signal that isn\'t a number reads as none, and the chart\'s axis stays a number', async () => {
	const r = router({
		'iwinfo.assoclist': (p: any) => ({
			result: [0, { results: p.device === 'phy0-ap0' ? [{ mac: 'AA:BB:CC:00:00:01', signal: 'x' }, { mac: 'AA:BB:CC:00:00:02', signal: -60 }, { mac: 'AA:BB:CC:00:00:03', signal: 0 }] : [] }],
		}),
	});
	const a = await new ClientsLoader(r.ubus).load();
	assert.ok(a.stations.status === 'ok');
	assert.deepEqual(a.stations.data.map(s => s.signal), [-60, undefined, undefined]);
	const h = new SignalHistory(5000);
	h.add(a);
	// one that got through anyway (a station made elsewhere) is left out of the chart
	h.add({ ...a, fetchedAt: a.fetchedAt + 5000, stations: { status: 'ok', data: [{ ...a.stations.data[0], signal: Number.NaN }] } });
	const c = h.chart()!;
	assert.ok(c.domain.every(Number.isFinite));
	assert.ok(c.series.every(s => s.points.every(p => Number.isFinite(p[1]))));
	assert.equal(c.format(-61.4), '-61 dBm');
	assert.equal(c.gap, chartGap(5000));
});

test('the charts\' words and gap, a rate as text, the overview\'s upgrades', async () => {
	assert.deepEqual([agoText(600), agoText(45), NOW_TEXT(), chartGap(3000)], ['−10 min', '−45 s', 'now', 9]);
	assert.equal(formatRate(2048), '2.00 KiB/s');
	const reply = (lists: object) => router({ 'sewr-packages.upgradable': { result: [0, { lists, packages: [{ name: 'curl', version: '8' }] }] } }).ubus;
	assert.equal(await loadOverviewUpgrades(reply({ updated: 1 })), 1);
	assert.equal(await loadOverviewUpgrades(reply({})), 0, 'no lists: nothing to say');
});

test('graphs: a sample added again adds nothing; the table\'s rates are the last sample\'s', () => {
	const h = new GraphsHistory(3000);
	const a = sample(100, 3000, [10, 100]), b = sample(103, 6000, [40, 200]);
	h.add(a);
	h.add(b);
	h.add(b); // the same sample, drawn again: its rates stay
	const v = h.view(b, new Map(), WEB_CLIENT);
	assert.equal(v.rows.find(r => r.key === 'br-lan')!.cells.in, '1000 B/s');
	assert.equal(v.charts[0].series[0].points.length, 1);
});

test('graphs: one window per router for every page that polls; a late answer left out; no rate across a gap', () => {
	const ubus = { sid: 'a' };
	const h = graphsHistory(ubus, 5000);
	assert.equal(graphsHistory(ubus, 3000), h);
	assert.notEqual(graphsHistory({ sid: 'a' }, 3000), h);
	ubus.sid = 'b'; // signed in again
	assert.notEqual(graphsHistory(ubus, 3000), h);
	ubus.sid = 'a';
	const h2 = graphsHistory(ubus, 5000);
	const a = sample(100, 3000, [10, 100]), b = sample(105, 8000, [40, 200]);
	h2.add(a);
	h2.add(b);
	h2.add(sample(103, 6000, [20, 150])); // Graphs' answer, after the Overview's newer one
	assert.equal(h2.last, b);
	assert.equal(h2.rate('br-lan')?.rx, 1000);
	h2.add(sample(200, 9000, [50, 300])); // back after a while away
	assert.equal(h2.rate('br-lan'), undefined);
});

// rpcd's ring as sewr-monitor's history has it: [rx bytes, rx packets, tx bytes, tx packets]
const ringSample = (uptime: number, lan: number, cpu: [number, number]) => ({
	uptime, load: [0.5, 0.25, 0.1], memory: [100 * 1024 * 1024, 60 * 1024 * 1024], cpu,
	devices: { 'br-lan': [lan, 10, lan / 2, 5], eth0: [10, 1, 10, 1] },
});

test('graphs history: rpcd\'s samples as stats would have had them; one that isn\'t, or not later, left out', () => {
	const h = parseStatsHistory({
		interval: 5,
		samples: [
			ringSample(90, 1000, [5, 50]), { uptime: 'x' }, ringSample(90, 1000, [5, 50]), { ...ringSample(95, 1500, [8, 80]), cpu: undefined },
			{ ...ringSample(96, 0, [0, 0]), memory: [1] }, { ...ringSample(97, 0, [0, 0]), devices: { bad: [1, 2] } },
		],
	});
	assert.equal(h.interval, 5);
	assert.deepEqual(h.samples.map(s => s.uptime), [90, 95, 97]);
	assert.deepEqual(h.samples[0].devices.get('br-lan'), { rx: 1000, rxPackets: 10, tx: 500, txPackets: 5 });
	assert.deepEqual(h.samples[0].memory, { total: 100 * 1024 * 1024, available: 60 * 1024 * 1024 });
	assert.equal(h.samples[1].cpu, undefined);
	assert.equal(h.samples[2].devices.size, 0);
	assert.deepEqual(parseStatsHistory(null), { interval: 0, samples: [] });
});

test('graphs history: the window begins with rpcd\'s samples, asked once with the first poll; the first poll\'s rates from the last of them', async () => {
	let asked = 0;
	const r = router({
		'sewr-monitor.stats': { result: [0, { uptime: '100.00 0', loadavg: '0.5 0.25 0.1 1/50 1', meminfo: 'MemTotal: 102400 kB\nMemAvailable: 61440 kB\n', cpu: 'cpu 10 0 0 90 0 0 0 0', netdev: 'x\ny\n br-lan: 3000 30 0 0 0 0 0 0 1500 15 0 0 0 0 0 0\n' }] },
		'sewr-monitor.history': () => {
			asked++;
			return { result: [0, { interval: 5, samples: [ringSample(85, 0, [0, 0]), ringSample(90, 1000, [5, 50]), ringSample(95, 2000, [8, 80])] }] };
		},
	});
	const h = new GraphsHistory(3000);
	const loader = new StatsLoader(r.ubus, h);
	const first = await loader.load();
	h.add(first);
	await loader.load();
	assert.equal(asked, 1, 'asked once');
	const v = h.view(first, new Map(), WEB_CLIENT);
	const traffic = v.charts[0].series[0].points;
	assert.deepEqual(traffic.map(p => p[0]), [90, 95, 100], 'rpcd\'s samples, then the poll (the first has no rate)');
	assert.deepEqual(traffic.map(p => p[1]), [200, 200, 200]);
	assert.equal(v.charts[0].gap, chartGap(5000), 'their interval counts as a poll\'s');
	assert.equal(h.cpu, 10, 'from the last of them: 2 busy of 20');

	// samples already polled stay; rpcd's later than the first are left out; an error isn't asked again
	const h2 = new GraphsHistory(3000);
	h2.add(sample(93, 2000, [10, 100]));
	h2.seed({ ok: true, data: { interval: 5, samples: [ringSample(85, 0, [0, 0]), ringSample(90, 1000, [5, 50]), ringSample(95, 2000, [8, 80])] } });
	assert.deepEqual(h2.view(sample(93, 2000, [10, 100]), new Map(), WEB_CLIENT).charts[1].series[0].points.map(p => p[0]), [85, 90, 93]);
	const h3 = new GraphsHistory(3000);
	assert.ok(h3.seedCall());
	h3.seed({ ok: false, error: new Error('Access denied') as never });
	assert.equal(h3.seedCall(), undefined);
});

test('overview tiles: load, memory, CPU, then each interface up\'s traffic; memory\'s state as Health has it', () => {
	const h = new GraphsHistory(5000);
	h.add(sample(100, 3000, [10, 100]));
	h.add(sample(105, 8000, [40, 200], 50));
	const ifs = [{ name: 'lan', up: true, device: 'br-lan' }, { name: 'wan', up: false, device: 'eth0' }, { name: 'guest', up: true, device: 'br-lan' }];
	const t = overviewTiles(h, ifs, WEB_CLIENT);
	assert.deepEqual(t.map(x => [x.key, x.title, x.path]), [
		['load', 'Load', '/graphs'], ['mem', 'Memory used', '/graphs'], ['cpu', 'CPU', '/graphs'],
		['traffic:br-lan', 'lan, guest traffic', '/graphs?device=br-lan'],
	]);
	assert.equal(t[3].value, '↓ 1000 B/s ↑ 500 B/s');
	assert.equal(t[3].chart?.shape, 'pair');
	assert.equal(t[1].state, undefined);
	assert.equal(memoryLow(1000, 99), 'Only 10% of the router\'s memory is available: programs may be stopped by the kernel to free some.');
	assert.equal(memoryLow(1000, 100), undefined);
	assert.deepEqual(overviewTiles(new GraphsHistory(), ifs, WEB_CLIENT), []);
});

test('channel scan: loading the list again while it loads asks once', async () => {
	const r = router();
	const scan = new ChannelScan(r.ubus);
	await Promise.all([scan.load(), scan.load()]);
	const asked = () => r.requests.flat().filter(c => c === 'iwinfo.devices').length;
	assert.equal(asked(), 1);
	assert.equal(scan.state.loading, false);
	await scan.load();
	assert.equal(asked(), 2);
});

test('a load asked for again while one runs: once more if that one ends without data, not if it brings some', async () => {
	let calls = 0;
	const answers: (() => Promise<number>)[] = [() => Promise.reject(new Error('timed out')), () => Promise.resolve(7), () => Promise.resolve(8)];
	let release!: () => void;
	const c = new LoadController(() => {
		const a = answers[calls++];
		return calls === 1 ? new Promise<void>(res => { release = res; }).then(a) : a();
	}, { describe: String, expired: () => {} });
	const going = c.reload();
	c.again(); // the shell live again meanwhile
	assert.equal(calls, 1, 'not a second one beside it');
	release();
	await going;
	await new Promise(r => setTimeout(r, 0));
	assert.equal(calls, 2);
	assert.equal(c.getState().data, 7);
	// asked again with nothing running: at once
	c.again();
	assert.equal(calls, 3);
	// asked again while one runs that brings data: nothing more
	let calls2 = 0;
	const d = new LoadController(() => (calls2++, Promise.resolve(1)), { describe: String, expired: () => {} });
	const g = d.reload();
	d.again();
	await g;
	await new Promise(r => setTimeout(r, 0));
	assert.equal(calls2, 1);
});

test('channel scan: the list asked for again while it loads: once more if that one ends without the list', async () => {
	let n = 0;
	const r = router({ 'iwinfo.devices': () => (++n === 1 ? denied : { result: [0, { devices: ['phy0-ap0'] }] }) });
	let expired = 0;
	const scan = new ChannelScan(r.ubus, { expired: () => expired++ });
	const first = scan.load();
	const second = scan.load(); // the shell live again while the first runs
	await first;
	await second;
	await new Promise(res => setTimeout(res, 0));
	assert.equal(expired, 1);
	assert.equal(n, 2);
	assert.deepEqual(scan.state.devices, ['phy0-ap0']);
});

test('a page\'s load says while it\'s under way', async () => {
	let done!: () => void;
	const c = new LoadController(() => new Promise<number>(res => { done = () => res(1); }), { describe: String, expired: () => {} });
	const going = c.reload();
	assert.equal(c.loading, true);
	done();
	await going;
	assert.equal(c.loading, false);
});
