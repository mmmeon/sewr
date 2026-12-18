// The catalogue's messages as the web's build reads them (web/dev/i18n.ts,
// docs/i18n.md, Step 10 (e) as built): every t call of core, the web and
// the terminal has an id, one English and a message; and a compiled call
// keeps its English as it is.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { catalogue, compile } from '../../web/dev/i18n.ts';
import { messageNames, t } from '../src/i18n.ts';

test('the catalogue: no id with two Englishes, none the start of another, every English a message', () => {
	const c = catalogue();
	assert.deepEqual(c.problems, []);
	assert.ok(c.english.size > 1000);
});

test('compile: t(id, english, params) as t`english${value}…`, the English as written, the values in its order', () => {
	const en = 'A `tick`, ${b} dollars (a $ then {b}), a \\ and {a}';
	const code = `import { t } from '@sewr/core';\nexport const f = (x, y) => t('x.y', ${JSON.stringify(en)}, { a: x, b: y + 1 });\n`;
	const out = compile(code, new Map([[en, 'x.y']]))!;
	assert.match(out, /t`/);
	assert.doesNotMatch(out, /'x\.y'/);
	// what the compiled call hands t
	const call = out.slice(out.indexOf('t`'), out.lastIndexOf('`') + 1);
	const f = new Function('t', 'x', 'y', `return ${call};`) as (tf: unknown, x: unknown, y: unknown) => string;
	let got: [TemplateStringsArray, unknown[]] | undefined;
	f((s: TemplateStringsArray, ...v: unknown[]) => (got = [s, v], ''), 'X', 1);
	assert.equal(got![0][0], en);
	assert.deepEqual(got![1], [2, 'X']);
	assert.deepEqual(messageNames(en), ['b', 'a']);
	assert.equal((t as unknown as (s: TemplateStringsArray, ...v: unknown[]) => string)(got![0], ...got![1]), 'A `tick`, $2 dollars (a $ then 2), a \\ and X');
	// an English another id has too stays as written
	assert.equal(compile(code, new Map()), undefined);
});

test('the client library\'s codes as ids (errorText, sewrChangesSay): each a valid id, none the start of another or of a catalogue id, each with the library\'s English', async () => {
	const { CHANGES_WORDS, CLIENT_ERROR_CODES, UBUS_REASON_WORDS, UBUS_STATUS_WORDS } = await import('../src/client.ts');
	const ids = new Map<string, string>([
		...Object.entries(UBUS_REASON_WORDS).map(([r, w]) => [`sewr.client.ubus.${r}`, w] as [string, string]),
		...Object.entries(UBUS_STATUS_WORDS).map(([c, w]) => [`sewr.client.ubus.status_${c}`, w] as [string, string]),
		...Object.entries(CHANGES_WORDS).filter(([w]) => w !== 'pending-busy' && w !== 'external').map(([w, s]) => [`sewr.client.changes.${w}`, s] as [string, string]),
		...CLIENT_ERROR_CODES.map(c => [`sewr.client.${c}`, c] as [string, string]),
	]);
	const all = [...ids.keys(), ...catalogue().english.keys()];
	for (const [id, words] of ids) {
		assert.match(id, /^[a-z0-9][a-z0-9._-]*$/, id);
		assert.ok(words.length > 0, id);
		const segments = id.split('.');
		for (let i = 1; i < segments.length; i++) assert.ok(!all.includes(segments.slice(0, i).join('.')), `${id}: ${segments.slice(0, i).join('.')} is an id too`);
	}
	assert.equal(new Set(all).size, all.length, 'no id twice');
});

// Kinds of text (docs/i18n.md): the asides a user may hide, each in its
// own wrapper, and the protected kinds never in one.
test('kinds: every id has one; an aside by its id\'s segment, a protected kind by where it is said', async () => {
	const { ASIDES, idAside } = await import('../../web/dev/i18n.ts');
	const c = catalogue();
	assert.equal(c.kinds.size, c.english.size);
	assert.equal(idAside('sewr.web.screens.backup.explain.restore_keeps'), 'explain');
	assert.equal(idAside('sewr.tui.keys.hint.refresh'), 'hint');
	assert.equal(idAside('sewr.core.explain'), undefined);
	for (const k of ASIDES) assert.ok([...c.kinds.values()].includes(k), `some ${k}`);
	for (const k of ['error', 'warning', 'state', 'confirm'] as const) assert.ok([...c.kinds.values()].includes(k), `some ${k}`);
	// a few by where they're said
	assert.equal(c.kinds.get('sewr.web.shell.this_page_couldn_t_be'), 'error');   // <p class="error">
	assert.equal(c.kinds.get('sewr.tui.keys.keep_changes_again'), 'confirm');     // confirmKey
	assert.equal(c.kinds.get('sewr.tui.keys.cancel'), 'confirm');                 // the question's keys
	assert.equal(c.kinds.get('sewr.core.common.cant_change_later'), 'warning');   // split from a field's help: protect('warning', …)
	assert.equal(c.kinds.get('sewr.core.aside-settings.about'), 'text');
});

test('asides: every one in its own wrapper, a wrapper only its kind\'s, never a protected text in one (core, web, terminal)', () => {
	const c = catalogue();
	const kinds = /aside|outside aside|inside aside|never hidden/;
	assert.deepEqual(c.problems.filter(p => kinds.test(p)), []);
	assert.ok([...c.kinds.values()].filter(k => k === 'explain').length > 300);
});

test('asides: what the checks find, in the web\'s JSX, the terminal\'s key hints and core\'s aside()', async () => {
	const { kindProblems, messagesIn } = await import('../../web/dev/i18n.ts');
	const problems = (code: string, file: string) => messagesIn(code, file).flatMap(m => kindProblems(m).map(p => `${m.id}: ${p}`));
	const web = `import { t } from '@sewr/core';
export const A = () => <div>
	<p class="help" data-aside="explain">{t('sewr.web.x.explain.ok', 'Fine.')}</p>
	<p class="help">{t('sewr.web.x.explain.bare', 'Not wrapped.')}</p>
	<p data-aside="hint">{t('sewr.web.x.explain.other', 'Another kind.')}</p>
	<p data-aside="explain">{t('sewr.web.x.plain', 'Not an aside.')}</p>
	<p class="error" data-aside="explain">{t('sewr.web.x.explain.in_error', 'Where an error is.')}</p>
	<p data-aside="explain"><span class="error">{t('sewr.web.x.failed', 'An error.')}</span></p>
	<ConfirmBox>{t('sewr.web.x.example.in_confirm', 'e.g. this')}</ConfirmBox>
	<p data-aside="advice">{t('sewr.web.x.advice.with_value', 'Try {what}.', { what: t('sewr.web.x.word', 'this') })}</p>
</div>;`;
	assert.deepEqual(problems(web, 'x.tsx'), [
		'sewr.web.x.explain.bare: a explain outside aside(\'explain\', …)',
		'sewr.web.x.explain.other: a explain outside aside(\'explain\', …) (in a hint one)',
		'sewr.web.x.plain: not an aside (its id has no .explain.) inside aside(\'explain\', …)',
		'sewr.web.x.explain.in_error: a explain where a error is said (never hidden)',
		'sewr.web.x.failed: a error (its id has no .explain.) inside aside(\'explain\', …)',
		'sewr.web.x.example.in_confirm: a example outside aside(\'example\', …)',
		'sewr.web.x.example.in_confirm: a example where a confirm is said (never hidden)',
	]);
	const tui = `import { t } from '@sewr/core';
const a = keyHint('r', t('sewr.tui.keys.hint.refresh', 'refresh'));
const b = keyHint('q', t('sewr.tui.keys.quit', 'quit'));
const c = confirmKey('k', t('sewr.tui.keys.hint.keep', 'keep'));
const d = aside('hint', t('sewr.tui.x.hint.type', 'type'));
const e = t('sewr.tui.x.hint.bare', 'bare');`;
	assert.deepEqual(problems(tui, 'x.tsx'), [
		'sewr.tui.keys.quit: not an aside (its id has no .hint.) inside aside(\'hint\', …)',
		'sewr.tui.keys.hint.keep: a hint outside aside(\'hint\', …)',
		'sewr.tui.keys.hint.keep: a hint where a confirm is said (never hidden)',
		'sewr.tui.x.hint.bare: a hint outside aside(\'hint\', …)',
	]);
	const core = `import { t } from './i18n.ts';
export const F = { help: aside('explain', t('sewr.core.x.explain.help', 'What it does')), validate: rule(() => true, aside('example', t('sewr.core.x.example.bad', 'e.g. 1'))) };`;
	assert.deepEqual(problems(core, 'x.ts'), ['sewr.core.x.example.bad: a example where a error is said (never hidden)']);
});

// The rules that find the protected kinds (docs/i18n-review/rules.json),
// and protect(kind, …), on code written for them
test('kinds: the rules, protect() over them, an aside over a name', async () => {
	const { kindAt, messagesIn } = await import('../../web/dev/i18n.ts');
	const kinds = (code: string, file = 'x.tsx') => Object.fromEntries(messagesIn(code, file).map(m => [m.id, kindAt(m)]));
	const core = `import { t } from './i18n.ts';
import { aside, protect } from './locale.ts';
const a = () => new PageError(t('x.new_error', 'Failed.'));
const b = () => new UpgradeRefused(t('x.refused_class', 'Refused.'));
function nameError() { return t('x.error_name', 'Bad name.'); }
const zone: Validator = s => (s ? undefined : t('x.validator', 'Not a zone.'));
function checkThing() { return t('x.check_fn', 'Clashes.'); }
const S = { check: () => t('x.check_prop', 'Clashes too.'), get checkAgain() { return t('x.check_getter', 'Check again'); } };
function hintSpace() { return t('x.hint_fn', 'Has a space.'); }
const F = { option: 'name', note: t('x.field_note', 'Restarts it.') };
const V = { note: t('x.view_note', 'A note.') };
const NO_ROWS = () => t('x.no_rows', 'None yet.');
function lockOf(): Lock | undefined { return { reason: t('x.lock', 'Held by another page.') }; }
const P = { parent: { section: 's', add: () => t('x.add', 'Only one.') } };
const O = [{ ok: false, text: t('x.ok_false', 'It failed.') }, { ok: true, text: t('x.ok_true', 'Saved.') }, { tone: 'warn', title: t('x.tone', 'Careful.') }, { tone: cond ? 'bad' : 'ok', text: t('x.tone_computed', 'Who knows.') }];
const Q = { ask: t('x.ask', 'Remove it?'), label: t('x.ask_label', 'Remove'), detail: t('x.ask_detail', 'It can\\'t be undone.') };
const Y = { onYes: () => {}, text: t('x.on_yes', 'Leave?') };
failed(t('x.failed', 'Couldn\\'t.'));
const W = ({ empty: t('x.table_empty', 'an empty archive') })[code];
const M1 = protect('state', t('x.marked', 'Done.'));
const M2 = { error: protect('warning', t('x.marked_over_rule', 'Risky.')) };
function hintOf() { return aside('hint', t('x.hint.in_name', 'Press r')); }
`;
	assert.deepEqual(kinds(core, 'x.ts'), {
		'x.new_error': 'error', 'x.refused_class': 'error', 'x.error_name': 'error', 'x.validator': 'error',
		'x.check_fn': 'error', 'x.check_prop': 'error', 'x.check_getter': 'text', 'x.hint_fn': 'warning',
		'x.field_note': 'warning', 'x.view_note': 'text', 'x.no_rows': 'state', 'x.lock': 'state', 'x.add': 'state',
		'x.ok_false': 'error', 'x.ok_true': 'state', 'x.tone': 'warning', 'x.tone_computed': 'text',
		'x.ask': 'confirm', 'x.ask_label': 'confirm', 'x.ask_detail': 'warning', 'x.on_yes': 'confirm', 'x.failed': 'error',
		'x.table_empty': 'text', 'x.marked': 'state', 'x.marked_over_rule': 'warning', 'x.hint.in_name': 'hint',
	});
	const web = `import { protect, t } from '@sewr/core';
export const A = () => <div>
	<p class="error">{t('x.class_error', 'Failed.')} <button>{t('x.retry', 'Retry')}</button></p>
	<p class={n.warn ? 'warn' : 'muted'}>{t('x.class_expr', 'Open.')}</p>
	<p data-state="disabled">{t('x.state_disabled', 'Off')}</p>
	<p data-state={s}>{t('x.state_expr', 'Saved.')}</p>
	<div role="alertdialog"><p>{t('x.question', 'Leave?')}</p><button>{t('x.leave', 'Leave')}</button></div>
	<p role="status" title={t('x.title', 'Checks')}>{t('x.status', 'Checking…')}</p>
</div>;`;
	assert.deepEqual(kinds(web), {
		'x.class_error': 'error', 'x.retry': 'text', 'x.class_expr': 'text', 'x.state_disabled': 'text', 'x.state_expr': 'state',
		'x.question': 'confirm', 'x.leave': 'confirm', 'x.title': 'text', 'x.status': 'state',
	});
	// a local function named protect isn't core's marker
	assert.deepEqual(kinds(`import { t } from '@sewr/core';\nconst protect = (k, s) => s;\nconst a = protect('state', t('x.local', 'Local.'));`), { 'x.local': 'text' });
});

test('protect(): only a protected kind, never around an aside', async () => {
	const { kindProblems, messagesIn } = await import('../../web/dev/i18n.ts');
	const problems = (code: string) => messagesIn(code, 'x.ts').flatMap(m => kindProblems(m).map(p => `${m.id}: ${p}`));
	assert.deepEqual(problems(`import { t } from './i18n.ts';
import { aside, protect } from './locale.ts';
const a = protect('explain', t('x.plain', 'Plain.'));
const b = protect('warning', aside('explain', t('x.explain.inside', 'What it is.')));
const c = protect('warning', t('x.explain.bare', 'What it is.'));
const d = sentences(aside('explain', t('x.explain.ok', 'What it is.')), protect('warning', t('x.risk', 'It can\\'t change later.')));`), [
		'x.plain: protect(\'explain\', …): not a protected kind (warning, error, state, confirm)',
		'x.explain.inside: a explain inside protect(\'warning\', …) (never hidden)',
		'x.explain.bare: a explain outside aside(\'explain\', …)',
		'x.explain.bare: a explain inside protect(\'warning\', …) (never hidden)',
	]);
});

test('compile: protect(kind, text) as (text), the calls in it compiled', () => {
	const code = `import { t } from '@sewr/core';\nimport { protect } from '@sewr/core';\nexport const f = (x) => protect('state', t('x.y', 'Saved {x}.', { x })).length;\n`;
	const out = compile(code, new Map([['Saved {x}.', 'x.y']]))!;
	assert.doesNotMatch(out, /protect\(/);
	assert.match(out, /=> \(t`Saved \{x\}\.\$\{x\}`\)\.length;/);
	// with no t to compile, the marker still goes
	assert.match(compile(code, new Map())!, /=> \(t\('x\.y', 'Saved \{x\}\.', \{ x \}\)\)\.length;/);
});
