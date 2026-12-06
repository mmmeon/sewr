// A staged change as a line of text, for the pending changes' list: its
// own module, so the web loads it only once the list is opened (the bar
// is in the first page load).

import { type UciChange } from './client.ts';
import { t } from './i18n.ts';

// Options whose values a change's text never shows: those a form has as
// secret (each FormState marks its own, by config), and by name, for
// changes staged elsewhere or before a form was loaded (WireGuard keys,
// Wi-Fi's keys, 802.1X/SAE secrets, 802.11r's R0KH/R1KH keys and the WPS
// pin, passwords: every secret option the
// repo's forms and ext.d definitions have, and Wi-Fi's that no sewr form shows)
const secrets = new Set<string>();
export const markSecret = (config: string, option: string) => void secrets.add(`${config}.${option}`);

// how many lines a text has, a last line's end not counting
export const linesIn = (s: string) => s.replace(/\n$/, '').split('\n').length;
export const linesText = (n: number) => t('sewr.core.change-text.lines', '{count, plural, one {# line} other {# lines}}', { count: n });

// a value of several lines, or a long one (a key in base64), by its size
const bulky = (v: string | undefined) => (v === undefined ? undefined : v.includes('\n') ? linesText(linesIn(v)) : v.length > 256 ? t('sewr.core.format.bytes', '{bytes} bytes', { bytes: new TextEncoder().encode(v).length }) : undefined);

// whether an option's values are never shown: a form's secret, or by its name
export const isSecretOption = (config: string, option: unknown) =>
	/^(preshared_key|key[1-4]?|wep_key[0-3]|psk|password2?|sae_password|(auth|acct|dae)_secret|private_key2?(_passwd)?|priv_key2?(_pwd)?|r[01]kh|pincode)$/.test(String(option)) || secrets.has(`${config}.${option}`);

// a value as a change's text shows it: quoted, a bulky one by its size
export const valueText = (v: string) => bulky(v) ?? `'${v}'`;

// one change as a line of text, e.g. "system.cfg01e48a.hostname = 'router'"
// (a secret's value as ••••)
export function describeChange(config: string, [op, section, option, value]: UciChange): string {
	// a named add (`uci add` with a name) is a set of the section's type
	if (op === 'add' || (op === 'set' && value === undefined && typeof option === 'string'))
		return option ? t('sewr.core.change-text.new_typed_section', '{section}: new {type} section', { section: `${config}.${section}`, type: option }) : t('sewr.core.change-text.new_section', '{section}: new section', { section: `${config}.${section}` });
	// a section's new place and a section's new name come where an option would
	if (op === 'order') return t('sewr.core.change-text.moved', '{section}: moved to position {position}', { section: `${config}.${section}`, position: option });
	if (op === 'rename' && value === undefined) return t('sewr.core.change-text.renamed_to', '{path}: renamed to “{name}”', { path: `${config}.${section}`, name: option });
	const v = isSecretOption(config, option) ? '••••' : bulky(value) ?? `'${value}'`;
	const path = [config, section, option].filter(Boolean).join('.');
	switch (op) {
		case 'set': return value === undefined ? t('sewr.core.change-text.set', '{path}: set', { path }) : `${path} = ${v}`;
		case 'remove': return t('sewr.core.change-text.removed', '{path}: removed', { path });
		case 'list-add': return `${path} += ${v}`;
		case 'list-del': return `${path} -= ${v}`;
		case 'rename': return t('sewr.core.change-text.renamed_to', '{path}: renamed to “{name}”', { path, name: value });
		default: return `${path}: ${op}`;
	}
}
