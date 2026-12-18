#!/bin/sh
# Checks the sewr-firewall rpcd plugin (the Firewall page's custom rules'
# files and fw4's check of the staged firewall config) with its ACL, over
# uhttpd's /ubus: include reads only the files it's for (sewr's own, those
# in /etc/nftables.d, the committed config's includes), write_include
# writes a new file in /etc/sewr/nftables and refuses control characters,
# check renders the session's staged firewall config with fw4 (its warnings
# said), and check_include (the write group's) with one include as the
# page edits it (its text in a file of the check's own directory; whether
# the ruleset includes it said), both checked with nft where nft can (the
# dev container can't: unavailable).
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/firewall.sh URL
#
#   URL  e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#
# It writes files in /etc/sewr/nftables and stages (then reverts) a
# firewall change in its own session: run it against the dev container or
# a test router. With ROUTER_SH it also checks the files on the router
# (mode, the directory root's alone), which files write_include removes
# (old ones, past the newest 16 unused; not those a session stages, an
# apply would roll back to or a history record names), that include won't
# read a file another user could swap or a link out of its directory, and
# that a first write_include makes /etc/sewr root's alone (/etc/sewr moved
# aside meanwhile); it puts back what it changed (/etc/sewr,
# /etc/nftables.d's mode) and removes what it made there (files of its
# own in /etc/nftables.d, a history record, rpcd's snapshot file if
# there was none) and the files it wrote (and the directory, if it made
# it).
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
	printf '  %-30s %s\n' "$2.$3" "$(printf '%s' "$REPLY" | tr '\n' ' ' | cut -c1-110)" >&2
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
[ "$S" != null ] && [ "$V" != null ] && [ "$N" != null ] || { echo "can't log in as limited, viewer and noaccess, see plugin.sh" >&2; exit 1; }

DIR_MADE=
if [ -n "${ROUTER_SH:-}" ]; then
	$ROUTER_SH '[ -d /etc/sewr/nftables ]' || DIR_MADE=1
	BEFORE=$($ROUTER_SH 'ls /etc/sewr/nftables 2>/dev/null' || true)
