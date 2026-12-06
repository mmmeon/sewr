#!/bin/sh
# Checks the sewr-cron rpcd plugin (root's crontab) and the rc object
# the Startup page uses, with their ACLs, over uhttpd's /ubus: lines
# busybox crond would skip or misread are refused when new (a line break
# smuggled into a field, # in a command, @reboot, out of range fields),
# kept when the file has them; % is written as it is; a crontab changed
# since it was read isn't overwritten; cron restarts after a write. For rc:
# names with / or .., actions it doesn't have, and the ACL. For the start
# order (sewr-system startup, set_order, use_new_script): the ACL, and
# with ROUTER_SH a script of its own (/etc/init.d/sewr-order-test, removed
# at the end) whose order is changed and whose .apk-new is put in place.
#
#   ROUTER_SH='podman exec sewr-dev sh -c' packages/sewr/tests/cron.sh URL
#
#   URL  e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#
# It writes root's crontab and puts it back at the end, and restarts cron
# (and only cron): run it against the dev container or a test router.
# With ROUTER_SH (a shell command on the router) it also checks the file
# on the router (mode, nothing left behind, crond restarted, a line the
# file had kept as it is).
#
# Needs curl and jq, and the `limited`, `viewer` and `noaccess` logins
# system.sh describes; the root password in PASSWORD, empty by default.

set -eu
URL=${1:?usage: $0 URL}/ubus
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
fails=0

call() {
	args=${4:-}
	[ -n "$args" ] || args='{}'
	REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
		curl -s "$URL" -H 'Content-Type: application/json' --data-binary @-)
	printf '  %-26s %s\n' "$2.$3" "$(printf '%s' "$REPLY" | tr '\n' ' ' | cut -c1-110)" >&2
}

check() {
	if printf '%s' "$REPLY" | jq -e "$2" >/dev/null 2>&1; then
		echo "ok   $1"
	else
		echo "FAIL $1: $(printf '%s' "$REPLY" | cut -c1-300)"
		fails=$((fails + 1))
	fi
}

expect() {
	if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi
}

login() {
	call $ANON session login "$(jq -nc --arg u "$1" --arg p "$PASSWORD" '{username: $u, password: $p}')"
	printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session // "null"'
}

S=$(login limited)
V=$(login viewer)
N=$(login noaccess)
X=$(login secrets)
WT=$(login watcher)
[ "$S" != null ] && [ "$V" != null ] && [ "$N" != null ] && [ "$X" != null ] && [ "$WT" != null ] || { echo "can't log in as limited, viewer, noaccess, secrets and watcher, see plugin.sh" >&2; exit 1; }

echo "== the ACL"
call "$V" sewr-cron crontab; check 'crontab: read sewr* alone: denied (commands may hold secrets)' '.error.code == -32002'
call "$V" sewr-cron users; check 'users: read sewr* alone: denied' '.error.code == -32002'
call "$X" sewr-cron crontab; check 'crontab: read private-sewr-secret*: granted' '.result[0] == 0'
call "$X" sewr-cron users; check 'users: read private-sewr-secret*: granted' '.result[0] == 0'
call "$X" sewr-cron set_crontab '{"text":"","version":""}'; check 'set_crontab: read private-sewr-secret*: denied' '.error.code == -32002'
call "$WT" sewr-cron crontab; check 'crontab: read private-sewr-watch*: denied' '.error.code == -32002'
call "$V" sewr-cron set_crontab '{"text":"","version":""}'; check 'set_crontab: a read-only login: denied' '.error.code == -32002'
call "$N" sewr-cron crontab; check 'crontab: a login without private-sewr-secret-cron: denied' '.error.code == -32002'
call $ANON sewr-cron crontab; check 'crontab: not signed in: denied' '.error.code == -32002'
call "$V" rc list; check 'rc list: a read-only login may see the services' '.result[0] == 0 and (.result[1] | has("cron"))'
call "$V" rc init '{"name":"cron","action":"restart"}'; check 'rc init: a read-only login: denied' '.error.code == -32002'
call "$N" rc list; check 'rc list: a login without sewr-services: denied' '.error.code == -32002'
call $ANON rc init '{"name":"cron","action":"restart"}'; check 'rc init: not signed in: denied' '.error.code == -32002'
call "$S" file write '{"path":"/etc/crontabs/root","data":"x"}'; check 'no file write for the page' '.error.code == -32002'

echo "== rc: what it refuses"
for a in '{"name":"../init.d/cron","action":"restart"}' '{"name":"cron/../cron","action":"restart"}' '{"name":"..","action":"restart"}' \
	'{"name":"/etc/init.d/cron","action":"restart"}' '{"name":"cron","action":"status"}' '{"name":"cron","action":"restart; reboot"}'; do
	call "$S" rc init "$a"; check "rc init $a: refused" '.result == [2]'
