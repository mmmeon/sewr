// What the Health page adds to the settings' checks (health-checks.ts):
// the services, and whether each fix is certainly safe now, and staging
// one. Only the page imports it (not the Overview's count).
//
// - service:NAME: a core service (services.ts' CORE_SERVICES) enabled to
//   start at boot, which its config says should run, not running in two
//   reads RECHECK_MS apart, with no apply waiting and the router up
//   SETTLED_S; read in a request of its own, with health.ts' limit.
// - A fix is offered only where certainly safe (fixWithheld), never with
//   changes staged in its config: root's SSH password sign-in off once
//   the log shows root signing in with one of its keys as they are, none
//   of root with a password, and the sign-in of every dropbear process
//   that isn't one of procd's SSH servers (an open session, or one its
//   server left behind when it restarted). The servers are the processes
//   sewr-monitor processes marks as dropbear's (procd's instances' main
//   pids, which the plugin asks procd for); a reply that says procd
//   couldn't be asked, or has no marks at all (an older sewr), withholds
//   the fix. Dropbear's processes are told by their command line, not
//   their kernel name.

import { allowed as mayCall, call, isSessionGone, type Json, type Result, type Ubus, Uci, type UciChange, type UciChanges, UbusStatus, uciList, type UciValue } from './client.ts';
import { bySeverity, type HealthFacts, healthAllowed, healthCalls, type HealthFinding, healthFindings } from './health-checks.ts';
import { HEALTH_SERVICES_MS, INSTANCE_OFF, INSTANCES } from './health.ts';
import { CORE_SERVICES, parseServices, type Service } from './services.ts';
import { type LogEntry, parseLog } from './log.ts';
import { parseProcesses, type Process } from './processes.ts';
import { plainKeys } from './ssh-keys.ts';
import { sshFingerprint } from './sha256.ts';
import { ofType, type PreflightConfigs, raw } from './uci-forms.ts';
import { healthAccess } from './page-access.ts';
import type { StagedSnapshots } from './snapshot.ts';
import { errorText } from './errors.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

// a service not running is read again this much later: one restarting
// (an apply, a reload) is back by then
export const RECHECK_MS = 5000;
// services aren't read in the router's first minutes (s): they start one by one
export const SETTLED_S = 120;

// --- services

// what's down with it, as far as it goes: another daemon may do the same
// work (a replaced dnsmasq, another web server), so only its own
const SERVICE_WHY: Record<string, string> = {
	get dnsmasq() { return t('sewr.core.health-page.service_why.dnsmasq', 'the DHCP and DNS it serves are down'); },
	get odhcpd() { return t('sewr.core.health-page.service_why.odhcpd', 'the IPv6 router advertisements and DHCPv6 it serves are down'); },
	get dropbear() { return t('sewr.core.health-page.service_why.dropbear', 'SSH through it is down'); },
	get uhttpd() { return t('sewr.core.health-page.service_why.uhttpd', 'the web interface it serves is down'); },
	get sysntpd() { return t('sewr.core.health-page.service_why.sysntpd', 'it doesn\'t keep the router\'s clock, and certificates and schedules depend on the clock'); },
	get log() { return t('sewr.core.health-page.service_why.log', 'logd\'s system log isn\'t kept'); },
};

// Whether a service's config says it should run (undefined: can't tell,
// from a config not read or in a form not read here): an instance on, as
// its init script reads the off switch (health.ts' INSTANCES and
// INSTANCE_OFF: dnsmasq's disabled 1, uhttpd's enabled 0, dropbear's
// enable 0), and for dropbear one that listens everywhere (one bound to
// an interface doesn't start while it has no address); sysntpd with NTP
// on and servers listed; odhcpd and log always.
function shouldRun(name: string, c: PreflightConfigs): boolean | undefined {
	if (name === 'odhcpd' || name === 'log') return true;
	if (name === 'sysntpd') {
		const ntp = c.system?.ntp;
		if (!ntp || ntp['.type'] !== 'timeserver' || !healthAllowed(ntp)) return undefined;
		return raw(ntp, 'enabled') !== '0' && uciList(ntp.server as UciValue).length ? true : undefined;
	}
	const config = Object.keys(INSTANCES).find(k => INSTANCES[k] === name);
	if (!config || !c[config]) return undefined;
	const [option, off] = INSTANCE_OFF[name];
	const list = ofType(c[config], name);
	// (the switch in a form the init script may read otherwise: can't tell)
	if (list.some(s => option in s && !['0', '1'].includes(raw(s, option)))) return undefined;
	const on = list.filter(s => raw(s, option) !== off);
	if (name !== 'dropbear') return on.length > 0;
	return on.some(s => healthAllowed(s) && !raw(s, 'Interface') && !raw(s, 'DirectInterface')) ? true : on.length ? undefined : false;
}

