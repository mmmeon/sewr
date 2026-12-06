// The terminal's characters outside ASCII, in one table: each glyph the
// client draws of its own, and each core's text carries, with what ASCII
// mode draws instead. Nothing else in tui/src has a character outside
// ASCII in its code (glyphs.test.tsx): a glyph is G's.
//
// ASCII mode is for a terminal that can't show the rest: a locale that
// isn't UTF-8 (LC_ALL, else LC_CTYPE, else LANG), TERM=linux (the
// console's font) or dumb; --ascii and --unicode say which (main.tsx).
// ink-text.tsx's Glyphs draws every line through asciiText() there, once
// Ink has laid it out, whatever its text came from (the client, core, the
// router), so core is the same in both modes.
//
// A stand-in takes the columns its character takes, and isn't a space
// where the character isn't one: the frame is Unicode mode's, cell for
// cell, so what the client counts (the rows a note takes, a column's
// width) holds in both modes. Hence one character for each (… as ~, → as
// >), and a ? for each column of a character the table hasn't.

import stringWidth from 'string-width';

// name → [glyph, its stand-in]
const TABLE = {
	ellipsis: ['…', '~'],  // a text cut short, more of it, under way
	dot: ['·', '|'],       // between the parts of a line
	next: ['›', '>'],      // the cursor's line; more pages after
	prev: ['‹', '<'],      // more pages before
	up: ['↑', '^'],
	down: ['↓', 'v'],
	left: ['←', '<'],
	right: ['→', '>'],     // a value's change: old → new
	dash: ['–', '-'],      // no value
	none: ['—', '-'],      // nothing chosen
	bullet: ['•', '*'],    // a password typed, a secret
	on: ['●', '*'],        // a state on, a series' colour
	off: ['○', 'o'],       // a state off
	times: ['×', 'x'],     // columns × rows
	failed: ['✗', 'x'],
	warn: ['⚠', '!'],
	opened: ['▾', '-'],    // a row open (a tree's - and +: > is the cursor's)
	closed: ['▸', '+'],    // a row that opens
	bar: ['█', '#'],       // a bar's length; a QR code's dark module rows
	upper: ['▀', '"'],     // core's QR code (drawn otherwise here in ASCII mode)
	lower: ['▄', '_'],
	eighth1: ['▁', '_'],   // a bar's top, in eighths of a row (charts' bars, the tiles' trends)
	eighth2: ['▂', '_'],
	eighth3: ['▃', '-'],
	eighth5: ['▅', '='],
	eighth6: ['▆', '='],
	eighth7: ['▇', '='],
	left1: ['▏', '.'],     // a horizontal bar's end, in eighths of a column (shareBar)
	left2: ['▎', '.'],
	left3: ['▍', ':'],
	left4: ['▌', ':'],
	left5: ['▋', '+'],
	left6: ['▊', '+'],
	left7: ['▉', '='],
	topEighth: ['▔', '`'], // a bar hanging from above (a pair's out side), its foot
	axisEnd: ['┤', '+'],   // a chart's axis at a value
	axis: ['│', '|'],
} as const satisfies Record<string, readonly [string, string]>;

export const G = Object.fromEntries(Object.entries(TABLE).map(([k, [glyph]]) => [k, glyph])) as { [K in keyof typeof TABLE]: string };

// a bar's top in eighths of a row: LEVELS[n] for n of 8 (0: none)
export const LEVELS = [' ', G.eighth1, G.eighth2, G.eighth3, G.lower, G.eighth5, G.eighth6, G.eighth7, G.bar];

// a horizontal bar's end in eighths of a column: LEFTS[n] for n of 8 (0: none)
export const LEFTS = [' ', G.left1, G.left2, G.left3, G.left4, G.left5, G.left6, G.left7, G.bar];

// between the parts of a line
export const SEP = ` ${G.dot} `;

