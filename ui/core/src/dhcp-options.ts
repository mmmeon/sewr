// dnsmasq's DHCPv4 options (dhcp-common.c's opttab, 2.93; `dnsmasq --help
// dhcp` lists the names): what dhcp_option and dhcp_option_force are
// checked against, as dnsmasq's parse_dhcp_opt (option.c) reads them. A
// module of its own: the DHCP page's alone, out of the first load.

import type { Validator } from './form.ts';
import { isIPv4 } from './ip.ts';
import { t } from './i18n.ts';

// the names option:NAME takes (dnsmasq sets the others itself), by number
const NAMES = 'netmask 1,time-offset 2,router 3,dns-server 6,log-server 7,lpr-server 9,boot-file-size 13,domain-name 15,swap-server 16,root-path 17,'
	+ 'extension-path 18,ip-forward-enable 19,non-local-source-routing 20,policy-filter 21,max-datagram-reassembly 22,default-ttl 23,mtu 26,'
	+ 'all-subnets-local 27,router-discovery 31,router-solicitation 32,static-route 33,trailer-encapsulation 34,arp-timeout 35,ethernet-encap 36,'
	+ 'tcp-ttl 37,tcp-keepalive 38,nis-domain 40,nis-server 41,ntp-server 42,netbios-ns 44,netbios-dd 45,netbios-nodetype 46,netbios-scope 47,'
	+ 'x-windows-fs 48,x-windows-dm 49,T1 58,T2 59,vendor-class 60,nis+-domain 64,nis+-server 65,tftp-server 66,bootfile-name 67,mobile-ip-home 68,'
	+ 'smtp-server 69,pop3-server 70,nntp-server 71,irc-server 74,user-class 77,rapid-commit 80,last-transaction 91,associated-ip 92,client-arch 93,'
	+ 'client-interface-id 94,client-machine-id 97,posix-timezone 100,tzdb-timezone 101,ipv6-only 108,captive-portal 114,domain-search 119,'
	+ 'sip-server 120,classless-static-route 121,vendor-id-encap 125,tftp-server-address 150,server-ip-address 255';

// the options whose values are IPv4 addresses (OT_ADDR_LIST), by number
// too: dnsmasq won't start with anything else there
export const ADDRESS_OPTIONS = new Set([1, 3, 6, 7, 9, 16, 21, 28, 32, 33, 41, 42, 44, 45, 48, 49, 50, 54, 65, 68, 69, 70, 71, 74, 92, 150, 255]);

let names: Map<string, number> | undefined;

// an option's number by its name (any case, as dnsmasq's strcasecmp);
// undefined for one option:NAME doesn't take
export function dhcpOptionNumber(name: string): number | undefined {
	names ??= new Map(NAMES.split(',').map(e => {
		const [n, num] = e.split(' ');
		return [n.toLowerCase(), Number(num)];
	}));
	return names.get(name.toLowerCase());
}

// dnsmasq's dhcp-option as parse_dhcp_opt (option.c) reads it, after the
// interface's tag the init script puts first: tags (tag:, set:, net: or a
// bare word), encap:, vi-encap: or vendor:, then the option (a number or
// option:NAME from dhcp-options.ts), then its values, IPv4 addresses
// where the option takes them. What dnsmasq can't read stops it: DNS and
// DHCP down on every network, after the apply's rollback has passed.
// option6: is refused: OpenWrt's dnsmasq has no DHCPv6 (only dnsmasq-full,
// which the page can't tell apart), and without it the word is a tag that
// leaves no option; odhcpd serves DHCPv6 (the IPv6 settings below).
export const dhcpOption: Validator = s => {
	const parts = s.split(',').map(p => p.trim());
	let vendor = false, encap = false, opt: number | undefined, named = false, i = 0;
	for (; i < parts.length && opt === undefined; i++) {
		const p = parts[i];
		if (/^\d+$/.test(p)) {
			opt = Number(p);
			if (opt < 1 || opt > 254) return t('sewr.core.dhcp.option_1_to_254', 'Not an option: a number from 1 to 254, or option:name');
		} else if (p.startsWith('option:')) {
			opt = dhcpOptionNumber(p.slice(7));
			named = true;
			if (opt === undefined) return t('sewr.core.dhcp.option_unknown', 'Not an option dnsmasq knows: {name} (e.g. option:dns-server, option:router or option:ntp-server)', { name: p.slice(7) });
		} else if (p.startsWith('option6:')) return t('sewr.core.dhcp.option6_refused', 'OpenWrt\'s dnsmasq has no DHCPv6 and won\'t start with an option6: option. DHCPv6 is odhcpd\'s: see the IPv6 settings below');
		else if ((p.startsWith('vendor:') && encap) || (p.startsWith('encap:') && vendor)) return t('sewr.core.dhcp.vendor_or_encap', 'vendor: or encap:, not both');
		else if (p.startsWith('vendor:')) vendor = true;
		else if (p.startsWith('encap:')) encap = true;
		// (else a tag, or vi-encap:)
	}
	if (opt === undefined) return t('sewr.core.dhcp.not_a_dhcp_option', 'Not a DHCP option: a number or option:name, then its values (e.g. 6,192.168.1.53 or option:dns-server,192.168.1.53)');
	const values = parts.slice(i);
	if (!values.length) return undefined;
	// a number's values inside vendor or encapsulated options aren't typed
	const vi = parts.slice(0, i).some(p => p.startsWith('vi-encap:'));
	if (ADDRESS_OPTIONS.has(opt) && (named || !(vendor || encap || vi))) {
		const wrong = values.find(v => {
			const [a, len, more] = v.split('/');
			return !isIPv4(a) || more !== undefined || (len !== undefined && !/^\d{1,2}$/.test(len));
		});
		if (wrong !== undefined) return t('sewr.core.dhcp.option_takes_addresses', 'Not an IPv4 address: “{value}”. This option takes addresses (e.g. 192.168.1.53, or 0.0.0.0 for the router)', { value: wrong });
		return values.length * 4 > 255 ? t('sewr.core.dhcp.option_too_long', 'Too long: an option has at most 255 bytes') : undefined;
	}
	return new TextEncoder().encode(values.join(',')).length > 255 ? t('sewr.core.dhcp.option_too_long', 'Too long: an option has at most 255 bytes') : undefined;
};
