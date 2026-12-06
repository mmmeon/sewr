// Forms through the terminal UI against the dev container: the built
// sewr (tui/dist/sewr.mjs, `pnpm -C tui build`) in a tmux pane (pane.ts,
// as tui.ts runs it), typed into as a user would, each change checked on
// the router itself through ROUTER_SH (`uci`, the files), never only by
// what sewr shows.
//
//   pnpm e2e:tui-forms [--i-know] [--only NAME,...] [--demo]
//
//   SEWR_URL        the router, default http://127.0.0.1:8188
//   SEWR_USER       login, default root (it changes system, dhcp, cron, init.d)
//   SEWR_PASSWORD   its password, default empty (the dev container's)
//   ROUTER_SH       a shell command on the router, default the dev
//                     container's (`podman exec -i sewr-dev sh -c`; set it
//                     with SEWR_URL, gate.ts)
//   SEWR_TUI_SIZES  terminal sizes, default 80x24,120x40: every scenario
//                     runs at each
//   SEWR_TUI_SLOW   ms between keys, to watch (prints the `tmux attach` line)
//
// The scenarios (each in a sewr of its own, quit with q at the end, the
// terminal's modes checked as tui.ts does):
//
//   hostname  System's host name: changed, saved (staged in the session on
//             the router, not committed), applied and kept (committed);
//             changed again, applied (committed), undone (the router's back
//             to the first one, the change staged again, as the bar says),
//             reverted; then put back the same way
//   lease     a DHCP static lease added (uci shows the host), its address
//             changed, then removed (no host left)
//   cron      a scheduled task added (in /etc/crontabs/root), then removed
//             (the file as it was)
//   startup   a test init script's start order (on a script it puts in
//             /etc/init.d, enabled): changed (its START= line and its S##
//             link moved), then set back to the package's (the script
//             byte for byte as it was); network's order changed, Save
//             asked first, n answered: nothing sent; the script, its
//             links and the order's record (/etc/sewr) removed or put
//             back after
//   packages  Packages' install from a URL and with translations (on a
//             fixture it puts on the router, e2e/package-fixture.ts): an
//             http URL asked first, n starting nothing; y downloads it from
//             the router's own uhttpd, checked (not a package), the upload
//             removed; luci-app-firewall's install asked below its row with
//             its German translation ticked, cancelled; nothing installed,
//             the fixture removed after
//   backup    the Backup page's offer from an installed packages' list
//             (on a list it puts on the router, e2e/backup-fixture.ts):
//             the two added after the image ticked, Install ticked…
//             simulated, asked first, n starting nothing, y its job on the
//             page, nothing installed; Forget this list asked (n keeps
//             it), then the list gone from the router; an archive with a file outside /etc
//             checked, the file listed (never restored); the list, the job
//             files and the plugin's uploads put back after
//   firmware  the Firmware page's options, stopping at every question
//             (on a fixture it puts on the router, e2e/firmware-fixture.ts):
//             owut's release blocked by a package with no build, typed under
//             Packages to remove: Upgrade to… asked, n starting nothing; an
//             image the check fails, forced (asked, y), the packages' list
//             ticked, then another router's settings backup instead,
//             checked (its device and file outside /etc listed), both
//             removed; the router's name never typed (the flash question
//             is tui/test's, against core's fake router): nothing flashed;
//             owut's check, its setting and the uploads put back after
//   admin     Administration on a throwaway user (e2e/admin-fixture.ts):
//             its password set (asked first: n sends nothing, then y;
//             never on screen), then locked (asked); on Web content an
//             HTTP authentication entry over / said to cover sewr's pages,
//             staging it asked strongly, n writing nothing; root's
//             password unchanged; the users' files, keys and HTTP
//             authentication files put back after
//   firewall  the Firewall page on a custom rule it commits
//             (e2e/firewall-fixture.ts): a traffic rule's rarer fields
//             in folded groups; the include's Edit the file shows its
//             text, a local file read in for it, Check with fw4 (the
//             container's nft can't check: said so), Stage the new file…
//             asked with the check (n leaves the row as it was, y sets
//             its file to a new one in the form only: nothing staged
//             on the router, the committed config unchanged); the
//             firewall config and /etc/sewr/nftables put back after
//   refused   an invalid host name: Save refuses, nothing staged or
//             committed; a host name changed on the router under an unsaved
//             edit: Save refuses and says so, the router keeps the other's
//   session   a staged change kept over the session's end (rpcd drops the
//             session, sewr asks to sign in again and stages it again);
//             quitting drops it (asked first); a new sewr has nothing
//             staged; the router's committed config never changed
//
// --demo runs them against sewr --demo instead (core/src/demo: no router,
// no container, nothing sent anywhere): each sewr its own demo, so nothing
// is put back. With no router to ask, each change is checked by what sewr
// shows (the form, the bar, the DHCP page's leases, the Backup page's file
// named by the router's host name: the demo's committed config): the host
// name applied and kept, undone (staged again) and reverted; the lease
// added, changed and removed; adding a scheduled task refused in the
// demo's words, nothing listed; Save refusing an invalid host name. Not
// run there: refused's change on the router under an unsaved edit, and
// session (rpcd dropping the session): both need a router's shell.
//
// Only against the dev container without --i-know (gate.ts). Whatever
// happens (a failure, Ctrl-C), it ends by stopping sewr, waiting for an
// apply still pending to end, removing the startup scenario's script and
// the packages scenario's fixture, and putting back the system and dhcp configs, root's crontab and the
// start order's record as they were before it started (written back
// whole when `uci show` or the file differs), then removing the sessions
// it left. Ctrl-C (or SIGTERM) stops at the next wait and cleans up; a
// second quits at once.

import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Ubus, Uci } from '../core/src/client.ts';
import { devGate, routerShell, shellGate } from './gate.ts';
import { Pane, sleep } from './pane.ts';
import { authFiles, putAdminFixture, removeAdminFixture, rootShadow, TEST_USER, testUserState } from './admin-fixture.ts';
import { committedPath, includeFiles, putFirewallFixture, removeFirewallFixture, stagedFirewall, TEST_FILE } from './firewall-fixture.ts';
import { LIST, listText, OFFERED, OUTSIDE_PATH, outsideArchive, putBackupFixture, removeBackupFixture } from './backup-fixture.ts';
import { BACKUP_OUTSIDE, firmwareUploads, junkImage, MISSING, NEWEST, otherBackup, putFirmwareFixture, removeFirmwareFixture, upgrading } from './firmware-fixture.ts';
import { FETCH_URL, installed, lastJob, luciConfig, putPackageFixture, removePackageFixture, uploadFiles } from './package-fixture.ts';
import { ORDER_RECORD, orderRecord, putTestScript, removeTestScript, TEST_SCRIPT, TEST_TEXT, testLinks, testScriptText, testStartLine } from './startup-script.ts';

