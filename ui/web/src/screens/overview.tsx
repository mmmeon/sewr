import {
	allowed as mayCall, call, driftAccess, type Fact, inFlight, type Json, type InterfaceRow, interfaceColumns, leaseColumns, PENDING, loadOverviewUpgrades, NO_INTERFACES, NO_WIRELESS, OVERVIEW_POLL_MS, overviewCardsHook, OverviewLoader,
	overviewView, type Result, SSID_MISSING, type Seeded, type Ubus, upgradesFact, wifiColumns, type WifiRow,
} from '@sewr/core';
import { type ComponentChildren, Fragment } from 'preact';
import { useContext, useEffect, useState } from 'preact/hooks';
import { base, Reachable, useLoad, usePoll, useStore } from '../hooks.ts';
import { Card, Dot, Footer, Heads, LeaseTable, LoadError, None, Pending, TableFrame } from '../parts.tsx';
import { type ScreenProps, staticLeaseLink } from '../pages.ts';
import { t } from '@sewr/core';

const { useOverviewCheck, useOverviewCards } = overviewCardsHook(base);

export default function OverviewScreen({ ubus, onExpired, allowed, ext, changes }: ScreenProps) {
	const { slots, list } = useOverviewCheck(ubus, ext);
	// (opened again this session: its last data at once, stale, then this poll's)
	const { data, prev, error, stale } = usePoll(() => new OverviewLoader(ubus, { extra: slots, history: ringSeed(ubus) }), [ubus], onExpired, OVERVIEW_POLL_MS,
		{ session: ubus, key: 'overview' });
	// packages' cards, in a chunk of their own, after the page's own have answered
	const reachable = useContext(Reachable);
	const more = useOverviewCards(list, !!data && data.wireless.status !== 'loading', ext, () => import('../overview-cards.tsx'), m => m.makeCards(ubus, reachable));
	// the configs changed outside sewr's apply, in a chunk of their own,
	// where the session may ask (the shell's access answers)
	const drift = useDriftCard(mayCall(ext.access, [driftAccess.read]) === true);
	const waiting = inFlight(useStore(changes).apply);
	// what the Health page finds, as a count, in a chunk of its own, where the
	// session may open it, once the page's own data is in
	const health = useHealthFact(allowed('/health', 'read') && !!data);
	// the tiles, in a chunk of their own, once there are stats to show
	const tiles = useTiles(!!data?.stats);

	useEffect(() => {
		// for timing page loads: first data on screen, then all of it
		if (data && !prev && !stale) performance.mark('sewr:overview');
		if (data && data.wireless.status !== 'loading' && !performance.getEntriesByName('sewr:overview-complete').length)
			performance.mark('sewr:overview-complete');
	}, [data, prev, stale]);

	const v = data && overviewView(data, prev);
	return (
		<main class="page" aria-busy={stale || undefined}>
			<LoadError error={error} />
			{/* laid out at once: the cards' headings and tables' heads, each
			    filled as its reply comes */}
			{more && v && <more.mod.Cards cards={more.cards} at="before" />}
			{v ? <SystemCard facts={v.facts} upgrades={allowed('/packages', 'read') ? <Upgrades ubus={ubus} onExpired={onExpired} /> : undefined}
				health={health && <health.HealthFact ubus={ubus} access={ext.access} onExpired={onExpired} waiting={waiting} />} />
				: <Pending title={t('sewr.core.pages.title.system', 'System')} />}
			{tiles && data?.stats && <tiles.Tiles ubus={ubus} seed={() => takeSeed(ubus)} stats={data.stats} load={data} fresh={!stale} interfaces={data.interfaces.status === 'ok' ? data.interfaces.data : []} />}
			{/* (after the System card: it loads later, and moves nothing above it) */}
			{drift && v && <drift.DriftCard ubus={ubus} onExpired={onExpired} maySee={mayCall(ext.access, [driftAccess.seen]) === true} waiting={waiting} />}
			<Card title={t('sewr.core.common.interfaces', 'Interfaces')} section={v?.interfaces ?? PENDING} frame={<TableFrame columns={interfaceColumns} />}>
				{rows => <Interfaces rows={rows} />}
			</Card>
			<Card title={t('sewr.core.pages.title.wireless', 'Wireless')} section={v?.wireless ?? PENDING} frame={<TableFrame columns={wifiColumns} />}>
				{rows => <Wireless rows={rows} />}
			</Card>
			<Card title={t('sewr.core.common.dhcp_leases', 'DHCP leases')} section={v?.leases ?? PENDING} frame={<TableFrame columns={leaseColumns} />}>
				{leases => <LeaseTable rows={leases} action={allowed('/dhcp', 'write')
					? { label: t('sewr.core.views.leases.static_lease', 'Static lease'), cell: l => <a href={staticLeaseLink(l.lease)}>{t('sewr.core.views.leases.make_static', 'Make static')}</a> } : undefined} />}
			</Card>
			{more && v && <more.mod.Cards cards={more.cards} at="after" />}
			{v && <Footer text={v.footer} />}
		</main>
	);
}

