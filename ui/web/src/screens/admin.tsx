// Administration: the root password, other users' passwords and the SSH
// keys (dropbear's, and OpenSSH's where it's installed: changed at once,
// through the sewr-system plugin), the SSH server and web server settings
// (two forms of their own configs, staged and applied like any other; the
// web server's over three tabs, by its sections), the web server's
// certificate (and a new one made or uploaded), its HTTP authentication
// and rpcd's logins (admin-extras.tsx). What it says and does beyond the
// forms (what's typed too, and what's asked first) is core's
// (views/admin.ts), as in the terminal.

import {
	ADMIN_TABS, adminAccess, adminTabSections, adminError, type AdminTab, type AuthorizedKey, type AuthorizedKeys, AuthorizedKeysList, authConfigOf, CERT_TITLE, certErrorText, certificateView,
	isSessionGone, KEY_HELP, KEY_LABEL, KEY_PLACEHOLDER, KEY_WORDS, keyOptionsText, keysLoadErrorText, keysNote, keysTitle, keyTypeLabel, loadCertificate,
	NO_COMMENT, noKeysText, OPTIONS_WORDS, optionsOfKeyText, opensshKeysOffered, otherKeyLinesText, PASSWORD_LABELS, PASSWORD_NOTE, PASSWORD_TITLE, PasswordChange, reloadSshOnKeys, removeKeyQuestion,
	SAVING, type SettingsForm, sshSettings, type SshServer, type WebCertificate, type WebContext, webSettingsFor, WebAuthEditor,
	pageTitle,
} from '@sewr/core';
import { Fragment } from 'preact';
import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { ConfirmBox, useConfirm } from '../confirm.tsx';
import type { ScreenProps } from '../pages.ts';
import { Loading, PagePending } from '../parts.tsx';
import { useController, useStore } from '../hooks.ts';
import { useAccess, useFormReports } from '../screen-hooks.ts';
import { SettingsFormView, useSettingsForm } from '../settings.tsx';
import { useTabs } from '../tabs.tsx';
import { AuthCard, KeyOptionsEditor, LoginsCard, NewCertificateCard, useFormFocus, useKeepFocus, UsersCard } from './admin-extras.tsx';
import { t } from '@sewr/core';

const CHECKS = Object.values(adminAccess);
const WEB_TABS: AdminTab[] = ['web', 'content', 'limits'];

export default function AdminScreen(props: ScreenProps) {
	const { known, answers, may } = useAccess(props.ubus, CHECKS, props.onExpired);
	// several forms and editors on one page: the shell hears one "editing" and one risk
	const reports = useFormReports(props);
	const part = (key: string): ScreenProps => ({ ...props, ...reports.part(key) });

	const keys = useController(() => new AuthorizedKeysList(props.ubus), [props.ubus], { expired: props.onExpired });
	const keyState = useStore(keys);
	useEffect(() => {
		if (may(adminAccess.keys)) void keys.load();
	}, [answers]);

	const on: Record<AdminTab, boolean> = {
		password: may(adminAccess.password) || may(adminAccess.users), logins: may(adminAccess.logins), ssh: true,
		web: may(adminAccess.webRead), content: may(adminAccess.webRead), limits: may(adminAccess.webRead),
	};
	const tabs = ADMIN_TABS.filter(tv => on[tv.id]);
	const { panel, bar } = useTabs('/admin', known ? tabs : [], t('sewr.core.pages.title.administration', 'Administration'));

	if (!known) return <PagePending title={pageTitle('/admin')} />;
	// the tabs not shown stay mounted (hidden): a form's edits last across them
	return (
		<main class="page">
			{bar}
			{on.password && <div {...panel('password')}>
				{may(adminAccess.password) && <PasswordCard {...props} />}
				{may(adminAccess.users) && <UsersCard ubus={props.ubus} onExpired={props.onExpired} onEditing={reports.part('users').onEditing}
					canSet={may(adminAccess.userPassword)} canLock={may(adminAccess.lockUser)} />}
			</div>}
			{may(adminAccess.logins) && <div {...panel('logins')}><LoginsCard ubus={props.ubus} onExpired={props.onExpired} canChange={may(adminAccess.setLogin, adminAccess.removeLogin)} /></div>}
			<div {...panel('ssh')}>
				{may(adminAccess.keys) && <KeysCard list={keys} canAdd={may(adminAccess.addKey)} canRemove={may(adminAccess.removeKey)} canOptions={may(adminAccess.keyOptions)} />}
				{may(adminAccess.keys) && opensshKeysOffered(keyState.keys) && <OpensshKeys {...props} canAdd={may(adminAccess.addKey)} canRemove={may(adminAccess.removeKey)} canOptions={may(adminAccess.keyOptions)} />}
				<SshServer {...part('ssh')} keys={keyState.keys} />
			</div>
			{may(adminAccess.webRead) && <WebServer {...part('web')} onAuthEditing={reports.part('auth').onEditing} panel={panel} writable={props.writable && may(adminAccess.webWrite)}
				cert={may(adminAccess.cert)} canMake={may(adminAccess.certPaths)} canUpload={may(adminAccess.uploadCert)}
				auth={may(adminAccess.webAuth)} canWriteAuth={may(adminAccess.writeWebAuth)} users={may(adminAccess.users)} />}
		</main>
	);
}

