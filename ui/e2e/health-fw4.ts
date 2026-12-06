// Checks the Health page's firewall claims (core/src/health-checks.ts'
// firewallClaims) against fw4 itself, in the dev container: each config
// of core/test/fixtures/health-fw4-cases.ts goes into a directory of its
// own there (/etc/config isn't touched), fw4's own parser reads its
// firewall config with the container's running network state, and:
//   - a zone the page says takes every connection from the internet side
//     (wan-input) is one fw4 keeps with input accept and masquerading;
//   - for a rule the page says opens a port to such a zone (wan-open):
//     fw4 has a rule of it in the zone's input chain (or the input chain,
//     from any zone), accepting TCP to that port and matching nothing
//     else, and nothing fw4 checks before it rejects or drops TCP to the
//     port, nor does a port forward from the zone take it;
//   - for a guest zone (guest-input): fw4 keeps it with input accept, not
//     masquerading, and its DHCP (UDP 67) and DNS (UDP and TCP 53) rules
//     are accepted that way too;
//   - the findings the page has are the ones the case expects.
// A case where fw4 disagrees fails. Run by packages/sewr/tests/preflight-fw4.sh.
//
//   ROUTER_SH='podman exec -i sewr-dev sh -c' node ui/e2e/health-fw4.ts
import { execFileSync } from 'node:child_process';
import { routerShell, shellGate } from './gate.ts';
import { HEALTH_FW4_CASES } from '../core/test/fixtures/health-fw4-cases.ts';
import { firewallClaims, healthFindings } from '../core/src/health-checks.ts';
import type { UciSection } from '../core/src/client.ts';

const sh = routerShell();
const refused = shellGate(sh);
if (refused) {
	console.error(`health-fw4: ${refused}`);
	process.exit(2);
}
const run = (cmd: string, input?: string) => execFileSync(sh[0], [...sh.slice(1), cmd], { encoding: 'utf8', input, timeout: 60_000, stdio: ['pipe', 'pipe', 'pipe'] });

const DIR = '/tmp/sewr-health-fw4';

// fw4's parser on a config directory: its zones and the rules and port
// forwards it keeps, in its order
const HARNESS = `
let uci = require("uci"), fw = require("fw4");
let dir = ARGV[0];
fw.state = fw.read_ubus();
fw.kernel = fw.read_kernel_version();
fw.cursor = uci.cursor(dir, dir + "/.save");
fw.cursor.load("firewall");
fw.cursor.load("/usr/share/firewall4/helpers");
fw.cursor.foreach("helpers", "helper", h => fw.parse_helper(h));
fw.cursor.foreach("firewall", "defaults", d => fw.parse_defaults(d));
if (!fw.state.defaults) fw.parse_defaults({});
fw.cursor.foreach("firewall", "ipset", s => fw.parse_ipset(s));
fw.cursor.foreach("firewall", "zone", z => fw.parse_zone(z));
fw.cursor.foreach("firewall", "rule", r => fw.parse_rule(r));
fw.cursor.foreach("firewall", "redirect", r => fw.parse_redirect(r));
let proto = p => p?.any ? "any" : p?.name;
let rest = r => [ r.saddrs_pos, r.saddrs_neg, r.daddrs_pos, r.daddrs_neg, r.sports_pos, r.sports_neg, r.smacs_pos, r.smacs_neg, r.ipset, r.mark,
	r.helper, r.start_date, r.stop_date, r.start_time, r.stop_time, r.weekdays, r.limit, r.icmp_types, r.icmp_codes ];
printf("%J\\n", {
	zones: map(fw.state.zones || [], z => ({ name: z.name, input: z.input, masq: !!z.masq })),
	rules: map(fw.state.rules || [], r => ({ name: r.name, chain: r.chain, target: r.target, family: r.family, proto: proto(r.proto),
		dports: r.dports_pos, dports_neg: r.dports_neg, rest: rest(r) })),
	redirects: map(fw.state.redirects || [], r => ({ name: r.name, chain: r.chain, target: r.target, proto: proto(r.proto), dports: r.dports_pos }))
});
`;

const quote = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
const uciText = (c: Record<string, UciSection>) => Object.values(c).sort((a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0)).map(s => [`config ${s['.type']} ${quote(s['.name'])}`,
	...Object.entries(s).filter(([k]) => !k.startsWith('.')).flatMap(([k, v]) => (Array.isArray(v) ? v.map(x => `\tlist ${k} ${quote(x)}`) : [`\toption ${k} ${quote(v as string)}`]))].join('\n')).join('\n\n') + '\n';

interface Rule { name: string; chain: string; target: string; family: number; proto?: string; dports?: string[] | null; dports_neg?: string[] | null; rest: unknown[] }
interface Fw4 { zones: { name: string; input: string; masq: boolean }[]; rules: Rule[]; redirects: { name: string; chain: string; target: string; proto?: string; dports?: string[] | null }[] }

