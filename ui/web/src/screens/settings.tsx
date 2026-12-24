// The sewr settings page: this client's own choices, not the router's
// settings (those are under System). Where the router keeps the login's
// preferences (core's AccountPrefsStore, sewr prefs), the notices' kinds
// and dismissals and the kinds of aside shown (Extra text) are the
// account's, followed by the web and the terminal alike, and the colour
// scheme and look have the account's default, which a browser without a
// choice of its own follows. On a router that keeps
// none, the notices' kinds last until the tab is closed (nothing of them
// kept in the browser), and the appearance is this browser's, for this
// router's address (each router serves its own web UI, and a browser
// keeps each address's storage apart). The search's recent pages are
// always this browser's. How the menu is (settings-menu.tsx) is the
// account's too, else this browser's. One of the router's own is here too: whether
// sewr watches the configs for changes outside its Apply (the Overview
// lists them once it does), and whether it checks for new firmware each
// day (sewr-app-owut's setting, LuCI's too, which its notice asks once),
// each where the session may ask.

import { accountAsides, type AccountPrefsStore, allowed as mayCall, ASIDE_SETTING_WORDS as AW, ASIDE_SETTINGS, type AsideKinds, changeFirmwareCheck, driftAccess, FIRMWARE_CHECK_WORDS, firmwareCheckSetting, firmwareError, inFlight, loadOwutStatus, NOTICE_KINDS, NOTICE_SETTING_WORDS as W, owutAccess, protect, SEWR_SETTINGS_TABS, t, THEME_PREFS, type ThemePref, UPDATE_NOTICE_IDS } from '@sewr/core';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { DriftWatch } from '../drift.tsx';
import { useLoad, useStore } from '../hooks.ts';
import type { ScreenProps } from '../pages.ts';
import { useTabs } from '../tabs.tsx';
import { recentSearches } from '../storage.ts';
import { localAsides } from '../asides.ts';
import { MenuCard } from './settings-menu.tsx';
import { type Appearance, followDefault, setLook, setScheme, useAppearance } from '../theme.tsx';

const schemeLabel = (s: ThemePref) => THEME_PREFS.find(([v]) => v === s)?.[1] ?? s;
const lookLabel = (a: Appearance, name: string | undefined) =>
	(name === '' ? PLAIN() : a.styles.find(s => s.name === name)?.label ?? a.styles[0]?.label ?? PLAIN());
const PLAIN = () => t('sewr.web.screens.settings.plain_look', 'none (plain)');

export default function SettingsScreen({ ubus, onExpired, ext, changes, notices, prefs, pages = [] }: Pick<ScreenProps, 'ubus' | 'onExpired' | 'ext' | 'changes' | 'notices' | 'prefs' | 'pages'>) {
	// what storage holds, read again on each change (here or in another tab)
	const [, render] = useState(0);
	const again = () => render(n => n + 1);
	useEffect(() => {
		const seen = (e: StorageEvent) => (e.key === null || e.key.startsWith('sewr.')) && again();
		addEventListener('storage', seen);
		return () => removeEventListener('storage', seen);
	}, []);
	useStore(notices);
	const waiting = inFlight(useStore(changes).apply);
	const drift = mayCall(ext.access, [driftAccess.read]) === true;
	const owut = mayCall(ext.access, [owutAccess.status]) === true;
	const tabs = SEWR_SETTINGS_TABS.filter(tv => tv.id !== 'router' || drift || owut);
	const { panel, bar } = useTabs('/settings', tabs, t('sewr.core.pages.title.sewr_settings', 'sewr'));
	return (
		<main class="page">
			{bar}
			<div {...panel('appearance')}><AppearanceCard prefs={prefs} /></div>
			<div {...panel('menu')}>{prefs ? <Account prefs={prefs}>{a => <MenuCard account={a} pages={pages} />}</Account> : <MenuCard pages={pages} />}</div>
			<div {...panel('text')}>{prefs ? <Account prefs={prefs}>{a => <AsidesCard account={a} again={again} />}</Account> : <AsidesCard again={again} />}</div>
			<div {...panel('notices')}>{prefs ? <Account prefs={prefs}>{a => <NoticesCard notices={notices} account={a} again={again} />}</Account>
				: <NoticesCard notices={notices} again={again} />}</div>
			{(drift || owut) && <div {...panel('router')}>
				{drift && <DriftWatch ubus={ubus} onExpired={onExpired} maySee={mayCall(ext.access, [driftAccess.seen]) === true} waiting={waiting} />}
				{owut && <FirmwareCheckCard ubus={ubus} onExpired={onExpired} notices={notices} mayChange={mayCall(ext.access, [owutAccess.setCheck]) === true} />}
			</div>}
			<div {...panel('search')}><section class="card">
				<h2>{t('sewr.core.page-tabs.search', 'Search')}</h2>
				{(() => {
					const recent = recentSearches.get()?.length ?? 0;
					return <>
						<p>{recent ? protect('state', t('sewr.web.screens.settings.page_opened_from_the_search', '{count, plural, one {# page opened from the search, listed first when it opens (in this browser).} other {# pages opened from the search, listed first when it opens (in this browser).}}', { count: recent })) : protect('state', t('sewr.web.screens.settings.no_pages_opened_from_the', 'No pages opened from the search yet.'))}</p>
						{recent > 0 && <div class="actions"><button type="button" onClick={() => {
							recentSearches.set(undefined);
							again();
						}}>{t('sewr.web.screens.settings.clear', 'Clear')}</button></div>}
					</>;
				})()}
			</section></div>
		</main>
	);
}

