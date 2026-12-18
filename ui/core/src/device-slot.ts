// The devices.type slot (docs/extensions.md): a kind of network device on
// Interfaces, in the devices' type choice, with its own fields in a
// device's editor. sewr's own (interfaces.ts's builtInDevices: VLANs, which
// the kernel has on a default image) are its built-ins; a package's
// contribution is checked here into the same shape (DeviceType): one on a
// kernel module the default packages don't have, whose `module` guard says
// whether it can be made.
//
// What every device has (DEVICE_SLOT_OPTIONS: its name, type, what it's
// built on, MAC address, MTU) is the slot's: a type's field for one is left
// out by itself. `on` says what it's built on: one device (`ifname`),
// several (`ports`) or none; `peer`, a text field of its own that names a
// second device it makes (a veth's other end). Its fields read and write the
// network config and call nothing: a field with a source or a button is
// unknown, as the form on a device's row loads none. A select may take
// `within: "ports"`, its choices the row's ports as edited.

import { DefError, keys, name, oneOf, OPTION, own, PROTO, text, unknown } from './ext-check.ts';
import type { Field, FormErrors, FormValues } from './form.ts';
import { acrossRows, noUses, slotField } from './plugin-page.ts';
import { fieldList, summaryOf } from './proto-slot.ts';
import { BUILT_IN_DEVICES, DEVICE_SLOT_OPTIONS } from './protocols.ts';
import type { DeviceType, InterfacesContext } from './interfaces.ts';
import type { Slot, SlotContext } from './slots.ts';
import { uciList } from './client.ts';
import { t } from './i18n.ts';

export const LABEL_MAX = 64;
const KEYS = ['slot', 'when', 'type', 'label', 'on', 'peer', 'fields', 'summary'];

function checkType(o: Record<string, unknown>, at: string, d: SlotContext): DeviceType {
	const type = name(o.type, `${at}.type`, PROTO);
	const label = text(o.label, `${at}.label`, LABEL_MAX);
	const on = own(o, 'on') ? oneOf(o.on, `${at}.on`, ['none', 'base', 'ports'] as const, 'on', 'none') : 'none';
	const given = own(o, 'fields') ? fieldList(o.fields, `${at}.fields`, d, 'device', DEVICE_SLOT_OPTIONS) : [];
	for (const [i, f] of given.entries()) if (f.choicesFrom || f.generate || f.computed) unknown(`${at}.fields[${i}]`, t('sewr.core.device-slot.field_source_or_button', 'a device type\'s field with a source or a button'));
	const summary = summaryOf(o.summary, `${at}.summary`, given);
	const mine = given.filter(f => !DEVICE_SLOT_OPTIONS.includes(f.option));
	// (an `on` this client doesn't know leaves it out: it may be one with a base)
	if (given.some(f => f.option === 'ifname') && on !== 'base' && (!own(o, 'on') || o.on === on)) throw new DefError(`${at}.fields: ifname is the slot's: a type built on a device has "on": "base"`);
	const peer = own(o, 'peer') ? name(o.peer, `${at}.peer`, OPTION) : undefined;
	if (peer !== undefined && !mine.some(f => f.option === peer && f.type === 'text')) throw new DefError(`${at}.peer: no text field “${peer}”`);
	const fields: Field<InterfacesContext>[] = [];
	fields.push(...mine.map(j => {
		const f = slotField(j, d, noUses(), () => fields);
		return j.within ? { ...f, choices: (ctx: { values: FormValues }) => uciList(ctx.values.ports).map((p): [string, string] => [p, p]) } : f;
	}));
	const across = acrossRows(mine, t('sewr.core.device-slot.already_on_another_device', 'Already on another {label} device', { label }), opt => t('sewr.core.common.same_as_its', 'The same as its {label}', { label: mine.find(f => f.option === opt)?.label ?? opt }));
	const within = mine.filter(f => f.within).map(f => f.option);
	const check = across || within.length ? (v: FormValues, siblings: FormValues[], moved: (o: string) => boolean): FormErrors => {
		const errors = across?.(v, siblings) ?? {};
		for (const f of within) {
			const value = uciList(v[f])[0];
			if (value && (moved(f) || moved('ports')) && !uciList(v.ports).includes(value)) errors[f] = t('sewr.core.device-slot.not_one_of_its_ports', 'Not one of its ports');
		}
		return errors;
	} : undefined;
	return { type, label, on, fields, file: d.file, ...(peer ? { peer } : {}), ...(summary ? { summary } : {}), ...(check ? { check } : {}) };
}

// `devices.type`: keyed by its type; guards required (its kernel module);
// the built-ins, then the packages' by label
export const deviceSlot: Slot<DeviceType> = {
	key: (_file, raw) => (typeof raw.type === 'string' && PROTO.test(raw.type) ? raw.type : undefined),
	check: (raw, at, d) => checkType(keys(raw, at, KEYS, ['slot', 'type', 'label']), at, d),
	uses: noUses,
	whenRequired: true,
	builtIns: BUILT_IN_DEVICES,
	compare: (a, b) => Number(!a.builtIn) - Number(!b.builtIn) || (a.builtIn ? 0 : a.label.localeCompare(b.label)),
	secrets: tv => tv.fields.filter(f => f.secret).map(f => ({ config: 'network', option: f.option })),
};
