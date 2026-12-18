// The session's whole ACL, as rpcd handed it out (session access with no
// check), kept for the session in memory (page-cache.ts: gone on
// sign-out, expiry and a new sign-in). rpcd copies a login's ACL into its
// session at login, so it doesn't change while the session lasts: a page
// opened later answers its checks from it, without asking rpcd first and
// loading its data only after that (AccessController). The shell's
// startup asks for it (startup.ts), the terminal's access controller too.
// In the web's first load (startup.ts).

import { type AccessCheck, type Acl, aclAnswers, type Ubus } from './client.ts';
import { cached, keep } from './page-cache.ts';

const slotOf = (ubus: Ubus) => ({ session: ubus, key: 'session-acl' });

// keeps an ACL handed out to a call begun on ubus's session now (for
// aclQuery's and checkAccess's got)
export function keepAcl(ubus: Ubus): (acl: Acl) => void {
	const sid = ubus.sid;
	return acl => keep(slotOf(ubus), sid, acl);
}

// the answers the session's kept ACL gives to the checks (those it
// settles), undefined when none is kept
export function keptAnswers(ubus: Ubus, checks: AccessCheck[]): Map<string, boolean> | undefined {
	const acl = cached<Acl>(slotOf(ubus));
	return acl && aclAnswers(acl, checks);
}
