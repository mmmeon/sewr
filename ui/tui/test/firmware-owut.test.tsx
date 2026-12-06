// The Firmware page's watch of owut's job (firmware-owut.tsx useOwutWatch):
// the session's when given, the page's own only when not (none made, none
// polling, beside the session's).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type JobWatch, pageJobWatch } from '@sewr/core';
import { denied, endpoint } from '../../core/test/router.ts';
import { useEffect, useState } from 'react';
import { Text } from '../src/ink-text.tsx';
import { useOwutWatch } from '../src/firmware-owut.tsx';
import { terminal } from './terminal.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

function jobRouter() {
	const r = endpoint(c => (c.object === 'sewr-packages' && c.method === 'job' ? { result: [0, { job: null, output: '', offset: 0, next: 0, size: 0, generation: 0 }] } : undefined));
	return { ...r, jobCalls: () => r.calls.filter(c => c === 'sewr-packages.job').length };
}

function Probe({ r, given, seen }: { r: ReturnType<typeof jobRouter>; given?: JobWatch; seen: (w: JobWatch) => void }) {
	const w = useOwutWatch(r.ubus, () => {}, given);
	seen(w);
	return <Text>{w === given ? 'given' : 'own'}</Text>;
}

test('owut\'s watch: the session\'s when given (no other made or polled); otherwise the page\'s own, polled while the page is', async () => {
	const r = jobRouter();
	const given = pageJobWatch(r.ubus, () => {});
	const seen = new Set<JobWatch>();
	const t = terminal(<Probe r={r} given={given} seen={w => seen.add(w)} />);
	try {
		await t.until('given');
		await sleep(50);
		assert.deepEqual([...seen], [given]);
		assert.equal(r.jobCalls(), 0, 'nothing polled: the given one is the session\'s to start');
	} finally {
		t.unmount();
	}
	const own = jobRouter();
	const owns = new Set<JobWatch>();
	const u = terminal(<Probe r={own} seen={w => owns.add(w)} />);
	try {
		await u.until('own');
		await sleep(50);
		assert.equal(owns.size, 1, 'one made, kept across renders');
		assert.ok([...owns][0].started);
		assert.equal(own.jobCalls(), 1);
	} finally {
		u.unmount();
	}
	assert.equal([...owns][0].started, false, 'stopped with the page');
});

test('owut\'s watch: the session going is said to the page\'s latest onExpired, not the first render\'s', async () => {
	let gone = false;
	const r = endpoint(c => (c.object === 'sewr-packages' && c.method === 'job' ? (gone ? denied : { result: [0, { job: null, output: '', offset: 0, next: 0, size: 0, generation: 0 }] }) : undefined));
	const said: number[] = [];
	let watch: JobWatch | undefined;
	function Latest() {
		const [v, setV] = useState(1);
		useEffect(() => void setTimeout(() => setV(2), 10), []);
		watch = useOwutWatch(r.ubus, () => said.push(v), undefined);
		return <Text>{`v${v}`}</Text>;
	}
	const t = terminal(<Latest />);
	try {
		await t.until('v2');
		gone = true;
		await watch!.poll();
		assert.deepEqual(said, [2]);
	} finally {
		t.unmount();
	}
});
