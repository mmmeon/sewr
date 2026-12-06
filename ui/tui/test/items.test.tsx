// The engine of the pages with a cursor on its own (items.tsx): rows that
// open, buttons, a text typed into (a paste as one line, submitted as
// typed), a choice picked from a list, cells in columns, scrolling.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Text } from 'ink';
import { useState } from 'react';
import stringWidth from 'string-width';
import { type Entry, ItemsView } from '../src/items.tsx';
import { KEY, terminal } from './terminal.ts';

function Page({ done }: { done: string[] }) {
	const [text, setText] = useState('');
	const [tool, setTool] = useState('a');
	const entries: Entry[] = [
		{ key: 'h', heading: 'Things' },
		...Array.from({ length: 20 }, (_, i): Entry => ({
			key: `r${i}`,
			row: { line: on => <Text>{on ? '*' : ''}row {i}</Text>, lines: [<Text>about row {i}</Text>], actions: [{ label: `Do ${i}`, run: () => done.push(`do ${i}`) }] },
		})),
		{ key: 'tool', field: { field: { option: 'tool', label: 'Tool', type: 'select', choices: [['a', 'Alpha'], ['b', 'Beta']] }, value: tool, set: v => setTool(String(v)), unset: false } },
		{ key: 'text', field: { field: { option: 'text', label: 'Target', type: 'text', placeholder: 'a host' }, value: text, set: v => setText(String(v)), submit: v => done.push(`run ${v}`) } },
		{ key: 'go', action: { label: 'Run', run: () => done.push('run') } },
	];
	return <ItemsView entries={entries} width={80} height={14} keys="x page key" />;
}

test('ItemsView: rows open with Enter and their buttons run; scrolling; a choice picked; a text typed and pasted, submitted as typed', async () => {
	const done: string[] = [];
	const t = terminal(<Page done={done} />, { columns: 80, rows: 30 });
	try {
		let f = await t.until(/› ▸ \*row 0/);
		assert.match(f, /↓ \d+ more/);
		assert.match(f, /↑\/↓ move · enter open · x page key/);
		await t.press(KEY.enter);
		f = await t.until('about row 0');
		await t.press(KEY.down, KEY.enter);
		assert.deepEqual(done, ['do 0']);
		// to the end: the choice, the text, the button
		for (let i = 0; i < 25; i++) await t.press(KEY.down);
		f = await t.until(/› \[ Run \]/);
		assert.match(f, /↑ \d+ more/);
		await t.press(KEY.up, KEY.up, KEY.enter);
		await t.until('type to filter');
		await t.type('bet');
		await t.press(KEY.enter);
		await t.until(/Tool\s+Beta/);
		await t.press(KEY.down, KEY.enter);
		await t.type('ho');
		await t.press('\x1b[200~st.example\n\x1b[201~');
		await t.until(/Target\s+host\.example/);
		// Enter, before the paste is drawn: what was typed
		await t.burst('x', KEY.enter);
		await t.until(/enter change/);
		assert.deepEqual(done, ['do 0', 'run host.examplex']);
	} finally {
		t.unmount();
	}
});

function Removing() {
	const [rows, setRows] = useState(['a', 'b', 'c']);
	const entries: Entry[] = rows.map(r => ({
		key: r, row: { columns: [{ text: r, width: 4 }, { text: `${r}${r}`, dim: true }], actions: [{ label: `Remove ${r}`, run: () => setRows(l => l.filter(x => x !== r)) }] },
	}));
	return <ItemsView entries={entries} width={60} height={12} />;
}

test('ItemsView: Space does what Enter does on a page\'s own line (a lease made static)', async () => {
	const done: string[] = [];
	const entries: Entry[] = [{ key: 'lease', node: on => <Text>{on ? '›' : ' '} a lease</Text>, enter: () => done.push('static') }];
	const t = terminal(<ItemsView entries={entries} width={60} height={10} />, { columns: 60, rows: 20 });
	try {
		await t.until('› a lease');
		await t.press(KEY.space);
		await t.until(() => done.length === 1);
	} finally {
		t.unmount();
	}
});

test('ItemsView: cells in columns; the cursor\'s line gone, it stays at its place (the next line), not the top', async () => {
	const t = terminal(<Removing />, { columns: 60, rows: 20 });
	try {
		await t.until(/› ▸ a\s+aa/);
		await t.press(KEY.down, KEY.enter, KEY.down, KEY.enter);
		await t.until(f => !f.includes(' bb'));
		assert.match(t.frame(), /› ▸ c\s+cc/);
	} finally {
		t.unmount();
	}
});

function Long() {
	const [text, setText] = useState('');
	const entries: Entry[] = [{ key: 'key', field: { field: { option: 'key', label: 'Key', type: 'text' }, value: text, set: v => setText(String(v)) } }];
	return <ItemsView entries={entries} width={50} height={10} />;
}