// the account's record, while the router keeps it (else none)
function Account({ prefs, children }: { prefs: AccountPrefsStore; children: (a: AccountPrefsStore | undefined) => ComponentChildren }) {
	const s = useStore(prefs);
	return <>{children(s.status === 'ok' ? prefs : undefined)}</>;
}

function AppearanceCard({ prefs }: { prefs?: AccountPrefsStore }) {
	const a = useAppearance();
	return (
		<section class="card">
			<h2>{t('sewr.core.page-tabs.appearance', 'Appearance')}</h2>
			<fieldset class="fields">
				<div class="field">
					<label for="appearance-scheme">{t('sewr.web.screens.settings.colour_scheme', 'Colour scheme')}</label>
					<select id="appearance-scheme" value={a.scheme} aria-describedby="appearance-scheme-help" onChange={e => setScheme((e.target as HTMLSelectElement).value as ThemePref)}>
						{THEME_PREFS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
					</select>
					<p class="help" id="appearance-scheme-help" data-aside="explain">{t('sewr.web.screens.settings.explain.auto_follows_this_device_s', 'Auto follows this device\'s setting.')}</p>
				</div>
				{a.styles.length > 0 ? <div class="field">
					<label for="appearance-look">{t('sewr.web.screens.settings.look', 'Look')}</label>
					<select id="appearance-look" value={a.look} aria-describedby="appearance-look-help" onChange={e => setLook((e.target as HTMLSelectElement).value)}>
						{a.styles.map(s => <option key={s.name} value={s.name}>{s.label}</option>)}
						<option value="">{t('sewr.web.screens.settings.none_plain', 'None (plain)')}</option>
					</select>
					<p class="help" id="appearance-look-help" data-aside="explain">{t('sewr.web.screens.settings.explain.the_themes_installed_on_the', 'The themes installed on the router (sewr-theme-* packages). None is sewr\'s plain layout on this device\'s colours.')}</p>
				</div> : <p class="help">{protect('state', t('sewr.web.screens.settings.no_theme_is_installed', 'No theme is installed on the router, so the look is sewr\'s plain layout.'))} <span data-aside="advice">{t('sewr.web.screens.settings.advice.theme_package_adds_one', 'A sewr-theme-* package adds one.')}</span></p>}
			</fieldset>
			{prefs ? <Account prefs={prefs}>{p => (p ? <AppearanceDefault a={a} prefs={p} /> : <p class="muted small">{protect('state', t('sewr.web.screens.settings.kept_in_this_browser_for', 'Kept in this browser, for this router.'))}</p>)}</Account>
				: <p class="muted small">{protect('state', t('sewr.web.screens.settings.kept_in_this_browser_for', 'Kept in this browser, for this router.'))}</p>}
		</section>
	);
}

// the account's default: what it is, whether this browser follows it, and
// making this browser's the default or following it again
function AppearanceDefault({ a, prefs }: { a: Appearance; prefs: AccountPrefsStore }) {
	const { user, prefs: p } = prefs.state;
	const d = p.appearance;
	const who = user ?? t('sewr.web.screens.settings.this_account', 'this account');
	const same = d && d.scheme === a.scheme && (d.look ?? a.styles[0]?.name ?? '') === a.look;
	return (
		<div class="card-part">
			<p>{d ? protect('state', t('sewr.web.screens.settings.s_default_on_this_router', '{who}\'s default on this router: {scheme}, {look}.', { who, scheme: schemeLabel(d.scheme), look: lookLabel(a, d.look) })) : protect('state', t('sewr.web.screens.settings.has_no_default_on_this', '{styles, select, yes {{who} has no default on this router: a browser without its own choice is Auto, {look}.} other {{who} has no default on this router: a browser without its own choice is Auto.}}', { who, styles: a.styles.length ? 'yes' : 'no', look: lookLabel(a, undefined) }))}
				{' '}{a.own ? protect('state', t('sewr.web.screens.settings.this_browser_has_its_own', 'This browser has its own choice.')) : protect('state', t('sewr.web.screens.settings.this_browser_follows_it', 'This browser follows it.'))}</p>
			<div class="actions">
				{!same && <button type="button" onClick={() => void prefs.update('appearance', () => ({ scheme: a.scheme, look: a.look }))}>{t('sewr.web.screens.settings.make_this_s_default', 'Make this {who}\'s default', { who })}</button>}
				{a.own && <button type="button" class="secondary" onClick={followDefault}>{t('sewr.web.screens.settings.follow_here', '{what, select, default {Follow the default here} other {Follow Auto here}}', { what: d ? 'default' : 'auto' })}</button>}
			</div>
		</div>
	);
}

function NoticesCard({ notices, account, again }: { notices: ScreenProps['notices']; account?: AccountPrefsStore; again: () => void }) {
	const dismissed = account?.state.prefs.dismissed?.length ?? 0;
	const where = account ? W.kept(account.state.user) : W.unkept(t('sewr.web.screens.settings.this_tab_is_closed', 'this tab is closed'));
	return (
		<section class="card">
			<h2>{W.title}</h2>
			<fieldset class="field field-choices">
				<legend>{W.shown}</legend>
				<p class="help">{W.about} {where}</p>
				<div class="choices">
					{NOTICE_KINDS.map(k => <label key={k.kind}>
						<input type="checkbox" checked={!notices.isOff(k.kind)} onChange={e => {
							notices.setOff(k.kind, !(e.target as HTMLInputElement).checked);
							again();
						}} /> {k.label}
					</label>)}
				</div>
			</fieldset>
			{account && <div class="card-part">
				<p>{W.dismissed(dismissed)}</p>
				{dismissed > 0 && <div class="actions"><button type="button" onClick={() => {
					void account.update('dismissed', () => undefined);
					notices.recheck();
					again();
				}}>{W.showAgain}</button></div>}
			</div>}
		</section>
	);
}

// The kinds of aside shown (asides.ts): a switch each, all off until
// turned on; the account's where the router keeps them, else this
// browser's
function AsidesCard({ account, again }: { account?: AccountPrefsStore; again: () => void }) {
	const [kinds, setKinds] = useState<AsideKinds>();
	useEffect(() => {
		const k = accountAsides(account, localAsides);
		setKinds(k);
		return k.stop;
	}, [account]);
	const shown = kinds?.shown() ?? [];
	return (
		<section class="card">
			<h2>{AW.title}</h2>
			<fieldset class="field field-choices">
				<legend>{AW.shown}</legend>
				<p class="help">{AW.about} {account ? W.kept(account.state.user) : protect('state', t('sewr.web.screens.settings.kept_in_this_browser_for', 'Kept in this browser, for this router.'))}</p>
				<div class="choices">
					{ASIDE_SETTINGS.map(k => <label key={k.kind}>
						<input type="checkbox" checked={shown.includes(k.kind)} disabled={!kinds} onChange={e => {
							kinds?.set(k.kind, (e.target as HTMLInputElement).checked);
							again();
						}} /> {k.label}
					</label>)}
				</div>
			</fieldset>
		</section>
	);
}

// sewr-app-owut's daily check: on, off or never set, and the switch
// (saved at once: the setting isn't one sewr's Apply stages); nothing
// without sewr-app-owut
function FirmwareCheckCard({ ubus, onExpired, notices, mayChange }: Pick<ScreenProps, 'ubus' | 'onExpired' | 'notices'> & { mayChange: boolean }) {
	const { data, error, reload } = useLoad(() => loadOwutStatus(ubus), firmwareError, onExpired, true, [ubus]);
	const [busy, setBusy] = useState(false);
	const [said, setSaid] = useState<{ ok: boolean; text: string }>();
	const status = useRef<HTMLParagraphElement>(null);
	if (data === undefined && !error) return null;
	const v = data && firmwareCheckSetting(data.enabled, mayChange);
	const change = async (on: boolean) => {
		setBusy(true);
		try {
			const r = await changeFirmwareCheck(ubus, on);
			setSaid(r);
			// answered here: the notice that asks goes (the rest follow with the router's notices)
			if (r.ok) notices.clear(UPDATE_NOTICE_IDS.optIn);
			await reload();
		} catch {
			onExpired();
		} finally {
			setBusy(false);
			status.current?.focus();
		}
	};
	return (
		<section class="card" aria-labelledby="firmware-check-title">
			<h2 id="firmware-check-title">{FIRMWARE_CHECK_WORDS.title}</h2>
			<p class="help">{FIRMWARE_CHECK_WORDS.about}</p>
			{v && <p>{v.text}</p>}
			{error && <p class="error" role="alert">{error}</p>}
			<p ref={status} role="status" tabIndex={-1} class={said && !said.ok ? 'error' : undefined}>{said?.text}</p>
			{v?.action && <div class="actions">
				<button type="button" class={v.action.on ? undefined : 'secondary'} disabled={busy} onClick={() => void change(v.action!.on)}>{v.action.label}</button>
			</div>}
		</section>
	);
}
