// rpcd's iwinfo scan reply, as rpc_iwinfo_scan builds it (rpcd 25.12:
// band as 2/5/6, signal in dBm, ht_operation and vht_operation where the
// beacon has them, encryption as rpc_iwinfo_add_encryption). No radio in
// the dev container: the shapes are from rpcd's source, the networks made
// up (iwinfo info and assoclist shapes are in wireless.test.ts and router.ts).
export const scanReply = {
	results: [
		{
			ssid: 'home', bssid: 'AA:BB:CC:00:10:01', mode: 'Master', band: 2, channel: 1, mhz: 2412, signal: -48, quality: 62, quality_max: 70,
			ht_operation: { primary_channel: 1, secondary_channel_offset: 'no secondary', channel_width: 20 },
			encryption: { enabled: true, wpa: [2, 3], authentication: ['psk', 'sae'], ciphers: ['ccmp'] },
		},
		{
			ssid: 'neighbour', bssid: 'AA:BB:CC:00:10:02', mode: 'Master', band: 2, channel: 6, mhz: 2437, signal: -71, quality: 39, quality_max: 70,
			ht_operation: { primary_channel: 6, secondary_channel_offset: 'above', channel_width: 2040 },
			encryption: { enabled: true, wpa: [2], authentication: ['psk'], ciphers: ['ccmp', 'tkip'] },
		},
		{ bssid: 'AA:BB:CC:00:10:03', mode: 'Master', band: 2, channel: 11, mhz: 2462, signal: -86, quality: 24, quality_max: 70, encryption: { enabled: false } },
		{
			ssid: 'home', bssid: 'AA:BB:CC:00:50:01', mode: 'Master', band: 5, channel: 36, mhz: 5180, signal: -55, quality: 55, quality_max: 70,
			ht_operation: { primary_channel: 36, secondary_channel_offset: 'above', channel_width: 2040 },
			vht_operation: { channel_width: 80, center_freq_1: 42, center_freq_2: 0 },
			encryption: { enabled: true, wpa: [3], authentication: ['sae'], ciphers: ['ccmp'] },
		},
		{
			ssid: 'wide', bssid: 'AA:BB:CC:00:50:02', mode: 'Master', band: 5, channel: 100, mhz: 5500, signal: -80, quality: 30, quality_max: 70,
			vht_operation: { channel_width: 80, center_freq_1: 106, center_freq_2: 114 },
			encryption: { enabled: true, wpa: [2], authentication: ['802.1x'], ciphers: ['ccmp'] },
		},
		// an older rpcd: no band; a WEP network; a reply without a channel
		{ ssid: 'old', bssid: 'aa:bb:cc:00:10:04', mode: 'Ad-Hoc', channel: 13, mhz: 2472, signal: -90, encryption: { enabled: true, wep: ['open'] } },
		{ ssid: 'broken', bssid: 'aa:bb:cc:00:10:05', mode: 'Master' },
	],
};
