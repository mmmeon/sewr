// The QR encoder (qr.ts) a panel's text is drawn with (a WireGuard peer's
// configuration, the package's Export).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { qrBlocks, qrEncode, qrSvgPath, QrTooLong } from '../src/qr.ts';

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

test('QR codes: versions by length, drawn as SVG and block characters; too long refused', () => {
	assert.equal(qrEncode('HELLO').length, 21);
	assert.equal(qrEncode('x'.repeat(100)).length, 6 * 4 + 17);
	const m = qrEncode(CONF);
	assert.equal(m.length, 13 * 4 + 17);
	// the finder patterns' corners
	for (const [x, y] of [[0, 0], [m.length - 1, 0], [0, m.length - 1], [6, 6]]) assert.equal(m[y][x], true);
	assert.equal(m[7][7], false);
	assert.match(qrSvgPath(qrEncode('a')), /^M4 4h1v1h-1z/);
	const blocks = qrBlocks(qrEncode('a'));
	assert.equal(blocks.length, Math.ceil((21 + 4) / 2));
	assert.ok(blocks.every(l => l.length === 25 && /^[ ▀▄█]+$/.test(l)));
	assert.throws(() => qrEncode('x'.repeat(2400)), QrTooLong);
});

// decoded by zbar, where it's installed: the codes are real QR codes
const zbar = (() => {
	try {
		execFileSync('zbarimg', ['--version'], { stdio: 'ignore' });
		return true;
	} catch {
		return false;
	}
})();

test('QR codes: zbar reads back what was encoded (versions 1 to 40, UTF-8)', { skip: !zbar && 'no zbarimg' }, () => {
	const dir = mkdtempSync(join(tmpdir(), 'sewr-qr-'));
	try {
		const texts = ['HELLO', 'ü✓ 密码', CONF,
			...[17, 150, 400, 900, 1500, 2300].map(n => Array.from({ length: n }, (_, i) => String.fromCharCode(33 + ((i * 7) % 90))).join(''))];
		for (const t of texts) {
			const m = qrEncode(t), s = 3, size = (m.length + 8) * s;
			const rows = Array.from({ length: size }, (_, y) => Array.from({ length: size }, (_, x) => {
				const my = Math.floor(y / s) - 4, mx = Math.floor(x / s) - 4;
				return my >= 0 && mx >= 0 && my < m.length && mx < m.length && m[my][mx] ? '1' : '0';
			}).join(' '));
			const f = join(dir, 'q.pbm');
			writeFileSync(f, `P1\n${size} ${size}\n${rows.join('\n')}\n`);
			assert.equal(execFileSync('zbarimg', ['-q', '--raw', '-Sbinary', f]).toString(), t, `version ${(m.length - 17) / 4}`);
		}
	} finally {
		rmSync(dir, { recursive: true });
	}
});
