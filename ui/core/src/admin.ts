// Administration: the root password, dropbear's authorized keys (both at
// once, through the sewr-system plugin: ../../../packages/sewr/root/usr/share/
// rpcd/ucode/sewr-system), and the SSH and web server settings (UCI,
// applied with rollback like any other).
//
// The plugin checks everything here again; these checks are for saying
// what's wrong before sending.

import { call, refusal, uciList, Ubus, ubusAccess, UbusError, UbusStatus, uciAccess } from './client.ts';
import { type ChoiceContext, type Choice, type FormDef, type FormErrors, type FormValues, isPort, rule, type SaveQuestion } from './form.ts';
import type { Client } from './views/common.ts';
import { WEB } from './page-tabs.ts';
import { demoText, errorText } from './errors.ts';
import { isIPv4, isIPv6 } from './ip.ts';
import { fromBase64, sshFingerprint } from './sha256.ts';
import { type AuthorizedKey, keyBlob, keyLines, type PublicKey, sshString } from './ssh-keys.ts';
import { perLocale, perLocaleList, t } from './i18n.ts';
import { aside, protect } from './locale.ts';
import { sentences } from './sentences.ts';
import { shared } from './shared-load.ts';

// the calls each part of the page makes (the sewr-admin ACL group;
// listing keys is a read, the rest writes)
export const adminAccess = {
	keys: ubusAccess('sewr-system', 'keys'),
	addKey: ubusAccess('sewr-system', 'add_key'),
	removeKey: ubusAccess('sewr-system', 'remove_key'),
	keyOptions: ubusAccess('sewr-system', 'set_key_options'),
	certPaths: ubusAccess('sewr-system', 'cert_paths'),
	uploadCert: ubusAccess('sewr-system', 'upload_cert'),
	// the logins listed (sewr-logins' read: usernames and groups), and changed (its write)
	logins: ubusAccess('sewr-logins', 'list'),
	setLogin: ubusAccess('sewr-logins', 'set'),
	removeLogin: ubusAccess('sewr-logins', 'remove'),
	password: ubusAccess('sewr-system', 'set_password'),
	// the system users (a read), another user's password set or locked
	users: ubusAccess('sewr-system', 'users'),
	userPassword: ubusAccess('sewr-system', 'set_user_password'),
	lockUser: ubusAccess('sewr-system', 'lock_user'),
	// the HTTP authentication file read (users, never passwords), a new one written
	webAuth: ubusAccess('sewr-system', 'web_auth'),
	writeWebAuth: ubusAccess('sewr-system', 'write_web_auth'),
	cert: ubusAccess('sewr-system', 'cert'),
	webRead: uciAccess('uhttpd', 'read'),
	webWrite: uciAccess('uhttpd', 'write'),
};

// the router said no; message: for the page
export class AdminError extends Error {
	constructor(message: string) {
		super(message);
		this.name = 'AdminError';
	}
}

// what the page says for a failed call it doesn't explain itself
export const adminError = (e: unknown) => (e instanceof AdminError ? e.message
	: demoText(e) ?? (e instanceof UbusError && e.forbidden ? t('sewr.core.common.not_allowed', 'not allowed for this account')
	: e instanceof UbusError && e.notFound ? t('sewr.core.errors.older_package', 'the router doesn\'t have this (its sewr package is older than this sewr)')
	: errorText(e)));

// --- the root password

// busybox passwd reads a line of at most 127 bytes per prompt
export const PASSWORD_MAX = 127;

const utf8 = (s: string) => new TextEncoder().encode(s);

// What's wrong with a new password; undefined if the router takes it.
export function passwordError(p: string): string | undefined {
	if (p === '') return t('sewr.core.admin.enter_a_password', 'Enter a password');
	if (/[\x00-\x1f\x7f]/.test(p)) return t('sewr.core.admin.no_tabs_line_breaks_or', 'No tabs, line breaks or other control characters');
	const n = utf8(p).length;
	if (n > PASSWORD_MAX) return t('sewr.core.admin.too_long_at_most_bytes', 'Too long: at most {password_max} bytes (this is {bytes}; letters with accents and other non-ASCII characters take 2–4)', { password_max: PASSWORD_MAX, bytes: n });
	return undefined;
}

// a password and its repetition: errors by field
export function passwordsError(p: string, again: string): { password?: string; again?: string } {
	const password = passwordError(p);
	if (password) return { password };
	return p === again ? {} : { again: t('sewr.core.admin.the_passwords_don_t_match', 'The passwords don\'t match') };
}

// Sets root's password on the router (at once: it isn't staged). Throws
// AdminError with what to say, or the UbusError of a failed call.
export async function setPassword(ubus: Ubus, password: string): Promise<void> {
	const bad = passwordError(password);
	if (bad) throw new AdminError(bad);
	try {
		const r = await ubus.call<{ set?: boolean }>('sewr-system', 'set_password', { password });
		if (r?.set !== true) throw new AdminError(t('sewr.core.admin.the_router_didn_t_say', 'The router didn\'t say the password changed'));
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.INVALID_ARGUMENT)) throw new AdminError(t('sewr.core.admin.the_router_doesn_t_take', 'The router doesn\'t take this password'));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new AdminError(t('sewr.core.admin.setting_the_password_failed_on', 'Setting the password failed on the router (passwd); the old one still works'));
		throw e;
	}
}

// --- other users (/etc/passwd's)

export interface SystemUser {
	name: string;
	uid: number;
	gid: number;
	home: string;
	shell: string;
	login: boolean;                                  // a shell /etc/shells lists
	password: 'set' | 'locked' | 'none' | 'empty';   // never the hash
	kind: 'user' | 'root' | 'system';                // user: uid 1000-32767, the only ones changed here
	twice?: boolean;                                 // /etc/passwd has the name again
}

// whose password this page sets: a normal user named once
export const userChangeable = (u: SystemUser) => u.kind === 'user' && !u.twice;

const USER_STATES = new Set(['set', 'locked', 'none', 'empty']);
const USER_KINDS = new Set(['user', 'root', 'system']);

// (the users list and the web server's sign-in ask at once as the page
// opens: one call for both)
export async function loadUsers(ubus: Ubus): Promise<SystemUser[]> {
	const r = await shared(ubus, 'sewr-system users', () => ubus.call<{ users?: any[] }>('sewr-system', 'users'));
	return (Array.isArray(r?.users) ? r.users : []).filter(u => typeof u?.name === 'string' && typeof u.uid === 'number' && USER_STATES.has(u.password) && USER_KINDS.has(u.kind))
		.map(u => ({
			name: u.name, uid: u.uid, gid: typeof u.gid === 'number' ? u.gid : 0, home: typeof u.home === 'string' ? u.home : '', shell: typeof u.shell === 'string' ? u.shell : '',
			login: u.login === true, password: u.password, kind: u.kind, ...(u.twice === true ? { twice: true } : {}),
		}));
}

// what a refusal of another user's change says
function userRefusal(no: string | undefined, user: string): AdminError | undefined {
	if (no === 'root') return new AdminError(t('sewr.core.admin.user_is_root', '{user} is root (uid 0): set root\'s password above', { user }));
	if (no === 'system') return new AdminError(t('sewr.core.admin.user_is_a_system_account', '{user} is a system account (a daemon runs as it): it has no password on purpose', { user }));
	if (no === 'twice') return new AdminError(t('sewr.core.admin.user_is_twice', '/etc/passwd has {user} twice: fix it by hand first', { user }));
	return no ? new AdminError(t('sewr.core.admin.the_router_refused', 'The router refused ({no})', { no })) : undefined;
}

function userError(e: unknown): never {
	if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) throw new AdminError(t('sewr.core.admin.no_such_user', 'There\'s no such user any more'));
	if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new AdminError(t('sewr.core.admin.passwd_failed', 'passwd failed on the router; the password is as it was'));
	throw e;
}

// Sets a normal user's password at once (not staged). Throws AdminError
// with what to say, or the UbusError of a failed call.
export async function setUserPassword(ubus: Ubus, user: string, password: string): Promise<void> {
	const bad = passwordError(password);
	if (bad) throw new AdminError(bad);
	try {
		const r = await ubus.call<{ set?: boolean; refused?: string }>('sewr-system', 'set_user_password', { user, password });
		const no = userRefusal(refusal(r), user);
		if (no) throw no;
		if (r?.set !== true) throw new AdminError(t('sewr.core.admin.the_router_didn_t_say', 'The router didn\'t say the password changed'));
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.INVALID_ARGUMENT)) throw new AdminError(t('sewr.core.admin.the_router_doesn_t_take', 'The router doesn\'t take this password'));
		userError(e);
	}
}

// Locks a normal user's password at once (passwd -l): true if it was
// locked now, false if it had none to lock.
export async function lockUser(ubus: Ubus, user: string): Promise<boolean> {
	try {
		const r = await ubus.call<{ locked?: boolean; refused?: string }>('sewr-system', 'lock_user', { user });
		const no = userRefusal(refusal(r), user);
		if (no) throw no;
		return r?.locked === true;
	} catch (e) {
		return userError(e);
	}
}

// --- SSH keys

export const KEY_TYPES: Record<string, string> = {
	'ssh-ed25519': 'Ed25519',
	'ssh-rsa': 'RSA',
	'ecdsa-sha2-nistp256': 'ECDSA P-256',
	'ecdsa-sha2-nistp384': 'ECDSA P-384',
	'ecdsa-sha2-nistp521': 'ECDSA P-521',
	'sk-ssh-ed25519@openssh.com': t('sewr.core.admin.ed25519_security_key', 'Ed25519 security key'),
	'sk-ecdsa-sha2-nistp256@openssh.com': t('sewr.core.admin.ecdsa_security_key', 'ECDSA security key'),
};

// a line the router takes: at most this long
export const KEY_LINE_MAX = 8192;

export type { PublicKey, AuthorizedKey } from './ssh-keys.ts';

const fingerprintOf = sshFingerprint;

// SHA256:… of a key's base64 (as ssh-keygen -l), or undefined if it isn't one
export function keyFingerprint(b64: string): string | undefined {
	const blob = fromBase64(b64);
	return blob ? fingerprintOf(blob) : undefined;
}

// an RSA key's modulus size
function rsaBits(blob: Uint8Array): number | undefined {
	const e = sshString(blob, sshString(blob, 0)?.next ?? blob.length);
	const n = e && sshString(blob, e.next);
	if (!n) return undefined;
	let i = 0;
	while (i < n.data.length && n.data[i] === 0) i++;
	return i === n.data.length ? 0 : (n.data.length - i - 1) * 8 + (32 - Math.clz32(n.data[i]));
}

// a key's type, base64 and comment as the page shows them
function publicKey(type: string, key: string, comment: string, blob: Uint8Array): PublicKey {
	const bits = type === 'ssh-rsa' ? rsaBits(blob) : undefined;
	return { type, key, comment, fingerprint: fingerprintOf(blob), ...(bits ? { bits } : {}) };
}

