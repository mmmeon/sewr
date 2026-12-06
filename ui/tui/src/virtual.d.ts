// the build's modules that aren't files (build.ts's plugins)
declare module 'virtual:sewr-i18n-ids' {
	// each compiled English's id (web/dev/i18n.ts, build.ts)
	const ids: Record<string, string>;
	export default ids;
}
