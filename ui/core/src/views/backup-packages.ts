// The Backup page's offer after a restore: the packages the installed
// packages' list (sysupgrade -k, /etc/backup/installed_packages.txt) has
// and the router doesn't, those added after the image ticked, the image's
// own and those the router couldn't tell not (reinstallOffer). The
// list's date is said first, and Forget this list drops an offer that's
// no longer wanted (offered again once an install of it went through).
// Installing them is the Software
// page's job (PackageActions: one apk add of the names ticked), asked
// first, with the question's names as its confirmation. Forgetting the
// list removes the file, and the offer with it (asked first, the list's
// time its confirmation). Nothing on the router reinstalls from the list.

import { forgetPackageList, loadPackageList, type PackageFrom, type PackageList, reinstallOffer } from '../backup.ts';
import type { Ubus } from '../client.ts';
import { callError, methodMissing } from '../errors.ts';
import { formatDateTime } from '../intl.ts';
import { packageRisk, UPGRADE_NAMES_MAX } from '../packages.ts';
import { type ActionOptions, jobOk, listNames, type PackageJob } from '../package-job.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import type { Client } from './common.ts';
import { packageActionKey, type PackageActions } from './packages.ts';
import { t } from '../i18n.ts';
import { protect } from '../locale.ts';

// the install's key (PackageActions' starting and error)
export const REINSTALL_KEY = packageActionKey('install', ['', '']);

export const REINSTALL_TITLE = () => t('sewr.core.views.backup-packages.title', 'Packages from the backup');
export const REINSTALL_WORDS = {
	get install() { return t('sewr.core.views.backup-packages.install_ticked', 'Install ticked…'); },
	starting: (simulate: boolean) => t('sewr.core.views.backup-packages.starting', '{simulate, select, yes {Simulating…} other {Installing…}}', { simulate: simulate ? 'yes' : 'no' }),
	get readOnly() { return t('sewr.core.views.backup-packages.read_only', 'Your account may not install packages (the sewr-packages group\'s write grant).'); },
	get forget() { return t('sewr.core.views.backup-packages.forget_button', 'Forget this list…'); },
	get forgetting() { return t('sewr.core.views.backup-packages.forgetting', 'Forgetting…'); },
	get askedChanged() { return protect('error', t('sewr.core.views.backup-packages.asked_changed', 'What\'s ticked changed since you were asked: ask again.')); },
	get afterInstall() { return protect('state', t('sewr.core.views.backup-packages.after_install', 'The install went through: forget the list now?')); },
	get listChanged() { return protect('error', t('sewr.core.views.backup-packages.list_changed', 'The list changed since you were asked: ask again.')); },
};

// what the list says of where a package came from
export const fromText = (from: PackageFrom) => t('sewr.core.views.backup-packages.from', '{from, select, overlay {added after the image} rom {came with the image} other {the router couldn\'t tell whether it came with the image}}', { from });

