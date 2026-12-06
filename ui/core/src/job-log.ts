// A job as a client says it, and its output as both clients draw it.
// Polling it (JobOutput, takeJobOutput, pollJob) is the client's
// (client.ts). Packages' apk jobs (packages.ts) and a page's `log` block
// (views/plugin-page.ts) read it the same way. Small, without the checker.

import { type Job, jobFrom } from './client.ts';
import { replacedLine, shownLine, shownText } from './format-value.ts';

// a job as a plugin's reply says it, as a client shows it (undefined:
// none, or not one a client can say): the client's jobFrom, with an id
// that shows on a line and a title cleaned for the screen
export type LogJob = Job;

export function logJob(r: unknown): LogJob | undefined {
	const j = jobFrom(r);
	if (!j || !shownLine(j.id)) return undefined;
	return {
		id: j.id, running: j.running, ...(j.code !== undefined ? { code: j.code } : {}),
		...(j.title?.trim() ? { title: shownText(j.title.slice(0, 200)) } : {}),
	};
}

// A job's output as both clients draw it: line by line, a line a carriage
// return wrote over shows what was written last, the rest as a log's
// message is. (By hand: a regular expression over a run of them is quadratic.)
export const logText = (text: string) => replacedLine(text.split('\n').map(l => {
	let end = l.length;
	while (end && l[end - 1] === '\r') end--;
	return l.slice(end ? l.lastIndexOf('\r', end - 1) + 1 : 0, end);
}).join('\n'));

// the end of a text, at most max bytes: from a line's start where there's
// one in what's left, on a character's anyway
export function textTail(text: string, max: number): string {
	if (text.length * 3 <= max) return text; // (a UTF-16 unit is at most 3 bytes of UTF-8)
	const bytes = new TextEncoder().encode(text);
	if (bytes.length <= max) return text;
	let from = bytes.length - max;
	while ((bytes[from] & 0xc0) === 0x80) from++;
	const tail = new TextDecoder().decode(bytes.subarray(from));
	return tail.slice(tail.indexOf('\n') + 1) || tail;
}
