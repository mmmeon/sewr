// Administration's newer parts: rpcd's logins (LoginsCard), other users'
// passwords (UsersCard), a key's options (KeyOptionsEditor, inside the
// keys card), HTTP authentication (AuthCard) and a new HTTPS certificate
// made or uploaded into the web server's form (NewCertificateCard). Core's words and controllers (views/logins.ts,
// views/admin.ts), as in the terminal.

import {
	aclDescription, type Client, AUTH_NOTE, AUTH_TITLE, AUTH_WORDS, authEntryNotes, authFileText, authLoadErrorText, authOtherText, authPage, authRowText, type AuthorizedKeysList, CertificateActions,
	environmentIgnoredText, type FormState, grantsText, httpauthText, keptOptionsText, LAST_ADMIN_QUESTION, lockUserQuestion, type Login, LOGIN_HELP, LOGIN_LABELS, LOGIN_WORDS, LoginsList,
	LOGINS_NOTE, LOGINS_TITLE, loginSummary, modeChoices, NEW_CERT_NOTE, NEW_CERT_TITLE, NEW_CERT_WORDS, NO_AUTH, NO_LOGINS, NO_USERS, OPTIONS_WORDS, optionsNote, PASSWORD_LABELS, type PasswordMode,
	removeLoginQuestion, SAVING, type SettingsForm, SystemUsersList, type Ubus, unknownOptionsText, USER_WORDS, userLockable, usersLoadErrorText, USERS_NOTE, USERS_TITLE,
	otherUsersText, usersSplit, userSummary, type WebAuthEditor, type WebContext,
} from '@sewr/core';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { focusMain } from '../focus.ts';
import { ConfirmBox, useConfirm } from '../confirm.tsx';
import { useController, useStore } from '../hooks.ts';
import { Loading } from '../parts.tsx';
import { t } from '@sewr/core';

const Result = ({ result }: { result?: { ok: boolean; text: string } }) => (result
	? <p class={result.ok ? 'muted' : 'error'} data-state={result.ok ? 'ok' : 'bad'} role={result.ok ? 'status' : 'alert'}>{result.text}</p> : null);

// --- focus while a card's action runs

// A button that runs something disables itself (busy), which drops focus
// to the page: once it's done, back on what had it, else on the card's
// first control (never left on the page's body).
export function useKeepFocus(busy: boolean, card: { current: HTMLElement | null }) {
	const had = useRef<HTMLElement | null>(null);
	useEffect(() => {
		const a = document.activeElement;
		if (busy) {
			if (a instanceof HTMLElement && a !== document.body && card.current?.contains(a)) had.current = a;
			return;
		}
		const back = had.current;
		had.current = null;
		if (!back) return;
		const lost = !a || a === document.body || (a as HTMLButtonElement).disabled === true;
		if (!lost) return;
		const usable = (el: HTMLElement | null | undefined) => !!el && el.isConnected && !(el as HTMLButtonElement).disabled;
		const first = card.current?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)');
		if (usable(back)) back.focus();
		else if (usable(first)) first!.focus();
		else focusMain();
	}, [busy]);
}

// A form opened in place: focus on its first field, and once it closes
// (and nothing runs), back on what opened it (opener: the button that
// does, found again; a click doesn't focus a button in every browser)
export function useFormFocus(open: string | undefined, busy: boolean, first: { current: HTMLElement | null }, opener: (open: string) => HTMLElement | null | undefined) {
	const was = useRef<string | undefined>(undefined);
	const closing = useRef<string | undefined>(undefined);
	useEffect(() => {
		if (open) first.current?.focus();
		else if (was.current) closing.current = was.current;
		was.current = open;
	}, [open]);
	useEffect(() => {
		const which = closing.current;
		if (!which || busy) return;
		closing.current = undefined;
		const a = document.activeElement;
		if (a && a !== document.body && a.isConnected && !(a as HTMLButtonElement).disabled) return;
		const back = opener(which);
		if (back?.isConnected && !(back as HTMLButtonElement).disabled) back.focus();
		else focusMain();
	});
}

// --- a key's options (dropbear's, or OpenSSH's: its server's)

