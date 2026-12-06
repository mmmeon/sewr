// What the Packages page's URL and translation checks put on the router
// (e2e/packages.ts in the browser, tui-forms.ts' packages scenario in the
// terminal), and putting it back: a file the router's own uhttpd serves
// (not a package: the check says so, so nothing can be installed), a CGI
// script that only waits (a download that runs until it's stopped), and
// a LuCI language (luci.main.lang de, where /etc/config/luci has none) so
// luci-app-firewall has a translation to offer. Nothing is installed:
// the translation is only ever simulated. The plugin's job files (the last
// job, its output) are saved when it's put and put back when it's removed,
// with the uploads' files the run left removed.

import type { RouterShell } from './startup-script.ts';

export const FETCH_PATH = '/sewr-e2e-fetch/x.apk';
export const FETCH_URL = `http://127.0.0.1${FETCH_PATH}`;
export const SLOW_URL = 'http://127.0.0.1/cgi-bin/sewr-e2e-slow';
const JOBS = '/var/run/rpcd/sewr-packages';
export const UPLOADS = `${JOBS}/up`;
const LUCI = '/etc/config/luci';
// the plugin's job files as they were before the run, and the uploads'
// files there were (kept on the router, so any run's clean-up finds them)
const KEPT = '/tmp/sewr-e2e-package-jobs';
const JOB_FILES = 'job status output pid cut';

// what /etc/config/luci was ('none' without one)
export const luciConfig = (router: RouterShell) => { const c = router(`cat ${LUCI} 2>/dev/null || echo none`); return c === 'none\n' ? 'none' : c; };

export function putPackageFixture(router: RouterShell, luciBefore: string): void {
	// what the run's jobs replace (a clean-up cut off before keeps what it saved)
	// (its marker written last: a save cut short has none, and is made again)
	router(`[ -e ${KEPT}/.saved ] || { rm -rf ${KEPT} && mkdir -p ${KEPT} && for f in ${JOB_FILES}; do [ -e ${JOBS}/$f ] && cp -p ${JOBS}/$f ${KEPT}/; done; ls ${UPLOADS} > ${KEPT}/.uploads 2>/dev/null; touch ${KEPT}/.saved; }; true`);
	router(`mkdir -p /www/sewr-e2e-fetch && head -c 5000 /dev/urandom > /www${FETCH_PATH}`);
	router('printf \'#!/bin/sh\\nsleep 60\\n\' > /www/cgi-bin/sewr-e2e-slow && chmod 755 /www/cgi-bin/sewr-e2e-slow');
	if (luciBefore === 'none') router(`printf 'config core main\\n\\toption lang de\\n' > ${LUCI}`);
}

// the files gone, a download of the slow script ended, the plugin's job
// files as they were before (the run's removed), the uploads' files the run
// left removed, /etc/config/luci as it was; true if anything had to be put
// back there
export function removePackageFixture(router: RouterShell, luciBefore: string): boolean {
	// (no pkill in busybox here; [s] keeps this shell's own line out)
	router(`for p in $(ps w | grep '[s]ewr-e2e-slow' | awk '{print $1}'); do kill $p 2>/dev/null; done; rm -rf /www/sewr-e2e-fetch /www/cgi-bin/sewr-e2e-slow; true`);
	// the job that runs (a download, a simulation) ends first: its runner
	// gone, read as the plugin's runner_pid does (the pid file's process has
	// the job's id among its arguments); still there after 30 s, the job
	// files are left as they are
	const alive = router(`id=$(jsonfilter -i ${JOBS}/job -e @.id 2>/dev/null); for i in $(seq 1 31); do p=$(cat ${JOBS}/pid 2>/dev/null); [ -n "$id" ] && [ -n "$p" ] && { tr '\\0' '\\n' < /proc/$p/cmdline; } 2>/dev/null | grep -qxF "$id" || { echo gone; exit 0; }; [ $i -lt 31 ] && sleep 1; done; echo alive`).trim() === 'alive';
	if (alive) console.log(`warning: the router's package job still runs after 30 s: its files are left as they are (the ones before the run are in ${KEPT})`);
	else router(`if [ -e ${KEPT}/.saved ]; then for f in ${JOB_FILES}; do rm -f ${JOBS}/$f; [ -e ${KEPT}/$f ] && cp -p ${KEPT}/$f ${JOBS}/; done; for f in $(ls ${UPLOADS} 2>/dev/null); do grep -qx "$f" ${KEPT}/.uploads 2>/dev/null || rm -f ${UPLOADS}/$f; done; rm -rf ${KEPT}; fi; true`);
	if (luciConfig(router) === luciBefore) return false;
	if (luciBefore === 'none') router(`rm -f ${LUCI}`);
	else router(`cat > ${LUCI}`, luciBefore);
	return true;
}

// the uploads' files on the router now
export const uploadFiles = (router: RouterShell) => router(`ls ${UPLOADS} 2>/dev/null || true`).trim().split('\n').filter(Boolean);
// whether a package is installed
export const installed = (router: RouterShell, name: string) => router(`apk info -e ${name} >/dev/null 2>&1 && echo yes || echo no`).trim() === 'yes';
// the last job's id on the router
export const lastJob = (router: RouterShell) => router('jsonfilter -i /var/run/rpcd/sewr-packages/job -e @.id 2>/dev/null || true').trim();
