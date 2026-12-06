import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PageError } from '../src/errors.ts';
import { channelMhz, channelUse, encryptionText, loadScanDevices, parseScan, runScan } from '../src/scan.ts';
import { router } from './router.ts';
import { scanReply } from './scan-reply.ts';


test('scan results: band, width and the spectrum each network takes', () => {
	const s = parseScan(scanReply);
	assert.equal(s.length, 6);
	assert.deepEqual(s.map(n => [n.ssid, n.band, n.channel, n.width, n.low, n.high]), [
		['home', '2g', 1, 20, 2402, 2422],
		['neighbour', '2g', 6, 40, 2427, 2467], // 6 and 10
		[undefined, '2g', 11, 20, 2452, 2472],
		['old', '2g', 13, 20, 2462, 2482],
		['home', '5g', 36, 80, 5170, 5250],
		['wide', '5g', 100, 160, 5490, 5650],
	]);
	assert.deepEqual([s[0].bssid, s[0].signal, s[0].quality, s[0].qualityMax, s[0].mode], ['aa:bb:cc:00:10:01', -48, 62, 70, 'Master']);
	assert.deepEqual(s.map(n => n.encryption), ['WPA2/WPA3 PSK/SAE (CCMP)', 'WPA2 PSK (CCMP, TKIP)', 'open', 'WEP', 'WPA3 SAE (CCMP)', 'WPA2 802.1X (CCMP)']);
	assert.deepEqual(parseScan({}), []);
	assert.deepEqual(parseScan(null), []);
});

test('encryption as words', () => {
	assert.equal(encryptionText(undefined), 'open');
	assert.equal(encryptionText({ enabled: true, wpa: [1], authentication: ['psk'], ciphers: ['tkip'] }), 'WPA PSK (TKIP)');
	assert.equal(encryptionText({ enabled: true }), 'encrypted');
});

test('channel frequencies per band', () => {
	assert.deepEqual([channelMhz(1, '2g'), channelMhz(14, '2g'), channelMhz(36, '5g'), channelMhz(165, '5g'), channelMhz(1, '6g'), channelMhz(2, '6g')],
		[2412, 2484, 5180, 5825, 5955, 5935]);
});

test('channel occupancy: overlapping spectrum counts, primaries apart', () => {
	const s = parseScan(scanReply);
	const g = channelUse(s, '2g');
	assert.deepEqual(g.map(c => c.channel), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
	const at = (ch: number) => g.find(c => c.channel === ch)!;
	assert.deepEqual(at(1), { channel: 1, mhz: 2412, networks: 1, primary: 1, strongest: -48 });
	assert.deepEqual([at(3).networks, at(4).networks, at(5).networks], [2, 2, 1]); // home's 20 MHz and neighbour's lower half
	assert.deepEqual([at(6).networks, at(10).networks, at(11).networks], [1, 3, 3]); // neighbour's 40 MHz up to 2467
	assert.equal(at(13).primary, 1);
	const a = channelUse(s, '5g', [36, 177]);
	assert.deepEqual(a.filter(c => c.networks).map(c => [c.channel, c.networks]), [[36, 1], [40, 1], [44, 1], [48, 1], [100, 1], [104, 1], [108, 1], [112, 1], [116, 1], [120, 1], [124, 1], [128, 1]]);
	assert.ok(a.some(c => c.channel === 177));
	assert.deepEqual(channelUse(s, '6g'), []);
});

test('runScan: through the plugin, only interfaces iwinfo listed; busy, the wait and errors said plainly', async () => {
	const seen: string[] = [];
	let next: object | undefined;
	const r = router({
		'sewr-monitor.scan': (p: any) => {
			seen.push(p.device);
			if (next) return next;
			return p.device === 'phy0-ap0' ? { result: [0, scanReply] } : { result: [2] };
		},
	});
	const devices = await loadScanDevices(r.ubus);
	assert.deepEqual(devices, ['phy0-ap0', 'phy1-ap0']);
	assert.equal((await runScan(r.ubus, 'phy0-ap0', devices)).length, 6);
	await assert.rejects(runScan(r.ubus, 'phy1-ap0', devices), (e: any) => e instanceof PageError && /isn't one the router lists/.test(e.message));
	await assert.rejects(runScan(r.ubus, 'eth0; reboot', devices), PageError);
	next = { result: [0, { refused: 'busy', what: 'command' }] };
	await assert.rejects(runScan(r.ubus, 'phy0-ap0', devices), (e: any) => e instanceof PageError && /another scan is running/i.test(e.message));
	next = { result: [0, { refused: 'interval', wait: 17 }] };
	await assert.rejects(runScan(r.ubus, 'phy0-ap0', devices), (e: any) => e instanceof PageError && /17 s/.test(e.message));
	next = { result: [0, { refused: 'not_listed' }] };
	await assert.rejects(runScan(r.ubus, 'phy0-ap0', devices), (e: any) => e instanceof PageError && /isn't one the router lists/.test(e.message));
	// a refusal is never read as a scan that found nothing
	next = { result: [0, { refused: 'later' }] };
	await assert.rejects(runScan(r.ubus, 'phy0-ap0', devices), (e: any) => e instanceof PageError && /refused/.test(e.message));
	assert.deepEqual(seen, ['phy0-ap0', 'phy1-ap0', 'phy0-ap0', 'phy0-ap0', 'phy0-ap0', 'phy0-ap0']);
	assert.equal(r.calls.filter(c => c === 'iwinfo.scan').length, 0);
});
