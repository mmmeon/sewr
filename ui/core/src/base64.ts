// Strict base64 to bytes: its own module, for what needs it without
// sha256.ts (the SSH keys' blobs on the Health page's count).

// strict base64 (with padding) to bytes; undefined if it isn't
export function fromBase64(s: string): Uint8Array | undefined {
	if (!/^[A-Za-z0-9+/]*={0,2}$/.test(s) || s.length % 4) return undefined;
	try {
		return Uint8Array.from(atob(s), c => c.charCodeAt(0));
	} catch {
		return undefined;
	}
}
