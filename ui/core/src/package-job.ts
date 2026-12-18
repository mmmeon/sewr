// The package job (one at a time on the router, sewr-packages' job): what
// it is, how it reads, and watching and stopping it. Apart from
// packages.ts, which loads with its page, so the session's job watch
// (session-job.ts, loaded after sign-in) doesn't bring the page along.

import { type JobOutput, type JobPoller, pollJob, refusal, Store, takeJobOutput, type Ubus, UbusError, UbusStatus } from './client.ts';
import { callError } from './errors.ts';
import { PackageError, packageNameError } from './packages-common.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';
import { fixed, formatList } from './intl.ts';
import { sizeText } from './format.ts';

export const packageError = (e: unknown) => (e instanceof UbusError && e.hasStatus(UbusStatus.NOT_SUPPORTED)
	? t('sewr.core.packages.this_router_can_t_run', 'this router can\'t run package actions from here (no apk, ucode or start-stop-daemon)')
	: callError(e));

// rpcd reloading (a LuCI package's post-upgrade sends it SIGHUP, and it
// re-executes itself): its objects are gone for a moment, and uhttpd cuts
// off a batch answered part way (not JSON)
export const rpcdReloading = (e: unknown) => e instanceof UbusError && (e.unreachable || e.notFound);

// the valid package names in a reply's list
export const packageNames = (l: any): string[] => (Array.isArray(l) ? l.filter((n: unknown) => typeof n === 'string' && !packageNameError(n)) : []);

// install_file: an uploaded package (by its upload's id); upgrade_all:
// a plain `apk upgrade`
export type PackageAction = 'update' | 'install' | 'remove' | 'upgrade' | 'upgrade_all' | 'install_file';
// a job's: those, a download (fetchPackage: fetch, not apk), or
// sewr-app-owut's firmware upgrade (owut upgrade, a job in the same files:
// owut-sewr upgrade starts it, never Packages)
export type JobAction = PackageAction | 'fetch' | 'owut_upgrade';
const ACTIONS: JobAction[] = ['update', 'install', 'remove', 'upgrade', 'upgrade_all', 'install_file', 'fetch', 'owut_upgrade'];

// apk's options an action can be started with (apk.uc's OPTIONS):
// simulate (--simulate: nothing changes), overwrite (--force-overwrite),
// dependents (del -r: what depends on it goes too), untrusted
// (--allow-untrusted: an uploaded package only, through start_untrusted)
export interface ActionOptions {
	simulate?: boolean;
	overwrite?: boolean;
	dependents?: boolean;
	untrusted?: boolean;
}

const optionsOf = (r: any): ActionOptions => {
	const out: ActionOptions = {};
	for (const k of ['simulate', 'overwrite', 'dependents', 'untrusted'] as const) if (r?.[k] === true) out[k] = true;
	return out;
};

export interface PackageJob {
	id: string;
	action: JobAction;
	name?: string;    // owut_upgrade: the version upgraded to
	names?: string[]; // an upgrade of several
	file?: boolean;   // an uploaded package (install_file)
	opts?: ActionOptions; // those it was started with (none: an older plugin)
	started: number;  // unix seconds
	running: boolean;
	code?: number;    // apk's exit status once it ended (-1: it couldn't run)
	ended?: number;
	elapsed?: number; // seconds it has run (or ran), by the router's clock
	lost?: boolean;   // it ended without saying how (killed)
	locked?: boolean; // another apk had the database locked
	stopped?: boolean; // stopJob ended it
	flashing?: boolean; // owut_upgrade: sysupgrade took the image (the runner saw procd's upgraded run when owut ended)
	handoverFailed?: boolean; // owut_upgrade: owut said it handed the image over, but nothing took it
	earlier?: string[]; // its exit status is only these, left broken by an earlier run (apk counts them every time)
	url?: string;     // fetch: the URL, masked by the router (a user name, a query, a token-like path segment)
	http?: boolean;   // fetch: an http URL
	limit?: number;   // fetch: the most bytes it keeps
	size?: number;    // fetch, ended whole: the bytes it got
	tooBig?: boolean; // fetch: past limit, nothing kept
	empty?: boolean;  // fetch: the server sent nothing
}

