// Step 6a's widgets in the terminal, the fixture package's page
// (core/test/fixtures/widgets.json): tabs as a choice, a job's log with
// what isn't plain replaced, a download saved to a typed path only for its
// user, never over a link, asked before replacing; a QR code in block
// characters, a file block's own Save with its text from a local file, a
// form's textarea from a path.
import assert from 'node:assert/strict';
import { lstatSync, mkdtempSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { accessKey, BINARY_MAX, pluginPageChecks, type PluginPage, TEXT_MAX } from '@sewr/core';
import { menuPage } from '../../core/test/ext-helpers.ts';
import { router, uciRouter } from '../../core/test/router.ts';
import { panelFile } from '../src/files.ts';
import { Keys, type Question } from '../src/keys.ts';
import { runPanel } from '../src/action-panel.tsx';
import { views } from '../src/pages.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { KEY, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const TEXT = readFileSync(new URL('../../core/test/fixtures/widgets.json', import.meta.url), 'utf8');

const replies = (more: Record<string, unknown> = {}) => ({
	'widgets-sewr.status': { result: [0, { signal: -67, join: 'WIFI:T:WPA;S:x;;' }] },
	'widgets-sewr.get_job': { result: [0, { job: null }] },
	'widgets-sewr.read_notes': { result: [0, { text: 'first line\nsecond line\n', version: 'v1' }] },
	...more,
});

function draw(page: PluginPage, r: ReturnType<typeof router>, ask: (q: Question) => void = () => {}, size = { columns: 100, rows: 60 }) {
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
	return terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: q => (ask(q), () => {}) }}>
			<PluginPageView {...viewProps(r.ubus, { width: size.columns - 2, height: size.rows - 2 })} page={page} answers={answers} />
		</Keys.Provider>,
		size,
	);
}
const blocksOnly = (blocks: unknown[]) => {
	const d = JSON.parse(TEXT);
	d.contribute[0].blocks = blocks;
	delete d.contribute[0].form;
	return menuPage('widgets.json', d);
};

