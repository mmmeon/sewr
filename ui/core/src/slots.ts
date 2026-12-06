// Slots: the named places on sewr's screens that definitions add to
// (docs/extensions.md, Slots). Each says what a contribution gives (its
// check, turning the element into what the screen uses), what its key
// is, what it uses of the definition's shared entries, and its built-ins'
// keys. A screen with a slot gets its parts from ext.ts's
// slotContributions(), giving its built-ins (TypeScript objects of the
// shape a checked contribution has, with the code a definition can't
// have): those first, then the packages' that show, in the slot's order. Built-ins and packages go through the same path, so
// sewr's own parts are what a package could give.
//
// `menu` (a page: what pages.d was), `interfaces.proto` (a protocol:
// proto-slot.ts) and `section.fields` (options on a built-in section:
// section-slot.ts), `status.card` (a card on the Overview: status-slot.ts),
// a list's columns and buttons and a button above a page (list-slot.ts) and
// `devices.type` (a kind of device: device-slot.ts) are the slots.

import { type AccessCheck } from './client.ts';
import type { Guard } from './ext.ts';
import { FILE_NAME, keys } from './ext-check.ts';
import { deviceSlot } from './device-slot.ts';
import { checkPage, MENU_KEYS, type PluginPage, pluginPageChecks, type Shared, type Uses } from './plugin-page.ts';
import { listSlots, PAGE_SLOT, pageSlot } from './list-slot.ts';
import { protoSlot } from './proto-slot.ts';
import { sectionSlot } from './section-slot.ts';
import { statusSlot } from './status-slot.ts';

// what a slot's check has of the definition
export interface SlotContext {
	file: string;    // NAME.json
	id: string;      // NAME
	shared: Shared;  // its inputs, sources and buttons, as checked
}

// a built-in part as its screen gives it (slotContributions): its key,
// what it is, and what must be there for it to show (it hides only on a
// definite absent)
export interface BuiltIn<C> {
	key: string;
	value: C;
	guards?: Guard[];
}

export interface Slot<C> {
	// The key of a contribution as read from its element before it's
	// checked (refused or not: ext.ts's contributionKeys), from members
	// that are strings in their character sets and the definition's file
	// name (never its id); undefined: it holds none. A list: a key for
	// each thing it adds, each held as one (section.fields' options).
	key(file: string, raw: Record<string, unknown>): string | string[] | undefined;
	// the element checked (keys besides those it knows are unknown()),
	// as the screen uses it; a fault throws (ext-check.ts's DefError)
	check(raw: Record<string, unknown>, at: string, d: SlotContext): C;
	// the shared entries it uses, directly or through another
	uses(c: C): Uses;
	whenRequired?: boolean;   // a contribution must name its guards
	// the built-ins' keys, which no package's contribution can take (their
	// values are their screen's, which hands them to slotContributions:
	// the checker doesn't load a screen's code)
	builtIns?: string[];
	// the slot's order between two contributions (none: as listed)
	compare?(a: C, b: C): number;
	// what to ask rpcd for its calls, if not every call of what it uses
	// (usesChecks: a card takes only its inputs' defaults)
	checks?(c: C): AccessCheck[];
	// the secret options it adds, by config: never shown in the list of
	// changes, whether or not a form has taken it yet
	secrets?(c: C): { config: string; option: string }[];
}

// `menu`: a page, at #/p/ID (#/p/ID/SUB with sub), keyed by the file and
// sub; placed by the navigation (group and order, pages.ts), which also
// keeps a built-in page's title its own
export const menuSlot: Slot<PluginPage> = {
	key: (file, raw) => (raw.sub === undefined ? `${file}/` : typeof raw.sub === 'string' && FILE_NAME.test(raw.sub) ? `${file}/${raw.sub}` : undefined),
	check: (raw, at, d) => checkPage(keys(raw, at, MENU_KEYS, ['slot', 'title', 'blocks']), at, d.id, d.shared),
	uses: page => ({ inputs: new Set(page.inputs.keys()), sources: new Set(page.sources.keys()), actions: new Set(page.actions.keys()) }),
	// (its form's and its upload block's calls too, as the sign-in asks them)
	checks: page => pluginPageChecks(page),
};

export const SLOTS: Record<string, Slot<unknown>> = {
	menu: menuSlot as Slot<unknown>, 'interfaces.proto': protoSlot as Slot<unknown>, 'section.fields': sectionSlot as Slot<unknown>,
	'status.card': statusSlot as Slot<unknown>, 'devices.type': deviceSlot as Slot<unknown>, [PAGE_SLOT]: pageSlot as Slot<unknown>, ...listSlots,
};

