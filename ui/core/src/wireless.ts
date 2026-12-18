// Wireless setup (/etc/config/wireless): the radios (wifi-device) and the
// networks on them (wifi-iface). What a home router needs from LuCI's
// wireless page (view/network/wireless.js), with its option names and
// rules: channel, width, country and power per radio; name, network,
// encryption and key per network.
//
// The choices come from the radios themselves where they answer: rpcd's
// iwinfo takes a radio's section name (radio0) for a device, as LuCI uses
// it, for its channels (freqlist), widths (info's htmodes), transmit powers
// (txpowerlist) and countries (countrylist). Without radio hardware (or
// with a radio iwinfo can't open) the choices are the usual ones per band.
// Not network.wireless status: see wifi.ts.
//
// What the build has (sewr-ext guards' feature answers, in the context)
// takes away what it definitely lacks, as LuCI's getFeatures does: SAE, OWE
// and EAP by the mode's program, 802.11r. EAP and 802.11r are built-in parts
// of the section.fields slot (section-slot.ts), so a package's come in the
// same way (wirelessForm).

import { FEATURES, NETWORKS, placeFields, type SectionPart } from './catalogue.ts';
import { NOT_PLAIN, own, shownLine } from './format-value.ts';
import { type CheckContext, type ChoiceContext, type Choice, type Field, type FormDef, type FormErrors, type FormValues, type LoadedSection, type Validator, validators } from './form.ts';
import { type AccessCheck, call, type Json, type Result, uciText as text, uciList, type Uci, type UciSection } from './client.ts';
import { type ContextMore, moreContext } from './context-more.ts';
import { band as bandOf } from './wifi.ts';
import { perLocale, perLocaleList, t } from './i18n.ts';
import { aside, protect } from './locale.ts';
import { sentences } from './sentences.ts';

export type Band = '2g' | '5g' | '6g' | '60g';

// the radios' section in wirelessSettings
const RADIOS = 0;

