// The test of rule 4 in the terminal (core/test/fixtures/rule4-*.json,
// core/test/rule4.test.ts): the System log, Kernel log, Processes and
// Connections pages written as definitions draw their rows, choices and
// names as the core test has them; so do the second six (Routing, DHCP
// leases, Startup, Cron, Diagnostics, Channel scan).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test, type TestContext } from 'node:test';
import { accessKey, pluginPageChecks, type PluginPage } from '@sewr/core';
import { menuPage } from '../../core/test/ext-helpers.ts';
import { router } from '../../core/test/router.ts';
import { Keys, type Question } from '../src/keys.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { KEY, styled, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

// The page's clock (Date) from AT, and r a poll's time on: a load sooner
// than half the poll after the last would keep that poll's rates
const AT = new Date(2027, 0, 15, 12, 0, 0).getTime(); // local noon: the lines are on the reply's day, drawn as a time of day
const clockAt = (c: TestContext) => c.mock.timers.enable({ apis: ['Date'], now: AT });
const later = (c: TestContext) => c.mock.timers.setTime(Date.now() + 20_000);

const page = (f: string) => menuPage(`${f}.json`, readFileSync(new URL(`../../core/test/fixtures/${f}.json`, import.meta.url), 'utf8'));

// (each draw's: the processes' ticks and the connections' bytes grow with each poll)
const replies = () => {
	let procs = 0, conns = 0;
	return {
	'log.read': { result: [0, { log: [
		{ id: 1, time: 1791239000123, priority: 30, source: 1, msg: 'dnsmasq[1]: started' },
		{ id: 2, time: 1791239001456, priority: 3, source: 0, msg: 'kernel: oops' },
		{ id: 3, time: 1791239002789, priority: 75, source: 1, msg: 'crond[7]: \x1b[31mfailed\nretrying' },
	] }] },
	'rule4-kernel-log-sewr.get_lines': { result: [0, { lines: [
		{ ago: '9.75', boot: '10.5', priority: '6', msg: 'br-lan: port 1 entered forwarding state' },
		{ ago: '0', boot: '20.25', priority: '3', msg: 'ath10k: firmware crashed' },
	] }] },
	'rule4-processes-sewr.get_processes': () => {
		const k = procs++;
		return { result: [0, { processes: [
			{ pid: 1, name: 'procd', who: 'procd (1)', user: 'root', state: 'S', rss: 1200000, ticks: 0, cpu_total: 1000 * k, command: '/sbin/procd', kind: 'process', start: '' },
			{ pid: 2, name: 'kthreadd', who: 'kthreadd (2)', user: 'root', state: 'S', rss: 0, ticks: 0, cpu_total: 1000 * k, command: '[kthreadd]', kind: 'thread', start: '' },
			{ pid: 1503, name: 'dnsmasq', who: 'dnsmasq (1503)', user: 'dnsmasq', state: 'R', rss: 2400000, ticks: 612 * k, cpu_total: 1000 * k, command: '/usr/sbin/dnsmasq', kind: 'process', start: '1500' },
		] }] };
	},
	'rule4-processes-sewr.get_counts': { result: [0, { total: 3, threads: 1, truncated: 0 }] },
	'rule4-connections-sewr.get_connections': () => {
		const k = conns++;
		return { result: [0, { connections: [
			{ proto: 'tcp', family: '4', src: '192.168.1.10', sport: '50000', dst: '93.184.215.14', dport: '443', state: 'established', sent: '1000', received: String(9000 + 1_000_000 * k), bytes: String(10000 + 1_000_000 * k), service: 'https', uplink: 'wan' },
			{ proto: 'udp', family: '4', src: '192.168.1.10', sport: '40000', dst: '9.9.9.9', dport: '53', state: 'unreplied', sent: '80', received: '0', bytes: '80', service: 'dns', uplink: 'wan' },
		] }] };
	},
	'rule4-connections-sewr.get_counts': { result: [0, { count: 2, limit: 15360, listed: 2, truncated: 0 }] },
	'luci-rpc.getDHCPLeases': { result: [0, { dhcp_leases: [{ ipaddr: '192.168.1.10', hostname: 'laptop' }] }] },
	// the second six (Second rule 4 test as built)
	'dhcp.ipv4leases': { result: [0, { device: { 'br-lan': { leases: [
		{ mac: 'aabbcc000002', hostname: 'nas', address: '192.168.1.20', valid: 3600 },
		{ mac: 'aabbcc000001', hostname: 'laptop', address: '192.168.1.10', valid: -1 },
	] } } }] },
	'rule4-routing-sewr.get_routes': { result: [0, { routes: [
		{ family: '4', target: '0.0.0.0/0', via: '192.0.2.1', dev: 'wan', metric: '0' },
		{ family: '6', target: 'fd00::/64', via: 'directly', dev: 'br-lan', metric: '1024' },
	] }] },
	'rule4-routing-sewr.get_policy': { result: [0, { rows: [{ kind: 'rule', priority: '100', rule: 'from 10.20.0.0/16 iif br-lab lookup vpn' }] }] },
	'rule4-routing-sewr.get_neighbours': { result: [0, { rows: [
		{ kind: 'note', source: 'arp', truncated: '0' },
		{ kind: 'neighbour', ip: '192.168.1.10', mac: 'aa:bb:cc:00:00:01', dev: 'br-lan', state: 'reachable' },
		{ kind: 'neighbour', ip: '192.168.1.40', mac: 'aa:bb:cc:00:00:09', dev: 'br-lan', state: 'failed' },
	] }] },
	'rule4-startup-sewr.list': { result: [0, { services: [
		{ name: 'dnsmasq', start: '19', stop: '10', enabled: '1', running: '1', can_stop: 'dnsmasq', can_disable: 'dnsmasq' },
		{ name: 'adblock', start: '30', stop: '99', enabled: '0', running: '0', can_start: 'adblock', can_enable: 'adblock' },
	] }] },
	'rule4-startup-sewr.get_rc_local': { result: [0, { text: '# Put your custom commands here\nexit 0\n', version: 'v1' }] },
	'rule4-cron-sewr.get_users': { result: [0, { users: [{ name: 'root', label: 'root' }, { name: 'logd', label: 'logd (uid 0: runs as root)' }] }] },
	'rule4-cron-sewr.get_tasks': (p: { user: string }) => ({ result: [0, { lines: [
		{ kind: 'entry', user: p.user, line: '2', raw: '*/5 * * * * /usr/bin/check', schedule: '*/5 * * * *', when: 'every 5 minutes', command: '/usr/bin/check', enabled: '1', on_line: '2' },
	] }] }),
	'rule4-diagnostics-sewr.get_tools': { result: [0, { tools: [{ id: 'ping', label: 'Ping (IPv4)', help: '5 echo requests, 1 s apart' }] }] },
	'rule4-scan-sewr.get_results': { result: [0, { rows: [
		{ kind: 'scan', at: '1791239000', device: 'wlan0', networks: '1', own_channel: '6' },
		{ kind: 'channel', band: '2g', channel: '1', networks: '0' },
		{ kind: 'channel', band: '2g', channel: '6', networks: '1' },
		{ kind: 'network', ssid: 'Home', channel: '6', detail: '2.4 GHz', signal: '-48', encryption: 'WPA2 PSK (CCMP)', bssid: 'aa:bb:cc:00:01:01' },
	] }] },
	};
};

