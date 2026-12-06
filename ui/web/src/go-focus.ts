// A search result's place on its page (?focus=config.section[.option],
// core's parseFocus), loaded only when an address has one: once the page's
// form shows it, scrolled to and focused. The section is found by its
// config and name (data-section, form.tsx), the field only in it (not in a
// section nested in it). A list's first row is opened for its field. A
// form in a tab not chosen has its tab chosen first. A field that doesn't
// show by then (another tab, hidden by a value) leaves
// its section's heading; no section, the page's top. Returns a stop.

import { type FocusSpec, parseFocus } from '@sewr/core';
import { focusMain } from './focus.ts';

// (with it, for the shell: one chunk)
export { parseFocus };

const sectionKey = (spec: FocusSpec) => `${spec.config}.${spec.section}`;

export function goToFocus(spec: FocusSpec, timeoutMs = 5000): () => void {
	let opened = false;
	// (sections may share a uci section: with an option, the one that has it)
	const sectionEl = () => {
		const all = [...document.querySelectorAll<HTMLElement>(`main [data-section="${CSS.escape(sectionKey(spec))}"]`)];
		const has = spec.option ? all.find(s => [...s.querySelectorAll(`[data-option="${CSS.escape(spec.option!)}"]`)].some(f => f.closest('[data-section]') === s)) : undefined;
		return has ?? all[0] ?? null;
	};
	const toSection = (section: HTMLElement | null) => {
		if (!section) return false;
		section.scrollIntoView({ block: 'start' });
		const heading = section.querySelector<HTMLElement>('h2, h3');
		if (heading) {
			heading.tabIndex = -1;
			heading.focus({ preventScroll: true });
		}
		return true;
	};
	const fieldIn = (section: HTMLElement) => [...section.querySelectorAll<HTMLElement>(`[data-option="${CSS.escape(spec.option!)}"]`)]
		.find(f => f.closest('[data-section]') === section);
	const attempt = (): boolean => {
		const section = sectionEl();
		if (!section) return false;
		// in a tab not chosen: its tab chosen, then found again once shown
		// (its panel's hidden going: watched below)
		const panel = section.closest<HTMLElement>('[role="tabpanel"][hidden]');
		if (panel) {
			document.getElementById(panel.getAttribute('aria-labelledby') ?? '')?.click();
			return false;
		}
		if (!spec.option) return toSection(section);
		const field = fieldIn(section);
		if (field) {
			// (in a group of fields folded away: opened)
			const folded = field.closest('details:not([open])');
			if (folded) folded.setAttribute('open', '');
			field.scrollIntoView({ block: 'center' });
			field.querySelector<HTMLElement>('input, select, textarea')?.focus({ preventScroll: true });
			return true;
		}
		// a list's rows are closed: its first one opened
		const closed = section.querySelector<HTMLButtonElement>('.row-toggle[aria-expanded="false"]');
		if (closed && !opened) {
			opened = true;
			closed.click();
		}
		return false;
	};
	if (attempt()) return () => {};
	const seen = new MutationObserver(() => {
		if (attempt()) stop();
	});
	const timer = setTimeout(() => {
		stop();
		if (toSection(sectionEl())) return;
		scrollTo(0, 0);
		focusMain({ preventScroll: true });
	}, timeoutMs);
	const stop = () => {
		seen.disconnect();
		clearTimeout(timer);
	};
	seen.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] });
	return stop;
}