const args = process.argv.slice(2);
const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
const user = process.env.SEWR_USER ?? 'root';
const password = process.env.SEWR_PASSWORD ?? '';
const sizes = (process.env.SEWR_TUI_SIZES ?? '80x24,120x40').split(',').map(s => {
	const m = /^(\d+)x(\d+)$/.exec(s.trim());
	if (!m) throw new Error(`SEWR_TUI_SIZES: ${s} isn't COLSxROWS`);
	return { cols: Number(m[1]), rows: Number(m[2]) };
});
const slow = Number(process.env.SEWR_TUI_SLOW ?? 0);
const onlyArg = args.indexOf('--only');
const only = onlyArg >= 0 ? new Set(args[onlyArg + 1]?.split(',')) : undefined;
const demo = args.includes('--demo');

const here = new URL('.', import.meta.url).pathname;
const bin = join(here, '../tui/dist/sewr.mjs');
const tmp = join(tmpdir(), `sewr-tui-forms-${process.pid}`);

const failures: string[] = [];
const fail = (s: string) => {
	failures.push(s);
	console.log(`  FAIL ${s}`);
};
const ok = (s: string) => console.log(`  ok   ${s}`);

// --- stopping: the first signal stops at the next wait, a second quits

class Interrupted extends Error {}
let interrupted = 0;
const stop = () => {
	if (interrupted) throw new Interrupted('interrupted');
};

// (Unicode, whatever the locale: the screens are read as Unicode mode draws them)
const pane = new Pane({ bin, base: demo ? undefined : base, user, tmp, slow, stop, args: ['--unicode', ...demo ? ['--demo'] : []] });

// --- the router

