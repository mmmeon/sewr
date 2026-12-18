// The DHCP page's lease lists, beyond the overview's (views/leases.ts):
// the DHCPv4 leases' DUID and IAID, the DHCPv6 leases, and what the page
// offers for each (making it a static lease). Only the DHCP page loads it.

import type { Lease } from '../leases.ts';
import { type Lease6, lease6Key } from '../leases6.ts';
import { expiresText } from './leases.ts';
import { type Column, NONE, type ViewRow } from './common.ts';
import { perLocaleList, t } from '../i18n.ts';
import { aside } from '../locale.ts';

// the DHCP page's active leases, polled this often
export const LEASES_POLL_MS = 10_000;

// the client's DUID and IAID, where any lease has them
export const leaseIdColumns: Column<'duid' | 'iaid'>[] = perLocaleList(() => ([{ key: 'duid', header: 'DUID' }, { key: 'iaid', header: 'IAID' }]));
export const hasLeaseIds = (items: Lease[]) => items.some(l => l.duid);

// --- DHCPv6 leases (the page's second list)

export type Lease6Column = 'host' | 'addresses' | 'duid' | 'iaid' | 'expires';

export const lease6Columns: Column<Lease6Column>[] = perLocaleList(() => ([
	{ key: 'host', header: t('sewr.core.common.host', 'Host') },
	{ key: 'addresses', header: t('sewr.core.common.addresses', 'Addresses') },
	{ key: 'duid', header: 'DUID' },
	{ key: 'iaid', header: 'IAID' },
	{ key: 'expires', header: t('sewr.core.views.leases.expires', 'Expires') },
]));

export const NO_LEASES6 = () => t('sewr.core.views.leases.no_leases6', 'No active DHCPv6 leases.');

export interface Lease6Row extends ViewRow<Lease6Column> {
	lease: Lease6;
	host?: string;
}

// addresses one to a line where a client can (the web), else between
// commas; delegated prefixes and temporary addresses said so
export const lease6Rows = (items: Lease6[]): Lease6Row[] => items.map(l => {
	const list = l.addresses.join(', ');
	return {
		key: lease6Key(l),
		lease: l,
		host: l.hostname,
		cells: {
			host: l.hostname ?? NONE,
			addresses: !l.addresses.length ? NONE
				: l.prefix ? t('sewr.core.views.leases.delegated', 'Delegated: {prefixes}', { prefixes: list })
				: l.temporary ? t('sewr.core.views.leases.temporary', 'Temporary: {addresses}', { addresses: list }) : list,
			duid: l.duid, iaid: l.iaid, expires: expiresText(l.expires),
		},
	};
});

// --- making a lease static

// the column of the lease's action, and what it is: a button to make it a
// static lease (or edit the one it has) where the page can edit, else a
// word if it has one
export const STATIC_LEASE = () => t('sewr.core.views.leases.static_lease', 'Static lease');
export const MAKE_STATIC = () => t('sewr.core.views.leases.make_static', 'Make static');

export function staticLeaseAction(fixed: boolean, editable: boolean): { button?: string; text?: string } {
	if (editable) return { button: fixed ? t('sewr.core.views.leases.edit_static_lease', 'Edit static lease') : MAKE_STATIC() };
	return fixed ? { text: t('sewr.core.views.leases.static', 'static') } : {};
}

// a DHCPv6 lease's: row, its static lease's (dhcp.ts' hostRowForLease6);
// odhcpd serving it by one the page doesn't find (by its name, say) is
// static all the same; temporary addresses can't be kept
export function staticLease6Action(l: Pick<Lease6, 'temporary' | 'static'>, row: number, editable: boolean): { button?: string; text?: string } {
	if (l.temporary) return {};
	if (row < 0 && l.static) return { text: t('sewr.core.views.leases.static', 'static') };
	return staticLeaseAction(row >= 0, editable);
}

// what the DHCP page leaves to LuCI
export const DHCP_LEFT_TO_LUCI = () => aside('explain', t('sewr.core.views.leases.explain.dhcp_left_to_luci_dns', 'Left to LuCI: the DNS settings of dnsmasq instances after the first (the DNS page sets the first one\'s).'));
