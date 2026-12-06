// The checks after applying in the terminal (core's health.ts): the bar
// still waits for y, and says beside its question what the checks found,
// in the rows the page leaves (PAGE_ROWS kept), every row it counts drawn.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey, ANONYMOUS_SID, PAGES, pageChecks, rebootNeeds, type Session, syncNeeds } from '@sewr/core';
import stringWidth from 'string-width';
import { board, uciRouter } from '../../core/test/router.ts';
import { Shell } from '../src/shell.tsx';
import { KEY, terminal } from './terminal.ts';

const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };
const resolved = 'Server:\t\t127.0.0.1\nAddress:\t127.0.0.1:53\n\nNon-authoritative answer:\nName:\tdownloads.openwrt.org\nAddress: 64.226.122.113\n\n';
const CORE = ['dnsmasq', 'dropbear', 'log', 'odhcpd', 'sysntpd', 'uhttpd'];
// the window short: a sample at most 300 ms, 100 ms apart, 1.5 s after the holdoff
const timing = { healthGapMs: 100, healthSampleMs: 300, healthWindowMs: 1500 };

// a router whose session may do everything, with what the checks read:
// wan up with a default route, names resolving, the core services running
// until an apply waits (stops: then dnsmasq stops, or wan loses its route
// and every core service stops)
function setup(stops: false | 'dnsmasq' | 'all') {
	const r = uciRouter(Date.now, {
		system: [{ '.anonymous': true, '.type': 'system', '.name': 'cfg01e48a', hostname: 'OpenWrt', zonename: 'UTC', timezone: 'GMT0', log_size: '128' }],
	});
	for (const c of [...pageChecks(PAGES), ...rebootNeeds, ...syncNeeds]) r.grants.add(accessKey(c));
	r.override = c => {
		const k = `${c.object}.${c.method}`;
		if (k === 'system.board') return { result: [0, board] };
		const all = stops === 'all' && !!r.slot;
		if (k === 'network.interface.dump') return { result: [0, { interface: [{ interface: 'wan', up: true, available: true, route: all ? [] : [{ target: '0.0.0.0', mask: 0 }] }] }] };
		if (k === 'rc.list') return { result: [0, { ...Object.fromEntries(CORE.map(n => [n, { running: !all && !(n === 'dnsmasq' && stops && r.slot) }])), cron: { running: true } }] };
		if (k === 'sewr-diag.run') return { result: [0, { code: 0, stdout: resolved, stderr: '' }] };
		return undefined;
	};
	return r;
}

const flat = (f: string) => f.replace(/[│╭╮╰╯─]/g, '').replace(/\s+/g, ' ');

// every frame drawn fits the terminal: a row to spare, no line wider than it
function fits(frames: string[], columns: number, rows: number) {
	for (const f of frames) {
		const lines = f.split('\n');
		assert.ok(lines.length < rows, `${lines.length} rows of ${rows}:\n${f}`);
		for (const l of lines) assert.ok(stringWidth(l) <= columns, `wider than ${columns}: ${l}`);
	}
}

// the bar's rows in a frame: from its border to the shell's keys line;
// what it counted is what it drew: no row blank, its keys line last
function barRows(f: string): string[] {
	const lines = f.split('\n');
	const top = lines.findIndex(l => /^\s*─{10}/.test(l));
	const end = lines.findIndex((l, i) => i > top && /^\s*q quit/.test(l));
	assert.ok(top > 0 && end > top, f);
	const rows = lines.slice(top + 1, end);
	assert.ok(rows.every(l => l.trim()), `a blank row in the bar:\n${f}`);
	assert.match(rows.at(-1)!, /y keep the changes · u undo now/, f);
	return rows;
}

// the rows the page has in a frame: between the shell's three top rows and the bar's border
const pageRows = (f: string) => f.split('\n').findIndex(l => /^\s*─{10}/.test(l)) - 3;

const shell = (r: ReturnType<typeof setup>, columns: number, rows: number) =>
	terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} healthTiming={timing} />, { columns, rows });

// the host name changed, saved and applied: the bar asks to keep it
async function apply(t: ReturnType<typeof terminal>) {
	await t.until(/Status\s+Network\s+System/);
	await t.press(KEY.tab, KEY.tab);
	await t.until('Host name');
	await t.until('OpenWrt');
	await t.press(KEY.enter, KEY.backspace, KEY.backspace, KEY.backspace);
	await t.type('Box');
	await t.press(KEY.enter, 's');
	await t.until(f => f.includes('1 unapplied change') && !f.includes('save or reset'));
	await t.press('a');
	await t.until('y keep the changes');
}