// --- the root password

function PasswordCard({ ubus, onExpired }: ScreenProps) {
	const id = useId();
	const [show, setShow] = useState(false);
	const change = useController(() => new PasswordChange(ubus), [ubus], { expired: onExpired });
	const { password, again, busy, result } = useStore(change);
	const shown = change.errors();

	const submit = async (e: SubmitEvent) => {
		e.preventDefault();
		if (await change.submit()) setShow(false);
	};
	const input = (which: 'password' | 'again', value: string, set: (v: string) => void) => (
		<div class="field">
			<label for={`${id}-${which}`}>{PASSWORD_LABELS[which]}</label>
			<input id={`${id}-${which}`} type={(show ? 'text' : 'password') as 'text'} autocomplete="new-password" spellcheck={false} autoCapitalize="off"
				value={value} disabled={busy} aria-invalid={shown[which] ? true : undefined}
				aria-describedby={shown[which] ? `${id}-${which}-error` : undefined}
				onInput={e => set((e.target as HTMLInputElement).value)} />
			{shown[which] && <p class="field-error" id={`${id}-${which}-error`}>{shown[which]}</p>}
		</div>
	);
	return (
		<section class="card">
			<h2>{PASSWORD_TITLE()}</h2>
			<p class="muted">{PASSWORD_NOTE[0]}<strong>{PASSWORD_NOTE[1]}</strong>{PASSWORD_NOTE[2]}</p>
			<form class="flow" onSubmit={submit} noValidate>
				{/* for password managers: whose password this is */}
				<input type="text" name="username" autocomplete="username" value="root" readOnly hidden />
				{input('password', password, change.setPassword)}
				{input('again', again, change.setAgain)}
				<div class="field field-flag">
					<label><input type="checkbox" checked={show} onChange={e => setShow((e.target as HTMLInputElement).checked)} /> {PASSWORD_LABELS.show}</label>
				</div>
				<div class="actions">
					<button type="submit" disabled={busy}>{busy ? PASSWORD_LABELS.setting : PASSWORD_LABELS.set}</button>
				</div>
			</form>
			{result && <p class={result.ok ? 'muted' : 'error'} data-state={result.ok ? 'ok' : 'bad'} role={result.ok ? 'status' : 'alert'}>{result.text}</p>}
		</section>
	);
}

// --- SSH keys: dropbear's, and OpenSSH's where it's installed

function OpensshKeys({ ubus, onExpired, ...can }: ScreenProps & { canAdd: boolean; canRemove: boolean; canOptions: boolean }) {
	const c = useController(() => new AuthorizedKeysList(ubus, undefined, 'openssh'), [ubus], { expired: onExpired });
	useEffect(() => void c.load(), [c]);
	return <KeysCard list={c} {...can} />;
}

