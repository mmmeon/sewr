// Keys that stand for others: vim's movements by default (h j k l the
// arrows, gg Home, G End), changed or added to by a keybinding file. What
// a key stands for is sent on in its place (stdin.ts), so every list and
// page that moves with the arrows moves with these too; not while text is
// being typed (a field, the sign-in, search): there a j is a j.
//
// The file (--keys, else $XDG_CONFIG_HOME/sewr/keys.toml, else
// ~/.config/sewr/keys.toml, when there) is TOML, the part of it this
// needs (parseKeysFile): what each action's keys are, an action's
// replacing its defaults.
//
//   vim = true             # false: start from no keys, not vim's (as --no-vim)
//
//   [keys]
//   down = ["j", "J"]      # up, down, left, right, home, end, pageup, pagedown:
//   pagedown = "f"         #   a key, a sequence of them ("gg"), or a list of them
//   home = []              # none (gg taken away)
//   q = "w"                # one character: a key of the app's, by others too
//   "/" = "s"              # a key other than letters, digits, - and _ in quotes
//
//   [goto]                 # g and a key to a page (vim's defaults: VIM_GOTO)
//   interfaces = "gi"      # the page's path, its leading / left out
//   overview = "go"        #   (overview: /), in quotes with a / in it,
//   "wireless/scan" = "gS" #   a page a package adds too (p/...)
//   firewall = []          # none (gf taken away)

import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const NAMED: Record<string, string> = {
	up: '\x1b[A', down: '\x1b[B', right: '\x1b[C', left: '\x1b[D',
	home: '\x1b[H', end: '\x1b[F', pageup: '\x1b[5~', pagedown: '\x1b[6~',
};

// vim's: each action's keys
export const VIM_KEYS: Record<string, string[]> = { left: ['h'], down: ['j'], up: ['k'], right: ['l'], home: ['gg'], end: ['G'] };

// vim's go-tos: each page's keys
export const VIM_GOTO: Record<string, string[]> = {
	'/': ['go'], '/interfaces': ['gi'], '/wireless/settings': ['gw'], '/firewall': ['gf'], '/dhcp': ['gd'], '/log': ['gl'],
	'/system': ['gs'], '/packages': ['gp'], '/health': ['gh'], '/routes': ['gr'], '/connections': ['gc'],
	// (a comma for settings, as many programs have it)
	'/settings': ['g,'],
};

// what a key sequence stands for: what's sent in its place, or a page to go to
export type KeyOut = string | { goto: string };
export type Keymap = Map<string, KeyOut>;

// a page as the file names it: its path, the leading / optional; overview is /
export const pagePath = (name: string) => name === 'overview' ? '/' : name.startsWith('/') ? name : `/${name}`;

// the keymap in use (main.tsx sets it), for what shows keys
let current: Keymap = new Map();
export const setKeymap = (map: Keymap) => {
	current = map;
};
export const currentKeymap = () => current;

// the keys that go to a page, for the page list
export function gotoKeysOf(map: Keymap, path: string): string[] {
	return [...map].filter(([, to]) => typeof to === 'object' && to.goto === path).map(([k]) => k);
}

// eslint-disable-next-line no-control-regex
const printable = (s: string) => s.length > 0 && !/[\x00-\x1f\x7f]/.test(s);

// what an action sends: a named key's sequence, or the one character
function target(action: string): string {
	if (action in NAMED) return NAMED[action];
	if ([...action].length === 1 && printable(action)) return action;
	throw new Error(`${action}: an action is one of ${Object.keys(NAMED).join(', ')}, or one character`);
}

