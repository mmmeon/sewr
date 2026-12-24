// The sidebar or the bar, for a theme that lays out a sidebar (base.css is
// one column; the reference theme's sidebar is the one to copy). The
// page's header is a sidebar beside the page when the theme's grid for it
// fits in the window, else a bar above it, its menu opened by its toggle
// (base.css has the toggle's workings). CSS can't decide that, so this
// measures and sets data-nav on the layout before the browser paints:
// "rail" or "bar", or none when the theme has no grid for it. Paper is the
// bar where a theme has one, whatever was measured (what fits the window
// says nothing of the paper), so a theme's bar is its print layout.
//
// The measure is of a copy: a layout of the same tag and class, as wide as
// the real one and out of sight, right after it, holding a clone of the
// header and an empty page. It's a sidebar (data-nav="rail"), so the
// theme's CSS says what the sidebar's and the page's least widths are,
// rules by data-nav included, and core's navFits reads the grid's columns.
// (So a rule that sizes the sidebar can't depend on the page's content:
// the copy's is empty.) The real layout is never laid out as anything but
// what it is: making it a sidebar for a moment would lay the page out again
// at its least width, which costs on a long page and moves scrollers that
// hold less at that width.

import { narrowWindow, navFits } from '@sewr/core';
import type { RefObject } from 'preact';
import { useLayoutEffect, useState } from 'preact/hooks';

// "rail" when the theme's sidebar and the page fit in the layout's width,
// "bar" when they don't; when the theme lays out no sidebar (no grid:
// base.css alone, Tacit), "narrow" in a narrow window, else undefined
type Mode = 'rail' | 'bar' | 'narrow' | undefined;
function mode(layout: HTMLElement, header: HTMLElement): Mode {
	const width = layout.getBoundingClientRect().width;
	const probe = document.createElement(layout.tagName);
	probe.className = layout.className;
	probe.dataset.nav = 'rail';
	if (layout.dataset.page) probe.dataset.page = layout.dataset.page;
	probe.setAttribute('aria-hidden', 'true');
	probe.inert = true;
	probe.style.cssText = `position:fixed;top:0;left:0;width:${width}px;height:0;min-height:0;overflow:hidden;visibility:hidden;pointer-events:none`;
	probe.append(copy(header), Object.assign(document.createElement('div'), { className: 'main' }));
	// (right after the layout, where a selector by ancestry or order expects
	// one; it's out again in the same task, before anything can read or change
	// the page, and it's inert and hidden, so it's no second main or layout
	// to a user, a screen reader, or the page's own code)
	layout.after(probe);
	try {
		// (one read of its style: no grid, no sidebar)
		const style = getComputedStyle(probe);
		if (style.display !== 'grid') return narrowWindow(windowWidth(), parseFloat(getComputedStyle(document.documentElement).fontSize)) ? 'narrow' : undefined;
		return navFits(style.gridTemplateColumns, width) ? 'rail' : 'bar';
	} finally {
		probe.remove();
	}
}

const windowWidth = () => document.documentElement.clientWidth;

// the header to measure: a clone without what a copy mustn't have
function copy(header: HTMLElement): HTMLElement {
	const clone = header.cloneNode(true) as HTMLElement;
	// what a copy mustn't have: ids twice, a field that takes focus as it
	// arrives, a password typed (a clone keeps what's typed, and its width
	// doesn't depend on it); and what a clone doesn't keep: a select's choice
	for (const e of [clone, ...clone.querySelectorAll('[id], [autofocus]')]) {
		e.removeAttribute('id');
		e.removeAttribute('autofocus');
	}
	for (const e of clone.querySelectorAll<HTMLInputElement>('input[type=password]')) e.value = '';
	const was = header.querySelectorAll('select');
	clone.querySelectorAll('select').forEach((e, i) => (e.selectedIndex = was[i].selectedIndex));
	return clone;
}

// a stylesheet: a link to one, or a style
const sheet = (n: Node | null): boolean => n instanceof HTMLStyleElement || (n instanceof HTMLLinkElement && n.relList.contains('stylesheet'));

