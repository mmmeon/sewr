// The package job as both clients show it beside Packages (the shell's
// notice, Firmware): stopping it, and where it's followed. Apart from
// packages.ts, which loads with its page.

import { logText } from '../job-log.ts';
import type { PackageJob } from '../package-job.ts';
import { t } from '../i18n.ts';

export const STOP_JOB = {
	get label() { return t('sewr.core.views.packages.stop_job.label', 'Stop apk'); },
	get ask() { return t('sewr.core.views.packages.stop_job.ask', 'Stop apk now?'); },
	get detail() { return t('sewr.core.views.packages.stop_job.detail', 'It ends at once, with whatever package script runs. Stopped part way, a package can be left half installed or removed: run the action again, or apk fix over SSH.'); },
};
// sewr-app-owut's firmware upgrade, stopped before it flashes (once the
// image is checked and handed to sysupgrade, the page doesn't offer it)
export const STOP_OWUT = {
	get label() { return t('sewr.core.views.packages.stop_owut.label', 'Stop owut'); },
	get ask() { return t('sewr.core.views.packages.stop_owut.ask', 'Stop the firmware upgrade now?'); },
	get detail() { return t('sewr.core.views.packages.stop_owut.detail', 'owut ends at once, before it flashes anything: the image built on the sysupgrade server stays there, and the router keeps its firmware.'); },
};
// a download (fetch): nothing is installed yet, so stopping leaves nothing
export const STOP_FETCH = {
	get label() { return t('sewr.core.views.packages.stop_fetch.label', 'Stop the download'); },
	get ask() { return t('sewr.core.views.packages.stop_fetch.ask', 'Stop the download now?'); },
	get detail() { return t('sewr.core.views.packages.stop_fetch.detail', 'It ends at once and keeps nothing: nothing was installed yet.'); },
};
// owut checked the image (its -v line, right before it calls sysupgrade,
// then its last, once that call returned): nothing stops it now
// (sysupgrade runs under procd, outside the job), the router is likely
// about to restart; whether sysupgrade took it is the runner's to say
// (the job's flashing, or handoverFailed)
// (the same pattern as the router's, sewr.apk's OWUT_HANDED_OVER)
export const owutHandedOver = (text: string) => /(^|\n)[ \t]*(Checks complete, image is valid\.|Installing [^ \n]+ and rebooting)/.test(logText(text));
// whether Stop is offered for a running job: never once owut handed over
export const jobStoppable = (j: PackageJob | undefined, text: string) => !!j?.running && !(j.action === 'owut_upgrade' && (j.flashing || owutHandedOver(text)));
// what stopping a job asks: apk's, owut's or a download's
export const stopJobQuestion = (j: PackageJob | undefined) => (j?.action === 'owut_upgrade' ? STOP_OWUT : j?.action === 'fetch' ? STOP_FETCH : STOP_JOB);
// where a job is followed: Packages, or Firmware for owut's upgrade
export const jobPage = (j: Pick<PackageJob, 'action'> | undefined) => (j?.action === 'owut_upgrade' ? { label: t('sewr.core.pages.title.firmware', 'Firmware'), go: { path: '/firmware' } } : { label: t('sewr.core.pages.title.packages', 'Packages'), go: { path: '/packages' } });
