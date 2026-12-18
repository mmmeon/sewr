// Scheduled tasks: root's crontab (/etc/crontabs/root), or another
// user's (/etc/crontabs/<user>, run by crond as that user), through the
// sewr-cron rpcd plugin (../../../packages/sewr/root/usr/share/rpcd/ucode/
// sewr-cron), as entries: five schedule fields and a command. Lines that
// aren't entries (comments, blank lines, lines busybox crond wouldn't run
// as written) are kept as they are; an entry commented out (# first) is
// shown as a disabled one.
//
// The rules are busybox crond's, which OpenWrt runs: no @reboot or other
// @ times, no variable lines, a # anywhere ends the line (so a command
// can't have one), and a % is passed to the shell as it is (other crons
// make it a line break). The plugin checks every new line by the same
// rules.

import { refusal, Ubus, UbusError, UbusStatus } from './client.ts';
import { callError, PageError } from './errors.ts';
import { perLocaleList, t } from './i18n.ts';
import { protect } from './locale.ts';
import { dayName, formatList, monthName } from './intl.ts';

export class CronError extends PageError {}

export const cronError = (e: unknown) => callError(e);

// --- fields

export const CRON_FIELDS = perLocaleList(() => ([
	{ label: t('sewr.core.cron.minute', 'Minute'), min: 0, max: 59, placeholder: '0–59' },
	{ label: t('sewr.core.cron.hour', 'Hour'), min: 0, max: 23, placeholder: '0–23' },
	{ label: t('sewr.core.cron.day', 'Day'), min: 1, max: 31, placeholder: '1–31' },
	{ label: t('sewr.core.cron.month', 'Month'), min: 1, max: 12, placeholder: '1–12, jan', names: ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] },
	{ label: t('sewr.core.cron.weekday', 'Weekday'), min: 0, max: 6, placeholder: '0–6, sun', names: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] },
] as const));

type Field = (typeof CRON_FIELDS)[number];

function value(s: string, f: Field): number | undefined {
	if (/^[0-9]{1,2}$/.test(s)) {
		const n = Number(s);
		return n >= f.min && n <= f.max ? n : undefined;
	}
	if ('names' in f && /^[A-Za-z]{3}$/.test(s)) {
		const i = (f.names as readonly string[]).indexOf(s.toLowerCase());
		return i >= 0 ? i + f.min : undefined;
	}
	return undefined;
}

// What's wrong with a schedule field (0: minute … 4: weekday); undefined
// if busybox crond reads it as written.
export function cronFieldError(i: number, s: string): string | undefined {
	const f = CRON_FIELDS[i];
	if (s === '') return t('sewr.core.cron.required_for_every', 'Required (* for every)');
	if (!/^[A-Za-z0-9*,/-]+$/.test(s)) return t('sewr.core.cron.only_numbers_names_and', 'Only numbers, names, *, -, / and ,');
	const range = `${f.min}–${f.max}${'names' in f ? ` or ${f.names[0]}–${f.names.at(-1)}` : ''}`;
	for (const item of s.split(',')) {
		const m = item.match(/^([^/]+)(?:\/([1-9][0-9]?))?$/);
		if (!m) return item.includes('/') ? t('sewr.core.cron.a_step_is_1_to', 'A step is /1 to /99, after * or a range (*/5, 8-18/2)') : t('sewr.core.cron.an_empty_part_between_commas', 'An empty part between commas');
		if (m[1] === '*') continue;
		const r = m[1].split('-');
		if (r.length === 1) {
			if (m[2]) return t('sewr.core.cron.a_step_goes_after_or', 'A step goes after * or a range (*/5, 8-18/2), not a single value');
			if (value(r[0], f) === undefined) return t('sewr.core.cron.out_of_range', 'Out of range: {range}', { range });
			continue;
		}
		if (r.length !== 2) return t('sewr.core.cron.a_range_is_from_to', 'A range is from-to (1-5)');
		// from a higher value it wraps around: hour 22-2 is 22, 23, 0, 1, 2
		if (value(r[0], f) === undefined || value(r[1], f) === undefined) return t('sewr.core.cron.out_of_range', 'Out of range: {range}', { range });
	}
	return undefined;
}

