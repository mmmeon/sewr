// A table's filter and sort in the terminal (core/test/fixtures/tables.json):
// the filter a text field over the table, the least a choice, S sorting
// the table the cursor is in (else the first that sorts) by its next
// column, D the other way, the sort marked in the headings.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey, pluginPageChecks, type PluginPage } from '@sewr/core';
import { uciRouter } from '../../core/test/router.ts';
import { menuPage } from '../../core/test/ext-helpers.ts';
import { router } from '../../core/test/router.ts';
import { Keys } from '../src/keys.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { KEY, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const TEXT = readFileSync(new URL('../../core/test/fixtures/tables.json', import.meta.url), 'utf8');

const replies = {
	'tables-sewr.get_log': { result: [0, { lines: [
		{ level: 'debug', msg: 'started' }, { level: 'err', msg: 'disk full' }, { level: 'info', msg: 'link up' }, { level: 'warn', msg: 'Link flapping' },
	] }] },
	'tables-sewr.get_hosts': { result: [0, { hosts: [{ name: 'printer', bytes: '200' }, { name: 'laptop', bytes: '5000' }, { name: 'nas', bytes: '30' }] }] },
	'tables-sewr.get_host': (p: { name: string }) => ({ result: [0, { seen: `at ${p.name}` }] }),
	'tables-sewr.get_flows': { result: [0, { flows: [
		{ host: 'tablet', port: '443', proto: 'tcp', sent: '1000', rate: '8' },
		{ host: 'tv', port: '53', proto: 'udp', sent: '50', rate: '2' },
		{ host: 'tablet', port: '80', proto: 'tcp', sent: '3000', rate: '8' },
	] }] },
	'tables-sewr.get_flow': (p: { port: string }) => ({ result: [0, { app: `app ${p.port}` }] }),
};

function draw(page: PluginPage) {
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
	return terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
			<PluginPageView {...viewProps(router(replies).ubus, { width: 98, height: 48 })} page={page} answers={answers} />
		</Keys.Provider>,
		{ columns: 100, rows: 50 },
	);
}

test('a table: the filter typed, the least chosen, what\'s left out said', async () => {
	const t = draw(menuPage('tables.json', TEXT));
	try {
		await t.until('Link flapping');
		assert.match(t.frame(), /Filter/);
		assert.match(t.frame(), /Severity\s+All/);
		assert.match(t.frame(), /S sort · D direction/);
		// the cursor on the filter: typed into
		await t.press(KEY.enter);
		await t.type('link');
		await t.press(KEY.enter);
		await t.until('2 of 4 rows');
		assert.ok(!t.frame().includes('disk full'));
		// the least: warnings and worse
		await t.press(KEY.down, KEY.enter);
		await t.type('Warn');
		await t.press(KEY.enter);
		await t.until('1 of 4 rows');
		assert.ok(!t.frame().includes('link up'));
		assert.match(t.frame(), /Link flapping/);
		// nothing left: said, the fields still there
		await t.press(KEY.up, KEY.enter);
		await t.type('zzz');
		await t.press(KEY.enter);
		await t.until('Nothing matches.');
	} finally {
		t.unmount();
	}
});

test('a table\'s sort: the definition\'s first, S the next column (the first table that sorts), D the other way; the values per row follow', async () => {
	const t = draw(menuPage('tables.json', TEXT));
	try {
		await t.until(/Bytes ↓/);
		// largest first, two of three shown
		const order = () => ['laptop', 'printer', 'nas'].map(n => t.frame().indexOf(n));
		let [l, p, n] = order();
		assert.ok(l >= 0 && p > l && n < 0, t.frame());
		// S: after the last column, as listed
		await t.press('S');
		await t.until(/Name\s+Bytes\s+Seen/);
		[l, p, n] = order();
		assert.ok(p >= 0 && l > p && n < 0, t.frame());
		await t.press('S');
		await t.until(/Name ↑/);
		[l, p, n] = order();
		assert.ok(l >= 0 && n > l && p < 0, t.frame());
		await t.press('D');
		await t.until(/Name ↓/);
		[l, p, n] = order();
		assert.ok(p >= 0 && n > p && l < 0, t.frame());
		// the rows' values: asked for those shown now
		await t.until('at nas');
	} finally {
		t.unmount();
	}
});

