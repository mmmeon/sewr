#!/bin/sh
# Checks the sewr-diag rpcd plugin (ping, traceroute, nslookup) and its
# ACL over uhttpd's /ubus, as the diagnostics page uses them: each tool
# runs against the router itself, and targets that try to smuggle in
# anything else (shell syntax, options, odd characters, very long ones) are
# refused before anything runs.
#
#   packages/sewr/tests/diag.sh URL
#
#   URL  e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#
# With ROUTER_SH set (a shell command on the router, e.g.
# ROUTER_SH='podman exec sewr-dev sh -c' for the dev container), it also
# watches ubus while the refused targets are sent: no `file exec` call may
# go out, and none of the files the injections would create may appear.
#
# With ROUTER_SH and HARNESS (harness.uc on the router, e.g.
# /opt/pkg/sewr/tests/harness.uc in the dev container), it also runs a
# copy of the plugin whose `file exec` can't be sent: it must answer
# UNKNOWN_ERROR once, not throw.
#
# It changes nothing on the router. Needs curl, jq and bc, and the
# `limited` and `viewer` logins plugin.sh describes (the root password
# in PASSWORD, empty by default).

set -eu
URL=${1:?usage: $0 URL}/ubus
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
fails=0

# call SID OBJECT METHOD [JSON]: REPLY holds the reply, TIME time_total
call() {
	args=${4:-}
	[ -n "$args" ] || args='{}'
	out=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
		curl -s -w '\n%{time_total}' "$URL" -H 'Content-Type: application/json' --data-binary @-)
	TIME=$(printf '%s' "$out" | tail -n 1)
	REPLY=$(printf '%s' "$out" | sed '$d')
	printf '  %-24s %7.1f ms  %s\n' "$2.$3" "$(echo "$TIME * 1000" | bc)" "$(printf '%s' "$REPLY" | tr '\n' ' ' | cut -c1-110)" >&2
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

expect() {
	if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi
}

login() {
	call $ANON session login "{\"username\":\"$1\",\"password\":\"$PASSWORD\"}"
	printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session'
}

# run SID TOOL TARGET-AS-JSON
run() {
	call "$1" sewr-diag run "{\"tool\":\"$2\",\"target\":$3}"
}

S=$(login limited)
V=$(login viewer)
[ "$S" != null ] && [ "$V" != null ] || { echo "can't log in as limited and viewer, see plugin.sh" >&2; exit 1; }

echo "== the tools"
call "$S" sewr-diag tools; check 'tools: a list, with the limits' '.result[0] == 0 and (.result[1].tools | type) == "array" and .result[1].count == 5 and .result[1].hops == 20'
TOOLS=$(printf '%s' "$REPLY" | jq -r '.result[1].tools[]')
has() { printf '%s\n' "$TOOLS" | grep -qx "$1"; }

echo "== each tool against the router itself"
if has ping; then
	run "$S" ping '"127.0.0.1"'; check 'ping 127.0.0.1: 5 replies' '.result[1] | .code == 0 and .tool == "ping" and (.stdout | test("5 packets transmitted, 5 packets received"))'
	expect '... in about 4 s, under the 10 s cap' '[ "$(echo "$TIME < 10" | bc)" = 1 ]'
	run "$S" ping '"localhost"'; check 'ping by name' '.result[1] | .code == 0 and (.stdout | test("127.0.0.1"))'
fi
if has ping6; then
	run "$S" ping6 '"::1"'; check 'ping6 ::1' '.result[1] | .code == 0 and (.stdout | test("5 packets received"))'
fi
if has traceroute; then
	run "$S" traceroute '"127.0.0.1"'; check 'traceroute 127.0.0.1: one hop, numeric' '.result[1] | .code == 0 and (.stdout | test("20 hops max")) and (.stdout | test("\n 1  127.0.0.1 "))'
fi
if has traceroute6; then
	run "$S" traceroute6 '"::1"'; check 'traceroute6 ::1' '.result[1] | .code == 0 and (.stdout | test("\n 1  ::1 "))'
fi
if has nslookup; then
	run "$S" nslookup '"localhost"'; check 'nslookup localhost' '.result[1] | .code == 0 and (.stdout | test("Address:? +127.0.0.1"))'
	run "$S" nslookup '"127.0.0.1"'; check 'nslookup of an address (reverse lookup) runs' '.result[0] == 0 and (.result[1].code | type) == "number"'
fi
run "$S" ping '"no-such-host.invalid"'; check 'a name that does not resolve: the tool says so' '.result[1] | .code != 0 and (.stderr | length) > 0'
for t in ping ping6 traceroute traceroute6 nslookup; do
	has $t || { run "$S" $t '"localhost"'; check "$t, which this router hasn't: NOT_SUPPORTED" '.result == [8]'; }
