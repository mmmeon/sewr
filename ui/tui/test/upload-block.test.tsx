// An upload block in the terminal (core/test/fixtures/upload.json): a
// typed local path (a regular file, never a link) sent and checked, what
// the check said under it, Restore taking the upload's id once it passed;
// an earlier visit's upload said, with Check it and Remove it.
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { accessKey, pluginPageChecks, UPLOAD_BLOCK_PASSED, UPLOAD_CHUNK, UPLOAD_FIRST } from '@sewr/core';
import { readFileSync } from 'node:fs';
import { menuPage } from '../../core/test/ext-helpers.ts';
import { uploadPlugin } from '../../core/test/upload-plugin.ts';
import { uploadFile } from '../src/files.ts';
import { Keys } from '../src/keys.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { KEY, terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const TEXT = readFileSync(new URL('../../core/test/fixtures/upload.json', import.meta.url), 'utf8');
const CTRL_U = '\x15';

async function scratch(fn: (dir: string) => Promise<void>) {
	const dir = await mkdtemp(join(tmpdir(), 'sewr-upload-'));
	try {
		await fn(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}

function draw(o: Parameters<typeof uploadPlugin>[0] = {}) {
	const fake = uploadPlugin(o);
	const page = menuPage('upload.json', TEXT);
	const answers = new Map(pluginPageChecks(page).map(c => [accessKey(c), true]));
	const t = terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
			<PluginPageView {...viewProps(fake.r.ubus, { width: 98, height: 46 })} page={page} answers={answers} />
		</Keys.Provider>,
		{ columns: 100, rows: 48 },
	);
	return { t, ...fake };
}

// down (then up) until the cursor's line matches
async function downTo(t: ReturnType<typeof terminal>, line: RegExp) {
	for (let i = 0; i < 120; i++) {
		if (t.frame().split('\n').some(l => l.includes('›') && line.test(l))) return;
		await t.press(i < 60 ? KEY.down : KEY.up);
	}
	throw new Error(`the cursor never got to ${line}\n${t.frame()}`);
}

test('uploadFile: a regular file read a chunk at a time; a link or a directory refused', async () => {
	await scratch(async dir => {
		const p = join(dir, 'a.db');
		const bytes = Uint8Array.from({ length: UPLOAD_CHUNK + 7 }, (_, i) => i % 256);
		await writeFile(p, bytes);
		const f = await uploadFile(p);
		assert.equal(f.name, 'a.db');
		assert.equal(f.size, bytes.length);
		const o = await f.open();
		assert.ok(!(o.data instanceof Uint8Array), 'read as it goes');
		const r = o.data as Exclude<typeof o.data, Uint8Array>;
		assert.deepEqual(await r.read(UPLOAD_CHUNK, 7), bytes.subarray(UPLOAD_CHUNK));
		await o.close?.();
		await symlink(p, join(dir, 'link.db'));
		await assert.rejects(uploadFile(join(dir, 'link.db')), /is a link/);
		await assert.rejects(uploadFile(dir), /is a directory/);
		await assert.rejects(uploadFile(join(dir, 'none.db')), /There's no/);
	});
});

test('uploadFile: a file that grew between the check and the open is refused, not sent as a different size', async () => {
	await scratch(async dir => {
		const p = join(dir, 'a.db');
		await writeFile(p, new Uint8Array(100));
		const f = await uploadFile(p);
		assert.equal(f.size, 100);
		await appendFile(p, new Uint8Array(5));
		await assert.rejects(f.open(), /a\.db changed: give it again/);
	});
});

test('the page: a typed path sent and checked; the check\'s notes under it, the buttons on', async () => {
	await scratch(async dir => {
		const p = join(dir, 'stats.db');
		await writeFile(p, new Uint8Array(50000));
		const { t, calls } = draw();
		try {
			await t.until('A database to restore');
			assert.match(t.frame(), /A \.db or \.db\.gz file of at most 1 MiB/);
			assert.ok(t.frame().includes(UPLOAD_FIRST()), t.frame());
			await downTo(t, /File/);
			await t.press(KEY.enter, CTRL_U, p, KEY.enter);
			await downTo(t, /Upload and check/);
			await t.press(KEY.enter);
			await t.until(UPLOAD_BLOCK_PASSED());
			assert.match(t.frame(), /stats\.db \(49 KiB\) is on the router\./);
			assert.match(t.frame(), /3 tables, 1,204 rows/);
			assert.ok(!t.frame().includes(UPLOAD_FIRST()), t.frame());
			assert.deepEqual(calls.filter(c => c.startsWith('upload')), ['upload_info', 'upload', 'upload u1', 'upload_info']);
		} finally {
			t.unmount();
		}
	});
});

test('the page: a link typed is refused, nothing sent; an earlier visit\'s upload said', async () => {
	await scratch(async dir => {
		const p = join(dir, 'stats.db');
		await writeFile(p, new Uint8Array(10));
		await symlink(p, join(dir, 'link.db'));
		const { t, calls } = draw({ upload: { id: 'old', received: 500, size: 500 } });
		try {
			await t.until('A file you uploaded earlier (500 bytes) is still on the router.');
			assert.match(t.frame(), /Check it/);
			await downTo(t, /File/);
			await t.press(KEY.enter, CTRL_U, join(dir, 'link.db'), KEY.enter);
			await downTo(t, /Upload and check/);
			await t.press(KEY.enter);
			await t.until('is a link: give the file it leads to');
			assert.ok(!calls.includes('upload'));
			await downTo(t, /Check it/);
			await t.press(KEY.enter);
			await t.until(UPLOAD_BLOCK_PASSED());
			assert.match(t.frame(), /The file uploaded earlier \(500 bytes\) is on the router\./);
		} finally {
			t.unmount();
		}
	});
});
