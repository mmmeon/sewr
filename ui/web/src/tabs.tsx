// A page's tabs, as LuCI splits a page (as in the terminal: tui/src/tabs.tsx):
// the tab in the hash (#/path?tab=id, the first tab without), followed
// while the page is open. Every tab's panel stays (hidden while another is
// chosen: a form's edits last), named by its tab, so a search result in one
// chooses it (go-focus.ts). A page that shows only the chosen tab's
// panel says which tab holds a search result's place (owns), as the
// terminal does: that tab opens for it (single: then only its panel is
// there to be controlled). As the WAI-ARIA tabs pattern has it: the arrow
// keys, Home and End move between the tabs, only the chosen one in the
// tab order.

import { type FocusSpec, parseFocus, protect, t } from '@sewr/core';
import { useEffect, useId, useState } from 'preact/hooks';
import { hashParts } from './pages.ts';

export type TabInfo<T extends string> = { id: T; label: string; warn?: boolean; owns?: (focus: FocusSpec) => boolean };

export function useTabs<T extends string>(path: string, tabs: readonly TabInfo<T>[], label: string, single = false) {
	const first = tabs[0]?.id;
	const uid = useId();
	const tabOf = () => {
		const q = hashParts().query;
		const focus = parseFocus(q.get('focus'));
		return tabs.find(t => t.id === q.get('tab'))?.id ?? (focus && tabs.find(t => t.owns?.(focus))?.id) ?? first;
	};
	const [tab, setTab] = useState<T | undefined>(tabOf);
	useEffect(() => {
		setTab(tabOf());
		const follow = () => hashParts().path === path && setTab(tabOf());
		addEventListener('hashchange', follow);
		return () => removeEventListener('hashchange', follow);
	}, [tabs.map(t => t.id).join()]);
	const choose = (t: T, byHand: boolean) => {
		setTab(t);
		// a search result's place goes once another tab is chosen by hand
		// (not by go-focus.ts, choosing the one it's in)
		const q = hashParts().query;
		if (byHand) q.delete('focus');
		if (t === first) q.delete('tab'); else q.set('tab', t);
		const s = q.toString();
		history.replaceState(null, '', `#${path}${s ? `?${s}` : ''}`);
	};
	const shown = tabs.some(t => t.id === tab) ? tab : first;
	const move = (e: KeyboardEvent, i: number) => {
		const to = { ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: tabs.length - 1 }[e.key];
		// with a modifier the key is the browser's (Alt+← is Back)
		if (to === undefined || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
		e.preventDefault();
		const next = tabs[(to + tabs.length) % tabs.length].id;
		choose(next, true);
		document.getElementById(`${uid}-${next}`)?.focus();
	};
	const bar = tabs.length > 1 && (
		<div class="tabs" role="tablist" aria-label={label}>
			{tabs.map((tab, i) => (
				<button key={tab.id} id={`${uid}-${tab.id}`} type="button" role="tab" class="link" aria-selected={shown === tab.id} tabIndex={shown === tab.id ? 0 : -1}
					aria-controls={!single || shown === tab.id ? `${uid}-panel-${tab.id}` : undefined} onClick={e => choose(tab.id, e.isTrusted)} onKeyDown={e => move(e, i)}>
					{tab.label}{tab.warn && <><span class="error" data-state="bad" aria-hidden="true"> ⚠</span><span class="sr-only"> {protect('error', t('sewr.web.tabs.has_errors', '(has errors)'))}</span></>}
				</button>
			))}
		</div>
	);
	const panel = (id: T) => ({ id: `${uid}-panel-${id}`, class: 'tab-panel', role: 'tabpanel' as const, hidden: shown !== id, 'aria-labelledby': `${uid}-${id}` });
	return { tab: shown, bar, panel, choose };
}
