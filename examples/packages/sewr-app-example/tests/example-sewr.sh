#!/bin/sh
# Checks the example-sewr rpcd plugin and its ACL group over uhttpd's
# /ubus, as a client calls them: status's reply, sync refused without
# servers, busy while a sync runs, TIMEOUT when no server answers, and
# what a login granted only read access may call.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' tests/example-sewr.sh URL
#
#   URL  e.g. http://127.0.0.1:8188 (sewr's dev container, this package
#        mounted with ./dev.sh up --pkg DIR)
#   ROUTER_SH  a shell command on the router, which sets things up
#
# Through ROUTER_SH it changes the system config's NTP servers (to
# 192.0.2.1, an address that never answers, and to none) and adds a
# login, exviewer, putting both back at the end: it runs only against the
# dev container. It asks no real NTP server. Needs curl and jq; the root
# password in PASSWORD, empty by default. To check the replies against api/example-sewr.json,
# run it through sewr's packages/sewr/tests/contract.sh (the package's
# README says how).

set -eu
URL=${1:?usage: $0 URL}/ubus
: "${ROUTER_SH:?ROUTER_SH: a shell command on the router (see the top of this file)}"
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
fails=0

# call SID OBJECT METHOD [JSON]: REPLY holds the reply
call() {
	args=${4:-}
	[ -n "$args" ] || args='{}'
	REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
		curl -s "$URL" -H 'Content-Type: application/json' --data-binary @-)
	printf '  %-22s %s\n' "$2.$3" "$(printf '%s' "$REPLY" | tr '\n' ' ' | cut -c1-110)" >&2
}

# check DESCRIPTION JQ-EXPRESSION: the last reply must satisfy it
check() {
	if printf '%s' "$REPLY" | jq -e "$2" >/dev/null 2>&1; then
		echo "ok   $1"
	else
		echo "FAIL $1: $(printf '%s' "$REPLY" | cut -c1-300)"
		fails=$((fails + 1))
	fi
}

login() {
	call $ANON session login "$(jq -nc --arg u "$1" --arg p "$PASSWORD" '{username: $u, password: $p}')"
	printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session // "null"'
}

# on the router: a shell command
router() { $ROUTER_SH "$1"; }

# servers HOST...: the system config's NTP servers, none without one
servers() {
	l=
	for s; do l="$l uci add_list system.ntp.server='$s';"; done
	router "uci -q delete system.ntp.server; $l uci commit system"
}

R=$(login root)
[ "$R" != null ] || { echo "can't log in as root (PASSWORD)" >&2; exit 1; }
call "$R" system board
[ "$(printf '%s' "$REPLY" | jq -r '.result[1].board_name')" = sewr-dev-container ] || { echo "ABORT: not the dev container (system board)" >&2; exit 2; }

call "$R" example-sewr status
check 'status: the clock, whether NTP keeps it, the servers, not syncing' \
	'.result[0] == 0 and (.result[1] | (.now | type) == "number" and (.enabled | type) == "boolean" and (.servers | type) == "array" and .syncing == false)'
WERE=$(router 'uci -q get system.ntp.server' || :)
# put the servers back and the login away, however this ends
# shellcheck disable=SC2086 # WERE: the servers, a word each
trap 'servers $WERE; router "uci -q delete rpcd.exviewer; uci commit rpcd"' EXIT

echo "== a refusal: no servers"
servers
call "$R" example-sewr sync
check 'sync without servers: refused, no_servers' '.result == [0, { "refused": "no_servers" }]'

echo "== busy, then TIMEOUT"
servers 192.0.2.1
OUT=$(mktemp)
( call "$R" example-sewr sync 2>/dev/null; printf '%s' "$REPLY" > "$OUT" ) &
sleep 2
call "$R" example-sewr sync
check 'a second sync while one runs: busy, what command' '.result == [0, { "refused": "busy", "what": "command" }]'
call "$R" example-sewr status
check '... and status says it syncs' '.result[1].syncing == true'
wait
REPLY=$(cat "$OUT")
rm -f "$OUT"
check 'the first: TIMEOUT (7), no server answered' '.result == [7]'
call "$R" example-sewr status
check '... and it no longer syncs' '.result[1].syncing == false'

echo "== the ACL: a login with read access only"
router 'uci set rpcd.exviewer=login; uci set rpcd.exviewer.username=exviewer; uci set rpcd.exviewer.password="\$p\$root"; uci add_list rpcd.exviewer.read=example-sewr; uci commit rpcd'
V=$(login exviewer)
call "$V" example-sewr status
check 'read access: status' '.result[0] == 0'
call "$V" example-sewr sync
check 'read access: no sync (access denied)' '.error.code == -32002'
N=$(login noaccess)
if [ "$N" != null ]; then
	call "$N" example-sewr status
	check 'no grant: no status' '.error.code == -32002'
fi

if [ $fails -eq 0 ]; then echo "all passed"; else echo "$fails failed"; exit 1; fi
