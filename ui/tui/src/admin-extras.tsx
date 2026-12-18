// Administration's newer parts as lines of its form (admin.tsx): other
// users' passwords (a row each: Set password, Lock…), a server's SSH keys
// (dropbear's and OpenSSH's alike), HTTP authentication (a row an entry,
// one added, the new file staged), rpcd's
// logins (a row each: Edit, Remove…; the draft's fields under it, or
// under "Add a login"), a key's options (under the key, while edited) and
// a new HTTPS certificate made or uploaded (a local file read for each
// PEM field), staged into the web server's form. Core's words and
// controllers (views/logins.ts, views/admin.ts), as on the web.

import {
	aclDescription, asideShown, type Client, AUTH_NOTE, AUTH_TITLE, AUTH_WORDS, authEntryNotes, authFileText, authLoadErrorText, authOtherText, authPage, authRowText, type AuthorizedKeysList,
	type CertificateActions, environmentIgnoredText, type FormState, grantsText, httpauthText, keptOptionsText, KEY_HELP, KEY_LABEL, KEY_PLACEHOLDER, KEY_WORDS, keyOptionsText,
	keysLoadErrorText, keysNote, keysTitle, optionsOfKeyText, keyTypeLabel, lockUserQuestion, LOGIN_HELP, LOGIN_LABELS, LOGIN_WORDS, type LoginsList, LOGINS_NOTE, LOGINS_TITLE, loginSummary, LOADING,
	modeChoices, NEW_CERT_NOTE, NEW_CERT_TITLE, NEW_CERT_WORDS, NO_AUTH, NO_COMMENT, NO_LOGINS, NO_USERS, noKeysText, OPTIONS_WORDS, optionsNote, otherKeyLinesText, panelText,
	PASSWORD_LABELS, type PasswordMode, removeKeyQuestion, removeLoginQuestion, SAVING, type SettingsForm, type ShownField, type SystemUsersList, unknownOptionsText, USER_WORDS,
	otherUsersText, userLockable, usersLoadErrorText, USERS_NOTE, USERS_TITLE, usersSplit, userSummary, type WebAuthEditor, type WebContext, errorText, t,
} from '@sewr/core';
import { Text } from './ink-text.tsx';
import type { FormLine } from './form.tsx';
import { panelFile } from './files.ts';
import { asAction, askAbout, keyHint, type useKeys } from './keys.ts';
import { G, SEP } from './glyphs.ts';
import { columnsOf, noteLines } from './cursor.tsx';
import { ROW_MARK } from './items.tsx';

type Ask = ReturnType<typeof useKeys>['ask'];
type State<T extends { state: unknown }> = T['state'];

const resultLine = (key: string, r?: { ok: boolean; text: string }): FormLine[] => (r ? [{ key, note: { text: r.text, color: r.ok ? undefined : 'red', dim: r.ok } }] : []);
const text = (option: string, label: string, more: Partial<ShownField> = {}): ShownField => ({ option, label, type: 'text', raw: true, ...more });

// asks a question about something (its key), taken back once that's gone (keys.ts' useTakeBack)
export type AskAbout = (key: string, q: { ask: string; detail: string; label: string; strong?: boolean }, yes: () => void) => void;

// --- a key's options, under the key being edited (its server's)

