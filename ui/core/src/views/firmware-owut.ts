// The Firmware page's upgrade by owut (docs/notifications.md, step 6),
// with sewr-app-owut installed: what its last check found (owut-sewr
// status), the newer release on the router's branch offered (never one
// owut's checks would block: their reasons instead), and `owut upgrade`
// to it run on the router as the session's package job (owut-sewr
// upgrade), followed as Packages follows apk: output as it comes, Stop
// asked first. Once owut has checked the image and hands it to sysupgrade
// ("Checks complete, image is valid.") nothing stops it: the page waits
// for the router through the reboot (UpgradeWatch), as for an image
// uploaded. owut's options (packages added or removed, a root size) are
// typed on the page, checked here as owut-sewr takes them
// (owutOptionsError) and passed on; the packages to remove take what
// they cover off what blocks the release (owutOffer). Both clients' words
// and controller.

import { isSessionGone, refusal, type Ubus, UbusError, UbusStatus } from '../client.ts';
import { callError, PageError } from '../errors.ts';
import type { OwutStatus } from '../firmware-common.ts';
import { jobStarted } from '../packages.ts';
import { jobOutcome, type JobWatch, type PackageJob } from '../package-job.ts';
import { PageActions, type PageOn } from '../page-actions.ts';
import { releaseNewer, releaseNotesUrl } from '../update-notices.ts';
import { owutHandedOver } from './package-job.ts';
import type { Started } from './firmware.ts';
import { perLocale, t } from '../i18n.ts';
import { formatList } from '../intl.ts';
import { aside, protect } from '../locale.ts';

export { owutHandedOver };

export class OwutError extends PageError {}

// what the last check found: firmware-common.ts (OwutStatus, loadOwutStatus)

const str = (v: unknown): v is string => typeof v === 'string';

// --- owut's options

export interface OwutOptions {
	add?: readonly string[];    // packages added to the image (owut -a)
	remove?: readonly string[]; // installed packages left out of it (owut -r)
	rootfsSize?: number;        // the root file system's size, MB (owut -S)
}

// what owut-sewr takes: a package name as apk has it, at most 32 of each
const PACKAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
export const OWUT_NAMES_MAX = 32;
// the image types whose partition table the build sizes
const ROOTFS_TYPES = ['combined', 'combined-efi', 'sdcard'];
// owut's default for the server's largest root size
const ROOTFS_MAX = 1024;

// Whether a root size can be asked for at all, from the check: the image
// owut builds has a partition table (x86, armsr, SD card boards), not a
// router's fixed flash layout; unknown: a check older than that
export function owutRootfsSizeOffered(s: OwutStatus): 'yes' | 'no' | 'unknown' {
	if (!s.sutype) return 'unknown';
	return ROOTFS_TYPES.includes(s.sutype) ? 'yes' : 'no';
}