// whether a finished job did what it was asked: exit status 0, or one
// that's only packages an earlier run left broken
// (a download: one that kept a file)
export const jobOk = (j: PackageJob) => !j.running && !j.stopped && !j.lost && !j.tooBig && !j.empty && (j.code === 0 || (!!j.earlier?.length && (j.code ?? 0) > 0));

// a job as the plugin sends it (undefined: none, or not one)
export function parseJob(r: any, now?: unknown): PackageJob | undefined {
	if (typeof r?.id !== 'string' || !ACTIONS.includes(r.action)) return undefined;
	const end = typeof r.ended === 'number' ? r.ended : typeof now === 'number' ? now : undefined;
	return {
		id: r.id, action: r.action, started: Number(r.started) || 0, running: r.running === true,
		...(typeof r.name === 'string' && !packageNameError(r.name) ? { name: r.name } : {}),
		...(Array.isArray(r.names) ? { names: packageNames(r.names) } : {}),
		...(r.file === true ? { file: true } : {}),
		...(Object.keys(optionsOf(r.opts)).length ? { opts: optionsOf(r.opts) } : {}),
		...(typeof r.code === 'number' ? { code: r.code } : {}),
		...(typeof r.ended === 'number' ? { ended: r.ended } : {}),
		...(end !== undefined && typeof r.started === 'number' ? { elapsed: Math.max(0, end - r.started) } : {}),
		...(r.lost === true ? { lost: true } : {}),
		...(r.locked === true ? { locked: true } : {}),
		...(r.stopped === true ? { stopped: true } : {}),
		...(r.flashing === true ? { flashing: true } : {}),
		...(r.handover_failed === true ? { handoverFailed: true } : {}),
		...(Array.isArray(r.earlier) && packageNames(r.earlier).length ? { earlier: packageNames(r.earlier) } : {}),
		...(r.action === 'fetch' && typeof r.url === 'string' ? { url: r.url } : {}),
		...(r.http === true ? { http: true } : {}),
		...(typeof r.limit === 'number' ? { limit: r.limit } : {}),
		...(typeof r.size === 'number' ? { size: r.size } : {}),
		...(r.too_big === true ? { tooBig: true } : {}),
		...(r.empty === true ? { empty: true } : {}),
	};
}

// "a, b and 3 more"
export function listNames(l: string[], max = 4): string {
	if (l.length <= max) return formatList(l);
	return formatList([...l.slice(0, max), t('sewr.core.common.count_more', '{count} more', { count: l.length - max })]);
}

// The last job (undefined: none yet), its output added to out (in one
// request with the other calls of this tick: the shell's at sign-in).
export const loadJob = (ubus: Ubus, out: JobOutput): Promise<PackageJob | undefined> =>
	takeJobOutput(args => ubus.call<any>('sewr-packages', 'job', args), r => parseJob(r?.job, r?.now), out);

export function jobPoller(ubus: Ubus, on: {
	state: (s: { job?: PackageJob; text: string }) => void;
	error: (message: string) => void;
	expired: () => void;
	ended: () => void;
}, intervalMs = 1000, paused?: (watching: boolean) => boolean): JobPoller {
	return pollJob(out => loadJob(ubus, out), on, { intervalMs, errorText: packageError, passing: rpcdReloading, paused });
}

// The last job and its output, as a store: jobPoller's state, and its last
// error until the next state. Started: polls now, then as jobPoller does
// (fast only while a job runs or is expected; paused: no next poll while
// it says so, given whether a job runs or is expected; poll() catches up). Stopped for good (another session makes
// another one). on: the session is gone; a job seen running (or expected)
// has ended; onEnded adds a listener for that (the page beside the shell).
export class JobWatch extends Store<{ job?: PackageJob; text: string; error?: string }> {
	on: { expired: () => void; ended: () => void };
	#ubus: Ubus;
	#intervalMs: number;
	#paused?: (watching: boolean) => boolean;
	#poller?: JobPoller;
	#ended = new Set<() => void>();
	#answered = false;

