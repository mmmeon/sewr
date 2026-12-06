// The log formats (docs/extensions.md, step 8 item 5): priority, a syslog
// priority as logread prints it, whose least and state go by severity;
// time-ms, a time in ms; message, any text with what isn't plain each a
// �, as the built-in log draws it (replacedLine), on one line.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatValue, messageLine } from '../src/format-value.ts';
import { type Block, type Row } from '../src/plugin-page.ts';
import { cellText, firstSort, groupRows, rowSeverity, sortChoices, tableShown, tableStart } from '../src/views/plugin-page.ts';
import { priorityText, prioritySeverity } from '../src/syslog.ts';
import { protoStatusView } from '../src/views/interfaces.ts';
import { menuPage } from './ext-helpers.ts';

const PAGE = menuPage('logf.json', {
	sewr: 2, id: 'logf',
	sources: { log: { object: 'logf-sewr', method: 'get_log', parse: { as: 'json', path: ['log'] } } },
	contribute: [{
		slot: 'menu', title: 'Lines',
		blocks: [{
			type: 'table', source: 'log',
			columns: [
				{ label: 'Time', field: 'time', format: 'time-ms' },
				{ label: 'Level', field: 'priority', format: 'priority' },
				{ label: 'Message', field: 'msg', format: 'message' },
				{ label: 'Host', field: 'host' },
			],
			filter: true, sort: true,
			least: { field: 'priority', label: 'Severity', values: [['info', 'All'], ['warn', 'Warnings and worse'], ['err', 'Errors and worse']] },
			state: { field: 'priority', problem: ['err', 'crit', 'alert', 'emerg'], warning: ['warn'] },
			groupBy: { field: 'host', label: 'Per host', count: 'Lines' },
		}],
	}],
});
type Table = Extract<Block, { type: 'table' }>;
const T = PAGE.blocks[0] as Table;

const ROWS: Row[] = [
	{ time: '1791239000123', priority: '30', msg: 'started', host: 'a' },   // daemon.info
	{ time: '1791239001456', priority: '7', msg: 'chatter', host: 'a' },    // kern.debug
	{ time: '1791239002789', priority: '77', msg: 'cron job\nfailed', host: 'b' }, // cron.notice
	{ time: '1791239003000', priority: '186', msg: 'disk', host: 'b' },     // local7.crit
	{ time: '1791239004000', priority: '4', msg: 'low', host: 'a' },        // kern.warn
	{ time: 'soon', priority: 'n/a', msg: 'odd', host: 'c' },
];
const col = (n: number, rows: Row[]) => rows.map(r => cellText(T.columns[n], r).main);

test('priority: as logread prints it, every facility; what isn\'t one as it is', () => {
	assert.equal(formatValue('30', 'priority'), 'daemon.info');
	assert.equal(formatValue('75', 'priority'), 'cron.err');
	assert.equal(formatValue('84', 'priority'), 'authpriv.warn');
	assert.equal(formatValue('191', 'priority'), 'local7.debug');
	// (12 to 15 and past local7 have no name: the number, as the built-in log)
	assert.equal(formatValue('101', 'priority'), '12.notice');
	assert.equal(formatValue('1023', 'priority'), '127.debug');
	for (const v of ['1024', '-1', '3.5', 'x', '1e2']) assert.equal(priorityText(v), v);
	assert.equal(prioritySeverity('1024'), undefined);
	assert.equal(prioritySeverity(' 3 '), 'err');
	// a map still names a value first
	assert.equal(formatValue('30', 'priority', { 30: 'Daemon' }), 'Daemon');
});

test('time-ms: ms since the epoch, the date and time as time draws seconds; what isn\'t one as it is', () => {
	assert.equal(formatValue('1791239000123', 'time-ms'), new Date(1791239000123).toLocaleString());
	// with no reply time, or a reply on another day: as time draws it
	assert.equal(formatValue('1791239000123', 'time-ms'), formatValue('1791239000.123', 'time'));
	assert.equal(formatValue('soon', 'time-ms'), 'soon');
	assert.equal(formatValue('0', 'time-ms'), '0');
	assert.equal(formatValue('1e300', 'time-ms'), '1e300');
	assert.equal(formatValue('1e300', 'time-ms', undefined, Date.now()), '1e300');
});