// What's wrong with the options for the check; undefined if owut-sewr
// would take them (it checks too, and owut itself: a package to add the
// server hasn't fails the build).
export function owutOptionsError(o: OwutOptions, s: OwutStatus): string | undefined {
	const add = o.add ?? [], remove = o.remove ?? [];
	for (const l of [add, remove]) {
		if (l.length > OWUT_NAMES_MAX) return t('sewr.core.views.firmware-owut.too_many_packages', 'At most {max} packages each to add and to remove', { max: OWUT_NAMES_MAX });
		const bad = l.find(n => !PACKAGE_NAME.test(n) || n.length > 128 || /\.(apk|adb)$/i.test(n));
		if (bad !== undefined) return t('sewr.core.views.firmware-owut.not_a_package_name', '"{name}" isn\'t a package name', { name: bad });
		const twice = l.find((n, i) => l.indexOf(n) !== i);
		if (twice) return t('sewr.core.views.firmware-owut.package_twice', '{name} is there twice', { name: twice });
	}
	const both = add.find(n => remove.includes(n));
	if (both) return t('sewr.core.views.firmware-owut.add_and_remove', '{name} can\'t be both added and removed', { name: both });
	if (add.length && s.configured.add) return t('sewr.core.views.firmware-owut.add_configured', 'The owut section of /etc/config/attendedsysupgrade adds packages already ({names}), and owut takes them only once: change them there, or add none here', { names: formatList(s.configured.add) });
	if (remove.length && s.configured.remove) return t('sewr.core.views.firmware-owut.remove_configured', 'The owut section of /etc/config/attendedsysupgrade removes packages already ({names}), and owut takes them only once: change them there, or remove none here', { names: formatList(s.configured.remove) });
	if (o.rootfsSize !== undefined) {
		if (!Number.isInteger(o.rootfsSize) || o.rootfsSize < 1) return t('sewr.core.views.firmware-owut.rootfs_whole', 'The root size is a whole number of MB, at least 1');
		const offered = owutRootfsSizeOffered(s);
		if (offered === 'unknown') return t('sewr.core.views.firmware-owut.rootfs_recheck', 'The firmware check doesn\'t say what kind of image owut builds yet: run it again before choosing a root size');
		if (offered === 'no') return t('sewr.core.views.firmware-owut.rootfs_no', 'A root size changes nothing on this router: its image has a fixed flash layout ({sutype}), not a partition table', { sutype: s.sutype ?? '' });
		const max = s.rootfsMax ?? ROOTFS_MAX;
		if (o.rootfsSize > max) return t('sewr.core.views.firmware-owut.rootfs_max', 'The sysupgrade server builds a root of at most {max} MB', { max });
	}
	return undefined;
}

// what a root size does, said where it's offered (owut's help: "DANGER:
// See wiki before using!")
export const OWUT_ROOTFS_NOTE = () => protect('warning', t('sewr.core.views.firmware-owut.rootfs_note', 'A root size other than the current one changes the disk\'s partition table: sysupgrade then writes the whole disk image, keeping only the settings, and anything else on the disk after the root partition is lost. A later upgrade without the size goes back to the default one, the same way.'));

// What the page offers: nothing to say (off: the check isn't on; none:
// never checked), current (what runs is the newest), upgrade (to
// version), blocked (owut's checks would refuse it: missing)
export type OwutOffer =
	| { kind: 'off' }
	| { kind: 'none' }
	| { kind: 'current'; installed: string }
	| { kind: 'upgrade'; version: string; installed: string }
	| { kind: 'blocked'; version: string; installed: string; missing: string[] };

// the most missing names the router's check lists (owut-sewr's slice): more
// than that, it can't tell that the packages to remove cover them all
const MISSING_MAX = 50;

// remove: the packages the upgrade would leave out (owut -r), which the
// router takes off what blocks it
export function owutOffer(s: OwutStatus, remove: readonly string[] = []): OwutOffer {
	if (s.enabled !== true) return { kind: 'off' };
	if (!s.installed || !s.newest || s.snapshot) return { kind: 'none' };
	if (!releaseNewer(s.newest, s.installed)) return { kind: 'current', installed: s.installed };
	// (the router refuses a release its check says is blocked, unless the
	// packages to remove cover every missing one: owut-sewr's upgrade)
	if (s.blocked !== false) {
		const left = s.missing.filter(n => !remove.includes(n));
		if (left.length || s.missing.length >= MISSING_MAX || !s.missing.length) return { kind: 'blocked', version: s.newest, installed: s.installed, missing: left };
	}
	return { kind: 'upgrade', version: s.newest, installed: s.installed };
}

// --- words

export const OWUT_WORDS = perLocale(() => ({
	heading: t('sewr.core.views.firmware-owut.upgrade_by_owut', 'Upgrade by owut'),
	upgrade: (v: string) => t('sewr.core.views.firmware-owut.upgrade_to', 'Upgrade to {version}…', { version: v }),
	starting: t('sewr.core.common.starting', 'Starting…'),
	notes: t('sewr.core.common.release_notes', 'Release notes'),
	output: t('sewr.core.common.output', 'Output'),
	again: t('sewr.core.common.check_again', 'Check again'),
}));