done
# rpcd takes an empty name as /etc/init.d/ itself, whose exec fails: the
# page never sends one
call "$S" rc init '{"name":"","action":"start"}'; check 'rc init of an empty name: nothing runs' '.result == [0] or .result == [2]'
call "$S" rc init '{"name":"cron;reboot","action":"restart"}'; check 'rc init cron;reboot: no such script' '.result == [4]'
call "$S" rc init '{"name":"sewr-nosuch","action":"start"}'; check 'rc init of a script that is not there: NOT_FOUND' '.result == [4]'
call "$S" rc list '{"name":"cron"}'; check 'rc list of one' '.result[1] | keys == ["cron"]'
[ -z "${ROUTER_SH:-}" ] || PID=$($ROUTER_SH 'pidof crond')
call "$S" rc init '{"name":"cron","action":"restart"}'; check 'rc init cron restart' '.result == [0]'
[ -z "${ROUTER_SH:-}" ] || expect '... crond has a new pid' '[ "$($ROUTER_SH "pidof crond")" != "$PID" ]'
call "$S" rc list '{"name":"cron"}'; check '... and runs' '.result[1].cron.running == true'

echo "== the start order"
call "$V" sewr-system startup; check 'startup: a read-only login may see it' '.result[0] == 0 and (.result[1].scripts.cron.start_line == true)'
call "$N" sewr-system startup; check 'startup: a login without sewr-services: denied' '.error.code == -32002'
call "$V" sewr-system set_order '{"name":"cron","start":51}'; check 'set_order: a read-only login: denied' '.error.code == -32002'
call "$V" sewr-system use_new_script '{"name":"cron"}'; check 'use_new_script: a read-only login: denied' '.error.code == -32002'
call $ANON sewr-system set_order '{"name":"cron","start":51}'; check 'set_order: not signed in: denied' '.error.code == -32002'
call "$S" sewr-system set_order '{"name":"cron","start":"51"}'; check 'set_order: a number as a string: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-system set_order '{"name":"cron","start":8}'; check 'set_order: 8: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-system set_order '{"name":"cron"}'; check 'set_order: no number: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-system set_order '{"name":"sewr-nosuch","start":50}'; check 'set_order: no such script: NOT_FOUND' '.result == [4]'
call "$S" sewr-system use_new_script '{"name":"cron"}'; check 'use_new_script: no cron.apk-new: NOT_FOUND' '.result == [4]'
if [ -n "${ROUTER_SH:-}" ]; then
	OT=/etc/init.d/sewr-order-test
	# the script, its links, the copy of the script use_new_script replaced and
	# its entry in the record (the file goes if that was its only one)
	order_restore() {
		$ROUTER_SH "[ -e $OT ] && $OT disable; rm -f /etc/rc.d/[SK][0-9]*sewr-order-test $OT $OT.apk-new /etc/sewr/init.d-replaced/sewr-order-test; rmdir /etc/sewr/init.d-replaced 2>/dev/null; true"
		$ROUTER_SH "ucode -e 'import { readfile, writefile, unlink } from \"fs\"; const p = \"/etc/sewr/startup-order.json\"; const r = json(readfile(p) ?? \"null\"); if (r) { delete r[\"sewr-order-test\"]; if (length(r)) writefile(p, sprintf(\"%J\\n\", r)); else unlink(p); }'"
	}
	trap 'st=$?; order_restore; exit $st' EXIT
	trap 'exit 130' INT TERM HUP
	$ROUTER_SH "printf '#!/bin/sh /etc/rc.common\nSTART=50\nSTOP=50\n' > $OT && chmod 0755 $OT && $OT enable"
	call "$S" sewr-system set_order '{"name":"sewr-order-test","start":70,"stop":15}'; check 'set_order on an enabled script' '.result[1] == {changed: true, enabled: true, package: {start: 50, stop: 50}}'
	call "$S" rc list '{"name":"sewr-order-test"}'; check "... rpcd's rc list: the new numbers, enabled" '.result[1]["sewr-order-test"] | .start == 70 and .stop == 15 and .enabled == true'
	expect "... rc.common's enabled too, its links S70 and K15" '$ROUTER_SH "$OT enabled && ls /etc/rc.d | grep sewr-order-test | tr \"\n\" \" \"" | grep -qx "K15sewr-order-test S70sewr-order-test "'
	$ROUTER_SH "$OT disable && $OT enable"
	expect '... disable and enable keep it' '[ "$($ROUTER_SH "ls /etc/rc.d | grep sewr-order-test | tr \"\n\" \" \"")" = "K15sewr-order-test S70sewr-order-test " ]'
	$ROUTER_SH "printf '#!/bin/sh /etc/rc.common\n# new\nSTART=55\nSTOP=50\n' > $OT.apk-new && chmod 0755 $OT.apk-new"
	call "$S" sewr-system startup; check 'startup: its .apk-new waits' '.result[1].scripts["sewr-order-test"].pending == true and (.result[1].scripts | has("sewr-order-test.apk-new") | not)'
	call "$S" sewr-system use_new_script '{"name":"sewr-order-test","keep_order":true}'; check 'use_new_script keeping the order' '.result[1] == {enabled: true, kept: true, replaced: "/etc/sewr/init.d-replaced/sewr-order-test", start: 70, stop: 15}'
	expect '... the new script with START=70, no .apk-new left' '[ "$($ROUTER_SH "sed -n 2,3p $OT; ls $OT.apk-new 2>/dev/null | wc -l" | tr "\n" " ")" = "# new START=70 0 " ]'
	call "$S" sewr-system set_order '{"name":"sewr-order-test","start":55,"stop":50}'; check "... back to the package's numbers" '.result[1] == {changed: true, enabled: true}'
	order_restore
	trap - EXIT INT TERM HUP
	call "$S" sewr-system startup; check 'removed again' '.result[1].scripts | has("sewr-order-test") | not'
