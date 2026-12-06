// The Overview's count of what the Health page finds in the router's
// settings (health-checks.ts' loadHealthCount: one request, the configs,
// the system's facts and root's SSH keys; not the services, which only
// the page reads), as a fact. Not on the web's first load.

import { isSessionGone, type Ubus } from '../client.ts';
import { type HealthFinding, loadHealthCount } from '../health-checks.ts';
import type { BaseHooks } from '../hooks.ts';
import type { Fact } from './overview.ts';
import { t } from '../i18n.ts';

// how many, as the Overview says it ("2 problems, 1 warning"); undefined: none
export function healthCountText(findings: HealthFinding[]): string | undefined {
	const problems = findings.filter(f => f.severity === 'problem').length, warnings = findings.length - problems;
	const parts = [
		problems ? t('sewr.core.views.health-count.problems', '{count, plural, one {# problem} other {# problems}}', { count: problems }) : '',
		warnings ? t('sewr.core.views.health-count.warnings', '{count, plural, one {# warning} other {# warnings}}', { count: warnings }) : '',
	].filter(Boolean);
	return parts.length ? parts.join(', ') : undefined;
}

// the Overview's fact (none: nothing to say)
export const healthFact = (findings: HealthFinding[] | undefined): Fact | undefined => {
	const v = findings && healthCountText(findings);
	return v ? { label: t('sewr.core.pages.title.health', 'Health'), value: v } : undefined;
};

// The Overview's count: loaded once per visit where the session may open
// the page (run), never polled, and again once an apply this client
// follows has ended (waiting: one is in flight). A failed load says
// nothing.
export function healthCountHook({ useEffect, useRef, useState }: BaseHooks) {
	return function useHealthCount(ubus: Ubus, access: Map<string, boolean> | undefined, onExpired: () => void, run: boolean, waiting = false) {
		const [findings, setFindings] = useState<HealthFinding[] | undefined>(undefined);
		const gen = useRef(0);
		const was = useRef(waiting);
		const load = () => {
			const n = ++gen.current;
			loadHealthCount(ubus, access).then(f => n === gen.current && setFindings(f), (e: unknown) => {
				if (n !== gen.current) return;
				if (isSessionGone(e)) onExpired();
				setFindings(undefined);
			});
		};
		useEffect(() => {
			if (run) load();
			return () => void ++gen.current;
		}, [ubus, run]);
		useEffect(() => {
			if (was.current && !waiting && run) load();
			was.current = waiting;
		}, [waiting]);
		return { findings: run ? findings : undefined, reload: () => run && load() };
	};
}