// owut's status failed to load
export const owutLoadErrorText = (error: string) => protect('error', t('sewr.core.views.firmware-owut.cant_load_check', 'Can\'t load the firmware check: {error}', { error }));
export const OWUT_INTRO = () => aside('explain', t('sewr.core.views.firmware-owut.explain.owut_intro_built', 'owut asks OpenWrt\'s sysupgrade server to build the newer release with the packages installed here, downloads it, checks it and flashes it, keeping the settings.'));

// --- the options as typed

export const OWUT_OPTION_WORDS = perLocale(() => ({
	add: t('sewr.core.views.firmware-owut.option_add', 'Packages to add'),
	remove: t('sewr.core.views.firmware-owut.option_remove', 'Packages to remove'),
	addHelp: aside('explain', t('sewr.core.views.firmware-owut.explain.add_help', 'Package names, separated by spaces, built into the new image (owut -a). Optional.')),
	removeHelp: aside('explain', t('sewr.core.views.firmware-owut.explain.remove_help', 'Installed packages left out of the new image, separated by spaces (owut -r). Optional.')),
	rootfs: t('sewr.core.views.firmware-owut.option_rootfs', 'Root size (MB)'),
}));

export const owutRootfsHelp = (s: OwutStatus) => aside('explain', t('sewr.core.views.firmware-owut.explain.rootfs_help', 'Optional (owut -S): leave it empty for the default size. The sysupgrade server builds at most {max} MB.', { max: s.rootfsMax ?? ROOTFS_MAX }));

// what the owut section of /etc/config/attendedsysupgrade sets, which
// owut takes first: a sentence each (none: nothing)
export function owutConfiguredText(c: OwutStatus['configured']): string[] {
	return [
		c.add && protect('state', t('sewr.core.views.firmware-owut.configured_add', 'The owut section of /etc/config/attendedsysupgrade adds {names} to every image owut builds.', { names: c.add.length ? formatList(c.add) : '""' })),
		c.remove && protect('state', t('sewr.core.views.firmware-owut.configured_remove', 'The owut section of /etc/config/attendedsysupgrade leaves {names} out of every image owut builds.', { names: c.remove.length ? formatList(c.remove) : '""' })),
		c.rootfsSize && protect('state', t('sewr.core.views.firmware-owut.configured_rootfs', 'The owut section of /etc/config/attendedsysupgrade sets the root size to {size} MB.', { size: c.rootfsSize })),
	].filter((x): x is string => !!x);
}

// the release blocked, and the packages to remove may unblock it
export const owutRemoveHint = (count: number) => aside('advice', t('sewr.core.views.firmware-owut.advice.remove_hint', '{count, plural, one {Or leave it out of the new image: name it under Packages to remove.} other {Or leave them out of the new image: list them under Packages to remove.}}', { count }));

// package names as typed (spaces or commas between)
export const owutNames = (text: string) => text.split(/[\s,]+/).filter(Boolean);

export interface OwutDraft {
	add: string;
	remove: string;
	rootfs: string;
}

// the options as typed: what's sent (empty ones left out)
export function owutDraftOptions(d: OwutDraft): OwutOptions {
	const add = owutNames(d.add), remove = owutNames(d.remove);
	return { ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}), ...(d.rootfs.trim() ? { rootfsSize: /^\d+$/.test(d.rootfs.trim()) ? Number(d.rootfs.trim()) : Number.NaN } : {}) };
}

// what the upgrade's question asks about: the release, the options and
// what the owut section sets (owut takes it too; upgrade takes this as
// its confirmation)
export interface OwutAsked {
	version: string;
	add: string[];
	remove: string[];
	rootfsSize?: number;
	configured: OwutStatus['configured'];
}