test('tabs: a choice; what\'s in the tab chosen shows, the others\' not; values with signal and empty', async () => {
	const d = JSON.parse(TEXT);
	d.contribute[0].blocks.pop();
	delete d.contribute[0].form;
	const t = draw(menuPage('widgets.json', d), router(replies()));
	try {
		await t.until('-67 dBm');
		assert.match(t.frame(), /None yet/);
		assert.match(t.frame(), /Job\s+Files\s+Code\s+t\/T tab/); // the first tabs block, on the tab line
		assert.match(t.frame(), /It hasn't run yet\./);
		assert.ok(!t.frame().includes('Notes'));
		await t.press('t');
		await t.until('Notes');
		assert.match(t.frame(), /first line/);
		assert.ok(!t.frame().includes('It hasn\'t run yet.'));
	} finally {
		t.unmount();
	}
});

test('a job\'s log: its last lines, a colour code replaced, not the whole line; nothing reaches the terminal as it came', async () => {
	const output = `${Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n')}\n\u001b[31mred\u001b[0m text\n\u001b]0;owned\u0007end\n`;
	const r = router(replies({ 'widgets-sewr.get_job': { result: [0, { job: { id: 'j', running: false, code: 2, title: 'Job' }, output, offset: 0, next: output.length, size: output.length }] } }));
	const t = draw(blocksOnly([{ type: 'log', source: 'job' }]), r);
	try {
		await t.until('Ended with exit status 2.');
		assert.match(t.frame(), /�\[31mred�\[0m text/);
		assert.match(t.frame(), /… 10 earlier lines/);
		assert.ok(!t.raw().includes('\u001b]0'));
		assert.ok(!t.frame().includes('line 5\n'));
		await t.press(KEY.enter);
		await t.until('line 5');
	} finally {
		t.unmount();
	}
});

test('a download: made on Enter, saved for its user only, never through a link, asked before replacing', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'sewr-widgets-'));
	const to = join(dir, 'out.bin');
	const asked: Question[] = [];
	const r = router(replies({ 'widgets-sewr.get_report': { result: [0, { data: 'AAEC/wA=', name: '../evil' }] } }));
	const t = draw(blocksOnly([{ type: 'download', source: 'export', name: 'x.bin', secret: true }]), r, q => void asked.push(q));
	try {
		await t.until('Download');
		assert.match(t.frame(), /This holds a private key/);
		await t.press(KEY.enter);
		await t.until('Save x.bin');
		await t.press(KEY.down, KEY.enter);
		await t.press(...Array(20).fill(KEY.backspace));
		await t.type(to);
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.until('readable by you only).');
		assert.equal(statSync(to).mode & 0o777, 0o600);
		assert.equal(readFileSync(to).toString('hex'), '000102ff00');
		// saved: let go, as on the web; what's said stays
		await t.until(f => !f.includes('Save x.bin'));
		// again, to the same path: asked first
		await t.press(KEY.up, KEY.enter);
		await t.until('Save x.bin');
		await t.press(KEY.down, KEY.enter);
		await t.press(...Array(20).fill(KEY.backspace));
		await t.type(to);
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await new Promise(res => setTimeout(res, 50));
		assert.match(asked[0]?.text ?? '', /Replace .*out\.bin/);
		// a link: refused, what it leads to left
		const link = join(dir, 'link'), other = join(dir, 'other');
		writeFileSync(other, 'keep');
		symlinkSync(other, link);
		await t.press(KEY.up, KEY.enter);
		await t.press(...Array(120).fill(KEY.backspace));
		await t.type(link);
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.until('is a link to');
		assert.equal(readFileSync(other, 'utf8'), 'keep');
		assert.ok(lstatSync(link).isSymbolicLink());
		// closed: nothing of it kept
		await t.press(KEY.down, KEY.enter);
		await t.until(f => !f.includes('Save x.bin'));
	} finally {
		t.unmount();
	}
});

test('a QR code: block characters, dark on light; a terminal too small says what it needs', async () => {
	const r = router(replies());
	const big = draw(blocksOnly([{ type: 'qr', source: 'state', field: 'join', title: 'Join' }]), r);
	try {
		await big.until('█');
		assert.match(big.frame(), /Join/);
	} finally {
		big.unmount();
	}
	const small = draw(blocksOnly([{ type: 'qr', source: 'state', field: 'join' }]), r, undefined, { columns: 30, rows: 12 });
	try {
		await small.until('too small');
	} finally {
		small.unmount();
	}
});

test('a file block: its text as lines, a local file put in, its own Save with the version; says it writes at once', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'sewr-widgets-'));
	const from = join(dir, 'new.txt');
	writeFileSync(from, 'from disk\r\nsecond\n');
	const calls: { text: string; version: string }[] = [];
	const r = router(replies({ 'widgets-sewr.write_notes': (p: { text: string; version: string }) => (calls.push(p), { result: [0, { version: 'v2' }] }) }));
	const t = draw(blocksOnly([{ type: 'file', read: 'notes', write: 'write', title: 'Notes' }]), r);
	try {
		await t.until('first line');
		assert.match(t.frame(), /Saving writes the file on the router at once/);
		await t.press(KEY.enter);
		await t.type(from);
		await t.press(KEY.enter, KEY.down, KEY.enter);
		await t.until('from disk');
		assert.match(t.frame(), /not saved yet/);
		await t.press(KEY.down, KEY.enter);
		await t.until('Saved on the router.');
		assert.deepEqual(calls, [{ text: 'from disk\nsecond\n', version: 'v1' }]);
	} finally {
		t.unmount();
	}
});

