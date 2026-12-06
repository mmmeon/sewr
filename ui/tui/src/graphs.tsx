// Graphs: traffic of a network device, load, memory and CPU, from the
// page's polls (one call each) and the Overview's, the last ten minutes
// kept in sewr only (core's graphsHistory, as on the web; the Overview's
// tiles are the same window), drawn in braille: two charts a
// row where the terminal is wide enough, as tall as the rows allow. On
// a short terminal, the charts go without the lines between
// and under them, and the charts that still don't fit are on pages of
// their own (n goes through them); the keys line is always in view. d
// (D back) charts another device's traffic; v shows every device's rates
// and totals instead (not a or c: the pending-changes bar's).

import { deviceColumns, type GraphChart, graphsHistory, graphsNote, loadDeviceNames, StatsLoader, t } from '@sewr/core';
import { Box } from 'ink';
import { Text } from './ink-text.tsx';
import { useEffect, useState } from 'react';
import { axisWidth, BrailleChart, SeriesValue } from './chart.tsx';
import { wrapText } from './cursor.tsx';
import { useLatest, usePoll, useReloadWhenLive } from './hooks.ts';
import { cycle, keyHint, usePageInput } from './keys.ts';
import { Footer, More, Status, type ViewProps } from './parts.tsx';
import { Table } from './table.tsx';
import { SEP } from './glyphs.ts';

// two charts a row from this width
const TWO_UP = 90;
const GAP = 2;
// a plot's rows: at most, and the fewest a page of charts gives each
const MAX_PLOT = 12;
const MIN_PLOT = 3;
// a row of charts past its plot: a line before it, the titles, the time
// axis and the notes; slim (short): the title and the time axis
const FULL = 4;
const SLIM = 2;

// a chart's title with each line's latest value in its colour
// (of: what it's of, where there's no line under it to say so)
function Title({ c, of }: { c: GraphChart; of?: string }) {
	return (
		<Text wrap="truncate">
			<Text bold color="blue">{c.title}</Text>{of && <Text dimColor> {of}</Text>}
			{c.series.map(s => <Text key={s.key}>  <SeriesValue s={s} format={c.format} named={c.series.length > 1} /></Text>)}
		</Text>
	);
}

// How the charts take the rows they have (area): in rows of cols, slim
// where they don't fit whole, as many rows a page as fit
export function graphsLayout(charts: number, cols: number, area: number) {
	const rows = Math.ceil(charts / cols);
	const over = rows * (MIN_PLOT + FULL) > area ? SLIM : FULL;
	const perPage = Math.max(1, Math.min(rows, Math.floor(area / (MIN_PLOT + over))));
	const pages = Math.ceil(rows / perPage);
	const plot = Math.max(1, Math.min(MAX_PLOT, Math.floor(area / perPage) - over));
	return { over, perPage, pages, plot };
}

export function GraphsView({ ubus, intervalMs, width, height, onExpired, client }: ViewProps) {
	// one window for every series, the Overview's tiles' too (begun with rpcd's samples)
	const history = graphsHistory(ubus, intervalMs);
	const { data, error, refresh } = usePoll(() => new StatsLoader(ubus, history), [ubus], onExpired, intervalMs);
	const [names, setNames] = useState<Map<string, string[]>>(new Map());
	const [device, setDevice] = useState<string>();
	const [all, setAll] = useState(false);
	const allRef = useLatest(all);
	const [page, setPage] = useState(0);
	// none (they couldn't be asked): asked again once the router answers again
	const loadNames = () => void loadDeviceNames(ubus).then(setNames);
	useEffect(loadNames, [ubus]);
	useReloadWhenLive(() => !names.size, loadNames);

	// each sample into the window as it's drawn (the same one again adds nothing)
	if (data) history.add(data);
	const v = data && history.view(data, names, client, device);
	const latest = useLatest(v);
	usePageInput(input => {
		const now = latest.current;
		if (input === 'r') refresh();
		else if (input === 'v') setAll(a => !a);
		else if (input === 'n' && !allRef.current) setPage(p => p + 1);
		else if ((input === 'd' || input === 'D') && now?.devices.length)
			setDevice(cycle(now.devices, now.devices.findIndex(d => d.device === now.shown), input === 'D').device);
	});

	if (!v) return <Status data={data} error={error} />;
	const shown = v.devices.find(d => d.device === v.shown);
	const cols = width >= TWO_UP ? 2 : 1;
	// the rows the charts have: an error, the footer and the keys line take
	// theirs, and the note its own where it leaves a page of charts some
	const fixed = (error ? 1 : 0) + 2 + 1;
	const note = graphsNote(intervalMs, client);
	const noteRows = note && height - fixed - wrapText(note, width).length >= MIN_PLOT + SLIM ? wrapText(note, width).length : 0;
	const area = height - fixed - noteRows;
	const grid: GraphChart[][] = [];
	for (let i = 0; i < v.charts.length; i += cols) grid.push(v.charts.slice(i, i + cols));
	const layout = graphsLayout(v.charts.length, cols, area);
	const at = page % layout.pages;
	const rows = grid.slice(at * layout.perPage, (at + 1) * layout.perPage);
	const chartWidth = cols === 2 ? Math.floor((width - GAP) / 2) : width;
	const slim = layout.over === SLIM;
	const labels = axisWidth(v.charts);
	const maxRows = Math.max(1, area - 4); // past the line before, the heading, the header and a line for more
	const keys = [
		shown && keyHint('d', t('sewr.tui.keys.hint.device_of', 'device {at}/{count}', { at: v.devices.indexOf(shown) + 1, count: v.devices.length })),
		!all && layout.pages > 1 && keyHint('n', t('sewr.tui.keys.hint.charts_of', 'charts {at}/{count}', { at: at + 1, count: layout.pages })),
		all ? keyHint('v', t('sewr.tui.keys.hint.charts', 'charts')) : keyHint('v', t('sewr.tui.keys.hint.all_devices', 'all devices')), keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh')),
	].filter(Boolean).join(SEP);

	return (
		<Box flexDirection="column">
			<Status data={data} error={error} />
			{noteRows > 0 && <Text dimColor wrap="wrap">{note}</Text>}
			{all ? (
				<Box flexDirection="column" marginTop={1}>
					<Text bold color="blue">{t('sewr.core.common.all_devices', 'All devices')}</Text>
					<Table width={width} rows={v.rows.slice(0, maxRows)} columns={deviceColumns} max={{ device: 30 }} />
					<More n={v.rows.length - maxRows} />
				</Box>
			) : rows.map(row => (
				<Box key={row[0].key} marginTop={slim ? 0 : 1}>
					{row.map((c, i) => (
						<Box key={c.key} flexDirection="column" width={chartWidth} marginLeft={i ? GAP : 0}>
							<Title c={c} of={slim && c.key === 'traffic' ? shown?.label : undefined} />
							<BrailleChart chart={c} width={chartWidth} height={layout.plot} labels={labels} />
							{!slim && <Text dimColor wrap="truncate">{c.key === 'traffic' && shown ? shown.label : c.note ?? ' '}</Text>}
						</Box>
					))}
				</Box>
			))}
			<Footer text={v.footer} />
			<Text dimColor wrap="truncate">{keys}</Text>
		</Box>
	);
}