fi
WROTE=
ASIDE=/etc/sewr.firewall-test
FAKE_RECORD=/etc/sewr/history/00000000-ffffffffffffffffffffffffffffffff.json
SNAP=/var/run/rpcd/snapshot-files/firewall
cleanup() {
	trap - EXIT INT TERM HUP
	call "$S" uci revert '{"config":"firewall"}' 2>/dev/null || true
	if [ -n "${ROUTER_SH:-}" ]; then
		$ROUTER_SH "if [ -d $ASIDE ]; then rm -rf /etc/sewr && mv $ASIDE /etc/sewr; fi" || true
		$ROUTER_SH "rm -f $FAKE_RECORD; [ ! -f $SNAP.sewr-test ] || rm -f $SNAP; rm -f $SNAP.sewr-test" || true
		$ROUTER_SH 'chmod 755 /etc/nftables.d; rm -f /etc/nftables.d/sewr-test-*.nft' || true
		for p in $WROTE; do $ROUTER_SH "rm -f '$p'"; done
		[ -z "$DIR_MADE" ] || $ROUTER_SH 'rmdir /etc/sewr/nftables' || true
	fi
	for x in "$S" "$V" "$N"; do call "$x" session destroy 2>/dev/null || true; done
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP

echo "== the ACL"
call "$V" sewr-firewall check; check 'check: read sewr*: granted' '.result[0] == 0'
call "$S" sewr-firewall check_include '{"text":"counter","type":"nftables"}'; check 'check_include: write sewr-settings: granted' '.result[0] == 0'
call "$V" sewr-firewall include '{"path":"/etc/nftables.d/nope.nft"}'; check 'include: read sewr*: granted' '.result[0] == 0'
call "$V" sewr-firewall write_include '{"text":"x"}'; check 'write_include: a read-only login: denied' '.error.code == -32002'
call "$N" sewr-firewall check; check 'check: a login without sewr-settings: denied' '.error.code == -32002'
call $ANON sewr-firewall include '{"path":"/etc/nftables.d/nope.nft"}'; check 'include: not signed in: denied' '.error.code == -32002'

echo "== include: only the files it's for"
for p in /etc/shadow /etc/sewr/nftables/../../shadow /etc/sewr/nftables/x.nft /etc/nftables.d/../shadow /etc/nftables.d/.hidden.nft relative.nft; do
	call "$S" sewr-firewall include "$(jq -nc --arg p "$p" '{path: $p}')"; check "include $p: refused" '.result[1].refused == "path"'
done
call "$S" sewr-firewall include '{"path":1}'; check 'include of a number: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firewall include '{"path":"/etc/nftables.d/sewr-nope.nft"}'; check 'include of a file not there: empty, not there' '.result[1].exists == false and .result[1].text == ""'

echo "== write_include"
call "$S" sewr-firewall write_include '{"text":"tcp dport 2222 counter accept\u0001"}'; check 'a control character: refused, line 1' '.result[1].refused == "invalid_line" and .result[1].line == 1'
call "$S" sewr-firewall write_include "$(jq -nc --arg t "$(head -c 40000 /dev/zero | tr '\0' 'x')" '{text: $t}')"; check 'over 32768 bytes: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firewall write_include '{"text":"\ttcp dport 2222 counter accept"}'; check 'written: a path of its own, a version' '.result[1].path | test("^/etc/sewr/nftables/[0-9a-f]{32}\\.nft$")'
P=$(printf '%s' "$REPLY" | jq -r '.result[1].path')
WROTE="$WROTE $P"
call "$S" sewr-firewall write_include '{"text":"udp dport 53 notrack"}'; check 'a second: another path' ".result[1].path != \"$P\""
WROTE="$WROTE $(printf '%s' "$REPLY" | jq -r '.result[1].path')"
call "$S" sewr-firewall include "$(jq -nc --arg p "$P" '{path: $p}')"; check 'include reads it back, a line break at the end' '.result[1].text == "\ttcp dport 2222 counter accept\n" and .result[1].exists'
if [ -n "${ROUTER_SH:-}" ]; then
	expect '... 0600 in a directory root alone uses' '[ "$($ROUTER_SH "ls -l $P | cut -c1-10; ls -ld /etc/sewr/nftables | cut -c1-10" | tr "\n" " ")" = "-rw------- drwx------ " ]'
fi

echo "== check: the staged config, as fw4 makes it"
call "$S" sewr-firewall check; check 'check: passes, or nft can not check here' '.result[1].ok == true or .result[1].refused == "unavailable"'
call "$S" uci add '{"config":"firewall","type":"include"}'; INC=$(printf '%s' "$REPLY" | jq -r '.result[1].section')
call "$S" uci set "$(jq -nc --arg s "$INC" --arg p "$P" '{config: "firewall", section: $s, values: {type: "nftables", path: $p, position: "chain-prepend", chain: "input", bogus: "1"}}')"
call "$S" sewr-firewall check; check 'check: the staged include, fw4 warns of an option it does not know' '(.result[1].warnings | map(select(test("unknown option .bogus."))) | length) == 1'
call "$S" uci set "$(jq -nc --arg s "$INC" '{config: "firewall", section: $s, values: {path: "/etc/sewr/nftables/none.nft"}}')"
call "$S" sewr-firewall check; check 'check: a file not there, fw4 leaves it out' '(.result[1].warnings | map(select(test("unreachable path"))) | length) == 1'
call "$V" sewr-firewall check; check 'check of another session: its own staged config (none)' '(.result[1].warnings | map(select(test("unreachable path"))) | length) == 0'
echo "== check_include: an include as the page edits it (the write group's)"
call "$V" sewr-firewall check_include '{"text":"counter","type":"nftables"}'; check 'check_include: a read-only login: denied (nft reads what the text includes, as root)' '.error.code == -32002'
call "$S" sewr-firewall check '{"text":"counter","type":"nftables"}'; check 'check with an edited include: not taken (INVALID_ARGUMENT)' '.result == [2]'
# (a write login's own text may include any file nft can read as root, as
# the includes it may stage and apply run as root anyway: not checked
# here, the container's nft stopping before it reads a rule)
EDIT=/var/run/rpcd/sewr-firewall/include.nft
[ -z "${ROUTER_SH:-}" ] || OWN_BEFORE=$($ROUTER_SH 'ls /etc/sewr/nftables' | tr '\n' ' ')
call "$S" sewr-firewall check_include "$(jq -nc --arg s "$INC" '{section: $s, text: "counter", type: "nftables", position: "chain-append", chain: "input", enabled: ""}')"
check 'the staged include with its text: kept by fw4, no file left out, the file named' '.result[1].included == true and .result[1].file == "'"$EDIT"'" and (.result[1].warnings | map(select(test("unreachable path"))) | length) == 0 and (.result[1].ok == true or .result[1].refused == "unavailable")'
call "$S" sewr-firewall check_include "$(jq -nc --arg s "$INC" '{section: $s, text: "counter", type: "nftables", position: "chain-append", chain: "input", enabled: "0"}')"
check '... turned off: fw4 leaves it out (included false)' '.result[1].included == false'
call "$S" sewr-firewall check_include '{"text":"counter","type":"nftables","position":"chain-append","chain":"input"}'
check 'a new include, after the others: kept' '.result[1].included == true'
call "$S" sewr-firewall check_include '{"text":"counter","type":"nftables","position":"chain-append","chain":""}'
check '... its chain unset: left out, fw4 says it needs one, of @include[new]' '.result[1].included == false and (.result[1].warnings | map(select(test("^Section @include\\[new\\] must specify .chain."))) | length) == 1 and (.result[1].warnings | map(select(test("null"))) | length) == 0'
call "$S" sewr-firewall check_include '{"text":"ok\n\u0001","type":"nftables"}'; check 'a control character: refused, line 2' '.result[1].refused == "invalid_line" and .result[1].line == 2'
call "$S" sewr-firewall check_include "$(jq -nc --arg t "$(head -c 40000 /dev/zero | tr '\0' 'x')" '{text: $t, type: "nftables"}')"; check 'over 32768 bytes: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firewall check_include '{"section":"a b","text":"counter","type":"nftables"}'; check 'a section that is not a uci name: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firewall check_include '{"text":"counter","type":"nftables","chain":"in put"}'; check 'a chain that is not a name: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firewall check_include '{"text":"counter","type":"nftables","enabled":"yes"}'; check 'enabled other than 0 or 1: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firewall check_include '{"section":"x","text":"counter"}'; check 'a section without a type: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firewall check_include '{"path":"/etc/shadow","type":"nftables","text":""}'; check 'a path (not taken): INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-firewall check_include '{"text":"counter","type":"nftables","position":"chain-append","chain":"foo"}'
check 'a chain fw4 never makes: left out of the ruleset' '.result[1].included == false'
if [ -n "${ROUTER_SH:-}" ]; then
	expect 'the edited text left no file in the check directory, none in /etc/sewr/nftables' '$ROUTER_SH "[ ! -e $EDIT ] && [ ! -e /var/run/rpcd/sewr-firewall/include.json ]" && [ "$($ROUTER_SH "ls /etc/sewr/nftables" | tr "\n" " ")" = "$OWN_BEFORE" ]'
fi
call "$S" uci revert '{"config":"firewall"}'

if [ -n "${ROUTER_SH:-}" ]; then
	echo "== write_include: which files it removes"
	hex() { $ROUTER_SH 'head -c 16 /dev/urandom | hexdump -e "16/1 \"%02x\""'; }
	D=/etc/sewr/nftables
	OLD=$D/$(hex).nft; HIST=$D/$(hex).nft; ROLL=$D/$(hex).nft; STAGE=$D/$(hex).nft
	WROTE="$WROTE $OLD $HIST $ROLL $STAGE"
	for f in $OLD $HIST $ROLL $STAGE; do $ROUTER_SH "echo 'counter' > $f && chmod 600 $f && touch -d '2000-01-01 00:00:00' $f"; done
	# (a history record naming one, as an include's old path; rpcd's copy of
	# the firewall config an apply waiting for its confirm rolls back to)
	# (neither directory is there on a fresh router, or after rpcd restarted)
	$ROUTER_SH "umask 077; mkdir -p /etc/sewr/history /var/run/rpcd/snapshot-files"
	$ROUTER_SH "printf '%s' '{\"format\":1,\"time\":0,\"login\":\"test\",\"changes\":[{\"config\":\"firewall\",\"op\":\"changed\",\"section\":\"x\",\"options\":{\"path\":[\"$HIST\",\"/x.nft\"]}}]}' > $FAKE_RECORD && chmod 600 $FAKE_RECORD"
	$ROUTER_SH "[ -e $SNAP ] || { printf \"config include\\n\\toption path '%s'\\n\" $ROLL > $SNAP && touch $SNAP.sewr-test; }"
	call "$S" uci add '{"config":"firewall","type":"include"}'; SI=$(printf '%s' "$REPLY" | jq -r '.result[1].section')
	call "$S" uci set "$(jq -nc --arg s "$SI" --arg p "$STAGE" '{config: "firewall", section: $s, values: {type: "nftables", path: $p, enabled: "0"}}')"
	# (newer than a day, unused: the newest 16 stay)
	MANY=
	for i in $(seq 1 20); do f=$D/$(hex).nft; MANY="$MANY $f"; $ROUTER_SH "echo counter > $f && chmod 600 $f && touch -d @\$((\$(date +%s) - 3600 - $i * 60)) $f"; done
	WROTE="$WROTE $MANY"
	call "$S" sewr-firewall write_include '{"text":"counter"}'; check 'another written' '.result[1].path | test("^/etc/sewr/nftables/")'
	WROTE="$WROTE $(printf '%s' "$REPLY" | jq -r '.result[1].path')"
	there() { $ROUTER_SH "[ -f $1 ]"; }
	expect 'over a day old, unused: removed' '! there $OLD'
	expect 'over a day old, a history record names it: kept' 'there $HIST'
	expect 'over a day old, a waiting apply would roll back to it: kept' '! $ROUTER_SH "[ -f $SNAP.sewr-test ]" || there $ROLL'
	expect 'over a day old, a session stages it: kept' 'there $STAGE'
	gone=0; i=0
	for f in $MANY; do i=$((i + 1)); there "$f" || gone=$((gone + 1)); [ $i -ne 10 ] || newest_gone=$gone; done
	expect 'past the newest 16 unused: the oldest removed, the newest kept' '[ "$newest_gone" -eq 0 ] && [ $gone -ge 4 ]'
	call "$S" uci revert '{"config":"firewall"}'
	$ROUTER_SH "rm -f $FAKE_RECORD; [ ! -f $SNAP.sewr-test ] || rm -f $SNAP $SNAP.sewr-test"

	echo "== write_include: a source it can't read whole, a path with extra slashes"
	SL=$D/$(hex).nft; DOT=$D/$(hex).nft
	WROTE="$WROTE $SL $DOT"
	for f in $SL $DOT; do $ROUTER_SH "echo 'counter' > $f && chmod 600 $f && touch -d '2000-01-01 00:00:00' $f"; done
	$ROUTER_SH "printf '%s' '{\"format\":1,\"time\":0,\"login\":\"test\",\"changes\":[{\"config\":\"firewall\",\"op\":\"changed\",\"section\":\"x\",\"options\":{\"path\":[\"/etc/sewr/nftables//${SL#$D/}\",\"/etc/sewr//nftables/./${DOT#$D/}\"]}}]}' > $FAKE_RECORD && chmod 600 $FAKE_RECORD"
	call "$S" sewr-firewall write_include '{"text":"counter"}'
	WROTE="$WROTE $(printf '%s' "$REPLY" | jq -r '.result[1].path')"
	expect 'over a day old, a record names it with // in the path: kept' 'there $SL'
	expect 'over a day old, a record names it with /./ in the path: kept' 'there $DOT'
	# (a staged delta naming it past what is read: nothing removed)
	STAGED_BAD=/var/run/rpcd/uci-sewr-test
	OLD2=$D/$(hex).nft
	WROTE="$WROTE $OLD2"
	$ROUTER_SH "echo counter > $OLD2 && chmod 600 $OLD2 && touch -d '2000-01-01 00:00:00' $OLD2"
	$ROUTER_SH "mkdir -p $STAGED_BAD && { head -c 300000 /dev/zero | tr '\\0' '#'; printf \"\\nconfig include\\n\\toption path '%s'\\n\" $OLD2; } > $STAGED_BAD/firewall"
	call "$S" sewr-firewall write_include '{"text":"counter"}'
	WROTE="$WROTE $(printf '%s' "$REPLY" | jq -r '.result[1].path')"
	expect 'a staged file over what is read: an old unused file kept' 'there $OLD2'
	$ROUTER_SH "rm -rf $STAGED_BAD; rm -f $FAKE_RECORD"

	echo "== include: no file another user could swap"
	$ROUTER_SH 'echo "counter" > /etc/nftables.d/sewr-test-a.nft && ln -s /etc/shadow /etc/nftables.d/sewr-test-shadow.nft && ln -s sewr-test-a.nft /etc/nftables.d/sewr-test-beside.nft && ln -s /etc/nftables.d/sewr-test-a.nft /etc/nftables.d/sewr-test-abs.nft'
	call "$V" sewr-firewall include '{"path":"/etc/nftables.d/sewr-test-shadow.nft"}'; check 'a link out of its directory (to /etc/shadow): unreadable' '.result[1].refused == "unreadable"'
	$ROUTER_SH 'ln -s sewr-test-shadow.nft /etc/nftables.d/sewr-test-chain.nft'
	call "$V" sewr-firewall include '{"path":"/etc/nftables.d/sewr-test-chain.nft"}'; check 'a link to a link out of its directory: unreadable' '.result[1].refused == "unreadable"'
	call "$V" sewr-firewall include '{"path":"/etc/nftables.d/sewr-test-beside.nft"}'; check 'a link to a file beside it: read' '.result[1].text == "counter\n"'
	call "$V" sewr-firewall include '{"path":"/etc/nftables.d/sewr-test-abs.nft"}'; check 'a link by its full path to a file beside it: read' '.result[1].text == "counter\n"'
	$ROUTER_SH 'chmod 664 /etc/nftables.d/sewr-test-a.nft'
	call "$V" sewr-firewall include '{"path":"/etc/nftables.d/sewr-test-a.nft"}'; check 'a file its group may write: unreadable' '.result[1].refused == "unreadable"'
	$ROUTER_SH 'chmod 644 /etc/nftables.d/sewr-test-a.nft && chmod 777 /etc/nftables.d'
	call "$V" sewr-firewall include '{"path":"/etc/nftables.d/sewr-test-a.nft"}'; check 'a file in a directory anyone may write: unreadable' '.result[1].refused == "unreadable"'
	$ROUTER_SH 'chmod 755 /etc/nftables.d'
	call "$V" sewr-firewall include '{"path":"/etc/nftables.d/sewr-test-a.nft"}'; check '... once only root may write there: read' '.result[1].text == "counter\n"'
	$ROUTER_SH 'rm -f /etc/nftables.d/sewr-test-*.nft'

	echo "== write_include: a first one makes /etc/sewr root's alone"
	$ROUTER_SH "mv /etc/sewr $ASIDE"
	call "$S" sewr-firewall write_include '{"text":"counter"}'; check 'written, /etc/sewr made' '.result[1].path | test("^/etc/sewr/nftables/")'
	expect '... 0700, as history, drift and prefs need it' '[ "$($ROUTER_SH "ls -ld /etc/sewr /etc/sewr/nftables | cut -c1-10" | tr "\n" " ")" = "drwx------ drwx------ " ]'
	$ROUTER_SH 'chmod 755 /etc/sewr'
	call "$S" sewr-firewall write_include '{"text":"counter"}'; check '/etc/sewr others may read: not used (UNKNOWN_ERROR)' '.result == [9]'
	$ROUTER_SH "rm -rf /etc/sewr && mv $ASIDE /etc/sewr"
fi

[ $fails -eq 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