// the drift card's module once it may be used (run), loaded once; none if
// it fails to load (nothing is said then)
function useDriftCard(run: boolean) {
	const [mod, setMod] = useState<typeof import('../drift.tsx')>();
	useEffect(() => {
		if (!run || mod) return;
		let live = true;
		import('../drift.tsx').then(m => live && setMod(m), () => {});
		return () => {
			live = false;
		};
	}, [run]);
	return run ? mod : undefined;
}

// The samples rpcd kept (sewr-monitor's history) for the tiles' window,
// asked with the Overview's first poll: the window is in the tiles' chunk
// (core's GraphsHistory, not in the first page load), so until that has
// loaded the reply waits here for the tiles to take it; once it has, the
// window says whether it still wants them.
let tilesModule: typeof import('../tiles.tsx') | undefined;
const waiting = new WeakMap<Ubus, { sid: string; reply: Result<Json> }>();
const ringSeed = (ubus: Ubus): Seeded => ({
	seedCall: () => (tilesModule ? tilesModule.tilesHistory(ubus).seedCall()
		: waiting.get(ubus)?.sid === ubus.sid ? undefined : call('sewr-monitor', 'history')),
	seed: reply => (tilesModule ? tilesModule.tilesHistory(ubus).seed(reply) : void waiting.set(ubus, { sid: ubus.sid, reply })),
});
function takeSeed(ubus: Ubus): Result<Json> | undefined {
	const w = waiting.get(ubus);
	waiting.delete(ubus);
	return w?.sid === ubus.sid ? w.reply : undefined;
}

// the tiles' module once there's something for them, loaded once; none if
// it fails to load (the System card has the figures still)
function useTiles(run: boolean) {
	const [mod, setMod] = useState<typeof import('../tiles.tsx')>();
	useEffect(() => {
		if (!run || mod) return;
		let live = true;
		import('../tiles.tsx').then(m => {
			tilesModule = m;
			if (live) setMod(m);
		}, () => {});
		return () => {
			live = false;
		};
	}, [run]);
	return run ? mod : undefined;
}

// the Health count's module once it may be used (run), loaded once; none
// if it fails to load (nothing is said then)
function useHealthFact(run: boolean) {
	const [mod, setMod] = useState<typeof import('../health-count.tsx')>();
	useEffect(() => {
		if (!run || mod) return;
		let live = true;
		import('../health-count.tsx').then(m => live && setMod(m), () => {});
		return () => {
			live = false;
		};
	}, [run]);
	return run ? mod : undefined;
}

