import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import type { Overview } from '../src/overview.ts';
import { Poller, UbusError } from '../src/client.ts';

// a loader whose loads finish when the test says so
function loader() {
	const pending: { resolve(o: Overview): void; reject(e: Error): void }[] = [];
	const partial: ((o: Overview) => void)[] = [];
	return {
		pending,
		partial,
		load: (onPartial?: (o: Overview) => void) => {
			if (onPartial) partial.push(onPartial);
			return new Promise<Overview>((resolve, reject) => pending.push({ resolve, reject }));
		},
	};
}

const overview = (n: number) => ({ requests: n }) as Overview;
const settle = () => new Promise(r => setImmediate(r));

function recorder() {
	const events: string[] = [];
	return {
		events,
		on: {
			data: (o: Overview) => events.push(`data ${o.requests}`),
			error: (e: Error) => events.push(`error ${e.message}`),
			expired: () => events.push('expired'),
		},
	};
}

test('loads on start and again after the interval', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		const l = loader();
		const r = recorder();
		const p = new Poller(l, 5000, r.on);
		p.start();
		assert.equal(l.pending.length, 1);
		l.pending[0].resolve(overview(1));
		await settle();
		mock.timers.tick(4999);
		assert.equal(l.pending.length, 1);
		mock.timers.tick(1);
		assert.equal(l.pending.length, 2);
		l.pending[1].reject(new Error('down'));
		await settle();
		assert.deepEqual(r.events, ['data 1', 'error down']);
		p.stop();
	} finally {
		mock.timers.reset();
	}
});

test('partial overviews are passed on, but not after stop', async () => {
	const l = loader();
	const r = recorder();
	const p = new Poller(l, 5000, r.on);
	p.start();
	l.partial[0](overview(1));
	p.stop();
	l.partial[0](overview(2));
	l.pending[0].resolve(overview(3));
	await settle();
	assert.deepEqual(r.events, ['data 1']);
});

test('a load that finishes after stop is dropped', async () => {
	const l = loader();
	const r = recorder();
	const p = new Poller(l, 5000, r.on);
	p.start();
	p.stop();
	l.pending[0].resolve(overview(1));
	await settle();
	assert.deepEqual(r.events, []);
});

test('a load that finishes after pause still counts; nothing follows it', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		const l = loader();
		const r = recorder();
		const p = new Poller(l, 5000, r.on);
		p.start();
		p.pause();
		l.pending[0].reject(new Error('down'));
		await settle();
		assert.deepEqual(r.events, ['error down']);
		mock.timers.tick(60_000);
		assert.equal(l.pending.length, 1);
		p.start();
		assert.equal(l.pending.length, 2, 'started again: at once');
		p.stop();
	} finally {
		mock.timers.reset();
	}
});

test('restart while a load runs loads again once it finishes', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		const l = loader();
		const r = recorder();
		const p = new Poller(l, 5000, r.on);
		p.start();
		p.stop();
		p.start(); // skipped: the first load is still running
		assert.equal(l.pending.length, 1);
		l.pending[0].resolve(overview(1));
		await settle();
		mock.timers.tick(0);
		assert.equal(l.pending.length, 2);
		l.pending[1].resolve(overview(2));
		await settle();
		assert.deepEqual(r.events, ['data 2']);
		p.stop();
	} finally {
		mock.timers.reset();
	}
});

test('access denied stops polling and reports expiry', async () => {
	mock.timers.enable({ apis: ['setTimeout'] });
	try {
		const l = loader();
		const r = recorder();
		const p = new Poller(l, 5000, r.on);
		p.start();
		l.pending[0].reject(new UbusError('rpc', -32002, 'Access denied'));
		await settle();
		mock.timers.tick(10000);
		assert.equal(l.pending.length, 1);
		assert.deepEqual(r.events, ['expired']);
	} finally {
		mock.timers.reset();
	}
});
