// A page opened while another shows: the other stays until the new one is
// ready, then the new one shows in one step, not in stages ("Loading…",
// then each card as its reply comes); held-watch.ts says when, loaded
// after the first page (until then a page shows at once, as before).

import { type ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';

type Watch = typeof import('./held-watch.ts');
let watch: Watch | undefined;

// at: the page's address (a new one, a new page)
export function HeldPage({ at, children }: { at: string; children: ComponentChildren }) {
	const [front, setFront] = useState(at);
	// the shown page as last drawn, drawn on while the next one loads
	const shownNode = useRef<ComponentChildren>(children);
	const box = useRef<HTMLDivElement>(null);
	const holding = front !== at && !!watch;
	if (!holding) shownNode.current = children;

	// (before the first paint: one ready at once never shows hidden)
	useLayoutEffect(() => {
		if (!watch) void import('./held-watch.ts').then(m => (watch = m), () => {});
		return holding ? watch!.hold(front, at, box.current!, () => setFront(at)) : setFront(at);
	}, [at, holding]);

	// the shown page, then the next one hidden (base.css's .pages: a line
	// at the top meanwhile), each keyed: the next one's subtree is kept as
	// it's shown, not made again
	return <div class="pages" ref={box}>
		{holding && <div key={front}>{shownNode.current}</div>}
		<div key={at} hidden={holding}>{children}</div>
	</div>;
}
