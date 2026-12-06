// FormState's row views keep their identity while what they show is the
// same, so a screen can skip the rows a keystroke didn't change; any change
// to a row's view, an edit in another row's included, makes a new one.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Uci } from '../src/client.ts';
import { DHCP, dhcpSettings } from '../src/dhcp.ts';
import { FormState } from '../src/form-state.ts';
import { uciRouter } from './router.ts';

const base = [
	{ '.anonymous': true, '.type': 'dnsmasq', '.name': 'cfg01411c', domain: 'lan', local: '/lan/' },
	{ '.anonymous': false, '.type': 'dhcp', '.name': 'lan', interface: 'lan', start: '100', limit: '150', leasetime: '12h', dhcpv4: 'server' },
	{ '.anonymous': false, '.type': 'dhcp', '.name': 'wan', interface: 'wan', ignore: '1' },
];
const network = [
	{ '.anonymous': false, '.type': 'interface', '.name': 'lan', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'wan', proto: 'dhcp' },
];
const hosts = (n: number) => Array.from({ length: n }, (_, i) => ({
	'.anonymous': true, '.type': 'host', '.name': `cfg${(0x100000 + i).toString(16)}`,
	name: `host${i}`, mac: `aa:bb:cc:00:00:${(0x10 + i).toString(16)}`, ip: `192.168.1.${10 + i}`,
}));

async function leases(n: number) {
	const form = new FormState(new Uci(uciRouter(Date.now, { dhcp: [...base, ...hosts(n)], network }).ubus), dhcpSettings);
	await form.load();
	return form;
}
const rows = (form: FormState<any>, i = DHCP.hosts) => form.state.sections[i].rows;

test('row views: an edit in one row leaves the others\' views the same objects', async () => {
	const form = await leases(5);
	const before = rows(form), servers = rows(form, 0);
	form.change(DHCP.hosts, 'name', 'printer', 2);
	const after = rows(form);
	assert.notEqual(after[2], before[2]);
	assert.equal(after[2].values.name, 'printer');
	for (const j of [0, 1, 3, 4]) assert.equal(after[j], before[j], `row ${j}`);
	rows(form, 0).forEach((r, j) => assert.equal(r, servers[j]));
	// a state change that changes no row (leaving a field without an error)
	form.blur(DHCP.hosts, 'ip', 3);
	rows(form).forEach((r, j) => assert.equal(r, after[j], `row ${j}`));
	// typing the same value again: the edited row too
	form.change(DHCP.hosts, 'name', 'printer', 2);
	assert.equal(rows(form)[2], after[2]);
	// removing a row: the others keep theirs, whatever their place now
	form.remove(DHCP.hosts, 0);
	assert.notEqual(rows(form)[0], after[0]);
	assert.equal(rows(form)[0].removed, true);
	for (const j of [1, 2, 3, 4]) assert.equal(rows(form)[j], after[j], `row ${j}`);
});

test('row views: a row whose cross-row check changes with another row\'s edit gets a new view', async () => {
	const form = await leases(4);
	// lease 1 edited (so it's checked) and its MAC left (so its error shows)
	form.change(DHCP.hosts, 'leasetime', '1h', 1);
	form.blur(DHCP.hosts, 'mac', 1);
	const was = rows(form);
	assert.equal(was[1].errors.mac, undefined);
	assert.equal(was[1].blocking, false);
	// lease 0 takes lease 1's MAC: lease 1's view says so, lease 2's is untouched
	form.change(DHCP.hosts, 'mac', ['aa:bb:cc:00:00:11'], 0);
	const dup = rows(form);
	assert.notEqual(dup[1], was[1]);
	assert.match(dup[1].errors.mac ?? '', /already has a static lease/);
	assert.equal(dup[1].blocking, true);
	assert.equal(dup[2], was[2]);
	assert.equal(dup[3], was[3]);
	// and back: a new view again, without the error
	form.change(DHCP.hosts, 'mac', ['aa:bb:cc:00:00:10'], 0);
	const back = rows(form);
	assert.notEqual(back[1], dup[1]);
	assert.equal(back[1].errors.mac, undefined);
	assert.equal(back[1].blocking, false);
	assert.equal(back[2], was[2]);
});

test('row views: what a row shows that changes outside its values (Save\'s errors, a generate under way) makes a new view', async () => {
	const form = await leases(3);
	// a bad address in lease 1, not left yet: not shown, then shown by Save
	form.change(DHCP.hosts, 'ip', '192.168.1.300', 1);
	const typed = rows(form);
	assert.equal(typed[1].errors.ip, undefined);
	assert.equal(await form.save(), false);
	const saved = rows(form);
	assert.notEqual(saved[1], typed[1]);
	assert.ok(saved[1].errors.ip);
	assert.equal(saved[0], typed[0]);
	assert.equal(saved[2], typed[2]);
});