export function keyOptionsLines(c: AuthorizedKeysList, s: State<AuthorizedKeysList>): FormLine[] {
	const d = s.options;
	if (!d) return [];
	const e = c.optionsErrors();
	const ssh = c.server === 'openssh';
	const unknown = unknownOptionsText(d.options, c.server);
	const kept = keptOptionsText(d.options);
	const ignored = environmentIgnoredText({ ...d.options, environment: d.environment.split('\n').filter(l => l.trim()) }, s.keys);
	const f = (key: 'command' | 'permitopen' | 'from' | 'expiry' | 'permitlisten', label: string, help: string, value: string, set: (v: string) => void): FormLine => ({
		key: `opt-${key}`, field: { field: text(key, label, { help }), indent: '  ', busy: s.busy, value, set: v => set(String(v)), error: e[key] },
	});
	return [
		{ key: 'opt-note', note: { text: `   ${optionsNote(c.server)}`, dim: true } },
		...c.flags().map(([flag, label]): FormLine => ({
			key: `opt-${flag}`, field: {
				field: { option: flag, label, type: 'flag' }, indent: '  ', busy: s.busy,
				value: d.options.flags.includes(flag) ? '1' : '0', set: v => ((v === '1') !== d.options.flags.includes(flag) ? c.toggleFlag(flag) : undefined),
			},
		})),
		f('command', OPTIONS_WORDS.command, OPTIONS_WORDS.commandHelp, d.options.command, c.setCommand),
		f('permitopen', OPTIONS_WORDS.permitopen, OPTIONS_WORDS.permitopenHelp, d.permitopen, c.setPermitopen),
		...(ssh ? [
			f('from', OPTIONS_WORDS.from, OPTIONS_WORDS.fromHelp, d.options.from ?? '', c.setFrom),
			{
				key: 'opt-environment', field: {
					field: { option: 'environment', label: OPTIONS_WORDS.environment, type: 'textarea', raw: true, help: OPTIONS_WORDS.environmentHelp }, indent: '  ', busy: s.busy,
					value: d.environment, set: v => c.setEnvironment(String(v)), error: e.environment, ...(ignored ? { hint: ignored } : {}),
				},
			} satisfies FormLine,
			f('expiry', OPTIONS_WORDS.expiry, OPTIONS_WORDS.expiryHelp, d.options.expiry ?? '', c.setExpiry),
			f('permitlisten', OPTIONS_WORDS.permitlisten, OPTIONS_WORDS.permitlistenHelp, d.permitlisten, c.setPermitlisten),
		] : []),
		...(kept ? [{ key: 'opt-kept', note: { text: `   ${kept}`, dim: true } }] : []),
		...(unknown ? [{ key: 'opt-unknown', note: { text: `   ${unknown}`, color: 'yellow' } }] : []),
		{ key: 'opt-save', action: { label: s.busy ? SAVING() : OPTIONS_WORDS.save, disabled: s.busy, run: () => void c.saveOptions() } },
		{ key: 'opt-cancel', action: { label: OPTIONS_WORDS.cancel, disabled: s.busy, run: c.closeOptions } },
	];
}

// --- the SSH keys of a server: a line each (Enter: remove, asked first),
// its options under it while edited, a pasted line added

export function keysLines(c: AuthorizedKeysList, k: State<AuthorizedKeysList>, can: { remove: boolean; options: boolean; add: boolean }, askAbout: AskAbout): FormLine[] {
	const server = c.server;
	const p = `${server}-`;
	const out: FormLine[] = [{ key: `${p}keys-h`, heading: keysTitle(server) }, { key: `${p}keys-note`, note: { text: keysNote(server), dim: true } }];
	const list = k.keys?.keys ?? [];
	if (k.error) out.push({ key: `${p}keys-error`, note: { text: keysLoadErrorText(k.error), color: 'red' } });
	else if (!k.keys) out.push({ key: `${p}keys-loading`, note: { text: LOADING(), dim: true } });
	else if (!list.length) out.push({ key: `${p}keys-none`, note: { text: noKeysText(server), dim: true } });
	for (const key of list) {
		const q = removeKeyQuestion(key, k.keys!);
		out.push({
			key: `${p}key-${key.line}-${key.fingerprint}`,
			node: on => (
				<Text wrap="truncate">
					<Text color={on ? 'cyan' : undefined}>{on ? G.next : ' '} </Text>
					<Text inverse={on} bold={!!key.comment} dimColor={!key.comment}>{key.comment || NO_COMMENT()}</Text>
					<Text dimColor>{SEP}{keyTypeLabel(key)}{SEP}{key.fingerprint}{key.options ? `${SEP}${keyOptionsText(key.options, server)}` : ''}</Text>
					{on && can.remove && !k.busy && asideShown('hint') && <Text dimColor>  ({keyHint('enter', `${asAction(KEY_WORDS.remove)}${G.ellipsis}`)})</Text>}
				</Text>
			),
			select: true,
			enter: can.remove && !k.busy ? () => {
				c.clear();
				askAbout(`rm:${server}:${key.key}:${q.asked.last}`, q, () => void c.remove(key, q.asked));
			} : undefined,
		});
		if (can.options) {
			if (k.options?.key === key.key) out.push(...keyOptionsLines(c, k).map(l => ({ ...l, key: `${p}${l.key}-${key.line}` })));
			else out.push({ key: `${p}key-opt-${key.line}-${key.fingerprint}`, action: { label: `${optionsOfKeyText(key.comment || key.fingerprint)}${G.ellipsis}`, disabled: k.busy, run: () => c.editOptions(key) } });
		}
	}
	const other = k.keys && otherKeyLinesText(k.keys);
	if (other) out.push({ key: `${p}keys-other`, note: { text: other, dim: true } });
	if (can.add) {
		const draft = c.draft();
		out.push(
			{
				key: `${p}key-add`, field: {
					field: { option: 'key', label: KEY_LABEL(), type: 'text', placeholder: KEY_PLACEHOLDER(), help: KEY_HELP(), raw: true },
					value: k.text, error: draft.error, busy: k.busy, set: v => c.setText(String(v)), leave: c.leave,
				},
			},
			...(draft.preview ? [{ key: `${p}key-preview`, node: () => <Text dimColor wrap="truncate">{'   '}{draft.preview}</Text> }] : []),
			{ key: `${p}key-add-go`, action: { label: k.busy ? SAVING() : KEY_WORDS.add, disabled: k.busy, run: () => void c.add() } },
		);
	}
	out.push(...resultLine(`${p}keys-result`, k.result));
	return out;
}
// what a key's removal question is about, while it still holds
export const keyAskedHolds = (askedKey: string, c: AuthorizedKeysList, k: State<AuthorizedKeysList>) => {
	const list = k.keys?.keys ?? [];
	return list.some(x => askedKey === `rm:${c.server}:${x.key}:${list.length === 1}`);
};