// What's wrong with a command; undefined if it's fine.
export function cronCommandError(cmd: string): string | undefined {
	if (cmd.trim() === '') return t('sewr.core.cron.enter_a_command', 'Enter a command');
	if (/[\n\r]/.test(cmd)) return t('sewr.core.cron.one_line_only', 'One line only');
	if (/[\x00-\x08\x0b-\x1f\x7f]/.test(cmd)) return t('sewr.core.common.no_control_characters', 'No control characters');
	if (cmd.includes('#')) return t('sewr.core.cron.no_busybox_crond_ends_the', 'No #: busybox crond ends the line there (use a script for this)');
	if (new TextEncoder().encode(cmd).length > 3900) return t('sewr.core.cron.too_long_put_it_in', 'Too long (put it in a script)');
	return undefined;
}

// a note on a valid command: % isn't special to busybox crond
export const cronCommandNote = (cmd: string) => (cmd.includes('%')
	? protect('warning', t('sewr.core.cron.a_is_passed_to_the', 'A % is passed to the shell as it is (busybox crond doesn\'t make it a line break, as other crons do).')) : undefined);

// --- lines

export interface CronEntry {
	kind: 'entry';
	fields: string[]; // minute, hour, day, month, weekday
	command: string;
	enabled: boolean; // false: commented out (# first)
	raw: string;      // the line as the file has it
}

export type CronLine = CronEntry | { kind: 'comment' | 'blank' | 'other'; raw: string };

const ENTRY = /^[ \t]*(\S+)[ \t]+(\S+)[ \t]+(\S+)[ \t]+(\S+)[ \t]+(\S+)[ \t]+(.*)$/;

function asEntry(line: string, enabled: boolean): CronEntry | undefined {
	const m = line.match(ENTRY);
	if (!m) return undefined;
	const fields = m.slice(1, 6);
	const command = m[6].replace(/[ \t]+$/, '');
	if (fields.some((f, i) => cronFieldError(i, f)) || cronCommandError(command)) return undefined;
	return { kind: 'entry', fields, command, enabled, raw: line };
}

// The lines of a crontab, read the way busybox crond reads them.
export function parseCrontab(text: string): CronLine[] {
	const lines = text.split('\n');
	if (lines.at(-1) === '') lines.pop();
	return lines.map((raw): CronLine => {
		const tv = raw.replace(/^[ \t]+/, '');
		if (tv === '') return { kind: 'blank', raw };
		if (tv.startsWith('#')) {
			// a disabled entry: # and an entry, nothing else
			const e = /[\x00-\x08\x0a-\x1f\x7f]/.test(raw) ? undefined : asEntry(tv.slice(1), false);
			return e ? { ...e, raw } : { kind: 'comment', raw };
		}
		if (/[\x00-\x08\x0a-\x1f\x7f]/.test(raw)) return { kind: 'other', raw };
		return asEntry(raw, true) ?? { kind: 'other', raw };
	});
}

// the line for an entry
export const cronLine = (e: Pick<CronEntry, 'fields' | 'command' | 'enabled'>) => `${e.enabled ? '' : '#'}${e.fields.join(' ')} ${e.command.trim()}`;

// the crontab's text from its lines
export const crontabText = (lines: CronLine[]) => lines.map(l => l.raw).join('\n') + (lines.length ? '\n' : '');

// What's wrong with an entry, by part: fields[i], command.
export function cronEntryErrors(fields: string[], command: string): { fields: (string | undefined)[]; command?: string } {
	return { fields: fields.map((f, i) => cronFieldError(i, f.trim())), command: cronCommandError(command) };
}

// --- when an entry runs, in words

const pad = (n: string) => n.padStart(2, '0');
const num = /^[0-9]{1,2}$/;

