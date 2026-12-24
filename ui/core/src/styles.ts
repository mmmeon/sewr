// Themes (the look over base.css) are packages of their own (sewr-theme-*),
// found at runtime: each installs themes/NAME.css and themes/NAME.json
// under the web root, and their install scripts list them all in
// themes/index.json, { NAME: { label, bg: { light, dark } }, ... }, which
// the page fetches once it runs. The choice is kept in localStorage
// (STYLE_KEY: a name, or '' for none, base alone), and the list as last
// fetched (STYLES_KEY, by name as in index.json), so index.html's script
// links the theme before the page paints. Nothing chosen, or the chosen
// one gone: the reference theme, else the first by name, so that
// installing another doesn't change the look. None installed: base alone.

export interface Style {
	name: string;
	label: string;
	// its background, for the browser's bar (else base's, THEME_BG)
	bg?: { light: string; dark: string };
}

export const STYLE_KEY = 'sewr.style';
export const STYLE_DEFAULT_KEY = 'sewr.style.default'; // the account's default (prefs.ts), when this browser has no choice of its own
export const STYLES_KEY = 'sewr.styles';
// the theme when none is chosen, if it's installed
const FIRST_STYLE = 'reference';

const STYLE_NAME = /^[a-z0-9][a-z0-9-]*$/;
// a colour the browser's bar can take as it is: #hex or a colour function
// (rgb(), hsl(), hwb(), lab(), lch(), oklab(), oklch(), color(),
// color-mix(), relative colours too), two levels of parentheses inside,
// nothing that needs the page (var(), env(), attr(), currentColor); no names
export const COLOUR = /^(?:#[0-9a-f]{3,8}|(?![^]*\b(?:(?:var|env|attr)\(|currentcolor\b))(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\((?:[\w\s.,%/#+*-]|\((?:[\w\s.,%/#+*-]|\([\w\s.,%/#+*-]*\))*\))*\))$/i;

// themes/index.json (or the stored copy), by name; an entry with an odd
// name or shape is left out, an odd bg dropped
export function parseStyles(v: unknown): Style[] {
	if (!v || typeof v !== 'object' || Array.isArray(v)) return [];
	const colour = (c: unknown): c is string => typeof c === 'string' && COLOUR.test(c);
	return Object.entries(v as Record<string, unknown>)
		.filter(([name, e]) => STYLE_NAME.test(name) && name !== 'index' && !!e && typeof e === 'object' && !Array.isArray(e))
		.map(([name, e]) => {
			const { label, bg } = e as { label?: unknown; bg?: { light?: unknown; dark?: unknown } };
			const light = bg?.light, dark = bg?.dark;
			return { name, label: typeof label === 'string' && label ? label : name, ...(colour(light) && colour(dark) ? { bg: { light, dark } } : {}) };
		})
		.sort((a, b) => (a.name < b.name ? -1 : 1));
}

// the list as stored (and as index.json has it)
export const storedStyles = (styles: readonly Style[]) => Object.fromEntries(styles.map(({ name, ...s }) => [name, s]));

// the theme to load: the chosen one if it's there, none if none was
// chosen, else the reference theme, else the first
export function pickStyle(styles: readonly Style[], choice: unknown): Style | undefined {
	if (choice === '') return undefined;
	return styles.find(s => s.name === choice) ?? styles.find(s => s.name === FIRST_STYLE) ?? styles[0];
}

export const styleHref = (name: string) => `themes/${name}.css`;

// index.html's script after its stylesheet (so a theme comes after base):
// pickStyle's theme from the stored list and choice, written into the page
// while it's being parsed (document.write: a parser's stylesheet, which
// every browser waits for before painting; blocking="render" says so too),
// so it paints themed, and the browser's bar given its bg (by data-theme,
// which themeBootScript has set, else per media query, as theme.tsx
// does). The list is one the page stored (parsed already); the name and
// colours are checked again all the same.
export function styleBootScript(): string {
	return `try { var l = JSON.parse(localStorage.getItem(${JSON.stringify(STYLES_KEY)})), c = JSON.parse(localStorage.getItem(${JSON.stringify(STYLE_KEY)})); if (c == null) c = JSON.parse(localStorage.getItem(${JSON.stringify(STYLE_DEFAULT_KEY)})); } catch (e) {}
var n = l && typeof l === 'object' && !Array.isArray(l) && c !== '' ? ([c, ${JSON.stringify(FIRST_STYLE)}].filter(function (k) { return Object.prototype.hasOwnProperty.call(l, k); })[0] || Object.keys(l).sort()[0]) : null;
if (typeof n === 'string' && ${STYLE_NAME}.test(n)) {
	document.write('<link rel="stylesheet" id="sewr-style" blocking="render" href="themes/' + n + '.css">');
	var b = l[n] && l[n].bg, h = document.documentElement.dataset;
	if (b && ${COLOUR}.test(b.light) && ${COLOUR}.test(b.dark)) {
		var m = document.querySelectorAll('meta[name="theme-color"]');
		for (var i = 0; i < m.length; i++) m[i].content = b[h.theme || m[i].getAttribute('data-scheme')];
	}
}`;
}