	constructor(ubus: Ubus, on: { expired: () => void; ended: () => void }, intervalMs = 1000, paused?: (watching: boolean) => boolean) {
		super({ text: '' });
		this.#ubus = ubus;
		this.on = on;
		this.#intervalMs = intervalMs;
		this.#paused = paused;
	}

	get started(): boolean {
		return !!this.#poller;
	}

	// the router answered at least once: the job (or none) is known
	get answered(): boolean {
		return this.#answered;
	}

	// the first poll, to wait for
	start(): Promise<void> {
		if (this.#poller) return Promise.resolve();
		this.#poller = jobPoller(this.#ubus, {
			state: s => {
				this.#answered = true;
				this.setState(s);
			}, error: error => this.patch({ error }), expired: () => this.on.expired(),
			ended: () => {
				this.on.ended();
				for (const f of [...this.#ended]) f();
			},
		}, this.#intervalMs, this.#paused);
		return this.#poller.poll();
	}

	// for good, for the poll under way; start() makes a new one
	stop(): void {
		this.#poller?.stop();
		this.#poller = undefined;
	}

	onEnded(f: () => void): () => void {
		this.#ended.add(f);
		return () => void this.#ended.delete(f);
	}

	poll = (): Promise<void> => this.#poller?.poll() ?? Promise.resolve();
	expect = (id: string): void => this.#poller?.expect(id);
	expectNext = (prev?: string, none?: () => void): void => this.#poller?.expectNext(prev, none);
}

// A page's own watch, for a page without the session's (the Firmware
// page on its own): made only then, started and stopped with the page;
// the session going ends it.
export const pageJobWatch = (ubus: Ubus, expired: () => void): JobWatch => new JobWatch(ubus, { expired, ended: () => {} });

// Ends the running job (apk and what it started): the job as it is then,
// undefined when none ran (the plugin's NO_DATA: nothing to stop).
export async function stopJob(ubus: Ubus): Promise<PackageJob | undefined> {
	let r: any;
	try {
		r = await ubus.call<any>('sewr-packages', 'stop');
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.NO_DATA)) return undefined;
		throw e;
	}
	const no = refusal(r);
	if (no === 'starting') throw new PackageError(t('sewr.core.packages.it_is_just_starting_try', 'It is just starting: try again in a moment'));
	if (no === 'flashing') throw new PackageError(t('sewr.core.packages.owut_handed_the_image_to', 'owut handed the image to sysupgrade: it can\'t be stopped now, the router is about to restart'));
	if (no) throw new PackageError(t('sewr.core.packages.the_router_refused_to_stop', 'The router refused to stop it ({no})', { no }));
	return parseJob(r?.job, r?.now);
}

// how a job reads: "Installing whois", "Installed whois", "Couldn't install whois"
// (simulated: "Simulated installing whois", "Simulation failed: installing whois")
// the job dialog before any package action
export const NO_PACKAGE_ACTION = () => protect('state', t('sewr.core.package-job.no_package_action_yet', 'No package action yet'));

