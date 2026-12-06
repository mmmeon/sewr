// A settings page's form while it's on screen, the same in both clients:
// core's FormState, loaded again whenever the staged changes went away or
// came back (revert, apply, rollback), keeping the user's edits on the
// sections as they are now. While it has edits, the bar's Apply waits
// (onEditing); what a load finds about the staged changes goes to the bar
// (onRisk); when another tab takes over editing, the unsaved edits go.
// A module of its own, so it loads with the settings pages.

import { inFlight, type Ubus, Uci } from './client.ts';
import { type Changes } from './changes.ts';
import type { FormDef } from './form.ts';
import { FormState, type FormView } from './form-state.ts';
import type { BaseHooks } from './hooks.ts';
import type { Risk, StagedSnapshots } from './snapshot.ts';
import { t } from './i18n.ts';

// what the page hands the form
export interface SettingsFormEnv {
	ubus: Ubus;
	onExpired: (message?: string) => void;
	changes: Changes;
	onEditing: (editing: boolean) => void;
	onRisk: (risk: Risk | undefined) => void;
	snapshots: StagedSnapshots;
	writable: boolean; // the session may change it, here (the edit lock)
}

export interface SettingsForm<C> {
	form: FormState<C>;
	view: FormView;
	settling: boolean;           // an apply is under way: no edits
	focus?: { key: string };     // the row to go to
	goTo: (key: string) => void; // opens a row and moves to it
}

export const EDITED_ELSEWHERE = () => t('sewr.core.settings-form.edited_elsewhere', 'Settings are now edited in another tab, so your unsaved edits here were discarded: make them there.');

export function settingsFormHook({ useState, useEffect, useStore }: BaseHooks) {
	return function useSettingsForm<C>(def: FormDef<C>, { ubus, onExpired, changes, onEditing, onRisk, snapshots, writable }: SettingsFormEnv): SettingsForm<C> {
		const [form] = useState(() => new FormState(new Uci(ubus), def, { changes, onExpired, snapshots }));
		const view = useStore(form);
		useEffect(() => () => form.stop(), [form]);
		const staged = useStore(changes);
		const settling = inFlight(staged.apply);
		const [focus, setFocus] = useState<{ key: string } | undefined>(undefined);
		useEffect(() => {
			// a Save under way loads again itself when it ends
			if (!settling && !form.state.saving) void form.load();
		}, [staged.count, settling]);
		useEffect(() => onEditing(view.dirty), [view.dirty]);
		useEffect(() => {
			if (view.loaded) onRisk(view.risk);
		}, [view.risk, view.loaded]);
		useEffect(() => () => onEditing(false), []);
		// another tab took over editing: what wasn't saved here is gone
		useEffect(() => {
			if (!writable) form.discard(EDITED_ELSEWHERE());
		}, [writable]);
		return { form, view, settling, focus, goTo: key => setFocus({ key }) };
	};
}

// Several forms on one page (Administration's SSH and web servers): the
// shell hears one "editing" (any has edits) and one risk (the worst).
// part(key): what one form reports to.
// the warning for several forms at once: the worst of theirs
export const worstRisk = (risks: (Risk | undefined)[]): Risk | undefined =>
	(risks.includes('changed') ? 'changed' : risks.includes('unchecked') ? 'unchecked' : undefined);

export function formReportsHook({ useState, useEffect }: BaseHooks) {
	return function useFormReports({ onEditing, onRisk }: Pick<SettingsFormEnv, 'onEditing' | 'onRisk'>) {
		const [dirty, setDirty] = useState<Record<string, boolean>>({});
		const [risks, setRisks] = useState<Record<string, Risk | undefined> | undefined>(undefined);
		useEffect(() => onEditing(Object.values(dirty).some(Boolean)), [dirty]);
		useEffect(() => {
			if (risks) onRisk(worstRisk(Object.values(risks)));
		}, [risks]);
		return {
			part: (key: string): Pick<SettingsFormEnv, 'onEditing' | 'onRisk'> => ({
				onEditing: d => setDirty(x => (x[key] === d ? x : { ...x, [key]: d })),
				onRisk: r => setRisks(x => ({ ...x, [key]: r })),
			}),
		};
	};
}
