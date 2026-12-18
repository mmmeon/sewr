// Administration: the SSH server's form (dropbear), with what the page
// does besides as lines of the form (form.tsx's head and tail): before
// it, the root password (two masked fields, Set password: at once, not
// staged), other users' passwords (a row each, asked first) and the SSH
// keys, dropbear's and OpenSSH's where it's installed (each a line, Enter
// removes it, asked first; a pasted line adds one, at once); after it,
// the web server's form over three tabs (uhttpd: saved with s along with
// the SSH server's), the HTTPS certificate and HTTP authentication;
// rpcd's logins first, a key's options under it and a new certificate
// after the web server (admin-extras.tsx). Core's words and controllers (views/admin.ts: what's
// typed too, so Set and Add take it as it is when pressed), as on the web.

import {
	ADMIN_TABS, adminAccess, adminTabSections, adminError, adminTabOf, tabInfos, type AdminTab, authConfigOf, AuthorizedKeysList, CertificateActions, LAST_ADMIN_QUESTION, LoginsList, type WebContext, CERT_TITLE, certErrorText,
	certificateView, loadCertificate, opensshKeysOffered, PASSWORD_LABELS, PASSWORD_NOTE, PASSWORD_TITLE, PasswordChange, reloadSshOnKeys, type SettingsForm, sshSettings, SystemUsersList,
	WebAuthEditor, webSettingsFor,
} from '@sewr/core';
import { useEffect, useRef } from 'react';

// the web server's file field followed once it has stayed the same this long
const FIELD_SETTLES_MS = 800;
import { type FormLine, SettingsFormView, useFormReload } from './form.tsx';
import { useAccess, useController, useFormReports, usePageLoad, useReloadWhenLive, useSettingsForm, useStore } from './hooks.ts';
import { Columns } from './items.tsx';
import { askAbout, useKeys, useTakeBack } from './keys.ts';
import { Status, type ViewProps } from './parts.tsx';
import { usePageTabs } from './tabs.tsx';
import { authAskedHolds, authLines, keyAskedHolds, keysLines, loginLines, newCertLines, userAskedHolds, userLines } from './admin-extras.tsx';
import { SEP } from './glyphs.ts';

const CHECKS = Object.values(adminAccess);

type May = (...c: typeof CHECKS) => boolean;
type Reports = ReturnType<typeof useFormReports>;

export function AdminView(props: ViewProps) {
	const { known, may } = useAccess(props.ubus, CHECKS, props.onExpired);
	if (!known) return <Status data={undefined} />;
	// uhttpd's form only where the session may read it (its load would end the session otherwise)
	return may(adminAccess.webRead) ? <WithWeb {...props} may={may} /> : <WithoutWeb {...props} may={may} />;
}

function WithWeb(props: ViewProps & { may: May }) {
	const reports = useFormReports(props);
	const web = useSettingsForm(webSettingsFor(props.client), { ...props, ...reports.part('web'), writable: props.writable && props.may(adminAccess.webWrite) });
	useFormReload(web);
	return <Admin {...props} reports={reports} web={web} />;
}

function WithoutWeb(props: ViewProps & { may: May }) {
	return <Admin {...props} reports={useFormReports(props)} />;
}

