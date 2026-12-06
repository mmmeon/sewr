// The Firewall page's custom rules' files (sewr-firewall): an include's
// file read, and new text written to a file of its own whose path the
// include then takes, so the edit is staged with the rest of the page and
// applied with rollback: until it's applied the include names the old
// file, which stays as it was, and a rollback names it again. Firewall-only:
// the page loads it (apply-notes.ts has fw4's check, fw4Check).

import { refusal, type Ubus, UbusError, UbusStatus, ubusAccess } from './client.ts';
import { FIREWALL, type FirewallContext } from './firewall.ts';
import type { FormState } from './form-state.ts';
import { PageError } from './errors.ts';
import { t } from './i18n.ts';
import { type Fw4Check, parseFw4Check } from './preflight.ts';

export const firewallFileAccess = {
	include: ubusAccess('sewr-firewall', 'include'),
	writeInclude: ubusAccess('sewr-firewall', 'write_include'),
	check: ubusAccess('sewr-firewall', 'check'),
	// (the write group's: nft reads what the text includes, as root)
	checkInclude: ubusAccess('sewr-firewall', 'check_include'),
};

export const INCLUDE_MAX = 32768;

// an include's file as read
export interface IncludeFile {
	text: string;
	exists: boolean;
	max: number;
	// why it can't be shown: a path the router doesn't read for the page
	// (not one sewr wrote, in /etc/nftables.d, or the committed config's), or
	// not a file it can read (over max)
	refused?: 'path' | 'unreadable';
}

export async function loadInclude(ubus: Ubus, path: string): Promise<IncludeFile> {
	const r = await ubus.call<any>('sewr-firewall', 'include', { path });
	const no = refusal(r);
	if (no === 'path' || no === 'unreadable') return { text: '', exists: true, max: INCLUDE_MAX, refused: no };
	return { text: typeof r?.text === 'string' ? r.text : '', exists: r?.exists === true, max: typeof r?.max === 'number' && r.max > 0 ? r.max : INCLUDE_MAX };
}

// the text as written: CRLF as LF, a line break at the end
export const includeText = (text: string) => `${text.replace(/\r\n/g, '\n').replace(/\n*$/, '')}\n`;

// What's wrong with an include's text before it's sent: control
// characters but tabs (the router refuses them), more than it takes
export function includeTextError(text: string): string | undefined {
	const out = includeText(text);
	const bad = out.split('\n').findIndex(l => /[\x00-\x08\x0a-\x1f\x7f]/.test(l));
	if (bad >= 0) return t('sewr.core.firewall-files.control_characters', 'Line {line} has a control character (only tabs are taken)', { line: bad + 1 });
	if (new TextEncoder().encode(out).length > INCLUDE_MAX) return t('sewr.core.firewall-files.too_long', 'Too long: at most {kib} KiB', { kib: INCLUDE_MAX / 1024 });
	return undefined;
}

// Writes text to a new file and has the include (the row of the form's
// custom rules, by its key) name it, an edit like any other: nothing
// changes on the router's firewall until it's saved and applied. Its new
// path; the row looked for again once written (a reload or a move
// meanwhile), and gone (removed too): refused, the file left unnamed.
export async function setIncludeText(ubus: Ubus, form: FormState<FirewallContext>, key: string, text: string): Promise<string> {
	const bad = includeTextError(text);
	if (bad) throw new PageError(bad);
	let r: any;
	try {
		r = await ubus.call<any>('sewr-firewall', 'write_include', { text: includeText(text) });
	} catch (e) {
		if (e instanceof UbusError && e.hasStatus(UbusStatus.INVALID_ARGUMENT)) throw new PageError(t('sewr.core.firewall-files.too_long', 'Too long: at most {kib} KiB', { kib: INCLUDE_MAX / 1024 }));
		if (e instanceof UbusError && e.hasStatus(UbusStatus.UNKNOWN_ERROR)) throw new PageError(t('sewr.core.firewall-files.write_failed', 'Writing the file failed on the router: the include still names its old one'));
		throw e;
	}
	const no = refusal(r);
	if (no === 'invalid_line') throw new PageError(t('sewr.core.common.router_refuses_line', 'The router doesn\'t take line {line}', { line: r.line }));
	if (no) throw new PageError(t('sewr.core.common.router_refused_code', 'The router refused it ({code})', { code: no }));
	if (typeof r?.path !== 'string') throw new PageError(t('sewr.core.firewall-files.no_path', 'The router didn\'t say where it wrote the file'));
	const row = form.state.sections[FIREWALL.includes].rows.findIndex(x => x.key === key && !x.removed);
	if (row < 0) throw new PageError(t('sewr.core.firewall-files.row_gone', 'The include went while its file was written: nothing names the new file.'));
	form.change(FIREWALL.includes, 'path', r.path, row);
	return r.path;
}

