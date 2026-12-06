// Every file a package keeps in root/, files/ or htdocs/ reaches the .apk.
// sewr.mk installs root/ as it is, but a package with an install of its
// own (Package/NAME/install) lists what it ships, and a file it forgets is
// missing on a router while the dev container, which links root/, works.
// So each such file is installed by that Makefile (an INSTALL_* line naming
// it, or a $(CP) of its directory) or is named here as deliberately not.

import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const packages = new URL('../../../packages/', import.meta.url).pathname;

// package-relative paths the Makefile deliberately doesn't install
const NOT_INSTALLED: Record<string, string[]> = {
	// written by the install with the package's version (root/'s says dev)
	sewr: ['root/usr/share/sewr/version'],
};

function files(dir: string, rel = ''): string[] {
	return readdirSync(join(dir, rel), { withFileTypes: true }).flatMap((e) => {
		const r = rel ? `${rel}/${e.name}` : e.name;
		return e.isDirectory() ? files(dir, r) : [r];
	});
}

// what an install section takes from the package: files, and directories
// whose whole content it copies
export function installed(makefile: string): { files: Set<string>; dirs: string[] } | null {
	const m = makefile.match(/^define Package\/[^/\s]+\/install\n([\s\S]*?)^endef/m);
	if (!m) return null;
	const out = { files: new Set<string>(), dirs: [] as string[] };
	for (const line of m[1].split('\n')) {
		const i = line.match(/^\s*\$\((INSTALL_DATA|INSTALL_BIN|INSTALL_CONF)\)\s+(.*)$/);
		if (i) {
			const args = i[2].trim().split(/\s+/);
			for (const a of args.slice(0, -1)) if (a.startsWith('./')) out.files.add(a.slice(2));
			continue;
		}
		const c = line.match(/^\s*\$\(CP\)\s+(.*)$/);
		if (c) {
			const args = c[1].trim().split(/\s+/);
			for (const a of args.slice(0, -1)) if (a.startsWith('./')) out.dirs.push(a.slice(2).replace(/\/\*?$/, '').replace(/\/\.$/, ''));
		}
	}
	return out;
}

test('package install: every shipped file of a package with its own install is installed', () => {
	let checked = 0;
	for (const name of readdirSync(packages)) {
		const mk = join(packages, name, 'Makefile');
		if (!existsSync(mk)) continue;
		const inst = installed(readFileSync(mk, 'utf8'));
		if (!inst) continue; // sewr.mk's install: root/ as it is
		checked++;
		const skip = new Set(NOT_INSTALLED[name] ?? []);
		const missing: string[] = [];
		for (const top of ['root', 'files', 'htdocs']) {
			if (!existsSync(join(packages, name, top))) continue;
			for (const f of files(join(packages, name), top)) {
				if (skip.has(f) || inst.files.has(f)) continue;
				if (inst.dirs.some((d) => f.startsWith(`${d}/`))) continue;
				missing.push(f);
			}
		}
		assert.deepEqual(missing, [], `packages/${name}/Makefile doesn't install these (install them, or list them in NOT_INSTALLED)`);
	}
	assert.ok(checked >= 2, 'expected sewr and sewr-web to have installs of their own');
});

test('package install: NOT_INSTALLED names files that exist', () => {
	for (const [name, list] of Object.entries(NOT_INSTALLED))
		for (const f of list) assert.ok(existsSync(join(packages, name, f)), `NOT_INSTALLED: packages/${name}/${f} is gone`);
});
