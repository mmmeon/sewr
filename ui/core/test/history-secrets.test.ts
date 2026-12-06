// What History shows of a package's secret fields: every menu page a
// definition makes marks its secret fields, the ones left out too (hidden
// by a guard, a title a built-in page has); a list with a definition the
// client refused, a file the router skipped or refused ext.d, or a
// contribution it couldn't read, can't say which fields are secret: every
// value masked. settleSecrets in order: a later answer wins.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey, Ubus } from '../src/client.ts';
import { extGuardsNeeds, extListNeeds } from '../src/access.ts';
import { isSecretOption } from '../src/change-text.ts';
import { loadExtList } from '../src/views/ext-list.ts';
import { HistoryPage } from '../src/views/history.ts';
import { v2 } from './ext-helpers.ts';
import { uciRouter } from './router.ts';

const page = (id: string, extra: object = {}) => v2({
	id, title: id, blocks: [{ type: 'form' }], guards: { gone: { file: '/usr/bin/gone' } },
	form: { config: id, sections: [{ title: 'S', type: 'service', fields: [{ option: 'name', label: 'N', type: 'text' }, { option: 'token', label: 'T', type: 'text', secret: true }] }] },
	...extra,
});
const hidden = (id: string) => {
	const p = page(id) as { contribute: object[] };
	return { ...p, contribute: [{ ...p.contribute[0], when: ['gone'] }] };
};
const startup = new Map([...extListNeeds, ...extGuardsNeeds].map(c => [accessKey(c), true]));
function router() {
	const r = uciRouter(Date.now, {});
	r.override = c => (c.object === 'sewr-ext' && c.method === 'guards' ? { result: [0, { guards: [false] }] }
		: c.object === 'session' && c.method === 'access' ? { result: [0, { access: true }] } : undefined);
	return r;
}
const record = (config: string) => ({
	records: [{ id: `00000001-${'a'.repeat(32)}`, time: 1, changes: [{ config, op: 'changed', section: 'main', type: 'service', anonymous: false, options: { token: ['old-secret', 'new-secret'] } }] }],
	keep: { records: 20, bytes: 65536 },
});

test('a package page left out (hidden by its guard, or its title a built-in page\'s) still marks its secret fields', async () => {
	const r = router();
	const reply = { files: [
		{ name: 'gdemo1.json', text: JSON.stringify(hidden('gdemo1')) },
		{ name: 'tdemo1.json', text: JSON.stringify(page('tdemo1', { title: 'System' })) },
		{ name: 'okdemo1.json', text: JSON.stringify(page('okdemo1')) },
	] };
	const l = await loadExtList(r.ubus, reply, startup, { reserved: ['System'], newer: 'newer' });
	assert.deepEqual(l.pages.map(p => p.path), ['/p/okdemo1']);
	for (const id of ['gdemo1', 'tdemo1', 'okdemo1']) assert.equal(isSecretOption(id, 'token'), true, id);
	r.history = record('gdemo1');
	const hp = new HistoryPage(r.ubus);
	await hp.load();
	await hp.settleSecrets(l, new Map());
	assert.equal(hp.state.secrets, 'known');
	assert.deepEqual(hp.rows()[0].lines, ['gdemo1.main.token: •••• → ••••']);
});

test('a list with a definition the client refused (a newer format), a file the router skipped, or ext.d refused: every value masked', async () => {
	for (const [what, reply] of [
		['refused', { files: [{ name: 'ndemo2.json', text: JSON.stringify({ ...page('ndemo2'), sewr: 99 }) }, { name: 'okdemo2.json', text: JSON.stringify(page('okdemo2')) }] }],
		['skipped', { files: [{ name: 'okdemo3.json', text: JSON.stringify(page('okdemo3')) }], skipped: ['bad name.json'] }],
		['ext.d refused', { files: [], refused: 'unsafe_dir' }],
	] as const) {
		const r = router();
		const l = await loadExtList(r.ubus, reply, startup, { reserved: [], newer: 'newer' });
		r.history = record('ndemo2');
		const hp = new HistoryPage(r.ubus);
		await hp.load();
		await hp.settleSecrets(l, new Map());
		assert.equal(hp.state.secrets, 'masked', what);
		assert.deepEqual(hp.rows()[0].lines, ['ndemo2.main.token: •••• → ••••'], what);
	}
});

test('settleSecrets in order: a slow answer for an earlier unknown list doesn\'t mask over a later known one', async () => {
	const r = router();
	r.history = record('x');
	let release = () => {};
	const gate = new Promise<void>(res => (release = res));
	const ubus = new Ubus({ url: '/ubus', fetch: async (u: string, init: RequestInit) => {
		if (String(init.body).includes('"sewr-ext","list"')) await gate;
		return r.fetch(u, init);
	} });
	const hp = new HistoryPage(ubus);
	await hp.load();
	// the list unknown: asked of the router (which fails, slowly)
	const first = hp.settleSecrets(null, new Map());
	// then the shell's list comes in
	await hp.settleSecrets({ ext: { definitions: [], refused: [] } } as never, new Map());
	assert.equal(hp.state.secrets, 'known');
	release();
	await first;
	assert.equal(hp.state.secrets, 'known');
});
