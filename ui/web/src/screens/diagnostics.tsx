// Diagnostics: ping, traceroute and nslookup from the router (the
// sewr-diag plugin). One at a time; the output shows once the tool is
// done (each has a time limit, so there's no stop). What it says, the
// tool and target and the runs are core's (views/diagnostics.ts), as in
// the terminal.

import {
	DIAG_NOTE, DIAG_READ_ONLY, DIAG_WORDS, type DiagTool, diagLoadErrorText, diagPlaceholder, diagResultHead, DiagRunner, diagRunningText, diagToolHelp, diagToolLabel,
	NO_DIAG_TOOLS, NO_OUTPUT, OUTPUT_CUT, pageTitle, targetError,
} from '@sewr/core';
import { useEffect } from 'preact/hooks';
import type { ScreenProps } from '../pages.ts';
import { PagePending } from '../parts.tsx';
import { useController, useStore } from '../hooks.ts';
import { useElapsed } from '../screen-hooks.ts';
import { t } from '@sewr/core';

export default function DiagnosticsScreen({ ubus, onExpired, writable }: ScreenProps) {
	const runner = useController(() => new DiagRunner(ubus), [ubus], { expired: onExpired });
	const { tools, loadError, tool, target, touched, running, result, error } = useStore(runner);
	useEffect(() => void runner.load(), [runner]);
	const elapsed = useElapsed(running?.started, 200);

	const invalid = targetError(tool, target.trim());
	const shownError = runner.targetError();

	const run = (e: SubmitEvent) => {
		e.preventDefault();
		if (writable) void runner.go();
	};

	if (loadError) return <main class="page"><p class="error" data-state="bad" role="alert">{diagLoadErrorText(loadError)} <button class="link" onClick={() => void runner.load()}>{t('sewr.core.common.retry', 'Retry')}</button></p></main>;
	if (!tools) return <PagePending title={pageTitle('/diagnostics')} />;
	if (!tools.tools.length) return <main class="page"><p class="muted" data-state="empty">{NO_DIAG_TOOLS()}</p></main>;

	const head = result && diagResultHead(result);
	return (
		<main class="page">
			<section class="card">
				<h2>{pageTitle('/diagnostics')}</h2>
				<form class="flow" onSubmit={run} noValidate>
					<div class="field">
						<label for="diag-tool">{DIAG_WORDS.tool}</label>
						<select id="diag-tool" value={tool} disabled={!!running} onChange={e => runner.setTool((e.target as HTMLSelectElement).value as DiagTool)}>
							{tools.tools.map(tv => <option key={tv} value={tv}>{diagToolLabel(tv)}</option>)}
						</select>
						<p class="help muted">{diagToolHelp(tools, tool)}</p>
					</div>
					<div class="field">
						<label for="diag-target">{DIAG_WORDS.target}</label>
						<input id="diag-target" type="text" inputMode="url" autoCapitalize="off" autoCorrect="off" spellcheck={false} maxLength={253}
							placeholder={diagPlaceholder(tool)}
							value={target} disabled={!!running} aria-invalid={shownError ? true : undefined} aria-describedby={shownError ? 'diag-target-error' : undefined}
							onInput={e => runner.setTarget((e.target as HTMLInputElement).value)} onBlur={runner.leave} />
						{shownError && <p id="diag-target-error" class="field-error">{shownError}</p>}
					</div>
					<div class="actions">
						<button type="submit" disabled={!writable || !!running || (touched && !!invalid)}>{running ? DIAG_WORDS.running : DIAG_WORDS.run}</button>
					</div>
				</form>
				{!writable && <p class="muted" data-state="read-only">{DIAG_READ_ONLY()}</p>}
			</section>
			{(running || result || error) && <section class="card" aria-live="polite" aria-busy={!!running}>
				{running ? <p><span class="spinner" aria-hidden="true" /> {diagRunningText(running, elapsed)}</p>
					: error ? <p class="error" data-state="bad" role="alert">{error}</p>
					: result && head && <>
						<p>{head.title}<span class="muted"> · {head.detail}</span></p>
						<pre class="diag-output mono">{result.output || NO_OUTPUT()}</pre>
						{result.truncated && <p class="muted small">{OUTPUT_CUT()}</p>}
					</>}
			</section>}
			{DIAG_NOTE() && <p class="muted small">{DIAG_NOTE()}</p>}
		</main>
	);
}