export const owutAsked = (version: string, o: OwutOptions, configured: OwutStatus['configured'] = {}): OwutAsked => ({
	version, add: [...o.add ?? []], remove: [...o.remove ?? []], ...(o.rootfsSize !== undefined ? { rootfsSize: o.rootfsSize } : {}),
	configured: { ...(configured.add ? { add: [...configured.add] } : {}), ...(configured.remove ? { remove: [...configured.remove] } : {}), ...(configured.rootfsSize !== undefined ? { rootfsSize: configured.rootfsSize } : {}) },
});

// the packages from the router's other feeds that the upgrade leaves out
// of the image (the sysupgrade server takes no other feed) and reinstalls
// from those feeds after the restart (owut-sewr's runner); '' for none
export function owutReinstallText(names: readonly string[], feeds: readonly string[]): string {
	return names.length ? protect('state', t('sewr.core.views.firmware-owut.reinstalled_from_feed', '{count, plural, one {Left out of the new image, since the sysupgrade server takes no other feed, and reinstalled from {feeds} after the restart: {names}.} other {Left out of the new image, since the sysupgrade server takes no other feed, and reinstalled from {feeds} after the restart: # packages, {names}.}}', { count: names.length, feeds: formatList([...feeds]), names: formatList([...names]) })) : '';
}

// what the page says of the check
export function owutOfferText(o: OwutOffer, s: OwutStatus): { text: string; tone?: 'warn' | 'ok' } {
	const checked = s.checked || 'none';
	switch (o.kind) {
		case 'off': return { text: protect('state', t('sewr.core.views.firmware-owut.the_daily_firmware_check_is', 'The daily firmware check is off: the notices\' opt-in, or LuCI\'s Attended Sysupgrade setting, turns it on.')) };
		case 'none': return { text: s.failed ? protect('warning', t('sewr.core.views.firmware-owut.the_firmware_check_hasn_t', 'The firmware check hasn\'t worked yet: {failed}', { failed: s.failed })) : protect('state', t('sewr.core.views.firmware-owut.no_firmware_check_has_run', 'No firmware check has run yet: it runs daily once turned on.')), ...(s.failed ? { tone: 'warn' as const } : {}) };
		case 'current': return { text: t('sewr.core.views.firmware-owut.is_the_newest_release_on', '{installed} is the newest release on this branch{checked, select, none {} other { (checked {checked})}}.', { installed: o.installed, checked }), tone: 'ok' };
		case 'upgrade': return { text: [protect('state', t('sewr.core.views.firmware-owut.is_available_runs_now', '{version} is available ({installed} runs now){checked, select, none {} other { (checked {checked})}}.', { version: o.version, installed: o.installed, checked })), owutReinstallText(s.reinstall ?? [], s.reinstallFeeds ?? [])].filter(Boolean).join(' ') };
		case 'blocked': return {
			tone: 'warn',
			text: t('sewr.core.views.firmware-owut.is_available_but_owut_s', '{version} is available, but owut\'s checks would block the upgrade{checked, select, none {} other { (checked {checked})}}: {reason}', { version: o.version, checked, reason: o.missing.length
				? t('sewr.core.views.firmware-owut.installed_package_has_no_build', '{count, plural, one {# installed package has no build in it: {names}. Remove it (Packages), or wait for the builds, then check again.} other {# installed packages have no build in it: {names}. Remove them (Packages), or wait for the builds, then check again.}}', { count: o.missing.length, names: o.missing.join(', ') })
				: t('sewr.core.views.firmware-owut.owut_check_over_ssh_says', 'owut check over SSH says why.') }),
		};
	}
}

export const owutNotesUrl = releaseNotesUrl;

