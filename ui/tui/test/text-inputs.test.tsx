// A text input in the terminal (core/test/fixtures/inputs.json): a field
// typed as the table's filter is; its source says what it waits for until
// a text that passes has settled, then shows its rows; a wrong text says
// why at the field and isn't asked.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey, pluginPageChecks } from '@sewr/core';
import { menuPage } from '../../core/test/ext-helpers.ts';
import { router } from '../../core/test/router.ts';
import { Keys } from '../src/keys.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { KEY, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const TEXT = readFileSync(new URL('../../core/test/fixtures/inputs.json', import.meta.url), 'utf8');

function draw() {
	const asked: string[] = [];
	const lookup = (p: { name: string }) => {
		asked.push(p.name);
		return { result: [0, { addresses: [{ address: '192.0.2.7', type: 'A' }] }] };
	};
	const page = menuPage('inputs.json', TEXT);
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
	const r = router({
		'inputs-sewr.get_lookup': lookup,
		'inputs-sewr.get_probe': { result: [0, { open: 'yes' }] },
		'inputs-sewr.get_routes': { result: [0, { routes: [{ target: 'default' }] }] },
	});
	const t = terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
			<PluginPageView {...viewProps(r.ubus, { width: 98, height: 40 })} page={page} answers={answers} />
		</Keys.Provider>,
		{ columns: 100, rows: 42 },
	);
	return { t, asked };
}

test('a text input: waits, then the rows for the text typed once it settles; a wrong one says why, unasked', async () => {
	const { t, asked } = draw();
	try {
		await t.until('Type Host to see this.');
		assert.match(t.frame(), /Open\s+yes/);
		assert.match(t.frame(), /e\.g\. example\.net/);
		assert.deepEqual(asked, []);
		// the cursor starts on the field
		await t.press(KEY.enter);
		await t.type('example.net');
		await t.press(KEY.enter);
		await t.until('192.0.2.7');
		assert.deepEqual(asked, ['example.net']);
		assert.ok(!t.frame().includes('Type Host to see'), t.frame());
		// a wrong text: said at the field, not asked, the source waits again
		await t.press(KEY.enter);
		await t.type(' x');
		await t.press(KEY.enter);
		await t.until('Not a host name or IP address');
		await t.until('Type Host to see this.');
		assert.deepEqual(asked, ['example.net']);
	} finally {
		t.unmount();
	}
});

test('a text input: a tile waits as a table does; a text past maxLength says so and sends nothing', async () => {
	const text = JSON.parse(TEXT);
	text.contribute[0].blocks.push({ type: 'tile', source: 'lookup', title: 'First', row: 'first', value: { field: 'address' } });
	text.inputs.host.maxLength = 5;
	const asked: string[] = [];
	const page = menuPage('inputs.json', text);
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
	const r = router({
		'inputs-sewr.get_lookup': (p: { name: string }) => (asked.push(p.name), { result: [0, { addresses: [] }] }),
		'inputs-sewr.get_probe': { result: [0, { open: 'yes' }] },
		'inputs-sewr.get_routes': { result: [0, { routes: [] }] },
	});
	const t = terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
			<PluginPageView {...viewProps(r.ubus, { width: 98, height: 40 })} page={page} answers={answers} />
		</Keys.Provider>,
		{ columns: 100, rows: 42 },
	);
	try {
		await t.until('Type Host to see this.');
		// (the tile's too: not "Loading…" forever)
		assert.equal(t.frame().match(/Type Host to see this\./g)!.length, 2, t.frame());
		await t.press(KEY.enter);
		await t.type('abcdefgh');
		await t.press(KEY.enter);
		await t.until('At most 5 characters');
		assert.deepEqual(asked, []);
	} finally {
		t.unmount();
	}
});
