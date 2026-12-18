// sewr-ext-check: checks the definitions and ACLs of sewr packages before
// they're built, as the clients and sewr.mk would find them.
//
//   node ui/tools/sewr-ext-check.ts [--name PKG_NAME] [--type TYPE] PKGDIR...
//
// PKGDIR is a package's directory (its Makefile, root/). For each:
//
// - every root/usr/share/sewr/ext.d/*.json, with the checker the clients
//   run (core's ext.ts: the same messages they show), all the packages
//   given together in the router's order, so two that hold one key, or one
//   that holds a built-in's, are found too; a contribution the clients
//   would leave out is a problem as much as a definition they refuse
// - the same files against api/ext/format-2.json, for a file the checker
//   has nothing against (where the two differ the checker wins, so its
//   word comes first)
// - for a def or app package (by its name, sewr-def-* or sewr-app-*, or
//   --type), each ACL group in root/usr/share/rpcd/acl.d/*.json named
//   ID-sewr, ID one of its definitions' ids, and none sewr*, private-sewr* or luci-*
//   (scripts/sewr-acl-groups.py's rule, which sewr.mk runs without Node)
//
// - a warning, not a problem, for each text of a definition the clients
//   show whole without a translation key ({ "text", "key" }; not one
//   without a letter: a number, a time, a sign), and for a key that
//   doesn't begin with its definition's id and a dot (sewr's own begin
//   sewr.)
// - a warning for a text's kind ({ "text", "key", "kind" }) that's its
//   place's anyway, for a text only a user's switch shows where what's
//   there is never hidden (an empty made advice: the state would go with
//   it), for parts that are one, and for a key that parts of different
//   kinds share (one translation, two kinds); an unknown kind is a
//   problem (the clients leave out what has it)
//
// One line per problem, FILE: PATH: what, on stderr; exit 1 if there's
// any, 2 for a wrong command line. Warnings are lines too, after the
// problems, and leave the exit status as it is. Needs Node 22.18 or later (it runs
// TypeScript as it is) and nothing installed: core's checker and the
// schema validator import nothing outside the repository.

import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { checkDefinition, checkExtensions, EXT_FILE_MAX, type ExtFile } from '../core/src/ext.ts';
import type { Prose } from '../core/src/ext-check.ts';
import { isAsideKind } from '../core/src/locale.ts';
import { validate } from './json-schema.ts';

const SCHEMA = resolve(import.meta.dirname, '../../api/ext/format-2.json');
const EXT_D = 'root/usr/share/sewr/ext.d';
const ACL_D = 'root/usr/share/rpcd/acl.d';

export interface Package {
	dir: string;
	name?: string; // PKG_NAME (the directory's name by default)
	type?: string; // sewr.mk's SEWR_TYPE (by the name by default)
}

export interface Result {
	problems: string[];
	warnings: string[];
	definitions: number;
}

const jsonFiles = (dir: string) => {
	try {
		// (not a dotfile: a glob of *.json, as the Python script's, doesn't take one)
		return readdirSync(dir).filter(f => f.endsWith('.json') && !f.startsWith('.')).sort();
	} catch {
		return [];
	}
};

const typeOf = (name: string) => (name.startsWith('sewr-def-') ? 'def' : name.startsWith('sewr-app-') ? 'app' : name.startsWith('sewr-theme-') ? 'theme' : 'core');

// a JSON pointer as the checker writes a place: /contribute/0/fields/1 is contribute[0].fields[1]
export const dotted = (pointer: string) => pointer.split('/').slice(1).reduce((at, p) => (/^\d+$/.test(p) ? `${at}[${p}]` : at ? `${at}.${p}` : p), '') || 'definition';

// the schema's errors, each as PATH: what (its pointer written as the checker's)
function schemaProblems(schema: object, json: unknown): string[] {
	return validate(schema, json).map(e => {
		const m = /^(\/[^:]*?)( \(name\))?: (.*)$/.exec(e);
		return m ? `${dotted(m[1])}${m[2] ? ' (its name)' : ''}: ${m[3]}` : e;
	});
}

