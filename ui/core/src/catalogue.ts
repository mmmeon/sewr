// The catalogue (docs/extensions.md): the built-in sections section.fields
// can reach, and the shape a contribution there has, in a module of its
// own so that Wireless takes its parts without the checker
// (section-slot.ts) and the checker knows the screen's options without its
// code. A test holds the lists here to the screen's.

import type { ChoiceContext, Field, FormErrors, FormValues } from './form.ts';
import type { SlotSource } from './plugin-page.ts';

export interface CatalogueEntry {
	config: string;
	fields: string[];  // those a definition may name (after, depends)
	takesChoices: string[];
	raw: string[];     // options that pass raw text into a daemon's configuration: refused
	options: string[]; // every option the screen has, whoever gives it: a package's field for one is left out
	choices: Record<string, string[]>; // the values it has, by field: so is a package's choice of one
}

export const NETWORKS = 'wireless.networks';

export const CATALOGUE: Record<string, CatalogueEntry> = {
	[NETWORKS]: {
		config: 'wireless',
		fields: ['device', 'mode', 'ssid', 'network', 'encryption', 'key', 'hidden', 'isolate', 'disabled'],
		takesChoices: ['encryption'],
		// hostapd.sh's and wifi-scripts' hostapd.uc: each entry is a line of hostapd's file
		raw: ['hostapd_options', 'hostapd_bss_options'],
		options: [
			'device', 'mode', 'ssid', 'network', 'encryption', 'key', 'key1', 'key2', 'key3', 'key4', 'hidden', 'isolate', 'disabled',
			'auth_server', 'auth_port', 'auth_secret', 'acct_server', 'acct_port', 'acct_secret', 'nasid', 'server', 'port',
			'eap_type', 'auth', 'identity', 'anonymous_identity', 'password', 'ca_cert', 'client_cert', 'private_key', 'priv_key', 'private_key_passwd', 'priv_key_pwd',
			'ieee80211r', 'mobility_domain', 'ft_over_ds', 'reassociation_deadline',
		],
		choices: { encryption: ['sae', 'sae-mixed', 'psk2', 'psk-mixed', 'psk', 'owe', 'none', 'wpa3', 'wpa3-mixed', 'wpa2', 'wpa-mixed', 'wpa'] },
	},
};

// the built-ins' keys in the slot (their values are the screen's)
export const BUILT_IN_SECTION_PARTS = [`${NETWORKS}/eap`, `${NETWORKS}/11r`];

// a choice a contribution adds; offered: only some of the time (a built-in's: one mode's)
export interface PartChoice<C = any> {
	value: string;
	label: string;
	short: string; // for the row's summary
	offered?: (ctx: ChoiceContext<C>) => boolean;
}

// what a contribution to section.fields gives
export interface SectionPart<C = any> {
	screen: string;    // a catalogue entry
	after?: string;    // a field the entry lists; none: at the section's end
	fields: Field<C>[];
	choices: Record<string, PartChoice<C>[]>; // by field
	// a package's
	file?: string;     // its definition's file
	sources?: Map<string, SlotSource>; // what the screen loads for it (choices from a source)
	check?: (v: FormValues, siblings: FormValues[]) => FormErrors; // across rows: unique, differsFrom
}

// a section's fields with the parts', each at its after, in the parts'
// order, then as listed
export function placeFields<C>(fields: Field<C>[], parts: SectionPart<C>[]): Field<C>[] {
	const out = [...fields];
	const placed = new Map<string, number>(); // fields put after a field so far
	for (const p of parts) {
		const after = p.after ?? '';
		const i = out.findIndex(f => f.option === after);
		out.splice(i < 0 ? out.length : i + 1 + (placed.get(after) ?? 0), 0, ...p.fields);
		placed.set(after, (placed.get(after) ?? 0) + p.fields.length);
	}
	return out;
}

// the `feature` guards there are, the checker's and the Wireless form's
export const FEATURES = ['hostapd:sae', 'hostapd:owe', 'hostapd:eap', 'hostapd:11r', 'wpa_supplicant:sae', 'wpa_supplicant:owe', 'wpa_supplicant:eap'];
