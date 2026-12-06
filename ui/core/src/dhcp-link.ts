// The DHCP page's link from the Interfaces page: an interface's server,
// the page opened for it, and what sets one up. Apart from dhcp.ts, which
// loads with the DHCP page, so the Interfaces page doesn't bring it along.

import { t } from './i18n.ts';

// what sets one up (on the DHCP page and the Interfaces page)
export const SET_UP_DHCP_SERVER = () => t('sewr.core.common.set_up_a_dhcp_server', 'Set up a DHCP server');

// an interface's server: the page opened for it (the Interfaces page
// links to it)
export const DHCP_SERVER_PARAM = 'interface';
export const dhcpServerQuery = (iface: string) => ({ [DHCP_SERVER_PARAM]: iface });
