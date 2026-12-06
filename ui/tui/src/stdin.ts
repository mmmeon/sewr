// One key at a time. Ink takes what one read of stdin brings as one input
// and makes one key of it: an Enter, a Ctrl-U and text typed after them
// that come in one read (a slow link, keys typed ahead) were one input
// that was no key at all, and lost. So the terminal's reads are cut into
// the keys and text in them before Ink sees them, each its own read, in
// order: an escape sequence whole (an arrow, a function key, a paste
// between its brackets), a control key alone, text as one.
//
// Text followed by one Enter (\r or \r\n) at the end of the read is the
// text, then Enter: typed ahead, or a value pasted with its newline,
// submitted. A paste of several lines (a line break before the last)
// stays one text, which a text field takes as one line, as before, and so
// does one character with its newline ("y\r" doesn't answer a question).
// Tab is always a key of its own.

import { type Keymap, KeyMapper, SEQUENCE_WAIT_MS } from './keymap.ts';

const ESC = '\x1b';
const PASTE_START = '\x1b[200~';
const PASTE_END = '\x1b[201~';

// eslint-disable-next-line no-control-regex
const control = (c: string) => /[\x00-\x1f\x7f]/.test(c);
const lineBreak = (c: string) => c === '\r' || c === '\n';

// where the escape sequence at i ends (past it); at the end of the chunk
// if it isn't complete there (Ink keeps that part until the rest comes)
function escapeEnd(s: string, i: number): number {
	if (s.startsWith(PASTE_START, i)) {
		const end = s.indexOf(PASTE_END, i + PASTE_START.length);
		return end < 0 ? s.length : end + PASTE_END.length;
	}
	let j = i + 1;
	if (s[j] === ESC) j++; // Alt with a sequence (ESC ESC [ A)
	if (j >= s.length) return s.length;
	// Escape, then a control key (Esc then Ctrl-C): not Alt with it
	if (control(s[j])) return j;
	if (s[j] === '[') {
		j++;
		if (s[j] === '[') j++; // legacy function keys (ESC [ [ A)
		for (; j < s.length; j++) {
			const c = s.charCodeAt(j);
			if (c === 0x24 && j === i + 3) return j + 1; // rxvt's shifted keys (ESC [ 2 $)
			if (c >= 0x40 && c <= 0x7e) return j + 1;
			if (c < 0x20 || c > 0x3f) return j; // not a sequence after all
		}
		return s.length;
	}
	if (s[j] === 'O') {
		for (j++; j < s.length; j++) {
			const c = s.charCodeAt(j);
			if (c >= 0x40 && c <= 0x7e) return j + 1;
			if (c !== 0x3b && (c < 0x30 || c > 0x39)) return j;
		}
		return s.length;
	}
	// Alt with a character: the escape and that character (a surrogate pair whole)
	const cp = s.codePointAt(j)!;
	return j + (cp > 0xffff ? 2 : 1);
}


// a chunk of input as the keys and text runs in it, in order
export function splitKeys(s: string): string[] {
	const out: string[] = [];
	let i = 0;
	while (i < s.length) {
		if (s[i] === ESC) {
			const end = escapeEnd(s, i);
			out.push(s.slice(i, end));
			i = end;
		} else if (control(s[i])) {
			out.push(s[i++]);
		} else {
			// text, and line breaks inside it or after it (a paste)
			let j = i;
			while (j < s.length && (!control(s[j]) || lineBreak(s[j]))) j++;
			const run = s.slice(i, j);
			// text, then one Enter at its end: the Enter a key of its own
			const enter = /^([^\r\n]{2,})(\r\n?)$/.exec(run);
			if (enter) out.push(enter[1], '\r');
			else out.push(run);
			i = j;
		}
	}
	return out;
}

// stdin as Ink reads it: on 'readable' Ink calls read() until it gives
// null. Each read() here first takes whatever the terminal sent and
// queues its pieces. The first read() of a round hands out one piece and
// sets given; the next one says null (ending Ink's round) and, if pieces
// are left, sets a timer (next, one at a time) that sends 'readable'
// again for the next round. Between rounds the app takes the piece in
// and draws it, so after an Enter opened a field the text after it goes
// into the field. The stream itself is returned, its read changed.
export function keyByKey<T extends { read: (size?: number) => unknown; emit: (event: string) => boolean }>(stdin: T, o: { map?: Keymap; typing?: () => boolean; onGoto?: (path: string) => void } = {}): T {
	const read = stdin.read.bind(stdin);
	const queue: string[] = [];
	// keys as what they stand for (keymap.ts), each when it's handed out:
	// an Enter that opened a field before it, the text after it is typed
	const mapper = new KeyMapper(o.map ?? new Map());
	let given = false; // this read's key handed out: the next read ends it
	let next: ReturnType<typeof setTimeout> | undefined;
	let wait: ReturnType<typeof setTimeout> | undefined;
	// the next key for Ink; a page to go to (gi) isn't one: it's gone to,
	// and the key after it is the next
	const nextPiece = (): string | undefined => {
		for (;;) {
			const out = nextOut();
			if (typeof out !== 'object') return out;
			o.onGoto?.(out.goto);
		}
	};
	const nextOut = () => {
		while (!mapper.pending && queue.length) mapper.feed(queue.shift()!, o.typing?.() ?? false);
		clearTimeout(wait);
		wait = undefined;
		// a key held for the rest of its sequence: itself once none comes
		if (mapper.holding && !queue.length) wait = setTimeout(() => {
			wait = undefined;
			mapper.flush();
			stdin.emit('readable');
		}, SEQUENCE_WAIT_MS);
		return mapper.take();
	};
	stdin.read = () => {
		for (let c; (c = read()) !== null;) queue.push(...splitKeys(String(c)));
		if (given) {
			given = false;
			if ((queue.length || mapper.pending) && !next) next = setTimeout(() => {
				next = undefined;
				stdin.emit('readable');
			});
			return null;
		}
		const piece = nextPiece();
		if (piece === undefined) return null;
		given = true;
		return piece;
	};
	return stdin;
}
