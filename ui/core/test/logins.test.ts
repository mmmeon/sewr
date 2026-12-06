import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
	globMatches, grantedGroups, isAdmin, keepsAdmin, type Login, loadLogins, loginChangeErrors, removeLogin, saveLogin, usernameError,
} from '../src/logins.ts';
import { aclDescription, draftChange, draftErrors, grantsText, LoginsList, loginSummary, removeLoginQuestion } from '../src/views/logins.ts';
import { AdminError } from '../src/admin.ts';
import { router } from './router.ts';

// what sewr-logins list answered, run through packages/sewr/tests/harness.uc in the
// dev container with its config and shadow in /tmp (descriptions cut)
const LIST = {
	logins: [
		{ section: 'root', username: 'root', password: 'system', user: 'root', read: ['*'], write: ['*'] },
		{ section: 'cfg03f8be', username: 'bob', password: 'own', read: ['sewr*'], write: [] },
	],
	users: ['root', 'alice'],
	groups: [
		{ name: 'ddns-sewr', description: 'Dynamic DNS page in sewr', read: true, write: true },
		{ name: 'sewr', description: 'Status pages of sewr', read: true, write: false },
		{ name: 'sewr-logins', description: 'rpcd\'s logins', read: false, write: true },
		{ name: 'luci-base', description: 'LuCI', read: true, write: true },
	],
};

const root: Login = LIST.logins[0] as Login;
const bob: Login = LIST.logins[1] as Login;

test('logins: loaded as the plugin lists them; odd entries left out or made safe', async () => {
	const r = router({ 'sewr-logins.list': () => ({ result: [0, { ...LIST, logins: [...LIST.logins, { username: 'x' }, { name: 'old' , username: 'y' }, { section: 'n', password: 'weird', read: 'a', write: [1, 'b'] }] }] }) });
	const l = await loadLogins(r.ubus);
	assert.deepEqual(l.logins.slice(0, 2), LIST.logins);
	assert.deepEqual(l.logins[2], { section: 'n', username: '', password: 'other', read: [], write: ['b'] });
	assert.equal(l.logins.length, 3); // name, the old member, isn't a section
	assert.deepEqual(l.users, ['root', 'alice']);
	assert.equal(l.groups.length, 4);
	assert.deepEqual(l.groups[2], { name: 'sewr-logins', description: 'rpcd\'s logins', read: false, write: true });
});

test('logins: usernames, groups as rpcd matches them, administrators', () => {
	assert.equal(usernameError('bob'), undefined);
	assert.equal(usernameError('a.b@c_d-e'), undefined);
	for (const u of ['', '-x', 'a b', 'x'.repeat(33), 'a;b', '$(id)']) assert.ok(usernameError(u), u);
	assert.ok(globMatches('sewr*', 'sewr-logins'));
	assert.ok(globMatches('*', 'luci-base'));
	assert.ok(globMatches('luci-?ase', 'luci-base'));
	assert.ok(!globMatches('sewr', 'sewr-logins'));
	assert.ok(!globMatches('sewr.x', 'sewrax')); // . is a dot
	assert.deepEqual(grantedGroups(['sewr*'], LIST.groups).map(g => g.name), ['sewr', 'sewr-logins']);
	assert.ok(isAdmin(root));
	assert.ok(!isAdmin(bob));
	assert.ok(!isAdmin({ password: 'none', write: ['*'] }));
	// removing or demoting the only administrator; another one keeps it
	assert.equal(keepsAdmin([root, bob], 'root'), false);
	assert.equal(keepsAdmin([root, bob], 'root', { password: 'system', write: ['sewr*'] }), false);
	assert.equal(keepsAdmin([root, bob], 'cfg03f8be', { password: 'own', write: ['*'] }), true);
	assert.equal(keepsAdmin([root, { ...bob, write: ['*'] }], 'root'), true);
	assert.equal(keepsAdmin([bob], 'cfg03f8be'), true); // none before: nothing taken away
	assert.equal(keepsAdmin([root], undefined, { password: 'own', write: [] }), true); // a new one
});

test('logins: a change\'s errors before it\'s sent', () => {
	assert.deepEqual(loginChangeErrors({ username: 'carol', password: 'pw', read: ['sewr*'], write: [] }, [root, bob]), {});
	assert.deepEqual(loginChangeErrors({ username: 'bob', password: 'pw', read: [], write: [] }, [root, bob]), { username: 'Another login has this username' });
	assert.deepEqual(loginChangeErrors({ section: 'cfg03f8be', username: 'bob', read: [], write: [] }, [root, bob]), {}); // itself; the password kept
	assert.match(loginChangeErrors({ username: 'carol', read: [], write: [] }, []).password!, /needs a password/);
	assert.match(loginChangeErrors({ username: 'carol', password: 'a\nb', read: [], write: [] }, []).password!, /control/);
	assert.match(loginChangeErrors({ username: 'carol', user: 'root', read: ['$(reboot)'], write: [] }, []).read!, /^\$\(reboot\): A group name/);
});

