// The pages' view models: what both UIs show, as text.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Clients } from '../src/clients.ts';
import { type LoadStats } from '../src/client.ts';
import type { Section } from '../src/load.ts';
import type { Routing } from '../src/netstate.ts';
import type { Overview } from '../src/overview.ts';
import type { Station } from '../src/wifi.ts';
import { emptyText, errorsText, mustOpen, noteText, toggleChoice } from '../src/views/form.ts';
import { NO_RADIO_ANSWERED, NO_WIRELESS_CONFIG, WIRELESS_CLIENTS_NOTE, wirelessNotes } from '../src/views/wireless.ts';
import type { RowView } from '../src/form-state.ts';
import { clientsView, SignalHistory } from '../src/views/clients.ts';
import { accessErrorText, loadErrorText, noAccessText, NONE, sectionNote, statsText, TERMINAL_CLIENT, WEB_CLIENT } from '../src/views/common.ts';
import { leaseRows } from '../src/views/leases.ts';
import { staticLeaseAction } from '../src/views/dhcp-leases.ts';
import { overviewView, upgradesFact, wifiRows } from '../src/views/overview.ts';
import { liveRouteRows, routingView } from '../src/views/routing.ts';
import { pollInterval } from '../src/views/poll.ts';
import { spokenSeconds } from '../src/announce.ts';
import { loadBoard } from '../src/overview.ts';
import { announcement, applyMessage } from '../src/views/apply-message.ts';
import { applyHeld, ownApply, partsText, sessionEnd, sessionEndedText, UNCONFIRMED_ROLLS_BACK } from '../src/views/changes.ts';
import { stillWorksText, stoppedText } from '../src/health-text.ts';
import { endpoint } from './router.ts';

const stats: LoadStats = { fetchedAt: Date.UTC(2026, 9, 13, 12), requestMs: 42, requests: 1 };
const ok = <T>(data: T) => ({ status: 'ok' as const, data });
// a section's data, which must be there
const got = <T>(s: Section<T>): T => {
	assert.equal(s.status, 'ok');
	return (s as { data: T }).data;
};

test('common: a section not there, the footer, a load error', () => {
	assert.equal(sectionNote({ status: 'loading' }), 'Loading…');
	assert.equal(sectionNote({ status: 'unavailable', reason: 'no permission' }), 'Not shown: no permission.');
	assert.equal(sectionNote(ok(1)), undefined);
	assert.equal(statsText(stats), `1 request, 42 ms · updated ${new Date(stats.fetchedAt).toLocaleTimeString()}`);
	assert.match(statsText({ ...stats, requests: 2 }), /^2 requests, 42 ms/);
	assert.equal(loadErrorText('timeout'), 'Can\'t reach the router: timeout');
	assert.deepEqual(accessErrorText({ kind: 'unreachable', message: 'fetch failed', retryMs: 6000 }),
		{ text: 'Can\'t reach the router: fetch failed', again: ' (trying again in 6 s)' });
	assert.deepEqual(accessErrorText({ kind: 'failed', message: 'x' }), { text: 'Couldn\'t check what this account may see: x', again: undefined });
	assert.equal(noAccessText('private-sewr-watch-hosts'), 'Not shown: this account has no access to it (the private-sewr-watch-hosts ACL group).');
});

const overview = (rx: number): Overview => ({
	...stats,
	system: {
		hostname: 'r', model: 'Archer', cpu: '', firmware: 'OpenWrt 25.12', kernel: '6.12', target: '', localtime: 0, uptime: 93784,
		load: [0.5, 0.25, 0.125], memory: { total: 100 * 1024 * 1024, available: 60 * 1024 * 1024 },
	},
	interfaces: ok([
		{ name: 'lan', up: true, proto: 'static', device: 'br-lan', ipv4: ['192.168.1.1/24'], ipv6: ['fd00::1/64'], uptime: 60, rx, tx: 2048 },
		{ name: 'wan', up: false, proto: 'dhcp', ipv4: [], ipv6: [] },
	]),
	wireless: ok([
		{ ifname: 'phy0-ap0', phy: 'phy0', ssid: 'home', mode: 'Master', up: true, band: '5g', channel: 36, frequency: 5180, clients: 3, bitrate: 866_700 },
		{ ifname: 'phy1-sta0', ssid: '', mode: 'Client', up: false, signal: -70 },
	] as never),
	leases: ok([{ hostname: 'laptop', ip: '192.168.1.100', mac: '02:00:00:00:00:01', expires: 3600 }, { ip: '192.168.1.101', mac: '02:00:00:00:00:02' }]),
});