// what's said above the offer: the list (its date first), what it has the
// router doesn't, and what's ticked
export function reinstallIntro(list: PackageList, missing: number, added: number): string {
	const time = list.time !== undefined ? formatDateTime(new Date(list.time * 1000)) : 'none';
	const head = t('sewr.core.views.backup-packages.intro_head', '{time, select, none {{count, plural, =0 {A list of installed packages (/etc/backup/installed_packages.txt, which a restore of a backup made with it puts back) has no package the router doesn\'t have.} one {A list of installed packages (/etc/backup/installed_packages.txt, which a restore of a backup made with it puts back) has one package the router doesn\'t have: ticked, it\'s installed by name, at the version the package lists have now, from the repositories the router has.} other {A list of installed packages (/etc/backup/installed_packages.txt, which a restore of a backup made with it puts back) has # packages the router doesn\'t have: those ticked are installed by name, at the versions the package lists have now, from the repositories the router has.}}} other {{count, plural, =0 {A list written {time} of installed packages (/etc/backup/installed_packages.txt, which a restore of a backup made with it puts back) has no package the router doesn\'t have.} one {A list written {time} of installed packages (/etc/backup/installed_packages.txt, which a restore of a backup made with it puts back) has one package the router doesn\'t have: ticked, it\'s installed by name, at the version the package lists have now, from the repositories the router has.} other {A list written {time} of installed packages (/etc/backup/installed_packages.txt, which a restore of a backup made with it puts back) has # packages the router doesn\'t have: those ticked are installed by name, at the versions the package lists have now, from the repositories the router has.}}}}',
		{ time, count: missing });
	if (!missing) return head;
	const ticked = missing === 1
			? t('sewr.core.views.backup-packages.one_ticked', '{added, select, yes {It was added after the firmware image, so it\'s ticked.} other {It came with the firmware image (or the router couldn\'t tell), so it isn\'t ticked: another image may have dropped or renamed it.}}', { added: added ? 'yes' : 'no' })
		: added
			? t('sewr.core.views.backup-packages.added_ticked', 'Those added after the firmware image are ticked; the image\'s own aren\'t, as another image may have dropped or renamed them.')
			: t('sewr.core.views.backup-packages.none_added', 'None of them was added after the firmware image, so nothing is ticked: the image\'s own may have been dropped or renamed in another image.');
	return `${head} ${ticked}`;
}

interface ReinstallState {
	list?: PackageList;
	absent?: true;      // the router has no package_list (an older sewr, or the demo)
	loadError?: string;
	picked: string[];   // ticked, in the offer's order
	loading: boolean;   // being read (again: after a job, the offer waits for it)
	forgetting: boolean;
	error?: string;     // why an install or a forget asked for didn't start (a question no longer what's on the page, a refusal)
}

// the offer's rows: the added ones first, each with whether it's ticked
export function reinstallRows(s: Pick<ReinstallState, 'list' | 'picked'>) {
	if (!s.list) return [];
	const { added, other } = reinstallOffer(s.list);
	const from = new Map(s.list.packages.map(p => [p.name, p.from]));
	const on = new Set(s.picked);
	return [...added, ...other].map(name => ({ name, from: from.get(name)!, picked: on.has(name) }));
}

// the intro for the state as it is
export const reinstallIntroOf = (s: Pick<ReinstallState, 'list' | 'picked'>) => {
	const rows = reinstallRows(s);
	return s.list ? reinstallIntro(s.list, rows.length, rows.filter(r => r.from === 'overlay').length) : '';
};

// What's asked before installing those ticked (undefined: none ticked):
// its names (what install takes as its confirmation), and refused where
// they're more than one job takes.
export function reinstallQuestion(s: Pick<ReinstallState, 'list' | 'picked'>, client: Client, opts: ActionOptions = {}) {
	const names = reinstallRows(s).filter(r => r.picked).map(r => r.name);
	if (!names.length) return undefined;
	const simulate = opts.simulate ? 'yes' : 'no';
	const label = protect('confirm', t('sewr.core.views.backup-packages.install_label', '{simulate, select, yes {{count, plural, one {Simulate installing {name}} other {Simulate installing # packages}}} other {{count, plural, one {Install {name}} other {Install # packages}}}}', { simulate, count: names.length, name: names[0] }));
	const risks = [...new Set(names.map(n => packageRisk('install', n, client, { opts })).filter(r => r.ask && r.text).map(r => r.text!))];
	const refused = names.length > UPGRADE_NAMES_MAX;
	return {
		label, names, strong: false, refused,
		ask: refused ? t('sewr.core.views.backup-packages.too_many', 'At most {max} packages install at once: untick some.', { max: UPGRADE_NAMES_MAX }) : t('sewr.core.common.action_now', '{label} now?', { label }),
		detail: [
			t('sewr.core.views.backup-packages.question_detail_simulate', '{simulate, select, yes {{names}. apk says what it would install, with what they need, at the versions the package lists have now; nothing changes.} other {{names}. apk installs what they need too, at the versions the package lists have now; their scripts run as root.}}', { simulate, names: listNames(names, 8) }),
			...risks,
		].join(' '),
	};
}

