import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dhcpApplyNote, type NetworkSite } from '../src/apply-notes.ts';
import type { UciChanges, UciSection } from '../src/client.ts';
import { WEB_CLIENT } from '../src/views/common.ts';

const sec = (name: string, extra: Record<string, string>): UciSection =>
	({ '.anonymous': false, '.type': 'dhcp', '.name': name, interface: name, ...extra }) as UciSection;
const committed = {
	lan: sec('lan', { dhcpv4: 'server', dhcpv6: 'server', ra: 'server' }),
	wan: sec('wan', { ignore: '1' }),
	odhcpd: { '.anonymous': false, '.type': 'odhcpd', '.name': 'odhcpd', maindhcp: '0' } as UciSection,
	vpn: sec('vpn', { dhcpv4: 'disabled', dhcpv6: 'disabled', ra: 'disabled' }),
};

// the site with the staged dhcp config made from the committed one by `edit`
function site(via: string | undefined, edit: (c: Record<string, UciSection>) => void): NetworkSite {
	const staged = structuredClone(committed) as Record<string, UciSection>;
	edit(staged);
	return { host: '192.168.1.1', ...(via ? { via } : {}), preflight: { committed: { dhcp: committed }, staged: { dhcp: staged }, changes: {} } } as NetworkSite;
}
const note = (changes: UciChanges, s: NetworkSite) => dhcpApplyNote(changes, s, WEB_CLIENT);

test('removing the stock wan server (ignore 1) is not warned, via wan or by default', () => {
	const changes: UciChanges = { dhcp: [['remove', 'wan']] };
	assert.equal(note(changes, site('wan', c => { delete c.wan; })), undefined);
	assert.equal(note({ dhcp: [['remove', 'vpn']] }, site('vpn', c => { delete c.vpn; })), undefined);
});

test('removing lan\'s server warns, with lan the default and the interface when known', () => {
	const unknown = note({ dhcp: [['remove', 'lan']] }, site(undefined, c => { delete c.lan; }))!;
	assert.ok(unknown.warn);
	assert.match(unknown.text, /remove the DHCP server of lan/);
	assert.match(note({ dhcp: [['remove', 'lan']] }, site('lan', c => { delete c.lan; }))!.text, /reaches the router through/);
});

test('setting ignore 1 on lan\'s server warns as a switch off', () => {
	const n = note({ dhcp: [['set', 'lan', 'ignore', '1']] }, site('lan', c => { c.lan = { ...c.lan, ignore: '1' }; }))!;
	assert.ok(n.warn);
	assert.match(n.text, /turn off the DHCP server of lan/);
});

test('disabling dhcpv4, dhcpv6 and ra on lan warns of both; dhcpv4 and dhcpv6 alone only of IPv4', () => {
	const off = { dhcpv4: 'disabled', dhcpv6: 'disabled', ra: 'disabled' };
	const n = note({ dhcp: [['set', 'lan', 'dhcpv4', 'disabled']] }, site(undefined, c => { c.lan = { ...c.lan, ...off }; }))!;
	assert.ok(n.warn);
	assert.match(n.text, /turn off the DHCP server of lan/);
	assert.match(n.text, /lose IPv6 at once and IPv4/);
	const v4 = note({ dhcp: [] }, site('lan', c => { c.lan = { ...c.lan, dhcpv4: 'disabled', dhcpv6: 'disabled' }; }))!;
	assert.match(v4.text, /lose IPv4 as their leases run out/);
	assert.doesNotMatch(v4.text, /IPv6/);
});

test('ignore 1 with ra server stops IPv4 only: odhcpd keeps serving IPv6', () => {
	const n = note({ dhcp: [['set', 'lan', 'ignore', '1']] }, site('lan', c => { c.lan = { ...c.lan, ignore: '1' }; }))!;
	assert.match(n.text, /lose IPv4 as their leases run out/);
	assert.doesNotMatch(n.text, /IPv6/);
});

test('ra and dhcpv6 off while IPv4 stays warns of IPv6 only; unset ra and dhcpv6 serve no IPv6', () => {
	const n = note({ dhcp: [] }, site('lan', c => { c.lan = { ...c.lan, ra: 'disabled', dhcpv6: 'disabled' }; }))!;
	assert.match(n.text, /lose IPv6 at once\./);
	assert.doesNotMatch(n.text, /IPv4/);
	const bare = { ...committed, lan: sec('lan', { dhcpv4: 'server' }) };
	const s = { host: 'h', via: 'lan', preflight: { committed: { dhcp: bare }, staged: { dhcp: { ...bare, lan: { ...bare.lan, ignore: '1' } } }, changes: {} } } as NetworkSite;
	assert.match(note({ dhcp: [] }, s)!.text, /lose IPv4 as their leases run out/);
	assert.doesNotMatch(note({ dhcp: [] }, s)!.text, /IPv6/);
});

test('removing a server that served only IPv6 warns of IPv6 only', () => {
	const c = { ...committed, lan: sec('lan', { dhcpv4: 'disabled', ra: 'server' }) };
	const { lan: _, ...rest } = c;
	const s = { host: 'h', via: 'lan', preflight: { committed: { dhcp: c }, staged: { dhcp: rest }, changes: {} } } as NetworkSite;
	const n = note({ dhcp: [['remove', 'lan']] }, s)!;
	assert.match(n.text, /lose IPv6 at once\./);
	assert.doesNotMatch(n.text, /IPv4/);
});

test('with odhcpd the main DHCPv4 server, ignore does not stop IPv4 and dhcpv4 does', () => {
	const main = (staged: Record<string, string>): NetworkSite => {
		const c = structuredClone(committed) as Record<string, UciSection>;
		c.odhcpd = { ...c.odhcpd, maindhcp: '1' };
		const st = structuredClone(c);
		st.lan = { ...st.lan, ...staged };
		return { host: 'h', via: 'lan', preflight: { committed: { dhcp: c }, staged: { dhcp: st }, changes: {} } } as NetworkSite;
	};
	assert.equal(note({ dhcp: [] }, main({ ignore: '1' })), undefined);
	const n = note({ dhcp: [] }, main({ dhcpv4: 'disabled' }))!;
	assert.match(n.text, /lose IPv4 as their leases run out/);
	assert.doesNotMatch(n.text, /IPv6/);
});

test('reaching the router through a wireguard interface: lan\'s server is not the one', () => {
	assert.equal(note({ dhcp: [['remove', 'lan']] }, site('wg0', c => { delete c.lan; })), undefined);
	assert.equal(note({ dhcp: [['set', 'lan', 'ignore', '1']] }, site('wg0', c => { c.lan = { ...c.lan, ignore: '1' }; })), undefined);
});