// (first: its first field, which the keys' card focuses: useFormFocus)
export function KeyOptionsEditor({ list: c, first }: { list: AuthorizedKeysList; first: { current: HTMLInputElement | null } }) {
	const id = useId();
	const { options: d, busy, keys } = useStore(c);
	if (!d) return null;
	const errors = c.optionsErrors();
	const ssh = c.server === 'openssh';
	const unknown = unknownOptionsText(d.options, c.server);
	const kept = keptOptionsText(d.options);
	const ignored = environmentIgnoredText({ ...d.options, environment: d.environment.split('\n').filter(l => l.trim()) }, keys);
	const save = (e: SubmitEvent) => {
		e.preventDefault();
		void c.saveOptions();
	};
	const text = (key: 'command' | 'permitopen' | 'from' | 'expiry' | 'permitlisten', label: string, help: string, value: string, set: (v: string) => void) => (
		<div class="field">
			<label for={`${id}-${key}`}>{label}</label>
			<input id={`${id}-${key}`} type="text" spellcheck={false} autoCapitalize="off" autocomplete="off" value={value} disabled={busy}
				aria-invalid={errors[key] ? true : undefined} aria-describedby={`${id}-${key}-help${errors[key] ? ` ${id}-${key}-error` : ''}`}
				onInput={e => set((e.target as HTMLInputElement).value)} />
			<p class="help muted" id={`${id}-${key}-help`}>{help}</p>
			{errors[key] && <p class="field-error" id={`${id}-${key}-error`}>{errors[key]}</p>}
		</div>
	);
	return (
		<form class="flow" onSubmit={save} noValidate aria-label={t('sewr.web.screens.admin-extras.key_options', 'Key options')}>
			<p class="muted small">{optionsNote(c.server)}</p>
			{c.flags().map(([flag, label], i) => (
				<div class="field field-flag" key={flag}>
					<label><input ref={i === 0 ? first : undefined} type="checkbox" checked={d.options.flags.includes(flag)} disabled={busy} onChange={() => c.toggleFlag(flag)} /> {label} <span class="mono small muted">{flag}</span></label>
				</div>
			))}
			{text('command', OPTIONS_WORDS.command, OPTIONS_WORDS.commandHelp, d.options.command, c.setCommand)}
			{text('permitopen', OPTIONS_WORDS.permitopen, OPTIONS_WORDS.permitopenHelp, d.permitopen, c.setPermitopen)}
			{ssh && <>
				{text('from', OPTIONS_WORDS.from, OPTIONS_WORDS.fromHelp, d.options.from ?? '', c.setFrom)}
				<div class="field">
					<label for={`${id}-env`}>{OPTIONS_WORDS.environment}</label>
					<textarea id={`${id}-env`} rows={2} spellcheck={false} autoCapitalize="off" autocomplete="off" value={d.environment} disabled={busy}
						aria-invalid={errors.environment ? true : undefined} aria-describedby={`${id}-env-help${errors.environment ? ` ${id}-env-error` : ''}`}
						onInput={e => c.setEnvironment((e.target as HTMLTextAreaElement).value)} />
					<p class="help muted" id={`${id}-env-help`}>{OPTIONS_WORDS.environmentHelp}{ignored ? ` ${ignored}` : ''}</p>
					{errors.environment && <p class="field-error" id={`${id}-env-error`}>{errors.environment}</p>}
				</div>
				{text('expiry', OPTIONS_WORDS.expiry, OPTIONS_WORDS.expiryHelp, d.options.expiry ?? '', c.setExpiry)}
				{text('permitlisten', OPTIONS_WORDS.permitlisten, OPTIONS_WORDS.permitlistenHelp, d.permitlisten, c.setPermitlisten)}
			</>}
			{kept && <p class="muted small">{kept}</p>}
			{unknown && <p class="notice" data-state="warn">{unknown}</p>}
			<div class="actions">
				<button type="button" class="secondary" disabled={busy} onClick={c.closeOptions}>{OPTIONS_WORDS.cancel}</button>
				<button type="submit" disabled={busy}>{busy ? SAVING() : OPTIONS_WORDS.save}</button>
			</div>
		</form>
	);
}

// --- other users' passwords

const setLabel = (user: string) => t('sewr.web.screens.admin-extras.set_password_of', 'Set the password of {user}', { user });

