// Checks preflight's zone and port forward checks against fw4 itself, in
// the dev container: each config of core/test/fixtures/fw4-cases.ts, and
// each the Firewall page writes (fw4-page-cases.ts), goes into a directory
// of its own there (/etc/config isn't touched), fw4's own parser (its
// ucode module, its helpers loaded as fw4's load() does) reads it with the
// container's running network state, and:
//   - every zone preflight takes as on, fw4 keeps (one preflight has as
//     unknown fw4 may keep or not: preflight misses, never makes up). The
//     other way is a light check only: every zone fw4 keeps is one
//     preflight lists at all, as it lists every zone with a name;
//   - every pair of forwards preflight says conflict, fw4 keeps both of,
//     the first before the second, with a rule of each for the same
//     traffic: the same family (or one for both, 0), protocol, source zone
//     and match (source and external addresses, source port and MAC, set,
//     mark, helper, times), overlapping external ports (a rule without
//     ports fails: preflight compares forwards with an external port only),
//     and no rate limit on the first;
//   - the pairs preflight says are the ones the case expects.
// A case where fw4 disagrees fails. Run by packages/sewr/tests/preflight-fw4.sh.
//
//   ROUTER_SH='podman exec -i sewr-dev sh -c' node ui/e2e/preflight-fw4.ts
import { execFileSync } from 'node:child_process';
import { routerShell, shellGate } from './gate.ts';
import { FW4_CASES, fw4Preflight, type Sec } from '../core/test/fixtures/fw4-cases.ts';
import { pageCases } from '../core/test/fixtures/fw4-page-cases.ts';
import { firewallZoneStates, preflight } from '../core/src/preflight.ts';

const sh = routerShell();
const refused = shellGate(sh);
if (refused) {
	console.error(`preflight-fw4: ${refused}`);
	process.exit(2);
}
const run = (cmd: string, input?: string) => execFileSync(sh[0], [...sh.slice(1), cmd], { encoding: 'utf8', input, timeout: 60_000, stdio: ['pipe', 'pipe', 'pipe'] });

const DIR = '/tmp/sewr-preflight-fw4';

// fw4's parser on a config directory: the zones it keeps, and the rules of
// the forwards (not their reflection rules), in its order
const HARNESS = `
let uci = require("uci"), fw = require("fw4");
let dir = ARGV[0];
fw.state = fw.read_ubus();
fw.kernel = fw.read_kernel_version();
fw.cursor = uci.cursor(dir, dir + "/.save");
fw.cursor.load("firewall");
// the helpers, as fw4's load() reads them
fw.cursor.load("/usr/share/firewall4/helpers");
fw.cursor.foreach("helpers", "helper", h => fw.parse_helper(h));
fw.cursor.foreach("firewall", "defaults", d => fw.parse_defaults(d));
if (!fw.state.defaults) fw.parse_defaults({});
fw.cursor.foreach("firewall", "ipset", s => fw.parse_ipset(s));
fw.cursor.foreach("firewall", "zone", z => fw.parse_zone(z));
fw.cursor.foreach("firewall", "redirect", r => fw.parse_redirect(r));
// what a parsed value matches, not how it was written (val: the text)
function norm(x) {
	if (type(x) == "array") return map(x, norm);
	if (type(x) != "object") return x;
	let o = {};
	for (let k, v in x)
		if (k != "val") o[k] = (k == "days" && type(v) == "array") ? sort([ ...v ]) : norm(v);
	return o;
}
let rules = [];
for (let r in (fw.state.redirects || []))
	if (r.target != "snat" && !match(r.name, / \\(reflection\\)$/))
		push(rules, {
			name: r.name, family: r.family, proto: r.proto?.name, chain: r.chain,
			dports: r.dports_pos, dports_neg: r.dports_neg,
			match: norm([ r.saddrs_pos, r.saddrs_neg, r.saddrs_masked, r.daddrs_pos, r.daddrs_neg, r.daddrs_masked, r.sports_pos, r.sports_neg,
				r.smacs_pos, r.smacs_neg, r.ipset, r.mark, r.helper, r.start_date, r.stop_date, r.start_time, r.stop_time, r.weekdays, r.utc_time ]),
			limit: r.limit
		});
printf("%J\\n", { zones: map(fw.state.zones || [], z => z.name), rules: rules });
`;

