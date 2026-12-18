// Scheduled tasks: root's crontab, or another user's (chosen from
// /etc/passwd's), as entries (schedule and command),
// added, edited, switched off and on, and removed one at a time; each
// change writes the file and restarts cron at once. Lines that aren't
// entries are kept as they are. What it says, the task being written and
// the changes are core's (views/cron.ts), as in the terminal.

import {
	CANCEL, CRON_COMMAND_HELP, CRON_COMMAND_PLACEHOLDER, CRON_FIELDS, CRON_PRESETS, CRON_RULES, CRON_USER_LABEL, CRON_WORDS, cronAccess, type CronDraft,
	cronLoadErrorText, cronNote, CronTasks, cronUserLabel, cronUsersErrorText, describeSchedule, keptLinesText, NO_TASKS, pageTitle, REMOVE_TASK, SAVING,
	toggleTaskLabel,
} from '@sewr/core';
import { useEffect, useId, useRef } from 'preact/hooks';
import { ConfirmBox, useConfirm } from '../confirm.tsx';
import type { ScreenProps } from '../pages.ts';
import { PagePending } from '../parts.tsx';
import { useController, useStore } from '../hooks.ts';
import { useAccess } from '../screen-hooks.ts';
import { t } from '@sewr/core';

const CHECKS = Object.values(cronAccess);