// (configured: what the owut section sets, which owut adds to the options)
// (reinstall, reinstallFeeds: the check's, less what remove leaves out for good)
export function owutQuestion(o: { version: string; installed: string; staged: number; options?: OwutOptions; configured?: OwutStatus['configured']; reinstall?: readonly string[]; reinstallFeeds?: readonly string[] }) {
	const add = o.options?.add ?? [], remove = o.options?.remove ?? [], size = o.options?.rootfsSize;
	const reinstall = (o.reinstall ?? []).filter(n => !remove.includes(n));
	return {
		ask: t('sewr.core.views.firmware-owut.upgrade_the_firmware_to_with', 'Upgrade the firmware to {version} with owut and restart the router?', { version: o.version }),
		detail: [
			`${reinstall.length
				? t('sewr.core.views.firmware-owut.owut_asks_sysupgrade_feeds', 'owut asks OpenWrt\'s sysupgrade server for {version} built with the packages installed here from OpenWrt\'s feeds, downloads it and checks it; that takes a few minutes, and Stop ends it until then.', { version: o.version })
				: t('sewr.core.views.firmware-owut.owut_asks_openwrt_s_sysupgrade', 'owut asks OpenWrt\'s sysupgrade server for {version} built with the packages installed here (sewr included), downloads it and checks it; that takes a few minutes, and Stop ends it until then.', { version: o.version })} `,
			add.length ? `${t('sewr.core.views.firmware-owut.question_add', 'Added to it: {names}.', { names: formatList([...add]) })} ` : '',
			remove.length ? `${t('sewr.core.views.firmware-owut.question_remove', 'Left out of it: {names}.', { names: formatList([...remove]) })} ` : '',
			reinstall.length ? `${owutReinstallText(reinstall, o.reinstallFeeds ?? [])} ` : '',
			size !== undefined ? `${t('sewr.core.views.firmware-owut.question_rootfs', 'Its root is {size} MB.', { size })} ${OWUT_ROOTFS_NOTE()} ` : '',
			...owutConfiguredText(o.configured ?? {}).map(c => `${c} `),
			t('sewr.core.views.firmware-owut.then_sysupgrade_flashes_it_keeping', 'Then sysupgrade flashes it, keeping the settings, and the router restarts: it\'s unreachable for a few minutes. Don\'t power it off meanwhile.'),
			o.staged ? ` ${t('sewr.core.common.unapplied_lost', 'Your unapplied changes are lost.')}` : '',
			` ${protect('confirm', t('sewr.core.views.firmware-owut.question_now', '(Now {installed}.)', { installed: o.installed }))}`,
		].join(''),
		label: t('sewr.core.views.firmware-owut.upgrade_and_restart', 'Upgrade and restart'),
		strong: true,
	};
}

// --- the job

export const isOwutJob = (j: PackageJob | undefined): j is PackageJob => j?.action === 'owut_upgrade';

// owut checked the image and hands it to sysupgrade (its -v line, then
// its last): nothing stops it now, the router is about to restart

const OWUT_REFUSED: Record<string, string> = {
	get unchecked() { return protect('error', t('sewr.core.views.firmware-owut.owut_refused.unchecked', 'The router has no firmware check to upgrade by: run the check again')); },
	get current() { return protect('error', t('sewr.core.views.firmware-owut.owut_refused.current', 'The router already runs that release, or a newer one')); },
};

