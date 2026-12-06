#!/bin/sh
# Checks the sewr rpcd plugin (apply/pending/confirm/rollback, committed) and the ACL
# over uhttpd's /ubus, as the clients use them.
#
# It applies configuration changes (the system host name, put back at the
# end): run it against a test router or the dev container only, never a
# router in use.
#
#   packages/sewr/tests/plugin.sh URL [--slow]
#
#   URL     e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#   --slow  also wait out a rollback timeout (about 35 s more), and with
#           ROUTER_SH set, block rpcd for 35 s while plugin calls wait
#           (about 40 s more; it adds and removes a test rpcd plugin and
#           reloads rpcd): ROUTER_SH runs a shell command on the router,
#           e.g. ROUTER_SH='podman exec -i sewr-dev sh -c' for the dev
#           container
#   ROUTER_SH  set without --slow too: also checks `sewr committed` on the
#           router (the uci command line's changes, the runtime overlay,
#           its copies, a test login with a wildcard uci grant: it adds a
#           test ACL group and restarts rpcd)
#
# Needs curl and jq, and two logins on the router with the root password:
# `limited` with read and write on sewr* and private-sewr*, `viewer` with
# read on sewr* only, e.g.
#   uci add rpcd login; uci set rpcd.@login[-1].username=limited
#   uci set rpcd.@login[-1].password='$p$root'
#   uci add_list rpcd.@login[-1].read='sewr*'; uci add_list rpcd.@login[-1].write='sewr*'
#   uci add_list rpcd.@login[-1].read='private-sewr*'; uci add_list rpcd.@login[-1].write='private-sewr*'
#   (viewer: read sewr* alone); uci commit rpcd
# (dev.sh up adds them, and `watcher` and `secrets`: read sewr* with
# private-sewr-watch* or private-sewr-secret*)

set -eu
URL=${1:?usage: $0 URL [--slow]}/ubus
SLOW=${2:-}
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
P=sewr-test-$$- # host names unique to this run
fails=0

# call SID OBJECT METHOD [JSON]: prints the reply; TIME holds time_total
call() {
	args=${4:-}
	[ -n "$args" ] || args='{}'
	out=$(curl -s -w '\n%{time_total}' "$URL" -H 'Content-Type: application/json' \
		-d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}")
	TIME=$(printf '%s' "$out" | tail -n 1)
	REPLY=$(printf '%s' "$out" | sed '$d')
	printf '  %-28s %6.1f ms  %s\n' "$2.$3" "$(echo "$TIME * 1000" | bc)" "$(printf '%s' "$REPLY" | cut -c1-110)" >&2
}

# check DESCRIPTION JQ-EXPRESSION: the last reply must satisfy it
check() {
	if printf '%s' "$REPLY" | jq -e "$2" >/dev/null; then
		echo "ok   $1"
	else
		echo "FAIL $1: $REPLY"
		fails=$((fails + 1))
	fi
}

# parallel N SID METHOD JSON: N calls at once; PAR: their results, one
# per line (each reply is one short write, so the lines don't mix)
parallel() {
	PAR=$( (i=0; while [ $i -lt "$1" ]; do
		i=$((i + 1))
		curl -s -w '\n' "$URL" -H 'Content-Type: application/json' \
			-d "{\"jsonrpc\":\"2.0\",\"id\":$i,\"method\":\"call\",\"params\":[\"$2\",\"sewr\",\"$3\",$4]}" &
	done; wait) | jq -c '.result')
	printf '%s\n' "$PAR" | sed 's/^/  parallel: /' >&2
}

# count JSON: how many lines of PAR are JSON
count() {
	printf '%s\n' "$PAR" | grep -cxF "$1" || true
}

# expect DESCRIPTION CONDITION: a shell test
expect() {
	if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi
}

login() {
	call $ANON session login "{\"username\":\"$1\",\"password\":\"$PASSWORD\"}"
	printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session'
}

hostname_set() {
	call "$1" uci set "{\"config\":\"system\",\"section\":\"@system[0]\",\"values\":{\"hostname\":\"$2\"}}"
}

hostname_get() {
	call "$1" uci get '{"config":"system","section":"@system[0]","option":"hostname"}'
	printf '%s' "$REPLY" | jq -r '.result[1].value'
}