// each action's keys, and each page's: vim's (when vim), those the file
// gives an action or a page in their place
export function buildKeymap(o: { vim: boolean; keys?: Record<string, string[]>; goto?: Record<string, string[]> }): Keymap {
	const all: Record<string, string[]> = { ...(o.vim ? VIM_KEYS : {}), ...o.keys };
	const pages: Record<string, string[]> = { ...(o.vim ? VIM_GOTO : {}) };
	for (const [name, keys] of Object.entries(o.goto ?? {})) pages[pagePath(name)] = keys;
	const map: Keymap = new Map();
	const whose = new Map<string, string>();
	const bindings: [string, KeyOut, string[]][] = [
		...Object.entries(all).map(([action, keys]) => [action, target(action), keys] as [string, KeyOut, string[]]),
		...Object.entries(pages).map(([path, keys]) => [`goto ${path}`, { goto: path }, keys] as [string, KeyOut, string[]]),
	];
	for (const [action, to, keys] of bindings) {
		for (const key of keys) {
			if (!printable(key)) throw new Error(`${action}: a key is printable characters`);
			const was = whose.get(key);
			if (was !== undefined) throw new Error(`"${key}" is both ${was}'s and ${action}'s`);
			whose.set(key, action);
			map.set(key, to);
		}
	}
	return map;
}

export const defaultKeysFile = (env: NodeJS.ProcessEnv) => join(env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'sewr', 'keys.toml');

// a TOML string at the start of rest: "basic" (\" \\ \t \uXXXX) or
// 'literal'; its value and what's after it
export function tomlString(rest: string): [string, string] | undefined {
	if (rest[0] === "'") {
		const end = rest.indexOf("'", 1);
		return end < 0 ? undefined : [rest.slice(1, end), rest.slice(end + 1)];
	}
	if (rest[0] !== '"') return undefined;
	let out = '';
	for (let i = 1; i < rest.length; i++) {
		const c = rest[i];
		if (c === '"') return [out, rest.slice(i + 1)];
		if (c !== '\\') {
			out += c;
			continue;
		}
		const e = rest[++i];
		const simple: Record<string, string> = { '"': '"', '\\': '\\', t: '\t', n: '\n', r: '\r', b: '\b', f: '\f' };
		if (e in simple) out += simple[e];
		else if (e === 'u' && /^[0-9a-fA-F]{4}$/.test(rest.slice(i + 1, i + 5))) {
			out += String.fromCharCode(parseInt(rest.slice(i + 1, i + 5), 16));
			i += 4;
		} else return undefined;
	}
	return undefined;
}

