// sewr settings, Menu: the menu a narrow window gets, and what the pages
// are grouped by, sewr's own groups, what they're about, or groups of the
// user's (core's menu-groups.ts). Each change is kept at once: the
// account's where the router keeps the login's preferences, else this
// browser's.

import { type AccountPrefsStore, asOwnGroups, BAR_MENUS, type BarMenu, GROUP_NAME_MAX, menuGroups, moveGroup, NOTICE_SETTING_WORDS as W, OWN_GROUPS_MAX, type OwnGroup, type PageInfo, placePage, protect, t } from '@sewr/core';
import { useRef, useState } from 'preact/hooks';
import { setMenuChoice, useMenuChoice } from '../menu-choice.ts';

const barLabel = (b: BarMenu) => {
	switch (b) {
		case 'both': return t('sewr.web.screens.settings-menu.both', 'Sections and Find, at the bottom');
		case 'sections': return t('sewr.web.screens.settings-menu.sections', 'Sections, at the bottom');
		case 'find': return t('sewr.web.screens.settings-menu.find', 'Find, at the bottom');
		default: return t('sewr.web.screens.settings-menu.menu', 'Menu button, at the top');
	}
};

export function MenuCard({ account, pages }: { account?: AccountPrefsStore; pages: PageInfo[] }) {
	const choice = useMenuChoice();
	const own = Array.isArray(choice.groups) ? choice.groups : undefined;
	const how = own ? 'own' : choice.groups ? 'thing' : 'sewr';
	// (the user's groups, while another grouping is tried: back as they were)
	const before = useRef<OwnGroup[]>(undefined);
	if (own) before.current = own;
	const set = (groups: 'thing' | OwnGroup[] | undefined) => setMenuChoice({ groups }, account);
	return (
		<section class="card">
			<h2>{t('sewr.core.page-tabs.menu', 'Menu')}</h2>
			<fieldset class="fields">
				<div class="field">
					<label for="menu-bar">{t('sewr.web.screens.settings-menu.narrow', 'In a narrow window')}</label>
					<select id="menu-bar" value={choice.bar ?? BAR_MENUS[0]} aria-describedby="menu-bar-help" onChange={e => setMenuChoice({ bar: e.currentTarget.value as BarMenu }, account)}>
						{BAR_MENUS.map(b => <option key={b} value={b}>{barLabel(b)}</option>)}
					</select>
					<p class="help" id="menu-bar-help" data-aside="explain">{t('sewr.web.screens.settings-menu.explain.narrow', 'On a phone, or a window too narrow for a sidebar. A look without a Menu button shows its own menu for that one. Find opens every page at once, with the search under them.')}</p>
				</div>
				<div class="field">
					<label for="menu-groups">{t('sewr.web.screens.settings-menu.groups', 'Pages grouped')}</label>
					<select id="menu-groups" value={how} onChange={e => {
						const v = e.currentTarget.value;
						set(v === 'own' ? before.current ?? asOwnGroups(menuGroups(pages, choice.groups)) : v === 'thing' ? 'thing' : undefined);
					}}>
						<option value="sewr">{t('sewr.web.screens.settings-menu.by_sewr', 'As sewr has them')}</option>
						<option value="thing">{t('sewr.web.screens.settings-menu.by_thing', 'By what they are about')}</option>
						<option value="own">{t('sewr.web.screens.settings-menu.by_own', 'My own groups')}</option>
					</select>
				</div>
			</fieldset>
			<p class="muted small">{account ? W.kept(account.state.user) : protect('state', t('sewr.web.screens.settings.kept_in_this_browser_for', 'Kept in this browser, for this router.'))}</p>
			{own && <OwnGroups own={own} pages={pages} set={set} />}
		</section>
	);
}

