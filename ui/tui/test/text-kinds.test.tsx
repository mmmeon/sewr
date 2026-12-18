// A definition's kinds of text in the terminal (docs/extensions.md, Kinds
// of text): with the asides hidden, its intro, its help and the asides
// among a text's parts aren't drawn, a text block made an explanation
// takes no line, and what's protected (a warning part, an empty's state,
// a read-only section's note) is drawn whatever the switches.
import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { accessKey, ASIDE_KINDS, pluginPageChecks, setAsides } from '@sewr/core';
import { menuPage } from '../../core/test/ext-helpers.ts';
import { router } from '../../core/test/router.ts';
import { Keys } from '../src/keys.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { terminal } from './terminal.ts';
import { viewProps } from './view.ts';

after(() => setAsides(ASIDE_KINDS));

const k = (text: string, key: string, kind?: string) => ({ text, key, ...(kind ? { kind } : {}) });
const DEF = {
	sewr: 2, id: 'kinds',
	sources: { s: { object: 'kinds-sewr', method: 'status', parse: { as: 'json', path: ['rows'] } } },
	actions: { stop: { label: k('Stop', 'kinds.stop'), call: { object: 'kinds-sewr', method: 'stop' } } },
	contribute: [{
		slot: 'menu', title: k('Kinds', 'kinds.title'), intro: k('An intro that explains.', 'kinds.intro'),
		blocks: [
			{ type: 'text', text: k('A paragraph that explains.', 'kinds.paragraph', 'explain') },
			{ type: 'values', source: 's', items: [{ label: k('Up', 'kinds.up'), field: 'up' }], empty: [k('Nothing counted.', 'kinds.nothing'), k('Start the service.', 'kinds.start', 'advice')] },
			{ type: 'actions', actions: ['stop'], note: [k('Stops the service.', 'kinds.stops'), k('Traffic drops.', 'kinds.drops', 'warning')] },
		],
	}],
};

async function frame(kinds: readonly ('explain' | 'hint' | 'example' | 'advice')[]) {
	setAsides(kinds);
	try {
		// (checked under the switches, as the clients check again when they change)
		const page = menuPage('kinds.json', DEF);
		const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
		const r = router({ 'kinds-sewr.status': { result: [0, { rows: [] }] } });
		const t = terminal(
			<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
				<PluginPageView {...viewProps(r.ubus, { width: 98, height: 30 })} page={page} answers={answers} />
			</Keys.Provider>,
			{ columns: 100, rows: 32 },
		);
		try {
			await t.until('Nothing counted.');
			await t.until('Traffic drops.');
			return t.frame().replace(/\s+/g, ' ');
		} finally {
			t.unmount();
		}
	} finally {
		setAsides(ASIDE_KINDS);
	}
}

test('kinds: every aside shown, each text whole', async () => {
	const f = await frame(ASIDE_KINDS);
	for (const s of ['An intro that explains.', 'A paragraph that explains.', 'Nothing counted. Start the service.', 'Stops the service. Traffic drops.']) assert.ok(f.includes(s), `${s}: ${f}`);
});

test('kinds: asides hidden: the intro, the paragraph and the asides among parts aren\'t drawn; the state and the warning are', async () => {
	const f = await frame([]);
	for (const s of ['An intro that explains.', 'A paragraph that explains.', 'Start the service.', 'Stops the service.']) assert.ok(!f.includes(s), `${s}: ${f}`);
	assert.ok(f.includes('Nothing counted.') && f.includes('Traffic drops.'), f);
	// advice alone shown: only that aside back
	const g = await frame(['advice']);
	assert.ok(g.includes('Nothing counted. Start the service.') && !g.includes('Stops the service.'), g);
});