export function UsersCard({ ubus, onExpired, onEditing, canSet, canLock }: { ubus: Ubus; onExpired: () => void; onEditing: (editing: boolean) => void; canSet: boolean; canLock: boolean }) {
	const card = useRef<HTMLElement>(null);
	const c = useController(() => new SystemUsersList(ubus), [ubus], { expired: onExpired });
	const { users, error, busy, editing, result } = useStore(c);
	const confirm = useConfirm<string>(); // asking: `lock:USER`
	useEffect(() => void c.load(), [c]);
	// (here: the form goes once it's done)
	const first = useRef<HTMLInputElement>(null);
	useFormFocus(editing?.user, busy, first, user => card.current?.querySelector<HTMLElement>(`button[aria-label="${CSS.escape(setLabel(user))}"]`));
	useKeepFocus(busy, card);
	const typed = !!editing && !!(editing.password || editing.again);
	useEffect(() => onEditing(typed), [typed]);
	useEffect(() => () => onEditing(false), []);
	const { normal: shown, other } = usersSplit(users ?? []);
	const said = (name?: string) => (result && result.user === name ? <Result result={result} /> : null);
	return (
		<section class="card" ref={card}>
			<h2>{USERS_TITLE()}</h2>
			<p class="muted">{USERS_NOTE()}</p>
			{error ? <p class="error" data-state="bad" role="alert">{usersLoadErrorText(error)} <button class="link" onClick={() => void c.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p>
				: !users ? <Loading />
				: !shown.length && <p class="muted" data-state="empty">{NO_USERS()}</p>}
			{shown.length > 0 && <ul class="items" aria-label={USERS_TITLE()}>
				{shown.map(u => {
					const q = lockUserQuestion(u);
					const key = `lock:${u.name}`;
					return (
						<li key={u.name}>
							<div class="item-head">
								<strong>{u.name}</strong>
								{c.changeable(u) && (canSet || canLock) && <div class="item-actions">
									{canSet && <button type="button" class="link" disabled={busy || !!editing} aria-expanded={editing?.user === u.name}
										aria-label={setLabel(u.name)}
										onClick={() => (confirm.cancel(), c.edit(u))}>{USER_WORDS.set}</button>}
									{canLock && userLockable(u) && <button type="button" class="link" disabled={busy} aria-expanded={confirm.asking === key}
										aria-label={q.label} onClick={e => (c.clear(), c.cancel(), confirm.ask(key, e))}>{USER_WORDS.lock}</button>}
								</div>}
							</div>
							<span class="muted small">{userSummary(u)}</span>
							{confirm.asking === key && <ConfirmBox label={q.label} strong={q.strong} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel}
								confirm={q.label} disabled={busy} onConfirm={e => confirm.accept(e) && void c.lock(u, q.asked)}>
								<p><strong>{q.ask}</strong> {q.detail}</p>
							</ConfirmBox>}
							{editing?.user === u.name && <UserPasswordForm c={c} first={first} />}
							{said(u.name)}
						</li>
					);
				})}
			</ul>}
			{other.length > 0 && <details>
				<summary>{otherUsersText(other.length)}</summary>
				<ul class="small disclosures">{other.map(u => <li key={u.name}><strong>{u.name}</strong>: {userSummary(u)}</li>)}</ul>
			</details>}
			{said(undefined)}
		</section>
	);
}

