// fw4's chains and include positions (/usr/share/firewall4/templates/
// ruleset.uc, fw4.uc's parse_includeposition, OpenWrt 25.12): where an
// include section's file goes. Its own module: the Firewall page and the
// checks before applying (preflight.ts) both use it.

// fw4's include positions by its other names (any start of a word reads
// as the position it starts: these are LuCI's and fw4's README's; post-
// pend is append)
export const POSITION_ALIASES: Record<string, string> = Object.fromEntries(['ruleset', 'table', 'chain'].flatMap(w => [
	[`${w}-pre`, `${w}-prepend`], [`${w}-post`, `${w}-append`], [`${w}-postpend`, `${w}-append`]]));

// a position as fw4 reads it (unset: table-append)
export const includePosition = (p: string) => POSITION_ALIASES[p] ?? (p || 'table-append');

// fw4's chains an include can go into, with the zones' (as edited): the
// base chains, and per zone its input, output and forward chains, its
// DNAT chain (only while it has a port forward) and SNAT chain (only
// while it masquerades or has a NAT rule); chain-prepend doesn't go into
// raw_prerouting (fw4's ruleset has no place for it)
const BASE_CHAINS = ['input', 'forward', 'output', 'dstnat', 'srcnat', 'raw_prerouting', 'raw_output', 'mangle_prerouting', 'mangle_postrouting', 'mangle_input',
	'mangle_output', 'mangle_forward'];
const ZONE_CHAINS = ['input', 'output', 'forward', 'dstnat', 'srcnat'];
export function includeChains(zones: string[], position = 'chain-append'): string[] {
	return [...BASE_CHAINS.filter(c => position !== 'chain-prepend' || c !== 'raw_prerouting'), ...zones.flatMap(z => ZONE_CHAINS.map(c => `${c}_${z}`))];
}

// the zone whose chain a chain is (input_lan: lan; [prefix, zone])
export function chainZone(chain: string): [string, string] | undefined {
	const m = chain.match(/^(input|output|forward|dstnat|srcnat)_(.+)$/);
	return m ? [m[1], m[2]] : undefined;
}

// fw4's include positions, in the order the page offers them
export const INCLUDE_POSITIONS = ['ruleset-prepend', 'ruleset-append', 'table-prepend', 'table-append', 'chain-prepend', 'chain-append'] as const;

// a file fw4 includes whatever the config (its ruleset template's
// /etc/nftables.d/*.nft: no dotfiles, nothing below), as the router's
// sewr-firewall reads them
export const inNftablesD = (path: string) => /^\/etc\/nftables\.d\/[^/.][^/]*\.nft$/.test(path);
