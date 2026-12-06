import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { wirelessApplyNote } from '../src/apply-notes.ts';
import { WEB_CLIENT } from '../src/views/common.ts';
import { Changes } from '../src/changes.ts';
import { FormState } from '../src/form-state.ts';
import { checkForm, editRows, loadForm } from '../src/form.ts';
import { CATALOGUE, type SectionPart } from '../src/catalogue.ts';
import { checkDefinition } from '../src/ext.ts';
import { allFields, isRepeated } from '../src/form.ts';
import { sectionSlot } from '../src/section-slot.ts';
import { type Readable, Uci } from '../src/client.ts';
import { BUILT_INS_KEY, wirelessFormHook, wirelessParts } from '../src/views/wireless.ts';
import { NO_EXTENSIONS } from '../src/views/ext-recheck.ts';
import { describeChange } from '../src/change-text.ts';
import { bindHooks } from '../src/hooks.ts';
import {
	builtInParts, channelChoices, countryChoices, htmodeChoices, loadWirelessContext, parseFeatures, parseFreqlist, txpowerChoices, wirelessForm, wirelessSettings,
	wirelessValidators as v,
} from '../src/wireless.ts';
import { type Section, uciRouter } from './router.ts';
import { bad, ok } from './validate.ts';

// /etc/config/wireless as an OpenWrt 25.12 router has it after setting up
// both radios, with a guest network (rpcd's `uci get`, dev container); and
// the network's interfaces
const radio0 = {
	'.anonymous': false, '.type': 'wifi-device', '.name': 'radio0',
	type: 'mac80211', path: 'platform/soc/18000000.wifi', band: '2g', channel: '1', htmode: 'HE20', cell_density: '0', country: 'DE',
};
const home2 = {
	'.anonymous': false, '.type': 'wifi-iface', '.name': 'default_radio0',
	device: 'radio0', network: 'lan', mode: 'ap', ssid: 'OpenWrt', encryption: 'psk2', key: 'correct horse battery',
};
const radio1 = {
	'.anonymous': false, '.type': 'wifi-device', '.name': 'radio1',
	type: 'mac80211', path: 'platform/soc/18000000.wifi+1', band: '5g', channel: '36', htmode: 'HE80', cell_density: '0', country: 'DE',
};
const home5 = {
	'.anonymous': false, '.type': 'wifi-iface', '.name': 'default_radio1',
	device: 'radio1', network: 'lan', mode: 'ap', ssid: 'OpenWrt', encryption: 'sae-mixed', key: 'correct horse battery',
};
const guest = {
	'.anonymous': false, '.type': 'wifi-iface', '.name': 'wifinet2',
	device: 'radio0', mode: 'ap', ssid: 'Guest', encryption: 'none', network: 'guest', isolate: '1', disabled: '1',
};
const network = [
	{ '.anonymous': false, '.type': 'interface', '.name': 'loopback', proto: 'static', ipaddr: '127.0.0.1/8' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'lan', proto: 'static', ipaddr: '192.168.1.1/24' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'guest', proto: 'static', ipaddr: '192.168.2.1/24' },
	{ '.anonymous': false, '.type': 'interface', '.name': 'wan', proto: 'dhcp' },
];

// iwinfo for radio1 as rpcd answers it on a router (trimmed; shape and flag names as a
// real router's rpcd answered on 25.12.5): radio0 has no hardware behind it (status 4, as in the
// dev container). libiwinfo flags no_ir (and restricted) except on radar
// channels, which an AP may use.
const freqlist = [
	{ channel: 36, mhz: 5180, band: 5, restricted: false, flags: [], active: true },
	{ channel: 40, mhz: 5200, band: 5, restricted: false, flags: ['no_160mhz'] },
	{ channel: 52, mhz: 5260, band: 5, restricted: false, flags: [] }, // radar
	{ channel: 100, mhz: 5500, restricted: false }, // an older rpcd: no band, no flags
	{ channel: 149, mhz: 5745, band: 5, restricted: true, flags: ['no_ir', 'indoor_only'] },
	{ channel: 153, mhz: 5765, band: 5, flags: ['no_ir'] },
];
const iwinfo = {
	'iwinfo.info': (p: any) => (p.device === 'radio1' ? { result: [0, { phy: 'phy1', htmodes: ['HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80', 'HE20', 'HE40', 'HE80'] }] } : { result: [4] }),
	'iwinfo.freqlist': (p: any) => (p.device === 'radio1' ? { result: [0, { results: freqlist }] } : { result: [4] }),
	'iwinfo.txpowerlist': (p: any) => (p.device === 'radio1' ? { result: [0, { results: [{ dbm: 10, mw: 10 }, { dbm: 20, mw: 100, active: true }] }] } : { result: [4] }),
	'iwinfo.countrylist': (p: any) => (p.device === 'radio0'
		? { result: [0, { results: [{ code: 'DE', iso3166: 'DE', country: 'Germany' }, { code: 'US', iso3166: 'US', country: 'United States' }] }] }
		: { result: [4] }),
};

// the fake router with iwinfo replies (none: no such object)
function wirelessRouter(withIwinfo: Record<string, (p: any) => object> | undefined, wireless: Section[] = [radio0, home2, radio1, home5, guest]) {
	const r = uciRouter(Date.now, { wireless, network });
	if (withIwinfo) r.override = c => withIwinfo[`${c.object}.${c.method}`]?.(c.params);
	return r;
}

const RADIOS = 0, NETS = 1;
const field = (form: FormState<any>, i: number, row: number, option: string) => form.state.sections[i].rows[row].fields.find(f => f.option === option);

test('validators: WPA keys (as LuCI, in bytes), SSIDs', () => {
	ok(v.wpaKey, '12345678', 'correct horse battery', 'a'.repeat(63), 'ab'.repeat(32), 'with spaces and $ymbols!', 'pässwörter', ' padded ', '        ');
	bad(v.wpaKey, '1234567', 'a'.repeat(65), 'g'.repeat(64), 'ä'.repeat(32));
	assert.match(v.wpaKey('ä'.repeat(32))!, /63 bytes/);
	ok(v.ssid, 'OpenWrt', 'a'.repeat(32), 'Café', '🙂'.repeat(8), ' spaced ');
	bad(v.ssid, 'a'.repeat(33), '🙂'.repeat(9));
});

test('choices without hardware: the usual channels, widths and powers per band', () => {
	assert.deepEqual(channelChoices('2g').slice(0, 3), [['auto', 'Automatic'], ['1', '1 (2412 MHz)'], ['2', '2 (2417 MHz)']]);
	assert.equal(channelChoices('2g').length, 14);
	assert.deepEqual(channelChoices('5g')[1], ['36', '36 (5180 MHz)']);
	assert.deepEqual(channelChoices('6g').slice(1, 4), [['1', '1 (5955 MHz)'], ['2', '2 (5935 MHz)'], ['5', '5 (5975 MHz)']]);
	assert.deepEqual(channelChoices('6g').at(-1), ['233', '233 (7115 MHz)']);
	assert.deepEqual(htmodeChoices('2g').map(([m]) => m), ['HT20', 'HT40', 'HT40+', 'HT40-', 'HE20', 'HE40', 'EHT20', 'EHT40']);
	assert.ok(htmodeChoices('5g').some(([m]) => m === 'VHT80'));
	assert.ok(!htmodeChoices('6g').some(([m]) => m.startsWith('HT') || m.startsWith('VHT')));
	assert.deepEqual(txpowerChoices().slice(0, 2), [['', 'Driver default'], ['1', '1 dBm (1 mW)']]);
	assert.deepEqual(txpowerChoices().at(-1), ['30', '30 dBm (1000 mW)']);
	const countries = countryChoices();
	assert.deepEqual(countries[0], ['', 'Driver default']);
	assert.ok(countries.length > 240);
	assert.deepEqual(countries.find(([c]) => c === 'DE'), ['DE', 'DE – Germany']);
	// the hardware's, where it answers
	const hw = { channels: parseFreqlist(freqlist), htmodes: ['HT20', 'HT40', 'VHT80'] };
	assert.deepEqual(channelChoices('5g', hw).map(([c]) => c), ['auto', '36', '40', '52', '100']); // not no_ir
	assert.deepEqual(channelChoices('2g', hw), [['auto', 'Automatic']]);
	// HT40 listed: HT40+ and HT40- too
	assert.deepEqual(htmodeChoices('5g', hw).map(([m]) => m), ['HT20', 'HT40', 'HT40+', 'HT40-', 'VHT80']);
});

test('context: the interfaces, and what the form\'s radios answer once it\'s in; no hardware leaves the usual choices', async () => {
	const r = wirelessRouter(iwinfo);
	const uci = new Uci(r.ubus);
	const loaded = loadForm(uci, wirelessSettings);
	const ctx = await loadWirelessContext(uci, loaded);
	// the form, the interfaces (with it), the radios
	assert.equal(r.requests.length, 3);
	assert.deepEqual(r.requests[1], ['uci.get', 'sewr-ext.guards']);
	assert.equal(r.requests[0].length, 2);
	assert.deepEqual(r.requests[2], [
		'iwinfo.info', 'iwinfo.freqlist', 'iwinfo.txpowerlist', 'iwinfo.info', 'iwinfo.freqlist', 'iwinfo.txpowerlist', 'iwinfo.countrylist',
	]);
	assert.deepEqual(ctx.networks, ['lan', 'guest', 'wan']);
	assert.deepEqual(Object.keys(ctx.radios), ['radio1']);
	assert.deepEqual(ctx.radios.radio1.txpower, [{ dbm: 10, mw: 10 }, { dbm: 20, mw: 100 }]);
	assert.deepEqual(ctx.countries, [['DE', 'DE – Germany'], ['US', 'US – United States']]);

	// no iwinfo object at all (or no ACL for it)
	const bare = new Uci(wirelessRouter(undefined).ubus);
	const none = await loadWirelessContext(bare, loadForm(bare, wirelessSettings));
	assert.deepEqual([none.radios, none.countries, none.networks], [{}, undefined, ['lan', 'guest', 'wan']]);
});

