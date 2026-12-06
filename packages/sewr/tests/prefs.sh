#!/bin/sh
# Checks sewr prefs and prefs_set (each login's own preferences for
# sewr's clients; api/ubus/sewr.json) over uhttpd's /ubus: a session reads
# and changes its own login's record only, never another's; set's keys
# put in and unset's taken out, the others kept; key names and the
# record's size checked; the sewr group's read enough (noaccess has only
# that), the anonymous session refused. Only a key of its own
# (sewr_test) is ever written, and taken out again at the end, so the
# logins' other preferences stay as they were.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/prefs.sh URL
#
#   URL  e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#
# With ROUTER_SH (a shell command on the router) it also checks the file:
# /etc/sewr/prefs a directory only root may use, prefs.json root's and
# 0600, and kept across upgrades (/lib/upgrade/keep.d/sewr).
#
# Needs curl and jq, and the `limited`, `viewer` and `noaccess` logins
# plugin.sh describes (dev.sh up adds them); the root password in
# PASSWORD, empty by default.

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
		echo "FAIL $1: $(printf '%s' "$REPLY" | cut -c1-400)"
		fails=$((fails + 1))
	fi
}

login() {
	call $ANON session login "$(jq -nc --arg u "$1" --arg p "$PASSWORD" '{username: $u, password: $p}')"
	printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session // "null"'
}

S=$(login limited)
V=$(login viewer)
N=$(login noaccess)
[ "$S" != null ] && [ "$V" != null ] && [ "$N" != null ] || { echo "can't log in as limited, viewer and noaccess, see plugin.sh" >&2; exit 1; }

cleanup() {
	trap - EXIT INT TERM HUP
	for s in "$S" "$V" "$N"; do call "$s" sewr prefs_set '{"unset":["sewr_test"]}'; done
}
trap cleanup EXIT INT TERM HUP

call "$S" sewr prefs
check 'limited: its own login and record' '.result[0] == 0 and .result[1].user == "limited" and (.result[1].prefs | type) == "object"'
call "$S" sewr prefs_set '{"set":{"sewr_test":{"a":[1,"two"],"b":true}}}'
check 'set: the key put in, the reply the record now' '.result[0] == 0 and .result[1].user == "limited" and .result[1].prefs.sewr_test == {"a":[1,"two"],"b":true}'
call "$S" sewr prefs
check '... read back as written' '.result[1].prefs.sewr_test == {"a":[1,"two"],"b":true}'

call "$V" sewr prefs_set '{"set":{"sewr_test":"viewer"}}'
check 'viewer (read only): changes its own' '.result[0] == 0 and .result[1].user == "viewer" and .result[1].prefs.sewr_test == "viewer"'
call "$S" sewr prefs
check '... and limited'"'"'s stays its own' '.result[1].prefs.sewr_test == {"a":[1,"two"],"b":true}'
call "$N" sewr prefs_set '{"set":{"sewr_test":1}}'
check 'noaccess (the sewr group'"'"'s read only): changes its own' '.result[0] == 0 and .result[1].user == "noaccess" and .result[1].prefs.sewr_test == 1'

call "$S" sewr prefs_set '{"set":{"Bad":1}}'
check 'a key that isn'"'"'t one: refused, nothing written' '.result[1] == {"refused":"invalid_key","key":"Bad"}'
call "$S" sewr prefs_set '{"unset":["no-dash"]}'
check '... in unset too' '.result[1].refused == "invalid_key"'
BIG=$(head -c 9000 /dev/zero | tr '\0' x)
call "$S" sewr prefs_set "{\"set\":{\"sewr_test\":\"$BIG\"}}"
check 'a record over 8 KiB: refused (too_big, max)' '.result[1] == {"refused":"too_big","max":8192}'
call "$S" sewr prefs
check '... the record as it was' '.result[1].prefs.sewr_test == {"a":[1,"two"],"b":true}'
call "$S" sewr prefs_set '{"set":"x"}'
check 'set not an object: INVALID_ARGUMENT' '.result == [2] or .error.code != null'

call "$S" sewr prefs_set '{"unset":["sewr_test"]}'
check 'unset: the key taken out, the rest kept' '.result[0] == 0 and (.result[1].prefs | has("sewr_test") | not)'

call "$ANON" sewr prefs
check 'the anonymous session: refused' '.error.code == -32002 or .result[0] == 2'
call "$ANON" sewr prefs_set '{"set":{"sewr_test":1}}'
check '... and may change nothing' '.error.code == -32002 or .result[0] == 2'

if [ -n "${ROUTER_SH:-}" ]; then
	call "$S" sewr prefs_set '{"set":{"sewr_test":1}}'
	MODES=$($ROUTER_SH "ls -ld /etc/sewr/prefs | cut -c1-10; ls -l /etc/sewr/prefs/prefs.json | awk '{ print substr(\$1, 1, 10), \$3 }'; grep -qx /etc/sewr/prefs/ /lib/upgrade/keep.d/sewr && echo kept")
	if [ "$MODES" = "$(printf 'drwx------\n-rw------- root\nkept')" ]; then echo 'ok   the file: root'"'"'s, 0600, in a directory only root may use, kept across upgrades'
	else echo "FAIL the file: $MODES"; fails=$((fails + 1)); fi
fi

[ "$fails" -eq 0 ] && echo 'all ok' || echo "$fails failed"
[ "$fails" -eq 0 ]
