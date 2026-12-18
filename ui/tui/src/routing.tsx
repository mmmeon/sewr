import {
	loadErrorText, loadRouting, monitorAccess, neighbourColumns, NONE_LISTED, pollInterval, routeColumns, routingView, ruleColumns, sectionNote, tableRouteColumns,
} from '@sewr/core';
import { Box } from 'ink';
import { Text } from './ink-text.tsx';
import type { ReactNode } from 'react';
import { useAccess, usePoll } from './hooks.ts';
import { wrapText } from './cursor.tsx';
import { usePageInput } from './keys.ts';
import { Footer, Heading, More, Pending, Status, toneColor, type ViewProps } from './parts.tsx';
import { Table } from './table.tsx';
import { t } from '@sewr/core';

// the routes, then the neighbours (with the private-sewr-watch-hosts grant: asked
// first, as the web page does, so the first load is the right one)
export function RoutingView(props: ViewProps) {
	const access = useAccess(props.ubus, [monitorAccess.neighbours], props.onExpired);
	return access.known ? <Routing {...props} hosts={access.may(monitorAccess.neighbours)} /> : <RoutingPending />;
}

// laid out before the first reply: the sections' headings
const RoutingPending = () => <Pending titles={[t('sewr.core.pages.title.routes', 'Routes'), t('sewr.core.common.policy_routing', 'Policy routing'), t('sewr.core.common.neighbours', 'Neighbours')]} />;

function Routing({ ubus, intervalMs, width, height, onExpired, hosts }: ViewProps & { hosts: boolean }) {
	const { data, error, refresh, stale } = usePoll(() => ({ load: () => loadRouting(ubus, hosts) }), [ubus, hosts], onExpired, pollInterval('routing', intervalMs),
		{ session: ubus, key: `routing:${hosts}` });
	usePageInput(input => { if (input === 'r') refresh(); });

	if (!data) return error ? <Status data={data} error={error} /> : <RoutingPending />;
	const v = routingView(data);
	// the most rows each table shows (at least one): what fits the page's
	// height with its other lines (a heading, a label, a note, a table's
	// header and its "more", the footer). Short of rows even at one, the
	// blank lines between the sections and the footer give way; what
	// still doesn't fit is cut at the bottom.
	const tables = [
		...(v.routes.status === 'ok' ? [v.routes.data.ipv4, v.routes.data.ipv6] : []),
		...(v.policy.status === 'ok' ? [v.policy.data.rules, v.policy.data.tables] : []),
		...(v.neighbours?.status === 'ok' ? [v.neighbours.data.rows] : []),
	].map(tv => tv.length);
	const wrapped = (tv: string) => wrapText(tv, width).length;
	const note = (x: Parameters<typeof sectionNote>[0]) => (x.status === 'ok' ? 0 : wrapped(sectionNote(x) ?? ''));
	const own = (error ? wrapped(loadErrorText(error)) : 0)
		+ 1 + (v.routes.status === 'ok' ? (v.routes.data.truncated ? wrapped(v.routes.data.truncated) : 0) + 2 : note(v.routes))
		+ 1 + (v.policy.status === 'ok' ? [...v.policy.data.errors, ...(v.policy.data.truncated ? [v.policy.data.truncated] : [])].reduce((n, e) => n + wrapped(e), 0) + 2 : note(v.policy))
		+ (v.neighbours ? 1 + note(v.neighbours) : wrapped(v.noNeighbours.join('')));
	// (the blank lines before the three sections, and the footer's two)
	const spaced = 3 + 1 + wrapped(v.footer);
	const lines = (m: number, tight: boolean) => own + (tight ? 0 : spaced) + tables.reduce((n, len) => n + (len ? 1 + Math.min(len, m) + (len > m ? 1 : 0) : 1), 0);
	const most = Math.max(1, ...tables);
	const tight = lines(1, false) > height;
	let max = most;
	while (max > 1 && lines(max, tight) > height) max--;
	const gap = tight ? 0 : 1;
	const fit = <R,>(rows: R[], table: (rows: R[]) => ReactNode) =>
		(rows.length ? <>{table(rows.slice(0, max))}<More n={rows.length - max} /></> : <Text dimColor>{NONE_LISTED()}</Text>);

	return (
		<Box flexDirection="column">
			<Status data={data} error={error} stale={stale} />
			<Heading title={t('sewr.core.pages.title.routes', 'Routes')} section={v.routes} gap={gap}>
				{r => <>
					{r.truncated && <Text color="yellow">{r.truncated}</Text>}
					<Text bold>IPv4</Text>{fit(r.ipv4, rows => <Table width={width} rows={rows} columns={routeColumns} />)}
					<Text bold>IPv6</Text>{fit(r.ipv6, rows => <Table width={width} rows={rows} columns={routeColumns} />)}
				</>}
			</Heading>
			<Heading title={t('sewr.core.common.policy_routing', 'Policy routing')} section={v.policy} gap={gap}>
				{p => <>
					{[...p.errors, ...(p.truncated ? [p.truncated] : [])].map(e => <Text key={e} color="yellow">{e}</Text>)}
					<Text bold>{t('sewr.core.routes.ipv4_rules', 'IPv4 rules')}</Text>{fit(p.rules, rows => <Table width={width} rows={rows} columns={ruleColumns} />)}
					<Text bold>{t('sewr.core.common.other_tables', 'Other tables')}</Text>{fit(p.tables, rows => <Table width={width} rows={rows} columns={tableRouteColumns} />)}
				</>}
			</Heading>
			{v.neighbours ? <Heading title={t('sewr.core.common.neighbours', 'Neighbours')} section={v.neighbours} gap={gap}>
				{n => fit(n.rows, rows => <Table width={width} rows={rows} columns={neighbourColumns} color={{ state: x => toneColor(x.tone) }} />)}
			</Heading> : <Box marginTop={gap}><Text dimColor>{v.noNeighbours.join('')}</Text></Box>}
			{!tight && <Footer text={v.footer} />}
		</Box>
	);
}
