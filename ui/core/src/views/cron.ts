// Scheduled tasks as both clients show them: what the page says, the
// presets, and the crontab with its changes (CronTasks: each change
// written at once, cron restarted, what it did; the task being written,
// its errors as shown and what it says about the schedule).

import {
	type CronEntry, cronCommandNote, cronEntryErrors, cronError, type CronLine, cronLine, type Crontab, type CronUser, describeSchedule, loadCronUsers, loadCrontab,
	saveCrontab,
} from '../cron.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import { type Ubus } from '../client.ts';
import { perLocaleList, t } from '../i18n.ts';
import { around } from './common.ts';
import { aside, protect } from '../locale.ts';
import { sentences } from '../sentences.ts';

// what the page is about: before, the part to stress, after
// the same for a user's crontab: before, the part to stress, after
export const cronNote = (user: string): readonly [string, string, string] => (user === 'root'
	? around(as => sentences(aside('explain', t('sewr.core.views.cron.explain.note_root', 'Commands cron runs on a schedule, {as} (root\'s crontab, /etc/crontabs/root).', { as })), protect('warning', t('sewr.core.views.cron.trust_root', 'A task can do anything root can: only add commands you trust. Changes take effect at once (cron restarts).'))), t('sewr.core.common.as_root', 'as root'))
	: around(as => sentences(aside('explain', t('sewr.core.views.cron.explain.note_user', 'Commands cron runs on a schedule, {as} ({user}\'s crontab, /etc/crontabs/{user}).', { as, user })), protect('warning', t('sewr.core.views.cron.trust_user', 'A task can do anything {user} can, through /bin/sh whatever that user\'s shell is: only add commands you trust. Changes take effect at once (cron restarts).', { user }))), t('sewr.core.views.cron.as_user', 'as {user}', { user })));
export const CRON_NOTE = perLocaleList(() => cronNote('root'));
export const CRON_USER_LABEL = () => t('sewr.core.views.cron.cron_user_label', 'Crontab of');
// a user as the choice shows it
// (OpenWrt's logd has uid 0: its tasks would run as root)
export const cronUserLabel = (u: CronUser) => (u.uid === undefined ? t('sewr.core.views.cron.user_not_in_passwd', '{name} (not in /etc/passwd: cron skips it)', { name: u.name })
	: t('sewr.core.views.cron.user_label', '{root, select, yes {{crontab, select, yes {{name} (uid 0: runs as root)} other {{name} (uid 0: runs as root) (no crontab yet)}}} other {{crontab, select, yes {{name}} other {{name} (no crontab yet)}}}}', { name: u.name, root: u.uid === 0 && u.name !== 'root' ? 'yes' : 'no', crontab: u.crontab ? 'yes' : 'no' }));
export const cronUsersErrorText = (error: string) => t('sewr.core.views.cron.can_t_list_the_users', 'Can\'t list the users, so only root\'s crontab is shown: {error}', { error });
export const NO_TASKS = () => t('sewr.core.views.cron.no_tasks', 'No scheduled tasks.');
export const CRON_RULES = () => aside('explain', t('sewr.core.views.cron.explain.cron_rules', 'Busybox crond: no @reboot or other @ times, no variables (PATH, MAILTO) and no # in a command; a % is passed as it is. Times are the router\'s (System page: time zone).'));
export const cronLoadErrorText = (error: string) => t('sewr.core.views.cron.can_t_read_the_crontab', 'Can\'t read the crontab: {error}', { error });
export const CRON_COMMAND_HELP = () => aside('explain', t('sewr.core.views.cron.explain.cron_command_help', 'Run by /bin/sh as root; output is discarded unless redirected (> /tmp/x.log 2>&1).'));
export const CRON_COMMAND_PLACEHOLDER = () => '/usr/bin/some-script --quiet';
export const CRON_STEPS_HELP = () => aside('hint', t('sewr.core.views.cron.hint.cron_steps_help', '* is every; 1-5 a range, */15 a step, 1,15 a list.'));
export const REMOVE_TASK = { get label() { return t('sewr.core.views.cron.remove_task.label', 'Remove task'); }, get ask() { return t('sewr.core.views.cron.remove_task.ask', 'Remove this task?'); }, get detail() { return t('sewr.core.views.cron.remove_task.detail', 'Cron stops running it at once. ("Turn off" keeps it in the file, commented out.)'); } };
export const CRON_WORDS = {
	get newTask() { return t('sewr.core.views.cron.cron_words.new_task', 'New task'); }, get editTask() { return t('sewr.core.views.cron.cron_words.edit_task', 'Edit task'); }, get schedule() { return t('sewr.core.views.cron.cron_words.schedule', 'Schedule'); }, get command() { return t('sewr.core.views.cron.cron_words.command', 'Command'); }, get addTask() { return t('sewr.core.views.cron.cron_words.add_task', 'Add task'); }, get saveTask() { return t('sewr.core.views.cron.cron_words.save_task', 'Save task'); },
	get preset() { return t('sewr.core.views.cron.cron_words.preset', 'Fill in from a preset…'); }, get asBelow() { return t('sewr.core.views.cron.cron_words.as_below', 'as below'); }, get edit() { return t('sewr.core.common.edit', 'Edit'); }, get remove() { return t('sewr.core.common.remove', 'Remove'); },
};
export const toggleTaskLabel = (e: Pick<CronEntry, 'enabled'>) => (e.enabled ? t('sewr.core.common.turn_off', 'Turn off') : t('sewr.core.common.turn_on', 'Turn on'));

