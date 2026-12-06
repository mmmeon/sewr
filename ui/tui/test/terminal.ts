// A terminal for Ink in the tests: what's drawn (each frame, colours
// stripped) and keys typed, as ink-testing-library does it, without the
// dependency.
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { render } from 'ink';
import type { ReactNode } from 'react';
import { keyByKey } from '../src/stdin.ts';
import { type Keymap, setKeymap } from '../src/keymap.ts';
import { goto, typing } from '../src/keys.ts';

class Stdout extends EventEmitter {
	isTTY = true;
	columns: number;
	rows: number;
	frames: string[] = [];

	constructor(columns: number, rows: number) {
		super();
		this.columns = columns;
		this.rows = rows;
	}

	// (done: once written, as Ink waits for before it says the app has ended)
	write = (frame: string, done?: () => void) => {
		queueMicrotask(() => done?.());
		// not a frame: a mode turned on or off (bracketed paste, while a text is typed)
		if (/^(\x1b\[\?[0-9;]+[hl])+$/.test(frame)) return true;
		this.frames.push(frame);
		return true;
	};
}

class Stdin extends EventEmitter {
	isTTY = true;
	#data: string[] = [];
	setRawMode() {}
	setEncoding() {}
	resume() {}
	pause() {}
	ref() {}
	unref() {}
	read = () => this.#data.shift() ?? null;

	type(s: string) {
		this.#data.push(s);
		this.emit('readable');
	}
}

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07/g;

// the characters a frame wrote outside ASCII, its escape sequences left out
export const notAscii = (raw: string) => raw.replace(ANSI, '').match(/[^\x20-\x7e\n]/gu) ?? [];

// Ink's chalk: its colour level, which a test terminal (no TTY) has at
// none (no colours, no inverse); fn with it at 16 colours
const chalk: { level: number } = (await import(pathToFileURL(createRequire(import.meta.resolve('ink')).resolve('chalk')).href)).default;
export async function styled<T>(fn: () => Promise<T>): Promise<T> {
	const level = chalk.level;
	chalk.level = 1;
	try {
		return await fn();
	} finally {
		chalk.level = level;
	}
}

export const KEY = {
	up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D',
	enter: '\r', escape: '\x1b', tab: '\t', backTab: '\x1b[Z', backspace: '\x7f', space: ' ',
};

const tick = () => new Promise(r => setTimeout(r, 5));

export function terminal(node: ReactNode, { columns = 100, rows = 40, map }: { columns?: number; rows?: number; map?: Keymap } = {}) {
	const stdout = new Stdout(columns, rows);
	// read key by key, as main.tsx has it
	setKeymap(map ?? new Map());
	const stdin = keyByKey(new Stdin(), { map, typing, onGoto: goto });
	const app = render(node, {
		stdout: stdout as unknown as NodeJS.WriteStream, stdin: stdin as unknown as NodeJS.ReadStream, stderr: stdout as unknown as NodeJS.WriteStream,
		debug: true, exitOnCtrlC: false, patchConsole: false,
	});
	const frame = () => (stdout.frames.at(-1) ?? '').replace(ANSI, '');
	return {
		frame,
		// the last frame as written, sequences and all (an escape sequence
		// a value brought wouldn't show in frame())
		raw: () => stdout.frames.at(-1) ?? '',
		// every frame as written
		raws: () => [...stdout.frames],
		// every frame drawn so far
		frames: () => stdout.frames.map(f => f.replace(ANSI, '')),
		// keys, one at a time, letting the app take each in (an Escape alone
		// waits for Ink to tell it from the start of a sequence)
		async press(...keys: string[]) {
			for (const k of keys) {
				stdin.type(k);
				await tick();
				if (k === KEY.escape) await new Promise(r => setTimeout(r, 60));
			}
		},
		// keys one after another with no time between: none drawn before the next
		async burst(...keys: string[]) {
			for (const k of keys) stdin.type(k);
			await tick();
		},
		async type(text: string) {
			for (const ch of text) await this.press(ch);
		},
		// until the frame has the text (or fn says so), at most ms
		async until(want: string | RegExp | ((f: string) => boolean), ms = 3000) {
			const test = typeof want === 'function' ? want : (f: string) => (typeof want === 'string' ? f.includes(want) : want.test(f));
			// (not Date: a test may mock it, and a wait that fails would never end)
			const end = performance.now() + ms;
			while (!test(frame())) {
				if (performance.now() > end) throw new Error(`not on screen: ${String(want)}\n--- frame:\n${frame()}`);
				await tick();
			}
			return frame();
		},
		unmount: () => app.unmount(),
		// once the app has ended (useApp's exit)
		exited: () => app.waitUntilExit(),
	};
}