// a config in uci's own format
const quote = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
const uciText = (list: Sec[]) => list.map(([t, n, o = {}]) => [`config ${t} ${quote(n)}`,
	...Object.entries(o).filter(([, v]) => v !== null).flatMap(([k, v]) => (Array.isArray(v) ? v.map(x => `\tlist ${k} ${quote(x)}`) : [`\toption ${k} ${quote(v as string)}`]))].join('\n')).join('\n\n') + '\n';

interface Rule { name: string; family: number; proto: string; chain: string; dports?: string[] | null; dports_neg?: string[] | null; match: unknown[]; limit?: unknown }
const range = (p: string) => p.split('-').map(Number) as [number, number?];
// (a rule without ports, fw4's null, isn't one preflight compares: no overlap, the case fails)
const overlap = (a?: string[] | null, b?: string[] | null) => !!a && !!b && a.some(x => b.some(y => {
	const [a1, a2 = a1] = range(x), [b1, b2 = b1] = range(y);
	return a1 <= b2 && b1 <= a2;
}));

run(`rm -rf ${DIR}; mkdir -p ${DIR}`);
run(`cat > ${DIR}/harness.uc`, HARNESS);
let fails = 0;
const cases = [...FW4_CASES, ...await pageCases()];
try {
	cases.forEach((c, i) => {
		const dir = `${DIR}/${i}`;
		run(`mkdir -p ${dir}/.save; cat > ${dir}/firewall`, uciText(c.firewall));
		const fw4 = JSON.parse(run(`cd ${dir} && ucode ${DIR}/harness.uc ${dir} 2>/dev/null`)) as { zones: string[]; rules: Rule[] };
		const p = fw4Preflight(c.firewall);
		const problems: string[] = [];
		const states = firewallZoneStates(p.staged);
		for (const z of states) if (z.state === 'on' && !fw4.zones.includes(z.name)) problems.push(`zone ${z.name}: preflight takes it as on, fw4 leaves it out`);
		for (const z of fw4.zones) if (!states.some(x => x.name === z)) problems.push(`zone ${z}: fw4 keeps it, preflight has it as off or left out`);
		const pairs = preflight(p).filter(f => f.id.startsWith('forward-port:')).map(f => f.id.split(':').slice(1));
		// (fw4 names a forward's rules by its name option, else its section)
		const nameOf = (section: string) => (c.firewall.find(([, n]) => n === section)?.[2]?.name as string | undefined) ?? section;
		for (const [a, b] of pairs) {
			const ra = fw4.rules.filter(r => r.name === nameOf(a)), rb = fw4.rules.filter(r => r.name === nameOf(b));
			if (!ra.length || !rb.length) {
				problems.push(`${a}, ${b}: preflight says they conflict, fw4 leaves out ${[!ra.length ? a : '', !rb.length ? b : ''].filter(Boolean).join(' and ')}`);
				continue;
			}
			const same = ra.some(x => rb.some(y => fw4.rules.indexOf(x) < fw4.rules.indexOf(y) && !x.limit && (x.family === y.family || !x.family || !y.family) && x.proto === y.proto
				&& x.chain === y.chain && JSON.stringify(x.match) === JSON.stringify(y.match) && !x.dports_neg && !y.dports_neg && overlap(x.dports, y.dports)));
			for (const r of [...ra, ...rb]) if (!r.dports) problems.push(`${r.name}: preflight says it conflicts on a port, fw4 has a rule of it for every port`);
			if (!same) problems.push(`${a}, ${b}: preflight says they conflict, fw4 has no rules of them for the same traffic`);
		}
		// what preflight expects of the case (preflight.test.ts checks it too)
		if (JSON.stringify(pairs) !== JSON.stringify(c.conflicts)) problems.push(`preflight's pairs ${JSON.stringify(pairs)}, the case's ${JSON.stringify(c.conflicts)}`);
		if (problems.length) {
			fails++;
			console.log(`FAIL ${c.name}\n${problems.map(x => `     ${x}`).join('\n')}`);
		} else console.log(`ok   ${c.name} (fw4: ${fw4.zones.length} zones, ${fw4.rules.length} rules; preflight: ${pairs.length} conflicts)`);
	});
} finally {
	run(`rm -rf ${DIR}`);
}
console.log(fails ? `${fails} cases failed` : 'all cases agree with fw4');
process.exit(fails ? 1 : 0);
