// What the terminal shows in another language (docs/i18n.md, Step 10 (e)
// as built): every page of the demo with a pseudo catalogue, each id's
// English with every letter swapped for an accented one (“Ŝţåţûš”), the
// keyed texts of the demo's package definitions too. A word of plain
// ASCII letters is English that didn't go through the catalogue (a line a
// message wraps onto is still accented). The ones that may (a router's
// data, names, the checker's messages for package authors) are listed in
// i18n-leaks.allow.txt; a line that isn't is a new leak. To list them
// anew: SEWR_LEAKS_WRITE=1.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { setLocale } from '@sewr/core';
import { catalogue } from '../../web/dev/i18n.ts';
import { App } from '../src/app.tsx';
import { DEMO_ORIGIN, startDemo } from '../src/demo.ts';
import { pages } from '../src/pages.ts';
import { KEY, terminal } from './terminal.ts';

const ALLOW = join(import.meta.dirname, 'i18n-leaks.allow.txt');

const FROM = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const TO = [...'åƀçðéƒĝĥîĵķļɱñöþǫŕšţûṽŵẋýžÅƁÇÐÉƑĜĤÎĴĶĻṀÑÖÞǪŔŠŢÛṼŴẊÝŽ'];
const accent = (s: string) => s.replace(/[A-Za-z]/g, c => TO[FROM.indexOf(c)]);

// a message with its text accented, its placeholders, types and forms'
// names as they are
function pseudoMessage(m: string): string {
	let out = '';
	for (let i = 0; i < m.length;) {
		if (m[i] !== '{') {
			let j = m.indexOf('{', i);
			if (j < 0) j = m.length;
			out += accent(m.slice(i, j));
			i = j;
			continue;
		}
		let j = i + 1;
		for (let depth = 1; depth && j < m.length; j++) depth += m[j] === '{' ? 1 : m[j] === '}' ? -1 : 0;
		const inner = m.slice(i + 1, j - 1);
		const [, head, forms] = /^([^,{}]+,[^,{}]+,)([^]*)$/.exec(inner) ?? [];
		if (head === undefined) out += `{${inner}}`;
		else {
			out += `{${head}`;
			for (let f = 0; f < forms.length;) {
				const k = forms.indexOf('{', f);
				if (k < 0) {
					out += forms.slice(f);
					break;
				}
				let e = k + 1;
				for (let depth = 1; depth && e < forms.length; e++) depth += forms[e] === '{' ? 1 : forms[e] === '}' ? -1 : 0;
				out += `${forms.slice(f, k)}{${pseudoMessage(forms.slice(k + 1, e - 1))}}`;
				f = e;
			}
			out += '}';
		}
		i = j;
	}
	return out;
}

