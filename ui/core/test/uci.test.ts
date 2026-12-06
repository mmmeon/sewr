import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey, allowed, checkAccess, isSessionGone, Ubus, ubusAccess, UbusError, Uci, uciAccess } from '../src/client.ts';
import { uciNeeds } from '../src/access.ts';
import { FormState } from '../src/form-state.ts';
import { describeChange, markSecret } from '../src/change-text.ts';
import { loadExtList } from '../src/views/ext-list.ts';
import { v2 } from './ext-helpers.ts';
import { uciRouter } from './router.ts';

test('uci: sections, staging and reverting', async () => {
	const r = uciRouter();
	const uci = new Uci(r.ubus);
	assert.equal((await uci.section('system', '@system[0]'))?.hostname, 'OpenWrt');
	assert.equal(await uci.section('system', 'nosuch'), undefined);
	await uci.set('system', 'cfg01e48a', { hostname: 'router', log_size: '' });
	assert.deepEqual(await uci.changes(), {
		system: [['set', 'cfg01e48a', 'hostname', 'router'], ['remove', 'cfg01e48a', 'log_size']],
	});
	assert.equal((await uci.section('system', '@system[0]'))?.hostname, 'router');
	// rpcd refuses an empty list in set: it's a delete
	await uci.set('system', 'ntp', { server: [] });
	assert.deepEqual(r.calls.slice(-1), ['uci.delete']);
	await assert.rejects(uci.set('system', 'nosuch', { a: 'b' }), (e: any) => e.notFound);
	await uci.revert('system');
	assert.deepEqual(await uci.changes(), {});
});

test('uci: applying through the sewr plugin, its answers', async () => {
	const r = uciRouter();
	const uci = new Uci(r.ubus);
	assert.deepEqual(await uci.apply(30), { status: 'nothing' });
	await uci.set('system', 'cfg01e48a', { hostname: 'router' });
	const a = await uci.apply(30);
	assert.ok(a.status === 'applied' && a.remaining === 30 && a.holdoff === 4);
	assert.deepEqual(await uci.apply(30), { status: 'busy' });
	const p = await uci.pending();
	assert.ok(p.pending && p.own && p.token === a.token);
	assert.deepEqual(await uci.confirm('wrong'), { status: 'other' });
	assert.deepEqual(await uci.confirm(a.token), { status: 'wait', wait: 4 });
	assert.deepEqual(await uci.rollback(a.token), { status: 'ended', how: 'rolled-back' });
	assert.deepEqual(await uci.confirm(a.token), { status: 'ended', how: 'rolled-back' });
	assert.deepEqual(await uci.confirm('unknown'), { status: 'none' });
	const after = await uci.pending();
	assert.ok(!after.pending && after.last?.result === 'rolled-back' && after.last.own);
	// a timeout the plugin doesn't take (30-600 s) is said, never sent
	const calls = r.calls.length;
	for (const t of [10, 601, 45.5]) await assert.rejects(uci.apply(t), (e: Error) => /30 to 600 seconds/.test(e.message));
	assert.equal(r.calls.length, calls);
});

test('uci: an apply call the plugin\'s queue left unrun is busy, not applied; a confirm then waits', async () => {
	const r = uciRouter();
	const uci = new Uci(r.ubus);
	await uci.set('system', 'cfg01e48a', { hostname: 'router' });
	r.queued.add('sewr.apply');
	await assert.rejects(uci.apply(30), (e: Error) => /busy/i.test(e.message));
	assert.equal(r.slot, null);
	const a = await uci.apply(30);
	const token = a.status === 'applied' ? a.token : '';
	assert.equal(token, 'token1');
	r.queued.add('sewr.confirm');
	assert.deepEqual(await uci.confirm(token), { status: 'wait', wait: 1 });
	r.queued.add('sewr.rollback');
	assert.deepEqual(await uci.rollback(token), { status: 'wait', wait: 1 });
	assert.equal(r.calls.filter(c => c === 'sewr.rollback').length, 1);
	assert.ok(!(await uci.pending()).last);
});

test('uci: another session\'s apply can\'t be undone here', async () => {
	const r = uciRouter();
	const uci = new Uci(r.ubus);
	r.otherApply();
	assert.deepEqual(await uci.rollback('other'), { status: 'other' });
	assert.equal(r.slot?.token, 'other');
});

