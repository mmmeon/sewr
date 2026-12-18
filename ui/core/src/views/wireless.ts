// The Wireless page beyond its form, the same in both clients: what its
// form has of the section.fields slot (sewr's own parts and packages',
// checked again when it loads: ext-recheck.ts), why there's nothing to set
// up, choices that aren't the hardware's, and where the connected devices
// are.

import { BUILT_IN_SECTION_PARTS, type SectionPart } from '../catalogue.ts';
import type { FormView } from '../form-state.ts';
import type { ReachableSource, Visibility } from '../controllers.ts';
import type { BaseHooks } from '../hooks.ts';
import { type SettingsForm, type SettingsFormEnv, settingsFormHook } from '../settings-form.ts';
import { builtInParts, radioHardware, type WirelessContext, wirelessForm, wirelessSettings } from '../wireless.ts';
import { type ExtShared, SlotCheck, type SlotList, slotParts } from './ext-recheck.ts';
import { slotSourcesHook } from './slot-hook.ts';
import { partSources } from './slot-key.ts';
import type { FormNote, NotePart } from './form.ts';
import { perLocaleList, t } from '../i18n.ts';
import { protect } from '../locale.ts';

const RADIOS = wirelessSettings.sections.findIndex(s => s.id === 'radios');

// --- the form's parts

export const SECTION_SLOT = 'section.fields';

const BUILT_INS = builtInParts.map((value, i) => ({ key: BUILT_IN_SECTION_PARTS[i], value }));

// which parts these are: each by its file, the file's key and what it adds
const partsKey = (parts: { value: SectionPart; file?: string; key?: string }[]) =>
	JSON.stringify(parts.map(x => [x.file, x.key, x.value.fields.map(f => f.option), Object.values(x.value.choices).flat().map(c => c.value)]));

// the form's first definition: its parts as the key says them
export const BUILT_INS_KEY = partsKey(builtInParts.map(value => ({ value })));

// The parts the form has: sewr's own, then those of packages that show,
// and a line for each left out; key: which they are, for whether the form
// needs another definition. Sewr's own show whatever the answers: their
// fields and choices go by the build's features themselves
// (wireless.ts), from the form's context.
export async function wirelessParts(list: SlotList | null | undefined, newer: string): Promise<{ parts: SectionPart<WirelessContext>[]; notes: string[]; key: string }> {
	const r = await slotParts<SectionPart<WirelessContext>>(SECTION_SLOT, list, newer, BUILT_INS);
	return { parts: r.shown.map(x => x.value), notes: r.notes, key: partsKey(r.shown) };
}

export interface WirelessForm extends SettingsForm<WirelessContext> {
	notes: string[]; // packages' parts left out, with why
}

// The page's form (as settingsFormHook's), its parts from the extensions:
// the shell's (ext), checked again with each of the form's loads (in its
// context's first request); new parts are the form's at once, or once its
// edits are saved or dropped (FormState's redefine).
export function wirelessFormHook(base: BaseHooks) {
	const useSettingsForm = settingsFormHook(base);
	const useSlotSources = slotSourcesHook(base);
	const { useState, useEffect, useRef, useStore } = base;
	return function useWirelessForm(env: SettingsFormEnv & { ext: ExtShared; quiet?: { visibility?: Visibility; reachable?: ReachableSource } }): WirelessForm {
		// made once with the form (whose definitions take it), as the form is
		const [{ slots, def }] = useState(() => {
			const check = new SlotCheck(env.ubus, [SECTION_SLOT], env.ext);
			return { slots: check, def: wirelessForm(builtInParts, check) };
		});
		useEffect(() => {
			slots.start();
			return () => slots.stop();
		}, []);
		// (its definition is made anew: cached by name)
		const settings = useSettingsForm(def, { ...env, cacheKey: 'wireless' });
		const { form } = settings;
		useEffect(() => slots.shell(env.ext), [env.ext]);
		const { list } = useStore(slots);
		const [notes, setNotes] = useState<string[]>([]);
		const [parts, setParts] = useState<SectionPart<WirelessContext>[]>([]);
		const given = useRef<string | undefined>(undefined);
		useEffect(() => {
			let on = true;
			wirelessParts(list, env.ext.newer).then(r => {
				if (!on) return;
				setNotes(r.notes);
				setParts(r.parts);
				// the built-ins alone, at first: the form's own
				given.current ??= BUILT_INS_KEY;
				if (r.key === given.current) return;
				given.current = r.key;
				form.redefine(wirelessForm(r.parts, slots));
			}, e => env.ext.failed?.(e));
			return () => {
				on = false;
			};
		}, [list]);
		const sources = useSlotSources(env.ubus, partSources(parts, a => slots.may(a)), env.quiet ?? {}, env.ext.failed, () => form.recheck());
		slots.rowsOf = sources?.rows;
		return { ...settings, notes };
	};
}

export const NO_WIRELESS_CONFIG = () => protect('warning', t('sewr.core.views.wireless.no_wireless_config', 'This router has no /etc/config/wireless: the system found no Wi-Fi hardware, so there\'s nothing to set up here.'));
export const NO_RADIO_ANSWERED = () => t('sewr.core.views.wireless.no_radio_answered', 'No radio answered (switched off, or not found): channels, widths and powers are the usual ones for each band, which the hardware may not all support.');

// above the form
export function wirelessNotes(view: FormView, ctx?: WirelessContext): FormNote[] {
	if (!view.loaded) return [];
	const radios = view.sections[RADIOS];
	if (radios.missing) return [{ text: NO_WIRELESS_CONFIG(), notice: true }];
	return radios.rows.length > 0 && !radioHardware(ctx) ? [{ text: NO_RADIO_ANSWERED() }] : [];
}

// below it
export const WIRELESS_CLIENTS_NOTE: NotePart[] = perLocaleList((): NotePart[] => ([`${t('sewr.core.views.wireless.connected_devices', 'Connected devices:')} `, { link: '/wireless', text: t('sewr.core.pages.title.wireless_clients', 'Wireless clients') }, '.']));
