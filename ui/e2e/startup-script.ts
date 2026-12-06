// The test init script the Startup order checks put on the router
// (e2e/startup.ts in the browser, tui-forms.ts' startup scenario in the
// terminal), as a package would have it, and putting the router back: the
// script and its links removed, the order's record as it was. router runs
// a shell command there (ROUTER_SH), input on its standard input.

export type RouterShell = (cmd: string, input?: string) => string;

export const TEST_SCRIPT = 'sewr-e2e-order';
export const TEST_TEXT = '#!/bin/sh /etc/rc.common\nSTART=70\nSTOP=30\nstart() { :; }\n';
export const ORDER_RECORD = '/etc/sewr/startup-order.json';

// the record's text, 'none' where there's none
export const orderRecord = (router: RouterShell) => router(`cat ${ORDER_RECORD} 2>/dev/null || echo none`);

// the script put in /etc/init.d, enabled (its S70 and K30 links)
export const putTestScript = (router: RouterShell) => router(`cat > /etc/init.d/${TEST_SCRIPT} && chmod 755 /etc/init.d/${TEST_SCRIPT} && /etc/init.d/${TEST_SCRIPT} enable`, TEST_TEXT);

// its links in /etc/rc.d, sorted: 'K30sewr-e2e-order S70sewr-e2e-order'
export const testLinks = (router: RouterShell) => router(`ls /etc/rc.d | grep -x '[SK][0-9]*${TEST_SCRIPT}' || true`).trim().split('\n').filter(Boolean).sort().join(' ');

export const testStartLine = (router: RouterShell) => router(`grep '^START=' /etc/init.d/${TEST_SCRIPT}`).trim();
export const testScriptText = (router: RouterShell) => router(`cat /etc/init.d/${TEST_SCRIPT}`);

// The script, its links, a new script beside it and the copy of a replaced
// one removed; the record put back as it was before (recordBefore, from
// orderRecord; removed if there was none). True if the record was put back.
export function removeTestScript(router: RouterShell, recordBefore: string): boolean {
	router(`[ -f /etc/init.d/${TEST_SCRIPT} ] && /etc/init.d/${TEST_SCRIPT} disable; rm -f /etc/init.d/${TEST_SCRIPT} /etc/init.d/${TEST_SCRIPT}.apk-new /etc/rc.d/[SK]*${TEST_SCRIPT} /etc/sewr/init.d-replaced/${TEST_SCRIPT}; true`);
	if (orderRecord(router) === recordBefore) return false;
	if (recordBefore === 'none') router(`rm -f ${ORDER_RECORD}`);
	else router(`cat > ${ORDER_RECORD} && chmod 600 ${ORDER_RECORD}`, recordBefore);
	return true;
}
