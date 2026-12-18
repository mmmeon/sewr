import { perLocaleList, t } from './i18n.ts';
// The web UI's colour scheme: the system's (auto) or one chosen, kept in
// the browser (localStorage). The page is light or dark by its <html>'s
// data-darkmode, as luci-theme-minimal's header.ut sets it (no
// light-dark() or media queries in the CSS, so older browsers get the
// same colours); data-theme is the choice, absent for auto. (Which theme,
// the look, is styles.ts.)

export type ThemePref = 'auto' | 'light' | 'dark';

export const THEME_PREFS: readonly (readonly [ThemePref, string])[] = perLocaleList(() => ([['auto', t('sewr.core.theme.auto', 'Auto')], ['light', t('sewr.core.theme.light', 'Light')], ['dark', t('sewr.core.theme.dark', 'Dark')]]));

// a stored preference; anything else (nothing stored, an old or odd value)
// is auto
export function parseThemePref(v: unknown): ThemePref {
	return v === 'light' || v === 'dark' ? v : 'auto';
}

export function resolveTheme(pref: ThemePref, systemDark: boolean): 'light' | 'dark' {
	return pref === 'auto' ? (systemDark ? 'dark' : 'light') : pref;
}

// where the choice is kept (as JSON, web/src/storage.ts): this browser's
// own, and the account's default (prefs.ts, a copy kept at sign-in), what
// a browser without its own choice follows
export const THEME_KEY = 'sewr.theme';
export const THEME_DEFAULT_KEY = 'sewr.theme.default';
// told on the window when the account's default changed (the web's copy written)
export const APPEARANCE_EVENT = 'sewr-appearance';

// the page's background on base.css alone (the system's Canvas, as
// browsers paint it), for the browser's bar; a theme gives its own
export const THEME_BG = { light: '#fff', dark: '#121212' } as const;

// index.html's script, run before the page paints (vite.config.ts puts it
// there): the stored choice (this browser's, else the account's default),
// and light or dark from it or the system
export function themeBootScript(): string {
	return `try { var t = JSON.parse(localStorage.getItem(${JSON.stringify(THEME_KEY)})); if (t == null) t = JSON.parse(localStorage.getItem(${JSON.stringify(THEME_DEFAULT_KEY)})); } catch (e) {}
var r = document.documentElement;
if (t === 'light' || t === 'dark') r.dataset.theme = t;
var d; try { d = matchMedia('(prefers-color-scheme: dark)').matches; } catch (e) { d = false; }
r.dataset.darkmode = String(t === 'dark' || (t !== 'light' && d));`;
}
