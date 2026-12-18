// DHCP: tabs of one form (core's DHCP_TABS, as the terminal has them):
// a server per interface; the leases, the active DHCPv4 and DHCPv6 ones
// above the static ones, each of which can become a static lease (core's
// makeStatic, makeStatic6); dnsmasq's instances and relays; tags, classes
// and network boot; odhcpd's own. Other pages link here for a static
// lease too (staticLeaseLink, on the leases' tab), and the Interfaces page
// for an interface's server (one set up if it has none).

import {
	ACTIVE_LEASES_TITLE, ACTIVE_LEASES6_TITLE, DHCP, DHCP_LEFT_TO_LUCI, DHCP_SERVER_PARAM, DHCP_TABS, type DhcpTab, dhcpTabOf, dhcpTabSections, type DhcpLeases, dhcpSettings, hasLeaseIds, hostRowFor, hostRowForLease6, type Lease, type Lease6,
	leaseIdColumns, lease6Columns, lease6Rows, type Lease6Row, leaseKeys, LEASES_LIST, LEASES_POLL_MS, type Loader, loadDhcpLeases, makeStatic, makeStatic6, mapSection, leaseRows, NO_LEASES6,
	errorsElsewhere, serverRowKey, setUpServer, STATIC_LEASE, staticLease6Action, staticLeaseAction, tabBlocked, tabInfos,
} from '@sewr/core';
import { type ComponentChildren, Fragment } from 'preact';
import { useEffect } from 'preact/hooks';
import { hashParts, type ScreenProps, staticLeaseQuery } from '../pages.ts';
import { Card, Heads, LeaseTable, None } from '../parts.tsx';
import { ExtrasBelow, ExtrasCells, extrasHeads, ExtrasNotes, useExtras } from '../extras.tsx';
import { SettingsFormView, useSettingsForm } from '../settings.tsx';
import { usePoll } from '../hooks.ts';
import { useTabs } from '../tabs.tsx';
import { aside, sentences, t } from '@sewr/core';

