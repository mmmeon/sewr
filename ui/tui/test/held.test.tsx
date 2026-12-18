// held.tsx: the last page kept up until the next one is ready, the next
// one's keys none until it shows, and "Loading…" only after a moment.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { useState } from 'react';
import { HeldView, Loading, pace } from '../src/held.tsx';
import { Text } from '../src/ink-text.tsx';
import { usePageInput } from '../src/keys.ts';
import { terminal } from './terminal.ts';

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// two pages: A at once, B "Loading…" until ready() (its keys: pressed)
function pages() {
	let go = (_: string) => {};
	let ready = () => {};
	const pressed: string[] = [];
	function B() {
		const [done, setDone] = useState(false);
		ready = () => setDone(true);
		usePageInput(input => pressed.push(input));
		return done ? <Text>page B</Text> : <Loading />;
	}
	function App() {
		const [at, setAt] = useState('/a');
		go = setAt;
		return <HeldView at={at} hold>{at === '/a' ? <Text key="/a">page A</Text> : <B key="/b" />}</HeldView>;
	}
	return { App, go: (p: string) => go(p), ready: () => ready(), pressed };
}

async function paced(fn: () => Promise<void>) {
	const was = { ...pace };
	Object.assign(pace, { holdMs: 300, loadingMs: 300 });
	try {
		await fn();
	} finally {
		Object.assign(pace, was);
	}
}

test('held: the last page stays until the next is ready, then the next in one step; its keys none meanwhile', () => paced(async () => {
	const p = pages();
	const t = terminal(<p.App />);
	await t.until('page A');
	p.go('/b');
	await sleep(80);
	assert.match(t.frame(), /page A/);
	assert.doesNotMatch(t.frame(), /Loading/);
	await t.press('k');
	assert.deepEqual(p.pressed, [], 'no keys while held for');
	p.ready();
	const f = await t.until('page B', 200);
	assert.doesNotMatch(f, /page A|Loading/);
	await t.press('k');
	assert.deepEqual(p.pressed, ['k']);
	assert.ok(!t.frames().some(x => x.includes('Loading')), 'never drawn');
	t.unmount();
}));

test('held: a page not ready by holdMs shows as it is, its "Loading…" once loadingMs is gone', () => paced(async () => {
	const p = pages();
	const t = terminal(<p.App />);
	await t.until('page A');
	p.go('/b');
	await sleep(380);
	assert.doesNotMatch(t.frame(), /page A/);
	assert.match(t.frame(), /Loading/);
	p.ready();
	await t.until('page B');
	t.unmount();
}));

test('held: "Loading…" is a blank line for loadingMs (its row kept)', () => paced(async () => {
	const t = terminal(<><Loading /><Text>after</Text></>);
	await t.until('after');
	assert.match(t.frame(), /^\s*\nafter/);
	await t.until('Loading', 600);
	assert.match(t.frame(), /Loading…\nafter/);
	t.unmount();
}));
