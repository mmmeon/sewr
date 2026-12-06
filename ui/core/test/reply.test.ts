// The replies of buttons that use one (reply.ts): a fill checked by the
// fields it may fill, a text to show, what a textarea sends.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Field } from '../src/form.ts';
import { BAD_TEXT } from '../src/format-value.ts';
import { callWith, messages, panelText, readFill, readShow, splitList } from '../src/reply.ts';

// a peer's configuration as the package exports it
const CONF = `[Interface]
PrivateKey = gN65BkIKy1eCE9pP1wdc8ROUtkHLF2PfAqYdO9Z5Y0Y=
Address = 10.0.0.2/32

[Peer]
PublicKey = xTIBA5rboUvnH4htodjb6e697QjLERt1NAB4mZqp8Dg=
PresharedKey = iAJezVFwoAcpb08Xxc687T4beWzHeRzPUbxzw762Ykc=
AllowedIPs = 0.0.0.0/0, ::/0
Endpoint = vpn.example.net:51820
PersistentKeepalive = 25
`;

const fields: Field[] = [
	{ option: 'key', label: 'Key', type: 'text', validate: 'key32', secret: true },
	{ option: 'port', label: 'Port', type: 'text', validate: 'port' },
	{ option: 'ips', label: 'Allowed IPs', type: 'list', validate: 'ipprefix' },
	{ option: 'mode', label: 'Mode', type: 'select', choices: [['a', 'A'], ['b', 'B']] },
	{ option: 'mtu', label: 'MTU', type: 'number', min: 576, max: 8940 },
	{ option: '.public', label: 'Public key', type: 'text', derive: { from: 'key', value: async () => '' } },
	{ option: '.type', label: 'Type', type: 'text', hidden: true },
];
const KEY = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=';

test('a fill: each value by its field\'s own checks, only fields it may fill; rows of a child list; an error reply takes nothing', () => {
	assert.deepEqual(readFill({ values: { key: KEY, port: '51820', ips: ['10.0.0.2/32'], mode: 'b', mtu: '1420' }, notes: ['n'] }, fields),
		{ ok: true, fill: { values: { key: KEY, port: '51820', ips: ['10.0.0.2/32'], mode: 'b', mtu: '1420' }, children: [], notes: ['n'] } });
	const no = (r: unknown, line: string | RegExp) => {
		const x = readFill(r, fields, fields);
		assert.equal(x.ok, false, JSON.stringify(r));
		if (!x.ok) typeof line === 'string' ? assert.equal(x.lines.join('\n'), line) : assert.match(x.lines.join('\n'), line);
	};
	no({ values: { key: 'x' } }, /^Values: Key: Not a key/);
	no({ values: { port: '0' } }, 'Values: Port: Not a port (1–65535)');
	no({ values: { mode: 'c' } }, 'Values: Mode: Not one of the choices');
	no({ values: { mtu: '100' } }, 'Values: MTU: At least 576');
	no({ values: { ips: '10.0.0.2/32' } }, 'Values: Allowed IPs: not a list');
	no({ values: { port: ['1'] } }, 'Values: Port: a list');
	no({ values: { ips: Array.from({ length: 65 }, () => '10.0.0.1') } }, 'Values: Allowed IPs: not a text or a list of at most 64');
	no({ values: { ips: ['10.0.0.1/33'] } }, /^Values: Allowed IPs: “10\.0\.0\.1\/33”/);
	no({ values: { '.public': KEY } }, 'Values: “.public” isn\'t a field it may fill');
	no({ values: { '.type': 'x' } }, 'Values: “.type” isn\'t a field it may fill');
	no({ values: { port: 'a\nb' } }, 'Values: Port: not plain text');
	no({ values: {}, children: [{ port: 'x' }] }, 'Row 1: Port: Not a port (1–65535)');
	no({ values: {}, children: Array.from({ length: 257 }, () => ({})) }, 'Rows: more than 256');
	no({ error: ['Line 1: a', 'Line 2: b'] }, 'Line 1: a\nLine 2: b');
	no({ error: { text: 'One', key: 'x.y' } }, 'One');
	// a message's code and values (wireguard-sewr from 0.1.6): its text shown, as an older client shows it
	no({ error: [{ text: 'Line 3: ListenPort: “0” is not a port (1–65535)', key: 'wireguard.conf.not_port', args: { line: 3, value: '0', min: 1, max: 65535 } }] }, 'Line 3: ListenPort: “0” is not a port (1–65535)');
	no('x', 'The router\'s answer isn\'t one this button takes');
	assert.equal(readFill({ children: [{}] }, fields).ok, false); // no child list to add to
	assert.deepEqual(readFill({ children: [{ port: '1' }] }, fields, fields), { ok: true, fill: { values: {}, children: [{ port: '1' }], notes: [] } });
	assert.deepEqual(messages(['a', 'b\u0007', { text: 'c', key: 'k' }, 42]), ['a', '(a line the router sent that isn\'t plain text)', 'c', '(a line the router sent that isn\'t plain text)']);
});

