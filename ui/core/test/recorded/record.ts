// Records what each page's loads get from a router (loads.ts) into
// core/src/demo/recorded.json, for recorded.test.ts and `sewr --demo`
// (core/src/demo):
//
//   node core/test/recorded/record.ts [URL] [--i-know]
//
//   URL       default http://127.0.0.1:8188. Only reads: every load is one
//             a page makes when it opens. Without --i-know only the dev
//             container (localhost, and marked: see e2e/gate.ts).
//   --only PATH  that page's loads alone, put in recorded.json in place of
//             its old ones (the others, and when they were recorded, kept)
//   PASSWORD  root's password (default: empty, as in the dev container)
//
// What would tell whose machine and network it was is replaced by made-up
// values: MAC addresses in every form (and the IPv6 interface ids made
// from them), the LAN's /24 (as dotted and as /proc's little-endian
// hex), the kernel and CPU, memory and disk sizes, the host's LEDs.
// Session ids aren't kept.
//
// Not reproducible by this: the `/dhcp` page's `uci get {config: 'dhcp'}`
// entry in recorded.json is hand-edited (built from the `/interfaces`
// page's dhcp config plus the `printer` host from `/firewall`'s), and so
// are its `uci get` of each section type the page has besides dhcp and
// host (dnsmasq, relay, tag, match, vendorclass, userclass, boot, boot6)
// and of the `odhcpd` section, made from that entry. Recording `/dhcp`
// again (also with --only) replaces them with what the container has; put
// the hand edits back.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { devGate } from '../../../e2e/gate.ts';
import { ip6Num, ip6Str } from '../../src/ip.ts';
import { Ubus } from '../../src/client.ts';
import { type Page, runLoad, loads } from './loads.ts';

// where the recordings live: beside the demo, which the terminal's bundle
// carries
const RECORDED = new URL('../../src/demo/recorded.json', import.meta.url);

const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args.splice(onlyAt, 2)[1] as Page : undefined;
if (onlyAt >= 0 && !(only && only in loads)) throw new Error(`--only: no page ${only}`);
const base = (args.find(a => !a.startsWith('--')) ?? 'http://127.0.0.1:8188').replace(/\/$/, '');

export interface Recorded {
	object: string;
	method: string;
	params: unknown;
	reply: { result?: unknown; error?: unknown };
}

const calls: Recorded[] = [];
const recordingFetch = async (url: string, init: RequestInit) => {
	const res = await fetch(url, init);
	const text = await res.text();
	const body = JSON.parse(init.body as string);
	const req: any[] = Array.isArray(body) ? body : [body];
	const parsed = JSON.parse(text);
	const reply: any[] = Array.isArray(parsed) ? parsed : [parsed];
	for (const r of req) {
		const answer = reply.find(x => x.id === r.id) ?? {};
		const [, object, method, params] = r.params;
		calls.push({ object, method, params, reply: 'error' in answer ? { error: answer.error } : { result: answer.result } });
	}
	return new Response(text, { status: res.status, headers: res.headers });
};

const pages: Record<string, Recorded[]> = {};
const detect: Recorded[] = []; // read only to find the LAN (--only)
// when it's recorded; every load counts from it (and the test replays them
// at this time)
const recordedAt = Date.now();
// nothing is sent to a URL the gate refuses
const gate = await devGate(base, args.includes('--i-know'), async () => {
	const ubus = new Ubus({ url: `${base}/ubus`, fetch: recordingFetch });
	await ubus.login('root', process.env.PASSWORD ?? '');
	return ubus;
});
try {
	if (gate.refuse) {
		console.error(`record: ${gate.refuse}: add --i-know to record from it (it only reads)`);
		process.exitCode = 2;
	} else if (gate.ubus) {
		for (const path of only ? [only] : Object.keys(loads) as Page[]) {
			calls.length = 0;
			await runLoad(path, gate.ubus, { host: new URL(base).hostname, now: () => recordedAt });
			pages[path] = [...calls];
			console.log(`${path}: ${calls.length} calls`);
		}
		// one page alone: the routing page's loads too, only to find the LAN
		// to scrub (not kept)
		if (only) {
			calls.length = 0;
			await runLoad('/routing', gate.ubus, { host: new URL(base).hostname, now: () => recordedAt });
			detect.push(...calls);
		}
	}
} finally {
	await gate.ubus?.logout();
}
if (process.exitCode) process.exit();

// --- made-up values