// a user's new password, typed twice; Save asks first (Enter too: only
// the question's yes sets it), an edit takes the question back
function UserPasswordForm({ c, first }: { c: SystemUsersList; first: { current: HTMLInputElement | null } }) {
	const id = useId();
	const [show, setShow] = useState(false);
	const { editing: e, busy } = useStore(c);
	const confirm = useConfirm<'set'>();
	const asked = useRef<ReturnType<SystemUsersList['ask']>>(undefined);
	if (!e) return null;
	const shown = c.errors();
	const ask = (ev: Event) => {
		ev.preventDefault();
		const q = c.ask();
		if (!q) return confirm.cancel();
		asked.current = q;
		confirm.show('set', ev as MouseEvent);
	};
	const input = (which: 'password' | 'again', set: (v: string) => void) => (
		<div class="field">
			<label for={`${id}-${which}`}>{PASSWORD_LABELS[which]}</label>
			<input ref={which === 'password' ? first : undefined} id={`${id}-${which}`} type={(show ? 'text' : 'password') as 'text'} autocomplete="new-password" spellcheck={false} autoCapitalize="off"
				value={e[which]} disabled={busy} aria-invalid={shown[which] ? true : undefined} aria-describedby={shown[which] ? `${id}-${which}-error` : undefined}
				onInput={ev => (confirm.cancel(), set((ev.target as HTMLInputElement).value))} />
			{shown[which] && <p class="field-error" id={`${id}-${which}-error`}>{shown[which]}</p>}
		</div>
	);
	const q = confirm.asking === 'set' ? asked.current : undefined;
	return (
		<form class="flow" onSubmit={ask} noValidate aria-label={setLabel(e.user)}>
			{/* for password managers: whose password this is */}
			<input type="text" name="username" autocomplete="username" value={e.user} readOnly hidden />
			{input('password', c.setPassword)}
			{input('again', c.setAgain)}
			<div class="field field-flag">
				<label><input type="checkbox" checked={show} onChange={ev => setShow((ev.target as HTMLInputElement).checked)} /> {PASSWORD_LABELS.show}</label>
			</div>
			{q && <ConfirmBox label={q.label} strong={q.strong} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel} confirm={q.label} disabled={busy}
				onConfirm={ev => confirm.accept(ev) && void c.submit(q.asked)}>
				<p><strong>{q.ask}</strong> {q.detail}</p>
			</ConfirmBox>}
			<div class="actions">
				<button type="button" class="secondary" disabled={busy} onClick={() => (confirm.cancel(), c.cancel())}>{USER_WORDS.cancel}</button>
				<button type="submit" disabled={busy} aria-expanded={!!q}>{busy ? USER_WORDS.setting : USER_WORDS.save}</button>
			</div>
		</form>
	);
}

// --- HTTP authentication