S=$(login limited)
V=$(login viewer)
[ "$S" != null ] && [ "$V" != null ] || { echo "can't log in as limited and viewer, see the header" >&2; exit 1; }
call "$S" uci revert '{"config":"system"}'
ORIG=$(hostname_get "$S")

# Interrupted, or stopped by an error: undo an apply of this run still
# waiting, and put the host name back (in a new session: an rpcd reload may
# have ended the old one). dash runs no EXIT trap on a signal, hence both.
BLOCKING=
OVERLAY= # set while the overlay step has its file in place
restore() {
	trap - EXIT INT TERM HUP
	[ -z "$BLOCKING" ] || block_cleanup
	# what the committed checks set up
	[ -z "${ROUTER_SH:-}" ] || $ROUTER_SH "rm -rf /usr/share/rpcd/acl.d/zz-test-sewr.json /etc/config/zztestempty /etc/config/zztestbad /etc/config/zztestdir /tmp/.uci/sewr_committed /var/run/uci/sewr_committed /var/run/rpcd/sewr-committed/saved/x
		chmod 700 /var/run/rpcd/sewr-committed 2>/dev/null
		if uci -q get rpcd.zzwild >/dev/null; then uci delete rpcd.zzwild; uci commit rpcd; /etc/init.d/rpcd restart; sleep 2; fi" >/dev/null 2>&1 || true
	# the overlay step's own (only while it runs, only its exact file), the
	# real one put back
	[ -z "$OVERLAY" ] || $ROUTER_SH "[ \"\$(cat /var/run/uci/system 2>/dev/null)\" != \"$OVERLAY_TEXT\" ] || rm -f /var/run/uci/system
		[ ! -e /var/run/uci/.system.plugin-test ] || [ -e /var/run/uci/system ] || mv /var/run/uci/.system.plugin-test /var/run/uci/system" || true
	S=$(login limited)
	call "$S" sewr pending
	T=$(printf '%s' "$REPLY" | jq -r '.result[1] | select(.own) | .token // empty')
	[ -z "$T" ] || call "$S" sewr rollback "{\"token\":\"$T\"}"
	call "$S" uci revert '{"config":"system"}'
	if [ "$(hostname_get "$S")" != "$ORIG" ]; then
		hostname_set "$S" "$ORIG"
		call "$S" sewr apply '{"timeout":30}'; T=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
		sleep 4
		call "$S" sewr confirm "{\"token\":\"$T\"}"
	fi
	call "$S" session destroy
	echo "stopped early; host name put back to $ORIG" >&2
	exit 130
}
trap 'st=$?; [ $st -eq 0 ] || restore' EXIT
trap restore INT TERM HUP

echo "== info: what this router's sewr has"
call "$S" sewr info; check 'info: version, api 1, the objects, what it knows of definitions' '.result[0] == 0 and (.result[1] | (.version | type) == "string") and .result[1].api == 1 and (.result[1].objects | index("sewr-ext") != null and index("sewr") != null) and .result[1].ext.format == 2 and (.result[1].ext.guards | index("module") != null) and (.result[1].ext.features | length) > 0'
call "$V" sewr info; check 'info: a read-only login has it' '.result[1].api == 1'
N=$(login noaccess)
[ "$N" != null ] && { call "$N" sewr info; check 'info: a login with only the sewr group has it' '.result[1].api == 1'; call "$N" session destroy; }
call $ANON sewr info; check 'info: not signed in: denied' '.error.code == -32002'

echo "== committed: the configs without staged changes, anyone's"
hostname_get_committed() { printf '%s' "$REPLY" | jq -r '[.result[1].configs.system[] | select(.[".type"] == "system")][0].hostname'; }
hostname_set "$S" ${P}mine
O=$(login limited) # another session, with a staged change of its own to the same config
hostname_set "$O" ${P}other
call "$S" sewr committed '{"configs":["system","network","rpcd","no_such_config"]}'
check 'committed: what the session may read, as committed, not its own staged host name' \
	".result[0] == 0 and (.result[1].configs | keys) == [\"network\", \"system\"] and ([.result[1].configs.system[] | select(.[\".type\"] == \"system\")][0].hostname == \"$ORIG\") and ([.result[1].configs.system[]][0] | has(\".name\") and has(\".anonymous\") and has(\".index\"))"
