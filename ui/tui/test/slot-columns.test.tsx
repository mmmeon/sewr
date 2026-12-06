// Packages' columns on a table of sewr's own in the terminal (step 8 item
// 8; core/test/slot-columns.test.ts): a built-in Connections page whose
// list carries connections.column draws a package's column after its own,
// each row's value matched by the list's keys, and none while grouped.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { accessKey, checkExtensions, type Contribution, type ExtShared, pluginPageChecks, type SlotList } from '@sewr/core';
import { checkBuiltIns, conntrackRows } from '../../core/src/built-in-defs.ts';
import * as proc from '../../core/test/proc.ts';
import { router } from '../../core/test/router.ts';
import { Keys } from '../src/keys.ts';
import { PluginPageView } from '../src/plugin-page.tsx';
import { terminal } from './terminal.ts';
import { viewProps } from './view.ts';

const PAGE = {
	sewr: 2, id: 'sewr-connections',
	sources: { conns: { object: 'sewr-monitor', method: 'conntrack', parse: { as: 'json', path: [] }, poll: 20 } },
	contribute: [{
		slot: 'menu', title: 'Connections', group: 'Status',
		blocks: [{
			type: 'table', title: 'Connections', source: 'conns', where: { kind: ['connection'] },
			columns: [{ label: 'Protocol', field: 'proto' }, { label: 'From', field: 'src' }, { label: 'To', field: 'dst' }],
			groupBy: { field: 'src', label: 'Per host', count: 'Connections', grouped: false },
			slot: { name: 'connections.column', keys: { source: 'src', destination: 'dst' } },
		}],
	}],
};
const PACKAGE = {
	sewr: 2, id: 'owners',
	sources: { owners: { object: 'owners-sewr', method: 'get_owners', parse: { as: 'json', path: ['owners'] } } },
	contribute: [{ slot: 'connections.column', id: 'owner', source: 'owners', match: 'source', by: 'ip', label: 'Owner', field: 'name', empty: 'nobody' }],
};

function shared(): ExtShared {
	const ext = checkExtensions([{ name: 'owners.json', key: '1', text: JSON.stringify(PACKAGE) }]);
	const access = new Map(ext.definitions[0].contributions.flatMap((c: Contribution) => c.checks).map(c => [accessKey(c), true]));
	const list: SlotList = { ext, guards: new Map(), access, key: 'k', visible: new Set() };
	return { list, files: new Map(), access: new Map(), newer: 'a newer sewr terminal may know it' };
}

function draw(grouped: boolean, replies: Record<string, unknown> = {}) {
	const def = structuredClone(PAGE);
	def.contribute[0].blocks[0].groupBy.grouped = grouped;
	const [c] = checkBuiltIns([{ path: '/connections', definition: def, rows: { conns: conntrackRows } }]);
	const r = router({
		'sewr-monitor.conntrack': { result: [0, { text: proc.conntrack, count: 8, limit: 15360, max: 262144 }] },
		'owners-sewr.get_owners': { result: [0, { owners: [{ ip: '192.168.1.50', name: 'alice' }, { ip: '192.168.1.51', name: 'bob' }] }] },
		...replies,
	});
	const answers = new Map(pluginPageChecks(c.page).map(k => [accessKey(k), true]));
	const t = terminal(
		<Keys.Provider value={{ gate: { modal: false, captured: false }, capture: () => {}, ask: () => () => {} }}>
			<PluginPageView {...viewProps(r.ubus, { width: 118, height: 40, ext: shared() })} page={c.page} answers={answers} />
		</Keys.Provider>,
		{ columns: 120, rows: 44 },
	);
	return { r, t };
}

test('a built-in\'s table carrying connections.column: a package\'s column after its own, by the row\'s addresses', async () => {
	const { r, t } = draw(false);
	try {
		await t.until('alice');
		const f = t.frame();
		assert.match(f, /Protocol\s+From\s+To\s+Owner/);
		assert.match(f, /192\.168\.1\.50\s+198\.51\.100\.10\s+alice/);
		assert.match(f, /192\.168\.1\.51\s+198\.51\.100\.20\s+bob/);
		assert.match(f, /192\.168\.1\.77\s+203\.0\.113\.99\s+nobody/);
		assert.equal(r.calls.filter(x => x === 'owners-sewr.get_owners').length, 1);
	} finally {
		t.unmount();
	}
});

test('grouped: no package\'s column (a group\'s row is many of the list\'s)', async () => {
	const { r, t } = draw(true);
	try {
		await t.until('192.168.1.77');
		// (the package's source loaded and drawn: the column isn't there all the same)
		for (let i = 0; i < 50 && !r.calls.includes('owners-sewr.get_owners'); i++) await new Promise(ok => setTimeout(ok, 10));
		assert.ok(r.calls.includes('owners-sewr.get_owners'));
		await new Promise(ok => setTimeout(ok, 50));
		assert.doesNotMatch(t.frame(), /Owner|alice/);
	} finally {
		t.unmount();
	}
});

test('r loads the package\'s column source again', async () => {
	const { r, t } = draw(false);
	try {
		await t.until('alice');
		const owners = () => r.calls.filter(x => x === 'owners-sewr.get_owners').length;
		assert.equal(owners(), 1);
		await t.press('r');
		await t.until(() => owners() === 2);
	} finally {
		t.unmount();
	}
});

test('what\'s said of a package\'s column (a failed source) is under the table even when the table has no rows', async () => {
	const { t } = draw(false, {
		'sewr-monitor.conntrack': { result: [0, { text: '', count: 0, limit: 15360, max: 262144 }] },
		'owners-sewr.get_owners': { result: [4] },
	});
	try {
		await t.until('Nothing to show');
		await t.until(/Owner: Can't load this: owners-sewr\.get_owners/);
	} finally {
		t.unmount();
	}
});