// Returned too, for the menu at the foot of a narrow window (tab-bar.tsx):
// "narrow" as well, which isn't in data-nav (the theme has no bar to lay
// out; data-bar says the rest). At first as index.html's frame has it
// (core's shell-boot.ts), which the first render takes over
export function useNavMode(layout: RefObject<HTMLElement | null>): Mode {
	const [now, setNow] = useState((): Mode => {
		const frame = document.querySelector<HTMLElement>('#app > .layout')?.dataset;
		return frame?.nav as Mode ?? (frame?.bar ? 'narrow' : undefined);
	});
	useLayoutEffect(() => {
		const el = layout.current;
		if (!el) return;
		const header = el.querySelector<HTMLElement>('.site-header');
		if (!header) return;
		// (printing: the file's head says what paper is)
		let printing = false;
		// (the first: index.html's frame had it, which the app's first render
		// took off; focus in its menu stays where it is)
		let first = true;
		const decide = () => {
			if (!el.isConnected) return;
			const was = el.dataset.nav;
			const measured = mode(el, header);
			const firstTime = first;
			first = false;
			setNow(printing && measured === 'rail' ? 'bar' : measured);
			const nav = measured === 'narrow' ? undefined : printing && measured ? 'bar' : measured;
			if (nav === was) return;
			// where focus is, before anything hides it
			const inMenu = !!document.activeElement?.closest('.menu');
			if (nav) el.dataset.nav = nav;
			else delete el.dataset.nav;
			const toggle = el.querySelector<HTMLInputElement>('.menu-toggle input');
			if (!toggle || printing) return;
			// the menu is open or shut by the toggle in the bar only: shut
			// otherwise, so it isn't open when the bar comes back; focus in a
			// menu that's now shut goes to the toggle that opens it
			if (nav !== 'bar') toggle.checked = false;
			else if (inMenu && !firstTime) toggle.focus({ preventScroll: true });
		};
		decide();
		const beforePrint = () => { printing = true; decide(); };
		const afterPrint = () => { printing = false; decide(); };
		addEventListener('beforeprint', beforePrint);
		addEventListener('afterprint', afterPrint);
		// the width changes (the window, zoom, a phone turned), not the
		// height. The window's resize, not a ResizeObserver of the layout,
		// which the browser reports a loop for when the switch changes the
		// layout's height; the event comes before the frame is laid out, so
		// there's no frame in the wrong mode either.
		// (both widths: a theme may hold the layout to a column)
		const widths = () => `${el.getBoundingClientRect().width} ${windowWidth()}`;
		let width = widths();
		const resized = () => {
			const now = widths();
			if (now !== width) decide();
			width = now;
		};
		addEventListener('resize', resized);
		// what the sidebar holds changes: the menu's pages, the name, the
		// session's (its menus load later); not the menu toggle, which is made
		// again with each page
		const changed = new MutationObserver(records => {
			if (records.some(r => !(r.target instanceof Element ? r.target : r.target.parentElement)?.closest('.menu-toggle'))) decide();
		});
		changed.observe(header, { childList: true, subtree: true, characterData: true });
		// what it's set in: a theme's stylesheet as it's added, changed or
		// removed, and a style's text; not the head's other elements
		// (a link that stops being one by a change of rel is told by what rel
		// was)
		const sheets = new MutationObserver(records => {
			const changes = (r: MutationRecord) => sheet(r.target) || [...r.addedNodes, ...r.removedNodes].some(sheet)
				|| (r.attributeName === 'rel' && !!r.oldValue?.split(/\s+/).includes('stylesheet'));
			if (records.some(changes)) decide();
		});
		sheets.observe(document.head, { childList: true, subtree: true, attributes: true, attributeOldValue: true, attributeFilter: ['href', 'rel', 'media', 'disabled'] });
		// a stylesheet has loaded, or hasn't (then what's there stays, and
		// the sidebar is measured as it is)
		const loaded = (e: Event) => sheet(e.target as Node) && decide();
		document.addEventListener('load', loaded, true);
		document.addEventListener('error', loaded, true);
		// and the fonts
		document.fonts?.addEventListener('loadingdone', decide);
		void document.fonts?.ready.then(decide);
		return () => {
			removeEventListener('resize', resized);
			removeEventListener('beforeprint', beforePrint);
			removeEventListener('afterprint', afterPrint);
			changed.disconnect();
			sheets.disconnect();
			document.removeEventListener('load', loaded, true);
			document.removeEventListener('error', loaded, true);
			document.fonts?.removeEventListener('loadingdone', decide);
		};
	}, []);
	return now;
}