export function serviceFindings(reads: Service[][] | undefined, c: PreflightConfigs): HealthFinding[] {
	if (!reads?.length) return [];
	return CORE_SERVICES.flatMap(name => {
		const all = reads.map(list => list.find(s => s.name === name));
		if (!all.every(s => s?.enabled === true && s.running === false) || shouldRun(name, c) !== true) return [];
		return [{
			id: `service:${name}`, severity: 'problem' as const, configs: [], page: '/services',
			text: t('sewr.core.health-page.is_set_to_start_at', '{name} is set to start at boot but isn\'t running: {why}.', { name, why: SERVICE_WHY[name] }),
		}];
	});
}

// the services a first read says are enabled and not running, which a
// second read must say too
export const notRunning = (list: Service[]) => list.filter(s => CORE_SERVICES.includes(s.name) && s.enabled && s.running === false).map(s => s.name);

// --- when a fix is safe

export interface FixFacts {
	staged?: UciChanges;           // the session's staged changes (undefined: not known)
	log?: LogEntry[];              // the system log (undefined: not read)
	// the processes; services: whether the plugin marked procd's services'
	// main pids (false: procd couldn't be asked; undefined: not said)
	processes?: { list: Process[]; complete: boolean; services?: boolean };
}

// dropbear's lines in the log (authpriv): a sign-in, by its process
const SIGNIN = /^dropbear\[(\d+)\]: (?:Pubkey auth succeeded for '([^']*)' with \S+ key (SHA256:[A-Za-z0-9+/]+)|Password auth succeeded for '([^']*)'|Auth succeeded with blank password for '([^']*)')/;
const signIns = (log: LogEntry[]) => log.filter(e => e.facility === 'authpriv').flatMap(e => {
	const m = e.message.match(SIGNIN);
	return m ? [{ pid: Number(m[1]), user: m[2] ?? m[4] ?? m[5], key: m[3] }] : [];
});

// Why root's password sign-in can't be turned off for certain now, or
// undefined when it can: the log must show root signing in with one of
// its keys as they are (so dropbear takes it, and someone has it), and no
// sign-in of root with a password; every dropbear process that isn't one
// of procd's SSH servers is a session (an open one, or one left when its
// server restarted: its parent then isn't a server), which the log must
// show signing in (one that doesn't may use a password, and may be what
// reaches this page: an SSH tunnel).
function sshWithheld(facts: HealthFacts, x: FixFacts): string | undefined {
	if (!x.log) return t('sewr.core.health-page.sewr_can_t_read_the', 'sewr can\'t read the system log, so it can\'t tell whether root\'s key works.');
	const seen = signIns(x.log);
	if (seen.some(s => s.user === 'root' && !s.key)) return t('sewr.core.health-page.the_system_log_shows_root', 'The system log shows root signing in over SSH with a password: someone still uses it.');
	const fingerprints = new Set(plainKeys(facts.keys).map(k => sshFingerprint(k.blob)));
	if (!seen.some(s => s.user === 'root' && s.key && fingerprints.has(s.key)))
		return t('sewr.core.health-page.the_system_log_doesn_t', 'The system log doesn\'t show root signing in with its SSH key since the log began: sign in over SSH with the key once, then Check again.');
	if (!x.processes?.complete) return t('sewr.core.health-page.sewr_can_t_see_the', 'sewr can\'t see the router\'s processes, so it can\'t tell how the SSH sessions open now signed in.');
	// (no marks is "can't tell", never "no servers")
	if (x.processes.services !== true) return t('sewr.core.health-page.sewr_can_t_tell_which', 'sewr can\'t tell which dropbear processes are SSH servers, so it can\'t tell them from SSH sessions open now.');
	const sessions = x.processes.list.filter(p => p.service !== 'dropbear' && dropbearOrUnknown(p));
	if (sessions.some(p => !seen.some(s => s.pid === p.pid))) return t('sewr.core.health-page.an_ssh_session_is_open', 'An SSH session is open whose sign-in the system log doesn\'t show: it may use root\'s password.');
	return undefined;
}