// The keybinding file: vim = true|false at the top, then [keys] (action =
// "key" or ["key", ...]) and [goto] (page = the same). Comments (#) and blank lines
// anywhere; nothing else of TOML.
export function parseKeysFile(text: string): { vim?: boolean; keys: Record<string, string[]>; goto: Record<string, string[]> } {
	const out: { vim?: boolean; keys: Record<string, string[]>; goto: Record<string, string[]> } = { keys: {}, goto: {} };
	let table = '';
	text.split(/\r?\n/).forEach((raw, n) => {
		const fail = (why: string): never => {
			throw new Error(`line ${n + 1}: ${why}`);
		};
		let line = raw.trim();
		if (!line || line.startsWith('#')) return;
		const header = /^\[\s*([A-Za-z0-9_-]+)\s*\]\s*(#.*)?$/.exec(line);
		if (header) {
			if (header[1] !== 'keys' && header[1] !== 'goto') fail(`[${header[1]}]: the tables are [keys] and [goto]`);
			table = header[1];
			return;
		}
		// the key: bare, or quoted
		let key: string;
		const bare = /^[A-Za-z0-9_-]+/.exec(line);
		if (bare) {
			key = bare[0];
			line = line.slice(key.length);
		} else {
			const q = tomlString(line) ?? fail('a key is letters, digits, - and _, or in quotes');
			[key, line] = q;
		}
		line = line.trimStart();
		if (line[0] !== '=') fail(`after ${key}: = expected`);
		line = line.slice(1).trimStart();
		// the value, then nothing but a comment
		let value: string | boolean | string[];
		const bool = /^(true|false)\b/.exec(line);
		if (bool) {
			value = bool[1] === 'true';
			line = line.slice(bool[0].length);
		} else if (line[0] === '[') {
			// a list of strings, on the line: ["j", "J"], [] (a comma after the last too)
			const list: string[] = [];
			line = line.slice(1).trimStart();
			while (line[0] !== ']') {
				const q = tomlString(line) ?? fail(`${key}: a list is of keys in quotes, ["j", "J"]`);
				list.push(q[0]);
				line = q[1].trimStart();
				if (line[0] === ',') line = line.slice(1).trimStart();
				else if (line[0] !== ']') fail(`${key}: a list is of keys in quotes, ["j", "J"]`);
			}
			value = list;
			line = line.slice(1);
		} else {
			const q = tomlString(line) ?? fail(`${key}: a value is in quotes ("j"), a list (["j", "J"]), or true or false`);
			[value, line] = q;
		}
		if (line.trim() && !line.trim().startsWith('#')) fail(`after ${key}'s value: ${line.trim()}`);
		if (table === 'keys' || table === 'goto') {
			if (typeof value === 'boolean') return fail(`${key}: its keys are in quotes ("j") or a list (["j", "J"])`);
			const into = table === 'keys' ? out.keys : out.goto;
			if (key in into) fail(`${key} twice`);
			into[key] = typeof value === 'string' ? [value] : value;
		} else if (key === 'vim') {
			if (typeof value !== 'boolean') return fail('vim is true or false');
			out.vim = value;
		} else fail(`${key}: only vim goes above [keys] and [goto]`);
	});
	return out;
}

// the keymap: vim's (unless noVim), then the file's; file: given (it must
// be there) or the default one (when it is)
export function loadKeymap(o: { noVim: boolean; file?: string; env: NodeJS.ProcessEnv }): Keymap {
	const path = o.file ?? defaultKeysFile(o.env);
	let text: string | undefined;
	try {
		text = readFileSync(path, 'utf8');
	} catch (e) {
		if (o.file || (e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`${path}: ${(e as Error).message}`);
	}
	try {
		const conf = text === undefined ? { keys: {}, goto: {} } : parseKeysFile(text);
		return buildKeymap({ vim: !o.noVim && conf.vim !== false, keys: conf.keys, goto: conf.goto });
	} catch (e) {
		throw new Error(`${path}: ${(e as Error).message}`);
	}
}

// how long a key that starts a longer sequence (g, of gg) waits for the
// rest before it's itself
export const SEQUENCE_WAIT_MS = 500;

// Keys in, what they stand for out. feed takes one key (or a run of
// text); what's ready comes out of take(). A key that starts a longer
// sequence is held: until the next key says which, or flush (the wait
// over).
export class KeyMapper {
	private held = '';
	private ready: KeyOut[] = [];
	private map: Keymap;
	constructor(map: Keymap) {
		this.map = map;
	}

	get holding() {
		return this.held !== '';
	}

	// typing: text is going into a field, keys are themselves
	feed(piece: string, typing: boolean) {
		if (typing || !this.map.size || !printable(piece)) {
			this.flush();
			this.ready.push(piece);
			return;
		}
		for (const c of piece) this.char(c);
	}

	private char(c: string) {
		const seq = this.held + c;
		const longer = [...this.map.keys()].some(k => k.length > seq.length && k.startsWith(seq));
		if (longer) {
			this.held = seq;
			return;
		}
		const to = this.map.get(seq);
		if (to !== undefined) {
			this.held = '';
			this.ready.push(to);
			return;
		}
		// no sequence goes on with c: what was held is itself, then c afresh
		if (this.held) {
			this.flush();
			this.char(c);
		} else this.ready.push(c);
	}

	// what's held, as itself (its own binding if it has one)
	flush() {
		if (!this.held) return;
		const held = this.held;
		this.held = '';
		const to = this.map.get(held);
		if (to !== undefined) this.ready.push(to);
		else this.ready.push(...held);
	}

	take(): KeyOut | undefined {
		return this.ready.shift();
	}

	get pending() {
		return this.ready.length > 0;
	}
}
