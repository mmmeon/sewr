import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ANONYMOUS_SID, Ubus, UbusError } from '../src/client.ts';
import { denied, endpoint, notFound } from './router.ts';

test('call sends the session id and unwraps [status, data]', async () => {
	const ep = endpoint(({ sid, object, method }) => ({ result: [0, { sid, object, method }] }));
	const u = new Ubus({ url: '/ubus', fetch: ep.fetch, sid: 'abc' });
	assert.deepEqual(await u.call('system', 'board'), { sid: 'abc', object: 'system', method: 'board' });
	assert.equal(ep.bodies[0][0].method, 'call');
});

test('batch is one request and matches replies by id, in any order', async () => {
	const ep = endpoint(({ object }) => ({ result: [0, object] }), { reverse: true });
	const u = new Ubus({ url: '/ubus', fetch: ep.fetch });
	const r = await u.batch([{ object: 'a', method: 'x' }, { object: 'b', method: 'x' }, { object: 'c', method: 'x' }]);
	assert.equal(ep.bodies.length, 1);
	assert.deepEqual(r.map(x => x.ok && x.data), ['a', 'b', 'c']);
});

test('batch reports each failure on its own', async () => {
	const ep = endpoint(({ object }) =>
		object === 'denied' ? denied
		: object === 'missing' ? notFound
		: object === 'status' ? { result: [4] }
		: { result: [0, 1] });
	const u = new Ubus({ url: '/ubus', fetch: ep.fetch });
	const [ok, deny, missing, status] = await u.batch([
		{ object: 'ok', method: 'x' }, { object: 'denied', method: 'x' },
		{ object: 'missing', method: 'x' }, { object: 'status', method: 'x' },
	]);
	assert.ok(ok.ok);
	assert.ok(!deny.ok && deny.error.accessDenied && !deny.error.notFound);
	assert.ok(!missing.ok && missing.error.notFound);
	assert.ok(!status.ok && status.error.notFound && status.error.message === 'status.x: not found');
});

test('empty batch makes no request', async () => {
	const ep = endpoint(() => ({ result: [0] }));
	assert.deepEqual(await new Ubus({ url: '/ubus', fetch: ep.fetch }).batch([]), []);
	assert.equal(ep.bodies.length, 0);
});

test('login uses the anonymous session and keeps the new one', async () => {
	const ep = endpoint(({ sid, object, method, params }) => {
		assert.equal(sid, ANONYMOUS_SID);
		assert.deepEqual([object, method], ['session', 'login']);
		return params.password === 'pw'
			? { result: [0, { ubus_rpc_session: 'new', expires: 3600, data: { username: params.username } }] }
			: { result: [6] };
	});
	const u = new Ubus({ url: '/ubus', fetch: ep.fetch, sid: 'stale' });
	await assert.rejects(u.login('root', 'bad'), /wrong username or password/);
	assert.deepEqual(await u.login('root', 'pw'), { sid: 'new', username: 'root', expires: 3600 });
	assert.equal(u.sid, 'new');
});

test('logout destroys the session and drops it locally', async () => {
	const ep = endpoint(({ sid, object, method }) => ({ result: [0, { sid, call: `${object}.${method}` }] }));
	const u = new Ubus({ url: '/ubus', fetch: ep.fetch, sid: 'mine' });
	await u.logout();
	assert.equal(u.sid, ANONYMOUS_SID);
	assert.deepEqual(ep.bodies[0][0].params.slice(0, 3), ['mine', 'session', 'destroy']);
});

test('a client with() made follows the session: a new login reaches it, a logout ends the old one', async () => {
	const ep = endpoint(({ sid, object, method }) => (object === 'session' && method === 'login'
		? { result: [0, { ubus_rpc_session: 'second', expires: 3600 }] }
		: { result: [0, { sid }] }));
	const u = new Ubus({ url: '/ubus', fetch: ep.fetch, sid: 'first' });
	const quick = u.with({ timeoutMs: 1000 });
	assert.deepEqual(await quick.call('system', 'board'), { sid: 'first' });
	await u.login('root', 'pw');
	assert.equal(quick.sid, 'second');
	assert.deepEqual(await quick.call('system', 'board'), { sid: 'second' });
	await quick.logout();
	assert.equal(u.sid, ANONYMOUS_SID);
	assert.deepEqual(ep.bodies.at(-1)[0].params.slice(0, 3), ['second', 'session', 'destroy']);
});

test('transport failures are UbusErrors', async () => {
	const down = new Ubus({ url: '/ubus', fetch: async () => { throw new TypeError('fetch failed'); } });
	await assert.rejects(down.call('system', 'board'), (e: UbusError) => e.kind === 'network');
	const http = new Ubus({ url: '/ubus', fetch: async () => new Response('', { status: 502 }) });
	await assert.rejects(http.call('system', 'board'), (e: UbusError) => e.kind === 'http' && e.code === 502);
	const html = new Ubus({ url: '/ubus', fetch: async () => new Response('<html>') });
	await assert.rejects(html.call('system', 'board'), (e: UbusError) => e.kind === 'protocol');
});

test('JSON that isn\'t JSON-RPC is no answer from the router; a malformed reply in a batch is one', async () => {
	for (const text of ['null', '[null]', '[]', '{"status":"login required"}', '[{"status":"login required"}]']) {
		const seen: boolean[] = [];
		const u = new Ubus({ url: '/ubus', fetch: async () => new Response(text) });
		u.watch(r => seen.push(r));
		await assert.rejects(u.call('system', 'board'), (e: unknown) => e instanceof UbusError && e.kind === 'protocol' && e.unreachable, text);
		await assert.rejects(u.batch([{ object: 'system', method: 'board' }, { object: 'system', method: 'info' }]),
			(e: unknown) => e instanceof UbusError && e.unreachable, text);
		assert.deepEqual(seen, [false, false], text);
	}
	// one reply that's right, one that isn't: the router answered
	const seen: boolean[] = [];
	const u = new Ubus({ url: '/ubus', fetch: async () => new Response('[{"jsonrpc":"2.0","id":1,"result":[0,{"a":1}]},null]') });
	u.watch(r => seen.push(r));
	const [a, b] = await u.batch([{ object: 'system', method: 'board' }, { object: 'system', method: 'info' }]);
	assert.deepEqual(a, { ok: true, data: { a: 1 } });
	assert.ok(!b.ok && b.error.kind === 'protocol' && !b.error.unreachable);
	assert.deepEqual(seen, [true]);
});