test('a table\'s totals per group: grouped at first, the count a column, no values per row; the flag shows the rows', async () => {
	const t = draw(menuPage('tables.json', TEXT));
	try {
		await t.until(/Flows/);
		await t.until('tv');
		const frame = t.frame();
		assert.match(frame, /Per host\s+\[x\]/);
		assert.match(frame, /Host\s+Port\s+Proto\s+Sent ↓\s+Rate\s+Flows/);
		// one tablet row: the port differs (none), the proto the same, two flows
		assert.equal(frame.split('tablet').length - 1, 1, frame);
		assert.match(frame, /tablet\s+–\s+tcp\s+\S+ KiB\s+\S+.*\s2\s*$/m);
		assert.ok(!frame.includes('app '), frame);
		// down to the flag: Enter turns it off, the rows and their values shown
		for (let n = 0; n < 30 && !/›\s+Per host/.test(t.frame()); n++) await t.press(KEY.down);
		await t.press(KEY.enter);
		await t.until(/Per host\s+\[ \]/);
		await t.until('app 443');
		assert.equal(t.frame().split('tablet').length - 1, 2, t.frame());
		assert.ok(!/Rate\s+Flows/.test(t.frame()), t.frame());
	} finally {
		t.unmount();
	}
});

// a page of tabs holding a table (X, and a form where there is one), then another table (Y), both sorting
const sorts = (form: boolean) => JSON.stringify({
	sewr: 2, id: 'sorts',
	sources: {
		xs: { object: 'sorts-sewr', method: 'get_x', parse: { as: 'json', path: ['rows'] } },
		ys: { object: 'sorts-sewr', method: 'get_y', parse: { as: 'json', path: ['rows'] } },
	},
	contribute: [{
		slot: 'menu', title: 'Sorts',
		blocks: [
			{ type: 'tabs', tabs: [{ label: 'A', blocks: [
				{ type: 'table', title: 'X', source: 'xs', columns: [{ label: 'Xn', field: 'name' }], sort: true },
				...(form ? [{ type: 'form' }] : []),
			] }] },
			{ type: 'table', title: 'Y', source: 'ys', columns: [{ label: 'Yn', field: 'name' }], sort: true },
		],
		...(form ? { form: { config: 'sorts', sections: [{ title: 'Main', section: 'main', fields: [{ option: 'name', label: 'Name', type: 'text' }] }] } } : {}),
	}],
});

// the cursor three rows down: past X's, in the form's field where there is one (outside any table), else on Y's first row
for (const form of [true, false]) {
	test(`S and D: ${form ? 'the cursor outside a table: the first table on the page that sorts (X, though tabs come first and a form is on the page)' : 'the cursor in a table: its own (Y)'}`, async () => {
		const page = menuPage('sorts.json', sorts(form));
		const r = uciRouter(Date.now, { sorts: [{ '.name': 'main', '.type': 'sorts', '.anonymous': false, name: 'alice' }] as any });
		r.override = c => (c.method === 'get_x' ? { result: [0, { rows: [{ name: 'cherry' }, { name: 'apple' }, { name: 'banana' }] }] }
			: c.method === 'get_y' ? { result: [0, { rows: [{ name: 'zed' }, { name: 'amy' }] }] } : undefined);
		const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
		const t = terminal(
			<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
				<PluginPageView {...viewProps(r.ubus, { width: 98, height: 48 })} page={page} answers={answers} />
			</Keys.Provider>,
			{ columns: 100, rows: 50 },
		);
		const [mine, other] = form ? ['Xn', 'Yn'] : ['Yn', 'Xn'];
		const rows = form ? ['apple', 'cherry'] : ['amy', 'zed'];
		try {
			await t.until('banana');
			await t.until('zed');
			await t.press(KEY.down, KEY.down, KEY.down);
			const at = () => rows.map(n => t.frame().indexOf(n));
			await t.press('S');
			await t.until(new RegExp(`${mine} ↑`));
			let [first, last] = at();
			assert.ok(first >= 0 && last > first, t.frame());
			assert.ok(!new RegExp(`${other} [↑↓]`).test(t.frame()), t.frame());
			await t.press('D');
			await t.until(new RegExp(`${mine} ↓`));
			[first, last] = at();
			assert.ok(last >= 0 && first > last, t.frame());
			assert.ok(!new RegExp(`${other} [↑↓]`).test(t.frame()), t.frame());
		} finally {
			t.unmount();
		}
	});
}
