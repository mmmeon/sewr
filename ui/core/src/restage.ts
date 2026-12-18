// Staged changes lost with a session, staged again in the next one.
//
// rpcd keeps staged changes per session and drops them with it (after
// the login's timeout without a call, or a restart of the router), so a
// new login starts with nothing staged. A client that kept what was staged
// when its session ended (Changes' last state) stages it again once signed
// in, config by config, and keeps it only where the result is exactly what
// was staged before: the config, read afterwards, must be its snapshot
// (snapshot.ts: as read after the last Save, staged changes included).
// Anything else (a commit elsewhere meanwhile, an add that got another
// name, a config found changed before) and that config's changes are
// reverted and said lost. Moves and renames aren't staged again at all.
//
// Adds get their names again because libuci names an anonymous section by
// its place and type: the same adds on the same committed config give the
// same names, and the snapshot check makes sure they did.

import { rawOf, replay } from './form.ts';
import type { StagedSnapshots } from './snapshot.ts';
import { UbusError, UbusStatus, type Uci, type UciChange, type UciChanges, type UciValue } from './client.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

export interface Restaged {
	restored: string[]; // configs staged again as they were
	lost: string[];     // configs whose changes couldn't be
}

// the operations staged again; others (order, rename) lose their config's changes
const AGAIN = new Set(['add', 'set', 'remove', 'list-add', 'list-del']);

const notFound = (e: unknown) => e instanceof UbusError && e.hasStatus(UbusStatus.NOT_FOUND);

// One config's lost changes, staged on what's committed now: adds and
// removed sections in their order (false if an add gets another name),
// then each changed option set to its value with all the changes on it
// (a list as a whole: rpcd has no list-add of its own).
async function stageAgain(uci: Uci, config: string, list: UciChange[]): Promise<boolean> {
	if (list.some(([op]) => !AGAIN.has(op))) return false;
	const final = replay((await uci.sections(config)).map(rawOf), list);
	const touched = new Map<string, Set<string>>();
	for (const [op, section, option, value] of list) {
		if (op === 'add') {
			if (await uci.add(config, String(option)) !== section) return false;
		} else if (op === 'set' && value === undefined && typeof option === 'string') {
			// a named add: its type where a value would be
			await uci.add(config, option, {}, section);
		} else if (op === 'remove' && option === undefined) {
			await uci.delete(config, section);
		} else if (typeof option === 'string') {
			if (!touched.has(section)) touched.set(section, new Set());
			touched.get(section)!.add(option);
		} else return false;
	}
	for (const [section, options] of touched) {
		const x = final.find(s => s.name === section);
		if (!x) continue; // removed after
		const set: Record<string, UciValue> = {};
		for (const o of options) {
			const v = x.options[o];
			if (v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)) set[o] = v;
			// removed (or emptied): gone already where it never was
			else await uci.delete(config, section, o).catch(e => {
				if (!notFound(e)) throw e;
			});
		}
		if (Object.keys(set).length) await uci.set(config, section, set);
	}
	return true;
}

// what's said when staging the changes again failed as a whole (what's
// said when the session ended is sessionEndedText, in views/changes.ts)
export const RESTAGE_FAILED = () => protect('error', t('sewr.core.restage.restage_failed', 'Your unapplied changes couldn\'t be staged again: they were lost with the session.'));

// what's said after staging again
export function restagedText(r: Restaged): string | undefined {
	const parts: string[] = [];
	if (r.restored.length) parts.push(protect('state', t('sewr.core.restage.your_unapplied_changes_to_were', 'Your unapplied changes to {configs} were staged again.', { configs: r.restored.join(', ') })));
	if (r.lost.length) parts.push(protect('error', t('sewr.core.restage.to_couldn_t_be_the', '{restored, select, yes {Those to {configs} couldn\'t be: the router\'s settings changed meanwhile (or they moved entries), so they\'re gone.} other {Your unapplied changes to {configs} couldn\'t be: the router\'s settings changed meanwhile (or they moved entries), so they\'re gone.}}', { restored: r.restored.length ? 'yes' : 'no', configs: r.lost.join(', ') })));
	return parts.join(' ') || undefined;
}

// Stages lost (by config) again in this session; a config that has
// changes staged already is left alone (and counted lost).
export async function restage(uci: Uci, lost: UciChanges, snapshots: StagedSnapshots): Promise<Restaged> {
	const out: Restaged = { restored: [], lost: [] };
	const now = await uci.changes();
	const staged: string[] = [];
	const drop = async (config: string) => {
		await uci.revert(config).catch(() => {});
		snapshots.forget(config);
		out.lost.push(config);
	};
	for (const [config, list] of Object.entries(lost)) {
		if (!list.length) continue;
		if (now[config]?.length) {
			out.lost.push(config);
			continue;
		}
		let ok = false;
		try {
			ok = snapshots.has(config) && await stageAgain(uci, config, list);
		} catch {
			// a call failed: nothing of it kept
		}
		if (ok) staged.push(config);
		else await drop(config);
	}
	if (!staged.length) return out;
	const check = await snapshots.check(uci);
	for (const config of staged)
		if (check.changed.includes(config) || check.unchecked.includes(config)) await drop(config);
		else out.restored.push(config);
	return out;
}
