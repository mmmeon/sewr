// A QR code read back from what the terminal drew, for the tests: its
// modules from a frame in ASCII mode, and what a scanner (zbarimg, if
// it's installed) makes of them.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// A QR code as a frame draws it in ASCII mode (spaces, dark ones in
// inverse on black-on-white): its modules, row by row (true: dark), each
// module two cells; the quiet zone included, nothing else of the frame
export function qrFromFrame(raw: string): boolean[][] {
	const rows: boolean[][] = [];
	for (const line of raw.split('\n')) {
		let fg = '', bg = '', inverse = false;
		const cells: (boolean | undefined)[] = [];
		for (const [, params, ch] of line.matchAll(/\x1b\[([0-9;]*)m|([^\x1b])/g)) {
			if (ch !== undefined) {
				const back = inverse ? fg : bg;
				cells.push(ch === ' ' && back === '30' ? true : ch === ' ' && back === '37' ? false : undefined);
				continue;
			}
			for (const p of (params || '0').split(';')) {
				if (p === '0' || p === '') fg = bg = '', inverse = false;
				else if (p === '7') inverse = true;
				else if (p === '27') inverse = false;
				else if (p === '39') fg = '';
				else if (p === '49') bg = '';
				else if (/^3[0-7]$/.test(p)) fg = p;
				else if (/^4[0-7]$/.test(p)) bg = String(Number(p) - 10);
			}
		}
		const start = cells.findIndex(c => c !== undefined);
		if (start < 0) continue;
		let end = start;
		while (end < cells.length && cells[end] !== undefined) end++;
		const run = cells.slice(start, end) as boolean[];
		if (run.length % 2) throw new Error(`a QR line of ${run.length} cells: ${line}`);
		const modules = run.filter((_, k) => k % 2 === 0);
		if (run.some((c, k) => c !== modules[k >> 1])) throw new Error(`a module's two cells differ: ${line}`);
		rows.push(modules);
	}
	return rows;
}

// a QR code's modules with a quiet zone of 2 around them, as the terminal draws it
export const quietZone = (m: boolean[][]) => {
	const blank = () => new Array<boolean>(m.length + 4).fill(false);
	return [blank(), blank(), ...m.map(r => [false, false, ...r, false, false]), blank(), blank()];
};

// what zbarimg (zbar) reads in a picture of the modules, 6 pixels a module; undefined: no zbarimg here
export function zbar(modules: boolean[][]): string | undefined {
	try {
		execFileSync('zbarimg', ['--version'], { stdio: 'ignore' });
	} catch {
		return undefined;
	}
	const s = 6, n = modules.length * s;
	const rows = Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_, x) => (modules[Math.floor(y / s)][Math.floor(x / s)] ? 1 : 0)).join(' '));
	const dir = mkdtempSync(join(tmpdir(), 'sewr-qr-'));
	try {
		writeFileSync(join(dir, 'qr.pbm'), `P1\n${n} ${n}\n${rows.join('\n')}\n`);
		return execFileSync('zbarimg', ['-q', '--raw', join(dir, 'qr.pbm')], { encoding: 'utf8' }).replace(/\n$/, '');
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