const MiB = 1024 * 1024;
// the made-up router: 1 GiB of memory, a 128 MiB overlay, half the memory
// for /tmp
let memFactor = 1, diskFactor = 1, tmpFactor = 1;
const info = Object.values(pages).flat().find(c => c.object === 'system' && c.method === 'info');
const real = (info?.reply.result as any[] | undefined)?.[1];
if (real?.memory?.total) memFactor = 1024 * MiB / real.memory.total;
if (real?.root?.total) diskFactor = 128 * 1024 / real.root.total; // KiB
if (real?.tmp?.total) tmpFactor = 512 * 1024 / real.tmp.total;
const scale = (o: Record<string, unknown> | undefined, f: number) =>
	o && Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'number' ? Math.round(v * f) : v]));

// the dev container lists the host's LEDs (its laptop's keyboard, battery
// and radios): only a few keyboard ones are kept, with the triggers any
// router has (not the host's battery and radio ones)
const generic = /^(none|default-on|timer|heartbeat|netdev|oneshot|pattern|activity|panic|cpu|mtd|transient|disk-[a-z]+|kbd-[a-z]+|usb-[a-z]+|usbport)$/;
const trims: Record<string, (r: any) => any> = {
	'system.board': r => ({ ...r, kernel: '6.12.47', system: 'Intel(R) Celeron(R) N5105 @ 2.00GHz' }),
	'system.info': r => ({ ...r, memory: scale(r.memory, memFactor), root: scale(r.root, diskFactor), tmp: scale(r.tmp, tmpFactor) }),
	// /proc/meminfo's kB figures
	'sewr-monitor.stats': r => ({
		...r,
		meminfo: String(r.meminfo ?? '').replace(/^GPU.*\n/gm, '')
			.replace(/^([A-Za-z0-9()_]+:\s+)(\d+)( kB)$/gm, (_, k, n, u) => `${k}${Math.round(Number(n) * memFactor)}${u}`),
	}),
	'sewr-monitor.history': r => ({
		...r,
		samples: (r.samples ?? []).map((s: any) => ({ ...s, memory: Array.isArray(s?.memory) ? s.memory.map((n: number) => Math.round(n * memFactor)) : s?.memory })),
	}),
	'sewr-firmware.upload_info': r => ({ ...r, ...(typeof r.mem_available === 'number' ? { mem_available: Math.round(r.mem_available * memFactor) } : {}) }),
	'sewr-system.leds': r => ({
		...r,
		leds: (r?.leds ?? []).filter((l: any) => /^input\d+::(caps|num)lock$/.test(l.name)).slice(0, 3)
			.map((l: any) => ({ ...l, triggers: Array.isArray(l.triggers) ? l.triggers.filter((t: string) => generic.test(t)) : l.triggers })),
	}),
};
for (const c of Object.values(pages).flat()) {
	const trim = trims[`${c.object}.${c.method}`];
	const r = c.reply.result as unknown[] | undefined;
	if (trim && r?.[0] === 0 && r[1]) c.reply.result = [0, trim(r[1])];
}

let json = JSON.stringify({ source: `sewr dev container, ${new Date().toISOString().slice(0, 10)}`, recordedAt, pages }, null, '\t');

// MACs: those in the replies (aa:bb:…, aa-bb-…), the host's own (whatever
// form they're in), and those behind EUI-64 IPv6 interface ids
const hex12 = (m: string) => m.replace(/[^0-9a-f]/gi, '').toLowerCase();
const known = new Set<string>();
for (const m of json.matchAll(/(?<![0-9a-f:])(?:[0-9a-f]{2}:){5}[0-9a-f]{2}(?![0-9a-f:])/gi)) known.add(hex12(m[0]));
for (const m of json.matchAll(/(?<![0-9a-f-])(?:[0-9a-f]{2}-){5}[0-9a-f]{2}(?![0-9a-f-])/gi)) known.add(hex12(m[0]));
for (const dev of readdirSync('/sys/class/net')) {
	try {
		const a = readFileSync(`/sys/class/net/${dev}/address`, 'utf8').trim();
		if (/^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i.test(a)) known.add(hex12(a));
	} catch {}
}
const euiOf = (mac: string) => (BigInt(`0x${mac.slice(0, 6)}fffe${mac.slice(6)}`) ^ 0x0200000000000000n);
const macOfEui = (id: bigint) => {
	const h = (id ^ 0x0200000000000000n).toString(16).padStart(16, '0');
	return h.slice(6, 10) === 'fffe' ? h.slice(0, 6) + h.slice(10) : undefined;
};
// IPv6 addresses as text, and /proc's 32 hex digits
const ip6Text = /(?<![0-9a-f:.])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}(?![0-9a-f:])/gi;
const ip6Hex = /(?<![0-9a-f])[0-9a-f]{32}(?![0-9a-f])/gi;
for (const m of json.matchAll(ip6Text)) {
	const n = m[0].includes('::') || m[0].split(':').length === 8 ? ip6Num(m[0]) : undefined;
	const mac = n === undefined ? undefined : macOfEui(n & 0xffffffffffffffffn);
	if (mac) known.add(mac);
}
for (const m of json.matchAll(ip6Hex)) {
	const mac = macOfEui(BigInt(`0x${m[0].slice(16)}`));
	if (mac) known.add(mac);
}
known.delete('000000000000');
known.delete('ffffffffffff');

