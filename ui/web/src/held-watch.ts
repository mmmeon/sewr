// What held-page.tsx loads after the first page, to keep the last page up
// until the next one is ready. Ready: no card loading (a card aria-busy,
// or "Loading…": data-loading; a page busy over data kept from an earlier
// visit has its data) and, if the page was seen before, what it had then
// there again: each block (a card by its title, a note), so one shown
// only once a reply says so counts too (the Interfaces page's notes of
// what packages add, a card only some routers have). Or HOLD_MS gone by:
// then it shows as it is, and each card still loading keeps the height it
// had last time, as the page does, so nothing below it moves when its
// data comes.

import { stored } from './storage.ts';

// how long the last page stays for the next (then its stages show, as
// before); base.css's .pages says one's on its way after a moment
const HOLD_MS = 300;
// how long kept heights hold a page that is still loading
const RESERVE_MS = 5000;

const LOADING = '.card[aria-busy="true"], [data-loading]';
const WATCH: MutationObserverInit = { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-busy', 'data-loading'] };

// what a page had when last left: its height, its cards' by title, its
// blocks (blocks())
type Layout = { h: number; cards: { t: string; h: number }[]; b?: string[] };
const kept = stored<Record<string, Layout>>('sewr-layout', () => sessionStorage);
const KEEP = 40;

// each part of a page (a card, a note above them): its kind and heading
const blocks = (host: Element) => [...host.querySelectorAll('.page > *')]
	.map(e => `${e.tagName}.${e.className}:${e.querySelector('h2')?.textContent ?? ''}`);

const titled = (host: Element) => [...host.querySelectorAll<HTMLElement>('section.card')]
	.map(c => ({ el: c, t: c.querySelector('h2')?.textContent?.trim() ?? '' }))
	.filter(c => c.t);

// a page being left: its cards, for its next visit (not one still
// loading, nor one never shown: hidden, no height)
function remember(at: string, host: HTMLElement) {
	if (host.hidden || !host.offsetHeight || host.querySelector(LOADING)) return;
	const all = kept.get() ?? {};
	delete all[at];
	all[at] = { h: host.offsetHeight, cards: titled(host).map(c => ({ t: c.t, h: c.el.offsetHeight })), b: blocks(host) };
	const ks = Object.keys(all);
	for (const k of ks.slice(0, Math.max(0, ks.length - KEEP))) delete all[k];
	kept.set(all);
}

function ready(host: HTMLElement, last?: Layout) {
	if (host.querySelector(LOADING)) return false;
	if (!last) return true;
	// (each as many times as then)
	const has = blocks(host);
	return (last.b ?? []).every(k => {
		const i = has.indexOf(k);
		return i >= 0 && !!has.splice(i, 1);
	});
}

// the next page (at), hidden, the shown one (from) remembered, both in
// box (held-page.tsx):
// show() once it's ready or HOLD_MS has gone by; at once if it's ready
// now (seen before, its data kept). A page not seen before: ready once a
// frame goes by with no card loading (a reply's second round starts in
// that time). Shown before it's ready: reserve(). A stop.
export function hold(from: string, at: string, box: HTMLElement, show: () => void): () => void {
	const host = box.lastElementChild as HTMLElement;
	remember(from, box.firstElementChild as HTMLElement);
	const last = kept.get()?.[at];
	// (a search result's setting, scrolled to and focused once its page
	// shows it: at once)
	if (/[?&]focus=/.test(location.hash) || (last && ready(host, last))) {
		show();
		return () => {};
	}
	let frame = 0;
	const check = () => {
		cancelAnimationFrame(frame);
		frame = requestAnimationFrame(() => {
			if (ready(host, last)) frame = requestAnimationFrame(() => ready(host, last) && show());
		});
	};
	const watch = new MutationObserver(check);
	watch.observe(host, WATCH);
	const timer = setTimeout(() => {
		show();
		reserve(host, last);
	}, HOLD_MS);
	check();
	return () => {
		watch.disconnect();
		clearTimeout(timer);
		cancelAnimationFrame(frame);
	};
}

// a page shown while it loads (its wait already had: base.css shows its
// "Loading…" at once): the heights it had last time (last), it and each
// card still loading, until it's ready (or RESERVE_MS)
function reserve(host: HTMLElement, last: Layout | undefined) {
	host.dataset.late = '';
	const heights = new Map(last?.cards.map(c => [c.t, c.h]));
	const set = new Set<HTMLElement>();
	const apply = () => {
		if (ready(host, last)) return stop();
		if (!last) return;
		host.style.minBlockSize = `${last.h}px`;
		for (const c of titled(host)) {
			const h = heights.get(c.t);
			if (h && (c.el.matches(LOADING) || c.el.querySelector('[data-loading]'))) {
				c.el.style.minBlockSize = `${h}px`;
				set.add(c.el);
			} else if (set.delete(c.el)) c.el.style.minBlockSize = '';
		}
	};
	const watch = new MutationObserver(apply);
	const timer = setTimeout(() => stop(), RESERVE_MS);
	function stop() {
		watch.disconnect();
		clearTimeout(timer);
		host.style.minBlockSize = '';
		delete host.dataset.late;
		for (const el of set) el.style.minBlockSize = '';
		set.clear();
	}
	watch.observe(host, WATCH);
	apply();
}
