// The notices' list, in their details (notices.tsx): the summary's
// notice's detail and actions, then the rest's; each with Dismiss; an
// action that asks first asks here. Loaded with it: what opens a page from
// a notice.

import type { Notice, NoticeAction, Notices } from '@sewr/core';
import { useState } from 'preact/hooks';
import { ConfirmBox, useConfirm } from './confirm.tsx';
import { NoticeItems, type NoticeListProps } from './notices.tsx';
import { t } from '@sewr/core';

// an action's doing: its source's, or a page opened
export function noticeAction(notices: Notices, n: Notice, a: NoticeAction) {
	if (a.disabled) return;
	if (a.run) notices.run(n.id, a.run);
	if (a.go) location.hash = `#${a.go.path}${a.go.query ? `?${new URLSearchParams(a.go.query)}` : ''}`;
}

export default function NoticeList({ lead, rest, store }: NoticeListProps) {
	const confirm = useConfirm<string>();
	const [asked, setAsked] = useState<{ n: Notice; a: NoticeAction }>();
	const act = (n: Notice, a: NoticeAction, e: MouseEvent) => {
		if (!a.ask) return noticeAction(store, n, a);
		setAsked({ n, a });
		confirm.ask(`${n.id}#${a.label}`, e);
	};
	return <NoticeItems lead={lead} rest={rest} body={n => <>
		{n.detail && <p class="muted small">{n.detail}</p>}
		<div class="actions">
			{n.actions?.map(a => (a.href
				? <a key={a.label} href={a.href} target="_blank" rel="noopener noreferrer">{a.label}</a>
				: <button key={a.label} class="link" disabled={a.disabled} onClick={e => act(n, a, e)}>{a.label}</button>))}
			<button class="link secondary" onClick={() => store.dismiss(n.id)}>{t('sewr.web.notice-list.dismiss', 'Dismiss')}</button>
		</div>
		{asked?.n.id === n.id && confirm.asking === `${n.id}#${asked.a.label}` && (
			<ConfirmBox label={asked.a.label} strong={asked.a.ask?.strong} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel}
				confirm={asked.a.label} onConfirm={e => confirm.accept(e) && noticeAction(store, n, asked.a)}>
				<p>{asked.a.ask?.text}</p>
			</ConfirmBox>
		)}
	</>} />;
}