test('wireless form: radios and networks with their choices, from the hardware where it answers', async () => {
	const r = wirelessRouter(iwinfo);
	const form = new FormState(new Uci(r.ubus), wirelessSettings);
	await form.load();
	const [radios, nets] = form.state.sections;
	assert.deepEqual(radios.rows.map(x => [x.title, x.summary]), [
		['radio0', '2.4 GHz · channel 1 · HE20'], ['radio1', '5 GHz · channel 36 · HE80'],
	]);
	assert.deepEqual(nets.rows.map(x => [x.title, x.summary]), [
		['OpenWrt', 'radio0 · WPA2 · lan'], ['OpenWrt', 'radio1 · WPA2/WPA3 · lan'], ['Guest', 'radio0 · open · guest · off'],
	]);
	// radio1 answered: its channels and widths; radio0 didn't: the usual ones
	assert.deepEqual(field(form, RADIOS, 1, 'channel')!.choices!.map(([c]) => c), ['auto', '36', '40', '52', '100']);
	assert.deepEqual(field(form, RADIOS, 1, 'band')!.choices, [['5g', '5 GHz']]);
	assert.equal(field(form, RADIOS, 1, 'txpower')!.choices!.length, 3);
	assert.equal(field(form, RADIOS, 0, 'channel')!.choices!.length, 14);
	assert.deepEqual(field(form, RADIOS, 0, 'band')!.choices!.map(([b]) => b), ['2g', '5g', '6g']);
	assert.deepEqual(field(form, RADIOS, 0, 'country')!.choices!.map(([c]) => c), ['', 'DE', 'US']);
	// a network: radios by section name, interfaces from the network config
	assert.deepEqual(field(form, NETS, 0, 'device')!.choices, [['radio0', 'radio0 (2.4 GHz)'], ['radio1', 'radio1 (5 GHz)']]);
	assert.deepEqual(field(form, NETS, 0, 'network')!.choices, [['lan', 'lan'], ['guest', 'guest'], ['wan', 'wan']]);
	assert.deepEqual(nets.rows[0].values.network, ['lan']);
	assert.deepEqual(nets.rows[0].fields.map(f => f.option), ['device', 'mode', 'ssid', 'network', 'encryption', 'key', 'hidden', 'isolate', 'ieee80211r', 'disabled']);
	// open: no key field
	assert.ok(!field(form, NETS, 2, 'key'));
});

test('wireless form: a radio\'s channel and width have to fit its band', async () => {
	const r = wirelessRouter(undefined);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, wirelessSettings);
	await form.load();
	form.change(RADIOS, 'band', '5g', 0);
	form.blur(RADIOS, 'channel', 0);
	form.blur(RADIOS, 'htmode', 0);
	// channel 1 and HE20 are unchanged, but not for 5 GHz: the row's check says so
	assert.equal(form.state.valid, false);
	assert.deepEqual(form.state.sections[RADIOS].rows[0].errors, { channel: 'Not a channel for 5 GHz' });
	form.change(RADIOS, 'channel', '44', 0);
	assert.equal(form.state.valid, true); // HE20 is fine on 5 GHz
	form.change(RADIOS, 'htmode', 'VHT80', 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [
		['set', 'radio0', 'band', '5g'], ['set', 'radio0', 'channel', '44'], ['set', 'radio0', 'htmode', 'VHT80'],
	]);
	// back to 2.4 GHz with VHT80: not a width there
	form.change(RADIOS, 'band', '2g', 0);
	form.change(RADIOS, 'channel', 'auto', 0);
	await form.save();
	assert.match(form.state.saveError!, /aren't valid/);
	assert.equal((form.state.sections[RADIOS].rows[0].errors as Record<string, string>).htmode, 'Not a width for 2.4 GHz');
});

test('wireless form: the key shows for WPA and SAE, is checked, and goes when the network is made open', async () => {
	const r = wirelessRouter(undefined);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, wirelessSettings, { changes: new Changes(uci) });
	await form.load();
	assert.equal(field(form, NETS, 0, 'key')!.secret, true);
	form.change(NETS, 'key', 'short', 0);
	form.blur(NETS, 'key', 0);
	assert.equal(form.state.sections[NETS].rows[0].errors.key, '8 to 63 characters (or the key as 64 hex digits)');
	form.change(NETS, 'key', '', 0);
	assert.equal(form.state.sections[NETS].rows[0].errors.key, 'Required');

	// open: the key field goes, and Save removes the key (no stale secret)
	form.change(NETS, 'encryption', 'none', 0);
	assert.ok(!field(form, NETS, 0, 'key'));
	assert.ok(form.state.valid);
	// and back before saving: the old key is there again, nothing to remove
	form.change(NETS, 'encryption', 'psk2', 0);
	assert.equal(form.state.sections[NETS].rows[0].values.key, '');
	form.reset();
	assert.equal(form.state.sections[NETS].rows[0].values.key, 'correct horse battery');
	form.change(NETS, 'encryption', 'sae', 0);
	assert.equal(form.state.dirty, true);
	form.change(NETS, 'encryption', 'psk2', 0);
	assert.equal(form.state.dirty, false);

	form.change(NETS, 'encryption', 'owe', 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'default_radio0', 'encryption', 'owe'], ['remove', 'default_radio0', 'key']]);

	// a network open as loaded with a key left over (LuCI keeps it): left alone
	const stale = wirelessRouter(undefined, [radio0, { ...guest, key: 'left over' }]);
	const f2 = new FormState(new Uci(stale.ubus), wirelessSettings);
	await f2.load();
	f2.change(NETS, 'ssid', 'Visitors', 0);
	assert.equal(await f2.save(), true);
	assert.deepEqual(stale.changes('wireless'), [['set', 'wifinet2', 'ssid', 'Visitors']]);
	// a cipher after the encryption still has a key
	const cipher = wirelessRouter(undefined, [radio0, { ...home2, encryption: 'psk2+ccmp' }]);
	const f3 = new FormState(new Uci(cipher.ubus), wirelessSettings);
	await f3.load();
	assert.ok(field(f3, NETS, 0, 'key'));
	assert.deepEqual(field(f3, NETS, 0, 'encryption')!.choices!.at(-1), ['psk2+ccmp', 'psk2+ccmp']);
	assert.equal(f3.state.sections[NETS].rows[0].summary, 'radio0 · WPA2 · lan');
});

test('wireless form: add and remove networks', async () => {
	const r = wirelessRouter(undefined);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, wirelessSettings, { changes: new Changes(uci) });
	await form.load();
	const row = form.add(NETS);
	assert.equal(row, 3);
	const added = form.state.sections[NETS].rows[row];
	const { device, mode, ssid, network: nets, encryption, key, hidden, isolate, disabled } = added.values;
	assert.deepEqual({ device, mode, ssid, nets, encryption, key, hidden, isolate, disabled }, {
		device: '', mode: 'ap', ssid: '', nets: ['lan'], encryption: 'sae-mixed', key: '', hidden: '0', isolate: '0', disabled: '0',
	});
	assert.equal(added.title, 'New network');
	// it needs a radio, a name and a key
	await form.save();
	assert.deepEqual(form.state.sections[NETS].rows[row].errors, { device: 'Required', ssid: 'Required', key: 'Required' });
	form.change(NETS, 'device', 'radio1', row);
	form.change(NETS, 'ssid', 'Lab', row);
	form.change(NETS, 'key', 'lab-password-1', row);
	form.change(NETS, 'network', ['lan', 'guest'], row);
	form.remove(NETS, 2); // the guest network
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [
		['remove', 'wifinet2'],
		['add', 'cfg000001', 'wifi-iface'],
		['set', 'cfg000001', 'device', 'radio1'],
		['set', 'cfg000001', 'mode', 'ap'],
		['set', 'cfg000001', 'ssid', 'Lab'],
		['remove', 'cfg000001', 'network'], ['list-add', 'cfg000001', 'network', 'lan'], ['list-add', 'cfg000001', 'network', 'guest'],
		['set', 'cfg000001', 'encryption', 'sae-mixed'],
		['set', 'cfg000001', 'key', 'lab-password-1'],
	]);
	assert.deepEqual(form.state.sections[NETS].rows.map(x => x.title), ['OpenWrt', 'OpenWrt', 'Lab']);
});

test('wireless form: modes other than AP and client show, but only their radio, interfaces and switch', async () => {
	const mesh = { '.anonymous': true, '.type': 'wifi-iface', '.name': 'cfg053579', device: 'radio1', mode: 'mesh', mesh_id: 'm', encryption: 'sae-mixed', key: 'meshpassword' };
	const r = wirelessRouter(undefined, [radio0, radio1, mesh]);
	const loaded = await loadForm(new Uci(r.ubus), wirelessSettings);
	const [, [row]] = checkForm(wirelessSettings, loaded, editRows(loaded));
	assert.deepEqual(row.fields.map(f => f.option), ['device', 'mode', 'network', 'disabled']);
	assert.deepEqual(row.fields[1].choices!.at(-1), ['mesh', 'mesh']);
	assert.deepEqual(row.errors, {});
});

test('wireless form: no ACL for iwinfo or the network config leaves the choices it can make', async () => {
	const r = wirelessRouter(undefined);
	r.override = c => (c.object === 'iwinfo' || (c.object === 'uci' && c.params?.config === 'network') ? { error: { code: -32002, message: 'Access denied' } } : undefined);
	const form = new FormState(new Uci(r.ubus), wirelessSettings);
	await form.load();
	assert.equal(form.state.loaded, true);
	assert.equal(form.state.loadError, undefined);
	assert.equal(field(form, RADIOS, 1, 'channel')!.choices!.length, 29);
	// the interfaces: only those the network already has
	assert.deepEqual(field(form, NETS, 0, 'network')!.choices, [['lan', 'lan']]);
});

