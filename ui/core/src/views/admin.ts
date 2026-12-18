// Administration as both clients show it, beyond its forms (the SSH and
// web servers, admin.ts): the root password (PasswordChange: what's
// typed, its errors as shown, setting it), other users' passwords
// (SystemUsersList: set or locked, each asked first), the SSH keys,
// dropbear's and OpenSSH's (AuthorizedKeysList: listed, a pasted line
// added, removed (asked first), each at once, and each key's options
// edited), the web server's HTTP authentication (WebAuthEditor: a new
// file staged into its form; asked first where it covers this page),
// its certificate and a new one made or uploaded (CertificateActions:
// staged into the web server's form, applied with rollback), in the same
// words. What's asked first is given back with what it asked about, and
// nothing is sent when that changed since. The logins are views/logins.ts.

import {
	addKey, adminError, type AuthorizedKey, type AuthorizedKeys, KEY_FLAGS, KEY_TYPES, keyFlagsOf, type KeyOptions, type KeyOptionsErrors, keyOptionsErrors, keyOptionsString,
	keyOptionsSummary, loadKeys, newCertPaths, parseKeyLine, parseKeyOptions, passwordsError, pemErrors, type PublicKey, removeKey, setKeyOptions, setPassword, type SshContext,
	type SshServer, uploadCert, type WebCertificate, type WebContext, type SystemUser, loadUsers, lockUser, setUserPassword, userChangeable,
	AUTH_NEW_MAX, type AuthDraft, authCovers, authDraftErrors, loadWebAuth, type WebAuth, type WebAuthEntry, webSettings, writeWebAuth,
} from '../admin.ts';
import type { FormState } from '../form-state.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import { ADMIN_TABS, type AdminTab, adminTabSections } from '../page-tabs.ts';
import { focusSection } from '../form.ts';
import type { FocusSpec } from '../search.ts';
import type { SettingsForm } from '../settings-form.ts';
import { type Ubus } from '../client.ts';
import type { Client } from './common.ts';
import { perLocaleList, t } from '../i18n.ts';
import { formatDate, formatList } from '../intl.ts';
import { around } from './common.ts';
import { aside, protect } from '../locale.ts';
import { sentences } from '../sentences.ts';

// The page's tab for a search result's place (search.ts's focus): the
// web server's form is split over three by its sections.
export function adminTabOf(f: FocusSpec): AdminTab | undefined {
	if (f.config === 'dropbear') return 'ssh';
	if (f.config !== 'uhttpd') return undefined;
	const i = focusSection(webSettings, f);
	return ADMIN_TABS.find(tv => adminTabSections(tv.id).includes(i))?.id ?? 'web';
}

// --- the root password

export const PASSWORD_TITLE = () => t('sewr.core.views.admin.password_title', 'Router password');
// what it is: before, whose (to stress), after
export const PASSWORD_NOTE = perLocaleList(() => around(user => sentences(aside('explain', t('sewr.core.views.admin.explain.password_note', 'The password of {user}, for signing in here, in LuCI and over SSH.', { user })), protect('warning', t('sewr.core.views.admin.root_password_at_once', 'It changes at once (it isn\'t staged, and nothing undoes it); signed-in sessions stay.'))), 'root'));
export const PASSWORD_LABELS = { get password() { return t('sewr.core.common.new_password', 'New password'); }, get again() { return t('sewr.core.common.new_password_again', 'New password again'); }, get set() { return t('sewr.core.views.admin.password_labels.set', 'Set password'); }, get setting() { return t('sewr.core.views.admin.password_labels.setting', 'Setting…'); }, get show() { return t('sewr.core.views.admin.password_labels.show', 'Show the passwords'); } };

// the errors to show: the password's once typed, the repetition's once
// it's as long as the password; both once Set was pressed (tried)
export function passwordsShown(password: string, again: string, tried: boolean): { password?: string; again?: string } {
	const errors = passwordsError(password, again);
	if (tried) return errors;
	return { password: password ? errors.password : undefined, again: again.length >= password.length && again ? errors.again : undefined };
}

interface PasswordState {
	password: string;
	again: string;
	tried: boolean; // Set was pressed: every error shows
	busy: boolean;
	result?: { ok: boolean; text: string };
}

// The password as typed, and setting it at once (from what's typed when
// Set is pressed); set, what was typed goes.
export class PasswordChange extends PageActions<PasswordState> {
	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { password: '', again: '', tried: false, busy: false }, on);
	}

	setPassword = (password: string): void => this.set({ password, result: undefined });
	setAgain = (again: string): void => this.set({ again, result: undefined });
	errors = () => passwordsShown(this.state.password, this.state.again, this.state.tried);

	// true once it's set
	async submit(): Promise<boolean> {
		const { password, again, busy } = this.state;
		this.set({ tried: true, result: undefined });
		const errors = passwordsError(password, again);
		if (busy || errors.password || errors.again) return false;
		this.set({ busy: true });
		return this.guard(async () => {
			await setPassword(this.ubus, password);
			this.set({ password: '', again: '', tried: false, busy: false, result: { ok: true, text: t('sewr.core.views.admin.password_changed_use_it_for', 'Password changed. Use it for the next sign-in here, in LuCI and over SSH.') } });
		}, e => ({ busy: false, result: { ok: false, text: t('sewr.core.views.admin.couldn_t_set_the_password', 'Couldn\'t set the password: {error}', { error: adminError(e) }) } }), { busy: false });
	}
}

// --- other users' passwords

export const USERS_TITLE = () => t('sewr.core.views.admin.users_title', 'Other users');
export const USERS_NOTE = () => sentences(aside('explain', t('sewr.core.views.admin.explain.users_note', 'The router\'s users besides root (/etc/passwd). A password here is for SSH (with a login shell), for an rpcd login that uses this user\'s password ($p$), and for the web server\'s HTTP authentication.')), protect('warning', t('sewr.core.views.admin.password_changes_at_once', 'It changes at once (it isn\'t staged).')), aside('explain', t('sewr.core.views.admin.explain.system_accounts_no_password', 'System accounts, which daemons run as, keep no password.')));
export const NO_USERS = () => sentences(
	protect('state', t('sewr.core.views.admin.no_other_users', 'No users besides root and the system accounts.')),
	aside('advice', t('sewr.core.views.admin.advice.add_user_by_hand', 'Add one by hand first (useradd, from shadow-useradd), with a uid from 1000, to give it a password here.')));
