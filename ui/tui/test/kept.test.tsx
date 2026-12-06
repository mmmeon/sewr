// A window of polls kept in the client in the terminal
// (core/test/fixtures/kept.json): a kept chart and a rate tile say
// they've nothing yet at first, then draw from the polls (r asks again);
// a card's tile on the Overview the same.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey, extGuardsNeeds, extListNeeds, type ExtShared, NOTHING_KEPT_YET, pluginPageChecks, type PluginPage } from '@sewr/core';
import { menuPage } from '../../core/test/ext-helpers.ts';
import { router } from '../../core/test/router.ts';
import { Keys } from '../src/keys.ts';
import { views } from '../src/pages.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const TEXT = readFileSync(new URL('../../core/test/fixtures/kept.json', import.meta.url), 'utf8');

// counters that grow by step each time they're asked
function counting(step: number) {
	let n = 0;
	return {
		'kept-sewr.get_counters': () => ({ result: [0, { interfaces: [{ ifname: 'wan', rx_bytes: (n += step) }] }] }),
		'kept-sewr.get_wan': () => ({ result: [0, { rx_bytes: n }] }),
		'kept-sewr.get_queue': { result: [0, { length: 4 }] },
	};
}

function draw(page: PluginPage, r: ReturnType<typeof router>) {
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
	return terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
			<PluginPageView {...viewProps(r.ubus, { width: 98, height: 60 })} page={page} answers={answers} />
		</Keys.Provider>,
		{ columns: 100, rows: 62 },
	);
}

test('the page: nothing yet at first, said so; drawn from the next poll on', async () => {
	const r = router(counting(100000));
	const t = draw(menuPage('kept.json', TEXT), r);
	try {
		let f = await t.until('Received');
		f = await t.until(NOTHING_KEPT_YET());
		// the rate tile: none yet
		assert.match(f, /WAN in\s+–/);
		await new Promise(res => setTimeout(res, 2600)); // (a refresh within half a poll of the last adds no sample)
		await t.press('r');
		f = await t.until(/WAN in\s+\d[\d.]* [kMG]?bit\/s/);
		// the queue's value, drawn as a line (braille) from its first poll
		assert.ok(!f.split('\n').some(l => l.includes(NOTHING_KEPT_YET())), f);
		assert.match(f, /[\u2801-\u28ff]/);
	} finally {
		t.unmount();
	}
});

const ext = (): ExtShared => ({ list: null, files: new Map(), access: new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true])), newer: 'a newer sewr terminal is needed for it' });

test('a card: its rate tile on the Overview, from the Overview\'s polls', async () => {
	const r = router({
		'sewr-ext.list': { result: [0, { files: [{ name: 'kept.json', key: '1', text: TEXT }], version: 'dev' }] },
		'sewr-ext.guards': (p: { guards: unknown[] }) => ({ result: [0, { answers: p.guards.map(() => true) }] }),
		'session.access': { result: [0, { access: true }] },
		...counting(5000),
	});
	const View = views['/'];
	const t = terminal(<View {...viewProps(r.ubus, { width: 108, height: 52, ext: ext() })} />, { columns: 110, rows: 60 });
	try {
		let f = await t.until(/WAN in\s+–/);
		await new Promise(res => setTimeout(res, 2600)); // (a refresh within half a poll of the last adds no sample)
		await t.press('r');
		f = await t.until(/WAN in\s+\d[\d.]* [kMG]?bit\/s/);
		assert.match(f, /WAN/);
	} finally {
		t.unmount();
	}
});
