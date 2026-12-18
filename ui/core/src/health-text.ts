// What the checks after applying found, in words: what stopped working
// since applying, and what still works (health.ts's ids: route:NAME, dns,
// service:NAME). A module of its own, loaded with the checks (the web's
// apply-notes chunk), so the first page load doesn't carry it; the bar
// (views/apply-message.ts applyMessage) takes it as HealthWords.

import { HEALTH_DNS_NAME } from './changes.ts';
import { formatList } from './intl.ts';
import { t } from './i18n.ts';
import { protect } from './locale.ts';

export interface HealthWords {
	stoppedText: (ids: string[]) => string;
	stillWorksText: (ids: string[]) => string;
}

const named = (ids: string[], kind: string) => ids.filter(id => id.startsWith(kind)).map(id => id.slice(kind.length));
// four names at most; more, three and how many more (never "1 more")
const fewNames = (list: string[]) => formatList(list.length > 4 ? [...list.slice(0, 3), t('sewr.core.common.count_more', '{count} more', { count: list.length - 3 })] : list);

export function stoppedText(ids: string[]): string {
	const routes = named(ids, 'route:'), services = named(ids, 'service:');
	return [
		routes.length ? protect('warning', t('sewr.core.health-text.has_no_default_route_any', '{count, plural, one {{routes} has no default route any more.} other {{routes} have no default route any more.}}', { count: routes.length, routes: formatList(routes) })) : '',
		ids.includes('dns') ? protect('warning', t('sewr.core.health-text.dns_can_t_find_any', 'DNS can\'t find {health_dns_name} any more.', { health_dns_name: HEALTH_DNS_NAME })) : '',
		services.length ? protect('warning', t('sewr.core.health-text.stopped_running', '{names} stopped running.', { names: fewNames(services) })) : '',
	].filter(Boolean).join(' ');
}

export function stillWorksText(ids: string[]): string {
	const routes = named(ids, 'route:'), services = named(ids, 'service:').length;
	return protect('state', t('sewr.core.health-text.still_working_since_applying', 'Still working since applying: {working}.', { working: formatList([
		routes.length ? t('sewr.core.health-text.the_default_routes_on', '{count, plural, one {the default route on {routes}} other {the default routes on {routes}}}', { count: routes.length, routes: formatList(routes) }) : '',
		ids.includes('dns') ? t('sewr.core.pages.title.dns', 'DNS') : '',
		services ? t('sewr.core.health-text.running_services', '{count, plural, one {# running service} other {# running services}}', { count: services }) : '',
	].filter(Boolean)) }));
}