done

echo "== the ACL"
call "$V" sewr-diag tools; check 'a read-only login: the tools (read)' '.result[0] == 0 and (.result[1].tools | type) == "array"'
run "$V" ping '"127.0.0.1"'; check 'a read-only login: no run' '.error.code == -32002'
call "$S" file exec '{"command":"/bin/ping","params":["-c","1","127.0.0.1"]}'; check 'no plain file exec for the page' '.error.code == -32002'
call $ANON sewr-diag run '{"tool":"ping","target":"127.0.0.1"}'; check 'not signed in: denied' '.error.code == -32002'

echo "== refused before anything runs"
if [ -n "${ROUTER_SH:-}" ]; then
	$ROUTER_SH "ubus call session list '{\"ubus_rpc_session\":\"$S\"}' >/dev/null 2>&1" ||
		{ echo "ROUTER_SH doesn't reach the router at $URL (no session $S there)" >&2; exit 1; }
	$ROUTER_SH 'rm -f /tmp/sewr-diag-pwned*; (ubus monitor -m invoke > /tmp/sewr-diag-monitor 2>&1 & echo $! > /tmp/sewr-diag-monitor.pid)'
	sleep 1
fi
# targets as JSON strings: shell syntax, options, spaces, odd characters
for t in \
	'"; touch /tmp/sewr-diag-pwned1"' '"127.0.0.1; touch /tmp/sewr-diag-pwned2"' '"$(touch /tmp/sewr-diag-pwned3)"' \
	'"`touch /tmp/sewr-diag-pwned4`"' '"127.0.0.1|touch /tmp/sewr-diag-pwned5"' '"127.0.0.1 && touch /tmp/sewr-diag-pwned6"' \
	'"; reboot"' '"$(reboot)"' '"-f"' '"-c1000000"' '"--help"' '"-w 100 127.0.0.1"' '"127.0.0.1 -f"' '"127.0.0.1\n-f"' \
	'"127.0.0.1\t"' '" 127.0.0.1"' '""' '"*"' '"../../bin/sh"' '"/bin/sh"' \
	'"bücher.example"' '"exämple.org"' '"‮1.0.0.127"' '"fe80::1%eth0"' '"fe80::1%25eth0"' '"[::1]"' \
	'"::1/128"' '"127.0.0.1/8"' '"127.0.0.1:80"' '"256.1.1.1"' '"1.2.3"' '"999.1.1.1"' '"-localhost"' '"local_host"' \
	'"a..b"' '".localhost"' '"2130706433"' '"0"' '"0x7f.0.0.1"' '"127.1"' '"0x7f000001"' '"example.0x1f"' '"1.2.3."' "\"$(printf 'a%.0s' $(seq 1 64)).example\"" "\"$(printf 'a.%.0s' $(seq 1 127))\"" \
	"\"$(printf 'x%.0s' $(seq 1 5000))\"" '"localhost'"'"'"' '"localhost\""' '"local%host"' '"local$host"'
do
	run "$S" nslookup "$t"
	check "nslookup $(printf '%s' "$t" | cut -c1-40): INVALID_ARGUMENT" '.result == [2]'
done
run "$S" ping '"::1"'; check 'ping takes no IPv6 address' '.result == [2]'
run "$S" ping6 '"127.0.0.1"'; check 'ping6 takes no IPv4 address' '.result == [2]'
run "$S" traceroute '"::1"'; check 'traceroute takes no IPv6 address' '.result == [2]'
run "$S" sh '"localhost"'; check 'a tool that is not on the list' '.result == [2]'
run "$S" '../../bin/sh' '"localhost"'; check 'a path as the tool' '.result == [2]'
call "$S" sewr-diag run '{"tool":"ping","target":["127.0.0.1","-f"]}'; check 'a target that is not a string' '.result == [2]'
call "$S" sewr-diag run '{"tool":"ping","target":"127.0.0.1","params":["-f"]}'; check 'an argument the method does not take' '.result == [2]'
call "$S" sewr-diag run '{"tool":"ping"}'; check 'no target' '.result == [2]'
if [ -n "${ROUTER_SH:-}" ]; then
	sleep 1
	$ROUTER_SH 'kill $(cat /tmp/sewr-diag-monitor.pid)'
	EXECS=$($ROUTER_SH 'grep -c "\"exec\"" /tmp/sewr-diag-monitor || true')
	CALLS=$($ROUTER_SH 'grep -c "\"run\"" /tmp/sewr-diag-monitor || true')
	expect "ubus saw the refused calls ($CALLS) and no file exec ($EXECS)" '[ "$CALLS" -gt 40 ] && [ "$EXECS" = 0 ]'
	PWNED=$($ROUTER_SH 'ls /tmp/sewr-diag-pwned* 2>/dev/null | wc -l')
	expect 'none of the injected commands ran' '[ "$PWNED" = 0 ]'
	$ROUTER_SH 'rm -f /tmp/sewr-diag-monitor /tmp/sewr-diag-monitor.pid'