test('overview: facts, interfaces with rates, wireless, leases', () => {
	const prev = overview(1024);
	const cur = { ...overview(1024 + 5 * 3072), fetchedAt: prev.fetchedAt + 5000 };
	const v = overviewView(cur, prev);
	assert.deepEqual(v.facts.map(f => [f.label, f.value]), [
		['Model', 'Archer'], ['Firmware', 'OpenWrt 25.12'], ['Kernel', '6.12'], ['Uptime', '1d 2h 3m'], ['Load', '0.50 0.25 0.13'],
		['Memory', '40.0 MiB of 100 MiB (40%)'], ['Local time', new Date(0).toLocaleString(undefined, { timeZone: 'UTC' })],
	]);
	assert.equal(v.facts[5].meter?.high, 90 * 1024 * 1024);
	assert.equal(v.interfaces.status, 'ok');
	const [lan, wan] = v.interfaces.status === 'ok' ? v.interfaces.data : [];
	assert.deepEqual(lan.traffic, [{ arrow: '↓', total: '16.0 KiB', rate: '3.00 KiB/s' }, { arrow: '↑', total: '2.00 KiB', rate: '0 B/s' }]);
	assert.deepEqual(lan.cells, {
		interface: '● lan (br-lan)', protocol: 'static', addresses: '192.168.1.1/24, fd00::1/64', traffic: '↓ 16.0 KiB · 3.00 KiB/s ↑ 2.00 KiB · 0 B/s', uptime: '1m',
	});
	assert.deepEqual(lan.parts?.traffic, ['↓ 16.0 KiB', ' · 3.00 KiB/s', ' ↑ 2.00 KiB', ' · 0 B/s'], 'each way\'s total and rate apart, to line up');
	assert.equal(lan.parts?.traffic?.join(''), lan.cells.traffic, 'the parts joined: the cell');
	assert.deepEqual(wan.cells, { interface: '○ wan', protocol: 'dhcp', addresses: NONE, traffic: NONE, uptime: NONE });
	assert.equal(got(overviewView(cur).interfaces)[0].traffic?.[0].rate, undefined, 'no rate without the poll before');
	const w = v.wireless.status === 'ok' ? v.wireless.data : [];
	assert.deepEqual(w[0].cells, { network: '● home', mode: 'Access point', radio: 'phy0 · 5 GHz', channel: '36 · 5180 MHz', clients: '3', rate: '867 Mbit/s' });
	assert.deepEqual(w[0].parts?.channel, ['36', ' · 5180 MHz'], 'the channel and frequency apart, to line up in a terminal');
	assert.deepEqual(w[1].cells, { network: '○ (no SSID)', mode: 'Client', radio: 'phy1-sta0', channel: NONE, clients: '-70 dBm', rate: NONE });
	assert.deepEqual(w[1].signal, { text: '-70 dBm', level: 'fair', tone: 'warn' });
	assert.deepEqual([w[0].tone, w[1].tone, lan.tone, wan.tone], ['good', 'off', 'good', 'off']);
	assert.equal(wifiRows([{ ifname: 'x', ssid: 's', mode: 'Client', up: true, signal: -80 } as never])[0].signal?.tone, 'bad', 'a poor signal is bad, as on the clients page');
	const l = v.leases.status === 'ok' ? v.leases.data : [];
	assert.deepEqual(l.map(x => x.cells), [
		{ host: 'laptop', address: '192.168.1.100', mac: '02:00:00:00:00:01', expires: '1h 0m', duid: NONE, iaid: NONE },
		{ host: NONE, address: '192.168.1.101', mac: '02:00:00:00:00:02', expires: 'never', duid: NONE, iaid: NONE },
	]);
	assert.equal(upgradesFact(0), undefined);
	assert.equal(upgradesFact(1)?.value, 'One upgrade available');
	assert.equal(upgradesFact(4)?.value, '4 upgrades available');
	assert.deepEqual(overviewView({ ...cur, wireless: { status: 'unavailable', reason: 'x' } }).wireless, { status: 'unavailable', reason: 'x' });
});

