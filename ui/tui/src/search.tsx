// Search (/): the pages, settings sections and fields the session may
// open (core's search index), in the page list's place. Typing filters,
// ↑/↓ choose, Enter opens (a setting's page with its focus: the form's
// cursor goes to it), Escape goes back.

import { aside, buildIndex, search, type SearchAccess, type SearchEntry, searchForms, type SearchPage, protect, t } from '@sewr/core';
import { useInput } from 'ink';
import { useMemo, useState } from 'react';
import { blocks, CursorList, type Line } from './cursor.tsx';
import { G, SEP } from './glyphs.ts';
import { Text } from './ink-text.tsx';
import { afterKey, keyHint, tidyKeys, typed, useTyping } from './keys.ts';

const LIMIT = 50;
const KIND: Record<SearchEntry['kind'], string> = { page: 'page', section: 'section', field: 'setting' };
const entryKey = (e: SearchEntry) => e.id;

// pages: every page; may: the one access check (core's buildIndex)
export function SearchMenu({ pages, may, width, height, onGo, onClose }: {
	pages: SearchPage[]; may: (x: SearchAccess) => boolean; width: number; height: number; onGo: (e: SearchEntry) => void; onClose: () => void;
}) {
	const index = useMemo(() => buildIndex(pages, searchForms(), may), [pages, may]);
	const [q, setQ] = useState('');
	const [at, setAt] = useState(0);
	const results = useMemo(() => search(index, q, LIMIT), [index, q]);
	const edit = (next: string) => {
		setQ(next);
		setAt(0);
	};
	// what's searched for is typed: keys are themselves (keymap.ts)
	useTyping(true);
	useInput((input, key) => {
		if (key.escape) afterKey(onClose);
		else if (key.upArrow) setAt(a => Math.max(0, a - 1));
		else if (key.downArrow) setAt(a => Math.min(results.length - 1, a + 1));
		else if (key.return) {
			const e = results[at];
			if (e) afterKey(() => onGo(e));
		} else if (key.backspace || key.delete) edit(q.slice(0, -1));
		else if (key.ctrl && input === 'u') edit('');
		else if (typed(input, key)) edit(q + input);
	});
	const lines: Line[] = results.map((e, i) => ({
		key: entryKey(e), item: entryKey(e),
		node: <Text wrap="truncate">  <Text inverse={i === at}>{e.title}</Text><Text dimColor>{SEP}{KIND[e.kind]}{SEP}{e.crumb}</Text></Text>,
	}));
	const cursor = results[at] && entryKey(results[at]);
	return (
		<CursorList lines={lines} cursor={cursor} last={at === results.length - 1} width={width} height={height}
			before={blocks([<Text> </Text>, <Text wrap="truncate"><Text bold>{`${t('sewr.core.common.search_prompt', 'Search')} `}</Text>{q}<Text inverse> </Text></Text>,
				...(q.trim() && !results.length ? [{ text: protect('state', t('sewr.core.common.nothing_found', 'Nothing found.')), dim: true }] : [])], width, 'b')}
			after={blocks([
				<Text dimColor wrap="truncate">{tidyKeys(`${aside('hint', t('sewr.tui.search.hint.type_to_search', 'type to search'))}${SEP}${keyHint(`${G.up}/${G.down}`, t('sewr.tui.keys.hint.choose', 'choose'))}${SEP}${keyHint('enter', t('sewr.tui.keys.hint.open', 'open'))}${SEP}${keyHint('esc', t('sewr.tui.keys.hint.back', 'back'))}`)}</Text>,
			], width, 'a')} />
	);
}
