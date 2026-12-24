// The colour scheme and the theme, as chosen on the sewr settings page
// and kept in localStorage: this browser's own choice, else the account's
// default (a copy session-job.tsx keeps of what the router has for the
// login, told by APPEARANCE_EVENT). index.html's scripts (core's
// themeBootScript and styleBootScript, put there by vite.config.ts) apply
// both before the page paints; this, loaded once the page has rendered
// (theme-load.ts), keeps them up to date (other tabs, the system's scheme, a theme installed or
// removed) and gives the browser's bar its colour.
//
// The scheme: the system's (auto), or light or dark; data-theme is the
// choice, data-darkmode what the stylesheets paint by (core/src/theme.ts).
// The theme, the look over base.css: the installed ones are listed in
// themes/index.json (core/src/styles.ts), fetched here and kept, so the
// boot script links the chosen one next time; this links it when that
// changed.

import {
	APPEARANCE_EVENT, parseStyles, parseThemePref, pickStyle, resolveTheme, type Style, STYLE_DEFAULT_KEY, STYLE_KEY, styleHref, STYLES_KEY, storedStyles, THEME_BG, THEME_DEFAULT_KEY, THEME_KEY,
	type ThemePref,
} from '@sewr/core';
import { useEffect, useState } from 'preact/hooks';
import { stored } from './storage.ts';

const saved = stored<ThemePref>(THEME_KEY);
const savedStyle = stored<string>(STYLE_KEY);
const savedStyles = stored<unknown>(STYLES_KEY);
const defaultScheme = stored<ThemePref>(THEME_DEFAULT_KEY);
const defaultStyle = stored<string>(STYLE_DEFAULT_KEY);
const schemeNow = () => parseThemePref(saved.get() ?? defaultScheme.get());
const styleChoice = () => savedStyle.get() ?? defaultStyle.get();
const dark = typeof matchMedia === 'function' ? matchMedia('(prefers-color-scheme: dark)') : undefined;

let current = schemeNow();
let styles = parseStyles(savedStyles.get());
let style = pickStyle(styles, styleChoice());

function apply() {
	const root = document.documentElement;
	if (current === 'auto') delete root.dataset.theme;
	else root.dataset.theme = current;
	const scheme = resolveTheme(current, !!dark?.matches);
	root.dataset.darkmode = String(scheme === 'dark');
	// the theme's stylesheet, after base's (the boot script's link if
	// there's one)
	style = pickStyle(styles, styleChoice());
	let link = document.getElementById('sewr-style') as HTMLLinkElement | null;
	if (!style) link?.remove();
	else {
		if (!link) {
			link = document.createElement('link');
			link.rel = 'stylesheet';
			link.id = 'sewr-style';
			document.head.append(link);
		}
		if (link.getAttribute('href') !== styleHref(style.name)) link.href = styleHref(style.name);
		// pnpm dev: vite puts base.css in a <style> at the end of the head,
		// after the boot script's link; a theme comes after base
		if (import.meta.env.DEV && link.nextElementSibling) document.head.append(link);
	}
	// the browser's bar: the theme's background, or base's; per media
	// query for auto, else the chosen scheme's
	const bg = style?.bg ?? THEME_BG;
	for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
		meta.content = bg[current === 'auto' ? meta.dataset.scheme as 'light' | 'dark' : scheme];
	}
	listeners.forEach(fn => fn());
}

// every useAppearance on the page, to render again
const listeners = new Set<() => void>();

addEventListener('storage', e => {
	if (e.key === THEME_KEY || e.key === STYLE_KEY || e.key === STYLES_KEY || e.key === THEME_DEFAULT_KEY || e.key === STYLE_DEFAULT_KEY || e.key === null) {
		current = schemeNow();
		styles = parseStyles(savedStyles.get());
		apply();
	}
});
// the account's default changed (this tab's copy written)
addEventListener(APPEARANCE_EVENT, () => {
	current = schemeNow();
	apply();
});
// auto follows the system as it changes
dark?.addEventListener?.('change', apply);
apply();

// the installed themes: none (404) is base alone; no answer (offline)
// keeps the list as it was
fetch('themes/index.json', { cache: 'no-cache' })
	.then(r => (r.ok ? r.json() : r.status === 404 ? {} : Promise.reject()))
	.then(v => {
		styles = parseStyles(v);
		savedStyles.set(styles.length ? storedStyles(styles) : undefined);
		apply();
	}, () => {});

// What the settings page shows and changes: the colour scheme and look
// in effect (look: a theme's name, '' for none), whether this browser has
// a choice of its own (else it follows the account's default, or Auto and
// pickStyle's theme), and the themes installed
export interface Appearance {
	scheme: ThemePref;
	look: string;
	own: boolean;
	styles: readonly Style[];
}

export function useAppearance(): Appearance {
	const [, render] = useState(0);
	useEffect(() => {
		const fn = () => render(n => n + 1);
		listeners.add(fn);
		return () => void listeners.delete(fn);
	}, []);
	return { scheme: current, look: style?.name ?? '', own: saved.get() !== undefined || savedStyle.get() !== undefined, styles };
}

// this browser's own choice: the scheme, the look; both kept, so neither follows the default any more
function choose(scheme: ThemePref, look: string) {
	saved.set(scheme);
	savedStyle.set(look);
	current = scheme;
	apply();
}
export const setScheme = (s: ThemePref) => choose(s, style?.name ?? '');
export const setLook = (name: string) => choose(current, name);

// this browser's choice dropped: the account's default (or Auto and pickStyle's theme) from now on
export function followDefault() {
	saved.set(undefined);
	savedStyle.set(undefined);
	current = schemeNow();
	apply();
}
