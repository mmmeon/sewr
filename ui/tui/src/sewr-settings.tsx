// sewr settings in the terminal: what the web's page has that a terminal
// has a use for. Which kinds of notice are shown, and the dismissed ones
// shown again, and which kinds of extra text (asides) are: the login's on the router where it keeps its preferences
// (core's AccountPrefsStore, the web following the same), else for as
// long as sewr runs. Two of the router's own, each only where the session
// may: whether sewr watches the configs for changes outside its Apply
// (Start watching asked first; the Overview lists the changes once it
// does), and sewr-app-owut's daily firmware check (nothing without it).
// The web's appearance and recent searches have no part here: this
// terminal's own settings are in tui.toml, said at the end.

import {
	accountAsides, allowed as mayCall, ASIDE_SETTING_WORDS as AW, ASIDE_SETTINGS, type AsideKinds, changeFirmwareCheck, DRIFT_ABOUT, DRIFT_START_ASK, driftAccess, driftActionLabel, driftHook, driftSetting, FIRMWARE_CHECK_WORDS, firmwareCheckSetting, firmwareError, inFlight,
	loadOwutStatus, NOTICE_KINDS, NOTICE_SETTING_WORDS, owutAccess, UPDATE_NOTICE_IDS,
	SEWR_SETTINGS_TABS,
} from '@sewr/core';
import { usePageTabs } from './tabs.tsx';
import { useEffect, useState } from 'react';
import { memoryAsides } from './asides.ts';
import { G, SEP } from './glyphs.ts';
import { base, usePageLoad, useStore } from './hooks.ts';
import { Text } from './ink-text.tsx';
import { type Entry, type ItemCtx, ItemsView } from './items.tsx';
import { asAction, keyHint, moveHint, useKeys, usePageInput } from './keys.ts';
import type { ViewProps } from './parts.tsx';
import { defaultSettingsFile } from './settings.ts';
import { aside, t } from '@sewr/core';

const useDrift = driftHook(base);
const W = NOTICE_SETTING_WORDS;
const F = FIRMWARE_CHECK_WORDS;
// what a kind's line carries, for the keys line
const KIND = 'kind';

