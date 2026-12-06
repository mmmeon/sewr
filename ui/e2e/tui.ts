// Text screenshots of the terminal UI against a running router or dev
// container: the built sewr (tui/dist/sewr.mjs, `pnpm -C tui build`) in a
// real terminal, a tmux pane on a tmux server of its own, read back as
// text.
//
//   pnpm e2e:tui [--i-know] [--update] [--ascii] [--demo]
//
//   SEWR_URL        the router, default http://127.0.0.1:8188
//   SEWR_USER       login, default root
//   SEWR_PASSWORD   its password, default empty (the dev container's);
//                     pasted into the pane, never on a command line
//   SEWR_TUI_SIZES  terminal sizes, default 80x24,120x40
//   SEWR_TUI_OUT    where every page's screen is written as it was drawn,
//                     default $TMPDIR/sewr-tui-shots
//   SEWR_TUI_SLOW   ms between keys (default 0), to watch a run: the
//                     script prints the `tmux attach` line for it
//
// It goes on only against the dev container without --i-know (gate.ts).
// For each size it starts sewr, signs in, then goes through every page
// with → until it's back on the first one, waiting on each until the
// screen is still (sewr runs with -i 3600: one load per page, no
// polling). Then it shrinks the terminal under the last page, quits
// with q, and checks the terminal's modes (stty -g) are the ones it
// had before sewr started, and that sewr exited 0.
//
// It only reads: it types →, q and the sign-in, nothing else.
//
// --demo runs sewr --demo instead (core/src/demo: no router, no container,
// nothing sent anywhere; no sign-in), its screens kept as
// demo-COLSxROWS.txt (demo-ascii-… with --ascii); SEWR_URL, SEWR_USER
// and SEWR_PASSWORD aren't used.
//
// sewr runs with --unicode, whatever the locale it's run in. --ascii runs
// it with --ascii instead (ASCII mode, as on a terminal without UTF-8) and
// fails on a screen with a character outside ASCII; its screens are kept
// as ascii-COLSxROWS.txt, beside Unicode mode's.
//
// Each size's screens, with what changes from run to run masked (times,
// counters, sizes, trends, the router's host name, model and kernel; the
// ULA prefix, memory figures, route metrics, the uptime and the package
// lists' age as one placeholder each, see volatile below), are kept
// in e2e/screenshots/tui/COLSxROWS.txt. A run fails when they changed and
// writes the new ones: look them over with git diff, run again (or pass
// --update to write them without failing). Pages whose content is live
// (LIVE below) keep only their header there; their full screens are in
// SEWR_TUI_OUT with the rest.

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { Ubus } from '../core/src/client.ts';
import { asciiText } from '../tui/src/glyphs.ts';
import { type Board, devGate } from './gate.ts';
import { Pane } from './pane.ts';

const args = process.argv.slice(2);
const update = args.includes('--update');
const ascii = args.includes('--ascii');
const demo = args.includes('--demo');
const base = (process.env.SEWR_URL ?? 'http://127.0.0.1:8188').replace(/\/+$/, '');
const user = process.env.SEWR_USER ?? 'root';
const password = process.env.SEWR_PASSWORD ?? '';
const sizes = (process.env.SEWR_TUI_SIZES ?? '80x24,120x40').split(',').map(s => {
	const m = /^(\d+)x(\d+)$/.exec(s.trim());
	if (!m) throw new Error(`SEWR_TUI_SIZES: ${s} isn't COLSxROWS`);
	return { cols: Number(m[1]), rows: Number(m[2]) };
});
const out = process.env.SEWR_TUI_OUT ?? join(tmpdir(), 'sewr-tui-shots');
const slow = Number(process.env.SEWR_TUI_SLOW ?? 0);

const here = new URL('.', import.meta.url).pathname;
const bin = join(here, '../tui/dist/sewr.mjs');
const shotsDir = join(here, 'screenshots/tui');

// pages whose body is live data (charts, logs, process and connection
// tables): only their header rows are compared
const LIVE = new Set(['Graphs', 'System log', 'Kernel log', 'Processes', 'Connections', 'Channel scan']);