// a new task's schedule, until one's chosen
export const NEW_TASK_FIELDS = ['0', '4', '*', '*', '*'];

export const CRON_PRESETS: [string, string[]][] = perLocaleList((): [string, string[]][] => ([
	[t('sewr.core.views.cron.every_5_minutes', 'Every 5 minutes'), ['*/5', '*', '*', '*', '*']],
	[t('sewr.core.views.cron.every_hour', 'Every hour'), ['0', '*', '*', '*', '*']],
	[t('sewr.core.views.cron.preset_daily', 'Daily at 04:00'), ['0', '4', '*', '*', '*']],
	[t('sewr.core.views.cron.preset_weekly', 'Weekly, Monday 04:00'), ['0', '4', '*', '*', '1']],
	[t('sewr.core.views.cron.preset_monthly', 'Monthly, 1st at 04:00'), ['0', '4', '1', '*', '*']],
]));

// the preset these fields are (undefined: none)
// a preset by its place in CRON_PRESETS (as a select's value: its label is worded)
export const presetOf = (fields: string[]) => {
	const i = CRON_PRESETS.findIndex(([, p]) => p.every((x, j) => x === fields[j]?.trim()));
	return i < 0 ? undefined : String(i);
};

// the lines kept as they are, said (undefined: none)
export function keptLinesText(tab: Crontab): string | undefined {
	const others = tab.lines.filter(l => l.kind === 'other').length;
	const comments = tab.lines.filter(l => l.kind === 'comment').length;
	if (!others && !comments) return undefined;
	if (!others) return t('sewr.core.views.cron.comments_are_kept_as', '{count, plural, one {One comment is kept as it is.} other {# comments are kept as they are.}}', { count: comments });
	if (!comments) {
		return t('sewr.core.views.cron.lines_this_page_cant', '{count, plural, one {One line this page can\'t read as a task (busybox crond may skip it) is kept as it is.} other {# lines this page can\'t read as a task (busybox crond may skip them) are kept as they are.}}', { count: others });
	}
	return t('sewr.core.views.cron.comments_and_lines_kept', '{comments, plural, one {One comment} other {# comments}} and {others, plural, one {one line this page can\'t read as a task (busybox crond may skip it)} other {# lines this page can\'t read as a task (busybox crond may skip them)}} are kept as they are.', { comments, others });
}

// A task as written so far (tried: Save was pressed): the errors to show
// (a part's once it's filled in, all after a Save), what the schedule
// means or how it's written, and a note on the command.
export function cronDraftView(fields: string[], command: string, tried: boolean) {
	const errors = cronEntryErrors(fields, command);
	const bad = errors.fields.some(Boolean) || !!errors.command;
	return {
		bad,
		fields: fields.map((f, i) => (tried || f !== '' ? errors.fields[i] : undefined)),
		command: tried || command !== '' ? errors.command : undefined,
		schedule: errors.fields.some(Boolean) ? CRON_STEPS_HELP() : t('sewr.core.views.cron.runs', 'Runs {schedule}.', { schedule: describeSchedule(fields.map(f => f.trim())) }),
		note: !errors.command ? cronCommandNote(command) : undefined,
	};
}