// the user's groups: each one's name, place and pages, a page's group
// chosen beside it; then the pages in none of them
function OwnGroups({ own, pages, set }: { own: OwnGroup[]; pages: PageInfo[]; set: (g: OwnGroup[]) => void }) {
	const [said, say] = useState('');
	const box = useRef<HTMLDivElement>(null);
	// (the first of them that's there)
	const focus = (...selectors: string[]) => requestAnimationFrame(() => {
		for (const s of selectors) {
			const el = box.current?.querySelector<HTMLElement>(s);
			if (el) return el.focus();
		}
	});
	const place = (p: PageInfo, at: number | undefined) => <li key={p.path}>
		<div class="menu-page">
			<label for={`menu-page${p.path}`}>{p.title}</label>
			<select id={`menu-page${p.path}`} value={at ?? ''} onChange={e => {
				const to = e.currentTarget.value === '' ? undefined : Number(e.currentTarget.value);
				set(placePage(own, p.path, to));
				say(protect('state', t('sewr.web.screens.settings-menu.moved', '{title} moved.', { title: p.title })));
				focus(`[id="menu-page${p.path}"]`);
			}}>
				{own.map((g, i) => <option key={i} value={i}>{g.name}</option>)}
				<option value="">{t('sewr.web.screens.settings-menu.none', 'None')}</option>
			</select>
		</div>
	</li>;
	const placed = new Set(own.flatMap(g => g.pages));
	const rest = pages.filter(p => !placed.has(p.path));
	const newName = () => {
		for (let n = own.length + 1; ; n++) {
			const name = t('sewr.web.screens.settings-menu.new_name', 'Group {n}', { n });
			if (!own.some(g => g.name === name)) return name;
		}
	};
	return <div ref={box} class="menu-own">
		<p class="help" data-aside="explain">{t('sewr.web.screens.settings-menu.explain.own', 'The first ones are in the bar at the bottom, as many as fit; every group is in Find or More.')}</p>
		{own.map((g, i) => <fieldset class="card-part" key={i} aria-label={g.name}>
			<div class="field">
				<label for={`menu-group-${i}`}>{t('sewr.web.screens.settings-menu.name', 'Group name')}</label>
				<input id={`menu-group-${i}`} type="text" maxLength={GROUP_NAME_MAX} value={g.name} onChange={e => {
					const name = e.currentTarget.value.trim();
					// (a group has a name: an empty one is put back)
					if (!name) e.currentTarget.value = g.name;
					else set(own.map((x, j) => (j === i ? { ...x, name } : x)));
				}} />
			</div>
			{(() => {
				const here = g.pages.flatMap(path => pages.find(p => p.path === path) ?? []);
				return here.length ? <ul class="items">{here.map(p => place(p, i))}</ul>
					: <p class="muted">{protect('state', t('sewr.web.screens.settings-menu.empty', 'No pages, so it isn\'t in the menu.'))}</p>;
			})()}
			<div class="actions">
				<button type="button" class="secondary" disabled={i === 0} aria-label={t('sewr.web.form.move_up', 'Move {title} up', { title: g.name })} data-up={i} onClick={() => {
					set(moveGroup(own, i, -1));
					focus(`[data-up="${i - 1}"]:enabled`, `[data-down="${i - 1}"]`);
				}}>↑</button>
				<button type="button" class="secondary" disabled={i === own.length - 1} aria-label={t('sewr.web.form.move_down', 'Move {title} down', { title: g.name })} data-down={i} onClick={() => {
					set(moveGroup(own, i, 1));
					focus(`[data-down="${i + 1}"]:enabled`, `[data-up="${i + 1}"]`);
				}}>↓</button>
				<button type="button" class="secondary" aria-label={t('sewr.web.screens.settings-menu.remove_group', 'Remove the group {name}', { name: g.name })} onClick={() => {
					set(own.filter((_, j) => j !== i));
					say(protect('state', t('sewr.web.screens.settings-menu.removed', '{name} removed; its pages are in sewr\'s own groups.', { name: g.name })));
					focus('[data-add]');
				}}>{t('sewr.core.common.remove', 'Remove')}</button>
			</div>
		</fieldset>)}
		{rest.length > 0 && <div class="card-part">
			<h3>{t('sewr.web.screens.settings-menu.unplaced', 'In none of them')}</h3>
			<p class="help">{t('sewr.web.screens.settings-menu.unplaced_where', 'In sewr\'s own groups, after yours.')}</p>
			<ul class="items">{rest.map(p => place(p, undefined))}</ul>
		</div>}
		<div class="card-part actions">
			<button type="button" data-add disabled={own.length >= OWN_GROUPS_MAX} onClick={() => {
				set([...own, { name: newName(), pages: [] }]);
				focus(`#menu-group-${own.length}`);
			}}>{t('sewr.web.screens.settings-menu.add', 'Add a group')}</button>
		</div>
		<p class="sr-only" role="status">{said}</p>
	</div>;
}
