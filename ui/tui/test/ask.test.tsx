// The shell's question (shell.tsx Ask): one longer than the rows it has
// scrolls with ↑/↓, what's above and below counted; n answers it at any
// point.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Ask } from '../src/shell.tsx';
import { KEY, terminal } from './terminal.ts';

const words = Array.from({ length: 60 }, (_, i) => `word${i}`).join(' ');

test('a question longer than its rows scrolls, what is above and below counted; one that fits is drawn whole', async () => {
	let done = 0;
	const t = terminal(<Ask question={{ text: `Flash it now? ${words} the end.`, yes: 'Flash', strong: true, onYes: () => assert.fail('not answered y') }} width={40} maxRows={9} onDone={() => done++} />, { columns: 42, rows: 20 });
	try {
		let f = await t.until(/↓ \d+ more/);
		assert.match(f, /Flash it now\?/);
		assert.doesNotMatch(f, /the end\./);
		assert.ok(f.split('\n').filter(l => l.trim()).length <= 9, 'within its rows');
		for (let n = 0; n < 30 && !t.frame().includes('the end.'); n++) await t.press(KEY.down);
		f = await t.until('the end.');
		assert.match(f, /↑ \d+ more/);
		assert.doesNotMatch(f, /↓ \d+ more/);
		assert.match(f, /y Flash · n cancel/);
		await t.press('n');
		await t.until(() => done === 1);
	} finally {
		t.unmount();
	}
	const u = terminal(<Ask question={{ text: 'Restart now?', yes: 'Restart', onYes: () => {} }} width={40} maxRows={9} onDone={() => {}} />, { columns: 42, rows: 20 });
	try {
		const f = await u.until('Restart now?');
		assert.doesNotMatch(f, /more/);
	} finally {
		u.unmount();
	}
});