test('before applying: what wireless changes do to devices on Wi-Fi', () => {
	assert.equal(wirelessApplyNote({ dhcp: [['set', 'lan', 'start', '10']] }, 90, WEB_CLIENT), undefined);
	assert.match(wirelessApplyNote({ wireless: [['set', 'radio0', 'channel', '6']] }, 90, WEB_CLIENT)!, /restarts Wi-Fi/);
	assert.match(wirelessApplyNote({ wireless: [['set', 'radio0', 'txpower', '10'], ['set', 'default_radio0', 'key', 'x']] }, 90, WEB_CLIENT)!, /cut devices off.*within 90 s/);
	assert.match(wirelessApplyNote({ wireless: [['remove', 'wifinet2']] }, 60, WEB_CLIENT)!, /within 60 s/);
	assert.match(wirelessApplyNote({ wireless: [['remove', 'wifinet2', 'isolate']] }, 90, WEB_CLIENT)!, /restarts/);
});

// --- regressions

test('a field an edit brings on screen blocks Save until it\'s valid: no key after none → psk2, no SSID after mesh → AP', async () => {
	const r = wirelessRouter(undefined);
	const form = new FormState(new Uci(r.ubus), wirelessSettings);
	await form.load();
	form.change(NETS, 'encryption', 'psk2', 2); // the open guest network
	assert.equal(form.state.valid, false);
	assert.equal(await form.save(), false);
	assert.equal(form.state.sections[NETS].rows[2].errors.key, 'Required');
	assert.deepEqual(r.changes('wireless'), []);
	form.change(NETS, 'key', 'guest-password', 2);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'wifinet2', 'encryption', 'psk2'], ['set', 'wifinet2', 'key', 'guest-password']]);

	const mesh = { '.anonymous': true, '.type': 'wifi-iface', '.name': 'cfg053579', device: 'radio1', mode: 'mesh', mesh_id: 'm', encryption: 'none' };
	const m = wirelessRouter(undefined, [radio0, radio1, mesh]);
	const f2 = new FormState(new Uci(m.ubus), wirelessSettings);
	await f2.load();
	f2.change(NETS, 'mode', 'ap', 0);
	assert.equal(await f2.save(), false);
	assert.equal(f2.state.sections[NETS].rows[0].errors.ssid, 'Required');
});

test('a WEP network\'s key slot isn\'t a password: switched to WPA2 it needs one, and its WEP keys go', async () => {
	const wep = { ...home2, encryption: 'wep-open', key: '1', key1: 's:12345', key3: 's:abcde' };
	const r = wirelessRouter(undefined, [radio0, wep]);
	const form = new FormState(new Uci(r.ubus), wirelessSettings);
	await form.load();
	assert.equal(form.state.sections[NETS].rows[0].values.key, '');
	assert.ok(!field(form, NETS, 0, 'key'));
	assert.equal(form.state.sections[NETS].rows[0].values.key1, 's:12345');
	// an edit elsewhere leaves the slot alone
	form.change(NETS, 'ssid', 'Old', 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'default_radio0', 'ssid', 'Old']]);
	form.change(NETS, 'encryption', 'psk2', 0);
	assert.equal(await form.save(), false);
	assert.equal(form.state.sections[NETS].rows[0].errors.key, 'Required');
	form.change(NETS, 'key', 'new-password', 0);
	assert.equal(await form.save(), true);
	// as LuCI: the WEP keys removed (those set)
	assert.deepEqual(r.changes('wireless').slice(1), [
		['set', 'default_radio0', 'encryption', 'psk2'], ['set', 'default_radio0', 'key', 'new-password'],
		['remove', 'default_radio0', 'key1'], ['remove', 'default_radio0', 'key3'],
	]);
});

test('passwords and SSIDs are saved as typed, spaces included', async () => {
	const r = wirelessRouter(undefined);
	const form = new FormState(new Uci(r.ubus), wirelessSettings);
	await form.load();
	form.change(NETS, 'key', ' my pass word ', 0);
	form.change(NETS, 'ssid', ' Home ', 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'default_radio0', 'ssid', ' Home '], ['set', 'default_radio0', 'key', ' my pass word ']]);
	// a space more is a change too
	form.change(NETS, 'key', ' my pass word  ', 0);
	assert.equal(form.state.dirty, true);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless').at(-1), ['set', 'default_radio0', 'key', ' my pass word  ']);
});

test('SAE takes a password, not a key in hex', async () => {
	const r = wirelessRouter(undefined);
	const form = new FormState(new Uci(r.ubus), wirelessSettings);
	await form.load();
	form.change(NETS, 'key', 'ab'.repeat(32), 1); // sae-mixed
	assert.equal(await form.save(), false);
	assert.match(form.state.sections[NETS].rows[1].errors.key, /SAE.*not a key as 64 hex digits/);
	form.change(NETS, 'encryption', 'psk2', 1);
	assert.equal(await form.save(), true);
});

test('a radio\'s loaded channel and width stay acceptable when something else changes', async () => {
	// HT40+ (never in iwinfo's list), 2.4 GHz channel 14, a channel not in the radio's list
	const odd = { ...radio0, htmode: 'HT40+', channel: '14' };
	const r = wirelessRouter(iwinfo, [odd, home2, { ...radio1, channel: '149' }, home5]);
	const form = new FormState(new Uci(r.ubus), wirelessSettings);
	await form.load();
	form.change(RADIOS, 'txpower', '10', 0);
	form.change(RADIOS, 'disabled', '1', 1);
	assert.ok(form.state.valid);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'radio0', 'txpower', '10'], ['set', 'radio1', 'disabled', '1']]);
	// the width changed: checked against the band
	form.change(RADIOS, 'htmode', 'HT40-', 0);
	assert.ok(form.state.valid);
	form.change(RADIOS, 'band', '5g', 0);
	form.change(RADIOS, 'channel', '36', 0);
	assert.ok(form.state.valid); // HT40- fits 5 GHz
	// a new country: the radio's list is the old country's, so the band's usual one counts
	form.reset();
	form.change(RADIOS, 'country', 'US', 1);
	form.change(RADIOS, 'channel', '165', 1);
	assert.ok(form.state.valid);
	form.change(RADIOS, 'country', 'DE', 1);
	assert.equal(form.state.valid, false); // 165 isn't in radio1's own list
});

test('notices name a radio by its section', async () => {
	const r = wirelessRouter(undefined);
	const form = new FormState(new Uci(r.ubus), wirelessSettings);
	await form.load();
	form.change(RADIOS, 'channel', '11', 0);
	// changed elsewhere: the edit is dropped and said
	r.override = c => (c.object === 'uci' && c.method === 'get' && c.params.type === 'wifi-device'
		? { result: [0, { values: { radio0: { ...radio0, '.index': 0, channel: '6' }, radio1: { ...radio1, '.index': 2 } } }] } : undefined);
	await form.load();
	assert.match(form.state.notice!, /“radio0”/);
});

test('a network with per-station keys (no key option) can be edited', async () => {
	// psk2 without a key: hostapd takes wpa_psk_file / wifi-station keys
	const ppsk = { ...home2, key: undefined, wpa_psk_file: '/etc/hostapd.wpa_psk' };
	delete ppsk.key;
	const r = wirelessRouter(undefined, [radio0, ppsk]);
	const form = new FormState(new Uci(r.ubus), wirelessSettings);
	await form.load();
	form.change(NETS, 'disabled', '1', 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'default_radio0', 'disabled', '1']]);
});

test('an SAE network with a key in hex stays editable; the check speaks once encryption or key change', async () => {
	const hex = 'ab'.repeat(32);
	const r = wirelessRouter(undefined, [radio0, { ...home5, device: 'radio0', key: hex }]);
	const form = new FormState(new Uci(r.ubus), wirelessSettings);
	await form.load();
	form.change(NETS, 'disabled', '1', 0);
	assert.equal(await form.save(), true);
	form.change(NETS, 'disabled', '0', 0);
	assert.equal(await form.save(), true);
	form.change(NETS, 'encryption', 'sae', 0);
	assert.equal(await form.save(), false);
	assert.match(form.state.sections[NETS].rows[0].errors.key, /SAE/);
});

test('an edit of only spaces in the SSID survives a reload', async () => {
	const r = wirelessRouter(undefined);
	const form = new FormState(new Uci(r.ubus), wirelessSettings);
	await form.load();
	form.change(NETS, 'ssid', 'OpenWrt ', 0);
	await form.load();
	assert.equal(form.state.sections[NETS].rows[0].values.ssid, 'OpenWrt ');
	assert.equal(form.state.dirty, true);
});

// --- what the build has (sewr-ext guards), EAP and 802.11r

const guards = (answers: Record<string, boolean | null>) => ({
	'sewr-ext.guards': (p: any) => ({ result: [0, { answers: p.guards.map((g: any) => answers[g.value] ?? null) }] }),
});
const noSae = { 'hostapd:sae': false, 'hostapd:owe': false, 'wpa_supplicant:sae': true, 'wpa_supplicant:owe': true };
const encryptions = (f: FormState<any>, row: number) => field(f, NETS, row, 'encryption')!.choices!.map(([c]) => c);
async function loaded(replies: Record<string, (p: any) => object> | undefined, wireless?: Section[]) {
	const r = wirelessRouter(replies, wireless);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, wirelessSettings, { changes: new Changes(uci) });
	await form.load();
	return { r, form };
}
const eapNet = {
	'.anonymous': false, '.type': 'wifi-iface', '.name': 'corp', device: 'radio0', mode: 'ap', ssid: 'Corp', encryption: 'wpa2',
	auth_server: ['10.0.0.2'], auth_secret: 'radius-secret', network: 'lan',
};

test('features: only a definite answer counts', () => {
	assert.deepEqual(parseFeatures({ ok: true, data: { answers: [true, false, null, 'x', 1] } }), { 'hostapd:sae': true, 'hostapd:owe': false });
	assert.deepEqual(parseFeatures({ ok: true, data: { answers: 'x' } }), {});
	assert.deepEqual(parseFeatures({ ok: true, data: {} }), {});
	assert.deepEqual(parseFeatures({ ok: false, error: new Error('x') as any }), {});
});