fi

echo "== the crontab"
call "$S" sewr-cron crontab; check 'crontab: text and version' '.result[0] == 0 and (.result[1].text | type) == "string" and (.result[1].version | test("^[0-9]+-[0-9a-f]{8}$"))'
TAB=$(printf '%s' "$REPLY" | jq -c '.result[1].text')
VER=$(printf '%s' "$REPLY" | jq -r '.result[1].version')
if [ -n "${ROUTER_SH:-}" ]; then
	$ROUTER_SH 'cp -a /etc/crontabs/root /tmp/sewr-cron-keep 2>/dev/null || true'
	restore() {
		$ROUTER_SH 'if [ -e /tmp/sewr-cron-keep ]; then mv /tmp/sewr-cron-keep /etc/crontabs/root; else rm -f /etc/crontabs/root; fi; rm -f /tmp/sewr-cron-pwned*; /etc/init.d/cron restart'
	}
	trap 'st=$?; restore; exit $st' EXIT
	trap 'exit 130' INT TERM HUP
fi

# set TEXT-AS-JSON: set_crontab with the version as read
set_tab() {
	call "$S" sewr-cron set_crontab "$(jq -nc --argjson t "$1" --arg v "$VER" '{text: $t, version: $v}')"
}

echo "== refused before anything is written"
for l in \
	'"0\n@reboot touch /tmp/sewr-cron-pwned1 x x x x"' \
	'"0 4 * * * echo a\n@reboot touch /tmp/sewr-cron-pwned2"' \
	'"0 4\n* * * touch /tmp/sewr-cron-pwned3"' \
	'"0 4 * * * echo a\r* * * * * touch /tmp/sewr-cron-pwned4"' \
	'"@reboot touch /tmp/sewr-cron-pwned5"' '"@hourly echo x"' \
	'"PATH=/tmp"' '"SHELL=/tmp/sh"' '"MAILTO=x"' \
	'"60 * * * * echo x"' '"* 24 * * * echo x"' '"* * 0 * * echo x"' '"* * 32 * * echo x"' '"* * * 13 * echo x"' '"* * * * 7 echo x"' \
	'"*/0 * * * * echo x"' '"5/10 * * * * echo x"' '"1,,2 * * * * echo x"' '"* * * january * echo x"' \
	'"$(touch /tmp/sewr-cron-pwned6) * * * * echo x"' '"* * * * echo five-only"' '"* * * * *"' '"* * * * *   "' \
	'"* * * * * curl http://x/#frag"' '"* * * * * echo a # comment"' '"* * * * * echo \u001b[1m"' '"* * * * * echo a\u007f"'; do
	set_tab "$(jq -nc --argjson t "$TAB" --argjson l "$l" '$t + $l + "\n"')"
	check "$(printf '%s' "$l" | cut -c1-50): refused" '.result[1].refused == "invalid_line" and .result[1].line > 0'
done
set_tab "$(jq -nc --argjson t "$TAB" '$t + "* * * * * echo x\u0000\n@reboot touch /tmp/sewr-cron-pwned7\n"')"
check 'a NUL ends the text before the plugin sees it: only what comes before arrives' '.result[1].changed == true'
call "$S" sewr-cron crontab
check '... so the line after it never arrived' ".result[1].text == ($TAB + \"* * * * * echo x\n\")"
VER=$(printf '%s' "$REPLY" | jq -r '.result[1].version')
call "$S" sewr-cron set_crontab '{"text":"","version":"0-00000000"}'; check 'an old version: refused, conflict' '.result[1] == {refused: "conflict"}'
call "$S" sewr-cron set_crontab '{"text":["x"],"version":""}'; check 'not a string: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-cron set_crontab "{\"text\":\"$(printf 'x%.0s' $(seq 1 33000))\",\"version\":\"$VER\"}"; check 'over 32 KiB: INVALID_ARGUMENT' '.result == [2] or .error.code == -32700'
call "$S" sewr-cron set_crontab "$(jq -nc --arg v "$VER" '{text: "", version: $v, path: "/etc/shadow"}')"; check 'an argument it does not take: INVALID_ARGUMENT' '.result == [2]'

