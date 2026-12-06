import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DIAG_TOOLS, DiagError, type DiagTool, isDiagHostname, loadDiagTools, runDiag, targetError } from '../src/diagnostics.ts';
import { diagPlaceholder, diagResultHead, DiagRunner, diagRunningText, diagTargetShown, diagToolHelp } from '../src/views/diagnostics.ts';
import { denied, endpoint } from './router.ts';

// the same targets packages/sewr/tests/diag.sh sends the plugin, which refuses them
// by the same rules
const refused = [
	'; touch /tmp/x', '127.0.0.1; touch /tmp/x', '$(touch /tmp/x)', '`touch /tmp/x`', '127.0.0.1|touch /tmp/x', '127.0.0.1 && touch /tmp/x',
	'; reboot', '$(reboot)', '-f', '-c1000000', '--help', '-w 100 127.0.0.1', '127.0.0.1 -f', '127.0.0.1\n-f', '127.0.0.1\t', ' 127.0.0.1',
	'', '*', '../../bin/sh', '/bin/sh', 'localhost\u0000-f', 'bücher.example', 'exämple.org', '‮1.0.0.127', 'fe80::1%eth0',
	'fe80::1%25eth0', '[::1]', '::1/128', '127.0.0.1/8', '127.0.0.1:80', '256.1.1.1', '1.2.3', '999.1.1.1', '-localhost', 'local_host',
	'a..b', '.localhost', '2130706433', '0', '0x7f.0.0.1', '127.1', '0x7f000001', 'example.0x1f', 'example.123', '1.2.3.', `${'a'.repeat(64)}.example`, 'a.'.repeat(127), 'x'.repeat(5000), 'localhost\'', 'localhost"', 'local%host', 'local$host',
];

test('targets: host names (RFC 1123), IPv4 and IPv6 addresses, nothing else', () => {
	for (const t of ['openwrt.org', 'localhost', 'openwrt.org.', 'a-b.c', 'cafe', '0x7f.example', 'host-1', '1e100.net', 'xn--bcher-kva.example', '1.example', 'a'.repeat(63), `${'a.'.repeat(126)}a`])
		assert.equal(targetError('nslookup', t), undefined, t);
	for (const t of ['127.0.0.1', '::1', '2001:db8::1', '::ffff:192.0.2.1', 'FD00::1']) assert.equal(targetError('nslookup', t), undefined, t);
	for (const t of refused) assert.notEqual(targetError('nslookup', t), undefined, JSON.stringify(t));
	for (const tool of DIAG_TOOLS) for (const t of refused) assert.notEqual(targetError(tool.id, t), undefined, `${tool.id} ${JSON.stringify(t)}`);
	assert.equal(isDiagHostname('router_1'), false); // OpenWrt's names take _, a lookup's don't
});

test('targets by family: IPv4 tools take no IPv6 address, and back; names go to both', () => {
	assert.equal(targetError('ping', '192.168.1.1'), undefined);
	assert.match(targetError('ping', '::1')!, /IPv6 address: use the IPv6 tool/);
	assert.match(targetError('traceroute', 'fd00::1')!, /IPv6/);
	assert.match(targetError('ping6', '192.168.1.1')!, /IPv4 address: use the IPv4 tool/);
	assert.match(targetError('traceroute6', '10.0.0.1')!, /IPv4/);
	assert.equal(targetError('ping6', 'openwrt.org'), undefined);
	assert.equal(targetError('traceroute', 'openwrt.org'), undefined);
	assert.match(targetError('sh' as any, 'localhost')!, /Not a tool/);
});