test('SAE and OWE: hidden where the build definitely lacks them, by the mode\'s program', async () => {
	const { form } = await loaded(guards(noSae), [radio0, home2, { ...guest, encryption: 'none' }, { ...home2, '.name': 'c', mode: 'sta' }]);
	assert.deepEqual(encryptions(form, 0).slice(0, 3), ['psk2', 'psk-mixed', 'none']);
	assert.ok(!encryptions(form, 0).some(c => /sae|owe/.test(c)));
	// a client: wpa_supplicant's, which has them
	assert.deepEqual(encryptions(form, 2).slice(0, 2), ['sae', 'sae-mixed']);
	assert.ok(encryptions(form, 2).includes('owe'));
	form.change(NETS, 'mode', 'ap', 2);
	assert.ok(!encryptions(form, 2).includes('sae'));
});

for (const [what, replies] of Object.entries({
	'no sewr-ext (an older sewr)': undefined,
	'nothing it can tell': guards({}),
	'a login that may not ask': { 'sewr-ext.guards': () => ({ error: { code: -32002, message: 'Access denied' } }) },
	'a reply that is no list': { 'sewr-ext.guards': () => ({ result: [0, { answers: 'x' }] }) },
	'a reply that stops short': { 'sewr-ext.guards': () => ({ result: [0, { answers: [] }] }) },
})) test(`unknown stays offered: ${what}`, async () => {
	const { form } = await loaded(replies);
	assert.deepEqual(encryptions(form, 0).slice(0, 6), ['sae', 'sae-mixed', 'psk2', 'psk-mixed', 'owe', 'none']);
	assert.ok(encryptions(form, 0).includes('wpa2'));
	assert.ok(field(form, NETS, 0, 'ieee80211r'));
	const row = form.add(NETS);
	assert.equal(form.state.sections[NETS].rows[row].values.encryption, 'sae-mixed');
});

test('a context that failed altogether: all offered, a new network the strongest', async () => {
	const r = wirelessRouter(undefined);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, { ...wirelessSettings, context: () => Promise.reject(new Error('x')) });
	await form.load();
	assert.equal(form.context, undefined);
	assert.ok(encryptions(form, 0).includes('sae'));
	const row = form.add(NETS);
	assert.equal(form.state.sections[NETS].rows[row].values.encryption, 'sae-mixed');
});

test('a saved network keeps an encryption the build lacks: shown with its label, nothing rewritten, no error', async () => {
	const { r, form } = await loaded(guards(noSae), [radio0, radio1, { ...home5, device: 'radio0' }, { ...home5, '.name': 'o', encryption: 'owe', key: undefined, ssid: 'Open' }, { ...home2, '.name': 'c', encryption: 'sae+ccmp' }]);
	assert.ok(field(form, NETS, 0, 'encryption')!.choices!.some(([c, l]) => c === 'sae-mixed' && /mixed mode/.test(l)));
	assert.ok(!encryptions(form, 0).includes('sae'));
	assert.ok(field(form, NETS, 1, 'encryption')!.choices!.some(([c, l]) => c === 'owe' && /OWE/.test(l)));
	assert.ok(encryptions(form, 2).includes('sae+ccmp'));
	assert.equal(form.state.sections[NETS].rows[0].summary, 'radio0 · WPA2/WPA3 · lan');
	assert.equal(form.state.valid, true);
	form.change(NETS, 'ssid', 'Renamed', 0);
	form.change(NETS, 'ssid', 'Renamed too', 2);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'default_radio1', 'ssid', 'Renamed'], ['set', 'c', 'ssid', 'Renamed too']]);
});

test('an encryption the build lacks: left, it can be taken back; another mode can\'t keep it', async () => {
	const { form } = await loaded(guards({ 'wpa_supplicant:sae': false }), [radio0, { ...home5, device: 'radio0' }]);
	form.change(NETS, 'encryption', 'psk2', 0);
	form.change(NETS, 'encryption', 'sae-mixed', 0);
	assert.equal(form.state.valid, true);
	form.change(NETS, 'mode', 'sta', 0);
	assert.equal(form.state.valid, false);
	form.blur(NETS, 'encryption', 0);
	assert.match(form.state.sections[NETS].rows[0].errors.encryption, /wpa_supplicant doesn't have it/);
	form.change(NETS, 'encryption', 'psk2', 0);
	assert.equal(form.state.valid, true);
});

test('a new network: the strongest encryption offered, worked out when it\'s added; an answer after it isn\'t silently taken', async () => {
	let answers: Record<string, boolean | null> = {};
	const r = wirelessRouter({ 'sewr-ext.guards': (p: any) => guards(answers)['sewr-ext.guards'](p) });
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, wirelessSettings, { changes: new Changes(uci) });
	await form.load();
	const row = form.add(NETS);
	assert.equal(form.state.sections[NETS].rows[row].values.encryption, 'sae-mixed');
	assert.equal(wirelessSettings.sections[NETS].fields.find(f => f.option === 'encryption')!.default, 'none');
	answers = noSae;
	form.change(NETS, 'device', 'radio0', row);
	form.change(NETS, 'ssid', 'Lab', row);
	form.change(NETS, 'key', 'lab-password-1', row);
	await form.load();
	// carried over: the value it has, which Save now refuses, said
	assert.equal(form.state.sections[NETS].rows[row].values.encryption, 'sae-mixed');
	assert.equal(form.state.valid, false);
	assert.equal(await form.save(), false);
	assert.equal(form.state.sections[NETS].rows[row].errors.encryption, 'Not one of the choices');
	assert.deepEqual(r.changes('wireless'), []);
	form.change(NETS, 'encryption', 'psk2', row);
	assert.equal(form.state.valid, true);
	const next = form.add(NETS);
	assert.equal(form.state.sections[NETS].rows[next].values.encryption, 'psk2');
});

test('EAP on an access point: offered by hostapd, its servers staged; on a client by wpa_supplicant', async () => {
	const { r, form } = await loaded(guards({ 'hostapd:eap': true, 'wpa_supplicant:eap': false }));
	assert.deepEqual(encryptions(form, 0).slice(-3), ['wpa3', 'wpa3-mixed', 'wpa2']);
	form.change(NETS, 'encryption', 'wpa2', 0);
	assert.ok(!field(form, NETS, 0, 'key'), 'no password');
	assert.deepEqual(form.state.sections[NETS].rows[0].fields.map(f => f.option).slice(4, 11),
		['encryption', 'auth_server', 'auth_port', 'auth_secret', 'acct_server', 'acct_port', 'acct_secret']);
	assert.equal(form.state.valid, false);
	assert.equal(await form.save(), false);
	assert.deepEqual(form.state.sections[NETS].rows[0].errors, { auth_server: 'Add at least one entry', auth_secret: 'Required' });
	form.change(NETS, 'auth_server', ['10.0.0.2'], 0);
	form.change(NETS, 'auth_secret', 'a secret', 0);
	form.change(NETS, 'nasid', 'ap1', 0);
	assert.equal(form.state.sections[NETS].rows[0].summary, 'radio0 · WPA2-EAP · lan');
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [
		['set', 'default_radio0', 'encryption', 'wpa2'],
		['remove', 'default_radio0', 'auth_server'], ['list-add', 'default_radio0', 'auth_server', '10.0.0.2'],
		['set', 'default_radio0', 'auth_secret', 'a secret'], ['set', 'default_radio0', 'nasid', 'ap1'], ['remove', 'default_radio0', 'key'],
	]);
	form.change(NETS, 'mode', 'sta', 0);
	assert.equal(encryptions(form, 0).includes('wpa3'), false);
	assert.equal(form.state.valid, false, 'wpa_supplicant lacks it');
});

test('EAP as a client: its method, identity and files; the values kept to what hostapd\'s and wpa_supplicant\'s files can hold', async () => {
	const { form } = await loaded(undefined);
	form.change(NETS, 'mode', 'sta', 0);
	form.change(NETS, 'encryption', 'wpa2', 0);
	const shown = () => form.state.sections[NETS].rows[0].fields.map(f => f.option);
	assert.ok(['eap_type', 'identity', 'ca_cert'].every(o => shown().includes(o)) && !shown().includes('auth_server'));
	assert.ok(!shown().includes('password'));
	form.change(NETS, 'eap_type', 'peap', 0);
	assert.ok(['auth', 'anonymous_identity', 'password'].every(o => shown().includes(o)) && !shown().includes('client_cert'));
	form.change(NETS, 'eap_type', 'tls', 0);
	assert.ok(['client_cert', 'private_key', 'private_key_passwd'].every(o => shown().includes(o)) && !shown().includes('password'));
	for (const [o, bad, good] of [['identity', 'a"b', 'a b'], ['ca_cert', '/etc/a"b', '/etc/ab'], ['private_key_passwd', 'x\ny', 'x y']]) {
		form.blur(NETS, o, 0);
		form.change(NETS, o, bad, 0);
		assert.ok(form.state.sections[NETS].rows[0].errors[o], o);
		form.change(NETS, o, good, 0);
		assert.equal(form.state.sections[NETS].rows[0].errors[o], undefined, o);
	}
	// the secrets are marked for the bar
	for (const o of ['auth_secret', 'acct_secret', 'password', 'private_key_passwd']) assert.equal(allFields(wirelessSettings.sections[NETS]).find(f => f.option === o)!.secret, true);
});