echo "== written"
[ -z "${ROUTER_SH:-}" ] || PID=$($ROUTER_SH 'pidof crond')
NEW='"# sewr test\n*/5 * * * * echo \"$(date +%Y-%m-%d) 100%\" > /dev/null\n0 4 * * mon-fri echo weekdays\n#0 3 1 jan * echo off\n\t30\t2 * *  SUN  echo tabs  \n0,30 8-18/2 1-15 jun-aug 0 echo ranges\n0 22-2 * * fri-mon echo overnight"'
set_tab "$(jq -nc --argjson t "$TAB" --argjson n "$NEW" '$t + $n')"
check 'entries with %, names, steps, ranges (one wrapping around), tabs, a disabled one and a comment: written, cron restarted' '.result[1].changed == true and .result[1].restarted == true'
VER=$(printf '%s' "$REPLY" | jq -r '.result[1].version')
call "$S" sewr-cron crontab
check '... as sent, % as it is, a line break added at the end' ".result[1].text == ($TAB + $NEW + \"\n\") and .result[1].version == \"$VER\""
set_tab "$(printf '%s' "$REPLY" | jq -c '.result[1].text')"; check 'the same text again: unchanged' '.result[1] | .changed == false and .version != null'
if [ -n "${ROUTER_SH:-}" ]; then
	expect 'mode 0600, no temporary file left' '[ "$($ROUTER_SH "ls -l /etc/crontabs/root | cut -c1-10; ls -a /etc/crontabs | grep -c sewr || true" | tr "\n" " ")" = "-rw------- 0 " ]'
	expect 'crond restarted (a new pid)' '[ "$($ROUTER_SH "pidof crond")" != "$PID" ]'
	# lines crond skips that the file had already are kept as they are
	$ROUTER_SH "printf '%s\n' '@reboot echo by hand' 'PATH=/usr/bin:/bin' >> /etc/crontabs/root"
	call "$S" sewr-cron crontab; VER=$(printf '%s' "$REPLY" | jq -r '.result[1].version'); T=$(printf '%s' "$REPLY" | jq -c '.result[1].text')
	set_tab "$(jq -nc --argjson t "$T" '$t + "1 1 * * * echo more\n"')"
	check 'lines the file had (@reboot, PATH=): kept' '.result[1].changed == true'
	expect '... the file has them and the new one' '[ "$($ROUTER_SH "tail -n 3 /etc/crontabs/root")" = "@reboot echo by hand
PATH=/usr/bin:/bin
1 1 * * * echo more" ]'
	VER=$(printf '%s' "$REPLY" | jq -r '.result[1].version')
	# a symlinked crontab: its target is replaced, the link stays
	$ROUTER_SH 'cp /etc/crontabs/root /tmp/sewr-cron-target; rm /etc/crontabs/root; ln -s /tmp/sewr-cron-target /etc/crontabs/root'
	set_tab "$(jq -nc --argjson t "$TAB" '$t + "2 2 * * * echo via link\n"')"
	check 'through a symlink' '.result[1].changed == true'
	expect '... the link stays, its target has the text' '[ "$($ROUTER_SH "readlink /etc/crontabs/root; tail -n 1 /tmp/sewr-cron-target")" = "/tmp/sewr-cron-target
2 2 * * * echo via link" ]'
	$ROUTER_SH 'rm -f /etc/crontabs/root /tmp/sewr-cron-target; cp /tmp/sewr-cron-keep /etc/crontabs/root 2>/dev/null || true'
	call "$S" sewr-cron crontab; VER=$(printf '%s' "$REPLY" | jq -r '.result[1].version')
	PWNED=$($ROUTER_SH 'ls /tmp/sewr-cron-pwned* 2>/dev/null | wc -l')
	expect 'none of the injected commands ran' '[ "$PWNED" = 0 ]'
fi
call "$S" sewr-cron crontab; VER=$(printf '%s' "$REPLY" | jq -r '.result[1].version')
set_tab "$TAB"; check 'put back as it was' '.result[1].changed == true or .result[1].changed == false'
call "$S" sewr-cron crontab; check '... and it is' ".result[1].text == $TAB"
if [ -n "${ROUTER_SH:-}" ]; then
	restore
	trap - EXIT INT TERM HUP
fi

call "$S" session destroy
call "$V" session destroy
call "$N" session destroy
call "$X" session destroy
call "$WT" session destroy
[ $fails -eq 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
