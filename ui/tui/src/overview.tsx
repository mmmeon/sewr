import {
	allowed as mayCall, healthCountHook, healthFact, DRIFT_SEEN_ASK, DRIFT_UNREAD, type DriftFact, inFlight, DRIFT_START_ASK, driftAccess, driftHook, type DriftView, driftView, type Fact, interfaceColumns, type Section, type Tone, leaseColumns, loadOverviewUpgrades,
	NO_INTERFACES, NO_LEASES, NO_WIRELESS, overviewCardsHook, OverviewLoader, overviewTiles, overviewView, protect, upgradesFact, wifiColumns, graphsHistory,
} from '@sewr/core';
import { tileLines } from './tiles.tsx';
import { Box } from 'ink';
import { Text } from './ink-text.tsx';
import { columnsOf, fitColumns, wrapText } from './cursor.tsx';
import { type ReactNode, useContext, useRef } from 'react';
import { base, Live, usePageLoad, usePoll, useStore } from './hooks.ts';
import { keyHint, keyLine, useKeys, usePageInput } from './keys.ts';
import { Footer, Heading, More, Pending, Status, toneColor, type ViewProps } from './parts.tsx';
import { Table } from './table.tsx';
import { driftActionLabel, t } from '@sewr/core';

const MAX_LEASES = 12;
// the leases keep this many rows when packages' cards want them
const MIN_LEASES = 4;
const { useOverviewCheck, useOverviewCards } = overviewCardsHook(base);
const useDrift = driftHook(base);
const useHealthCount = healthCountHook(base);
const upDown = (r: { tone: Tone }) => toneColor(r.tone);
const GAP = '   ';

// --- the configs changed outside sewr's apply (core's drift.ts)


// text in at most rows rows of width (as Ink wraps it), the last cut short
// if it doesn't fit; the rows after the first without the space a wrap
// leaves at their start
function rowsOf(text: string, width: number, rows: number): string[] {
	const w = wrapText(text, width);
	const out = w.length <= rows ? w : [...w.slice(0, rows - 1), fitColumns(w.slice(rows - 1).join(''), width)];
	return out.map((tv, k) => (k ? tv.replace(/^ /, '') : tv));
}

// label: names, as many as fit in rows rows, then how many more; tail
// after them (the key)
function namesRows(label: string, names: string[], tail: string, width: number, rows: number): string[] {
	for (let k = names.length; k > 0; k--) {
		const more = names.length - k;
		const tv = (more ? t('sewr.tui.overview.names_more', '{label}: {names}, +{count} more', { label, names: names.slice(0, k).join(', '), count: more })
			: t('sewr.tui.overview.names', '{label}: {names}', { label, names: names.join(', ') })) + tail;
		if (wrapText(tv, width).length <= rows) return rowsOf(tv, width, rows);
	}
	return rowsOf(t('sewr.tui.overview.more', '{label}: +{count} more', { label, count: names.length }) + tail, width, rows);
}

export interface DriftPart {
	prio: number;                       // shown first when rows are short: the lower
	rows: (n: number) => string[];      // its text in at most n rows
	color?: string;
	dim?: boolean;
}

// core's drift view as parts, in the order shown: the claims (the first
// with its key), the help, what can't be read, what came of Seen, an error
export function driftParts(v: DriftView, width: number): DriftPart[] {
	// the key, as the facts' packages have theirs (p)
	const key = v.action && !v.busy ? ' (s)' : '';
	const parts: DriftPart[] = v.lines.map((l, i) => {
		const tail = i ? '' : key;
		return {
			prio: l.tone === 'muted' && i ? 5 : l.label === DRIFT_UNREAD() ? 4 : i,
			rows: (n: number) => (l.label && l.names ? namesRows(l.label, l.names, tail, width, n) : rowsOf(l.text + tail, width, n)),
			color: l.tone === 'warn' ? 'yellow' : undefined,
			dim: l.tone === 'muted',
		};
	});
	if (v.note) parts.push({ prio: 2, rows: n => rowsOf(v.note!, width, n) });
	if (v.error) parts.push({ prio: 3, rows: n => rowsOf(v.error!, width, n), color: 'red' });
	return parts;
}