test('a saved EAP network: stays editable on a build without EAP, under no rule it wasn\'t saved with, its fields cleared only by leaving EAP', async () => {
	const legacy = { '.anonymous': false, '.type': 'wifi-iface', '.name': 'old', device: 'radio0', mode: 'ap', ssid: 'Old', encryption: 'wpa2', server: '10.0.0.3', port: '1645', key: 'legacy-secret' };
	const inner = { '.anonymous': false, '.type': 'wifi-iface', '.name': 'own', device: 'radio0', mode: 'ap', ssid: 'Own', encryption: 'wpa2', hostapd_bss_options: ['eap_server=1'] };
	const { r, form } = await loaded(guards({ 'hostapd:eap': false }), [radio0, eapNet, legacy, inner, home2]);
	assert.ok(field(form, NETS, 0, 'encryption')!.choices!.some(([c, l]) => c === 'wpa2' && /WPA-Enterprise/.test(l)));
	assert.ok(!encryptions(form, 0).includes('wpa3'));
	assert.ok(!encryptions(form, 3).includes('wpa2'));
	assert.ok(field(form, NETS, 0, 'auth_server'));
	assert.equal(form.state.valid, true);
	form.change(NETS, 'ssid', 'Corp 2', 0);
	form.change(NETS, 'ssid', 'Old 2', 1);
	form.change(NETS, 'ssid', 'Own 2', 2);
	assert.equal(form.state.valid, true, 'neither older names nor hostapd\'s own EAP (no server, no secret) ask for one');
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'corp', 'ssid', 'Corp 2'], ['set', 'old', 'ssid', 'Old 2'], ['set', 'own', 'ssid', 'Own 2']]);
	// emptied: not any more
	form.change(NETS, 'auth_server', [], 0);
	assert.equal(form.state.valid, false);
	form.reset();
	// left for WPA2-PSK: no server stays, which would turn on hostapd's MAC checks
	form.change(NETS, 'encryption', 'psk2', 0);
	form.change(NETS, 'key', 'a-new-password', 0);
	// left for open, older names too, the secret among them
	form.change(NETS, 'encryption', 'none', 1);
	assert.equal(await form.save(), true);
	const after = r.changes('wireless').map(c => c.join(' '));
	for (const c of ['remove corp auth_server', 'remove corp auth_secret', 'remove old key', 'remove old server', 'remove old port']) assert.ok(after.includes(c), `${c}: ${after.join('; ')}`);
});

test('a client can\'t have wpa3-mixed (neither reader sets a key_mgmt for it): not offered, kept as loaded, refused when a network becomes a client', async () => {
	const sta = { ...home2, '.name': 'c', mode: 'sta', encryption: 'wpa3-mixed', eap_type: 'tls', identity: 'x' };
	const apm = { ...eapNet, '.name': 'a', encryption: 'wpa3-mixed+ccmp' };
	const { r, form } = await loaded(undefined, [radio0, sta, apm, home2]);
	assert.ok(encryptions(form, 0).includes('wpa3-mixed'), 'as loaded');
	assert.ok(field(form, NETS, 0, 'encryption')!.choices!.some(([c, l]) => c === 'wpa3-mixed' && /mixed/.test(l)));
	form.change(NETS, 'ssid', 'Renamed', 0);
	assert.equal(form.state.valid, true);
	form.change(NETS, 'mode', 'sta', 2);
	assert.ok(!encryptions(form, 2).includes('wpa3-mixed'));
	assert.ok(encryptions(form, 2).includes('wpa3'));
	form.change(NETS, 'mode', 'sta', 1);
	assert.equal(form.state.valid, false);
	form.blur(NETS, 'encryption', 1);
	assert.match(form.state.sections[NETS].rows[1].errors.encryption, /A client can't use it/);
	form.change(NETS, 'mode', 'ap', 1);
	form.change(NETS, 'mode', 'ap', 2);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'c', 'ssid', 'Renamed']]);
});

test('a new network flipped to a client: its encryption goes with it where the client has it, else Save says so', async () => {
	const has = await loaded(undefined);
	const row = has.form.add(NETS);
	has.form.change(NETS, 'mode', 'sta', row);
	assert.ok(encryptions(has.form, row).includes('sae-mixed'));
	assert.equal(has.form.state.sections[NETS].rows[row].values.encryption, 'sae-mixed');
	const lacks = await loaded(guards({ 'wpa_supplicant:sae': false }));
	const at = lacks.form.add(NETS);
	lacks.form.change(NETS, 'mode', 'sta', at);
	lacks.form.change(NETS, 'device', 'radio0', at);
	lacks.form.change(NETS, 'ssid', 'Up', at);
	lacks.form.change(NETS, 'key', 'lab-password-1', at);
	assert.equal(await lacks.form.save(), false);
	assert.equal(lacks.form.state.sections[NETS].rows[at].errors.encryption, 'Not one of the choices');
	lacks.form.change(NETS, 'encryption', 'psk2', at);
	assert.equal(await lacks.form.save(), true);
});

test('RADIUS servers: addresses, as hostapd takes them; a saved name stays through other edits', async () => {
	const named = { ...eapNet, auth_server: ['radius.lan'], acct_server: ['acct.lan'], acct_secret: 's' };
	const { r, form } = await loaded(undefined, [radio0, named]);
	form.change(NETS, 'ssid', 'Corp 2', 0);
	assert.equal(form.state.valid, true);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'corp', 'ssid', 'Corp 2']]);
	for (const o of ['auth_server', 'acct_server']) {
		form.change(NETS, o, ['other.lan'], 0);
		assert.equal(form.state.valid, false, o);
		form.change(NETS, o, ['10.0.0.9'], 0);
		assert.equal(form.state.valid, true, o);
	}
	form.change(NETS, 'auth_server', ['2001:db8::1'], 0);
	assert.equal(form.state.valid, true);
});

test('inner authentication by the method: what the ucode reader honours; a saved other value stays, labelled; moved, said', async () => {
	const ttls = { ...home2, '.name': 't', mode: 'sta', encryption: 'wpa2', eap_type: 'ttls', auth: 'PAP', identity: 'me', password: 'pw' };
	const { form } = await loaded(undefined, [radio0, ttls]);
	const auths = () => field(form, NETS, 0, 'auth')!.choices!.map(([c]) => c);
	assert.deepEqual(auths(), ['PAP', 'CHAP', 'MSCHAP', 'MSCHAPV2']);
	assert.equal(field(form, NETS, 0, 'auth')!.default, 'MSCHAPV2');
	form.change(NETS, 'eap_type', 'peap', 0);
	assert.deepEqual(auths().filter(c => c !== 'PAP'), ['MSCHAPV2', 'GTC', 'MD5']);
	assert.equal(form.state.valid, false);
	form.blur(NETS, 'auth', 0);
	assert.match(form.state.sections[NETS].rows[0].errors.auth, /Not with PEAP/);
	form.change(NETS, 'auth', 'GTC', 0);
	assert.equal(form.state.valid, true);
	// saved so: other edits don't ask, and it keeps a label
	const peap = await loaded(undefined, [radio0, { ...ttls, eap_type: 'peap', auth: 'EAP-MSCHAPV2' }]);
	assert.ok(field(peap.form, NETS, 0, 'auth')!.choices!.some(([c, l]) => c === 'EAP-MSCHAPV2' && l === 'EAP-MSCHAPv2'));
	peap.form.change(NETS, 'ssid', 'X', 0);
	assert.equal(peap.form.state.valid, true);
	assert.equal(await peap.form.save(), true);
	assert.deepEqual(peap.r.changes('wireless'), [['set', 't', 'ssid', 'X']]);
});

test('a TLS client\'s key: both readers\' names written, in step, read from either; an untouched row stages nothing', async () => {
	const ours = { ...home2, '.name': 'p', mode: 'sta', encryption: 'wpa2', eap_type: 'tls', identity: 'me', client_cert: '/c', key: undefined };
	const { r, form } = await loaded(undefined, [radio0,
		{ ...ours, priv_key: '/old', priv_key_pwd: 'one' }, { ...ours, '.name': 'q', private_key: '/new', private_key_passwd: 'two' }, { ...ours, '.name': 'u', priv_key: '/u' }]);
	assert.equal(form.state.sections[NETS].rows[0].values.private_key, '/old');
	assert.equal(form.state.sections[NETS].rows[1].values.private_key, '/new');
	form.change(NETS, 'ssid', 'Renamed', 2);
	form.change(NETS, 'private_key', '/k', 0);
	form.change(NETS, 'private_key_passwd', 'pw', 1);
	assert.equal(await form.save(), true);
	const after = r.changes('wireless').map(c => c.join(' '));
	assert.deepEqual([...after].sort(), ['set p priv_key /k', 'set p private_key /k', 'set q priv_key_pwd pw', 'set q private_key_passwd pw', 'set u ssid Renamed'].sort());
	const fresh = await loaded(undefined, [radio0]);
	const row = fresh.form.add(NETS);
	for (const [o, v] of Object.entries({ device: 'radio0', mode: 'sta', ssid: 'N', encryption: 'wpa2', eap_type: 'tls', identity: 'me', client_cert: '/c', private_key: '/k', private_key_passwd: 'pw' })) fresh.form.change(NETS, o, v, row);
	assert.equal(await fresh.form.save(), true);
	const made = fresh.r.changes('wireless').map(c => c.join(' '));
	for (const c of ['private_key /k', 'priv_key /k', 'private_key_passwd pw', 'priv_key_pwd pw']) assert.ok(made.some(x => x.endsWith(c)), c);
	for (const o of ['priv_key_pwd', 'private_key_passwd']) assert.ok(!describeChange('wireless', ['set', 's', o, 'hunter2']).includes('hunter2'), o);
});

test('802.11r isn\'t for EAP: ap.uc would derive its key from no secret. Not offered there, refused moving onto it, a saved one kept', async () => {
	const { r, form } = await loaded(undefined, [radio0, eapNet, { ...home2, ieee80211r: '1', mobility_domain: 'ab12' }, { ...eapNet, '.name': 'kept', ieee80211r: '1', mobility_domain: 'ab12' }]);
	assert.ok(!field(form, NETS, 0, 'ieee80211r'));
	// a PSK network with it on moved to EAP
	form.change(NETS, 'encryption', 'wpa2', 1);
	form.change(NETS, 'auth_server', ['10.0.0.2'], 1);
	form.change(NETS, 'auth_secret', 's', 1);
	assert.equal(form.state.valid, false);
	form.blur(NETS, 'ieee80211r', 1);
	assert.match(form.state.sections[NETS].rows[1].errors.ieee80211r, /Not with EAP/);
	form.change(NETS, 'ieee80211r', '0', 1);
	assert.equal(form.state.valid, true);
	form.reset();
	// on EAP as saved: shown so it can go, kept through other edits
	assert.equal(field(form, NETS, 2, 'ieee80211r')!.type, 'flag');
	form.change(NETS, 'ssid', 'Renamed', 2);
	assert.equal(form.state.valid, true);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'kept', 'ssid', 'Renamed']]);
	// an edit on a PSK network taken along: held back, nothing written
	const on = await loaded(undefined);
	on.form.change(NETS, 'ieee80211r', '1', 0);
	on.form.change(NETS, 'encryption', 'wpa2', 0);
	assert.ok(!field(on.form, NETS, 0, 'ieee80211r'));
	assert.ok(!field(on.form, NETS, 0, 'mobility_domain'));
	on.form.change(NETS, 'auth_server', ['10.0.0.2'], 0);
	on.form.change(NETS, 'auth_secret', 's', 0);
	assert.equal(await on.form.save(), true);
	assert.ok(!on.r.changes('wireless').some(c => c[2] === 'ieee80211r'));
});

