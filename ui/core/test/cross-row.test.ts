// Checks that look for a row's values on the section's other rows: each
// rows by key once (rowsBy) rather than scanning every row for each row
// checked. They must say what the scan said: pinned against it here.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { uciList, uciText as text } from '../src/client.ts';
import { DHCP, type DhcpContext, dhcpSettings } from '../src/dhcp.ts';
import { leasesShare } from '../src/dhcp-instances.ts';
import { type CheckContext, checkForm, editRows, type FormValues, type LoadedSection, rowsBy, type RowRef } from '../src/form.ts';
import { inSubnet, isIPv4, parseSubnet, type Subnet } from '../src/ip.ts';
import { macs } from '../src/static-subnets.ts';

test('rowsBy: each key\'s rows in order, a row once however often it has the key; a frozen list indexed once', () => {
	const rows = [{ mac: ['a', 'b', 'a'] }, { mac: ['b'] }, { mac: [] }, { mac: ['a'] }];
	const keys = (v: FormValues) => uciList(v.mac);
	const by = rowsBy(rows, keys);
	assert.deepEqual([...by], [['a', [0, 3]], ['b', [0, 1]]]);
	// not frozen: made again (it may have changed since)
	assert.notEqual(rowsBy(rows, keys), by);
	const frozen = Object.freeze([...rows]);
	assert.equal(rowsBy(frozen, keys), rowsBy(frozen, keys));
	assert.notEqual(rowsBy(frozen, v => uciList(v.mac)), rowsBy(frozen, keys));
});

// the static leases' checks as they were: every other row scanned
const duids = (v: FormValues) => uciList(v.duid).map(d => d.toLowerCase());
function scanHost(v: FormValues, ctx: CheckContext<DhcpContext>, nets: Subnet[]): Record<string, string> {
	const errors: Record<string, string> = {};
	const mine = macs(v), mineD = duids(v);
	const others = ctx.rows.filter((o, j) => j !== ctx.index && leasesShare(v, o));
	const subnetOf = (h: FormValues) => { const a = text(h.ip); return isIPv4(a) ? nets.find(n => inSubnet(n, a)) : undefined; };
	if (!mine.length && !mineD.length && !text(v.name)) errors.mac = 'none';
	const apart = (o: FormValues) => !!subnetOf(v) && !!subnetOf(o) && subnetOf(v) !== subnetOf(o);
	const taken = mine.find(m => others.some(o => !apart(o) && macs(o).includes(m)));
	if (taken) errors.mac = taken;
	const takenD = mineD.find(d => others.some(o => duids(o).includes(d)));
	if (takenD) errors.duid = takenD;
	const ip = text(v.ip);
	if (isIPv4(ip)) {
		if (others.some(o => text(o.ip) === ip)) errors.ip = ip;
		else if (nets.length && !nets.some(n => inSubnet(n, ip))) errors.ip = 'outside';
	}
	return errors;
}
const scanName = (v: FormValues, ctx: CheckContext<DhcpContext>) => {
	const name = text(v.name).toLowerCase();
	if (!name || (ctx.changed && !('name' in ctx.changed))) return {};
	return ctx.rows.some((o, j) => j !== ctx.index && text(o.name).toLowerCase() === name) ? { name: 'twice' } : {};
};