const failures: string[] = [];
const fail = (s: string) => {
	failures.push(s);
	console.log(`  FAIL ${s}`);
};

const pane = new Pane({
	bin, base: demo ? undefined : base, user, tmp: join(out, `.run-${process.pid}`), slow, args: [ascii ? '--ascii' : '--unicode', ...demo ? ['--demo'] : []],
});
const current = () => pane.current();

// --- what changes from run to run, masked in the kept screenshots, and
// what's the machine's, not sewr's (addresses: the dev container may be
// on the host's network, whose LAN and MACs aren't for the repository);
// digits become #, so the layout (widths) stays as it was drawn, but for
// values whose own width changes from run to run (a trend, a percentage,
// a 12-hour clock's hour, an uptime's or a duration's numbers, a
// neighbour's state): each is one placeholder, whatever its width was

// what sewr marks a text cut short with: … (ASCII mode: ~)
const CUT = ascii ? '~' : '…';

function masker(board: Board & { kernel?: string }) {
	// (as ASCII mode draws them too)
	const named = [board.hostname, board.model, board.system, board.kernel].filter((s): s is string => !!s && s.length > 2);
	const exact = [...new Set([...named, ...named.map(asciiText)])].sort((a, b) => b.length - a.length);
	const hash = (s: string) => s.replace(/[0-9]/g, '#');
	const hex = (s: string) => s.replace(/[0-9a-fA-F]/g, '#');
	const addresses: RegExp[] = [
		/\b[0-9a-fA-F]{2}(:[0-9a-fA-F]{2}){5}\b/g,                // MACs
		/(?<![\w:])[0-9a-fA-F]{0,4}(:[0-9a-fA-F]{0,4}){2,7}(?![:])/g, // IPv6 (has ::, or 3+ groups)
	];
	const rules: RegExp[] = [
		/\b\d{1,3}(\.\d{1,3}){3}\b/g,                              // IPv4
		/(?<![\d.:])\d{1,2}:\d{2}(:\d{2})?( ?[AP]M)?(?!\d)/g,      // clock times (not a port)
		/\b\d{1,4}[/.-]\d{1,2}[/.-]\d{2,4}\b/g,                    // dates
		/\b\d+(\.\d+)? ?(B|KiB|MiB|GiB|TiB|kB|MB|GB|bit\/s|[KMG]?B\/s|%)(?![\w])/g, // sizes, rates
		/\b\d+(\.\d+)? ?(ms|s)\b/g,                                 // durations
		/\b(\d+[dhms] ?)+\b/g,                                     // uptimes (and see below)
		/\b\d+\.\d+\b(?!\.)/g,                                      // load and other decimals
		/\b\d+ (requests?|upgrades?|packets?)\b/g,                  // counts
	];
	// a live trend (the tiles' and the overview's sparklines, a pair's in
	// then out), last on its line: its glyphs and its length change from
	// run to run, and with them the column it starts in (the padding
	// before it); one placeholder, two spaces after what's before it. █
	// (ASCII #), a sparkline's top, only on the Overview's tiles' lines
	// (core's overviewTiles: Load, Memory used, CPU, NAMES traffic, the
	// title padded by two or more), where one glyph is a trend too (one
	// sample so far): a bar's or a QR code's rows have it, and they're
	// kept.
	const tile = /^ (Load|Memory used|CPU|\S.* traffic) {2,}\S/;
	const trend = ascii ? / +[_=-]*[_=][_=-]*[_=](?: [_=-]+)*$/g : / +[▁▂▃▄▅▆▇]{2,}(?: [▁▂▃▄▅▆▇]+)*$/g;
	const tileTrend = ascii ? / +[_=#-]*[_=#][_=#-]*(?: [_=#-]+)*$/g : / +[▁▂▃▄▅▆▇█]+(?: [▁▂▃▄▅▆▇█]+)*$/g;
	// whose machine ran it: its home directory (~), and its user's name
	// as a path's segment or before @ (not as a word: "anyone who…")
	const home = homedir().replace(/\/+$/, '');
	const me = userInfo().username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
	const mine = me.length > 1 ? new RegExp(`(?<=/)${me}(?=/|$|\\s)|\\b${me}(?=@)`, 'g') : undefined;
	return (line: string) => {
		line = line.replace(tile.test(line) ? tileTrend : trend, '  [trend]');
		if (home.length > 1) line = line.split(home).join('~');
		if (mine) line = line.replace(mine, '[user]');
		// the firmware's revision (r33051-f5dae5ece4), new with each image
		line = line.replace(/\br\d+-[0-9a-f]{6,}\b/g, '[revision]');
		// the router's names first, whole (a host name with digits, edge-5m say)
		for (const s of exact) line = line.split(s).join('~'.repeat(s.length));
		// one cut short at the width: its first 6 or more characters and …
		for (const s of exact) for (let n = s.length - 1; n >= 6; n--) line = line.split(`${s.slice(0, n)}${CUT}`).join(`${'~'.repeat(n)}${CUT}`);
		// a percentage, one digit or two (or 100) from run to run: always ##
		line = line.replace(/(?<![\d.])\d{1,3}%/g, '##%');
		// a 12-hour clock's hour, one digit or two: always ##; AM or PM: #M
		line = line.replace(/(?<![\d.:])\d{1,2}(?=:\d{2}(:\d{2})? ?[AP]M)/g, '##');
		line = line.replace(/(?<=\d:\d{2}(:\d{2})? ?)[AP]M/g, '#M');
		// an uptime or an age (2d 3h 5m), a duration (5 ms, 1.2 s), each
		// number one digit or more: one #
		line = line.replace(/\b(\d+[dhms] ?)+\b/g, m => m.replace(/\d+/g, '#'));
		line = line.replace(/\b\d+(\.\d+)? ?(ms|s)\b/g, m => m.replace(/\d+(\.\d+)?/, '#'));
		// a neighbour's state, last in its row, as the kernel has it now
		line = line.replace(/ (reachable|stale|delay|probe)$/, ' [state]');
		for (const r of addresses) line = line.replace(r, m => (/::|(:[^:]*){2}/.test(m) && /[0-9a-fA-F]/.test(m) ? hex(m) : m));
		for (const r of rules) line = line.replace(r, hash);
		return line;
	};
}

// History's rows, the applies the router keeps (each web e2e run adds
// some, the oldest go after 20): one placeholder for them all, with what
// comes and goes with how many there are (a blank row before them once
// they scroll, "↓ N more", the note under them, the empty rows under the
// page's keys)
const APPLY = ascii ? /^ [> ] [+-] / : /^ [› ] [▸▾] /;
const KEYS = ascii ? /^ \^\/v move/ : /^ ↑\/↓ move/;
const applies = (lines: string[]) => {
	let a = lines.findIndex(l => APPLY.test(l));
	const k = lines.findIndex(l => KEYS.test(l));
	if (a < 0 || k < a) return lines;
	if (a > 0 && !lines[a - 1]) a--;
	return [...lines.slice(0, a), '   [the applies kept]', ...lines.slice(k).filter((l, i) => i === 0 || l)];
};

// Routing's neighbours, the kernel's table as the traffic left it: the
// dev container's is the machine's network (rootless podman's pasta),
// where an update of the package lists over IPv6 adds the gateway's
// link-local address, and no test can take it out again (that needs
// CAP_NET_ADMIN). The header kept with its columns' names (their widths
// go with the rows), one placeholder for the rows, and the empty rows
// under them dropped, as for History's applies; an empty table (None.)
// the same, so a container with no neighbours yet matches too
const NEIGHBOURS_HEAD = /^ Neighbours$/;
const NEIGHBOURS = /^ Address +Host +MAC +Device +State$/;
// a row: its address (a router's marked), host, MAC (– without one), device
const NEIGHBOUR = /^ \S+(?: \([^)]*\))? {2,}\S+ {2,}(?:[0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5}|[–-]) {2,}\S/;
const MORE = /^ *[…~] \d+ more$/;
const neighbours = (lines: string[]) => {
	const h = lines.findIndex(l => NEIGHBOURS_HEAD.test(l)) + 1;
	if (h < 1 || h >= lines.length) return lines;
	let e = h;
	if (NEIGHBOURS.test(lines[h])) {
		e++;
		while (e < lines.length && (NEIGHBOUR.test(lines[e]) || MORE.test(lines[e]))) e++;
	} else if (lines[h] === ' None.') e++;
	else return lines;
	return [...lines.slice(0, h), ' Address  Host  MAC  Device  State', '   [the neighbours]', ...lines.slice(e).filter((l, i) => i === 0 || l)];
};

