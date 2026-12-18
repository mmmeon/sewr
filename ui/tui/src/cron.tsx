import { t } from '@sewr/core';
// Scheduled tasks: root's crontab, or another user's (chosen at the top,
// from /etc/passwd's), as tasks, a row each (when it runs, off
// or on); opened, its line and Edit, Turn off/on and Remove (asked
// first). A task being written takes the place of its row (a new one at
// the end): a preset, the five schedule parts, the command, what they
// mean and what's wrong, Save and Cancel. Each change writes the file
// and restarts cron at once. Core's words and controller (views/cron.ts:
// the draft too, so Save takes it as it is when pressed), as on the web.

import {
	CANCEL, CRON_COMMAND_HELP, CRON_COMMAND_PLACEHOLDER, CRON_FIELDS, CRON_PRESETS, CRON_RULES, CRON_USER_LABEL, CRON_WORDS, cronAccess, type CronDraft,
	cronLoadErrorText, cronNote, CronTasks, cronUserLabel, cronUsersErrorText, describeSchedule, keptLinesText, NO_TASKS, presetOf, REMOVE_TASK, SAVING,
	toggleTaskLabel,
} from '@sewr/core';
import { Text } from './ink-text.tsx';
import { useEffect, useState } from 'react';
import { useAccess, useController, useReloadWhenLive, useStore } from './hooks.ts';
import { type Entry, ItemsView } from './items.tsx';
import { askAbout, keyHint, useKeys, usePageInput } from './keys.ts';
import { LoadFailed, Status, type ViewProps } from './parts.tsx';
import { G, SEP } from './glyphs.ts';

const CHECKS = Object.values(cronAccess);
const CUSTOM = '~';

export function CronView({ ubus, onExpired, width, height }: ViewProps) {
	const access = useAccess(ubus, CHECKS, onExpired);
	const tasks = useController(() => new CronTasks(ubus), [ubus], { expired: onExpired });
	const { tab, loadError, busy, result, draft, user, users, usersError } = useStore(tasks);
	useEffect(() => void tasks.load(), [tasks]);
	const canList = access.known && access.may(cronAccess.users);
	useEffect(() => {
		if (canList) void tasks.loadUsers();
	}, [tasks, canList]);
	useReloadWhenLive(() => !tasks.state.tab && !tasks.state.loadError, () => void tasks.load());
	const [focus, setFocus] = useState<{ key: string }>();
	const { ask } = useKeys();
	const canWrite = access.may(cronAccess.write);
	const write = (at: string) => {
		tasks.write(at);
		setFocus({ key: 'd-preset' });
	};
	usePageInput(input => {
		if (input === 'r' && !draft) void tasks.load();
		else if (input === 'n' && canWrite && tab && !draft && !busy) write('new');
	});

	const draftLines = (d: CronDraft): Entry[] => {
		const v = tasks.draftView(d);
		return [
			{ key: 'd-head', heading: d.at === 'new' ? CRON_WORDS.newTask : CRON_WORDS.editTask },
			{
				key: 'd-preset', field: {
					field: { option: 'preset', label: CRON_WORDS.schedule, type: 'select', choices: [[CUSTOM, CRON_WORDS.asBelow], ...CRON_PRESETS.map(([l], i): [string, string] => [String(i), l])] },
					value: presetOf(d.fields) ?? CUSTOM, set: l => tasks.setPreset(String(l)), busy, unset: false,
				},
			},
			...CRON_FIELDS.map((f, i): Entry => ({
				key: `d-f${i}`, field: {
					field: { option: `f${i}`, label: f.label, type: 'text', placeholder: f.placeholder }, value: d.fields[i], error: v.fields[i], busy,
					set: x => tasks.setField(i, String(x)),
				},
			})),
			{ key: 'd-schedule', node: () => <Text dimColor wrap="truncate">  {v.schedule}</Text> },
			{
				key: 'd-cmd', field: {
					field: { option: 'command', label: CRON_WORDS.command, type: 'text', placeholder: CRON_COMMAND_PLACEHOLDER(), help: CRON_COMMAND_HELP(), raw: true },
					value: d.command, error: v.command, busy, set: x => tasks.setCommand(String(x)), submit: () => void tasks.save(),
				},
			},
			...(v.note ? [{ key: 'd-note', note: { text: v.note, color: 'yellow' } }] : []),
			{ key: 'd-save', action: { label: busy ? SAVING() : d.at === 'new' ? CRON_WORDS.addTask : CRON_WORDS.saveTask, disabled: busy, run: () => void tasks.save() } },
			{ key: 'd-cancel', action: { label: CANCEL(), disabled: busy, run: tasks.cancel } },
		];
	};

	const entries: Entry[] = [];
	if (users && users.length > 1) {
		entries.push({
			key: 'user', field: {
				field: { option: 'user', label: CRON_USER_LABEL(), type: 'select', choices: users.map((u): [string, string] => [u.name, cronUserLabel(u)]) },
				value: user, set: u => void tasks.setUser(String(u)), busy: busy || !!draft, unset: false,
			},
		});
	}
	if (usersError) entries.push({ key: 'users-error', note: { text: cronUsersErrorText(usersError), color: 'red' } });
	if (tab) {
		const list = tasks.tasks();
		if (!list.length) entries.push({ key: 'none', note: { text: NO_TASKS(), dim: true } });
		for (const { id, entry: e } of list) {
			if (draft?.at === id) {
				entries.push(...draftLines(draft));
				continue;
			}
			entries.push({
				key: id,
				row: {
					line: on => (
						<Text>
							<Text inverse={on} bold dimColor={!e.enabled}>{describeSchedule(e.fields)}</Text>
							{!e.enabled && <Text color="yellow">{SEP}{t('sewr.tui.cron.task_off', 'off')}</Text>}
							<Text dimColor>{SEP}{e.command}</Text>
						</Text>
					),
					lines: [<Text wrap="truncate">{e.fields.join(' ')} {e.command}</Text>],
					actions: canWrite ? [
						{ label: CRON_WORDS.edit, disabled: busy || !!draft, run: () => write(id) },
						{ label: toggleTaskLabel(e), disabled: busy || !!draft, run: () => void tasks.toggle(id) },
						{
							label: `${CRON_WORDS.remove}${G.ellipsis}`, disabled: busy || !!draft, run: () => {
								tasks.clear();
								askAbout(ask, REMOVE_TASK, () => void tasks.remove(id));
							},
						},
					] : [],
				},
			});
		}
		const kept = keptLinesText(tab);
		if (kept) entries.push({ key: 'kept', note: { text: kept, dim: true } });
		if (canWrite) {
			if (draft?.at === 'new') entries.push(...draftLines(draft));
			else entries.push({ key: 'add', action: { label: CRON_WORDS.addTask, disabled: busy || !!draft, run: () => write('new') } });
		}
		if (result) entries.push({ key: 'result', note: { text: result.text, color: result.ok ? undefined : 'red', dim: result.ok } });
		entries.push({ key: 'rules', note: { text: CRON_RULES(), dim: true } });
	}
	return (
		<ItemsView entries={entries} width={width} height={height} focus={focus} keys={[canWrite && !draft ? keyHint('n', t('sewr.tui.keys.hint.new_task', 'new task')) : '', !draft ? keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh')) : ''].filter(Boolean).join(SEP)}
			status={!tab && (loadError ? <LoadFailed text={cronLoadErrorText(loadError)} /> : <Status data={undefined} />)}
			before={[{ text: cronNote(user).join(''), dim: true }]} />
	);
}