const covers = (dports: string[] | null | undefined, p: number) => !dports?.length || dports.some(x => {
	const [a, b = a] = x.split('-').map(Number);
	return a <= p && p <= b;
});
const nothingElse = (r: Rule) => r.rest.every(x => x == null || (Array.isArray(x) && !x.length) || x === false);
const takes = (r: { proto?: string; dports?: string[] | null; dports_neg?: string[] | null }, proto: string, p: number) =>
	(r.proto === 'any' || r.proto === proto) && covers(r.proto === 'any' ? null : r.dports, p);

// what fw4 does with proto traffic to port p from zone z by the rule named
// name (a zone's rule, or any's: input): problems, if any
function check(fw4: Fw4, name: string, chain: string, z: string, proto: string, p: number): string[] {
	const own = fw4.rules.filter(r => r.name === name && r.chain === chain);
	const out: string[] = [];
	if (!own.some(r => r.target === 'accept' && takes(r, proto, p) && !r.dports_neg?.length && nothingElse(r)))
		out.push(`${name}: fw4 has no rule of it in ${chain} accepting ${proto} ${p} and nothing else`);
	// what fw4 checks first: the input chain's rules, then the zone's before it
	const first = fw4.rules.indexOf(own[0]);
	const before = fw4.rules.filter((r, i) => (r.chain === 'input' && (chain !== 'input' || i < first)) || (r.chain === `input_${z}` && chain === r.chain && i < first));
	for (const r of before) if (r.target !== 'accept' && takes(r, proto, p)) out.push(`${name}: fw4 ${r.target}s ${proto} ${p} first (${r.name})`);
	for (const f of fw4.redirects) if (f.chain === `dstnat_${z}` && takes(f, proto, p)) out.push(`${name}: fw4's port forward ${f.name} takes ${proto} ${p} first`);
	return out;
}

run(`rm -rf ${DIR}; mkdir -p ${DIR}`);
run(`cat > ${DIR}/harness.uc`, HARNESS);
let fails = 0;
const parse = (dir: string, firewall: Record<string, UciSection>): Fw4 => {
	run(`mkdir -p ${dir}/.save; cat > ${dir}/firewall`, uciText(firewall));
	return JSON.parse(run(`cd ${dir} && ucode ${DIR}/harness.uc ${dir} 2>/dev/null`)) as Fw4;
};
try {
	HEALTH_FW4_CASES.forEach((c, i) => {
		const fw4 = parse(`${DIR}/${i}`, c.configs.firewall!);
		const claims = firewallClaims(c.configs);
		const problems: string[] = [];
		const zone = (z: UciSection) => fw4.zones.find(x => x.name === z.name);
		for (const z of claims.wanInput) {
			const f = zone(z);
			if (f?.input !== 'accept' || !f.masq) problems.push(`zone ${z.name}: fw4 has ${f ? `input ${f.input}, masq ${f.masq}` : 'no such zone'}`);
		}
		for (const o of claims.open) {
			const z = o.zone.name as string, any = o.rule.src === '*';
			if (!zone(o.zone)?.masq) problems.push(`zone ${z}: fw4 doesn't masquerade it`);
			for (const { port: p } of o.ports) problems.push(...check(fw4, o.rule.name as string, any ? 'input' : `input_${z}`, z, 'tcp', p));
		}
		for (const g of claims.guest) {
			const z = g.zone.name as string, f = zone(g.zone);
			if (f?.input !== 'accept' || f.masq) problems.push(`zone ${z}: fw4 has ${f ? `input ${f.input}, masq ${f.masq}` : 'no such zone'}`);
			const kept = [[g.dhcp, 'udp', 67], [g.udp, 'udp', 53], [g.tcp, 'tcp', 53]] as const;
			for (const [r, proto, p] of kept) problems.push(...check(fw4, r.name as string, `input_${z}`, z, proto, p));
		}
		const ids = healthFindings({ configs: c.configs }).filter(f => /^(wan|guest)-/.test(f.id)).map(f => f.id);
		if (JSON.stringify(ids) !== JSON.stringify(c.ids)) problems.push(`the page's ${JSON.stringify(ids)}, the case's ${JSON.stringify(c.ids)}`);
		if (problems.length) {
			fails++;
			console.log(`FAIL ${c.name}\n${problems.map(x => `     ${x}`).join('\n')}`);
		} else console.log(`ok   ${c.name} (fw4: ${fw4.zones.length} zones, ${fw4.rules.length} rules; the page: ${ids.length} findings)`);
	});
} finally {
	run(`rm -rf ${DIR}`);
}
console.log(fails ? `${fails} cases failed` : 'all cases agree with fw4');
process.exit(fails ? 1 : 0);
