#!/bin/sh
# docs/api.md's quick start: its commands exactly as the guide gives them
# (ui/core/test/api-docs.test.ts checks they're here, in order), with a
# check of what each printed. It won't start while an apply waits or
# changes are staged in its login's session (another client's); at the
# end, and on a failure or Ctrl-C, it puts the old host name back, rolling
# back only its own apply.
#
#   examples/client/quickstart.sh URL
#
#   URL          e.g. http://127.0.0.1:8188 (the dev container)
#   LOGIN        the login, default root; PASSWORD its password, default empty
#   TEST_ROUTER  1: run against a router other than the dev container: it
#                changes and applies that router's host name (test routers only)
#   QUICKSTART_HOOK  a shell command run right before the guide's sign-in
#                (test.sh uses it to apply from another client just then)
#
# Needs curl and jq. It changes the router's host name and applies it: it
# refuses anything but the dev container unless TEST_ROUTER=1 (a test
# router, never one in use).

set -u
R=${1:?usage: $0 URL}
R=${R%/}
LOGIN=${LOGIN:-root} PASSWORD=${PASSWORD:-}
LOG=$(mktemp)
fails=0 ORIG= restored=

# what the guide's commands print goes to $LOG; the checks to the terminal
exec 3>&1 >"$LOG"
said() { tail -n 1 "$LOG"; }
# expect DESCRIPTION TEXT: the last line printed is TEXT
expect() {
	if [ "$(said)" = "$2" ]; then echo "ok   $1" >&3; else echo "FAIL $1: $(said)" >&3; fails=$((fails + 1)); fi
}
# expect_jq DESCRIPTION JQ: the last line printed satisfies JQ
expect_jq() {
	if said | jq -e "$2" >/dev/null 2>&1; then echo "ok   $1" >&3; else echo "FAIL $1: $(said)" >&3; fails=$((fails + 1)); fi
}
# expect_or_stop DESCRIPTION TEXT: as expect, and if not, stop: the session
# may be another client's, so leave it as it is, signed in
expect_or_stop() {
	[ "$(said)" = "$2" ] && { echo "ok   $1" >&3; return; }
	echo "not now: $1 isn't so ($(said)): this session may be another client's; leaving it" >&3
	ORIG= # nothing to put back
	exit 3
}
# expect_sh DESCRIPTION CONDITION: a shell test
expect_sh() {
	if eval "$2"; then echo "ok   $1" >&3; else echo "FAIL $1" >&3; fails=$((fails + 1)); fi
}