// One public key as pasted (a .pub file's line): the key, or what's wrong
// with it. The same rules as the plugin: a type it takes, base64 of a key
// of that type, a comment without control characters, nothing else.
export function parseKeyLine(text: string): PublicKey | { error: string } {
	const line = text.trim();
	if (line === '') return { error: t('sewr.core.admin.paste_public_key', 'Paste a public key (the line of a .pub file)') };
	if (/PRIVATE KEY/.test(line)) return { error: t('sewr.core.admin.that_s_a_private_key', 'That\'s a private key: paste the public one (the .pub file), and keep the private key to yourself') };
	if (line.split(/\r?\n/).filter(l => l.trim()).length > 1) return { error: t('sewr.core.admin.one_key_at_a_time', 'One key at a time: paste a single line') };
	if (new TextEncoder().encode(line).length > KEY_LINE_MAX) return { error: t('sewr.core.admin.too_long_for_a_key', 'Too long for a key line (at most {key_line_max} bytes)', { key_line_max: KEY_LINE_MAX }) };
	// the comment as it is after the key (the router keeps its spaces)
	const [, type = '', key = '', comment = ''] = line.match(/^([^ ]*)(?: +([^ ]*))?(?: +(.*))?$/s) ?? [];
	if (!Object.hasOwn(KEY_TYPES, type)) {
		if (/^ssh-dss\b/.test(type)) return { error: t('sewr.core.admin.dsa_keys_aren_t_taken', 'DSA keys aren\'t taken: use an Ed25519 key (ssh-keygen -t ed25519)') };
		if (Object.keys(KEY_TYPES).some(tv => line.includes(` ${tv} `) || line.includes(` ${tv}\t`)))
			return { error: t('sewr.core.admin.keys_with_options_before_them', 'Keys with options before them (command=, from=, no-pty …) aren\'t taken here: paste the key alone') };
		return { error: t('sewr.core.admin.not_a_public_key_this', 'Not a public key this router takes ({key_types}, or a security key)', { key_types: Object.keys(KEY_TYPES).filter(tv => !tv.startsWith('sk-')).join(', ') }) };
	}
	const blob = keyBlob(type, key);
	if (!blob) return { error: t('sewr.core.admin.the_key_s_data_isn', 'The key\'s data isn\'t valid: was the whole line copied?') };
	if (/[\x00-\x1f\x7f]/.test(comment)) return { error: t('sewr.core.admin.the_comment_has_control_characters', 'The comment has control characters (a tab?)') };
	if (comment.split(' ').some(w => Object.hasOwn(KEY_TYPES, w))) return { error: t('sewr.core.admin.one_key_at_a', 'One key at a time: this looks like two keys on one line') };
	return publicKey(type, key, comment, blob);
}

// the key's line as the router writes it
export const keyLine = (k: Pick<PublicKey, 'type' | 'key' | 'comment'>) => [k.type, k.key, k.comment].filter(Boolean).join(' ');

export interface AuthorizedKeys {
	keys: AuthorizedKey[];
	other: number; // lines that aren't keys (comments, ones the router can't read): kept as they are
	server?: SshServer;       // whose file (dropbear's when not said)
	servers?: SshServer[];    // the SSH servers installed (an older router doesn't say)
	environment?: boolean;    // OpenSSH: sshd takes environment= options (PermitUserEnvironment)
}

// The SSH servers whose keys the router keeps: dropbear's
// (/etc/dropbear/authorized_keys) and OpenSSH's (root's ~/.ssh, where
// openssh-server is installed).
export type SshServer = 'dropbear' | 'openssh';
export const SSH_SERVERS: SshServer[] = ['dropbear', 'openssh'];
// the server argument: none for dropbear (what an older router takes)
const serverArg = (server: SshServer) => (server === 'openssh' ? { server } : {});

// what a refusal of OpenSSH's file says
function serverRefusal(no: string | undefined): AdminError | undefined {
	if (no === 'not_installed') return new AdminError(t('sewr.core.admin.openssh_isn_t_installed', 'OpenSSH\'s server (openssh-server) isn\'t installed'));
	if (no === 'other_file') return new AdminError(t('sewr.core.admin.sshd_reads_another_file', 'sshd_config\'s AuthorizedKeysFile names another file than root\'s ~/.ssh/authorized_keys: edit it by hand'));
	return undefined;
}

// the plugin's reply for the server's file (the key list and the SSH
// form's context ask at once as the page opens: one call for both)
const keysReply = (ubus: Ubus, server: SshServer) =>
	shared(ubus, `sewr-system keys ${server}`, () => ubus.call<{ keys?: any[]; other?: number; refused?: string }>('sewr-system', 'keys', serverArg(server)));

export async function loadKeys(ubus: Ubus, server: SshServer = 'dropbear'): Promise<AuthorizedKeys> {
	const r = await keysReply(ubus, server);
	const no = serverRefusal(refusal(r));
	if (no) throw no;
	return parseKeys(r, server);
}

// the plugin's reply: the lines that are keys of a type it takes, checked
export function parseKeys(r: { keys?: any[]; other?: number; servers?: unknown; environment?: unknown } | undefined, server: SshServer = 'dropbear'): AuthorizedKeys {
	const servers = Array.isArray(r?.servers) ? SSH_SERVERS.filter(x => (r.servers as unknown[]).includes(x)) : undefined;
	return {
		keys: keyLines(r).map(k => ({ ...publicKey(k.type, k.key, k.comment, k.blob), line: k.line, ...(k.options !== undefined ? { options: k.options } : {}) })), other: r?.other ?? 0,
		server, ...(servers ? { servers } : {}), ...(typeof r?.environment === 'boolean' ? { environment: r.environment } : {}),
	};
}

// Adds a key at once: 'added', or 'exists' when the file has it already.
export async function addKey(ubus: Ubus, text: string, server: SshServer = 'dropbear'): Promise<'added' | 'exists'> {
	const k = parseKeyLine(text);
	if ('error' in k) throw new AdminError(k.error);
	try {
		const r = await ubus.call<{ added?: boolean; refused?: string }>('sewr-system', 'add_key', { line: keyLine(k), ...serverArg(server) });
		const no = refusal(r);
		if (no === 'exists') return 'exists';
		const why = serverRefusal(no);
		if (why) throw why;
		if (no) throw new AdminError(t('sewr.core.admin.the_router_refused_the_key', 'The router refused the key ({no})', { no }));
		if (r?.added !== true) throw new AdminError(t('sewr.core.admin.the_router_didnt_say', 'The router didn\'t say the key was added'));
		return 'added';
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.INVALID_ARGUMENT)) throw new AdminError(t('sewr.core.admin.the_router_doesnt_take', 'The router doesn\'t take this key'));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new AdminError(t('sewr.core.admin.writing_the_keys_file_failed', 'Writing the keys file failed on the router; it\'s as it was'));
		throw e;
	}
}

// Removes the lines with this key (base64) at once: how many there were
// (0: none any more).
export async function removeKey(ubus: Ubus, key: string, server: SshServer = 'dropbear'): Promise<number> {
	try {
		const r = await ubus.call<{ removed?: number; refused?: string }>('sewr-system', 'remove_key', { key, ...serverArg(server) });
		const why = serverRefusal(refusal(r));
		if (why) throw why;
		return r?.removed ?? 0;
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) return 0;
		if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new AdminError(t('sewr.core.admin.writing_the_keys_file_failed', 'Writing the keys file failed on the router; it\'s as it was'));
		throw e;
	}
}

// --- a key's options (authorized_keys: command=, permitopen=, no-pty …)

// the options dropbear takes without a value, with what each does
export const KEY_FLAGS: [option: string, label: string][] = perLocaleList((): [option: string, label: string][] => ([
	['restrict', t('sewr.core.admin.restrict_no_forwarding_of_any', 'Restrict: no forwarding of any kind, no terminal')],
	['no-pty', t('sewr.core.admin.no_terminal_commands_only', 'No terminal (commands only)')],
	['no-port-forwarding', t('sewr.core.admin.no_port_forwarding', 'No port forwarding')],
	['no-agent-forwarding', t('sewr.core.admin.no_agent_forwarding', 'No agent forwarding')],
	['no-X11-forwarding', t('sewr.core.admin.no_x11_forwarding', 'No X11 forwarding')],
	['no-touch-required', t('sewr.core.admin.security_key_no_touch_needed', 'Security key: no touch needed')],
	['verify-required', t('sewr.core.admin.security_key_pin_or', 'Security key: PIN or other verification needed')],
]));

// OpenSSH's (sshd 10.2): dropbear's, its own, and what Restrict turns off
// allowed again (each after restrict, as the page writes them)
export const OPENSSH_FLAGS: [option: string, label: string][] = perLocaleList((): [option: string, label: string][] => ([
	...KEY_FLAGS.slice(0, 5),
	['no-user-rc', t('sewr.core.admin.no_user_rc', 'Don\'t run ~/.ssh/rc at sign-in')],
	['pty', t('sewr.core.admin.after_restrict_a_terminal', 'After Restrict: a terminal allowed')],
	['port-forwarding', t('sewr.core.admin.after_restrict_port_forwarding', 'After Restrict: port forwarding allowed')],
	['agent-forwarding', t('sewr.core.admin.after_restrict_agent_forwarding', 'After Restrict: agent forwarding allowed')],
	['X11-forwarding', t('sewr.core.admin.after_restrict_x11_forwarding', 'After Restrict: X11 forwarding allowed')],
	['user-rc', t('sewr.core.admin.after_restrict_user_rc', 'After Restrict: ~/.ssh/rc run')],
	...KEY_FLAGS.slice(5),
]));

export const keyFlagsOf = (server: SshServer = 'dropbear') => (server === 'openssh' ? OPENSSH_FLAGS : KEY_FLAGS);

// OpenSSH's options the page doesn't edit, kept as they're written:
// cert-authority (the key signs others' certificates), principals= (for
// it), tunnel=, and the flags that are already sshd's default
const OPENSSH_KEPT_FLAGS = new Set(['cert-authority', 'touch-required', 'no-verify-required']);
const OPENSSH_KEPT = new Set([...OPENSSH_KEPT_FLAGS, 'principals', 'tunnel']);

export interface KeyOptions {
	flags: string[];        // of the server's flags (keyFlagsOf), as written there
	command: string;        // '' none
	permitopen: string[];   // host:port each
	from?: string;          // OpenSSH: patterns or CIDR blocks, comma-separated ('' none)
	environment?: string[]; // OpenSSH: NAME=value each
	expiry?: string;        // OpenSSH: expiry-time, YYYYMMDD[HHMM[SS]][Z] ('' none)
	permitlisten?: string[];// OpenSSH: [host:]port each
	kept?: string[];        // OpenSSH: its options the page doesn't edit, as written (kept)
	unknown: string[];      // options the server doesn't take, as they were (dropped on save)
}

