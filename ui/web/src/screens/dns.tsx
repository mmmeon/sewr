import { dnsSettings } from '@sewr/core';
import type { ScreenProps } from '../pages.ts';
import { SettingsScreen } from '../settings.tsx';

export default function DnsScreen(props: ScreenProps) {
	return <SettingsScreen def={dnsSettings} {...props} />;
}
