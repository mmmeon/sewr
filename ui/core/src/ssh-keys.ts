// Root's authorized SSH keys as the sewr-system plugin lists them
// (`keys`): each line that's a key of a type it takes, its blob checked.
// Its own module, without sha256.ts (fingerprints are admin.ts'): the
// Health page's count needs only which keys root can sign in with.

import { fromBase64 } from './base64.ts';

export interface PublicKey {
	type: string;
	key: string;      // base64
	comment: string;
	fingerprint: string; // SHA256:… as ssh-keygen -l shows it
	bits?: number;    // RSA
}

export interface AuthorizedKey extends PublicKey {
	line: number;     // in the file, from 1
	options?: string; // OpenSSH options before the key (command=…)
}

// an SSH string in a blob at off: its bytes and where the next starts
export function sshString(b: Uint8Array, off: number): { data: Uint8Array; next: number } | undefined {
	if (off + 4 > b.length) return undefined;
	const n = new DataView(b.buffer, b.byteOffset + off, 4).getUint32(0);
	if (off + 4 + n > b.length) return undefined;
	return { data: b.subarray(off + 4, off + 4 + n), next: off + 4 + n };
}

// how many SSH strings a key's blob has, its type first: ed25519 (key),
// RSA (e, n), ECDSA (curve, point), security keys (… and the application)
const KEY_PARTS: Record<string, number> = {
	'ssh-ed25519': 2, 'ssh-rsa': 3, 'ecdsa-sha2-nistp256': 3, 'ecdsa-sha2-nistp384': 3, 'ecdsa-sha2-nistp521': 3,
	'sk-ssh-ed25519@openssh.com': 3, 'sk-ecdsa-sha2-nistp256@openssh.com': 4,
};

// the blob of a key of this type (its parts, nothing after them; a cut
// copy isn't one), or undefined if it isn't one
export function keyBlob(type: string, b64: string): Uint8Array | undefined {
	if (b64.length < 16 || !Object.hasOwn(KEY_PARTS, type)) return undefined;
	const blob = fromBase64(b64);
	if (!blob) return undefined;
	let off = 0;
	for (let i = 0; i < KEY_PARTS[type]; i++) {
		const part = sshString(blob, off);
		if (!part || (i === 0 && new TextDecoder().decode(part.data) !== type)) return undefined;
		off = part.next;
	}
	return off === blob.length ? blob : undefined;
}


// a key line as listed: its blob checked (blob), where the router has it
export interface KeyLine {
	type: string;
	key: string;      // base64
	comment: string;
	line: number;     // in the file, from 1
	options?: string; // OpenSSH options before the key
	blob: Uint8Array;
}

export function keyLines(r: { keys?: any[] } | undefined): KeyLine[] {
	return (r?.keys ?? []).flatMap((k: any): KeyLine[] => {
		const blob = typeof k?.type === 'string' && typeof k?.key === 'string' ? keyBlob(k.type, k.key) : undefined;
		if (!blob) return [];
		return [{ type: k.type, key: k.key, comment: typeof k.comment === 'string' ? k.comment : '', line: Number(k.line) || 0, ...(typeof k.options === 'string' ? { options: k.options } : {}), blob }];
	});
}

// The keys root can sign in with as they are: dropbear takes the first
// line with a key's blob, so a key whose first line has options (a
// command= or restrict one is for something else) isn't, whatever lines
// after it say. One of each, by its first line.
export function plainKeys<K extends { key: string; line: number; options?: string }>(keys: K[] | undefined): K[] {
	const first = new Map<string, K>();
	for (const k of [...keys ?? []].sort((a, b) => a.line - b.line)) if (!first.has(k.key)) first.set(k.key, k);
	return [...first.values()].filter(k => !k.options);
}