// A key's options as the file has them (OpenSSH's syntax: name or
// name="value", comma-separated; \" a quote in a value), as the server
// reads them: those it doesn't take are unknown.
export function parseKeyOptions(s: string, server: SshServer = 'dropbear'): KeyOptions {
	const ssh = server === 'openssh';
	const out: KeyOptions = { flags: [], command: '', permitopen: [], unknown: [], ...(ssh ? { from: '', environment: [], expiry: '', permitlisten: [], kept: [] } : {}) };
	const flags = keyFlagsOf(server);
	for (const m of s.trim().matchAll(/(?:^|,)([^ =,"]+)(?:=(?:"((?:[^"\\]|\\.)*)"|([^ ",]*)))?/g)) {
		const [whole, name, quoted, plain] = m;
		const lower = name.toLowerCase();
		const flag = flags.find(([o]) => o.toLowerCase() === lower);
		const value = quoted !== undefined ? quoted.replace(/\\"/g, '"') : plain;
		const written = whole.replace(/^,/, '');
		if (flag && value === undefined) {
			if (!out.flags.includes(flag[0])) out.flags.push(flag[0]);
		} else if (lower === 'command' && quoted !== undefined && !out.command) out.command = value!;
		else if (lower === 'permitopen' && quoted !== undefined) out.permitopen.push(value!);
		else if (ssh && lower === 'from' && quoted !== undefined && !out.from) out.from = value!;
		else if (ssh && lower === 'environment' && quoted !== undefined) out.environment!.push(value!);
		else if (ssh && lower === 'expiry-time' && quoted !== undefined && !out.expiry) out.expiry = value!;
		else if (ssh && lower === 'permitlisten' && quoted !== undefined) out.permitlisten!.push(value!);
		else if (ssh && OPENSSH_KEPT.has(lower) && (OPENSSH_KEPT_FLAGS.has(lower) ? value === undefined : quoted !== undefined)) out.kept!.push(written);
		else out.unknown.push(written);
	}
	return out;
}

const PORT = (p: string) => p === '*' || (/^[0-9]{1,5}$/.test(p) && Number(p) >= 1 && Number(p) <= 65535);
const PERMITOPEN = /^([A-Za-z0-9.-]{1,253}|\[[0-9A-Fa-f:.]{2,45}\]):([0-9]{1,5}|\*)$/;
export const permitopenError = (v: string): string | undefined => {
	const m = v.match(PERMITOPEN);
	return m && PORT(m[2]) ? undefined : t('sewr.core.admin.not_host_port', 'host:port, e.g. 192.168.1.10:80, [fd00::1]:22 or nas.lan:* (any port)');
};

// OpenSSH's permitlisten: [host:]port (host a name, *, IPv4 or [IPv6])
const PERMITLISTEN = /^(?:([A-Za-z0-9.*-]{1,253}|\[[0-9A-Fa-f:.]{2,45}\]):)?([0-9]{1,5}|\*)$/;
export const permitlistenError = (v: string): string | undefined => {
	const m = v.match(PERMITLISTEN);
	return m && PORT(m[2]) ? undefined : t('sewr.core.admin.not_host_port_listen', '[host:]port, e.g. 8080, localhost:8080 or *:* (any port anywhere)');
};

// OpenSSH's from=: patterns (* ?) or CIDR blocks, each maybe after !,
// comma-separated (a CIDR block sshd can't read fails every sign-in)
export function fromError(v: string): string | undefined {
	const parts = v.split(',');
	const bad = parts.length > 64 || parts.some(p => {
		const m = p.match(/^!?([A-Za-z0-9.:*?_-]{1,253})(?:\/([0-9]{1,3}))?$/);
		if (!m) return true;
		if (m[2] === undefined) return false;
		return isIPv4(m[1]) ? Number(m[2]) > 32 : !(isIPv6(m[1]) && Number(m[2]) <= 128);
	});
	return bad ? t('sewr.core.admin.not_from_patterns', 'Addresses, names or CIDR blocks, comma-separated, each maybe after ! (not): e.g. 192.168.1.0/24,*.lan,!10.0.0.5') : undefined;
}

// OpenSSH's environment=: NAME=value
export const environmentError = (v: string): string | undefined => (!/^[A-Za-z0-9_]+=/.test(v) ? t('sewr.core.admin.not_name_value', 'NAME=value, the name letters, digits and _')
	: commandError(v.slice(v.indexOf('=') + 1)));

// OpenSSH's expiry-time=: YYYYMMDD[HHMM[SS]], maybe Z (UTC) after it;
// local time without
export function expiryError(v: string): string | undefined {
	const m = v.match(/^([0-9]{4})([0-9]{2})([0-9]{2})(?:([0-9]{2})([0-9]{2})([0-9]{2})?)?(?:z|utc)?$/i);
	const n = m?.slice(1).map(x => (x === undefined ? 0 : Number(x)));
	const ok = !!n && n[0] >= 1970 && n[1] >= 1 && n[1] <= 12 && n[2] >= 1 && n[2] <= new Date(Date.UTC(n[0], n[1], 0)).getUTCDate() && n[3] <= 23 && n[4] <= 59 && n[5] <= 60;
	return ok ? undefined : t('sewr.core.admin.not_expiry_time', 'A date and maybe a time: YYYYMMDD or YYYYMMDDHHMM[SS], Z after it for UTC (e.g. 20271231 or 202712312359Z)');
}

export const commandError = (c: string): string | undefined => (/[\x00-\x1f\x7f]/.test(c) ? t('sewr.core.admin.no_tabs_line_breaks_or', 'No tabs, line breaks or other control characters')
	: /\\$|\\"/.test(c) ? t('sewr.core.admin.no_backslash_at_the_end', 'No backslash at the end or before a quote') : undefined);

export type KeyOptionsErrors = { command?: string; permitopen?: string; from?: string; environment?: string; expiry?: string; permitlisten?: string };

// what's wrong with options before they're written (by part)
export function keyOptionsErrors(o: KeyOptions): KeyOptionsErrors {
	const out: KeyOptionsErrors = {};
	const c = o.command && commandError(o.command);
	if (c) out.command = c;
	const each = (key: 'permitopen' | 'environment' | 'permitlisten', list: string[] | undefined, error: (v: string) => string | undefined) => {
		const bad = list?.find(p => error(p.trim()));
		if (bad !== undefined) out[key] = `${bad || '(empty)'}: ${error(bad.trim())}`;
	};
	each('permitopen', o.permitopen, permitopenError);
	each('environment', o.environment, environmentError);
	each('permitlisten', o.permitlisten, permitlistenError);
	const f = o.from && (fromError(o.from) ?? commandError(o.from));
	if (f) out.from = f;
	const x = o.expiry && expiryError(o.expiry);
	if (x) out.expiry = x;
	return out;
}

const quote = (v: string) => `"${v.replace(/"/g, '\\"')}"`;

// the options as the router writes them (the server's only: unknown ones
// go; OpenSSH's kept ones stay as they were)
export function keyOptionsString(o: KeyOptions, server: SshServer = 'dropbear'): string {
	const parts = keyFlagsOf(server).filter(([f]) => o.flags.includes(f)).map(([f]) => f);
	if (o.command) parts.push(`command=${quote(o.command)}`);
	for (const p of o.permitopen.map(x => x.trim()).filter(Boolean)) parts.push(`permitopen=${quote(p)}`);
	if (server === 'openssh') {
		if (o.from?.trim()) parts.push(`from=${quote(o.from.trim())}`);
		for (const e of (o.environment ?? []).map(x => x.trim()).filter(Boolean)) parts.push(`environment=${quote(e)}`);
		if (o.expiry?.trim()) parts.push(`expiry-time=${quote(o.expiry.trim())}`);
		for (const p of (o.permitlisten ?? []).map(x => x.trim()).filter(Boolean)) parts.push(`permitlisten=${quote(p)}`);
		parts.push(...(o.kept ?? []));
	}
	return parts.join(',');
}

// a key's options in a few words, as a list shows them
export function keyOptionsSummary(o: KeyOptions, server: SshServer = 'dropbear'): string {
	return [
		...keyFlagsOf(server).filter(([f]) => o.flags.includes(f)).map(([f]) => f),
		...(o.command ? [t('sewr.core.admin.runs_only', 'runs only: {command}', { command: o.command })] : []),
		...(o.permitopen.length ? [t('sewr.core.admin.may_forward_only_to', 'may forward only to {destinations}', { destinations: o.permitopen.join(', ') })] : []),
		...(o.from ? [t('sewr.core.admin.only_from', 'only from {from}', { from: o.from })] : []),
		...(o.environment?.length ? [t('sewr.core.admin.sets_environment', 'sets {variables}', { variables: o.environment.map(e => e.slice(0, e.indexOf('='))).join(', ') })] : []),
		...(o.expiry ? [t('sewr.core.admin.expires', 'expires {when}', { when: o.expiry })] : []),
		...(o.permitlisten?.length ? [t('sewr.core.admin.may_listen_only_on', 'may listen only on {ports}', { ports: o.permitlisten.join(', ') })] : []),
		...(o.kept ?? []),
		...o.unknown.map(u => (server === 'openssh'
			? protect('warning', t('sewr.core.admin.sshd_doesn_t_take_it', '{option} (sshd doesn\'t take it: it refuses this key)', { option: u }))
			: protect('warning', t('sewr.core.admin.dropbear_doesn_t_take_it', '{option} (dropbear doesn\'t take it: it may refuse this key)', { option: u })))),
	].join(' · ');
}

// Sets a key's options at once (every line with the key): how many lines
// changed.
export async function setKeyOptions(ubus: Ubus, key: string, o: KeyOptions, server: SshServer = 'dropbear'): Promise<number> {
	const bad = keyOptionsErrors(o);
	const first = Object.values(bad).find(Boolean);
	if (first) throw new AdminError(first);
	try {
		const r = await ubus.call<{ lines?: number; refused?: string }>('sewr-system', 'set_key_options', { key, options: keyOptionsString(o, server), ...serverArg(server) });
		const why = serverRefusal(refusal(r));
		if (why) throw why;
		return r?.lines ?? 0;
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.INVALID_ARGUMENT)) throw new AdminError(t('sewr.core.admin.the_router_doesnt_take_these', 'The router doesn\'t take these options'));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) throw new AdminError(t('sewr.core.admin.that_key_isn_t_there', 'That key isn\'t there any more'));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new AdminError(t('sewr.core.admin.writing_the_keys_file_failed', 'Writing the keys file failed on the router; it\'s as it was'));
		throw e;
	}
}

// --- the SSH servers (dropbear)

export interface SshContext {
	interfaces?: string[]; // network interfaces, for Interface
	keys?: number;         // authorized keys, if the session may list them
}

const flagOn = (v: FormValues, o: string) => v[o] !== '0';
const text = (v: FormValues, o: string) => (typeof v[o] === 'string' ? (v[o] as string).trim() : '');

// what a server binds to: DirectInterface wins over Interface (dropbear's
// init script); '' every interface
const boundTo = (v: FormValues) => text(v, 'DirectInterface') || text(v, 'Interface');

// whether root can sign in through a server: on, root allowed, and a
// password or (as far as is known) a key
export function rootCanSignIn(v: FormValues, keys: number | undefined): boolean {
	if (v.enable === '0' || v.RootLogin === '0') return false;
	return (flagOn(v, 'PasswordAuth') && flagOn(v, 'RootPasswordAuth')) || keys !== 0;
}

const interfaceChoices = (every: string) => (c: ChoiceContext<SshContext>): Choice[] => [['', every], ...(c.context?.interfaces ?? []).map((i): Choice => [i, i])];
const seconds = (option: string, label: string, def: string, help: string) => ({ option, label, type: 'number' as const, min: 0, default: def, placeholder: def, help });

export const sshSettings: FormDef<SshContext> = perLocale((): FormDef<SshContext> => ({
	config: 'dropbear',
	sections: [{
		title: t('sewr.core.admin.ssh_servers', 'SSH servers'),
		type: 'dropbear',
		help: sentences(aside('explain', t('sewr.core.admin.explain.dropbear_the_ssh_server_each', 'Dropbear, the SSH server; each instance listens on a port of its own.')), protect('warning', t('sewr.core.admin.ssh_not_checked_by_rollback', 'sewr doesn\'t reach the router over SSH, so the rollback after applying only checks that sewr still works: try SSH yourself before it\'s too late to undo.'))),
		empty: t('sewr.core.admin.no_ssh_server_is_set', 'No SSH server is set up (no dropbear section): nobody can sign in over SSH.'),
		add: { label: t('sewr.core.admin.add_an_ssh_server', 'Add an SSH server'), values: { enable: '1' } },
		remove: true,
		rowTitle: v => t('sewr.core.common.ssh_on_port', 'SSH on port {port}', { port: text(v, 'Port') || '22' }),
		summary: v => [
			v.enable === '0' ? t('sewr.core.admin.instance_off', 'off') : '',
			boundTo(v) ? t('sewr.core.admin.on_interface_only', 'on {interface} only', { interface: boundTo(v) }) : t('sewr.core.admin.on_every_interface', 'on every interface'),
			v.RootLogin === '0' ? t('sewr.core.admin.no_root', 'no root') : '',
			flagOn(v, 'PasswordAuth') ? (flagOn(v, 'RootPasswordAuth') ? t('sewr.core.admin.passwords_allowed', 'passwords allowed') : t('sewr.core.admin.passwords_allowed_but_for_root', 'passwords allowed but for root')) : t('sewr.core.admin.keys_only', 'keys only'),
		].filter(Boolean).join(' · '),
		fields: [
			{ option: 'enable', label: t('sewr.core.admin.ssh_server_on', 'SSH server on'), type: 'flag', default: '1' },
			{ option: 'Port', label: t('sewr.core.common.port', 'Port'), type: 'text', validate: 'port', default: '22', placeholder: '22' },
			{
				option: 'Interface', label: t('sewr.core.common.interface', 'Interface'), type: 'select', default: '',
				help: sentences(aside('explain', t('sewr.core.admin.explain.listens_on_interface', 'Listens on this interface\'s addresses (up to 10), found when the server starts.')), protect('warning', t('sewr.core.admin.interface_none_unreachable', 'If it has none then, SSH isn\'t reachable there.'))),
				choices: interfaceChoices(t('sewr.core.admin.every_interface', 'Every interface')),
			},
			{
				option: 'DirectInterface', label: t('sewr.core.admin.bind_to_the_interface', 'Bind to the interface'), type: 'select', default: '',
				help: aside('explain', t('sewr.core.admin.explain.listens_on_the_interface_s', 'Listens on the interface\'s device itself, whatever its addresses; takes the place of Interface when both are set')),
				choices: interfaceChoices(t('sewr.core.common.choice_no', 'No')),
			},
			{ option: 'PasswordAuth', label: t('sewr.core.admin.allow_signing_in_with_a', 'Allow signing in with a password'), type: 'flag', default: '1' },
			{ option: 'RootPasswordAuth', label: t('sewr.core.admin.allow_root_to_sign_in', 'Allow root to sign in with a password'), type: 'flag', default: '1', depends: { PasswordAuth: '1' } },
			{ option: 'RootLogin', label: t('sewr.core.admin.allow_root_to_sign', 'Allow root to sign in at all'), type: 'flag', default: '1', help: protect('warning', t('sewr.core.admin.root_login_off', 'Off: root can\'t sign in over SSH, with a key or a password')) },
			{ option: 'GatewayPorts', label: t('sewr.core.admin.gateway_ports', 'Gateway ports'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.admin.explain.other_hosts_may_connect', 'Other hosts may connect to ports forwarded from a client (ssh -R)')) },
			{ option: 'LocalPortForward', label: t('sewr.core.admin.allow_local_port_forwarding_ssh', 'Allow local port forwarding (ssh -L)'), type: 'flag', default: '1' },
			{ option: 'RemotePortForward', label: t('sewr.core.admin.allow_remote_port_forwarding_ssh', 'Allow remote port forwarding (ssh -R)'), type: 'flag', default: '1' },
			{ option: 'mdns', label: t('sewr.core.admin.announce_over_mdns', 'Announce over mDNS'), type: 'flag', default: '1' },
			{ option: 'MaxAuthTries', label: t('sewr.core.admin.sign_in_attempts_per_connection', 'Sign-in attempts per connection'), type: 'number', min: 1, max: 100, default: '3', placeholder: '3' },
			seconds('IdleTimeout', t('sewr.core.admin.idle_timeout_s', 'Idle timeout (s)'), '0', aside('explain', t('sewr.core.admin.explain.a_session_idle_this_long', 'A session idle this long is closed; 0: never'))),
			seconds('SSHKeepAlive', t('sewr.core.admin.keep_alive_s', 'Keep-alive (s)'), '300', aside('explain', t('sewr.core.admin.explain.how_often_the_server_checks', 'How often the server checks a client is still there; 0: never'))),
			{ option: 'BannerFile', label: t('sewr.core.admin.banner_file', 'Banner file'), type: 'text', validate: 'abspath', placeholder: '/etc/banner', help: aside('explain', t('sewr.core.admin.explain.shown_before_signing_in', 'Shown before signing in')) },
			{ option: 'keyfile', label: t('sewr.core.admin.host_key_files', 'Host key files'), type: 'list', validate: 'abspath', help: aside('explain', t('sewr.core.admin.explain.the_server_s_own_keys', 'The server\'s own keys; none: dropbear\'s, made at its first start')) },
		],
		check: (v, ctx) => {
			const out: FormErrors = {};
			if (v.enable === '0') return out;
			const port = text(v, 'Port') || '22', at = boundTo(v);
			const clash = ctx.rows.some((r, i) => i !== ctx.index && r.enable !== '0' && (text(r, 'Port') || '22') === port
				&& (!at || !boundTo(r) || boundTo(r) === at));
			if (clash) out.Port = t('sewr.core.admin.another_ssh_server_listens_on', 'Another SSH server listens on this port there: only one of them would start');
			return out;
		},
		hint: (v, ctx) => {
			const out: Record<string, string> = {};
			const keys = ctx.context?.keys;
			const keysOnly = !flagOn(v, 'PasswordAuth') || !flagOn(v, 'RootPasswordAuth');
			if (keysOnly && keys === 0)
				out[flagOn(v, 'PasswordAuth') ? 'RootPasswordAuth' : 'PasswordAuth'] = t('sewr.core.admin.no_ssh_keys_are_set', 'No SSH keys are set up: without passwords, nobody can sign in as root over SSH. Add a key first.');
			// no server lets root in any more (where one did)
			if (!ctx.rows.some(r => rootCanSignIn(r, keys)) && (!ctx.before || rootCanSignIn(ctx.before, keys))) {
				const why = v.enable === '0' ? 'enable' : v.RootLogin === '0' ? 'RootLogin' : undefined;
				if (why) out[why] = t('sewr.core.admin.after_this_root_can_t', 'After this, root can\'t sign in over SSH at all, on any server: sewr and LuCI still work.');
			} else if (v.enable === '0' && ctx.before?.enable !== '0') out.enable = t('sewr.core.admin.this_ssh_server_will_be', 'This SSH server will be off: sewr and LuCI still work.');
			if (text(v, 'Port') !== text(ctx.before ?? {}, 'Port') && text(v, 'Port') && text(v, 'Port') !== '22') out.Port = t('sewr.core.admin.ssh_clients_need_the_new', 'SSH clients need the new port (ssh -p); a firewall rule for 22 doesn\'t cover it.');
			if (text(v, 'DirectInterface') && text(v, 'Interface')) out.Interface = t('sewr.core.admin.not_used_bind_to_the', 'Not used: "Bind to the interface" is set and takes its place.');
			return out;
		},
	}],
	context: async uci => {
		const [[net], keys] = await Promise.all([
			uci.ubus.batch<any>([call('uci', 'get', { config: 'network', type: 'interface' })]),
			keysReply(uci.ubus, 'dropbear').catch(() => undefined),
		]);
		return {
			interfaces: net.ok && net.data?.values ? Object.keys(net.data.values).filter(n => n !== 'loopback').sort() : undefined,
			keys: Array.isArray(keys?.keys) ? keys.keys.length : undefined,
		};
	},
}));

// --- the web server (uhttpd)

// where this page reached the router: https or not, its host (an IP
// address without brackets, or a name) and port
export interface Served {
	https: boolean;
	host: string;
	port: number;
	path?: string; // the API's path (/ubus), where it can tell
}

export interface WebContext {
	served?: Served;
	client?: Client['kind']; // which client: what can cut it off (a document root only cuts the web's pages off)
}

// What can cut this client off the router, as the form's hints and its
// question before a Save (webAsk) check it: the address it reached the
// router at no longer listened on (the list said), the API moved from
// its path, another ubus socket, another document root (the web's pages),
// http visitors sent to https while it's on http (uhttpd answers /ubus
// with a 307 to https too, checked with a throwaway uhttpd -q).
const listenDropped = (v: FormValues, before: FormValues, s: Served | undefined) => {
	if (!s) return undefined;
	const list = s.https ? 'listen_https' : 'listen_http';
	const covered = (x: FormValues) => uciList(x[list]).some(e => listenCovers(e, s));
	return covered(before) && !covered(v) ? list : undefined;
};
const prefixMoved = (v: FormValues, before: FormValues, path: string | undefined) => !!path && text(v, 'ubus_prefix') !== text(before, 'ubus_prefix') && text(before, 'ubus_prefix') === path;
const socketChanged = (v: FormValues, before: FormValues) => text(v, 'ubus_socket') !== text(before, 'ubus_socket');
const homeChanged = (v: FormValues, before: FormValues) => text(v, 'home') !== text(before, 'home');
const redirectsApi = (v: FormValues, before: FormValues, s: Served | undefined) => !!s && !s.https && v.redirect_https === '1' && before.redirect_https !== '1' && uciList(v.listen_https).length > 0;
const servedAddress = (s: Served) => `${s.https ? 'https' : 'http'}://${s.host.includes(':') ? `[${s.host}]` : s.host}:${s.port}`;

// The router's address as a client reached it (ubus.url, against the
// page's own when it's relative); undefined if it can't tell.
export function servedFrom(url: string, base?: string): Served | undefined {
	try {
		const u = new URL(url, base);
		if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
		const https = u.protocol === 'https:';
		return { https, host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port || (https ? 443 : 80)), ...(u.pathname && u.pathname !== '/' ? { path: u.pathname } : {}) };
	} catch {
		return undefined;
	}
}

// a listen address as uhttpd takes it: a port, IPv4:port or [IPv6]:port
export function parseListen(s: string): { addr?: string; port: number } | undefined {
	const m = s.trim().match(/^(?:(\d{1,3}(?:\.\d{1,3}){3})|\[([0-9A-Fa-f:.]+)\]):(\d{1,5})$/) ?? s.trim().match(/^()()(\d{1,5})$/);
	if (!m) return undefined;
	const addr = m[1] || m[2] || undefined;
	if (!isPort(m[3])) return undefined;
	if (m[1] && !isIPv4(m[1])) return undefined;
	if (m[2] && !isIPv6(m[2])) return undefined;
	return { ...(addr ? { addr } : {}), port: Number(m[3]) };
}

const listenRule = rule(s => !!parseListen(s), () => t('sewr.core.admin.a_port_or_an_address', 'A port, or an address and port: 0.0.0.0:80, [::]:443, 192.168.1.1:8080'));
// uhttpd's other values as its init script passes them (lists split at
// spaces, so none in a value; and the unquoted words are globbed, so no
// * ? [ in the lists it expands that way: alias, interpreter and index_page
// are `for x in $list` in /etc/init.d/uhttpd (lines 174-192); the lua_prefix
// and ucode_prefix handlers go through quoted "$handler" (lines 82-103), so
// handlerRule has no such exclusion) and uhttpd takes them
const urlPathRule = rule(s => /^\/\S*$/.test(s), () => t('sewr.core.admin.an_address_from', 'An address from /, no spaces (e.g. /cgi-bin)'));
const indexRule = rule(s => /^[^/\s*?[][^\s*?[]*$/.test(s), () => t('sewr.core.admin.a_file_name', 'A file name, not from / (e.g. index.html), no spaces, no * ? ['));
const handlerRule = rule(s => { const m = s.match(/^(\/[^=\s]*)=(\/\S+)$/); return !!m && m[1] !== m[2]; }, () => t('sewr.core.admin.prefix_eq_script', 'prefix=script, both from /, no spaces (e.g. /app=/usr/share/app/handler.uc)'));
const interpreterRule = rule(s => /^\.[^=/\s*?[]+=\/[^\s*?[]+$/.test(s), () => t('sewr.core.admin.ext_eq_program', '.extension=program, e.g. .php=/usr/bin/php-cgi (no spaces, no * ? [)'));
const aliasRule = rule(s => /^\/[^=\s*?[]*(=\/[^\s*?[]*)?$/.test(s), () => t('sewr.core.admin.alias_rule', 'An address, or address=address, each from / (e.g. /app=/cgi-bin/app), no * ? ['));
// what the browser shows in its prompt, passed to uhttpd as one argument
// whether a document root is the root directory or a place the system keeps
// its own or volatile files (/etc, /proc, /root, /sys, /overlay, /tmp, /var,
// or a path under them)
export function exposedRoot(p: string): boolean {
	if (!p.startsWith('/')) return false;
	const parts: string[] = [];
	for (const seg of p.split('/')) {
		if (seg === '..') parts.pop();
		else if (seg && seg !== '.') parts.push(seg);
	}
	return !parts.length || ['etc', 'proc', 'root', 'sys', 'overlay', 'tmp', 'var'].includes(parts[0]);
}
const realmRule = rule(s => s.length <= 128 && !/[\x00-\x1f\x7f"\\]/.test(s), () => t('sewr.core.admin.realm_rule', 'At most 128 characters, no quotes, backslashes or control characters'));

// whether uhttpd listening at entry is reached at served (as far as can
// be told: a host name is taken as any address)
export function listenCovers(entry: string, served: Pick<Served, 'host' | 'port'>): boolean {
	const l = parseListen(entry);
	if (!l || l.port !== served.port) return false;
	if (!l.addr) return true;
	const v4 = isIPv4(served.host), v6 = isIPv6(served.host), name = !v4 && !v6;
	if (l.addr === '0.0.0.0') return v4 || name;
	if (l.addr === '::') return v6 || name;
	return l.addr.toLowerCase() === served.host.toLowerCase();
}

// a value the init script puts in px5g's -subj as it is: no / " $ ` \
const subjectRule = rule(s => /^[A-Za-z0-9 ._@&()+:;-]{1,64}$/.test(s), () => t('sewr.core.admin.letters_digits_spaces_and_no', 'Letters, digits, spaces and . _ @ & ( ) + : ; - (no / , or quotes), at most 64'));
// the common name is also the certificate's DNS name (subjectAltName)
const commonNameRule = rule(s => /^[A-Za-z0-9.-]{1,64}$/.test(s), () => t('sewr.core.admin.a_host_name_letters_digits', 'A host name: letters, digits, . and -, at most 64'));

const webDef = (client: Client['kind']): FormDef<WebContext> => ({
	config: 'uhttpd',
	sections: [{
		title: t('sewr.core.admin.web_server', 'Web server'),
		section: 'main',
		help: sentences(aside('explain', t('sewr.core.admin.explain.uhttpd_which_sewr_and_luci', 'uhttpd, which sewr and LuCI reach the router through.')), protect('warning', t('sewr.core.admin.uhttpd_cut_off_rolled_back', 'A wrong address or certificate cuts them off: applying is rolled back unless sewr can still confirm it.'))),
		fields: [
			{ option: 'redirect_https', label: t('sewr.core.admin.send_http_visitors_to_https', 'Send http visitors to https'), type: 'flag', default: '0' },
			{ option: 'listen_http', label: t('sewr.core.admin.http_addresses', 'HTTP addresses'), type: 'list', validate: listenRule, help: aside('explain', t('sewr.core.admin.explain.a_port_every_address_or', 'A port (every address), or 0.0.0.0:80 (every IPv4 address), [::]:80 (every IPv6 one), 192.168.1.1:80')) },
			{ option: 'listen_https', label: t('sewr.core.admin.https_addresses', 'HTTPS addresses'), type: 'list', validate: listenRule, help: aside('explain', t('sewr.core.admin.explain.as_for_http_usually_port', 'As for HTTP, usually port 443; none: no HTTPS')) },
			{ option: 'cert', label: t('sewr.core.admin.certificate_file', 'Certificate file'), type: 'text', validate: 'abspath', placeholder: '/etc/uhttpd.crt', help: aside('explain', t('sewr.core.admin.explain.changed_by_making_or_uploading', 'Changed by making or uploading a certificate below, or a file already on the router')) },
			{ option: 'key', label: t('sewr.core.admin.private_key_file', 'Private key file'), type: 'text', validate: 'abspath', placeholder: '/etc/uhttpd.key', help: aside('explain', t('sewr.core.admin.explain.the_certificate_s_own_key', 'The certificate\'s own key')) },
		],
		check: (v): FormErrors => (!uciList(v.listen_http).length && !uciList(v.listen_https).length
			? { listen_http: t('sewr.core.admin.at_least_one_http_or', 'At least one HTTP or HTTPS address: without any, the web server doesn\'t start (sewr and LuCI go with it)') } : {}),
		hint: (v, ctx): FormErrors => {
			const out: FormErrors = {};
			if (v.redirect_https === '1' && !uciList(v.listen_https).length) out.redirect_https = t('sewr.core.admin.there_s_no_https_address', 'There\'s no HTTPS address, so uhttpd doesn\'t redirect anything.');
			const s = ctx.context?.served, before = ctx.before;
			const list = before && listenDropped(v, before, s);
			if (s && list)
				out[list] = t('sewr.core.admin.listen_dropped_client', '{client, select, web {This page reached the router at {address}: with this, the web server doesn\'t listen there any more. Applying is rolled back unless it can still confirm from another address in time.} other {sewr reached the router at {address}: with this, the web server doesn\'t listen there any more. Applying is rolled back unless sewr can still confirm from another address in time.}}', { client: ctx.context?.client ?? 'web', address: servedAddress(s) });
			if (before && (text(v, 'cert') !== text(before, 'cert')) !== (text(v, 'key') !== text(before, 'key')))
				out[text(v, 'cert') !== text(before, 'cert') ? 'key' : 'cert'] = t('sewr.core.admin.a_certificate_and_its_key', 'A certificate and its key change together: one with another\'s key stops HTTPS (the rollback puts the old ones back).');
			return out;
		},
	}, {
		title: t('sewr.core.admin.new_certificates', 'New certificates'),
		section: 'defaults',
		help: aside('explain', t('sewr.core.admin.explain.what_uhttpd_puts_in_a', 'What uhttpd puts in a certificate it makes itself (px5g): when HTTPS has no certificate yet, or when you make a new one below.')),
		fields: [
			{ option: 'days', label: t('sewr.core.admin.valid_for_days', 'Valid for (days)'), type: 'number', min: 1, max: 3650, default: '397', placeholder: '397', help: aside('explain', t('sewr.core.admin.explain.cert_days_help', 'Browsers take at most 397 days for a certificate a CA issued; a self-signed one is accepted by hand anyway')) },
			{ option: 'key_type', label: t('sewr.core.admin.key_type', 'Key type'), type: 'select', default: 'ec', choices: [['ec', t('sewr.core.admin.elliptic_curve_ec', 'Elliptic curve (EC)')], ['rsa', 'RSA']] },
			{ option: 'ec_curve', label: t('sewr.core.admin.curve', 'Curve'), type: 'select', default: 'P-256', choices: [['P-256', 'P-256'], ['P-384', 'P-384']], depends: { key_type: 'ec' } },
			{ option: 'bits', label: t('sewr.core.admin.rsa_key_size', 'RSA key size'), type: 'select', default: '2048', choices: [['2048', t('sewr.core.admin.rsa_bits_2048', '2048 bits')], ['3072', t('sewr.core.admin.rsa_bits_3072', '3072 bits')], ['4096', t('sewr.core.admin.rsa_bits_4096', '4096 bits (slow to make on a router)')]], depends: { key_type: 'rsa' } },
			{ option: 'commonname', label: t('sewr.core.admin.common_name', 'Common name'), type: 'text', validate: commonNameRule, placeholder: 'OpenWrt', help: aside('explain', t('sewr.core.admin.explain.also_the_certificate_s_dns', 'Also the certificate\'s DNS name: the name you reach the router by, for the browser to match')) },
			{ option: 'organization', label: t('sewr.core.admin.organization', 'Organization'), type: 'text', validate: subjectRule, placeholder: t('sewr.core.admin.openwrt_and_a_random_number', 'OpenWrt and a random number') },
			{ option: 'country', label: t('sewr.core.common.country', 'Country'), type: 'text', validate: rule(s => /^[A-Z]{2}$/.test(s), t('sewr.core.admin.two_capital_letters_e_g', 'Two capital letters, e.g. DE (ZZ: none)')), placeholder: 'ZZ' },
			{ option: 'state', label: t('sewr.core.admin.subject_state', 'State'), type: 'text', validate: subjectRule, placeholder: 'Somewhere' },
			{ option: 'location', label: t('sewr.core.admin.location', 'Location'), type: 'text', validate: subjectRule, placeholder: 'Unknown' },
		],
	
	}, {
		title: t('sewr.core.admin.what_it_serves', 'What the web server serves'),
		section: 'main',
		help: aside('explain', t('sewr.core.admin.explain.what_it_serves_help', 'Its files, scripts and handlers. sewr\'s pages and LuCI\'s are files in the document root (ui/, luci-static/); LuCI itself is a Lua or ucode handler.')),
		fields: [
			{ option: 'home', label: t('sewr.core.admin.document_root', 'Document root'), type: 'text', validate: 'abspath', placeholder: '/www', help: sentences(aside('explain', t('sewr.core.admin.explain.document_root_help', 'The directory its files are served from.')), protect('warning', t('sewr.core.admin.document_root_missing', 'uhttpd doesn\'t start if it isn\'t there.'))) },
			{ option: 'index_page', label: t('sewr.core.admin.index_pages', 'Index pages'), type: 'list', validate: indexRule, placeholder: 'index.html', help: aside('explain', t('sewr.core.admin.explain.index_pages_help', 'The file a directory\'s address shows, the first found; none: index.html, index.htm, default.html, default.htm')) },
			{ option: 'error_page', label: t('sewr.core.admin.error_page', 'Error page'), type: 'text', validate: urlPathRule, placeholder: '/cgi-bin/luci', help: aside('explain', t('sewr.core.admin.explain.error_page_help', 'An address shown for what isn\'t found (404), e.g. a handler\'s')) },
			{ option: 'no_dirlists', label: t('sewr.core.admin.no_directory_listings', 'No directory listings'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.admin.explain.no_directory_listings_help', 'A directory without an index page answers 403 instead of listing its files')) },
			{ option: 'no_symlinks', label: t('sewr.core.admin.no_links_out', 'No links out of the document root'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.admin.explain.no_links_out_help', 'A symbolic link to a file outside it isn\'t followed')) },
			{ option: 'cgi_prefix', label: t('sewr.core.admin.cgi_prefix', 'CGI prefix'), type: 'text', validate: urlPathRule, placeholder: '/cgi-bin', help: aside('explain', t('sewr.core.admin.explain.cgi_prefix_help', 'Files under this address (in the document root) run as CGI scripts, as root')) },
			{ option: 'lua_prefix', label: t('sewr.core.admin.lua_handlers', 'Lua handlers'), type: 'list', validate: handlerRule, placeholder: '/cgi-bin/luci=/usr/lib/lua/luci/sgi/uhttpd.lua', help: aside('explain', t('sewr.core.admin.explain.lua_handlers_help', 'prefix=script: addresses under the prefix go to the Lua script (with uhttpd-mod-lua); one whose script isn\'t a file is skipped')) },
			{ option: 'ucode_prefix', label: t('sewr.core.admin.ucode_handlers', 'ucode handlers'), type: 'list', validate: handlerRule, placeholder: '/cgi-bin/luci=/usr/share/ucode/luci/uhttpd.uc', help: aside('explain', t('sewr.core.admin.explain.ucode_handlers_help', 'prefix=script, as for Lua (with uhttpd-mod-ucode)')) },
			{ option: 'interpreter', label: t('sewr.core.admin.interpreters', 'Interpreters'), type: 'list', validate: interpreterRule, placeholder: '.php=/usr/bin/php-cgi', help: aside('explain', t('sewr.core.admin.explain.interpreters_help', '.extension=program: such files run through the program anywhere, as root, executable or not')) },
			{ option: 'alias', label: t('sewr.core.admin.aliases', 'Aliases'), type: 'list', validate: aliasRule, placeholder: '/app=/cgi-bin/app', help: aside('explain', t('sewr.core.admin.explain.aliases_help', 'address=address: one answered as the other (without the second: as the same address under the CGI prefix)')) },
			{ option: 'rfc1918_filter', label: t('sewr.core.admin.rfc1918_filter', 'Refuse private addresses asking for a public one'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.admin.explain.rfc1918_filter_help', 'A request from a private address (RFC 1918) to the router\'s public address is refused: a defence against DNS rebinding')) },
			{ option: 'realm', label: t('sewr.core.admin.realm', 'Realm'), type: 'text', validate: realmRule, placeholder: t('sewr.core.admin.realm_placeholder', 'the router\'s host name'), help: aside('explain', t('sewr.core.admin.explain.realm_help', 'What the browser shows when HTTP authentication asks for a user and password')) },
			{ option: 'config', label: t('sewr.core.admin.auth_file', 'HTTP authentication file'), type: 'text', validate: 'abspath', placeholder: '/etc/httpd.conf', help: aside('explain', t('sewr.core.admin.explain.auth_file_help', 'Set by changing HTTP authentication below; none: /etc/httpd.conf')) },
		],
		hint: (v, ctx): FormErrors => {
			const out: FormErrors = {};
			const before = ctx.before;
			const exposed = exposedRoot(text(v, 'home'))
				? t('sewr.core.admin.home_exposed', 'Anyone who reaches the web server can read every world-readable file there without signing in. Use a directory that holds only what you mean to publish, such as /www.') : '';
			if (exposed) out.home = exposed;
			if (!before) return out;
			if (homeChanged(v, before))
				out.home = (exposed ? exposed + ' ' : '') + t('sewr.core.admin.home_changed_client', '{client, select, web {sewr\'s pages and LuCI\'s are files in the document root: in another one without them, they don\'t load any more. Applying can\'t tell (it confirms through /ubus, which is no file): check you can still open this page in a new tab before it\'s too late to undo.} other {sewr\'s web pages and LuCI\'s are files in the document root: in another one without them, they don\'t load any more. This terminal doesn\'t use them, and applying can\'t tell (it confirms through /ubus, which is no file).}}', { client: ctx.context?.client ?? 'web' })
			const luci = (x: FormValues, o: string) => uciList(x[o]).some(e => e.startsWith('/cgi-bin/luci='));
			for (const o of ['lua_prefix', 'ucode_prefix'])
				if (luci(before, o) && !luci(v, o) && !luci(v, o === 'lua_prefix' ? 'ucode_prefix' : 'lua_prefix'))
					out[o] = t('sewr.core.admin.luci_handler_removed', 'LuCI is reached through /cgi-bin/luci: without its handler, LuCI doesn\'t load (sewr doesn\'t need it).');
			if (before.rfc1918_filter === '1' && v.rfc1918_filter !== '1') out.rfc1918_filter = t('sewr.core.admin.rfc1918_off', 'Off: a web page elsewhere can reach the router through a name that resolves to its address (DNS rebinding).');
			const added = (o: string) => uciList(v[o]).some(e => !uciList(before[o]).includes(e));
			for (const o of ['interpreter', 'alias'])
				if (added(o)) out[o] = t('sewr.core.admin.scripts_run_as_root', 'Scripts run as root: whatever matches runs, for anyone who can reach the web server.');
			if (text(v, 'cgi_prefix') !== text(before, 'cgi_prefix'))
				out.cgi_prefix = t('sewr.core.admin.scripts_run_as_root', 'Scripts run as root: whatever matches runs, for anyone who can reach the web server.');
			return out;
		},
	}, {
		title: t('sewr.core.admin.limits_and_api', 'Limits and the router\'s API'),
		section: 'main',
		help: sentences(aside('explain', t('sewr.core.admin.explain.limits_and_api_help', 'How long and how many, and /ubus, which sewr and LuCI talk to the router through.')), protect('warning', t('sewr.core.admin.ubus_cut_off_rolled_back', 'A change that cuts sewr off /ubus is rolled back after applying.'))),
		fields: [
			{ ...seconds('script_timeout', t('sewr.core.admin.script_timeout', 'Script timeout (s)'), '60', aside('explain', t('sewr.core.admin.explain.script_timeout_help', 'How long a CGI script, a handler or a call to /ubus may take'))), min: 1, max: 86400 },
			{ ...seconds('network_timeout', t('sewr.core.admin.network_timeout', 'Network timeout (s)'), '30', aside('explain', t('sewr.core.admin.explain.network_timeout_help', 'How long a connection may stall before it\'s closed'))), min: 1, max: 86400 },
			{ ...seconds('http_keepalive', t('sewr.core.admin.http_keepalive', 'HTTP keep-alive (s)'), '20', aside('explain', t('sewr.core.admin.explain.http_keepalive_help', 'How long an idle connection stays open for the next request; 0: closed after each'))), max: 86400 },
			{ ...seconds('tcp_keepalive', t('sewr.core.admin.tcp_keepalive', 'TCP keep-alive (s)'), '0', aside('explain', t('sewr.core.admin.explain.tcp_keepalive_help', 'How often an idle connection\'s other end is checked; 0: never'))), max: 86400 },
			{ option: 'max_requests', label: t('sewr.core.admin.max_requests', 'Scripts at once'), type: 'number', min: 1, max: 65535, default: '3', placeholder: '3', help: aside('explain', t('sewr.core.admin.explain.max_requests_help', 'Scripts, handlers and /ubus calls running at once; more wait their turn')) },
			{ option: 'max_connections', label: t('sewr.core.admin.max_connections', 'Connections at once'), type: 'number', min: 1, max: 65535, default: '100', placeholder: '100', help: aside('explain', t('sewr.core.admin.explain.max_connections_help', 'More wait until one closes')) },
			{ option: 'ubus_prefix', label: t('sewr.core.admin.ubus_prefix', 'API address'), type: 'text', validate: urlPathRule, placeholder: '/ubus', help: sentences(aside('explain', t('sewr.core.admin.explain.ubus_prefix_help', 'Where the router\'s API (ubus over JSON-RPC) answers.')), protect('warning', t('sewr.core.admin.ubus_prefix_none', 'None: nowhere, and sewr and LuCI can\'t work.'))) },
			{ option: 'ubus_socket', label: t('sewr.core.admin.ubus_socket', 'ubus socket'), type: 'text', validate: 'abspath', placeholder: '/var/run/ubus/ubus.sock', help: aside('explain', t('sewr.core.admin.explain.ubus_socket_help', 'ubusd\'s; none: the usual one')) },
			{ option: 'ubus_cors', label: t('sewr.core.admin.ubus_cors', 'Let other sites call the API (CORS)'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.admin.explain.ubus_cors_help', 'Answers /ubus with CORS headers, for a page served from elsewhere')) },
			{ option: 'no_ubusauth', label: t('sewr.core.admin.no_ubusauth', 'API without signing in'), type: 'flag', default: '0', help: sentences(aside('explain', t('sewr.core.admin.explain.no_ubusauth_help', 'uhttpd\'s debugging switch.')), protect('warning', t('sewr.core.admin.no_ubusauth_anyone', 'With it on, every /ubus call is allowed to anyone.'))) },
		],
		check: (v): FormErrors => (v.no_ubusauth === '1'
			? { no_ubusauth: t('sewr.core.admin.no_ubusauth_on', 'With this on, anyone who reaches the web server may change anything on the router without signing in. Turn it off.') } : {}),
		hint: (v, ctx): FormErrors => {
			const out: FormErrors = {};
			const before = ctx.before, path = ctx.context?.served?.path;
			if (!before) return out;
			if (prefixMoved(v, before, path))
				out.ubus_prefix = t('sewr.core.admin.ubus_prefix_moved_client', '{client, select, web {This page talks to the router at {path}: with this, the API doesn\'t answer there any more, so applying can\'t be confirmed and is rolled back.} other {sewr talks to the router at {path}: with this, the API doesn\'t answer there any more, so applying can\'t be confirmed and is rolled back.}}', { client: ctx.context?.client ?? 'web', path: path! });
			if (socketChanged(v, before))
				out.ubus_socket = t('sewr.core.admin.ubus_socket_changed', 'A socket ubusd doesn\'t listen on cuts the API off: applying is then rolled back.');
			if (v.ubus_cors === '1' && before.ubus_cors !== '1')
				out.ubus_cors = t('sewr.core.admin.ubus_cors_on', 'Pages on other sites can then read the replies to the API calls they make themselves, sign-in attempts included. Leave it off unless a page you run elsewhere needs it.');
			if (text(v, 'script_timeout') !== text(before, 'script_timeout') && Number(text(v, 'script_timeout') || '60') < 30)
				out.script_timeout = t('sewr.core.admin.script_timeout_short', 'Some of sewr\'s calls take up to 30 s (rpcd\'s limit): under that, they may be cut off.');
			return out;
		},
	}],
	context: async uci => ({ served: servedFrom(uci.ubus.url, (globalThis as { location?: { href?: string } }).location?.href), client }),
	ask: webAsk,
});
// the web server's form, as the web shows it, and as a client of a kind does
export const webSettings: FormDef<WebContext> = perLocale(() => webDef('web'));
const webSettingsTerminal: FormDef<WebContext> = perLocale(() => webDef('terminal'));
export const webSettingsFor = (c: Client) => (c.kind === 'terminal' ? webSettingsTerminal : webSettings);


// What a Save of the web server's settings asks first: the changes that
// can cut this client off (above). In the terminal a document root
// doesn't (sewr there uses the API only): it isn't asked about there.
// Its token is those changes' values.
function webAsk(rows: (FormValues | undefined)[], before: (FormValues | undefined)[], ctx: WebContext | undefined): SaveQuestion | undefined {
	const s = ctx?.served, client = ctx?.client ?? 'web';
	const what: { id: string; text: string; value: unknown }[] = [];
	const pair = (i: number) => (rows[i] && before[i] ? [rows[i]!, before[i]!] as const : undefined);
	const main = pair(WEB.server), serves = pair(WEB.serves), limits = pair(WEB.limits);
	const list = main && listenDropped(main[0], main[1], s);
	if (s && main && list) what.push({ id: 'listen', value: uciList(main[0][list]), text: t('sewr.core.admin.web_cut_listen_client', '{client, select, web {This page reached the router at {address}: the web server won\'t listen there any more.} other {sewr reached the router at {address}: the web server won\'t listen there any more.}}', { client, address: servedAddress(s) }) });
	if (s && main && redirectsApi(main[0], main[1], s)) what.push({ id: 'redirect', value: '1', text: t('sewr.core.admin.web_cut_redirect', '{client, select, web {This page reaches the router over http: the web server then answers its calls to the API with a redirect to https, which the page can\'t follow (another origin).} other {sewr reaches the router over http: the web server then answers its calls to the API with a redirect to https instead.}}', { client }) });
	const home = client === 'web' && !!serves && homeChanged(serves[0], serves[1]);
	if (home) what.push({ id: 'home', value: text(serves![0], 'home'), text: t('sewr.core.admin.web_cut_home_sentence', 'The document root becomes {path}: this page\'s files may not be there, and the router\'s API still answers, so applying can\'t tell.', { path: text(serves![0], 'home') || '/www' }) });
	if (limits && prefixMoved(limits[0], limits[1], s?.path)) what.push({ id: 'prefix', value: text(limits[0], 'ubus_prefix'), text: t('sewr.core.admin.web_cut_prefix_client', '{client, select, web {This page talks to the router at {path}: the API won\'t answer there any more.} other {sewr talks to the router at {path}: the API won\'t answer there any more.}}', { client, path: s!.path! }) });
	if (limits && socketChanged(limits[0], limits[1])) what.push({ id: 'socket', value: text(limits[0], 'ubus_socket'), text: t('sewr.core.admin.web_cut_socket_sentence', 'The ubus socket changes: one ubusd doesn\'t listen on cuts the router\'s API off.') });
	if (!what.length) return undefined;
	return {
		label: t('sewr.core.admin.web_cut_label', 'Save the web server\'s settings'), strong: home,
		ask: t('sewr.core.admin.web_cut_ask_client', '{client, select, web {Save changes that can cut this page off?} other {Save changes that can cut sewr off?}}', { client }),
		detail: [...what.map(w => w.text), home
			? t('sewr.core.admin.web_cut_home_after', 'Applying rolls back a change that cuts off the router\'s API when this page can\'t confirm it in time, but not a document root without this page\'s files: after applying, open this page in a new tab before confirming.')
			: t('sewr.core.admin.web_cut_rollback', '{client, select, web {Applying rolls them back unless this page can still confirm in time.} other {Applying rolls them back unless sewr can still confirm in time.}}', { client })].join(' '),
		token: JSON.stringify(what.map(w => [w.id, w.value])),
	};
}

// Two fresh paths on the router for uhttpd to make a certificate and key
// in: staged as cert and key and applied, uhttpd makes them (with the New
// certificates settings) as it restarts.
export async function newCertPaths(ubus: Ubus): Promise<{ cert: string; key: string }> {
	try {
		const r = await ubus.call<{ cert?: string; key?: string }>('sewr-system', 'cert_paths');
		if (typeof r?.cert !== 'string' || typeof r?.key !== 'string') throw new AdminError(t('sewr.core.admin.the_router_didnt_say_where', 'The router didn\'t say where'));
		return { cert: r.cert, key: r.key };
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new AdminError(t('sewr.core.admin.the_router_couldn_t_make', 'The router couldn\'t make a place for it (/etc/uhttpd-sewr)'));
		throw e;
	}
}

// at most this much PEM text of each (the plugin's limit)
export const PEM_MAX = 49152;

// what's wrong with an uploaded certificate (PEM, maybe a chain) and key
export function pemErrors(cert: string, key: string): { cert?: string; key?: string } {
	const out: { cert?: string; key?: string } = {};
	const blocks = [...cert.matchAll(/-----BEGIN CERTIFICATE-----([A-Za-z0-9+/=\s]+)-----END CERTIFICATE-----/g)];
	const rest = cert.replace(/-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----/g, '').trim();
	if (!cert.trim()) out.cert = t('sewr.core.admin.choose_or_paste_the_certificate', 'Choose or paste the certificate (PEM: -----BEGIN CERTIFICATE-----)');
	else if (cert.length > PEM_MAX) out.cert = t('sewr.core.common.field_too_long_kib', 'Too long (at most {kib} KiB)', { kib: PEM_MAX / 1024 });
	else if (!blocks.length || rest) out.cert = /PRIVATE KEY/.test(cert) ? t('sewr.core.admin.thats_a_private_key', 'That\'s a private key: it goes in the key field') : t('sewr.core.admin.not_a_pem_certificate_begin', 'Not a PEM certificate (-----BEGIN CERTIFICATE-----, then base64)');
	else if (blocks.some(b => { const der = fromBase64(b[1].replace(/\s+/g, '')); return !der || !parseCertificate(der); })) out.cert = t('sewr.core.admin.a_certificate_in_it_doesn', 'A certificate in it doesn\'t parse as X.509');
	if (!key.trim()) out.key = t('sewr.core.admin.choose_or_paste_the_private', 'Choose or paste the private key (PEM: -----BEGIN PRIVATE KEY-----)');
	else if (key.length > PEM_MAX) out.key = t('sewr.core.common.field_too_long_kib', 'Too long (at most {kib} KiB)', { kib: PEM_MAX / 1024 });
	else if (/ENCRYPTED/.test(key)) out.key = t('sewr.core.admin.the_key_is_encrypted_uhttpd', 'The key is encrypted: uhttpd can\'t ask for its passphrase. Decrypt it first (openssl pkey -in key.pem -out plain.pem)');
	else if (!/^\s*-----BEGIN (PRIVATE|RSA PRIVATE|EC PRIVATE) KEY-----[A-Za-z0-9+/=\s]+-----END \1 KEY-----\s*$/.test(key)) out.key = /CERTIFICATE/.test(key) ? t('sewr.core.admin.that_s_a_certificate_it', 'That\'s a certificate: it goes in the certificate field') : t('sewr.core.admin.not_one_pem_private_key', 'Not one PEM private key (-----BEGIN PRIVATE KEY-----, then base64)');
	return out;
}

// Uploads a certificate and key (PEM) to fresh paths on the router: stage
// them as cert and key and apply (rolled back if uhttpd doesn't take them).
export async function uploadCert(ubus: Ubus, cert: string, key: string): Promise<{ cert: string; key: string }> {
	const bad = pemErrors(cert, key);
	if (bad.cert || bad.key) throw new AdminError(bad.cert ?? bad.key!);
	try {
		const r = await ubus.call<{ cert?: string; key?: string; refused?: string }>('sewr-system', 'upload_cert', { cert, key });
		if (r?.refused === 'cert') throw new AdminError(t('sewr.core.admin.the_router_doesnt_take_this', 'The router doesn\'t take this certificate'));
		if (r?.refused === 'key') throw new AdminError(t('sewr.core.admin.the_router_doesnt_take_this_key', 'The router doesn\'t take this key (one unencrypted PEM private key)'));
		if (typeof r?.cert !== 'string' || typeof r?.key !== 'string') throw new AdminError(t('sewr.core.admin.the_router_didnt_say_where_it', 'The router didn\'t say where it put them'));
		return { cert: r.cert, key: r.key };
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.INVALID_ARGUMENT)) throw new AdminError(t('sewr.core.admin.the_router_doesnt_take_these_too', 'The router doesn\'t take these (too long?)'));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new AdminError(t('sewr.core.admin.writing_them_failed_on_the', 'Writing them failed on the router'));
		throw e;
	}
}

// --- HTTP authentication (uhttpd's config file)

// what an entry's password is, never itself: system ($p$USER: that user's),
// hash (crypt(3)), plain (the password itself in the file), none (empty:
// uhttpd leaves the path open)
export type AuthPassword = 'system' | 'hash' | 'plain' | 'none';

export interface WebAuthEntry {
	path: string;          // from /: every file and CGI script under it (in any case)
	user: string;
	password: AuthPassword;
	systemUser?: string;   // system: whose
	state?: SystemUser['password'] | 'missing'; // system: that user's password
}

export interface WebAuth {
	path: string;          // the file read
	version: string;
	exists: boolean;
	entries: WebAuthEntry[];
	other: number;         // its lines that aren't entries (I:, E404:, interpreters): kept
	httpauth: number;      // uhttpd's httpauth sections, which apply only without a config file
}

// new passwords the router hashes in one call (MD5-crypt takes rpcd a while each)
export const AUTH_NEW_MAX = 4;

const AUTH_PASSWORDS = new Set(['system', 'hash', 'plain', 'none']);
const AUTH_STATES = new Set(['set', 'locked', 'none', 'empty', 'missing']);

// what a refusal of the file says
function authRefusal(no: string | undefined, user?: string): AdminError | undefined {
	if (no === 'path') return new AdminError(t('sewr.core.admin.auth_file_not_read', 'The router doesn\'t read that file for this (only /etc/httpd.conf, the one the web server uses, or one sewr wrote)'));
	if (no === 'unreadable') return new AdminError(t('sewr.core.admin.auth_file_unreadable', 'The file isn\'t one the router reads safely (not a regular file root alone may change, or over 64 KiB)'));
	if (no === 'conflict') return new AdminError(t('sewr.core.admin.auth_file_changed', 'The file changed since it was read: load it again'));
	if (no === 'system_user') return new AdminError(t('sewr.core.admin.auth_system_user_no_password', '{user} has no password set: the web server would let nobody in as it, or (an empty one) nobody would be asked', { user: user ?? '?' }));
	if (no === 'root_user') return new AdminError(t('sewr.core.common.auth_root_user', '{user} has uid 0 (root): its password would be sent with every request. Use a user of its own.', { user: user ?? '?' }));
	if (no === 'too_many_passwords') return new AdminError(t('sewr.core.admin.auth_too_many_passwords', 'At most {max} new passwords can be set at once: save, then set the rest', { max: AUTH_NEW_MAX }));
	return no ? new AdminError(t('sewr.core.admin.the_router_refused', 'The router refused ({no})', { no })) : undefined;
}

// The HTTP authentication file at path ('': the one uhttpd reads now):
// its entries, never a password.
export async function loadWebAuth(ubus: Ubus, path = ''): Promise<WebAuth> {
	const r = await ubus.call<any>('sewr-system', 'web_auth', path ? { path } : {});
	const no = authRefusal(refusal(r));
	if (no) throw no;
	if (typeof r?.path !== 'string' || typeof r.version !== 'string') throw new AdminError(t('sewr.core.admin.the_router_didnt_say_which_file', 'The router didn\'t say what the file has'));
	const entries: WebAuthEntry[] = (Array.isArray(r.entries) ? r.entries : []).filter((e: any) => typeof e?.path === 'string' && typeof e.user === 'string' && AUTH_PASSWORDS.has(e.password))
		.map((e: any) => ({
			path: e.path, user: e.user, password: e.password,
			...(e.password === 'system' && typeof e.system_user === 'string' ? { systemUser: e.system_user } : {}), ...(AUTH_STATES.has(e.state) ? { state: e.state } : {}),
		}));
	return { path: r.path, version: r.version, exists: r.exists === true, entries, other: typeof r.other === 'number' ? r.other : 0, httpauth: typeof r.httpauth === 'number' ? r.httpauth : 0 };
}

// an entry's password: kept from the file read (its nth entry's), a new
// one (hashed on the router), or a system user's
export type AuthSecret = { keep: number } | { password: string } | { system: string };

export interface AuthDraft {
	path: string;
	user: string;
	secret: AuthSecret;
}

// (a line at most 256 + 64 bytes and a password's hash or $p$USER: within
// the 509 bytes uhttpd reads; the router checks the whole line)
export const authPathError = (p: string): string | undefined => (!/^\//.test(p) || p.includes(':') || /[\x00-\x1f\x7f]/.test(p) || utf8(p).length > 256
	? t('sewr.core.admin.auth_path_rule', 'An address from /, without a colon, at most 256 bytes (e.g. /private)') : undefined);
export const authUserError = (u: string): string | undefined => (!u || u.includes(':') || /[\x00-\x1f\x7f]/.test(u) || utf8(u).length > 64
	? t('sewr.core.admin.auth_user_rule', 'A user name of 1 to 64 bytes, without a colon') : undefined);

// what's wrong with an entry before it's written
export function authDraftErrors(d: AuthDraft): { path?: string; user?: string; password?: string; system?: string } {
	const out: { path?: string; user?: string; password?: string; system?: string } = {};
	const p = authPathError(d.path), u = authUserError(d.user);
	if (p) out.path = p;
	if (u) out.user = u;
	if ('password' in d.secret) {
		const e = passwordError(d.secret.password);
		if (e) out.password = e;
	}
	if ('system' in d.secret && !/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}$/.test(d.secret.system)) out.system = t('sewr.core.admin.choose_a_user', 'Choose a user');
	return out;
}

// Writes a new HTTP authentication file with these entries (from's other
// lines kept, from's passwords where kept): its path, for staging as
// uhttpd's config option.
export async function writeWebAuth(ubus: Ubus, from: WebAuth | undefined, entries: AuthDraft[]): Promise<string> {
	if (entries.filter(d => 'password' in d.secret).length > AUTH_NEW_MAX) throw authRefusal('too_many_passwords')!;
	for (const d of entries) {
		const bad = Object.values(authDraftErrors(d)).find(Boolean);
		if (bad) throw new AdminError(bad);
	}
	try {
		const r = await ubus.call<{ path?: string; refused?: string; user?: string }>('sewr-system', 'write_web_auth', {
			...(from ? { from: from.path, version: from.version } : {}),
			entries: entries.map(d => ({ path: d.path, user: d.user, ...d.secret })),
		});
		const no = authRefusal(refusal(r), r?.user);
		if (no) throw no;
		if (typeof r?.path !== 'string') throw new AdminError(t('sewr.core.admin.the_router_didnt_say_where_it', 'The router didn\'t say where it put them'));
		return r.path;
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.INVALID_ARGUMENT)) throw new AdminError(t('sewr.core.admin.the_router_doesnt_take_these_entries', 'The router doesn\'t take these entries'));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new AdminError(t('sewr.core.admin.writing_them_failed_on_the', 'Writing them failed on the router'));
		throw e;
	}
}

// whether an entry's path asks for a password for a page under this
// path (its directory: what it loads is there too). uhttpd compares the
// start of the address, in any case: an entry over the page's directory,
// or one inside it (/ui/assets, /ui/index.html) the page needs.
export function authCovers(entryPath: string, pagePath: string): boolean {
	const a = entryPath.toLowerCase(), b = pagePath.toLowerCase().replace(/[^/]*$/, '');
	return b.startsWith(a) || a.startsWith(b);
}

// --- the certificate

export interface Certificate {
	subject: string;   // CN=…, O=…
	issuer: string;
	notBefore?: Date;
	notAfter?: Date;
	selfSigned: boolean;
}

interface Der {
	tag: number;
	start: number; // the content
	end: number;
}

function der(b: Uint8Array, off: number): Der | undefined {
	if (off + 2 > b.length) return undefined;
	let len = b[off + 1], start = off + 2;
	if (len & 0x80) {
		const n = len & 0x7f;
		if (n < 1 || n > 3 || start + n > b.length) return undefined;
		len = 0;
		for (let i = 0; i < n; i++) len = len * 256 + b[start + i];
		start += n;
	}
	return start + len > b.length ? undefined : { tag: b[off], start, end: start + len };
}

// the elements in a constructed element
function children(b: Uint8Array, d: Der): Der[] {
	const out: Der[] = [];
	for (let off = d.start; off < d.end;) {
		const c = der(b, off);
		if (!c || c.end > d.end) return out;
		out.push(c);
		off = c.end;
	}
	return out;
}

const NAME_ATTRS: Record<string, string> = { '85.4.3': 'CN', '85.4.10': 'O', '85.4.11': 'OU', '85.4.7': 'L', '85.4.8': 'ST', '85.4.6': 'C' };

function nameOf(b: Uint8Array, d: Der): string {
	const parts: string[] = [];
	for (const set of children(b, d)) for (const atv of children(b, set)) {
		const [oid, value] = children(b, atv);
		if (!oid || !value || oid.tag !== 0x06) continue;
		const attr = NAME_ATTRS[[...b.subarray(oid.start, oid.end)].join('.')];
		if (!attr) continue;
		const bytes = b.subarray(value.start, value.end);
		const text = value.tag === 0x1e
			? String.fromCharCode(...Array.from({ length: bytes.length / 2 }, (_, i) => bytes[2 * i] * 256 + bytes[2 * i + 1]))
			: new TextDecoder().decode(bytes);
		parts.push(`${attr}=${text}`);
	}
	return parts.join(', ');
}

function timeOf(b: Uint8Array, d: Der): Date | undefined {
	const s = new TextDecoder().decode(b.subarray(d.start, d.end));
	const m = d.tag === 0x17 ? s.match(/^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/)
		: d.tag === 0x18 ? s.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/) : null;
	if (!m) return undefined;
	let year = Number(m[1]);
	if (d.tag === 0x17) year += year < 50 ? 2000 : 1900;
	return new Date(Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])));
}

// An X.509 certificate's names and validity; undefined if it isn't one.
export function parseCertificate(b: Uint8Array): Certificate | undefined {
	const cert = der(b, 0);
	if (!cert || cert.tag !== 0x30) return undefined;
	const tbs = children(b, cert)[0];
	if (!tbs || tbs.tag !== 0x30) return undefined;
	let fields = children(b, tbs);
	if (fields[0]?.tag === 0xa0) fields = fields.slice(1); // version
	const [, , issuer, validity, subject] = fields; // serial, signature algorithm first
	if (!issuer || !validity || !subject || issuer.tag !== 0x30 || validity.tag !== 0x30 || subject.tag !== 0x30) return undefined;
	const [from, to] = children(b, validity);
	const i = nameOf(b, issuer), s = nameOf(b, subject);
	return { subject: s, issuer: i, notBefore: from && timeOf(b, from), notAfter: to && timeOf(b, to), selfSigned: s === i };
}

export interface WebCertificate {
	https: boolean;     // uhttpd has HTTPS addresses
	path?: string;
	cert?: Certificate;
	missing?: boolean;  // the file isn't there, or isn't a certificate
}

export async function loadCertificate(ubus: Ubus): Promise<WebCertificate> {
	const r = await ubus.call<{ https?: boolean; path?: string; der?: string; missing?: boolean }>('sewr-system', 'cert');
	const bytes = typeof r?.der === 'string' ? fromBase64(r.der) : undefined;
	const cert = bytes && parseCertificate(bytes);
	return { https: !!r?.https, ...(r?.path ? { path: r.path } : {}), ...(cert ? { cert } : { missing: !!r?.path }) };
}