test('static leases: duplicate MACs, DUIDs, addresses and names found as a scan of every row finds them', () => {
	const hosts = dhcpSettings.sections[DHCP.hosts];
	const context: DhcpContext = { subnets: { lan: parseSubnet('192.168.1.1/24')!, guest: parseSubnet('10.0.5.1/24')! } };
	const servers: RowRef[] = [{ key: 'lan', name: 'lan', values: { interface: 'lan' } }, { key: 'guest', name: 'guest', values: { interface: 'guest' } }];
	const rows: FormValues[] = [
		{ name: 'Printer', mac: ['AA:BB:CC:00:00:10'], ip: '192.168.1.10' },
		// the same MAC in another case, and twice in one row
		{ name: 'printer', mac: ['aa:bb:cc:00:00:10', 'AA:BB:CC:00:00:11', 'aa:bb:cc:00:00:11'], ip: '192.168.1.11' },
		// the same MAC in another subnet (apart), and with no address (not apart)
		{ name: 'guest-printer', mac: 'aa:bb:cc:00:00:10', ip: '10.0.5.10' },
		{ mac: ['aa:bb:cc:00:00:11'], ip: '' },
		// another instance: shares only with rows of no instance
		{ name: 'other', mac: ['aa:bb:cc:00:00:10'], ip: '192.168.1.10', instance: 'second' },
		// tags: only with rows of the same tags, or of none
		{ mac: ['aa:bb:cc:00:00:20'], match_tag: ['lan', 'pxe'], ip: '192.168.1.20' },
		{ mac: ['aa:bb:cc:00:00:20'], match_tag: ['pxe', 'lan'], ip: '192.168.1.20' },
		{ mac: ['aa:bb:cc:00:00:20'], match_tag: ['guest'], ip: '192.168.1.21' },
		// DUIDs in either case, with an IAID that isn't the same DUID
		{ duid: ['000100012C4F7A1B3C22FB112233'] },
		{ duid: ['000100012c4f7a1b3c22fb112233', '000100012c4f7a1b3c22fb112233%1'] },
		{ duid: ['000100012c4f7a1b3c22fb112233%1'], ip: 'ignore' },
		{ ip: 'ignore' },
		{ name: 'away', ip: '172.16.0.1' },
		{},
		{ name: ' Printer ' },
	];
	const section = (id: string) => (id === 'servers' ? servers : []);
	const found = new Set<string>();
	for (const frozen of [false, true]) {
		const list = frozen ? Object.freeze([...rows]) as FormValues[] : rows;
		rows.forEach((v, index) => {
			for (const changed of [undefined, { name: v.name ?? '' }, { ip: '' }] as (FormValues | undefined)[]) {
				const ctx: CheckContext<DhcpContext> = { rows: list, index, section, context, changed };
				const nets = [context.subnets.lan, context.subnets.guest];
				const got = hosts.check!(v, ctx), want = scanHost(v, ctx, nets);
				for (const [o, why] of Object.entries(want)) found.add(`${o}:${why}`);
				assert.deepEqual(Object.keys(got), Object.keys(want), `row ${index}`);
				for (const [o, why] of Object.entries(want)) assert.ok(why === 'none' || why === 'outside' || got[o].includes(why), `row ${index} ${o}: ${got[o]} for ${why}`);
				assert.deepEqual(Object.keys(hosts.hint!(v, ctx)), Object.keys(scanName(v, ctx)), `row ${index} name`);
			}
		});
	}
	// (the rows above have each case)
	assert.deepEqual([...found].sort(), ['duid:000100012c4f7a1b3c22fb112233', 'duid:000100012c4f7a1b3c22fb112233%1', 'ip:192.168.1.10', 'ip:192.168.1.20', 'ip:outside',
		'mac:aa:bb:cc:00:00:10', 'mac:aa:bb:cc:00:00:11', 'mac:aa:bb:cc:00:00:20', 'mac:none']);
});

test('checkForm: every row\'s check gets the same rows, frozen, as edited without removed ones', () => {
	const seen: { rows: FormValues[]; index: number }[] = [];
	const def = {
		config: 'x',
		sections: [{ title: 'T', type: 't', rowTitle: () => '', fields: [{ option: 'a', label: 'A', type: 'text' as const }],
			check: (_: FormValues, ctx: CheckContext) => (seen.push({ rows: ctx.rows, index: ctx.index }), {}) }],
	};
	const row = (name: string, a: string) => ({ name, values: { a }, raw: { name, type: 't', anonymous: true, options: { a } } });
	const loaded: LoadedSection[] = [{ rows: [row('s1', '1'), row('s2', '2'), row('s3', '3')] }];
	const edited = editRows(loaded);
	edited[0] = edited[0].map((r, j) => (j === 1 ? { ...r, removed: true } : { ...r, values: { a: `${r.values.a}!` } }));
	checkForm(def, loaded, edited);
	assert.deepEqual(seen.map(s => s.index), [0, 1]);
	assert.equal(seen[0].rows, seen[1].rows);
	assert.ok(Object.isFrozen(seen[0].rows));
	assert.deepEqual(seen[0].rows, [{ a: '1!' }, { a: '3!' }]);
});
