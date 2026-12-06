// End-to-end test of the built @sewr/client (ui/client/dist, which it
// builds first) against the dev container, with no browser:
//
//   SEWR_URL=http://127.0.0.1:8188 ROUTER_SH='podman exec -i sewr-dev sh -c' node e2e/client.ts
//
// It signs in as root (empty password, the dev container's) and asks
// `sewr info`; applies a host name with StagedChanges and confirms it (the
// router's `uci get` agrees); applies another with confirmBy 'user' and
// undoes it (the router's value doesn't change, the change is staged
// again); tries a second apply while one waits by hand (refused) and
// rolls that back; uploads a small archive to sewr-backup, checks and
// discards it, and has a file past the limit refused before sending;
// reads sewr-packages' job; signs out and finds the session gone. Every
// sewr* reply is checked against api/ubus/*.json (tools/ubus-contract.ts).
//
// Only the dev container: localhost, and the board name e2e/gate.ts
// checks; there's no --i-know. At the end, passed or failed, it reverts
// what its session staged, rolls back an apply of its own still waiting,
// removes its upload and, if the host name isn't the one it started with,
// puts it back (apply and confirm).

import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { checkCall, type Seen } from '../tools/ubus-contract.ts';
import { devGate, routerShell, shellGate } from './gate.ts';

type Client = typeof import('../client/src/index.ts');

const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
const routerSh = routerShell();
const router = (cmd: string) => execFileSync(routerSh[0], [...routerSh.slice(1), cmd], { encoding: 'utf8' }).trim();

// the package as it's shipped: built now, imported from dist/
const CLIENT = join(import.meta.dirname, '../client');
execFileSync(process.execPath, [join(CLIENT, 'build.ts')], { stdio: 'inherit' });
const c = await import(pathToFileURL(join(CLIENT, 'dist/index.js')).href) as Client;

let failures = 0;
const ok = (what: string, pass: boolean, more = '') => {
	console.log(`${pass ? 'ok  ' : 'FAIL'} ${what}${more ? ` (${more})` : ''}`);
	if (!pass) failures++;
};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// every request's sewr* calls and replies, checked against the contract
const seen: Seen = { calls: new Map(), problems: new Map() };
const fetch = async (url: string, init: RequestInit): Promise<Response> => {
	const res = await globalThis.fetch(url, init);
	const text = await res.text();
	try {
		const req = JSON.parse(String(init.body)), rep = JSON.parse(text);
		const byId = new Map((Array.isArray(rep) ? rep : [rep]).map((r: any) => [r?.id, r]));
		for (const q of Array.isArray(req) ? req : [req]) checkCall(q, byId.get(q.id), seen);
	} catch {
		// not JSON-RPC: the client says so itself
	}
	return new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
};

const ubus = new c.Ubus({ url: `${base}/ubus`, fetch });
const gate = await devGate(base, false, async () => {
	await ubus.login('root', process.env.SEWR_PASSWORD ?? '');
	return ubus;
});
const refuse = gate.refuse ?? shellGate(routerSh, gate.board?.hostname);
if (refuse) {
	console.error(`refused: ${refuse}`);
	await ubus.logout();
	process.exit(2);
}

const api = c.sewrApi(ubus);
const uci = new c.Uci(ubus);
const routerName = () => router('uci get system.@system[0].hostname');
const startName = routerName();
let token: string | undefined; // an apply of ours made by hand
let upload: string | undefined;

// what the session has staged now in system, as the router sees it with it
const staged = async () => (await uci.changes()).system?.length ?? 0;
const setName = (hostname: string) => uci.set('system', '@system[0]', { hostname });