test('a form\'s textarea: a count of lines, never the text; Enter takes a local path, a wrong one is said', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'sewr-widgets-'));
	const from = join(dir, 'm.txt');
	writeFileSync(from, 'one\ntwo\nthree\n');
	const u = uciRouter(Date.now, { widgets: [{ '.name': 'main', '.type': 'main', '.anonymous': false, name: 'x', motd: 'stored\nsecret text\n' }] });
	const d = JSON.parse(TEXT);
	d.contribute[0].blocks = [{ type: 'form' }];
	const page = menuPage('widgets.json', d);
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
	const t = terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
			<PluginPageView {...viewProps(u.ubus, { width: 98, height: 30 })} page={page} answers={answers} />
		</Keys.Provider>,
		{ columns: 100, rows: 40 },
	);
	try {
		await t.until('2 lines');
		assert.ok(!t.frame().includes('secret text'));
		await t.press(KEY.down);
		await t.until(/A local path \(~ for your home directory\) to read in/);
		await t.press(KEY.enter);
		await t.type('/nonexistent/x');
		await t.press(KEY.enter);
		await t.until('There\'s no /nonexistent/x');
		await t.press(KEY.enter);
		await t.type(from);
		await t.press(KEY.enter);
		await t.until('3 lines');
		// not UTF-8: said, nothing taken
		const latin = join(dir, 'l.txt');
		writeFileSync(latin, Buffer.from([0x63, 0xe9, 0x0a]));
		await t.press(KEY.enter);
		await t.type(latin);
		await t.press(KEY.enter);
		await t.until('isn\'t UTF-8');
		assert.match(t.frame(), /3 lines/);
	} finally {
		t.unmount();
	}
});

test('tabs with a form: the form after them, the tab\'s blocks before it; Generate by G, a computed field\'s value', async () => {
	const d = JSON.parse(TEXT);
	d.sources.pub = { object: 'widgets-sewr', method: 'get_public', params: { key: { row: 'name' } }, parse: { as: 'json' } };
	d.actions.gen = { label: 'Generate', reply: 'fill', call: { object: 'widgets-sewr', method: 'gen' } };
	d.contribute[0].form.sections[0].fields = [{ option: 'name', label: 'Key', type: 'text', generate: 'gen' }, { type: 'computed', name: 'pub', label: 'Public', source: 'pub', value: 'value' }];
	const page = menuPage('widgets.json', d);
	const u = uciRouter(Date.now, { widgets: [{ '.name': 'main', '.type': 'main', '.anonymous': false }] });
	u.override = c => {
		if (c.method === 'gen') return { result: [0, { values: { name: 'abc' } }] };
		if (c.method === 'get_public') return { result: [0, { value: `pub-${c.params.key}` }] };
		if (c.method === 'status') return { result: [0, { signal: -50 }] };
		if (c.method === 'get_job') return { result: [0, { job: null }] };
		if (c.method === 'read_notes') return { result: [0, { text: 'n\n' }] };
		return undefined;
	};
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
	const t = terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
			<PluginPageView {...viewProps(u.ubus, { width: 98, height: 38 })} page={page} answers={answers} />
		</Keys.Provider>,
		{ columns: 100, rows: 40 },
	);
	try {
		await t.until('Key');
		assert.match(t.frame(), /It hasn't run yet\./);
		await t.press(KEY.down, KEY.down);
		await t.until('N generate');
		await t.press('N');
		await t.until('pub-abc', 2000);
	} finally {
		t.unmount();
	}
});

test('panelFile: a binary file as base64, at most what fits; a text file\'s bytes must be UTF-8', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'sewr-widgets-'));
	const bin = join(dir, 'b');
	writeFileSync(bin, Buffer.from([0, 1, 0xff]));
	assert.equal(await panelFile(bin, true), 'AAH/');
	await assert.rejects(panelFile(bin), /isn't UTF-8/);
	writeFileSync(bin, Buffer.alloc(BINARY_MAX + 1));
	await assert.rejects(panelFile(bin, true), /larger than 24 KiB/);
	writeFileSync(bin, Buffer.alloc(BINARY_MAX));
	assert.ok((await panelFile(bin, true)).length <= TEXT_MAX);
});