const DNSMASQ = 'dnsmasq stopped running.';
const ALL = 'wan has no default route any more. dnsmasq, dropbear, log and 3 more stopped running.';

test('something stopped working: the bar says so beside its question, in the rows past the page\'s; y keeps, u undoes', async () => {
	for (const [columns, rows, key, stops] of [[80, 24, 'y', 'dnsmasq'], [60, 24, 'u', 'dnsmasq'], [50, 20, 'y', 'dnsmasq'], [80, 24, 'u', 'all'], [50, 20, 'y', 'all']] as const) {
		const r = setup(stops);
		const t = shell(r, columns, rows);
		try {
			await apply(t);
			// before the checks (the holdoff): checking
			let f = t.frame();
			if (columns === 80) assert.match(flat(f), /Checking that what worked before still works…/, f);
			f = await t.until(g => /Applied, but something stopped working since/.test(flat(g)), 10_000);
			const size = `${columns}x${rows}`;
			assert.ok(pageRows(f) >= 8, `${size}: the page has ${pageRows(f)} rows:\n${f}`);
			const lines = barRows(f);
			const bar = lines.map(l => l.trim()).join(' ');
			assert.match(bar, /Applied, but something stopped working since\. Keep the changes only if you meant that: the router puts the old settings back in \d+ s otherwise\./, size);
			// what stopped whole where the rows allow (the aside goes first), else cut to a row
			if (stops === 'dnsmasq' || columns === 80) assert.ok(bar.includes(stops === 'all' ? ALL : DNSMASQ), `${size}:\n${f}`);
			else {
				const cut = lines.filter(l => l.includes('default route'));
				assert.equal(cut.length, 1, f);
				assert.match(cut[0], /^ wan has no default route .*…$/, f);
			}
			if (columns === 50) assert.doesNotMatch(bar, /If sewr quits/, size);
			assert.ok(r.slot, 'not confirmed by itself');
			fits(t.frames(), columns, rows);
			// the question's keys, as without checks
			await new Promise(res => setTimeout(res, 600));
			await t.press(key);
			if (key === 'y') {
				await t.until('Changes applied.', 8000);
				assert.equal(r.last?.result, 'confirmed');
			} else {
				await t.until('The old settings are back.', 8000);
				assert.equal(r.last?.result, 'rolled-back');
			}
			fits(t.frames(), columns, rows);
		} finally {
			t.unmount();
		}
	}
});

test('short of rows for the warning line: the restart\'s aside goes first, "If sewr quits…" stays where it fits without it', async () => {
	for (const [columns, rows] of [[50, 22], [60, 21]] as const) {
		const r = setup('dnsmasq');
		const t = shell(r, columns, rows);
		try {
			await apply(t);
			await t.until(g => /Applied, but something stopped working since/.test(flat(g)), 10_000);
			await new Promise(res => setTimeout(res, 100));
			const bar = barRows(t.frame()).map(l => l.trim()).join(' ');
			const size = `${columns}x${rows}`;
			assert.ok(bar.includes(DNSMASQ), `${size}: ${bar}`);
			assert.match(bar, /If sewr quits or loses the connection first, the router rolls back by itself\./, size);
			assert.doesNotMatch(bar, /If the router restarts/, size);
			fits(t.frames(), columns, rows);
		} finally {
			t.unmount();
		}
	}
});

test('nothing stopped: what still works beside the question, which still waits for y; short of rows, the aside stays and the line goes first', async () => {
	for (const [columns, rows] of [[80, 24], [50, 20]] as const) {
		const r = setup(false);
		const t = shell(r, columns, rows);
		try {
			await apply(t);
			const f = await t.until(g => columns === 80 ? /Still working since applying/.test(flat(g)) : !/Checking that what worked/.test(flat(g)), 10_000);
			await new Promise(res => setTimeout(res, 100));
			const lines = barRows(t.frame());
			const bar = lines.map(l => l.trim()).join(' ');
			assert.match(bar, /Applied\. Check that everything works, then keep the changes: the router puts the old settings back in \d+ s unless you do\. If sewr quits or loses the connection first, the router rolls back by itself\./);
			if (columns === 80) assert.match(bar, /Still working since applying: the default route on wan, DNS and 6 running services\./);
			else assert.ok(!bar.includes('Still working') || lines.some(l => /Still working.*…$/.test(l)), f);
			assert.ok(pageRows(t.frame()) >= 8, f);
			await new Promise(res => setTimeout(res, 600));
			assert.ok(r.slot, 'waits for y');
			await t.press('y');
			await t.until('Changes applied.', 8000);
			fits(t.frames(), columns, rows);
		} finally {
			t.unmount();
		}
	}
});
