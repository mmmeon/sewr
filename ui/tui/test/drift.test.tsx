// The configs changed outside sewr's Apply on the terminal's Overview
// (core's drift.ts): lines above the interfaces, asked once, only where
// the session may; s asks, then marks them seen (and says so), never
// while an apply waits; a refusal said; nothing with nothing to say; a
// watch that stopped said; the rows the page counts are the rows it draws
// at the widths of 80, 60 and 50 columns; with no row to spare, the
// configs are facts instead, and the page at its real height in the shell
// (80x24, 60x24, 50x20) draws no more than it counts.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import stringWidth from 'string-width';
import { accessKey, ANONYMOUS_SID, Changes, driftNeeds, type ExtShared, NO_EXTENSIONS, PAGES, pageChecks, type Session, syncNeeds } from '@sewr/core';
import type { ReactNode } from 'react';
import { board, info, router, uciRouter } from '../../core/test/router.ts';
import { driftView, Uci } from '@sewr/core';
import { Shell } from '../src/shell.tsx';
import { type KeyGate, Keys, type Question } from '../src/keys.ts';
import { views } from '../src/pages.ts';
import { driftParts } from '../src/overview.tsx';
import { terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const KEY = 'a'.repeat(32);
const session: Session = { sid: ANONYMOUS_SID, username: 'root', expires: 3600 };
const watching = (part: object = {}) => ({ watching: true, since: 1791239158, key: KEY, added: [], changed: [], removed: [], unsure: [], unreadable: [], ...part });
// the session's answers: drift, and Seen unless seen is false
const access = (seen = true): ExtShared => ({ ...NO_EXTENSIONS, access: new Map([[accessKey(driftNeeds[0]), true], [accessKey(driftNeeds[1]), seen]]) });

// many leases: the page fills its rows, so a row miscounted shows
const leases = (n: number) => ({ result: [0, { data: Array.from({ length: n }, (_, i) => `1791240000 00:00:5e:00:53:${(i + 16).toString(16)} 192.0.2.${i + 10} host${i} *`).join('\n') + '\n' }] });

function page(r: ReturnType<typeof router>, ext: ExtShared, size = { columns: 100, rows: 40 }, over: { height?: number; changes?: Changes } = {}) {
	const View = views['/'];
	const asked: Question[] = [];
	const gate: KeyGate = { modal: false, captured: false };
	const height = over.height ?? size.rows - 8;
	const node: ReactNode = (
		<Keys.Provider value={{ gate, capture: () => {}, ask: q => (asked.push(q), () => {}) }}>
			<View {...viewProps(r.ubus, { width: size.columns - 2, height, ext, ...over.changes ? { changes: over.changes } : {} })} />
		</Keys.Provider>
	);
	return { t: terminal(node, size), asked, height };
}

test('Overview: changed outside sewr\'s Apply, and maybe by it, with why; s asks, then marks them seen and says so', async () => {
	const sent: unknown[] = [];
	const r = router({
		'sewr.drift': { result: [0, watching({ changed: ['firewall', 'network'], added: ['zz'], unsure: ['network'] })] },
		'sewr.drift_seen': (p: unknown) => (sent.push(p), { result: [0, watching({ key: 'b'.repeat(32) })] }),
	});
	const { t, asked } = page(r, access());
	try {
		const f = await t.until('Changed outside sewr\'s Apply: firewall, zz (new) (s)');
		assert.match(f, /LuCI, the command line, a package or a restored backup can do this\./);
		assert.match(f, /Changed, maybe by sewr's Apply: network/);
		assert.match(f, /sewr applied, or tried to apply, changes to this one/);
		assert.ok(f.indexOf('Changed outside') < f.indexOf('Interfaces'), 'above the interfaces');
		assert.equal(r.requests.flat().filter(c => c === 'sewr.drift').length, 1, 'asked once');
		await t.press('s');
		assert.equal(asked.length, 1);
		assert.equal(asked[0].yes, 'Mark as seen');
		asked[0].onYes();
		await t.until(g => !/Changed/.test(g) && /Marked as seen\./.test(g));
		assert.deepEqual(sent, [{ key: KEY }]);
		// r asks again
		await t.press('r');
		await t.until(() => r.requests.flat().filter(c => c === 'sewr.drift').length === 2);
	} finally {
		t.unmount();
	}
});

test('Overview: only what the session may; nothing to say says nothing', async () => {
	const r = router({ 'sewr.drift': { result: [0, watching({ changed: ['firewall'] })] } });
	const p = page(r, NO_EXTENSIONS);
	try {
		await p.t.until('Interfaces');
		await new Promise(res => setTimeout(res, 50));
		assert.doesNotMatch(p.t.frame(), /Changed/);
		assert.equal(r.requests.flat().filter(c => c === 'sewr.drift').length, 0, 'not asked');
	} finally {
		p.t.unmount();
	}
	// may read, not mark them seen: no key offered
	const r2 = router({ 'sewr.drift': { result: [0, watching({ changed: ['firewall'] })] } });
	const p2 = page(r2, access(false));
	try {
		const f = await p2.t.until('Changed outside sewr\'s Apply: firewall');
		assert.doesNotMatch(f, /\(s\)/);
		await p2.t.press('s');
		assert.equal(p2.asked.length, 0);
	} finally {
		p2.t.unmount();
	}
	// nothing changed, nothing watched without Seen: nothing
	for (const reply of [watching(), { watching: false }]) {
		const r3 = router({ 'sewr.drift': { result: [0, reply] } });
		const p3 = page(r3, access(reply.watching));
		try {
			await p3.t.until(() => r3.requests.flat().includes('sewr.drift'));
			await p3.t.until('Interfaces');
			await new Promise(res => setTimeout(res, 50));
			assert.doesNotMatch(p3.t.frame(), /Changed|watch/);
		} finally {
			p3.t.unmount();
		}
	}
});

test('Overview: nothing watched yet: nothing said, nor offered (sewr settings starts it); a watch that stopped is said to everyone, and s asks to start watching again where the session may', async () => {
	const r0 = router({ 'sewr.drift': { result: [0, { watching: false }] } });
	const p0 = page(r0, access());
	try {
		await p0.t.until(() => r0.requests.flat().includes('sewr.drift'));
		await p0.t.until('Interfaces');
		await new Promise(res => setTimeout(res, 50));
		assert.doesNotMatch(p0.t.frame(), /watch/);
		await p0.t.press('s');
		assert.equal(p0.asked.length, 0);
	} finally {
		p0.t.unmount();
	}
	const sent: unknown[] = [];
	const r = router({
		'sewr.drift': { result: [0, { watching: false, stopped: true }] },
		'sewr.drift_seen': (p: unknown) => (sent.push(p), { result: [0, watching()] }),
	});
	const { t, asked } = page(r, access());
	try {
		await t.until(f => /sewr stopped watching the configs/.test(f) && /\(s\)/.test(f));
		await t.press('s');
		assert.equal(asked[0].yes, 'Start watching');
		asked[0].onYes();
		await t.until(f => !/stopped watching/.test(f) && /sewr now watches the configs\./.test(f));
		assert.deepEqual(sent, [{ key: '' }]);
	} finally {
		t.unmount();
	}
	const r2 = router({ 'sewr.drift': { result: [0, { watching: false, stopped: true }] } });
	const p2 = page(r2, access(false));
	try {
		const f = await p2.t.until('sewr stopped watching the configs');
		assert.doesNotMatch(f, /\(s\)/);
	} finally {
		p2.t.unmount();
	}
});

test('Overview: while an apply waits, s isn\'t offered', async () => {
	const r = router({ 'sewr.drift': { result: [0, watching({ changed: ['firewall'] })] } });
	const changes = new Changes(new Uci(r.ubus));
	(changes as any).setState({ ...changes.state, apply: { phase: 'confirming', deadline: Date.now() + 60_000, own: true, unreachable: false } });
	const { t, asked } = page(r, access(), undefined, { changes });
	try {
		const f = await t.until('Changed outside sewr\'s Apply: firewall');
		assert.doesNotMatch(f, /\(s\)/);
		await t.press('s');
		assert.equal(asked.length, 0);
	} finally {
		t.unmount();
	}
});

test('Overview: Seen refused, said under the lines; a conflict shows what\'s there now', async () => {
	let n = 0;
	const r = router({
		'sewr.drift': () => ({ result: [0, watching({ changed: n ? ['dhcp', 'firewall'] : ['firewall'] })] }),
		'sewr.drift_seen': () => ({ result: [0, { refused: n++ ? 'pending' : 'conflict' }] }),
	});
	const { t, asked } = page(r, access());
	try {
		await t.until('Changed outside sewr\'s Apply: firewall');
		await t.press('s');
		asked[0].onYes();
		await t.until('It changed since it was shown: here it is as it is now.');
		await t.until('Changed outside sewr\'s Apply: dhcp, firewall');
		await t.press('s');
		asked[1].onYes();
		await t.until('An apply is waiting to be kept or undone');
	} finally {
		t.unmount();
	}
});

test('Overview: the rows counted are the rows drawn, at the widths of 80, 60 and 50 columns; names that don\'t fit are counted', async () => {
	const many = Array.from({ length: 40 }, (_, i) => `config${i}`);
	for (const columns of [80, 60, 50]) {
		for (const reply of [watching(), watching({ changed: many, unsure: ['config3'] }), watching({ changed: ['firewall'] })]) {
			// the leases fill what's left: a row miscounted makes it one more or one less
			const r = router({ 'file.read': leases(30), 'sewr.drift': { result: [0, reply] } });
			const { t, height } = page(r, access(), { columns, rows: 40 });
			const size = `${columns} columns, ${reply.changed.length} changed`;
			try {
				await t.until(() => r.requests.flat().includes('sewr.drift'));
				await t.until(g => /r refresh/.test(g) && (!reply.changed.length || /Changed/.test(g)));
				await new Promise(res => setTimeout(res, 50));
				const lines = t.frame().split('\n');
				assert.equal(lines.length, height, `${size}: ${lines.length} rows drawn of ${height}:\n${t.frame()}`);
				// (drift's own lines: the tables' widths are theirs)
				for (const l of lines.filter(x => /Changed|sewr applied|LuCI, the/.test(x))) assert.ok(stringWidth(l) <= columns - 2, `${size}: wider than ${columns - 2}: ${l}`);
				if (reply.changed.length > 1) assert.match(t.frame(), /, \+\d+ more/, size);
			} finally {
				t.unmount();
			}
		}
	}
});

// the page as the shell sizes it (rows - 5 with no bar): with no row to
// spare, the configs are facts, and the page draws no more than before
test('Overview at its height in the shell at 80x24, 60x24 and 50x20: lines where there\'s room, else facts; never more rows than without them', async () => {
	const reply = watching({ changed: ['dhcp', 'firewall', 'network'], unsure: ['network'] });
	for (const [columns, rows] of [[80, 24], [60, 24], [50, 20], [80, 40]] as const) {
		const size = `${columns}x${rows}`;
		const drawn = async (drift: object | undefined) => {
			const r = router(drift ? { 'sewr.drift': { result: [0, drift] } } : {});
			const { t } = page(r, drift ? access() : NO_EXTENSIONS, { columns, rows: 200 }, { height: rows - 5 });
			try {
				await t.until(g => /r refresh/.test(g) && (!drift || /Changed|Configs changed/.test(g)));
				await new Promise(res => setTimeout(res, 50));
				return t.frame();
			} finally {
				t.unmount();
			}
		};
		const without = await drawn(undefined);
		const f = await drawn(reply);
		if (rows === 40) assert.match(f, /Changed outside sewr's Apply: dhcp, firewall \(s\)\n.*LuCI, the command line/, size);
		else assert.match(f, /Configs changed 2 outside sewr's Apply, 1 m\S* .*\(s\)|Configs changed 2 outside sewr's Apply, 1 m… \(s\)/, `${size}: a fact, its key in view:\n${f}`);
		const extra = f.split('\n').length - without.split('\n').length;
		assert.ok(rows === 40 || extra <= 1, `${size}: ${extra} more rows than without:\n${f}`);
	}
	// and in the shell itself, every frame fits, the first fact line whole
	for (const [columns, rows] of [[80, 24], [60, 24], [50, 20]] as const) {
		const r = uciRouter(Date.now, {
			system: [{ '.anonymous': true, '.type': 'system', '.name': 'cfg01e48a', hostname: 'OpenWrt' }],
		});
		for (const c of [...pageChecks(PAGES), ...syncNeeds, ...driftNeeds]) r.grants.add(accessKey(c));
		r.override = c => (c.object === 'system' ? { result: [0, c.method === 'board' ? board : info] }
			: c.object === 'sewr' && c.method === 'drift' ? { result: [0, reply] } : undefined);
		const t = terminal(<Shell ubus={r.ubus} origin="https://192.0.2.1" session={session} intervalMs={60_000} onQuit={() => {}} />, { columns, rows });
		const size = `${columns}x${rows}`;
		try {
			const f = await t.until(g => /Changed outside sewr's Apply|Configs changed/.test(g) && /q quit/.test(g));
			await new Promise(res => setTimeout(res, 50));
			for (const g of t.frames()) {
				const lines = g.split('\n');
				assert.ok(lines.length < rows, `${size}: ${lines.length} rows of ${rows}:\n${g}`);
				for (const l of lines) assert.ok(stringWidth(l) <= columns, `${size}: wider than ${columns}: ${l}`);
			}
			assert.match(t.frame().split('\n')[3], /^ (Model|Firmware) /, `${size}: the first fact line whole:\n${t.frame()}`);
			void f;
		} finally {
			t.unmount();
		}
	}
});

test('Overview: an unreadable config\'s line is fourth to get a row, after what came of Seen and an error', () => {
	const parts = driftParts(driftView({ drift: watching({ changed: ['a'], unreadable: ['big'] }), note: 'n' }, true)!, 80);
	assert.deepEqual(parts.map(p => p.prio), [0, 5, 4, 5, 2]);
});
