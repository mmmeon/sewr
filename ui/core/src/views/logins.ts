// The logins part of Administration as both clients show it: rpcd's
// logins listed, one added or edited in a draft (username, password: kept,
// a system user's or a new one of its own; the ACL groups it may read and
// write, as rpcd's patterns), saved or removed at once (not staged), and
// the router's ACL groups for reference, in the same words.

import { adminError, passwordsError } from '../admin.ts';
import {
	type AclGroup, globMatches, grantedGroups, isAdmin, keepsAdmin, type Login, type LoginChange, loginChangeErrors, type Logins, loadLogins, removeLogin, saveLogin,
} from '../logins.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import { type Ubus } from '../client.ts';
import { perLocale, perLocaleList, t } from '../i18n.ts';
import { aside, protect } from '../locale.ts';
import { sentences } from '../sentences.ts';

export const LOGINS_TITLE = () => t('sewr.core.page-tabs.logins', 'Logins');
export const LOGINS_NOTE = () => sentences(aside('explain', t('sewr.core.views.logins.explain.logins_note', 'Who may sign in here, in LuCI and to the router\'s ubus (rpcd\'s logins), and which ACL groups each may read and change.')), protect('warning', t('sewr.core.views.logins.changes_at_once', 'Changes take effect at once for new sign-ins (not staged, nothing undoes them); signed-in sessions keep what they had.')));
export const NO_LOGINS = () => t('sewr.core.views.logins.no_logins', 'No logins: nobody can sign in here or in LuCI.');
export const LOGIN_WORDS = { get add() { return t('sewr.core.views.logins.login_words.add', 'Add a login'); }, get edit() { return t('sewr.core.common.edit', 'Edit'); }, get remove() { return t('sewr.core.common.remove', 'Remove'); }, get save() { return t('sewr.core.views.logins.login_words.save', 'Save login'); }, get cancel() { return t('sewr.core.common.cancel', 'Cancel'); }, get groups() { return t('sewr.core.views.logins.login_words.groups', 'ACL groups on this router'); } };
export const LOGIN_LABELS = {
	get username() { return t('sewr.core.common.username', 'Username'); },
	get mode() { return t('sewr.core.common.password', 'Password'); },
	get password() { return t('sewr.core.common.new_password', 'New password'); },
	get again() { return t('sewr.core.common.new_password_again', 'New password again'); },
	get user() { return t('sewr.core.views.logins.login_labels.user', 'System user'); },
	get read() { return t('sewr.core.views.logins.login_labels.read', 'May read (groups)'); },
	get write() { return t('sewr.core.views.logins.login_labels.write', 'May change (groups)'); },
};
export const LOGIN_HELP = {
	get mode() { return aside('explain', t('sewr.core.views.logins.login_help.explain.mode', 'A system user\'s: the same password as that user (root\'s, for signing in as root over SSH); its own: a password only this login has, hashed on the router')); },
	get read() { return aside('explain', t('sewr.core.views.logins.login_help.explain.read', 'Group names or patterns, separated by spaces: * is every group, sewr* every one of sewr\'s')); },
	get write() { return aside('explain', t('sewr.core.views.logins.login_help.explain.write', 'The same; changing includes reading. * here makes it an administrator')); },
};
export type PasswordMode = 'keep' | 'system' | 'own';
export const MODE_CHOICES: [PasswordMode, string][] = perLocaleList((): [PasswordMode, string][] => ([['keep', t('sewr.core.views.logins.keep_it_as_it_is', 'Keep it as it is')], ['system', t('sewr.core.views.logins.a_system_user_s', 'A system user\'s')], ['own', t('sewr.core.views.logins.its_own', 'Its own')]]));
export const modeChoices = (isNew: boolean) => MODE_CHOICES.filter(([m]) => !isNew || m !== 'keep');

const PASSWORD_TEXT: Record<Login['password'], string> = {
	get system() { return t('sewr.core.views.logins.password_text.system', 'system user\'s password'); },
	get own() { return t('sewr.core.views.logins.password_text.own', 'own password'); },
	get none() { return t('sewr.core.views.logins.password_text.none', 'no password: can\'t sign in'); },
	get other() { return t('sewr.core.views.logins.password_text.a_password_rpcd_may', 'a password rpcd may not read'); },
};

const patterns = (s: string) => s.split(/[\s,]+/).filter(Boolean);
const listText = (l: string[]) => l.join(' ');

// a login in a line: its password and what it may do
export function loginSummary(l: Login): string {
	const pw = l.password === 'system' ? t('sewr.core.views.logins.s_password', '{user}\'s password', { user: l.user }) : PASSWORD_TEXT[l.password];
	const grants = isAdmin(l) ? t('sewr.core.views.logins.administrator_changes_everything', 'administrator (changes everything)')
		: [l.write.length ? t('sewr.core.views.logins.summary_changes', 'changes {groups}', { groups: listText(l.write) }) : '', l.read.length ? t('sewr.core.views.logins.summary_reads', 'reads {groups}', { groups: listText(l.read) }) : ''].filter(Boolean).join(', ') || t('sewr.core.views.logins.no_groups', 'no groups');
	return `${pw} · ${grants}`;
}

