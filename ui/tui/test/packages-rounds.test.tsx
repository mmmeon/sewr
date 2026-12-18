// The Packages page's first visit: the lists, the upload's limits and the feeds are asked in one round
// (the client merges the calls of a tick), not the last two once the lists have shown.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apartCall, keepAcl, parseAcl, Ubus } from '@sewr/core';
import { router } from '../../core/test/router.ts';
import { views } from '../src/pages.ts';
import { terminal } from './terminal.ts';
import { viewProps } from './view.ts';

test('packages: list, upgradable, upload_info and feeds go out in one request', async () => {
	const r = router({
		'sewr-packages.list': { result: [0, { packages: [{ name: 'tcpdump', version: '1.0', description: 'dump', world: true }] }] },
		'sewr-packages.upgradable': { result: [0, { packages: [] }] },
		'sewr-packages.upload_info': { result: [0, {}] },
		'sewr-packages.feeds': { result: [0, { files: [] }] },
		'sewr-packages.job': { result: [0, {}] },
		'session.access': { result: [0, { ubus: { session: ['access'], 'sewr-packages': ['list', 'upgradable', 'search', 'job', 'info', 'start', 'stop', 'feeds', 'set_feed', 'upload', 'fetch', 'translations', 'start_untrusted', 'upload_info'] } }] },
	});
	// as the clients make theirs: the calls of a tick go as one request
	const ubus = new Ubus({ url: '/ubus', fetch: r.fetch, merge: { apart: apartCall } });
	// the session's ACL, kept at sign-in: the page answers its checks from it, as in the shell
	ubus.sid = 'a'.repeat(32);
	keepAcl(ubus)(parseAcl((await ubus.call<any>('session', 'access', {})))!);
	r.requests.length = 0;
	const View = views['/packages'];
	const t = terminal(<View {...viewProps(ubus, { width: 100, height: 40 })} />, { columns: 102, rows: 44 });
	try {
		await t.until(/1 installed/);
		await new Promise(ok => setTimeout(ok, 300));
		const first = r.requests.findIndex(c => c.includes('sewr-packages.list'));
		assert.ok(first >= 0);
		for (const m of ['upgradable', 'upload_info', 'feeds']) assert.ok(r.requests[first].includes(`sewr-packages.${m}`), `${m} with the list: ${JSON.stringify(r.requests)}`);
		assert.equal(r.requests.filter(c => c.includes('sewr-packages.list')).length, 1);
	} finally {
		t.unmount();
	}
});