function draw(p: PluginPage, ask: (q: Question) => void = () => {}) {
	const answers = new Map(pluginPageChecks(p).map(c => [accessKey(c), true]));
	return terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: q => (ask(q), () => {}) }}>
			<PluginPageView {...viewProps(router(replies()).ubus, { width: 118, height: 58 })} page={p} answers={answers} />
		</Keys.Provider>,
		{ columns: 120, rows: 60 },
	);
}

test('System log: logd\'s lines newest first, their times, the level as logread prints it, a control character as �, the least severity, the filter', () => styled(async () => {
	const t = draw(page('rule4-syslog'));
	try {
		await t.until('dnsmasq[1]: started');
		const f = t.frame();
		assert.match(f, /Filter/);
		assert.match(f, /Severity\s+All/);
		assert.ok(f.indexOf('crond') < f.indexOf('kernel: oops') && f.indexOf('kernel: oops') < f.indexOf('dnsmasq[1]: started'), f);
		assert.ok(f.includes(new Date(1791239001456).toLocaleString()), f);
		assert.match(f, /kern\.err\s+kernel: oops/);
		assert.match(f, /daemon\.info\s+dnsmasq/);
		// cron.err: every facility by name, an error by its severity; the message's escape a �, its line break a space
		assert.match(f, /cron\.err\s+crond\[7\]: \ufffd\[31mfailed retrying/);
		// an error marked without colour (✗) and in red; a line in no state neither
		const line = (s: string) => f.split('\n').find(l => l.includes(s)) ?? '';
		assert.match(line('kern.err'), /✗ /);
		assert.match(line('cron.err'), /✗ /);
		assert.doesNotMatch(line('daemon.info'), /[✗!] /);
		assert.match(t.raw(), /\x1b\[31m✗ /);
		// errors and worse: the info line left out
		await t.press(KEY.down, KEY.enter, KEY.down, KEY.down, KEY.down, KEY.enter);
		await t.until(g => !g.includes('dnsmasq'));
		assert.match(t.frame(), /Severity\s+Errors and worse/);
		assert.ok(t.frame().includes('kernel: oops') && t.frame().includes('crond'), t.frame());
	} finally {
		t.unmount();
	}
}));

test('System log: the filter over the message and the level, not the time', () => styled(async () => {
	const t = draw(page('rule4-syslog'));
	try {
		await t.until('dnsmasq[1]: started');
		// a digit: the lines whose message or level has it, not every line's time
		await t.press(KEY.enter);
		await t.type('1');
		await t.press(KEY.enter);
		await t.until('2 of 3 rows');
		assert.ok(!t.frame().includes('kernel: oops') && t.frame().includes('dnsmasq[1]: started') && t.frame().includes('crond'), t.frame());
		// the level as drawn
		await t.press(KEY.enter, KEY.backspace);
		await t.type('kern.');
		await t.press(KEY.enter);
		await t.until(f => f.includes('1 of 3 rows') && f.includes('kernel: oops'));
		assert.ok(!t.frame().includes('dnsmasq'), t.frame());
		// a message's fragment
		await t.press(KEY.enter, ...Array(5).fill(KEY.backspace));
		await t.type('started');
		await t.press(KEY.enter);
		await t.until(f => f.includes('1 of 3 rows') && f.includes('dnsmasq[1]: started'));
		assert.ok(!t.frame().includes('kernel: oops'), t.frame());
	} finally {
		t.unmount();
	}
}));

test('Kernel log: the note, the plugin\'s lines newest first, the least severity a choice; times the reply\'s less each age, kept on redraw', { timeout: 20_000 }, async c => {
	clockAt(c);
	const at = (ms: number) => new Date(ms).toLocaleTimeString();
	const t = draw(page('rule4-kernel-log'));
	try {
		await t.until('ath10k: firmware crashed');
		const f = t.frame();
		assert.match(f, /Newest 64 KiB of dmesg/);
		assert.match(f, /Severity\s+All/);
		assert.ok(f.indexOf('ath10k') < f.indexOf('br-lan'), f);
		assert.ok(f.includes(`${at(AT)}  `) && f.includes(at(AT - 9750)), f);
		// a minute on, the table worked out again (the least severity chosen, then All again): the same times
		c.mock.timers.setTime(AT + 60_000);
		await t.press(KEY.down, KEY.enter, KEY.down, KEY.enter);
		await t.until(g => !g.includes('br-lan'));
		assert.ok(t.frame().includes(at(AT)) && !t.frame().includes(at(AT + 60_000)), t.frame());
		await t.press(KEY.enter, KEY.up, KEY.enter);
		await t.until('br-lan');
		assert.ok(t.frame().includes(`${at(AT)}  `) && t.frame().includes(at(AT - 9750)) && !t.frame().includes(at(AT + 50_250)), t.frame());
	} finally {
		t.unmount();
	}
});

test('Processes: the counts, CPU from the second poll and by CPU first, kernel threads hidden; End and Kill offered per row', c => styled(async () => {
	clockAt(c);
	const t = draw(page('rule4-processes'));
	try {
		let f = await t.until('/usr/sbin/dnsmasq');
		// the first poll: no CPU (a rate takes two), as listed, nothing marked
		assert.ok(f.indexOf('/sbin/procd') < f.indexOf('/usr/sbin/dnsmasq'), f);
		assert.doesNotMatch(f, /\d %/);
		assert.doesNotMatch(f, /! 1503/);
		later(c);
		await t.press('r');
		f = await t.until(/61%/);
		assert.match(f, /Processes\s+3/);
		assert.match(f, /Kernel threads\s+Hidden/);
		assert.match(f, /CPU ↓/);
		assert.ok(f.indexOf('/usr/sbin/dnsmasq') < f.indexOf('/sbin/procd'), f);
		assert.ok(!f.includes('[kthreadd]'), f);
		assert.match(f, /61%/);
		// CPU at 50 % or more: the row marked (!) and in yellow
		assert.match(f, /! 1503\s+dnsmasq/);
		assert.match(f, / {2}1\s+root/);
		assert.match(t.raw(), /\x1b\[33m! 1503/);
		await t.press(KEY.down, KEY.down, KEY.enter);
		await t.until('Kill');
		assert.match(t.frame(), /\[ End \]\s+\[ Kill \]/);
		// the opened row's detail lines are the cells, without the mark
		assert.match(t.frame(), /PID: 1503/);
		assert.doesNotMatch(t.frame(), /PID: +!/);
	} finally {
		t.unmount();
	}
}));

test('Processes: End asks first, y naming the process and its pid', async c => {
	clockAt(c);
	const asked: Question[] = [];
	const t = draw(page('rule4-processes'), q => asked.push(q));
	try {
		await t.until('/usr/sbin/dnsmasq');
		later(c);
		await t.press('r');
		await t.until(/61%/);
		// dnsmasq's row (first, by CPU), opened, End pressed
		await t.press(KEY.down, KEY.down, KEY.enter);
		await t.until('[ End ]');
		await t.press(KEY.down);
		await t.press(KEY.enter);
		await t.until(() => asked.length === 1);
		assert.equal(asked[0].yes, 'End dnsmasq (1503)');
		assert.match(asked[0].text, /^Send TERM to this process\?/);
	} finally {
		t.unmount();
	}
});

test('Connections: the counts, per host with names from the leases, the list, where traffic goes', async c => {
	clockAt(c);
	const t = draw(page('rule4-connections'));
	try {
		await t.until('laptop');
		await t.until('9.9.9.9');
		let f = t.frame();
		assert.match(f, /Tracked\s+2/);
		// where traffic goes: a rate, from the next poll
		assert.match(f, /Where traffic goes[^\n]*\n[^\n]*View[^\n]*\n\s*Shown from the next poll: a rate takes two\./);
		later(c);
		await t.press('r');
		f = await t.until(/Where traffic goes[\s\S]*laptop[\s\S]*https[\s\S]*Per host/);
		assert.doesNotMatch(f, /Shown from the next poll/);
		// the host named from the leases, as the built-in's flows name it: the name alone
		assert.doesNotMatch(f.slice(f.indexOf('Where traffic goes'), f.indexOf('Per host')), /192\.168\.1\.10/);
		// (the dns lookup carried nothing since: left out)
		assert.doesNotMatch(f.slice(f.indexOf('Where traffic goes'), f.indexOf('Per host')), /9\.9\.9\.9|dns/);
		assert.match(f, /Per host\s+\[x\]/);
		assert.match(f, /laptop/);
		assert.match(f, /unreplied/);
	} finally {
		t.unmount();
	}
});

// --- the second six (core/test/rule4.test.ts: the same stand-ins)

test('Routing: the routes, the default said; the rules; the neighbours named from the leases, a failed one marked', () => styled(async () => {
	const t = draw(page('rule4-routing'));
	try {
		const f = await t.until('192.168.1.40');
		assert.match(f, /0\.0\.0\.0\/0 \(default\)\s+192\.0\.2\.1\s+wan/);
		assert.match(f, /fd00::\/64\s+directly/);
		assert.match(f, /from 10\.20\.0\.0\/16 iif br-lab lookup vpn/);
		assert.match(f, /\/proc\/net\/arp: IPv4 only/);
		assert.match(f, /laptop/);
		const line = (s: string) => f.split('\n').find(l => l.includes(s)) ?? '';
		assert.match(line('192.168.1.40'), /✗ /);
		assert.doesNotMatch(line('aa:bb:cc:00:00:01'), /[✗!] /);
	} finally {
		t.unmount();
	}
}));

test('DHCP leases: odhcpd\'s leases, named hosts by name, never for an infinite one', async () => {
	const t = draw(page('rule4-dhcp-leases'));
	try {
		const f = await t.until('192.168.1.20');
		assert.ok(f.indexOf('laptop') < f.indexOf('nas'), f);
		assert.match(f, /laptop\s+192\.168\.1\.10\s+aabbcc000001\s+never/);
	} finally {
		t.unmount();
	}
});

test('Startup: the scripts, running and at boot; an opened row\'s buttons only those that fit it; rc.local\'s lines', async () => {
	const t = draw(page('rule4-startup'));
	try {
		const f = await t.until('dnsmasq');
		assert.match(f, /adblock\s+stopped\s+disabled\s+30\s+99/);
		assert.match(f, /dnsmasq\s+running\s+starts at boot\s+19\s+10/);
		assert.match(f, /Local startup \(\/etc\/rc\.local\)/);
		assert.match(f, /# Put your custom commands here/);
		// dnsmasq's row (second, by name), opened: Stop and Disable, not Start or Enable
		await t.press(KEY.down, KEY.enter);
		await t.until('[ Stop ]');
		assert.match(t.frame(), /\[ Stop \]\s+\[ Disable \]/);
		assert.doesNotMatch(t.frame(), /\[ Start \]|\[ Enable \]/);
	} finally {
		t.unmount();
	}
});

test('Cron: whose crontab a choice, the tasks in words, a new task\'s button', async () => {
	const t = draw(page('rule4-cron'));
	try {
		const f = await t.until('every 5 minutes');
		assert.match(f, /Crontab of\s+root/);
		assert.match(f, /every 5 minutes\s+\/usr\/bin\/check\s+on/);
		assert.match(f, /\[ Add task… \]/);
	} finally {
		t.unmount();
	}
});

test('Diagnostics: the tools the router has, a button a tool', async () => {
	const t = draw(page('rule4-diagnostics'));
	try {
		const f = await t.until('Ping (IPv4)');
		assert.match(f, /\[ Ping \(IPv4\)… \]/);
		assert.match(f, /\[ DNS lookup… \]/);
	} finally {
		t.unmount();
	}
});

test('Channel scan: the interfaces, the last scan\'s busy channels and networks', async () => {
	const t = draw(page('rule4-scan'));
	try {
		const f = await t.until('Home');
		assert.match(f, /wlan0/);
		assert.match(f, /2\.4 GHz: channels/);
		assert.match(f, /Home\s+6\s+-48 dBm\s+WPA2 PSK \(CCMP\)/);
	} finally {
		t.unmount();
	}
});