// A definition's texts without a translation key (but those without a
// letter: a number, a time, a sign, which a locale formats, not a
// translator), and its keys outside its id's (ID.…), each a line
export function keyWarnings(file: string, json: unknown): string[] {
	const r = checkDefinition(basename(file), json, { noted: true });
	if (!r.ok) return [];
	const id = r.def.id;
	const noted = r.def.noted ?? [];
	return [...noted.flatMap(p => (p.key === undefined
		? (/\p{L}/u.test(p.text) ? [`${file}: ${p.at}: text without a translation key (warning: write { "text": …, "key": "${id}.…" })`] : [])
		: (p.key.startsWith(`${id}.`) ? [] : [`${file}: ${p.at}: key “${p.key}” doesn't begin with “${id}.” (warning)`]))), ...kindWarnings(file, noted)];
}

// The kinds of a definition's texts (docs/extensions.md, Kinds of text),
// each a line: a kind its place has anyway; a text only a user's switch
// shows where what's said is never hidden (a protected kind's place)
// with nothing protected in it; parts that are one; a key parts of
// different kinds share
export function kindWarnings(file: string, noted: Prose[]): string[] {
	const out: string[] = [];
	const protectedPlace = (p: Prose) => !p.place.shown && !isAsideKind(p.place.kind) && p.place.kind !== 'text';
	const wholes = new Map<string, Prose[]>();
	for (const p of noted) {
		const at = p.part?.of ?? p.at;
		wholes.set(at, [...(wholes.get(at) ?? []), p]);
		if (p.given && !p.part && p.kind === p.place.kind) out.push(`${file}: ${p.at}: kind “${p.kind}” is what it is here anyway (warning: leave it out)`);
	}
	for (const [at, ps] of wholes) {
		if (protectedPlace(ps[0]) && ps.every(p => isAsideKind(p.kind))) out.push(`${file}: ${at}: a user may hide all of it (${[...new Set(ps.map(p => p.kind))].join(', ')}), where what's said (a ${ps[0].place.kind} here) is never hidden (warning: give the part that must stay its kind)`);
		if (ps[0].part?.parts === 1) out.push(`${file}: ${at}: parts that are one (warning: write the text, not a list of one)`);
	}
	const kinds = new Map<string, Prose[]>();
	for (const p of noted) if (p.key !== undefined) kinds.set(p.key, [...(kinds.get(p.key) ?? []), p]);
	for (const [key, ps] of kinds) if (ps.some(p => p.part) && new Set(ps.map(p => p.kind)).size > 1)
		out.push(`${file}: ${ps.map(p => p.at).join(', ')}: key “${key}” on texts of different kinds (${[...new Set(ps.map(p => p.kind))].join(', ')}) (warning: a key for each)`);
	return out;
}

// The ACL rule (scripts/sewr-acl-groups.py): every group of a def or app
// package's acl.d files is ID-sewr, ID one of its ext.d files' names.
export function aclProblems(dir: string): string[] {
	const ids = new Set(jsonFiles(join(dir, EXT_D)).map(f => f.slice(0, -5)));
	const out: string[] = [];
	for (const f of jsonFiles(join(dir, ACL_D))) {
		const file = join(dir, ACL_D, f);
		let acl: unknown;
		try {
			acl = JSON.parse(readFileSync(file, 'utf8'));
		} catch (e) {
			out.push(`${file}: not a JSON ACL file: ${(e as Error).message}`);
			continue;
		}
		if (typeof acl !== 'object' || acl === null || Array.isArray(acl)) {
			out.push(`${file}: not an object of ACL groups`);
			continue;
		}
		for (const g of Object.keys(acl)) {
			if (!(g.endsWith('-sewr') && ids.has(g.slice(0, -5)) && !g.startsWith('sewr') && !g.startsWith('private-sewr') && !g.startsWith('luci-'))) {
				out.push(`${file}: ${g}: an ACL group is named ID-sewr, ID one of the package's ext.d ids (not sewr*, private-sewr* or luci-*)`);
			}
		}
	}
	return out;
}

