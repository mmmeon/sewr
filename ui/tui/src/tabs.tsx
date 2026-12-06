// A page's tabs, as on the web (web/src/tabs.tsx): on the shell's line
// under the pages (or the page's first line without a shell), t and T go
// through them. The tab opened: the query's tab (?tab=id, as the web's
// address), else the one holding a search result's form (its configs),
// else the first. A page keeps what its other tabs hold (a form's edits);
// it only leaves their lines out.

import { type FocusSpec, parseFocus, t } from '@sewr/core';
import { useEffect, useState } from 'react';
import { cycle, keyHint, usePageInput } from './keys.ts';
import { type PageTabs, TabsLine, type ViewProps } from './parts.tsx';

export interface TabInfo<T extends string> {
	id: T;
	label: string;
	warn?: boolean;     // something to see there (an error)
	configs?: string[]; // the configs of the forms in it: a search result's opens it
	owns?: (focus: FocusSpec) => boolean; // a search result's place is in it (before configs: a form over several tabs)
}

export const TAB_KEYS = () => keyHint('t/T', t('sewr.tui.keys.hint.tab', 'tab'));

export function usePageTabs<T extends string>({ tabs: shellTabs, query }: Pick<ViewProps, 'tabs' | 'query'>, list: readonly TabInfo<T>[]) {
	const asked = (): T | undefined => {
		const byId = list.find(t => t.id === query?.tab)?.id;
		if (byId) return byId;
		const focus = parseFocus(query?.focus);
		return focus ? (list.find(t => t.owns?.(focus)) ?? list.find(t => t.configs?.includes(focus.config)))?.id : undefined;
	};
	const [chosen, setChosen] = useState<T | undefined>(asked);
	// opened again (another search result, a link to a tab)
	useEffect(() => {
		const t = asked();
		if (t) setChosen(t);
	}, [query, list.map(t => t.id).join()]);
	const tab = list.some(t => t.id === chosen) ? chosen! : list[0]?.id;
	const many = list.length > 1;
	const tabs: PageTabs = { tabs: list.map(t => ({ label: t.label, on: t.id === tab, warn: t.warn })), keys: TAB_KEYS() }; // (short: the tabs' names leave little room at 80 columns)
	const said = many ? JSON.stringify(tabs) : '';
	useEffect(() => shellTabs?.(many ? tabs : undefined), [said]);
	useEffect(() => () => shellTabs?.(undefined), []);
	usePageInput(input => {
		if (!many || (input !== 't' && input !== 'T')) return;
		setChosen(cycle(list, list.findIndex(t => t.id === tab), input === 'T').id);
	});
	return {
		tab,
		// the tabs' line, where there's no shell to show it
		line: many && !shellTabs ? <TabsLine tabs={tabs} /> : undefined,
		keys: many ? TAB_KEYS() : undefined,
		choose: setChosen,
	};
}