call "$S" uci get '{"config":"system","section":"@system[0]","option":"hostname"}'; check '... while uci get shows it staged' ".result[1].value == \"${P}mine\""
call "$O" uci get '{"config":"system","section":"@system[0]","option":"hostname"}'; check "... and the other session's uci get its own" ".result[1].value == \"${P}other\""
call "$O" sewr committed '{"configs":["system"]}'
expect "committed: neither session's staged host name, from the other session either" '[ "$(hostname_get_committed)" = "$ORIG" ]'
call "$O" uci revert '{"config":"system"}'
call "$O" session destroy
call "$S" sewr committed "$(jq -nc '{configs: [range(17) | "c\(.)"]}')"; check 'committed: 17 configs: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr committed '{"configs":"system"}'; check 'committed: configs not a list: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr committed '{"configs":["../etc/passwd"]}'; check 'committed: not a config name: INVALID_ARGUMENT' '.result == [2]'
N=$(login noaccess)
[ "$N" != null ] && { call "$N" sewr committed '{"configs":["system"]}'; check 'committed: a login without sewr-settings read: denied' '.error.code == -32002'; call "$N" session destroy; }
if [ -n "${ROUTER_SH:-}" ]; then
	CD=/var/run/rpcd/sewr-committed
	# the uci command line's changes (/tmp/.uci), which every libuci cursor reads
	$ROUTER_SH "uci set system.@system[0].hostname=${P}cli"
	call "$S" sewr committed '{"configs":["system"]}'
	expect "committed: nor the uci command line's" '[ "$(hostname_get_committed)" = "$ORIG" ]'
	$ROUTER_SH 'uci revert system'
	expect 'committed: no copy left' '[ -z "$($ROUTER_SH "find $CD -type f")" ]'
	expect '... its directories only root may use' '[ "$($ROUTER_SH "ls -ld $CD $CD/conf $CD/saved | cut -c1-10 | sort -u")" = drwx------ ]'
	# what keeps any config from being read: UNKNOWN_ERROR, logged
	# logged: TEXT in the log after the last mark (a line of this run's,
	# logged first, so an older run's line can't count)
	MARKS=0
	RUN=$$-$(date +%s)-$(od -An -N4 -tx4 /dev/urandom | tr -d ' ')
	mark() { MARKS=$((MARKS + 1)); MARK="plugin.sh-$RUN-mark-$MARKS"; $ROUTER_SH "logger -t sewr-test $MARK"; }
	logged() { $ROUTER_SH "logread | sed -n '/$MARK/,\$p'" | grep -qF "$1"; }
	unreadable_all() { # DESCRIPTION SETUP UNDO LOGGED: the call with SETUP done, UNDO after
		$ROUTER_SH "$2"
		mark
		call "$S" sewr committed '{"configs":["system"]}'; check "committed: $1: UNKNOWN_ERROR" '.result == [9]'
		if logged "$4"; then echo "ok   ... logged"; else echo "FAIL ... logged: $4"; fails=$((fails + 1)); fi
		$ROUTER_SH "$3"
	}
	# a change or overlay file with the copy's name would be read with it
	unreadable_all 'a change file of the copy'"'"'s name' 'touch /tmp/.uci/sewr_committed' 'rm -f /tmp/.uci/sewr_committed' '/tmp/.uci/sewr_committed is there'
	unreadable_all 'an overlay file of the copy'"'"'s name' 'mkdir -p /var/run/uci; touch /var/run/uci/sewr_committed' 'rm -f /var/run/uci/sewr_committed' '/var/run/uci/sewr_committed is there'
	# its save directory not empty: a change file there would be read too
	unreadable_all 'its save directory not empty' "touch $CD/saved/x" "rm -f $CD/saved/x" "$CD/saved isn"
	# its directory open to others
	unreadable_all 'its directory not only root'"'"'s' "chmod 755 $CD" "chmod 700 $CD" "$CD is not a directory only root may use"
	# a copy left over (an rpcd killed mid-call) is the plugin's own: it goes
	$ROUTER_SH "printf \"config system 'old'\\n\" > $CD/conf/sewr_committed"
	call "$S" sewr committed '{"configs":["system"]}'
	expect 'committed: a copy left over goes, and the config is read' '[ "$(hostname_get_committed)" = "$ORIG" ]'
	expect '... no copy left' '[ -z "$($ROUTER_SH "find $CD -type f")" ]'
	# the runtime overlay (/var/run/uci/NAME), which rpcd's uci get reads
	# instead of /etc/config/NAME; a real one is kept aside and put back (not
	# over a copy a killed run left: that one's for a person to look at)
	if $ROUTER_SH '[ -e /var/run/uci/.system.plugin-test ]'; then
		echo "FAIL committed: the runtime overlay not tested: /var/run/uci/.system.plugin-test is there (a killed run's copy of a real overlay): put it back first"
		fails=$((fails + 1))
	else
		OVERLAY_TEXT=$(printf "config system 'ov'\n\toption hostname '%sov'" "$P")
		OVERLAY=1
		$ROUTER_SH 'mkdir -p /var/run/uci; [ ! -e /var/run/uci/system ] || mv /var/run/uci/system /var/run/uci/.system.plugin-test'
		printf '%s\n' "$OVERLAY_TEXT" | $ROUTER_SH 'cat > /var/run/uci/system'
		call "$S" sewr committed '{"configs":["system"]}'; check 'committed: the runtime overlay' ".result[1].configs.system.ov.hostname == \"${P}ov\""
		call "$S" uci get '{"config":"system","section":"ov","option":"hostname"}'; check '... as uci get has it' ".result[1].value == \"${P}ov\""
		$ROUTER_SH 'rm -f /var/run/uci/system; [ ! -e /var/run/uci/.system.plugin-test ] || mv /var/run/uci/.system.plugin-test /var/run/uci/system'
		OVERLAY=
	fi
	# a login with a wildcard uci read grant, an empty config, one uci can't parse
	$ROUTER_SH "cat > /usr/share/rpcd/acl.d/zz-test-sewr.json" <<'ACL'
{ "zz-test-sewr": { "description": "plugin.sh's", "read": { "ubus": { "sewr": [ "committed" ] }, "uci": [ "*" ] } } }
ACL
	$ROUTER_SH "chmod 644 /usr/share/rpcd/acl.d/zz-test-sewr.json; : > /etc/config/zztestempty; printf 'config\n\"\n' > /etc/config/zztestbad; mkdir -p /etc/config/zztestdir
		uci -q delete rpcd.zzwild; uci set rpcd.zzwild=login; uci set rpcd.zzwild.username=zzwild; uci set rpcd.zzwild.password='\$p\$root'
		uci add_list rpcd.zzwild.read=zz-test-sewr; uci commit rpcd; /etc/init.d/rpcd restart" >/dev/null 2>&1
	sleep 2
	W=$(login zzwild)
	mark
	call "$W" sewr committed '{"configs":["rpcd","zztestempty","zztestbad","zztestdir"]}'
	check 'committed: a wildcard uci read grant reads any config; an empty one is {}; one uci can'"'"'t parse, or can'"'"'t be read, an error in its place' \
		'.result[0] == 0 and (.result[1].configs.rpcd | length) > 0 and .result[1].configs.zztestempty == {} and .result[1].configs.zztestbad.error == "unparsable" and .result[1].configs.zztestdir.error == "unreadable"'
	if logged 'committed zztestbad: unparsable' && logged 'committed zztestdir: unreadable'; then echo "ok   ... logged"; else echo "FAIL ... logged"; fails=$((fails + 1)); fi
	expect '... no copy left' '[ -z "$($ROUTER_SH "find $CD -type f")" ]'
	$ROUTER_SH "rm -rf /usr/share/rpcd/acl.d/zz-test-sewr.json /etc/config/zztestempty /etc/config/zztestbad /etc/config/zztestdir; uci -q delete rpcd.zzwild; uci commit rpcd; /etc/init.d/rpcd restart" >/dev/null 2>&1
	sleep 2
	# the sessions went with the restart
	S=$(login limited); V=$(login viewer)