function Admin(props: ViewProps & { may: May; reports: Reports; web?: SettingsForm<WebContext> }) {
	const { ubus, onExpired, may, web, reports } = props;
	const ssh = useSettingsForm(sshSettings, { ...props, ...reports.part('ssh') });
	useFormReload(ssh);
	const { ask } = useKeys();

	const change = useController(() => new PasswordChange(ubus), [ubus], { expired: onExpired });
	const pw = useStore(change);

	// other users' passwords
	const users = useController(() => new SystemUsersList(ubus), [ubus], { expired: onExpired });
	const us = useStore(users);
	const mayUsers = may(adminAccess.users);
	useEffect(() => {
		if (mayUsers) void users.load();
	}, [users]);
	const usersEditing = !!us.editing && !!(us.editing.password || us.editing.again);
	useEffect(() => reports.part('users').onEditing(usersEditing), [usersEditing]);

	// the keys, dropbear's and OpenSSH's where it's installed (and the SSH
	// form's hint about locking root out counts dropbear's as they are now)
	const keys = useController(() => new AuthorizedKeysList(ubus), [ubus], { expired: onExpired });
	const k = useStore(keys);
	const mayKeys = may(adminAccess.keys);
	useEffect(() => {
		if (mayKeys) void keys.load();
	}, [keys]);
	useReloadWhenLive(() => mayKeys && !keys.state.keys && !keys.state.error, () => void keys.load());
	useEffect(() => {
		reloadSshOnKeys(ssh, k.keys);
	}, [k.keys]);
	const openssh = useController(() => new AuthorizedKeysList(ubus, undefined, 'openssh'), [ubus], { expired: onExpired });
	const ok = useStore(openssh);
	const withOpenssh = mayKeys && opensshKeysOffered(k.keys);
	useEffect(() => {
		if (withOpenssh) void openssh.load();
	}, [withOpenssh]);

	// HTTP authentication: read from the file the web server's form has,
	// again once that field settles on another (as on the web: not each
	// key; rows changed here are kept, core's follow)
	const auth = useController(() => new WebAuthEditor(ubus), [ubus], { expired: onExpired });
	const as = useStore(auth);
	const mayAuth = !!web && may(adminAccess.webAuth);
	const authPath = web?.view.loaded && !web.view.stale ? authConfigOf(web.form) : undefined;
	const authRead = useRef(false);
	useEffect(() => {
		if (!mayAuth || authPath === undefined || !web) return;
		if (!authRead.current) {
			authRead.current = true;
			return void auth.load(web.form, mayUsers);
		}
		const tv = setTimeout(() => auth.follow(web.form), FIELD_SETTLES_MS);
		return () => clearTimeout(tv);
	}, [authPath, mayAuth, as.changed, as.busy]);
	const authEditing = auth.editing();
	useEffect(() => reports.part('auth').onEditing(authEditing), [authEditing]);

	// what's asked about a row or a button, taken back once it no longer holds
	const askRow = useTakeBack(ask, key => key.startsWith('rm:openssh:') ? keyAskedHolds(key, openssh, ok)
		: key.startsWith('rm:') ? keyAskedHolds(key, keys, k) : key.startsWith('stage:') ? authAskedHolds(key, auth, props.client) : userAskedHolds(key, us));

	// rpcd's logins
	const logins = useController(() => new LoginsList(ubus), [ubus], { expired: onExpired });
	const ls = useStore(logins);
	const mayLogins = may(adminAccess.logins);
	useEffect(() => {
		if (mayLogins) void logins.load();
	}, [logins]);
	useEffect(() => {
		if (ls.askLast) askAbout(ask, LAST_ADMIN_QUESTION, () => void logins.save(true));
	}, [ls.askLast]);

	// a new certificate, into the web server's form
	const certs = useController(() => new CertificateActions(ubus), [ubus], { expired: onExpired });
	const cs = useStore(certs);

	const cert = usePageLoad(() => loadCertificate(ubus), adminError, onExpired, [ubus], may(adminAccess.cert));

	// the tabs, as on the web: the others' lines left out, their forms kept (saved with s)
	const on: Record<AdminTab, boolean> = { password: may(adminAccess.password) || mayUsers, logins: mayLogins, ssh: true, web: !!web, content: !!web, limits: !!web };
	const shownTabs = ADMIN_TABS.filter(tv => on[tv.id]);
	const { tab, line, keys: tabKeys } = usePageTabs(props, tabInfos(shownTabs, adminTabOf).map((ti, i) => ({ ...ti, configs: 'configs' in shownTabs[i] ? [...shownTabs[i].configs] : undefined })));
	const pwLines: FormLine[] = [];
	if (may(adminAccess.password)) {
		const errors = change.errors();
		pwLines.push(
			{ key: 'pw-h', heading: PASSWORD_TITLE() },
			{ key: 'pw-note', note: { text: PASSWORD_NOTE.join(''), dim: true } },
			{
				key: 'pw-password', field: {
					field: { option: 'password', label: PASSWORD_LABELS.password, type: 'text', secret: true, raw: true },
					value: pw.password, set: v => change.setPassword(String(v)), error: errors.password, busy: pw.busy,
				},
			},
			{
				key: 'pw-again', field: {
					field: { option: 'again', label: PASSWORD_LABELS.again, type: 'text', secret: true, raw: true },
					value: pw.again, set: v => change.setAgain(String(v)), error: errors.again, busy: pw.busy, submit: () => void change.submit(),
				},
			},
			{ key: 'pw-set', action: { label: pw.busy ? PASSWORD_LABELS.setting : PASSWORD_LABELS.set, disabled: pw.busy, run: () => void change.submit() } },
		);
		if (pw.result) pwLines.push({ key: 'pw-result', note: { text: pw.result.text, color: pw.result.ok ? undefined : 'red', dim: pw.result.ok } });
	}
	if (mayUsers) pwLines.push(...userLines(users, us, { set: may(adminAccess.userPassword), lock: may(adminAccess.lockUser) }, askRow));
	const can = { remove: may(adminAccess.removeKey), options: may(adminAccess.keyOptions), add: may(adminAccess.addKey) };
	const keyLines: FormLine[] = mayKeys ? [...keysLines(keys, k, can, askRow), ...(withOpenssh ? keysLines(openssh, ok, can, askRow) : [])] : [];

	// rpcd's logins
	const loginsLines: FormLine[] = mayLogins ? loginLines(logins, ls, ask, may(adminAccess.setLogin, adminAccess.removeLogin), props.width) : [];

	// the web server's form over its three tabs (each its sections), with
	// the certificate's lines on the first and HTTP authentication under
	// what it serves
	const tail: FormLine[] = [];
	if (web) {
		const writable = props.writable && may(adminAccess.webWrite);
		const part = (id: AdminTab): FormLine => ({ key: `web-${id}`, form: web, writable, sections: adminTabSections(id), hidden: tab !== id });
		tail.push(part('web'), part('content'), part('limits'));
		if (tab === 'web' && writable) tail.push(...newCertLines(certs, cs, web, may(adminAccess.certPaths), may(adminAccess.uploadCert)));
		if (tab === 'content' && mayAuth) tail.push(...authLines(auth, as, web.form, writable && may(adminAccess.writeWebAuth), askRow, props.client));
	}
	if ((tab === 'web' || !web) && (cert.data || cert.error)) {
		tail.push({ key: 'cert-h', heading: CERT_TITLE() });
		if (cert.error) tail.push({ key: 'cert-error', note: { text: certErrorText(cert.error), dim: true } });
		else if (cert.data) {
			const c = certificateView(cert.data);
			if ('text' in c) tail.push({ key: 'cert-text', note: { text: c.text, dim: true } });
			else tail.push(...c.facts.map(([label, value, fact]): FormLine => ({
				key: `cert-${fact}`,
				node: () => (
					<Columns cells={[
						{ text: '', width: 2 }, { text: label, width: 11, dim: true }, { text: value },
						...(fact === 'valid' && c.left ? [{ text: `${SEP}${c.left.text}`, color: c.left.bad ? 'red' : 'yellow' }] : []),
					]} />
				),
			})));
		}
	}
	const top: FormLine[] = [
		...(line ? [{ key: 'tabs', node: () => line }] : []),
		...(tab === 'password' ? pwLines : tab === 'logins' ? loginsLines : tab === 'ssh' ? keyLines : []),
	];

	return <SettingsFormView target={props.query} settings={ssh} writable={props.writable} width={props.width} height={props.height}
		page={{ head: top, tail, hidden: tab !== 'ssh', keys: tabKeys }} />;
}