// What's asked before forgetting the list: its time is the confirmation.
export const forgetQuestion = (list: PackageList) => ({
	label: t('sewr.core.views.backup-packages.forget_label', 'Forget the list'),
	ask: t('sewr.core.views.backup-packages.forget_ask', 'Forget the list of installed packages?'),
	detail: t('sewr.core.views.backup-packages.forget_detail', '/etc/backup/installed_packages.txt goes from the router, and this offer with it. Nothing installed changes; a backup made with the list later writes a new one.'),
	strong: false,
	time: list.time,
});

// The list as the router has it now, the offer ticked as said above, the
// install of those ticked, and forgetting the list.
export class PackageReinstall extends PageActions<ReinstallState> {
	#loaded = false;

	constructor(ubus: Ubus, on?: PageOn) {
		super(ubus, { picked: [], loading: false, forgetting: false }, on);
	}

	// (again after a job: those still missing keep their ticks)
	load = async (): Promise<void> => {
		this.set({ loading: true });
		await this.guard(async () => {
			let list: PackageList;
			try {
				list = await loadPackageList(this.ubus);
			} catch (e) {
				// no such method here: nothing to offer, said nowhere
				if (methodMissing(e)) return this.set({ absent: true, loadError: undefined });
				throw e;
			}
			const { added, other } = reinstallOffer(list);
			const missing = new Set([...added, ...other]);
			const picked = this.#loaded ? this.state.picked.filter(n => missing.has(n)) : added;
			this.#loaded = true;
			this.set({ list, picked, loadError: undefined, absent: undefined });
		}, e => ({ loadError: callError(e) }));
		this.set({ loading: false });
	};

	pick = (name: string, on: boolean): void => {
		const rows = reinstallRows({ list: this.state.list, picked: on ? [...this.state.picked, name] : this.state.picked.filter(n => n !== name) });
		this.set({ picked: rows.filter(r => r.picked).map(r => r.name), error: undefined });
	};

	// Starts the install of those ticked: confirmed is the names the
	// question listed (reinstallQuestion's), and must be what's ticked still
	// (else nothing is sent, and that's said). Its failure is said under
	// REINSTALL_KEY.
	install = async (actions: PackageActions, client: Client, confirmed: readonly string[]): Promise<boolean> => {
		const q = reinstallQuestion(this.state, client, actions.options('install'));
		if (q?.refused) return false;
		if (!q || q.names.length !== confirmed.length || q.names.some((n, i) => n !== confirmed[i])) {
			this.set({ error: REINSTALL_WORDS.askedChanged });
			return false;
		}
		this.set({ error: undefined });
		return actions.act('install', q.names, {}, REINSTALL_KEY);
	};

	// Forgets the list asked about (time: forgetQuestion's): another list
	// loaded since, and nothing is sent (that's said).
	forget = async (time: number | undefined): Promise<void> => {
		const list = this.state.list;
		if (this.state.forgetting || !list?.exists) return;
		if (list.time !== time) return this.set({ error: REINSTALL_WORDS.listChanged });
		this.set({ forgetting: true, error: undefined });
		await this.guard(async () => {
			await forgetPackageList(this.ubus, time);
			this.set({ list: { exists: false, packages: [], skipped: 0 }, picked: [] });
		}, e => ({ error: t('sewr.core.views.backup-packages.couldnt_forget', 'Couldn\'t forget the list: {error}', { error: callError(e) }) }));
		this.set({ forgetting: false });
		// refused (another list there now, busy): what's there read again
		if (this.state.error && !this.stopped) await this.load();
	};
}

// whether to offer forgetting the list after job (the install this page
// started, ended well, not simulated)
export const forgetAfterInstall = (job: PackageJob | undefined, ours: boolean) =>
	!!job && ours && job.action === 'install' && !job.opts?.simulate && jobOk(job);

export const reinstallLoadErrorText = (error: string) => t('sewr.core.views.backup-packages.load_error', 'Can\'t read the list of installed packages: {error}', { error });