# the script's own calls, before and after the guide's
rcall() {
	jq -nc --arg s "$1" --arg o "$2" --arg m "$3" --argjson a "${4:-null}" \
		'{jsonrpc: "2.0", id: 1, method: "call", params: [$s, $o, $m, ($a // {})]}' |
	curl -s "$R/ubus" -H 'Content-Type: application/json' -d @-
}
rlogin() {
	rcall 00000000000000000000000000000000 session login \
		"$(jq -nc --arg u "$LOGIN" --arg p "$PASSWORD" '{username: $u, password: $p}')" |
		jq -r '.result[1].ubus_rpc_session // empty'
}
# in_use SESSION: an apply waits (anyone's), or the session has changes staged.
# rpcd hands a login the applying session of the same user, so either may be
# another client's: then this script stays out of it
in_use() {
	rcall "$1" sewr pending | jq -e '.result[1].pending != false' >/dev/null ||
		rcall "$1" uci changes | jq -e '.result[1].changes != {}' >/dev/null
}
# restore: the host name the run started with, back (at the end, on a failure
# or Ctrl-C); only this script's own apply ($TOKEN) is rolled back, and only
# its own change reverted
restore() {
	[ -n "$ORIG" ] || return 0
	s=
	[ -z "${S:-}" ] || ! rcall "$S" session access | jq -e '.result[1]' >/dev/null || s=$S
	[ -n "$s" ] || s=$(rlogin)
	[ -n "$s" ] || { echo "can't sign in to put the host name $ORIG back" >&3; return 1; }
	[ -z "${TOKEN:-}" ] || rcall "$s" sewr rollback "{\"token\":\"$TOKEN\"}" >/dev/null
	sec=$(rcall "$s" uci get '{"config":"system","type":"system"}' | jq -r '.result[1].values | keys[0]')
	rcall "$s" uci changes | jq -e --arg s "$sec" \
		'.result[1].changes | . == {system: [["set", $s, "hostname", "gw-test"]]} or . == {system: [["set", $s, "hostname", "gw-undo"]]}' >/dev/null &&
		rcall "$s" uci revert '{"config":"system"}' >/dev/null
	if in_use "$s"; then
		echo "an apply waits or changes are staged in this session (this script's own, if it was cut short between its apply and reading the token; else another client's): not putting $ORIG back (an apply rolls back by itself)" >&3
		restored=1
		return 1
	fi
	now=$(rcall "$s" uci get "{\"config\":\"system\",\"section\":\"$sec\",\"option\":\"hostname\"}" | jq -r '.result[1].value')
	if [ "$now" != "$ORIG" ]; then
		rcall "$s" uci set "{\"config\":\"system\",\"section\":\"$sec\",\"values\":{\"hostname\":\"$ORIG\"}}" >/dev/null
		a=$(rcall "$s" sewr apply '{"timeout":60}' | jq -c '.result')
		TOKEN=$(echo "$a" | jq -r '.[1].token // empty')
		sleep "$(echo "$a" | jq '.[1].holdoff // 0')"
		rcall "$s" sewr confirm "{\"token\":\"$TOKEN\"}" | jq -c '.result'
		expect "the old name ($ORIG) back" '[0,{"confirmed":true}]'
	fi
	rcall "$s" session destroy >/dev/null
	restored=1 # done: an interrupt before here runs it again on exit
}
trap '[ -n "$restored" ] || restore; rm -f "$LOG"' EXIT
trap 'exit 130' INT TERM

s=$(rlogin)
[ -n "$s" ] || { echo "can't sign in as $LOGIN at $R" >&3; exit 1; }
board=$(rcall "$s" system board | jq -r '.result[1].board_name')
if [ "$board" != sewr-dev-container ] && [ "${TEST_ROUTER:-}" != 1 ]; then
	echo "$R isn't the dev container (board $board): refusing to change it (TEST_ROUTER=1 for a test router)" >&3
	exit 1
fi
if in_use "$s"; then # left alone, not signed out: it may be another client's session
	echo "not now: an apply waits or changes are staged in $LOGIN's session (another client? give each its own login)" >&3
	exit 3
fi
sec=$(rcall "$s" uci get '{"config":"system","type":"system"}' | jq -r '.result[1].values | keys[0] // empty')
ORIG=$(rcall "$s" uci get "{\"config\":\"system\",\"section\":\"$sec\",\"option\":\"hostname\"}" | jq -r '.result[1].value // empty')
rcall "$s" session destroy >/dev/null
[ -n "$ORIG" ] || { echo "can't read the host name: not changing it" >&3; exit 1; }
case $ORIG in gw-test | gw-undo)
	echo "the host name is $ORIG, one the guide sets: set the router's own name back first" >&3
	ORIG=
	exit 1
esac

# call SESSION OBJECT METHOD ARGS: one ubus call; prints uhttpd's JSON-RPC reply
call() {
	jq -nc --arg s "$1" --arg o "$2" --arg m "$3" --argjson a "$4" \
		'{jsonrpc: "2.0", id: 1, method: "call", params: [$s, $o, $m, $a]}' |
	curl -s "$R/ubus" -H 'Content-Type: application/json' -d @-
}

[ -z "${QUICKSTART_HOOK:-}" ] || sh -c "$QUICKSTART_HOOK" >&3
S=$(call 00000000000000000000000000000000 session login \
	"$(jq -nc --arg u "$LOGIN" --arg p "$PASSWORD" '{username: $u, password: $p}')" |
	jq -r '.result[1].ubus_rpc_session')
