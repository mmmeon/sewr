// What packages put above a built-in page (page.action), in the terminal:
// no room above a page that fills the screen, so a key (the shell's B) opens
// them in the page's place, the page kept as it is, and Escape goes back.
// Nothing shows, and nothing is asked, unless the list has something for it.

import { pageSlots, t } from '@sewr/core';
import { useEffect } from 'react';
import { partsEntries, useExtras } from './extras.tsx';
import { ItemsView } from './items.tsx';
import { keyHint, usePageInput } from './keys.ts';
import type { ViewProps } from './parts.tsx';
import { SEP } from './glyphs.ts';

export function PageButtons({ show, has, onClose, path, ...props }: ViewProps & { show: boolean; has: (any: boolean) => void; onClose: () => void; path: string }) {
	const e = useExtras(props, pageSlots(path), undefined);
	useEffect(() => {
		has(e.buttons);
		return () => has(false);
	}, [e.buttons]);
	const buttons = e.x?.buttons() ?? [];
	usePageInput((_, key) => {
		if (key.escape) onClose();
	}, show);
	if (!show) return null;
	return <ItemsView entries={partsEntries('b', e.parts({}))} width={props.width} height={props.height} keys={[keyHint('esc', t('sewr.tui.keys.hint.back', 'back')), t('sewr.tui.page-buttons.count', '{count} of this page\'s', { count: buttons.length })].join(SEP)}
		before={e.said()} />;
}
