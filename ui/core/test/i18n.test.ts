// The catalogue (docs/i18n.md, Step 10 (e) as built): t(id, english,
// params) in the UI's language, the ICU subset, the web's compiled form,
// and Intl in the UI's language.
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { messageNames, t } from '../src/i18n.ts';
import { formatList, formatNumber } from '../src/intl.ts';
import { locale, onLocale, setLocale } from '../src/locale.ts';

afterEach(() => setLocale('en'));

// the web's compiled call, as web/dev/i18n.ts writes it
const compiled = (en: string, ...v: unknown[]) => (t as unknown as (s: TemplateStringsArray, ...v: unknown[]) => string)(Object.assign([en], { raw: [en] }), ...v);

test('t: the English with its placeholders filled in; a missing one stays', () => {
	assert.equal(t('x.a', 'Hello'), 'Hello');
	assert.equal(t('x.b', 'Not shown: {list}.', { list: 'a, b' }), 'Not shown: a, b.');
	assert.equal(t('x.c', '{a} and {missing}', { a: 1 }), '1 and {missing}');
	assert.equal(t('x.d', '{constructor}', {}), '{constructor}');
	// a value put in isn't read for placeholders again
	assert.equal(t('x.e', '{a} and {b}', { a: '{b}', b: 'x' }), '{b} and x');
});

test('t: plural forms by Intl.PluralRules, =N first, # the count as it is', () => {
	const m = '{count, plural, =0 {No changes} one {# change in {file}} other {# changes in {file}}}';
	assert.equal(t('x.p', m, { count: 0, file: 'a' }), 'No changes');
	assert.equal(t('x.p', m, { count: 1, file: 'a' }), '1 change in a');
	assert.equal(t('x.p', m, { count: 1024, file: 'a' }), '1024 changes in a');
	assert.equal(t('x.q', '{n, plural, one {One} other {{n} more}}', { n: 3 }), '3 more');
});

test('t: select by value, other for the rest; forms nest', () => {
	const m = '{kind, select, route {a route} other {an entry}} ({n, plural, one {# line} other {# lines}})';
	assert.equal(t('x.s', m, { kind: 'route', n: 1 }), 'a route (1 line)');
	assert.equal(t('x.s', m, { kind: 'rule', n: 2 }), 'an entry (2 lines)');
	assert.equal(t('x.s', m, { kind: 'constructor', n: 2 }), 'an entry (2 lines)');
});

test('t: {n, number} in the locale\'s digits', () => {
	assert.equal(t('x.n', '{n, number} B', { n: 1.5 }), '1.5 B');
	setLocale('de');
	assert.equal(t('x.n', '{n, number} B', { n: 1.5 }), '1,5 B');
});

test('messageNames: in the order the message first names them, forms too', () => {
	assert.deepEqual(messageNames('{b} {a, plural, one {# {c}} other {{b} {d}}}'), ['b', 'a', 'c', 'd']);
	// a one-word form counts as a name: only the order matters
	assert.deepEqual(messageNames('{a, select, x {Yes} other {No {b}}}'), ['a', 'Yes', 'b']);
	assert.deepEqual(messageNames('No placeholders'), []);
});

test('setLocale: a catalogue by id, the compiled calls by their English, listeners told', () => {
	let told = 0;
	const stop = onLocale(() => told++);
	setLocale('de', { 'x.a': 'Hallo', 'x.c': '{n, plural, one {# Zeile} other {# Zeilen}} in {f}' }, { Hello: 'x.a', '{n, plural, one {# line} other {# lines}} in {f}': 'x.c', Gone: 'x.gone' });
	assert.equal(locale(), 'de');
	assert.equal(told, 1);
	assert.equal(t('x.a', 'Hello'), 'Hallo');
	assert.equal(t('x.b', 'Bye'), 'Bye');
	assert.equal(compiled('Hello'), 'Hallo');
	assert.equal(compiled('Gone'), 'Gone');
	assert.equal(compiled('{n, plural, one {# line} other {# lines}} in {f}', 2, 'a'), '2 Zeilen in a');
	stop();
	setLocale('en');
	assert.equal(told, 1);
	assert.equal(compiled('Hello'), 'Hello');
	assert.equal(compiled('{n, plural, one {# line} other {# lines}} in {f}', 1, 'a'), '1 line in a');
});