// Starts owut's upgrade to version (the check's newest), with its options:
// the job, or the one that runs already (started false). Throws OwutError
// when refused.
export async function startOwutUpgrade(ubus: Ubus, version: string, o: OwutOptions = {}): Promise<{ started: boolean; job: PackageJob }> {
	const args = {
		version,
		...(o.add?.length ? { add: [...o.add] } : {}), ...(o.remove?.length ? { remove: [...o.remove] } : {}),
		...(o.rootfsSize !== undefined ? { rootfs_size: o.rootfsSize } : {}),
	};
	let r: any;
	try {
		r = await ubus.call<any>('owut-sewr', 'upgrade', args);
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.PERMISSION_DENIED)) throw new OwutError(t('sewr.core.views.firmware-owut.upgrading_the_firmware_takes_the', 'Upgrading the firmware takes the firmware page\'s grant to flash (sewr-firmware\'s write) too'));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_SUPPORTED)) throw new OwutError(t('sewr.core.views.firmware-owut.owut_isn_t_on_the', 'owut isn\'t on the router (or start-stop-daemon): install owut again'));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.INVALID_ARGUMENT) && (o.add?.length || o.remove?.length || o.rootfsSize !== undefined)) throw new OwutError(t('sewr.core.views.firmware-owut.options_refused', 'The router doesn\'t take these options (package names, each once, not both added and removed; a root size from 1 MB), or it\'s an older owut-sewr that takes none'));
		throw e;
	}
	const no = refusal(r);
	if (no === 'changed') throw new OwutError(t('sewr.core.views.firmware-owut.the_router_s_check_now', 'The router\'s check now says {version}: look again before upgrading', { version: str(r.newest) ? r.newest : t('sewr.core.views.firmware-owut.another_release', 'another release') }));
	if (no === 'blocked') throw new OwutError((Array.isArray(r.missing) && r.missing.length ? t('sewr.core.views.firmware-owut.owut_blocks_no_build', 'owut\'s checks would block it: no build of {packages}', { packages: r.missing.filter(str).join(', ') }) : t('sewr.core.views.firmware-owut.owut_s_checks_would_block', 'owut\'s checks would block it')));
	if (no === 'configured') throw new OwutError(t('sewr.core.views.firmware-owut.configured_refused', 'The owut section of /etc/config/attendedsysupgrade sets {option, select, add {packages to add} other {packages to remove}} already ({names}), and owut takes them only once', { option: r.option === 'add' ? 'add' : 'remove', names: Array.isArray(r.value) ? formatList(r.value.filter(str)) : '' }));
	if (no === 'not_installed') throw new OwutError(t('sewr.core.views.firmware-owut.not_installed', '{count, plural, one {{names} isn\'t installed, so owut can\'t remove it} other {{names} aren\'t installed, so owut can\'t remove them}}', { count: Array.isArray(r.names) ? r.names.length : 0, names: Array.isArray(r.names) ? formatList(r.names.filter(str)) : '' }));
	if (no === 'no_rootfs_size') throw new OwutError(t('sewr.core.views.firmware-owut.rootfs_no', 'A root size changes nothing on this router: its image has a fixed flash layout ({sutype}), not a partition table', { sutype: str(r.sutype) ? r.sutype : '' }));
	if (no === 'rootfs_size_max') throw new OwutError(t('sewr.core.views.firmware-owut.rootfs_max', 'The sysupgrade server builds a root of at most {max} MB', { max: Number(r.max) || ROOTFS_MAX }));
	if (no && no !== 'busy') throw new OwutError(OWUT_REFUSED[no] ?? t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: no }));
	return jobStarted(ubus, r);
}

// an upgrade confirmed for another release or other options than the page has now
export const OWUT_ASKED_CHANGED = () => t('sewr.core.views.firmware-owut.asked_changed', 'What you were asked about changed since: nothing was started. Ask again.');

export interface OwutState extends OwutDraft {
	starting: boolean;
	error?: string;
	started?: Started; // owut handed the image to sysupgrade: the page waits for the router
}

// The page's part: starts the upgrade (the session's watch then follows
// the job: expected, so it's polled at once), and once the job's output
// says owut handed the image over, what the wait needs (started). was:
// the version running before, as the page has it by then.
export class OwutUpgrade extends PageActions<OwutState, PageOn> {
	#watch: JobWatch;
	#was: () => string;
	#off?: () => void;
	// jobs not waited for: given up on, or ended before this page first saw the job
	#done = new Set<string>();
	#first = true;

	constructor(ubus: Ubus, watch: JobWatch, was: () => string, on?: PageOn) {
		super(ubus, { starting: false, add: '', remove: '', rootfs: '' }, on);
		this.#watch = watch;
		this.#was = was;
	}

	override start(): void {
		super.start();
		this.#off?.();
		this.#off = this.#watch.subscribe(() => this.#seen());
		this.#seen();
	}

	override stop(): void {
		this.#off?.();
		this.#off = undefined;
		super.stop();
	}

