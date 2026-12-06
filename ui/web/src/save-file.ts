// Files through the browser: bytes saved as a download, its type the
// client's (never the router's), and a picked file read as a textarea takes
// it: text, or bytes as base64.

import { BINARY_MAX, fileBytesText, t, TEXT_MAX } from '@sewr/core';

export function saveFile(name: string, bytes: Uint8Array, type = 'application/octet-stream') {
	saveBlob(name, new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
}

// a Blob (a download kept as it came) saved as a download
export function saveBlob(name: string, blob: Blob) {
	const url = URL.createObjectURL(blob);
	const a = document.createElement('a');
	a.href = url;
	a.download = name;
	document.body.append(a);
	a.click();
	a.remove();
	setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

// the file picked in a file input, as a textarea takes it (none picked:
// undefined); the input emptied at once, so the same file picked again is a
// change too
export async function pickedText(e: Event, binary?: boolean): Promise<{ text: string } | { error: string } | undefined> {
	const input = e.target as HTMLInputElement;
	const f = input.files?.[0];
	input.value = '';
	if (!f) return undefined;
	const max = binary ? BINARY_MAX : TEXT_MAX;
	if (f.size > max) return { error: t('sewr.web.save-file.is_larger_than_kib', '{name} is larger than {kib} KiB', { name: f.name, kib: max / 1024 }) };
	return fileBytesText(new Uint8Array(await f.arrayBuffer()), binary);
}