// what core's words carry besides G's (the curly quotes of a finding's
// names, a minus), and the replacement character a log line that wasn't
// plain text has
const CORE: [string, string][] = [
	['“', '"'], ['”', '"'], ['‘', "'"], ['’', "'"], ['−', '-'], ['\ufffd', '?'],
];

// Ink's borders (round, single): drawn as classic's in ASCII mode
// (borderOf); these for a text that has them
const BORDERS: [string, string][] = [['─', '-'], ['╭', '+'], ['╮', '+'], ['╰', '+'], ['╯', '+'], ['┌', '+'], ['┐', '+'], ['└', '+'], ['┘', '+']];

// Latin letters with no accent to take off (Unicode's decomposition has none)
const LATIN: [string, string][] = [
	['ø', 'o'], ['Ø', 'O'], ['ł', 'l'], ['Ł', 'L'], ['đ', 'd'], ['Đ', 'D'], ['ð', 'd'], ['Ð', 'D'],
	['ħ', 'h'], ['Ħ', 'H'], ['ı', 'i'], ['ŧ', 't'], ['Ŧ', 'T'], ['¡', '!'], ['¿', '?'], ['«', '<'], ['»', '>'],
];

export const STAND_INS: ReadonlyMap<string, string> = new Map([...Object.values(TABLE).map(([g, a]) => [g, a] as [string, string]), ...CORE, ...BORDERS, ...LATIN]);

// A braille cell (a chart's dots, 2 × 4) as a coarse plot's character:
// # dense, | a stroke over three rows of dots or more, : over two, . one
const DOT_ROWS = [0x09, 0x12, 0x24, 0xc0];
export function brailleStandIn(c: string): string | undefined {
	const code = c.codePointAt(0)!;
	if (c.length !== 1 || code < 0x2801 || code > 0x28ff) return undefined;
	const bits = code - 0x2800;
	let n = 0;
	for (let b = bits; b; b >>= 1) n += b & 1;
	const rows = DOT_ROWS.flatMap((m, r) => (bits & m ? [r] : []));
	const span = rows[rows.length - 1] - rows[0];
	return n >= 5 ? '#' : span >= 2 ? '|' : span === 1 ? ':' : '.';
}

const PLAIN = /^[\x20-\x7e\n]*$/;
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const printable = (s: string | undefined, width: number): s is string =>
	s !== undefined && stringWidth(s) === width && /^[\x21-\x7e]*$/.test(s);

// A character as the user sees it (a letter and its accents, an emoji
// sequence) in ASCII: the table's, a Latin letter without its accents, or
// a ? for each column it takes (none for one that takes none)
function standIn(g: string): string {
	const width = stringWidth(g);
	const bare = g.normalize('NFD').replace(/[\p{M}\u200c\u200d]/gu, '');
	for (const s of [STAND_INS.get(g), brailleStandIn(g), STAND_INS.get(bare), bare]) if (printable(s, width)) return s;
	return '?'.repeat(width);
}

// a text as ASCII mode draws it: the same columns, the spaces where they were
export function asciiText(s: string): string {
	if (PLAIN.test(s)) return s;
	let out = '';
	for (const { segment } of graphemes.segment(s)) out += PLAIN.test(segment) ? segment : standIn(segment);
	return out;
}

// Ink's border for a box: classic's + - | in ASCII mode
export const borderOf = <T extends string>(style: T, ascii: boolean): T | 'classic' => (ascii ? 'classic' : style);

// Whether a terminal wants ASCII, by its environment: TERM linux (the
// console's font has little past Latin-1) or dumb; else the locale that
// sets the character type, the first of LC_ALL, LC_CTYPE and LANG that's
// set (none: POSIX's C), unless it's UTF-8. Windows' console isn't told
// by a locale: only TERM there.
export function wantsAscii(env: Record<string, string | undefined>, platform: string = process.platform): boolean {
	if (env.TERM === 'linux' || env.TERM === 'dumb') return true;
	if (platform === 'win32') return false;
	const locale = env.LC_ALL || env.LC_CTYPE || env.LANG || '';
	return !/utf-?8/i.test(locale);
}
