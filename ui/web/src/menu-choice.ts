// The menu as the login has it (core's menu-groups.ts): the one a narrow
// window gets, and the pages' groups. The account's on the router where it
// keeps the login's preferences, else this browser's, for this router's
// address; a copy of the account's is kept here too, so the page (and
// index.html's script, core's shell-boot.ts) starts with it.

import { type AccountPrefsStore, type MenuChoice, MENU_CHOICE_KEY, parseMenuChoice } from '@sewr/core';
import { useEffect, useState } from 'preact/hooks';
import { stored } from './storage.ts';

const kept = stored<unknown>(MENU_CHOICE_KEY);
let now = parseMenuChoice(kept.get());
const listeners = new Set<() => void>();

function put(v: MenuChoice) {
	const next = parseMenuChoice(v);
	if (JSON.stringify(next) === JSON.stringify(now)) return;
	now = next;
	listeners.forEach(fn => fn());
}
// (another tab's change)
addEventListener('storage', e => {
	if (e.key === MENU_CHOICE_KEY || e.key === null) put(parseMenuChoice(kept.get()));
});

const keep = (v: MenuChoice) => {
	kept.set(Object.keys(v).length ? v : undefined);
	put(v);
};

// the account's, once the router has said, and as it changes
export function followAccountMenu(prefs: AccountPrefsStore): () => void {
	return prefs.subscribe(() => {
		if (prefs.ready) keep(prefs.state.prefs.menu ?? {});
	});
}

export function useMenuChoice(): MenuChoice {
	const [choice, set] = useState(now);
	useEffect(() => {
		const fn = () => set(now);
		listeners.add(fn);
		fn();
		return () => void listeners.delete(fn);
	}, []);
	return choice;
}

// changed here, and on the router if it keeps it; a key undefined is the default
export function setMenuChoice(change: MenuChoice, prefs: AccountPrefsStore | undefined) {
	const merge = (v: MenuChoice | undefined) => parseMenuChoice({ ...v, ...change });
	keep(merge(now));
	void prefs?.update('menu', merge).catch(() => {});
}