export function jobTitle(j: PackageJob): string {
	if (j.action === 'owut_upgrade') {
		const to = { to: j.name ? 'yes' : 'no', version: j.name ?? '' };
		if (j.flashing) return protect('state', t('sewr.core.packages.flashing_the_firmware_the_router', '{to, select, yes {Flashing the firmware to {version}: the router restarts} other {Flashing the firmware: the router restarts}}', to));
		if (j.running) return protect('state', t('sewr.core.packages.upgrading_the_firmware_owut', '{to, select, yes {Upgrading the firmware to {version} (owut)} other {Upgrading the firmware (owut)}}', to));
		if (j.stopped) return protect('state', t('sewr.core.packages.stopped_the_firmware_upgrade', '{to, select, yes {Stopped the firmware upgrade to {version}} other {Stopped the firmware upgrade}}', to));
		return j.code === 0 && !j.handoverFailed ? protect('state', t('sewr.core.packages.owut_ended_without_flashing', '{to, select, yes {owut ended without flashing to {version}} other {owut ended without flashing}}', to))
			: protect('state', t('sewr.core.packages.couldn_t_upgrade_the_firmware', '{to, select, yes {Couldn\'t upgrade the firmware to {version}} other {Couldn\'t upgrade the firmware}}', to));
	}
	if (j.action === 'fetch') {
		const what = urlFileName(j.url);
		const state = j.running ? 'running' : j.stopped ? 'stopped' : jobOk(j) ? 'done' : 'failed';
		return protect('state', t('sewr.core.packages.fetch_title', '{state, select, running {Downloading {what}} stopped {Stopped downloading {what}} done {Downloaded {what}} other {Couldn\'t download {what}}}', { state, what }));
	}
	const what = j.names ? listNames(j.names, 3)
		: j.action === 'upgrade_all' ? t('sewr.core.packages.all_packages', 'all packages')
		: j.action === 'install_file' ? t('sewr.core.packages.uploaded', '{name} (uploaded)', { name: j.name ?? t('sewr.core.packages.the_package', 'the package') })
		: j.name ?? t('sewr.core.packages.the_package_lists', 'the package lists');
	const state = j.opts?.simulate ? (j.running ? 'sim_running' : j.stopped ? 'sim_stopped' : jobOk(j) ? 'sim_done' : 'sim_failed')
		: j.running ? 'running' : j.stopped ? 'stopped' : jobOk(j) ? 'done' : 'failed';
	const action = j.action === 'install_file' ? 'install' : j.action === 'upgrade_all' ? 'upgrade' : j.action;
	return protect('state', t('sewr.core.packages.job_title', '{state, select, running {{action, select, update {Updating {what}} install {Installing {what}} remove {{also, select, yes {Removing {what} and what needs it} other {Removing {what}}}} other {Upgrading {what}}}} stopped {{action, select, update {Stopped updating {what}} install {Stopped installing {what}} remove {{also, select, yes {Stopped removing {what} and what needs it} other {Stopped removing {what}}}} other {Stopped upgrading {what}}}} done {{action, select, update {Updated {what}} install {Installed {what}} remove {{also, select, yes {Removed {what} and what needs it} other {Removed {what}}}} other {Upgraded {what}}}} sim_running {{action, select, update {Simulating updating {what}} install {Simulating installing {what}} remove {{also, select, yes {Simulating removing {what} and what needs it} other {Simulating removing {what}}}} other {Simulating upgrading {what}}}} sim_stopped {{action, select, update {Stopped simulating updating {what}} install {Stopped simulating installing {what}} remove {{also, select, yes {Stopped simulating removing {what} and what needs it} other {Stopped simulating removing {what}}}} other {Stopped simulating upgrading {what}}}} sim_done {{action, select, update {Simulated updating {what}} install {Simulated installing {what}} remove {{also, select, yes {Simulated removing {what} and what needs it} other {Simulated removing {what}}}} other {Simulated upgrading {what}}}} sim_failed {{action, select, update {Simulation failed: updating {what}} install {Simulation failed: installing {what}} remove {{also, select, yes {Simulation failed: removing {what} and what needs it} other {Simulation failed: removing {what}}}} other {Simulation failed: upgrading {what}}}} other {{action, select, update {Couldn\'t update {what}} install {Couldn\'t install {what}} remove {{also, select, yes {Couldn\'t remove {what} and what needs it} other {Couldn\'t remove {what}}}} other {Couldn\'t upgrade {what}}}}}', { state, action, what, also: j.action === 'remove' && j.opts?.dependents ? 'yes' : 'no' }));
}

