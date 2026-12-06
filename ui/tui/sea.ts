// Builds sewr as standalone executables (Node single executable
// applications): one file per target that runs without Node installed,
// for the releases page (not npm).
//
//   node sea.ts [--target linux-x64]... [--out DIR]     (pnpm sea)
//
// Targets: linux-x64, linux-arm64, darwin-x64, darwin-arm64, win-x64,
// win-arm64; all of them by default. Each executable is the official Node
// binary of that target, at NODE_VERSION, with the one-file bundle
// (`build.ts --single`) injected by `node --build-sea`; darwin-x64 by
// `node --experimental-sea-config` and postject instead, since
// --build-sea's executable segfaults on an Intel Mac
// (https://github.com/nodejs/node/issues/65479). The archives come
// from nodejs.org one at a time, retried with backoff, checked against
// the SHA-256 pinned below (the same as that release's SHASUMS256.txt,
// which is fetched and compared too) and cached in .cache/node/ (ui/tui);
// the node binary is extracted from the archive again on each run.
// Writes DIR (default dist/release/): sewr-VERSION-TARGET[.exe] and
// SHA256SUMS, which lists this version's executables there only. The
// host's own target, when built, has to run --help. Windows targets need
// unzip.
//
// The blob has to be made by the Node version it's injected into: on a
// host whose Node isn't NODE_VERSION, the host's own official binary at
// NODE_VERSION runs --build-sea (downloaded like the others; a host that
// isn't one of the targets needs NODE_VERSION itself). No code cache or
// snapshot: those are tied to the platform that builds them.
//
// macOS: the executable injected into is Apple's signature broken, so it
// has to be signed again before macOS runs it, which needs macOS
// (darwin-x64's, from postject, ran unsigned on an Intel Mac):
// `codesign --sign - sewr-...-darwin-arm64` (ad hoc), or a Developer ID
// for Gatekeeper. Nothing here signs it. Windows' are unsigned too
// (SmartScreen warns; `signtool` can sign them).
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

export const NODE_VERSION = 'v26.6.0';
// from https://nodejs.org/dist/v26.6.0/SHASUMS256.txt
const SHA256: Record<string, string> = {
	'linux-x64': 'e53a8c8ca2ee7135de38e63859bd4f43002ae2d222f5b3a98ac1945db9f544bb',
	'linux-arm64': '974e6f0332fb26179b34d49c57f35339e089a89faf8b82a81e44c0e1164b7923',
	'darwin-x64': '6548b8f703d56ca42542837389dfeb106f9035ec4e6168cd81599ed66e0e2b4a',
	'darwin-arm64': 'ea029a807203a32378bf09abe56fea3ea40d6a2dbf663edbedaedd84abd1b10b',
	'win-x64': 'aa81c8552f251ff280134985ccdaf16d336e2961b1e2c3eeb7b7b2221509f723',
	'win-arm64': '0a738ffd9362003fc905f685b29bec2eca867d2f84f1bc37a70497423a0f7b1e',
};
const TARGETS = Object.keys(SHA256);

