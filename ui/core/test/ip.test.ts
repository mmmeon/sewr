import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inPrefix6, ip6Num, ip6Str, isULA, loadInterfaces, parsePrefix6, parseSubnet, prefix6Text, randomULA, subnetText } from '../src/ip.ts';
import { Uci } from '../src/client.ts';
import { uciRouter } from './router.ts';

test('IPv6 addresses as numbers and back, :: for the longest run of zeros', () => {
	assert.equal(ip6Num('::'), 0n);
	assert.equal(ip6Num('::1'), 1n);
	assert.equal(ip6Num('fd00::'), 0xfd00n << 112n);
	assert.equal(ip6Num('::ffff:192.168.1.1'), 0xffffc0a80101n);
	assert.equal(ip6Num('1:2:3:4:5:6:7:8'), 0x00010002000300040005000600070008n);
	assert.equal(ip6Num('fd00::1%eth0'), undefined);
	assert.equal(ip6Num('10.0.0.1'), undefined);
	for (const a of ['::', '::1', 'fd00::', 'fd12:3456:789a:10::', '1:2:3:4:5:6:7:8', '1:0:0:2::3', '2001:db8::1:0:0:1'])
		assert.equal(ip6Str(ip6Num(a)!), a);
	assert.equal(ip6Str(ip6Num('1:0:0:2:0:0:0:3')!), '1:0:0:2::3');
	assert.equal(ip6Str(ip6Num('1:0:2:3:4:5:6:7')!), '1:0:2:3:4:5:6:7'); // a single zero group stays
});

test('IPv6 prefixes: parsed, host bits told apart, addresses in them', () => {
	assert.deepEqual(parsePrefix6('fd12:3456:789a::/48'), { network: ip6Num('fd12:3456:789a::'), length: 48, exact: true });
	const p = parsePrefix6('fd12:3456:789a::1/48')!;
	assert.equal(p.exact, false);
	assert.equal(prefix6Text(p), 'fd12:3456:789a::/48');
	assert.equal(parsePrefix6('fd12::'), undefined);
	assert.equal(parsePrefix6('fd12::/129'), undefined);
	assert.equal(parsePrefix6('fd12::/048'), undefined);
	assert.equal(inPrefix6(p, 'fd12:3456:789a:10::1'), true);
	assert.equal(inPrefix6(p, 'fd12:3456:789b::1'), false);
	assert.equal(inPrefix6(parsePrefix6('::/0')!, '2001:db8::1'), true);
	assert.equal(inPrefix6(p, 'router'), false);
});

test('ULA: fc00::/7 addresses; a random RFC 4193 /48', () => {
	assert.equal(isULA('fd12:3456:789a::1'), true);
	assert.equal(isULA('FC00::1'), true);
	assert.equal(isULA('fd::1'), false); // that's 00fd::1
	assert.equal(isULA('2001:db8::1'), false);
	assert.equal(randomULA(n => new Uint8Array(n).fill(0)), 'fd00::/48');
	assert.equal(randomULA(() => [0x12, 0x34, 0x56, 0x78, 0x9a]), 'fd12:3456:789a::/48');
	const r = randomULA();
	assert.match(r, /^fd[0-9a-f]{2}(:[0-9a-f]{1,4}){0,2}::\/48$/);
	assert.equal(parsePrefix6(r)!.exact, true);
	assert.notEqual(randomULA(), randomULA());
});

test('IPv4 subnets: /prefix, /netmask, or the netmask option, as netifd takes them', async () => {
	const net = (a: string, m?: string) => { const n = parseSubnet(a, m); return n && subnetText(n); };
	assert.equal(net('192.168.1.1/24'), '192.168.1.0/24');
	assert.equal(net('192.168.1.1/255.255.255.0'), '192.168.1.0/24');
	assert.equal(net('10.1.2.3/255.255.0.0', '255.255.255.0'), '10.1.0.0/16', 'its own mask first');
	assert.equal(net('10.1.2.3/16', '255.255.255.0'), '10.1.0.0/16');
	assert.equal(net('10.1.2.3', '255.255.0.0'), '10.1.0.0/16');
	assert.equal(net('10.0.0.1/255.255.255.255'), '10.0.0.1/32');
	assert.equal(net('10.0.0.1/0.0.0.0'), '0.0.0.0/0');
	// neither a prefix nor the netmask option: netifd takes /32
	assert.equal(net('10.0.0.1'), '10.0.0.1/32');
	assert.equal(net('10.0.0.1', ''), '10.0.0.1/32');
	for (const [a, m] of [['10.0.0.1/255.0.255.0'], ['10.0.0.1', '255.0.255.0'], ['10.0.0.1/024'], ['10.0.0.1/33'], ['10.0.0.1/'],
		['10.0.0.1/', '255.255.255.0'], ['10.0.0.1/24/8'], ['10.0.0.1/255.255.255.0/8'], ['fd00::1/64'], ['10.0.0.256/24']])
		assert.equal(parseSubnet(a, m), undefined, `${a} ${m}`);
	const r = uciRouter(Date.now, { network: [
		{ '.anonymous': false, '.type': 'interface', '.name': 'lan', proto: 'static', ipaddr: '192.168.7.1/255.255.255.0' },
		{ '.anonymous': false, '.type': 'interface', '.name': 'guest', proto: 'static', ipaddr: ['10.9.0.1'], netmask: '255.255.0.0' },
		{ '.anonymous': false, '.type': 'interface', '.name': 'wan', proto: 'dhcp' },
		{ '.anonymous': false, '.type': 'interface', '.name': 'host', proto: 'static', ipaddr: '10.20.0.7' },
	] });
	assert.deepEqual((await loadInterfaces(new Uci(r.ubus))).map(i => [i.name, i.subnet && subnetText(i.subnet)]),
		[['lan', '192.168.7.0/24'], ['guest', '10.9.0.0/16'], ['wan', undefined], ['host', '10.20.0.7/32']]);
});
