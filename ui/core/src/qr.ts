import { t } from './i18n.ts';
import { protect } from './locale.ts';
// A QR code encoder for short texts (a WireGuard peer's configuration):
// byte mode (UTF-8), error correction level M, the smallest version that
// fits (1–40), the mask with the lowest penalty, as ISO/IEC 18004 has it.
// Written for sewr after Project Nayuki's QR Code generator (MIT), whose
// structure it follows; no code copied. Its own module, so only the page
// that draws a code loads it.

// codewords of error correction per block, and blocks, at level M, by version
const ECC_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28];
const BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49];
const LEVEL_M_BITS = 0; // the format's 2 bits for level M

// modules for data and error correction (not function patterns)
function rawModules(ver: number): number {
	let n = (16 * ver + 128) * ver + 64;
	if (ver >= 2) {
		const align = Math.floor(ver / 7) + 2;
		n -= (25 * align - 10) * align - 55;
		if (ver >= 7) n -= 36;
	}
	return n;
}

const dataCodewords = (ver: number) => Math.floor(rawModules(ver) / 8) - ECC_PER_BLOCK[ver] * BLOCKS[ver];

// --- Reed–Solomon over GF(256), polynomial 0x11D

function gfMul(x: number, y: number): number {
	let z = 0;
	for (let i = 7; i >= 0; i--) {
		z = (z << 1) ^ ((z >>> 7) * 0x11d);
		z ^= ((y >>> i) & 1) * x;
	}
	return z;
}

function rsDivisor(degree: number): number[] {
	const r = new Array<number>(degree).fill(0);
	r[degree - 1] = 1;
	let root = 1;
	for (let i = 0; i < degree; i++) {
		for (let j = 0; j < r.length; j++) {
			r[j] = gfMul(r[j], root);
			if (j + 1 < r.length) r[j] ^= r[j + 1];
		}
		root = gfMul(root, 0x02);
	}
	return r;
}

function rsRemainder(data: number[], divisor: number[]): number[] {
	const r = divisor.map(() => 0);
	for (const b of data) {
		const factor = b ^ (r.shift() as number);
		r.push(0);
		divisor.forEach((c, i) => (r[i] ^= gfMul(c, factor)));
	}
	return r;
}

// --- the code

export class QrTooLong extends Error {
	constructor() {
		super(protect('error', t('sewr.core.qr.too_long_for_a_qr', 'Too long for a QR code')));
		this.name = 'QrTooLong';
	}
}