function names(s: string, f: 3 | 4): string {
	const one = (v: string) => {
		const n = value(v, CRON_FIELDS[f]);
		return n === undefined ? v : f === 3 ? monthName(n - CRON_FIELDS[f].min) : dayName((n - CRON_FIELDS[f].min) % 7);
	};
	return formatList(s.split(',').map(item => (item.includes('-') && !item.includes('/') ? t('sewr.core.cron.range', '{from} to {to}', { from: one(item.split('-')[0]), to: one(item.split('-')[1]) }) : item.includes('/') ? item : one(item))), 'unit');
}

// "every 5 minutes", "daily at 04:30", "at 03:00 on Monday", or the
// fields as they are when it's more than that
export function describeSchedule(fields: string[]): string {
	const [min, hour, dom, mon, dow] = fields;
	const step = (s: string) => s.match(/^\*\/([0-9]+)$/)?.[1];
	let time: string;
	let at: string | undefined; // a time of day (daily when there are no days)
	if (min === '*' && hour === '*') time = t('sewr.core.cron.every_minute', 'every minute');
	else if (step(min) && hour === '*') time = t('sewr.core.cron.every_minutes', 'every {count} minutes', { count: step(min)! });
	else if (num.test(min) && hour === '*') time = t('sewr.core.cron.hourly_at', 'hourly at :{minute}', { minute: pad(min) });
	else if (step(min) && num.test(hour)) time = t('sewr.core.cron.every_minutes_in_hour', 'every {count} minutes from {hour}:00 to {hour}:59', { count: step(min)!, hour: pad(hour) });
	else if (num.test(min) && step(hour)) time = t('sewr.core.cron.every_hours_at', 'every {count} hours at :{minute}', { count: step(hour)!, minute: pad(min) });
	else if (num.test(min) && num.test(hour)) time = t('sewr.core.cron.at_time', 'at {time}', { time: at = `${pad(hour)}:${pad(min)}` });
	else if (num.test(min) && /^[0-9,]+$/.test(hour)) time = t('sewr.core.cron.at_time', 'at {time}', { time: at = formatList(hour.split(',').map(h => `${pad(h)}:${pad(min)}`), 'unit') });
	else time = t('sewr.core.cron.minute_hour', 'minute {minute}, hour {hour}', { minute: min, hour });
	const days: string[] = [];
	if (dom !== '*') days.push(t('sewr.core.cron.on_day_of_the_month', 'on day {dom} of the month', { dom: dom.replace(/,/g, ', ') }));
	if (mon !== '*') days.push(t('sewr.core.cron.in_months', 'in {months}', { months: names(mon, 3) }));
	if (dow !== '*') days.push(dom !== '*' ? t('sewr.core.cron.or_on_days', 'or on {days}', { days: names(dow, 4) }) : t('sewr.core.cron.on_days', 'on {days}', { days: names(dow, 4) }));
	if (!days.length && at !== undefined) return t('sewr.core.cron.daily_at', 'daily at {time}', { time: at });
	return [time, ...days].join(' ');
}

// --- loading and saving

export interface Crontab {
	lines: CronLine[];
	text: string;
	version: string;
	exists: boolean;
}

// a user's name as the plugin takes it (users from /etc/passwd)
export const isCronUser = (s: string) => /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,31}$/.test(s) && s !== '.' && s !== '..';

export interface CronUser {
	name: string;
	uid?: number;      // undefined: a crontab file with no such user in /etc/passwd
	crontab: boolean;  // a crontab file is there
}

