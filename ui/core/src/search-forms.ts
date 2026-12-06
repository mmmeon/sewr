// The built-in pages' forms, for the search index (search.ts): each with
// the page it's on, read as the search reads it (SearchForm). Its own
// module, so a client loads it (and every form definition) only with its
// search. The terminal's search reads it as it is; the web's build writes
// what searchForms() gives out once, in English with the t calls that word
// it (web/dev/search-index.ts, virtual:sewr-search-index), so the web's
// search loads none of the forms; a test holds the two the same in every
// language (core/test/search-index.test.ts).

import { sshSettings, webSettings } from './admin.ts';
import { webSettingsNeeds } from './page-access.ts';
import { dhcpSettings, dnsSettings } from './dhcp.ts';
import { firewallSettings } from './firewall.ts';
import { allFields, type FormDef, isRepeated } from './form.ts';
import { builtInProtocols, interfaceForm } from './interfaces.ts';
import { routeSettings } from './routes.ts';
import type { SearchForm } from './search.ts';
import { systemSettings } from './system.ts';
import { builtInParts, wirelessForm } from './wireless.ts';

// the forms with their definitions (focusSection reads those)
export const searchFormDefs = (): { path: string; def: FormDef<any>; needs?: SearchForm['needs'] }[] => [
	{ path: '/interfaces', def: interfaceForm(builtInProtocols) },
	{ path: '/wireless/settings', def: wirelessForm(builtInParts) },
	{ path: '/routes', def: routeSettings },
	{ path: '/firewall', def: firewallSettings },
	{ path: '/dhcp', def: dhcpSettings },
	{ path: '/dns', def: dnsSettings },
	{ path: '/system', def: systemSettings },
	{ path: '/admin', def: sshSettings },
	// (shown only to a session that may read uhttpd: tui/src/admin.tsx, web/src/screens/admin.tsx)
	{ path: '/admin', def: webSettings, needs: webSettingsNeeds },
];

// the forms as the search reads them: each section's title, help, place
// and fields (a variant's too), worded in the UI's language of the moment
export const searchForms = (): SearchForm[] => searchFormDefs().map(({ path, def, needs }) => ({
	path, ...(needs ? { needs } : {}), config: def.config,
	sections: def.sections.map(s => ({
		title: s.title, ...(s.help !== undefined ? { help: s.help } : {}), key: isRepeated(s) ? `@${s.type}` : s.section,
		fields: allFields(s).map(f => ({ option: f.option, label: f.label, ...(f.help !== undefined ? { help: f.help } : {}) })),
	})),
}));