async function run() {
	const info = await api.sewr.info();
	ok('sewr info', info.api === c.API && info.objects.includes('sewr'), `version ${info.version}, api ${info.api}, ${info.objects.length} objects`);

	// apply and confirm
	const name = `client-e2e-${process.pid}`;
	await setName(name);
	let changes = new c.StagedChanges(uci, { timeout: 60 });
	await changes.apply();
	ok('StagedChanges: applied and confirmed', changes.state.apply.phase === 'applied');
	ok('  the router has it', routerName() === name);
	const p = await api.sewr.pending();
	ok('  nothing waits, the last confirmed', 'pending' in p && !p.pending && p.last?.result === 'confirmed');

	// apply, then undo (confirmBy 'user')
	await setName(`${name}-undone`);
	changes = new c.StagedChanges(uci, { timeout: 60, confirmBy: 'user' });
	const asked = new Promise<void>(res => {
		const stop = changes.subscribe(s => {
			if (s.apply.phase === 'confirming' && s.apply.asking) {
				stop();
				res();
			}
		});
	});
	const applying = changes.apply();
	await asked;
	await sleep(1500);
	const undo = changes.rollback();
	await applying; // ends once the rollback takes over
	await undo;
	const a = changes.state.apply;
	ok('StagedChanges: undone', a.phase === 'rolled-back' && a.reason === 'requested');
	ok('  the router kept the confirmed name', routerName() === name);
	ok('  the change is staged again', await staged() === 1);
	await uci.revert('system');

	// by hand: a second apply while one waits is refused, then rolled back
	await setName(`${name}-by-hand`);
	const r = await uci.apply(60);
	token = r.status === 'applied' ? r.token : undefined;
	ok('apply by hand', !!token);
	const second = await api.sewr.apply({ timeout: 60 });
	ok('  a second apply while it waits: refused', 'refused' in second && second.refused === 'pending');
	const back = await uci.rollback(token!);
	ok('  rolled back', back.status === 'ended' && back.how === 'rolled-back', JSON.stringify(back));
	token = undefined;
	await uci.revert('system');

	// an upload to sewr-backup: a small archive, checked and discarded
	const limits = await c.loadUploadInfo(ubus, 'sewr-backup');
	ok('backup upload_info', limits.max > 0 && limits.chunk > 0, `max ${limits.max}, chunk ${limits.chunk}`);
	const bytes = new Uint8Array(execFileSync('sh', ['-c', 'd=$(mktemp -d) && mkdir -p "$d/etc/config" && printf "config test x\\n" > "$d/etc/config/e2etest" && tar -C "$d" -czf - etc && rm -r "$d"']));
	let sent = 0;
	upload = await c.uploadChunks(ubus, 'sewr-backup', 'upload', bytes, {
		limits, progress: n => sent = n, onId: id => upload = id,
		refused: rep => {
			const code = c.refusal(rep);
			if (code) throw new Error(`refused: ${code}`);
		},
	});
	ok('backup upload', upload.length === 32 && sent === bytes.length, `${bytes.length} bytes`);
	const checked = await api.backup.check_upload({ id: upload });
	ok('  checked', !('refused' in checked) && 'files' in checked && checked.files.some(f => f.path === 'etc/config/e2etest'));
	const gone = await api.backup.discard({ id: upload });
	ok('  discarded', 'discarded' in gone && gone.discarded);
	upload = undefined;
	const tooBig = await c.uploadChunks(ubus, 'sewr-backup', 'upload', new Uint8Array(limits.max + 1), { limits, refused: () => {} }).then(() => undefined, e => e);
	ok('a file past the limit: refused before sending', tooBig instanceof c.ClientError && tooBig.code === 'too_big');

	// a package job, as a client reads it
	const out = new c.JobOutput();
	const job = await c.takeJobOutput(args => api.packages.job(args), c.jobFrom, out);
	ok('packages job read', job === undefined || typeof job.id === 'string', job ? `job ${job.id}, running ${job.running}` : 'none yet');

	// an error that's no TIMEOUT isn't uncertain; signed out, the session is gone
	const e = await api.sewr.confirm({ token: '0'.repeat(32) }).then(() => undefined, x => x);
	ok('a confirm of no apply: NO_DATA, not uncertain', e instanceof c.UbusError && e.hasStatus(c.UbusStatus.NO_DATA) && !c.isUncertain(e));
}

// puts back what the run changed, whatever happened
async function cleanUp() {
	try {
		if (token) await uci.rollback(token).catch(() => undefined);
		if (upload) await api.backup.discard({ id: upload }).catch(() => undefined);
		await uci.revert('system').catch(() => undefined);
		if (routerName() !== startName) {
			// an apply still waiting (ours or not) ends by its timer first
			for (let i = 0; i < 120; i++) {
				const p = await api.sewr.pending();
				if ('pending' in p && !p.pending) break;
				await sleep(1000);
			}
			await setName(startName);
			const changes = new c.StagedChanges(uci, { timeout: 60 });
			await changes.apply();
			ok('host name put back', routerName() === startName, startName);
		}
	} catch (e) {
		ok('clean-up', false, (e as Error).message);
	}
}

try {
	await run();
} catch (e) {
	ok('run', false, (e as Error).stack ?? String(e));
} finally {
	await cleanUp();
}

await ubus.logout();
const after = await api.sewr.info().then(() => undefined, x => x);
ok('signed out: the session is gone', after instanceof c.UbusError && (after.accessDenied || after.forbidden));

for (const [what, examples] of seen.problems) ok(`contract: ${what}`, false, examples.join(' | '));
const methods = [...seen.calls.keys()].length;
ok(`every sewr reply fits api/ubus (${methods} methods)`, seen.problems.size === 0);
console.log(failures ? `\n${failures} failed` : '\nall passed');
process.exitCode = failures ? 1 : 0;