test('formatNumber, formatList: the UI\'s language; English as sewr writes it', () => {
	assert.equal(formatNumber(1024), '1024');
	assert.equal(formatNumber(4.9, { minimumFractionDigits: 1, maximumFractionDigits: 1 }), '4.9');
	assert.equal(formatList(['a', 'b', 'c']), 'a, b and c');
	assert.equal(formatList(['a']), 'a');
	assert.equal(formatList([]), '');
	assert.equal(formatList(['a', 'b'], 'disjunction'), 'a or b');
	setLocale('de');
	assert.equal(formatList(['a', 'b', 'c']), 'a, b und c');
});

test('format: what isn\'t a message throws, never runs away', () => {
	assert.throws(() => t('x.bad', '{a', { a: 1 }));
	assert.throws(() => t('x.bad', '{a, plural, one {x} other {y}', { a: 1 }));
	assert.throws(() => t('x.bad', '{a, plural, one {x other {y}}', { a: 1 }));
	assert.throws(() => t('x.bad', '{ }', {}));
});

test('t: a translation that isn\'t a message gives the English', () => {
	setLocale('de', { 'x.a': '{n, plural, one {# Zeile}' });
	assert.equal(t('x.a', '{n} lines', { n: 2 }), '2 lines');
});

test('perLocale, perLocaleList: made when first read, made again in another language, held as the value was', async () => {
	const { perLocale, perLocaleList } = await import('../src/i18n.ts');
	let made = 0;
	const form = perLocale(() => (made++, { title: t('x.form', 'Form'), fields: [{ label: t('x.name', 'Name') }] }));
	const list = perLocaleList(() => [t('x.one', 'One'), t('x.two', 'Two')]);
	assert.equal(made, 0);
	assert.equal(form.title, 'Form');
	assert.deepEqual({ ...form.fields[0] }, { label: 'Name' });
	assert.equal(made, 1);
	setLocale('de', { 'x.form': 'Formular', 'x.name': 'Name (de)', 'x.two': 'Zwei' });
	assert.equal(form.fields[0].label, 'Name (de)');
	assert.deepEqual(Object.keys(form), ['title', 'fields']);
	assert.deepEqual(list.map(s => s), ['One', 'Zwei']);
	assert.ok(Array.isArray(list));
	assert.equal(list.length, 2);
	assert.equal(made, 2);
	assert.deepEqual(form, { title: 'Formular', fields: [{ label: 'Name (de)' }] });
});

test('format: a plural or select without other, or an unknown type, isn\'t a message; a translation that isn\'t one (or isn\'t text) gives the English; # in the locale\'s digits', async () => {
	const { isMessage } = await import('../src/i18n.ts');
	assert.equal(isMessage('{n, plural, one {#}}'), false);
	assert.equal(isMessage('{n, plural, one {#} other {{k, select, a {x}}}}'), false);
	assert.equal(isMessage('{n, date}'), false);
	assert.equal(isMessage('{n, number, x {y}}'), false);
	assert.equal(isMessage('a } b'), false);
	assert.equal(isMessage('{n, plural, one {# line} other {# lines}} in {f}'), true);
	setLocale('de', { 'x.a': '{n, plural, one {# Zeile}}', 'x.b': 3 as unknown as string, 'x.c': '{n, plural, one {# Wert} other {# Werte}}' });
	assert.equal(t('x.a', '{n, plural, one {# line} other {# lines}}', { n: 2 }), '2 lines');
	assert.equal(t('x.b', 'Bee'), 'Bee');
	assert.equal(t('x.c', '{n, plural, one {# value} other {# values}}', { n: 1.5 }), '1,5 Werte');
});

test('setLocale: a tag Intl refuses changes nothing', () => {
	setLocale('de', { 'x.a': 'Hallo' });
	assert.throws(() => setLocale('not a tag!', {}));
	assert.equal(locale(), 'de');
	assert.equal(t('x.a', 'Hello'), 'Hallo');
});

test('formatBytes: in a locale with other digits, scaled as in English', async () => {
	const { formatBytes } = await import('../src/format.ts');
	assert.equal(formatBytes(1023.6), '1.00 KiB');
	assert.equal(formatBytes(5_000_000), '4.77 MiB');
	setLocale('ar-EG');
	assert.equal(formatBytes(5_000_000), `${new Intl.NumberFormat('ar-EG', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: false }).format(4.77)} MiB`);
	assert.doesNotMatch(formatBytes(2_000_000_000), /NaN/);
});
