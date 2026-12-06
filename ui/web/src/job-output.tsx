// A job's output as it comes (the Packages page's, a log block's): its end
// shown and followed, unless scrolled up; a new job starts at its end
// again. In parts as it came, so a screen reader reads each new part
// (role="log"), not the whole output again.

import { appendLog, emptyLog, newLog } from '@sewr/core';
import { useEffect, useRef } from 'preact/hooks';

export function JobOutputView({ job, text, label, none }: { job?: string; text: string; label: string; none: string }) {
	const pre = useRef<HTMLPreElement>(null);
	const stick = useRef(true);
	useEffect(() => {
		stick.current = true;
	}, [job]);
	const log = useRef(emptyLog);
	const of = useRef(job);
	// another job's output is all new, whatever it has in common
	log.current = appendLog(of.current === job ? log.current : newLog(log.current), text);
	of.current = job;
	useEffect(() => {
		const el = pre.current;
		if (el && stick.current) el.scrollTop = el.scrollHeight;
	}, [text]);
	const scrolled = () => {
		const el = pre.current;
		if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
	};
	return (
		<pre ref={pre} class="diag-output mono package-output" onScroll={scrolled} tabIndex={0} role="log" aria-live="polite" aria-relevant="additions"
			aria-label={label}>{text ? log.current.chunks.map(c => <span key={c.key}>{c.text}</span>) : none}</pre>
	);
}
