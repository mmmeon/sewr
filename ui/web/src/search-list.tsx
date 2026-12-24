// The search's markup, the same wherever it opens (the theme contract's
// .search, ui/README.md): the field, a combobox over one listbox of the
// results by kind, each group headed by its .group-label, the words found
// marked. A theme lays it out: groups or one list (hide .group-label),
// one column or one per kind (by data-kind), the marks shown or not.
// Inline (--search: inline), the label is out of sight and what's under
// the field is a popover, shown while open. In the menu (--search: menu),
// the results by page are in the menu itself, its list hidden (base.css)
// while the field has a query.

import { markParts, matchRanges, protect, t } from '@sewr/core';
import type { ComponentChildren, RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';
import { LIMIT, type SearchState } from './use-search.ts';

interface Props {
	s: SearchState;
	label: string;
	onKey: (e: KeyboardEvent) => void;
	input?: RefObject<HTMLInputElement | null>;
	// inline: the popover's state (undefined: in a dialog, always shown)
	open?: boolean;
	// in the menu, in place of its list while there's a query (--search: menu)
	inMenu?: boolean;
	onFocus?: () => void;
	onBlur?: () => void;
}

export function SearchList({ s, label, onKey, input, open, inMenu, onFocus, onBlur }: Props) {
	const { id, q, groups, shown, results, at } = s;
	const inline = open !== undefined || !!inMenu;
	const list = useRef<HTMLDivElement>(null);
	const popover = useRef<HTMLDivElement>(null);
	const expanded = shown.length > 0 && open !== false;
	useEffect(() => {
		list.current?.querySelector(`[aria-selected="true"]`)?.scrollIntoView({ block: 'nearest' });
	}, [at, groups, open]);
	useLayoutEffect(() => {
		const p = popover.current;
		if (!p?.isConnected) return;
		if (open && !p.matches(':popover-open')) p.showPopover();
		else if (!open && p.matches(':popover-open')) p.hidePopover();
	}, [open]);
	const said = !q.trim() ? '' : results
		? results === LIMIT ? protect('state', t('sewr.web.search-list.results_or_more', '{count, plural, one {# or more result} other {# or more results}}', { count: results }))
			: protect('state', t('sewr.web.search-list.results', '{count, plural, one {# result} other {# results}}', { count: results }))
		: protect('state', t('sewr.core.common.nothing_found', 'Nothing found.'));
	let i = 0;
	const under: ComponentChildren = <>
		<p class="muted small" id={`${id}-h`} data-aside="hint">{t('sewr.web.search-list.hint.keys', '↑/↓ choose, Enter opens, Esc {inline, select, yes {clears} other {closes}}', { inline: inline ? 'yes' : 'no' })}</p>
		{shown.length > 0 && <div ref={list} id={`${id}-r`} role="listbox" aria-labelledby={`${id}-l`} class="search-results">
			{groups.map(g => (
				<div key={g.label} role="group" aria-labelledby={`${id}-g-${g.label}`} class={'recent' in g ? 'search-group search-recent' : 'search-group'} data-kind={g.kind}>
					<div class="group-label" id={`${id}-g-${g.label}`}>{g.label}</div>
					{g.entries.map(e => {
						const n = i++;
						return (
							// (the input keeps focus: the chosen option is its activedescendant;
							// a press on one doesn't take it, so an inline search stays open)
							<div key={e.id} id={s.option(n)} role="option" data-path={e.path} aria-selected={n === at} data-kind={e.kind}
								onMouseMove={() => n !== at && s.setAt(n)} onMouseDown={ev => ev.preventDefault()} onClick={() => s.open(e)}>
								<span class="search-title">{markParts(e.title, matchRanges(e.title, q)).map(([tv, m], k) => (m ? <mark key={k}>{tv}</mark> : tv))}</span>
								<span class="search-crumb">{e.crumb}</span>
							</div>
						);
					})}
				</div>
			))}
		</div>}
		{/* the count for a screen reader; nothing found, for everyone */}
		<p class={q.trim() && !results ? 'muted' : 'sr-only'} role="status">{said}</p>
	</>;
	return (
		<search class="search" data-place={inMenu ? 'menu' : undefined}>
			<label id={`${id}-l`} for={`${id}-i`} class={inline ? 'sr-only' : undefined}>{label}</label>
			<input ref={input} id={`${id}-i`} type="text" role="combobox" autocomplete="off" spellcheck={false} autoFocus={!inline} value={q}
				placeholder={inline ? t('sewr.core.common.search_prompt', 'Search') : undefined} aria-keyshortcuts={inline ? '/ Control+K' : undefined}
				aria-expanded={expanded} aria-controls={expanded ? `${id}-r` : undefined} aria-autocomplete="list"
				aria-activedescendant={expanded ? s.option(at) : undefined} aria-describedby={inMenu && !q.trim() ? undefined : `${id}-h`}
				onInput={e => s.setQ((e.target as HTMLInputElement).value)} onKeyDown={onKey} onFocus={onFocus} onBlur={onBlur} />
			{inMenu ? (q.trim() ? under : null) : open !== undefined ? <div ref={popover} popover="manual">{under}</div> : under}
		</search>
	);
}
