import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PollChains } from '../src/poll-chains.ts';

// timers fired by hand
function fakeTimers() {
	const due = new Map<number, () => void>();
	let n = 0;
	return {
		due,
		timers: { set: (fn: () => void) => (due.set(++n, fn), n), clear: (t: unknown) => due.delete(t as number) },
		fire() {
			const all = [...due];
			due.clear();
			for (const [, fn] of all) fn();
		},
	};
}

const settle = () => new Promise(r => setImmediate(r));

test('polls: one chain per source, each after the last load ended', async () => {
	const t = fakeTimers();
	let release!: () => void;
	const loads: string[] = [];
	const p = new PollChains(id => (loads.push(id), new Promise<void>(r => (release = r))), t.timers);
	p.start([['status', 5]]);
	assert.equal(t.due.size, 1);
	t.fire();
	assert.deepEqual(loads, ['status']);
	assert.equal(t.due.size, 0, 'no next poll while the load is out');
	release();
	await settle();
	assert.equal(t.due.size, 1);
	p.stop();
});

test('polls: hidden and shown again while a load is out: still one chain', async () => {
	const t = fakeTimers();
	const out: (() => void)[] = [];
	let loads = 0;
	const p = new PollChains(() => (loads++, new Promise<void>(r => out.push(r))), t.timers);
	p.start([['status', 5]]);
	t.fire();                 // load 1 out
	p.stop();                 // hidden
	p.start([['status', 5]]); // shown: a new chain
	out.shift()!();           // load 1 ends: its old chain must not go on
	await settle();
	assert.equal(t.due.size, 1, 'only the new chain is due');
	t.fire();
	assert.equal(loads, 2);
	out.shift()!();
	await settle();
	assert.equal(t.due.size, 1);
	p.stop();
	assert.equal(t.due.size, 0);
});

test('polls: a failed load polls on', async () => {
	const t = fakeTimers();
	const q = new PollChains(() => Promise.reject(new Error('x')), t.timers);
	q.start([['a', 1]]);
	t.fire();
	await settle();
	assert.equal(t.due.size, 1);
	q.stop();
});
