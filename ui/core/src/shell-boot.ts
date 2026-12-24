import { t } from './i18n.ts';
import { BAR_MENUS, barSections } from './menu-groups.ts';
import { narrowWindow, navFits, pageSlug } from './pages.ts';
import { SWITCHES } from './theme-switches.ts';
import { LOADING } from './views/common.ts';
// The web's layout before its script runs: index.html holds the shell's
// frame and the sign-in page's as templates (the build writes them,
// vite.config.ts), and a script after them (as theme.ts' and styles.ts'
// are, but at the end of the body, so it runs once the stylesheets are in)
// puts one in #app: the shell's for a stored session, with the menu as
// the shell last listed it (MENU_KEY, the session's own) and the page's
// frame, else the sign-in page's. #app is aria-busy until the app has
// taken the markup over: Preact's render reuses what's there (the same
// elements in the same order, its attributes made the app's), so the frame
// must be what the app renders first, word for word. The words are the
// app's English (its first render's: a language is set later); what's
// stored is worded as it was listed.

// where the session is kept (web/src/app.tsx)
export const SESSION_KEY = 'sewr.session';
// the menu as the shell last listed it, for the frame before the script:
// the session's id, its groups (each's key and title) and pages (path,
// title); written once the session's pages and the packages' are known,
// gone at sign-out and expiry
export const MENU_KEY = 'sewr.menu';

// the menu as the login has it, as the browser keeps it (web/src/menu-choice.ts)
export const MENU_CHOICE_KEY = 'sewr.menu.choice';

export interface MenuGroup {
	group: string;
	label: string;
	icon?: string;
	pages: { path: string; title: string }[];
}
export interface KeptMenu {
	sid: string;
	groups: MenuGroup[];
}

const str = (v: unknown): v is string => typeof v === 'string';

// the kept menu's groups if it's this session's and of this shape
export function keptMenu(v: unknown, sid: string): MenuGroup[] | undefined {
	const m = v as Partial<KeptMenu> | null | undefined;
	if (!m || m.sid !== sid || !Array.isArray(m.groups)) return undefined;
	const ok = m.groups.every(g => g && str(g.group) && str(g.label) && Array.isArray(g.pages)
		&& g.pages.every(p => p && str(p.path) && str(p.title)));
	return ok ? m.groups : undefined;
}

const esc = (s: string) => s.replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);

// a function's own source, for the script: its whole-line comments and
// indents dropped (the functions given are self-contained)
const source = (f: (...a: never[]) => unknown) => String(f).replace(/^\s*\/\/.*\n/gm, '').replace(/\s+/g, ' ');

// the shell's frame (web/src/shell.tsx's first render, with a stored
// session and no answers yet), with both of the search's (the switch
// picks) and the page's card (parts.tsx's PagePending); and the sign-in
// page's (screens/login.tsx's). No whitespace between elements: a text
// node there would be the app's to remove.
export function shellBootTemplates(): string {
	const keys = '/ Control+K';
	const find = esc(t('sewr.web.tab-bar.find', 'Find')), search = esc(t('sewr.core.common.search_action', 'Search'));
	const tabs = `<template id="boot-tabs"><nav class="tab-bar" aria-label="${esc(t('sewr.web.tab-bar.sections', 'Sections'))}">`
		+ `<button type="button" data-icon="more">${esc(t('sewr.web.tab-bar.more', 'More'))}</button><button type="button" data-icon="find">${search}</button>`
		+ `<button type="button" data-icon="find">${find}</button><button type="button" data-icon="find">${esc(t('sewr.web.tab-bar.go_to', 'Go to a page or setting'))}</button></nav></template>`;
	const shell = '<div class="layout"><header class="site-header">'
		+ `<a class="skip" href="#/">${esc(t('sewr.web.shell.skip_to_content', 'Skip to content'))}</a>`
		+ '<h1 class="page-title"></h1><a class="brand" href="#/"></a>'
		+ `<label class="menu-toggle"><input class="sr-only" type="checkbox">${esc(t('sewr.web.shell.menu', 'Menu'))}</label>`
		+ `<nav aria-label="${esc(t('sewr.core.common.pages', 'Pages'))}" class="menu">`
		+ `<button type="button" class="link search-open" aria-haspopup="dialog" aria-keyshortcuts="${keys}">${esc(t('sewr.core.common.search_action', 'Search'))}</button>`
		+ `<search class="search"><label class="sr-only" for="search-field">${esc(t('sewr.web.common.search_placeholder', 'Search pages and settings'))}</label>`
		+ `<input id="search-field" type="text" role="combobox" aria-expanded="false" aria-autocomplete="list" autocomplete="off" spellcheck="false" placeholder="${esc(t('sewr.core.common.search_prompt', 'Search'))}" aria-keyshortcuts="${keys}"></search>`
		+ `<ul></ul><div class="session"><span class="session-user"></span><button class="link">${esc(t('sewr.web.shell.sign_out', 'Sign out'))}</button></div></nav></header>`
		+ `<div class="main"><main class="page"><section class="card" aria-busy="true"><h2></h2><p class="muted">${esc(LOADING())}</p></section></main></div></div>`;
	const user = esc(t('sewr.core.common.username', 'Username')), password = esc(t('sewr.core.common.password', 'Password'));
	const login = '<main class="login layout"><div class="site-header"><h1 class="brand"></h1><form class="login-form">'
		+ `<input name="username" aria-label="${user}" placeholder="${user}" autocomplete="username" value="root" required>`
		+ `<input name="password" type="password" aria-label="${password}" placeholder="${password}" autocomplete="current-password" autofocus>`
		+ `<button type="submit">${esc(t('sewr.web.screens.login.sign_in', 'Sign in'))}</button></form></div></main>`;
	return `<template id="boot-shell">${shell}</template><template id="boot-login">${login}</template>${tabs}`;
}