const sh = demo ? [] : routerShell();
function onRouter(cmd: string, input?: string): string {
	return execFileSync(sh[0], [...sh.slice(1), cmd], { encoding: 'utf8', timeout: 30_000, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
}
const committed = (o: string) => onRouter(`uci -q get ${o} || true`).trim();
// what rpcd has staged in each session, config by config (its delta files)
const staged = (config: string) => onRouter(`cat /var/run/rpcd/uci-*/${config} 2>/dev/null || true`);
const sessions = () => new Set(onRouter('ubus call session list').match(/"ubus_rpc_session": "[0-9a-f]{32}"/g)?.map(s => s.slice(-33, -1))
	.filter(s => !/^0+$/.test(s)) ?? []);
const HOST = 'system.@system[0].hostname';

function expect(what: string, got: string, want: string) {
	if (got !== want) throw new Error(`${what}: the router has ${JSON.stringify(got)}, not ${JSON.stringify(want)}`);
	ok(`${what}: ${JSON.stringify(got)}`);
}

// --- driving sewr

// the line the cursor is on (› at its start)
const cursorLine = (screen = pane.capture()) => screen.split('\n').find(l => /^ ?› /.test(l));

// the sessions sewr opened on the router (new ones after each sign-in),
// the only ones the clean-up removes
const opened = new Set<string>();
async function signIn() {
	// the demo: no sign-in, no router
	if (demo) return void await pane.until('the first page', () => pane.current(), 20_000);
	const known = sessions();
	await signInKeys();
	for (const s of sessions()) if (!known.has(s)) opened.add(s);
}
async function signInKeys() {
	await pane.waitFor('the sign-in', /Password/, 20_000);
	if (password) pane.paste(password);
	await pane.keys('Enter');
	await pane.until('the first page', () => pane.current(), 20_000);
}

async function startSewr(cols: number, rows: number) {
	pane.start(cols, rows);
	if (slow) console.log(`  watch: tmux -L ${pane.socket} attach -r`);
	await signIn();
}

// key, again while nothing happens (one right after the sign-in, as the
// shell is still being set up, can go unseen)
async function press(key: string, what: string, done: () => boolean) {
	for (let n = 0; ; n++) {
		await pane.keys(key);
		const went = await pane.until(what, () => (done() ? true : undefined), 3000).catch(e => {
			if (n >= 3 || e instanceof Interrupted) throw e;
			return false;
		});
		if (went) return;
	}
}

// the tab chosen on the tabs' line (the row with the t/T hint)
const chosenTab = () => {
	const row = pane.capture(true).split('\n').find(l => /t\/T/.test(l.replace(/\x1b\[[0-9;]*m/g, '')));
	return row ? /\x1b\[(?:[0-9;]*;)?7m\s*([^\x1b]+?)\s*\x1b/.exec(row)?.[1] : undefined;
};

// the next tab, once (a slow draw must not make a second t skip one), as the tabs' line says
async function nextTab(label: string) {
	await pane.keys('t');
	await pane.until(`the ${label} tab chosen`, () => (chosenTab() === label ? true : undefined));
}

// the page by its group (Tab) and title (→)
async function goTo(group: string, page: string, first = 15_000) {
	await pane.still('the first page', first);
	for (let n = 0; n < 6 && pane.current()?.group !== group; n++) {
		const was = pane.current();
		await press('Tab', `the group after ${was?.group}`, () => pane.current()?.group !== was?.group);
	}
	for (let n = 0; n < 12 && pane.current()?.page !== page; n++) {
		const was = pane.current();
		await press('Right', `the page after ${was?.page}`, () => pane.current()?.page !== was?.page);
	}
	const at = pane.current();
	if (at?.group !== group || at.page !== page) throw new Error(`couldn't reach ${group} / ${page}: on ${at?.group} / ${at?.page}`);
	await pane.still(page, first);
}

// the cursor to the first line matching re: down, then up if it isn't below
async function focus(re: RegExp) {
	for (const dir of ['Down', 'Up']) {
		for (let n = 0; n < 80; n++) {
			const line = cursorLine();
			if (line && re.test(line)) return line;
			const was = pane.capture();
			await pane.keys(dir);
			// the end of the lines: nothing moves
			const moved = await pane.until('the cursor to move', () => (pane.capture() !== was ? true : undefined), 1500).catch(e => {
				if (e instanceof Interrupted) throw e;
				return false;
			});
			if (!moved) break;
		}
	}
	throw new Error(`no line ${re} to put the cursor on; the screen:\n${pane.capture()}`);
}

// the text field the cursor is on, typed again (Enter, Ctrl-U, the text, Enter)
async function setText(text: string) {
	await pane.keys('Enter', 'C-u');
	await pane.type(text);
	await pane.keys('Enter');
	await pane.until(`the field to read ${text}`, () => (cursorLine()?.includes(text) && /enter change/.test(pane.capture()) ? true : undefined));
}

const BAR = /(\d+) unapplied changes?/;
async function save() {
	await pane.keys('s');
	await pane.until('Save to stage the edits', () => {
		const s = pane.capture();
		return BAR.test(s) && !/unsaved edits|saving…/.test(s) ? s : undefined;
	});
}

// y to the question asked (re: its words), once it has been up a moment
// (a y typed ahead isn't taken: the question says press y again), until
// it's gone
async function yes(what: string, re: RegExp) {
	await pane.waitFor(what, re);
	await sleep(1000);
	await pane.keys('y');
	let hinted = false;
	await pane.until(`${what} answered`, () => {
		const s = pane.capture();
		if (/press y again/.test(s) && !hinted) {
			hinted = true;
			void pane.keys('y');
		} else if (!/press y again/.test(s)) hinted = false;
		return re.test(s) ? undefined : true;
	}, 10_000);
}

// apply, and once the bar asks, y (again, if it asks so)
async function applyAndKeep() {
	await pane.keys('a');
	await pane.waitFor('the bar to ask to keep the changes', /y keep the changes/, 30_000);
	await sleep(1500);
	await pane.keys('y');
	let hinted = false;
	await pane.until('the apply to be kept', () => {
		const s = pane.capture();
		if (/press y again/.test(s) && !hinted) {
			hinted = true;
			void pane.keys('y');
		} else if (!/press y again/.test(s)) hinted = false;
		return /Changes applied\./.test(s) ? s : undefined;
	}, 30_000);
	await pane.keys('o');
	await pane.until('the bar to go', () => (/Changes applied\.|unapplied change/.test(pane.capture()) ? undefined : true));
}

// q, answering y if asked; sewr exited 0 and the terminal's modes are back
async function quit(label: string) {
	await pane.keys('q');
	await sleep(500);
	if (/Quit sewr\?/.test(pane.capture())) await yes('the quit question', /Quit sewr\?/);
	const code = await pane.exited(20_000);
	if (code !== '0') throw new Error(`sewr exited ${code}`);
	const { before, after } = await pane.modes();
	if (before !== after) throw new Error(`the terminal's modes after sewr aren't the ones before (stty -g ${before} → ${after})`);
	ok(`${label}: sewr quit, the terminal's modes restored`);
}

// --- the demo: no router to ask, so what sewr shows

// the screen as one line (a text wrapped over rows found whole)
const flatScreen = () => pane.capture().replace(/\s+/g, ' ');
async function shown(what: string, re: RegExp) {
	await pane.until(what, () => (re.test(flatScreen()) ? true : undefined));
	ok(`${what}: shown`);
}
// what a question's box says (its border's │ taken out of the lines it wraps)
async function inBox(what: string, re: RegExp) {
	await pane.until(what, () => (re.test(pane.capture().replace(/ *│ */g, ' ').replace(/\s+/g, ' ')) ? true : undefined));
	ok(`${what}: shown`);
}
async function gone(what: string, re: RegExp) {
	await pane.until(what, () => (re.test(flatScreen()) ? undefined : true));
	ok(`${what}: not shown`);
}
// the demo's router's committed host name: the Backup page (System's 5th)
// names its file by it; then back to System's first page
async function routerName(what: string, name: string) {
	await press('5', 'the Backup page', () => pane.current()?.page === 'Backup');
	await shown(`${what}: the router's host name (the Backup page's file name)`, new RegExp(`backup-${name.replace(/[.-]/g, '\\$&')}-`));
	await press('1', 'the System page', () => pane.current()?.page === 'System');
	await pane.still('the System page');
}
const escaped = (t: string) => t.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

// --- the scenarios

type Scenario = (cols: number, rows: number, original: Originals) => Promise<void>;

async function hostname(cols: number, rows: number, o: Originals) {
	const first = `e2e-tui-${process.pid}`, second = `e2e-tui-undo-${process.pid}`;
	await startSewr(cols, rows);
	await goTo('System', 'System');
	await focus(/Host name/);
	await setText(first);
	await save();
	if (demo) await routerName('saved, not applied', o.hostname);
	else {
		if (!staged('system').includes(first)) throw new Error(`Save: the session on the router hasn't ${first} staged:\n${staged('system')}`);
		expect('saved, not applied: committed host name', committed(HOST), o.hostname);
	}
	await applyAndKeep();
	if (demo) await routerName('applied and kept', first);
	else expect('applied and kept: committed host name', committed(HOST), first);

	await focus(/Host name/);
	await setText(second);
	await save();
	await pane.keys('a');
	await pane.waitFor('the bar to offer undo', /u undo now/, 30_000);
	if (!demo) expect('applied, not kept yet: committed host name', committed(HOST), second);
	await pane.keys('u');
	await pane.waitFor('the undo', /The old settings are back\. The changes are still staged/, 60_000);
	if (!demo) {
		expect('undone: committed host name', committed(HOST), first);
		if (!staged('system').includes(second)) throw new Error(`undone: ${second} isn't staged again on the router:\n${staged('system')}`);
		ok('undone: staged again on the router, as the bar says');
	}
	await pane.keys('o');
	await pane.waitFor('the bar to list the change again', BAR);
	if (demo) {
		await shown('undone: the form', new RegExp(`Host name \\* +${escaped(second)}`));
		await routerName('undone', first);
	}
	await pane.keys('x');
	await yes('the revert question', /Revert 1 unapplied change\?/);
	await pane.until('the bar to go', () => (BAR.test(pane.capture()) ? undefined : true));
	if (demo) {
		await shown('reverted: the form', new RegExp(`Host name \\* +${escaped(first)}`));
		await routerName('reverted', first);
	} else {
		if (staged('system').includes(second)) throw new Error('reverted: still staged on the router');
		expect('reverted: committed host name', committed(HOST), first);
	}

	await pane.still('the form');
	await focus(/Host name/);
	await setText(o.hostname);
	await save();
	await applyAndKeep();
	if (demo) await routerName('put back', o.hostname);
	else expect('put back: committed host name', committed(HOST), o.hostname);
	await quit('hostname');
}

const leaseHosts = () => onRouter('uci -q show dhcp | grep "=host$" || true').trim();
const leaseOf = (name: string) => {
	const show = onRouter('uci -q show dhcp || true');
	const sec = new RegExp(`^dhcp\\.([^.]+)\\.name='${name}'$`, 'm').exec(show)?.[1];
	if (!sec) return undefined;
	const get = (opt: string) => new RegExp(`^dhcp\\.${sec.replace(/[[\]@]/g, '\\$&')}\\.${opt}='([^']*)'$`, 'm').exec(show)?.[1];
	return { mac: get('mac'), ip: get('ip') };
};

async function lease(cols: number, rows: number, o: Originals) {
	const name = `e2e-tui-lease-${process.pid % 1000}`, mac = '02:00:00:e2:e2:01', ip = '192.168.1.250', ip2 = '192.168.1.251';
	if (!demo && leaseOf(name)) throw new Error(`a static lease ${name} is there already`);
	await startSewr(cols, rows);
	await goTo('Network', 'DHCP');
	// (the leases' tab: the active leases, then the static ones)
	await nextTab('Leases');
	await pane.still('the Leases tab');
	await focus(/\+ Add a static lease/);
	await pane.keys('Enter');
	await pane.until('the new lease\'s first field', () => (/Host name/.test(cursorLine() ?? '') ? true : undefined));
	await setText(name);
	await focus(/MAC addresses/);
	await pane.keys('Enter');
	await pane.waitFor('the list of MAC addresses', /esc done/);
	await pane.keys('Enter');
	await pane.type(mac);
	await pane.keys('Enter');
	// (an entry a line of its own under the field, which shows none of them meanwhile)
	await pane.until('the MAC address in the list', () => (pane.capture().split('\n').some(l => l.trim() === mac) ? true : undefined));
	await pane.keys('Escape');
	await pane.until('the list to close', () => (/esc done/.test(pane.capture()) ? undefined : true));
	await focus(/IPv4 address/);
	await setText(ip);
	await save();
	if (!demo) {
		if (!staged('dhcp').includes(name)) throw new Error(`Save: the session on the router hasn't the lease staged:\n${staged('dhcp')}`);
		ok('saved: the lease is staged on the router');
		expect('saved, not applied: static leases', leaseHosts(), o.leases);
	}
	await applyAndKeep();
	if (demo) await shown('added: the lease, its address and MAC', new RegExp(`${escaped(name)} · ${escaped(ip)} · ${escaped(mac)}`));
	else {
		const added = leaseOf(name);
		expect('added: the lease\'s MAC', added?.mac ?? '', mac);
		expect('added: the lease\'s address', added?.ip ?? '', ip);
	}

	await focus(new RegExp(name));
	await pane.keys('Enter');
	await focus(/IPv4 address/);
	await setText(ip2);
	await save();
	await applyAndKeep();
	if (demo) await shown('changed: the lease\'s address', new RegExp(`${escaped(name)} · ${escaped(ip2)} · `));
	else expect('changed: the lease\'s address', leaseOf(name)?.ip ?? '', ip2);

	await focus(new RegExp(`▸ ${name}|▾ ${name}`));
	await pane.keys('d');
	await pane.waitFor('the row marked removed', /Removed when you/);
	await save();
	await applyAndKeep();
	if (demo) await gone('removed: the lease', new RegExp(escaped(name)));
	else {
		if (leaseOf(name)) throw new Error(`removed: the router still has ${name}`);
		expect('removed: static leases', leaseHosts(), o.leases);
	}
	await quit('lease');
}

const crontab = () => onRouter('cat /etc/crontabs/root 2>/dev/null || true');

async function cron(cols: number, rows: number, o: Originals) {
	const command = `/bin/true sewr-e2e-tui-${process.pid}`;
	await startSewr(cols, rows);
	await goTo('System', 'Scheduled tasks');
	await pane.keys('n');
	await pane.waitFor('the new task', /New task/);
	await focus(/Command/);
	// Enter in the command adds the task
	await pane.keys('Enter', 'C-u');
	await pane.type(command);
	await pane.keys('Enter');
	// the demo: refused in its words, nothing added
	if (demo) {
		await shown('adding a task: refused in the demo\'s words', /not done, this is the demo: there's no router/);
		if (/Task added\./.test(pane.capture())) throw new Error('the demo says the task was added');
		await quit('cron');
		return;
	}
	await pane.waitFor('the task added', /Task added\./);
	const line = `0 4 * * * ${command}`;
	if (!crontab().split('\n').includes(line)) throw new Error(`added: /etc/crontabs/root hasn't ${JSON.stringify(line)}:\n${crontab()}`);
	ok(`added: /etc/crontabs/root has ${JSON.stringify(line)}`);

	await focus(new RegExp(command.replace(/[/.]/g, '\\$&')));
	await pane.keys('Enter');
	await focus(/\[ Remove… \]/);
	await pane.keys('Enter');
	await yes('the remove question', /Remove this task\?/);
	await pane.waitFor('the task removed', /Task removed\./);
	if (crontab().includes(command)) throw new Error(`removed: /etc/crontabs/root still has it:\n${crontab()}`);
	expect('removed: /etc/crontabs/root', crontab().trim(), o.crontab.trim());
	await quit('cron');
}

const router = (cmd: string, input?: string) => onRouter(cmd, input);

async function startup(cols: number, rows: number, o: Originals) {
	putTestScript(router);
	try {
		await startSewr(cols, rows);
		await goTo('System', 'Startup', 30_000);
		await focus(new RegExp(`▸ ${TEST_SCRIPT} `));
		await pane.keys('Enter');
		await focus(/\[ Change order… \]/);
		await pane.keys('Enter');
		await pane.waitFor('the order\'s fields', new RegExp(`Order of ${TEST_SCRIPT}`));
		await focus(/Start order/);
		// Enter in the field saves (not a script the router needs: not asked)
		await pane.keys('Enter', 'C-u');
		await pane.type('71');
		await pane.keys('Enter');
		await pane.waitFor('the order set', new RegExp(`Order set: ${TEST_SCRIPT} takes its new place`));
		expect('changed: its START= line', testStartLine(router), 'START=71');
		expect('changed: its links', testLinks(router), `K30${TEST_SCRIPT} S71${TEST_SCRIPT}`);
		await focus(/\[ Set back to the package's order \]/);
		await pane.keys('Enter');
		await pane.until('the package\'s order set back', () => (/Set back to the package's order/.test(pane.capture()) ? undefined : true));
		expect('set back: the script', testScriptText(router), TEST_TEXT);
		expect('set back: its links', testLinks(router), `K30${TEST_SCRIPT} S70${TEST_SCRIPT}`);

		// a script the router needs: asked first, and n sends nothing
		const networkStart = onRouter('grep \'^START=\' /etc/init.d/network').trim();
		const record = orderRecord(router);
		await focus(/▸ network /);
		await pane.keys('Enter');
		await focus(/\[ Change order… \]/);
		await pane.keys('Enter');
		await pane.waitFor('network\'s order fields', /Order of network/);
		await focus(/Start order/);
		await pane.keys('Enter', 'C-u');
		await pane.type('21');
		await pane.keys('Enter');
		await pane.waitFor('the question', /Change the order of network now\?/);
		await pane.keys('n');
		await pane.until('the question gone', () => (/Change the order of network now\?/.test(pane.capture()) ? undefined : true));
		expect('network, answered n: its START= line', onRouter('grep \'^START=\' /etc/init.d/network').trim(), networkStart);
		expect('network, answered n: the order\'s record', orderRecord(router), record);
		await focus(/\[ Cancel \]/);
		await pane.keys('Enter');
		await pane.until('the order\'s fields gone', () => (/Order of network/.test(pane.capture()) ? undefined : true));
		await quit('startup');
	} finally {
		removeTestScript(router, o.record);
	}
}

async function packages(cols: number, rows: number, o: Originals) {
	putPackageFixture(router, o.luci);
	try {
		await startSewr(cols, rows);
		await goTo('System', 'Packages', 30_000);
		await nextTab('Install');
		await pane.still('the Install tab');
		// an http URL: asked first, n starts nothing
		const before = lastJob(router);
		await focus(/Or its URL/);
		await pane.keys('Enter', 'C-u');
		await pane.type(FETCH_URL);
		await pane.keys('Enter');
		await pane.waitFor('the http question', /Download over http now\?/);
		await pane.keys('n');
		await pane.until('the question gone', () => (/Download over http now\?/.test(pane.capture()) ? undefined : true));
		expect('answered n: the router\'s last job', lastJob(router), before);
		// y: downloaded, checked
		await focus(/\[ Download and check… \]/);
		await pane.keys('Enter');
		await yes('the http question', /Download over http now\?/);
		await pane.waitFor('the check', /x\.apk: apk doesn't read it as a package/, 30_000);
		expect('downloaded: the upload\'s files on the router', String(uploadFiles(router).length), '1');
		await focus(/\[ Remove the upload \]/);
		await pane.keys('Enter');
		await pane.until('the check gone', () => (/apk doesn't read it as a package/.test(pane.capture()) ? undefined : true));
		expect('removed: the upload\'s files on the router', String(uploadFiles(router).length), '0');
		// luci-app-firewall: asked below its row, its translation ticked
		await focus(/Name or description/);
		await pane.keys('Enter', 'C-u');
		await pane.type('luci-app-firewall');
		await pane.keys('Enter');
		await pane.waitFor('the search', /packages? match "luci-app-firewall"/, 30_000);
		await focus(/▸ luci-app-firewall /);
		await pane.keys('Enter');
		await focus(/\[ Install… \]/);
		await pane.keys('Enter');
		await pane.waitFor('the install\'s question', /Install luci-app-firewall and its translation now\?/, 20_000);
		await pane.until('the cursor on the translation, ticked', () => (/With its translation +\[x\]/.test(cursorLine() ?? '') && /luci-i18n-firewall-de/.test(pane.capture()) ? true : undefined));
		ok('asked below its row, the cursor on its translation, ticked');
		await focus(/\[ Cancel \]/);
		await pane.keys('Enter');
		await pane.until('the question gone', () => (/its translation now\?/.test(pane.capture()) ? undefined : true));
		await pane.until('the cursor back on its row', () => (/luci-app-firewall/.test(cursorLine() ?? '') ? true : undefined));
		ok('cancelled: the cursor back on its row');
		expect('luci-app-firewall installed', String(installed(router, 'luci-app-firewall')), 'false');
		await quit('packages');
	} finally {
		removePackageFixture(router, o.luci);
	}
}

// the cursor on Forget this list…, once it takes Enter (its hint shown:
// the job ended and the list read again)
async function forgetReady() {
	await focus(/\[ Forget this list… \]/);
	await pane.until('Forget this list… ready', () => (/\[ Forget this list… \]/.test(cursorLine() ?? '') && /enter forget this list/.test(pane.capture()) ? true : undefined), 20_000);
}

async function backup(cols: number, rows: number) {
	putBackupFixture(router);
	const dir = mkdtempSync(join(tmpdir(), 'sewr-tui-forms-backup-'));
	try {
		await startSewr(cols, rows);
		await goTo('System', 'Backup');
		await focus(/Packages to install/);
		await pane.until('the added ones ticked', () => (/Packages to install +sewr-e2e-added-a/.test(pane.capture()) ? true : undefined));
		ok('the packages the list has and the router doesn\'t, the added ones ticked');
		await focus(/Simulate only/);
		await pane.keys('Enter');
		await pane.until('Simulate only ticked', () => (/Simulate only.*\[x\]/.test(cursorLine() ?? '') ? true : undefined));
		// asked first: n starts nothing
		const before = lastJob(router);
		await focus(/\[ Install ticked… \]/);
		await pane.keys('Enter');
		await pane.waitFor('the install\'s question', /Simulate installing 2 packages now\?/);
		await pane.keys('n');
		await pane.until('the question gone', () => (/Simulate installing 2 packages now\?/.test(pane.capture()) ? undefined : true));
		expect('answered n: the router\'s last job', lastJob(router), before);
		await focus(/\[ Install ticked… \]/);
		await pane.keys('Enter');
		await yes('the install\'s question', /Simulate installing 2 packages now\?/);
		await pane.until('the job on the page', () => (/[Ss]imulated installing sewr-e2e-added-a and sewr-e2e-added-b|installing sewr-e2e-added-a and sewr-e2e-added-b/.test(flatScreen()) ? true : undefined), 90_000);
		ok('its job on the page');
		expect('simulated: installed', OFFERED.map(n => String(installed(router, n))).join(' '), 'false false');
		// forgotten: asked first (n keeps it), then gone from the router and the page
		// (the button waits while the list is read again after the job: its enter hint shows once it's ready)
		await forgetReady();
		await pane.keys('Enter');
		await pane.waitFor('the forget question', /Forget the list of installed packages\?/);
		await pane.keys('n');
		await pane.until('the question gone', () => (/Forget the list of installed packages\?/.test(pane.capture()) ? undefined : true));
		expect('answered n: the list on the router', String(listText(router) !== 'none\n'), 'true');
		await forgetReady();
		await pane.keys('Enter');
		await yes('the forget question', /Forget the list of installed packages\?/);
		await pane.until('the list gone from the page', () => (/Packages from the backup/.test(pane.capture()) ? undefined : true));
		expect('forgotten: the list on the router', listText(router), 'none\n');
		// an archive with a file outside /etc nothing covers: listed in the check
		await focus(/Backup file/);
		await pane.keys('Enter', 'C-u');
		await pane.type(outsideArchive(dir));
		await pane.keys('Enter');
		await pane.until('the check\'s list', () => (new RegExp(`/${escaped(OUTSIDE_PATH)} not on the router now`).test(flatScreen()) ? true : undefined), 30_000);
		ok('the file outside /etc listed in the check');
		await quit('backup');
	} finally {
		rmSync(dir, { recursive: true, force: true });
		if (removeBackupFixture(router)) console.log(`  put back ${LIST}`);
	}
}

async function firmware(cols: number, rows: number) {
	putFirmwareFixture(router);
	const dir = mkdtempSync(join(tmpdir(), 'sf-'));
	try {
				await startSewr(cols, rows);
		await goTo('System', 'Firmware');
		// owut: the package to remove unblocks the release; asked, n starts nothing
		await pane.waitFor('owut\'s check', /owut's checks would block/, 20_000);
		const before = lastJob(router);
		await focus(/Packages to remove/);
		await setText(MISSING);
		await focus(new RegExp(`\\[ Upgrade to ${escaped(NEWEST)}… \\]`));
		await pane.keys('Enter');
		await pane.waitFor('owut\'s question', /Upgrade the firmware to 25\.12\.99 with owut/);
		await inBox('the question names what is left out', new RegExp(`Left out of it: ${escaped(MISSING)}\\.`));
		await pane.keys('n');
		await pane.until('the question gone', () => (/Upgrade the firmware to 25\.12\.99 with owut/.test(pane.capture()) ? undefined : true));
		expect('answered n: the router\'s last job', lastJob(router), before);
		// an image the check fails: forced (asked), the packages' list ticked
		await focus(/Firmware image/);
		await setText(junkImage(dir));
		await pane.until('the check', () => (/it failed the router's checks/.test(flatScreen()) ? true : undefined), 30_000);
		await focus(/\[ Force… \]/);
		await pane.keys('Enter');
		await yes('the force question', /Flash an image that failed the router's checks\?/);
		await shown('force on', /Force is on/);
		await focus(/Include the package list/);
		await pane.keys('Enter');
		await pane.until('the list ticked', () => (/Include the package list.*\[x\]/.test(cursorLine() ?? '') ? true : undefined));
		// instead of keep: another router's settings backup, checked
		await focus(/Use a settings backup/);
		await pane.keys('Enter');
		await pane.until('the backup ticked', () => (/Use a settings backup.*\[x\]/.test(cursorLine() ?? '') ? true : undefined));
		await shown('the warning', /nothing adapted to this router/);
		await focus(/Settings backup +/);
		await setText(otherBackup(dir));
		await pane.until('the backup\'s check', () => (/sewr-e2e-eth9/.test(flatScreen()) ? true : undefined), 30_000);
		// (below the check's notes: in view with the button after the list)
		await focus(/\[ Remove the settings backup \]/);
		await shown('its file outside /etc listed', new RegExp(`/${escaped(BACKUP_OUTSIDE)} not on the router now`));
		// (the router's name is never typed here: this image could be flashed,
		// forced; the flash question and its y and n are tui/test/files.test.tsx's)
		expect('nothing flashed: upgrading', upgrading(router), 'false');
		// both removed from the page
		await focus(/\[ Remove the settings backup \]/);
		await pane.keys('Enter');
		await pane.until('the backup removed', () => (/sewr-e2e-eth9/.test(flatScreen()) ? undefined : true));
		await focus(/\[ Remove the image \]/);
		await pane.keys('Enter');
		await pane.until('the image removed', () => (/SHA-256/.test(pane.capture()) ? undefined : true));
		expect('removed: the uploads on the router', firmwareUploads(router).join(' '), '');
		await quit('firmware');
	} finally {
		rmSync(dir, { recursive: true, force: true });
		if (removeFirmwareFixture(router)) console.log('  removed the firmware uploads the run left');
	}
}

// typed on the admin scenario's user, never shown
const ADMIN_PASSWORD = `e2e-${process.pid}-pw`;

async function admin(cols: number, rows: number) {
	const root = rootShadow(router);
	putAdminFixture(router);
	try {
		await startSewr(cols, rows);
		await goTo('System', 'Administration');
		// another user's password: asked first, n sends nothing, y sets it
		await focus(new RegExp(`▸ ${TEST_USER} `));
		await pane.keys('Enter');
		await focus(/\[ Set password \]/);
		await pane.keys('Enter');
		await focus(/New password(?! again)/);
		await pane.keys('Enter');
		await pane.type(ADMIN_PASSWORD);
		await pane.keys('Enter');
		await focus(/New password again/);
		await pane.keys('Enter');
		await pane.type(ADMIN_PASSWORD);
		await pane.keys('Enter');
		await pane.waitFor('the question', new RegExp(`Set ${TEST_USER}'s password now\\?`));
		if (pane.capture().includes(ADMIN_PASSWORD)) throw new Error('the screen shows the password');
		await pane.keys('n');
		await pane.until('the question gone', () => (/password now\?/.test(pane.capture()) ? undefined : true));
		expect('answered n: its password', testUserState(router), 'none');
		await focus(/\[ Save password… \]/);
		await pane.keys('Enter');
		await yes('the question', new RegExp(`Set ${TEST_USER}'s password now\\?`));
		await pane.waitFor('it set', new RegExp(`${TEST_USER}'s password changed\\.`));
		expect('answered y: its password', testUserState(router), 'set');
		// locked, asked first
		await focus(/\[ Lock… \]/);
		await pane.keys('Enter');
		await yes('the lock question', new RegExp(`Lock ${TEST_USER}'s password now\\?`));
		await pane.waitFor('it locked', new RegExp(`${TEST_USER} is locked`));
		expect('locked: its password', testUserState(router), 'locked');
		// HTTP authentication (Web content): an entry over / asked about, n writes nothing
		// (Passwords, Logins, SSH, Web, then Web content: its form's heading first)
		for (const tab of ['Logins', 'SSH', 'Web', 'Web content']) await nextTab(tab);
		await pane.waitFor('the Web content tab', /HTTP authentication file|What the web server serves/, 15_000);
		const files = authFiles(router).length;
		await focus(/^\s*›?\s*Address\s*$/);
		await setText('/');
		await focus(/^\s*›?\s*User\s*$/);
		await setText('everyone');
		await focus(/New password(?! again)/);
		await pane.keys('Enter');
		await pane.type(ADMIN_PASSWORD);
		await pane.keys('Enter');
		await focus(/New password again/);
		await pane.keys('Enter');
		await pane.type(ADMIN_PASSWORD);
		await pane.keys('Enter');
		await pane.waitFor('the entry', /sewr's web pages \(\/ui\/\) are under it/);
		await focus(/\[ Stage the new file \]/);
		await pane.keys('Enter');
		await pane.waitFor('the question', /Ask for a password on sewr's web pages too\?/);
		await pane.keys('n');
		await pane.until('the question gone', () => (/web pages too\?/.test(pane.capture()) ? undefined : true));
		expect('answered n: files written', String(authFiles(router).length), String(files));
		await focus(/\[ Undo these changes \]/);
		await pane.keys('Enter');
		await quit('admin');
		expect('root\'s password', rootShadow(router) === root ? 'unchanged' : 'changed', 'unchanged');
	} finally {
		pane.kill();
		// (a failed restore is said on its own: the scenario's own error still goes up)
		try {
			removeAdminFixture(router);
		} catch (e) {
			fail(`admin: ${(e as Error).message}`);
		}
	}
}

async function firewall(cols: number, rows: number) {
	putFirewallFixture(router);
	const dir = mkdtempSync(join(tmpdir(), 'sf-'));
	try {
		const local = join(dir, 'rules.nft');
		writeFileSync(local, 'tcp dport 2223 counter accept\n');
		await startSewr(cols, rows);
		await goTo('Network', 'Firewall');
		// a traffic rule's rarer fields, folded in groups
		await nextTab('Port forwards');
		await pane.waitFor('the Port forwards', /Add a port forward/);
		await nextTab('Traffic rules');
		await pane.waitFor('the Traffic rules', /Add a rule/);
		await focus(/▸ Allow-DHCP-R/);
		await pane.keys('Enter');
		await pane.waitFor('its groups, folded', /▸ More matches · 1 set/);
		// the custom rule's file
		for (const [tab, add] of [['NAT', 'NAT rule'], ['IP sets', 'IP set'], ['Custom rules', 'include']]) {
			await nextTab(tab);
			await pane.waitFor(`the ${tab} tab's form`, new RegExp(`Add an? ${add}`));
		}
		const files = includeFiles(router).length;
		await focus(new RegExp(`▸ ${TEST_FILE.replace(/[./]/g, '\\$&')}`));
		await pane.keys('Enter');
		await focus(/\[ Edit the file \]/);
		await pane.keys('Enter');
		await pane.waitFor('its text', /tcp dport 2222 counter accept/);
		await shown('what the file is for', /nftables rules at the end of fw4's chain input, after its own rules\./);
		await shown('the risk', /A wrong rule can cut you off from the router\./);
		await focus(/From a local file/);
		await setText(local);
		await pane.waitFor('the local file read in', /tcp dport 2223 counter accept/);
		await shown('unstaged', /Changed here, not staged yet/);
		await focus(/\[ Check with fw4 \]/);
		await pane.keys('Enter');
		await shown('the check', /nft can't check it on this router|nft takes the firewall's ruleset/);
		expect('checked: no file written in /etc/sewr/nftables', String(includeFiles(router).length), String(files));
		await focus(/\[ Stage the new file… \]/);
		await pane.keys('Enter');
		await inBox('the question, with the check', /Stage this text as the include's file\? One line \(30 bytes\), into a new file in place of .*nft can't check it|nft takes/);
		await pane.keys('n');
		await pane.until('the question gone', () => (/include's file\?/.test(pane.capture()) ? undefined : true));
		await gone('answered n: nothing staged', /Written to a new file/);
		await focus(/\[ Stage the new file… \]/);
		await pane.keys('Enter');
		await yes('the question', /Stage this text as the include's file\?/);
		await shown('staged into the row', /Written to a new file, now this include's file/);
		expect('staged: a new file in /etc/sewr/nftables', String(includeFiles(router).length), String(files + 1));
		expect('the committed include\'s file', committedPath(router), TEST_FILE);
		expect('staged on the router', stagedFirewall(router), '');
		await quit('firewall');
		expect('after quitting: staged on the router', stagedFirewall(router), '');
	} finally {
		pane.kill();
		rmSync(dir, { recursive: true, force: true });
		try {
			removeFirewallFixture(router);
		} catch (e) {
			fail(`firewall: ${(e as Error).message}`);
		}
	}
}

async function refused(cols: number, rows: number, o: Originals) {
	await startSewr(cols, rows);
	await goTo('System', 'System');
	await focus(/Host name/);
	await setText('bad name!');
	await pane.waitFor('the field\'s error', /Not a valid host name/);
	await pane.keys('s');
	await pane.waitFor('Save refused', /Some values aren't valid/);
	if (BAR.test(pane.capture())) throw new Error('an invalid host name: the bar says something is staged');
	if (!demo) {
		if (staged('system').includes('bad name')) throw new Error('an invalid host name: staged on the router');
		expect('invalid, refused: committed host name', committed(HOST), o.hostname);
	}
	await pane.keys('R');
	await pane.until('the reset', () => (cursorLine()?.includes(o.hostname) && !/unsaved edits/.test(pane.capture()) ? true : undefined));
	if (demo) {
		await routerName('invalid, refused', o.hostname);
		console.log('  skip refused: a change on the router under an unsaved edit (the demo has no router to change)');
		await quit('refused');
		return;
	}

	// another's change on the router under an unsaved edit
	const mine = `e2e-tui-mine-${process.pid}`, theirs = `e2e-tui-theirs-${process.pid}`;
	await setText(mine);
	onRouter(`uci set ${HOST}='${theirs}' && uci commit system`);
	await pane.keys('s');
	await pane.waitFor('Save refused', /changed on the router since they were loaded/);
	if (BAR.test(pane.capture())) throw new Error('changed elsewhere: the bar says something is staged');
	if (staged('system').includes(mine)) throw new Error('changed elsewhere: staged on the router anyway');
	expect('changed elsewhere, refused: committed host name', committed(HOST), theirs);
	await pane.until('the form to show the router\'s', () => (pane.capture().includes(theirs) ? true : undefined));
	ok('the form shows the router\'s host name now');
	onRouter(`uci set ${HOST}='${o.hostname}' && uci commit system`);
	await quit('refused');
}

async function session(cols: number, rows: number, o: Originals) {
	const name = `e2e-tui-kept-${process.pid}`;
	const before = sessions();
	await startSewr(cols, rows);
	const mine = [...sessions()].filter(s => !before.has(s));
	if (mine.length !== 1) throw new Error(`can't tell sewr's session on the router: ${mine.length} new ones`);
	await goTo('System', 'System');
	await focus(/Host name/);
	await setText(name);
	await save();
	if (!staged('system').includes(name)) throw new Error('saved: not staged on the router');

	// the router drops the session (as at its timeout): the next load says so
	onRouter(`ubus call session destroy '{"ubus_rpc_session":"${mine[0]}"}'`);
	if (staged('system').includes(name)) throw new Error('the session ended: rpcd kept its staged changes');
	await pane.keys('Right');
	await pane.waitFor('the session\'s end', /Your session ended\.[\s\S]*staged again/, 20_000);
	ok('sewr says the session ended and the changes will be staged again');
	const known = sessions();
	if (password) pane.paste(password);
	await pane.keys('Enter');
	await pane.until('the changes staged again', () => (staged('system').includes(name) ? true : undefined), 20_000);
	await pane.waitFor('the bar', /1 unapplied change/);
	for (const s of sessions()) if (!known.has(s)) opened.add(s);
	ok('signed in again: staged again on the router, the bar has 1 unapplied change');
	expect('restaged: committed host name', committed(HOST), o.hostname);

	// quitting drops them, asked first
	await pane.keys('q');
	await yes('the quit question', /Quit sewr\? Signing out drops 1 unapplied change/);
	const code = await pane.exited(20_000);
	if (code !== '0') throw new Error(`sewr exited ${code}`);
	const { before: b, after: a } = await pane.modes();
	if (a !== b) throw new Error(`the terminal's modes after sewr aren't the ones before (stty -g ${b} → ${a})`);
	ok('quit (asked first), the terminal\'s modes restored');
	const left = [...sessions()].filter(s => !before.has(s));
	if (left.length) throw new Error(`signed out: ${left.length} session(s) left on the router`);
	if (staged('system').includes(name)) throw new Error('signed out: still staged on the router');
	expect('signed out: committed host name', committed(HOST), o.hostname);

	// a new sewr: nothing staged
	await startSewr(cols, rows);
	await goTo('System', 'System');
	const s = pane.capture();
	if (BAR.test(s)) throw new Error(`a new sewr has staged changes:\n${s}`);
	if (!cursorLine(s)?.includes(o.hostname) && !s.includes(o.hostname)) throw new Error(`a new sewr doesn't show the host name ${o.hostname}:\n${s}`);
	ok('a new sewr: nothing staged, the router\'s host name shown');
	expect('a new sewr: committed host name', committed(HOST), o.hostname);
	await quit('session');
}

const SCENARIOS: [string, Scenario][] = [['hostname', hostname], ['lease', lease], ['cron', cron], ['startup', startup], ['packages', packages], ['backup', backup], ['firmware', firmware], ['admin', admin], ['firewall', firewall], ['refused', refused], ['session', session]];

// --- what it started with, and putting it back

interface Originals {
	hostname: string;
	leases: string;
	crontab: string;
	record: string;
	luci: string;
	files: Record<string, { show: string; text: string }>;
}
const CONFIGS = ['system', 'dhcp'];
const RELOAD: Record<string, string> = { system: '/etc/init.d/system reload', dhcp: '/etc/init.d/dnsmasq reload' };

function originals(): Originals {
	return {
		hostname: committed(HOST), leases: leaseHosts(), crontab: crontab(), record: orderRecord(router), luci: luciConfig(router),
		files: Object.fromEntries(CONFIGS.map(c => [c, { show: onRouter(`uci -q show ${c}`), text: onRouter(`cat /etc/config/${c}`) }])),
	};
}

async function restore(o: Originals) {
	pane.kill();
	rmSync(tmp, { recursive: true, force: true });
	// the demo: each sewr its own, nothing to put back
	if (demo) return;
	// an apply still pending (sewr's, cut off) ends first: rolled back by rpcd
	try {
		const ubus = new Ubus({ url: `${base}/ubus` });
		await ubus.login(user, password);
		const uci = new Uci(ubus);
		let i = 0;
		for (; i < 120 && (await uci.pending()).pending; i++) {
			if (i === 0) console.log('  an apply is still pending: waiting for it to end');
			await sleep(1000);
		}
		if (i === 120) console.log('  an apply is still pending after 120 s: putting things back anyway');
		await ubus.logout().catch(() => {});
	} catch (e: any) {
		console.log(`  couldn't check for a pending apply: ${e.message}`);
	}
	for (const c of CONFIGS) {
		if (onRouter(`uci -q show ${c}`) === o.files[c].show) continue;
		onRouter(`cat > /etc/config/${c} && ${RELOAD[c]}`, o.files[c].text);
		console.log(`  put back /etc/config/${c}`);
	}
	if (crontab() !== o.crontab) {
		onRouter('cat > /etc/crontabs/root && /etc/init.d/cron restart', o.crontab);
		console.log('  put back /etc/crontabs/root');
	}
	if (removeTestScript(router, o.record)) console.log(`  put back ${ORDER_RECORD}`);
	if (removePackageFixture(router, o.luci)) console.log('  put back /etc/config/luci');
	if (removeBackupFixture(router)) console.log(`  put back ${LIST}`);
	if (removeFirmwareFixture(router)) console.log('  removed the firmware uploads the run left');
	try {
		if (removeAdminFixture(router)) console.log('  put back the users\' files, keys and HTTP authentication files');
	} catch (e) {
		fail(`putting the router back: ${(e as Error).message}`);
	}
	try {
		if (removeFirewallFixture(router)) console.log('  put back the firewall config and /etc/sewr/nftables');
	} catch (e) {
		fail(`putting the router back: ${(e as Error).message}`);
	}
	const now = sessions();
	for (const s of opened) if (now.has(s)) onRouter(`ubus call session destroy '{"ubus_rpc_session":"${s}"}'`);
}

// --- main

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
	process.on(sig, () => {
		if (++interrupted > 1) {
			console.error(`e2e: quitting without cleaning up: check the host name, the static leases, root's crontab, /etc/init.d/${TEST_SCRIPT}, ${ORDER_RECORD}, /www/sewr-e2e-fetch, /etc/config/luci, ${LIST}, /var/run/sewr-owut.json, attendedsysupgrade's login_check_for_upgrades, the admin scenario's user (kept in /tmp/sewr-e2e-admin) and the firewall config and /etc/sewr/nftables (kept in /tmp/sewr-e2e-firewall)`);
			pane.kill();
			process.exit(130);
		}
		console.error(`e2e: ${sig}: stopping, then cleaning up (${sig} again to quit at once)`);
	});
}

try {
	execFileSync('tmux', ['-V'], { stdio: 'ignore' });
} catch {
	console.log('tmux not found');
	process.exit(2);
}
try {
	execFileSync('test', ['-f', bin]);
} catch {
	console.log(`${bin} not built: pnpm -C tui build`);
	process.exit(2);
}

if (!demo) {
	const gate = await devGate(base, args.includes('--i-know'), async () => {
		const ubus = new Ubus({ url: `${base}/ubus` });
		await ubus.login(user, password);
		return ubus;
	});
	await gate.ubus?.logout().catch(() => {});
	// the shell it commits and puts back through: the same dev container
	const refuse = gate.refuse ?? (args.includes('--i-know') ? undefined : shellGate(sh, gate.board?.hostname));
	if (refuse) {
		console.log(`refused: ${refuse}`);
		process.exit(2);
	}
	// the staged checks read rpcd's delta files: where they are
	if (onRouter('[ -d /var/run/rpcd ] && echo yes || true').trim() !== 'yes') {
		console.log('no /var/run/rpcd on the router: can\'t check what is staged');
		process.exit(2);
	}
}

// (the demo's router as every sewr --demo starts: the recordings')
const o = demo ? { hostname: 'OpenWrt', leases: '', crontab: '', record: '', luci: '', files: {} } : originals();
try {
	for (const { cols, rows } of sizes) {
		for (const [name, run] of SCENARIOS) {
			if (only && !only.has(name)) continue;
			if (demo && name === 'session') {
				console.log(`${cols}x${rows} session: skipped in the demo (it needs rpcd to drop the session)`);
				continue;
			}
			if (demo && name === 'startup') {
				console.log(`${cols}x${rows} startup: skipped in the demo (it needs a script put on the router)`);
				continue;
			}
			if (demo && name === 'backup') {
				console.log(`${cols}x${rows} backup: skipped in the demo (it needs a list on the router)`);
				continue;
			}
			if (demo && name === 'admin') {
				console.log(`${cols}x${rows} admin: skipped in the demo (it needs a user on the router)`);
				continue;
			}
			if (demo && name === 'firewall') {
				console.log(`${cols}x${rows} firewall: skipped in the demo (it needs a custom rule on the router)`);
				continue;
			}
			if (demo && name === 'firmware') {
				console.log(`${cols}x${rows} firmware: skipped in the demo (it needs a check and uploads on the router)`);
				continue;
			}
			if (demo && name === 'packages') {
				console.log(`${cols}x${rows} packages: skipped in the demo (it needs a file on the router to download)`);
				continue;
			}
			console.log(`${cols}x${rows} ${name}`);
			try {
				await run(cols, rows, o);
			} catch (e: any) {
				if (e instanceof Interrupted) throw e;
				fail(`${cols}x${rows} ${name}: ${e.message}`);
				// the next one starts from what it started with
				await restore(o);
			} finally {
				pane.kill();
			}
		}
	}
} catch (e: any) {
	fail(e.message);
} finally {
	await restore(o);
	const now = demo ? o : originals();
	if (now.hostname !== o.hostname || now.leases !== o.leases || now.crontab !== o.crontab || now.record !== o.record || now.luci !== o.luci) fail('the router isn\'t as it was before the run');
}
if (failures.length) {
	console.log(`\n${failures.length} failed:\n${failures.map(f => `  ${f}`).join('\n')}`);
	process.exit(1);
}
console.log('passed');
