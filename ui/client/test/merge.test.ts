import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type Call, Ubus, UbusError } from '../src/index.ts';
import { type Answer, fakeFetch, type SentCall } from './fake.ts';

// a fake /ubus that also keeps each request's calls, as object.method
function router(answer: (c: SentCall) => Answer = c => ({ result: [0, { echo: `${c.object}.${c.method}` }] })) {
	const f = fakeFetch(answer);
	const requests: string[][] = [];
	const fetch = async (url: string, init: RequestInit) => {
		const body = JSON.parse(String(init.body)) as { params: [string, string, string] }[];
		requests.push(body.map(b => `${b.params[1]}.${b.params[2]}`));
		return f.fetch(url, init);
	};
	return { fetch, requests, sent: f.sent };
}

const apart = (c: Call) => c.object === 'rc' && c.method === 'list';

test('merge: batches asked for in the same moment go as one request, each caller given its own replies in order', async () => {
	const r = router();
	const ubus = new Ubus({ url: '/ubus', fetch: r.fetch, merge: { apart } });
	const [a, b, c] = await Promise.all([
		ubus.batch([{ object: 'system', method: 'info' }, { object: 'system', method: 'board' }]),
		ubus.call('sewr-system', 'keys'),
		(async () => {
			await null; // asked a microtask later: the same moment still
			return ubus.batch([{ object: 'uci', method: 'get', params: { config: 'network' } }]);
		})(),
	]);
	assert.deepEqual(r.requests, [['system.info', 'system.board', 'sewr-system.keys', 'uci.get']]);
	assert.deepEqual(a.map(x => x.ok && x.data), [{ echo: 'system.info' }, { echo: 'system.board' }]);
	assert.deepEqual(b, { echo: 'sewr-system.keys' });
	assert.deepEqual(c.map(x => x.ok && x.data), [{ echo: 'uci.get' }]);
	// a later moment: a request of its own
	await ubus.call('system', 'info');
	assert.equal(r.requests.length, 2);
});

test('merge: a call apart, or a batch asked alone, goes in a request of its own at once; a call failing fails only its own caller', async () => {
	const r = router(c => (c.method === 'board' ? { result: [6] } : { result: [0, {}] }));
	const ubus = new Ubus({ url: '/ubus', fetch: r.fetch, merge: { apart } });
	const out = await Promise.allSettled([
		ubus.call('system', 'info'),
		ubus.batch([{ object: 'rc', method: 'list' }, { object: 'system', method: 'info' }]),
		ubus.call('session', 'access', {}, { alone: true }),
		ubus.call('system', 'board'),
	]);
	assert.deepEqual(r.requests, [['rc.list', 'system.info'], ['session.access'], ['system.info', 'system.board']]);
	assert.equal(out[0].status, 'fulfilled');
	assert.equal(out[3].status, 'rejected');
	assert.ok((out[3] as PromiseRejectedResult).reason instanceof UbusError);
});

test('merge: a request that fails fails every caller in it; a large batch goes alone, and a merged request stays small', async () => {
	let down = true;
	const r = router();
	const fetch = async (url: string, init: RequestInit) => {
		if (down) throw new TypeError('fetch failed');
		return r.fetch(url, init);
	};
	const ubus = new Ubus({ url: '/ubus', fetch, merge: {} });
	const failed = await Promise.allSettled([ubus.call('system', 'info'), ubus.call('system', 'board')]);
	assert.deepEqual(failed.map(f => f.status), ['rejected', 'rejected']);
	assert.equal((failed[0] as PromiseRejectedResult).reason, (failed[1] as PromiseRejectedResult).reason);

	down = false;
	const chunk = 'x'.repeat(12 * 1024);
	await Promise.all([
		ubus.call('sewr-packages', 'upload', { data: 'y'.repeat(20 * 1024) }), // over 16 KiB: alone
		ubus.call('file', 'write', { data: chunk }),
		ubus.call('file', 'write', { data: chunk }),
		ubus.call('file', 'write', { data: chunk }), // past 32 KiB with the two before: the next request
		ubus.call('system', 'info'),
	]);
	assert.deepEqual(r.requests, [['sewr-packages.upload'], ['file.write', 'file.write'], ['file.write', 'system.info']]);
});

test('merge: off unless given; a client from with() merges as its parent does, on its own', async () => {
	const r = router();
	const plain = new Ubus({ url: '/ubus', fetch: r.fetch });
	await Promise.all([plain.call('system', 'info'), plain.call('system', 'board')]);
	assert.deepEqual(r.requests, [['system.info'], ['system.board']]);

	r.requests.length = 0;
	const ubus = new Ubus({ url: '/ubus', fetch: r.fetch, merge: {} });
	const short = ubus.with({ timeoutMs: 1000 });
	await Promise.all([ubus.call('system', 'info'), short.call('system', 'board'), short.call('iwinfo', 'devices')]);
	assert.deepEqual(r.requests.map(x => x.join()).sort(), ['system.board,iwinfo.devices', 'system.info']);
});