// The script after the templates: the frame for the stored session (any
// value, as app.tsx takes it) or the sign-in page; the brand the page's
// host (the router's name comes later); the search and the menu as the
// theme's switches say, read now the stylesheets are in; the menu's pages
// the kept ones, the current page's marked, its title the page's heading
// and card's (a page not in it: no heading, nothing guessed); data-nav as
// nav-mode.ts would set it, measured on the frame itself (nothing has
// painted yet); in a bar, or a narrow window of a theme without a
// sidebar, the bar at the bottom as the login has it
// (tab-bar.tsx's buttons, its sheets the app's to add), and with Find in
// it the menu as Find has it: its search in it, its groups lists. Before the app runs, the skip link goes to the page (not
// to #/), and the sign-in form doesn't submit (a GET with the password).
// Anything amiss: #app left empty, as it was.
export function shellBootScript(): string {
	return `(function(){var d=document,a=d.getElementById('app');try{
var s=JSON.parse(localStorage.getItem(${JSON.stringify(SESSION_KEY)})),m=s!=null&&JSON.parse(localStorage.getItem(${JSON.stringify(MENU_KEY)}));
a.append(d.getElementById(s!=null?'boot-shell':'boot-login').content.cloneNode(true));
a.setAttribute('aria-busy','true');
var q=function(c){return a.querySelector(c)},h=function(n,c,x){var e=d.createElement(n);if(c)e.className=c;if(x!=null)e.textContent=x;return e},
cs=getComputedStyle(d.documentElement),sw=function(n,v){var x=cs.getPropertyValue('--'+n).trim();return v.indexOf(x)>0?x:v[0]},l=a.firstChild;
q('.brand').textContent=location.hostname;
if(s==null)q('form').onsubmit=function(){return false};
else{var p=location.hash.replace(/^#/,'').split('?')[0]||'/',c,o=sw('menu',${JSON.stringify(SWITCHES.menu)}),r=sw('search',${JSON.stringify(SWITCHES.search)});
var y=q('search'),z=q('.search-open');(r==='dialog'?y:z).remove();
if(r==='menu')y.setAttribute('data-place','menu');
q('.session-user').textContent=s.username==null?'':s.username;
var G=m&&m.sid===s.sid?m.groups:[],F=function(){G.forEach(function(g){var i=h('li','menu-group'),u=h('ul'),x,f;
g.pages.forEach(function(e){var n=h('li'),k=h('a',0,e.title);k.setAttribute('href','#'+e.path);if(e.path===p){k.setAttribute('aria-current','page');i.setAttribute('data-current','');c=e}n.append(k);u.append(n)});
if(o==='groups'){x=h('details');x.open=i.hasAttribute('data-current');x.append(h('summary','group-label',g.label),u);i.append(x)}
else if(o==='flyout'){x=h('button','group-label',g.label);x.type='button';f=h('div','menu-flyout');f.id='menu-'+g.group.toLowerCase().replace(/[^a-z0-9]+/g,'-');x.setAttribute('popovertarget',f.id);f.setAttribute('popover','auto');f.append(u);i.append(x,f)}
else i.append(h('span','group-label',g.label),u);
q('.menu>ul').append(i)})};F();
if(c){q('.page-title').textContent=q('h2').textContent=d.title=c.title;c=(${source(pageSlug)})(c.path);if(c)l.setAttribute('data-page',c)}else q('h2').remove();
q('.skip').onclick=function(e){e.preventDefault();var n=q('main');n.tabIndex=-1;n.focus()}}
var w=l.getBoundingClientRect().width;l.setAttribute('data-nav','rail');var t=getComputedStyle(l);
var N=0;if(t.display!=='grid'){l.removeAttribute('data-nav');N=(${source(narrowWindow)})(d.documentElement.clientWidth,parseFloat(cs.fontSize))}else if(!(${source(navFits)})(t.gridTemplateColumns,w))l.setAttribute('data-nav','bar');
if(s!=null&&(N||l.getAttribute('data-nav')==='bar')){var B;try{B=JSON.parse(localStorage.getItem(${JSON.stringify(MENU_CHOICE_KEY)})).bar}catch(e){}
if(${JSON.stringify(BAR_MENUS)}.indexOf(B)<0)B=${JSON.stringify(BAR_MENUS[0])};
if(B!=='menu'){l.setAttribute('data-bar',B);
if(B!=='sections'){z.replaceWith(y);y.setAttribute('data-place','menu');if(o!=='list'){o='list';q('.menu>ul').textContent='';F()}}
var T=d.getElementById('boot-tabs').content.cloneNode(true).firstChild,K=[].slice.call(T.children),S=(${source(barSections)})(G,B);
K.forEach(function(k,i){if(B==='sections'?i>1:i!==(B==='both'?2:3))k.remove()});
S.reverse().forEach(function(g){var k=h('button',0,g.label);k.type='button';if(g.icon)k.setAttribute('data-icon',g.icon);
if(g.pages.some(function(e){return e.path===p}))k.setAttribute('aria-current','true');T.prepend(k)});
l.append(T)}}
}catch(e){a.textContent='';a.removeAttribute('aria-busy')}})()`;
}
