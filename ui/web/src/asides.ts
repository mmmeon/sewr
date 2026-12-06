// The kinds of aside shown (explanations, hints, examples, advice; core's
// setAsides, docs/i18n.md Kinds of text): the login's on the router where
// it keeps its preferences (core's accountAsides, session-job.tsx), else
// this browser's, for this router's address; a copy of the account's is
// kept here too, so the page starts with them. None until turned on (sewr
// settings, Extra text).
//
// What core words is left out while its kind is hidden ('' from aside());
// the web's own asides are elements with data-aside="kind", hidden by
// base.css while <html data-asides> doesn't list their kind.

import { ASIDE_KINDS, type AsideKind, asideShown, isAsideKind, onLocale, setAsides } from '@sewr/core';
import { stored } from './storage.ts';

const kept = stored<unknown>('sewr.asides');
export const localAsides = {
	get: (): AsideKind[] | undefined => {
		const v = kept.get();
		return Array.isArray(v) ? v.filter(isAsideKind) : undefined;
	},
	set: (v: AsideKind[]) => void kept.set(v),
};

const mark = () => {
	document.documentElement.dataset.asides = ASIDE_KINDS.filter(asideShown).join(' ');
};

// at the start: this browser's (the account's copy), then kept up to date
// (another tab's change, core's setAsides)
export function startAsides() {
	setAsides(localAsides.get() ?? []);
	mark();
	onLocale(mark);
	addEventListener('storage', e => {
		if (e.key === 'sewr.asides' || e.key === null) setAsides(localAsides.get() ?? []);
	});
}