export const USER_WORDS = {
	get set() { return t('sewr.core.views.admin.user_words.set', 'Set password'); }, get lock() { return t('sewr.core.views.admin.user_words.lock_button', 'Lock…'); },
	get save() { return t('sewr.core.views.admin.user_words.save_button', 'Save password…'); }, get cancel() { return t('sewr.core.common.cancel', 'Cancel'); },
	get setting() { return t('sewr.core.views.admin.password_labels.setting', 'Setting…'); },
};
export const usersLoadErrorText = (error: string) => t('sewr.core.views.admin.can_t_read_the_users', 'Can\'t read the users: {error}', { error });
// what a user's password is, said
export const userPasswordText = (u: SystemUser) => ({
	set: t('sewr.core.views.admin.user_password_set', 'password set'),
	locked: t('sewr.core.views.admin.user_password_locked', 'locked (no password sign-in)'),
	none: t('sewr.core.views.admin.user_password_none', 'no password'),
	empty: t('sewr.core.views.admin.user_password_empty', 'empty password (nothing to type)'),
})[u.password];
// a user's line: uid, shell (whether it signs in over SSH), password
export const userSummary = (u: SystemUser) => [
	t('sewr.core.views.admin.user_uid', 'uid {uid}', { uid: u.uid }),
	u.login ? t('sewr.core.views.admin.user_shell', 'shell {shell}', { shell: u.shell }) : t('sewr.core.views.admin.user_no_login_shell', 'no login shell ({shell}): no SSH', { shell: u.shell || '–' }),
	userPasswordText(u),
	...(u.kind === 'system' ? [t('sewr.core.views.admin.user_system', 'system account')] : u.kind === 'root' ? [t('sewr.core.views.admin.user_root', 'uid 0: another name for root')] : []),
	...(u.twice ? [t('sewr.core.views.admin.user_twice', 'in /etc/passwd twice')] : []),
].join(' · ');
// the users to list: all but root itself (its password is above)
export const usersShown = (users: SystemUser[]) => users.filter(u => u.name !== 'root');
// whether Lock is offered: a normal user with a password to lock
export const userLockable = (u: SystemUser) => userChangeable(u) && (u.password === 'set' || u.password === 'empty');
// the users listed by themselves (uid 1000-32767), and the rest (system
// accounts, another name for root), which keep their passwords: those
// under a disclosure
export const usersSplit = (users: SystemUser[]) => ({ normal: usersShown(users).filter(u => u.kind === 'user'), other: usersShown(users).filter(u => u.kind !== 'user') });
export const otherUsersText = (n: number) => t('sewr.core.views.admin.other_users', '{count, plural, one {One system account or other name for root (no password set here)} other {# system accounts and other names for root (no password set here)}}', { count: n });

// what a user question asks about: the user, and for a lock its password
// as listed then; for a new password, the edit it was asked under
export interface UserAsked {
	what: 'set' | 'lock';
	user: string;
	state?: SystemUser['password'];
	edit?: number;
}
const sameAsked = (a: UserAsked | undefined, b: UserAsked | undefined) => !!a && !!b && JSON.stringify(a) === JSON.stringify(b);
export const USER_ASKED_CHANGED = () => t('sewr.core.views.admin.user_asked_changed', 'What you were asked about changed since: nothing was changed. Ask again.');

export function lockUserQuestion(u: SystemUser) {
	return {
		label: t('sewr.core.views.admin.lock_user', 'Lock {user}', { user: u.name }),
		ask: t('sewr.core.views.admin.lock_user_now', 'Lock {user}\'s password now?', { user: u.name }),
		detail: t('sewr.core.views.admin.lock_user_detail', 'It can\'t sign in with its password any more, at once: over SSH or as an rpcd login using it. The web server\'s HTTP authentication looks the password up only when it starts, so there the lock takes effect (uhttpd then lets nobody in as it) when the web server next restarts. SSH keys still work. Setting a password unlocks it.'),
		strong: false,
		asked: { what: 'lock', user: u.name, state: u.password } as UserAsked,
	};
}

export function setUserQuestion(u: SystemUser, edit: number) {
	return {
		label: t('sewr.core.views.admin.set_user_password', 'Set {user}\'s password', { user: u.name }),
		ask: t('sewr.core.views.admin.set_user_password_now', 'Set {user}\'s password now?', { user: u.name }),
		detail: t('sewr.core.views.admin.set_user_password_detail', '{state, select, locked {It changes at once and unlocks {user}: SSH and rpcd logins using it take only the new one; the web server\'s HTTP authentication from its next start.} other {It changes at once: SSH and rpcd logins using it take only the new one; the web server\'s HTTP authentication from its next start. Nothing undoes it.}}', { user: u.name, state: u.password === 'locked' ? 'locked' : 'other' }),
		strong: false,
		asked: { what: 'set', user: u.name, edit } as UserAsked,
	};
}

interface UsersState {
	users?: SystemUser[];
	error?: string; // listing them failed
	editing?: { user: string; password: string; again: string; tried: boolean; edit: number };
	busy: boolean;
	result?: { ok: boolean; text: string; user?: string }; // user: whose row it's said under (none: the card's)
}