test('a password: one line; a client\'s not as 64 hex digits, which ucode would quote; a saved one stands', async () => {
	assert.ok(v.wpaKey('abcdefgh\nfoo=bar'));
	const hex = 'ab'.repeat(32);
	const { form } = await loaded(undefined, [radio0, { ...home2, mode: 'sta', key: hex }, { ...home2, '.name': 'b', ssid: 'B' }]);
	form.change(NETS, 'ssid', 'X', 0);
	assert.equal(form.state.valid, true);
	form.change(NETS, 'mode', 'sta', 1);
	form.change(NETS, 'key', hex, 1);
	assert.equal(form.state.valid, false);
	form.blur(NETS, 'key', 1);
	assert.match(form.state.sections[NETS].rows[1].errors.key, /client needs a password/);
	form.change(NETS, 'mode', 'ap', 1);
	assert.equal(form.state.valid, true);
});

test('a 6 GHz radio: what hostapd refuses there isn\'t offered to an access point; unknown band as ever; saved stays', async () => {
	const six = { ...radio1, '.name': 'radio2', band: '6g' };
	const { form } = await loaded(undefined, [six, radio0, { ...home2, device: 'radio2' }, { ...home2, '.name': 'b', ssid: 'B' }, { ...home2, '.name': 'c', ssid: 'C', device: 'radio2', mode: 'sta' }]);
	assert.deepEqual(encryptions(form, 0).slice(0, 4), ['sae', 'sae-mixed', 'psk2', 'owe'], 'psk2 as loaded');
	assert.ok(encryptions(form, 1).includes('psk-mixed'));
	assert.ok(!encryptions(form, 0).includes('psk-mixed'));
	assert.ok(!encryptions(form, 0).includes('none'));
	assert.ok(!encryptions(form, 0).includes('wpa2'));
	assert.ok(encryptions(form, 0).includes('wpa3'));
	assert.ok(encryptions(form, 2).includes('psk-mixed'), 'a client');
	form.change(NETS, 'ssid', 'X', 0);
	assert.equal(form.state.valid, true);
	// moved onto it
	form.change(NETS, 'device', 'radio2', 1);
	assert.equal(form.state.valid, false);
	form.blur(NETS, 'encryption', 1);
	assert.match(form.state.sections[NETS].rows[1].errors.encryption, /6 GHz/);
	const none = await loaded(undefined, [{ ...radio0, band: undefined }, home2]);
	assert.ok(encryptions(none.form, 0).includes('psk-mixed'));
});

test('adding a RADIUS server to a saved EAP network asks for its secret', async () => {
	const { form } = await loaded(undefined, [radio0, { ...eapNet, auth_server: undefined, auth_secret: undefined }]);
	form.change(NETS, 'auth_server', ['10.0.0.2'], 0);
	assert.equal(form.state.valid, false);
	form.change(NETS, 'auth_secret', 's', 0);
	assert.equal(form.state.valid, true);
});

test('leaving EAP: a RADIUS secret under the older name isn\'t taken as the Wi-Fi password', async () => {
	const legacy = { '.anonymous': false, '.type': 'wifi-iface', '.name': 'old', device: 'radio0', mode: 'ap', ssid: 'Old', encryption: 'wpa2', server: '10.0.0.3', key: 'radius-shared-secret' };
	const { r, form } = await loaded(undefined, [radio0, legacy]);
	form.change(NETS, 'encryption', 'psk2', 0);
	assert.equal(form.state.valid, false);
	form.blur(NETS, 'key', 0);
	assert.match(form.state.sections[NETS].rows[0].errors.key, /old key under EAP/);
	form.change(NETS, 'key', 'a-real-password', 0);
	assert.equal(await form.save(), true);
	assert.ok(r.changes('wireless').some(c => c.join(' ') === 'set old key a-real-password'));
	// flipped to a client: the older names go too
	const flip = await loaded(undefined, [radio0, legacy]);
	flip.form.change(NETS, 'mode', 'sta', 0);
	flip.form.change(NETS, 'eap_type', 'tls', 0);
	flip.form.change(NETS, 'identity', 'me', 0);
	flip.form.change(NETS, 'client_cert', '/c', 0);
	flip.form.change(NETS, 'private_key', '/k', 0);
	assert.equal(await flip.form.save(), true);
	const after = flip.r.changes('wireless').map(c => c.join(' '));
	for (const c of ['remove old key', 'remove old server']) assert.ok(after.includes(c), after.join('; '));
});

test('a NAS identifier too long is said when a change brings 802.11r to it, whichever', async () => {
	const long = 'a'.repeat(60);
	const { form } = await loaded(undefined, [radio0, { ...home2, ieee80211r: '1', nasid: long, encryption: 'owe', key: undefined }]);
	form.change(NETS, 'encryption', 'psk2', 0);
	form.change(NETS, 'key', 'a-real-password', 0);
	assert.equal(form.state.valid, false);
	form.blur(NETS, 'nasid', 0);
	assert.match(form.state.sections[NETS].rows[0].errors.nasid, /48 bytes/);
});

