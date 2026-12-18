// The extensions for the shell: the definitions the router lists, checked,
// with their guards' answers and what the session may use of each, and the
// `menu` slot's pages from them. Loaded on its own, only when the router
// lists any (the shell asks for the list itself), so the checker isn't in
// the main bundle.

import { type ExtFiles, type ExtList, type Json, nextExtList, type PluginPage, pluginPageNeeds, type Ubus } from '@sewr/core';
import { h } from 'preact';
import { retryable } from './pwa.ts';
import { type Page, pages as builtIn, type ScreenProps } from './pages.ts';

// core's list (views/ext-list.ts), its pages as the shell's
// own: the pages as the definitions have them (the search's intro and form)
export type ExtPages = Omit<ExtList, 'pages'> & { pages: Page[]; own: PluginPage[] };

const loadPluginPage = retryable(() => import('./screens/plugin-page.tsx'));

// A page another package added: its form writable as a settings page's
// is (the form's uci and apply calls).
function entry(p: PluginPage, answers: Map<string, boolean>): Page {
	return {
		path: p.path, title: p.title, group: p.group, ...(p.order !== undefined ? { order: p.order } : {}), plugin: true,
		needs: pluginPageNeeds(p),
		load: async () => {
			const m = await loadPluginPage();
			return { default: (props: ScreenProps) => h(m.default, { ...props, page: p, answers }) };
		},
	};
}

// reply: the router's list (startup.ts); startup: the sign-in's access
// answers; files: the texts kept for the page load; key: the list shown's
// (the same again: keep it). What's refused or left out is said on the
// console (and at a page's address).
export async function loadExtensions(ubus: Ubus, reply: Json, startup: Map<string, boolean>, files: ExtFiles, key: string | undefined, newer: string): Promise<ExtPages | 'keep'> {
	// a title a built-in page has would be two pages of one name
	const found = await nextExtList(ubus, reply, startup, { reserved: builtIn.map(b => b.english ?? b.title), newer, files }, key);
	if (found === 'keep') return found;
	for (const n of found.notes) console.warn(`sewr: ${n.text}`);
	return { ...found, own: found.pages, pages: found.pages.map(p => entry(p, found.access)) };
}
