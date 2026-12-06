#!/bin/sh
# Checks the sewr-packages rpcd plugin (apk: list, upgrades, search,
# install, remove, upgrade one or several, update) and its ACL over uhttpd's /ubus:
# names and search terms that try to smuggle in options, constraints,
# files or shell syntax are refused before anything runs; sewr and apk
# itself are never removed, nor a package others depend on; one action
# runs at a time (busy otherwise); a job's output comes by offset, with
# apk's exit status at the end.
#
#   ROUTER_SH='podman exec sewr-dev sh -c' packages/sewr/tests/packages.sh URL
#
#   URL  e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#
# It installs and removes TEST_PKG (whois by default: small, needs only
# libc; it must not be installed before), upgrades it (a no-op) and
# updates the package lists (network; with ROUTER_SH the lists as they
# were are put back at the end): run it against the dev container or a
# test router only.
#
# With ROUTER_SH (a shell command on the router) it also checks the job's
# files (a root-only directory, 0600), that apk's lock makes a job end
# as locked, how a job that just started, one whose runner is gone, and
# one whose pid is another process's read, that jobs run in an empty
# directory (apk add would open ./NAME if NAME has a '.'), that output
# comes in whole characters and is cut to its tail past 1 MiB, the
# runner's own checks, and that none of the injected commands ran; a
# download from a URL (a file of its own served by the router's uhttpd
# over http, refused over https for its self-signed certificate, a 404,
# one past 32 MiB, and one of OpenWrt's packages from downloads.openwrt.org,
# untrusted as its packages are and listed: only simulated) becomes the
# caller's upload or leaves nothing, and the runner's checks of a download;
# LuCI's configured language, read for the translations (a
# /etc/config/luci of its own, only where there's none). With
# HARNESS (harness.uc on the router) as well, a copy of the plugin whose
# callback throws must answer UNKNOWN_ERROR at once, and a start whose
# start-stop-daemon call times out must leave the job's own end (and
# write none of its own when nothing began), and one whose start-stop-daemon
# ran but whose file exec never answers must answer started from the pid
# file at once (rpcd misses such ends). With SLOW=1 as well,
# it puts a stand-in for /usr/bin/apk in place for a while (queries wait
# 5 s, anything else 40 s, then the real one runs; put back at the end, or
# when stopped): a job outlives rpcd's 30 s and an rpcd reload, a second
# start meanwhile is busy, one apk query runs at a time (the same one
# shared, three more waiting, the rest busy), a change to the feeds makes
# upgradable ask apk again, stop ends a job and all it runs, and a killed
# runner reads as lost.
#
# Needs curl and jq, and the `limited`, `viewer` and `noaccess` logins
# system.sh describes; the root password in PASSWORD, empty by default.

set -eu
URL=${1:?usage: $0 URL}/ubus
PASSWORD=${PASSWORD:-}
PKG=${TEST_PKG:-whois}
ANON=00000000000000000000000000000000
DIR=/var/run/rpcd/sewr-packages
FAKE=0123456789abcdef0123456789abcdef
TMP=$(mktemp -d)
# the package lists as they were (apk's cache: the update below makes them
# new, and the pages say how old they are; fresh ones raise the upgrades
# notice), put back at the end with their times
LISTS=/tmp/sewr-pkg-lists-keep
if [ -n "${ROUTER_SH:-}" ]; then
	$ROUTER_SH "[ ! -e $LISTS ] || { echo '$LISTS is there: a run that was stopped? put its lists back in apk'\''s cache first' >&2; exit 1; }
		mkdir -p $LISTS; for d in /etc/apk/cache /var/cache/apk; do [ ! -d \$d ] || { mkdir -p $LISTS\$d; cp -p \$d/APKINDEX.*.tar.gz $LISTS\$d/ 2>/dev/null; }; done; :"