test('a new client with wpa3-mixed says why', async () => {
	const { form } = await loaded(undefined);
	const row = form.add(NETS);
	form.change(NETS, 'encryption', 'wpa3-mixed', row);
	form.change(NETS, 'mode', 'sta', row);
	form.blur(NETS, 'encryption', row);
	assert.match(form.state.sections[NETS].rows[row].errors.encryption, /A client can't use it/);
});

for (const [what, list] of Object.entries({
	'no list': null,
	'a list without parts': { ext: { definitions: [], refused: [] }, guards: new Map(), access: new Map(), key: '' },
})) test(`the hook: a form on sewr's own parts isn't redefined when the first answer says the same: ${what}`, async () => {
	const states: unknown[] = [];
	let at = 0;
	const hooks = bindHooks({
		useState<S>(init: S | (() => S)) {
			const i = at++;
			if (!(i in states)) states[i] = typeof init === 'function' ? (init as () => S)() : init;
			return [states[i] as S, () => {}];
		},
		useEffect: effect => void effect(),
		useRef: <T>(current: T) => ({ current }),
	});
	const r = wirelessRouter(undefined);
	const uci = new Uci(r.ubus);
	const useForm = wirelessFormHook({ ...hooks, useStore: (s: Readable<any>) => (s as any).state } as never);
	const env = { ubus: r.ubus, onExpired: () => {}, changes: new Changes(uci), onEditing: () => {}, onRisk: () => {}, writable: true, ext: { ...NO_EXTENSIONS, list } };
	const { form } = useForm(env as never);
	const first = form.def;
	await form.load();
	await new Promise(go => setTimeout(go, 20));
	assert.equal(form.def, first);
});

test('802.11r brought into force on EAP by another route: a client made an access point, WPA made WPA2; refused; a saved one takes other edits', async () => {
	const client = { ...home2, '.name': 'c', mode: 'sta', encryption: 'wpa2', eap_type: 'peap', identity: 'me', password: 'pw', ieee80211r: '1' };
	const wpa = { ...eapNet, '.name': 'w', encryption: 'wpa', ieee80211r: '1' };
	const { form } = await loaded(undefined, [radio0, client, wpa, { ...eapNet, '.name': 'k', ieee80211r: '1' }]);
	form.change(NETS, 'mode', 'ap', 0);
	form.change(NETS, 'auth_server', ['10.0.0.2'], 0);
	form.change(NETS, 'auth_secret', 's', 0);
	form.change(NETS, 'encryption', 'wpa2', 1);
	form.blur(NETS, 'ieee80211r', 0);
	form.blur(NETS, 'ieee80211r', 1);
	assert.match(form.state.sections[NETS].rows[0].errors.ieee80211r, /Not with EAP/);
	assert.match(form.state.sections[NETS].rows[1].errors.ieee80211r, /Not with EAP/);
	form.reset();
	form.change(NETS, 'ssid', 'X', 2);
	assert.equal(form.state.valid, true);
});

test('6 GHz: refused by a change of mode, of radio or of the radio\'s band, where the edit is; nothing on an unchanged one', async () => {
	const six = { ...radio1, '.name': 'radio2', band: '6g' };
	const client = { ...home2, '.name': 'c', ssid: 'Up', device: 'radio2', mode: 'sta' };
	const { form } = await loaded(undefined, [six, radio0, client, { ...home2, ssid: 'Five' }, { ...home2, '.name': 'stay', ssid: 'Stay', device: 'radio2' }]);
	form.change(NETS, 'ssid', 'Renamed', 2);
	assert.equal(form.state.valid, true, 'unchanged radio and mode');
	form.change(NETS, 'ssid', 'Stay', 2);
	form.change(RADIOS, 'channel', '5', 0);
	assert.equal(form.state.valid, true, 'another edit of a 6 GHz radio with such a network');
	form.reset();
	form.change(NETS, 'mode', 'ap', 0);
	form.blur(NETS, 'encryption', 0);
	assert.match(form.state.sections[NETS].rows[0].errors.encryption, /6 GHz/);
	form.reset();
	form.change(RADIOS, 'band', '6g', 1);
	form.change(RADIOS, 'channel', '5', 1);
	form.change(RADIOS, 'htmode', 'HE20', 1);
	assert.equal(form.state.valid, false);
	form.blur(RADIOS, 'band', 1);
	assert.match(form.state.sections[RADIOS].rows[1].errors.band, /“Five”.*6 GHz/);
	form.change(NETS, 'encryption', 'sae', 1);
	assert.equal(form.state.sections[RADIOS].rows[1].errors.band, undefined);
	// a new row: the same reason
	const fresh = await loaded(guards({ 'hostapd:sae': false }), [six, radio0]);
	const row = fresh.form.add(NETS);
	fresh.form.change(NETS, 'device', 'radio2', row);
	fresh.form.blur(NETS, 'encryption', row);
	assert.match(fresh.form.state.sections[NETS].rows[row].errors.encryption, /6 GHz/);
});

test('a client taken through access point mode to wpa3-mixed and back: said too', async () => {
	const { form } = await loaded(undefined, [radio0, { ...home2, mode: 'sta' }]);
	form.change(NETS, 'mode', 'ap', 0);
	form.change(NETS, 'encryption', 'wpa3-mixed', 0);
	form.change(NETS, 'mode', 'sta', 0);
	assert.equal(form.state.valid, false);
	form.blur(NETS, 'encryption', 0);
	assert.match(form.state.sections[NETS].rows[0].errors.encryption, /A client can't use it/);
});

test('both pairs saved: ucode\'s name is read', async () => {
	const { form } = await loaded(undefined, [radio0, { ...home2, mode: 'sta', encryption: 'wpa2', eap_type: 'tls', private_key: '/ucode', priv_key: '/sh' }]);
	assert.equal(form.state.sections[NETS].rows[0].values.private_key, '/ucode');
});

test('NAS identifier: at most 48 bytes with fast roaming; a saved one stays', async () => {
	const { form } = await loaded(undefined, [radio0, home2]);
	form.change(NETS, 'ieee80211r', '1', 0);
	form.change(NETS, 'nasid', 'a'.repeat(48), 0);
	assert.equal(form.state.valid, true);
	form.change(NETS, 'nasid', 'é'.repeat(25), 0);
	assert.equal(form.state.valid, false);
	form.blur(NETS, 'nasid', 0);
	assert.match(form.state.sections[NETS].rows[0].errors.nasid, /48 bytes/);
	form.change(NETS, 'nasid', 'é'.repeat(24), 0);
	assert.equal(form.state.valid, true);
	const long = await loaded(undefined, [radio0, { ...home2, ieee80211r: '1', nasid: 'a'.repeat(60) }, { ...home2, '.name': 'b', ssid: 'B', nasid: 'a'.repeat(60) }]);
	long.form.change(NETS, 'ssid', 'X', 0);
	assert.equal(long.form.state.valid, true);
	long.form.change(NETS, 'ieee80211r', '1', 1);
	assert.equal(long.form.state.valid, false, 'without fast roaming it passed; with it, no');
});

test('a client\'s credentials: required once it needs them, not on a loaded network\'s other edits', async () => {
	const { form } = await loaded(undefined);
	form.change(NETS, 'mode', 'sta', 0);
	form.change(NETS, 'encryption', 'wpa2', 0);
	form.change(NETS, 'eap_type', 'peap', 0);
	assert.equal(await form.save(), false);
	assert.deepEqual(Object.keys(form.state.sections[NETS].rows[0].errors).sort(), ['identity', 'password']);
	form.change(NETS, 'eap_type', 'tls', 0);
	assert.deepEqual(Object.keys(form.state.sections[NETS].rows[0].errors).sort(), ['client_cert', 'identity', 'private_key']);
	const saved = { ...home2, '.name': 's', mode: 'sta', encryption: 'wpa2', eap_type: 'peap' };
	const old = await loaded(undefined, [radio0, saved, { ...saved, '.name': 't', eap_type: 'tls' }]);
	old.form.change(NETS, 'ssid', 'X', 0);
	old.form.change(NETS, 'ssid', 'Y', 1);
	assert.equal(old.form.state.valid, true);
	assert.deepEqual(old.form.state.sections[NETS].rows[0].errors, {});
	old.form.change(NETS, 'eap_type', 'ttls', 1);
	assert.equal(old.form.state.valid, false);
	const had = await loaded(undefined, [radio0, { ...saved, identity: 'me', password: 'pw' }]);
	had.form.change(NETS, 'identity', '', 0);
	assert.equal(had.form.state.valid, false, 'emptied');
});

test('an accounting server needs its secret; saved without one, other edits don\'t ask', async () => {
	const { form } = await loaded(undefined, [radio0, eapNet, { ...eapNet, '.name': 'x', acct_server: ['10.0.0.8'] }]);
	form.change(NETS, 'acct_server', ['10.0.0.8'], 0);
	assert.equal(form.state.valid, false);
	form.blur(NETS, 'acct_secret', 0);
	assert.match(form.state.sections[NETS].rows[0].errors.acct_secret, /Required/);
	form.change(NETS, 'acct_secret', 'a "quoted" secret', 0);
	assert.equal(form.state.valid, true, 'a line of hostapd\'s file: " is fine');
	form.change(NETS, 'ssid', 'X', 1);
	assert.equal(form.state.valid, true);
});

test('a client leaving EAP or a method: its credentials and secret don\'t stay in the file', async () => {
	const peap = { ...home2, '.name': 'p', mode: 'sta', encryption: 'wpa2', eap_type: 'peap', identity: 'me', password: 'pw', anonymous_identity: 'a', auth: 'PAP', key: undefined };
	const tls = { ...peap, '.name': 't', eap_type: 'tls', client_cert: '/c', priv_key: '/k', priv_key_pwd: 'z', password: undefined, auth: undefined };
	const { r, form } = await loaded(undefined, [radio0, peap, tls]);
	form.change(NETS, 'encryption', 'none', 0);
	form.change(NETS, 'eap_type', 'ttls', 1);
	form.change(NETS, 'password', 'pw2', 1);
	assert.equal(await form.save(), true);
	const after = r.changes('wireless').map(c => c.join(' '));
	for (const c of ['remove p eap_type', 'remove p identity', 'remove p password', 'remove p anonymous_identity', 'remove p auth', 'remove t client_cert', 'remove t priv_key', 'remove t priv_key_pwd']) assert.ok(after.includes(c), `${c}: ${after.join('; ')}`);
});

test('quotes: refused where a value is written between them (a client\'s), not in a line of hostapd\'s file', async () => {
	const { form } = await loaded(undefined, [radio0, eapNet]);
	form.change(NETS, 'auth_secret', 'a"b', 0);
	form.change(NETS, 'nasid', 'a"b', 0);
	assert.equal(form.state.valid, true);
	form.blur(NETS, 'auth_secret', 0);
	form.change(NETS, 'auth_secret', 'a\nb', 0);
	assert.equal(form.state.valid, false);
});

test('a field not offered once the answers came: its edit counts for nothing, its dependents go with it; a saved one is untouched', async () => {
	let answers: Record<string, boolean | null> = {};
	const r = wirelessRouter({ 'sewr-ext.guards': (p: any) => guards(answers)['sewr-ext.guards'](p) }, [radio0, home2, { ...home2, '.name': 'fast', ssid: 'Fast', ieee80211r: '1', mobility_domain: 'ab12' }]);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, wirelessSettings, { changes: new Changes(uci) });
	await form.load();
	form.change(NETS, 'ieee80211r', '1', 0);
	form.change(NETS, 'mobility_domain', '4f57', 0);
	form.change(NETS, 'ssid', 'Edited', 0);
	assert.ok(field(form, NETS, 0, 'mobility_domain'));
	answers = { 'hostapd:11r': false };
	await form.load();
	assert.ok(!field(form, NETS, 0, 'ieee80211r'));
	assert.ok(!field(form, NETS, 0, 'mobility_domain'), 'a dependent goes');
	assert.ok(field(form, NETS, 1, 'mobility_domain'), 'the saved one has it');
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'default_radio0', 'ssid', 'Edited']]);
});

test('802.11r: on a network with WPA2 or later; hidden where the build definitely lacks it, the option staying as it is', async () => {
	const fast = { ...home2, '.name': 'fast', ieee80211r: '1', mobility_domain: 'ab12' };
	const { r, form } = await loaded(guards({ 'hostapd:11r': false }), [radio0, home2, fast, guest, { ...home2, '.name': 'w', ssid: 'W', encryption: 'psk' }]);
	assert.ok(!field(form, NETS, 0, 'ieee80211r'));
	assert.ok(!field(form, NETS, 2, 'ieee80211r'), 'open');
	// it has it on: shown, so it can be turned off
	assert.equal(field(form, NETS, 1, 'ieee80211r')!.type, 'flag');
	assert.ok(field(form, NETS, 1, 'mobility_domain'));
	form.change(NETS, 'ssid', 'X', 0);
	form.change(NETS, 'ssid', 'Y', 1);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'default_radio0', 'ssid', 'X'], ['set', 'fast', 'ssid', 'Y']]);
	const on = await loaded(undefined);
	assert.ok(field(on.form, NETS, 0, 'ieee80211r'));
	assert.ok(!field(on.form, NETS, 0, 'mobility_domain'));
	on.form.change(NETS, 'ieee80211r', '1', 0);
	assert.deepEqual(on.form.state.sections[NETS].rows[0].fields.map(f => f.option).slice(-6), ['ieee80211r', 'mobility_domain', 'nasid', 'ft_over_ds', 'reassociation_deadline', 'disabled']);
	on.form.blur(NETS, 'mobility_domain', 0);
	on.form.change(NETS, 'mobility_domain', 'xyz', 0);
	assert.equal(on.form.state.sections[NETS].rows[0].errors.mobility_domain, '4 hex digits');
	on.form.change(NETS, 'mobility_domain', '4f57', 0);
	assert.equal(await on.form.save(), true);
	assert.deepEqual(on.r.changes('wireless'), [['set', 'default_radio0', 'ieee80211r', '1'], ['set', 'default_radio0', 'mobility_domain', '4f57']]);
});

