// Wireless clients: every station on the router's access points, named
// from the DHCP leases.

import { type Lease, leaseCalls, parseLeases } from './leases.ts';
import { type Loader, type LoadStats, Requests, Ubus } from './client.ts';
import { type Section } from './load.ts';
import { parseStations, type Station, WifiSource } from './wifi.ts';

export interface Clients extends LoadStats {
	stations: Section<Station[]>;
}

export class ClientsLoader implements Loader<Clients> {
	readonly ubus: Ubus;
	#wifi: WifiSource;
	#now: () => number;

	constructor(ubus: Ubus, opts: { now?: () => number } = {}) {
		this.ubus = ubus;
		this.#wifi = new WifiSource(opts);
		this.#now = opts.now ?? Date.now;
	}

	async load(): Promise<Clients> {
		const req = new Requests(this.ubus);
		const results = await req.batch([...leaseCalls(), ...this.#wifi.calls()]);
		const [leaseFile, dhcp, devices] = results;
		// iwinfo.devices is in the package's ACL: denied means the session is gone
		if (!devices.ok && devices.error.accessDenied) throw devices.error;

		const more = this.#wifi.read(results.slice(2));
		const stations = parseStations(this.#wifi.finish(more.length ? await req.batch(more) : []));
		const leases = parseLeases([leaseFile, dhcp], this.#now());
		return {
			stations: stations.status === 'ok' && leases.status === 'ok'
				? { status: 'ok', data: named(stations.data, leases.data) }
				: stations,
			...req.stats(Date.now()),
		};
	}
}

export function named(stations: Station[], leases: Lease[]): Station[] {
	const byMac = new Map(leases.map(l => [l.mac, l]));
	return stations.map(s => {
		const l = byMac.get(s.mac);
		return l ? { ...s, hostname: l.hostname, ip: l.ip } : s;
	});
}