fi
call "$S" uci revert '{"config":"system"}'

echo "== nothing pending"
call "$S" sewr pending; check 'pending: false' '.result[0] == 0 and .result[1].pending == false'
call "$S" sewr apply '{"timeout":30}'; check 'apply with nothing staged: NO_DATA' '.result == [5]'
call "$S" sewr confirm '{"token":"x"}'; check 'confirm with nothing pending: NO_DATA' '.result == [5]'
call "$S" sewr confirm '{}'; check 'confirm without a token: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr rollback '{"token":""}'; check 'rollback with an empty token: INVALID_ARGUMENT' '.result == [2]'
for t in 0 29 601 -1; do
	call "$S" sewr apply "{\"timeout\":$t}"; check "apply with timeout $t: INVALID_ARGUMENT, not changed" '.result == [2]'
done
call "$S" sewr apply '{}'; check 'apply without a timeout (90): NO_DATA, nothing staged' '.result == [5]'

echo "== apply, then confirm after the holdoff"
hostname_set "$S" ${P}1
call "$S" sewr apply '{"timeout":30}'; check 'apply: token, remaining, holdoff' '.result[0] == 0 and (.result[1].token | length) == 32 and .result[1].remaining == 30 and .result[1].holdoff == 4'
TOKEN=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
call "$S" sewr apply '{"timeout":30}'; check 'second apply while pending: refused, pending' '.result == [0, {"refused": "pending"}]'
call "$S" sewr pending; check 'pending: own, token, remaining, holdoff' ".result[1] | .pending and .own and .token == \"$TOKEN\" and .remaining > 25 and .holdoff > 0"
call "$V" sewr pending; check 'pending for a read-only session: not own, no token' '.result[1] | .pending and (.own | not) and (has("token") | not)'
call "$V" sewr confirm "{\"token\":\"$TOKEN\"}"; check 'confirm from a read-only session: denied by the ACL' '.error.code == -32002'
call "$S" uci apply '{"rollback":true,"timeout":30}'; check 'plain uci apply: not in the ACL' '.error.code == -32002'
call "$S" uci confirm; check 'plain uci confirm: not in the ACL' '.error.code == -32002'
call "$S" sewr confirm '{"token":"wrong"}'; check 'confirm with a wrong token: refused, pending' '.result == [0, {"refused": "pending"}]'
call "$S" sewr confirm "{\"token\":\"$TOKEN\"}"; check 'confirm within the holdoff: refused, holdoff, wait' '.result[1].refused == "holdoff" and .result[1].wait > 0 and (.result[1] | length) == 2'
sleep 4
call "$S" sewr confirm "{\"token\":\"$TOKEN\"}"; check 'confirm after the holdoff' '.result == [0, {"confirmed": true}]'
call "$S" sewr pending; check 'pending: false after confirm, last: confirmed, own' '.result[1] | .pending == false and .last.result == "confirmed" and .last.own'
call "$V" sewr pending; check 'last apply for a read-only session: not shown' '.result[1] | .pending == false and (has("last") | not)'
call "$S" sewr confirm "{\"token\":\"$TOKEN\"}"; check 'confirm again: ended, confirmed' '.result == [0, {"ended": "confirmed"}]'
[ "$(hostname_get "$S")" = ${P}1 ] && echo "ok   applied value kept" || { echo "FAIL applied value"; fails=$((fails + 1)); }

