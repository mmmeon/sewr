// The typed objects (api.ts) over the generated contract (contract.ts):
// the file is current, every method of api/ubus/*.json is there and calls
// that method, the replies recorded from a dev container come back as
// they were, and an uncertain TIMEOUT is told from the others.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { CONTRACT_FILE, contracts, contractText } from '../../tools/client-api.ts';
import { API, type Args, isUncertain, type Refusal, type Reply, sewrApi, sewrCall, Ubus, UbusError, UbusStatus } from '../src/index.ts';
import { fakeFetch } from './fake.ts';

test('contract: the generated file is current', () => {
	assert.ok(readFileSync(CONTRACT_FILE, 'utf8') === contractText(), 'ui/client/src/contract.ts is not current: run node ui/tools/client-api.ts');
	assert.equal(API, 1);
});

test('sewrApi: every method of the contract, calling it', async () => {
	const { fetch, sent } = fakeFetch(c => ({ result: [0, { called: `${c.object}.${c.method}` }] }));
	const api = sewrApi(new Ubus({ url: '/ubus', fetch, sid: 'abc' })) as unknown as Record<string, Record<string, (a?: object) => Promise<{ called: string }>>>;
	let n = 0;
	for (const c of contracts()) {
		const name = c.object === 'sewr' ? 'sewr' : c.object.slice('sewr-'.length);
		for (const m of Object.keys(c.schema.methods)) {
			const r = await api[name][m]();
			assert.equal(r.called, `${c.object}.${m}`);
			n++;
		}
	}
	assert.equal(n, 100);
	assert.equal(sent.length, 100);
	assert.ok(sent.every(c => c.sid === 'abc'));
	assert.equal(Object.keys(api).join(' '), 'sewr backup cron diag ext firewall firmware logins monitor packages system');
});

test('sewrApi: arguments as given, none as {}', async () => {
	const { fetch, sent } = fakeFetch(() => ({ result: [0, { token: 'f'.repeat(32), remaining: 90, holdoff: 4 }] }));
	const ubus = new Ubus({ url: '/ubus', fetch });
	const api = sewrApi(ubus);
	const r = await api.sewr.apply({ timeout: 90 });
	assert.ok(!('refused' in r) && r.holdoff === 4);
	await api.sewr.pending();
	assert.equal(JSON.stringify(sent.map(c => c.params)), '[{"timeout":90},{}]');
	const call = sewrCall('sewr-cron', 'crontab', { user: 'root' });
	assert.equal(`${call.object}.${call.method} ${JSON.stringify(call.params)}`, 'sewr-cron.crontab {"user":"root"}');
	assert.equal(JSON.stringify(sewrCall('sewr', 'pending').params), '{}');
});

test('sewrApi: a refusal is a reply; a status throws', async () => {
	const { fetch } = fakeFetch(c => (c.method === 'apply' ? { result: [0, { refused: 'pending' }] } : { result: [UbusStatus.NO_DATA] }));
	const api = sewrApi(new Ubus({ url: '/ubus', fetch }));
	const r = await api.sewr.apply();
	const code: Refusal<'sewr', 'apply'> | undefined = 'refused' in r ? r.refused : undefined;
	assert.equal(code, 'pending');
	await assert.rejects(api.sewr.confirm({ token: '0'.repeat(32) }), (e: unknown) => e instanceof UbusError && e.hasStatus(UbusStatus.NO_DATA));
});

// replies recorded from the dev container (core/src/demo/recorded.json), through sewrApi
test('sewrApi: the recorded replies come back as recorded', async () => {
	const recorded: { pages: Record<string, { object: string; method: string; params: Record<string, unknown>; reply: { result: [number, unknown?] } }[]> } =
		JSON.parse(readFileSync(new URL('../../core/src/demo/recorded.json', import.meta.url), 'utf8'));
	const calls = Object.values(recorded.pages).flat().filter(c => c.object === 'sewr' || c.object.startsWith('sewr-'));
	let i = 0;
	const { fetch } = fakeFetch(() => calls[i].reply as { result: unknown[] });
	const api = sewrApi(new Ubus({ url: '/ubus', fetch })) as unknown as Record<string, Record<string, (a?: object) => Promise<unknown>>>;
	let same = 0;
	for (; i < calls.length; i++) {
		const c = calls[i];
		const data = await api[c.object === 'sewr' ? 'sewr' : c.object.slice(5)][c.method](c.params);
		if (JSON.stringify(data) === JSON.stringify(c.reply.result[1])) same++;
	}
	assert.equal(calls.length, 41);
	assert.equal(same, 41);
});

test('isUncertain: a TIMEOUT of a method that may still act', () => {
	const timeout = (object: string, method: string) => new UbusError('status', UbusStatus.TIMEOUT, 'timeout', { object, method });
	assert.equal(isUncertain(timeout('sewr', 'apply')), true);
	assert.equal(isUncertain(timeout('sewr-packages', 'start')), true);
	assert.equal(isUncertain(timeout('sewr', 'pending')), false);
	assert.equal(isUncertain(timeout('sewr-monitor', 'stats')), false);
	assert.equal(isUncertain(new UbusError('status', UbusStatus.NO_DATA, 'no data', { object: 'sewr', method: 'apply' })), false);
	assert.equal(isUncertain(new Error('x')), false);
});

// what the types allow (checked by tsc -p client, not run)
export function typeChecks(ubus: Ubus) {
	const api = sewrApi(ubus);
	const a: Args<'sewr', 'apply'> = { timeout: 90 };
	// @ts-expect-error: no such argument
	const b: Args<'sewr', 'apply'> = { timeout: 90, session: 'x' };
	// @ts-expect-error: not one of apply's codes
	const c: Refusal<'sewr', 'apply'> = 'holdoff';
	const d: Refusal<'sewr', 'confirm'> = 'holdoff';
	// @ts-expect-error: info takes no arguments
	void api.sewr.info({ x: 1 });
	// @ts-expect-error: confirm needs its token
	void api.sewr.confirm();
	// @ts-expect-error: no such object
	void api.luci;
	// @ts-expect-error: crontab's user is a string
	sewrCall('sewr-cron', 'crontab', { user: 1 });
	const e = (r: Reply<'sewr-firmware', 'status'>) => r.now;
	return [a, b, c, d, e];
}
