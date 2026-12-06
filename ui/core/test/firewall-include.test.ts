import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FIREWALL, firewallSettings } from '../src/firewall.ts';
import { Changes } from '../src/changes.ts';
import { FormState } from '../src/form-state.ts';
import { Uci } from '../src/client.ts';
import { checkErrorLines } from '../src/firewall-files.ts';
import { fieldGroupOf, rowFieldGroups } from '../src/field-groups.ts';
import { IncludeEditor, includeIntro, INCLUDE_ASKED_CHANGED } from '../src/views/firewall-include.ts';
import { type Section, uciRouter } from './router.ts';

const OLD = '/etc/sewr/nftables/0123456789abcdef0123456789abcdef.nft';
const NEW = '/etc/sewr/nftables/fedcba9876543210fedcba9876543210.nft';
const CHECKED = '/var/run/rpcd/sewr-firewall/include.nft';
const firewall: Section[] = [
	{ '.anonymous': true, '.type': 'defaults', '.name': 'cfg01e63d', input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' },
	{ '.anonymous': true, '.type': 'zone', '.name': 'cfg02dc81', name: 'lan', network: ['lan'], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' },
	{ '.anonymous': true, '.type': 'zone', '.name': 'cfg03dc81', name: 'wan', network: ['wan'], input: 'REJECT', output: 'ACCEPT', forward: 'DROP', masq: '1', mtu_fix: '1', log: '1' },
	{ '.anonymous': true, '.type': 'rule', '.name': 'cfg0792bd', name: 'Allow-Ping', src: 'wan', proto: 'icmp', icmp_type: 'echo-request', family: 'ipv4', target: 'ACCEPT', limit: '10/second' },
	{ '.anonymous': true, '.type': 'include', '.name': 'cfg111111', type: 'nftables', path: OLD, position: 'chain-append', chain: 'input' },
	{ '.anonymous': true, '.type': 'include', '.name': 'cfg222222', type: 'script', path: '/etc/sewr-test.sh', fw4_compatible: '1' },
];

async function loaded() {
	const r = uciRouter(Date.now, { firewall, network: [], dhcp: [] });
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, firewallSettings, { changes: new Changes(uci) });
	await form.load();
	return { r, form };
}
const rows = (form: FormState<any>, i: number) => form.state.sections[i].rows;

test('a firewall rule\'s rarer fields are in groups, each with how many are set; one with an error to show is open', async () => {
	const { form } = await loaded();
	const rule = rows(form, FIREWALL.rules)[0];
	const g = rowFieldGroups(rule);
	assert.deepEqual(g.fields.map(f => f.option), ['name', 'proto', 'src', 'src_ip', 'dest', 'dest_ip', 'icmp_type', 'target', 'enabled']);
	assert.deepEqual(g.groups.map(x => [x.id, x.label, x.text]), [['matches', 'More matches', '1 set'], ['limit', 'Rate limiting', '1 set'], ['time', 'Time restrictions', ''], ['log', 'Logging and counting', '']]);
	assert.equal(fieldGroupOf(rule, 'family'), 'matches');
	assert.equal(fieldGroupOf(rule, 'name'), undefined);
	// (a counter off is set: its default is on)
	const zone = rows(form, FIREWALL.zones)[1];
	assert.deepEqual(rowFieldGroups(zone).groups.map(x => [x.id, x.set]), [['devices', 0], ['nat', 2], ['helpers', 0], ['log', 1]]);
	form.change(FIREWALL.rules, 'limit', 'often', 0);
	form.blur(FIREWALL.rules, 'limit', 0);
	assert.equal(rowFieldGroups(rows(form, FIREWALL.rules)[0]).groups.find(x => x.id === 'limit')?.open, true);
	assert.equal(rowFieldGroups(rows(form, FIREWALL.rules)[0]).groups.find(x => x.id === 'log')?.open, false);
	// every port forward's, rule's and NAT rule's field is in a group or one of the main ones
	for (const id of ['forwards', 'rules', 'nats'] as const) assert.ok(firewallSettings.sections[FIREWALL[id]].fields.some(f => f.group?.id === 'log'), id);
});

test('nft\'s errors: the edited file\'s by its line, others as given, its source lines and carets left out', () => {
	assert.deepEqual(checkErrorLines([
		'In file included from /var/run/rpcd/sewr-firewall/ruleset.nft:44:3-60:',
		`${NEW}:2:1-4: Error: syntax error, unexpected junk`,
		'junk tcp dport 22',
		'^^^^',
		'/var/run/rpcd/sewr-firewall/ruleset.nft:10:5-9: Error: No such file or directory',
		'something else',
		// (a blank source line, which the router drops: the carets follow at once)
		`${NEW}:5:1-1: Error: syntax error, unexpected newline`,
		'^',
		'what follows',
		// (an error's header right after another's, its source line dropped: not taken for a source line)
		`${NEW}:7:1-1: Error: first`,
		`${NEW}:8:1-1: Error: second`,
		'^',
	], NEW), [{ line: 2, text: 'syntax error, unexpected junk' }, { text: '/var/run/rpcd/sewr-firewall/ruleset.nft:10:5-9: Error: No such file or directory' }, { text: 'something else' },
		{ line: 5, text: 'syntax error, unexpected newline' }, { text: 'what follows' }, { line: 7, text: 'first' }, { line: 8, text: 'second' }]);
});

test('an include\'s file: read, edited, checked by fw4 in the include\'s place, and staged only as asked', async () => {
	const { r, form } = await loaded();
	const calls: { method: string; params: any }[] = [];
	let checkReply: unknown = { ok: false, errors: [`${CHECKED}:1:1-4: Error: syntax error`, 'junk', '^^^^'], warnings: ['Section @include[0] is fine'], included: true, file: CHECKED };
	r.override = c => {
		if (c.object !== 'sewr-firewall') return undefined;
		calls.push({ method: c.method, params: c.params });
		if (c.method === 'include') return { result: [0, { text: c.params.path === NEW ? 'tcp dport 23 accept\n' : 'tcp dport 22 accept\n', version: 'v', exists: true, max: 32768 }] };
		if (c.method === 'write_include') return { result: [0, { path: NEW, version: 'w' }] };
		if (c.method === 'check_include') return { result: [0, checkReply] };
		return undefined;
	};
	const e = new IncludeEditor(r.ubus);
	const key = rows(form, FIREWALL.includes)[0].key;
	assert.match(includeIntro(rows(form, FIREWALL.includes)[0]), /at the end of fw4's chain input/);
	assert.match(includeIntro(rows(form, FIREWALL.includes)[1]), /shell script/);
	await e.open(form, key);
	assert.equal(e.state.text, 'tcp dport 22 accept\n');
	assert.equal(e.editing(), false);
	e.edit('junk\n');
	assert.equal(e.editing(), true);
	assert.equal(e.checkView(form).state, 'none');
	await e.check(form);
	// (nothing written in the include directory for a check)
	assert.deepEqual(calls.map(c => c.method), ['include', 'check_include']);
	assert.deepEqual(calls[1].params, { section: 'cfg111111', text: 'junk\n', type: 'nftables', position: 'chain-append', chain: 'input', enabled: '1' });
	const failed = e.checkView(form);
	assert.equal(failed.state, 'failed');
	assert.deepEqual(failed.lines, [{ line: 1, text: 'syntax error' }]);
	assert.deepEqual(failed.warnings, ['Section @include[0] is fine']);
	// asked, then the text changed: nothing staged
	const q = e.question(form)!;
	assert.equal(q.strong, true);
	assert.match(q.detail, /One line \(5 bytes\), into a new file in place of .*0123456789abcdef.*nft\. nft refuses/);
	e.edit('tcp dport 23 accept\n');
	assert.equal(e.checkView(form).state, 'stale');
	assert.equal(await e.stage(form, q.asked), false);
	assert.equal(e.state.result?.text, INCLUDE_ASKED_CHANGED());
	assert.equal(rows(form, FIREWALL.includes)[0].values.path, OLD);
	// fw4 leaving the include out as edited isn't a pass
	checkReply = { ok: true, warnings: ['Section @include[0] is disabled, ignoring section'], included: false, file: CHECKED };
	await e.check(form);
	assert.equal(e.checkView(form).state, 'left-out');
	assert.equal(e.question(form)!.strong, true);
	// checked again, then staged as asked: written to a new file
	checkReply = { refused: 'unavailable', warnings: [], included: true, file: CHECKED };
	await e.check(form);
	assert.equal(e.checkView(form).state, 'unchecked-nft');
	const q2 = e.question(form)!;
	assert.equal(await e.stage(form, q2.asked), true);
	assert.deepEqual(calls.filter(c => c.method === 'write_include').map(c => c.params), [{ text: 'tcp dport 23 accept\n' }]);
	assert.equal(rows(form, FIREWALL.includes)[0].values.path, NEW);
	assert.equal(e.editing(), false);
	assert.match(e.state.result!.text, /save the page and apply/);
	// turned off: the check is stale
	form.change(FIREWALL.includes, 'enabled', '0', 0);
	e.edit('x\n');
	await e.check(form);
	assert.equal(calls.at(-1)!.params.enabled, '0');
	form.change(FIREWALL.includes, 'enabled', '1', 0);
	assert.equal(e.checkView(form).state, 'stale');
	// its row removed with the text edited: kept, and said; closed once it isn't edited
	form.remove(FIREWALL.includes, 0);
	e.follow(form);
	assert.equal(e.state.key, key);
	assert.match(e.rowGone(form)!, /is gone/);
	assert.equal(e.question(form), undefined);
	form.restore(FIREWALL.includes, 0);
	assert.equal(e.rowGone(form), undefined);
	e.undo();
	form.remove(FIREWALL.includes, 0);
	e.follow(form);
	assert.equal(e.state.key, undefined);
	form.restore(FIREWALL.includes, 0);
	// a script's isn't checked
	await e.open(form, rows(form, FIREWALL.includes)[1].key);
	assert.equal(e.checkView(form).state, 'script');
	const before = calls.length;
	await e.check(form);
	assert.equal(calls.length, before);
});

test('a load that comes back after the editor closed is dropped; a new include starts empty', async () => {
	const { r, form } = await loaded();
	let answer: (v: unknown) => void = () => {};
	r.override = c => (c.object === 'sewr-firewall' && c.method === 'include' ? new Promise(res => (answer = res)).then(() => ({ result: [0, { text: 'old\n', exists: true, max: 32768 }] })) as any : undefined);
	const e = new IncludeEditor(r.ubus);
	const row = form.add(FIREWALL.includes);
	await e.open(form, rows(form, FIREWALL.includes)[row].key);
	assert.equal(e.fileNote()?.text, 'This include names no file yet: the text staged here becomes its file.');
	assert.equal(e.state.text, '');
	const opened = e.open(form, rows(form, FIREWALL.includes)[0].key);
	await new Promise(res => setTimeout(res, 0));
	e.close();
	answer(undefined);
	await opened;
	assert.equal(e.state.key, undefined);
	assert.equal(e.state.text, '');
});
