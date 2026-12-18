import assert from 'node:assert/strict';
import test from 'node:test';
import { pagePreloader, preloadsOn } from '../src/preload.ts';

test('preload: a page starts once, never without a loader, and not on touch', async () => {
	const p = pagePreloader();
	let n = 0;
	const load = () => (n++, Promise.resolve({}));
	p('/a', load);
	p('/a', load);
	p('/b', undefined);
	await Promise.resolve();
	assert.equal(n, 1);
	assert.equal(preloadsOn({ pointerType: 'touch' }), false);
	assert.equal(preloadsOn({ pointerType: 'mouse' }), true);
	assert.equal(preloadsOn({}), true, 'focus');
});

test('preload: a failure is silent and the next hover tries again', async () => {
	const p = pagePreloader();
	let n = 0;
	const unhandled: unknown[] = [];
	const on = (e: unknown) => unhandled.push(e);
	process.on('unhandledRejection', on);
	p('/a', () => (n++, Promise.reject(new Error('chunk'))));
	await new Promise(r => setTimeout(r, 5));
	p('/a', () => (n++, Promise.resolve()));
	await new Promise(r => setTimeout(r, 5));
	process.off('unhandledRejection', on);
	assert.equal(n, 2);
	assert.deepEqual(unhandled, []);
});
