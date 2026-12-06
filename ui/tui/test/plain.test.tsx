// What reaches the terminal: every string the client draws is held to
// plain text at one Text (ink-text.tsx), whatever it came from.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { NOT_PLAIN } from '@sewr/core';
import { messageLine } from '../../core/src/format-value.ts';
import { Box } from 'ink';
import { drawn, Text } from '../src/ink-text.tsx';
import { wrapText } from '../src/cursor.tsx';
import { qrLines } from '../src/action-panel.tsx';
import { Table } from '../src/table.tsx';
import { terminal } from './terminal.ts';

// eslint-disable-next-line no-control-regex
const OSC52 = '\x1b]52;c;aGVsbG8=\x07';
const COLUMNS = [{ key: 'ssid', header: 'SSID' }, { key: 'bssid', header: 'BSSID' }] as const;

test('a neighbour\'s SSID with an OSC sequence never reaches the terminal, through to what Ink writes', async () => {
	const rows = [{ key: 'a', cells: { ssid: `free${OSC52}wifi`, bssid: 'aa:bb' } }];
	const t = terminal(<Table rows={rows} columns={[...COLUMNS]} width={60} />);
	await t.until(NOT_PLAIN());
	assert.ok(!t.raw().includes('\x1b]'));
	assert.ok(!t.raw().includes('aGVsbG8'));
	assert.match(t.frame(), /aa:bb/);
	t.unmount();
});

test('SGR, C1 and a bare C0 are held the same; only the string that has them', async () => {
	const t = terminal(<Box flexDirection="column">
		<Text>one{'\x1b[31mred'}</Text>
		<Text>two{'\x9d52;c;x\x9c'}</Text>
		<Text>three <>{'\x07bell'}</></Text>
		<Text>four <Text>{`a${OSC52}`}</Text></Text>
	</Box>);
	await t.until('four');
	const f = t.frame();
	assert.match(f, /one\(not plain text\)/);
	assert.match(f, /two\(not plain text\)/);
	assert.match(f, /three \(not plain text\)/);
	assert.match(f, /four \(not plain text\)/);
	assert.ok(!/\x1b\]|\x9d|\x07/.test(t.raw()));
	assert.ok(!t.raw().includes('[31mred'));
	t.unmount();
});

test('plain text is drawn as it is: names with ZWNJ, numbers, the client\'s own line breaks', async () => {
	const t = terminal(<Text>{'می‌خواهم'} {42}{'\nline two\tend'}</Text>);
	await t.until('line two');
	assert.ok(t.frame().includes('می‌خواهم 42'));
	assert.ok(t.frame().includes('line two'));
	t.unmount();
});

test('a wrapped text is held whole: what\'s left of a sequence isn\'t shown on the next line', () => {
	assert.deepEqual(wrapText(`aaaa ${OSC52} bbbb`, 8), wrapText(NOT_PLAIN(), 8));
});

test('nothing draws with Ink\'s own Text, Transform or Static, nor takes all of Ink, but ink-text.tsx', () => {
	const dir = join(import.meta.dirname, '../src');
	const out = readdirSync(dir).filter(f => /\.tsx?$/.test(f) && f !== 'ink-text.tsx')
		.filter(f => /import \{[^}]*\b(Text|Transform|Static)\b[^}]*\} from 'ink'|import \* as \w+ from 'ink'/.test(readFileSync(join(dir, f), 'utf8')));
	assert.deepEqual(out, []);
});

test('a QR code the terminal can\'t hold is said, not clipped', () => {
	const blocks = Array.from({ length: 33 }, () => '█'.repeat(65));
	assert.ok('tooSmall' in qrLines(blocks, 72, 22));
	assert.ok('tooSmall' in qrLines(blocks, 60, 40));
	assert.deepEqual(qrLines(blocks, 72, 40), { lines: blocks });
});

test('a tab is drawn as a space, with no column lost; a log\'s continuation line on one line here', async () => {
	assert.equal(drawn('a\tb'), 'a b');
	assert.equal(drawn(undefined), '');
	assert.equal(messageLine('first\nsecond'), 'first second');
});