// --- other users' passwords: a row each (Set password, Lock…: asked
// first), the new password's fields under it while it's set

export function userLines(c: SystemUsersList, s: State<SystemUsersList>, can: { set: boolean; lock: boolean }, askAbout: AskAbout): FormLine[] {
	const out: FormLine[] = [{ key: 'users-h', heading: USERS_TITLE() }, { key: 'users-note', note: { text: USERS_NOTE(), dim: true } }];
	const { normal: shown, other } = usersSplit(s.users ?? []);
	if (s.error) out.push({ key: 'users-error', note: { text: usersLoadErrorText(s.error), color: 'red' } });
	else if (!s.users) out.push({ key: 'users-loading', note: { text: LOADING(), dim: true } });
	else if (!shown.length) out.push({ key: 'users-none', note: { text: NO_USERS(), dim: true } });
	const askSet = () => {
		const q = c.ask();
		if (q) askAbout(`set:${q.asked.user}:${q.asked.edit}`, q, () => void c.submit(q.asked));
	};
	for (const u of shown) {
		const editing = s.editing?.user === u.name;
		const actions = c.changeable(u) ? [
			...(can.set ? [{ label: USER_WORDS.set, disabled: s.busy || !!s.editing, run: () => c.edit(u) }] : []),
			...(can.lock && userLockable(u) ? [{
				label: USER_WORDS.lock, disabled: s.busy, run: () => {
					const q = lockUserQuestion(u);
					c.clear();
					c.cancel();
					askAbout(`lock:${u.name}:${u.password}`, q, () => void c.lock(u, q.asked));
				},
			}] : []),
		] : [];
		out.push({
			key: `user-${u.name}`,
			row: {
				columns: [{ text: u.name, width: 16, bold: true }, { text: userSummary(u), dim: true }],
				...(actions.length ? { actions } : {}),
				...(editing ? { open: true } : {}),
			},
		});
		if (editing && s.editing) {
			const e = c.errors();
			out.push(
				{ key: `user-${u.name}-pw`, field: { field: text('password', PASSWORD_LABELS.password, { secret: true }), indent: '  ', busy: s.busy, value: s.editing.password, set: v => c.setPassword(String(v)), error: e.password } },
				{ key: `user-${u.name}-again`, field: { field: text('again', PASSWORD_LABELS.again, { secret: true }), indent: '  ', busy: s.busy, value: s.editing.again, set: v => c.setAgain(String(v)), error: e.again, submit: askSet } },
				{ key: `user-${u.name}-save`, action: { label: s.busy ? USER_WORDS.setting : USER_WORDS.save, disabled: s.busy, run: askSet } },
				{ key: `user-${u.name}-cancel`, action: { label: USER_WORDS.cancel, disabled: s.busy, run: c.cancel } },
			);
		}
		if (s.result?.user === u.name) out.push(...resultLine(`user-${u.name}-result`, s.result));
	}
	// the rest (the web's disclosure): a row, opened to them a line each
	if (other.length) out.push({
		key: 'users-other',
		row: { columns: [{ text: otherUsersText(other.length), dim: true }], lines: other.map(u => <Text dimColor wrap="truncate">{u.name}: {userSummary(u)}</Text>) },
	});
	if (s.result && s.result.user === undefined) out.push(...resultLine('users-result', s.result));
	return out;
}
// what a user question is about, while it still holds
export const userAskedHolds = (key: string, s: State<SystemUsersList>) => {
	const e = s.editing;
	if (e && key === `set:${e.user}:${e.edit}`) return true;
	return (s.users ?? []).some(u => key === `lock:${u.name}:${u.password}`);
};

