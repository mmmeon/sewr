// What sewr's router side knows of definitions (docs/extensions.md): the
// format number its ext.d is specified for, the guard kinds sewr-ext
// answers and the features its `feature` guard asks about. sewr-ext uses
// them, and `sewr info` reports them (api/README.md, Discovery):
//   import { FORMAT, GUARD_KINDS, FEATURES } from 'sewr.ext';
// (/usr/share/ucode/sewr/ext.uc). Slots, widgets and validators are the
// clients' to report: the router never reads a definition.

'use strict';

export const FORMAT = 2;

export const GUARD_KINDS = [ 'netifdProto', 'ubus', 'file', 'uci', 'feature', 'module' ];

export const FEATURES = [
	'hostapd:eap', 'hostapd:11r', 'hostapd:sae', 'hostapd:owe',
	'wpa_supplicant:eap', 'wpa_supplicant:sae', 'wpa_supplicant:owe',
];