// The router's other users: listed; a normal user's password set (typed
// twice) or locked, at once, each asked first (the question's asked
// given back: else nothing is sent, and that's said), the list again
// after each.
export class SystemUsersList extends PageActions<UsersState> {
	#edits = 0;

	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { busy: false }, on);
	}

	load = async (): Promise<void> => {
		await this.guard(async () => this.set({ users: await loadUsers(this.ubus), error: undefined }), e => ({ error: adminError(e) }));
	};

	// whose password the page may set or lock
	changeable = (u: SystemUser) => userChangeable(u);

	edit = (u: SystemUser): void => {
		if (userChangeable(u) && !this.state.busy) this.set({ editing: { user: u.name, password: '', again: '', tried: false, edit: ++this.#edits }, result: undefined });
	};

	cancel = (): void => this.set({ editing: undefined });

	clear = (): void => {
		if (this.state.result) this.set({ result: undefined });
	};

	// (each edit a new one: a question asked before it no longer holds)
	setPassword = (password: string): void => {
		const e = this.state.editing;
		if (e) this.set({ editing: { ...e, password, edit: ++this.#edits }, result: undefined });
	};

	setAgain = (again: string): void => {
		const e = this.state.editing;
		if (e) this.set({ editing: { ...e, again, edit: ++this.#edits }, result: undefined });
	};

	errors = () => (this.state.editing ? passwordsShown(this.state.editing.password, this.state.editing.again, this.state.editing.tried) : {});

	// Save pressed: the question to ask for the password typed (undefined:
	// what's typed isn't right, its errors now shown)
	ask = (): ReturnType<typeof setUserQuestion> | undefined => {
		const e = this.state.editing;
		if (!e || this.state.busy) return undefined;
		if (!e.tried) this.set({ editing: { ...e, tried: true } });
		const errors = passwordsError(e.password, e.again);
		const u = this.state.users?.find(x => x.name === e.user);
		if (errors.password || errors.again || !u) return undefined;
		return setUserQuestion(u, e.edit);
	};

	// the password typed set, as asked (ask()'s asked): true once it is
	async submit(asked: UserAsked | undefined): Promise<boolean> {
		const e = this.state.editing;
		if (!e || this.state.busy) return false;
		const errors = passwordsError(e.password, e.again);
		if (errors.password || errors.again) return this.set({ editing: { ...e, tried: true } }), false;
		if (!sameAsked(asked, { what: 'set', user: e.user, edit: e.edit })) return this.set({ result: { ok: false, text: USER_ASKED_CHANGED(), user: e.user } }), false;
		return this.#act(e.user, async () => {
			await setUserPassword(this.ubus, e.user, e.password);
			this.set({ editing: undefined });
			return t('sewr.core.views.admin.user_password_changed', '{user}\'s password changed.', { user: e.user });
		});
	}

	// locked, as asked (lockUserQuestion's asked: the user's password as
	// listed then is as listed now)
	lock(u: SystemUser, asked: UserAsked | undefined): Promise<boolean> {
		if (this.state.busy) return Promise.resolve(false);
		const now = this.state.users?.find(x => x.name === u.name);
		if (!now || !sameAsked(asked, { what: 'lock', user: now.name, state: now.password })) {
			this.set({ result: { ok: false, text: USER_ASKED_CHANGED(), user: u.name } });
			return Promise.resolve(false);
		}
		return this.#act(u.name, async () => ((await lockUser(this.ubus, u.name))
			? t('sewr.core.views.admin.user_locked', '{user} is locked: no sign-in with its password.', { user: u.name })
			: t('sewr.core.views.admin.user_had_no_password', '{user} had no password to lock.', { user: u.name })));
	}

	// busy until the list is read again
	async #act(user: string, fn: () => Promise<string>): Promise<boolean> {
		this.set({ busy: true, result: undefined });
		let result: UsersState['result'];
		const ok = await this.guard(async () => {
			result = { ok: true, text: await fn(), user };
		}, e => (result = { ok: false, text: adminError(e), user }, {}));
		if (!this.stopped) await this.load();
		this.set({ busy: false, result });
		return ok;
	}
}

// --- SSH keys

export const KEYS_TITLE = () => t('sewr.core.views.admin.keys_title', 'SSH keys');
export const KEYS_NOTE = () => sentences(aside('explain', t('sewr.core.views.admin.explain.keys_note', 'Public keys that may sign in as root over SSH (dropbear\'s authorized_keys).')), protect('warning', t('sewr.core.views.admin.keys_take_effect_at_once', 'Adding and removing take effect at once.')));
export const OPENSSH_KEYS_TITLE = () => t('sewr.core.views.admin.openssh_keys_title', 'SSH keys for OpenSSH');
export const OPENSSH_KEYS_NOTE = () => sentences(aside('explain', t('sewr.core.views.admin.explain.openssh_keys_note', 'Public keys that may sign in as root through OpenSSH\'s server (root\'s ~/.ssh/authorized_keys), which takes options dropbear doesn\'t (from=, environment=, expiry-time= …).')), protect('warning', t('sewr.core.views.admin.keys_take_effect_at_once', 'Adding and removing take effect at once.')));
export const keysNote = (server: SshServer = 'dropbear') => (server === 'openssh' ? OPENSSH_KEYS_NOTE() : KEYS_NOTE());
export const keysTitle = (server: SshServer = 'dropbear') => (server === 'openssh' ? OPENSSH_KEYS_TITLE() : KEYS_TITLE());
export const NO_KEYS = () => t('sewr.core.views.admin.no_keys', 'No keys: SSH takes only passwords.');
export const noKeysText = (server: SshServer = 'dropbear') => (server === 'openssh' ? t('sewr.core.views.admin.no_openssh_keys', 'No keys: OpenSSH takes only passwords.') : NO_KEYS());
// where OpenSSH's keys are offered: its server installed (the router says, with dropbear's keys)
export const opensshKeysOffered = (dropbear: AuthorizedKeys | undefined) => !!dropbear?.servers?.includes('openssh');
export const NO_COMMENT = () => t('sewr.core.views.admin.no_comment', '(no comment)');
export const KEY_LABEL = () => t('sewr.core.views.admin.key_label', 'Add a public key');
export const KEY_HELP = () => aside('explain', t('sewr.core.views.admin.explain.key_help', 'The line of a .pub file (e.g. ~/.ssh/id_ed25519.pub), one key at a time, without options (set them on the key once it\'s added).'));
export const KEY_PLACEHOLDER = () => aside('example', t('sewr.core.views.admin.example.key_placeholder', 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA… you@laptop'));
export const KEY_WORDS = { get add() { return t('sewr.core.views.admin.key_words.add', 'Add key'); }, get remove() { return t('sewr.core.common.remove', 'Remove'); } };
export const keysLoadErrorText = (error: string) => t('sewr.core.views.admin.can_t_read_the_keys', 'Can\'t read the keys: {error}', { error });
export const keyTypeLabel = (k: Pick<AuthorizedKey, 'type' | 'bits'>) => `${KEY_TYPES[k.type] ?? k.type}${k.bits ? ` ${k.bits}` : ''}`;
export const keyOptionsText = (options: string, server: SshServer = 'dropbear') => t('sewr.core.views.admin.options', 'Options: {options}', { options: keyOptionsSummary(parseKeyOptions(options, server), server) || options });

// the lines of the file that aren't keys, said (undefined: none)
export const otherKeyLinesText = (keys: AuthorizedKeys) => (keys.other > 0
	? t('sewr.core.views.admin.other_lines_in_the', '{count, plural, one {One other line in the file (comments, or entries this page can\'t read) is kept as it is.} other {# other lines in the file (comments, or entries this page can\'t read) are kept as they are.}}', { count: keys.other })
	: undefined);

// A key being added, as typed so far (tried: Add was pressed or the
// field left; a pasted line with a line break counts as tried): the key
// it is, or the error to show, and a line on what it is.
export function keyDraftView(text: string, tried: boolean): { key?: PublicKey; error?: string; preview?: string } {
	const parsed = text.trim() ? parseKeyLine(text) : undefined;
	const key = parsed && !('error' in parsed) ? parsed : undefined;
	const parseError = parsed && 'error' in parsed ? parsed.error : undefined;
	const error = tried || (parseError && text.includes('\n')) ? (text.trim() ? parseError : t('sewr.core.admin.paste_public_key', 'Paste a public key (the line of a .pub file)')) : undefined;
	return { ...(key ? { key, preview: [keyTypeLabel(key), key.fingerprint, key.comment].filter(Boolean).join(' · ') } : {}), ...(error ? { error } : {}) };
}

// what's asked before removing a key (last: it's the only one)
// The SSH server's form loaded again when the keys listed now aren't as
// many as it counted (its hint about locking root out counts them)
export function reloadSshOnKeys(ssh: SettingsForm<SshContext>, keys: AuthorizedKeys | undefined): void {
	if (keys && ssh.view.loaded && ssh.form.context?.keys !== keys.keys.length) void ssh.form.load();
}

// what a key's removal asks about: the key, whose file, and whether it
// was the last one
export interface KeyAsked {
	key: string;
	server: SshServer;
	last: boolean;
}
export const KEYS_ASKED_CHANGED = () => t('sewr.core.views.admin.keys_asked_changed', 'The keys changed since you were asked: nothing was removed. Ask again.');

export function removeKeyQuestion(k: Pick<AuthorizedKey, 'key' | 'comment' | 'fingerprint'>, keys: AuthorizedKeys) {
	const server = keys.server ?? 'dropbear';
	const last = keys.keys.length === 1;
	return {
		label: t('sewr.core.views.admin.remove_key', 'Remove key'),
		ask: t('sewr.core.views.admin.remove_this_key_now', 'Remove this key now?'),
		detail: t('sewr.core.views.admin.it_can_t_sign_in', 'It can\'t sign in over SSH any more, at once. This page can\'t tell which key you use: if it\'s this one, keep another way in (a password, another key).')
			+ (!last ? '' : server === 'openssh' ? ` ${t('sewr.core.views.admin.last_openssh_key', 'It\'s the last key: after this, OpenSSH takes only passwords, if its sshd_config allows them.')}`
				: ` ${t('sewr.core.views.admin.it_s_the_last_key', 'It\'s the last key: after this, SSH takes only passwords, if they\'re allowed (see SSH servers below).')}`),
		strong: last,
		asked: { key: k.key, server, last } as KeyAsked,
	};
}

interface KeysState {
	keys?: AuthorizedKeys;
	error?: string; // listing them failed
	text: string;   // the key being added, as typed
	tried: boolean; // Add was pressed, or the field left with something in it
	busy: boolean;
	result?: { ok: boolean; text: string };
	options?: OptionsDraft; // a key's options being edited
}

// a key's options as edited: the key (base64), its options, the forwarding
// targets and (OpenSSH) listening ports as typed (one per line or
// space-separated), the environment variables one per line
export interface OptionsDraft {
	key: string;
	options: KeyOptions;
	permitopen: string;
	permitlisten: string;
	environment: string;
	tried: boolean;
}

const words = (s: string) => s.split(/\s+/).filter(Boolean);
const lines = (s: string) => s.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
// the draft's options as they'd be written
const draftOptions = (d: OptionsDraft): KeyOptions => ({ ...d.options, permitopen: words(d.permitopen), permitlisten: words(d.permitlisten), environment: lines(d.environment) });

// a key's Options button, said with the key
export const optionsOfKeyText = (key: string) => t('sewr.core.views.admin.options_of_key', 'Options of key {key}', { key });
export const OPTIONS_WORDS = {
	get edit() { return t('sewr.core.views.admin.options_words.options_button', 'Options'); }, get save() { return t('sewr.core.views.admin.options_words.save', 'Save options'); }, get cancel() { return t('sewr.core.common.cancel', 'Cancel'); },
	get command() { return t('sewr.core.views.admin.options_words.command', 'Only run this command'); }, get commandHelp() { return aside('explain', t('sewr.core.views.admin.options_words.explain.command_help', 'Whatever the client asks for, this runs instead (e.g. a backup script); empty: anything')); },
	get permitopen() { return t('sewr.core.views.admin.options_words.permitopen', 'Forward only to'); }, get permitopenHelp() { return aside('explain', t('sewr.core.views.admin.options_words.explain.permitopen_help', 'host:port each, separated by spaces (port * for any); empty: anywhere (unless forwarding is off)')); },
	get note() { return aside('explain', t('sewr.core.views.admin.options_words.explain.note', 'What this key may do once signed in. dropbear\'s options only; they take effect at the key\'s next sign-in.')); },
	get noteOpenssh() { return aside('explain', t('sewr.core.views.admin.options_words.explain.note_openssh', 'What this key may do once signed in, and from where. OpenSSH\'s options; they take effect at the key\'s next sign-in.')); },
	get from() { return t('sewr.core.views.admin.options_words.from', 'Only from'); }, get fromHelp() { return aside('explain', t('sewr.core.views.admin.options_words.explain.from_help', 'Addresses, host names or CIDR blocks, comma-separated, * and ? as wildcards, ! before one to refuse it (e.g. 192.168.1.0/24,!192.168.1.5); empty: from anywhere')); },
	get environment() { return t('sewr.core.views.admin.options_words.environment', 'Environment variables'); }, get environmentHelp() { return aside('hint', t('sewr.core.views.admin.options_words.hint.environment_help', 'NAME=value, one per line')); },
	get expiry() { return t('sewr.core.views.admin.options_words.expiry', 'Valid until'); }, get expiryHelp() { return aside('explain', t('sewr.core.views.admin.options_words.explain.expiry_help', 'YYYYMMDD or YYYYMMDDHHMM, the router\'s local time (Z after it: UTC); empty: always')); },
	get permitlisten() { return t('sewr.core.views.admin.options_words.permitlisten', 'Listen only on'); }, get permitlistenHelp() { return aside('explain', t('sewr.core.views.admin.options_words.explain.permitlisten_help', '[host:]port each for ssh -R, separated by spaces (port * for any); empty: any (unless forwarding is off)')); },
};
// dropbear's flags (AuthorizedKeysList.flags() for its server's)
export const keyFlags = KEY_FLAGS;
export const optionsNote = (server: SshServer = 'dropbear') => (server === 'openssh' ? OPTIONS_WORDS.noteOpenssh : OPTIONS_WORDS.note);
// OpenSSH's options the page keeps as they're written (cert-authority, principals=, tunnel=)
export const keptOptionsText = (o: KeyOptions) => (o.kept?.length
	? t('sewr.core.views.admin.kept_options', '{count, plural, one {Kept as it is: {options}.} other {Kept as they are: {options}.}}', { count: o.kept.length, options: o.kept.join(', ') }) : undefined);
export const unknownOptionsText = (o: KeyOptions, server: SshServer = 'dropbear') => (!o.unknown.length ? undefined : server === 'openssh'
	? protect('warning', t('sewr.core.views.admin.sshd_doesn_t_take_this', '{count, plural, one {{options}: sshd doesn\'t take this option (it refuses the key because of it). Saving drops it.} other {{options}: sshd doesn\'t take these options (it refuses the key because of them). Saving drops them.}}', { count: o.unknown.length, options: o.unknown.join(', ') }))
	: protect('warning', t('sewr.core.views.admin.dropbear_doesn_t_take_this', '{count, plural, one {{options}: dropbear doesn\'t take this option (it may refuse the key because of it). Saving drops it.} other {{options}: dropbear doesn\'t take these options (it may refuse the key because of them). Saving drops them.}}', { count: o.unknown.length, options: o.unknown.join(', ') })));
// OpenSSH: environment= set where sshd ignores it
export const environmentIgnoredText = (o: KeyOptions, keys: AuthorizedKeys | undefined) => (o.environment?.length && keys?.server === 'openssh' && keys.environment === false
	? protect('warning', t('sewr.core.views.admin.environment_ignored', 'sshd ignores these unless sshd_config has PermitUserEnvironment (it doesn\'t now).')) : undefined);

// the options' errors to show (all once Save was pressed; before, those
// of what's typed)
export function optionsErrors(d: OptionsDraft): KeyOptionsErrors {
	const e = keyOptionsErrors(draftOptions(d));
	if (d.tried) return e;
	const typed: Record<keyof KeyOptionsErrors, unknown> = { command: d.options.command, permitopen: d.permitopen.trim(), from: d.options.from, environment: d.environment.trim(), expiry: d.options.expiry, permitlisten: d.permitlisten.trim() };
	return Object.fromEntries(Object.entries(e).filter(([k]) => typed[k as keyof KeyOptionsErrors]));
}

// root's authorized keys for a server (dropbear's, or OpenSSH's): listed,
// added (from what's typed when Add is pressed) and removed at once,
// listed again after each.
export class AuthorizedKeysList extends PageActions<KeysState> {
	readonly server: SshServer;

	constructor(ubus: Ubus, on?: PageOn, server: SshServer = 'dropbear') {
		super(ubus, { text: '', tried: false, busy: false }, on);
		this.server = server;
	}

	// the flags its server takes, with what each does
	flags = () => keyFlagsOf(this.server);

	clear(): void {
		if (this.state.result) this.set({ result: undefined });
	}

	setText = (text: string): void => this.set({ text, result: undefined });
	// the field left: what's wrong with it shows
	leave = (): void => {
		if (this.state.text.trim()) this.set({ tried: true });
	};

	draft = () => keyDraftView(this.state.text, this.state.tried);

	load = async (): Promise<void> => {
		await this.guard(async () => this.set({ keys: await loadKeys(this.ubus, this.server), error: undefined }), e => ({ error: adminError(e) }));
	};

	// the key typed added: true once it is (or was there); what was typed goes
	async add(): Promise<boolean> {
		const text = this.state.text;
		this.set({ tried: true });
		const k = parseKeyLine(text);
		if ('error' in k) return false;
		return this.#act(async () => {
			const said = (await addKey(this.ubus, text, this.server)) === 'exists' ? t('sewr.core.views.admin.that_key_is_set_up', 'That key is set up already.') : t('sewr.core.views.admin.added_key_it_works_for', 'Added {key_type} key {fingerprint}. It works for SSH at once.', { key_type: keyTypeLabel(k), fingerprint: k.fingerprint });
			this.set({ text: '', tried: false });
			return said;
		});
	}

	// removed, as asked (removeKeyQuestion's asked: the same key in the
	// same file, last then as now): else nothing is sent, and that's said
	remove(k: AuthorizedKey, asked: KeyAsked | undefined): Promise<boolean> {
		const keys = this.state.keys;
		if (this.state.busy) return Promise.resolve(false);
		if (!asked || !keys || asked.key !== k.key || asked.server !== this.server || asked.last !== (keys.keys.length === 1) || !keys.keys.some(x => x.key === k.key)) {
			this.set({ result: { ok: false, text: KEYS_ASKED_CHANGED() } });
			return Promise.resolve(false);
		}
		return this.#act(async () => ((await removeKey(this.ubus, k.key, this.server)) ? t('sewr.core.views.admin.removed_key', 'Removed {key_type} key {fingerprint}.', { key_type: keyTypeLabel(k), fingerprint: k.fingerprint }) : t('sewr.core.views.admin.that_key_wasn_t_there', 'That key wasn\'t there any more.')));
	}

	// a key's options: edited in a draft, saved at once
	editOptions(k: AuthorizedKey): void {
		const options = parseKeyOptions(k.options ?? '', this.server);
		this.set({ options: { key: k.key, options, permitopen: options.permitopen.join(' '), permitlisten: (options.permitlisten ?? []).join(' '), environment: (options.environment ?? []).join('\n'), tried: false }, result: undefined });
	}

	closeOptions = (): void => this.set({ options: undefined });

	toggleFlag = (flag: string): void => {
		const d = this.state.options;
		if (!d) return;
		const flags = d.options.flags.includes(flag) ? d.options.flags.filter(f => f !== flag) : [...d.options.flags, flag];
		this.set({ options: { ...d, options: { ...d.options, flags } } });
	};

	setCommand = (command: string): void => {
		const d = this.state.options;
		if (d) this.set({ options: { ...d, options: { ...d.options, command } } });
	};

	setPermitopen = (permitopen: string): void => {
		const d = this.state.options;
		if (d) this.set({ options: { ...d, permitopen } });
	};

	// OpenSSH's own
	setFrom = (from: string): void => {
		const d = this.state.options;
		if (d) this.set({ options: { ...d, options: { ...d.options, from } } });
	};

	setExpiry = (expiry: string): void => {
		const d = this.state.options;
		if (d) this.set({ options: { ...d, options: { ...d.options, expiry } } });
	};

	setEnvironment = (environment: string): void => {
		const d = this.state.options;
		if (d) this.set({ options: { ...d, environment } });
	};

	setPermitlisten = (permitlisten: string): void => {
		const d = this.state.options;
		if (d) this.set({ options: { ...d, permitlisten } });
	};

	optionsErrors = () => (this.state.options ? optionsErrors(this.state.options) : {});

	// the draft's options written: true once they are
	async saveOptions(): Promise<boolean> {
		const d = this.state.options;
		if (!d) return false;
		const o: KeyOptions = { ...draftOptions(d), unknown: [] };
		this.set({ options: { ...d, tried: true } });
		if (Object.values(keyOptionsErrors(o)).some(Boolean)) return false;
		const k = this.state.keys?.keys.find(x => x.key === d.key);
		return this.#act(async () => {
			const n = await setKeyOptions(this.ubus, d.key, o, this.server);
			this.set({ options: undefined });
			const what = keyOptionsString(o, this.server) ? t('sewr.core.views.admin.options_of_set', 'options of {key} set', { key: k ? t('sewr.core.views.admin.key', '{key_type} key {fingerprint}', { key_type: keyTypeLabel(k), fingerprint: k.fingerprint }) : t('sewr.core.views.admin.the_key', 'the key') }) : t('sewr.core.views.admin.options_of_removed', 'options of {key} removed', { key: k ? t('sewr.core.views.admin.key', '{key_type} key {fingerprint}', { key_type: keyTypeLabel(k), fingerprint: k.fingerprint }) : t('sewr.core.views.admin.the_key', 'the key') });
			return n ? t('sewr.core.views.admin.the_they_apply_at_its', 'The {what}: they apply at its next sign-in.', { what }) : t('sewr.core.views.admin.the_key_had_these_options', 'The key had these options already.');
		});
	}

	// busy until the list is read again
	async #act(fn: () => Promise<string>): Promise<boolean> {
		if (this.state.busy) return false;
		this.set({ busy: true, result: undefined });
		let result: KeysState['result'];
		const ok = await this.guard(async () => {
			result = { ok: true, text: await fn() };
		}, e => (result = { ok: false, text: adminError(e) }, {}));
		if (!this.stopped) await this.load();
		this.set({ busy: false, result });
		return ok;
	}
}