test('uci: changes as text', () => {
	assert.equal(describeChange('system', ['set', 'cfg01e48a', 'hostname', 'router']), "system.cfg01e48a.hostname = 'router'");
	assert.equal(describeChange('system', ['add', 'cfg03096b', 'timeserver']), 'system.cfg03096b: new timeserver section');
	// a named add, as rpcd lists it
	assert.equal(describeChange('network', ['set', 'guest', 'interface']), 'network.guest: new interface section');
	assert.equal(describeChange('system', ['remove', 'ntp', 'enable_server']), 'system.ntp.enable_server: removed');
	assert.equal(describeChange('system', ['list-add', 'ntp', 'server', 'a.example']), "system.ntp.server += 'a.example'");
	assert.equal(describeChange('dhcp', ['order', 'cfg06fe63', 4]), 'dhcp.cfg06fe63: moved to position 4');
	assert.equal(describeChange('dhcp', ['rename', 'cfg06fe63', 'tv']), 'dhcp.cfg06fe63: renamed to “tv”');
	assert.equal(describeChange('dhcp', ['rename', 'tv', 'mac', 'macaddr']), 'dhcp.tv.mac: renamed to “macaddr”');
});

test('uci: secret values never in a change\'s text: the forms\' secret fields, and options named like a key or password', () => {
	const key = 'yAnz5TF+lXXJte14tji3zlMNq+hd2rYUIgJBgB3fBmk=';
	// by name, wherever the change was staged
	for (const [config, o] of [['network', 'private_key'], ['network', 'preshared_key'], ['wireless', 'key'], ['wireless', 'key3'], ['network', 'password']])
		assert.equal(describeChange(config, ['set', 'x', o, key]), `${config}.x.${o} = ••••`);
	assert.equal(describeChange('network', ['list-add', 'x', 'private_key', key]), 'network.x.private_key += ••••');
	assert.equal(describeChange('network', ['set', 'x', 'private_key', '']), 'network.x.private_key = ••••');
	// a form's secret field, by config and option
	assert.equal(describeChange('ddns', ['set', 'cfg01', 'token', 's3cret']), "ddns.cfg01.token = 's3cret'");
	markSecret('ddns', 'token');
	assert.equal(describeChange('ddns', ['set', 'cfg01', 'token', 's3cret']), 'ddns.cfg01.token = ••••');
	assert.equal(describeChange('system', ['set', 'x', 'token', 'shown']), "system.x.token = 'shown'");
	// other values as they are; removing says nothing secret
	assert.equal(describeChange('network', ['set', 'x', 'public_key', key]), `network.x.public_key = '${key}'`);
	assert.equal(describeChange('network', ['remove', 'x', 'private_key']), 'network.x.private_key: removed');
	assert.equal(describeChange('wireless', ['set', 'x', 'keyring', 'k']), "wireless.x.keyring = 'k'");
});

test('secret options by name, also Wi-Fi\'s and 802.1X\'s that no sewr form shows', () => {
	for (const o of ['sae_password', 'auth_secret', 'acct_secret', 'dae_secret', 'priv_key_pwd', 'private_key_passwd', 'priv_key', 'priv_key2_pwd', 'password2', 'psk', 'wep_key0'])
		assert.equal(describeChange('wireless', ['set', 'x', o, 'zzz']), `wireless.x.${o} = ••••`, o);
	for (const o of ['keyring', 'password_file', 'secretary', 'hostname'])
		assert.match(describeChange('wireless', ['set', 'x', o, 'zzz']), /'zzz'$/, o);
});

test('a plugin page\'s secret fields are masked once the page list is read, before its form is opened', async () => {
	const def = JSON.stringify(v2({
		id: 'vpnx', title: 'VPN X', blocks: [{ type: 'form' }],
		form: { config: 'vpnx', sections: [{ title: 'Account', section: 'main', fields: [{ option: 'token', label: 'Token', type: 'text', secret: true }] }] },
	}));
	assert.equal(describeChange('vpnx', ['set', 'main', 'token', 'zzz']), "vpnx.main.token = 'zzz'");
	const r = await loadExtList(uciRouter().ubus, { files: [{ name: 'vpnx.json', key: '1', text: def }] }, new Map(), { reserved: [], newer: '' });
	assert.equal(r.pages.length, 1, JSON.stringify(r));
	assert.equal(describeChange('vpnx', ['set', 'main', 'token', 'zzz']), 'vpnx.main.token = ••••');
});