test('targets: what the page says', () => {
	assert.equal(targetError('ping', ''), 'Enter a host name or address');
	assert.match(targetError('ping6', 'fe80::1%br-lan')!, /Zone ids/);
	assert.match(targetError('ping6', '[::1]')!, /Without brackets/);
	assert.match(targetError('ping', '-f')!, /Can't start with -/);
	assert.match(targetError('ping', '; reboot')!, /Only a host name or an IP address/);
	assert.match(targetError('ping', 'x'.repeat(254))!, /Too long/);
	assert.match(targetError('ping', '999.1.1.1')!, /Not a host name or IP address/);
});

// the plugin's replies, as rpcd's ucode plugin answers (dev container)
function diagRouter(reply: (p: any) => object) {
	return endpoint(({ object, method, params }) => {
		if (object !== 'sewr-diag') return undefined;
		if (method === 'tools') return { result: [0, { tools: ['nslookup', 'ping', 'traceroute'], count: 5, hops: 20 }] };
		return method === 'run' ? reply(params) : undefined;
	});
}

test('tools: those the router has, in the page\'s order', async () => {
	const r = diagRouter(() => ({ result: [0, {}] }));
	assert.deepEqual(await loadDiagTools(r.ubus), { tools: ['ping', 'traceroute', 'nslookup'], count: 5, hops: 20 });
	assert.deepEqual(r.calls, ['sewr-diag.tools']);
	await assert.rejects(loadDiagTools(endpoint(() => denied).ubus), (e: any) => e.accessDenied);
});

test('run: the tool and target only, the output once done', async () => {
	let t = 0;
	const r = diagRouter(p => ({
		result: [0, { tool: p.tool, target: p.target, code: 0, stdout: 'PING 192.168.1.1 (192.168.1.1): 56 data bytes\n', stderr: '' }],
	}));
	r.onCall = () => (t += 4012);
	const res = await runDiag(r.ubus, 'ping', '192.168.1.1', () => t);
	assert.deepEqual(res, { tool: 'ping', target: '192.168.1.1', code: 0, output: 'PING 192.168.1.1 (192.168.1.1): 56 data bytes\n', truncated: false, ms: 4012 });
	assert.deepEqual(r.bodies[0][0].params.slice(1), ['sewr-diag', 'run', { tool: 'ping', target: '192.168.1.1' }]);
	// stdout and stderr, cut short
	const both = diagRouter(() => ({ result: [0, { code: 1, stdout: 'a', stderr: 'ping: bad address\n', truncated: true }] }));
	assert.deepEqual(await runDiag(both.ubus, 'ping', 'nosuch.example', () => 0),
		{ tool: 'ping', target: 'nosuch.example', code: 1, output: 'a\nping: bad address\n', truncated: true, ms: 0 });
});

test('run: a bad target never leaves the page', async () => {
	const r = diagRouter(() => ({ result: [0, {}] }));
	for (const t of ['; reboot', '$(reboot)', '-f', 'fe80::1%eth0'])
		await assert.rejects(runDiag(r.ubus, 'ping6', t), (e: any) => e instanceof DiagError);
	assert.deepEqual(r.calls, []);
});

test('run: what the router says', async () => {
	const status = (n: number) => diagRouter(() => ({ result: [n] })).ubus;
	await assert.rejects(runDiag(status(2), 'ping', 'localhost'), (e: any) => e instanceof DiagError && /doesn't take this target/.test(e.message));
	await assert.rejects(runDiag(status(8), 'ping', 'localhost'), (e: any) => e instanceof DiagError && /doesn't have ping/.test(e.message));
	// NOT_FOUND is rpcd's: the plugin or its method isn't there
	await assert.rejects(runDiag(status(4), 'ping', 'localhost'), (e: any) => !(e instanceof DiagError) && e.hasStatus(4));
	await assert.rejects(runDiag(status(7), 'traceroute', 'localhost'), (e: any) => e instanceof DiagError && /took too long/.test(e.message));
	await assert.rejects(runDiag(diagRouter(() => ({ result: [0, { refused: 'busy', what: 'session' }] })).ubus, 'ping', 'localhost'),
		(e: any) => e instanceof DiagError && e.busy && /still running/.test(e.message));
	await assert.rejects(runDiag(diagRouter(() => ({ result: [0, { refused: 'busy', what: 'limit' }] })).ubus, 'ping', 'localhost'),
		(e: any) => e instanceof DiagError && e.busy && /other diagnostics/.test(e.message));
	// a refusal is never read as a run that printed nothing
	await assert.rejects(runDiag(diagRouter(() => ({ result: [0, { refused: 'later' }] })).ubus, 'ping', 'localhost'),
		(e: any) => e instanceof DiagError && /refused/.test(e.message));
	// the session is gone (or the ACL doesn't grant it): not a DiagError
	await assert.rejects(runDiag(diagRouter(() => denied).ubus, 'ping', 'localhost'), (e: any) => !(e instanceof DiagError) && e.accessDenied);
	await assert.rejects(runDiag(status(9), 'ping', 'localhost'), (e: any) => !(e instanceof DiagError) && e.hasStatus(9));
});

test('diagnostics view: what each tool does and takes, a run under way and done', () => {
	const tools = { tools: ['ping', 'traceroute6', 'nslookup'] as DiagTool[], count: 3, hops: 9 };
	assert.deepEqual(tools.tools.map(t => diagToolHelp(tools, t)), ['3 echo requests, 1 s apart', 'up to 9 hops, numeric', 'through the router\'s resolver']);
	assert.equal(diagPlaceholder('ping6'), 'e.g. openwrt.org or 2001:db8::1');
	assert.equal(diagTargetShown('ping', ' ::1 ', false), undefined);
	assert.equal(diagTargetShown('ping', ' ::1 ', true), 'An IPv6 address: use the IPv6 tool');
	assert.equal(diagTargetShown('ping', '', true), undefined);
	assert.equal(diagRunningText({ tool: 'traceroute', target: 'x.example' }, 3.4), 'Traceroute (IPv4) to x.example… 3 s');
	assert.deepEqual(diagResultHead({ tool: 'ping', target: 'a', code: 1, output: '', truncated: false, ms: 1234 }),
		{ title: 'Ping (IPv4) to a', detail: 'ended with code 1 in 1.2 s' });
});

test('DiagRunner: the tools, one run at a time, its output or why it failed', async () => {
	let reply: object = { result: [0, { code: 0, stdout: 'ok\n' }] };
	const r = diagRouter(() => reply);
	let expired = 0, t = 0;
	const d = new DiagRunner(r.ubus, { expired: () => expired++ }, () => t);
	d.start();
	await d.load();
	assert.deepEqual(d.state.tools?.tools, ['ping', 'traceroute', 'nslookup']);
	assert.equal(await d.run('ping', '; reboot'), false);
	const run = d.run('ping', ' localhost ');
	assert.deepEqual(d.state.running, { tool: 'ping', target: 'localhost', started: 0 });
	assert.equal(await d.run('ping', 'other'), false);
	await run;
	assert.equal(d.state.running, undefined);
	assert.equal(d.state.result?.output, 'ok\n');
	reply = { result: [8] };
	await d.run('ping', 'localhost');
	assert.deepEqual([d.state.result, d.state.error], [undefined, 'The router doesn\'t have ping']);
	reply = { result: [9] };
	await d.run('ping', 'localhost');
	assert.match(d.state.error!, /^Ping \(IPv4\) failed: /);
	reply = denied;
	await d.run('ping', 'localhost');
	assert.equal(expired, 1);
	assert.equal(d.state.running, undefined);
	assert.deepEqual(r.calls.filter(c => c === 'sewr-diag.run').length, 4);
});