echo "== apply, then roll back on request"
hostname_set "$S" ${P}2
call "$S" sewr apply '{"timeout":30}'; TOKEN=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
call "$S" sewr rollback '{"token":"wrong"}'; check 'rollback with a wrong token: refused, pending' '.result == [0, {"refused": "pending"}]'
call "$S" sewr rollback "{\"token\":\"$TOKEN\"}"; check 'rollback' '.result == [0, {"ended": "rolled-back"}]'
call "$S" sewr pending; check 'pending: false after rollback, last: rolled back' '.result[1] | .pending == false and .last.result == "rolled-back"'
call "$S" uci changes; check 'the changes are staged again' '.result[1].changes.system | length > 0'
call "$S" uci revert '{"config":"system"}'
[ "$(hostname_get "$S")" = ${P}1 ] && echo "ok   old value back" || { echo "FAIL old value back"; fails=$((fails + 1)); }

if [ "$SLOW" = --slow ]; then
	echo "== apply, no confirm: rpcd rolls back after the timeout"
	hostname_set "$S" ${P}3
	call "$S" sewr apply '{"timeout":30}'; TOKEN=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
	sleep 33
	call "$S" sewr pending; check 'pending: false after the timeout, last: timed out' '.result[1] | .pending == false and .last.result == "timed-out"'
	call "$S" sewr confirm "{\"token\":\"$TOKEN\"}"; check 'a late confirm: ended, timed out' '.result == [0, {"ended": "timed-out"}]'
	call "$S" uci revert '{"config":"system"}'
	[ "$(hostname_get "$S")" = ${P}1 ] && echo "ok   rolled back" || { echo "FAIL rolled back"; fails=$((fails + 1)); }
