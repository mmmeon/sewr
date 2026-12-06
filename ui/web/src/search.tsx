// Global search (/ or Ctrl+K, or the menu's Search): the pages, settings
// sections and fields the session may open (core's search index). Where it
// opens is the theme's --search switch (core's theme-switches.ts, read by
// shell.tsx): a modal dialog; inline, a field in the menu with the
// results in a popover under it; or in the menu, the menu narrowed to the
// results, by page. Enter or a click opens a result (a
// setting's page with ?focus=, go-focus.ts's goToFocus moves to it).
// Loaded when first opened or focused, with the build's index of the
// built-in forms (web/dev/search-index.ts), not the forms themselves.

import type { PluginPage, SearchAccess, SearchPage } from '@sewr/core';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { escapeCancels } from './focus.ts';
import { SearchList } from './search-list.tsx';
import { useSearch } from './use-search.ts';
import { t } from '@sewr/core';

export interface SearchProps {
	pages: SearchPage[];          // every page, the session's or not
	own?: PluginPage[];           // packages' pages as their definitions have them (intro, form)
	may: (x: SearchAccess) => boolean; // the one access check (core's buildIndex)
	onOpen: (hash: string) => void;    // go to a result (the same address again: to its setting again)
	onClose: () => void;
}

export default function SearchDialog(props: SearchProps) {
	const { onClose } = props;
	const s = useSearch(props);
	const dialog = useRef<HTMLDialogElement>(null);

	useEffect(() => {
		const d = dialog.current;
		if (d && !d.open) d.showModal();
		return () => d?.close();
	}, []);

	return (
		<dialog ref={dialog} class="dialog" aria-labelledby={`${s.id}-l`} onCancel={e => {
			e.preventDefault();
			onClose();
		}} onClick={e => {
			// a click on the backdrop (the dialog itself, outside its box)
			if (e.target === dialog.current) onClose();
		}}>
			<div class="dialog-body">
				<SearchList s={s} label={t('sewr.web.common.search_placeholder', 'Search pages and settings')} onKey={e => s.key(e) || escapeCancels(onClose)(e)} />
			</div>
		</dialog>
	);
}

// Inline: in place of the field shell.tsx shows until this is loaded, with
// what was typed there, and focused as that was. Open while focused;
// Esc clears, then leaves; a result chosen clears it and leaves.
export function SearchInline(props: SearchProps & { initial?: string }) {
	const input = useRef<HTMLInputElement>(null);
	const [focused, setFocused] = useState(true);
	const leave = () => {
		s.setQ('');
		setFocused(false);
		input.current?.blur();
	};
	const s = useSearch({ ...props, onClose: leave }, props.initial);
	useLayoutEffect(() => {
		const i = input.current;
		i?.focus();
		i?.setSelectionRange(i.value.length, i.value.length);
	}, []);
	const open = focused && (s.shown.length > 0 || !!s.q.trim());
	return (
		<SearchList s={s} label={t('sewr.web.common.search_placeholder', 'Search pages and settings')} input={input} open={open}
			onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
			onKey={e => {
				if (s.key(e) || e.key !== 'Escape') return;
				e.preventDefault();
				if (s.q) s.setQ('');
				else leave();
			}} />
	);
}

// In the menu: the field, and while it has a query the results by page in
// the menu's order (pageOrder) in place of the menu's list. As inline:
// what was typed in shell.tsx's field first; Esc clears, then leaves; a
// result chosen clears it.
export function SearchMenu(props: SearchProps & { initial?: string; pageOrder: { path: string; title: string }[] }) {
	const input = useRef<HTMLInputElement>(null);
	const leave = () => {
		s.setQ('');
		input.current?.blur();
	};
	const s = useSearch({ ...props, onClose: leave }, props.initial, props.pageOrder);
	useLayoutEffect(() => {
		const i = input.current;
		i?.focus();
		i?.setSelectionRange(i.value.length, i.value.length);
	}, []);
	return (
		<SearchList s={s} label={t('sewr.web.common.search_placeholder', 'Search pages and settings')} input={input} inMenu
			onKey={e => {
				if (s.key(e) || e.key !== 'Escape') return;
				e.preventDefault();
				if (s.q) s.setQ('');
				else leave();
			}} />
	);
}