test('the catalogue and the checker\'s lists are the screen\'s', () => {
	const e = CATALOGUE['wireless.networks'];
	const s = wirelessSettings.sections[NETS];
	assert.ok(isRepeated(s));
	assert.equal(s.type, 'wifi-iface');
	const options = allFields(s).flatMap(f => [f.option, ...f.alias ? [f.alias] : []]);
	assert.deepEqual([...e.options].sort(), [...options].sort());
	for (const f of e.fields) assert.ok(options.includes(f), f);
	const choices = (s.fields.find(f => f.option === 'encryption')!.choices as (c: any) => [string, string][])({ values: { mode: 'ap' }, section: () => [] }).map(([c]) => c);
	for (const c of choices) assert.ok(e.choices.encryption.includes(c), c);
	assert.equal(sectionSlot.builtIns!.length, builtInParts.length);
});

// a package's part (core's fixture, as installed in ext.d)
const ROAMING = readFileSync(new URL('./fixtures/wifi-roaming.json', import.meta.url), 'utf8');
function roamingPart(): SectionPart {
	const c = checkDefinition('wifi-roaming.json', JSON.parse(ROAMING));
	if (!c.ok) assert.fail(c.error);
	return c.def.contributions[0].value as SectionPart;
}

test('a package\'s part: its fields at their place, its choice offered and in the summary; gone, its options stay and its choice shows as itself', async () => {
	const steered = { ...home2, ieee80211k: '1', bss_transition: '1' };
	const third = { ...home2, '.name': 'x', encryption: 'wpa3-192', ssid: 'Third' };
	const r = wirelessRouter(undefined, [radio0, steered, third]);
	const uci = new Uci(r.ubus);
	const parts = [...builtInParts, roamingPart()];
	const form = new FormState(uci, wirelessForm(parts), { changes: new Changes(uci) });
	await form.load();
	assert.deepEqual(form.state.sections[NETS].rows[0].fields.map(f => f.option).slice(-5), ['isolate', 'ieee80211r', 'ieee80211k', 'bss_transition', 'disabled']);
	assert.ok(field(form, NETS, 0, 'encryption')!.choices!.some(([c, l]) => c === 'wpa3-192' && l === 'WPA3-EAP 192-bit'));
	assert.equal(form.state.sections[NETS].rows[1].summary, 'radio0 · WPA3-192 · lan');
	form.change(NETS, 'bss_transition', '0', 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'default_radio0', 'bss_transition', '0']]);
	// the package removed
	form.redefine(wirelessForm(builtInParts));
	assert.ok(!field(form, NETS, 0, 'bss_transition'));
	assert.deepEqual(field(form, NETS, 1, 'encryption')!.choices!.at(-1), ['wpa3-192', 'wpa3-192']);
	assert.equal(form.state.sections[NETS].rows[1].summary, 'radio0 · wpa3-192 · lan');
	form.change(NETS, 'ssid', 'Renamed', 0);
	assert.equal(await form.save(), true);
	const after = r.changes('wireless').map(c => c.join(' '));
	assert.ok(after.includes('set default_radio0 ssid Renamed'));
	assert.ok(!after.some(c => /ieee80211k|encryption/.test(c)), after.join('; '));
});

test('a value that isn\'t plain text: never drawn as it is', async () => {
	const { form } = await loaded(undefined, [radio0, { ...home2, encryption: 'x\u001b[2Jy' }]);
	assert.deepEqual(field(form, NETS, 0, 'encryption')!.choices!.at(-1), ['x\u001b[2Jy', '(not plain text)']);
	assert.equal(form.state.sections[NETS].rows[0].summary, '(not plain text)');
	// and it stays as it is
	assert.equal(form.state.sections[NETS].rows[0].values.encryption, 'x\u001b[2Jy');
});

test('the parts with the list: sewr\'s own without one, a package\'s that shows, one left out said', async () => {
	const none = await wirelessParts(null, 'newer');
	assert.deepEqual(none, { parts: builtInParts, notes: [], key: BUILT_INS_KEY });
	const def = checkDefinition('wifi-roaming.json', JSON.parse(ROAMING));
	if (!def.ok) assert.fail(def.error);
	const ext = { definitions: [{ ...def.def, key: '7' }], refused: [] };
	const list = (answer?: boolean) => ({ ext, guards: new Map(answer === undefined ? [] : [['file:/usr/sbin/usteer', answer]]), access: new Map(), key: '' });
	const on = await wirelessParts(list(true), 'newer');
	assert.equal(on.parts.length, builtInParts.length + 1);
	assert.notEqual(on.key, none.key);
	const off = await wirelessParts(list(false), 'newer');
	assert.deepEqual([off.parts, off.notes, off.key], [builtInParts, [], none.key]);
	assert.match((await wirelessParts(list(), 'newer')).notes[0], /wifi-roaming\.json isn't shown: its guard “file \/usr\/sbin\/usteer” couldn't be checked/);
});

test('a part that comes while the form has edits: taken once they\'re saved; what\'s being edited is untouched', async () => {
	const r = wirelessRouter(undefined, [radio0, { ...home2, ieee80211k: '1' }]);
	const uci = new Uci(r.ubus);
	const form = new FormState(uci, wirelessSettings, { changes: new Changes(uci) });
	await form.load();
	form.change(NETS, 'ssid', 'Edited', 0);
	form.redefine(wirelessForm([...builtInParts, roamingPart()]));
	assert.ok(!field(form, NETS, 0, 'ieee80211k'));
	assert.equal(form.state.sections[NETS].rows[0].values.ssid, 'Edited');
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'default_radio0', 'ssid', 'Edited']]);
	assert.ok(field(form, NETS, 0, 'ieee80211k'));
	assert.equal(form.state.sections[NETS].rows[0].values.ieee80211k, '1');
});

test('loads that overlap: the build\'s answers are the latest load\'s', async () => {
	const release: (() => void)[] = [];
	let answers: Record<string, boolean> = { 'hostapd:sae': true };
	const r = wirelessRouter(undefined);
	const batch = r.ubus.batch.bind(r.ubus);
	r.ubus.batch = (async (calls: any[]) => {
		const reply = await batch(calls);
		if (calls.some(c => c.object === 'sewr-ext')) await new Promise<void>(go => release.push(go));
		return reply;
	}) as typeof r.ubus.batch;
	r.override = c => (c.object === 'sewr-ext' ? { result: [0, { answers: c.params.guards.map((g: any) => answers[g.value] ?? null) }] } : undefined);
	const form = new FormState(new Uci(r.ubus), wirelessSettings);
	const first = form.load();
	while (!release.length) await new Promise(go => setTimeout(go, 1));
	answers = { 'hostapd:sae': false };
	const second = form.load();
	while (release.length < 2) await new Promise(go => setTimeout(go, 1));
	release[1]();
	await second;
	release[0]();
	await first;
	assert.equal(form.context?.features?.['hostapd:sae'], false);
	assert.ok(!encryptions(form, 0).includes('sae'));
});

test('enabling a disabled EAP access point with 802.11r brings it into force: refused unless it goes off too; other edits stand', async () => {
	const off = { ...eapNet, ieee80211r: '1', disabled: '1' };
	const { r, form } = await loaded(undefined, [radio0, off]);
	form.change(NETS, 'ssid', 'Renamed', 0);
	assert.equal(form.state.valid, true);
	form.reset();
	form.change(NETS, 'disabled', '0', 0);
	assert.equal(form.state.valid, false);
	form.blur(NETS, 'ieee80211r', 0);
	assert.match(form.state.sections[NETS].rows[0].errors.ieee80211r, /Not with EAP/);
	form.change(NETS, 'ieee80211r', '0', 0);
	assert.equal(await form.save(), true);
	assert.deepEqual(r.changes('wireless'), [['set', 'corp', 'ieee80211r', '0'], ['set', 'corp', 'disabled', '0']]);
	// disabled and moved onto EAP: refused as ever
	const psk = await loaded(undefined, [radio0, { ...home2, ieee80211r: '1', disabled: '1' }]);
	psk.form.change(NETS, 'encryption', 'wpa2', 0);
	psk.form.change(NETS, 'auth_server', ['10.0.0.2'], 0);
	psk.form.change(NETS, 'auth_secret', 's', 0);
	assert.equal(psk.form.state.valid, false);
});

test('a band moved to 6 GHz: a client on the radio says nothing; a network is named if it can be', async () => {
	const c = await loaded(undefined, [radio0, { ...home2, mode: 'sta' }]);
	const six = (f: FormState<any>) => {
		f.change(RADIOS, 'band', '6g', 0);
		f.change(RADIOS, 'channel', '5', 0);
		f.change(RADIOS, 'htmode', 'HE20', 0);
		f.blur(RADIOS, 'band', 0);
		return f.state.sections[RADIOS].rows[0].errors.band;
	};
	assert.equal(six(c.form), undefined);
	const bad = await loaded(undefined, [radio0, { ...home2, ssid: 'a\u001b[1mb' }]);
	assert.match(six(bad.form), /^A network has/);
	const fresh = await loaded(undefined, [radio0]);
	const row = fresh.form.add(NETS);
	fresh.form.change(NETS, 'device', 'radio0', row);
	fresh.form.change(NETS, 'encryption', 'psk2', row);
	assert.match(six(fresh.form), /^A network has/);
});

test('6 GHz: an encryption picked as a client and taken back to access point: refused, though the row\'s own value is a choice', async () => {
	const { form } = await loaded(undefined, [{ ...radio1, band: '6g' }, { ...home5, encryption: 'sae' }]);
	form.change(NETS, 'mode', 'sta', 0);
	form.change(NETS, 'encryption', 'psk-mixed', 0);
	form.change(NETS, 'mode', 'ap', 0);
	assert.equal(form.state.valid, false);
	form.blur(NETS, 'encryption', 0);
	assert.match(form.state.sections[NETS].rows[0].errors.encryption, /6 GHz/);
});