test('time-ms: on the local day its reply came, the time of day; another day\'s, the date and time', () => {
	const t = new Date(2026, 10, 26, 9, 30, 15, 123).getTime();
	const at = new Date(2026, 10, 26, 23, 59, 0).getTime();
	assert.equal(formatValue(String(t), 'time-ms', undefined, at), new Date(t).toLocaleTimeString());
	assert.equal(formatValue(String(t), 'time-ms', undefined, new Date(2026, 10, 26, 0, 0, 0).getTime()), new Date(t).toLocaleTimeString());
	// the day before, or after: the date too
	const yesterday = new Date(2026, 10, 25, 23, 59, 59).getTime();
	assert.equal(formatValue(String(yesterday), 'time-ms', undefined, at), new Date(yesterday).toLocaleString());
	assert.equal(formatValue(String(t), 'time-ms', undefined, new Date(2026, 10, 27, 0, 0, 1).getTime()), new Date(t).toLocaleString());
	assert.notEqual(new Date(t).toLocaleTimeString(), new Date(t).toLocaleString());
	// time (seconds) unchanged: vnstat's midnights would read as a time of day
	assert.equal(formatValue(String(t / 1000), 'time', undefined, at), new Date(t).toLocaleString());
});

test('message: control characters, C1, bidi and invisible marks each a �; ZWJ and ZWNJ kept; one line', () => {
	assert.equal(formatValue('a\x1b[31mb\x07', 'message'), 'a�[31mb�');
	assert.equal(formatValue('a‮b⁦c​d؜e﻿', 'message'), 'a�b�c�d�e�');
	assert.equal(formatValue('a\x85b\x9bc', 'message'), 'a�b�c');
	assert.equal(formatValue('\u{1F469}‍\u{1F4BB} م‌ا', 'message'), '\u{1F469}‍\u{1F4BB} م‌ا');
	// line breaks spaces (a CR a �, as the built-in's), a tab as it is, as any cell's
	assert.equal(formatValue('one\ntwo\r\nthree\tfour', 'message'), 'one two� three\tfour');
	// the line and paragraph separators, each a �, not a line break (a browser breaks there, a terminal miscounts)
	assert.equal(formatValue('a\u2028b\u2029c', 'message'), 'a\ufffdb\ufffdc');
	// the invisible characters a log line never needs: Hangul fillers, U+180E, U+206A to U+206F, U+FFF9 to U+FFFB, soft hyphen, CGJ
	assert.equal(formatValue('a\u115fb\u1160c\u3164d\uffa0e\u180ef\u206ag\u206fh\ufff9i\ufffbj\u00adk\u034fl', 'message'), 'a\ufffdb\ufffdc\ufffdd\ufffde\ufffdf\ufffdg\ufffdh\ufffdi\ufffdj\ufffdk\ufffdl');
	// variation selectors, tags, ZWJ and ZWNJ stay (emoji need them)
	assert.equal(formatValue('\u2764\ufe0f \u{1F3F4}\u{E0067}\u{E007F} \u{1F469}\u200d\u{1F4BB}', 'message'), '\u2764\ufe0f \u{1F3F4}\u{E0067}\u{E007F} \u{1F469}\u200d\u{1F4BB}');
	// a lone surrogate (a cut that split a pair) a �, a pair kept
	assert.equal(formatValue('a\ud83dz \u{1F4BB} \ude00b', 'message'), 'a\ufffdz \u{1F4BB} \ufffdb');
	// a line break a space: messageLine's text, as the code log pages drew it
	const raw = 'x\x1b[31m\u2028\u115f\ud83d y\nz';
	assert.equal(formatValue(raw, 'message'), 'x\ufffd[31m\ufffd\ufffd\ufffd y z');
	assert.equal(messageLine(raw), formatValue(raw, 'message'));
	// text says "(not plain text)" for a separator
	assert.equal(cellText({ label: 'M', field: 'm', format: 'text' }, { m: 'x\u2028y' }).main, '(not plain text)');
	// a cell draws it whatever came, where text says "(not plain text)"
	assert.equal(cellText({ label: 'M', field: 'm', format: 'message' }, { m: 'x\x1by' }).main, 'x�y');
	assert.equal(cellText({ label: 'M', field: 'm', format: 'text' }, { m: 'x\x1by' }).main, '(not plain text)');
});

