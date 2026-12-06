// What live regions say: screen readers read every change of one, so a
// countdown is said in steps and a growing output only as what was added.

// the seconds a countdown says: every 30 s above a minute, every 10 s
// above 10, then 10 and 5 (a 90 s countdown says nine things)
export function spokenSeconds(left: number): number {
	if (!(left > 0)) return 0;
	const step = left > 60 ? 30 : left > 10 ? 10 : 5;
	return Math.ceil(left / step) * step;
}

// A growing output as chunks: each new part its own element (a new key),
// which a role="log" region with aria-relevant="additions" reads alone.
// Past max chunks the oldest merge into one, which keeps its key (a text
// change of it isn't read).
export interface LogChunks {
	text: string;
	chunks: { key: number; text: string }[];
	next: number; // the next chunk's key
}

export const emptyLog: LogChunks = { text: '', chunks: [], next: 0 };

const HEAD = 128; // what's compared to find where a shortened text starts

// What of prev stays in a text that lost prev's start: where in prev the
// text starts and for how long they agree, up to prev's end or within its
// last line, which may have been written over (undefined: it doesn't).
function overlap(prev: string, text: string): { from: number; kept: number } | undefined {
	const head = text.slice(0, HEAD);
	if (!head) return undefined;
	let tries = 16; // (a text of one character repeated would match everywhere)
	for (let at = prev.indexOf(head, 1); at >= 0 && tries--; at = prev.indexOf(head, at + 1)) {
		let n = head.length;
		while (at + n < prev.length && n < text.length && prev[at + n] === text[n]) n++;
		if (prev.indexOf('\n', at + n) < 0) return { from: at, kept: n };
	}
	return undefined;
}

function commonStart(a: string, b: string): number {
	let n = 0;
	while (n < a.length && n < b.length && a[n] === b[n]) n++;
	// never half a line of another job's: a whole line in common at least
	return a.lastIndexOf('\n', n - 1) >= 0 ? n : 0;
}

// the chunks' text from from to to, keys kept
function slice(chunks: LogChunks['chunks'], from: number, to: number): LogChunks['chunks'] {
	const out: LogChunks['chunks'] = [];
	let at = 0;
	for (const c of chunks) {
		const start = Math.max(from - at, 0), end = Math.min(to - at, c.text.length);
		if (end > start) out.push(start === 0 && end === c.text.length ? c : { key: c.key, text: c.text.slice(start, end) });
		at += c.text.length;
	}
	return out;
}

// where a new job's output starts: its keys go on, so what it brings is added, not a change of what was there
export const newLog = (prev: LogChunks): LogChunks => ({ ...emptyLog, next: prev.next });

export function appendLog(prev: LogChunks, text: string, max = 200): LogChunks {
	if (text === prev.text) return prev;
	let next = prev.next;
	let chunks: LogChunks['chunks'];
	if (prev.text && text.startsWith(prev.text)) chunks = [...prev.chunks, { key: next++, text: text.slice(prev.text.length) }];
	else {
		// the output's start dropped (what's left comes first), or its last
		// line written over (what's before it stays): what stayed keeps its
		// chunks, so only what's new is announced
		const { from, kept } = overlap(prev.text, text) ?? { from: 0, kept: commonStart(prev.text, text) };
		if (kept) {
			chunks = slice(prev.chunks, from, from + kept);
			if (text.length > kept) chunks.push({ key: next++, text: text.slice(kept) });
		} else chunks = text ? [{ key: next++, text }] : []; // another job
	}
	if (chunks.length > max) {
		const n = chunks.length - max + 1;
		chunks = [{ key: chunks[0].key, text: chunks.slice(0, n).map(c => c.text).join('') }, ...chunks.slice(n)];
	}
	return { text, chunks, next };
}