// --- HTTP authentication (the web server's config file)

export const AUTH_TITLE = () => t('sewr.core.views.admin.auth_title', 'HTTP authentication');
export const AUTH_NOTE = () => aside('explain', t('sewr.core.views.admin.explain.auth_note', 'A user and password the web server asks for before it serves files and CGI scripts under an address. It never asks for /ubus, which sewr and LuCI talk to the router through, nor for a Lua or ucode handler (LuCI\'s pages). A change goes into a new file, staged as the web server\'s authentication file above: save and apply.'));
export const NO_AUTH = () => t('sewr.core.views.admin.no_auth', 'No HTTP authentication: every file is served to anyone who reaches the web server.');
export const AUTH_WORDS = {
	get path() { return t('sewr.core.views.admin.auth_words.path', 'Address'); }, get pathHelp() { return aside('explain', t('sewr.core.views.admin.auth_words.explain.path_help', 'From /: everything under it (in any case), e.g. /private')); },
	get user() { return t('sewr.core.views.admin.auth_words.user', 'User'); },
	get mode() { return t('sewr.core.views.admin.auth_words.mode', 'Password'); },
	get own() { return t('sewr.core.views.admin.auth_words.own', 'A password of its own'); }, get system() { return t('sewr.core.views.admin.auth_words.system', 'A router user\'s password'); },
	get systemUser() { return t('sewr.core.views.admin.auth_words.system_user', 'Router user'); },
	get systemHelp() { return aside('explain', t('sewr.core.views.admin.auth_words.explain.system_help', 'Users with a password set, root left out (its password would go with every request)')); },
	get add() { return t('sewr.core.views.admin.auth_words.add', 'Add'); }, get remove() { return t('sewr.core.common.remove', 'Remove'); },
	get save() { return t('sewr.core.views.admin.auth_words.save', 'Stage the new file'); }, get saving() { return t('sewr.core.common.saving', 'Saving…'); },
	get adding() { return t('sewr.core.views.admin.auth_words.adding', 'Add an entry'); },
	get undo() { return t('sewr.core.views.admin.auth_words.undo', 'Undo these changes'); },
	get unsaved() { return protect('warning', t('sewr.core.views.admin.auth_words.unsaved', 'Changed here, not written yet: stage the new file to keep it.')); },
};
// what an entry's password is, said
export const authPasswordText = (e: Pick<WebAuthEntry, 'password' | 'systemUser'>) => ({
	system: t('sewr.core.views.admin.auth_password_system', '{user}\'s password', { user: e.systemUser ?? '?' }),
	hash: t('sewr.core.views.admin.auth_password_hash', 'a password of its own'),
	plain: t('sewr.core.views.admin.auth_password_plain', 'a password written in the file as it is'),
	none: t('sewr.core.views.admin.auth_password_none', 'no password'),
})[e.password];
// a row's password, said (kept from the file, new, or a user's)
export const authRowText = (r: AuthRow) => ('keep' in r.secret && r.was ? authPasswordText(r.was)
	: 'password' in r.secret ? t('sewr.core.views.admin.auth_password_new', 'a new password (hashed on the router as it\'s staged)')
	: 'system' in r.secret ? authPasswordText({ password: 'system', systemUser: r.secret.system }) : '');