	#seen() {
		const { job, text } = this.#watch.state;
		// running past owut's check (it calls sysupgrade), flashing (the runner
		// saw sysupgrade take it), or lost (sysupgrade ended the runner before
		// it wrote how): the wait; ended otherwise (sysupgrade didn't take
		// it, or owut stopped short), no wait, or the one started given up
		if (this.#first && this.#watch.answered) {
			this.#first = false;
			// (one that says flashing is waited for: the wait's give-up bounds it)
			if (job && !job.running && !job.flashing) this.#done.add(job.id);
		}
		if (!isOwutJob(job) || this.#done.has(job.id)) return;
		const ended = !job.running && !job.flashing && !job.lost;
		if (this.state.started) {
			if (ended && this.state.started.by === 'owut') {
				this.#done.add(job.id);
				this.set({ started: undefined, error: t('sewr.core.views.firmware-owut.the_upgrade_didn_t_happen', 'The upgrade didn\'t happen: {outcome}', { outcome: jobOutcome(job) }) });
			}
			return;
		}
		if (ended || !(job.flashing || owutHandedOver(text))) return;
		this.set({ started: { keep: true, answer: 'started', was: this.#was(), asked: Date.now(), by: 'owut' } });
	}

	// the options typed (what an open question asked about goes with an edit: the page's)
	setAdd = (add: string): void => this.set({ add, error: undefined });
	setRemove = (remove: string): void => this.set({ remove, error: undefined });
	setRootfs = (rootfs: string): void => this.set({ rootfs, error: undefined });

	// what the question asks about now, for the check s (undefined: no
	// upgrade to ask about, or options owut-sewr wouldn't take: problem)
	asked = (s: OwutStatus): { asked?: OwutAsked; problem?: string } => {
		const options = owutDraftOptions(this.state);
		const problem = owutOptionsError(options, s);
		const offer = owutOffer(s, options.remove);
		if (problem) return { problem };
		return offer.kind === 'upgrade' ? { asked: owutAsked(offer.version, options, s.configured) } : {};
	};

	// Starts the upgrade asked about (asked: the question's, the release and
	// options it named), for the check s: anything else typed or found now,
	// and nothing is started (said so).
	upgrade = async (asked: OwutAsked, s: OwutStatus): Promise<void> => {
		if (this.state.starting || this.#watch.state.job?.running) return;
		const now = this.asked(s);
		if (now.problem) return this.set({ error: now.problem });
		if (!now.asked || JSON.stringify(now.asked) !== JSON.stringify(asked)) return this.set({ error: OWUT_ASKED_CHANGED() });
		const version = asked.version;
		this.set({ starting: true, error: undefined });
		try {
			const { started, job } = await startOwutUpgrade(this.ubus, version, { ...(asked.add.length ? { add: asked.add } : {}), ...(asked.remove.length ? { remove: asked.remove } : {}), ...(asked.rootfsSize !== undefined ? { rootfsSize: asked.rootfsSize } : {}) });
			if (!started) this.set({ error: t('sewr.core.views.firmware-owut.another_job_runs_on_the', 'Another job runs on the router (Packages): wait for it to end') });
			this.#watch.expect(job.id);
			void this.#watch.poll();
		} catch (e) {
			if (isSessionGone(e)) return this.expired();
			this.set({ error: t('sewr.core.views.firmware-owut.couldn_t_start_the_upgrade', 'Couldn\'t start the upgrade: {error}', { error: e instanceof PageError ? e.message : callError(e) }) });
		} finally {
			this.set({ starting: false });
		}
	};

	// the wait gave up (the router never went away, or sysupgrade failed):
	// the page as before, why said, that job never waited for again
	gaveUp = (why: string): void => {
		const id = this.#watch.state.job?.id;
		if (id) this.#done.add(id);
		this.set({ started: undefined, error: t('sewr.core.views.firmware-owut.the_upgrade_didnt_happen', 'The upgrade didn\'t happen: {why}', { why }) });
	};

	// the router is back (signed in again): as new
	restarted = (): void => this.set({ started: undefined, error: undefined });
}
