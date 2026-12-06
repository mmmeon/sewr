// rpcd's logins (the `login` sections of /etc/config/rpcd: what LuCI and
// sewr sign in with) and the ACL groups the router has, through the
// sewr-logins plugin (../../../packages/sewr/root/usr/share/sewr/rpcd/sewr-logins; the
// sewr-logins ACL group). Changes go at once (not staged): rpcd reads its
// config at each sign-in.
//
// A login's password is a system user's (`$p$root`: rpcd checks
// /etc/shadow) or its own, which the router hashes from what's typed (no
// hash is made here or ever sent back). The plugin checks everything here
// again, and refuses a change that leaves no administrator (`*` in the
// write list, with a password) unless forced.

import { type Ubus, ubusAccess, UbusError, UbusStatus } from './client.ts';
import { AdminError, passwordError } from './admin.ts';
import { t } from './i18n.ts';

export const loginsAccess = {
	list: ubusAccess('sewr-logins', 'list'),
	set: ubusAccess('sewr-logins', 'set'),
	remove: ubusAccess('sewr-logins', 'remove'),
};

// how a login's password is kept: a system user's ($p$user), its own
// hash, none (nobody can sign in with it), or something else (a hash
// rpcd may not read, a plain text)
export type PasswordKind = 'system' | 'own' | 'none' | 'other';

export interface Login {
	section: string;   // the UCI section: what set and remove take
	username: string;
	password: PasswordKind;
	user?: string;     // system: whose
	read: string[];    // ACL groups (rpcd globs)
	write: string[];
}

export interface AclGroup {
	name: string;
	description: string;
	read: boolean;     // it grants something to read
	write: boolean;    // ... and to change
}

export interface Logins {
	logins: Login[];
	users: string[];   // system users with a password, for $p$
	groups: AclGroup[];
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []);
const KINDS: PasswordKind[] = ['system', 'own', 'none', 'other'];

export async function loadLogins(ubus: Ubus): Promise<Logins> {
	const r = await ubus.call<any>('sewr-logins', 'list');
	const logins = (Array.isArray(r?.logins) ? r.logins : []).flatMap((l: any): Login[] => (typeof l?.section === 'string' ? [{
		section: l.section,
		username: typeof l.username === 'string' ? l.username : '',
		password: KINDS.includes(l.password) ? l.password : 'other',
		...(typeof l.user === 'string' ? { user: l.user } : {}),
		read: strings(l.read),
		write: strings(l.write),
	}] : []));
	const groups = (Array.isArray(r?.groups) ? r.groups : []).flatMap((g: any): AclGroup[] => (typeof g?.name === 'string' ? [{
		name: g.name, description: typeof g.description === 'string' ? g.description : '', read: !!g.read, write: !!g.write,
	}] : []));
	return { logins, users: strings(r?.users), groups };
}

// --- what's checked (as the plugin does)

export const usernameError = (u: string): string | undefined => (u === '' ? t('sewr.core.logins.enter_a_username', 'Enter a username')
	: !/^[A-Za-z0-9_.@][A-Za-z0-9_.@-]{0,31}$/.test(u) ? t('sewr.core.logins.letters_digits_and_not_first', 'Letters, digits, _ . @ and - (not first), at most 32') : undefined);

export const GROUPS_MAX = 64;

export const groupError = (g: string): string | undefined =>
	(/^[A-Za-z0-9_.*?-]{1,64}$/.test(g) ? undefined : t('sewr.core.logins.a_group_name_or_pattern', 'A group name or pattern: letters, digits, _ . - and the wildcards * ?'));

// rpcd's glob (fnmatch: * and ?) against a group's name
export function globMatches(pattern: string, name: string): boolean {
	const re = new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\-]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
	return re.test(name);
}

// the groups a list grants (its patterns matched)
export const grantedGroups = (list: string[], groups: AclGroup[]) => groups.filter(g => list.some(p => globMatches(p, g.name)));

// an administrator: may change everything, and can sign in
export const isAdmin = (l: Pick<Login, 'password' | 'write'>) => l.password !== 'none' && l.write.includes('*');