test('leases: the DHCP page\'s action for each', () => {
	assert.deepEqual(staticLeaseAction(false, true), { button: 'Make static' });
	assert.deepEqual(staticLeaseAction(true, true), { button: 'Edit static lease' });
	assert.deepEqual(staticLeaseAction(true, false), { text: 'static' });
	assert.deepEqual(staticLeaseAction(false, false), {});
	assert.equal(leaseRows([{ ip: '1.2.3.4', mac: 'm' }])[0].key, 'm1.2.3.4');
});

const station = (s: Partial<Station>): Station => ({ mac: '02:00:00:00:00:01', ifname: 'phy0-ap0', ssid: 'home', ...s });

test('clients: names, networks, signal, rates and traffic; the summary', () => {
	const data: Clients = {
		...stats,
		stations: ok([
			station({ hostname: 'laptop', ip: '192.168.1.100', band: '5g', signal: -50, rxRate: 866_700, txRate: 6500, rxBytes: 2048, txBytes: 1024, connected: 125 }),
			station({ mac: '02:00:00:00:00:02', ifname: 'phy1-ap0', ssid: '', ip: '192.168.1.101', signal: -80 }),
			station({ mac: '02:00:00:00:00:03' }),
		]),
	};
	const v = clientsView(data);
	assert.equal(v.stations.status, 'ok');
	const { rows, summary } = v.stations.status === 'ok' ? v.stations.data : { rows: [], summary: '' };
	assert.equal(summary, '3 clients on 2 networks');
	assert.deepEqual(rows[0].cells, {
		client: 'laptop · 192.168.1.100 · 02:00:00:00:00:01', network: 'home · 5 GHz', signal: '-50 dBm', rate: '↓ 867 · ↑ 6.5 Mbit/s',
		traffic: '↓ 2.00 KiB · ↑ 1.00 KiB', connected: '2m',
	});
	assert.deepEqual([rows[0].name, rows[0].address, rows[0].mac, rows[0].signal?.level, rows[0].signal?.tone], ['laptop', '192.168.1.100', '02:00:00:00:00:01', 'good', 'good']);
	assert.deepEqual([rows[1].name, rows[1].address, rows[1].mac, rows[1].ssid, rows[1].cells.network], ['192.168.1.101', undefined, '02:00:00:00:00:02', undefined, '(no SSID)']);
	assert.deepEqual([rows[1].signal?.level, rows[1].signal?.tone], ['poor', 'bad']);
	assert.deepEqual([rows[2].name, rows[2].nameIsMac, rows[2].mac, rows[2].cells.rate, rows[2].cells.traffic], ['02:00:00:00:00:03', true, undefined, '↓ – · ↑ – Mbit/s', NONE]);
	assert.equal(got(clientsView({ ...data, stations: ok([station({})]) }).stations).summary, '1 client on 1 network');
});

