// The notices (core's Notices, docs/notifications.md) as the web shows
// them, under the header on every page while there are any: a details
// whose summary is the most urgent that isn't info and how many more (the
// count when all are info), the same shut or open. Open, that notice's
// detail and actions, then the rest, each with its line, detail, actions
// and Dismiss (notice-list.tsx: loaded before it's needed, with what opens
// a page and what writes a dismissal; without it, each one's own actions).
// Escape shuts it. Two live regions, always there: an alert for a bad
// notice, a status for the others, each saying a notice as it's raised
// (the store's fresh), never a running one's progress, and emptied once
// that notice is gone.
//
// Where the theme says (--notices: toast), all that sits in a corner of
// the window instead, each notice as it's raised shown above it a while
// (notice-toasts.tsx, a chunk of its own).

import { type Notice, noticeLine, type Notices, noticeText, protect, t } from '@sewr/core';
import type { ComponentChildren, ComponentType } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { escapeCancels } from './focus.ts';
import { onChunkError, retryable } from './pwa.ts';
import { useStore } from './hooks.ts';
import { useSwitch } from './switches.ts';

export interface NoticeListProps {
	lead?: Notice;
	rest: Notice[];
	store: Notices;
}

// as base.css colours them (running and info: as text)
const stateOf = (n: Notice) => (n.tone === 'bad' || n.tone === 'warn' || n.tone === 'ok' ? n.tone : undefined);

// (tried again on the next open after it failed)
const importList = retryable(() => import('./notice-list.tsx'));

// what's under the summary: its notice's body, then the rest, each its
// line and its body (what a list gives: detail, actions)
export function NoticeItems({ lead, rest, body }: { lead?: Notice; rest: Notice[]; body: (n: Notice) => ComponentChildren }) {
	const first = lead && body(lead);
	return <>
		{first && <div>{first}</div>}
		{rest.length > 0 && <ul class="items">{rest.map(n => <li key={n.id}>
			<p data-state={stateOf(n)}>{noticeText(n)}</p>
			{body(n)}
		</li>)}</ul>}
	</>;
}

// without the list's code: a notice's own actions (what opens a page or asks is the list's)
const ownActions = (store: Notices) => (n: Notice) => {
	const run = n.actions?.filter(a => a.run && !a.go && !a.ask);
	return run?.length ? <div class="actions">{run.map(a =>
		<button key={a.label} class="link" disabled={a.disabled} onClick={() => store.run(n.id, a.run!)}>{a.label}</button>)}</div> : null;
};

export function NoticesSection({ notices }: { notices: Notices }) {
	const { notices: all } = useStore(notices);
	const { top, rest } = noticeLine(all);
	const [List, setList] = useState<ComponentType<NoticeListProps>>();
	// the list's code couldn't be had (the router away, no service worker
	// keeping it): each one's own actions, until it can
	const [failed, setFailed] = useState(false);
	// what's under the summary is made only while it's open (a running
	// notice changes each second)
	const [open, setOpen] = useState(false);
	const load = () => importList().then(m => {
		setList(() => m.default);
		setFailed(false);
	}, (e: unknown) => {
		setFailed(true);
		void onChunkError(e);
	});
	// had before it's needed: once there's a notice, while the router answers
	const any = all.length > 0;
	useEffect(() => {
		if (any && !List) void load();
		// (gone, the details goes; back, it's shut)
		if (!any) setOpen(false);
	}, [any]);
	const toggled = (e: Event) => {
		const now = (e.currentTarget as HTMLDetailsElement).open;
		setOpen(now);
		if (now && !List) void load();
	};
	const escape = (e: KeyboardEvent) => {
		const d = e.currentTarget as HTMLDetailsElement;
		if (d.open) escapeCancels(() => {
			d.open = false;
			d.querySelector('summary')?.focus();
		})(e);
	};
	const wanted = useSwitch('notices') === 'toast';
	// the corner's code, in a chunk of its own once a theme asks for it (the
	// notices wait for it; failing, they stay at the top)
	const [Toasts, setToasts] = useState<typeof import('./notice-toasts.tsx')>();
	const [noToasts, setNoToasts] = useState(false);
	useEffect(() => {
		if (wanted && !Toasts) import('./notice-toasts.tsx').then(m => setToasts(() => m), () => setNoToasts(true));
	}, [wanted]);
	const toast = wanted && !noToasts;
	const details = useRef<HTMLDetailsElement>(null);
	const section = any && <section class="notices" aria-label={t('sewr.core.common.notices', 'Notices')} data-place={toast ? 'toast' : undefined}>
			<details ref={details} onToggle={toggled} onKeyDown={escape}>
				<summary>{top ? <><span data-state={stateOf(top)}>{noticeText(top)}</span>{rest.length > 0 && <span class="muted"> · {t('sewr.core.common.count_more', '{count} more', { count: rest.length })}</span>}</> : t('sewr.web.notices.notice_count', '{count, plural, one {{count} notice} other {{count} notices}}', { count: all.length })}</summary>
				{open && (List ? <List lead={top} rest={rest} store={notices} /> : <>
					{failed && <p class="muted">{protect('error', t('sewr.web.notices.couldn_t_load_the_full', 'Couldn\'t load the full list.'))}</p>}
					<NoticeItems lead={top} rest={rest} body={ownActions(notices)} />
				</>)}
			</details>
		</section>;
	const openList = () => {
		const d = details.current;
		if (!d) return;
		d.open = true;
		d.querySelector('summary')?.focus();
	};
	return <>
		<Announce notices={notices} />
		{toast ? any && Toasts && <Toasts.Corner all={all} onOpen={openList}>{section}</Toasts.Corner> : section}
	</>;
}

const SILENT = { alert: false, text: '', id: '' };

// the live regions: the most urgent notice raised since they last spoke,
// in the one that fits (the other emptied); said again when raised again;
// emptied once it's gone, so nothing says a notice that no longer is. A
// burst (sign-in's notices, raised one after another) is collected until
// the next frame, then its most urgent said: not the last raised
function Announce({ notices }: { notices: Notices }) {
	const [said, setSaid] = useState(SILENT);
	useEffect(() => {
		let frame = 0;
		const burst = new Set<string>();
		const off = notices.subscribe(() => {
			const fresh = notices.fresh();
			if (!fresh.length) {
				setSaid(s => (s.id && !notices.state.notices.some(x => x.id === s.id) ? SILENT : s));
				return;
			}
			for (const n of fresh) burst.add(n.id);
			setSaid(SILENT);
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				// (the notices shown are most urgent first; one gone meanwhile isn't said)
				const n = notices.state.notices.find(x => burst.has(x.id));
				burst.clear();
				if (n) setSaid({ alert: n.tone === 'bad', text: n.title, id: n.id });
			});
		});
		return () => {
			off();
			cancelAnimationFrame(frame);
		};
	}, [notices]);
	return <>
		<p class="sr-only" role="status">{said.alert ? '' : said.text}</p>
		<p class="sr-only" role="alert">{said.alert ? said.text : ''}</p>
	</>;
}