export function AuthCard({ c, s, form, canWrite, client }: { c: WebAuthEditor; s: WebAuthEditor['state']; form: FormState<WebContext>; canWrite: boolean; client: Client }) {
	const id = useId();
	const card = useRef<HTMLElement>(null);
	const confirm = useConfirm<'stage'>();
	const asked = useRef<ReturnType<WebAuthEditor['question']>>(undefined);
	useKeepFocus(s.busy, card);
	const page = authPage(client, location.pathname);
	const q = c.question(page);
	const token = q?.asked;
	// an edit under the question takes it back
	useEffect(() => {
		if (confirm.asking && token !== asked.current?.asked) confirm.cancel();
	}, [token, s.rows]);
	const a = s.adding;
	const e = c.addingErrors();
	const choices = c.systemChoices();
	const other = authOtherText(s.file);
	const httpauth = httpauthText(s.file);
	const add = (ev: SubmitEvent) => {
		ev.preventDefault();
		c.add();
	};
	const stage = (ev: MouseEvent) => {
		if (!q) return void c.save(form, page);
		asked.current = q;
		confirm.ask('stage', ev);
	};
	const field = (which: 'path' | 'user' | 'password' | 'again', label: string, opts: { secret?: boolean; help?: string } = {}) => (
		<div class="field">
			<label for={`${id}-${which}`}>{label}</label>
			<input id={`${id}-${which}`} type={(opts.secret ? 'password' : 'text') as 'text'} spellcheck={false} autoCapitalize="off" autocomplete={opts.secret ? 'new-password' : 'off'}
				value={a[which]} disabled={s.busy} aria-invalid={e[which] ? true : undefined}
				aria-describedby={[opts.help && `${id}-${which}-help`, e[which] && `${id}-${which}-error`].filter(Boolean).join(' ') || undefined}
				onInput={ev => c.setAdding({ [which]: (ev.target as HTMLInputElement).value })} />
			{opts.help && <p class="help muted" id={`${id}-${which}-help`}>{opts.help}</p>}
			{e[which] && <p class="field-error" id={`${id}-${which}-error`}>{e[which]}</p>}
		</div>
	);
	return (
		<section class="card" ref={card}>
			<h2>{AUTH_TITLE()}</h2>
			{AUTH_NOTE() && <p class="muted">{AUTH_NOTE()}</p>}
			{s.error ? <p class="error" data-state="bad" role="alert">{authLoadErrorText(s.error)} <button class="link" onClick={() => void c.load(form)}>{t('sewr.core.common.retry', 'Retry')}</button></p>
				: !s.file ? <Loading />
				: <>
					<p class="muted small">{authFileText(s.file)}</p>
					{!s.rows.length ? <p class="muted" data-state="empty">{NO_AUTH()}</p>
						: <ul class="items" aria-label={AUTH_TITLE()}>
							{s.rows.map((r, i) => (
								<li key={`${i}-${r.path}-${r.user}`}>
									<div class="item-head">
										<strong class="mono">{r.path}</strong>
										<span>{r.user}</span>
										{canWrite && <div class="item-actions">
											<button type="button" class="link" disabled={s.busy} aria-label={t('sewr.web.screens.admin-extras.remove_auth', 'Remove the entry for {path} ({user})', { path: r.path, user: r.user })}
												onClick={() => c.remove(i)}>{AUTH_WORDS.remove}</button>
										</div>}
									</div>
									<span class="muted small">{authRowText(r)}</span>
									{authEntryNotes(r, page).map(n => <p key={n.text} class={n.strong ? 'error small' : 'notice small'} data-state={n.strong ? 'bad' : 'warn'}>{n.text}</p>)}
								</li>
							))}
						</ul>}
					{other && <p class="muted small">{other}</p>}
					{httpauth && <p class="notice" data-state="warn">{httpauth}</p>}
				</>}
			{canWrite && s.file && <>
				<form class="flow card-part" onSubmit={add} noValidate aria-label={AUTH_WORDS.adding}>
					<h3>{AUTH_WORDS.adding}</h3>
					{field('path', AUTH_WORDS.path, { help: AUTH_WORDS.pathHelp })}
					{field('user', AUTH_WORDS.user)}
					<div class="field">
						<label for={`${id}-mode`}>{AUTH_WORDS.mode}</label>
						<select id={`${id}-mode`} value={a.mode} disabled={s.busy} onChange={ev => c.setAdding({ mode: (ev.target as HTMLSelectElement).value as 'own' | 'system' })}>
							<option value="own">{AUTH_WORDS.own}</option>
							<option value="system">{AUTH_WORDS.system}</option>
						</select>
					</div>
					{a.mode === 'own' ? <>{field('password', PASSWORD_LABELS.password, { secret: true })}{field('again', PASSWORD_LABELS.again, { secret: true })}</>
						: <div class="field">
							<label for={`${id}-system`}>{AUTH_WORDS.systemUser}</label>
							<select id={`${id}-system`} value={a.system} disabled={s.busy} aria-invalid={e.system ? true : undefined} aria-describedby={`${id}-system-help${e.system ? ` ${id}-system-error` : ''}`}
								onChange={ev => c.setAdding({ system: (ev.target as HTMLSelectElement).value })}>
								<option value="">{'–'}</option>
								{choices.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
							</select>
							<p class="help muted" id={`${id}-system-help`}>{AUTH_WORDS.systemHelp}</p>
							{e.system && <p class="field-error" id={`${id}-system-error`}>{e.system}</p>}
						</div>}
					<div class="actions">
						<button type="submit" class="secondary" disabled={s.busy}>{AUTH_WORDS.add}</button>
					</div>
				</form>
				{s.changed && <p class="notice" data-state="warn" role="status">{c.fieldDiffers(form) ?? AUTH_WORDS.unsaved}</p>}
				{confirm.asking === 'stage' && asked.current && <ConfirmBox label={asked.current.label} strong={asked.current.strong} hint={confirm.hint} cancelRef={confirm.cancelRef}
					onCancel={confirm.cancel} confirm={asked.current.label} disabled={s.busy} onConfirm={ev => {
						const aq = asked.current;
						if (aq && confirm.accept(ev)) void c.save(form, page, aq.asked);
					}}>
					<p><strong>{asked.current.ask}</strong> {asked.current.detail}</p>
				</ConfirmBox>}
				<div class="actions">
					<button type="button" class="secondary" disabled={s.busy || !s.changed} onClick={() => (confirm.cancel(), c.undo())}>{AUTH_WORDS.undo}</button>
					<button type="button" disabled={s.busy || !s.changed} aria-expanded={q ? confirm.asking === 'stage' : undefined} onClick={stage}>{s.busy ? AUTH_WORDS.saving : AUTH_WORDS.save}</button>
				</div>
			</>}
			<Result result={s.result} />
		</section>
	);
}

// --- rpcd's logins

export function LoginsCard({ ubus, onExpired, canChange }: { ubus: Ubus; onExpired: () => void; canChange: boolean }) {
	const c = useController(() => new LoginsList(ubus), [ubus], { expired: onExpired });
	const { data, error, busy, result, draft, askLast } = useStore(c);
	const confirm = useConfirm<string>(); // asking: the login (section) to remove
	useEffect(() => void c.load(), [c]);

	const ask = (name: string) => (e: MouseEvent) => {
		if (confirm.asking !== name) c.clear();
		confirm.ask(name, e);
	};
	const remove = (e: MouseEvent, l: Login) => {
		if (confirm.accept(e)) void c.remove(l);
	};

	return (
		<section class="card">
			<h2>{LOGINS_TITLE()}</h2>
			<p class="muted">{LOGINS_NOTE()}</p>
			{error ? <p class="error" data-state="bad" role="alert">{error} <button class="link" onClick={() => void c.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p>
				: !data ? <Loading />
				: !data.logins.length ? <p class="muted" data-state="empty">{NO_LOGINS()}</p>
				: <ul class="items" aria-label={LOGINS_TITLE()}>
					{data.logins.map(l => {
						const q = removeLoginQuestion(l, data.logins);
						return (
							<li key={l.section}>
								<div class="item-head">
									<strong>{l.username || t('sewr.core.views.admin.no_username', '(no username)')}</strong>
									{canChange && <div class="item-actions">
										<button type="button" class="link" disabled={busy} onClick={() => c.edit(l)}>{LOGIN_WORDS.edit}</button>
										<button type="button" class="link" disabled={busy} aria-expanded={confirm.asking === l.section}
											aria-label={t('sewr.web.screens.admin-extras.remove_login', 'Remove login {username}', { username: l.username })} onClick={ask(l.section)}>{LOGIN_WORDS.remove}</button>
									</div>}
								</div>
								<span class="muted small">{loginSummary(l)}</span>
								{confirm.asking === l.section && <ConfirmBox label={q.label} strong={q.strong} hint={confirm.hint} cancelRef={confirm.cancelRef}
									onCancel={confirm.cancel} onConfirm={e => remove(e, l)} confirm={q.label}>
									<p><strong>{q.ask}</strong> {q.detail}</p>
								</ConfirmBox>}
								{draft?.section === l.section && <LoginForm c={c} />}
							</li>
						);
					})}
				</ul>}
			{canChange && data && !draft && <div class="actions"><button type="button" disabled={busy} onClick={() => c.add()}>{LOGIN_WORDS.add}</button></div>}
			{draft && !draft.section && <LoginForm c={c} />}
			{askLast && <ConfirmBox label={LAST_ADMIN_QUESTION.label} strong hint={false} cancelRef={{ current: null }} onCancel={c.cancel}
				onConfirm={() => void c.save(true)} confirm={LAST_ADMIN_QUESTION.label}>
				<p><strong>{LAST_ADMIN_QUESTION.ask}</strong> {LAST_ADMIN_QUESTION.detail}</p>
			</ConfirmBox>}
			<Result result={result} />
			{data && <details>
				<summary>{LOGIN_WORDS.groups} ({data.groups.length})</summary>
				<ul class="small disclosures">{data.groups.map(g => {
					const d = aclDescription(g.description);
					const line = <><span class="mono">{g.name}</span>{d.summary ? `: ${d.summary}` : ''}</>;
					return <li key={g.name}>{d.more ? <details><summary>{line}</summary><p>{d.more}</p></details> : line}</li>;
				})}</ul>
			</details>}
		</section>
	);
}

function LoginForm({ c }: { c: LoginsList }) {
	const id = useId();
	const { draft: d, data, busy } = useStore(c);
	if (!d || !data) return null;
	const e = c.errors();
	const text = (which: 'username' | 'password' | 'again' | 'read' | 'write', secret = false, help?: string, extra?: string) => (
		<div class="field">
			<label for={`${id}-${which}`}>{LOGIN_LABELS[which]}</label>
			<input id={`${id}-${which}`} type={(secret ? 'password' : 'text') as 'text'} spellcheck={false} autoCapitalize="off"
				autocomplete={secret ? 'new-password' : 'off'} value={d[which]} disabled={busy} aria-invalid={e[which] ? true : undefined}
				onInput={ev => c.change({ [which]: (ev.target as HTMLInputElement).value })} />
			{help && <p class="help muted">{help}</p>}
			{extra && <p class="help muted">{extra}</p>}
			{e[which] && <p class="field-error">{e[which]}</p>}
		</div>
	);
	const submit = (ev: SubmitEvent) => {
		ev.preventDefault();
		void c.save();
	};
	return (
		<form class="flow" onSubmit={submit} noValidate aria-label={d.section ? t('sewr.web.screens.admin-extras.edit_login', 'Edit login {username}', { username: d.username }) : LOGIN_WORDS.add}>
			{text('username')}
			<div class="field">
				<label for={`${id}-mode`}>{LOGIN_LABELS.mode}</label>
				<select id={`${id}-mode`} value={d.mode} disabled={busy} onChange={ev => c.change({ mode: (ev.target as HTMLSelectElement).value as PasswordMode })}>
					{modeChoices(!d.section).map(([m, label]) => <option key={m} value={m}>{label}</option>)}
				</select>
				<p class="help muted">{LOGIN_HELP.mode}</p>
			</div>
			{d.mode === 'system' && <div class="field">
				<label for={`${id}-user`}>{LOGIN_LABELS.user}</label>
				<select id={`${id}-user`} value={d.user} disabled={busy} onChange={ev => c.change({ user: (ev.target as HTMLSelectElement).value })}>
					{data.users.map(u => <option key={u} value={u}>{u}</option>)}
				</select>
				{e.user && <p class="field-error">{e.user}</p>}
			</div>}
			{d.mode === 'own' && <>{text('password', true)}{text('again', true)}</>}
			{text('read', false, LOGIN_HELP.read, grantsText(d.read, data.groups))}
			{text('write', false, LOGIN_HELP.write, grantsText(d.write, data.groups))}
			<div class="actions">
				<button type="button" class="secondary" disabled={busy} onClick={c.cancel}>{LOGIN_WORDS.cancel}</button>
				<button type="submit" disabled={busy}>{busy ? SAVING() : LOGIN_WORDS.save}</button>
			</div>
		</form>
	);
}


// --- a new certificate

export function NewCertificateCard({ ubus, onExpired, settings, canMake, canUpload }: {
	ubus: Ubus; onExpired: () => void; settings: SettingsForm<WebContext>; canMake: boolean; canUpload: boolean;
}) {
	const id = useId();
	const c = useController(() => new CertificateActions(ubus), [ubus], { expired: onExpired });
	const { cert, key, busy, result } = useStore(c);
	if (!settings.view.loaded || settings.view.stale) return null;
	const e = c.errors();
	const read = (set: (s: string) => void) => async (ev: Event) => {
		const f = (ev.target as HTMLInputElement).files?.[0];
		if (f) set(await f.text());
	};
	const upload = (ev: SubmitEvent) => {
		ev.preventDefault();
		void c.upload(settings.form);
	};
	const area = (which: 'cert' | 'key', value: string, set: (s: string) => void) => (
		<div class="field">
			<label for={`${id}-${which}`}>{NEW_CERT_WORDS[which]}</label>
			<input type="file" aria-label={t('sewr.core.common.label_a_file', '{label}: a file', { label: NEW_CERT_WORDS[which] })} accept=".pem,.crt,.cer,.key" disabled={busy} onChange={read(set)} />
			<textarea id={`${id}-${which}`} rows={4} spellcheck={false} autoCapitalize="off" autocomplete="off" value={value} disabled={busy}
				aria-invalid={e[which] ? true : undefined} onInput={ev => set((ev.target as HTMLTextAreaElement).value)} />
			<p class="help muted">{which === 'cert' ? NEW_CERT_WORDS.certHelp : NEW_CERT_WORDS.keyHelp}</p>
			{e[which] && <p class="field-error">{e[which]}</p>}
		</div>
	);
	return (
		<section class="card">
			<h2>{NEW_CERT_TITLE()}</h2>
			{NEW_CERT_NOTE() && <p class="muted">{NEW_CERT_NOTE()}</p>}
			{canMake && <div class="actions">
				<button type="button" disabled={busy} onClick={() => void c.make(settings.form)}>{busy ? NEW_CERT_WORDS.making : NEW_CERT_WORDS.make}</button>
			</div>}
			{canUpload && <form class="flow" onSubmit={upload} noValidate>
				{area('cert', cert, c.setCert)}
				{area('key', key, c.setKey)}
				<div class="actions">
					<button type="submit" disabled={busy}>{busy ? NEW_CERT_WORDS.uploading : NEW_CERT_WORDS.upload}</button>
				</div>
			</form>}
			<Result result={result} />
		</section>
	);
}
