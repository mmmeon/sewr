// System settings (/etc/config/system): host name, time zone, time sync,
// logging, LEDs; and restarting the router.
//
// Logging: what /etc/init.d/log reads (the buffer, a file, a remote
// syslog server) and /etc/init.d/system's conloglevel (dmesg -n). LuCI's
// older klogconloglevel isn't offered: nothing in OpenWrt 25.12 reads it.
//
// LEDs: the `led` sections /etc/init.d/led reads. Which LEDs the router has
// and the triggers each one offers come from the sewr-system plugin
// (/sys/class/leds and each LED's trigger file); a trigger's own options
// show with it, those the LED script sets: none and default-on (nothing),
// heartbeat (inverted), timer and oneshot (on and off times), netdev (the
// device, what lights it, the interval), usbport (the USB ports), switch*
// (port and speed masks, the mode), gpio (the GPIO, inverted), port_state;
// any other trigger the LED lists (phy0rx, mmc0, …) has none. A
// multicolour LED (multi_index in sysfs) gets a value per colour
// (color_<colour>, capped by the script at its max_brightness and written
// to multi_intensity once any is above 0); with "on at start", its
// brightness. Triggers the script sets nothing up for (pattern, transient)
// or only translates (usbdev, to usbport) aren't offered, and an LED entry
// that uses options the page doesn't show is read-only but for its name.
// Every LED off is the system section's leds_off, which the LED script
// reads first. LuCI 25.12 has no switch for that, nor for colours.

import { call, Ubus, ubusAccess, UbusError } from './client.ts';
import { demoText, errorText } from './errors.ts';
import { type ChoiceContext, type Choice, type Field, type FormDef, type FormErrors, type Validator, validators } from './form.ts';
import { zoneAliases, zoneinfo } from './zoneinfo.ts';
import { perLocale, perLocaleList, t } from './i18n.ts';
import { aside, protect } from './locale.ts';
import { sentences } from './sentences.ts';

export interface Led {
	name: string;       // in /sys/class/leds
	triggers: string[]; // what its trigger file offers
	active?: string;    // the trigger it has now
	max?: number;       // max_brightness
	colors?: string[];  // a multicolour LED's, in multi_index's order
}

export interface SystemContext {
	leds?: Led[];        // undefined: couldn't be listed
	devices?: string[];  // network devices, for netdev
	usbPorts?: string[]; // for usbport (usb1-port1, 1-1-port2)
}

// what the LED script does with each trigger the page offers
export const TRIGGER_LABELS: Record<string, string> = {
	get 'none'() { return t('sewr.core.system.trigger_labels.none', 'None (stays as set at start)'); },
	get 'default-on'() { return t('sewr.core.system.trigger_labels.default-on', 'Always on'); },
	get 'heartbeat'() { return t('sewr.core.system.trigger_labels.heartbeat', 'Heartbeat (blinks with the load)'); },
	get 'timer'() { return t('sewr.core.system.trigger_labels.timer', 'Blink (timer)'); },
	get 'oneshot'() { return t('sewr.core.system.trigger_labels.oneshot', 'Blink once per event (oneshot)'); },
	get 'netdev'() { return t('sewr.core.system.trigger_labels.netdev', 'Network device activity'); },
	get 'usbport'() { return t('sewr.core.system.trigger_labels.usbport', 'USB port activity'); },
	get 'gpio'() { return t('sewr.core.system.trigger_labels.gpio', 'Follows a GPIO'); },
	get 'port_state'() { return t('sewr.core.system.port_state', 'Port state'); },
};

// offered when the router's LEDs aren't known
const COMMON_TRIGGERS = ['none', 'default-on', 'heartbeat', 'timer', 'netdev'];

// triggers the LED script sets nothing up for (pattern, transient) or
// only translates to another (usbdev to usbport): not offered, read-only
const needsOptions = (tv: string) => /^(usbdev|pattern|transient)$/.test(tv);
const isSwitch = (tv: unknown) => /^switch[0-9]+$/.test(String(tv ?? ''));

// the colours the kernel names (led_colors), as color_<colour> options
export const LED_COLORS = ['red', 'green', 'blue', 'white', 'amber', 'violet', 'yellow', 'ir', 'purple', 'orange', 'pink', 'cyan', 'lime'];

// options of an LED entry the page edits; any other the LED script reads
// makes the entry read-only
const LED_OPTIONS = new Set(['name', 'sysfs', 'trigger', 'default', 'brightness', 'delayon', 'delayoff', 'inverted', 'dev', 'mode', 'interval', 'port',
	'port_mask', 'speed_mask', 'gpio', 'port_state', ...LED_COLORS.map(c => `color_${c}`)]);

