// sewr's own definitions (core's built-in-defs.ts): built-in pages written
// as definitions, checked once per page load when this chunk first runs.
// A chunk of its own (with the checker, which the main bundle leaves out),
// loaded by such a page's screen (pages.ts); the sign-in asks their calls
// from core's BUILT_IN_ACCESS instead, so it never waits on this. Each
// page is shown by the package pages' screen, at the built-in page's path,
// with the session's answers for its own calls.

import { builtInAnswers, builtInPages, type PluginPage } from '@sewr/core';
import type { ComponentType } from 'preact';
import { useMemo } from 'preact/hooks';
import type { ScreenProps } from './pages.ts';

// (checked now, so a fault shows when the chunk loads; again in another language)
builtInPages();

type PluginScreen = ComponentType<ScreenProps & { page: PluginPage; answers: Map<string, boolean> }>;

// the screen of the built-in page at path, drawn by Screen (screens/plugin-page.tsx)
export function builtInScreen(path: string, Screen: PluginScreen): ComponentType<ScreenProps> {
	const pageOf = () => builtInPages().find(b => b.info.path === path)?.page;
	if (!pageOf()) throw new Error(`no built-in definition for ${path}`);
	return function BuiltInScreen(props: ScreenProps) {
		const page = pageOf()!;
		// the same map while its answers are the same (a new one starts the page's data anew)
		const { key, answers } = builtInAnswers(page, props.ext.access);
		const kept = useMemo(() => answers, [key]);
		return <Screen {...props} page={page} answers={kept} />;
	};
}
