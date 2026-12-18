// Packs the two npm packages as they'd be published (`npm pack`, which
// builds them first) and installs each tarball into an empty directory of
// its own, from the tarball alone:
//
// - @sewr/tui (ui/tui): only the bundle (its start, the bundle and undici),
//   README and LICENSE in it, no dependencies, and `sewr --help` runs from
//   node_modules/.bin
// - @sewr/client (ui/client): a consumer file imports it and runs, and
//   typechecks against the shipped .d.ts (strict, NodeNext)
//
//   node tools/pack-check.ts [--keep]     (pnpm pack:check)
//
// The directories are under the system's temp dir and go when it's done,
// unless --keep.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

const { values: opts } = parseArgs({ options: { keep: { type: 'boolean', default: false } } });
const ui = join(import.meta.dirname, '..');
const tmp = mkdtempSync(join(tmpdir(), 'sewr-pack-'));
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function run(cmd: string, args: string[], cwd: string): string {
	return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
}

function fail(msg: string): never {
	console.error(`pack-check: ${msg}`);
	process.exit(1);
}

type Packed = { filename: string, files: { path: string }[] };

function pack(dir: string): Packed {
	const out = run(npm, ['pack', '--json', '--pack-destination', tmp], join(ui, dir));
	// prepack's output may come first; then the JSON: an array of one
	// (npm 10) or an object by package name (npm 11 and later)
	const json = JSON.parse(out.slice(out.search(/^[[{]/m)));
	const packed = (Array.isArray(json) ? json[0] : Object.values(json)[0]) as Packed;
	console.log(`packed ${packed.filename}: ${packed.files.map(f => f.path).sort().join(', ')}`);
	return packed;
}

// installs the tarball alone into an empty project; offline: a package
// with dependencies fails here rather than fetching them
function install(name: string, tarball: string): string {
	const dir = join(tmp, name);
	mkdirSync(dir);
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: `check-${name}`, private: true, type: 'module' }));
	run(npm, ['install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', join(tmp, tarball)], dir);
	return dir;
}

try {
	// @sewr/tui
	{
		const p = pack('tui');
		const files = p.files.map(f => f.path).sort();
		const want = ['LICENSE', 'README.md', 'dist/sewr-main.mjs', 'dist/sewr.mjs', 'dist/undici.mjs', 'package.json'];
		if (JSON.stringify(files) !== JSON.stringify(want)) fail(`@sewr/tui ships ${files.join(', ')}, not ${want.join(', ')}`);
		const dir = install('tui', p.filename);
		const meta = JSON.parse(readFileSync(join(dir, 'node_modules/@sewr/tui/package.json'), 'utf8'));
		if (meta.dependencies || meta.peerDependencies || meta.optionalDependencies) fail('@sewr/tui has runtime dependencies');
		if (meta.private) fail('@sewr/tui is private');
		const bin = join(dir, 'node_modules/.bin', process.platform === 'win32' ? 'sewr.cmd' : 'sewr');
		// usage goes to stderr
		const r = spawnSync(bin, ['--help'], { cwd: dir, encoding: 'utf8' });
		if (r.status !== 0 || !r.stderr.startsWith('usage: sewr')) fail(`sewr --help: exit ${r.status}, printed:\n${r.stderr}${r.stdout}`);
		// the -k chunk loads from where it's installed
		const undici = run(process.execPath, ['--input-type=module', '-e',
			"const m = await import('@sewr/tui/dist/undici.mjs'); console.log(typeof m.Agent, typeof m.fetch);"], dir).trim();
		if (undici !== 'function function') fail(`undici.mjs exports: ${undici}`);
		console.log('@sewr/tui: installed, --help runs, undici.mjs loads');
	}

	// @sewr/client
	{
		const p = pack('client');
		const dir = install('client', p.filename);
		const meta = JSON.parse(readFileSync(join(dir, 'node_modules/@sewr/client/package.json'), 'utf8'));
		if (meta.dependencies || meta.private) fail('@sewr/client has dependencies or is private');
		writeFileSync(join(dir, 'consumer.ts'), `\
import { API, UbusError, Ubus, Uci, sewrApi, isSessionGone, type Reply } from '@sewr/client';

const ubus = new Ubus({ url: 'https://192.0.2.1/ubus' });
const api = sewrApi(ubus);
const info: (() => Promise<Reply<'sewr', 'info'>>) = api.sewr.info;
const uci: Uci = new Uci(ubus);
const gone: boolean = isSessionGone(new Error('x'));
if (typeof API !== 'number' || typeof info !== 'function' || !uci || gone || !(UbusError.prototype instanceof Error)) throw new Error('unexpected exports');
console.log('client ok, api', API);
`);
		writeFileSync(join(dir, 'tsconfig.json'), JSON.stringify({
			compilerOptions: {
				target: 'es2022', module: 'nodenext', moduleResolution: 'nodenext', strict: true, noEmit: true,
				lib: ['es2023', 'dom'], types: [], skipLibCheck: false, allowImportingTsExtensions: true,
			},
			files: ['consumer.ts'],
		}));
		run(process.execPath, [join(ui, 'node_modules/typescript/bin/tsc'), '-p', dir], dir);
		const out = run(process.execPath, ['consumer.ts'], dir).trim();
		if (!out.startsWith('client ok')) fail(`consumer printed: ${out}`);
		console.log(`@sewr/client: installed, typechecks, imports (${out})`);
	}
	console.log('pack-check: ok');
} finally {
	if (opts.keep) console.log(`kept ${tmp}`);
	else rmSync(tmp, { recursive: true, force: true });
}
