// ASCII mode (glyphs.ts): the table of glyphs and their stand-ins, text
// as it's drawn there (the router's too), when a terminal wants it, and
// that no character outside ASCII is written in tui/src but the table's.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { shownLine } from '@sewr/core';
import { transformSync } from 'esbuild';
import { Box } from 'ink';
import stringWidth from 'string-width';
import { asciiText, brailleStandIn, G, STAND_INS, wantsAscii } from '../src/glyphs.ts';
import { asciiLine, Glyphs, Text } from '../src/ink-text.tsx';
import { notAscii, styled, terminal } from './terminal.ts';

const src = join(import.meta.dirname, '../src');
const core = join(import.meta.dirname, '../../core/src');

// the characters outside ASCII in a file's code: its strings, template
// literals, JSX text and regular expressions, its comments left out
function literalChars(file: string): string[] {
	const code = transformSync(readFileSync(file, 'utf8'), {
		loader: file.endsWith('.tsx') ? 'tsx' : 'ts', jsx: 'automatic', charset: 'utf8', legalComments: 'none', minifyWhitespace: true,
	}).code;
	return code.match(/[^\x00-\x7f]/gu) ?? [];
}

const files = (dir: string): string[] => readdirSync(dir).flatMap(f => {
	const p = join(dir, f);
	return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : [];
});

test('no character outside ASCII in tui/src\'s code but the table\'s (glyphs.ts): a glyph is G\'s', () => {
	const found = files(src).filter(f => !f.endsWith('/glyphs.ts')).flatMap(f => {
		const chars = literalChars(f);
		return chars.length ? [`${f.slice(src.length + 1)}: ${[...new Set(chars)].join(' ')}`] : [];
	});
	assert.deepEqual(found, []);
	// the scan sees a literal, an escaped one too, and not a comment
	assert.deepEqual(literalChars(join(import.meta.dirname, 'fixtures/glyph-literals.ts')), ['…', '→', '·']);
});