// why a job that did what it was asked has a failing exit status
const earlierText = (j: PackageJob) => {
	const n = j.earlier?.length ?? 0;
	const params = { code: j.code ?? '', names: listNames(j.earlier ?? []) };
	return j.earlier?.includes('base-files')
		? t('sewr.core.packages.earlier_broken_base_files', '{count, plural, one {apk\'s exit status {code} is {names}, left broken by an earlier apk run, not this one: apk counts it as an error at the end of every run until it\'s fixed (apk fix over SSH, where what failed can work now; base-files can\'t write /rom, which is read-only).} other {apk\'s exit status {code} is {names}, left broken by an earlier apk run, not this one: apk counts them as an error at the end of every run until they\'re fixed (apk fix over SSH, where what failed can work now; base-files can\'t write /rom, which is read-only).}}', { count: n, ...params })
		: t('sewr.core.packages.earlier_broken', '{count, plural, one {apk\'s exit status {code} is {names}, left broken by an earlier apk run, not this one: apk counts it as an error at the end of every run until it\'s fixed (apk fix over SSH, where what failed can work now).} other {apk\'s exit status {code} is {names}, left broken by an earlier apk run, not this one: apk counts them as an error at the end of every run until they\'re fixed (apk fix over SSH, where what failed can work now).}}', { count: n, ...params });
};

// a sentence on how a finished job ended
export function jobOutcome(j: PackageJob): string {
	if (j.running) return '';
	if (j.action === 'owut_upgrade') return owutOutcome(j);
	if (j.action === 'fetch') return fetchOutcome(j);
	if (j.opts?.simulate) {
		if (j.stopped) return protect('error', t('sewr.core.packages.stopped_it_was_only_a', 'Stopped: it was only a simulation, nothing changed.'));
		if (j.locked) return protect('error', t('sewr.core.packages.another_apk_over_ssh_or', 'Another apk (over SSH or in LuCI) has the package database locked: try again once it\'s done.'));
		if (j.code === 0) return protect('state', t('sewr.core.packages.simulated_exit_status_0_nothing', 'Simulated (exit status 0): nothing changed. The output says what apk would do.'));
		if (jobOk(j)) return protect('warning', t('sewr.core.packages.simulated_nothing_changed_the_output', 'Simulated: nothing changed. The output says what apk would do. {earlier}', { earlier: earlierText(j) }));
		if (j.code === -1) return protect('error', t('sewr.core.packages.it_couldn_t_run', 'It couldn\'t run.'));
		return protect('error', t('sewr.core.packages.apk_would_fail_exit_status', 'apk would fail (exit status {code}): its output says why. Nothing changed.', { code: j.code }));
	}
	if (j.stopped) return j.action === 'update' ? protect('error', t('sewr.core.packages.stopped_before_apk_was_done', 'Stopped before apk was done: update the lists again.'))
		: protect('error', t('sewr.core.packages.stopped_before_apk_was', 'Stopped before apk was done: a package may be left half installed or removed. Run the action again, or apk fix over SSH.'));
	if (j.locked) return protect('error', t('sewr.core.packages.another_apk_over_ssh_or', 'Another apk (over SSH or in LuCI) has the package database locked: try again once it\'s done.'));
	if (j.lost) return protect('error', t('sewr.core.packages.it_ended_without_saying_how', 'It ended without saying how (it was stopped, or the router ran out of memory). The list below shows what\'s installed now.'));
	if (j.code === 0) return protect('state', t('sewr.core.packages.job_done', 'Done (exit status 0).'));
	if (jobOk(j)) return protect('warning', t('sewr.core.packages.done_earlier', 'Done. {earlier}', { earlier: earlierText(j) }));
	if (j.code === -1) return protect('error', t('sewr.core.packages.it_couldn_t_run', 'It couldn\'t run.'));
	return protect('error', t('sewr.core.packages.apk_ended_with_exit_status', 'apk ended with exit status {code}: its output says why.', { code: j.code }));
}