fi

echo "== another session"
S2=$(login limited) # the same user again: another session with write access
hostname_set "$S" ${P}4
call "$S" sewr apply '{"timeout":30}'; TOKEN=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
call "$S2" sewr pending; check 'pending for another session that may confirm: the token, not own' ".result[1] | .pending and (.own | not) and .token == \"$TOKEN\""
call "$S2" sewr rollback "{\"token\":\"$TOKEN\"}"; check 'rollback by another session: refused, not_own' '.result == [0, {"refused": "not_own"}]'
call "$S" sewr pending; check 'still pending' '.result[1].pending'

echo "== concurrency: parallel confirms"
sleep 5
parallel 6 "$S" confirm "{\"token\":\"$TOKEN\"}"
expect 'one confirmed' '[ "$(count '"'"'[0,{"confirmed":true}]'"'"')" = 1 ]'
expect 'the others: ended, confirmed' '[ "$(count '"'"'[0,{"ended":"confirmed"}]'"'"')" = 5 ]'
call "$S" sewr pending; check 'last: confirmed' '.result[1] | .pending == false and .last.result == "confirmed"'
[ "$(hostname_get "$S")" = ${P}4 ] && echo "ok   applied value kept" || { echo "FAIL applied value"; fails=$((fails + 1)); }

echo "== concurrency: confirm and rollback at once"
hostname_set "$S" ${P}5
call "$S" sewr apply '{"timeout":30}'; TOKEN=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
sleep 5
PAR=$( (for m in confirm rollback confirm rollback; do
	curl -s -w '\n' "$URL" -H 'Content-Type: application/json' \
		-d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$S\",\"sewr\",\"$m\",{\"token\":\"$TOKEN\"}]}" &
done; wait) | jq -c '.result')
printf '%s\n' "$PAR" | sed 's/^/  parallel: /' >&2
call "$S" sewr pending; LAST=$(printf '%s' "$REPLY" | jq -r '.result[1].last.result')
# a rollback stages the change again, and get shows staged values
[ "$LAST" = confirmed ] || call "$S" uci revert '{"config":"system"}'
HOST=$(hostname_get "$S")
if [ "$LAST" = confirmed ]; then
	expect 'confirm won: one confirmed, the rest ended confirmed, value kept' \
		'[ "$(count '"'"'[0,{"confirmed":true}]'"'"')" = 1 ] && [ "$(count '"'"'[0,{"ended":"confirmed"}]'"'"')" = 3 ] && [ "$HOST" = ${P}5 ]'
else
	expect 'rollback won: all ended rolled back, old value back' \
		'[ "$LAST" = rolled-back ] && [ "$(count '"'"'[0,{"ended":"rolled-back"}]'"'"')" = 4 ] && [ "$HOST" = ${P}4 ]'
fi

echo "== a confirm within the holdoff of a newer apply"
hostname_set "$S" ${P}6
call "$S" sewr apply '{"timeout":30}'; TOKEN=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
call "$S" sewr confirm "{\"token\":\"$TOKEN\"}"; check 'confirm within the holdoff: wait, at most the holdoff' '.result[1].refused == "holdoff" and .result[1].wait <= 4'
sleep 4
call "$S" sewr confirm "{\"token\":\"$TOKEN\"}"; check 'confirmed' '.result[1].confirmed == true'

