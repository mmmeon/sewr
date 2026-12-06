import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ChannelLike, EditLock, type LockManagerLike } from '../src/edit-lock.ts';

const tick = () => new Promise(r => setTimeout(r, 5));

// navigator.locks for one lock name, as the Web Locks API grants it: one
// holder; ifAvailable gets null when held; steal takes it (the holder's
// request rejects); waits are granted in order and can be called off
function fakeLocks(): LockManagerLike {
	type Req = { cb: (lock: unknown) => Promise<void> | void; resolve: () => void; reject: (e: Error) => void };
	let held: { req: Req; gone: boolean } | undefined;
	const waiting: Req[] = [];
	const grant = (req: Req) => {
		const h = { req, gone: false };
		held = h;
		Promise.resolve(req.cb({})).then(() => {
			if (h.gone) return;
			held = undefined;
			req.resolve();
			const next = waiting.shift();
			if (next) grant(next);
		}, req.reject);
	};
	return {
		request: (_name, opts, cb) => new Promise<void>((resolve, reject) => {
			const req = { cb, resolve, reject };
			if (opts.steal) {
				if (held) {
					held.gone = true;
					held.req.reject(new Error('AbortError'));
				}
				grant(req);
			} else if (!held) grant(req);
			else if (opts.ifAvailable) Promise.resolve(cb(null)).then(() => resolve(), reject);
			else {
				waiting.push(req);
				opts.signal?.addEventListener('abort', () => {
					waiting.splice(waiting.indexOf(req), 1);
					reject(new Error('AbortError'));
				});
			}
		}),
	};
}

// BroadcastChannel: what one posts, the others get
function hub() {
	const members = new Set<(e: { data: unknown }) => void>();
	return (): ChannelLike => {
		let mine: ((e: { data: unknown }) => void) | undefined;
		return {
			postMessage: data => members.forEach(fn => fn !== mine && queueMicrotask(() => fn({ data }))),
			addEventListener: (_t, fn) => members.add(mine = fn),
			removeEventListener: (_t, fn) => members.delete(fn),
			close: () => {},
		};
	};
}

test('edit lock (Web Locks): the first tab edits, the next is read-only, takes over, and gets it back when the other closes', async () => {
	const locks = fakeLocks();
	const a = new EditLock('sewr-edit:s', { locks }), b = new EditLock('sewr-edit:s', { locks });
	a.start();
	await tick();
	b.start();
	await tick();
	assert.deepEqual([a.state, b.state], [{ editing: true, known: true, taken: false }, { editing: false, known: true, taken: false }]);
	b.takeOver();
	await tick();
	assert.deepEqual([a.state, b.state], [{ editing: false, known: true, taken: true }, { editing: true, known: true, taken: false }]);
	b.stop(); // tab b closes: a, waiting, edits again
	await tick();
	assert.deepEqual(a.state, { editing: true, known: true, taken: false });
	a.stop();
});

test('edit lock (BroadcastChannel): a new tab asks; the editing one answers; a claim makes the others read-only', async () => {
	const channel = hub();
	const a = new EditLock('x', { channel: channel(), answerMs: 10 }), b = new EditLock('x', { channel: channel(), answerMs: 10 });
	a.start();
	await new Promise(r => setTimeout(r, 30));
	assert.equal(a.state.editing, true);
	b.start();
	await new Promise(r => setTimeout(r, 30));
	assert.deepEqual(b.state, { editing: false, known: true, taken: false });
	b.takeOver();
	await tick();
	assert.deepEqual([a.state.editing, a.state.taken, b.state.editing], [false, true, true]);
	a.stop();
	b.stop();
});

test('edit lock: without either, every tab edits', () => {
	const a = new EditLock('x', {});
	a.start();
	assert.deepEqual(a.state, { editing: true, known: true, taken: false });
});

test('edit lock (Web Locks): "Edit here" twice quickly leaves this tab editing', async () => {
	const locks = fakeLocks();
	const a = new EditLock('x', { locks }), b = new EditLock('x', { locks });
	a.start();
	await tick();
	b.start();
	await tick();
	b.takeOver();
	b.takeOver();
	await tick();
	await tick();
	assert.deepEqual([a.state.editing, b.state.editing], [false, true]);
	b.stop(); // and a gets it back: nothing left over from the second click
	await tick();
	assert.equal(a.state.editing, true);
	a.stop();
});