// how owut's upgrade ended, when it ended at all: one that flashed takes
// the router (and the job, in /var/run) down with it
function owutOutcome(j: PackageJob): string {
	const kept = t('sewr.core.packages.the_router_keeps_running_its', 'The router keeps running its firmware.');
	if (j.flashing && j.code === 0) return protect('state', t('sewr.core.packages.owut_handed_the_image', 'owut handed the image to sysupgrade, which flashes it and restarts the router: it\'s unreachable for a few minutes.'));
	if (j.flashing) return protect('error', t('sewr.core.packages.owut_handed_the_image_to_sysupgrade', 'owut handed the image to sysupgrade, then ended with exit status {code}: sysupgrade may still flash it. Wait a few minutes, then see the version on the Overview.', { code: j.code }));
	if (j.stopped) return protect('error', t('sewr.core.packages.stopped_before_owut_flashed_anything', 'Stopped before owut flashed anything. {kept}', { kept }));
	if (j.handoverFailed) return protect('error', t('sewr.core.packages.owut_handed_the_image_to_sysupgrade_which', 'owut handed the image to sysupgrade, which didn\'t take it: owut\'s output may say why, the system log more. {kept}', { kept }));
	if (j.lost) return protect('error', t('sewr.core.packages.it_ended_without_saying', 'It ended without saying how (it was stopped, or the router ran out of memory). The Overview shows the version the router runs.'));
	if (j.code === 0) return protect('state', t('sewr.core.packages.owut_ended_without_flashing_its', 'owut ended without flashing: its output says why (nothing to upgrade, most likely). {kept}', { kept }));
	if (j.code === -1) return protect('error', t('sewr.core.packages.it_couldnt_run', 'It couldn\'t run. {kept}', { kept }));
	return protect('error', t('sewr.core.packages.owut_ended_with_exit_status', 'owut ended with exit status {code} before flashing: its output says why (its checks, or the build on the sysupgrade server). {kept}', { code: j.code, kept }));
}

// how a download ended (uclient-fetch's exit statuses as seen on 25.12:
// 4 no connection, 5 a certificate not trusted, 8 an HTTP error)
function fetchOutcome(j: PackageJob): string {
	if (j.stopped) return protect('error', t('sewr.core.packages.fetch_stopped', 'Stopped: nothing was kept.'));
	if (j.lost) return protect('error', t('sewr.core.packages.fetch_lost', 'It ended without saying how (it was stopped, or the router ran out of memory): nothing was kept.'));
	if (j.tooBig) return protect('error', t('sewr.core.packages.fetch_too_big', '{max, select, none {The file is bigger than a package may be: nothing was kept.} other {The file is bigger than {max}, the most a package may be now: nothing was kept.}}', { max: j.limit ? mib(j.limit) : 'none' }));
	if (j.empty) return protect('error', t('sewr.core.packages.fetch_empty', 'The server sent nothing: nothing was kept.'));
	if (j.code === 0) return protect('state', t('sewr.core.packages.fetch_done', 'Downloaded {size}. The router checks it as an uploaded package before it can be installed.', { size: sizeText(j.size ?? 0) }));
	if (j.code === -1) return protect('error', t('sewr.core.packages.it_couldn_t_run', 'It couldn\'t run.'));
	if (j.code === 4) return protect('error', t('sewr.core.packages.fetch_no_connection', 'The router couldn\'t reach the server (exit status 4): check the address and the router\'s connection. Nothing was kept.'));
	if (j.code === 5) return protect('error', t('sewr.core.packages.fetch_certificate', 'The server\'s certificate isn\'t one the router trusts (exit status 5): nothing was kept. The router checks https against its CA certificates (the ca-bundle package) and its clock.'));
	if (j.code === 8) return protect('error', t('sewr.core.packages.fetch_http_error', 'The server answered with an error (exit status 8): its output says which. Nothing was kept.'));
	return protect('error', t('sewr.core.packages.fetch_failed', 'uclient-fetch ended with exit status {code}: its output says why. Nothing was kept.', { code: j.code ?? '' }));
}

const mib = (n: number) => `${fixed((n / 1048576), 1)} MiB`;

// The last path segment of a URL (its file, as the job's title names it),
// else its host; the URL itself if it isn't one.
export function urlFileName(url: string | undefined): string {
	if (!url) return t('sewr.core.packages.the_package', 'the package');
	const m = /^[a-z]+:\/\/([^/?#]*)([^?#]*)/i.exec(url);
	if (!m) return url;
	const file = m[2].split('/').filter(Boolean).pop();
	return file ?? m[1];
}