// netdev's modes (LuCI's), and a switch trigger's
export const NETDEV_MODES: Choice[] = perLocaleList((): Choice[] => ([
	['link', t('sewr.core.system.link_up', 'Link up')], ['link_10', t('sewr.core.system.link_at_10m', 'Link at 10M')], ['link_100', t('sewr.core.system.link_at_100m', 'Link at 100M')], ['link_1000', t('sewr.core.system.link_at_1g', 'Link at 1G')], ['link_2500', t('sewr.core.system.link_at_2_5g', 'Link at 2.5G')],
	['link_5000', t('sewr.core.system.link_at_5g', 'Link at 5G')], ['link_10000', t('sewr.core.system.link_at_10g', 'Link at 10G')], ['half_duplex', t('sewr.core.system.half_duplex', 'Half duplex')], ['full_duplex', t('sewr.core.system.full_duplex', 'Full duplex')], ['tx', t('sewr.core.system.sending', 'Sending')], ['rx', t('sewr.core.system.receiving', 'Receiving')],
]));
const SWITCH_MODES: Choice[] = perLocaleList((): Choice[] => ([['link', t('sewr.core.system.link_up', 'Link up')], ['tx', t('sewr.core.system.sending', 'Sending')], ['rx', t('sewr.core.system.receiving', 'Receiving')]]));

const PHY = perLocale((): Record<string, string> => ({ rx: t('sewr.core.system.phy_rx', 'receiving'), tx: t('sewr.core.system.phy_tx', 'sending'), assoc: t('sewr.core.system.phy_assoc', 'a client connected'), radio: t('sewr.core.system.radio_on', 'radio on'), tpt: t('sewr.core.system.phy_tpt', 'throughput') }));

export function triggerLabel(tv: string): string {
	if (TRIGGER_LABELS[tv]) return TRIGGER_LABELS[tv];
	const phy = tv.match(/^(phy[0-9]+)(rx|tx|assoc|radio|tpt)$/);
	if (phy) return `Wi-Fi ${phy[1]}: ${PHY[phy[2]]} (${tv})`;
	if (isSwitch(tv)) return t('sewr.core.system.switch_ports', 'Switch ports ({switch})', { switch: tv });
	return tv;
}

// a name the LED script may use: no slashes, spaces or shell characters
// (it sources /usr/libexec/led-trigger/<trigger> and writes to
// /sys/class/leds/<sysfs>/…)
const isLedWord = (s: string) => /^[A-Za-z0-9_.:+@-]{1,64}$/.test(s);

const ledOf = (c: { context?: SystemContext; values: Record<string, unknown> }) => c.context?.leds?.find(l => l.name === String(c.values.sysfs ?? ''));

export function ledTriggers(leds: Led[] | undefined, sysfs: string): Choice[] {
	const led = leds?.find(l => l.name === sysfs);
	const list = led ? led.triggers.filter(tv => isLedWord(tv) && !needsOptions(tv)) : COMMON_TRIGGERS;
	return list.map(tv => [tv, triggerLabel(tv)]);
}

// where root's logread must not write: the log file is appended to or
// renamed by it
const LOG_FILE_REFUSED = ['/etc', '/rom', '/usr', '/lib', '/bin', '/sbin', '/proc', '/sys', '/dev', '/www', '/boot', '/overlay/upper/etc'];

