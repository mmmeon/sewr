// The client library's errors (docs/i18n.md, Conventions): UbusError and
// ClientError carry codes (kind, code, reason, detail; code, params), and
// their messages are the library's default words for them, made from the
// codes in one place (ubusErrorWords), as the pages showed them. Core's
// errorText is where other words for the codes would go.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ClientError, Ubus, UbusError, ubusErrorWords, UploadCancelled } from '../src/client.ts';
import { callError, errorText, PageError } from '../src/errors.ts';

// a Ubus whose every request gets answer (or throws it)
const answering = (answer: () => Response | Promise<Response>) =>
	new Ubus({ url: 'http://router/ubus', fetch: async () => answer() });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, statusText: status === 200 ? 'OK' : 'Bad Gateway' });
const failed = async (p: Promise<unknown>) => p.then(() => assert.fail('no error'), e => e as UbusError);
// what a client words an error from: its codes alone, never its message
const codes = (e: UbusError) => ({ kind: e.kind, code: e.code, ...(e.reason ? { reason: e.reason } : {}), ...(e.detail !== undefined ? { detail: e.detail } : {}) });

test('UbusError: each way a call fails as codes; its message the default words for them, the call named first', async () => {
	const status = await failed(answering(() => json({ jsonrpc: '2.0', id: 1, result: [2] })).call('sewr-cron', 'crontab'));
	assert.deepEqual([codes(status), status.message, errorText(status)], [{ kind: 'status', code: 2 }, 'sewr-cron.crontab: invalid argument', 'sewr-cron.crontab: invalid argument']);
	const rpc = await failed(answering(() => json({ jsonrpc: '2.0', id: 1, error: { code: -32002, message: 'Access denied' } })).call('sewr', 'info'));
	assert.deepEqual([codes(rpc), rpc.message], [{ kind: 'rpc', code: -32002, detail: 'Access denied' }, 'sewr.info: Access denied']);
	const http = await failed(answering(() => json({}, 502)).call('sewr', 'info'));
	assert.deepEqual([codes(http), http.message], [{ kind: 'http', code: 502, detail: 'Bad Gateway' }, 'HTTP 502 Bad Gateway']);
	const notJson = await failed(answering(() => new Response('<html>')).call('sewr', 'info'));
	assert.deepEqual([codes(notJson), notJson.message], [{ kind: 'protocol', code: 0, reason: 'not_json' }, 'response is not JSON']);
	const notRpc = await failed(answering(() => json({ portal: true })).call('sewr', 'info'));
	assert.deepEqual([notRpc.reason, notRpc.message], ['not_jsonrpc', 'response is not JSON-RPC']);
	const malformed = await failed(answering(() => json({ jsonrpc: '2.0', id: 1, result: 'x' })).call('sewr', 'info'));
	assert.deepEqual([malformed.reason, malformed.message], ['malformed', 'sewr.info: malformed reply']);
	const net = await failed(answering(() => { throw new TypeError('Failed to fetch'); }).call('sewr', 'info'));
	assert.deepEqual([codes(net), net.message], [{ kind: 'network', code: 0, reason: 'failed', detail: 'Failed to fetch' }, 'request failed: Failed to fetch']);
	const login = await failed(answering(() => json({ jsonrpc: '2.0', id: 1, result: [6] })).login('root', 'x'));
	assert.deepEqual([codes(login), login.message], [{ kind: 'status', code: 6, reason: 'login' }, 'wrong username or password']);
});

test('ubusErrorWords: from the codes alone; undefined where they don\'t say', () => {
	assert.equal(ubusErrorWords({ kind: 'status', code: 5 }), 'no data');
	assert.equal(ubusErrorWords({ kind: 'status', code: 42 }), 'status 42');
	assert.equal(ubusErrorWords({ kind: 'network', code: 0, reason: 'timeout' }), 'request timed out');
	assert.equal(ubusErrorWords({ kind: 'network', code: 0 }), undefined);
	assert.equal(ubusErrorWords({ kind: 'rpc', code: -32000 }), undefined);
});

test('ClientError: its code and params, its message the default words for them', () => {
	const e = new ClientError('refused', 'The router refused the apply (pending)', { refused: 'pending' });
	assert.deepEqual([e.code, e.params, errorText(e)], ['refused', { refused: 'pending' }, 'The router refused the apply (pending)']);
	assert.deepEqual([new UploadCancelled().code, errorText(new UploadCancelled())], ['cancelled', 'Upload cancelled']);
});

test('errorText and callError: a page\'s own words as they are, the demo\'s, anything else its message', () => {
	assert.equal(errorText(new PageError('Not now.')), 'Not now.');
	assert.equal(errorText(new Error('plain')), 'plain');
	assert.equal(errorText('text'), 'text');
	assert.equal(callError(new UbusError('status', 2, 'invalid argument', { object: 'sewr', method: 'apply' })), 'sewr.apply: invalid argument');
	assert.equal(callError(new UbusError('rpc', -32002, 'Access denied')), 'not allowed for this account');
});
