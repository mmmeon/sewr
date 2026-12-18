// Values and buttons per row, choices from a source and checks across
// fields in the terminal (core/test/fixtures/perrow.json): a table's values
// asked per row as columns after its own, a row's button in its opened row,
// asked first and said there; a list's saved row with its values after its
// summary and its button; an input's choices from a source.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey, pluginPageChecks, type PluginPage } from '@sewr/core';
import { menuPage } from '../../core/test/ext-helpers.ts';
import { uciRouter } from '../../core/test/router.ts';
import { Keys, type Question } from '../src/keys.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { KEY, styled, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const TEXT = readFileSync(new URL('../../core/test/fixtures/perrow.json', import.meta.url), 'utf8');

function routerWith(calls: string[]) {
	const u = uciRouter(Date.now, { perrow: [{ '.name': 'one', '.type': 'item', '.anonymous': false, kind: 'a', every: '10' }] });
	const plugin: Record<string, (q: any) => object> = {
		get_periods: () => ({ result: [0, { periods: [{ period: '2026-10-01', title: 'October' }] }] }),
		get_links: () => ({ result: [0, { links: [{ name: 'wan', bytes: 1000 }, { name: 'lan', bytes: 2000 }] }] }),
		get_link: q => (q.name === 'lan' ? { result: [4] } : { result: [0, { state: 'up', rx: 2048, tx: 1024 }] }),
		reset_link: q => (calls.push(`reset ${q.name}`), { result: [0, { code: 0 }] }),
		get_item: q => ({ result: [0, { seen: `${q.item}/${q.kind}` }] }),
		kick_item: q => (calls.push(`kick ${q.item}`), { result: [0, { code: 3 }] }),
	};
	u.override = c => (c.object === 'perrow-sewr' ? plugin[c.method]?.(c.params) : c.object === 'file' ? { result: [0, { entries: [] }] } : undefined);
	return u;
}

function draw(page: PluginPage, r: ReturnType<typeof uciRouter>, ask: (q: Question) => void) {
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
	return terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: q => (ask(q), () => {}) }}>
			<PluginPageView {...viewProps(r.ubus, { width: 118, height: 58 })} page={page} answers={answers} />
		</Keys.Provider>,
		{ columns: 120, rows: 60 },
	);
}

test('a table\'s values per row as columns after its own (– where its call failed, said once under it); a row\'s button asked first, said in its row', async () => {
	const calls: string[] = [];
	const asked: Question[] = [];
	const t = draw(menuPage('perrow.json', TEXT), routerWith(calls), q => asked.push(q));
	try {
		// (the page and its form's headings at once, the form's rows once read)
		await t.until(f => f.includes('Up') && f.includes('one · seen'));
		const frame = t.frame();
		assert.match(frame, /Link\s+Bytes\s+State\s+Today/);
		assert.match(frame, /wan\s+1000 B\s+Up\s+↓ 2\.00 KiB/);
		assert.match(frame, /lan\s+1\.95 KiB\s+–/);
		// what failed said once, under the table (red), not in each row
		assert.equal(frame.match(/State, Today: Can't load this: /g)?.length, 1);
		// the input's choices: its own, then what the source lists
		assert.match(frame, /Period/);
		// to wan's row, open it, press Reset: asked first
		await t.press(KEY.down, KEY.enter);
		await t.until('[ Reset ]');
		await t.press(KEY.down);
		await t.press(KEY.enter);
		await t.until(() => asked.length === 1);
		assert.match(asked[0].text, /Reset this link's counts\?/);
		asked[0].onYes();
		await t.until('Reset.');
		assert.deepEqual(calls, ['reset wan']);
	} finally {
		t.unmount();
	}
});

test('a list\'s saved row: its values after its summary, its button in it, what it said', async () => {
	const calls: string[] = [];
	const t = draw(menuPage('perrow.json', TEXT), routerWith(calls), () => {});
	try {
		await t.until('seen one/a');
		assert.match(t.frame(), /one.*seen one\/a/);
	} finally {
		t.unmount();
	}
});

test('a list\'s row button missing what it needs: why said once under the form', async () => {
	const x = JSON.parse(TEXT);
	x.actions.kick = { ...x.actions.kick, needs: ['kinds'], unavailable: 'No kinds to kick yet.' };
	const t = draw(menuPage('perrow.json', JSON.stringify(x)), routerWith([]), () => {});
	try {
		const f = await t.until('No kinds to kick yet.');
		assert.equal(f.match(/No kinds to kick yet\./g)?.length, 1, f);
		assert.ok(f.indexOf('No kinds to kick yet.') > f.indexOf('seen one/a'), f);
	} finally {
		t.unmount();
	}
});

test('a row\'s buttons held off by a value their types mark int (pid "abc"): why said once for the row, the buttons drawn dim', () => styled(async () => {
	const def = JSON.stringify({
		sewr: 2, id: 'perrow',
		sources: { procs: { object: 'perrow-sewr', method: 'get_procs', parse: { as: 'json', path: ['procs'] } } },
		actions: Object.fromEntries(['End', 'Kill'].map(label => [label.toLowerCase(), { label, call: { object: 'perrow-sewr', method: 'kill', params: { pid: { row: 'pid' } }, types: { pid: 'int' } } }])),
		contribute: [{ slot: 'menu', title: 'Per row', blocks: [{ type: 'table', source: 'procs', columns: [{ label: 'PID', field: 'pid' }, { label: 'Name', field: 'name' }], rowActions: ['end', 'kill'] }] }],
	});
	const r = routerWith([]);
	r.override = c => (c.method === 'get_procs' ? { result: [0, { procs: [{ pid: 'abc', name: 'weird' }] }] } : undefined);
	const t = draw(menuPage('perrow.json', def), r, () => {});
	try {
		await t.until('weird');
		await t.press(KEY.down, KEY.enter);
		const f = await t.until('[ Kill ]');
		assert.equal(f.match(/pid “abc” isn't a whole number/g)?.length, 1, f);
		assert.match(t.raw(), /\x1b\[2m\[ End \]/);
		assert.match(t.raw(), /\x1b\[2m\[ Kill \]/);
	} finally {
		t.unmount();
	}
}));