// the groups a draft's patterns grant, in a line (undefined: none)
export function grantsText(text: string, groups: AclGroup[]): string | undefined {
	const p = patterns(text);
	if (!p.length) return undefined;
	if (p.includes('*')) return t('sewr.core.views.logins.every_group', 'Every group ({count})', { count: groups.length });
	const g = grantedGroups(p, groups);
	const unknown = p.filter(x => !groups.some(gr => globMatches(x, gr.name)));
	return [g.length ? t('sewr.core.views.logins.groups', '{count, plural, one {# group: {names}} other {# groups: {names}}}', { count: g.length, names: g.map(x => x.name).join(', ') }) : t('sewr.core.views.logins.no_group_here', 'No group here'),
		unknown.length ? t('sewr.core.views.logins.unmatched_patterns', '({patterns}: no group here matches, yet; a package installed later may add one)', { patterns: unknown.join(', ') }) : ''].filter(Boolean).join(' ');
}

// An ACL group's description as both clients show it: its first sentence,
// the summary, shown; the rest (more) behind a disclosure. A sentence ends
// at a full stop, space and capital, not after e.g., i.e. or etc. A
// description of one sentence (or none) has no more.
const SENTENCE_END = /(?<!\b(?:e\.g|i\.e|etc))\.\s+(?=[A-Z])/;
export function aclDescription(description: string): { summary: string; more?: string } {
	const m = SENTENCE_END.exec(description);
	const more = m ? description.slice(m.index + m[0].length).trim() : '';
	return more ? { summary: description.slice(0, m!.index + 1), more } : { summary: description.trim() };
}

export function removeLoginQuestion(l: Login, logins: Login[]) {
	const last = !keepsAdmin(logins, l.section);
	return {
		label: t('sewr.core.views.logins.remove_login', 'Remove login'),
		ask: t('sewr.core.views.logins.remove_the_login_now', 'Remove the login {username} now?', { username: l.username }),
		detail: t('sewr.core.views.logins.it_can_t_sign_in', 'It can\'t sign in here or in LuCI any more, at once (its signed-in sessions stay until they end). If you\'re signed in with it, sign in with another login next time.') + (last ? ` ${t('sewr.core.views.logins.it_s_the_last_administrator', 'It\'s the last administrator: after this, no login can change the router\'s settings, logins included, until one is added by hand (SSH, the serial console, a reset).')}` : ''),
		strong: last,
	};
}

// asked when the router refused a change that leaves no administrator
export const LAST_ADMIN_QUESTION = perLocale(() => ({
	label: t('sewr.core.views.logins.save_anyway', 'Save anyway'),
	ask: t('sewr.core.views.logins.this_leaves_no_administrator', 'This leaves no administrator.'),
	detail: t('sewr.core.views.logins.no_login_would_have_in', 'No login would have * in what it may change (with a password): nobody could change the router\'s settings or logins from here or LuCI any more, until one is added by hand (SSH, the serial console, a reset).'),
	strong: true,
}));

export interface LoginDraft {
	section?: string;   // the login's section; none: a new one
	username: string;
	mode: PasswordMode;
	password: string;
	again: string;
	user: string;       // system
	read: string;       // patterns as typed
	write: string;
	tried: boolean;     // Save was pressed: every error shows
}

export type LoginDraftErrors = Partial<Record<'username' | 'password' | 'again' | 'user' | 'read' | 'write', string>>;

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

// the change a draft makes; was: the login it edits, whose lists the
// draft left as they were aren't sent (the router keeps its own then)
export function draftChange(d: LoginDraft, was?: Login): LoginChange {
	const read = patterns(d.read), write = patterns(d.write);
	return {
		...(d.section ? { section: d.section } : {}),
		username: d.username.trim(),
		...(d.mode === 'own' ? { password: d.password } : d.mode === 'system' ? { user: d.user } : {}),
		...(was && same(read, was.read) ? {} : { read }),
		...(was && same(write, was.write) ? {} : { write }),
	};
}

// what's wrong with a draft, as shown (all once tried)
export function draftErrors(d: LoginDraft, logins: Logins): LoginDraftErrors {
	const c = draftChange(d);
	const out: LoginDraftErrors = { ...loginChangeErrors(c, logins.logins) };
	if (d.mode === 'own') {
		const p = passwordsError(d.password, d.again);
		delete out.password;
		if (p.password) out.password = p.password;
		if (p.again) out.again = p.again;
	}
	if (d.mode === 'system' && !logins.users.includes(d.user)) out.user = logins.users.length ? t('sewr.core.views.logins.choose_a_system_user', 'Choose a system user') : t('sewr.core.views.logins.no_system_user_has_a', 'No system user has a password here');
	if (d.tried) return out;
	// before Save: what's typed so far (the repetition once it's as long)
	const shown = { username: !!d.username, password: !!d.password, again: !!d.again && d.again.length >= d.password.length, user: false, read: !!d.read, write: !!d.write };
	return Object.fromEntries(Object.entries(out).filter(([k, v]) => v && shown[k as keyof typeof shown]));
}

