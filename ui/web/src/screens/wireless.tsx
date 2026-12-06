// Wireless setup: the radios and their networks. Without radio hardware
// answering, the choices are the usual ones per band, and the page says so
// (core's wirelessNotes). What the form has of the section.fields slot is
// core's wirelessFormHook's: checked again with each load; a package's part
// left out is said above the form.

import { WIRELESS_CLIENTS_NOTE, wirelessFormHook, wirelessNotes } from '@sewr/core';
import { useNotesOnConsole } from '../screen-hooks.ts';
import { useContext } from 'preact/hooks';
import { base, documentVisibility, Reachable } from '../hooks.ts';
import type { ScreenProps } from '../pages.ts';
import { FormNotes, Note, SettingsFormView } from '../settings.tsx';

const useWirelessForm = wirelessFormHook(base);

export default function WirelessScreen(props: ScreenProps) {
	const reachable = useContext(Reachable);
	const settings = useWirelessForm({ ...props, quiet: { visibility: documentVisibility, reachable } });
	useNotesOnConsole(settings.notes);
	return (
		<main class="page">
			<FormNotes notes={wirelessNotes(settings.view, settings.form.context)} />
			{settings.notes.map(n => <p key={n} class="muted small">{n}</p>)}
			<SettingsFormView settings={settings} writable={props.writable} elsewhere={props.editingElsewhere} deciding={!props.lockKnown} />
			<p class="muted small"><Note parts={WIRELESS_CLIENTS_NOTE} /></p>
		</main>
	);
}