// (the MACs made up already, seed.sh's, and with one page alone the
// file's, kept as they are; new ones numbered after them all, so none
// means two)
const MADE = /^02005e00([0-9a-f]{2})00$/;
const existing = only ? readFileSync(RECORDED, 'utf8') : '';
let next = 0x10;
for (const m of [...known]) if (MADE.test(m)) known.delete(m);
for (const m of `${existing}${json}`.matchAll(/02:00:5e:00:([0-9a-f]{2}):00/gi)) next = Math.max(next, parseInt(m[1], 16) + 1);
const made = new Map<string, string>(); // real → made-up, 12 hex digits
for (const mac of [...known].sort()) made.set(mac, `02005e00${(next + made.size).toString(16).padStart(2, '0').slice(-2)}00`);
const sep = (h: string, s: string) => h.match(/../g)!.join(s);
const like = (orig: string, h: string) => (/[A-F]/.test(orig) ? h.toUpperCase() : h);
for (const [real, fake] of made) {
	json = json.replace(new RegExp(`(?<![0-9a-f])${sep(real, '[:-]?')}(?![0-9a-f])`, 'gi'), m =>
		like(m, m.includes(':') ? sep(fake, ':') : m.includes('-') ? sep(fake, '-') : fake));
}
json = json.replace(ip6Text, m => {
	const n = m.includes('::') || m.split(':').length === 8 ? ip6Num(m) : undefined;
	const mac = n === undefined ? undefined : macOfEui(n & 0xffffffffffffffffn);
	const fake = mac && made.get(mac);
	return fake ? like(m, ip6Str((n! & ~0xffffffffffffffffn) | euiOf(fake))) : m;
});
json = json.replace(ip6Hex, m => {
	const mac = macOfEui(BigInt(`0x${m.slice(16)}`));
	const fake = mac && made.get(mac);
	return fake ? like(m, m.slice(0, 16) + euiOf(fake).toString(16).padStart(16, '0')) : m;
});

// the LAN the container borrows from the host, the /24 of the default
// route's gateway → 192.0.2.x, also as /proc/net/route's little-endian hex
// (x.c.b.a → x.2.0.192)
const lan = (() => {
	const routes = [...Object.values(pages).flat(), ...detect].find(c => c.object === 'sewr-monitor' && c.method === 'routes');
	const text = String(((routes?.reply.result as any[] | undefined)?.[1] as any)?.ipv4?.text ?? '');
	const gw = text.split('\n').map(l => l.trim().split(/\s+/)).find(f => f[1] === '00000000' && f[2] !== '00000000')?.[2];
	if (!gw || !/^[0-9A-Fa-f]{8}$/.test(gw)) return undefined;
	const [d, c, b, a] = gw.match(/../g)!.map(h => parseInt(h, 16)); // little-endian: a.b.c.d
	return { dotted: `${a}.${b}.${c}`, hex: [c, b, a].map(n => n.toString(16).padStart(2, '0')).join(''), d };
})();
// one page alone: refused without the LAN to scrub
if (only && !lan) {
	console.error('record: --only: the LAN couldn\'t be found (the routing page\'s routes), so nothing was written');
	process.exit(1);
}
if (lan) {
	console.log(`LAN ${lan.dotted}.0/24 → 192.0.2.0/24`);
	json = json.replace(new RegExp(`(?<![0-9.])${lan.dotted.replaceAll('.', '\\.')}\\.(\\d{1,3})(?![0-9])`, 'g'), '192.0.2.$1');
	json = json.replace(new RegExp(`(?<![0-9a-f])([0-9a-f]{2})${lan.hex}(?![0-9a-f])`, 'gi'), (m, x) => like(m, `${x}0200c0`));
}
json = json.replace(/"ubus_rpc_session":\s*"[0-9a-f]{32}"/g, '"ubus_rpc_session": "00000000000000000000000000000000"');

if (only) {
	// the page's new recording among the others as they were
	const all = JSON.parse(readFileSync(RECORDED, 'utf8'));
	all.pages[only] = JSON.parse(json).pages[only];
	json = JSON.stringify(all, null, '\t');
}
writeFileSync(RECORDED, `${json}\n`);
console.log(`${Object.values(pages).flat().length} replies, ${made.size} MACs replaced`);
