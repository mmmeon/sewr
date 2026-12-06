// A package's plugin with an upload (fixtures/upload.json's upload-sewr),
// as sewr.upload's store keeps one (one at a time, chunks at its end, its
// check kept only on a pass, any later chunk clearing it; a gap, a resent
// chunk or one past the size, bad base64 or more than a chunk answering
// INVALID_ARGUMENT, a wrong id NOT_FOUND, and a first chunk dropping the
// upload there was, too_big included), with restore
// refusing an unchecked upload and using it up: for the upload block's
// tests in both clients.
import { endpoint } from './router.ts';

const CHUNK = 36864; // sewr.upload's

export function uploadPlugin(o: { max?: number; upload?: object; other?: number; check?: (id: string) => unknown } = {}) {
	let cur: { id: string; received: number; size: number; checked?: boolean } | undefined = o.upload as never;
	let n = 0;
	const calls: string[] = [];
	const chunks: number[] = [];
	const r = endpoint(c => {
		if (c.object !== 'upload-sewr') return undefined;
		const p = (c.params ?? {}) as any;
		calls.push(`${c.method}${p.id !== undefined ? ` ${p.id}` : ''}`);
		switch (c.method) {
			case 'status': return { result: [0, { database: 4096 }] };
			case 'upload_info': return {
				result: [0, {
					max: o.max ?? 1048576, chunk: 36864, idle: 600,
					...(cur ? { upload: { id: cur.id, received: cur.received, size: cur.size, checked: !!cur.checked } } : o.other !== undefined ? { other_upload: { received: o.other } } : {}),
				}],
			};
			case 'upload': {
				// (as sewr.upload's parse: bad base64, no bytes or more than a chunk, a
				// bad offset, a first chunk without its size: INVALID_ARGUMENT)
				const ok = typeof p.data === 'string' && p.data.length > 0 && p.data.length % 4 === 0 && /^[A-Za-z0-9+/]+={0,2}$/.test(p.data);
				const len = ok ? Buffer.from(p.data, 'base64').length : 0;
				if (!ok || len > CHUNK || !Number.isInteger(p.offset) || p.offset < 0 || (p.offset === 0 && (!Number.isInteger(p.size) || p.size < len))) return { result: [2] };
				chunks.push(len);
				if (p.offset === 0) {
					cur = undefined; // (another upload goes, and with too_big too)
					if (p.size > (o.max ?? 1048576)) return { result: [0, { refused: 'too_big', max: o.max ?? 1048576 }] };
					cur = { id: `u${++n}`, received: 0, size: p.size };
				} else if (!cur || cur.id !== p.id) return { result: [4] };
				else if (p.offset !== cur.received || cur.received + len > cur.size) return { result: [2] };
				cur.received += len;
				cur.checked = false;
				return { result: [0, { id: cur.id, received: cur.received, max: o.max ?? 1048576 }] };
			}
			case 'check_upload':
				if (!cur || cur.id !== p.id) return { result: [4] };
				if (cur.received !== cur.size) return { result: [0, { refused: 'incomplete', received: cur.received, size: cur.size }] };
			{
				// (as sewr-firmware's: `valid: true` on a pass, and the check kept only then)
				const out: any = o.check?.(p.id) ?? { valid: true, size: cur.size, notes: ['3 tables, 1,204 rows'] };
				cur.checked = out?.valid === true && out.error === undefined && out.refused === undefined;
				return { result: [0, out] };
			}
			case 'discard':
				if (!cur || cur.id !== p.id) return { result: [4] };
				cur = undefined;
				return { result: [0, { discarded: true }] };
			case 'restore':
				if (!cur || cur.id !== p.id) return { result: [0, { error: 'no such upload' }] };
				if (!cur.checked) return { result: [0, { refused: 'unchecked' }] };
				cur = undefined;
				return { result: [0, {}] };
			case 'import': return { result: [0, { done: true }] };
			default: return undefined;
		}
	});
	return { r, calls, chunks, now: () => cur };
}

