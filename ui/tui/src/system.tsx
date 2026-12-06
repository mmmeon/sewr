// System: host name, time zone, time sync, logging and LEDs (one form,
// core's systemSettings, as the web page has it), and restarting the
// router (at once, asked first: core's useRestart and its words).

import {
	LED_SECTION, ledNote, reboot, rebootError, rebootNeeds, restartErrorText, restartingText, restartQuestion, type SettingsForm, STILL_UP_TEXT,
	type SystemContext, SYSTEM_LEFT_TO_LUCI, systemSettings,
} from '@sewr/core';
import { Text } from './ink-text.tsx';
import { type FormPage, formView } from './form.tsx';
import { useAccess, useRestart, useStore } from './hooks.ts';
import { keyHint, useKeys, usePageInput } from './keys.ts';
import type { ViewProps } from './parts.tsx';
import { G } from './glyphs.ts';
import { t } from '@sewr/core';

// below the form: why LEDs can't be added, restarting, and what's left to LuCI
function useSystemPage({ ubus, onExpired, changes, client }: ViewProps, { view, form }: SettingsForm<SystemContext>): FormPage {
	const leds = view.loaded ? ledNote(form.context?.leds, view.sections[LED_SECTION]?.rows.length ?? 0) : undefined;
	// offered only once rpcd says so (no answer, the session's end too: not offered)
	const can = useAccess(ubus, rebootNeeds, () => {}).may(...rebootNeeds);
	const { ask } = useKeys();
	const { phase, error, run, stillUp } = useRestart(ubus, () => reboot(ubus), rebootError, onExpired);
	const staged = useStore(changes);
	usePageInput(input => {
		if (input !== 'b' || phase !== 'idle') return;
		const q = restartQuestion(client, staged.count, staged.apply);
		ask({ text: `${q.ask} ${q.detail}`, yes: t('sewr.core.common.restart_now', 'Restart now'), strong: true, onYes: () => void run() });
	}, can);
	return { after: [
		leds && <Text dimColor wrap="truncate">{leds}</Text>,
		can && (phase === 'restarting'
			? <Text color="yellow" wrap="truncate">{restartingText(client)}{stillUp ? ` ${STILL_UP_TEXT()}` : ''}</Text>
			: <Text dimColor>{phase === 'sending' ? t('sewr.tui.system.restarting', 'Restarting{ellipsis}', { ellipsis: G.ellipsis }) : keyHint('b', `${t('sewr.tui.keys.hint.restart_the_router', 'restart the router')}${G.ellipsis}`)}</Text>),
		can && error && <Text color="red" wrap="truncate">{restartErrorText(error)}</Text>,
	], tail: [{ key: 'luci', note: { text: SYSTEM_LEFT_TO_LUCI(), dim: true } }] };
}

export const SystemView = formView(systemSettings, useSystemPage);
