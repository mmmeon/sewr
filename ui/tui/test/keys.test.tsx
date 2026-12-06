// The keys every page shares: the pending-changes bar's and the shell's
// letters are theirs alone. Ink hands every key to every listener, so a
// page's own key on one of them would do both (an a on Graphs applying
// the staged changes too): every page's keys, read from the source.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import { BAR_KEYS, SHELL_KEYS } from '../src/keys.ts';
import { splitKeys } from '../src/stdin.ts';

const src = new URL('../src/', import.meta.url);
// the files that own those letters
const OWNERS = new Set(['changes.tsx', 'shell.tsx']);

// a key compared to a letter: input === 'x' (or !==), case 'x':, either quotes
const KEY_TEST = /(?:input [!=]== |case )(['"])(.)\1/g;
// a chord (Ctrl-A in a field) is a field's, not a letter's: the comparison
// right after key.ctrl && (or key.meta &&), others it's or'd with too
const chordBefore = (before: string) => /key\.(ctrl|meta) && \(?(?:input [!=]== (['"]).\2 \|\| )*$/.test(before);

test('the scan: a chord\'s letter is skipped, the rest of its line isn\'t', () => {
	const hits = (line: string) => [...line.matchAll(KEY_TEST)].filter(m => !chordBefore(line.slice(0, m.index))).map(m => m[2]);
	assert.deepEqual(hits("if (key.ctrl && input === 'a') x(); else if (input === 'c') y();"), ['c']);
	assert.deepEqual(hits("if (sug && key.ctrl && (input === 'n' || input === 'p')) z();"), []);
	assert.deepEqual(hits('case "u": case \'o\':'), ['u', 'o']);
});

test('no page takes a letter of the bar or the shell', () => {
	const taken = new Map<string, string>([...Object.entries(BAR_KEYS).map(([k, c]) => [c, `the bar's ${k}`] as const),
		...Object.entries(SHELL_KEYS).map(([k, c]) => [c, `the shell's ${k}`] as const)]);
	assert.equal(taken.size, Object.keys(BAR_KEYS).length + Object.keys(SHELL_KEYS).length, 'each letter once');
	const clashes: string[] = [];
	let seen = 0;
	for (const file of readdirSync(src)) {
		if (!/\.tsx?$/.test(file) || OWNERS.has(file)) continue;
		readFileSync(new URL(file, src), 'utf8').split('\n').forEach((line, i) => {
			for (const m of line.matchAll(KEY_TEST)) {
				seen++;
				if (chordBefore(line.slice(0, m.index))) continue;
				const by = taken.get(m[2]);
				if (by) clashes.push(`${file}:${i + 1}: ${m[2]} is ${by}`);
			}
		});
	}
	assert.ok(seen > 10, 'the pages\' keys found');
	assert.deepEqual(clashes, []);
});

test('one read of the terminal as its keys and text: sequences whole, control keys alone, a paste one', () => {
	assert.deepEqual(splitKeys('\r\x15abc'), ['\r', '\x15', 'abc']);
	assert.deepEqual(splitKeys('\x1b[A\x1b[1;5Cx\x1bOP\x1b[[A\x1b[2$'), ['\x1b[A', '\x1b[1;5C', 'x', '\x1bOP', '\x1b[[A', '\x1b[2$']);
	// Alt with a key; Alt with an arrow; Escape at the end, kept for Ink to wait on
	assert.deepEqual(splitKeys('\x1bx\x1b\x1b[Bq\x1b'), ['\x1bx', '\x1b\x1b[B', 'q', '\x1b']);
	// a bracketed paste whole, newlines and all; one not ended yet, the rest of the read
	assert.deepEqual(splitKeys('\x1b[200~a\rb\x1b[201~\r'), ['\x1b[200~a\rb\x1b[201~', '\r']);
	assert.deepEqual(splitKeys('\x1b[200~a\x03b'), ['\x1b[200~a\x03b']);
	// a paste sent as keys: its line breaks stay in it (a y with its newline isn't y)
	assert.deepEqual(splitKeys('abc\rdef\x1b[D'), ['abc\rdef', '\x1b[D']);
	assert.deepEqual(splitKeys('a\nb\r'), ['a\nb\r']);
	assert.deepEqual(splitKeys('y\r'), ['y\r']);
	// text, then one Enter at its end: the text, then Enter
	assert.deepEqual(splitKeys('my router\r'), ['my router', '\r']);
	assert.deepEqual(splitKeys('my router\r\n'), ['my router', '\r']);
	// Tab a key of its own
	assert.deepEqual(splitKeys('ab\tc'), ['ab', '\t', 'c']);
	// Escape then a control key: Esc, then Ctrl-C (not Alt-Ctrl-C)
	assert.deepEqual(splitKeys('\x1b\x03'), ['\x1b', '\x03']);
	assert.deepEqual(splitKeys('\x1b\r'), ['\x1b', '\r']);
	// a CSI cut short by a byte outside it: what came of it, then the rest
	assert.deepEqual(splitKeys('\x1b[1\x03'), ['\x1b[1', '\x03']);
	assert.deepEqual(splitKeys('\x1b[1ä'), ['\x1b[1', 'ä']);
	// Ctrl-C and Backspace alone, wherever they are
	assert.deepEqual(splitKeys('ab\x7f\x7f\x03'), ['ab', '\x7f', '\x7f', '\x03']);
	assert.deepEqual(splitKeys('\r\r'), ['\r', '\r']);
});

test('keys as what they stand for: vim\'s, a held gg, typing untouched, a file\'s overrides', async () => {
	const { buildKeymap, KeyMapper, NAMED } = await import('../src/keymap.ts');
	const run = (map: ReturnType<typeof buildKeymap>, pieces: string[], typing = false, flushAtEnd = true) => {
		const m = new KeyMapper(map);
		const out: unknown[] = [];
		for (const p of pieces) {
			m.feed(p, typing);
			for (let x; (x = m.take()) !== undefined;) out.push(x);
		}
		if (flushAtEnd) m.flush();
		for (let x; (x = m.take()) !== undefined;) out.push(x);
		return out;
	};
	const vim = buildKeymap({ vim: true });
	assert.deepEqual(run(vim, ['j', 'k', 'h', 'l', 'G']), [NAMED.down, NAMED.up, NAMED.left, NAMED.right, NAMED.end]);
	// a run of keys typed ahead, one by one
	assert.deepEqual(run(vim, ['jjx']), [NAMED.down, NAMED.down, 'x']);
	// gg: Home; a g alone (the wait over) or before another key: g
	assert.deepEqual(run(vim, ['g', 'g']), [NAMED.home]);
	assert.deepEqual(run(vim, ['g']), ['g']);
	assert.deepEqual(run(vim, ['g', 'j']), ['g', NAMED.down]);
	assert.deepEqual(run(vim, ['g', '\r']), ['g', '\r']);
	// typing: keys are themselves
	assert.deepEqual(run(vim, ['j', 'gg'], true), ['j', 'gg']);
	// none without vim; a file's own, a default taken away, a letter for a letter
	assert.deepEqual(run(buildKeymap({ vim: false }), ['j']), ['j']);
	assert.deepEqual(run(buildKeymap({ vim: true, keys: { down: ['J'], pagedown: ['f'], q: ['w'], home: [] } }), ['j', 'J', 'f', 'w', 'k', 'g', 'g']),
		['j', NAMED.down, NAMED.pagedown, 'q', NAMED.up, 'g', 'g']);
	assert.throws(() => buildKeymap({ vim: false, keys: { sideways: ['x'] } }), /an action is one of/);
	assert.throws(() => buildKeymap({ vim: true, keys: { pagedown: ['j'] } }), /"j" is both down's and pagedown's/);
	// go-tos: g and a key to a page; g then a key that's none, both as they are
	assert.deepEqual(run(vim, ['g', 'i', 'g', 'f', 'g', ',']), [{ goto: '/interfaces' }, { goto: '/firewall' }, { goto: '/settings' }]);
	assert.deepEqual(run(vim, ['g', 'x']), ['g', 'x']);
	const mine = buildKeymap({ vim: true, goto: { overview: ['gO'], 'wireless/scan': ['gS'], firewall: [] } });
	// (a page given keys has them in place of vim's: go is gone)
	assert.deepEqual(run(mine, ['g', 'O', 'g', 'S', 'g', 'f', 'g', 'o', 'g', 'i']), [{ goto: '/' }, { goto: '/wireless/scan' }, 'g', 'f', 'g', 'o', { goto: '/interfaces' }]);
	const { gotoKeysOf } = await import('../src/keymap.ts');
	assert.deepEqual(gotoKeysOf(mine, '/'), ['gO']);
	assert.throws(() => buildKeymap({ vim: true, goto: { dhcp: ['j'] } }), /"j" is both down's and goto \/dhcp's/);
	assert.equal(buildKeymap({ vim: false }).size, 0);

	// the file: TOML's part of it
	const { parseKeysFile } = await import('../src/keymap.ts');
	assert.deepEqual(parseKeysFile('# mine\nvim = false\n\n[keys]\ndown = ["j", \'J\',]  # both\nhome = []\n"/" = "s"\n'),
		{ vim: false, keys: { down: ['j', 'J'], home: [], '/': ['s'] }, goto: {} });
	assert.deepEqual(parseKeysFile('[goto]\ninterfaces = "gi"\n"wireless/scan" = ["gS", "gW"]\nfirewall = []').goto,
		{ interfaces: ['gi'], 'wireless/scan': ['gS', 'gW'], firewall: [] });
	assert.throws(() => parseKeysFile('[keys]\ndown = j'), /line 2: down: a value is in quotes/);
	assert.throws(() => parseKeysFile('[keys]\ndown = ["j" "J"]'), /line 2: down: a list is of keys/);
	assert.throws(() => parseKeysFile('down = "j"'), /line 1: down: only vim goes above \[keys\] and \[goto\]/);
	assert.throws(() => parseKeysFile('[other]'), /the tables are \[keys\] and \[goto\]/);
	assert.throws(() => parseKeysFile('[keys]\nup = "k"\nup = "K"'), /line 3: up twice/);
});

test('a list\'s rows keep keys of their own: one two sections share made unique, not left to React', async () => {
	const { uniqueKeys } = await import('../src/cursor.tsx');
	assert.deepEqual(uniqueKeys(['a', 'up-h', 'b', 'up-h', 'up-h']), ['a', 'up-h', 'b', 'up-h#2', 'up-h#3']);
});