echo "$S"
expect_sh 'signed in' 'echo "$S" | grep -qx "[0-9a-f]\{32\}"'
call "$S" sewr info '{}' | jq -c '.result'
expect_jq 'sewr info' '.[0] == 0 and .[1].api == 1 and (.[1].objects | index("sewr")) != null'
call "$S" sewr pending '{}' | jq -c '.result[1].pending'
expect_or_stop 'nothing waits' 'false'
call "$S" uci changes '{}' | jq -c '.result[1].changes'
expect_or_stop 'nothing staged' '{}'

call "$S" system board '{}' | jq -c '.result[1] | {hostname, model}'
expect_jq 'system board' '.hostname | type == "string"'
SEC=$(call "$S" uci get '{"config":"system","type":"system"}' | jq -r '.result[1].values | keys[0]')
OLD=$(call "$S" uci get "{\"config\":\"system\",\"section\":\"$SEC\",\"option\":\"hostname\"}" | jq -r '.result[1].value')
echo "$SEC $OLD"
expect_sh 'the system section and its host name' '[ -n "$SEC" ] && [ -n "$OLD" ] && [ "$OLD" != null ]'

call "$S" uci set "{\"config\":\"system\",\"section\":\"$SEC\",\"values\":{\"hostname\":\"gw-test\"}}" | jq -c '.result'
expect 'uci set' '[0]'
call "$S" uci changes '{}' | jq -c '.result[1].changes'
expect "uci changes" "{\"system\":[[\"set\",\"$SEC\",\"hostname\",\"gw-test\"]]}"

A=$(call "$S" sewr apply '{"timeout":60}' | jq -c '.result')
echo "$A"
expect_jq 'sewr apply' '.[0] == 0 and (.[1].token | test("^[0-9a-f]{32}$")) and .[1].remaining == 60 and .[1].holdoff == 4'
TOKEN=$(echo "$A" | jq -r '.[1].token')
sleep "$(echo "$A" | jq '.[1].holdoff')"
call "$S" uci get "{\"config\":\"system\",\"section\":\"$SEC\",\"option\":\"hostname\"}" | jq -r '.result[1].value'
expect 'the router answers with the new name' 'gw-test'
call "$S" sewr confirm "{\"token\":\"$TOKEN\"}" | jq -c '.result'
expect 'sewr confirm' '[0,{"confirmed":true}]'

call "$S" uci set "{\"config\":\"system\",\"section\":\"$SEC\",\"values\":{\"hostname\":\"gw-undo\"}}" | jq -c '.result'
expect 'uci set again' '[0]'
A=$(call "$S" sewr apply '{"timeout":60}' | jq -c '.result')
TOKEN=$(echo "$A" | jq -r '.[1].token')
call "$S" sewr rollback "{\"token\":\"$TOKEN\"}" | jq -c '.result'
expect 'sewr rollback' '[0,{"ended":"rolled-back"}]'
call "$S" sewr pending '{}' | jq -c '.result'
expect_jq 'sewr pending: rolled back' '.[1].pending == false and .[1].last.result == "rolled-back" and .[1].last.own'
call "$S" uci get "{\"config\":\"system\",\"section\":\"$SEC\",\"option\":\"hostname\"}" | jq -r '.result[1].value'
expect 'the rolled back change, staged again' 'gw-undo'
call "$S" uci revert '{"config":"system"}' | jq -c '.result'
expect 'uci revert' '[0]'
call "$S" uci get "{\"config\":\"system\",\"section\":\"$SEC\",\"option\":\"hostname\"}" | jq -r '.result[1].value'
expect 'the name the rollback left' 'gw-test'

if ! rcall "$S" sewr pending | jq -e '.result[1].own' >/dev/null; then
call "$S" session destroy '{}' | jq -c '.result'
expect 'signed out' '[0]'
call "$S" sewr info '{}' | jq -c '.error.code'
expect 'the session is gone: access denied' '-32002'
else
	echo "FAIL an apply of this session waits: not signing out" >&3
	fails=$((fails + 1))
fi

# put the old name back
restore

exec >&3
[ "$fails" -eq 0 ] && echo "quickstart: all passed" || echo "quickstart: $fails failed"
[ "$fails" -eq 0 ]