export const authLoadErrorText = (error: string) => t('sewr.core.views.admin.can_t_read_the_auth_file', 'Can\'t read the authentication file: {error}', { error });

// sewr's own pages on the web server (sewr-web's /www/ui)
export const SEWR_WEB_PATH = '/ui/';
// the page an entry may cover: on the web this page's own (its address's
// path), in the terminal sewr's web pages
export interface AuthPage {
	path: string;
	client: Client['kind'];
}
export const authPage = (client: Client, path?: string): AuthPage => ({ path: client.kind === 'web' && path ? path.replace(/[^/]*$/, '') || '/' : SEWR_WEB_PATH, client: client.kind });

// what's worth saying of an entry: the page it covers, a password that
// lets anyone or no one in
export function authEntryNotes(r: AuthRow, page: AuthPage | undefined): { text: string; strong: boolean }[] {
	const out: { text: string; strong: boolean }[] = [];
	// (over the page's directory: the page is under it; inside it: files the page loads are)
	const under = page && authCovers(r.path, page.path) && page.path.toLowerCase().startsWith(r.path.toLowerCase());
	if (page && authCovers(r.path, page.path) && !under)
		out.push({ text: protect('warning', t('sewr.core.views.admin.auth_covers_files', '{client, select, web {This page loads files under {path}: loading it again asks for this user and password for them (the router\'s API doesn\'t, so applying still confirms).} other {sewr\'s web pages ({page}) load files under {path}: loading them asks for this user and password for those (the router\'s API doesn\'t, so applying still confirms).}}', { client: page.client, page: page.path, path: r.path })), strong: true });
	if (page && under)
		out.push({ text: protect('warning', t('sewr.core.views.admin.auth_covers_client', '{client, select, web {This page ({page}) is under it: loading it again asks for this user and password (the router\'s API doesn\'t, so applying still confirms).} other {sewr\'s web pages ({page}) are under it: loading them asks for this user and password (the router\'s API doesn\'t, so applying still confirms).}}', { client: page.client, page: page.path })), strong: true });
	const e = r.was;
	if (e && 'keep' in r.secret) {
		if (e.password === 'none') out.push({ text: protect('warning', t('sewr.core.views.admin.auth_open', 'No password: the web server serves this address to anyone.')), strong: true });
		if (e.password === 'plain') out.push({ text: protect('warning', t('sewr.core.views.admin.auth_plain', 'The password is in the file as it is: set a new one to keep only its hash.')), strong: false });
		if (e.state === 'empty') out.push({ text: protect('warning', t('sewr.core.views.admin.auth_user_empty', '{user} has an empty password: from the web server\'s next start, it serves this address to anyone.', { user: e.systemUser ?? '?' })), strong: true });
		if (e.state === 'missing' || e.state === 'locked' || e.state === 'none') out.push({ text: protect('warning', t('sewr.core.views.admin.auth_user_cant', '{user} has no password it can check (there\'s no such user, or it\'s locked): from the web server\'s next start, it lets nobody in here.', { user: e.systemUser ?? '?' })), strong: false });
	}
	return out;
}
// uhttpd's httpauth sections, which a config file ends
export const httpauthText = (a: WebAuth | undefined) => (a?.httpauth
	? protect('warning', t('sewr.core.views.admin.httpauth_sections', '{count, plural, one {The web server also has an httpauth section (UCI): it applies only while no authentication file is set, so staging one ends it.} other {The web server also has # httpauth sections (UCI): they apply only while no authentication file is set, so staging one ends them.}}', { count: a.httpauth }))
	: undefined);
