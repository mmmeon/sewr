// A fake router for the Health page (health-checks.ts): rpcd's uci and the
// sewr plugin over these committed configs (router.ts' uciRouter), every
// call the page makes allowed, and the other replies it reads: a roomy
// flash, every service running, no keys, no interfaces, an empty log, no
// processes (procd asked: services true) (extra: others in their place).

import { accessKey } from '../../src/client.ts';
import { healthAccess, healthNeeds } from '../../src/page-access.ts';
import type { PreflightConfigs } from '../../src/preflight.ts';
import type { Service } from '../../src/services.ts';
import { uciRouter } from '../router.ts';

// every core service enabled and running, as on a router (and two one-shot scripts)
export const RUNNING: Service[] = ['dnsmasq', 'odhcpd', 'dropbear', 'uhttpd', 'sysntpd', 'log', 'firewall', 'boot']
	.map(name => ({ name, enabled: true, ...(['firewall', 'boot'].includes(name) ? {} : { running: true }) }));

export function healthRouter(c: PreflightConfigs, extra: Record<string, unknown> = {}) {
	const lists = Object.fromEntries(Object.entries(c).map(([name, v]) => [name, Object.values(v!).sort((a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0))
		.map(({ '.index': _, ...s }) => s as Record<string, unknown>)]));
	const r = uciRouter(Date.now, lists);
	for (const a of [...Object.values(healthAccess), ...healthNeeds.read, ...healthNeeds.write]) r.grants.add(accessKey(a));
	const replies: Record<string, unknown> = {
		'system.info': { uptime: 3600, root: { total: 6144, used: 2048, avail: 4096 } },
		'rc.list': Object.fromEntries(RUNNING.map(s => [s.name, { enabled: s.enabled, ...(s.running !== undefined ? { running: s.running } : {}) }])),
		'sewr-system.keys': { keys: [] },
		'network.interface.dump': { interface: [] },
		'log.read': { log: [] },
		'sewr-monitor.processes': { processes: [], truncated: false, services: true },
		...extra,
	};
	r.override = call => {
		const k = `${call.object}.${call.method}`;
		return k in replies ? { result: [0, typeof replies[k] === 'function' ? (replies[k] as (params: unknown) => unknown)(call.params) : replies[k]] } : undefined;
	};
	return r;
}