if [ "$SLOW" = --slow ]; then
	echo "== a timed-out apply nobody asked about, then a new apply"
	hostname_set "$S" ${P}7
	call "$S" sewr apply '{"timeout":30}'; OLD=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
	sleep 33
	hostname_set "$S2" ${P}8
	call "$S2" sewr apply '{"timeout":30}'; TOKEN=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
	call "$S" sewr confirm "{\"token\":\"$OLD\"}"; check 'the old token: ended, timed out' '.result == [0, {"ended": "timed-out"}]'
	call "$S2" sewr rollback "{\"token\":\"$TOKEN\"}"; check 'the new one rolled back' '.result == [0, {"ended": "rolled-back"}]'
	call "$S" uci revert '{"config":"system"}'
	call "$S2" uci revert '{"config":"system"}'
	[ "$(hostname_get "$S")" = ${P}6 ] && echo "ok   both undone" || { echo "FAIL both undone"; fails=$((fails + 1)); }
fi
call "$S2" session destroy

if [ "$SLOW" = --slow ] && [ -n "${ROUTER_SH:-}" ]; then
	echo "== rpcd blocks for 35 s while plugin calls wait"
	# On the router, with rpcd stopped so the order is fixed: 4 `pending`
	# calls, then a call to a test plugin that blocks rpcd for 35 s. rpcd
	# runs the first pending until it waits for its own session object (that
	# request queues behind the blocking call), then blocks; its timer (-t
	# 30) answers the waiting calls with TIMEOUT meanwhile. The plugin's
	# queue must go on after that.
	# the same router: the session this run made through the URL exists
	# where ROUTER_SH runs
	$ROUTER_SH "ubus call session list '{\"ubus_rpc_session\":\"$S\"}' >/dev/null 2>&1" ||
		{ echo "ROUTER_SH doesn't reach the router at $URL (no session $S there)" >&2; exit 1; }
	# set before the test plugin goes in: an interrupted run still takes it
	# out and resumes rpcd
	block_cleanup() {
		$ROUTER_SH 'kill -CONT $(pidof rpcd); rm -f /usr/share/rpcd/ucode/sewr-test-block; /etc/init.d/rpcd reload'
		BLOCKING=
	}
	BLOCKING=1
	$ROUTER_SH "cat > /usr/share/rpcd/ucode/sewr-test-block <<'EOF'
'use strict';
return { 'sewr-test': { block: { args: { ubus_rpc_session: '' }, call: () => { system('sleep 35'); return {}; } } } };
EOF
/etc/init.d/rpcd reload; sleep 1"
	$ROUTER_SH 'kill -STOP $(pidof rpcd)
		for i in 1 2 3 4; do ubus -t 70 call sewr pending >/dev/null 2>&1 & done
		sleep 1
		ubus -t 70 call sewr-test block >/dev/null 2>&1 &
		sleep 1
		kill -CONT $(pidof rpcd)
		wait'
	call "$S" sewr pending; check 'pending answers after the block' '.result[0] == 0'
	expect '... at once' '[ "$(echo "$TIME < 5" | bc)" = 1 ]'
	hostname_set "$S" ${P}9
	call "$S" sewr apply '{"timeout":30}'; TOKEN=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
	call "$S" sewr rollback "{\"token\":\"$TOKEN\"}"; check 'apply and rollback work again' '.result == [0, {"ended": "rolled-back"}]'
	call "$S" uci revert '{"config":"system"}'
	# rpcd keeps sessions over the reload; new ones anyway, in case a
	# stopped rpcd ended them
	block_cleanup
	sleep 1
	S=$(login limited)
	V=$(login viewer)
fi

echo "== putting the host name back"
hostname_set "$S" "$ORIG"
call "$S" sewr apply '{"timeout":30}'; TOKEN=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
sleep 4
call "$S" sewr confirm "{\"token\":\"$TOKEN\"}"; check 'restored' '.result[1].confirmed == true'
call "$S" session destroy
call "$V" session destroy

# finished: nothing to put back
trap - EXIT INT TERM HUP
[ $fails -eq 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