test('every border in tui/src goes through borderOf: classic\'s in ASCII mode, which Glyphs\' transform doesn\'t reach', () => {
	const borders = files(src).flatMap(f => [...readFileSync(f, 'utf8').matchAll(/borderStyle[=:]\s*(.{0,20})/g)].map(m => `${f.slice(src.length + 1)}: ${m[1]}`));
	assert.ok(borders.length >= 2, 'the borders found');
	assert.deepEqual(borders.filter(b => !/: \{borderOf\(/.test(b)), []);
});

test('the table: each stand-in printable ASCII, no space, as many columns as its glyph', () => {
	for (const [glyph, a] of STAND_INS) {
		assert.match(a, /^[\x21-\x7e]+$/, glyph);
		assert.equal(stringWidth(a), stringWidth(glyph), glyph);
	}
	for (const g of Object.values(G)) assert.ok(STAND_INS.has(g), g);
});

test('every character core\'s words can draw has a stand-in of its own, not a ?', () => {
	const chars = new Set(files(core).flatMap(literalChars));
	// those core never draws: a text with them isn't plain (format-value.ts), or what a reply drops (a BOM)
	const drawable = [...chars].filter(c => shownLine(c) && c !== '\ufeff' && stringWidth(c) > 0);
	assert.ok(drawable.length > 10, 'core\'s glyphs found');
	assert.deepEqual(drawable.filter(c => !STAND_INS.has(c)), []);
});

// what the router may send: accents, other scripts, emoji, a sequence of them, braille, spaces of its own
const ROUTER = ['Café Müller', 'Ørsted ŁÓDŹ', 'naïve résumé', '中文网络', 'Ελληνικά', 'می‌خواهم', '😀 wifi', 'fam 👨‍👩‍👧 5G', '🇩🇪 flag',
	'e\u0301 combining', 'a\u00a0b', 'tab\u200bzero', '⠋⠙⠹ spinner', 'x²', 'ﬁle', 'ｗｉｄｅ', '\ufffd bad'];

test('router text in ASCII: accents taken off Latin letters, a ? a column for the rest, the columns and spaces where they were', () => {
	assert.equal(asciiText('Café Müller'), 'Cafe Muller');
	assert.equal(asciiText('Ørsted ŁÓDŹ'), 'Orsted LODZ');
	assert.equal(asciiText('naïve résumé'), 'naive resume');
	assert.equal(asciiText('e\u0301 combining'), 'e combining');
	assert.equal(asciiText('中文网络'), '????????');
	assert.equal(asciiText('fam 👨‍👩‍👧 5G'), 'fam ?? 5G');
	assert.equal(asciiText('\ufffd bad'), '? bad');
	assert.equal(asciiText('plain text, as it is'), 'plain text, as it is');
	for (const s of ROUTER) {
		const a = asciiText(s);
		assert.match(a, /^[\x20-\x7e]*$/, s);
		assert.equal(stringWidth(a), stringWidth(s), s);
		assert.deepEqual(spaceColumns(a), spaceColumns(s), s);
	}
});

// the columns a text's spaces are drawn at
const spaceColumns = (s: string) => {
	const out: number[] = [];
	let col = 0;
	for (const { segment } of new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(s)) {
		if (segment === ' ') out.push(col);
		col += stringWidth(segment);
	}
	return out;
};

test('the glyphs in ASCII: the client\'s and core\'s', () => {
	assert.equal(asciiText(`${G.up} 3 ${G.dot} ${G.down} 4 more`), '^ 3 | v 4 more');
	assert.equal(asciiText('Rule “Allow-Ping” names zone “dmz”'), 'Rule "Allow-Ping" names zone "dmz"');
	assert.equal(asciiText('192.168.1.1 → 192.168.5.1 · ✗ failed · −10 min · ••••'), '192.168.1.1 > 192.168.5.1 | x failed | -10 min | ****');
	assert.equal(asciiText('Loading…'), 'Loading~');
});

test('a chart\'s braille as a coarse plot: . one row of dots, : two, | three or more, # dense', () => {
	assert.equal(brailleStandIn('⠉'), '.'); // the top row
	assert.equal(brailleStandIn('⣀'), '.'); // the bottom row
	assert.equal(brailleStandIn('⠘'), ':'); // two rows
	assert.equal(brailleStandIn('⡇'), '|'); // a column
	assert.equal(brailleStandIn('⣿'), '#');
	assert.equal(brailleStandIn('⡁'), '|'); // the top and bottom: a steep line through
	assert.equal(brailleStandIn('a'), undefined);
	assert.equal(asciiText('⣀⠤⠒⠉'), '....');
});

test('which mode: ASCII on a locale that isn\'t UTF-8, TERM=linux or dumb; LC_ALL, then LC_CTYPE, then LANG', () => {
	assert.equal(wantsAscii({ LANG: 'en_US.UTF-8', TERM: 'xterm-256color' }, 'linux'), false);
	assert.equal(wantsAscii({ LANG: 'C.utf8' }, 'linux'), false);
	assert.equal(wantsAscii({ LC_CTYPE: 'UTF-8' }, 'darwin'), false);
	assert.equal(wantsAscii({ LANG: 'C' }, 'linux'), true);
	assert.equal(wantsAscii({ LANG: 'de_DE.ISO-8859-1' }, 'linux'), true);
	assert.equal(wantsAscii({}, 'linux'), true, 'no locale: C');
	assert.equal(wantsAscii({ LANG: 'en_US.UTF-8', LC_ALL: 'C' }, 'linux'), true, 'LC_ALL first');
	assert.equal(wantsAscii({ LANG: 'C', LC_CTYPE: 'en_US.UTF-8' }, 'linux'), false, 'LC_CTYPE before LANG');
	assert.equal(wantsAscii({ LANG: 'C', LC_ALL: '', LC_CTYPE: 'en_US.UTF-8' }, 'linux'), false, 'an empty one as unset');
	assert.equal(wantsAscii({ LANG: 'en_US.UTF-8', TERM: 'linux' }, 'linux'), true);
	assert.equal(wantsAscii({ LANG: 'en_US.UTF-8', TERM: 'dumb' }, 'linux'), true);
	assert.equal(wantsAscii({}, 'win32'), false, 'Windows: TERM only');
});

test('sewr --ascii and --unicode: in the usage; both at once refused', () => {
	const sewr = (...args: string[]) => spawnSync(process.execPath, ['--import', join(import.meta.dirname, 'register.ts'), join(src, 'main.tsx'), ...args], { encoding: 'utf8', input: '' });
	const help = sewr('--help');
	assert.equal(help.status, 0);
	assert.match(help.stderr, /--ascii +draw with ASCII only/);
	assert.match(help.stderr, /--unicode +draw with Unicode/);
	assert.match(help.stderr, /LC_ALL, LC_CTYPE\s+and LANG that's set and not empty/);
	const both = sewr('--ascii', '--unicode');
	assert.equal(both.status, 2);
	assert.match(both.stderr, /^usage: sewr/);
	// one alone goes on (to want a terminal: stdin here isn't one)
	assert.match(sewr('--ascii').stderr, /stdin is not a terminal/);
});

test('ASCII mode draws ASCII only: the client\'s glyphs, the router\'s text, a border, and Ink\'s own … where it cuts a line', async () => {
	const t = terminal(
		<Glyphs ascii>
			<Box flexDirection="column" width={30}>
				<Text>{G.next} Café{G.dot}中文 {G.up}</Text>
				<Text wrap="truncate">{'a line far longer than the thirty columns it has'}</Text>
				<Text wrap="truncate-start">{'cut at its start, also longer than thirty'}</Text>
				<Box borderStyle="classic"><Text>boxed</Text></Box>
			</Box>
		</Glyphs>,
		{ columns: 40, rows: 10 },
	);
	try {
		const f = await t.until('boxed');
		assert.match(f, /> Cafe\|\?\?\?\? \^/);
		assert.match(f, /^a line far longer than the th~$/m);
		assert.match(f, /^~tart, also longer than thirty$/m);
		assert.match(f, /^\+-+\+$/m);
		assert.deepEqual(t.frames().flatMap(notAscii), []);
		assert.deepEqual(notAscii(t.raw()), []);
	} finally {
		t.unmount();
	}
});

test('a line in ASCII: its codes kept whole, SGR and OSC (BEL, ESC \\ or C1 ST ending it), the text between them mapped', () => {
	assert.equal(asciiLine('\x1b[2mq quit · ←→\x1b[22m'), '\x1b[2mq quit | <>\x1b[22m');
	for (const st of ['\x07', '\x1b\\', '\x9c'])
		assert.equal(asciiLine(`\x1b]8;;file:///café${st}é\x1b]8;;${st}`), `\x1b]8;;file:///café${st}e\x1b]8;;${st}`, JSON.stringify(st));
});

test('ASCII mode with styles: colours, dim, bold and inverse kept as codes, the text in them mapped, no code shown as text', () => styled(async () => {
	const node = (ascii: boolean) => (
		<Glyphs ascii={ascii}>
			<Box flexDirection="column" width={30}>
				<Text dimColor>q quit {G.dot} {G.left}{G.right} pages</Text>
				<Text color="red">Café <Text bold>{G.ellipsis}ü</Text> <Text inverse>中文</Text> {G.right} x</Text>
				<Text color="cyan" wrap="truncate">{'a long line — with ü that is cut somewhere'}</Text>
			</Box>
		</Glyphs>
	);
	const u = terminal(node(false), { columns: 40, rows: 10 }), a = terminal(node(true), { columns: 40, rows: 10 });
	try {
		const fu = await u.until('pages'), fa = await a.until('pages');
		assert.match(a.raw(), /\x1b\[2m/, 'styled');
		assert.equal(fa, asciiText(fu));
		assert.doesNotMatch(fa, /\[[0-9;]*m/);
		assert.deepEqual(notAscii(a.raw()), []);
	} finally {
		u.unmount();
		a.unmount();
	}
}));

test('Unicode mode draws as before: the glyphs, the router\'s text, Ink\'s …', async () => {
	const t = terminal(
		<Glyphs ascii={false}>
			<Box flexDirection="column" width={30}>
				<Text>{G.next} Café{G.dot}中文</Text>
				<Text wrap="truncate">{'a line far longer than the thirty columns it has'}</Text>
			</Box>
		</Glyphs>,
		{ columns: 40, rows: 10 },
	);
	try {
		const f = await t.until('Café');
		assert.match(f, /› Café·中文/);
		assert.match(f, /^a line far longer than the th…$/m);
	} finally {
		t.unmount();
	}
});

test('router text wraps in ASCII where it wraps in Unicode: the frame is Unicode\'s, a stand-in for each character', async () => {
	const lines = ROUTER.map((s, k) => <Box key={k} width={k % 2 ? 5 : 7}><Text>{`${s} ${s}`}</Text></Box>);
	const draw = (ascii: boolean) => terminal(<Glyphs ascii={ascii}><Box flexDirection="column">{lines}</Box></Glyphs>, { columns: 40, rows: 200 });
	const u = draw(false), a = draw(true);
	try {
		const fu = await u.until('bad'), fa = await a.until('bad');
		assert.equal(fa, asciiText(fu));
		assert.deepEqual(notAscii(a.raw()), []);
	} finally {
		u.unmount();
		a.unmount();
	}
});