// --- HTTP authentication: a row an entry (Remove), an entry added, the
// new file staged (asked first where an entry covers sewr's pages)

export function authLines(c: WebAuthEditor, s: State<WebAuthEditor>, form: FormState<WebContext>, canWrite: boolean, askAbout: AskAbout, client: Client): FormLine[] {
	const out: FormLine[] = [{ key: 'auth-h', heading: AUTH_TITLE() }, { key: 'auth-note', note: { text: AUTH_NOTE(), dim: true } }];
	const page = authPage(client);
	if (s.error) out.push({ key: 'auth-error', note: { text: authLoadErrorText(s.error), color: 'red' } });
	else if (!s.file) out.push({ key: 'auth-loading', note: { text: LOADING(), dim: true } });
	if (!s.file || s.error) return out;
	out.push({ key: 'auth-file', note: { text: authFileText(s.file), dim: true } });
	if (!s.rows.length) out.push({ key: 'auth-none', note: { text: NO_AUTH(), dim: true } });
	s.rows.forEach((r, i) => {
		const notes = authEntryNotes(r, page);
		out.push({
			key: `auth-${i}-${r.path}-${r.user}`,
			row: {
				table: 'auth',
				columns: [{ text: r.path, width: 'fit', bold: true }, { text: r.user, width: 'fit' }, { text: authRowText(r), dim: true }],
				...(notes.length ? { always: notes.map(n => <Text color={n.strong ? 'red' : 'yellow'} wrap="wrap">{'  '}{n.text}</Text>) } : {}),
				...(canWrite ? { actions: [{ label: AUTH_WORDS.remove, disabled: s.busy, run: () => c.remove(i) }] } : {}),
			},
		});
	});
	const other = authOtherText(s.file);
	if (other) out.push({ key: 'auth-other', note: { text: other, dim: true } });
	const httpauth = httpauthText(s.file);
	if (httpauth) out.push({ key: 'auth-httpauth', note: { text: httpauth, color: 'yellow' } });
	if (!canWrite) return out;
	const a = s.adding;
	const e = c.addingErrors();
	const f = (which: 'path' | 'user' | 'password' | 'again', label: string, more: Partial<ShownField> = {}, submit?: () => void): FormLine => ({
		key: `auth-add-${which}`, field: { field: text(which, label, more), indent: '  ', busy: s.busy, value: a[which], set: v => c.setAdding({ [which]: String(v) }), error: e[which], ...(submit ? { submit } : {}) },
	});
	const add = () => void c.add();
	out.push(
		{ key: 'auth-add-h', note: { text: `  ${AUTH_WORDS.adding}` } },
		f('path', AUTH_WORDS.path, { help: AUTH_WORDS.pathHelp }),
		f('user', AUTH_WORDS.user),
		{
			key: 'auth-add-mode', field: {
				field: { option: 'mode', label: AUTH_WORDS.mode, type: 'select', choices: [['own', AUTH_WORDS.own], ['system', AUTH_WORDS.system]] }, indent: '  ', unset: false, busy: s.busy,
				value: a.mode, set: v => c.setAdding({ mode: String(v) as 'own' | 'system' }),
			},
		},
		...(a.mode === 'own' ? [f('password', PASSWORD_LABELS.password, { secret: true }), f('again', PASSWORD_LABELS.again, { secret: true }, add)] : [{
			key: 'auth-add-system', field: {
				field: { option: 'system', label: AUTH_WORDS.systemUser, type: 'select', choices: c.systemChoices(), help: AUTH_WORDS.systemHelp }, indent: '  ', busy: s.busy,
				value: a.system || undefined, set: v => c.setAdding({ system: String(v ?? '') }), error: e.system,
			},
		} satisfies FormLine]),
		{ key: 'auth-add-go', action: { label: AUTH_WORDS.add, disabled: s.busy, run: add } },
	);
	if (s.changed) out.push({ key: 'auth-unsaved', note: { text: c.fieldDiffers(form) ?? AUTH_WORDS.unsaved, color: 'yellow' } });
	const stage = () => {
		const q = c.question(page);
		if (!q) return void c.save(form, page);
		askAbout(`stage:${q.asked}`, q, () => void c.save(form, page, q.asked));
	};
	out.push(
		{ key: 'auth-stage', action: { label: s.busy ? AUTH_WORDS.saving : AUTH_WORDS.save, disabled: s.busy || !s.changed, run: stage } },
		{ key: 'auth-undo', action: { label: AUTH_WORDS.undo, disabled: s.busy || !s.changed, run: c.undo } },
		...resultLine('auth-result', s.result),
	);
	return out;
}
// what the staging question is about, while it still holds
export const authAskedHolds = (key: string, c: WebAuthEditor, client: Client) => key === `stage:${c.question(authPage(client))?.asked}`;