test('ItemsView: a text longer than its line scrolls to keep the cursor in view, a … where it\'s cut', async () => {
	const t = terminal(<Long />, { columns: 50, rows: 20 });
	const line = () => t.frame().split('\n').find(l => l.includes('Key'))!;
	try {
		await t.until('› Key');
		await t.press(KEY.enter, `\x1b[200~ssh-ed25519 ${'A'.repeat(60)}${'B'.repeat(60)} me@laptop\x1b[201~`);
		// the end, where the cursor is
		await t.until('me@laptop');
		assert.match(line(), /Key\s+…B+ me@laptop$/);
		assert.ok(line().length <= 50);
		// Home: the start
		await t.press('\x1b[H');
		await t.until(/Key\s+ssh-ed25519 A+…$/m);
		assert.ok(line().length <= 50);
		// back to the end, then left past where the view begins: the cursor stays in view
		await t.press('\x1b[F', ...Array(60).fill(KEY.left));
		await t.until(/Key\s+…B+…$/m);
		assert.ok(line().length <= 50);
	} finally {
		t.unmount();
	}
});

test('ItemsView: a scrolled text\'s view stays where it is while the cursor moves inside it, as a line editor\'s does', async () => {
	const t = terminal(<Long />, { columns: 50, rows: 20 });
	const view = () => t.frame().split('\n').find(l => l.includes('Key'))!.replace(/^.*Key\s+/, '').trimEnd();
	const shows = (want: string) => t.until(() => view() === want);
	try {
		await t.until('› Key');
		await t.press(KEY.enter, '\x1b[200~abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789\x1b[201~');
		// the end: the cursor past the last character
		await shows('…BCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
		// left inside the view: it stays
		await t.press(...Array(10).fill(KEY.left));
		await shows('…BCDEFGHIJKLMNOPQRSTUVWXYZ0123456789');
		// left past its start: it starts at the cursor
		await t.press(...Array(30).fill(KEY.left));
		await shows('…wxyzABCDEFGHIJKLMNOPQRSTUVWXYZ01234…');
		// right inside it again: it stays
		await t.press(...Array(5).fill(KEY.right));
		await shows('…wxyzABCDEFGHIJKLMNOPQRSTUVWXYZ01234…');
		// right past its end: it ends at the cursor
		await t.press(...Array(32).fill(KEY.right));
		await shows('…zABCDEFGHIJKLMNOPQRSTUVWXYZ01234567…');
		// characters deleted near the end: the view fills up from before
		await t.press('\x1b[F', ...Array(10).fill(KEY.left), ...Array(5).fill(KEY.backspace));
		await shows('…wxyzABCDEFGHIJKLMNOPQRSTU0123456789');
		// a text that fits again: from its start
		await t.press('\x15');
		await t.type('short');
		await shows('short');
	} finally {
		t.unmount();
	}
});

test('ItemsView: the fields\' values line up past labels by the columns those take: wide characters two', async () => {
	const field = (key: string, label: string, value: string, required = false): Entry =>
		({ key, field: { field: { option: key, label, type: 'text', required }, value, set: () => {} } });
	const entries = [field('a', '路由器的主机名称', 'alpha'), field('b', 'Zone', 'beta'), field('c', '名称', 'gamma', true)];
	const t = terminal(<ItemsView entries={entries} width={60} height={10} />, { columns: 60, rows: 20 });
	try {
		const f = await t.until('gamma');
		const at = (v: string) => {
			const l = f.split('\n').find(l => l.includes(v))!;
			return stringWidth(l.slice(0, l.indexOf(v)));
		};
		assert.equal(at('alpha'), at('beta'));
		assert.equal(at('gamma'), at('beta'));
	} finally {
		t.unmount();
	}
});

test('ItemsView: a label longer than the labels\' column is cut, its * kept, and its value lines up with the others\'', async () => {
	const field = (key: string, label: string, value: string, required = false): Entry =>
		({ key, field: { field: { option: key, label, type: 'text', required }, value, set: () => {} } });
	const entries = [field('a', 'Zone', 'alpha'), field('b', 'A label much longer than the column it gets', 'beta', true)];
	const t = terminal(<ItemsView entries={entries} width={60} height={10} />, { columns: 60, rows: 20 });
	try {
		const f = await t.until('beta');
		const at = (v: string) => {
			const l = f.split('\n').find(l => l.includes(v))!;
			return stringWidth(l.slice(0, l.indexOf(v)));
		};
		assert.equal(at('beta'), at('alpha'));
		assert.match(f, /A label much longer than the… \*\s+beta/);
	} finally {
		t.unmount();
	}
});

test('ItemsView: a choice\'s list at a small height stays within the frame, the cursor\'s line kept', async () => {
	const choices: [string, string][] = Array.from({ length: 12 }, (_, i) => [`c${i}`, `Choice ${i}`]);
	const entries: Entry[] = [
		{ key: 'h', heading: 'Things' },
		{ key: 'one', row: { line: () => <Text>row one</Text> } },
		{ key: 'tool', field: { field: { option: 'tool', label: 'Tool', type: 'select', choices }, value: 'c0', set: () => {}, unset: false } },
		{ key: 'go', action: { label: 'Run', run: () => {} } },
	];
	for (const height of [6, 8, 10]) {
		const t = terminal(<ItemsView entries={entries} width={60} height={height} keys="x page key" />, { columns: 60, rows: 30 });
		try {
			await t.until(/Tool\s+Choice 0/);
			await t.press(KEY.down, KEY.enter);
			const f = await t.until('type to filter');
			const lines = f.replace(/\n+$/, '').split('\n');
			assert.ok(lines.length <= height, `height ${height}: ${lines.length} lines\n${f}`);
			assert.match(f, /Tool\s+Choice 0/);
		} finally {
			t.unmount();
		}
	}
});
