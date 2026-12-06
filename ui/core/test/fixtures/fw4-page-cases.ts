// Firewall configs made by the Firewall page itself: its form (FormState
// on firewallSettings) against the fake router, saved, and read back as
// staged. preflight.test.ts checks what preflight says of each, and
// preflight-fw4.sh checks it against fw4: so that the forms preflight takes
// as the page's are the ones the page writes.
import { Changes } from '../../src/changes.ts';
import { Uci, type UciSection } from '../../src/client.ts';
import { FIREWALL, firewallSettings } from '../../src/firewall.ts';
import { FormState } from '../../src/form-state.ts';
import { type Section, uciRouter } from '../router.ts';
import { FW4_NETWORK, FW4_ZONES, type Fw4Case, type Sec } from './fw4-cases.ts';

const { zones: ZONES, forwards: FORWARDS } = FIREWALL;
const asSection = ([t, n, o = {}]: Sec): Section => ({ '.anonymous': /^cfg[0-9a-f]{6}$/.test(n), '.type': t, '.name': n, ...o });

type Form = FormState<any>;
// a forward the page adds: the values it's given, then each change
async function forward(form: Form, values: Record<string, string>) {
	const row = form.add(FORWARDS);
	for (const [o, v] of Object.entries(values)) form.change(FORWARDS, o, v, row);
}

interface PageCase {
	name: string;
	edit: (form: Form) => Promise<void>;
	conflicts: [string, string][]; // by the forwards' names (the page's name field)
}

const two = (a: Record<string, string>, b: Record<string, string> = {}) => async (form: Form) => {
	await forward(form, { name: 'A', src_dport: '8080', dest_ip: '192.168.1.20', ...a });
	await forward(form, { name: 'B', src_dport: '8080', dest_ip: '192.168.1.21', ...b });
};

const CASES: PageCase[] = [
	{ name: 'page: two forwards of 8080', edit: two({}), conflicts: [['A', 'B']] },
	{ name: 'page: TCP and UDP', edit: two({ proto: 'tcp' }, { proto: 'udp' }), conflicts: [] },
	{ name: 'page: TCP and both', edit: two({ proto: 'tcp' }), conflicts: [['A', 'B']] },
	{ name: 'page: port ranges', edit: two({ src_dport: '8000-8010', dest_port: '9000-9010' }, { src_dport: '8005' }), conflicts: [['A', 'B']] },
	{ name: 'page: IPv4 and IPv6 addresses', edit: two({}, { dest_ip: 'fd00::21' }), conflicts: [] },
	{ name: 'page: no internal address on either', edit: two({ dest_ip: '' }, { dest_ip: '' }), conflicts: [['A', 'B']] },
	{ name: 'page: where the address is (no dest zone)', edit: two({ dest: '' }, { dest: '' }), conflicts: [['A', 'B']] },
	{ name: 'page: reflection off on one', edit: two({ reflection: '0' }), conflicts: [['A', 'B']] },
	{ name: 'page: one off', edit: two({ enabled: '0' }), conflicts: [] },
	{ name: 'page: a negated port', edit: two({ src_dport: '!8080' }), conflicts: [] },
	{ name: 'page: a rate limit on the first', edit: two({ limit: '10/minute', limit_burst: '5' }), conflicts: [] },
	{ name: 'page: week days on both', edit: two({ weekdays: 'Mon Tue' }, { weekdays: 'Mon Tue' }), conflicts: [] },
	// logging and counting change no verdict: compared; source matches aren't
	{ name: 'page: logged with a limit, not counted', edit: two({ log: '1', log_limit: '10/minute', counter: '0' }), conflicts: [['A', 'B']] },
	{ name: 'page: a source MAC on the first', edit: two({ src_mac: '00:00:5e:00:53:09' }), conflicts: [] },
	{ name: 'page: a source address on both', edit: two({ src_ip: '198.51.100.0/24' }, { src_ip: '198.51.100.0/24' }), conflicts: [] },
	{
		name: 'page: zone wan logging, IPv6 masquerading too',
		edit: async form => {
			const w = form.state.sections[ZONES].rows.findIndex(r => r.values.name === 'wan');
			form.change(ZONES, 'log', '1', w);
			form.change(ZONES, 'log_limit', '10/minute', w);
			form.change(ZONES, 'masq6', '1', w);
			await two({})(form);
		},
		// (masq6 isn't read: zone wan unknown, its forwards not compared)
		conflicts: [],
	},
	{
		name: 'page: a new zone and forwards from it',
		edit: async form => {
			const z = form.add(ZONES);
			form.change(ZONES, 'name', 'iot', z);
			form.change(ZONES, 'network', ['lan'], z);
			await two({ src: 'iot' }, { src: 'iot' })(form);
		},
		conflicts: [['A', 'B']],
	},
];

// Each case's firewall config as the page saved it, its conflicts by the
// forwards' sections.
export async function pageCases(): Promise<Fw4Case[]> {
	const out: Fw4Case[] = [];
	for (const c of CASES) {
		const r = uciRouter(Date.now, { network: FW4_NETWORK.map(asSection), firewall: FW4_ZONES.map(asSection) });
		const uci = new Uci(r.ubus);
		const form = new FormState(uci, firewallSettings, { changes: new Changes(uci) });
		await form.load();
		await c.edit(form);
		if (!await form.save()) throw new Error(`${c.name}: the page didn't save: ${JSON.stringify(form.state.sections.map(s => s.rows.map(x => x.errors)))}`);
		const values = (await uci.ubus.call<{ values: Record<string, UciSection> }>('uci', 'get', { config: 'firewall' })).values;
		const firewall = Object.values(values).sort((a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0))
			.map((s): Sec => [s['.type'], s['.name'], Object.fromEntries(Object.entries(s).filter(([k]) => !k.startsWith('.'))) as Sec[2]]);
		const section = (name: string) => firewall.find(([t, , o]) => t === 'redirect' && o?.name === name)![1];
		out.push({ name: c.name, firewall, conflicts: c.conflicts.map(([a, b]) => [section(a), section(b)]) });
	}
	return out;
}