// --- rpcd's logins

function draftLines(c: LoginsList, s: State<LoginsList>): FormLine[] {
	const d = s.draft, data = s.data;
	if (!d || !data) return [];
	const e = c.errors();
	const f = (which: 'username' | 'password' | 'again' | 'read' | 'write', more: Partial<ShownField> = {}, hint?: string): FormLine => ({
		key: `login-${which}`, field: {
			field: text(which, LOGIN_LABELS[which], more), indent: '  ', busy: s.busy, value: d[which], set: v => c.change({ [which]: String(v) }), error: e[which],
			...(hint ? { hint } : {}),
		},
	});
	const out: FormLine[] = [
		f('username'),
		{
			key: 'login-mode', field: {
				field: { option: 'mode', label: LOGIN_LABELS.mode, type: 'select', choices: modeChoices(!d.section), help: LOGIN_HELP.mode }, indent: '  ', unset: false, busy: s.busy,
				value: d.mode, set: v => c.change({ mode: String(v) as PasswordMode }),
			},
		},
	];
	if (d.mode === 'system') out.push({
		key: 'login-user', field: {
			field: { option: 'user', label: LOGIN_LABELS.user, type: 'select', choices: data.users.map(u => [u, u]) }, indent: '  ', unset: false, busy: s.busy,
			value: d.user, set: v => c.change({ user: String(v) }), error: e.user,
		},
	});
	if (d.mode === 'own') out.push(f('password', { secret: true }), f('again', { secret: true }));
	out.push(f('read', { help: LOGIN_HELP.read }, grantsText(d.read, data.groups)), f('write', { help: LOGIN_HELP.write }, grantsText(d.write, data.groups)));
	out.push(
		{ key: 'login-save', action: { label: s.busy ? SAVING() : LOGIN_WORDS.save, disabled: s.busy, run: () => void c.save() } },
		{ key: 'login-cancel', action: { label: LOGIN_WORDS.cancel, disabled: s.busy, run: c.cancel } },
	);
	return out;
}