// whether the logins after a change (replacing section's, or removing it:
// after undefined) still have an administrator, where they had one
export function keepsAdmin(logins: Login[], section: string | undefined, after?: Pick<Login, 'password' | 'write'>): boolean {
	if (!logins.some(isAdmin)) return true;
	const then: Pick<Login, 'password' | 'write'>[] = logins.filter(l => l.section !== section);
	if (after) then.push(after);
	return then.some(isAdmin);
}

// --- changes

export interface LoginChange {
	section?: string;       // the login's section; none: a new one
	username: string;
	password?: string;      // a new password of its own (hashed by the router)
	user?: string;          // or a system user's
	read?: string[];        // none: the login keeps its own (a new one: none)
	write?: string[];
	force?: boolean;        // even if it leaves no administrator
}

export type LoginRefusal = 'exists' | 'last_admin';

// What's wrong with a change before it's sent (by field), {} if nothing.
export function loginChangeErrors(c: LoginChange, logins: Login[]): Partial<Record<'username' | 'password' | 'user' | 'read' | 'write', string>> {
	const out: Partial<Record<'username' | 'password' | 'user' | 'read' | 'write', string>> = {};
	const u = usernameError(c.username);
	if (u) out.username = u;
	else if (logins.some(l => l.username === c.username && l.section !== c.section)) out.username = t('sewr.core.logins.another_login_has_this_username', 'Another login has this username');
	if (c.password !== undefined) {
		const p = passwordError(c.password);
		if (p) out.password = p;
	}
	if (c.password === undefined && c.user === undefined && !c.section) out.password = t('sewr.core.logins.a_new_login_needs_a', 'A new login needs a password');
	for (const which of ['read', 'write'] as const) {
		const l = c[which] ?? [];
		const bad = l.find(g => groupError(g));
		if (bad !== undefined) out[which] = `${bad || '(empty)'}: ${groupError(bad)}`;
		else if (l.length > GROUPS_MAX) out[which] = t('sewr.core.logins.at_most', 'At most {groups_max}', { groups_max: GROUPS_MAX });
	}
	return out;
}

// Adds or changes a login at once: its section, or the refusal. Only
// what's given is sent: read or write left out keep the login's (so a
// change made meanwhile elsewhere isn't undone).
export async function saveLogin(ubus: Ubus, c: LoginChange): Promise<{ section: string } | { refused: LoginRefusal }> {
	const args: Record<string, unknown> = { username: c.username };
	if (c.section) args.section = c.section;
	if (c.password !== undefined) args.password = c.password;
	else if (c.user !== undefined) args.user = c.user;
	if (c.read) args.read = c.read;
	if (c.write) args.write = c.write;
	if (c.force) args.force = true;
	try {
		const r = await ubus.call<{ section?: string; refused?: LoginRefusal }>('sewr-logins', 'set', args);
		if (r?.refused === 'exists' || r?.refused === 'last_admin') return { refused: r.refused };
		if (typeof r?.section !== 'string') throw new AdminError(t('sewr.core.logins.the_router_didn_t_say', 'The router didn\'t say the login was saved'));
		return { section: r.section };
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.INVALID_ARGUMENT)) throw new AdminError(t('sewr.core.logins.the_router_doesn_t_take', 'The router doesn\'t take this login (its username, password, system user or groups)'));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) throw new AdminError(t('sewr.core.logins.that_login_isn_t_there', 'That login isn\'t there any more'));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new AdminError(t('sewr.core.logins.saving_the_login_failed_on', 'Saving the login failed on the router; it\'s as it was'));
		throw e;
	}
}

// Removes a login at once: true, or the refusal (false: it wasn't there).
export async function removeLogin(ubus: Ubus, section: string, force = false): Promise<true | false | { refused: 'last_admin' }> {
	try {
		const r = await ubus.call<{ removed?: boolean; refused?: string }>('sewr-logins', 'remove', { section, ...(force ? { force: true } : {}) });
		if (r?.refused === 'last_admin') return { refused: 'last_admin' };
		return !!r?.removed;
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) return false;
		if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new AdminError(t('sewr.core.logins.removing_the_login_failed_on', 'Removing the login failed on the router; it\'s as it was'));
		throw e;
	}
}