// The modules, row by row (true: dark), without the quiet zone (4 modules
// wide around it, which whoever draws it adds)
export function qrEncode(text: string): boolean[][] {
	const bytes = [...new TextEncoder().encode(text)];
	let ver = 1;
	const bitsFor = (v: number) => 4 + (v < 10 ? 8 : 16) + bytes.length * 8;
	while (bitsFor(ver) > dataCodewords(ver) * 8) if (++ver > 40) throw new QrTooLong();
	const cap = dataCodewords(ver) * 8;

	// the bits: mode (byte), length, the bytes, a terminator, padding
	const bits: number[] = [];
	const put = (v: number, n: number) => {
		for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1);
	};
	put(4, 4);
	put(bytes.length, ver < 10 ? 8 : 16);
	for (const b of bytes) put(b, 8);
	put(0, Math.min(4, cap - bits.length));
	put(0, (8 - (bits.length % 8)) % 8);
	for (let pad = 0xec; bits.length < cap; pad ^= 0xec ^ 0x11) put(pad, 8);
	const data: number[] = [];
	for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));

	// split into blocks, each with its error correction, interleaved
	const blocks = BLOCKS[ver], eccLen = ECC_PER_BLOCK[ver];
	const raw = Math.floor(rawModules(ver) / 8);
	const short = blocks - (raw % blocks), shortLen = Math.floor(raw / blocks);
	const div = rsDivisor(eccLen);
	const parts: number[][] = [];
	for (let i = 0, k = 0; i < blocks; i++) {
		const len = shortLen - eccLen + (i < short ? 0 : 1);
		const d = data.slice(k, k + len);
		k += len;
		const ecc = rsRemainder(d, div);
		if (i < short) d.push(0); // a placeholder, skipped below
		parts.push([...d, ...ecc]);
	}
	const codewords: number[] = [];
	for (let i = 0; i < parts[0].length; i++) parts.forEach((p, j) => {
		if (i !== shortLen - eccLen || j >= short) codewords.push(p[i]);
	});

	const size = ver * 4 + 17;
	const dark = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
	const fn = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
	const set = (x: number, y: number, on: boolean) => {
		dark[y][x] = on;
		fn[y][x] = true;
	};

	// timing patterns, finders, alignment patterns
	for (let i = 0; i < size; i++) {
		set(6, i, i % 2 === 0);
		set(i, 6, i % 2 === 0);
	}
	const finder = (x: number, y: number) => {
		for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
			const d = Math.max(Math.abs(dx), Math.abs(dy)), xx = x + dx, yy = y + dy;
			if (xx >= 0 && xx < size && yy >= 0 && yy < size) set(xx, yy, d !== 2 && d !== 4);
		}
	};
	finder(3, 3);
	finder(size - 4, 3);
	finder(3, size - 4);
	const align = alignmentPositions(ver);
	for (let i = 0; i < align.length; i++) for (let j = 0; j < align.length; j++) {
		if ((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0)) continue;
		for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(align[i] + dx, align[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
	}
	// the format bits' places (filled per mask), the version bits
	format(dark, set, size, 0);
	if (ver >= 7) {
		let rem = ver;
		for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
		const v = (ver << 12) | rem;
		for (let i = 0; i < 18; i++) {
			const on = ((v >>> i) & 1) !== 0, a = size - 11 + (i % 3), b = Math.floor(i / 3);
			set(a, b, on);
			set(b, a, on);
		}
	}

	// the codewords, in the zigzag
	let i = 0;
	for (let right = size - 1; right >= 1; right -= 2) {
		if (right === 6) right = 5;
		for (let v = 0; v < size; v++) for (let j = 0; j < 2; j++) {
			const x = right - j, upward = ((right + 1) & 2) === 0, y = upward ? size - 1 - v : v;
			if (fn[y][x] || i >= codewords.length * 8) continue;
			dark[y][x] = ((codewords[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
			i++;
		}
	}

	// the mask with the lowest penalty
	let best: boolean[][] | undefined, bestScore = Infinity;
	for (let m = 0; m < 8; m++) {
		const g = dark.map(r => [...r]);
		for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fn[y][x] && MASKS[m](x, y)) g[y][x] = !g[y][x];
		format(g, (x, y, on) => (g[y][x] = on), size, m);
		const score = penalty(g);
		if (score < bestScore) {
			best = g;
			bestScore = score;
		}
	}
	return best!;
}

const MASKS: ((x: number, y: number) => boolean)[] = [
	(x, y) => (x + y) % 2 === 0,
	(_, y) => y % 2 === 0,
	x => x % 3 === 0,
	(x, y) => (x + y) % 3 === 0,
	(x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
	(x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
	(x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
	(x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function alignmentPositions(ver: number): number[] {
	if (ver === 1) return [];
	const n = Math.floor(ver / 7) + 2;
	const step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
	const out = [6];
	for (let pos = ver * 4 + 10; out.length < n; pos -= step) out.splice(1, 0, pos);
	return out;
}

// the format bits (level M, mask), both copies, and the dark module
function format(_g: boolean[][], set: (x: number, y: number, on: boolean) => void, size: number, mask: number): void {
	const data = (LEVEL_M_BITS << 3) | mask;
	let rem = data;
	for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
	const bits = ((data << 10) | rem) ^ 0x5412;
	const bit = (i: number) => ((bits >>> i) & 1) !== 0;
	for (let i = 0; i <= 5; i++) set(8, i, bit(i));
	set(8, 7, bit(6));
	set(8, 8, bit(7));
	set(7, 8, bit(8));
	for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
	for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
	for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
	set(8, size - 8, true);
}

// ISO 18004's penalty: runs of five or more, 2×2 blocks, finder-like
// patterns, the share of dark modules
function penalty(g: boolean[][]): number {
	const size = g.length;
	let score = 0;
	const lines = (get: (a: number, b: number) => boolean) => {
		for (let a = 0; a < size; a++) {
			let run = 0, prev = false;
			const seq: boolean[] = [];
			for (let b = 0; b < size; b++) {
				const c = get(a, b);
				if (b > 0 && c === prev) run++;
				else {
					if (run >= 5) score += run - 2;
					run = 1;
				}
				prev = c;
				seq.push(c);
			}
			if (run >= 5) score += run - 2;
			// 1:1:3:1:1 with four light modules on a side (outside the code counts as light)
			const at = (k: number) => k >= 0 && k < size && seq[k];
			for (let b = -4; b < size; b++) {
				const core = at(b) && !at(b + 1) && at(b + 2) && at(b + 3) && at(b + 4) && !at(b + 5) && at(b + 6);
				if (!core) continue;
				const before = [1, 2, 3, 4].every(d => !at(b - d)), after = [7, 8, 9, 10].every(d => !at(b + d));
				if (before || after) score += 40;
			}
		}
	};
	lines((y, x) => g[y][x]);
	lines((x, y) => g[y][x]);
	for (let y = 0; y < size - 1; y++) for (let x = 0; x < size - 1; x++) {
		const c = g[y][x];
		if (c === g[y][x + 1] && c === g[y + 1][x] && c === g[y + 1][x + 1]) score += 3;
	}
	const darkCount = g.reduce((n, r) => n + r.filter(Boolean).length, 0);
	const total = size * size;
	score += (Math.ceil(Math.abs(darkCount * 20 - total * 10) / total) - 1) * 10;
	return score;
}

// --- drawn

// a text's code, or what's said instead
export function qrMatrix(text: string): { matrix: boolean[][] } | { say: string } {
	try {
		return { matrix: qrEncode(text) };
	} catch (e) {
		if (e instanceof QrTooLong) return { say: e.message };
		throw e;
	}
}

// an SVG path of the dark modules (1 unit each), the quiet zone around: a
// square of size + 8 units
export function qrSvgPath(m: boolean[][]): string {
	let d = '';
	m.forEach((row, y) => row.forEach((on, x) => {
		if (on) d += `M${x + 4} ${y + 4}h1v1h-1z`;
	}));
	return d;
}

// lines of block characters, two module rows per line (▀ ▄ █), with a
// quiet zone; dark modules drawn as the terminal's foreground
export function qrBlocks(m: boolean[][], quiet = 2): string[] {
	const size = m.length + quiet * 2;
	const at = (x: number, y: number) => x >= quiet && y >= quiet && x < size - quiet && y < size - quiet && m[y - quiet][x - quiet];
	const out: string[] = [];
	for (let y = 0; y < size; y += 2) {
		let line = '';
		for (let x = 0; x < size; x++) {
			const top = at(x, y), bottom = at(x, y + 1);
			line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
		}
		out.push(line);
	}
	return out;
}