test('clients: the signal chart, eight at most, strongest first, after two polls', () => {
	const h = new SignalHistory(5000);
	const poll = (t: number, n: number): Clients => ({
		...stats, fetchedAt: t * 1000,
		stations: ok(Array.from({ length: n }, (_, i) => station({ mac: `m${i}`, hostname: `host${i}`, signal: -40 - i }))),
	});
	h.add(poll(100, 10));
	assert.equal(h.chart(), undefined, 'one poll: nothing to draw');
	h.add({ ...stats, fetchedAt: 104_000, stations: { status: 'unavailable', reason: 'x' } });
	assert.equal(h.chart(), undefined, 'a poll without the section adds nothing');
	h.add(poll(105, 10));
	const c = h.chart()!;
	assert.equal(c.series.length, 8);
	assert.deepEqual(c.series.map(s => s.label).slice(0, 2), ['host0', 'host1']);
	assert.deepEqual(c.domain, [-90, -30]);
	assert.equal(c.gap, 15);
	assert.equal(c.end, 105);
	assert.match(c.note, /every 5 s while they're shown\), the last 10 minutes; kept here only, until you leave\. 2 more clients not charted \(eight at most\)\.$/);
});

test('routing: the tables, neighbours, and why they aren\'t there', () => {
	const data: Routing = {
		...stats,
		routes: ok({
			ipv4: [{ family: 4, target: '0.0.0.0/0', gateway: '10.0.0.1', dev: 'eth0', metric: 0 }, { family: 4, target: '192.168.1.0/24', dev: 'br-lan', metric: 0 }],
			ipv6: [{ family: 6, target: 'fd00::/48', dev: 'lo', metric: 2147483647, reject: true }],
			hidden6: 4, truncated: true,
		}),
		policy: ok({
			rules: [{ priority: 0, rule: 'from all lookup local', table: 'local' }, { priority: 100, rule: 'from all iif br-lab lookup vpn [unresolved]', table: 'vpn', off: true }],
			routes: [{ table: 'vpn', target: '0.0.0.0/0', gateway: '10.8.0.1', dev: 'wg0' }, { table: '200', type: 'blackhole', target: '10.66.0.0/16' }],
			errors: [], truncated: false,
		}),
		neighbours: ok({ list: [{ ip: '192.168.1.100', family: 4, mac: 'm', dev: 'br-lan', state: 'stale', hostname: 'laptop' }, { ip: 'fe80::1', family: 6, dev: 'eth0', state: 'reachable', router: true }], source: 'ip', truncated: false }),
	};
	const v = routingView(data);
	const r = v.routes.status === 'ok' ? v.routes.data : undefined!;
	assert.deepEqual(r.ipv4.map(x => x.cells), [
		{ target: '0.0.0.0/0 (default)', via: '10.0.0.1', device: 'eth0', metric: '0' },
		{ target: '192.168.1.0/24', via: 'directly', device: 'br-lan', metric: '0' },
	]);
	assert.deepEqual([r.ipv6[0].via, r.ipv6[0].viaWord], ['unreachable', true]);
	assert.match(r.note, /cached routes left out: 4\)\.$/);
	assert.equal(r.truncated, 'The tables are longer than the router hands over; only the start is shown.');
	const p = v.policy.status === 'ok' ? v.policy.data : undefined!;
	assert.deepEqual(p.rules.map(x => [x.cells, x.tone]), [[{ priority: '0', rule: 'from all lookup local' }, undefined], [{ priority: '100', rule: 'from all iif br-lab lookup vpn [unresolved]' }, 'off']]);
	assert.deepEqual(p.tables.map(x => [x.cells, x.viaWord]), [
		[{ table: 'vpn', target: '0.0.0.0/0 (default)', via: '10.8.0.1', device: 'wg0', metric: '0' }, false],
		[{ table: '200', target: '10.66.0.0/16', via: 'blackhole', device: NONE, metric: '0' }, true],
	]);
	assert.equal(p.truncated, undefined);
	assert.match(r.note, /IPv4's main table \(its other tables below\)/);
	const n = v.neighbours?.status === 'ok' ? v.neighbours.data : undefined!;
	assert.deepEqual(n.rows.map(x => [x.cells, x.tone]), [
		[{ address: '192.168.1.100', host: 'laptop', mac: 'm', device: 'br-lan', state: 'stale' }, 'warn'],
		[{ address: 'fe80::1 (router)', host: NONE, mac: NONE, device: 'eth0', state: 'reachable' }, 'good'],
	]);
	assert.equal(routingView({ ...data, neighbours: undefined }).neighbours, undefined);
	assert.equal(routingView({ ...data, neighbours: undefined }).noNeighbours.join(''), 'Not shown: the neighbour table lists every device on the LAN, which needs the private-sewr-watch-hosts grant.');
});

test('changes: what the live region says, in steps; whose apply signing out leaves unconfirmed', () => {
	assert.equal(announcement({ phase: 'idle' }, 0, 0, { client: WEB_CLIENT }), '');
	assert.equal(announcement({ phase: 'idle' }, 1, 0, { client: WEB_CLIENT }), '1 unapplied change');
	assert.equal(announcement({ phase: 'applying' }, 2, 0, { client: WEB_CLIENT }), 'Applying 2 changes…');
	const confirming = { phase: 'confirming', deadline: 0, own: true, unreachable: false } as const;
	assert.equal(announcement(confirming, 1, 89, { client: WEB_CLIENT }),
		`Applied. Checking that the router still answers; it puts the old settings back in about ${spokenSeconds(89)} seconds unless this page confirms.`);
	assert.match(announcement({ ...confirming, unreachable: true } as never, 1, 30, { client: WEB_CLIENT }), /^No answer from the router yet\./);
	assert.match(announcement({ ...confirming, own: false } as never, 1, 30, { client: WEB_CLIENT }), /^Other changes \(from another tab or session\) are being applied: .* in about 30 seconds\./);
	assert.match(announcement({ ...confirming, asking: true } as never, 1, 30, { client: TERMINAL_CLIENT, byUser: true }),
		/^Applied\. Check that everything works, then keep the changes: the router puts the old settings back in about 30 seconds unless you do\. If sewr quits/);
	assert.match(announcement({ ...confirming, own: false, keep: 'keeping' } as never, 1, 30, { client: WEB_CLIENT }), /^Keeping the changes applied from another session/);
	assert.equal(announcement({ phase: 'failed', reason: 'error', message: 'x' }, 1, 0, { client: WEB_CLIENT }), 'Applying failed: x');
	assert.equal(ownApply({ phase: 'idle' }), false);
	assert.equal(ownApply({ phase: 'applying' }), true);
	assert.equal(ownApply(confirming as never), true);
	assert.equal(ownApply({ ...confirming, own: false, keep: 'offered' } as never), false, 'another session\'s');
	assert.equal(ownApply({ ...confirming, own: false, keep: 'keeping' } as never), true, 'keeping it: this client\'s to confirm');
});

test('changes: the checks after applying, in words: what stopped working (asked about), what still works (the terminal\'s question)', () => {
	const confirming = { phase: 'confirming', deadline: 0, own: true, unreachable: false } as const;
	const message = (a: object, byUser = false) => applyMessage(a as never, 1, 80, { client: byUser ? TERMINAL_CLIENT : WEB_CLIENT, byUser, health: { stoppedText, stillWorksText } })!;
	const said = (a: object, byUser = false) => partsText(message(a, byUser).parts);
	assert.deepEqual(message({ ...confirming, health: { checking: true } }), {
		parts: ['Applied. Checking that what worked before still works; the router puts the old settings back in ', { seconds: 80 }, ' unless this page confirms.',
			{ aside: ' If the router restarts before this page confirms, these changes are kept.', unsaid: true }],
	});
	const stopped = { stopped: ['route:wan', 'dns', 'service:dnsmasq', 'service:odhcpd'], working: [] };
	assert.equal(said({ ...confirming, asking: true, health: stopped }),
		'Applied, but something stopped working since. Keep the changes only if you meant that: the router puts the old settings back in 80 s otherwise. If the router restarts before you confirm, these changes are kept.');
	assert.deepEqual(message({ ...confirming, asking: true, health: stopped }).health, {
		text: 'wan has no default route any more. DNS can\'t find downloads.openwrt.org any more. dnsmasq and odhcpd stopped running.',
		warn: true,
	});
	assert.equal(said({ ...confirming, asking: true, health: stopped }, true), 'Applied, but something stopped working since. Keep the changes only if you meant that: the router puts the old settings back in 80 s otherwise. If sewr quits or loses the connection first, the router rolls back by itself. If the router restarts before you confirm, these changes are kept.');
	// the live region: the bar's words; what stopped has a region of its own (said once, not with every step of the countdown)
	assert.doesNotMatch(announcement({ ...confirming, asking: true, health: stopped } as never, 1, 80, { client: WEB_CLIENT }), /default route/);
	// the terminal's question as without checks, what they found beside it
	const asked = (health: object) => message({ ...confirming, asking: true, health }, true);
	assert.match(partsText(asked({ checking: true }).parts), /^Applied\. Check that everything works, then keep the changes: /);
	assert.deepEqual(asked({ checking: true }).health, { text: 'Checking that what worked before still works…' });
	assert.deepEqual(asked({ stopped: [], working: ['route:wan', 'route:wwan', 'dns', 'service:a', 'service:b'] }).health,
		{ text: 'Still working since applying: the default routes on wan and wwan, DNS and 2 running services.' });
	assert.equal(asked({ stopped: [], working: [] }).health, undefined);
	// another tab of the session (the web asks, unchecked): no aside
	assert.equal(said({ ...confirming, asking: true }), 'Applied. Check that everything works, then keep the changes: the router puts the old settings back in 80 s unless you do. If the router restarts before you confirm, these changes are kept.');
	// no answer: as without checks
	assert.deepEqual(message({ ...confirming, asking: true, unreachable: true, health: stopped }), {
		parts: ['Applied, and the router doesn\'t answer now. Unless the changes are confirmed in time, it puts the old settings back in ', { seconds: 80 }, '.',
			{ aside: ' If the router restarts before you confirm, these changes are kept.', unsaid: true }],
	});
	// the restart's aside: shown, not said with each step of the countdown (the live region)
	for (const a of [{ ...confirming }, { ...confirming, unreachable: true }, { ...confirming, asking: true }, { ...confirming, asking: true, health: stopped }]) {
		assert.match(said(a), /If the router restarts before (you|this page) confirms?, these changes are kept\.$/);
		assert.doesNotMatch(announcement(a as never, 1, 80, { client: WEB_CLIENT }), /restarts/);
	}
	// another session's apply, and the end: no claim about a restart
	assert.doesNotMatch(said({ ...confirming, own: false }), /restarts/);
	// past the deadline without an answer: it may have restarted, which keeps them
	assert.equal(said({ phase: 'waiting' }), 'The router didn\'t answer in time, so it puts the old settings back, unless it restarted meanwhile: then the applied changes stay. Waiting for it to answer again…');
	assert.equal(stoppedText(['route:a', 'route:b', 'service:s1', 'service:s2', 'service:s3', 'service:s4', 'service:s5']),
		'a and b have no default route any more. s1, s2, s3 and 2 more stopped running.');
	// never "1 more"
	assert.equal(stoppedText(['service:s1', 'service:s2', 'service:s3', 'service:s4']), 's1, s2, s3 and s4 stopped running.');
	assert.equal(stillWorksText(['service:x']), 'Still working since applying: 1 running service.');
	assert.equal(said({ phase: 'rolled-back', reason: 'timeout', asked: true }),
		'The changes weren\'t kept in time, so the router put the old settings back. The changes are still staged: fix them and apply again, or revert them.');
});

test('board: the name and model, the system when there is no model', async () => {
	const r = endpoint(c => (c.method === 'board' ? { result: [0, { hostname: 'r', system: 'MIPS 24Kc' }] } : undefined));
	assert.deepEqual(await loadBoard(r.ubus), { hostname: 'r', model: 'MIPS 24Kc' });
});

test('live routes: gateway or on the link, the interface\'s device and table, metric and MTU', () => {
	const rows = liveRouteRows([
		{ interface: 'wan', device: 'eth0', v6: false, target: '0.0.0.0/0', gateway: '10.0.0.1', metric: 10, mtu: 1400 },
		{ interface: 'lan', v6: false, target: '10.9.0.0/16', table: '100' },
	]);
	assert.deepEqual(rows.map(r => r.cells), [
		{ target: '0.0.0.0/0 (default)', gateway: '10.0.0.1', interface: 'wan (eth0)', metric: '10 · MTU 1400' },
		{ target: '10.9.0.0/16', gateway: 'on the link', interface: 'lan · table 100', metric: '0' },
	]);
	assert.equal(rows[1].onLink, true);
});

test('poll intervals: costly pages no more often than the web polls them', () => {
	assert.equal(pollInterval('routing', 5000), 10_000);
	assert.equal(pollInterval('routing', 60_000), 60_000);
});

test('form: rows that must show their fields, errors counted, a choice toggled in order, an empty section', () => {
	const row = (r: Partial<RowView>) => ({ key: 'k', name: 'n', values: {}, errors: {}, removed: false, fields: [], blocking: false, hints: {}, edited: false, ...r }) as RowView;
	assert.equal(mustOpen(row({})), false);
	assert.equal(mustOpen(row({ name: undefined })), true);
	assert.equal(mustOpen(row({ errors: { a: 'x' } })), true);
	assert.equal(errorsText(row({})), undefined);
	assert.equal(errorsText(row({ errors: { a: 'x' } })), 'an error');
	assert.equal(errorsText(row({ errors: { a: 'x', b: 'y' } })), '2 errors');
	const f = { option: 'mode', label: 'Light on', type: 'list' as const, choices: [['link', 'Link'], ['tx', 'Tx'], ['rx', 'Rx']] as [string, string][] };
	assert.deepEqual(toggleChoice(f, ['rx'], 'link'), ['link', 'rx']);
	assert.deepEqual(toggleChoice(f, ['link', 'rx'], 'link'), ['rx']);
	assert.equal(emptyText({}, 'wireless'), 'None. There\'s no /etc/config/wireless on this router.');
});

test('wirelessNotes: no config, or no radio answering', () => {
	const view = (radios: object) => ({ loaded: true, sections: [radios, { rows: [] }], dirty: false, valid: true, saving: false }) as any;
	assert.deepEqual(wirelessNotes(view({ rows: [], missing: true })), [{ text: NO_WIRELESS_CONFIG(), notice: true }]);
	assert.deepEqual(wirelessNotes(view({ rows: [{}] }), { radios: {} } as any), [{ text: NO_RADIO_ANSWERED() }]);
	assert.deepEqual(wirelessNotes(view({ rows: [{}] }), { radios: { radio0: {} } } as any), []);
	assert.deepEqual(wirelessNotes(view({ rows: [] })), []);
	assert.equal(noteText(WIRELESS_CLIENTS_NOTE), 'Connected devices: Wireless clients.');
});

test('sessionEndedText: why the session ended, and what became of the staged changes, as both clients say it', () => {
	assert.equal(sessionEndedText(), 'Your session ended. Sign in again.');
	assert.equal(sessionEndedText({ lost: true }), 'Your session ended. Changes that weren\'t applied are gone with it. Sign in again.');
	assert.match(sessionEndedText({ lost: true, restages: true }), /dropped its unapplied changes with it\. Sign in again: they're staged again/);
	assert.equal(sessionEndedText({ offline: true }), 'The router was unreachable and your session ended (it may have restarted). Sign in again.');
	// an apply under way took the changes along: the router settles it
	assert.equal(sessionEndedText({ lost: true, applying: true }),
		'Your session ended. An apply was under way: the router puts the old settings back unless it\'s confirmed in time (if the router or rpcd restarted meanwhile, the applied changes stay instead). Sign in again.');
	// signed in again: the old session's apply is the router's (a restart kept it)
	assert.equal(UNCONFIRMED_ROLLS_BACK(), 'The apply wasn\'t confirmed before your session ended, and this is a new session: the router puts the old settings back when its timer runs out (if the router or rpcd restarted meanwhile, the applied changes stay instead).');
});

test('sessionEnd: what a session\'s end leaves of the staged changes, with an apply under way, just kept or just undone', () => {
	const changes = { system: [['set', 'cfg01e48a', 'hostname', 'x']] } as never;
	const idle = { changes, apply: { phase: 'idle' } as const };
	assert.deepEqual(sessionEnd(idle), { waiting: false, lost: changes });
	// the apply's own poll found it gone, or the state says one is under way
	assert.deepEqual(sessionEnd(idle, true), { waiting: true, lost: {} });
	assert.deepEqual(sessionEnd({ changes, apply: { phase: 'applying' } }), { waiting: true, lost: {} });
	// kept just before: committed; undone: staged again in the session
	assert.deepEqual(sessionEnd(idle, false, { phase: 'applied' } as never), { waiting: false, lost: {} });
	assert.deepEqual(sessionEnd(idle, false, { phase: 'rolled-back' } as never), { waiting: false, lost: changes });
});

test('applyHeld: an apply whose check ran while the page was edited, a save began or what\'s staged changed is held', () => {
	const staged = { system: [['set', 'cfg01e48a', 'hostname', 'x']] } as never;
	const now = { changes: staged, staging: false };
	assert.equal(applyHeld(staged, now, false), false);
	assert.equal(applyHeld(staged, now, true), true, 'edits not saved');
	assert.equal(applyHeld(staged, { ...now, staging: true }, false), true, 'a save under way');
	assert.equal(applyHeld(staged, { ...now, changes: { system: [['set', 'cfg01e48a', 'hostname', 'y']] } as never }, false), true, 'saved meanwhile');
});