test('C1 controls aren\'t text; a reply\'s option name is quoted only if it is', () => {
	for (const s of ['\u009b8m', '\u009d8;;http://evil\u0007', '\u0080', '\u009f']) assert.equal(BAD_TEXT.test(s), true);
	assert.equal(BAD_TEXT.test('\u00a0é€'), false);
	for (const o of ['\u001b]0;x\u0007', 'a\u009bb', 'a\nb']) {
		const x = readFill({ values: { [o]: '1' } }, fields);
		assert.deepEqual(x, { ok: false, lines: ['Values: an option isn\'t a field it may fill'] });
	}
	assert.deepEqual(readFill({ values: { nope: '1' } }, fields), { ok: false, lines: ['Values: “nope” isn\'t a field it may fill'] });
});

test('a text to show: printable, a file name only; a textarea\'s text as sent; a call with the form\'s values put in', () => {
	assert.deepEqual(readShow({ text: CONF, name: 'vpn-Phone.conf' }), { ok: true, show: { text: CONF, name: 'vpn-Phone.conf', notes: [] } });
	for (const name of ['../x', '.hidden', 'a/b', '', 'x'.repeat(80), 42]) assert.equal((readShow({ text: 'x', name }) as any).show.name, 'download.txt');
	assert.deepEqual(readShow({ error: 'No' }), { ok: false, lines: ['No'] });
	assert.equal(readShow({}).ok, false);
	assert.deepEqual(panelText('﻿a\r\nb\rc\td'), { value: 'a\nb\nc\td' });
	assert.deepEqual(panelText('a\u001bb'), { error: 'Not plain text (it has control characters)' });
	assert.deepEqual(panelText('x'.repeat(32769)), { error: 'Longer than 32 KiB' });
	assert.deepEqual(splitList(' 10.0.0.2/32,fd00::2/128  10.9.0.0/24 ,'), ['10.0.0.2/32', 'fd00::2/128', '10.9.0.0/24']);
	const spec = { object: 'x-sewr', method: 'm', params: { a: { row: 'k' }, b: { parent: '.name' }, c: [{ field: 'f' }, 'plain'], d: { row: '.name' }, e: { nested: { field: 'g' } } } };
	assert.deepEqual(callWith(spec, { row: { k: ['1', '2'] }, rowName: 'cfg01', parent: {}, parentName: 'wg0', fields: { f: 'F' } }),
		{ object: 'x-sewr', method: 'm', params: { a: ['1', '2'], b: 'wg0', c: ['F', 'plain'], d: 'cfg01', e: { nested: '' } } });
});

test('a name with ZWNJ or ZWJ is plain: in a reply\'s value, its notes, a text sent or shown', () => {
	const persian = 'می‌خواهم';
	const got = readFill({ values: { port: persian }, notes: [persian] }, [{ option: 'port', label: 'Port', type: 'text' }]);
	assert.ok(got.ok);
	if (got.ok) {
		assert.equal(got.fill.values.port, persian);
		assert.deepEqual(got.fill.notes, [persian]);
	}
	assert.deepEqual(panelText(`# ${persian}\n[Peer]\n`), { value: `# ${persian}\n[Peer]\n` });
	assert.ok('error' in panelText('a‮b'));
	assert.ok('error' in panelText('a\x1bb'));
});
