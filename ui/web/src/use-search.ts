// The search's workings, for every place it opens (the dialog now; the
// header and the menu as theme switches add them, core's theme-switches.ts):
// the query, the results by kind, the one chosen, the keys, and opening one.
// The markup is the caller's (search-list.tsx's, shared), so each place lays
// out the same list. The built-in forms come from the build's index of
// them (web/dev/search-index.ts), not the forms: a result's page loads
// when it's chosen.

import { addRecent, buildIndex, entryHash, groupByPage, groupResults, recentEntries, search, type SearchEntry, type SearchGroup, t, withPackagePages, wording } from '@sewr/core';
import { useEffect, useId, useMemo, useState } from 'preact/hooks';
import searchForms from 'virtual:sewr-search-index';
import type { SearchProps } from './search.tsx';
import { recentSearches as recent } from './storage.ts';

export const LIMIT = 30;

export interface SearchState {
	id: string;
	q: string;
	setQ: (q: string) => void;
	groups: SearchGroup[];     // what's listed: the results, or for no query the pages opened last
	shown: SearchEntry[];      // the same in the order listed
	results: number;           // how many results the query found (0 for none)
	at: number;
	setAt: (i: number) => void;
	option: (i: number) => string; // an entry's element id
	open: (e: SearchEntry | undefined) => void;
	// arrows choose, Enter opens; true when the key was the search's
	key: (e: KeyboardEvent) => boolean;
}

// byPage: the results by page in the menu's order (--search: menu), not by kind
export function useSearch({ pages, own, may, onOpen, onClose }: SearchProps, initial = '', byPage?: { path: string; title: string }[]): SearchState {
	const id = useId();
	const index = useMemo(() => buildIndex(withPackagePages(pages, own), searchForms(), may), [pages, own, may, wording.version]);
	const [q, setQ] = useState(initial);
	const [at, setAt] = useState(0);
	const found = useMemo(() => search(index, q, LIMIT), [index, q]);
	const groups = useMemo(() => {
		if (q.trim()) return byPage ? groupByPage(found, byPage) : groupResults(found);
		const last = recentEntries(index, recent.get() ?? []);
		return last.length ? [{ kind: 'page' as const, label: t('sewr.web.use-search.recent', 'Recent'), entries: last, recent: true }] : [];
	}, [index, q, found, byPage]);
	const shown = useMemo(() => groups.flatMap(g => g.entries), [groups]);
	useEffect(() => setAt(0), [q]);

	const open = (e: SearchEntry | undefined) => {
		if (!e) return;
		recent.set(addRecent(recent.get() ?? [], e.path));
		onClose();
		onOpen(entryHash(e));
	};
	const key = (e: KeyboardEvent) => {
		const n = shown.length;
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			if (n) setAt((at + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
		} else if (e.key === 'Home' && e.ctrlKey) setAt(0);
		else if (e.key === 'End' && e.ctrlKey) setAt(Math.max(0, n - 1));
		else if (e.key === 'Enter') open(shown[at]);
		else return false;
		e.preventDefault();
		return true;
	};
	return { id, q, setQ, groups, shown, results: q.trim() ? found.length : 0, at, setAt, option: i => `${id}-o${i}`, open, key };
}