function KeysCard({ list: c, canAdd, canRemove, canOptions }: { list: AuthorizedKeysList; canAdd: boolean; canRemove: boolean; canOptions: boolean }) {
	const id = useId();
	const card = useRef<HTMLElement>(null);
	const { keys, error, busy, result, text, options } = useStore(c);
	const confirm = useConfirm<string>(); // asking: the key (base64) to remove
	const asking = confirm.asking;
	const draft = c.draft();
	const server: SshServer = c.server;
	const first = useRef<HTMLInputElement>(null);
	useFormFocus(options?.key, busy, first, key => card.current?.querySelector<HTMLElement>(`button[data-key="${CSS.escape(key)}"][aria-expanded]`));
	useKeepFocus(busy, card);

	const add = (e: SubmitEvent) => {
		e.preventDefault();
		void c.add();
	};
	const ask = (key: string) => (e: MouseEvent) => {
		if (asking !== key) c.clear();
		confirm.ask(key, e);
	};
	// the question as shown: its yes removes that key only, as it was asked
	const remove = (e: MouseEvent, k: AuthorizedKey, asked: ReturnType<typeof removeKeyQuestion>['asked']) => {
		if (confirm.accept(e)) void c.remove(k, asked);
	};

	const list = keys?.keys ?? [];
	const other = keys && otherKeyLinesText(keys);
	const title = keysTitle(server);
	return (
		<section class="card" ref={card}>
			<h2>{title}</h2>
			<p class="muted">{keysNote(server)}</p>
			{error ? <p class="error" data-state="bad" role="alert">{keysLoadErrorText(error)} <button class="link" onClick={() => void c.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p>
				: !keys ? <Loading />
				: !list.length ? <p class="muted" data-state="empty">{noKeysText(server)}</p>
				: <ul class="items" aria-label={title}>
					{list.map(k => {
						const q = removeKeyQuestion(k, keys);
						const name = k.comment || k.fingerprint;
						return (
							<li key={`${k.line}-${k.key}`}>
								<div class="item-head">
									<strong>{k.comment || <span class="muted" data-state="empty">{NO_COMMENT()}</span>}</strong>
									<span class="muted">{keyTypeLabel(k)}</span>
									{(canRemove || canOptions) && <div class="item-actions">
										{canOptions && <button type="button" class="link" data-key={k.key} disabled={busy} aria-expanded={options?.key === k.key}
											aria-label={optionsOfKeyText(name)} onClick={() => (options?.key === k.key ? c.closeOptions() : c.editOptions(k))}>{OPTIONS_WORDS.edit}</button>}
										{canRemove && <button type="button" class="link" disabled={busy} aria-expanded={asking === k.key}
											aria-label={t('sewr.web.screens.admin.remove_key_button', 'Remove key {key}', { key: name })} onClick={ask(k.key)}>{KEY_WORDS.remove}</button>}
									</div>}
								</div>
								<span class="mono small">{k.fingerprint}</span>
								{k.options && <span class="muted small">{keyOptionsText(k.options, server)}</span>}
								{options?.key === k.key && <KeyOptionsEditor list={c} first={first} />}
								{asking === k.key && <ConfirmBox label={t('sewr.web.screens.admin.remove_key', 'Remove key {key}', { key: name })} strong={q.strong} hint={confirm.hint}
									cancelRef={confirm.cancelRef} onCancel={confirm.cancel} onConfirm={e => remove(e, k, q.asked)} confirm={q.label} disabled={busy}>
									<p><strong>{q.ask}</strong> {q.detail}</p>
								</ConfirmBox>}
							</li>
						);
					})}
				</ul>}
			{other && <p class="muted small">{other}</p>}
			{canAdd && <form class="flow" onSubmit={add} noValidate>
				<div class="field">
					<label for={`${id}-key`}>{KEY_LABEL()}</label>
					<textarea id={`${id}-key`} rows={3} spellcheck={false} autoCapitalize="off" autocomplete="off" value={text} disabled={busy}
						placeholder={KEY_PLACEHOLDER()}
						aria-invalid={draft.error ? true : undefined} aria-describedby={`${id}-key-help${draft.error ? ` ${id}-key-error` : ''}`}
						onInput={e => c.setText((e.target as HTMLTextAreaElement).value)} onBlur={c.leave} />
					<p class="help muted" id={`${id}-key-help`}>{KEY_HELP()}</p>
					{draft.error && <p class="field-error" id={`${id}-key-error`}>{draft.error}</p>}
					{draft.preview && <p class="help muted">{draft.preview}</p>}
				</div>
				<div class="actions">
					<button type="submit" disabled={busy}>{busy ? SAVING() : KEY_WORDS.add}</button>
				</div>
			</form>}
			{result && <p class={result.ok ? 'muted' : 'error'} data-state={result.ok ? 'ok' : 'bad'} role={result.ok ? 'status' : 'alert'}>{result.text}</p>}
		</section>
	);
}

// --- the SSH and web servers

function SshServer({ keys, ...props }: ScreenProps & { keys?: AuthorizedKeys }) {
	const settings = useSettingsForm(sshSettings, props);
	// the hint about locking root out counts the keys as they are now
	useEffect(() => {
		reloadSshOnKeys(settings, keys);
	}, [keys]);
	return <SettingsFormView settings={settings} writable={props.writable} elsewhere={props.editingElsewhere} deciding={!props.lockKnown} />;
}

// The web server's form over its three tabs (each its sections, one Save
// for all: as the Firewall's), with the certificate's cards on the first
// and HTTP authentication under what it serves (its file is set there).
function WebServer({ cert, canMake, canUpload, auth, canWriteAuth, users, panel, onAuthEditing, ...props }: ScreenProps & {
	cert: boolean; canMake: boolean; canUpload: boolean; auth: boolean; canWriteAuth: boolean; users: boolean; onAuthEditing: (editing: boolean) => void;
	panel: (id: AdminTab) => Record<string, unknown>;
}) {
	const settings = useSettingsForm(webSettingsFor(props.client), props);
	const view = (id: AdminTab) => <SettingsFormView settings={settings} writable={props.writable} elsewhere={props.editingElsewhere} deciding={!props.lockKnown} only={adminTabSections(id)} />;
	return <>
		<div {...panel(WEB_TABS[0])}>
			{view('web')}
			{cert && <Certificate {...props} />}
			{props.writable && (canMake || canUpload) && <NewCertificateCard ubus={props.ubus} onExpired={props.onExpired} settings={settings} canMake={canMake} canUpload={canUpload} />}
		</div>
		<div {...panel(WEB_TABS[1])}>
			{view('content')}
			{auth && <WebAuth {...props} client={props.client} settings={settings} canWrite={props.writable && canWriteAuth} users={users} onEditing={onAuthEditing} />}
		</div>
		<div {...panel(WEB_TABS[2])}>{view('limits')}</div>
	</>;
}

// the form's file field followed once it has stayed the same this long (not each key)
const FIELD_SETTLES_MS = 800;

// HTTP authentication: read from the file the form has, again once that
// field settles on another (rows changed here are kept: core's follow)
function WebAuth({ ubus, onExpired, settings, canWrite, users, onEditing, client }: Pick<ScreenProps, 'ubus' | 'onExpired' | 'client'> & {
	settings: SettingsForm<WebContext>; canWrite: boolean; users: boolean; onEditing: (editing: boolean) => void;
}) {
	const c = useController(() => new WebAuthEditor(ubus), [ubus], { expired: onExpired });
	const s = useStore(c);
	// (not from a cached copy of the form: its own read first)
	const ready = settings.view.loaded && !settings.view.stale;
	const path = ready ? authConfigOf(settings.form) : undefined;
	const read = useRef(false);
	useEffect(() => {
		if (path === undefined) return;
		if (!read.current) {
			read.current = true;
			return void c.load(settings.form, users);
		}
		const t = setTimeout(() => c.follow(settings.form), FIELD_SETTLES_MS);
		return () => clearTimeout(t);
	}, [path, s.changed, s.busy]);
	const editing = c.editing();
	useEffect(() => onEditing(editing), [editing]);
	useEffect(() => () => onEditing(false), []);
	if (!ready) return null;
	return <AuthCard c={c} s={s} form={settings.form} canWrite={canWrite} client={client} />;
}

function Certificate({ ubus, onExpired }: ScreenProps) {
	const [c, setC] = useState<WebCertificate>();
	const [error, setError] = useState<string>();
	useEffect(() => {
		loadCertificate(ubus).then(setC, e => (isSessionGone(e) ? onExpired() : setError(adminError(e))));
	}, [ubus]);
	if (error) return <section class="card"><h2>{CERT_TITLE()}</h2><p class="muted">{certErrorText(error)}</p></section>;
	if (!c) return null;
	const v = certificateView(c);
	return (
		<section class="card">
			<h2>{CERT_TITLE()}</h2>
			{'text' in v ? <p class="muted">{v.text}</p>
				: <dl class="facts">
					{v.facts.map(([label, value, fact]) => <Fragment key={fact}>
						<dt>{label}</dt>
						<dd class={fact === 'file' ? 'mono' : undefined}>{value}
							{fact === 'valid' && v.left && <span class={v.left.bad ? 'error' : 'notice'} data-state={v.left.bad ? 'bad' : 'warn'}> · {v.left.text}</span>}</dd>
					</Fragment>)}
				</dl>}
		</section>
	);
}
