// sewr's demo: a router in the process, made of the replies recorded from
// the dev container (recorded.json, made by core/test/recorded/record.ts:
// made-up data) and a stateful uci (fake.ts) for staging, apply, confirm
// and rollback. Nothing leaves the process.
//
// - A read answers as recorded (the first reply recorded for the same
//   object, method and params), with its times shifted once, at the start,
//   as if recorded a minute before (RECORDED_AGO_MS): log lines, lease
//   expiry, the history's records, the package lists' update; the clock
//   and the uptime go on from there. The host name the router reports is its
//   system config's, as it is now.
// - uci and the plugin's apply, pending, confirm, rollback, committed and
//   history are the fake's: the settings start as the recorded committed
//   configs, an apply commits them in memory, a rollback (or the timeout)
//   puts them back. The history lists the recorded records; applies made
//   in the demo aren't added.
// - Every other call sewr's ACL, or a package's, grants only as write
//   access (a reboot, a firmware flash, a backup restored, a package
//   installed, a service started or stopped, a diagnostic run, a login or
//   key added, a key pair made) is refused with DEMO_NOT_DONE, and so is a
//   command (file exec) nothing was recorded for: nothing is pretended.
// - Any other read with nothing recorded answers "Object not found" in
//   the demo's words (NOT_IN_DEMO): the code takes it as a missing object,
//   the pages' words say it isn't in the demo (errors.ts, demoText); a
//   config nothing was recorded of too. A guard the recordings don't
//   answer true or false is false: what it guards is left out quietly.
import type { Ubus } from '../client.ts';
import { DEMO_NOT_DONE, DEMO_REFUSED_CODE, NOT_IN_DEMO } from '../errors.ts';
import { type Section, uciRouter } from './fake.ts';

export { DEMO_NOT_DONE, NOT_IN_DEMO };

export interface RecordedCall {
	object: string;
	method: string;
	params: unknown;
	reply: { result?: unknown[]; error?: unknown };
}

/** What record.ts writes: every page's calls and their replies, and when. */
export interface Recording {
	source?: string;
	recordedAt: number; // ms
	pages: Record<string, RecordedCall[]>;
}

// a JSON-RPC error uhttpd never sends: not a missing object, not a refused
// login, not a lost connection
const REFUSED = { error: { code: DEMO_REFUSED_CODE, message: DEMO_NOT_DONE } };
// uhttpd's "Object not found", in the demo's words
const MISSING = { error: { code: -32000, message: NOT_IN_DEMO } };

/**
 * The calls the demo refuses: every one sewr's ACL grants only as write
 * access, but uci's staging and the plugin's apply, confirm and rollback,
 * which it carries out in memory; and the packages' own write-only calls
 * (their ACL files). file exec is refused unless recorded (its own rule).
 */
export const DEMO_REFUSED: ReadonlySet<string> = new Set([
	'system.reboot', 'rc.init', 'network.interface.up', 'network.interface.down',
	'sewr.drift_seen',
	'sewr-backup.upload', 'sewr-backup.check_upload', 'sewr-backup.discard', 'sewr-backup.restore', 'sewr-backup.factory_reset', 'sewr-backup.set_keep', 'sewr-backup.forget_package_list',
	'sewr-cron.set_crontab',
	'sewr-diag.run',
	'sewr-firewall.write_include', 'sewr-firewall.check_include',
	'sewr-firmware.upload', 'sewr-firmware.check_upload', 'sewr-firmware.discard', 'sewr-firmware.upgrade',
	'sewr-firmware.config_upload', 'sewr-firmware.check_config', 'sewr-firmware.discard_config',
	'sewr-logins.set', 'sewr-logins.remove',
	'sewr-monitor.kill', 'sewr-monitor.scan',
	'sewr-packages.start', 'sewr-packages.start_untrusted', 'sewr-packages.stop', 'sewr-packages.upload', 'sewr-packages.check_upload', 'sewr-packages.discard',
	'sewr-packages.fetch',
	'sewr-packages.set_feed',
	'sewr-system.add_key', 'sewr-system.remove_key', 'sewr-system.set_key_options', 'sewr-system.set_password', 'sewr-system.cert_paths',
	'sewr-system.upload_cert', 'sewr-system.set_rc_local', 'sewr-system.set_user_password', 'sewr-system.lock_user', 'sewr-system.write_web_auth',
	'sewr-system.set_order', 'sewr-system.use_new_script',
	// the packages': sewr-app-ddns, -vnstat2, -wireguard, -pbr (procd's
	// service list, every service's command lines: its write access)
	'ddns-sewr.reload_service', 'owut-sewr.set_check', 'owut-sewr.upgrade', 'vnstat2-sewr.remove_interface', 'service.list',
	'wireguard-sewr.generate_key', 'wireguard-sewr.generate_pair', 'wireguard-sewr.generate_psk', 'wireguard-sewr.export_peer',
]);