test('a table: the least by severity in syslog\'s order (between two values the lesser, none the first)', () => {
	assert.deepEqual(T.least?.priority, true);
	assert.deepEqual(col(1, tableShown(ROWS, T, tableStart(T))), ['daemon.info', 'kern.debug', 'cron.notice', 'local7.crit', 'kern.warn', 'n/a']);
	assert.deepEqual(col(1, tableShown(ROWS, T, { text: '', least: 'warn' })), ['local7.crit', 'kern.warn']);
	assert.deepEqual(col(1, tableShown(ROWS, T, { text: '', least: 'err' })), ['local7.crit']);
});

test('a table: the state by severity name, every facility; a value that isn\'t a priority none', () => {
	assert.deepEqual(ROWS.map(r => rowSeverity(T, r)), [undefined, undefined, undefined, 'problem', 'warning', undefined]);
	// grouped: a group's row by the value its rows share, else none
	assert.deepEqual(groupRows([ROWS[3], { ...ROWS[3], msg: 'again' }], T).map(r => rowSeverity(T, r)), ['problem']);
	// kern.err (3) and user.err (11) in one group: different values, so no state, though both are err
	const errs: Row[] = [{ ...ROWS[0], priority: '3' }, { ...ROWS[0], priority: '11' }];
	assert.deepEqual(errs.map(r => rowSeverity(T, r)), ['problem', 'problem']);
	assert.deepEqual(groupRows(errs, T).map(r => rowSeverity(T, r)), [undefined]);
});

test('a table: priority sorts by severity, most severe first at first; time-ms as a time; the filter the text drawn', () => {
	const by = (column: number, descending: boolean) => tableShown(ROWS, T, { text: '', sort: { column, descending } });
	assert.deepEqual(firstSort(T, 1, tableStart(T)), { column: 1, descending: true });
	assert.deepEqual(col(1, by(1, true)), ['local7.crit', 'kern.warn', 'cron.notice', 'daemon.info', 'kern.debug', 'n/a']);
	assert.ok(sortChoices(T, tableStart(T)).some(([, w]) => w === 'Level, most severe first'));
	assert.deepEqual(col(2, by(0, true)), ['low', 'disk', 'cron job failed', 'chatter', 'started', 'odd']);
	assert.deepEqual(col(2, tableShown(ROWS, T, { text: 'cron.' })), ['cron job failed']);
	assert.deepEqual(col(2, tableShown(ROWS, T, { text: 'job failed' })), ['cron job failed']);
	assert.deepEqual(col(2, tableShown(ROWS, T, { text: new Date(1791239003000).toLocaleString() })), ['disk']);
});

test('a protocol\'s status: a message drawn whatever came, as a cell; text still "(not plain text)"', () => {
	const p = { label: 'P', status: { rows: 'r', match: 'name', blocks: [{ type: 'values', items: [
		{ label: 'A', field: 'a', format: 'message', sub: { field: 'b', format: 'priority' } },
		{ label: 'C', field: 'a' },
	] }] } } as never;
	const v = protoStatusView(p, 'x', { status: 'ok', data: { r: [{ name: 'x', a: 'up\x1b\nnow', b: 27 }] } });
	assert.deepEqual(v!.blocks[0], { type: 'values', items: [
		{ label: 'A', value: { text: 'up\ufffd now · daemon.err' } },
		{ label: 'C', value: { text: '(not plain text)' } },
	] });
});

test('a protocol\'s status: a message list joined, drawn as a cell, cut to 1024', () => {
	const p = { label: 'P', status: { rows: 'r', match: 'name', blocks: [{ type: 'values', items: [
		{ label: 'A', field: 'a', format: 'message' },
		{ label: 'B', field: 'a' },
	] }] } } as never;
	const v = protoStatusView(p, 'x', { status: 'ok', data: { r: [{ name: 'x', a: ['up\x1b', 'two\u2028', 7] }] } });
	assert.deepEqual(v!.blocks[0], { type: 'values', items: [
		{ label: 'A', value: { text: 'up\ufffd, two\ufffd, 7' } },
		{ label: 'B', value: { text: '(not plain text), (not plain text), 7' } },
	] });
	const long = protoStatusView(p, 'x', { status: 'ok', data: { r: [{ name: 'x', a: ['y'.repeat(600), 'z'.repeat(600)] }] } });
	assert.equal((long!.blocks[0] as { items: { value: { text: string } }[] }).items[0].value.text.length, 1024);
});