// the file's other lines, kept
export const authOtherText = (a: WebAuth | undefined) => (a?.other
	? t('sewr.core.views.admin.auth_other_lines', '{count, plural, one {One other line in the file (an interpreter, an error page or the like) is kept as it is.} other {# other lines in the file (interpreters, error pages or the like) are kept as they are.}}', { count: a.other })
	: undefined);
// which file the entries are from
export const authFileText = (a: WebAuth) => (a.exists
	? t('sewr.core.views.admin.auth_file_read', 'From {path}.', { path: a.path })
	: protect('state', t('sewr.core.views.admin.auth_file_missing', '{path} isn\'t there: no entries.', { path: a.path })));

export interface AuthRow extends AuthDraft {
	was?: WebAuthEntry; // as the file read has it (kept)
}

interface AuthAdding {
	path: string;
	user: string;
	mode: 'own' | 'system';
	password: string;
	again: string;
	system: string;
	tried: boolean;
}

interface AuthState {
	file?: WebAuth;     // the file the rows came from
	error?: string;     // reading it failed
	users?: SystemUser[]; // for a user's password (none: not readable)
	rows: AuthRow[];
	changed: boolean;   // rows differ from the file's
	adding: AuthAdding;
	busy: boolean;
	result?: { ok: boolean; text: string };
}

const NO_ADDING: AuthAdding = { path: '', user: '', mode: 'own', password: '', again: '', system: '', tried: false };

// the web server's form section with its config option, and its value
const configAt = (form: FormState<WebContext>) => form.def.sections.findIndex(s => s.fields.some(f => f.option === 'config'));
export const authConfigOf = (form: FormState<WebContext>) => {
	const i = configAt(form);
	const v = i < 0 ? undefined : form.state.sections[i]?.rows[0]?.values.config;
	return typeof v === 'string' ? v.trim() : '';
};

// a file's entries as rows, each keeping its password
const fileRows = (f: WebAuth): AuthRow[] => f.entries.map((e, i) => ({ path: e.path, user: e.user, secret: { keep: i }, was: e }));

// what staging asks about: the entries as they'd be written (never a password)
const rowsToken = (rows: AuthRow[]) => JSON.stringify(rows.map(r => [r.path, r.user, 'keep' in r.secret ? `keep:${r.secret.keep}` : 'system' in r.secret ? `system:${r.secret.system}` : 'new']));
export const AUTH_ASKED_CHANGED = () => t('sewr.core.views.admin.auth_asked_changed', 'The entries changed since you were asked: nothing was written. Ask again.');
const newPasswords = (rows: AuthRow[]) => rows.filter(r => 'password' in r.secret).length;