export function SewrSettingsView(props: ViewProps) {
	const { ubus, onExpired, width, height, changes, ext, notices, prefs } = props;
	const { ask } = useKeys();
	// a kind turned on or off where nothing else changes (no account: the
	// notices' memory only): drawn again here
	const [, render] = useState(0);
	useStore(notices);
	const account = useStore(prefs).status === 'ok' ? prefs : undefined;
	const waiting = inFlight(useStore(changes).apply);
	// the kinds of aside shown, the account's (or this run's)
	const [asides, setAsideKinds] = useState<AsideKinds>();
	useEffect(() => {
		const a = accountAsides(account, memoryAsides);
		setAsideKinds(a);
		return a.stop;
	}, [account]);

	const mayDrift = mayCall(ext.access, [driftAccess.read]) === true;
	const drift = useDrift(ubus, onExpired, mayDrift, waiting);
	const dv = driftSetting(drift.state, mayCall(ext.access, [driftAccess.seen]) === true, waiting);

	// sewr-app-owut's check: undefined once loaded, it isn't installed
	const mayOwut = mayCall(ext.access, [owutAccess.status]) === true;
	const owut = usePageLoad(() => loadOwutStatus(ubus), firmwareError, onExpired, [ubus], mayOwut);
	const fv = owut.data && firmwareCheckSetting(owut.data.enabled, mayCall(ext.access, [owutAccess.setCheck]) === true);
	const [busy, setBusy] = useState(false);
	const [said, setSaid] = useState<{ ok: boolean; text: string }>();
	// saved at once, as on the web (the setting isn't one sewr's Apply stages)
	const change = async (on: boolean) => {
		setBusy(true);
		try {
			const r = await changeFirmwareCheck(ubus, on);
			setSaid(r);
			// answered here: the notice that asks goes (the rest follow with the router's notices)
			if (r.ok) notices.clear(UPDATE_NOTICE_IDS.optIn);
			await owut.reload();
		} catch {
			onExpired();
		} finally {
			setBusy(false);
		}
	};

	usePageInput(input => {
		if (input !== 'r') return;
		void drift.reload();
		if (mayOwut) void owut.reload();
		void prefs.load().catch(() => {});
	});

	// the tabs, as on the web's (its appearance and search are the browser's: this terminal's are in its file)
	const { tab, line, keys: tabKeys } = usePageTabs(props, SEWR_SETTINGS_TABS.filter(tv => tv.id === 'notices' || tv.id === 'text' || (tv.id === 'router' && (mayDrift || mayOwut))));

	const dismissed = account?.state.prefs.dismissed?.length ?? 0;
	const entries: Entry[] = [
		{ key: 'n-head', heading: W.title },
		{ key: 'n-about', note: { text: `${W.about} ${account ? W.kept(account.state.user) : W.unkept(t('sewr.tui.sewr-settings.sewr_quits', 'sewr quits'))}`, dim: true } },
		// a line each, the box first as on the web (a form's fields would cut
		// the longer kinds short at their labels' width)
		...NOTICE_KINDS.map((k): Entry => {
			const shown = !notices.isOff(k.kind);
			return {
				key: `n-${k.kind}`, data: KIND, node: on => (
					<Text wrap="truncate">
						<Text color={on ? 'cyan' : undefined}>{on ? G.next : ' '} </Text>
						<Text inverse={on}>{shown ? '[x]' : '[ ]'}</Text> {k.label}
					</Text>
				),
				enter: () => {
					notices.setOff(k.kind, shown);
					render(n => n + 1);
				},
			};
		}),
	];
	if (account) {
		entries.push({ key: 'n-dismissed', note: { text: W.dismissed(dismissed) } });
		if (dismissed) {
			entries.push({ key: 'n-again', action: { label: W.showAgain, run: () => {
				void account.update('dismissed', () => undefined).catch(() => {});
				notices.recheck();
			} } });
		}
	}

	// the kinds of aside shown (Extra text): kept as the notices' kinds are
	const textFrom = entries.length;
	const shownKinds = asides?.shown() ?? [];
	entries.push(
		{ key: 'a-head', heading: AW.title },
		{ key: 'a-about', note: { text: `${AW.about} ${account ? W.kept(account.state.user) : W.unkept(t('sewr.tui.sewr-settings.sewr_quits', 'sewr quits'))}`, dim: true } },
		...ASIDE_SETTINGS.map((k): Entry => {
			const shown = shownKinds.includes(k.kind);
			return {
				key: `a-${k.kind}`, data: KIND, node: on => (
					<Text wrap="truncate">
						<Text color={on ? 'cyan' : undefined}>{on ? G.next : ' '} </Text>
						<Text inverse={on}>{shown ? '[x]' : '[ ]'}</Text> {k.label}
					</Text>
				),
				enter: () => {
					asides?.set(k.kind, !shown);
					render(n => n + 1);
				},
			};
		}),
	);

	const routerFrom = entries.length;
	if (mayDrift && !dv.absent) {
		entries.push(
			{ key: 'd-head', heading: t('sewr.core.common.config_changes', 'Configuration changes') },
			{ key: 'd-about', note: { text: DRIFT_ABOUT(), dim: true } },
		);
		if (dv.text || !dv.error) entries.push({ key: 'd-state', note: { text: dv.text ?? `Checking${G.ellipsis}`, dim: !dv.text } });
		if (dv.action) {
			entries.push({ key: 'd-start', action: { label: `${driftActionLabel(dv.action)}${G.ellipsis}`, disabled: dv.busy, run: () => {
				ask({ text: DRIFT_START_ASK(), yes: driftActionLabel(dv.action!), onYes: () => void drift.seen() });
			} } });
		}
		if (dv.note) entries.push({ key: 'd-note', note: { text: dv.note } });
		if (dv.error) entries.push({ key: 'd-error', note: { text: dv.error, color: 'red' } });
	}

	// shown once owut-sewr has answered (or failed to): nothing while it
	// loads, nor without sewr-app-owut
	if (mayOwut && (owut.data || owut.error)) {
		entries.push({ key: 'f-head', heading: F.title }, { key: 'f-about', note: { text: F.about, dim: true } });
		if (fv) entries.push({ key: 'f-state', note: { text: fv.text } });
		if (owut.error) entries.push({ key: 'f-error', note: { text: owut.error, color: 'red' } });
		if (fv?.action) {
			const on = fv.action.on;
			entries.push({ key: 'f-switch', action: { label: fv.action.label, disabled: busy, run: () => void change(on) } });
		}
		if (said) entries.push({ key: 'f-said', note: { text: said.text, color: said.ok ? 'green' : 'red' } });
	}

	if (tab === 'router') entries.splice(0, routerFrom);
	else if (tab === 'text') entries.splice(routerFrom), entries.splice(0, textFrom);
	else entries.splice(textFrom);
	if (line) entries.unshift({ key: 'tabs', node: () => line });
	entries.push({ key: 'tui', note: { text: aside('explain', t('sewr.tui.sewr-settings.explain.this_terminal_s_own_settings', 'This terminal\'s own settings are in {file}.', { file: defaultSettingsFile(process.env) })), dim: true } });

	// the keys line: what Enter does where the cursor is (a kind: turns it
	// on or off; a button: its label, without the … of one that asks)
	const keys = (at: ItemCtx) => {
		const button = at.kind === 'action' ? entries.find(e => e.key === at.key && 'action' in e) : undefined;
		const action = button && 'action' in button && !button.action.disabled ? keyHint('enter', asAction(button.action.label.replace(G.ellipsis, ''))) : '';
		return [moveHint(), at.data === KIND ? keyHint('enter', t('sewr.tui.keys.hint.turn_on_or_off', 'turn on or off')) : action, keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh')), tabKeys].filter(Boolean).join(SEP);
	};
	return <ItemsView entries={entries} width={width} height={height} keys={keys} />;
}