// Package upgrades the lists have, asked once per visit (not polled: the
// plugin runs apk for it, and keeps the answer until the lists or the
// installed packages change). Nothing shows without lists or upgrades,
// nor when it can't be asked.
function Upgrades({ ubus, onExpired }: { ubus: Ubus; onExpired: () => void }) {
	const { data } = useLoad(() => loadOverviewUpgrades(ubus), String, onExpired, true, [ubus]);
	const fact = upgradesFact(data);
	if (!fact) return null;
	return <><dt>{fact.label}</dt><dd><a href="#/packages">{fact.value}</a></dd></>;
}

function SystemCard({ facts, upgrades, health }: { facts: Fact[]; upgrades?: ComponentChildren; health?: ComponentChildren }) {
	return (
		<section class="card">
			<h2>{t('sewr.core.pages.title.system', 'System')}</h2>
			<dl class="facts">
				{facts.map(f => <Fragment key={f.label}>
					<dt>{f.label}</dt>
					<dd>{f.meter ? <span class="meter">
						<meter min={0} max={f.meter.total} value={f.meter.used} high={f.meter.high} optimum={0} />
						{f.meter.text}
					</span> : f.value}</dd>
				</Fragment>)}
				{upgrades}
				{health}
			</dl>
		</section>
	);
}

function Interfaces({ rows }: { rows: InterfaceRow[] }) {
	if (!rows.length) return <p class="muted" data-state="empty">{NO_INTERFACES()}</p>;
	return (
		<table class="stack">
			<Heads columns={interfaceColumns} />
			<tbody>
				{rows.map(i => (
					<tr key={i.key}>
						<td data-label={t('sewr.core.common.interface', 'Interface')}>
							<Dot tone={i.tone} label={i.state} /> {i.name}
							{i.device && <span class="muted"> ({i.device})</span>}
						</td>
						<td data-label={t('sewr.core.common.protocol', 'Protocol')}>{i.cells.protocol}</td>
						<td data-label={t('sewr.core.common.addresses', 'Addresses')} class="addr">
							{i.addresses.map(a => <div key={a}>{a}</div>)}
							{!i.addresses.length && <None />}
						</td>
						<td data-label={t('sewr.core.common.traffic', 'Traffic')}>
							{!i.traffic ? <None /> : i.traffic.map(f => (
								<div key={f.arrow}>{f.arrow} {f.total}{f.rate && <span class="muted"> · {f.rate}</span>}</div>
							))}
						</td>
						<td data-label={t('sewr.core.views.overview.uptime', 'Uptime')}>{i.uptime ?? <None />}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}

function Wireless({ rows }: { rows: WifiRow[] }) {
	if (!rows.length) return <p class="muted" data-state="empty">{NO_WIRELESS()}</p>;
	return (
		<table class="stack">
			<Heads columns={wifiColumns} />
			<tbody>
				{rows.map(w => (
					<tr key={w.key}>
						<td data-label={t('sewr.core.common.wifi_network', 'Network')}>
							<Dot tone={w.tone} label={w.state} /> {w.ssid ?? <span class="muted" data-state="empty">{SSID_MISSING()}</span>}
						</td>
						<td data-label={t('sewr.core.common.mode', 'Mode')}>{w.mode || <None />}</td>
						<td data-label={t('sewr.core.common.radio', 'Radio')}>{w.radio}{w.band && <span class="muted"> · {w.band}</span>}</td>
						<td data-label={t('sewr.core.common.channel', 'Channel')}>
							{w.channel ?? <None />}
							{w.frequency && <span class="muted"> · {w.frequency}</span>}
						</td>
						<td data-label={t('sewr.core.views.overview.clients_signal', 'Clients / signal')}>
							{w.signal ? <><Dot tone={w.signal.tone} label={w.signal.level} /> {w.signal.text}</> : w.clients ?? <None />}
						</td>
						<td data-label={t('sewr.core.common.rate', 'Rate')}>{w.rate ?? <None />}</td>
					</tr>
				))}
			</tbody>
		</table>
	);
}