export const systemValidators = {
	// the log file: an absolute path, not one the system's own files are in
	logFile: ((s: string) => validators.abspath(s)
		?? (LOG_FILE_REFUSED.some(d => s === d || s.startsWith(`${d}/`)) ? t('sewr.core.system.log_file_refused', 'Not a place for a log file: the system\'s own files are in {dirs}. Use /tmp or /var.', { dirs: LOG_FILE_REFUSED.join(', ') }) : undefined)) as Validator,
	// a short line (an LED's name, a log prefix)
	line: ((s: string) => (/[\x00-\x1f\x7f]/.test(s) ? t('sewr.core.common.no_control_characters', 'No control characters') : s.length > 64 ? t('sewr.core.system.at_most_64_characters', 'At most 64 characters') : undefined)) as Validator,
	// a Linux network device name (at most 15 characters)
	device: ((s: string) => (/^[A-Za-z0-9_.:@-]{1,15}$/.test(s) ? undefined : t('sewr.core.system.not_a_device_name_e', 'Not a device name (e.g. eth0, br-lan; at most 15 characters)'))) as Validator,
	// a USB port as sysfs names it (usb1-port1, 1-1-port2)
	usbPort: ((s: string) => (/^[A-Za-z0-9_.:-]{1,58}-port[0-9]{1,3}$/.test(s) ? undefined : t('sewr.core.system.not_a_usb_port_e', 'Not a USB port (e.g. usb1-port1)'))) as Validator,
	// a switch LED's mask: hexadecimal (0x1e) or decimal
	mask: ((s: string) => (/^(0x[0-9a-fA-F]{1,8}|[0-9]{1,10})$/.test(s) ? undefined : t('sewr.core.system.a_mask_hexadecimal_0x1e_or', 'A mask: hexadecimal (0x1e) or a number'))) as Validator,
	// a word the LED script writes to a sysfs file as it is
	word: ((s: string) => (isLedWord(s) ? undefined : t('sewr.core.system.letters_digits_and_only', 'Letters, digits and _ . : + @ - only'))) as Validator,
};

// dmesg -n's levels: the console shows messages more urgent than the
// level, so each is named by the least urgent it shows (as LuCI's are)
const CONSOLE_LEVELS = perLocaleList((): Choice[] => ([
	['8', t('sewr.core.system.level_debug', 'Debug (all)')], ['7', t('sewr.core.system.level_info', 'Info')], ['6', t('sewr.core.system.level_notice', 'Notice')],
	['5', t('sewr.core.system.level_warning', 'Warning')], ['4', t('sewr.core.system.level_error', 'Error')], ['3', t('sewr.core.system.level_critical', 'Critical')],
	['2', t('sewr.core.system.level_alert', 'Alert')], ['1', t('sewr.core.system.level_emergency', 'Emergency only')],
]));

const hasValue = (v: unknown) => String(v ?? '').trim() !== '';

export const LED_SECTION = 3;