export function loginLines(c: LoginsList, s: State<LoginsList>, ask: Ask, canChange: boolean, width: number): FormLine[] {
	const out: FormLine[] = [{ key: 'logins-h', heading: LOGINS_TITLE() }, { key: 'logins-note', note: { text: LOGINS_NOTE(), dim: true } }];
	if (s.error) out.push({ key: 'logins-error', note: { text: s.error, color: 'red' } });
	else if (!s.data) out.push({ key: 'logins-loading', note: { text: LOADING(), dim: true } });
	else if (!s.data.logins.length) out.push({ key: 'logins-none', note: { text: NO_LOGINS(), dim: true } });
	const data = s.data;
	for (const l of data?.logins ?? []) {
		const editing = s.draft?.section === l.section;
		out.push({
			key: `login-${l.section}`,
			row: {
				columns: [{ text: l.username || t('sewr.core.views.admin.no_username', '(no username)'), width: 18, bold: true }, { text: loginSummary(l), dim: true }],
				...(canChange ? {
					actions: [
						{ label: LOGIN_WORDS.edit, disabled: s.busy, run: () => c.edit(l) },
						{ label: `${LOGIN_WORDS.remove}${G.ellipsis}`, disabled: s.busy, run: () => (c.clear(), askAbout(ask, removeLoginQuestion(l, data!.logins), () => void c.remove(l))) },
					],
				} : {}),
				...(editing ? { open: true } : {}),
			},
		});
		if (editing) out.push(...draftLines(c, s));
	}
	if (canChange && data) {
		if (s.draft && !s.draft.section) out.push({ key: 'login-new-h', note: { text: `  ${LOGIN_WORDS.add}`, dim: false } }, ...draftLines(c, s));
		else if (!s.draft) out.push({ key: 'login-add', action: { label: LOGIN_WORDS.add, disabled: s.busy, run: () => c.add() } });
	}
	out.push(...resultLine('logins-result', s.result));
	// each group a row: its name and summary; opened (the web's disclosure),
	// the whole description wrapped. It opens when there's more than the
	// summary, or the summary is wider than its cell.
	if (data?.groups.length) {
		out.push({ key: 'logins-groups', note: { text: `${LOGIN_WORDS.groups} (${data.groups.length})`, dim: true } });
		const room = width - ROW_MARK - Math.max(...data.groups.map(g => columnsOf(g.name))) - 2;
		for (const g of data.groups) {
			const d = aclDescription(g.description);
			const opens = !!d.more || columnsOf(d.summary) > room;
			out.push({
				key: `logins-group-${g.name}`,
				row: {
					table: 'logins-groups',
					columns: open => [{ text: g.name, width: 'fit' }, { text: open ? '' : d.summary, dim: true }],
					...(opens ? { lines: noteLines({ text: [d.summary, d.more].filter(Boolean).join(' ') }, Math.max(20, width - ROW_MARK)) } : {}),
				},
			});
		}
	}
	return out;
}

// --- a new certificate

export function newCertLines(c: CertificateActions, s: State<CertificateActions>, web: SettingsForm<WebContext>, canMake: boolean, canUpload: boolean): FormLine[] {
	if (!web.view.loaded || web.view.stale || (!canMake && !canUpload)) return [];
	const e = c.errors();
	const pem = (which: 'cert' | 'key', value: string, set: (v: string) => void): FormLine => ({
		key: `newcert-${which}`, field: {
			field: { option: which, label: NEW_CERT_WORDS[which], type: 'textarea', raw: true, help: which === 'cert' ? NEW_CERT_WORDS.certHelp : NEW_CERT_WORDS.keyHelp },
			busy: s.busy, value, set: v => set(String(v)), error: e[which],
			path: async typed => {
				try {
					const t = panelText(await panelFile(typed));
					if ('error' in t) return t.error;
					set(t.value);
					return undefined;
				} catch (err) {
					return errorText(err);
				}
			},
		},
	});
	return [
		{ key: 'newcert-h', heading: NEW_CERT_TITLE() },
		{ key: 'newcert-note', note: { text: NEW_CERT_NOTE(), dim: true } },
		...(canMake ? [{ key: 'newcert-make', action: { label: s.busy ? NEW_CERT_WORDS.making : NEW_CERT_WORDS.make, disabled: s.busy, run: () => void c.make(web.form) } }] : []),
		...(canUpload ? [
			pem('cert', s.cert, c.setCert), pem('key', s.key, c.setKey),
			{ key: 'newcert-upload', action: { label: s.busy ? NEW_CERT_WORDS.uploading : NEW_CERT_WORDS.upload, disabled: s.busy, run: () => void c.upload(web.form) } },
		] : []),
		...resultLine('newcert-result', s.result),
	];
}
