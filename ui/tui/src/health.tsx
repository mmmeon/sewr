// Health: what sewr can tell for certain is wrong with the router as it
// is now, problems first, a row each (✗ a problem, ! a warning, its text
// cut at the width); opened, the whole text wrapped under its indent,
// what the fix stages and "Stage fix" where it's certainly safe now (else
// why not), and a button to the page it's set on. A login that may not
// stage sees the findings only. Read again once an apply has ended (the
// controller's), and with r. Core's words and controller
// (views/health-page.ts), as on the web.

import { FIX_STAGED, HEALTH_COUNT_NOTE, HEALTH_NOTE, healthLoadErrorText, HealthPage, NO_FINDINGS, NO_FIX, STAGE_FIX, stagesText, STAGING_FIX, t, WOULD_STAGE } from '@sewr/core';
import { Text } from './ink-text.tsx';
import { useEffect } from 'react';
import { useController, useReloadWhenLive, useStore } from './hooks.ts';
import { type Entry, ItemsView, ROW_MARK } from './items.tsx';
import { keyHint, usePageInput } from './keys.ts';
import { LoadFailed, Status, type ViewProps } from './parts.tsx';
import { indentedRows } from './history.tsx';
import { G } from './glyphs.ts';


export function HealthView({ ubus, onExpired, width, height, changes, snapshots, writable, ext, open, allowed }: ViewProps) {
	const page = useController(() => new HealthPage(ubus, ext.access, changes, snapshots), [ubus, ext.access, changes, snapshots], { expired: onExpired });
	const { load, loadError, loading, staging, result } = useStore(page);
	// the bar's state: no fix while an apply or a save is under way
	useStore(changes);
	useEffect(() => void page.load(), [page]);
	useReloadWhenLive(() => !page.state.load && !page.state.loadError, () => void page.load());
	usePageInput(input => {
		if (input === 'r' && !loading) void page.load();
	});

	const entries: Entry[] = [];
	let rows: ReturnType<typeof page.rows> = [];
	if (load) {
		rows = page.rows(writable, p => allowed(p, 'read'));
		const lineRows = (l: string) => indentedRows(l, width - ROW_MARK);
		const noteRows = (key: string, text: string, color?: string, dim?: boolean) =>
			indentedRows(text, width).forEach((tv, k) => entries.push({ key: `${key}-${k}`, note: { text: tv, color, dim } }));
		if (!rows.length) entries.push({ key: 'none', note: { text: NO_FINDINGS(), color: 'green' } });
		for (const r of rows) {
			const said = result?.id === r.id ? result : undefined;
			entries.push({
				key: r.id,
				row: {
					line: on => (
						<Text wrap="truncate">
							<Text color={r.problem ? 'red' : 'yellow'}>{r.mark} </Text>
							<Text inverse={on}>{r.text}</Text>
						</Text>
					),
					lines: [
						...lineRows(r.text).map(tv => <Text wrap="truncate">{tv}</Text>),
						...(r.offered && r.fix ? lineRows(stagesText(r.fix)).map(tv => <Text dimColor wrap="truncate">{tv}</Text>) : []),
						...(r.staged && !said ? lineRows(FIX_STAGED()).map(tv => <Text color="green" wrap="truncate">{tv}</Text>) : []),
						...(r.withheld ? lineRows(`${NO_FIX()} ${r.withheld}`).map(tv => <Text dimColor wrap="truncate">{tv}</Text>) : []),
						...(r.withheld && r.fix ? lineRows(`${WOULD_STAGE()} ${r.fix}`).map(tv => <Text dimColor wrap="truncate">{tv}</Text>) : []),
					],
					actions: [
						...(r.offered ? [{ label: staging === r.id ? STAGING_FIX() : STAGE_FIX(), disabled: !page.ready, run: () => void page.stage(r.id) }] : []),
						...(r.page ? [{ label: t('sewr.tui.health.open', 'Open {title}', { title: r.page.title }), run: () => open(r.page!.path) }] : []),
					],
				},
			});
			if (said) noteRows(`${r.id}-result`, said.text, said.ok ? 'green' : 'red');
		}
		if (result && !rows.some(r => r.id === result.id)) noteRows('result', result.text, result.ok ? 'green' : 'red');
		if (loadError) entries.push({ key: 'refresh-error', note: { text: healthLoadErrorText(loadError), color: 'red' } });
		noteRows('count', HEALTH_COUNT_NOTE(), undefined, true);
	}
	const keys = loading ? `checking${G.ellipsis}` : keyHint('r', t('sewr.tui.keys.hint.check_again', 'check again'));
	return (
		// (nothing to move through: no ↑↓)
		<ItemsView entries={entries} width={width} height={height} keys={rows.length ? keys : () => keys}
			status={!load && (loadError ? <LoadFailed text={healthLoadErrorText(loadError)} /> : <Status data={undefined} />)}
			before={[{ text: HEALTH_NOTE(), dim: true }]} />
	);
}
