import { t } from './i18n.ts';
import { protect } from './locale.ts';
// Words for what the plugins' replies say in codes, for the pages that
// read them (kmsg, netstate, processes): a part of a result that couldn't
// be had, and busy. A module of its own, out of errors.ts, so the first
// page load doesn't carry it (web/vite.config.ts).

// A part of a result that couldn't be had, `{ error: code, detail? }`
// (api/README.md, Errors), said for a person; command: what ran (for
// no_command and failed). undefined: it isn't one.
export function partError(x: unknown, command?: string): string | undefined {
	if (x === null || typeof x !== 'object') return undefined;
	const { error, detail } = x as { error?: unknown; detail?: unknown };
	if (typeof error !== 'string') return undefined;
	const d = typeof detail === 'string' && detail.trim() ? detail.trim().slice(0, 300) : undefined;
	switch (error) {
	case 'no_command': return command ? t('sewr.core.part-error.no_command', 'no {command} command', { command }) : t('sewr.core.part-error.no_such_command', 'no such command');
	case 'failed': return d ?? (command ? t('sewr.core.part-error.ended_with_error', '{command} ended with an error', { command }) : t('sewr.core.part-error.command_ended_with_error', 'the command ended with an error'));
	case 'too_long': return t('sewr.core.part-error.more_output_than_the_router', 'more output than the router hands back');
	case 'exec_failed': return (d ? t('sewr.core.part-error.exec_failed_detail', 'the router couldn\'t run it ({detail})', { detail: d }) : t('sewr.core.part-error.exec_failed', 'the router couldn\'t run it'));
	case 'plugin_error': return t('sewr.core.part-error.an_error_in_the_router', 'an error in the router\'s plugin (see its system log)');
	default: return d ? `${error}: ${d}` : error;
	}
}

// what a busy answer says (what: `{ refused: 'busy', what }`'s)
export const busyText = (what: unknown) => (what === 'limit' ? protect('state', t('sewr.core.part-error.the_router_is_busy_too', 'the router is busy (too many asking at once): try again'))
	: what === 'job' ? protect('state', t('sewr.core.part-error.the_router_is_busy_with', 'the router is busy with a package job: try again when it has finished'))
	: protect('state', t('sewr.core.part-error.the_router_is_busy_try', 'the router is busy: try again')));