// What the dev container makes anew each time it's created, or takes from
// the machine it runs on, with a width that changes too: one placeholder
// each, in the screens taken and in the kept ones alike (normalised again
// before they're compared). The ULA prefix (config_generate's, random:
// fd12:3:4::/48 is as good as fd8b:26db:29b2::/48), the memory figures
// (the machine's: 9.87 GiB, 10.2 GiB, 812 MiB), a route's metric (the
// machine's network, which rootless podman's pasta copies: 600, 20600)
// and how long ago the package lists were updated (2d 3h 5m, 5m). Only
// those fields: the label before each, and everything around them, are
// compared as drawn; the ULA prefix keeps its length (/48). The
// Overview's and System's info line puts its items on as many lines as
// the width takes, so at 80x24 a wider memory figure (or uptime) can move
// Storage to a line of its own: that isn't masked (it's drawn so), and
// would show as a change.
const SIZE = String.raw`[#\d.]+ ?(?:B|KiB|MiB|GiB|TiB)`;
const MEMORY = new RegExp(String.raw`(?<=\bMemory(?: used)? +)${SIZE}(?: of ${SIZE})?`, 'g');
const ROUTES = /^ Target +Via +Device +Metric$/;
const ROUTE = /^ \S+(?: \([^)]*\))? {2,}\S+ {2,}\S+ {2,}(?:\d+|\[metric\])$/;
const volatile = (text: string) => {
	let routes = false; // in a routes table, under its header: rows end in their metric
	return text.split('\n').map(line => {
		if (ROUTES.test(line)) {
			routes = true;
			return line;
		}
		// a route's row (target, via, device, metric) or "… N more"; anything
		// else ends the table
		if (routes && !ROUTE.test(line) && !MORE.test(line)) routes = false;
		if (routes) line = line.replace(/(?<=\S {2,})\d+$/, '[metric]');
		return line
			.replace(/(?<=\bULA prefix +)[#\da-fA-F:]+(?=\/\d+)/g, '[ULA prefix]')
			.replace(MEMORY, '[memory]')
			.replace(/(?<=\bPackage lists updated )(?:#+[dhms] ?)+(?= ago)/g, '[age]')
			.replace(/(?<=\bUptime )(?:#+[dhms] )*#+[dhms]\b/g, '[uptime]');
	}).join('\n');
};

const tidy = (screen: string) => {
	const rows = screen.split('\n').map(r => r.trimEnd());
	while (rows.length && !rows[rows.length - 1]) rows.pop();
	return rows;
};

// --- one size

async function run(cols: number, rows: number, mask: (l: string) => string) {
	const label = `${demo ? 'demo-' : ''}${ascii ? 'ascii-' : ''}${cols}x${rows}`;
	console.log(`${label}`);
	pane.start(cols, rows);
	if (slow) console.log(`  watch: tmux -L ${pane.socket} attach -r`);

	const shots: string[] = [];
	const add = (name: string, screen: string, live = false) => {
		const lines = tidy(screen);
		// ASCII mode: nothing else drawn
		const other = ascii && lines.flatMap(l => l.match(/[^\x20-\x7e]/gu) ?? []);
		if (other && other.length) fail(`${label}: ${name}: drawn outside ASCII: ${[...new Set(other)].join(' ')}`);
		writeFileSync(join(out, label, `${String(shots.length).padStart(2, '0')} ${name.replace(/\//g, '-')}.txt`), lines.join('\n') + '\n');
		// a live page: its header, the rows above its body (the tabs row
		// and the one before it, with the host line)
		const kept = live ? [...lines.slice(0, 3), `(live page, ${lines.length} rows: not compared)`] : name.endsWith('/ History') ? applies(lines) : name.endsWith('/ Routing') ? neighbours(lines) : lines;
		shots.push(`--- ${name}\n${kept.map(mask).join('\n')}\n`);
	};
	mkdirSync(join(out, label), { recursive: true });

	try {
		// the sign-in (none in the demo: the header says it's the demo)
		if (!demo) {
			const login = await pane.waitFor('the sign-in', /Password/);
			add('sign-in', login);
			if (password) pane.paste(password);
			await pane.keys('Enter');
		}
		const first = await pane.until('the first page', current, 20_000);

		// every page, round to the first
		let at = first;
		for (let n = 0; n < 80; n++) {
			const screen = await pane.still(at.page);
			if (demo && !/^ DEMO [·|] /.test(screen)) fail(`${label}: ${at.page}: no DEMO first in the header`);
			add(`${at.group} / ${at.page}`, screen, LIVE.has(at.page));
			console.log(`  ok ${at.group} / ${at.page}`);
			const was = at;
			await pane.keys('Right');
			at = await pane.until(`the page after ${was.page}`, () => {
				const c = current();
				return c && (c.page !== was.page || c.group !== was.group) ? c : undefined;
			});
			if (at.page === first.page && at.group === first.group) break;
		}

		// smaller under the page shown, then back
		const small = { cols: Math.max(40, Math.floor(cols / 2)), rows: Math.max(12, Math.floor(rows / 2)) };
		pane.resize(small.cols, small.rows);
		add(`resized to ${small.cols}x${small.rows}`, await pane.still('the resize'));
		pane.resize(cols, rows);
		await pane.still('the resize back');

		// q, and the terminal as it was
		await pane.keys('q');
		const code = await pane.exited();
		const { before: b, after: a } = await pane.modes();
		if (code !== '0') fail(`${label}: sewr exited ${code}`);
		if (a !== b) fail(`${label}: the terminal's modes after sewr aren't the ones before (stty -g ${b} → ${a})`);
		else console.log('  ok terminal modes restored');
	} catch (e: any) {
		fail(`${label}: ${e.message}`);
	} finally {
		pane.kill();
		rmSync(join(out, `.run-${process.pid}`), { recursive: true, force: true });
	}

	// against the kept ones
	const text = volatile(shots.join('\n'));
	const path = join(shotsDir, `${label}.txt`);
	let old: string | undefined;
	try {
		old = readFileSync(path, 'utf8');
	} catch {}
	if (old === undefined || volatile(old) !== text) {
		mkdirSync(shotsDir, { recursive: true });
		writeFileSync(path, text);
		if (old !== undefined && !update) fail(`${label}: screenshots changed, written to ${path}: look them over with git diff, and run again`);
		else console.log(`  wrote ${path}`);
	}
}

// --- main

const stop = () => {
	pane.kill();
	process.exit(130);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);

try {
	execFileSync('tmux', ['-V'], { stdio: 'ignore' });
} catch {
	console.log('tmux not found');
	process.exit(2);
}
try {
	readFileSync(bin);
} catch {
	console.log(`${bin} not built: pnpm -C tui build`);
	process.exit(2);
}

// the router's names, masked in the screenshots (the demo's are the
// recordings' made-up ones, the same every run: none)
let board: Board & { kernel?: string } = {};
if (!demo) {
	const gate = await devGate(base, args.includes('--i-know'), async () => {
		const ubus = new Ubus({ url: `${base}/ubus` });
		await ubus.login(user, password);
		return ubus;
	});
	await gate.ubus?.logout().catch(() => {});
	if (gate.refuse) {
		console.log(`refused: ${gate.refuse}`);
		process.exit(2);
	}
	board = gate.board as Board & { kernel?: string };
}
const mask = masker(board);

for (const { cols, rows } of sizes) await run(cols, rows, mask);
console.log(`screens as drawn: ${out}`);
if (failures.length) {
	console.log(`\n${failures.length} failed:\n${failures.map(f => `  ${f}`).join('\n')}`);
	process.exit(1);
}
console.log('passed');
