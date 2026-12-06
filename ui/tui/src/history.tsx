// History: the applies the router recorded (made and kept through sewr),
// newest first, a row each (when, who, from where, what it touched);
// opened, its changes (secret values as ••••, a long line wrapped under
// its indent) and "Undo this apply", which stages the apply's reverse at
// once for the bar to apply, or says, line by line, why it can't be put
// back exactly; one that can never be undone says why instead, and one
// whose record can't be read is marked and doesn't open. Values wait for
// the extensions' list, which marks a package's secret fields. Core's
// words and controller (views/history.ts), as on the web.

import { CANT_UNDO, HISTORY_MASKED, HISTORY_NOTE, historyKeepText, historyLoadErrorText, HistoryPage, NO_HISTORY, t, UNDO, UNDOING } from '@sewr/core';
import { Text } from './ink-text.tsx';
import { useEffect } from 'react';
import { wrapText } from './cursor.tsx';
import { useController, useReloadWhenLive, useStore } from './hooks.ts';
import { type Entry, ItemsView, ROW_MARK } from './items.tsx';
import { keyHint, usePageInput } from './keys.ts';
import { LoadFailed, Status, type ViewProps } from './parts.tsx';
import { G, SEP } from './glyphs.ts';


// a text as rows of width at most: its own indent kept, the rest of a
// long one under a further indent (each row a line, so the page counts
// what it draws)
export function indentedRows(text: string, width: number, more = '  '): string[] {
	const lead = text.match(/^ */)![0];
	const room = Math.max(8, width - lead.length - more.length);
	return wrapText(text.slice(lead.length), room).map((r, k) => (k ? `${lead}${more}${r.replace(/^ /, '')}` : `${lead}${r}`));
}

export function HistoryView({ ubus, onExpired, width, height, changes, snapshots, writable, ext }: ViewProps) {
	const page = useController(() => new HistoryPage(ubus, changes, snapshots), [ubus, changes, snapshots], { expired: onExpired });
	const { history, loadError, loading, undoing, result, secrets } = useStore(page);
	// the bar's state: no undo while an apply or a save is under way
	useStore(changes);
	useEffect(() => void page.load(), [page]);
	useEffect(() => void page.settleSecrets(ext.list, ext.files), [page, ext.list]);
	useReloadWhenLive(() => !page.state.history && !page.state.loadError, () => void page.load());
	usePageInput(input => {
		if (input === 'r' && !loading) void page.load();
	});
	// the extensions' list marks their secret fields: no values before it
	// (unknown: every value masked)
	const ready = !!history && secrets !== 'waiting';

	const entries: Entry[] = [];
	if (ready) {
		const rows = page.rows();
		const lineRows = (l: string) => indentedRows(l, width - ROW_MARK);
		const noteRows = (key: string, text: string, color?: string, dim?: boolean) =>
			indentedRows(text, width).forEach((t, k) => entries.push({ key: `${key}-${k}`, note: { text: t, color, dim } }));
		if (secrets === 'masked') entries.push({ key: 'masked', note: { text: HISTORY_MASKED(), color: 'yellow' } });
		if (!rows.length) entries.push({ key: 'none', note: { text: NO_HISTORY(), dim: true } });
		for (const r of rows) {
			const said = result?.id === r.id ? result : undefined;
			entries.push({
				key: r.id,
				row: r.unreadable ? {
					line: on => <Text inverse={on} color="red">{G.failed} {r.heading}</Text>,
					opens: false,
				} : {
					line: on => (
						<Text>
							<Text inverse={on} bold>{r.heading}</Text>
							{r.summary && <Text dimColor>{SEP}{r.summary}</Text>}
						</Text>
					),
					lines: [
						...r.lines.flatMap(lineRows).map(t => <Text wrap="truncate">{t}</Text>),
						...(r.blocked ? lineRows(`${CANT_UNDO()} ${r.blocked}`).map(t => <Text dimColor wrap="truncate">{t}</Text>) : []),
					],
					actions: writable && !r.blocked ? [{ label: undoing === r.id ? UNDOING() : UNDO(), disabled: !page.ready, run: () => void page.undo(r.id) }] : [],
				},
			});
			if (said) {
				noteRows(`${r.id}-result`, said.text, said.ok ? undefined : 'red', said.ok);
				for (const [i, l] of (said.lines ?? []).entries()) noteRows(`${r.id}-why-${i}`, `  ${l}`, 'red');
			}
		}
		if (loadError) entries.push({ key: 'refresh-error', note: { text: historyLoadErrorText(loadError), color: 'red' } });
		entries.push({ key: 'keep', note: { text: historyKeepText(history.keep), dim: true } });
	}
	return (
		<ItemsView entries={entries} width={width} height={height} keys={keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh'))}
			status={!ready && (loadError && !history ? <LoadFailed text={historyLoadErrorText(loadError)} /> : <Status data={undefined} />)}
			before={[{ text: HISTORY_NOTE(), dim: true }]} />
	);
}
