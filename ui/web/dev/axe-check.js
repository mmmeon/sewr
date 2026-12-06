// Dev only (not part of the build): an accessibility check of the page as
// shown, with axe-core from local files. Serve node_modules/axe-core/
// axe.min.js next to the page (the dev container: copy it to /www/axe/),
// then run this in the page, e.g. with agent-browser:
//
//   agent-browser eval "$(cat web/dev/axe-check.js)"
//
// It answers with WCAG 2 A/AA violations: rule, impact, how many nodes and
// the first nodes' selectors. Never loads anything from elsewhere.
(async () => {
	if (!window.axe) await new Promise((ok, fail) => {
		const s = document.createElement('script');
		s.src = '/axe/axe.min.js';
		s.onload = ok;
		s.onerror = () => fail(new Error('no /axe/axe.min.js on this server'));
		document.head.append(s);
	});
	const r = await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] } });
	return JSON.stringify(r.violations.map(v => ({
		rule: v.id, impact: v.impact, nodes: v.nodes.length,
		where: v.nodes.slice(0, 3).map(n => n.target.join(' ')),
		why: v.nodes[0]?.failureSummary?.split('\n').slice(0, 3).join(' '),
	})));
})();