test('Packages\' output in the terminal: a line written over shows its last, a colour code is marked, not the line', async () => {
	const output = 'fetch\r\n10%\r50%\r100%\n\u001b[31mred\n';
	const id = 'a'.repeat(32);
	const r = router({
		'sewr-packages.list': { result: [0, { packages: [], lists: {} }] }, 'sewr-packages.upgradable': { result: [0, { packages: [] }] },
		'sewr-packages.job': { result: [0, { job: { id, action: 'update', started: 1, running: false, code: 0, ended: 2 }, output, offset: 0, next: output.length, size: output.length, now: 3 }] },
	});
	const View = views['/packages'];
	const t = terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
			<View {...viewProps(r.ubus, { width: 98, height: 38 })} />
		</Keys.Provider>,
		{ columns: 100, rows: 40 },
	);
	try {
		await t.until('Updated the package lists');
		for (let i = 0; i < 10 && !t.frame().includes('› [ Output ]'); i++) await t.press(KEY.up);
		await t.press(KEY.enter);
		await t.until('100%');
		assert.ok(!t.frame().includes('10%\n'));
		assert.match(t.frame(), /�\[31mred/);
	} finally {
		t.unmount();
	}
});

test('a panel\'s binary field reads its file as bytes', async () => {
	let binary: boolean | undefined;
	const panels = { view: () => ({ press: 1, said: [] }), type: () => {} } as never;
	const v = { press: 1, action: { reply: 'fill', fields: [{ name: 'c', label: 'C', type: 'textarea', file: true, binary: true }] } } as never;
	await runPanel(panels, 'k', v, { c: '/x' }, async () => {}, () => {}, async (_p, b) => (binary = b, 'AAH/'));
	assert.equal(binary, true);
});

test('Load it again: after a first read that failed, and for a login that may only read', async () => {
	const page = blocksOnly([{ type: 'file', read: 'notes', write: 'write', title: 'Notes' }]);
	for (const writes of [true, false]) {
		let fails = true;
		const r = router(replies({ 'widgets-sewr.read_notes': () => (fails ? { result: [0, { error: 'Not now' }] } : { result: [0, { text: 'back\n', version: 'v1' }] }) }));
		const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), writes || !accessKey(c).includes('write_notes')]));
		const t = terminal(
			<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
				<PluginPageView {...viewProps(r.ubus, { width: 98, height: 38 })} page={page} answers={answers} />
			</Keys.Provider>,
			{ columns: 100, rows: 40 },
		);
		try {
			await t.until('Not now');
			await t.until('Load it again');
			fails = false;
			await t.press(KEY.enter);
			await t.until('back');
			assert.ok(!t.frame().includes('Load it again'));
		} finally {
			t.unmount();
		}
	}
});

test('values: on one line while they fit; once a block needed several, it keeps them as values change', async () => {
	let peer = 'ab';
	const t = draw(blocksOnly([{ type: 'values', source: 'state', items: [{ label: 'Signal', field: 'signal', format: 'signal' }, { label: 'Peer', field: 'peer' }] }]),
		router(replies({ 'widgets-sewr.status': () => ({ result: [0, { signal: -67, peer }] }) })));
	try {
		assert.match(await t.until('-67 dBm'), /Signal -67 dBm · Peer ab/);
		peer = 'long-peer-name '.repeat(8).trim();
		await t.press('r');
		let f = await t.until('long-peer-name');
		assert.doesNotMatch(f, /Signal -67 dBm · /);
		peer = 'ab';
		await t.press('r');
		f = await t.until(g => /Peer\s+ab/.test(g));
		assert.doesNotMatch(f, /Signal -67 dBm · Peer/);
	} finally {
		t.unmount();
	}
});