fi
finish() {
	rm -rf "$TMP"
	[ -z "${ROUTER_SH:-}" ] || $ROUTER_SH "[ -d $LISTS ] || exit 0
		for d in /etc/apk/cache /var/cache/apk; do [ -d $LISTS\$d ] || continue; rm -f \$d/APKINDEX.*.tar.gz; cp -p $LISTS\$d/* \$d/ 2>/dev/null; done; rm -rf $LISTS" || true
}
trap 'st=$?; finish; exit $st' EXIT
trap 'exit 130' INT TERM HUP
fails=0

call() {
	args=${4:-}
	[ -n "$args" ] || args='{}'
	REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
		curl -s -m 40 "$URL" -H 'Content-Type: application/json' --data-binary @-)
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

# start ACTION [NAME]
start() {
	if [ $# -gt 1 ]; then
		call "$S" sewr-packages start "$(jq -nc --arg a "$1" --arg n "$2" '{action: $a, name: $n}')"
	else
		call "$S" sewr-packages start "$(jq -nc --arg a "$1" '{action: $a}')"
	fi
}

# wait until the job ends (at most $1 s, 120 by default); REPLY: its last state
wait_job() {
	n=0
	while :; do
		call "$S" sewr-packages job '{"offset":0}'
		printf '%s' "$REPLY" | jq -e '.result[1].job.running == true' >/dev/null 2>&1 || break
		n=$((n + 1))
		[ $n -lt "${1:-120}" ] || break
		sleep 1
	done
}

job_id() {
	call "$S" sewr-packages job
	printf '%s' "$REPLY" | jq -r '.result[1].job.id // ""'
}

S=$(login limited)
V=$(login viewer)
N=$(login noaccess)
X=$(login secrets)
[ "$S" != null ] && [ "$V" != null ] && [ "$N" != null ] && [ "$X" != null ] || { echo "can't log in as limited, viewer, noaccess and secrets, see plugin.sh" >&2; exit 1; }

echo "== the ACL"
call "$V" sewr-packages list; check 'list: a read-only login may see the packages' '.result[0] == 0 and (.result[1].packages | map(.name) | index("busybox") != null)'
call "$V" sewr-packages upgradable; check 'upgradable: read-only, allowed' '.result[0] == 0 and (.result[1].packages | type) == "array"'
call "$V" sewr-packages search '{"term":"curl"}'; check 'search: read-only, allowed' '.result[0] == 0'
call "$V" sewr-packages job; check 'job: read-only, allowed' '.result[0] == 0'
call "$V" sewr-packages start "{\"action\":\"install\",\"name\":\"$PKG\"}"; check 'start: a read-only login: denied' '.error.code == -32002'
call "$V" sewr-packages start '{"action":"update"}'; check 'start update: a read-only login: denied' '.error.code == -32002'
call "$N" sewr-packages list; check 'list: a login without sewr-packages: denied' '.error.code == -32002'
call "$N" sewr-packages start '{"action":"update"}'; check 'start: a login without sewr-packages: denied' '.error.code == -32002'
call $ANON sewr-packages list; check 'list: not signed in: denied' '.error.code == -32002'
call $ANON sewr-packages job; check 'job: not signed in: denied' '.error.code == -32002'
call "$V" sewr-packages info '{"name":"busybox"}'; check 'info: read-only, allowed' '.result[0] == 0 and .result[1].package.installed == true'
call "$V" sewr-packages feeds; check 'feeds: read sewr* alone: denied (URLs can hold credentials)' '.error.code == -32002'
call "$X" sewr-packages feeds; check 'feeds: read private-sewr-secret*: granted' '.result[0] == 0'
call "$X" sewr-packages set_feed '{"id":"customfeeds","text":"","version":"0-811c9dc5"}'; check 'set_feed: read private-sewr-secret*: denied' '.error.code == -32002'
call "$V" sewr-packages upload '{"offset":0,"size":4,"data":"YWJjZA=="}'; check 'upload: a read-only login: denied' '.error.code == -32002'
call "$S" sewr-packages start_untrusted '{"upload":"0123456789abcdef0123456789abcdef"}'; check 'start_untrusted: limited (write sewr*) has the group; not its upload' '.result[0] == 4'
call "$S" sewr-packages info '{"name":"--allow-untrusted"}'; check 'info: an option as a name: refused' '.result[0] == 2'
call "$S" sewr-packages start '{"action":"install","name":"whois","untrusted":true}'; check 'start: untrusted is no option of start' '.result[0] == 2'
call "$S" sewr-packages start '{"action":"update","simulate":true}'; check 'start: update takes no simulate' '.result[0] == 2'
call "$S" sewr-packages start '{"action":"install_file","upload":"0123456789abcdef0123456789abcdef"}'; check 'start install_file: not this session'"'"'s upload' '.result[0] == 4'
call "$S" sewr-packages start '{"action":"install_file","id":"0123456789abcdef0123456789abcdef"}'; check 'start: id, the old name of upload, is gone' '.result[0] == 2'
call "$S" sewr-packages start_untrusted '{"action":"install_file","upload":"0123456789abcdef0123456789abcdef"}'; check 'start_untrusted: no action (it is install_file)' '.result[0] == 2'
call "$S" sewr-packages start_untrusted '{"upload":"0123456789abcdef0123456789abcdef","name":"whois"}'; check 'start_untrusted: no name either' '.result[0] == 2'

echo "== an uploaded file that isn't a package: refused at each step, nothing installed"
call "$S" sewr-packages upload '{"offset":0,"size":8,"data":"bm90IGFw"}'; check 'upload: the first 6 of 8 bytes' '.result[1].received == 6 and (.result[1].id | test("^[0-9a-f]{32}$"))'
UID_=$(printf '%s' "$REPLY" | jq -r '.result[1].id')
call "$S" sewr-packages upload_info; check "upload_info: the caller's upload" ".result[1].upload == {id: \"$UID_\", received: 6, size: 8, checked: false} and .result[1].max == 33554432 and .result[1].chunk == 36864 and .result[1].idle == 600"
call "$S" sewr-packages check_upload "{\"id\":\"$UID_\"}"; check 'check_upload before its end: refused, incomplete' '.result[1] == {refused: "incomplete", received: 6, size: 8}'
call "$S" sewr-packages start "{\"action\":\"install_file\",\"upload\":\"$UID_\"}"; check 'install_file before its end: refused, incomplete' '.result[1] == {refused: "incomplete", received: 6, size: 8}'
call "$S" sewr-packages upload "{\"id\":\"$UID_\",\"offset\":6,\"data\":\"aw==\"}"; check '... one byte more' '.result[1].received == 7'
call "$S" sewr-packages upload "{\"id\":\"$UID_\",\"offset\":7,\"data\":\"IQ==\"}"; check '... and its last' '.result[1].received == 8'
call "$S" sewr-packages start "{\"action\":\"install_file\",\"upload\":\"$UID_\"}"; check 'install_file unchecked: refused, unchecked' '.result[1] == {refused: "unchecked"}'
call "$S" sewr-packages check_upload "{\"id\":\"$UID_\"}"; check 'checked: not a package' '.result[1].valid == false and .result[1].signature == "bad"'
call "$S" sewr-packages start "{\"action\":\"install_file\",\"upload\":\"$UID_\"}"; check 'install_file of it: refused, invalid' '.result[1] == {refused: "invalid"}'
call "$S" sewr-packages discard "{\"id\":\"$UID_\"}"; check 'discarded' '.result[1] == {discarded: true}'
call "$S" sewr-packages upload '{"offset":0,"size":33554433,"data":"bm90IGFw"}'; check 'an upload over 32 MiB: refused, too_big' '.result[1] == {refused: "too_big", max: 33554432}'
call "$S" sewr-packages set_feed '{"id":"../../etc/passwd","text":"","version":"0-811c9dc5"}'; check 'set_feed: only the feeds files' '.result[0] == 2'
call "$S" sewr-packages set_feed '{"file":"customfeeds","text":"","version":"0-811c9dc5"}'; check 'set_feed: file, the old name of id, is gone' '.result[0] == 2'
call $ANON sewr-packages start '{"action":"update"}'; check 'start: not signed in: denied' '.error.code == -32002'
call "$V" sewr-packages stop; check 'stop: a read-only login: denied' '.error.code == -32002'
call $ANON sewr-packages stop; check 'stop: not signed in: denied' '.error.code == -32002'
call "$S" file exec '{"command":"/usr/bin/apk","params":["update"]}'; check 'no file exec for the page' '.error.code == -32002'

echo "== what it lists"
call "$S" sewr-packages list
check 'list: names, versions, sizes, descriptions, world, required_by' '.result[1].packages | map(select(.name == "busybox"))[0] | (.version | type) == "string" and .size > 0 and (.description | type) == "string" and .world == true and (.required_by | index("base-files") != null)'
check '... and when the lists were fetched, by the router'"'"'s clock' '.result[1].lists | has("updated") and (.now | type) == "number"'
check "... $PKG isn't installed (the test installs it)" ".result[1].packages | map(.name) | index(\"$PKG\") == null"
LISTED=$(printf '%s' "$REPLY" | jq -r '.result[1].lists.updated != null')
if [ "$LISTED" = true ]; then
	call "$S" sewr-packages search "{\"term\":\"$PKG\"}"; check "search $PKG: found, with a description" ".result[1].descriptions == true and (.result[1].packages | map(select(.name == \"$PKG\"))[0].description | length > 0)"
	call "$S" sewr-packages search '{"term":"LUCI-APP-FIRE"}'; check 'search ignores case' '.result[1].packages | map(.name) | index("luci-app-firewall") != null'
	call "$S" sewr-packages search '{"term":"lib"}'; check 'search lib: names only (too much for descriptions) or all' '.result[0] == 0 and (.result[1].packages | length) > 100'
fi

echo "== refused before anything runs"
[ -z "${ROUTER_SH:-}" ] || { $ROUTER_SH 'rm -f /tmp/sewr-pkg-pwned*'; ID0=$(job_id); }
for n in '' '-v' '--allow-untrusted' '-X' '--force-overwrite' '.hidden' '_x' 'a b' 'a;touch /tmp/sewr-pkg-pwned1' \
	'$(touch /tmp/sewr-pkg-pwned2)' '`touch /tmp/sewr-pkg-pwned3`' 'a|b' 'a&b' "a'b" 'a"b' 'a\b' '../../tmp/x' '/tmp/x' 'x.apk' 'X.APK' 'x.adb' \
	'whois=1.0' 'whois>1' 'whois<1' 'whois~1' 'whois@edge' '!whois' 'who*' 'who?s' '[ab]' 'ä' \
	"$(printf 'x%.0s' $(seq 1 129))"; do
	start install "$n"; check "install $(printf '%s' "$n" | cut -c1-40): refused" '.result == [2]'
done
call "$S" sewr-packages start '{"action":"install","name":"whois\nreboot"}'; check 'a name with a line break: refused' '.result == [2]'
call "$S" sewr-packages start '{"action":"install","name":"whois\t-v"}'; check 'a name with a tab: refused' '.result == [2]'
call "$S" sewr-packages start '{"action":"install","name":"-\u0000whois"}'; check 'a name with a NUL (cut there): refused' '.result == [2]'
for a in remove upgrade; do
	start $a '-v'; check "$a -v: refused" '.result == [2]'
	start $a 'x;reboot'; check "$a x;reboot: refused" '.result == [2]'
	start $a ''; check "$a without a name: refused" '.result == [2]'
done
many() { call "$S" sewr-packages start "{\"action\":\"$1\",\"names\":$2${3:+,$3}}"; }
many upgrade '[]'; check 'upgrade of no names: refused' '.result == [2]'
many upgrade '["whois","-v"]'; check 'upgrade of names, one of them -v: refused' '.result == [2]'
many upgrade '["whois","x;reboot"]'; check '... one of them x;reboot: refused' '.result == [2]'
many upgrade '["whois","whois"]'; check '... a name twice: refused' '.result == [2]'
many upgrade '["whois",1]'; check '... one not a string: refused' '.result == [2]'
many upgrade '"whois"'; check '... names not a list: refused' '.result == [2]'
many upgrade '["whois"]' '"name":"whois"'; check '... names and a name: refused' '.result == [2]'
many upgrade "$(seq 1 257 | jq -Rcs 'split("\n")[:-1] | map("p" + .)')"; check '... 257 names: refused' '.result == [2]'
for a in remove update; do
	many $a '["whois"]'; check "$a of names: refused" '.result == [2]'
done
many install '["whois","-v"]'; check 'install of names, one of them -v: refused' '.result == [2]'
many install '["whois","whois"]'; check '... a name twice: refused' '.result == [2]'
call "$S" sewr-packages fetch '{"url":"http://127.0.0.1/x.apk"}'; check 'fetch of an http URL without http: refused, http' '.result[1] == {refused: "http"}'
call "$S" sewr-packages fetch '{"url":"https://bob:s3cret@127.0.0.1/x.apk"}'; check 'fetch of a URL with a password: refused, credentials' '.result[1] == {refused: "credentials"}'
for u in '' 'ftp://127.0.0.1/x.apk' 'file:///etc/passwd' '/tmp/x.apk' '-O/tmp/x' 'https://127.0.0.1/x y.apk' 'https://127.0.0.1/x.apk#f' \
	'https://127.0.0.1/a"b' "https://127.0.0.1/a'b" 'https://127.0.0.1/a\b' 'https://127.0.0.1/a`id`' 'https://-x/a' 'https://127.0.0.1:0/a' \
	'https://127.0.0.1:65536/a' 'https://ä.example/a' "https://127.0.0.1/$(printf 'x%.0s' $(seq 1 2040))"; do
	call "$S" sewr-packages fetch "$(jq -nc --arg u "$u" '{url: $u, http: true}')"; check "fetch $(printf '%s' "$u" | cut -c1-40): refused" '.result == [2]'
done
call "$S" sewr-packages fetch '{"url":"https://127.0.0.1/x.apk","http":"yes"}'; check 'fetch: http not a boolean: refused' '.result == [2]'
call "$S" sewr-packages fetch '{"url":"https://127.0.0.1/x.apk","name":"whois"}'; check 'fetch: an argument it does not take: refused' '.result == [2]'
call "$V" sewr-packages fetch '{"url":"https://127.0.0.1/x.apk"}'; check 'fetch: a read-only login: denied' '.error.code == -32002'
call $ANON sewr-packages fetch '{"url":"https://127.0.0.1/x.apk"}'; check 'fetch: not signed in: denied' '.error.code == -32002'
call "$S" sewr-packages translations '{"name":"-v"}'; check 'translations of -v: refused' '.result == [2]'
start update whois; check 'update with a name: refused' '.result == [2]'
start reboot; check 'an action it does not have: refused' '.result == [2]'
start 'add'; check 'apk'"'"'s own command names are not actions: refused' '.result == [2]'
call "$S" sewr-packages start '{"action":["install"],"name":"whois"}'; check 'an action that is not a string: refused' '.result == [2]'
call "$S" sewr-packages start "{\"action\":\"install\",\"name\":\"$PKG\",\"options\":\"--allow-untrusted\"}"; check 'an argument it does not take: refused' '.result == [2]'
call "$S" sewr-packages start "{\"action\":\"install\",\"name\":\"$PKG\",\"repository\":\"http://x/\"}"; check '... a repository: refused' '.result == [2]'
for t in '' 'a' '-v' '--x' 'a b' '*' 'a*' '$(id)' 'a;b' '../x' "$(printf 'x%.0s' $(seq 1 65))"; do
	call "$S" sewr-packages search "$(jq -nc --arg t "$t" '{term: $t}')"; check "search $(printf '%s' "$t" | cut -c1-30): refused" '.result == [2]'
done
call "$S" sewr-packages job '{"offset":-1}'; check 'job: a negative offset: refused' '.result == [2]'
for n in sewr apk-mbedtls apk-openssl apk-tools apk; do
	start remove $n; check "remove $n: never (refused, kept)" '.result[1] == {refused: "kept"}'
done
start remove rpcd; check 'remove rpcd: others depend on it, refused (required) with their names' '.result[1].refused == "required" and (.result[1].required_by | index("rpcd-mod-file") != null)'
start remove busybox; check 'remove busybox: refused (base-files needs it)' '.result[1].refused == "required" and (.result[1].required_by | index("base-files") != null)'
start remove "$PKG"; check "remove $PKG (not installed): refused, not_installed" '.result[1] == {refused: "not_installed"}'
if [ -n "${ROUTER_SH:-}" ]; then
	expect 'no job started for any of them' '[ "$(job_id)" = "$ID0" ]'
	expect 'none of the injected commands ran' '[ "$($ROUTER_SH "ls /tmp/sewr-pkg-pwned* 2>/dev/null | wc -l")" = 0 ]'
	expect 'apk-mbedtls, rpcd and busybox are still there' '$ROUTER_SH "apk info -e apk-mbedtls rpcd busybox" >/dev/null'
fi

echo "== install, upgrade, remove $PKG"
start install "$PKG"; check "install $PKG: started, running" ".result[1].started == true and .result[1].job.running == true and .result[1].job.action == \"install\" and .result[1].job.name == \"$PKG\""
ID=$(printf '%s' "$REPLY" | jq -r '.result[1].job.id')
wait_job
check '... ended with exit status 0' ".result[1].job | .id == \"$ID\" and .running == false and .code == 0 and (.ended | type) == \"number\""
check "... the output: the command, then apk's" ".result[1].output | startswith(\"\$ apk add --no-interactive --no-progress -- $PKG\n\") and test(\"Installing $PKG\")"
SIZE=$(printf '%s' "$REPLY" | jq -r '.result[1].size')
FULL=$(printf '%s' "$REPLY" | jq -c '.result[1].output')
check '... next and size: the end of the output' ".result[1].next == $SIZE and .result[1].offset == 0"
call "$S" sewr-packages job '{"offset":10}'; check 'job from an offset: the rest of the output' ".result[1].output == ($FULL | .[10:]) and .result[1].offset == 10 and .result[1].next == $SIZE"
call "$S" sewr-packages job "{\"offset\":$SIZE}"; check '... from its end: nothing new' '.result[1].output == ""'
call "$S" sewr-packages job "{\"offset\":$((SIZE + 100))}"; check '... past its end (another job'"'"'s offset): from the start' ".result[1].offset == 0 and .result[1].output == $FULL"
call "$S" sewr-packages job "{\"id\":\"$FAKE\",\"offset\":10}"; check '... asked with another job'"'"'s id: from the start' ".result[1].offset == 0 and .result[1].output == $FULL"
call "$S" sewr-packages job "{\"id\":\"$ID\",\"offset\":10}"; check '... with its own id: from the offset' '.result[1].offset == 10'
call "$V" sewr-packages job; check '... a read-only login sees it too' ".result[1].job.id == \"$ID\""
call "$S" sewr-packages list; check "$PKG is installed, asked for" ".result[1].packages | map(select(.name == \"$PKG\"))[0].world == true"
start upgrade "$PKG"; check "upgrade $PKG: started" '.result[1].started == true'
wait_job
check '... ended, status 0' ".result[1].job | .action == \"upgrade\" and .code == 0"
check '... with --preupgrade=no and the name after --' ".result[1].output | startswith(\"\$ apk upgrade --no-interactive --no-progress --preupgrade=no -- $PKG\n\")"
many upgrade "[\"$PKG\",\"libc\"]"; check "upgrade $PKG and libc: started, with both names" ".result[1].started == true and .result[1].job.names == [\"$PKG\",\"libc\"] and (.result[1].job | has(\"name\") | not)"
wait_job
check '... ended, status 0' ".result[1].job | .action == \"upgrade\" and .code == 0 and .names == [\"$PKG\",\"libc\"]"
check '... both names after --' ".result[1].output | startswith(\"\$ apk upgrade --no-interactive --no-progress --preupgrade=no -- $PKG libc\n\")"
start remove "$PKG"; check "remove $PKG: started" '.result[1].started == true'
wait_job
check '... ended, status 0' ".result[1].job | .action == \"remove\" and .code == 0"
check '... apk del' ".result[1].output | startswith(\"\$ apk del --no-interactive --no-progress -- $PKG\n\")"
call "$S" sewr-packages list; check "$PKG is gone" ".result[1].packages | map(.name) | index(\"$PKG\") == null"
start install sewr-no-such-package; check 'install a package the feeds lack: started' '.result[1].started == true'
wait_job
check '... ended with apk'"'"'s error status' '.result[1].job.code > 0 and (.result[1].output | test("no such package"))'

echo "== update the lists"
start update; check 'update: started' '.result[1].started == true and .result[1].job.action == "update" and (.result[1].job | has("name") | not)'
wait_job
check '... ended, status 0, "OK:" at the end (needs the network)' '.result[1].job.code == 0 and (.result[1].output | test("OK: [0-9]+ distinct packages available"))'
call "$S" sewr-packages upgradable; check 'upgradable: the lists are dated now' '(.result[1].lists.now - .result[1].lists.updated) < 120'

echo "== LuCI's translations"
call "$V" sewr-packages translations '{"name":"luci-app-firewall"}'
check 'luci-app-firewall: a read-only login sees them, luci-i18n-firewall-* only, each once' '.result[0] == 0 and .result[1].luci == true and (.result[1].available | length) > 10 and (.result[1].available | all(.name | test("^luci-i18n-firewall-[a-z_-]+$"))) and (.result[1].available | map(.name) | . == unique) and (.result[1].installed | all(startswith("luci-")))'
check '... de among them' '.result[1].available | map(.name) | index("luci-i18n-firewall-de") != null'
call "$S" sewr-packages translations '{"name":"luci-i18n-base-de"}'; check 'luci-i18n-base-de: luci-i18n-*-de, many' '.result[1].luci == true and (.result[1].available | length) > 10 and (.result[1].available | all(.name | test("^luci-i18n-.+-de$")))'
for n in whois luci-base luci-i18n-firewall-de; do
	call "$S" sewr-packages translations "{\"name\":\"$n\"}"; check "$n: none (luci false)" '.result[1].luci == false and .result[1].available == [] and .result[1].installed == []'
done
call "$N" sewr-packages translations '{"name":"luci-app-firewall"}'; check 'translations: a login without sewr-packages: denied' '.error.code == -32002'

echo "== install several: a package and its translations, simulated"
many install '["luci-app-firewall","luci-i18n-firewall-de"]' '"simulate":true'; check 'install of names, simulated: started, with both names' '.result[1].started == true and .result[1].job.names == ["luci-app-firewall","luci-i18n-firewall-de"] and .result[1].job.opts == {simulate: true}'
wait_job
check '... ended, status 0, both after --, nothing installed' '.result[1].job.code == 0 and (.result[1].output | startswith("$ apk add --no-interactive --no-progress --simulate -- luci-app-firewall luci-i18n-firewall-de\n"))'
call "$S" sewr-packages list; check '... luci-app-firewall is still not installed' '.result[1].packages | map(.name) | index("luci-app-firewall") == null'

if [ -n "${ROUTER_SH:-}" ]; then
	echo "== job output: feed URLs masked (job is a sewr* read, the feeds private-sewr-secret-feeds')"
	MASKED=$($ROUTER_SH "ucode -e 'import * as c from \"sewr.common\"; print(c.mask_urls(\"fetch https://bob:s3cret@feeds.example.org/a/Tok3nTok3nTok3nTok3nTok3n/x86_64/packages.adb?auth=abc123&x=1 failed\\nplain http://downloads.openwrt.org/releases/25.12.5/packages/x86_64/base/packages.adb\\n\"))'")
	expect 'userinfo, the query and a token-like segment masked; host and the rest kept' '[ "$MASKED" = "fetch https://***@feeds.example.org/a/***/x86_64/packages.adb?*** failed
plain http://downloads.openwrt.org/releases/25.12.5/packages/x86_64/base/packages.adb" ]'
	CF=/etc/apk/repositories.d/customfeeds.list
	$ROUTER_SH "cp -a $CF /tmp/sewr-pkg-cf-keep 2>/dev/null; touch /tmp/sewr-pkg-cf-none; [ -e $CF ] && rm /tmp/sewr-pkg-cf-none; echo 'http://bob:s3cret@127.0.0.1:9/Tok3nTok3nTok3nTok3nTok3n/packages.adb?auth=abc123' >> $CF"
	start update; wait_job
	OUT=$(printf '%s' "$REPLY" | jq -r '.result[1].output')
	$ROUTER_SH "if [ -e /tmp/sewr-pkg-cf-none ]; then rm -f $CF /tmp/sewr-pkg-cf-none; else mv /tmp/sewr-pkg-cf-keep $CF; fi"
	expect '... in an update naming such a feed: no password, query or token in the job output' '! printf "%s" "$OUT" | grep -q -e s3cret -e abc123 -e Tok3nTok3n'
	call "$V" sewr-packages job; check '... nor for a viewer' '.result[0] == 0 and (.result[1].output | test("s3cret|abc123|Tok3nTok3n") | not)'
	start update; wait_job

	echo "== a package from a URL"
	# files the router's uhttpd serves (its /www): one that isn't a package, one past 32 MiB (sparse)
	W=/www/sewr-pkg-fetch
	$ROUTER_SH "mkdir -p $W && head -c 5000 /dev/urandom > $W/small.apk && dd if=/dev/zero of=$W/big.apk bs=1 count=0 seek=34000000 2>/dev/null"
	fetch() {
		call "$S" sewr-packages fetch "$(jq -nc --arg u "$1" --argjson h "${2:-false}" '{url: $u} + (if $h then {http: true} else {} end)')"
	}
	up_files() { $ROUTER_SH "ls $DIR/up | wc -l"; }
	fetch http://127.0.0.1/sewr-pkg-fetch/small.apk true
	check 'fetch over http, allowed: started, a fetch job, the upload id it becomes, the limit' '.result[1].started == true and .result[1].job.action == "fetch" and .result[1].job.http == true and .result[1].job.url == "http://127.0.0.1/sewr-pkg-fetch/small.apk" and (.result[1].upload.id | test("^[0-9a-f]{32}$")) and .result[1].limit <= 33554432 and (.result[1].job | has("file") | not)'
	FID=$(printf '%s' "$REPLY" | jq -r '.result[1].upload.id')
	wait_job 60
	check '... ended whole: exit status 0, its size' '.result[1].job | .code == 0 and .size == 5000'
	check '... the output: the command, then uclient-fetch'"'"'s' '.result[1].output | startswith("$ uclient-fetch -T 30 -O - -- http://127.0.0.1/sewr-pkg-fetch/small.apk\n") and test("Download completed \\(5000 bytes\\)")'
	call "$S" sewr-packages upload_info; check '... now the caller'"'"'s upload, whole, with its URL' ".result[1].upload == {id: \"$FID\", received: 5000, size: 5000, checked: false, url: \"http://127.0.0.1/sewr-pkg-fetch/small.apk\"}"
	call "$V" sewr-packages upload_info; check '... another session sees only that there is one' '.result[1].other_upload == {received: 5000} and (.result[1] | has("upload") | not)'
	call "$S" sewr-packages start "{\"action\":\"install_file\",\"upload\":\"$FID\"}"; check '... install_file before a check: refused, unchecked' '.result[1] == {refused: "unchecked"}'
	call "$S" sewr-packages check_upload "{\"id\":\"$FID\"}"; check '... checked as an upload: not a package' '.result[1].valid == false and .result[1].signature == "bad" and .result[1].url == "http://127.0.0.1/sewr-pkg-fetch/small.apk"'
	call "$S" sewr-packages start "{\"action\":\"install_file\",\"upload\":\"$FID\"}"; check '... install_file: refused, invalid' '.result[1] == {refused: "invalid"}'
	expect '... its file is root'"'"'s, 0600' '[ "$($ROUTER_SH "ls -l $DIR/up | grep -v ^total | cut -c1-10")" = "-rw-------" ]'
	call "$S" sewr-packages upload '{"offset":0,"size":4,"data":"YWJjZA=="}'; check 'a new upload replaces it' '.result[0] == 0 and .result[1].id != "'"$FID"'"'
	expect '... its file gone, one upload'"'"'s file there' '[ "$(up_files)" = 1 ]'
	call "$S" sewr-packages check_upload "{\"id\":\"$FID\"}"; check '... the download'"'"'s id is gone' '.result == [4]'
	fetch https://127.0.0.1/sewr-pkg-fetch/small.apk
	check 'a new download replaces the upload there is' '.result[1].started == true'
	wait_job 60
	check '... over https to a self-signed certificate: exit status 5, nothing kept' '.result[1].job.code == 5 and (.result[1].job | has("size") | not) and (.result[1].output | test("certificate"))'
	call "$S" sewr-packages upload_info; check '... no upload' '.result[1] | has("upload") | not'
	expect '... no file' '[ "$(up_files)" = 0 ]'
	fetch http://127.0.0.1/sewr-pkg-fetch/none.apk true; wait_job 60
	check 'a 404: exit status 8, nothing kept' '.result[1].job.code == 8 and (.result[1].output | test("HTTP error 404"))'
	call "$S" sewr-packages upload_info; check '... no upload' '.result[1] | has("upload") | not'
	fetch http://127.0.0.1/sewr-pkg-fetch/big.apk true; wait_job 60
	check 'a file past 32 MiB: too_big, cut, nothing kept' '.result[1].job.too_big == true and .result[1].job.code != 0 and (.result[1].output | test("bigger than 33554432 bytes"))'
	expect '... no file' '[ "$(up_files)" = 0 ]'
	# a download that ended is settled by the router's timer, with no call meanwhile
	# (a stray file is swept as well)
	STRAY=$DIR/up/up-ffffffffffffffffffffffffffffffff.apk
	fetch http://127.0.0.1/sewr-pkg-fetch/small.apk true; FID=$(printf '%s' "$REPLY" | jq -r '.result[1].upload.id')
	$ROUTER_SH "echo stray > $STRAY"
	sleep 8
	expect 'a finished download: adopted as the upload with no call, the stray file swept' '[ "$($ROUTER_SH "ls $DIR/up")" = "up-$($ROUTER_SH "jsonfilter -i $DIR/job -e @.upload").apk" ]'
	call "$S" sewr-packages upload_info; check '... and it is the caller'"'"'s upload, whole' ".result[1].upload == {id: \"$FID\", received: 5000, size: 5000, checked: false, url: \"http://127.0.0.1/sewr-pkg-fetch/small.apk\"}"
	# an upload is refused while a download runs (a CGI script that only waits)
	$ROUTER_SH "printf '#!/bin/sh\nsleep 60\n' > /www/cgi-bin/sewr-pkg-slow; chmod +x /www/cgi-bin/sewr-pkg-slow"
	fetch http://127.0.0.1/cgi-bin/sewr-pkg-slow true; check 'a slow download: started' '.result[1].started == true'
	call "$S" sewr-packages upload '{"offset":0,"size":4,"data":"YWJjZA=="}'; check '... a first chunk meanwhile: refused, busy with the fetch job' '.result[1].refused == "busy" and .result[1].what == "job" and .result[1].job.action == "fetch"'
	call "$V" sewr-packages upload_info; check '... no upload was started' '(.result[1] | has("upload") | not) and (.result[1] | has("other_upload") | not)'
	call "$S" sewr-packages stop; check '... stop ends the download' '.result[1].stopped == true'
	call "$S" sewr-packages upload '{"offset":0,"size":4,"data":"YWJjZA=="}'; check '... after it, an upload is taken' '.result[0] == 0 and (.result[1].id | type) == "string"'
	call "$S" sewr-packages discard "{\"id\":\"$(printf '%s' "$REPLY" | jq -r '.result[1].id')\"}"
	$ROUTER_SH "rm -f /www/cgi-bin/sewr-pkg-slow"
	$ROUTER_SH "rm -rf $W"
	# one of OpenWrt's own (network): untrusted (OpenWrt 25.12 signs its lists, not each package), listed
	PURL=$($ROUTER_SH "apk query --available --fields download-url --format json luci-i18n-firewall-de 2>/dev/null | jsonfilter -e '@[0][\"download-url\"]'")
	if [ -n "$PURL" ]; then
		fetch "$PURL"; check "fetch $(basename "$PURL"): started" '.result[1].started == true'
		FID=$(printf '%s' "$REPLY" | jq -r '.result[1].upload.id')
		wait_job 120
		check '... downloaded' '.result[1].job.code == 0 and .result[1].job.size > 0'
		call "$S" sewr-packages check_upload "{\"id\":\"$FID\"}"
		check '... a package, untrusted' '.result[1].valid == true and .result[1].trusted == false and .result[1].signature == "untrusted" and .result[1].package.name == "luci-i18n-firewall-de"'
		V_=$(printf '%s' "$REPLY" | jq -r '.result[1].package.version')
		check '... listed: the lists'"'"' version' ".result[1].listed | index(\"$V_\") != null"
		call "$S" sewr-packages start "{\"action\":\"install_file\",\"upload\":\"$FID\"}"; check '... install_file through start: refused, untrusted' '.result[1] == {refused: "untrusted"}'
		call "$S" sewr-packages start_untrusted "{\"upload\":\"$FID\",\"simulate\":true}"; check '... start_untrusted, simulated: started' '.result[1].started == true and .result[1].job.file == true'
		wait_job
		check '... apk would install it with what it needs; nothing changed' '.result[1].job.code == 0 and (.result[1].output | test("--simulate --allow-untrusted")) and (.result[1].output | test("Installing luci-i18n-firewall-de"))'
		call "$S" sewr-packages discard "{\"id\":\"$FID\"}"; check '... discarded' '.result[1] == {discarded: true}'
		expect '... no file' '[ "$(up_files)" = 0 ]'
	else
		echo "skip a package from downloads.openwrt.org (no lists, or no luci-i18n-firewall-de in them)"
	fi
	expect 'the downloads are in the system log, without a URL'"'"'s query' '$ROUTER_SH "logread -e sewr-packages | grep -q \"fetch http://127.0.0.1/sewr-pkg-fetch/small.apk\""'

	echo "== LuCI's configured language"
	if $ROUTER_SH '[ ! -e /etc/config/luci ]'; then
		$ROUTER_SH "printf 'config core main\n\toption lang zh_cn\n' > /etc/config/luci"
		call "$S" sewr-packages translations '{"name":"luci-app-firewall"}'; check 'luci.main.lang: read' '.result[1].lang == "zh_cn"'
		$ROUTER_SH 'rm -f /etc/config/luci'
		call "$S" sewr-packages translations '{"name":"luci-app-firewall"}'; check '... none without a luci config' '.result[1].lang == null'
	else
		echo "skip (the router has a /etc/config/luci of its own)"
	fi

	echo "== on the router"
	expect 'the job directory is root'"'"'s, 0700; its files 0600' '[ "$($ROUTER_SH "ls -ld $DIR | cut -c1-10; ls -l $DIR | grep -v -e ^total -e ^d | cut -c1-10 | sort -u" | tr "\n" " ")" = "drwx------ -rw------- " ]'
	expect 'the runner is gone once the job ended' '! $ROUTER_SH "grep -qs apk-job /proc/\$(cat $DIR/pid)/cmdline"'
	expect 'its actions are in the system log' '$ROUTER_SH "logread -e sewr-packages | grep -q \"install $PKG\""'

	# apk's own lock (another apk, over SSH): the job ends at once, locked
	$ROUTER_SH 'flock /lib/apk/db/lock sleep 6 >/dev/null 2>&1 &'
	sleep 1
	start update; check 'update while another apk holds the lock: started' '.result[1].started == true'
	wait_job 20
	check '... ends locked (exit status 99), nothing waits' '.result[1].job | .code == 99 and .locked == true'
	sleep 5

	# a job that has just started (no pid yet) counts as running: busy
	$ROUTER_SH "printf '{\"id\":\"%s\",\"action\":\"update\",\"started\":%s}\n' 0123456789abcdef0123456789abcdef \$(date +%s) > $DIR/job; rm -f $DIR/pid $DIR/status"
	call "$S" sewr-packages job; check 'a job without a pid yet: running' '.result[1].job | .id == "0123456789abcdef0123456789abcdef" and .running == true'
	start install "$PKG"; check '... a start meanwhile: busy, with that job' '.result[1].refused == "busy" and .result[1].what == "job" and .result[1].job.id == "0123456789abcdef0123456789abcdef" and (.result[1].now | type) == "number"'
	# … not for good: after 10 s without a pid it's lost; a pid that isn't the runner's is lost
	$ROUTER_SH "echo 1 > $DIR/pid"
	call "$S" sewr-packages job; check 'a pid that is another process'"'"'s (pid 1): lost, not running' '.result[1].job | .running == false and .lost == true'
	$ROUTER_SH "rm -f $DIR/pid; printf '{\"id\":\"%s\",\"action\":\"update\",\"started\":%s}\n' 0123456789abcdef0123456789abcdef \$((\$(date +%s) - 11)) > $DIR/job"
	call "$S" sewr-packages job; check 'no pid 11 s after it started: lost' '.result[1].job | .running == false and .lost == true'
	expect 'no apk runs' '! $ROUTER_SH "pidof apk" >/dev/null'
	call "$S" sewr-packages stop; check 'stop when nothing runs: NO_DATA, nothing to stop' '.result == [5]'

	# fake_job: a job that has just started (running, no pid yet)
	fake_job() {
		$ROUTER_SH "printf '{\"id\":\"%s\",\"action\":\"update\",\"started\":%s}\n' $FAKE \$(date +%s) > $DIR/job; rm -f $DIR/pid $DIR/status $DIR/cut"
	}
	fake_job
	call "$S" sewr-packages stop; check 'stop of a job without a pid yet: refused, starting, with the job' ".result[1].refused == \"starting\" and .result[1].job.id == \"$FAKE\" and .result[1].job.running == true"
	$ROUTER_SH "start-stop-daemon -S -b -m -p $DIR/pid -x /bin/sh -- -c 'sleep 20; true' /usr/libexec/sewr/apk-job"
	expect '(that process has the runner'"'"'s path in its command line)' '$ROUTER_SH "grep -q apk-job /proc/\$(cat $DIR/pid)/cmdline"'
	call "$S" sewr-packages job; check 'a pid whose process has the runner'"'"'s name but not the job'"'"'s id: lost' '.result[1].job | .running == false and .lost == true'
	$ROUTER_SH "kill \$(cat $DIR/pid)"

	fake_job
	$ROUTER_SH "printf 'abc\\303' > $DIR/output"
	call "$S" sewr-packages job; check 'output while the job runs: a character cut off at its end comes next time' '.result[1].output == "abc" and .result[1].next == 3 and .result[1].size == 4'
	$ROUTER_SH "yes 0123456789abcdef | head -c 1300000 > $DIR/output"
	call "$S" sewr-packages job "{\"id\":\"$FAKE\",\"offset\":0,\"generation\":0}"
	check 'output over 1 MiB: cut to its tail, with a note, generation 1' '(.result[1].output | startswith("[sewr: the output went over 1024 KiB; the start of it is cut]\n0123456789abcdef\n")) and .result[1].size < 270000 and .result[1].generation == 1'
	FIRST=$(printf '%s' "$REPLY" | jq -c '.result[1].output')
	# a client that had read 100000 bytes before the cut: the cut file from its start
	call "$S" sewr-packages job "{\"id\":\"$FAKE\",\"offset\":100000,\"generation\":0}"
	check '... a client at offset 100000 of the output before the cut: from the start of the cut one' ".result[1].offset == 0 and .result[1].generation == 1 and .result[1].output == $FIRST"
	call "$S" sewr-packages job "{\"id\":\"$FAKE\",\"offset\":100000,\"generation\":1}"
	check '... at offset 100000 of the cut one: from there' '.result[1].offset == 100000 and .result[1].generation == 1 and (.result[1].output | startswith("[sewr") | not)'
	call "$S" sewr-packages job "{\"id\":\"$ID\",\"offset\":0,\"generation\":1}"; check '... another job'"'"'s id with this generation: from the start' '.result[1].offset == 0'

	# apk add opens ./NAME as a package file if NAME has a '.' and the
	# working directory has such a file: jobs run in an empty one
	$ROUTER_SH "rm -f $DIR/job $DIR/output"
	$ROUTER_SH "echo garbage > /sewr-test.1; echo garbage > /tmp/sewr-test.1"
	start install sewr-test.1; check 'install sewr-test.1, a file of that name in / (rpcd'"'"'s directory) and /tmp: started' '.result[1].started == true'
	wait_job 20
	check '... apk looked for a package, not at the file' '.result[1].job.code > 0 and (.result[1].output | test("no such package")) and (.result[1].output | test("file format") | not)'
	$ROUTER_SH "rm -f /sewr-test.1 /tmp/sewr-test.1"
	expect 'the working directory: root'"'"'s, 0700, empty' '[ "$($ROUTER_SH "ls -ld $DIR/empty | cut -c1-10; ls -A $DIR/empty | wc -l" | tr "\n" " ")" = "drwx------ 0 " ]'
	$ROUTER_SH "touch $DIR/empty/x.1"
	start update; check '... not empty: nothing starts' '.result == [9]'
	$ROUTER_SH "rm -f $DIR/empty/x.1"

	# the directories must be root's only, the parent too
	$ROUTER_SH "chmod 755 /var/run/rpcd"
	call "$S" sewr-packages job; check '/var/run/rpcd open to others: no job read' '.result[1].job == null'
	start update; check '... and none started' '.result == [9]'
	$ROUTER_SH "chmod 700 /var/run/rpcd"

	# the runner runs only the job the plugin wrote
	OUT=$($ROUTER_SH "ucode /usr/libexec/sewr/apk-job ffffffffffffffffffffffffffffffff update; echo exit \$?" 2>&1)
	expect 'apk-job with an id that isn'"'"'t the job'"'"'s: refuses (exit 2)' 'printf "%s" "$OUT" | grep -q "exit 2"'
	OUT=$($ROUTER_SH "ucode /usr/libexec/sewr/apk-job \$(jsonfilter -i $DIR/job -e @.id) install $PKG; echo exit \$?" 2>&1)
	expect '... the job'"'"'s id with another action: refuses' 'printf "%s" "$OUT" | grep -q "exit 2"'
	# sewr.apk's own checks (names, URLs, LuCI's translations, argument vectors, …)
	OUT=$($ROUTER_SH "cat > /tmp/sewr-apk-unit.uc; ucode /tmp/sewr-apk-unit.uc; echo exit \$?; rm -f /tmp/sewr-apk-unit.uc" < "$(dirname "$0")/apk-unit.uc" 2>&1 || true)
	printf '%s\n' "$OUT" | grep '^FAIL' >&2 || true
	expect "sewr.apk's unit checks (apk-unit.uc) pass" 'printf "%s" "$OUT" | tail -n 1 | grep -qx "exit 0"'
	# a download: only an http URL the job allows, a limit up to 32 MiB, a file not there yet
	fetch_job() {
		$ROUTER_SH "printf '%s\n' '$1' > $DIR/job; rm -f $DIR/pid $DIR/status $DIR/cut; ucode /usr/libexec/sewr/apk-job $FAKE fetch $FAKE >/dev/null 2>&1; jsonfilter -i $DIR/status -e @.code; ls $DIR/up"
	}
	OUT=$(fetch_job "{\"id\":\"$FAKE\",\"action\":\"fetch\",\"upload\":\"$FAKE\",\"url\":\"http://127.0.0.1/x\",\"limit\":1000,\"started\":1}")
	expect 'apk-job fetch of an http URL the job doesn'"'"'t allow: refuses (code -1), no file' '[ "$OUT" = "-1" ]'
	OUT=$(fetch_job "{\"id\":\"$FAKE\",\"action\":\"fetch\",\"upload\":\"$FAKE\",\"url\":\"https://127.0.0.1/x\",\"limit\":33554433,\"started\":1}")
	expect '... a limit past 32 MiB: refuses' '[ "$OUT" = "-1" ]'
	OUT=$(fetch_job "{\"id\":\"$FAKE\",\"action\":\"fetch\",\"upload\":\"$FAKE\",\"url\":\"https://u:p@127.0.0.1/x\",\"limit\":1000,\"started\":1}")
	expect '... a URL with a password: refuses' '[ "$OUT" = "-1" ]'
	$ROUTER_SH "touch $DIR/up/up-$FAKE.apk"
	OUT=$(fetch_job "{\"id\":\"$FAKE\",\"action\":\"fetch\",\"upload\":\"$FAKE\",\"url\":\"http://127.0.0.1/x\",\"http\":true,\"limit\":1000,\"started\":1}")
	expect '... over a file that is there: refuses, leaves it' '[ "$OUT" = "-1
up-$FAKE.apk" ]'
	$ROUTER_SH "rm -f $DIR/up/up-$FAKE.apk $DIR/job $DIR/status"

	if [ -n "${HARNESS:-}" ]; then
		# a callback that throws answers UNKNOWN_ERROR at once, not after rpcd's 30 s
		cat > "$TMP/throw.sh" <<-'EOF'
			sed "s/const w = world(), packages = \[\];/die('a throw in a callback'); &/" /usr/share/sewr/rpcd/sewr-packages > /tmp/sewr-pkg-throw.uc
			grep -c "a throw in a callback" /tmp/sewr-pkg-throw.uc
			ucode "$1" /tmp/sewr-pkg-throw.uc 0123 list 2>&1
			rm -f /tmp/sewr-pkg-throw.uc
		EOF
		OUT=$($ROUTER_SH "$(cat "$TMP/throw.sh")" sh "$HARNESS")
		printf '%s\n' "$OUT" | sed 's/^/  harness: /' >&2
		expect 'a throw in a query'"'"'s callback: UNKNOWN_ERROR, once' '[ "$OUT" = "1
(null) status=9" ]'

		# a job that ends by itself between stop's check and its kill: kill
		# finds no such process, which is "it ended", not an error
		fake_job
		$ROUTER_SH "start-stop-daemon -S -b -m -p $DIR/pid -x /bin/sh -- -c 'sleep 20; true' /usr/libexec/sewr/apk-job $FAKE"
		cat > "$TMP/gone.sh" <<-'EOF'
			printf '%s\n' '#!/bin/sh' 'echo "kill: can'"'"'t kill pid $2: No such process" >&2' 'exit 1' > /tmp/sewr-pkg-gone-kill
			chmod 755 /tmp/sewr-pkg-gone-kill
			sed "s|^const KILL = .*|const KILL = '/tmp/sewr-pkg-gone-kill';|" /usr/share/sewr/rpcd/sewr-packages > /tmp/sewr-pkg-gone.uc
			grep -c "^const KILL = '/tmp/sewr-pkg-gone-kill';" /tmp/sewr-pkg-gone.uc
			ucode "$1" /tmp/sewr-pkg-gone.uc 0123 stop 2>&1
			rm -f /tmp/sewr-pkg-gone.uc /tmp/sewr-pkg-gone-kill
		EOF
		OUT=$($ROUTER_SH "$(cat "$TMP/gone.sh")" sh "$HARNESS")
		printf '%s\n' "$OUT" | sed 's/^/  harness: /' >&2
		expect 'stop when kill finds the job gone (ESRCH): no error, not stopped' 'printf "%s" "$OUT" | grep -q "\"stopped\": *false" && printf "%s" "$OUT" | grep -q "status=0" && [ "$(printf "%s" "$OUT" | head -n 1)" = 1 ]'
		$ROUTER_SH "kill \$(cat $DIR/pid); rm -f $DIR/job"

		# a throw in a query's callback after the next query started: that
		# one keeps its place, so still one apk query at a time (a stand-in
		# apk that logs its start and end; three searches at once)
		cat > "$TMP/order.sh" <<-'EOF'
			D=/tmp/sewr-pkg-order; rm -rf $D; mkdir -p $D
			printf '%s\n' '#!/bin/sh' "echo start >> $D/log" 'sleep 1' "echo end >> $D/log" 'echo "[]"' > $D/apk
			chmod 755 $D/apk
			sed -e "s|P.exec(failed, apk.APK, q.args,|P.exec(failed, '$D/apk', q.args,|" -e "s|if (l.updated == null)|if (false)|" \
				-e "s|^\([[:space:]]*\)q.done(status, l);\$|\1q.done(status, l); if (q.args[length(q.args) - 1] == '*aa*') { next_query(); die('a throw after the next query started'); }|" \
				/usr/share/sewr/rpcd/sewr-packages > $D/plugin.uc
			grep -c -e "'$D/apk'" -e "a throw after the next query" $D/plugin.uc
			ucode "$2" $D/plugin.uc '[["search",{"term":"aa"}],["search",{"term":"bb"}],["search",{"term":"cc"}]]' 2>&1 | grep -c "status="
			tr '\n' ' ' < $D/log; echo
			rm -rf $D
		EOF
		OUT=$($ROUTER_SH "$(cat "$TMP/order.sh")" sh "$HARNESS" "${HARNESS%/*}/twice.uc")
		printf '%s\n' "$OUT" | sed 's/^/  harness: /' >&2
		expect 'a throw after the next query started: every search answered, still one apk query at a time' '[ "$OUT" = "2
3
start end start end start end " ]'

		# start's call to start-stop-daemon answers TIMEOUT (rpcd busy past
		# the plugin's 28 s, e.g. while apk restarts wpad) after the
		# job began, here even ended: its own end stands and start says it
		# started. A TIMEOUT before anything began writes no end: the job
		# may still start once rpcd runs again. (A stand-in runner that ends
		# with exit status 0.)
		cat > "$TMP/late.sh" <<-'EOF'
			D=/tmp/sewr-pkg-late; rm -rf $D; mkdir -p $D
			printf '%s\n' "import * as apk from 'sewr.apk';" "import { rename, writefile } from 'fs';" \
				"writefile(apk.STATUS + '.tmp', sprintf('%J\n', { id: ARGV[0], code: 0, ended: time() }));" \
				"rename(apk.STATUS + '.tmp', apk.STATUS);" > $D/apk-job
			late() {
				sed -e "s|^const RUNNER = .*|const RUNNER = '$D/apk-job';|" -e "$1" /usr/share/sewr/rpcd/sewr-packages > $D/plugin.uc
				grep -c -e "'$D/apk-job'" -e "status = 7" $D/plugin.uc
				ucode "$2" $D/plugin.uc 0123 start '{"action":"update"}' 2>&1 | tail -n 1
				jsonfilter -q -i /var/run/rpcd/sewr-packages/status -e @.code || echo none
				rm -f /var/run/rpcd/sewr-packages/job /var/run/rpcd/sewr-packages/status /var/run/rpcd/sewr-packages/pid /var/run/rpcd/sewr-packages/output
			}
			NOEARLY="s|^const EARLY_MS = .*|const EARLY_MS = 60000;|"
			late "$NOEARLY;s|P.exec(reply, SSD, params, (status, r) => {|& system('sleep 2'); status = 7; r = null;|" "$1"
			late "$NOEARLY;s|P.exec(reply, SSD, params, |((cb) => { const status = 7; cb(status, null); })(|" "$1"
			# file exec runs start-stop-daemon but never answers (rpcd's race,
			# in the plugin): the pid file answers, well before rpcd's 30 s
			a=$(cut -d' ' -f1 /proc/uptime)
			late "s|P.exec(reply, SSD, params, |((r, c, p, cb) => system([ c, ...p ]))(reply, SSD, params, |" "$1"
			awk -v a="$a" -v b="$(cut -d' ' -f1 /proc/uptime)" 'BEGIN { print (b - a < 5 ? "quick" : "slow " (b - a)) }'
			rm -rf $D
		EOF
		OUT=$($ROUTER_SH "$(cat "$TMP/late.sh")" sh "$HARNESS")
		printf '%s\n' "$OUT" | sed 's/^/  harness: /' >&2
		expect 'start answered TIMEOUT after the job ended: started, its own end (0) stands' '[ "$(printf "%s\n" "$OUT" | sed -n "1p;3p")" = "2
0" ] && printf "%s\n" "$OUT" | sed -n 2p | grep -q "^{ \"started\": true, .*\"code\": 0, .*} status=0\$"'
		expect 'start answered TIMEOUT before anything ran: UNKNOWN_ERROR, no end written' '[ "$(printf "%s\n" "$OUT" | sed -n 4,6p)" = "2
(null) status=9
none" ]'
		expect 'start-stop-daemon ran, file exec never answered: started at once, the pid file says so' '[ "$(printf "%s\n" "$OUT" | sed -n "7p;10p")" = "1
quick" ] && printf "%s\n" "$OUT" | sed -n 8p | grep -q "^{ \"started\": true, .*} status=0\$"'
	fi

	if [ "${SLOW:-}" = 1 ]; then
		echo "== a slow apk (a stand-in: queries wait 5 s, the rest 40 s)"
		$ROUTER_SH '[ ! -e /usr/bin/apk.sewr-test ] && mv /usr/bin/apk /usr/bin/apk.sewr-test && printf "#!/bin/sh\nif [ \"\$1\" = query ]; then sleep 5; else sleep 40; fi\nexec /usr/bin/apk.sewr-test \"\$@\"\n" > /usr/bin/apk && chmod 755 /usr/bin/apk'
		restore() { $ROUTER_SH '[ -e /usr/bin/apk.sewr-test ] && mv /usr/bin/apk.sewr-test /usr/bin/apk; true'; }
		trap 'st=$?; restore; finish; exit $st' EXIT
		trap 'exit 130' INT TERM HUP
		start install "$PKG"; check "install $PKG: started at once" '.result[1].started == true'
		ID=$(printf '%s' "$REPLY" | jq -r '.result[1].job.id')
		start remove "$PKG"; check '... a second start: busy, with the first job' ".result[1].refused == \"busy\" and .result[1].what == \"job\" and .result[1].job.id == \"$ID\""
		start update; check '... update too: busy (job)' '.result[1].refused == "busy" and .result[1].what == "job"'
		$ROUTER_SH '/etc/init.d/rpcd reload'
		sleep 32
		call "$S" sewr-packages job; check 'after 33 s and an rpcd reload: still running' ".result[1].job | .id == \"$ID\" and .running == true"
		wait_job 60
		check '... then ends, status 0' ".result[1].job | .id == \"$ID\" and .code == 0"
		check '... the output has apk'"'"'s' ".result[1].output | test(\"Installing $PKG\")"

		# one apk query at a time: six searches at once, one runs, three wait, two are busy
		for t in aa bb cc dd ee ff; do
			printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$S\",\"sewr-packages\",\"search\",{\"term\":\"$t\"}]}" |
				curl -s -m 40 "$URL" -H 'Content-Type: application/json' --data-binary @- > "$TMP/search-$t" &
		done
		MOST=0
		for i in 1 2 3 4 5 6 7 8 9 10; do
			sleep 2
			n=$($ROUTER_SH "pgrep -f '^/bin/sh /usr/bin/apk query' | wc -l")
			[ "$n" -le "$MOST" ] || MOST=$n
		done
		wait
		REPLY=$(cat "$TMP"/search-* | jq -s '.')
		check 'six searches at once: four answered, two busy' '(map(select(.result[1] == {refused: "busy", what: "limit"})) | length) == 2 and (map(select(.result[1].packages != null)) | length) == 4'
		expect '... never more than one apk query at a time' '[ "$MOST" = 1 ]'
		for i in 1 2 3; do
			printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$S\",\"sewr-packages\",\"list\",{}]}" |
				curl -s -m 40 "$URL" -H 'Content-Type: application/json' --data-binary @- > "$TMP/list-$i" &
		done
		sleep 2
		n=$($ROUTER_SH "pgrep -f '^/bin/sh /usr/bin/apk query' | wc -l")
		wait
		REPLY=$(cat "$TMP"/list-* | jq -s '.')
		check 'three lists at once: all answered' '(map(select((.result[1].packages | length) > 100)) | length) == 3'
		expect '... by one apk query' '[ "$n" = 1 ]'

		# upgradable is kept until the feeds change
		call "$S" sewr-packages upgradable
		T0=$(date +%s); call "$S" sewr-packages upgradable; T1=$(date +%s)
		check 'upgradable, nothing changed: the kept answer' '.result[0] == 0 and (.result[1].packages | type) == "array"'
		expect '... at once' '[ $((T1 - T0)) -lt 3 ]'
		$ROUTER_SH 'touch /etc/apk/repositories.d/customfeeds.list'
		T0=$(date +%s); call "$S" sewr-packages upgradable; T1=$(date +%s)
		expect '... the feeds changed: apk is asked again' '[ $((T1 - T0)) -ge 5 ]'

		# stop: the runner, apk and what apk started go
		start upgrade "$PKG"; check "upgrade $PKG (slow): started" '.result[1].started == true'
		sleep 2
		call "$S" sewr-packages stop; check 'stop: stopped' '.result[1].stopped == true and .result[1].job.stopped == true and .result[1].job.running == false'
		sleep 1
		expect '... nothing of it runs any more' '! $ROUTER_SH "pgrep -f \"apk-job|sleep 40|^/bin/sh /usr/bin/apk\"" >/dev/null'
		call "$S" sewr-packages job; check '... and it reads as stopped, not lost' '.result[1].job | .stopped == true and (.lost | not) and .running == false'
		expect '... in the system log' '$ROUTER_SH "logread -e sewr-packages | grep -q \"stopping upgrade $PKG\""'

		start upgrade "$PKG"; check "upgrade $PKG (slow) again: started" '.result[1].started == true'
		sleep 2
		# the stand-in, its sleep and the runner: nothing gets to run apk
		$ROUTER_SH "pkill -f '^/bin/sh /usr/bin/apk'; pkill -f 'sleep 40'; kill \$(cat $DIR/pid); true"
		sleep 1
		call "$S" sewr-packages job; check 'its runner killed: lost' '.result[1].job | .running == false and .lost == true'
		restore
		trap 'st=$?; finish; exit $st' EXIT
		start remove "$PKG"; wait_job; check "$PKG removed again" '.result[1].job.code == 0'
	fi
fi

call "$S" session destroy
call "$V" session destroy
call "$N" session destroy
call "$X" session destroy
[ $fails -eq 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