fi

# a NUL ends the string before the plugin sees it (uhttpd's JSON to ubus'
# blobmsg): what's left is checked and run as any target
run "$S" nslookup '"localhost\u0000-f"'; check 'a NUL: only what comes before it arrives' '.result[1].target == "localhost"'

if [ -n "${ROUTER_SH:-}" ] && [ -n "${HARNESS:-}" ]; then
	echo "== file exec can't be sent"
	OUT=$($ROUTER_SH "sed \"s/common.exec(ubus, /common.exec({ defer: () => null, error: () => 'test' }, /\" /usr/share/sewr/rpcd/sewr-diag > /tmp/sewr-diag-nofile.uc
		ucode $HARNESS /tmp/sewr-diag-nofile.uc 0123 run '{\"tool\":\"nslookup\",\"target\":\"localhost\"}' 2>&1
		rm -f /tmp/sewr-diag-nofile.uc")
	printf '%s\n' "$OUT" | sed 's/^/  harness: /' >&2
	expect 'answered UNKNOWN_ERROR once, no exception' '[ "$OUT" = "(null) status=9" ]'
	echo "== a throw while answering"
	OUT=$($ROUTER_SH "sed \"s/const out = cut(r?.stdout), err/die('a throw in the callback'); const out = cut(r?.stdout), err/\" /usr/share/sewr/rpcd/sewr-diag > /tmp/sewr-diag-throw.uc
		grep -c 'a throw in the callback' /tmp/sewr-diag-throw.uc
		ucode $HARNESS /tmp/sewr-diag-throw.uc 0123 run '{\"tool\":\"nslookup\",\"target\":\"localhost\"}' 2>&1
		rm -f /tmp/sewr-diag-throw.uc")
	printf '%s\n' "$OUT" | sed 's/^/  harness: /' >&2
	expect 'answered UNKNOWN_ERROR at once, not after rpcd'"'"'s 30 s' '[ "$OUT" = "1
(null) status=9" ]'
	echo "== a tool the router hasn't"
	OUT=$($ROUTER_SH "sed \"s|^const DIRS = .*|const DIRS = [ '/nonexistent/' ];|\" /usr/share/sewr/rpcd/sewr-diag > /tmp/sewr-diag-notool.uc
		grep -c nonexistent /tmp/sewr-diag-notool.uc
		ucode $HARNESS /tmp/sewr-diag-notool.uc 0123 run '{\"tool\":\"nslookup\",\"target\":\"localhost\"}' 2>&1
		rm -f /tmp/sewr-diag-notool.uc")
	printf '%s\n' "$OUT" | sed 's/^/  harness: /' >&2
	expect 'NOT_SUPPORTED, nothing run' '[ "$OUT" = "1
(null) status=8" ]'
fi

echo "== one at a time per session, apart from the apply queue"
# two at once in one session: one runs, the other is told it's busy; the
# sewr object answers meanwhile
PAR=$( (for i in 1 2; do
	printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":$i,\"method\":\"call\",\"params\":[\"$S\",\"sewr-diag\",\"run\",{\"tool\":\"ping\",\"target\":\"127.0.0.1\"}]}" |
		curl -s -w '\n' "$URL" -H 'Content-Type: application/json' --data-binary @- &
	sleep 0.3
done
sleep 0.5
call "$S" sewr pending
printf 'pending %s %s\n' "$TIME" "$(printf '%s' "$REPLY" | jq -c '.result[0]')"
wait) 2>/dev/null)
printf '%s\n' "$PAR" | cut -c1-100 | sed 's/^/  parallel: /' >&2
expect 'one ran' '[ "$(printf "%s\n" "$PAR" | grep -c "\"code\":0")" = 1 ]'
expect 'the other: busy (session)' '[ "$(printf "%s\n" "$PAR" | grep -cF "\"result\":[0,{\"refused\":\"busy\",\"what\":\"session\"}]")" = 1 ]'
P=$(printf '%s\n' "$PAR" | sed -n 's/^pending \([0-9.]*\) 0$/\1/p')
expect "the apply queue answered meanwhile, at once (${P:-no answer} s)" '[ -n "$P" ] && [ "$(echo "$P < 1" | bc)" = 1 ]'
run "$S" ping6 '"::1"'; check 'and the session may run the next one after' '.result[1].code == 0'

call "$S" session destroy
call "$V" session destroy
[ $fails -eq 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