const here = import.meta.dirname;
const cwd = process.env.INIT_CWD ?? process.cwd();
const { values: opts } = parseArgs({
	options: {
		target: { type: 'string', multiple: true, default: [] },
		out: { type: 'string' },
	},
});
const targets = opts.target!.length ? opts.target! : TARGETS;
for (const t of targets) if (!SHA256[t]) throw new Error(`unknown target ${t} (${TARGETS.join(', ')})`);
const out = opts.out ? resolve(cwd, opts.out) : join(here, 'dist/release');
const cache = join(here, '.cache/node');
const version = (JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')) as { version: string }).version;

const archiveName = (t: string) => `node-${NODE_VERSION}-${t}${t.startsWith('win') ? '.zip' : '.tar.xz'}`;
const sha256 = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex');
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// one file, into the cache: retried with backoff (2 s, 4 s, … up to 60 s)
async function download(name: string, tries = 6): Promise<string> {
	const file = join(cache, name);
	if (existsSync(file)) return file;
	mkdirSync(cache, { recursive: true });
	const url = `https://nodejs.org/dist/${NODE_VERSION}/${name}`;
	for (let i = 1; ; i++) {
		try {
			console.log(`downloading ${url}${i > 1 ? ` (try ${i})` : ''}`);
			const r = await fetch(url, { signal: AbortSignal.timeout(15 * 60_000) });
			if (!r.ok) throw new Error(`HTTP ${r.status}`);
			const part = `${file}.part`;
			writeFileSync(part, Buffer.from(await r.arrayBuffer()));
			renameSync(part, file);
			return file;
		} catch (e) {
			if (i >= tries) throw new Error(`${url}: ${(e as Error).message}`);
			const wait = Math.min(60_000, 2000 * 2 ** (i - 1));
			console.log(`  ${(e as Error).message}; again in ${wait / 1000} s`);
			await sleep(wait);
		}
	}
}

let sums: Map<string, string> | undefined;
async function verified(t: string): Promise<string> {
	sums ??= new Map(readFileSync(await download('SHASUMS256.txt'), 'utf8').trim().split('\n')
		.map(l => l.split(/\s+/)).map(([h, f]) => [f!, h!]));
	const name = archiveName(t);
	if (sums.get(name) !== SHA256[t]) throw new Error(`${name}: SHASUMS256.txt says ${sums.get(name)}, pinned ${SHA256[t]}`);
	const file = await download(name);
	const got = sha256(file);
	if (got !== SHA256[t]) {
		rmSync(file);
		throw new Error(`${name}: sha256 ${got}, want ${SHA256[t]} (removed from the cache)`);
	}
	return file;
}

// the node binary out of a target's archive: extracted again on every
// run from the archive just verified, so nothing unchecked is injected
// into (only the archives are cached)
async function nodeBinary(t: string): Promise<string> {
	const exe = t.startsWith('win') ? 'node.exe' : 'node';
	const dir = join(work, `node-${t}`);
	const bin = join(dir, exe);
	const archive = await verified(t);
	rmSync(dir, { recursive: true, force: true });
	const tmp = mkdtempSync(join(work, 'x-'));
	try {
		const member = `node-${NODE_VERSION}-${t}/${t.startsWith('win') ? '' : 'bin/'}${exe}`;
		if (archive.endsWith('.zip')) {
			// GNU tar can't read zip: unzip it is, wherever this runs
			try {
				execFileSync('unzip', ['-q', archive, member, '-d', tmp], { stdio: ['ignore', 'inherit', 'inherit'] });
			} catch (e) {
				if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`the Windows targets need unzip (Info-ZIP) on the PATH`);
				throw e;
			}
		} else execFileSync('tar', ['-xJf', archive, '-C', tmp, member]);
		mkdirSync(dir, { recursive: true });
		renameSync(join(tmp, member), bin);
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
	return bin;
}

const hostTarget = `${process.platform === 'win32' ? 'win' : process.platform}-${process.arch}`;
async function builder(): Promise<string> {
	if (process.version === NODE_VERSION) return process.execPath;
	if (!SHA256[hostTarget]) throw new Error(`Node ${process.version} here, and no ${NODE_VERSION} for ${hostTarget} to build with: run this with Node ${NODE_VERSION}`);
	return nodeBinary(hostTarget);
}

// a target's SEA config, written to a file
function seaConfig(t: string, paths: { executable?: string; output: string }): string {
	const config = join(work, `sea-${t}.json`);
	writeFileSync(config, JSON.stringify({
		// relative to work, where node runs: the executable keeps this path,
		// which mustn't be the builder's own
		main: basename(bundle),
		mainFormat: 'module',
		...paths,
		disableExperimentalSEAWarning: true,
		useSnapshot: false,
		useCodeCache: false,
	}, null, '\t'));
	return config;
}

// the two-step way: the blob, then postject puts it in a copy of the
// target's node (Mach-O: in a NODE_SEA segment)
async function postject(t: string, output: string): Promise<void> {
	const blob = join(work, `sea-${t}.blob`);
	execFileSync(node, ['--experimental-sea-config', seaConfig(t, { output: blob })], { cwd: work, stdio: 'inherit' });
	copyFileSync(await nodeBinary(t), output);
	execFileSync(process.execPath, [join(here, 'node_modules/postject/dist/cli.js'), output, 'NODE_SEA_BLOB', blob,
		'--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2', '--macho-segment-name', 'NODE_SEA'], { stdio: 'inherit' });
}

// the bundle, one file
const work = join(here, '.cache/sea');
mkdirSync(work, { recursive: true });
const bundle = join(work, 'sewr.mjs');
execFileSync(process.execPath, [join(here, 'build.ts'), '--single', '--outfile', bundle], { stdio: 'inherit', env: { ...process.env, INIT_CWD: here } });

const node = await builder();
mkdirSync(out, { recursive: true });
const written: string[] = [];
for (const t of targets) {
	const name = `sewr-${version}-${t}${t.startsWith('win') ? '.exe' : ''}`;
	if (t === 'darwin-x64') await postject(t, join(out, name));
	else {
		const config = seaConfig(t, { executable: await nodeBinary(t), output: join(out, name) });
		execFileSync(node, ['--build-sea', config], { cwd: work, stdio: 'inherit' });
	}
	if (!t.startsWith('win')) chmodSync(join(out, name), 0o755);
	console.log(`${name}: ${(statSync(join(out, name)).size / 1e6).toFixed(1)} MB`);
	written.push(name);
	// the one this machine runs has to start
	if (t === hostTarget) {
		const r = spawnSync(join(out, name), ['--help'], { encoding: 'utf8' });
		if (r.status !== 0 || !r.stderr.startsWith('usage: sewr')) throw new Error(`${name} --help: exit ${r.status}\n${r.stderr}${r.stdout}`);
		console.log(`${name} --help: ok`);
	}
}

// SHA256SUMS (sha256sum -c reads it) of this version's executables in the
// release dir: this run's, and other targets' from an earlier run of the
// same version (built one target at a time); other versions' are left out
const all = readdirSync(out).filter(f => f.startsWith(`sewr-${version}-`)).sort();
writeFileSync(join(out, 'SHA256SUMS'), all.map(f => `${sha256(join(out, f))}  ${f}\n`).join(''));
console.log(`wrote ${written.length} to ${out}, and SHA256SUMS`);
