import assert from 'node:assert/strict';
import { test } from 'node:test';
import { downloadFlash, flashFileName, flashNote, loadFlash } from '../src/flash.ts';
import { endpoint } from './router.ts';

const parts: any[] = [
	{ index: 0, name: 'u-boot', size: 262144, erasesize: 65536, readable: true },
	{ index: 3, name: 'rootfs_data', size: 300000, erasesize: 65536, readable: true, mounted: 'rw' },
	{ index: 5, name: 'art', size: 65536, erasesize: 65536, readable: false },
	{ index: -1, name: 'bad', size: 1, readable: true },
	{ index: 6, name: 'odd', size: 1, readable: true, mounted: 'maybe' },
];

test('flash: the partitions as the router lists them; none on a router without raw flash', async () => {
	const l = await loadFlash(endpoint(() => ({ result: [0, { partitions: parts }] })).ubus);
	assert.deepEqual(l.map(p => p.index), [0, 3, 5, 6]);
	assert.equal(l[1].mounted, 'rw');
	assert.equal(l[3].mounted, undefined);
	assert.deepEqual(await loadFlash(endpoint(() => ({ result: [0, { partitions: [] }] })).ubus), []);
	assert.equal(flashNote(l[0]), undefined);
	assert.match(flashNote(l[1])!, /mounted read-write/);
	assert.match(flashNote(l[2])!, /no \/dev\/mtdblock5/);
});

test('flash: a file name as LuCI gives it', () => {
	assert.equal(flashFileName('router', { index: 3, name: 'rootfs_data' }), 'router.mtd3.rootfs-data.bin');
	assert.equal(flashFileName('my router', { index: 0, name: 'u-boot env' }), 'my_router.mtd0.u-boot-env.bin');
});

test('flash: downloaded in chunks, checked against its size; read errors and a partition gone said', async () => {
	const bytes = new Uint8Array(300000).map((_, i) => i % 251);
	const r = endpoint(({ method, params }) => {
		if (method !== 'flash_read') return undefined;
		if (params.index !== 3) return { result: [4] };
		const part = bytes.subarray(params.offset, params.offset + 262144);
		const next = params.offset + part.length;
		return { result: [0, { data: Buffer.from(part).toString('base64'), offset: params.offset, next, size: bytes.length, end: next >= bytes.length }] };
	});
	const seen: number[] = [];
	const out = await downloadFlash(r.ubus, { ...parts[1], mounted: 'rw' } as any, { progress: n => seen.push(n) });
	assert.ok(out.length === bytes.length && out.every((b, i) => b === bytes[i]));
	assert.deepEqual(seen, [262144, 300000]);
	await assert.rejects(downloadFlash(r.ubus, { ...parts[0], index: 9 }), /no longer has mtd9/);
	await assert.rejects(downloadFlash(r.ubus, parts[2]), /no \/dev\/mtdblock5/);
	await assert.rejects(downloadFlash(endpoint(() => ({ result: [9] })).ubus, parts[0]), /Reading the partition failed/);
	const ctl = new AbortController();
	ctl.abort(new Error('left'));
	await assert.rejects(downloadFlash(r.ubus, parts[1] as any, { signal: ctl.signal }), /left/);
});