// what the fake uci answers, not the recordings
const STATEFUL = new Set(['uci.get', 'uci.set', 'uci.add', 'uci.delete', 'uci.order', 'uci.changes', 'uci.revert',
	'sewr.apply', 'sewr.pending', 'sewr.confirm', 'sewr.rollback', 'sewr.committed', 'sewr.history']);

// the demo's session id (rpcd's are 32 hex digits)
const DEMO_SID = 'de300000000000000000000000000000';

// The recording, moved to now, was made this long before the start: no
// time it holds (a lease's 12 h, the log's lines) sits on the edge of a
// minute the pages count in, so the same screens show from run to run.
export const RECORDED_AGO_MS = 60_000;

const key = (object: string, method: string, params: unknown) => `${object}.${method} ${JSON.stringify(params ?? {})}`;
const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The demo's router: a Ubus on a fetch that answers in the process.
 * now: the clock (ms), for the tests.
 */
export function demoRouter(rec: Recording, { now = Date.now }: { now?: () => number } = {}) {
	// how far the recording is moved, in whole seconds: it was made a
	// minute before the start (RECORDED_AGO)
	const shiftS = Math.floor((now() - RECORDED_AGO_MS - rec.recordedAt) / 1000);
	const shiftMs = shiftS * 1000;
	// seconds since the recording, as moved: the uptime has gone on by them
	const elapsedS = () => Math.max(0, Math.floor((now() - rec.recordedAt - shiftMs) / 1000));

	const replies = new Map<string, RecordedCall['reply']>();
	for (const c of Object.values(rec.pages).flat()) {
		const k = key(c.object, c.method, c.params);
		if (!replies.has(k)) replies.set(k, c.reply);
	}
	const recorded = (object: string, method: string): unknown =>
		Object.values(rec.pages).flat().find(c => c.object === object && c.method === method)?.reply.result?.[1];

	// the settings: the committed configs as recorded (the plugin's
	// committed of all of them), each a list of sections in the file's order
	const committed = Object.values(rec.pages).flat()
		.filter(c => c.object === 'sewr' && c.method === 'committed' && isObj(c.reply.result?.[1]))
		.map(c => (c.reply.result![1] as { configs: Record<string, Record<string, Section>> }).configs)
		.reduce<Record<string, Record<string, Section>>>((all, configs) => ({ ...all, ...configs }), {});
	const configs = Object.fromEntries(Object.entries(committed).filter(([, v]) => isObj(v) && !('error' in v)).map(([c, sections]) => [c,
		Object.values(sections).sort((a, b) => Number(a['.index']) - Number(b['.index'])).map(({ '.index': _, ...s }) => s as Section)]));

	// the configs recorded as missing (uci get: NOT_FOUND, as no wireless)
	const missingConfigs = new Set(Object.values(rec.pages).flat()
		.filter(c => c.object === 'uci' && c.method === 'get' && c.reply.result?.[0] === 4).map(c => (c.params as { config: string }).config));
	const r = uciRouter(now, configs, { commits: true, log: false });
	// one client, signed in or not: its session's changes are its own
	r.mine = () => true;
	const history = recorded('sewr', 'history');
	if (isObj(history)) {
		r.history = {
			...history as typeof r.history,
			records: (history.records ?? []).map((x: unknown) => (isObj(x) && typeof x.time === 'number' ? { ...x, time: x.time + shiftS } : x)),
		};
	}
	const hostname = () => String(r.file('system').find(s => s['.type'] === 'system')?.hostname ?? 'OpenWrt');

	// what a recorded reply becomes now
	const live: Partial<Record<string, (d: any, params: any) => unknown>> = {
		'system.info': d => ({ ...d, localtime: Math.floor(now() / 1000), uptime: d.uptime + elapsedS() }),
		'system.board': d => ({ ...d, hostname: hostname() }),
		'sewr-backup.reset_info': d => ({ ...d, hostname: hostname() }),
		'sewr-firmware.info': d => ({ ...d, hostname: hostname(), now: Math.floor(now() / 1000) }),
		'sewr-firmware.status': d => ({ ...d, now: Math.floor(now() / 1000) }),
		// when the package lists were updated, and the router's clock
		'sewr-packages.list': d => packageLists(d),
		'sewr-packages.upgradable': d => packageLists(d),
		'log.read': d => ({ ...d, log: (d.log ?? []).map((e: any) => (typeof e?.time === 'number' ? { ...e, time: e.time + shiftMs } : e)) }),
		// /proc/uptime's text, seconds since boot first
		'sewr-monitor.stats': d => ({ ...d, uptime: uptimeText(d.uptime) }),
		'sewr-monitor.dmesg': d => ({ ...d, uptime: uptimeText(d.uptime) }),
		// rpcd's samples: as many seconds before now as before the recording
		'sewr-monitor.history': d => ({ ...d, samples: (d.samples ?? []).map((s: any) => (typeof s?.uptime === 'number' ? { ...s, uptime: s.uptime + elapsedS() } : s)) }),
		// dnsmasq's lease file: each line's expiry first (0: never)
		'file.read': (d, p) => (p?.path === '/tmp/dhcp.leases' && typeof d.data === 'string'
			? { ...d, data: d.data.replace(/^(\d+)(?= )/gm, (n: string) => (Number(n) > 0 ? String(Number(n) + shiftS) : n)) } : d),
	};
	const packageLists = (d: any) => (isObj(d.lists) ? {
		...d, lists: { ...d.lists, ...typeof d.lists.updated === 'number' ? { updated: d.lists.updated + shiftS } : {}, ...typeof d.lists.now === 'number' ? { now: Math.floor(now() / 1000) } : {} },
	} : d);
	const uptimeText = (t: unknown) => (typeof t === 'string'
		? t.replace(/^(\d+(?:\.\d+)?)/, n => (Number(n) + elapsedS()).toFixed(2)) : t);

	// the definitions (sewr-ext list, as recorded with nothing had) and
	// every guard answer recorded, so either is answered however it's asked
	const extList = replies.get(key('sewr-ext', 'list', { have: [] }))?.result?.[1];
	const guardAnswers = new Map<string, boolean | null>();
	for (const c of Object.values(rec.pages).flat()) {
		const answers = c.object === 'sewr-ext' && c.method === 'guards' ? (c.reply.result?.[1] as { answers?: unknown[] } | undefined)?.answers : undefined;
		const asked = (c.params as { guards?: unknown[] } | undefined)?.guards;
		if (Array.isArray(answers) && Array.isArray(asked)) asked.forEach((g, i) => guardAnswers.set(JSON.stringify(g), answers[i] as boolean | null));
	}
	const ext: Partial<Record<string, (p: any) => object | undefined>> = {
		// the files the caller has by their key: only the key back
		'sewr-ext.list': p => {
			if (!isObj(extList)) return undefined;
			const have = new Set((Array.isArray(p?.have) ? p.have : []).map((h: any) => `${h?.name}\n${h?.key}`));
			const files = (extList.files ?? []).map((f: any) => (isObj(f) && typeof f.text === 'string' && have.has(`${f.name}\n${f.key}`) ? { name: f.name, key: f.key } : f));
			return { result: [0, { ...extList, files }] };
		},
		// one never recorded, or one the container couldn't tell (null):
		// false, so what it guards is left out without a word
		'sewr-ext.guards': p => (Array.isArray(p?.guards)
			? { result: [0, { answers: p.guards.map((g: unknown) => guardAnswers.get(JSON.stringify(g)) ?? false) }] } : undefined),
		// a config nothing was recorded of (one recorded missing, as
		// wireless, answers as recorded: the fake's NOT_FOUND)
		'uci.get': p => (typeof p?.config === 'string' && !(p.config in configs) && !missingConfigs.has(p.config) ? MISSING : undefined),
	};

	// the calls answered "Object not found" (object.method)
	const unanswered = new Set<string>();
	r.override = ({ object, method, params }) => {
		const k = `${object}.${method}`;
		if (k === 'session.login') {
			return { result: [0, { ubus_rpc_session: DEMO_SID, timeout: params?.timeout ?? 300, expires: params?.timeout ?? 300, acls: {}, data: { username: params?.username ?? 'root' } }] };
		}
		if (k === 'session.destroy') return { result: [0] };
		if (k === 'session.access') return { result: [0, params?.object === undefined ? { ubus: { '*': ['*'] }, uci: { '*': ['*'] }, file: { '*': ['*'] } } : { access: true }] };
		if (DEMO_REFUSED.has(k)) return REFUSED;
		const answered = ext[k]?.(params);
		if (answered) return answered;
		if (STATEFUL.has(k)) return undefined;
		const reply = replies.get(key(object, method, params));
		if (!reply) {
			unanswered.add(k);
			// a command nothing was recorded for: never run
			return k === 'file.exec' ? REFUSED : MISSING;
		}
		const fix = live[k];
		const [status, data] = reply.result ?? [];
		return fix && status === 0 && isObj(data) ? { result: [0, fix(data, params)] } : reply;
	};
	return { ubus: r.ubus as Ubus, fetch: r.fetch, router: r, unanswered };
}

