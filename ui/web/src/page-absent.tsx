// A page that isn't there (the address names none, with why if a
// package's was left out), or one the session may not open: the shell's,
// loaded when one is asked for.

import { EXT_NO_ACCESS, noPageAccessText, protect, t } from '@sewr/core';
import type { ExtPages } from './extensions.ts';
import type { Page } from './pages.ts';

export type AbsentProps = { page: Page } | { page?: undefined; notes: ExtPages['notes'] | undefined; path: string };

// why a package's page at path isn't there: it's left out, or its
// definition refused
const pageNote = (notes: ExtPages['notes'] | undefined, path: string) =>
	(notes?.find(n => n.path === path) ?? notes?.find(n => !n.path && n.file === `${path.split('/')[2]}.json`))?.text;

export default function Absent(p: AbsentProps) {
	return p.page ? <NoAccess page={p.page} />
		: <main class="page"><p>{`${protect('error', t('sewr.web.page-absent.no_such_page', 'No such page.'))} `}{pageNote(p.notes, p.path)} <a href="#/">{t('sewr.core.pages.title.overview', 'Overview')}</a></p></main>;
}

function NoAccess({ page }: { page: Page }) {
	return (
		<main class="page">
			<section class="card">
				<h2>{page.title}</h2>
				<p>{page.plugin ? EXT_NO_ACCESS() : noPageAccessText(page)}</p>
				<p><a href="#/">{t('sewr.core.pages.title.overview', 'Overview')}</a></p>
			</section>
		</main>
	);
}