test('a form marks its secret fields for the changes\' text', () => {
	new FormState(new Uci(uciRouter().ubus), { config: 'pbr', sections: [{ title: 'x', section: 'config', fields: [{ option: 'apikey', label: 'k', type: 'text', secret: true }] }] });
	assert.equal(describeChange('pbr', ['set', 'config', 'apikey', 'zzz']), 'pbr.config.apikey = ••••');
});

test('access: one batch of session.access, answers by check', async () => {
	const r = uciRouter();
	r.grants.add('ubus:uci:get').add('ubus:uci:changes').add('ubus:sewr:pending').add('uci:system:read');
	const needs = uciNeeds('system');
	const access = await checkAccess(r.ubus, [...needs.read, ...needs.read, ...needs.write]);
	assert.equal(r.calls.filter(x => x === 'session.access').length, needs.read.length + needs.write.length);
	assert.equal(access.get(accessKey(uciAccess('system', 'read'))), true);
	assert.equal(allowed(access, needs.read), true);
	assert.equal(allowed(access, needs.write), false);
	assert.equal(allowed(undefined, needs.read), undefined);
	assert.equal(allowed(undefined, []), true);
	assert.equal(allowed(access, [ubusAccess('uci', 'apply')]), false);

	r.expired = true;
	await assert.rejects(checkAccess(r.ubus, needs.read), (e: any) => e.accessDenied);
});

test('access: the settings write needs include uci add', () => {
	assert.ok(uciNeeds('dhcp').write.some(c => c.object === 'uci' && c.function === 'add'));
});

test('uci: sections of a type in file order, add, several sections by name', async () => {
	const r = uciRouter();
	const uci = new Uci(r.ubus);
	assert.deepEqual((await uci.sections('system')).map(s => s['.name']), ['cfg01e48a', 'ntp']);
	assert.deepEqual((await uci.sections('system', 'timeserver')).map(s => s['.name']), ['ntp']);
	const name = await uci.add('system', 'timeserver', { enabled: '0' });
	assert.match(name, /^cfg/);
	assert.equal(await uci.add('system', 'timeserver', {}, 'backup'), 'backup');
	assert.deepEqual((await uci.sections('system', 'timeserver')).map(s => s['.name']), ['ntp', name, 'backup']);
	// values staged as sets, as rpcd does; a named add is a set of the section
	assert.deepEqual(r.changes(), [['add', name, 'timeserver'], ['set', name, 'enabled', '0'], ['set', 'backup', 'timeserver']]);
	const [a, missing, b] = await uci.sectionsByName('system', ['@system[0]', 'nosuch', 'ntp']);
	assert.deepEqual([a?.['.name'], missing, b?.['.name']], ['cfg01e48a', undefined, 'ntp']);
	assert.equal(r.requests.at(-1)?.length, 3);
});

test('ubus: what counts as unreachable, and the watchers', async () => {
	const seen: boolean[] = [];
	const html = new Ubus({ url: '/ubus', fetch: async () => new Response('<html>captive portal</html>') });
	html.watch(ok => seen.push(ok));
	await assert.rejects(html.call('system', 'board'), (e: UbusError) => e.unreachable);
	const r = uciRouter();
	r.ubus.watch(ok => seen.push(ok));
	await new Uci(r.ubus).changes();
	r.down = true;
	await assert.rejects(new Uci(r.ubus).changes(), (e: UbusError) => e.unreachable && !isSessionGone(e));
	r.down = false;
	r.expired = true;
	await assert.rejects(new Uci(r.ubus).changes(), (e: UbusError) => isSessionGone(e) && !e.unreachable);
	assert.deepEqual(seen, [false, true, false, true]);
	assert.ok(new UbusError('status', 5, 'no data').hasStatus(5));
	assert.ok(!new UbusError('rpc', 5, 'x').hasStatus(5));
});