// Whether a process may be one of dropbear's: its command line's program
// is dropbear (OpenWrt's dropbear runs each connection's child with
// fexecve, whose kernel name, comm, is then the fd's number before Linux
// 6.14: never told by that alone), or comm says so; or its command line
// can't be read (not a kernel thread, nor a zombie: its connection is
// gone), so it may be.
const dropbearOrUnknown = (p: Process) => {
	if (p.kernel || p.state === 'Z') return false;
	const program = p.cmd.split(' ')[0].replace(/^.*\//, '');
	return !p.cmd || program === 'dropbear' || p.name === 'dropbear';
};

// Why the finding's fix isn't offered now (undefined: it is): its config
// with changes staged, or what the fix itself needs to be safe.
export function fixWithheld(f: HealthFinding, facts: HealthFacts, x: FixFacts): string | undefined {
	if (!f.fix) return undefined;
	if (!x.staged) return t('sewr.core.health-page.sewr_cant_read_the', 'sewr can\'t read the staged changes.');
	if (x.staged[f.fix.config]?.length) return protect('error', t('sewr.core.common.config_has_staged', '{config} has changes staged: apply or revert them first.', { config: f.fix.config }));
	if (f.id.startsWith('ssh-password:')) return sshWithheld(facts, x);
	return undefined;
}

// --- reading it

export interface HealthLoad {
	facts: HealthFacts;
	findings: HealthFinding[];
	fixes: FixFacts;
}

const sleep = (ms: number) => new Promise(res => setTimeout(res, ms));
const gone = (rs: Result<Json>[]) => {
	for (const r of rs) if (!r.ok && isSessionGone(r.error)) throw r.error;
};

// rc list (and whether an apply waits) in a request of its own, with its
// limit; again RECHECK_MS later where a service isn't running. Read only
// while nothing restarts the services on purpose: no apply waiting
// (anyone's: its services may still be coming back), the router up
// SETTLED_S (booting, they start one by one). Undefined: not read.
async function readServices(ubus: Ubus, recheckMs: number): Promise<Service[][] | undefined> {
	const u = ubus.with({ timeoutMs: HEALTH_SERVICES_MS, quiet: true });
	const read = async () => {
		const rs = await u.batch<Json>([call('rc', 'list'), call('sewr', 'pending'), call('system', 'info')]).catch(() => undefined);
		if (!rs) return undefined;
		gone(rs);
		const [rc, pending, info] = rs;
		const up = info.ok ? info.data?.uptime : undefined;
		return rc.ok && pending.ok && pending.data?.pending === false && typeof up === 'number' && up >= SETTLED_S ? parseServices(rc.data) : undefined;
	};
	const first = await read();
	if (!first || !notRunning(first).length) return first && [first];
	await sleep(recheckMs);
	const again = await read();
	return again && [first, again];
}

// Reads what the page needs: the settings' checks' request, with the
// staged changes; the services' (services: false
// leaves them out); then what the fixes found need (another request,
// only for findings with one). Throws when the session is gone, or the
// committed configs can't be read.
export async function loadHealthPage(ubus: Ubus, access: Map<string, boolean> | undefined, opts: { recheckMs?: number; services?: boolean } = {}): Promise<HealthLoad> {
	const may = (k: keyof typeof healthAccess) => mayCall(access, [healthAccess[k]]) === true;
	const h = healthCalls(access);
	const [replies, reads] = await Promise.all([
		ubus.batch<Json>([...h.calls, call('uci', 'changes')]),
		opts.services !== false && may('services') && may('pending') ? readServices(ubus, opts.recheckMs ?? RECHECK_MS) : Promise.resolve(undefined),
	]);
	const [changes] = replies.slice(h.calls.length);
	const facts = h.take(replies.slice(0, h.calls.length));
	gone([changes]);
	const findings = [...healthFindings(facts), ...serviceFindings(reads, facts.configs)].sort(bySeverity);
	const fixes: FixFacts = {
		...(changes.ok && changes.data?.changes && typeof changes.data.changes === 'object' ? { staged: changes.data.changes as UciChanges } : {}),
	};
	// what the fixes need beyond that, for the findings that have one
	const ssh = findings.some(f => f.fix && f.id.startsWith('ssh-password:'));
	const asked = [
		...(ssh && may('log') ? [['log', call('log', 'read', { stream: false })] as const] : []),
		// with procd's marks (services: the Health page alone asks for them)
		...(ssh && may('processes') ? [['processes', call('sewr-monitor', 'processes', { services: true })] as const] : []),
	];
	if (asked.length) {
		const got = await ubus.batch<Json>(asked.map(([, c]) => c));
		gone(got);
		const result = (k: string) => got[asked.findIndex(([n]) => n === k)] as Result<Json> | undefined;
		const data = (r?: Result<Json>) => (r?.ok ? r.data : undefined);
		// a router before the marks refuses the argument: the list again
		// without it (no marks: which are servers can't be told)
		let listed = result('processes');
		if (listed && !listed.ok && listed.error.hasStatus(UbusStatus.INVALID_ARGUMENT)) {
			[listed] = await ubus.batch<Json>([call('sewr-monitor', 'processes')]);
			gone([listed]);
		}
		const log = data(result('log')), procs = data(listed);
		if (log) fixes.log = parseLog(log);
		if (Array.isArray(procs?.processes)) {
			const { processes, services } = parseProcesses(procs);
			fixes.processes = { list: processes, complete: procs.truncated === false, ...(services !== undefined ? { services } : {}) };
		}
	}
	return { facts, findings, fixes };
}

// --- staging a fix

export type FixOutcome = { staged: true } | { refused: string };

// Stages a finding's fix (Changes.staging and refresh are the caller's):
// reads the router again, and stages it only if the finding is still
// there with the same fix and still offered (fixWithheld, from what's
// read now); then reads what's staged in its config back, which must be
// the fix and nothing else, or it's taken back. Throws when the session
// is gone.
export async function stageHealthFix(ubus: Ubus, access: Map<string, boolean> | undefined, id: string, snapshots?: StagedSnapshots): Promise<FixOutcome> {
	const now = await loadHealthPage(ubus, access, { services: false });
	const f = now.findings.find(x => x.id === id);
	if (!f?.fix) return { refused: t('sewr.core.health-page.gone', 'It isn\'t there any more: the page shows the router as it is now.') };
	const why = fixWithheld(f, now.facts, now.fixes);
	if (why) return { refused: why };
	const { config, section, set } = f.fix;
	const uci = new Uci(ubus);
	try {
		await (snapshots ? snapshots.around(uci, config, () => uci.set(config, section, set)) : uci.set(config, section, set));
		const staged = (await uci.changes())[config] ?? [];
		const want = Object.entries(set).map(([o, v]): UciChange => ['set', section, o, v]);
		const same = (a: UciChange, b: UciChange) => JSON.stringify(a) === JSON.stringify(b);
		if (staged.length !== want.length || !staged.every((c, k) => same(c, want[k]))) {
			// only ours there: taken back; anything else isn't touched
			const ours = staged.every(c => want.some(w => same(c, w)));
			if (ours) {
				await uci.revert(config);
				snapshots?.forget(config);
			} else snapshots?.markRisky(config);
			return { refused: t('sewr.core.health-page.not_the_fix_alone', '{ours, select, yes {What\'s staged in {config} isn\'t the fix alone, so it was taken back.} other {What\'s staged in {config} isn\'t the fix alone, so check it in the bar before applying.}}', { ours: ours ? 'yes' : 'no', config }) };
		}
	} catch (e) {
		if (isSessionGone(e)) throw e;
		return { refused: t('sewr.core.health-page.couldnt_stage_check', 'Couldn\'t stage it: {error}. Check the bar before applying.', { error: errorText(e) }) };
	}
	return { staged: true };
}