export default function DhcpScreen(props: ScreenProps) {
	const settings = useSettingsForm(dhcpSettings, props);
	const { form, view } = settings;
	const leases = usePoll((): Loader<DhcpLeases> => ({ load: () => loadDhcpLeases(props.ubus) }), [props.ubus], props.onExpired, LEASES_POLL_MS);
	const { tab: shown, bar, panel, choose } = useTabs('/dhcp', tabInfos(DHCP_TABS, dhcpTabOf, id => tabBlocked(view, dhcpTabSections, id)),
		t('sewr.web.screens.dhcp.dhcp_settings', 'DHCP settings'), true);
	const tab = (shown ?? 'servers') as DhcpTab;
	const elsewhere = errorsElsewhere(view, DHCP_TABS, dhcpTabSections, tab);
	// (the address without the link's query, on the tab it opens)
	const opened = (on: DhcpTab) => {
		history.replaceState(null, '', '#/dhcp');
		choose(on, false);
	};

	// the lease's static lease if it has one, else a new one from it
	const toStatic = (l: Pick<Lease, 'mac' | 'ip' | 'hostname'>) => {
		const key = makeStatic(form, l);
		if (key) settings.goTo(key);
	};
	const toStatic6 = (l: Lease6) => {
		const key = makeStatic6(form, l);
		if (key) settings.goTo(key);
	};

	// a "make static" link from another page, once the form is there; in a
	// tab that can't edit now (another tab edits, or that isn't known yet,
	// or an apply is under way) it waits until this one can
	const query = hashParts().query;
	const linked = staticLeaseQuery(query);
	// an interface's server, from the interfaces page: opened (also
	// read-only); one set up where it has none, once this tab can edit
	const server = query.get(DHCP_SERVER_PARAM);
	const waiting = !props.writable && (props.editingElsewhere || !props.lockKnown);
	// (a link to make a lease static: its tab at once, while it waits)
	useEffect(() => {
		if (linked) choose('leases', false);
	}, []);
	useEffect(() => {
		if (!view.loaded || !server) return;
		const key = serverRowKey(view, server);
		if (key) {
			opened('servers');
			settings.goTo(key);
		} else if (!waiting && !settings.settling) {
			opened('servers');
			if (props.writable) {
				const row = setUpServer(form, server);
				if (row >= 0) settings.goTo(form.state.sections[DHCP.servers].rows[row].key);
			}
		}
	}, [view.loaded, props.writable, waiting, settings.settling]);
	useEffect(() => {
		if (!view.loaded || !linked || waiting || settings.settling) return;
		opened('leases');
		if (props.writable) toStatic(linked);
	}, [view.loaded, props.writable, waiting, settings.settling]);

	const hosts = view.loaded ? view.sections[DHCP.hosts].rows : [];
	const editable = props.writable && view.loaded && !settings.settling && !view.saving;
	const leased = leases.data?.v4.status === 'ok' ? leaseRows(leases.data.v4.data) : undefined;
	const ids = !!leased && hasLeaseIds(leased.map(r => r.lease));
	const extras = useExtras(props, LEASES_LIST, leased?.map(leaseKeys), { done: leases.refresh });
	const editHere = aside('hint', t('sewr.web.screens.dhcp.hint.edit_here', '“Edit here” above edits them in this tab.'));
	return (
		<main class="page">
			{bar}
			{elsewhere && <p class="error" data-state="bad" role="alert">{elsewhere}</p>}
			{linked && (waiting || (settings.settling && !view.stale)) && <p class={waiting && props.editingElsewhere ? 'notice' : 'muted'} data-state={waiting && props.editingElsewhere ? 'warn' : undefined} role="status">
				{waiting && props.editingElsewhere
					? sentences(t('sewr.web.screens.dhcp.to_make_edit_settings', 'To make {name} a static lease, edit settings in this tab or in the tab that edits them.', { name: linked.hostname ?? linked.mac }), editHere)
					: waiting ? t('sewr.web.screens.dhcp.making_once_editable', 'Making {name} a static lease once this tab may edit settings…', { name: linked.hostname ?? linked.mac })
					: t('sewr.web.screens.dhcp.making_once_applied', 'Making {name} a static lease once the apply has ended…', { name: linked.hostname ?? linked.mac })}
			</p>}
			<div {...panel(tab)}>
				{tab === 'leases' && <>
					{leases.data && <Card title={ACTIVE_LEASES_TITLE()} section={mapSection(leases.data.v4, leaseRows)}>
						{rows => <LeaseTable rows={rows} extra={[...(ids ? leaseIdColumns : []), ...extrasHeads([], extras)]}
							after={l => <>{ids && <LeaseIds lease={l.lease} />}<ExtrasCells extras={extras} row={leaseKeys(l)} /></>}
							below={l => <ExtrasBelow extras={extras} row={leaseKeys(l)} span={ids ? 7 : 5} />} action={{
							label: STATIC_LEASE(),
							cell: ({ lease }) => {
								const a = staticLeaseAction(hostRowFor(hosts, lease.mac) >= 0, editable);
								return a.button ? <button type="button" class="link" onClick={() => toStatic(lease)}>{a.button}</button>
									: a.text && <span class="muted">{a.text}</span>;
							},
						}} />}
					</Card>}
					{leases.data && <Card title={ACTIVE_LEASES6_TITLE()} section={mapSection(leases.data.v6, lease6Rows)}>
						{rows => <Lease6Table rows={rows} action={{
							label: STATIC_LEASE(),
							cell: ({ lease }) => {
								const a = staticLease6Action(lease, hostRowForLease6(hosts, lease), editable);
								return a.button ? <button type="button" class="link" onClick={() => toStatic6(lease)}>{a.button}</button>
									: a.text && <span class="muted">{a.text}</span>;
							},
						}} />}
					</Card>}
					<ExtrasNotes extras={extras} />
				</>}
				<SettingsFormView settings={settings} writable={props.writable} elsewhere={props.editingElsewhere} deciding={!props.lockKnown} only={dhcpTabSections(tab)} />
				{DHCP_LEFT_TO_LUCI() && <p class="muted small">{DHCP_LEFT_TO_LUCI()}</p>}
			</div>
		</main>
	);
}

// DHCPv6 leases, an address a line; action: a last column ("make static")
function Lease6Table({ rows, action }: { rows: Lease6Row[]; action: { label: string; cell: (l: Lease6Row) => ComponentChildren } }) {
	if (!rows.length) return <p class="muted" data-state="empty">{NO_LEASES6()}</p>;
	const [host, addresses, duid, iaid, expires] = lease6Columns.map(c => c.header);
	return (
		<table class="stack">
			<Heads columns={lease6Columns} extra={action.label} />
			<tbody>
				{rows.map(l => <tr key={l.key}>
					<td data-label={host}>{l.host ?? <None />}</td>
					<td data-label={addresses} class="mono">{l.lease.addresses.length && !l.lease.prefix && !l.lease.temporary ? l.lease.addresses.map((a, i) => <Fragment key={a}>{i > 0 && <br />}{a}</Fragment>) : l.cells.addresses}</td>
					<td data-label={duid} class="mono">{l.cells.duid}</td>
					<td data-label={iaid} class="mono">{l.cells.iaid}</td>
					<td data-label={expires}>{l.cells.expires}</td>
					<td data-label={action.label}>{action.cell(l)}</td>
				</tr>)}
			</tbody>
		</table>
	);
}

// a DHCPv4 lease's DUID and IAID, where some lease has them (after the
// action column: the overview's table is the same without them)
const LeaseIds = ({ lease }: { lease: Lease }) => (
	<><td data-label="DUID" class="mono">{lease.duid ?? <None />}</td><td data-label="IAID" class="mono">{lease.iaid ?? <None />}</td></>
);
