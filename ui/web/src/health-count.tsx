// The Overview's count of what the Health page finds (core's
// views/health-checks.ts): a fact in the System card, linking to the page,
// shown only when it finds something. A chunk of its own: the Overview
// loads it once the access answers say the session may open the page.

import { healthCountHook, healthFact, type Ubus } from '@sewr/core';
import { base } from './hooks.ts';

const useHealthCount = healthCountHook(base);

// waiting: an apply is in flight (counted again once it has ended)
export function HealthFact({ ubus, access, onExpired, waiting }: { ubus: Ubus; access: Map<string, boolean> | undefined; onExpired: () => void; waiting: boolean }) {
	const { findings } = useHealthCount(ubus, access, onExpired, true, waiting);
	const fact = healthFact(findings);
	if (!fact) return null;
	const problems = findings!.some(f => f.severity === 'problem');
	return <><dt>{fact.label}</dt><dd data-state={problems ? 'bad' : 'warn'}><a href="#/health">{fact.value}</a></dd></>;
}