export const BANDS: Record<Band, string> = { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz', '60g': '60 GHz' };

const bandLabel = (b: string) => BANDS[b as Band] ?? b;

export interface Channel {
	channel: number;
	mhz: number;
}

// what a radio told about itself; each part only if it answered
export interface RadioHardware {
	channels?: Partial<Record<Band, Channel[]>>; // usable now, for the country it has
	htmodes?: string[];
	txpower?: { dbm: number; mw: number }[];
}

export interface WirelessContext {
	radios: Record<string, RadioHardware>; // by section name, those that answered
	countries?: Choice[];
	networks?: string[];  // the logical interfaces a network can be in
	may?: (alts: AccessCheck[][]) => boolean; // what the session may call of the parts' buttons
	sourceRows?: (file: string, source: string) => Record<string, string>[] | undefined;
	features?: Features;  // what the build has, those answered
}

// A feature's answer (sewr-ext guards): true or false, nothing where the
// router didn't say: an older sewr, a login that may not ask, a failed
// call, a feature it can't tell. Only a definite false hides anything, so
// nothing depends on the answer having arrived.
export type Features = Record<string, boolean>;

export function parseFeatures(r: Result<Json>): Features {
	const answers = r.ok && Array.isArray(r.data?.answers) ? r.data.answers : [];
	return Object.fromEntries(FEATURES.flatMap((f, i) => (typeof answers[i] === 'boolean' ? [[f, answers[i]]] : [])));
}

// some radio answered: the choices are its own
export const radioHardware = (ctx?: WirelessContext) => !!ctx && Object.keys(ctx.radios).length > 0;

// --- the usual values, without hardware

// channels as the regulatory rules commonly allow them; a radio's own list
// replaces these
const CHANNELS: Record<Band, number[]> = {
	'2g': Array.from({ length: 13 }, (_, i) => i + 1),
	'5g': [36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144, 149, 153, 157, 161, 165, 169, 173, 177],
	'6g': [1, 2, ...Array.from({ length: 58 }, (_, i) => 5 + 4 * i)],
	'60g': [1, 2, 3, 4, 5, 6],
};

export function channelMHz(band: Band, ch: number): number {
	switch (band) {
		case '2g': return ch === 14 ? 2484 : 2407 + 5 * ch;
		case '5g': return 5000 + 5 * ch;
		case '6g': return ch === 2 ? 5935 : 5950 + 5 * ch;
		case '60g': return 56160 + 2160 * ch;
	}
}

// the channel widths (hostapd's htmode) per standard, and the bands each
// can be used in
const HTMODES: [mode: string, label: string, bands: Band[]][] = [
	['HT20', 'Wi-Fi 4 (802.11n), 20 MHz', ['2g', '5g']],
	['HT40', 'Wi-Fi 4 (802.11n), 40 MHz', ['2g', '5g']],
	['HT40+', t('sewr.core.wireless.ht40_plus', 'Wi-Fi 4 (802.11n), 40 MHz, second channel above'), ['2g', '5g']],
	['HT40-', t('sewr.core.wireless.ht40_minus', 'Wi-Fi 4 (802.11n), 40 MHz, second channel below'), ['2g', '5g']],
	['VHT20', 'Wi-Fi 5 (802.11ac), 20 MHz', ['5g']],
	['VHT40', 'Wi-Fi 5 (802.11ac), 40 MHz', ['5g']],
	['VHT80', 'Wi-Fi 5 (802.11ac), 80 MHz', ['5g']],
	['VHT160', 'Wi-Fi 5 (802.11ac), 160 MHz', ['5g']],
	['HE20', 'Wi-Fi 6 (802.11ax), 20 MHz', ['2g', '5g', '6g']],
	['HE40', 'Wi-Fi 6 (802.11ax), 40 MHz', ['2g', '5g', '6g']],
	['HE80', 'Wi-Fi 6 (802.11ax), 80 MHz', ['5g', '6g']],
	['HE160', 'Wi-Fi 6 (802.11ax), 160 MHz', ['5g', '6g']],
	['EHT20', 'Wi-Fi 7 (802.11be), 20 MHz', ['2g', '5g', '6g']],
	['EHT40', 'Wi-Fi 7 (802.11be), 40 MHz', ['2g', '5g', '6g']],
	['EHT80', 'Wi-Fi 7 (802.11be), 80 MHz', ['5g', '6g']],
	['EHT160', 'Wi-Fi 7 (802.11be), 160 MHz', ['5g', '6g']],
	['EHT320', 'Wi-Fi 7 (802.11be), 320 MHz', ['6g']],
];

// ISO 3166 alpha-2 codes, as iwinfo's country list has them
const COUNTRY_CODES = (
	'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF ' +
	'CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH ' +
	'GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW ' +
	'KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG ' +
	'NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN ' +
	'SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ' +
	'ZA ZM ZW'
).split(' ');

function countryName(code: string): string | undefined {
	try {
		const name = new Intl.DisplayNames(['en'], { type: 'region' }).of(code);
		return name && name !== code ? name : undefined;
	} catch {
		return undefined;
	}
}

const countryChoice = (code: string, name = countryName(code)): Choice => [code, name ? `${code} – ${name}` : code];

let staticCountries: Choice[] | undefined;
const usualCountries = () => (staticCountries ??= COUNTRY_CODES.map(c => countryChoice(c)));

// --- loading what the radios say

// The interfaces and the build's features (with the form, and more's
// calls: the extensions' check again, as Interfaces'), and what each radio the form loaded answers (iwinfo: by section
// name; libiwinfo knows radioN names) in one request once the form is in.
export async function loadWirelessContext(uci: Uci, sections: Promise<LoadedSection[]>, more?: ContextMore): Promise<WirelessContext> {
	const asked = more?.ask();
	const extra = asked?.calls ?? [];
	const [[interfaces, features], radios] = await Promise.all([
		uci.ubus.batch<Json>([
			call('uci', 'get', { config: 'network', type: 'interface' }),
			call('sewr-ext', 'guards', { guards: FEATURES.map(value => ({ kind: 'feature', value })) }),
			...extra,
		]).then(replies => {
			if (extra.length) asked!.take(replies.slice(2));
			return replies;
		}),
		sections.then(s => radioHardwareOf(uci, s[RADIOS].rows.map(r => r.name))),
	]);
	return { ...radios, networks: networkNames(interfaces), features: parseFeatures(features), ...moreContext(more) };
}

// the logical interfaces, in file order
function networkNames(r: Result<Json>): string[] | undefined {
	if (!r.ok) return undefined;
	return (Object.values(r.data?.values ?? {}) as UciSection[]).sort((a, b) => (a['.index'] ?? 0) - (b['.index'] ?? 0)).map(s => s['.name']).filter(n => n !== 'loopback');
}

async function radioHardwareOf(uci: Uci, names: string[]): Promise<Omit<WirelessContext, 'networks'>> {
	if (!names.length) return { radios: {} };
	// the country list is iwinfo's own table: one radio is enough
	const replies = await uci.ubus.batch<Json>([
		...names.flatMap(device => [call('iwinfo', 'info', { device }), call('iwinfo', 'freqlist', { device }), call('iwinfo', 'txpowerlist', { device })]),
		call('iwinfo', 'countrylist', { device: names[0] }),
	]);
	const out: Omit<WirelessContext, 'networks'> = { radios: {} };
	names.forEach((name, i) => {
		const [info, freq, power] = replies.slice(3 * i, 3 * i + 3);
		const hw: RadioHardware = {};
		if (freq.ok && Array.isArray(freq.data?.results) && freq.data.results.length) hw.channels = parseFreqlist(freq.data.results);
		if (info.ok && Array.isArray(info.data?.htmodes) && info.data.htmodes.length) hw.htmodes = info.data.htmodes.map(String);
		if (power.ok && Array.isArray(power.data?.results) && power.data.results.length)
			hw.txpower = power.data.results.filter((p: Json) => typeof p.dbm === 'number').map((p: Json) => ({ dbm: p.dbm, mw: p.mw }));
		if (Object.keys(hw).length) out.radios[name] = hw;
	});
	const countries = replies.at(-1)!;
	if (countries.ok && Array.isArray(countries.data?.results) && countries.data.results.length)
		out.countries = countries.data.results.filter((c: Json) => /^[A-Z0-9]{2}$/.test(c.iso3166 ?? ''))
			.map((c: Json) => countryChoice(c.iso3166, c.country || undefined));
	return out;
}

// iwinfo's freqlist: channels by band (band as 2/5/6/60 where rpcd has it,
// else from the frequency). A channel the country doesn't let the radio
// start on isn't one to choose: libiwinfo flags no_ir (and restricted)
// unless it's a radar channel, which an AP may use once it found it clear.
export function parseFreqlist(results: Json[]): Partial<Record<Band, Channel[]>> {
	const out: Partial<Record<Band, Channel[]>> = {};
	for (const f of results) {
		if (typeof f.channel !== 'number' || typeof f.mhz !== 'number') continue;
		if (f.restricted || (Array.isArray(f.flags) && f.flags.includes('no_ir'))) continue;
		const b = (f.band ? `${f.band}g` : bandOf(f.mhz)) as Band;
		if (!(b in BANDS)) continue;
		(out[b] ??= []).push({ channel: f.channel, mhz: f.mhz });
	}
	return out;
}

// --- choices for a radio, from its hardware or the usual ones

const hardwareOf = (ctx: { context?: WirelessContext }, name?: string) => (name ? ctx.context?.radios[name] : undefined);

// the radio's channels are those of the country it has: after a new one,
// the band's usual ones (until applied and loaded again)
const channelHardware = (ctx: { context?: WirelessContext; values: FormValues; before?: FormValues }, name?: string) =>
	(ctx.before && text(ctx.before.country) !== text(ctx.values.country) ? undefined : hardwareOf(ctx, name));

export function bandChoices(hw?: RadioHardware): Choice[] {
	const bands = hw?.channels ? Object.keys(hw.channels) as Band[] : (['2g', '5g', '6g'] as Band[]);
	return bands.map(b => [b, BANDS[b]]);
}

export function channelChoices(band: string, hw?: RadioHardware): Choice[] {
	const b = band as Band;
	const list = hw?.channels ? hw.channels[b] ?? [] : (CHANNELS[b] ?? []).map(channel => ({ channel, mhz: channelMHz(b, channel) }));
	return [['auto', t('sewr.core.common.automatic', 'Automatic')], ...list.map((c): Choice => [String(c.channel), `${c.channel} (${c.mhz} MHz)`])];
}

// iwinfo lists HT40, not the fixed second channels HT40+/HT40-
export function htmodeChoices(band: string, hw?: RadioHardware): Choice[] {
	return HTMODES.filter(([mode, , bands]) => bands.includes(band as Band) && (!hw?.htmodes || hw.htmodes.includes(mode.replace(/[+-]$/, ''))))
		.map(([mode, label]): Choice => [mode, label]);
}

export function txpowerChoices(hw?: RadioHardware): Choice[] {
	const list = hw?.txpower ?? Array.from({ length: 30 }, (_, i) => ({ dbm: i + 1, mw: Math.round(10 ** ((i + 1) / 10)) }));
	return [['', t('sewr.core.wireless.driver_default', 'Driver default')], ...list.map((p): Choice => [String(p.dbm), `${p.dbm} dBm (${p.mw} mW)`])];
}

export function countryChoices(ctx?: WirelessContext): Choice[] {
	return [['', t('sewr.core.wireless.driver_default', 'Driver default')], ...ctx?.countries ?? usualCountries()];
}

// --- validators

// a value that's a line of a daemon's file (ap.uc and supplicant.uc write a
// key as it is): one a new line would split
const lineText: Validator = s => (/[\x00-\x1f\x7f]/.test(s) ? t('sewr.core.common.no_control_characters', 'No control characters') : undefined);

// LuCI's wpakey: a passphrase of 8 to 63 characters, or the key itself as
// 64 hex digits; counted in bytes, as hostapd does (UTF-8)
const wpaKey: Validator = s => {
	const line = lineText(s);
	if (line) return line;
	if (s.length === 64) return /^[0-9a-fA-F]{64}$/.test(s) ? undefined : t('sewr.core.wireless.hex_key_not_hex', '64 characters: only as the key in hex (0-9, a-f)');
	if (s.length < 8 || s.length > 63) return t('sewr.core.wireless.passphrase_length', '8 to 63 characters (or the key as 64 hex digits)');
	return new TextEncoder().encode(s).length > 63 ? t('sewr.core.wireless.at_most_63_bytes_accents', 'At most 63 bytes: accents and emoji count as more than one') : undefined;
};

// at most 32 bytes (UTF-8)
const ssid: Validator = s => (new TextEncoder().encode(s).length > 32 ? t('sewr.core.wireless.at_most_32_bytes_fewer', 'At most 32 bytes (fewer characters with accents or emoji)') : undefined);

export const wirelessValidators = { wpaKey, ssid };

// --- the page

const ENCRYPTION: Choice[] = perLocaleList((): Choice[] => ([
	['sae', t('sewr.core.wireless.wpa3_sae_strong_security', 'WPA3-SAE (strong security)')],
	['sae-mixed', t('sewr.core.wireless.wpa2_psk_wpa3_sae_mixed', 'WPA2-PSK/WPA3-SAE mixed mode (strong security)')],
	['psk2', t('sewr.core.wireless.wpa2_psk_strong_security', 'WPA2-PSK (strong security)')],
	['psk-mixed', t('sewr.core.wireless.wpa_psk_wpa2_psk_mixed', 'WPA-PSK/WPA2-PSK mixed mode (medium security)')],
	['owe', t('sewr.core.wireless.owe_open_encrypted', 'OWE (open, encrypted)')],
	['none', t('sewr.core.wireless.no_encryption_open_network', 'No encryption (open network)')],
]));

const short: Record<string, string> = {
	sae: 'WPA3', 'sae-mixed': 'WPA2/WPA3', psk2: 'WPA2', 'psk-mixed': 'WPA/WPA2', psk: 'WPA', owe: 'OWE',
	wpa3: 'WPA3-EAP', 'wpa3-mixed': 'WPA2/WPA3-EAP', wpa2: 'WPA2-EAP', 'wpa-mixed': 'WPA/WPA2-EAP', wpa: 'WPA-EAP',
};

// what an encryption needs of the build; a cipher after '+' doesn't change it
const NEEDS: Record<string, string> = {
	sae: 'sae', 'sae-mixed': 'sae', owe: 'owe', wpa3: 'eap', 'wpa3-mixed': 'eap', wpa2: 'eap', 'wpa-mixed': 'eap', wpa: 'eap',
};

// whether the build definitely lacks a feature for a mode: an access
// point is hostapd's, a client wpa_supplicant's; another mode isn't edited here
function lacks(ctx: WirelessContext | undefined, mode: string, need: string | undefined): boolean {
	const program = mode === 'ap' ? 'hostapd' : mode === 'sta' ? 'wpa_supplicant' : undefined;
	return !!program && !!need && ctx?.features?.[`${program}:${need}`] === false;
}
function lacksEncryption(ctx: WirelessContext | undefined, mode: string, v: string): boolean {
	const base = v.trim().replace(/\+.*$/, '');
	return own(NEEDS, base) && lacks(ctx, mode, NEEDS[base]);
}

// what a new network starts with (an access point's, as it starts): WPA3
// mixed with WPA2, the strongest that leaves out neither WPA2-only devices
// nor, flipped to a client, a WPA2 network to join; without SAE, WPA2
export const startingEncryption = (ctx?: WirelessContext) => (lacks(ctx, 'ap', 'sae') ? 'psk2' : 'sae-mixed');

const isEap = (v: string) => /^wpa/.test(v.trim());
const eap = (v: unknown) => typeof v === 'string' && isEap(v);
// no longer an EAP access point: what it had under older names goes (key: the RADIUS secret then)
const leftEap = (before: FormValues, after: FormValues) => text(before.mode) === 'ap' && isEap(text(before.encryption)) && (!isEap(text(after.encryption)) || text(after.mode) === 'sta');
// no reader of wireless config makes a client of it
const noClient = (v: string) => v.trim().replace(/\+.*$/, '') === 'wpa3-mixed';
// WPA2 or later: what 802.11r needs
const roamable = (v: unknown) => typeof v === 'string' && /^(psk2|psk-mixed|sae|wpa2|wpa3|wpa-mixed)/.test(v.trim());
// what hostapd refuses on 6 GHz (from memory of its check: WPA-PSK, MFP not
// required); ap.uc makes only mixed SAE and EAP values fit
const NOT_ON_6G = ['psk2', 'psk-mixed', 'psk', 'wpa2', 'wpa-mixed', 'wpa', 'none'];
const notOn6g = (v: string) => NOT_ON_6G.includes(v.trim().replace(/\+.*$/, ''));
const utf8Length = (s: string) => new TextEncoder().encode(s).length;

// the inner methods of PEAP and TTLS
const INNER: Record<string, string[]> = { peap: ['MSCHAPV2', 'GTC', 'MD5'], ttls: ['PAP', 'CHAP', 'MSCHAP', 'MSCHAPV2'] };
const innerOf = (type: string) => (own(INNER, type) ? INNER[type] : [...new Set(Object.values(INNER).flat())]);
const INNER_LABEL: Record<string, string> = { MSCHAPV2: 'MSCHAPv2', 'EAP-MSCHAPV2': 'EAP-MSCHAPv2' };

// the encryptions with a key (pre-shared, or SAE's password); a cipher
// after '+' too (psk2+ccmp)
export const hasKey = (v: string) => /^(psk|sae)/.test(v.trim());

const MODES: Choice[] = perLocaleList((): Choice[] => ([['ap', t('sewr.core.wireless.access_point', 'Access point')], ['sta', t('sewr.core.wireless.client_joins_another_network', 'Client (joins another network)')]]));
const editable = ['ap', 'sta'];

function radioTitle(v: FormValues, name?: string): string {
	return name ?? (text(v.band) ? t('sewr.core.wireless.radio', '{band} radio', { band: bandLabel(text(v.band)) }) : t('sewr.core.common.radio', 'Radio'));
}

function radioSummary(v: FormValues): string | undefined {
	const parts = [text(v.band) && bandLabel(text(v.band))];
	if (v.disabled === '1') return [...parts, t('sewr.core.wireless.radio_off', 'off')].filter(Boolean).join(' · ');
	const ch = text(v.channel);
	parts.push(ch === 'auto' || !ch ? t('sewr.core.wireless.automatic_channel', 'automatic channel') : t('sewr.core.wireless.summary_channel', 'channel {channel}', { channel: ch }), text(v.htmode));
	return parts.filter(Boolean).join(' · ');
}

// The channel and width have to fit the band, once the band or they
// change: what the radio has as loaded is left to it (a channel outside the
// list, HT40+ where the radio lists HT40). After a new country the radio's
// list is the old country's, so the band's usual one counts.
function checkRadio(v: FormValues, ctx: CheckContext<WirelessContext>): FormErrors {
	const errors: FormErrors = {};
	const b = text(v.band);
	if (!(b in BANDS)) return errors;
	const moved = (o: string) => !ctx.before || text(ctx.before[o]) !== text(v[o]);
	const name = ctx.section('radios')[ctx.index]?.name;
	const chw = channelHardware({ ...ctx, values: v }, name), hw = hardwareOf(ctx, name);
	// a band its access points can't use: said here, where the edit is (they aren't checked unchanged)
	if (b === '6g' && moved('band')) {
		const net = ctx.section('networks').find(r => text(r.values.device) === name && text(r.values.mode) === 'ap' && notOn6g(text(r.values.encryption)));
		if (net) errors.band = t('sewr.core.wireless.has_an_encryption_that_doesn', '{network} has an encryption that doesn\'t work on 6 GHz: change it first', { network: text(net.values.ssid) && shownLine(text(net.values.ssid)) ? `“${text(net.values.ssid)}”` : t('sewr.core.wireless.a_network', 'A network') });
	}
	const ch = text(v.channel);
	if (ch && (moved('band') || moved('channel')) && !channelChoices(b, chw).some(([c]) => c === ch))
		errors.channel = t('sewr.core.wireless.not_a_channel_for', '{radio, select, yes {Not a channel for {band} on this radio} other {Not a channel for {band}}}', { band: bandLabel(b), radio: chw ? 'yes' : 'no' });
	const ht = text(v.htmode);
	if (ht && ht !== 'NOHT' && (moved('band') || moved('htmode')) && !htmodeChoices(b, hw).some(([m]) => m === ht))
		errors.htmode = t('sewr.core.wireless.not_a_width_for', '{radio, select, yes {Not a width for {band} on this radio} other {Not a width for {band}}}', { band: bandLabel(b), radio: hw ? 'yes' : 'no' });
	return errors;
}

// shorts: the short forms of the encryptions the parts add. The line is
// the router's values: drawn as it is, so one line of plain text.
const networkSummary = (shorts: Record<string, string>) => (v: FormValues): string | undefined => {
	const mode = text(v.mode);
	const enc = (text(v.encryption) || 'none').replace(/\+.*$/, ''); // a cipher after '+' (psk2+ccmp) doesn't change it
	const line = [
		text(v.device),
		mode === 'sta' ? t('sewr.core.wireless.summary_client', 'client') : !mode ? t('sewr.core.wireless.no_mode', 'no mode') : mode !== 'ap' ? t('sewr.core.wireless.not_editable_here', '{mode} (not editable here)', { mode }) : '',
		editable.includes(mode) ? (enc === 'none' ? t('sewr.core.wireless.summary_open', 'open') : own(short, enc) ? short[enc] : own(shorts, enc) ? shorts[enc] : enc) : '',
		uciList(v.network).join(', '),
		v.disabled === '1' ? t('sewr.core.wireless.network_off', 'off') : '',
	].filter(Boolean).join(' · ');
	return line ? (shownLine(line) ? line : NOT_PLAIN()) : undefined;
};

// A network's radio has to be one of the radios. SAE needs a password: a
// key as 64 hex digits becomes a WPA2 PSK, which SAE can't use (said once
// the encryption or the key changes: a network that has one stays
// editable). An encryption the build definitely lacks for the mode can't be
// taken to another mode; left in its mode it stays, as it is. What a
// network needs is asked once it starts needing it, or empties it: a saved
// one with its server elsewhere (hostapd's own EAP, through
// hostapd_bss_options) takes other edits as it is.
function checkNetwork(v: FormValues, ctx: CheckContext<WirelessContext>): FormErrors {
	const errors: FormErrors = {};
	const device = text(v.device);
	if (device && !ctx.section('radios').some(r => r.name === device)) errors.device = t('sewr.core.wireless.no_radio', 'No radio {device}', { device });
	const moved = !ctx.before || ctx.before.encryption !== v.encryption || ctx.before.key !== v.key;
	if (moved && /^sae/.test(text(v.encryption)) && typeof v.key === 'string' && /^[0-9a-fA-F]{64}$/.test(v.key))
		errors.key = t('sewr.core.wireless.wpa3_sae_needs_a_password', 'WPA3 (SAE) needs a password, not a key as 64 hex digits');
	const { before } = ctx;
	const mode = text(v.mode), enc = text(v.encryption);
	const newMode = text(before?.mode) !== mode;
	const differs = (o: string) => !before || uciList(before[o]).join(' ') !== uciList(v[o]).join(' ');
	if (before && newMode && lacksEncryption(ctx.context, mode, enc))
		errors.encryption = t('sewr.core.wireless.this_router_s_doesn_t', 'This router\'s {program} doesn\'t have it', { program: mode === 'ap' ? 'hostapd' : 'wpa_supplicant' });
	if (mode === 'sta' && (newMode || differs('encryption')) && noClient(enc)) errors.encryption = t('sewr.core.wireless.a_client_can_t_use', 'A client can\'t use it: WPA3-EAP or WPA2-EAP');
	if (mode === 'ap' && (newMode || differs('device') || differs('encryption')) && notOn6g(enc) && text(ctx.section('radios').find(r => r.name === device)?.values.band) === '6g')
		errors.encryption = t('sewr.core.wireless.not_on_a_6_ghz', 'Not on a 6 GHz radio');
	// supplicant.uc always quotes a key, and a 64-character passphrase is refused
	if (mode === 'sta' && (moved || newMode) && hasKey(enc) && typeof v.key === 'string' && /^[0-9a-fA-F]{64}$/.test(v.key))
		errors.key ??= t('sewr.core.wireless.a_client_needs_a_password', 'A client needs a password, not a key as 64 hex digits');
	// a key left from EAP (the RADIUS secret under its older name, or an old password)
	if (before && leftEap(before, v) && hasKey(enc) && text(v.key) && before.key === v.key) errors.key = t('sewr.core.wireless.this_was_the_network_s', 'This was the network\'s old key under EAP: enter a new one');
	// hostapd takes a NAS identifier of 1 to 48 bytes for 802.11r
	const on = (r: FormValues) => text(r.mode) === 'ap' && text(r.ieee80211r) === '1' && roamable(r.encryption);
	if (on(v) && (differs('nasid') || !before || !on(before)) && utf8Length(text(v.nasid)) > 48)
		errors.nasid = t('sewr.core.wireless.at_most_48_bytes_with', 'At most 48 bytes with fast roaming (fewer characters with accents or emoji)');
	// not with EAP: the ucode reader would derive its key from no secret
	// (roamingPart), unless it was in force on EAP already. Disabled, it wasn't
	// in force: that network can be edited, not enabled with it
	const saved = !!before && on(before) && isEap(text(before.encryption));
	if (on(v) && isEap(enc) && (!saved || (before!.disabled === '1' && v.disabled !== '1'))) errors.ieee80211r = t('sewr.core.wireless.not_with_eap_turn_it', 'Not with EAP: turn it off');
	if (!isEap(enc)) return errors;
	const brought = !before || newMode || !isEap(text(before.encryption));
	const need = (o: string, again: boolean, message = t('sewr.core.common.required', 'Required')) => {
		if (!uciList(v[o]).length && (again || uciList(before?.[o]).length)) errors[o] ??= message;
	};
	if (mode === 'ap') {
		need('auth_server', brought, t('sewr.core.common.add_an_entry', 'Add at least one entry'));
		need('auth_secret', brought || differs('auth_server'));
		if (uciList(v.acct_server).length) need('acct_secret', brought || differs('acct_server'));
	} else if (mode === 'sta') {
		const type = text(v.eap_type), again = brought || differs('eap_type');
		if (type === 'tls') for (const o of ['identity', 'client_cert', 'private_key']) need(o, again);
		if (type === 'peap' || type === 'ttls') for (const o of ['identity', 'password']) need(o, again);
		if (own(INNER, type) && again && text(v.auth) && !INNER[type].includes(text(v.auth))) errors.auth = t('sewr.core.wireless.not_with', 'Not with {type}', { type: type.toUpperCase() });
	}
	return errors;
}

const ap = { mode: 'ap' };
const apOrClient = { mode: editable };

// a value wpa_supplicant's file has between ", which neither reader escapes
// (supplicant.uc's escape_string hex-encodes only control and non-ASCII)
const quotedText: Validator = s => lineText(s) ?? (s.includes('"') ? t('sewr.core.wireless.no_double_quote', 'No "') : undefined);
const quotedPath: Validator = s => validators.abspath(s) ?? quotedText(s);

// EAP (WPA-Enterprise): an access point's RADIUS servers, a client's own
// credentials. Built in as a part of the section.fields slot, the choices
// by the mode's program: a build without EAP offers none; a network that
// has one keeps it and its fields, which come with its encryption.
const eapOffered = (ctx: ChoiceContext<WirelessContext>) => !lacks(ctx.context, text(ctx.values.mode), 'eap');
const eapChoice = (value: string, label: string, offered = eapOffered) => ({ value, label, short: short[value], offered });
// no reader sets a key_mgmt for it on a client: it would run as an open
// network. As a row's value it stays a choice, for the check to say why
const apEapOffered = (ctx: ChoiceContext<WirelessContext>) => (text(ctx.values.mode) !== 'sta' || noClient(text(ctx.values.encryption))) && eapOffered(ctx);
const onAp = { mode: 'ap', encryption: eap };
const onClient = { mode: 'sta', encryption: eap };
const inner = { ...onClient, eap_type: ['peap', 'ttls'] };
const withCert = { ...onClient, eap_type: 'tls' };
const server = (prefix: 'auth' | 'acct', what: string, port: string): Field<WirelessContext>[] => [
	{ option: `${prefix}_server`, label: t('sewr.core.wireless.server', '{what} server', { what }), type: 'list', validate: 'ipaddr', depends: onAp, clearWhenHidden: true, placeholder: '192.168.1.2' },
	{ option: `${prefix}_port`, label: t('sewr.core.wireless.port', '{what} port', { what }), type: 'number', min: 1, max: 65535, placeholder: port, depends: onAp, clearWhenHidden: true },
	{ option: `${prefix}_secret`, label: t('sewr.core.wireless.secret', '{what} secret', { what }), type: 'text', secret: true, raw: true, validate: lineText, depends: onAp, clearWhenHidden: true },
];
const eapPart: SectionPart<WirelessContext> = perLocale((): SectionPart<WirelessContext> => ({
	screen: NETWORKS,
	after: 'encryption',
	choices: {
		encryption: [
			eapChoice('wpa3', t('sewr.core.wireless.wpa3_eap_wpa_enterprise_strong', 'WPA3-EAP (WPA-Enterprise, strong security)')),
			eapChoice('wpa3-mixed', t('sewr.core.wireless.wpa2_eap_wpa3_eap_mixed', 'WPA2-EAP/WPA3-EAP mixed mode (WPA-Enterprise, strong security)'), apEapOffered),
			eapChoice('wpa2', t('sewr.core.wireless.wpa2_eap_wpa_enterprise_strong', 'WPA2-EAP (WPA-Enterprise, strong security)')),
		],
	},
	fields: [
		...server('auth', 'RADIUS', '1812'),
		...server('acct', t('sewr.core.wireless.radius_accounting', 'RADIUS accounting'), '1813'),
		{ option: 'eap_type', label: t('sewr.core.wireless.eap_method', 'EAP method'), type: 'select', required: true, depends: onClient, clearWhenHidden: true, choices: [['peap', 'PEAP'], ['ttls', 'TTLS'], ['tls', 'TLS']] },
		{
			option: 'auth', label: t('sewr.core.wireless.inner_authentication', 'Inner authentication'), type: 'select', default: 'MSCHAPV2', depends: inner, clearWhenHidden: true,
			choices: ctx => {
				const list = innerOf(text(ctx.values.eap_type)), loaded = text(ctx.before?.auth);
				return [...list, ...(loaded && !list.includes(loaded) ? [loaded] : [])].map((c): Choice => [c, INNER_LABEL[c] ?? c]);
			},
		},
		// server and port, a RADIUS server's older names: never shown, gone with EAP (key too)
		{ option: 'server', label: 'server', type: 'text', hidden: true, clearWhen: leftEap },
		{ option: 'port', label: 'port', type: 'text', hidden: true, clearWhen: leftEap },
		{ option: 'identity', label: t('sewr.core.wireless.identity', 'Identity'), type: 'text', validate: quotedText, depends: onClient, clearWhenHidden: true },
		{ option: 'anonymous_identity', label: t('sewr.core.wireless.anonymous_identity', 'Anonymous identity'), type: 'text', validate: quotedText, depends: inner, clearWhenHidden: true },
		{ option: 'password', label: t('sewr.core.common.password', 'Password'), type: 'text', secret: true, raw: true, validate: quotedText, depends: inner, clearWhenHidden: true },
		{
			option: 'ca_cert', label: t('sewr.core.wireless.ca_certificate', 'CA certificate'), type: 'text', validate: quotedPath, depends: onClient, clearWhenHidden: true, placeholder: '/etc/ssl/certs/ca.pem',
			help: sentences(
				aside('explain', t('sewr.core.wireless.explain.ca_cert_help', 'A file on the router, to check the server by.')),
				protect('warning', t('sewr.core.wireless.ca_cert_none_any_server', 'Without one any server is taken.'))),
		},
		{ option: 'client_cert', label: t('sewr.core.wireless.client_certificate', 'Client certificate'), type: 'text', validate: quotedPath, depends: withCert, clearWhenHidden: true, help: aside('explain', t('sewr.core.wireless.explain.a_file_on_the', 'A file on the router')) },
		// supplicant.uc reads the first names, hostapd.sh the second
		{ option: 'private_key', alias: 'priv_key', label: t('sewr.core.wireless.private_key', 'Private key'), type: 'text', validate: quotedPath, depends: withCert, clearWhenHidden: true, help: aside('explain', t('sewr.core.wireless.explain.a_file_on_the', 'A file on the router')) },
		{ option: 'private_key_passwd', alias: 'priv_key_pwd', label: t('sewr.core.wireless.private_key_s_password', 'Private key\'s password'), type: 'text', secret: true, raw: true, validate: quotedText, depends: withCert, clearWhenHidden: true },
	],
}));

// 802.11r: an access point's fast roaming, on PSK and SAE. Not offered
// where the build definitely lacks it, or on EAP (ap.uc reads auth_secret
// after validate.uc renamed it, so its key has no secret in it), unless the
// network has it on (so it can be turned off); hidden, the option stays in
// the file as it is.
const onRoaming = { mode: 'ap', encryption: roamable, ieee80211r: '1' };
const roamingPart: SectionPart<WirelessContext> = perLocale((): SectionPart<WirelessContext> => ({
	screen: NETWORKS,
	after: 'isolate',
	choices: {},
	fields: [
		{
			option: 'ieee80211r', label: t('sewr.core.wireless.fast_roaming_802_11r', 'Fast roaming (802.11r)'), type: 'flag', default: '0', depends: { mode: 'ap', encryption: roamable },
			offered: ctx => text(ctx.before?.ieee80211r) === '1' || (!isEap(text(ctx.values.encryption)) && !lacks(ctx.context, 'ap', '11r')),
			help: aside('explain', t('sewr.core.wireless.explain.for_several_access_points_with', 'For several access points with this network\'s name: devices move between them faster')),
		},
		{
			option: 'mobility_domain', label: t('sewr.core.wireless.mobility_domain', 'Mobility domain'), type: 'text', validate: s => (/^[0-9a-fA-F]{4}$/.test(s) ? undefined : t('sewr.core.wireless.four_hex_digits', '4 hex digits')), placeholder: t('sewr.core.wireless.from_the_name', 'from the name'),
			depends: onRoaming, help: aside('explain', t('sewr.core.wireless.explain.the_same_on_all_the', 'The same on all the access points. Empty: worked out from the network\'s name')),
		},
		{ option: 'nasid', label: t('sewr.core.wireless.nas_identifier', 'NAS identifier'), type: 'text', validate: lineText, depends: [onAp, onRoaming], help: aside('explain', t('sewr.core.wireless.explain.this_access_point_s_name', 'This access point\'s name to the RADIUS server and its peers. Empty: its address')) },
		{ option: 'ft_over_ds', label: t('sewr.core.wireless.roam_through_the_wired_network', 'Roam through the wired network'), type: 'flag', default: '0', depends: onRoaming, help: aside('explain', t('sewr.core.wireless.explain.off_over_the_air_which', 'Off: over the air, which more devices handle')) },
		{ option: 'reassociation_deadline', label: t('sewr.core.wireless.reassociation_deadline', 'Reassociation deadline'), type: 'number', min: 1000, max: 65535, placeholder: '20000', depends: onRoaming, help: aside('hint', t('sewr.core.wireless.hint.beacon_units_help', 'In units of 1.024 ms')) },
	],
}));

// sewr's own parts of the section.fields slot on this screen
export const builtInParts = [eapPart, roamingPart];

// The encryptions a network can have now: those the build doesn't
// definitely lack for its mode, and the parts' while they're offered; what
// it has as loaded stays one, with its label.
function encryptionChoices(parts: SectionPart<WirelessContext>[]) {
	const more = parts.flatMap(p => p.choices.encryption ?? []);
	return (ctx: ChoiceContext<WirelessContext>): Choice[] => {
		const mode = text(ctx.values.mode), loaded = text(ctx.before?.encryption);
		const six = mode === 'ap' && text(ctx.section('radios').find(r => r.name === text(ctx.values.device))?.values.band) === '6g';
		// (the row's own value stays a choice, for the check to say why)
		const fits = (v: string) => !(six && notOn6g(v)) || v === text(ctx.values.encryption);
		return [
			...ENCRYPTION.filter(([v]) => v === loaded || (fits(v) && !lacksEncryption(ctx.context, mode, v))),
			...more.filter(c => c.value === loaded || (fits(c.value) && (!c.offered || c.offered(ctx)))).map((c): Choice => [c.value, c.label]),
		];
	};
}

// The page's form with these parts of the section.fields slot (the
// built-ins, then the packages' that show: views/wireless.ts); more: what a
// load also asks.
export const wirelessForm = (parts: SectionPart<WirelessContext>[], more?: ContextMore): FormDef<WirelessContext> => ({
	config: 'wireless',
	context: (uci, sections) => loadWirelessContext(uci, sections, more),
	sections: [
		{
			id: 'radios',
			title: t('sewr.core.wireless.radios', 'Radios'),
			help: sentences(aside('explain', t('sewr.core.wireless.explain.every_radio_carries_the_networks', 'Every radio carries the networks below.')), protect('warning', t('sewr.core.wireless.radio_change_restarts', 'Changing a radio restarts all of its networks.'))),
			type: 'wifi-device',
			rowTitle: radioTitle,
			summary: radioSummary,
			empty: t('sewr.core.wireless.no_radios_this_router_has', 'No radios: this router has no Wi-Fi hardware the system found.'),
			check: checkRadio,
			fields: [
				{ option: 'disabled', label: t('sewr.core.wireless.turn_the_radio_off', 'Turn the radio off'), type: 'flag', default: '0' },
				{
					option: 'band', label: t('sewr.core.wireless.band', 'Band'), type: 'select',
					choices: ctx => bandChoices(hardwareOf(ctx, ctx.name)),
				},
				{
					option: 'channel', label: t('sewr.core.common.channel', 'Channel'), type: 'select', default: 'auto',
					choices: ctx => channelChoices(text(ctx.values.band), channelHardware(ctx, ctx.name)),
					help: aside('explain', t('sewr.core.wireless.explain.automatic_the_radio_picks_the', 'Automatic: the radio picks the least busy channel when it starts')),
				},
				{
					option: 'htmode', label: t('sewr.core.wireless.channel_width', 'Channel width'), type: 'select',
					choices: ctx => htmodeChoices(text(ctx.values.band), hardwareOf(ctx, ctx.name)),
					help: aside('explain', t('sewr.core.wireless.explain.wider_is_faster_up_close', 'Wider is faster up close; narrower reaches further and meets fewer neighbours')),
				},
				{
					option: 'country', label: t('sewr.core.common.country', 'Country'), type: 'select',
					choices: ctx => countryChoices(ctx.context),
					help: aside('explain', t('sewr.core.wireless.explain.sets_the_channels_and_power', 'Sets the channels and power the law allows where the router is')),
				},
				{
					option: 'txpower', label: t('sewr.core.wireless.maximum_transmit_power', 'Maximum transmit power'), type: 'select',
					choices: ctx => txpowerChoices(hardwareOf(ctx, ctx.name)),
					help: aside('explain', t('sewr.core.wireless.explain.the_driver_may_use_less', 'The driver may use less, as the country requires')),
				},
			],
		},
		{
			id: 'networks',
			title: t('sewr.core.wireless.wifi_networks', 'Networks'),
			help: aside('explain', t('sewr.core.wireless.explain.the_wi_fi_networks_the', 'The Wi-Fi networks the radios send, or join as a client.')),
			type: 'wifi-iface',
			rowTitle: v => text(v.ssid) || t('sewr.core.wireless.new_network', 'New network'),
			summary: networkSummary(Object.fromEntries(parts.flatMap(p => p.choices.encryption ?? []).map(c => [c.value, c.short]))),
			add: { label: t('sewr.core.wireless.add_a_network', 'Add a network'), values: context => ({ mode: 'ap', encryption: startingEncryption(context), network: ['lan'] }) },
			remove: true,
			empty: t('sewr.core.wireless.no_networks', 'No networks.'),
			check: (v, ctx) => {
				const others = ctx.rows.filter((_, k) => k !== ctx.index);
				return { ...Object.assign({}, ...parts.map(p => p.check?.(v, others))), ...checkNetwork(v, ctx) };
			},
			fields: placeFields([
				{
					option: 'device', label: t('sewr.core.common.radio', 'Radio'), type: 'select', required: true,
					choices: ctx => ctx.section('radios').map((r): Choice => [r.name!, text(r.values.band) ? `${r.name} (${bandLabel(text(r.values.band))})` : r.name!]),
				},
				// no default: netifd brings up no interface without a mode
				{ option: 'mode', label: t('sewr.core.common.mode', 'Mode'), type: 'select', required: true, choices: MODES },
				{ option: 'ssid', label: t('sewr.core.wireless.network_name_ssid', 'Network name (SSID)'), type: 'text', required: true, raw: true, validate: ssid, depends: apOrClient },
				{
					option: 'network', label: t('sewr.core.common.interfaces', 'Interfaces'), type: 'list',
					choices: ctx => (ctx.context?.networks ?? []).map((n): Choice => [n, n]),
					help: aside('explain', t('sewr.core.wireless.explain.where_its_devices_are_lan', 'Where its devices are: lan for the home network')),
				},
				{ option: 'encryption', label: t('sewr.core.wireless.encryption', 'Encryption'), type: 'select', choices: encryptionChoices(parts), default: 'none', depends: apOrClient },
				{
					// a WEP network's key option is the key slot (1-4): no password
					option: 'key', label: t('sewr.core.common.password', 'Password'), type: 'text', required: true, secret: true, raw: true, validate: wpaKey, clearWhenHidden: true, clearWhen: leftEap,
					loadAs: v => (/^[1-4]$/.test(v) ? '' : v),
					depends: { ...apOrClient, encryption: v => typeof v === 'string' && hasKey(v) },
					help: aside('hint', t('sewr.core.wireless.hint.passphrase_help', '8 to 63 characters')),
				},
				// a WEP network's keys: shown for it (as they are), removed when it
				// gets another encryption, as LuCI does
				...[1, 2, 3, 4].map((n): Field<WirelessContext> => ({
					option: `key${n}`, label: t('sewr.core.wireless.wep_key', 'WEP key {number}', { number: n }), type: 'text', secret: true, raw: true, clearWhenHidden: true,
					depends: { ...apOrClient, encryption: v => typeof v === 'string' && /^wep/.test(v) },
				})),
				{ option: 'hidden', label: t('sewr.core.wireless.hide_the_network_name', 'Hide the network name'), type: 'flag', default: '0', depends: ap, help: aside('explain', t('sewr.core.wireless.explain.devices_then_have_to_be', 'Devices then have to be given the name; some roam worse')) },
				{ option: 'isolate', label: t('sewr.core.wireless.keep_its_devices_from_reaching', 'Keep its devices from reaching each other'), type: 'flag', default: '0', depends: ap, help: aside('example', t('sewr.core.wireless.example.isolate_help', 'e.g. for a guest network')) },
				{ option: 'disabled', label: t('sewr.core.wireless.turn_this_network_off', 'Turn this network off'), type: 'flag', default: '0' },
			], parts),
		},
	],
});

// with sewr's own parts alone
export const wirelessSettings = wirelessForm(builtInParts);
