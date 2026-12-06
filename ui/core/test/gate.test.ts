// e2e/gate.ts: what the scripts that talk to a router (e2e/smoke.ts,
// core/test/recorded/record.ts) check before they touch it
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEV_BOARD, devGate, retrying } from '../../e2e/gate.ts';
import { router } from './router.ts';

function signIn(board: object) {
	const r = router({ 'system.board': { result: [0, board] } });
	const s = { calls: 0, r, fn: async () => (s.calls++, r.ubus) };
	return s;
}
const quiet = () => {};

test('gate: not localhost and no --i-know: refused before anything is sent', async () => {
	const s = signIn({ board_name: DEV_BOARD });
	const g = await devGate('https://192.0.2.1', false, s.fn, quiet);
	assert.match(g.refuse ?? '', /isn't localhost/);
	assert.equal(g.ubus, undefined);
	assert.equal(s.calls, 0);
	assert.deepEqual(s.r.calls, []);
});

test('gate: not localhost with --i-know: signs in to say which router it is', async () => {
	const s = signIn({ hostname: 'gw', model: 'Some Router', board_name: 'some,router' });
	const said: string[] = [];
	const g = await devGate('https://192.0.2.1', true, s.fn, l => said.push(l));
	assert.equal(g.refuse, undefined);
	assert.equal(g.ubus, s.r.ubus);
	assert.match(said.join('\n'), /gw · Some Router \(board some,router/);
});

test('gate: localhost goes ahead only for the marked dev container', async () => {
	const dev = signIn({ hostname: 'c', board_name: DEV_BOARD });
	const ok = await devGate('http://127.0.0.1:8104', false, dev.fn, quiet);
	assert.equal(ok.refuse, undefined);
	assert.deepEqual(dev.r.calls, ['system.board']);
	// a tunnel to a router: localhost, but not the container
	const real = signIn({ hostname: 'gw', board_name: 'some,router' });
	const no = await devGate('http://localhost:8443', false, real.fn, quiet);
	assert.match(no.refuse ?? '', /isn't the dev container/);
	assert.equal(no.ubus, real.r.ubus); // signed in: the caller signs out
	assert.ok((await devGate('http://localhost:8443', true, signIn({}).fn, quiet)).refuse === undefined);
});

test('retrying: waits 2, 4, 8 s between tries, then gives up', async () => {
	const slept: number[] = [];
	const sleep = async (ms: number) => void slept.push(ms);
	let n = 0;
	assert.equal(await retrying(async () => (++n < 3 ? Promise.reject(new Error(`no ${n}`)) : 'ok'), [2000, 4000, 8000], sleep), 'ok');
	assert.deepEqual(slept, [2000, 4000]);
	slept.length = 0;
	n = 0;
	await assert.rejects(retrying(async () => Promise.reject(new Error(`no ${++n}`)), [2000, 4000, 8000], sleep), /no 4/);
	assert.deepEqual(slept, [2000, 4000, 8000]);
});