// The users whose crontab the page can show: /etc/passwd's (root first,
// those with a crontab next, then the rest by name), and crontab files
// with no such user (busybox crond skips them). An older sewr without the
// call: root's only.
export async function loadCronUsers(ubus: Ubus): Promise<CronUser[]> {
	let r: any;
	try {
		r = await ubus.call<any>('sewr-cron', 'users');
	} catch (e) {
		if (e instanceof UbusError && e.notFound) return [{ name: 'root', uid: 0, crontab: true }];
		throw e;
	}
	const users: CronUser[] = (Array.isArray(r?.users) ? r.users : [])
		.filter((u: any) => typeof u?.name === 'string' && isCronUser(u.name))
		.map((u: any): CronUser => ({ name: u.name, ...(typeof u.uid === 'number' ? { uid: u.uid } : {}), crontab: u.crontab === true }));
	const unknown: CronUser[] = (Array.isArray(r?.unknown) ? r.unknown : []).filter((n: unknown) => typeof n === 'string' && isCronUser(n))
		.map((name: string) => ({ name, crontab: true }));
	if (!users.some(u => u.name === 'root')) users.push({ name: 'root', uid: 0, crontab: false });
	const rank = (u: CronUser) => (u.name === 'root' ? 0 : u.crontab ? 1 : 2);
	return [...users.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)), ...unknown.sort((a, b) => a.name.localeCompare(b.name))];
}

// user: root's crontab when not given
const userArg = (user?: string) => (user && user !== 'root' ? { user } : {});

export async function loadCrontab(ubus: Ubus, user?: string): Promise<Crontab> {
	if (user !== undefined && !isCronUser(user)) throw new CronError(t('sewr.core.cron.not_a_user_name', 'Not a user name'));
	let r: any;
	try {
		r = await ubus.call<any>('sewr-cron', 'crontab', userArg(user));
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND) && user && user !== 'root') throw new CronError(t('sewr.core.cron.the_router_has_no_user', 'The router has no user {user} any more', { user }));
		throw e;
	}
	if (refusal(r) === 'unreadable') throw new CronError(t('sewr.core.cron.the_router_can_t_read', 'The router can\'t read the crontab (not a file, or longer than {kib} KiB): edit it over SSH', { kib: Math.floor((Number(r.max) || 32768) / 1024) }));
	if (refusal(r)) throw new CronError(t('sewr.core.cron.the_router_refused_to_read', 'The router refused to read the crontab ({refusal})', { refusal: refusal(r) }));
	const text = typeof r?.text === 'string' ? r.text : '';
	return { lines: parseCrontab(text), text, version: String(r?.version ?? ''), exists: r?.exists === true };
}

// Writes the lines if the file is still as loaded, and restarts cron:
// the crontab as written, and whether cron restarted. Throws CronError for
// a conflict or a line the router refused.
export async function saveCrontab(ubus: Ubus, before: Crontab, lines: CronLine[], user?: string): Promise<{ crontab: Crontab; restarted: boolean }> {
	const text = crontabText(lines);
	let r: any;
	try {
		r = await ubus.with({ timeoutMs: 30_000 }).call('sewr-cron', 'set_crontab', { text, version: before.version, ...userArg(user) });
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND)) throw new CronError(t('sewr.core.cron.the_router_has_no_user', 'The router has no user {user} any more', { user: user ?? 'root' }));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.INVALID_ARGUMENT)) throw new CronError(t('sewr.core.cron.the_router_doesn_t_take', 'The router doesn\'t take this crontab (too long?)'));
		// a failure after the write (restarting cron) answers the same
		if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new CronError(t('sewr.core.cron.something_failed_on_the_router', 'Something failed on the router: the crontab may have been written or not; load it again to see'));
		throw e;
	}
	const no = refusal(r);
	if (no === 'conflict') throw new CronError(t('sewr.core.cron.the_crontab_changed_on_the', 'The crontab changed on the router since it was loaded (another tab, LuCI or the shell): it\'s loaded again, make your change once more'));
	if (no === 'invalid_line') throw new CronError(t('sewr.core.cron.router_refuses_line', 'The router doesn\'t take line {line}: {content}', { line: r.line, content: lines[r.line - 1]?.raw ?? '' }));
	if (no) throw new CronError(t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: no }));
	if (typeof r?.version !== 'string') throw new CronError(t('sewr.core.cron.the_router_didn_t_say', 'The router didn\'t say the crontab was written'));
	return { crontab: { lines: parseCrontab(text), text, version: r.version, exists: true }, restarted: r.changed === false || r.restarted === true };
}