// The parts' rows in budget rows: a row each by priority, then a second
// row for those that don't fit in one, while any are left. The rows as
// drawn, each a line.
function driftRows(v: DriftView | undefined, width: number, budget: number): ReactNode[] {
	if (!v) return [];
	const parts = driftParts(v, width);
	const order = parts.map((_, i) => i).sort((a, b) => parts[a].prio - parts[b].prio || a - b);
	const rows = parts.map(() => 0);
	let left = budget;
	for (const i of order) if (left > 0) (rows[i] = 1, left--);
	for (const i of order) if (left > 0 && rows[i] === 1 && parts[i].rows(2).length === 2) (rows[i] = 2, left--);
	return parts.flatMap((p, i) => (rows[i] ? p.rows(rows[i]) : []).map((tv, k) => (
		<Text key={`drift-${i}-${k}`} wrap="truncate" color={p.color} dimColor={p.dim}>{tv}</Text>
	)));
}

// core's short form, as facts, for a page with no row to spare: the
// first with its key, as the packages' (p), its value cut short rather
// than the key; an error as one too
function driftFacts(v: DriftView | undefined, width: number): DriftFact[] {
	if (!v) return [];
	const facts: DriftFact[] = [...v.short, ...(v.error ? [{ label: t('sewr.core.common.configs', 'Configs'), value: protect('error', t('sewr.tui.overview.couldnt_be_checked', 'couldn\'t be checked')) }] : [])];
	return facts.map((f, i) => (i || !v.action || v.busy ? f
		: { ...f, value: `${fitColumns(f.value, Math.max(1, width - columnsOf(f.label) - 1 - 4))} (s)` }));
}

// the facts on as few lines as fit the width, whole facts per line (a
// fact wider than the width alone on its line, cut short); what the
// device is (fixed) on lines of its own, apart from what changes
function factLines(facts: Fact[], width: number): Fact[][] {
	const lines: Fact[][] = [];
	let used = 0;
	for (const [k, f] of facts.entries()) {
		const w = columnsOf(f.label) + 1 + columnsOf(f.value);
		const apart = k > 0 && !!facts[k - 1].fixed !== !!f.fixed;
		if (lines.length && !apart && used + GAP.length + w <= width) {
			lines[lines.length - 1].push(f);
			used += GAP.length + w;
		} else {
			lines.push([f]);
			used = w;
		}
	}
	return lines;
}

// the rows a table under its heading takes (a line before the heading;
// no rows or none loaded: a line saying so)
const sectionRows = (s: Section<unknown[]>) => 2 + (s.status === 'ok' && s.data.length ? 1 + s.data.length : 1);

