// Theme switches: what a theme chooses that its CSS can't do alone, where
// the markup or behaviour differs and not only the layout (ui/README.md,
// "The theme contract"). A theme sets one as a variable on :root, by
// media query if it likes:
//
//   :root { --search: dialog; }
//
// and sewr-web reads it where it's used (readSwitch, at the time). The
// first value of each is the default: a theme that sets nothing, or a
// value not listed, gets it. A value is listed here once sewr-web does it;
// sewr-theme-build warns about one that isn't.

export const SWITCHES = {
	search: ['dialog', 'inline', 'menu'], // where the search opens: a modal dialog, a field in the menu with its results under it, or the menu narrowed to them
	menu: ['list', 'groups', 'flyout'], // the menu's pages: grouped lists, each group one that opens, or a row of groups each opening its list
	chart: ['line', 'area', 'bars'], // how a chart over time is drawn, of the forms it allows
	confirm: ['inline', 'dialog'], // a confirmation: in place, where it was asked, or in a modal dialog
	notices: ['list', 'toast'],    // notices: a list over the top of the page, or in a corner, each new one shown above it a while
} as const satisfies Record<string, readonly string[]>;

export type SwitchName = keyof typeof SWITCHES;
export type SwitchValue<N extends SwitchName> = (typeof SWITCHES)[N][number];

// a switch's value from a variable's text (as getPropertyValue gives it)
export function switchValue<N extends SwitchName>(name: N, raw: string | undefined): SwitchValue<N> {
	const v = raw?.trim();
	const values: readonly string[] = SWITCHES[name];
	return (v && values.includes(v) ? v : values[0]) as SwitchValue<N>;
}

// What a stylesheet sets a switch to that isn't one of its values: each
// "--name: value" once, in the order met (a value with var() is the
// theme's to answer for).
export function offSwitches(css: string, switches: Record<string, readonly string[]> = SWITCHES): string[] {
	const text = css.replace(/\/\*[\s\S]*?\*\//g, '');
	const out = new Set<string>();
	for (const m of text.matchAll(/--([\w-]+)\s*:\s*([^;}]*)/g)) {
		const values = switches[m[1]];
		const v = m[2].trim();
		if (values && !v.startsWith('var(') && !values.includes(v)) out.add(`--${m[1]}: ${v}`);
	}
	return [...out];
}