// an entry's line from its parts
function cronEntry(fields: string[], command: string, enabled: boolean): CronEntry {
	const e = { fields: fields.map(f => f.trim()), command: command.trim(), enabled };
	return { kind: 'entry', ...e, raw: cronLine(e) };
}

// a task being written: where (a task's id, or new), its parts so far
export interface CronDraft {
	at: string;
	fields: string[];
	command: string;
	tried: boolean; // Save was pressed: every error shows
}

interface State {
	user: string;                            // whose crontab: root by default
	users?: CronUser[];                      // the users to choose from (undefined: not listed)
	usersError?: string;
	tab?: Crontab;
	ids: string[];                           // a task's id by its line: the same while it's changed, switched or others go
	loadError?: string;
	busy: boolean;                           // a change is being written
	result?: { ok: boolean; text: string };  // what the last change did
	draft?: CronDraft;
}

// The crontab, and changes to it one at a time: each writes the file (if
// it's still as loaded) and restarts cron. A change that fails loads the
// file again. A task is written in a draft (one at a time), saved from
// what it is when Save is pressed.
export class CronTasks extends PageActions<State> {
	#gen = 0;
	#next = 0;

	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { user: 'root', ids: [], busy: false }, on);
	}

	// The users to choose from (when the session may list them).
	loadUsers = async (): Promise<void> => {
		await this.guard(async () => {
			this.set({ users: await loadCronUsers(this.ubus), usersError: undefined });
		}, e => ({ usersError: cronError(e) }));
	};

	// another user's crontab (unsaved drafts dropped), loaded
	setUser = async (user: string): Promise<void> => {
		if (user === this.state.user || this.state.busy) return;
		this.#gen++;
		this.set({ user, tab: undefined, ids: [], draft: undefined, result: undefined, loadError: undefined });
		await this.load();
	};

	stop(): void {
		super.stop();
		this.#gen++;
	}

	clear(): void {
		if (this.state.result) this.set({ result: undefined });
	}

	// the tasks with their ids and places among the lines
	tasks(): { id: string; entry: CronEntry; index: number }[] {
		const { tab, ids } = this.state;
		return (tab?.lines ?? []).flatMap((l, i) => (l.kind === 'entry' ? [{ id: ids[i], entry: l, index: i }] : []));
	}

	load = async (): Promise<void> => {
		const gen = ++this.#gen;
		await this.guard(async () => {
			const user = this.state.user;
			const tab = await loadCrontab(this.ubus, user === 'root' ? undefined : user);
			if (gen !== this.#gen) return;
			// a line as it was keeps its id (others added or gone around it);
			// a task being written whose line isn't there any more goes
			const ids = this.#carry(tab.lines);
			const d = this.state.draft;
			const gone = !!d && d.at !== 'new' && !ids.includes(d.at);
			const said = this.state.result?.text;
			this.set({
				tab, ids, loadError: undefined,
				...(gone ? {
					draft: undefined,
					result: { ok: false, text: `${said ? `${said.replace(/\.?$/, '.')} ` : ''}${t('sewr.core.views.cron.the_task_you_were_editing', 'The task you were editing isn\'t there any more (changed or removed elsewhere): your edit was dropped.')}` },
				} : {}),
			});
		}, e => (gen === this.#gen ? { loadError: cronError(e) } : {}));
	};

	// --- the task being written

	// a new one, or the task with this id
	write(at: string | 'new'): void {
		const e = this.tasks().find(tv => tv.id === at)?.entry;
		this.set({ result: undefined, draft: { at, fields: [...(e?.fields ?? NEW_TASK_FIELDS)], command: e?.command ?? '', tried: false } });
	}

	cancel = (): void => this.set({ draft: undefined });
	setField = (i: number, v: string): void => this.#draft(d => ({ fields: d.fields.map((x, j) => (j === i ? v : x)) }));
	setCommand = (command: string): void => this.#draft(() => ({ command }));
	setPreset = (at: string): void => {
		const p = /^\d+$/.test(at) ? CRON_PRESETS[Number(at)] : undefined;
		if (p) this.#draft(() => ({ fields: [...p[1]] }));
	};

	// what the draft shows (errors, the schedule in words)
	draftView = (d: CronDraft) => cronDraftView(d.fields, d.command, d.tried);

	// the draft saved (as it is now): true if it was written
	async save(): Promise<boolean> {
		const d = this.state.draft;
		if (!d) return false;
		this.#draft(() => ({ tried: true }));
		if (cronDraftView(d.fields, d.command, true).bad) return false;
		const ok = d.at === 'new'
			? await this.#write((l, ids) => [[...l, cronEntry(d.fields, d.command, true)], [...ids, this.#id()]], protect('state', t('sewr.core.views.cron.task_added', 'Task added.')))
			: await this.#write(this.#replace(d.at, e => cronEntry(d.fields, d.command, e.enabled)), protect('state', t('sewr.core.views.cron.task_saved', 'Task saved.')));
		if (ok) this.set({ draft: undefined });
		return ok;
	}

	#draft(fn: (d: CronDraft) => Partial<CronDraft>) {
		const d = this.state.draft;
		if (d) this.set({ draft: { ...d, ...fn(d) } });
	}

	// --- a task switched off or on, or removed (by its id)

	toggle = (id: string) => {
		const e = this.tasks().find(tv => tv.id === id)?.entry;
		return this.#write(this.#replace(id, x => cronEntry(x.fields, x.command, !x.enabled)), e?.enabled ? protect('state', t('sewr.core.views.cron.task_switched_off', 'Task switched off.')) : protect('state', t('sewr.core.views.cron.task_switched_on', 'Task switched on.')));
	};

	remove = (id: string) => this.#write(this.#replace(id), protect('state', t('sewr.core.views.cron.task_removed', 'Task removed.')));

	// ids for lines loaded: a line the crontab had (the same text) keeps its
	// id, in order; the others get new ones
	#carry(lines: CronLine[]): string[] {
		const old = (this.state.tab?.lines ?? []).map((l, i) => ({ raw: l.raw, id: this.state.ids[i] }));
		return lines.map(l => {
			const k = old.findIndex(o => o.raw === l.raw);
			return k < 0 ? this.#id() : old.splice(k, 1)[0].id;
		});
	}
	#id = () => `t${this.#next++}`;

	// the lines and ids with a task changed, or gone (no fn)
	#replace(id: string, fn?: (e: CronEntry) => CronLine) {
		return (lines: CronLine[], ids: string[]): [CronLine[], string[]] => {
			const at = ids.indexOf(id);
			const keep = (_: unknown, j: number) => j !== at || !!fn;
			return [lines.map((l, j) => (j === at && fn && l.kind === 'entry' ? fn(l) : l)).filter(keep), ids.filter(keep)];
		};
	}

	async #write(change: (lines: CronLine[], ids: string[]) => [CronLine[], string[]], done: string): Promise<boolean> {
		const { tab, ids: before } = this.state;
		if (!tab || this.state.busy) return false;
		const [lines, ids] = change(tab.lines, before);
		this.set({ busy: true, result: undefined });
		let failed = false;
		const ok = await this.guard(async () => {
			const user = this.state.user;
			const r = await saveCrontab(this.ubus, tab, lines, user === 'root' ? undefined : user);
			const had = this.state.users?.find(u => u.name === user);
			this.set({
				...(had && !had.crontab ? { users: this.state.users!.map(u => (u === had ? { ...u, crontab: true } : u)) } : {}),
				tab: r.crontab, ids, busy: false,
				result: { ok: true, text: r.restarted ? done : sentences(done, protect('warning', t('sewr.core.views.cron.cron_didnt_restart', 'Cron didn\'t restart, so it runs the old list until it does (Startup page: restart cron).'))) },
			});
		}, e => {
			failed = true;
			return { busy: false, result: { ok: false, text: cronError(e) } };
		}, { busy: false });
		if (failed && !this.stopped) await this.load();
		return ok;
	}
}