export function OverviewView({ ubus, intervalMs, width, height, onExpired, allowed, open, ext, changes, client }: ViewProps) {
	const { slots, list } = useOverviewCheck(ubus, ext);
	const loader = useRef<OverviewLoader | undefined>(undefined);
	// (opened again this session: its last data at once, stale, then this poll's)
	const { data, prev, error, refresh, stale } = usePoll(() => (loader.current = new OverviewLoader(ubus, { extra: slots, history: graphsHistory(ubus, intervalMs) })), [ubus], onExpired, intervalMs,
		{ session: ubus, key: 'overview' });
	// packages' cards, after the page's own have answered
	const live = useContext(Live);
	const more = useOverviewCards(list, !!data && data.wireless.status !== 'loading', ext, () => import('./overview-cards.tsx'), m => m.makeCards(ubus, live));
	// package upgrades the lists have, asked once per visit (not polled: the
	// plugin runs apk for it), where the session may open Packages; nothing
	// shows without lists or upgrades, nor when it can't be asked
	const packages = allowed('/packages', 'read');
	const upgrades = usePageLoad(() => loadOverviewUpgrades(ubus), String, onExpired, [ubus], packages);
	const fact = packages ? upgradesFact(upgrades.data) : undefined;
	// the configs changed outside sewr's apply, asked once (again on r, and
	// once an apply has ended) where the session may; s marks them seen (or
	// starts watching again, once a watch has stopped), asked first, never
	// while an apply waits. A watch never started is sewr settings' to
	// say and start, as on the web.
	const waiting = inFlight(useStore(changes).apply);
	const drift = useDrift(ubus, onExpired, mayCall(ext.access, [driftAccess.read]) === true, waiting);
	const dv = driftView(drift.state, mayCall(ext.access, [driftAccess.seen]) === true, waiting, false);
	// what the Health page finds, as a count, where the session may open
	// it, once the page's own data is in; h opens it
	const health = useHealthCount(ubus, ext.access, onExpired, allowed('/health', 'read') && !!data, waiting);
	const healthIs = healthFact(health.findings);
	const { ask } = useKeys();
	usePageInput(input => {
		if (input === 'r') {
			// a reload, not a poll: the extensions checked again too
			loader.current?.again();
			refresh();
			void more?.cards.reload();
			void drift.reload();
			health.reload();
		}
		else if (input === 'p' && fact) open('/packages');
		else if (input === 'H' && healthIs) open('/health');
		else if (input === 's' && dv?.action && !dv.busy)
			ask({ text: dv.action === 'seen' ? DRIFT_SEEN_ASK() : DRIFT_START_ASK(), yes: driftActionLabel(dv.action), onYes: () => void drift.seen() });
	});

	// (laid out before the first reply: the sections' headings)
	if (!data) return error ? <Status data={data} error={error} />
		: <Pending titles={[t('sewr.core.common.interfaces', 'Interfaces'), t('sewr.core.pages.title.wireless', 'Wireless'), t('sewr.core.common.dhcp_leases', 'DHCP leases')]} />;
	const v = overviewView(data, prev);
	// the tiles, a line each: the polls' stats into the window Graphs keeps
	// too (a cached poll isn't a sample)
	const history = graphsHistory(ubus, intervalMs);
	if (data.stats && !stale) history.addReply(data.stats, data);
	const tiles = data.stats ? tileLines(overviewTiles(history, data.interfaces.status === 'ok' ? data.interfaces.data : [], client), width) : [];
	const own = [...v.facts, ...(fact ? [{ ...fact, value: `${fact.value} (p)` }] : []), ...(healthIs ? [{ ...healthIs, value: `${healthIs.value} (H)` }] : [])];
	// the leases get the rows the rest leaves (their header and a line for those not shown too)
	const spareWith = (factRows: number) => height - factRows - tiles.length - (error ? 1 : 0) - sectionRows(v.interfaces) - sectionRows(v.wireless) - 2 - 2 - 1;
	const leases = v.leases.status === 'ok' ? v.leases.data.length : 0;
	// the configs changed take what the leases can spare (keeping the line
	// that counts those not shown); with no row to spare, they're facts
	const budget = spareWith(factLines(own, width).length) - (leases ? 1 : 0);
	const changed = budget >= 1 ? driftRows(dv, width, budget) : [];
	const facts = factLines(budget >= 1 ? own : [...own, ...driftFacts(dv, width)], width);
	const room = spareWith(facts.length) - changed.length;
	// packages' cards take what the leases can spare
	const cards = more?.mod.cardLines(more.cards, width);
	const wanted = (cards?.before.length ?? 0) + (cards?.after.length ?? 0);
	const cardRows = Math.max(0, Math.min(wanted, room - 1 - Math.min(leases, MIN_LEASES)));
	// (a row kept for saying what doesn't fit of the cards under the built-in ones)
	const before = cards ? more!.mod.fitLines(cards.before, Math.min(cardRows - (cards.after.length && cardRows < wanted ? 1 : 0), cards.before.length)) : [];
	const after = cards ? more!.mod.fitLines(cards.after, cardRows - before.length) : [];
	const leaseRoom = room - cardRows;
	const maxLeases = leases <= Math.min(MAX_LEASES, leaseRoom) ? leases : Math.max(0, Math.min(MAX_LEASES, leaseRoom - 1));

	return (
		<Box flexDirection="column">
			{before}
			{facts.map(line => (
				<Text key={line[0].label} wrap="truncate">{line.map((f, i) => <Text key={f.label}>{i ? GAP : ''}<Text dimColor>{f.label} </Text>{f.value}</Text>)}</Text>
			))}
			{tiles}
			{changed}
			<Status data={data} error={error} stale={stale} />

			<Heading title={t('sewr.core.common.interfaces', 'Interfaces')} section={v.interfaces}>
				{rows => (rows.length ? <Table width={width} rows={rows} columns={interfaceColumns}
					max={{ interface: 24, protocol: 10, addresses: 30 }} color={{ interface: upDown }} /> : <Text dimColor>{NO_INTERFACES()}</Text>)}
			</Heading>

			<Heading title={t('sewr.core.pages.title.wireless', 'Wireless')} section={v.wireless}>
				{rows => (rows.length ? <Table width={width} rows={rows} columns={wifiColumns} max={{ network: 28 }} color={{ network: upDown }} />
					: <Text dimColor>{NO_WIRELESS()}</Text>)}
			</Heading>

			<Heading title={t('sewr.core.common.dhcp_leases', 'DHCP leases')} section={v.leases}>
				{rows => (rows.length ? <>
					<Table width={width} rows={rows.slice(0, maxLeases)} columns={leaseColumns} max={{ host: 24 }} />
					<More n={rows.length - maxLeases} />
				</> : <Text dimColor>{NO_LEASES()}</Text>)}
			</Heading>
			{after}

			<Footer text={keyLine(v.footer, keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh')))} />
		</Box>
	);
}