// an include as the page has it edited, for fw4's check: the section
// (none: a new one, after the others), the file's text to check in its
// place, and its options
export interface EditedInclude {
	section?: string;
	text: string;
	type: string;
	position: string;
	chain: string;
	enabled: string;
}

// fw4's check with an include as edited: whether fw4 kept it, and the
// file nft's errors name for its text
export type IncludeCheck = Fw4Check & { included?: boolean; file?: string };

// fw4's check of the firewall as this session has it staged, with one
// include as edited (sewr-firewall check_include): undefined where the
// router's sewr couldn't say (an older one, or nothing known of the ruleset)
export async function checkInclude(ubus: Ubus, inc: EditedInclude): Promise<IncludeCheck | undefined> {
	let r: any;
	try {
		r = await ubus.with({ timeoutMs: 60_000 }).call('sewr-firewall', 'check_include', {
			...(inc.section ? { section: inc.section } : {}), text: includeText(inc.text), type: inc.type, position: inc.position, chain: inc.chain, enabled: inc.enabled,
		});
	} catch (e) {
		if (e instanceof UbusError && (e.hasStatus(UbusStatus.UNKNOWN_ERROR) || e.hasStatus(UbusStatus.INVALID_ARGUMENT) || e.hasStatus(UbusStatus.NOT_FOUND))) return undefined;
		throw e;
	}
	if (refusal(r) === 'invalid_line') throw new PageError(t('sewr.core.common.router_refuses_line', 'The router doesn\'t take line {line}', { line: r.line }));
	const c = parseFw4Check(r);
	return c && { ...c, ...(typeof r?.included === 'boolean' ? { included: r.included } : {}), ...(typeof r?.file === 'string' ? { file: r.file } : {}) };
}

// nft's errors as lines to show: those in the file (path) by its line,
// others as nft gives them (where in the ruleset or another file); the
// source line and carets nft prints under each left out (the router
// drops blank lines: a blank source line is missing, so only a line
// followed by carets is taken as one)
const CARETS = /^\s*[\^~]+\s*$/;
// an error's header: where, and what
const HEADER = /^(.+?):(\d+):\d+(?:-\d+)?: (?:Error|Warning): (.*)$/;
export function checkErrorLines(errors: string[], path: string): { line?: number; text: string }[] {
	const out: { line?: number; text: string }[] = [];
	for (let i = 0; i < errors.length; i++) {
		const l = errors[i];
		const m = l.match(HEADER);
		if (m) {
			out.push(m[1] === path ? { line: Number(m[2]), text: m[3] } : { text: l });
			if (CARETS.test(errors[i + 1] ?? '')) i += 1;
			else if (CARETS.test(errors[i + 2] ?? '') && !HEADER.test(errors[i + 1] ?? '')) i += 2;
		} else if (!/^In file included from /.test(l) && !CARETS.test(l) && l.trim()) out.push({ text: l });
	}
	return out;
}