// The web server's HTTP authentication: the file its form has (staged or
// not) read, entries added and removed here, then written to a new file
// whose path goes into the form, to save and apply with rollback. Staging
// entries that cover this page (or sewr's web pages) asks first.
export class WebAuthEditor extends PageActions<AuthState> {
	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { rows: [], changed: false, adding: NO_ADDING, busy: false }, on);
	}

	// users: also read the router's users, for a user's password (where
	// the session may: as the last load said, by default)
	#withUsers = false;
	// the form's file field the rows were read for, and the one a load under way reads
	#read?: string;
	#reading?: string;
	// loads started: a reply is taken only from the latest, and only while
	// no rows were changed here meanwhile
	#loads = 0;

	load = async (form: FormState<WebContext>, users = this.#withUsers): Promise<void> => {
		this.#withUsers = users;
		const path = authConfigOf(form);
		const n = ++this.#loads;
		this.#reading = path;
		const mine = () => n === this.#loads && !this.state.changed;
		await this.guard(async () => {
			const [file, list] = await Promise.all([loadWebAuth(this.ubus, path), users ? loadUsers(this.ubus).catch(() => undefined) : Promise.resolve(this.state.users)]);
			if (!mine()) return;
			this.#read = path;
			this.set({ file, error: undefined, users: list, rows: fileRows(file), changed: false });
		}, e => (mine() ? { error: adminError(e) } : {}));
		if (n === this.#loads) this.#reading = undefined;
	};

	// The form's file field as it is now (the clients call this once it
	// settles, not on each key, and again once a save ends): read again
	// where it names another file than the rows' (or the one being read),
	// unless rows are changed here (kept, and said: fieldDiffers).
	follow = (form: FormState<WebContext>): void => {
		const path = authConfigOf(form);
		if (this.state.busy || this.state.changed || path === this.#read || path === this.#reading) return;
		void this.load(form);
	};

	// what's said while changed rows are kept from a file the field no longer names
	fieldDiffers = (form: FormState<WebContext>): string | undefined => (this.state.changed && this.state.file && authConfigOf(form) !== this.#read
		? protect('warning', t('sewr.core.views.admin.auth_field_differs', 'The authentication file above names another file now: these entries are still from {path}. Stage them, or undo these changes to read the other file.', { path: this.state.file.path })) : undefined);

	// unsaved here: rows changed, or an entry being typed
	editing = (): boolean => {
		const a = this.state.adding;
		return this.state.changed || !!(a.path || a.user || a.password || a.again || a.system);
	};

	// the users whose password an entry may use: a password set, not uid 0
	systemChoices = (): [string, string][] => (this.state.users ?? []).filter(u => u.kind !== 'root' && u.password === 'set' && !u.twice).map(u => [u.name, u.name]);

	// (a user's password chosen: the users read again, as they are now)
	setAdding = (a: Partial<AuthAdding>): void => {
		const was = this.state.adding.mode;
		this.set({ adding: { ...this.state.adding, ...a }, result: undefined });
		if (a.mode === 'system' && was !== 'system' && this.#withUsers) void loadUsers(this.ubus).then(users => this.set({ users }), () => undefined);
	};

	// the new entry's errors (all once Add was pressed)
	addingErrors = (): { path?: string; user?: string; password?: string; again?: string; system?: string } => {
		const a = this.state.adding;
		const e: { path?: string; user?: string; password?: string; again?: string; system?: string } = {
			...authDraftErrors(this.#draft(a)), ...(a.mode === 'own' && !passwordsError(a.password, a.again).password ? passwordsError(a.password, a.again) : {}),
		};
		if (a.mode === 'own' && newPasswords(this.state.rows) >= AUTH_NEW_MAX)
			e.password = t('sewr.core.views.admin.auth_too_many_new', 'At most {max} new passwords go into one file: stage these first, then add the rest.', { max: AUTH_NEW_MAX });
		const root = a.mode === 'system' && a.system && (this.state.users ?? []).some(u => u.name === a.system && u.kind === 'root');
		if (root || (a.mode === 'system' && a.system === 'root'))
			e.system = t('sewr.core.common.auth_root_user', '{user} has uid 0 (root): its password would be sent with every request. Use a user of its own.', { user: a.system });
		if (a.tried) return e;
		const typed: Record<string, string> = { path: a.path, user: a.user, password: a.password || (a.mode === 'own' && newPasswords(this.state.rows) >= AUTH_NEW_MAX ? 'x' : ''), again: a.again.length >= a.password.length ? a.again : '', system: a.system };
		return Object.fromEntries(Object.entries(e).filter(([k]) => typed[k]));
	};

	#draft = (a: AuthAdding): AuthDraft => ({ path: a.path.trim(), user: a.user.trim(), secret: a.mode === 'own' ? { password: a.password } : { system: a.system } });

	// the entry typed added to the rows (not written yet): true once it is
	add = (): boolean => {
		if (this.state.busy) return false;
		const a = { ...this.state.adding, tried: true };
		this.set({ adding: a });
		if (Object.values(this.addingErrors()).some(Boolean)) return false;
		this.set({ rows: [...this.state.rows, this.#draft(a)], changed: true, adding: NO_ADDING });
		return true;
	};

	clearAdding = (): void => this.set({ adding: NO_ADDING });

	remove = (i: number): void => {
		if (!this.state.busy) this.set({ rows: this.state.rows.filter((_, j) => j !== i), changed: true, result: undefined });
	};

	// the rows as the file has them again
	undo = (): void => {
		const f = this.state.file;
		if (f && !this.state.busy) this.set({ rows: fileRows(f), changed: false, result: undefined });
	};

	// What staging asks first (undefined: nothing): an entry added here
	// that covers the page (authPage; one the file had already isn't new).
	// asked: what save() must be given back.
	question = (page: AuthPage) => {
		const over = this.state.rows.filter(r => !('keep' in r.secret) && authCovers(r.path, page.path));
		if (!this.state.changed || !over.length) return undefined;
		return {
			label: AUTH_WORDS.save, strong: true,
			ask: t('sewr.core.views.admin.auth_stage_ask_client', '{client, select, web {Ask for a password on this page too?} other {Ask for a password on sewr\'s web pages too?}}', { client: page.client }),
			detail: t('sewr.core.views.admin.auth_stage_detail', '{count, plural, one {{paths} covers {page}: once applied, the web server asks for its user and password before it serves the page, including to you. The router\'s API isn\'t asked, so the apply still confirms; LuCI\'s handler isn\'t either.} other {{paths} cover {page}: once applied, the web server asks for a user and password before it serves the page, including to you. The router\'s API isn\'t asked, so the apply still confirms; LuCI\'s handler isn\'t either.}}',
				{ count: over.length, paths: formatList([...new Set(over.map(r => r.path))]), page: page.path }),
			asked: rowsToken(this.state.rows),
		};
	};

	// the rows written to a new file, its path staged in the form: true
	// once it is. Where staging asks first (question()), asked must be its
	// asked; else nothing is written, and that's said.
	async save(form: FormState<WebContext>, page: AuthPage, asked?: string): Promise<boolean> {
		const i = configAt(form);
		if (this.state.busy || i < 0) return false;
		const q = this.question(page);
		// (asked about entries no longer there, or not asked: nothing written)
		if ((q || asked !== undefined) && q?.asked !== asked) return this.set({ result: { ok: false, text: AUTH_ASKED_CHANGED() } }), false;
		this.set({ busy: true, result: undefined });
		let result: AuthState['result'];
		const ok = await this.guard(async () => {
			const path = await writeWebAuth(this.ubus, this.state.file, this.state.rows.map(({ path: p, user, secret }) => ({ path: p, user, secret })));
			form.change(i, 'config', path);
			// (written: the rows are the new file's, read again below)
			this.set({ changed: false });
			result = { ok: true, text: t('sewr.core.views.admin.auth_staged', 'Written to a new file, now the web server\'s authentication file above: save the web server\'s settings and apply. If it doesn\'t come back in time, the rollback puts the old file back.') };
			await this.load(form);
		}, e => (result = { ok: false, text: t('sewr.core.views.admin.couldn_t', 'Couldn\'t: {error}', { error: adminError(e) }) }, {}));
		this.set({ busy: false, result });
		return ok;
	}
}

// --- the web server's certificate

export const CERT_TITLE = () => t('sewr.core.views.admin.cert_title', 'HTTPS certificate');
const DAY = 86_400_000;
const date = (d?: Date) => (d ? formatDate(d, { year: 'numeric', month: 'short', day: 'numeric' }) : '?');

// What the certificate section says: a sentence when there's nothing to
// show, else its facts (a label, a value and the fact's name, which the
// clients test instead of the label: it's in the UI language; left: when
// it runs out, if soon (bad: expired)).
export type CertFact = 'subject' | 'issuer' | 'valid' | 'file';
export function certificateView(c: WebCertificate, now = Date.now()): { text: string } | { facts: [string, string, CertFact][]; left?: { text: string; bad: boolean } } {
	if (!c.https) return { text: protect('state', t('sewr.core.views.admin.the_web_server_has_no', 'The web server has no HTTPS address.')) };
	if (!c.cert) return { text: c.path ? protect('state', t('sewr.core.views.admin.no_certificate_in_yet_uhttpd', 'No certificate in {path} yet (uhttpd makes one when it starts with HTTPS on).', { path: c.path })) : protect('state', t('sewr.core.views.admin.no_certificate_set', 'No certificate set.')) };
	const left = c.cert.notAfter ? Math.floor((c.cert.notAfter.getTime() - now) / DAY) : undefined;
	return {
		facts: [
			[t('sewr.core.views.admin.subject', 'Subject'), c.cert.subject || '–', 'subject'],
			[t('sewr.core.views.admin.issued_by', 'Issued by'), c.cert.selfSigned ? t('sewr.core.views.admin.self_signed', 'itself (self-signed: browsers warn until you accept it)') : c.cert.issuer || '–', 'issuer'],
			[t('sewr.core.views.admin.valid', 'Valid'), `${date(c.cert.notBefore)} – ${date(c.cert.notAfter)}`, 'valid'],
			[t('sewr.core.common.file', 'File'), c.path ?? '–', 'file'],
		],
		...(left === undefined ? {} : left < 0 ? { left: { text: t('sewr.core.views.admin.cert_expired', 'expired'), bad: true } } : left < 30 ? { left: { text: protect('warning', t('sewr.core.views.admin.days_left', '{left} days left', { left })), bad: false } } : {}),
	};
}

export const certErrorText = (error: string) => t('sewr.core.views.admin.not_shown', 'Not shown: {error}.', { error });

// --- a new certificate: made by uhttpd, or uploaded

export const NEW_CERT_TITLE = () => t('sewr.core.views.admin.new_cert_title', 'New certificate');
export const NEW_CERT_NOTE = () => sentences(
	aside('explain', t('sewr.core.views.admin.explain.new_cert_files', 'A new certificate goes in new files: the web server\'s certificate and key above are set to them, for you to save and apply.')),
	protect('warning', t('sewr.core.views.admin.new_cert_rollback', 'If the web server doesn\'t come back with them in time, the rollback puts the old ones back (their files stay).')));
export const NEW_CERT_WORDS = {
	get make() { return t('sewr.core.views.admin.new_cert_words.make', 'Make a new self-signed certificate'); }, get making() { return t('sewr.core.views.admin.new_cert_words.making', 'Asking…'); },
	get upload() { return t('sewr.core.views.admin.new_cert_words.upload', 'Use this certificate'); }, get uploading() { return t('sewr.core.views.admin.new_cert_words.uploading', 'Uploading…'); },
	get cert() { return t('sewr.core.views.admin.new_cert_words.cert', 'Certificate (PEM)'); }, get key() { return t('sewr.core.views.admin.new_cert_words.key', 'Private key (PEM)'); },
	get certHelp() { return aside('explain', t('sewr.core.views.admin.new_cert_words.explain.cert_help', 'The certificate, then any intermediate ones (-----BEGIN CERTIFICATE-----)')); }, get keyHelp() { return aside('explain', t('sewr.core.views.admin.new_cert_words.explain.key_help', 'Its private key, unencrypted (-----BEGIN PRIVATE KEY-----); stored readable by root only')); },
};
// what to say once the form has the new paths (https: this page is on https)
export const newCertStagedText = (made: boolean, https: boolean) => protect('state', t('sewr.core.views.admin.the_certificate_and_key_files', '{made, select, yes {uhttpd makes the new certificate (with the New certificates settings) as it restarts when you apply.} other {Uploaded.}} The certificate and key files above are set to the new ones: save the web server\'s settings and apply.', { made: made ? 'yes' : 'no' }))
	+ (https ? ` ${protect('warning', t('sewr.core.views.admin.this_page_is_on_https', 'This page is on HTTPS: the browser may refuse the new certificate until you accept it, and the apply can\'t be confirmed until then; confirm from the http address instead, or accept it in time.'))}` : '');

interface CertState {
	cert: string;  // PEM, as typed or read from a file
	key: string;
	tried: boolean;
	busy: boolean;
	result?: { ok: boolean; text: string };
}

// A new certificate for the web server: two fresh paths for uhttpd to
// make one in, or an uploaded one written there; either way the web
// server's form gets the paths (main: section 0), to save and apply.
export class CertificateActions extends PageActions<CertState> {
	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { cert: '', key: '', tried: false, busy: false }, on);
	}

	setCert = (cert: string): void => this.set({ cert, result: undefined });
	setKey = (key: string): void => this.set({ key, result: undefined });

	// the PEM errors to show (all once Use was pressed)
	errors = (): { cert?: string; key?: string } => {
		const e = pemErrors(this.state.cert, this.state.key);
		return this.state.tried ? e : { ...(this.state.cert.trim() ? { cert: e.cert } : {}), ...(this.state.key.trim() ? { key: e.key } : {}) };
	};

	#stage(form: FormState<WebContext>, p: { cert: string; key: string }): void {
		form.change(0, 'cert', p.cert);
		form.change(0, 'key', p.key);
	}

	async make(form: FormState<WebContext>): Promise<boolean> {
		if (this.state.busy) return false;
		this.set({ busy: true, result: undefined });
		return this.guard(async () => {
			this.#stage(form, await newCertPaths(this.ubus));
			this.set({ busy: false, result: { ok: true, text: newCertStagedText(true, !!form.context?.served?.https) } });
		}, e => ({ busy: false, result: { ok: false, text: t('sewr.core.views.admin.couldn_t', 'Couldn\'t: {error}', { error: adminError(e) }) } }), { busy: false });
	}

	async upload(form: FormState<WebContext>): Promise<boolean> {
		if (this.state.busy) return false;
		this.set({ tried: true, result: undefined });
		const e = pemErrors(this.state.cert, this.state.key);
		if (e.cert || e.key) return false;
		this.set({ busy: true });
		return this.guard(async () => {
			this.#stage(form, await uploadCert(this.ubus, this.state.cert, this.state.key));
			this.set({ busy: false, cert: '', key: '', tried: false, result: { ok: true, text: newCertStagedText(false, !!form.context?.served?.https) } });
		}, e2 => ({ busy: false, result: { ok: false, text: t('sewr.core.views.admin.couldn_t_upload_it', 'Couldn\'t upload it: {error}', { error: adminError(e2) }) } }), { busy: false });
	}
}