// the keyed texts of the definitions in a recording's replies (a
// definition is a reply's JSON text)
function keyedTexts(v: unknown, out: Record<string, string>) {
	if (typeof v === 'string') {
		if (/^\s*\{/.test(v)) try {
			keyedTexts(JSON.parse(v), out);
		} catch { /* not JSON */ }
	} else if (Array.isArray(v)) v.forEach(x => keyedTexts(x, out));
	else if (v && typeof v === 'object') {
		const o = v as Record<string, unknown>;
		if (typeof o.text === 'string' && typeof o.key === 'string') out[o.key] = accent(o.text);
		Object.values(o).forEach(x => keyedTexts(x, out));
	}
}

// every id's English accented (the built-in definitions' keys and the
// demo's package definitions' too)
function pseudo(): Record<string, string> {
	const out: Record<string, string> = {};
	keyedTexts(JSON.parse(readFileSync(join(import.meta.dirname, '../../core/src/demo/recorded.json'), 'utf8')), out);
	for (const [id, en] of catalogue().english) out[id] = pseudoMessage(en);
	const src = readFileSync(join(import.meta.dirname, '../../core/src/built-in-defs.ts'), 'utf8');
	for (const m of src.matchAll(/\bk\('([^']+)', '((?:[^'\\]|\\.)*)'\)/g)) out[`sewr.${m[1]}`] = accent(m[2].replace(/\\'/g, '\''));
	return out;
}

const UNSAVED = accent('unsaved edits'); // tui's form.unsaved_edits, as pseudo() words it
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
async function still(t: ReturnType<typeof terminal>) {
	let last = '', same = 0;
	for (const end = Date.now() + 20_000; Date.now() < end;) {
		await sleep(50);
		const f = t.frame();
		same = f === last ? same + 1 : 0;
		last = f;
		if (same >= 6 && !/Loading/.test(f)) break;
	}
	return last;
}

// a page's lines with a word of two or more plain ASCII letters (English,
// or data: a name, an acronym), paths left out (data, and different from
// machine to machine); as listed: paths as /…, numbers as 0, without a
// date's month or a time's AM or PM
// a date's month and a time's AM or PM: the demo's history is dated from now
const TIME = /\b(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) | ?\b[AP]M\b/g;
const PATH = /(?<=^|[\s(])(?:~|\.)?\/[^\s,;:)\]]*/g;
function leaks(frame: string): string[] {
	return frame.split('\n').flatMap(raw => {
		const l = raw.replace(PATH, '');
		return /\b[A-Za-z]{2,}\b/.test(l) ? [raw.trimEnd().replace(PATH, '/…').replace(TIME, '').replace(/\d+/g, '0')] : [];
	});
}


// Outside tools' rollbacks in every state core's external.ts words (one
// with a countdown, one due, one overdue, one unreadable; ended ones; more
// not listed, the directory not trusted; two blocking Apply), and an apply
// a reboot left unconfirmed: names without plain ASCII words, so all that
// shows is the catalogue's (and the list's “and”, Intl's: English for
// en-XA); no clock times, which a day's end would change
const rollback = (o: Record<string, unknown>) => ({ id: 'r1', state: 'waiting', age: 5, blocks: false, configs: ['c1'], ...o });
const EXTERNAL = {
	external: [
		rollback({ tool: 't2', label: 'Ŝéŵŕ', remaining: 4000, blocks: true, configs: ['c1', 'c2', 'c3', 'c4', 'c5', 'c6'], other_files: 2 }),
		{ tool: 't0', error: 'invalid', blocks: true },
		rollback({ tool: 't1', state: 'failed' }),
		rollback({ tool: 't3', state: 'armed', after: 90, configs: [], other_files: 1 }),
		rollback({ tool: 't4', configs: [] }),
		rollback({ tool: 't5', state: 'restoring' }),
		rollback({ tool: 't6', state: 'confirmed' }),
		rollback({ tool: 't7', state: 'restored', configs: ['c2'] }),
		rollback({ tool: 't8', state: 'cleared' }),
		rollback({ tool: 't9', overdue: true, remaining: 0 }),
		rollback({ tool: 't10', remaining: 0 }),
	],
	external_more: 3,
	external_error: 'not_trusted',
};
const UNCONFIRMED = { token: 'c'.repeat(32), cause: 'reboot', configs: ['c1', 'c2'], changed: ['c1'], login: 'ŕöö', client: 'web' };

test('every page in another language: no English the catalogue doesn\'t word but what\'s allowed', { timeout: 300_000 }, async () => {
	const { ubus, session } = await startDemo();
	// a change staged, for the bar and its list
	const system = await ubus.call<{ values: Record<string, unknown> }>('uci', 'get', { config: 'system', type: 'system' });
	await ubus.call('uci', 'set', { config: 'system', section: Object.keys(system.values)[0], values: { hostname: 'leaktest' } });
	// a simulated package job that ended, for its notice and the Packages page
	const now = Math.floor(Date.now() / 1000);
	const job = { id: 'leaks', action: 'install', name: 'whois', opts: { simulate: true }, started: now - 10, running: false, code: 0, ended: now - 5, elapsed: 5 };
	const output = 'OK: 0 MiB in 0 packages\n';
	const batch = ubus.batch.bind(ubus);
	ubus.batch = (async (calls: Parameters<typeof ubus.batch>[0]) => {
		const own = calls.map(c => c.object === 'sewr-packages' && c.method === 'job');
		const rest = await batch(calls.filter((_, i) => !own[i]));
		return calls.map((c, i) => {
			if (own[i]) return { ok: true, data: { job, now, output, offset: 0, next: output.length, size: output.length } };
			const r = rest.shift()!;
			// sewr notices (not in the demo: the clock set, no reboot pending)
			// and pending with outside tools' rollbacks and an apply a restart
			// left unconfirmed, for their notices and the bar
			if (c.object === 'sewr' && c.method === 'notices') return { ok: true, data: { clock_set: true, reboot_pending: false, external: EXTERNAL.external, unconfirmed_apply: UNCONFIRMED } };
			return r.ok && c.object === 'sewr' && c.method === 'pending' ? { ...r, data: { ...r.data as object, ...EXTERNAL } } : r;
		});
	}) as typeof ubus.batch;
	const t = terminal(<App ubus={ubus} origin={DEMO_ORIGIN} user="root" intervalMs={3_600_000} session={session} demo />, { columns: 160, rows: 260 });
	const found = new Set<string>();
	try {
		await t.until(/Status\s+Network\s+System/);
		setLocale('en-XA', pseudo());
		await sleep(300);
		for (let n = 0; n < pages.length + 2; n++) {
			for (const l of leaks(await still(t))) found.add(l);
			// the first rows opened, one after another (what a row holds,
			// its fields' placeholders), each closed again
			// (a flag, which Enter turns over, turned back: unsaved edits
			// would keep the page from being left)
			for (let r = 0; r < 3; r++) {
				const clean = !t.frame().includes(UNSAVED);
				await t.press(KEY.enter);
				for (const l of leaks(await still(t))) found.add(l);
				await t.press(KEY.escape);
				if (clean && (await still(t)).includes(UNSAVED)) {
					await t.press(KEY.enter);
					await still(t);
				}
				await t.press(KEY.down);
			}
			await t.press(KEY.right);
		}
		// the notices, whole, in their list
		await t.press('!');
		for (const l of leaks(await still(t))) found.add(l);
		await t.press(KEY.escape);
	} finally {
		setLocale('en');
		t.unmount();
	}
	if (process.env.SEWR_LEAKS_WRITE) writeFileSync(ALLOW, `${[...found].sort().join('\n')}\n`);
	// a chart's bars and the spaces around them vary with the samples the
	// demo's clock gives, not with the words: compared without them
	const shape = (l: string) => l.replace(/[▁-█]+/g, '▃').replace(/\s+/g, ' ').trim();
	const allowed = new Set(readFileSync(ALLOW, 'utf8').split('\n').filter(Boolean).map(shape));
	assert.deepEqual([...found].filter(l => !allowed.has(shape(l))).sort(), []);
});
