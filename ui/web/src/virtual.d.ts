// the build's modules that aren't files (vite.config.ts's plugins)
declare module 'virtual:sewr-i18n-ids' {
	// each compiled English's id (web/dev/i18n.ts)
	const ids: Record<string, string>;
	export default ids;
}
declare module 'virtual:sewr-search-index' {
	// the built-in forms as the search reads them, worded now (web/dev/search-index.ts)
	const searchForms: () => import('@sewr/core').SearchForm[];
	export default searchForms;
}
