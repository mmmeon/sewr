// DHCP leases as the overview and the DHCP page list them (in the web's
// first load: the DHCP page's own are views/dhcp-leases.ts).

import { formatDuration } from '../format.ts';
import type { Lease } from '../leases.ts';
import { type Column, NONE, type ViewRow } from './common.ts';
import { perLocaleList, t } from '../i18n.ts';

export type LeaseColumn = 'host' | 'address' | 'mac' | 'expires' | 'duid' | 'iaid';

export const leaseColumns: Column<LeaseColumn>[] = perLocaleList(() => ([
	{ key: 'host', header: t('sewr.core.common.host', 'Host') },
	{ key: 'address', header: t('sewr.core.common.address', 'Address') },
	{ key: 'mac', header: 'MAC' },
	{ key: 'expires', header: t('sewr.core.views.leases.expires', 'Expires') },
]));

export const NO_LEASES = () => t('sewr.core.views.leases.no_leases', 'No active leases.');

// what packages add to the list (views/list-extras.ts), and what a row's known by
export const LEASES_LIST = { column: 'dhcp.leases.column', action: 'dhcp.leases.action' };
export const leaseKeys = (r: Pick<LeaseRow, 'lease'>) => ({ mac: r.lease.mac, ip: r.lease.ip });

export interface LeaseRow extends ViewRow<LeaseColumn> {
	lease: Lease;
	host?: string; // its name, if it has one
}

export const leaseRows = (items: Lease[]): LeaseRow[] => items.map(l => ({
	key: l.mac + l.ip,
	lease: l,
	host: l.hostname,
	cells: { host: l.hostname ?? NONE, address: l.ip, mac: l.mac, expires: expiresText(l.expires), duid: l.duid ?? NONE, iaid: l.iaid ?? NONE },
}));

export const expiresText = (s: number | undefined) => (s == null ? t('sewr.core.views.leases.never_expires', 'never') : formatDuration(s));