test('logins: saved and removed as the plugin answers', async () => {
	const sent: unknown[] = [];
	const answers: Record<string, any> = {};
	const r = router({
		'sewr-logins.set': (p: any) => (sent.push(p), answers.set),
		'sewr-logins.remove': (p: any) => (sent.push(p), answers.remove),
	});
	answers.set = { result: [0, { section: 'cfg03f8be' }] };
	assert.deepEqual(await saveLogin(r.ubus, { username: 'bob', password: 'hunter2', read: ['sewr*'], write: [] }), { section: 'cfg03f8be' });
	// the password goes as typed, for the router to hash; a system user instead of it; never both
	assert.deepEqual(sent.pop(), { username: 'bob', password: 'hunter2', read: ['sewr*'], write: [] });
	await saveLogin(r.ubus, { section: 'cfg03f8be', username: 'bob', password: 'x', user: 'root', read: [], write: [], force: true });
	assert.deepEqual(sent.pop(), { section: 'cfg03f8be', username: 'bob', password: 'x', read: [], write: [], force: true });
	// read and write left out keep what the login has: not sent
	await saveLogin(r.ubus, { section: 'cfg03f8be', username: 'bob' });
	assert.deepEqual(sent.pop(), { section: 'cfg03f8be', username: 'bob' });
	// the old reply ({ name }) isn't taken as saved
	answers.set = { result: [0, { name: 'cfg03f8be' }] };
	await assert.rejects(saveLogin(r.ubus, { username: 'bob', password: 'x', read: [], write: [] }), /didn't say the login was saved/);
	answers.set = { result: [0, { refused: 'last_admin' }] };
	assert.deepEqual(await saveLogin(r.ubus, { section: 'root', username: 'root', read: [], write: [] }), { refused: 'last_admin' });
	answers.set = { result: [0, { refused: 'exists' }] };
	assert.deepEqual(await saveLogin(r.ubus, { username: 'root', user: 'root', read: [], write: [] }), { refused: 'exists' });
	answers.set = { result: [2] };
	await assert.rejects(saveLogin(r.ubus, { username: 'x', user: 'root', read: [], write: [] }), (e: unknown) => e instanceof AdminError && /doesn't take/.test(e.message));
	answers.remove = { result: [0, { removed: true }] };
	assert.equal(await removeLogin(r.ubus, 'cfg03f8be'), true);
	assert.deepEqual(sent.pop(), { section: 'cfg03f8be' });
	answers.remove = { result: [0, { refused: 'last_admin' }] };
	assert.deepEqual(await removeLogin(r.ubus, 'root'), { refused: 'last_admin' });
	answers.remove = { result: [4] };
	assert.equal(await removeLogin(r.ubus, 'gone', true), false);
	assert.deepEqual(sent.pop(), { section: 'gone', force: true });
});

test('logins view: summaries, what patterns grant, the last administrator\'s removal asked strongly', () => {
	assert.equal(loginSummary(root), 'root\'s password · administrator (changes everything)');
	assert.equal(loginSummary(bob), 'own password · reads sewr*');
	assert.equal(loginSummary({ ...bob, password: 'none', read: [] }), 'no password: can\'t sign in · no groups');
	assert.equal(grantsText('', LIST.groups), undefined);
	assert.equal(grantsText('*', LIST.groups), 'Every group (4)');
	assert.equal(grantsText('sewr* nothing-yet', LIST.groups), '2 groups: sewr, sewr-logins (nothing-yet: no group here matches, yet; a package installed later may add one)');
	const q = removeLoginQuestion(root, [root, bob]);
	assert.ok(q.strong);
	assert.match(q.detail, /last administrator/);
	assert.ok(!removeLoginQuestion(bob, [root, bob]).strong);
});

test('logins view: an ACL group\'s description as its first sentence, the rest behind a disclosure', () => {
	assert.deepEqual(aclDescription('Packages (read). Installing runs scripts as root: e.g. postinst.'),
		{ summary: 'Packages (read).', more: 'Installing runs scripts as root: e.g. postinst.' });
	assert.deepEqual(aclDescription('Restart the router at once.'), { summary: 'Restart the router at once.' });
	assert.deepEqual(aclDescription('No full stop'), { summary: 'No full stop' });
	assert.deepEqual(aclDescription(''), { summary: '' });
	// not after e.g., i.e. or etc., nor before a lower-case word or a file name
	assert.deepEqual(aclDescription('Keys, e.g. Ed25519 ones, i.e. Public ones, etc. Others (read). The rest.'),
		{ summary: 'Keys, e.g. Ed25519 ones, i.e. Public ones, etc. Others (read).', more: 'The rest.' });
	assert.deepEqual(aclDescription('Reading a pasted .conf (read). no capital. Then more.'),
		{ summary: 'Reading a pasted .conf (read). no capital.', more: 'Then more.' });
});

test('logins view: a draft\'s errors as shown, and the change it makes', () => {
	const data = { logins: [root, bob], users: ['root'], groups: LIST.groups };
	const d = { username: 'carol', mode: 'own' as const, password: 'secret', again: 'sec', user: 'root', read: 'sewr  luci-base', write: '', tried: false };
	assert.deepEqual(draftErrors(d, data), {}); // the repetition not as long yet
	assert.deepEqual(draftErrors({ ...d, again: 'secreX' }, data), { again: 'The passwords don\'t match' });
	assert.deepEqual(draftErrors({ ...d, again: 'secret', username: 'bob' }, data), { username: 'Another login has this username' });
	assert.deepEqual(draftErrors({ ...d, mode: 'system', user: 'alice', tried: true, again: 'secret' }, data), { user: 'Choose a system user' });
	assert.deepEqual(draftChange({ ...d, again: 'secret' }), { username: 'carol', password: 'secret', read: ['sewr', 'luci-base'], write: [] });
	assert.deepEqual(draftChange({ ...d, mode: 'system', section: 'x' }), { section: 'x', username: 'carol', user: 'root', read: ['sewr', 'luci-base'], write: [] });
	assert.deepEqual(draftChange({ ...d, mode: 'keep', section: 'x' }), { section: 'x', username: 'carol', read: ['sewr', 'luci-base'], write: [] });
	// against the login it edits: the lists it didn't change aren't sent (they keep the router's)
	const was: Login = { section: 'x', username: 'carol', password: 'own', read: ['sewr', 'luci-base'], write: ['x*'] };
	assert.deepEqual(draftChange({ ...d, mode: 'keep', section: 'x', write: 'y*' }, was), { section: 'x', username: 'carol', write: ['y*'] });
	assert.deepEqual(draftChange({ ...d, mode: 'keep', section: 'x', read: 'luci-base sewr', write: 'x*' }, was), { section: 'x', username: 'carol', read: ['luci-base', 'sewr'] });
});

test('LoginsList: add, edit, the router\'s refusal asked again and forced, remove', async () => {
	let list = structuredClone(LIST);
	const sent: any[] = [];
	const r = router({
		'sewr-logins.list': () => ({ result: [0, list] }),
		'sewr-logins.set': (p: any) => {
			sent.push(p);
			if (p.section === 'root' && p.write && !p.write.includes('*') && !p.force) return { result: [0, { refused: 'last_admin' }] };
			if (!p.section) list = { ...list, logins: [...list.logins, { section: 'cfgnew', username: p.username, password: 'own', read: p.read, write: p.write }] };
			return { result: [0, { section: p.section ?? 'cfgnew' }] };
		},
		'sewr-logins.remove': (p: any) => (sent.push(p), list = { ...list, logins: list.logins.filter(l => l.section !== p.section) }, { result: [0, { removed: true }] }),
	});
	const c = new LoginsList(r.ubus);
	c.start();
	await c.load();
	assert.equal(c.state.data?.logins.length, 2);
	c.add();
	assert.equal(c.state.draft?.mode, 'system');
	assert.equal(c.state.draft?.user, 'root');
	c.change({ username: 'carol', mode: 'own', password: 'pw1', again: 'pw2' });
	assert.equal(await c.save(), false); // not alike: nothing sent
	assert.equal(sent.length, 0);
	c.change({ again: 'pw1', read: 'sewr*' });
	assert.equal(await c.save(), true);
	assert.deepEqual(sent.pop(), { username: 'carol', password: 'pw1', read: ['sewr*'], write: [] });
	assert.equal(c.state.draft, undefined);
	assert.match(c.state.result!.text, /Added the login carol, with its new password/);
	assert.equal(c.state.data?.logins.length, 3);

	// root demoted: the router refuses; asked, then forced
	c.edit(c.state.data!.logins[0]);
	const dr = c.state.draft as { mode: string; write: string } | undefined;
	assert.deepEqual([dr?.mode, dr?.write], ['keep', '*']);
	c.change({ write: 'sewr*' });
	assert.equal(await c.save(), false);
	assert.equal(c.state.askLast, true);
	assert.ok(c.state.draft); // kept, to save anyway or change
	assert.equal(await c.save(true), true);
	// read wasn't changed: not sent
	assert.deepEqual(sent.pop(), { section: 'root', username: 'root', write: ['sewr*'], force: true });

	await c.remove(c.state.data!.logins[1]);
	assert.deepEqual(sent.pop(), { section: 'cfg03f8be' });
	assert.equal(c.state.data?.logins.length, 2);
});
