// The notices (core's Notices, docs/notifications.md) as the terminal
// shows them: one row above the keys line on every page, the most urgent
// in its tone's colour, cut to the row, how many more at its end; and !'s
// list in the page's rows, each with its detail and actions.

import { type Notice, type NoticeAction, noticeLine, noticeText, type NoticeTone, protect, t } from '@sewr/core';
import { Box, useInput } from 'ink';
import { Text } from './ink-text.tsx';
import { useState } from 'react';
import { ActionLine, blocks, CursorList, type Line, wrapText } from './cursor.tsx';
import { G, SEP } from './glyphs.ts';
import { afterKey, chord, keyHint, SHELL_KEYS, tidyKeys } from './keys.ts';

export const TONE_COLOR: Record<NoticeTone, string | undefined> = { bad: 'red', warn: 'yellow', running: 'cyan', ok: 'green', info: undefined };

// a notice's one line, with the terminal's ellipsis
const lineOf = (n: Notice) => noticeText(n, G.ellipsis);

// whether the row is drawn (the shell counts its row): only for a notice
// it shows; info ones alone are counted in the keys line (! n)
export const noticeRowShown = (notices: Notice[]) => !!noticeLine(notices).top;

// The row: the most urgent notice that isn't info and how many more (info
// ones counted). Never more than a row; not drawn without one to show.
export function NoticeRow({ notices }: { notices: Notice[] }) {
	const { top, rest: { length: more } } = noticeLine(notices);
	if (!top) return null;
	return (
		<Box>
			<Box flexShrink={1}><Text color={TONE_COLOR[top.tone]} wrap="truncate-end">{lineOf(top)}</Text></Box>
			{more > 0 && <Box flexShrink={0}><Text dimColor wrap="truncate">{SEP}{t('sewr.core.common.count_more', '{count} more', { count: more })}</Text></Box>}
		</Box>
	);
}

// a notice's actions here: a link elsewhere (href) is in its detail, not a key's to open
const actionsOf = (n: Notice) => n.actions?.filter(a => !a.href) ?? [];

// the cursor's places: a notice's actions, or the notice itself when it has none
const itemsOf = (notices: Notice[]) => notices.flatMap(n => (actionsOf(n).length ? actionsOf(n).map((_, i) => `${n.id}#${i}`) : [n.id]));

// The list, in the page's rows: Enter does the action under the cursor,
// d dismisses its notice, Escape or ! closes it (paused: a question it
// asked has the keys).
export function NoticeList({ notices, width, height, paused, onAction, onDismiss, onClose }: {
	notices: Notice[]; width: number; height: number; paused: boolean;
	onAction: (n: Notice, a: NoticeAction) => void; onDismiss: (n: Notice) => void; onClose: () => void;
}) {
	const items = itemsOf(notices);
	const [cursor, setCursor] = useState(items[0]);
	// the cursor's notice gone (dismissed, cleared): the place it was at
	const at = Math.max(0, Math.min(items.length - 1, items.indexOf(cursor) < 0 ? 0 : items.indexOf(cursor)));
	const id = items[at];
	const noticeAt = (item: string | undefined) => notices.find(n => n.id === item || item?.startsWith(`${n.id}#`));
	useInput((input, key) => {
		if (paused || chord(key)) return;
		if (key.escape || input === SHELL_KEYS.notices) afterKey(onClose);
		else if (key.upArrow) setCursor(items[Math.max(0, at - 1)]);
		else if (key.downArrow) setCursor(items[Math.min(items.length - 1, at + 1)]);
		else if (key.home) setCursor(items[0]);
		else if (key.end) setCursor(items[items.length - 1]);
		else if (key.return) {
			const n = noticeAt(id);
			const a = n && id !== n.id ? actionsOf(n)[Number(id.slice(n.id.length + 1))] : undefined;
			if (n && a) afterKey(() => onAction(n, a));
		} else if (input === 'd') {
			const n = noticeAt(id);
			if (n) onDismiss(n);
		}
	});
	const lines: Line[] = notices.flatMap((n, k) => [
		...(k ? [{ key: `~${n.id}`, node: <Text> </Text> }] : []),
		// (its title whole, wrapped: the row has it cut)
		...wrapText(lineOf(n), width).map((tv, i) => ({
			key: i ? `${n.id}~t${i}` : n.id, ...(i || actionsOf(n).length ? {} : { item: n.id }),
			node: <Text color={TONE_COLOR[n.tone]} inverse={id === n.id}>{i ? tv.replace(/^ /, '') : tv}</Text>,
		})),
		...(n.detail ? wrapText(n.detail, Math.max(1, width - 2)).map((tv, i) => ({ key: `${n.id}~d${i}`, node: <Text dimColor>  {i ? tv.replace(/^ /, '') : tv}</Text> })) : []),
		...actionsOf(n).map((a, i) => ({ key: `${n.id}#${i}`, item: `${n.id}#${i}`, node: <ActionLine action={{ label: a.label, disabled: a.disabled, run: () => {} /* (Enter is the list's: onAction) */ }} on={id === `${n.id}#${i}`} /> })),
	]);
	return (
		<CursorList lines={lines} cursor={id} last={at === items.length - 1} width={width} height={height}
			before={blocks([<Text> </Text>], width, 'b')}
			after={blocks([
				!notices.length && { text: protect('state', t('sewr.tui.notices.nothing_needs_your_attention', 'Nothing needs your attention.')), dim: true },
				<Text> </Text>,
				<Text dimColor wrap="truncate">{tidyKeys(`${keyHint(`${G.up}/${G.down}`, t('sewr.tui.keys.hint.choose', 'choose'))}${SEP}${keyHint('enter', t('sewr.tui.keys.hint.do_it', 'do it'))}${SEP}${keyHint('d', t('sewr.tui.keys.hint.dismiss', 'dismiss'))}${SEP}${keyHint('esc', t('sewr.tui.keys.hint.back', 'back'))}`)}</Text>,
			], width, 'a')} />
	);
}
