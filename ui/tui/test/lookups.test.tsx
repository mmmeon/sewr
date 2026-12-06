// A value looked up from another source in the terminal
// (core/test/fixtures/lookups.json): a values item and a table's columns
// show the name found with the address as their second line; an address
// with none found, or a session that may not read the leases, the
// address as it is; the filter matches the name.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { accessKey, pluginPageChecks, type PluginPage } from '@sewr/core';
import { menuPage } from '../../core/test/ext-helpers.ts';
import { router } from '../../core/test/router.ts';
import { Keys } from '../src/keys.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { KEY, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const TEXT = readFileSync(new URL('../../core/test/fixtures/lookups.json', import.meta.url), 'utf8');

const replies = {
	'lookups-sewr.get_leases': { result: [0, { leases: [{ ip: '192.168.1.10', hostname: 'laptop' }, { ip: '192.168.1.20', hostname: 'phone' }] }] },
	'lookups-sewr.get_flows': { result: [0, { flows: [
		{ src: '192.168.1.10', dst: '1.1.1.1', port: '443', sent: '1000' },
		{ src: '192.168.1.30', dst: '192.168.1.20', port: '53', sent: '50' },
	] }] },
	'lookups-sewr.get_status': { result: [0, { gateway: '192.168.1.20', uplink: 'wan' }] },
};

function draw(page: PluginPage, deny?: string) {
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), c.function !== deny]));
	return terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
			<PluginPageView {...viewProps(router(replies).ubus, { width: 98, height: 48 })} page={page} answers={answers} />
		</Keys.Provider>,
		{ columns: 100, rows: 50 },
	);
}

test('values and a table: the names found, the addresses beside them; none found, the address; the filter matches a name', async () => {
	const t = draw(menuPage('lookups.json', TEXT));
	try {
		await t.until('laptop');
		const frame = t.frame();
		assert.match(frame, /Gateway\s+phone · 192\.168\.1\.20/);
		// the table's cells: the name found, else the address
		assert.match(frame, /laptop\s+1\.1\.1\.1\s+443/);
		assert.match(frame, /192\.168\.1\.30\s+phone\s+53/);
		// the filter: a name
		await t.press(KEY.enter);
		await t.type('phone');
		await t.press(KEY.enter);
		await t.until('1 of 2 rows');
		assert.ok(!t.frame().includes('laptop'), t.frame());
	} finally {
		t.unmount();
	}
});

test('the leases not the session\'s: the addresses as they are, the rest shown', async () => {
	const t = draw(menuPage('lookups.json', TEXT), 'get_leases');
	try {
		await t.until('1.1.1.1');
		const frame = t.frame();
		assert.match(frame, /Gateway\s+192\.168\.1\.20/);
		assert.match(frame, /192\.168\.1\.10\s+1\.1\.1\.1\s+443/);
		assert.ok(!frame.includes('laptop') && !frame.includes('phone'), frame);
	} finally {
		t.unmount();
	}
});