export function checkPackages(packages: Package[]): Result {
	const schema = JSON.parse(readFileSync(SCHEMA, 'utf8'));
	const problems: string[] = [];
	// each definition file by its name, as the router lists them: in name order, one of a name
	const where = new Map<string, string>();
	const files: ExtFile[] = [];
	const texts = new Map<string, string>();
	for (const p of packages) {
		if (!existsSync(p.dir)) {
			problems.push(`${p.dir}: no such directory`);
			continue;
		}
		for (const f of jsonFiles(join(p.dir, EXT_D))) {
			const path = join(p.dir, EXT_D, f);
			if (where.has(f)) {
				problems.push(`${path}: ${where.get(f)} has the same name: a router can have only one`);
				continue;
			}
			let text: string;
			try {
				text = readFileSync(path, 'utf8');
			} catch (e) {
				problems.push(`${path}: can't be read: ${(e as NodeJS.ErrnoException).code ?? (e as Error).message}`);
				continue;
			}
			where.set(f, path);
			texts.set(f, text);
			files.push({ name: f, key: f, text });
		}
		const name = p.name ?? basename(resolve(p.dir));
		if (['def', 'app'].includes(p.type ?? typeOf(name))) problems.push(...aclProblems(p.dir));
	}
	files.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	const ext = checkExtensions(files);
	const bad = new Set<string>();
	for (const r of ext.refused) {
		bad.add(r.file);
		// (not JSON, too long, a wrong name: the file's own; the rest has a place)
		const whole = /^(not JSON|longer than|not a valid file name)/.test(r.error);
		problems.push(`${where.get(r.file)}: ${r.error}${whole ? '' : ' (refused: none of it shows)'}`);
	}
	for (const d of ext.definitions) {
		d.contributions.forEach((c, i) => {
			if (!c.left) return;
			bad.add(d.file);
			// what the client doesn't know names its place; a key another has, the contribution
			problems.push(`${where.get(d.file)}: ${c.newer ? `${c.left} (left out: this sewr's clients don't know it)` : `contribute[${i}]: ${c.left} (left out)`}`);
		});
	}
	const warnings: string[] = [];
	for (const [f, text] of texts) {
		if (bad.has(f) || Buffer.byteLength(text) > EXT_FILE_MAX) continue;
		const json = JSON.parse(text);
		for (const e of schemaProblems(schema, json)) problems.push(`${where.get(f)}: ${e} (api/ext/format-2.json)`);
		warnings.push(...keyWarnings(where.get(f)!, json));
	}
	// one line each, whatever a message holds (a parser's can have line breaks)
	const line = (p: string) => p.replace(/\s*\n\s*/g, ' ');
	return { problems: problems.map(line), warnings: warnings.map(line), definitions: files.length };
}

function main(argv: string[]): number {
	const usage = 'usage: node sewr-ext-check.ts [--name PKG_NAME] [--type def|app|theme|core] PKGDIR...';
	const packages: Package[] = [];
	let name: string | undefined, type: string | undefined;
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (a === '--name' || a === '--type') {
			const v = argv[++i];
			if (!v) return console.error(usage), 2;
			if (a === '--name') name = v;
			else type = v;
		} else if (a === '-h' || a === '--help') {
			console.log(usage);
			return 0;
		} else if (a.startsWith('-')) {
			console.error(usage);
			return 2;
		} else packages.push({ dir: a, ...(name ? { name } : {}), ...(type ? { type } : {}) });
	}
	if (!packages.length || ((name || type) && packages.length > 1)) {
		console.error(packages.length ? '--name and --type are for one PKGDIR' : usage);
		return 2;
	}
	const r = checkPackages(packages);
	// in a build's log, each line says whose it is
	const whose = name ? `${name}: ` : '';
	for (const p of [...r.problems, ...r.warnings]) console.error(whose + p);
	if (r.problems.length) return 1;
	const warned = r.warnings.length ? `, ${r.warnings.length} warning${r.warnings.length === 1 ? '' : 's'}` : '';
	console.log(`${whose}sewr-ext-check: ${r.definitions} definition${r.definitions === 1 ? '' : 's'} in ${packages.length} package${packages.length === 1 ? '' : 's'}, no problems${warned}`);
	return 0;
}

// run as a script (by any path: a feed is often a link), not imported
if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(import.meta.filename)) process.exitCode = main(process.argv.slice(2));