test('edit lock (Web Locks): a hidden tab doesn\'t take editing when it frees up; a reloaded tab gets it back', async () => {
	const locks = fakeLocks();
	let shown = false;
	const a = new EditLock('x', { locks }), b = new EditLock('x', { locks, visible: () => shown });
	a.start();
	await tick();
	b.start();
	await tick();
	a.stop(); // the editing tab reloads
	await tick();
	assert.equal(b.state.editing, false);
	const a2 = new EditLock('x', { locks });
	a2.start();
	await tick();
	assert.equal(a2.state.editing, true);
	// b shown later: waits for it now
	shown = true;
	b.visibilityChanged();
	a2.stop();
	await tick();
	assert.equal(b.state.editing, true);
	b.stop();
});

test('edit lock: with a visibility, it follows it while started (and not once stopped)', async () => {
	const locks = fakeLocks();
	let shown = false;
	const fns = new Set<() => void>();
	const visibility = { visible: () => shown, subscribe: (fn: () => void) => (fns.add(fn), () => void fns.delete(fn)) };
	const a = new EditLock('x', { locks }), b = new EditLock('x', { locks, visibility });
	a.start();
	await tick();
	b.start();
	await tick();
	assert.equal(fns.size, 1, 'b listens');
	a.stop();
	await tick();
	assert.equal(b.state.editing, false, 'hidden: doesn\'t take it');
	shown = true;
	fns.forEach(f => f());
	await tick();
	assert.equal(b.state.editing, true, 'shown: takes it');
	b.stop();
	assert.equal(fns.size, 0, 'stopped: no longer listens');
});

test('edit lock (BroadcastChannel): tabs starting together end up with one editing; a freed lock goes to a shown tab', async () => {
	const channel = hub();
	const tabs = [0, 1, 2].map(() => new EditLock('x', { channel: channel(), answerMs: 15 }));
	tabs.forEach(t => t.start());
	await new Promise(r => setTimeout(r, 60));
	assert.equal(tabs.filter(t => t.state.editing).length, 1);
	assert.ok(tabs.every(t => t.state.known));
	// the editing tab closes: a shown tab takes over, a hidden one doesn't
	const editor = tabs.find(t => t.state.editing)!;
	const rest = tabs.filter(t => t !== editor);
	editor.stop();
	await new Promise(r => setTimeout(r, 60));
	assert.equal(rest.filter(t => t.state.editing).length, 1);
	rest.forEach(t => t.stop());

	const c2 = hub();
	const a = new EditLock('y', { channel: c2(), answerMs: 10 }), hidden = new EditLock('y', { channel: c2(), answerMs: 10, visible: () => false });
	a.start();
	await new Promise(r => setTimeout(r, 30));
	hidden.start();
	await new Promise(r => setTimeout(r, 30));
	a.stop();
	await new Promise(r => setTimeout(r, 30));
	assert.equal(hidden.state.editing, false);
	hidden.stop();
});

test('edit lock (BroadcastChannel): a tab hidden when the editing one closed takes over once shown', async () => {
	const channel = hub();
	let shown = false;
	const a = new EditLock('z', { channel: channel(), answerMs: 10 }), b = new EditLock('z', { channel: channel(), answerMs: 10, visible: () => shown });
	a.start();
	await new Promise(r => setTimeout(r, 30));
	b.start();
	await new Promise(r => setTimeout(r, 30));
	a.stop();
	await new Promise(r => setTimeout(r, 30));
	assert.equal(b.state.editing, false);
	shown = true;
	b.visibilityChanged();
	await new Promise(r => setTimeout(r, 40));
	assert.equal(b.state.editing, true);
	b.stop();

	// but not while another tab edits
	const c2 = hub();
	let shown2 = false;
	const x = new EditLock('w', { channel: c2(), answerMs: 10 }), y = new EditLock('w', { channel: c2(), answerMs: 10, visible: () => shown2 });
	x.start();
	await new Promise(r => setTimeout(r, 30));
	y.start();
	await new Promise(r => setTimeout(r, 30));
	shown2 = true;
	y.visibilityChanged();
	await new Promise(r => setTimeout(r, 40));
	assert.deepEqual([x.state.editing, y.state.editing], [true, false]);
	x.stop();
	y.stop();
});
