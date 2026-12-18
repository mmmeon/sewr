// Wireless clients: every station, and under them each one's signal over
// time from the page's own polls (core's SignalHistory, as on the web:
// the last ten minutes, eight clients at most, a client's colour its own
// while it's charted), in braille, once there are two polls.

import { clientColumns, clientKeys, type ClientRow, CLIENTS_LIST, ClientsLoader, clientsView, NO_CLIENTS, SignalHistory, t } from '@sewr/core';
import { Box } from 'ink';
import { Text } from './ink-text.tsx';
import { useEffect, useState } from 'react';
import { BrailleChart, Legend, legendLines } from './chart.tsx';
import { wrapText } from './cursor.tsx';
import { rowEntries, useExtras, withCells } from './extras.tsx';
import { usePoll } from './hooks.ts';
import { ItemsView } from './items.tsx';
import { keyHint, usePageInput } from './keys.ts';
import { Footer, Heading, More, Pending, Status, toneColor, type ViewProps } from './parts.tsx';
import { Table } from './table.tsx';

// the chart's rows at most, and at least (fewer: no chart)
const CHART_ROWS = 8;
const MIN_CHART_ROWS = 3;
const LIST_KEPT = 4;

export function ClientsView(props: ViewProps) {
	const { ubus, intervalMs, width, height, onExpired } = props;
	const { data, error, refresh, stale } = usePoll(() => new ClientsLoader(ubus), [ubus], onExpired, intervalMs, { session: ubus, key: 'clients' });
	const [history] = useState(() => new SignalHistory(intervalMs));
	const [, setTick] = useState(0);
	useEffect(() => {
		// (not a cached poll: the chart is this visit's)
		if (!data || stale) return;
		history.add(data);
		setTick(tv => tv + 1);
	}, [data]);
	const v = data && clientsView(data);
	const shown = v?.stations.status === 'ok' ? v.stations.data.rows : undefined;
	const extras = useExtras(props, CLIENTS_LIST, shown?.map(clientKeys), { done: refresh });
	usePageInput(input => {
		if (input === 'r') {
			refresh();
			extras.reload();
		}
	});

	if (!v) return error ? <Status data={data} error={error} /> : <Pending titles={[t('sewr.core.pages.title.wireless_clients', 'Wireless clients')]} />;
	const chart = v.stations.status === 'ok' ? history.chart() : undefined;
	// the chart: a line before it, its heading, note, time axis and legend, and
	// its plot as tall as the rows the list leaves (it keeps four of its rows)
	const chartRows = chart ? 3 + (chart.note ? wrapText(chart.note, width).length : 0) + legendLines(chart.series, chart.format, width).length : 0;
	const rows = v.stations.status === 'ok' ? v.stations.data.rows.length : 0;
	const room = Math.min(CHART_ROWS, height - 6 - Math.min(rows, LIST_KEPT) - chartRows);
	const plotRows = chart && room >= MIN_CHART_ROWS ? room : 0;
	const max = Math.max(1, height - 6 - (plotRows ? chartRows + plotRows : 0));

	return (
		<Box flexDirection="column">
			<Status data={data} error={error} stale={stale} />
			<Heading title={t('sewr.core.pages.title.wireless_clients', 'Wireless clients')} section={v.stations}>
				{({ rows, summary }) => (!rows.length ? <Text dimColor>{NO_CLIENTS()}</Text> : <>
					<Text dimColor>{summary}</Text>
					{extras.buttons ? <ItemsView entries={rowEntries('c', extras, rows, clientColumns, clientKeys)} width={width} height={max + 2} keys={keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh'))} />
						: <><Table width={width} rows={withCells(extras, rows.slice(0, max), clientKeys)} columns={[...clientColumns, ...extras.columns]} max={{ client: 40, network: 24 }}
							color={{ signal: (s: ClientRow) => toneColor(s.signal?.tone) }} />
						<More n={rows.length - max} /></>}
				</>)}
			</Heading>
			{extras.said().map((s, i) => <Text key={i} color={s.color} dimColor={s.dim} wrap="truncate">{s.text}</Text>)}
			{chart && plotRows > 0 && (
				<Box flexDirection="column" marginTop={1}>
					<Text bold color="blue">{t('sewr.core.common.signal_over_time', 'Signal over time')}</Text>
					{chart.note && <Text dimColor wrap="wrap">{chart.note}</Text>}
					<BrailleChart chart={chart} width={width} height={plotRows} />
					<Legend series={chart.series} format={chart.format} width={width} />
				</Box>
			)}
			<Footer text={v.footer} />
		</Box>
	);
}