const hasErrors = (e: LoginDraftErrors) => Object.values(e).some(Boolean);

interface LoginsState {
	data?: Logins;
	error?: string;      // listing them failed
	draft?: LoginDraft;
	askLast?: boolean;   // the router refused: no administrator left; Save anyway?
	busy: boolean;
	result?: { ok: boolean; text: string };
}

// rpcd's logins: listed, added, changed and removed at once, listed again
// after each.
export class LoginsList extends PageActions<LoginsState> {
	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { busy: false }, on);
	}

	load = async (): Promise<void> => {
		await this.guard(async () => this.set({ data: await loadLogins(this.ubus), error: undefined }), e => ({ error: adminError(e) }));
	};

	clear(): void {
		if (this.state.result) this.set({ result: undefined });
	}

	add(): void {
		const users = this.state.data?.users ?? [];
		this.set({
			draft: { username: '', mode: users.length ? 'system' : 'own', password: '', again: '', user: users.includes('root') ? 'root' : users[0] ?? '', read: '', write: '', tried: false },
			askLast: false, result: undefined,
		});
	}

	edit(l: Login): void {
		const users = this.state.data?.users ?? [];
		this.set({
			draft: {
				section: l.section, username: l.username, mode: 'keep', password: '', again: '', user: l.user ?? (users.includes('root') ? 'root' : users[0] ?? ''),
				read: listText(l.read), write: listText(l.write), tried: false,
			},
			askLast: false, result: undefined,
		});
	}

	cancel = (): void => this.set({ draft: undefined, askLast: false });

	change = (part: Partial<Omit<LoginDraft, 'section' | 'tried'>>): void => {
		if (this.state.draft) this.set({ draft: { ...this.state.draft, ...part }, askLast: false, result: undefined });
	};

	errors = (): LoginDraftErrors => (this.state.draft && this.state.data ? draftErrors(this.state.draft, this.state.data) : {});

	// the draft saved: true once it is; force: even with no administrator
	// left (asked first: askLast)
	async save(force = false): Promise<boolean> {
		const { draft, data, busy } = this.state;
		if (!draft || !data || busy) return false;
		this.set({ draft: { ...draft, tried: true }, result: undefined });
		if (hasErrors(draftErrors({ ...draft, tried: true }, data))) return false;
		this.set({ busy: true, askLast: false });
		let ok = false;
		await this.guard(async () => {
			const was = draft.section ? data.logins.find(l => l.section === draft.section) : undefined;
			const r = await saveLogin(this.ubus, { ...draftChange(draft, was), ...(force ? { force: true } : {}) });
			if ('refused' in r) {
				this.set(r.refused === 'last_admin' ? { busy: false, askLast: true }
					: { busy: false, result: { ok: false, text: t('sewr.core.views.logins.another_login_has_this_username', 'Another login has this username.') } });
				return;
			}
			ok = true;
			this.set({
				busy: false, draft: undefined,
				result: { ok: true, text: t('sewr.core.views.logins.the_login_it_works_for', '{saved, select, yes {{password, select, yes {Saved the login {username}, with its new password. It works for the next sign-in.} other {Saved the login {username}. It works for the next sign-in.}}} other {{password, select, yes {Added the login {username}, with its new password. It works for the next sign-in.} other {Added the login {username}. It works for the next sign-in.}}}}', { saved: draft.section ? 'yes' : 'no', username: draft.username.trim(), password: draft.mode === 'own' ? 'yes' : 'no' }) },
			});
		}, e => ({ busy: false, result: { ok: false, text: t('sewr.core.views.logins.couldn_t_save_the_login', 'Couldn\'t save the login: {error}', { error: adminError(e) }) } }), { busy: false });
		if (ok && !this.stopped) await this.load();
		return ok;
	}

	async remove(l: Login): Promise<boolean> {
		if (this.state.busy) return false;
		this.set({ busy: true, result: undefined });
		// asked first, strongly when it's the last administrator: forced
		const force = !!this.state.data && !keepsAdmin(this.state.data.logins, l.section);
		const ok = await this.guard(async () => {
			const r = await removeLogin(this.ubus, l.section, force);
			this.set({
				busy: false,
				result: typeof r === 'object' ? { ok: false, text: t('sewr.core.views.logins.the_router_kept_it_it', 'The router kept it: it\'s the last administrator now.') }
					: { ok: true, text: r ? t('sewr.core.views.logins.removed_the_login', 'Removed the login {username}.', { username: l.username }) : t('sewr.core.views.logins.that_login_wasn_t_there', 'That login wasn\'t there any more.') },
			});
		}, e => ({ busy: false, result: { ok: false, text: t('sewr.core.views.logins.couldn_t_remove_the_login', 'Couldn\'t remove the login: {error}', { error: adminError(e) }) } }), { busy: false });
		if (!this.stopped) await this.load();
		return ok;
	}
}
