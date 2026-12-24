// The bar at the bottom of a narrow window (data-bar on the layout:
// base.css), as the login has the menu (core's BAR_MENUS): the sections,
// each a button opening its pages in a sheet above it (a native popover:
// Esc, a tap outside and the focus are the browser's), and beside them
// Find, or More and Search; or Find alone, with the way back to the last
// page. Find opens the shell's own menu as a sheet, every page in a grid
// and the search's field under it (shell.tsx, --search: menu's). The field
// isn't focused then: a phone's keyboard would cover the grid, so it comes
// when the field is tapped, and the sheet goes above it.

import { type BarMenu, barSections, type MenuGroup, t } from '@sewr/core';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

interface Props {
	bar: Exclude<BarMenu, 'menu'>;
	groups: MenuGroup[];
	path: string;
	session: ComponentChildren; // who's signed in, and Sign out
	onSearch: () => void;
	onFind: () => void;         // Find opens: the search's code, before its field is tapped
}

const has = (groups: MenuGroup[], path: string) => groups.some(g => g.pages.some(p => p.path === path));
const toggle = () => document.querySelector<HTMLInputElement>('.menu-toggle input');

// Find opened or shut (the menu's own toggle, out of sight then: base.css
// shows the menu by it); with the field, for / and Ctrl+K
export function openFind(open: boolean, field = false) {
	const box = toggle();
	if (!box || box.checked === open && !field) return;
	box.checked = open;
	box.dispatchEvent(new Event('change', { bubbles: true }));
	if (open) document.querySelector<HTMLElement>(field ? '.menu .search input' : '.menu')?.focus();
}

export function TabBar({ bar, groups, path, session, onSearch, onFind }: Props) {
	const tabs = barSections(groups, bar);
	const rest = groups.filter(g => !tabs.includes(g));
	const button = (id: string, icon: string | undefined, label: string, of: MenuGroup[], more?: ComponentChildren) => <>
		<button type="button" data-icon={icon} popovertarget={`tab-${id}`} aria-current={has(of, path) ? 'true' : undefined}>{label}</button>
		<div id={`tab-${id}`} popover="auto" class="tab-sheet">
			{of.map(g => <section key={g.group} aria-label={g.label}>
				<span class="group-label">{g.label}</span>
				<ul>{g.pages.map(p => <li key={p.path}><a href={`#${p.path}`} aria-current={p.path === path ? 'page' : undefined}
					onClick={e => (e.currentTarget.closest('[popover]') as HTMLElement | null)?.hidePopover()}>{p.title}</a></li>)}</ul>
			</section>)}
			{more}
		</div>
	</>;
	return (
		<nav class="tab-bar" aria-label={t('sewr.web.tab-bar.sections', 'Sections')}>
			{tabs.map(g => button(g.group, g.icon, g.label, [g]))}
			{bar === 'sections' ? <>
				{button('more', 'more', t('sewr.web.tab-bar.more', 'More'), rest, <div class="session">{session}</div>)}
				<button type="button" data-icon="find" aria-haspopup="dialog" onClick={onSearch}>{t('sewr.core.common.search_action', 'Search')}</button>
			</> : <Find path={path} groups={groups} current={bar === 'both' && has(rest, path)} alone={bar === 'find'} onFind={onFind} />}
		</nav>
	);
}

function Find({ path, groups, current, alone, onFind }: { path: string; groups: MenuGroup[]; current: boolean; alone: boolean; onFind: () => void }) {
	const [open, setOpen] = useState(false);
	const button = useRef<HTMLButtonElement>(null);
	// the toggle is made anew for each page, shut
	useEffect(() => {
		setOpen(!!toggle()?.checked);
		const changed = (e: Event) => e.target === toggle() && setOpen(toggle()!.checked);
		addEventListener('change', changed);
		return () => removeEventListener('change', changed);
	}, [path]);
	useEffect(() => () => openFind(false), []);
	useEffect(() => {
		if (!open) return;
		onFind();
		// (Esc with something typed, or in the field, is the search's own)
		const key = (e: KeyboardEvent) => {
			if (e.key !== 'Escape' || e.defaultPrevented) return;
			openFind(false);
			button.current?.focus();
		};
		// a tap outside it, focus gone from it, a page chosen (the one
		// that's open too: its address doesn't change then)
		const out = (e: Event) => {
			const at = e.target as Element;
			if (!at.closest?.('.menu') && !button.current?.contains(at)) openFind(false);
		};
		const chosen = (e: Event) => (e.target as Element).closest('.menu a') && openFind(false);
		// what the on-screen keyboard covers of the window: the page is laid
		// out as if it weren't there
		const v = window.visualViewport, root = document.documentElement;
		const fit = () => v && root.style.setProperty('--keyboard', `${v.scale > 1.01 ? 0 : Math.max(0, Math.round(innerHeight - v.height - v.offsetTop))}px`);
		addEventListener('keydown', key);
		addEventListener('pointerdown', out);
		addEventListener('focusin', out);
		addEventListener('click', chosen);
		v?.addEventListener('resize', fit);
		v?.addEventListener('scroll', fit);
		return () => {
			removeEventListener('keydown', key);
			removeEventListener('pointerdown', out);
			removeEventListener('focusin', out);
			removeEventListener('click', chosen);
			v?.removeEventListener('resize', fit);
			v?.removeEventListener('scroll', fit);
			root.style.removeProperty('--keyboard');
		};
	}, [open]);
	// the page before this one, for the way back
	const seen = useRef<{ now?: string; before?: string }>({});
	if (seen.current.now !== path) seen.current = { now: path, before: seen.current.now };
	const before = groups.flatMap(g => g.pages).find(p => p.path === seen.current.before);
	return <>
		<button ref={button} type="button" data-icon={alone && open ? undefined : 'find'} aria-expanded={open} aria-current={current ? 'true' : undefined} onClick={() => openFind(!open)}>
			{!alone ? t('sewr.web.tab-bar.find', 'Find') : open ? t('sewr.core.common.close', 'Close') : t('sewr.web.tab-bar.go_to', 'Go to a page or setting')}
		</button>
		{alone && before && !open && <a href={`#${before.path}`} data-icon="back" aria-label={t('sewr.web.tab-bar.back_to', 'Back to {title}', { title: before.title })}>{before.title}</a>}
	</>;
}
