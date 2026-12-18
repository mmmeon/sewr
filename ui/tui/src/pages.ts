// The terminal's view of each page in core's catalog (PAGES: title,
// group, what the ACL must allow). A page is in the navigation once it has
// a view here: adding one is a line (a settings page: formView, with what
// the page adds beyond its form). Plugin pages are the shell's to add, as
// the router lists them (plugin-page.tsx). sewr's own definitions (core's
// built-in-defs.ts: System log, Kernel log, Processes, Connections) are pages here too, with no view: checked
// once as sewr starts, and shown by the package pages' view at their path.

import { builtInChecks, builtInPages, dhcpSettings, dnsSettings, PAGES, perLocaleList, type PluginPage, routeSettings } from '@sewr/core';
import type { ComponentType } from 'react';
import { AdminView } from './admin.tsx';
import { BackupView } from './backup.tsx';
import { ClientsView } from './clients.tsx';
import { CronView } from './cron.tsx';
import { DiagnosticsView } from './diagnostics.tsx';
import { FirmwareView } from './firmware.tsx';
import { formView } from './form.tsx';
import { GraphsView } from './graphs.tsx';
import { HistoryView } from './history.tsx';
import { HealthView } from './health.tsx';
import { InterfacesView } from './interfaces.tsx';
import { FirewallView, useDhcpPage, useRoutesPage, WirelessView } from './network.tsx';
import { OverviewView } from './overview.tsx';
import { PackagesView } from './packages.tsx';
import type { ViewProps } from './parts.tsx';
import { RoutingView } from './routing.tsx';
import { ScanView } from './scan.tsx';
import { SewrSettingsView } from './sewr-settings.tsx';
import { StartupView } from './services.tsx';
import { SystemView } from './system.tsx';

export const views: Record<string, ComponentType<ViewProps>> = {
	'/': OverviewView,
	'/graphs': GraphsView,
	'/wireless': ClientsView,
	'/wireless/scan': ScanView,
	'/routing': RoutingView,
	'/interfaces': InterfacesView,
	'/wireless/settings': WirelessView,
	'/routes': formView(routeSettings, useRoutesPage),
	'/firewall': FirewallView,
	'/dhcp': formView(dhcpSettings, useDhcpPage),
	'/dns': formView(dnsSettings),
	'/diagnostics': DiagnosticsView,
	'/system': SystemView,
	'/admin': AdminView,
	'/services': StartupView,
	'/cron': CronView,
	'/backup': BackupView,
	'/firmware': FirmwareView,
	'/packages': PackagesView,
	'/history': HistoryView,
	'/health': HealthView,
	'/settings': SewrSettingsView,
};

const built = builtInPages();
// a built-in page's definition by its path, in the UI's language
export const builtInPage = (path: string): PluginPage | undefined => builtInPages().find(b => b.info.path === path)?.page;
const builtInPaths = new Set(built.map(b => b.info.path));
// what the sign-in asks rpcd for them
export const BUILT_IN_CHECKS = builtInChecks(built);

export const pages = perLocaleList(() => PAGES.filter(p => p.path in views || builtInPaths.has(p.path)));