export const systemSettings: FormDef<SystemContext> = perLocale((): FormDef<SystemContext> => ({
	config: 'system',
	sections: [
		{
			title: t('sewr.core.system.general', 'General'),
			section: '@system[0]',
			fields: [
				{ option: 'hostname', label: t('sewr.core.common.host_name', 'Host name'), type: 'text', required: true, validate: 'hostname' },
				{
					option: 'zonename', label: t('sewr.core.system.time_zone', 'Time zone'), type: 'select', default: 'UTC',
					choices: Object.keys(zoneinfo).map(z => [z, z.replace(/_/g, ' ')]),
					derived: { option: 'timezone', map: zoneinfo }, aliases: zoneAliases,
				},
				{
					option: 'leds_off', label: t('sewr.core.system.every_led_off', 'Every LED off'), type: 'flag', default: '0',
					help: aside('explain', t('sewr.core.system.explain.the_led_script_turns_every', 'The LED script turns every LED off and skips the LED settings below. Turned on again, LEDs with no setting stay off until the router restarts.')),
				},
			],
		},
		{
			title: t('sewr.core.system.time_synchronisation', 'Time synchronisation'),
			section: 'ntp',
			fields: [
				{ option: 'enabled', label: t('sewr.core.system.set_the_clock_from_ntp', 'Set the clock from NTP servers'), type: 'flag', default: '1' },
				{ option: 'enable_server', label: t('sewr.core.system.serve_time_to_the_local', 'Serve time to the local network'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.system.explain.devices_can_use_the_router', 'Devices can use the router as their NTP server')) },
				{ option: 'server', label: t('sewr.core.system.ntp_servers', 'NTP servers'), type: 'list', validate: 'host', placeholder: 'pool.ntp.org' },
			],
		},
		{
			title: t('sewr.core.system.logging', 'Logging'),
			section: '@system[0]',
			fields: [
				{ option: 'log_size', label: t('sewr.core.system.log_buffer_size', 'Log buffer size'), type: 'number', min: 16, max: 65536, default: '64', help: aside('explain', t('sewr.core.system.explain.kib_of_memory_for_the', 'KiB of memory for the system log')) },
				{
					option: 'log_file', label: t('sewr.core.system.log_file', 'Also write to a file'), type: 'text', validate: systemValidators.logFile, placeholder: '/tmp/system.log',
					help: sentences(aside('explain', t('sewr.core.system.explain.log_file_help', 'Kept to the log buffer size when one is set (up to twice that, with the .old copy).')), protect('warning', t('sewr.core.system.log_file_on_flash', '/tmp is in memory; a file on flash wears it out.'))),
				},
				{
					option: 'conloglevel', label: t('sewr.core.system.console_log_level', 'Kernel messages on the console'), type: 'select',
					choices: [['', t('sewr.core.system.console_level_unset', 'As the kernel starts')], ...CONSOLE_LEVELS],
					help: sentences(aside('explain', t('sewr.core.system.explain.console_level', 'The serial console shows kernel messages this urgent or more; the kernel log keeps them all.')), protect('warning', t('sewr.core.system.console_level_stays', 'Set back, the level stays until the router restarts.'))),
				},
				{ option: 'log_ip', label: t('sewr.core.system.log_server', 'Remote log server'), type: 'text', validate: 'host', placeholder: '192.168.1.10', help: aside('explain', t('sewr.core.system.explain.log_server_help', 'Sends the system log to a syslog server too')) },
				{ option: 'log_remote', label: t('sewr.core.system.log_remote', 'Send to the log server'), type: 'flag', default: '1', depends: { log_ip: hasValue } },
				{ option: 'log_port', label: t('sewr.core.common.port', 'Port'), type: 'text', validate: 'port', placeholder: '514', depends: { log_ip: hasValue } },
				{ option: 'log_proto', label: t('sewr.core.common.protocol', 'Protocol'), type: 'select', default: 'udp', choices: [['udp', 'UDP'], ['tcp', 'TCP']], depends: { log_ip: hasValue } },
				{
					option: 'log_trailer_null', label: t('sewr.core.system.log_trailer_null', 'End each message with a null byte'), type: 'flag', default: '0', depends: { log_ip: hasValue, log_proto: 'tcp' },
					help: aside('explain', t('sewr.core.system.explain.log_trailer_null_help', 'For servers that split TCP messages at a null byte rather than a new line')),
				},
				{
					option: 'log_hostname', label: t('sewr.core.system.log_hostname', 'Host name in messages'), type: 'text', validate: 'hostname', depends: { log_ip: hasValue },
					placeholder: t('sewr.core.system.placeholder_the_router_s_host_name', 'the router\'s host name'),
				},
				{ option: 'log_prefix', label: t('sewr.core.system.log_prefix', 'Prefix'), type: 'text', validate: systemValidators.line, depends: { log_ip: hasValue }, help: aside('explain', t('sewr.core.system.explain.log_prefix_help', 'Put before each message sent')) },
			],
		},
		{
			title: t('sewr.core.system.leds_title', 'LEDs'),
			id: 'leds',
			type: 'led',
			help: aside('explain', t('sewr.core.system.explain.what_the_router_s_leds', 'What the router\'s LEDs show. Applying sets them up again.')),
			empty: t('sewr.core.system.no_led_settings_the_leds', 'No LED settings: the LEDs do what the firmware sets up.'),
			add: { label: t('sewr.core.system.add_led', 'Add LED'), values: { trigger: 'none' } },
			remove: true,
			rowTitle: v => String(v.name || v.sysfs || t('sewr.core.system.new_led', 'New LED')),
			summary: v => [v.name ? String(v.sysfs || '') : '', triggerLabel(String(v.trigger || 'none')) + (v.trigger === 'netdev' && v.dev ? ` (${v.dev})` : '')]
				.filter(Boolean).join(' · '),
			fields: [
				{ option: 'name', label: t('sewr.core.common.name', 'Name'), type: 'text', required: true, validate: systemValidators.line, placeholder: aside('example', t('sewr.core.common.example.placeholder_eg_wan', 'e.g. WAN')) },
				{
					option: 'sysfs', label: 'LED', type: 'select', required: true,
					choices: (c: ChoiceContext<SystemContext>) => (c.context?.leds ?? []).map((l): Choice => [l.name, l.name]),
				},
				{
					option: 'trigger', label: t('sewr.core.system.trigger', 'Trigger'), type: 'select', default: 'none',
					choices: (c: ChoiceContext<SystemContext>) => ledTriggers(c.context?.leds, String(c.values.sysfs ?? '')),
				},
				{ option: 'default', label: t('sewr.core.system.on_at_start', 'On at start'), type: 'flag', default: '0', help: aside('explain', t('sewr.core.system.explain.its_state_when_set_up', 'Its state when set up, before the trigger takes over')) },
				{
					option: 'brightness', label: t('sewr.core.system.brightness', 'Brightness'), type: 'number', min: 1, max: 65535, placeholder: t('sewr.core.common.placeholder_full', 'full'), depends: { default: '1' },
					help: aside('explain', t('sewr.core.system.explain.when_on_at_start_at', 'When on at start; at most the LED\'s own maximum')),
				},
				...LED_COLORS.map((c): Field<SystemContext> => ({
					option: `color_${c}`, label: t('sewr.core.system.colour', 'Colour: {colour}', { colour: c }), type: 'number', min: 0, max: 65535, placeholder: '0',
					offered: x => !!ledOf(x)?.colors?.includes(c),
					help: aside('explain', t('sewr.core.system.explain.this_multicolour_led_s_mix', 'This multicolour LED\'s mix: each from 0 to its maximum; all 0 leaves the colour as it is')),
				})),
				{ option: 'delayon', label: t('sewr.core.system.on_for_ms', 'On for (ms)'), type: 'number', min: 1, max: 3600000, placeholder: '500', depends: { trigger: ['timer', 'oneshot'] } },
				{ option: 'delayoff', label: t('sewr.core.system.off_for_ms', 'Off for (ms)'), type: 'number', min: 1, max: 3600000, placeholder: '500', depends: { trigger: ['timer', 'oneshot'] } },
				{
					option: 'inverted', label: t('sewr.core.system.inverted', 'Inverted'), type: 'flag', default: '0', depends: { trigger: ['heartbeat', 'gpio'] },
					help: aside('explain', t('sewr.core.system.explain.lit_and_off_with_each', 'Lit, and off with each beat (heartbeat) or while the GPIO is high')),
				},
				{
					option: 'dev', label: t('sewr.core.common.device', 'Device'), type: 'text', required: true, validate: systemValidators.device, depends: { trigger: 'netdev' },
					suggestions: (c: ChoiceContext<SystemContext>) => (c.context?.devices ?? []).map((d): Choice => [d, d]),
				},
				{
					option: 'mode', label: t('sewr.core.system.light_on', 'Light on'), type: 'list', depends: [{ trigger: 'netdev' }, { trigger: isSwitch }],
					choices: (c: ChoiceContext<SystemContext>) => (isSwitch(c.values.trigger) ? SWITCH_MODES : NETDEV_MODES),
				},
				{ option: 'interval', label: t('sewr.core.system.blink_interval_ms', 'Blink interval (ms)'), type: 'number', min: 1, max: 10000, placeholder: '50', depends: { trigger: 'netdev' } },
				{
					option: 'port', label: t('sewr.core.system.usb_ports', 'USB ports'), type: 'list', required: true, validate: systemValidators.usbPort, depends: { trigger: 'usbport' },
					suggestions: (c: ChoiceContext<SystemContext>) => (c.context?.usbPorts ?? []).map((d): Choice => [d, d]),
				},
				{ option: 'port_mask', label: t('sewr.core.system.ports_mask', 'Ports (mask)'), type: 'text', validate: systemValidators.mask, placeholder: '0x1e', depends: { trigger: isSwitch } },
				{ option: 'speed_mask', label: t('sewr.core.system.speeds_mask', 'Speeds (mask)'), type: 'text', validate: systemValidators.mask, placeholder: '0x0f', depends: { trigger: isSwitch } },
				{ option: 'gpio', label: 'GPIO', type: 'number', min: 0, max: 65535, placeholder: '0', depends: { trigger: 'gpio' } },
				{ option: 'port_state', label: t('sewr.core.system.port_state', 'Port state'), type: 'text', validate: systemValidators.word, depends: { trigger: 'port_state' } },
			],
			// another LED entry for the same LED: the later one wins
			hint: (v, ctx): FormErrors => {
				const sysfs = String(v.sysfs ?? '');
				return sysfs && ctx.rows.some((r, j) => j !== ctx.index && r.sysfs === sysfs)
					? { sysfs: t('sewr.core.system.another_led_entry_sets_this', 'Another LED entry sets this LED too: the one further down wins') } : {};
			},
			check: (v, ctx): FormErrors => {
				// an LED the router doesn't have, chosen now (a loaded one may be
				// for hardware that's gone, and stays)
				const sysfs = String(v.sysfs ?? '');
				const leds = ctx.context?.leds;
				if (leds && sysfs && sysfs !== ctx.before?.sysfs && !leds.some(l => l.name === sysfs)) return { sysfs: t('sewr.core.system.not_an_led_of_this', 'Not an LED of this router') };
				// a value over the LED's maximum, set now (the script caps
				// colours itself; a brightness over it the kernel takes as the maximum)
				const led = leds?.find(l => l.name === sysfs);
				const out: FormErrors = {};
				if (led?.max === undefined) return out;
				const over = (o: string) => {
					const s = String(v[o] ?? '');
					if (s !== '' && Number(s) > led.max! && s !== String(ctx.before?.[o] ?? '')) out[o] = t('sewr.core.system.at_most_for_this_led', 'At most {max} for this LED', { max: led.max });
				};
				if (v.default === '1') over('brightness');
				for (const c of led.colors ?? []) if (LED_COLORS.includes(c)) over(`color_${c}`);
				return out;
			},
			locked: o => {
				const extra = Object.keys(o).filter(k => !LED_OPTIONS.has(k));
				const trigger = typeof o.trigger === 'string' ? o.trigger : '';
				if (!extra.length && !needsOptions(trigger)) return undefined;
				return {
					reason: extra.length ? t('sewr.core.system.options_sewr_doesn_t_show', 'This LED uses options sewr doesn\'t show ({extra}): only its name can be changed here.', { extra: extra.join(', ') }) : t('sewr.core.system.trigger_sewr_doesnt_have', 'This LED uses the {trigger} trigger, whose settings sewr doesn\'t have: only its name can be changed here.', { trigger }),
					editable: ['name'],
				};
			},
		},
	],
	// the LEDs and USB ports (sewr-system), the network devices for netdev;
	// either can fail alone
	context: async uci => {
		const [leds, devices] = await uci.ubus.batch<any>([call('sewr-system', 'leds'), call('network.device', 'status')]);
		return {
			leds: leds.ok && Array.isArray(leds.data?.leds) ? parseLeds(leds.data.leds) : undefined,
			devices: devices.ok && devices.data ? Object.keys(devices.data).filter(d => d !== 'lo').sort() : undefined,
			...(leds.ok && Array.isArray(leds.data?.usb_ports)
				? { usbPorts: leds.data.usb_ports.filter((p: unknown): p is string => typeof p === 'string' && !systemValidators.usbPort(p)) } : {}),
		};
	},
}));

// the plugin's LEDs (an older sewr's have no max_brightness or colours)
export function parseLeds(list: any[]): Led[] {
	return list.filter((l: any) => typeof l?.name === 'string' && isLedWord(l.name)).map((l: any): Led => ({
		name: l.name, triggers: Array.isArray(l.triggers) ? l.triggers.filter((tv: unknown) => typeof tv === 'string') : [],
		...(typeof l.active === 'string' ? { active: l.active } : {}),
		...(Number.isInteger(l.max_brightness) && l.max_brightness > 0 ? { max: l.max_brightness } : {}),
		...(Array.isArray(l.colors) ? { colors: l.colors.filter((c: unknown): c is string => typeof c === 'string' && /^[a-z0-9_]{1,16}$/.test(c)) } : {}),
	}));
}

// said under the form when the router has no LEDs to offer (entries: the
// LED entries the form has); undefined when it has some
export function ledNote(leds: Led[] | undefined, entries: number): string | undefined {
	if (leds?.length) return undefined;
	return protect('state', t('sewr.core.system.no_leds', '{why, select, none {This router reports no LEDs} other {The router\'s LEDs couldn\'t be listed}}{entries, select, yes {: LED entries keep their LED, and new ones can\'t be added.} other {, so none can be added.}}', { why: leds ? 'none' : 'unlisted', entries: entries ? 'yes' : 'no' }));
}

// what the page leaves to LuCI, said under it in both clients
export const SYSTEM_LEFT_TO_LUCI = () => aside('explain', t('sewr.core.system.explain.system_left_to_luci', 'Left to LuCI: the router\'s description and notes, cron\'s log level and compressed memory (zram).'));

// --- restarting the router

export const rebootNeeds = [ubusAccess('system', 'reboot')];

// Asks procd to restart the router. A call whose answer doesn't come back
// (the router went down first) counts as done; an ACL refusal and other
// errors are thrown.
export async function reboot(ubus: Ubus): Promise<void> {
	try {
		await ubus.with({ timeoutMs: 10_000 }).call('system', 'reboot');
	} catch (e) {
		if (e instanceof UbusError && e.unreachable) return;
		throw e;
	}
}

export const rebootError = (e: unknown) => demoText(e) ?? (e instanceof UbusError && e.forbidden ? t('sewr.core.common.not_allowed', 'not allowed for this account')
	: e instanceof UbusError && e.notFound ? t('sewr.core.system.the_router_has_no_reboot', 'the router has no reboot call') : errorText(e));
