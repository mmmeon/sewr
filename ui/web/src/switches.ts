// A theme switch's value now (core's theme-switches.ts): read from the
// computed style, so a theme's media query counts. Read again when a
// stylesheet loads or the head's change (a theme chosen, installed or
// removed: theme.tsx swaps the link) and when the window is resized.

import { type SwitchName, type SwitchValue, switchValue } from '@sewr/core';
import { useEffect, useState } from 'preact/hooks';

export const readSwitch = <N extends SwitchName>(name: N): SwitchValue<N> =>
	switchValue(name, getComputedStyle(document.documentElement).getPropertyValue(`--${name}`));

export function useSwitch<N extends SwitchName>(name: N): SwitchValue<N> {
	const [value, setValue] = useState(() => readSwitch(name));
	useEffect(() => {
		const read = () => setValue(readSwitch(name));
		const head = new MutationObserver(read);
		head.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ['href', 'media'] });
		// (a link's load doesn't bubble: caught on the way down)
		document.addEventListener('load', read, true);
		addEventListener('resize', read);
		return () => {
			head.disconnect();
			document.removeEventListener('load', read, true);
			removeEventListener('resize', read);
		};
	}, [name]);
	return value;
}
