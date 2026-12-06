// A fixture for ui/core/test/fixtures/lists.json and rows.json, as a package's plugin
// would be: columns' sources, buttons that take a row's value as data and
// check it, a call log the tests read. A test's only: sewr/tests/lists.sh
// puts it in /usr/share/rpcd/ucode for its run.

'use strict';

import { access, readfile, writefile } from 'fs';

const LOG = '/tmp/lists-sewr.log', BUSY = '/tmp/lists-busy', READY = '/tmp/lists-ready', VENDORS = '/tmp/lists-vendors';
const MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i;

const logged = (what) => {
	const f = readfile(LOG) ?? '';
	writefile(LOG, `${f}${what}\n`);
};
const rows = (path) => {
	const t = readfile(path);
	return t ? json(t) : [];
};

const reader = (fn) => ({ args: {}, call: fn });

const methods = {
	get_vendors: reader(() => ({ vendors: rows(VENDORS) })),
	get_ifstate: reader(() => ({ interfaces: [{ name: 'lan', load: 12 }, { name: 'tun0', load: '<b>9' }] })),
	get_services: reader(() => ({ services: [{ name: 'rpcd', owner: 'sewr' }, { name: 'dnsmasq', owner: 'evil\u001b[31m' }] })),
	get_tables: reader(() => ({ tables: [{ id: '100', name: 'vpn' }] })),
	get_hosts: reader(() => ({ hosts: [] })),
	get_broken: reader(() => { die('broken'); }),
	get_busy: reader(() => ({ rows: access(BUSY) ? [{ what: 'checking' }] : [] })),
	get_ready: reader(() => ({ rows: access(READY) ? [{ ok: 1 }] : [] })),
	get_modems: reader(() => ({ modems: [{ path: '/dev/m0', name: 'First modem' }, { path: '/dev/m1', name: 'Second modem' }] })),
	get_public: { args: { key: '' }, call: (req) => (req.args.key == 'bad' ? { error: 'no' } : { public: `pub-${req.args.key}` }) },
	report: { args: { topic: '' }, call: (req) => ({ text: `report on ${req.args.topic}\n`, name: 'report.txt', notes: ['A note.'] }) },
	wake: {
		args: { mac: '', ip: '' },
		call: (req) => {
			if (!match(req.args.mac, MAC))
				return { error: 'not a MAC' };
			logged(`wake ${req.args.mac} ${req.args.ip}`);
			return { ok: true };
		},
	},
	kick: {
		args: { mac: '' },
		call: (req) => {
			if (!match(req.args.mac, MAC))
				return { error: 'not a MAC' };
			logged(`kick ${req.args.mac}`);
			return { text: `kicked ${req.args.mac}\n`, name: 'kick.txt' };
		},
	},
	probe: {
		args: { interface: '', count: '' },
		call: (req) => {
			logged(`probe ${req.args.interface} ${req.args.count}`);
			return req.args.count == '7' ? { code: 3, stderr: 'no carrier' } : { code: 0 };
		},
	},
	check: reader(() => {
		writefile(BUSY, '1');
		system(`(sleep 2; rm -f ${BUSY}) </dev/null >/dev/null 2>&1 &`);
		logged('check');
		return { ok: true };
	}),
	suggest: reader(() => ({ values: { note: 'suggested' }, notes: ['From the plugin.'] })),
	reconnect: {
		args: { interface: '' },
		call: (req) => {
			logged(`reconnect ${req.args.interface}`);
			return { ok: true };
		},
	},
	fill_peer: {
		args: { peer: '' },
		call: (req) => ({ values: { weight: `w-${req.args.peer}` } }),
	},
	generate: reader(() => ({ values: { listkey: 'generated' } })),
	generate_tag: reader(() => ({ values: { list_tag: 'generated' } })),
};

// (one plugin may register a package's two ids' objects)
return { 'lists-sewr': methods, 'rows-sewr': methods };