export default function CronScreen({ ubus, onExpired }: ScreenProps) {
	const access = useAccess(ubus, CHECKS, onExpired);
	const tasks = useController(() => new CronTasks(ubus), [ubus], { expired: onExpired });
	const { tab, loadError, busy, result, draft, user, users, usersError } = useStore(tasks);
	useEffect(() => void tasks.load(), [tasks]);
	const confirm = useConfirm<string>();
	const userId = useId();

	const canWrite = access.may(cronAccess.write);
	const canList = access.known && access.may(cronAccess.users);
	useEffect(() => {
		if (canList) void tasks.loadUsers();
	}, [tasks, canList]);
	const note = cronNote(user);

	const chooser = users && users.length > 1 && (
		<div class="field">
			<label for={userId}>{CRON_USER_LABEL()}</label>
			<select id={userId} value={user} disabled={busy || !!draft} onChange={e => void tasks.setUser((e.target as HTMLSelectElement).value)}>
				{users.map(u => <option key={u.name} value={u.name}>{cronUserLabel(u)}</option>)}
			</select>
		</div>
	);
	if (loadError && !tab) return <main class="page">{chooser}<p class="error" data-state="bad" role="alert">{cronLoadErrorText(loadError)} <button class="link" onClick={() => void tasks.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p></main>;
	if (!tab || !access.known) return <PagePending title={pageTitle('/cron')} />;
	const entries = tasks.tasks();
	const kept = keptLinesText(tab);
	const write = (at: string) => {
		confirm.cancel();
		tasks.write(at);
	};

	return (
		<main class="page">
			<section class="card">
				<h2>{pageTitle('/cron')}</h2>
				{chooser}
				{usersError && <p class="error" data-state="bad">{cronUsersErrorText(usersError)}</p>}
				<p class="muted">{note[0]}<strong>{note[1]}</strong>{note[2]}</p>
				{entries.length === 0 ? <p class="muted" data-state="empty">{NO_TASKS()}</p>
					: <ul class="items" aria-label={t('sewr.core.pages.title.scheduled_tasks', 'Scheduled tasks')}>
						{entries.map(({ id, entry: e }) => (
							<li key={id} data-disabled={!e.enabled || undefined}>
								{draft?.at === id ? <EntryForm tasks={tasks} draft={draft} busy={busy} /> : <>
									<div class="item-head">
										<strong>{describeSchedule(e.fields)}</strong>
										{!e.enabled && <span class="muted" data-state="disabled">{t('sewr.web.screens.cron.task_off', 'off')}</span>}
										{canWrite && <div class="item-actions">
											<button type="button" class="link" disabled={busy || !!draft} aria-label={t('sewr.web.screens.cron.edit_the_task', 'Edit the task {command}', { command: e.command })} onClick={() => write(id)}>{CRON_WORDS.edit}</button>
											<button type="button" class="link" disabled={busy || !!draft}
												aria-label={t('sewr.web.screens.cron.toggle_the_task', '{enabled, select, yes {Turn off the task {command}} other {Turn on the task {command}}}', { enabled: e.enabled ? 'yes' : 'no', command: e.command })} onClick={() => void tasks.toggle(id)}>
												{toggleTaskLabel(e)}</button>
											<button type="button" class="link" disabled={busy || !!draft} aria-expanded={confirm.asking === id}
												aria-label={t('sewr.web.screens.cron.remove_the_task', 'Remove the task {command}', { command: e.command })} onClick={ev => confirm.ask(id, ev)}>{CRON_WORDS.remove}</button>
										</div>}
									</div>
									<span class="mono small cron-line">{e.fields.join(' ')} <span class="cron-command">{e.command}</span></span>
									{confirm.asking === id && <ConfirmBox label={t('sewr.web.screens.cron.remove_task_confirm', 'Remove the task')} hint={confirm.hint} cancelRef={confirm.cancelRef} onCancel={confirm.cancel}
										confirm={REMOVE_TASK.label} disabled={busy} onConfirm={ev => confirm.accept(ev) && void tasks.remove(id)}>
										<p><strong>{REMOVE_TASK.ask}</strong> {REMOVE_TASK.detail}</p>
									</ConfirmBox>}
								</>}
							</li>
						))}
					</ul>}
				{kept && <p class="muted small">{kept}</p>}
				{canWrite && (draft?.at === 'new'
					? <EntryForm tasks={tasks} draft={draft} busy={busy} />
					: <div class="actions">
						<button type="button" disabled={busy || !!draft} onClick={() => write('new')}>{CRON_WORDS.addTask}</button>
					</div>)}
				{result && <p class={result.ok ? 'muted' : 'error'} data-state={result.ok ? 'ok' : 'bad'} role={result.ok ? 'status' : 'alert'}>{result.text}</p>}
			</section>
			{CRON_RULES() && <p class="muted small">{CRON_RULES()}</p>}
		</main>
	);
}

function EntryForm({ tasks, draft, busy }: { tasks: CronTasks; draft: CronDraft; busy: boolean }) {
	const id = useId();
	const first = useRef<HTMLSelectElement>(null);
	useEffect(() => first.current?.focus(), []);
	const v = tasks.draftView(draft);
	const isNew = draft.at === 'new';
	const submit = (e: SubmitEvent) => {
		e.preventDefault();
		void tasks.save();
	};
	return (
		<form class="flow card-part" onSubmit={submit} noValidate aria-label={isNew ? CRON_WORDS.newTask : CRON_WORDS.editTask}>
			<div class="field">
				<label for={`${id}-preset`}>{CRON_WORDS.schedule}</label>
				<select ref={first} id={`${id}-preset`} disabled={busy} value="" onChange={e => tasks.setPreset((e.target as HTMLSelectElement).value)}>
					<option value="">{CRON_WORDS.preset}</option>
					{CRON_PRESETS.map(([label], i) => <option key={i} value={String(i)}>{label}</option>)}
				</select>
			</div>
			<div class="cron-fields">
				{CRON_FIELDS.map((f, i) => (
					<div class="field" key={f.label}>
						<label for={`${id}-f${i}`}>{f.label}</label>
						<input id={`${id}-f${i}`} type="text" class="mono" autocomplete="off" autoCapitalize="off" spellcheck={false} placeholder={f.placeholder}
							value={draft.fields[i]} disabled={busy} aria-invalid={v.fields[i] ? true : undefined} aria-describedby={v.fields[i] ? `${id}-f${i}-error` : undefined}
							onInput={e => tasks.setField(i, (e.target as HTMLInputElement).value)} />
						{v.fields[i] && <p class="field-error" id={`${id}-f${i}-error`}>{v.fields[i]}</p>}
					</div>
				))}
			</div>
			<p class="help muted" aria-live="polite">{v.schedule}</p>
			<div class="field">
				<label for={`${id}-cmd`}>{CRON_WORDS.command}</label>
				<input id={`${id}-cmd`} type="text" class="mono" autocomplete="off" autoCapitalize="off" spellcheck={false} value={draft.command} disabled={busy}
					placeholder={CRON_COMMAND_PLACEHOLDER()} aria-invalid={v.command ? true : undefined}
					aria-describedby={`${id}-cmd-help${v.command ? ` ${id}-cmd-error` : ''}`}
					onInput={e => tasks.setCommand((e.target as HTMLInputElement).value)} />
				<p class="help muted" id={`${id}-cmd-help`}>{CRON_COMMAND_HELP()}</p>
				{v.command && <p class="field-error" id={`${id}-cmd-error`}>{v.command}</p>}
				{v.note && <p class="help notice" data-state="warn">{v.note}</p>}
			</div>
			<div class="actions">
				<button type="submit" disabled={busy}>{busy ? SAVING() : isNew ? CRON_WORDS.addTask : CRON_WORDS.saveTask}</button>
				<button type="button" class="secondary" disabled={busy} onClick={tasks.cancel}>{CANCEL()}</button>
			</div>
		</form>
	);
}
