#!/bin/sh
# Checks the history of applies (sewr history, the sewr object's apply and
# confirm recording it; api/ubus/procedures.md, History) over uhttpd's
# /ubus, and its files on the router: an apply confirmed through sewr is
# recorded once (login, client, each option's old and new value; an added
# anonymous section by the name the committed config gives it, a changed
# one with its options), by another session's confirm too; one rolled
# back, one confirmed with a plain uci confirm (as LuCI does), one rpcd
# forgot (a restart), one whose delta files rpcd applied aren't the ones
# read while applying, one of a config with uncommitted uci command line
# changes, one whose state in RAM is broken and, with --slow, one timed
# out aren't; what's kept in RAM is only root's and goes once the apply
# ended unrecorded. A config's views come from one read (history-views.uc).
# Sections are named as the committed config names them (an anonymous one
# renamed by a removal before it); a commit outside sewr while the apply
# waited, or before rpcd applied it (its base, tampered with here; the
# race itself in history-views.uc), leaves it unrecorded. A history
# that can't be written (its directory not only root's) or a state that
# can't be kept fails neither the apply nor the confirm. Records are 0600
# in a 0700 directory, written once (a leftover temporary file goes);
# after 25 applies recorded 20 are kept, the oldest gone, and of big ones
# fewer, at most 64 KiB; one over 16 KiB keeps who, when and its configs
# (too_big); more files than kept list as the newest 20; a record that
# can't be parsed lists as unreadable; the ACL: private-sewr-secret-
# history read, which sewr* doesn't match.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/history.sh URL [--slow]
#
#   URL     e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#   --slow  also wait out a rollback timeout (about 35 s more)
#
# It applies changes (the system host name and a DHCP static lease, put
# back at the end), restarts rpcd once, and moves the router's history
# and its watch on the configs (drift) aside while it runs (put back at
# the end: its applies would move the watch), and puts system and dhcp
# back as they were, whole (committing them from the command line writes
# them again in uci's own form, which the watch would show as changed): run it against the dev
# container or a test router, never a router in use. ROUTER_SH (a shell
# command on the router) is needed.
#
# Needs curl and jq, and the `limited`, `viewer` and `secrets` logins
# plugin.sh describes (dev.sh up adds them); the root password in
# PASSWORD, empty by default.

set -eu
URL=${1:?usage: $0 URL [--slow]}/ubus
SLOW=${2:-}
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
: "${ROUTER_SH:?a shell command on the router, e.g. podman exec -i sewr-dev sh -c}"
D=/etc/sewr/history
ASIDE=/tmp/sewr-history-test-aside
DRIFT=/etc/sewr/drift
DRIFT_ASIDE=/tmp/sewr-history-test-drift-aside
CONFIGS=/tmp/sewr-history-test-configs # system and dhcp as they were
P=sewr-hist-$$- # host names unique to this run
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

expect() {
	if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi
}

login() {
	call $ANON session login "$(jq -nc --arg u "$1" --arg p "$PASSWORD" '{username: $u, password: $p}')"
	printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session // "null"'
}

hostname_set() {
	call "$1" uci set "{\"config\":\"system\",\"section\":\"@system[0]\",\"values\":{\"hostname\":\"$2\"}}"
}

# apply SID [CLIENT]: the session's staged changes; T: the token
apply() {
	if [ -n "${2:-}" ]; then call "$1" sewr apply "{\"timeout\":60,\"client\":\"$2\"}"; else call "$1" sewr apply '{"timeout":60}'; fi
	T=$(printf '%s' "$REPLY" | jq -r '.result[1].token // empty')
}

# confirm SID: T, once the holdoff is over
confirm() {
	sleep 4
	call "$1" sewr confirm "{\"token\":\"$T\"}"
}

# the newest record's id
newest() {
	call "$S" sewr history
	printf '%s' "$REPLY" | jq -r '.result[1].records[0].id // empty'
}

# a dhcp host's anonymous name on the router, by its name option
host_named() { $ROUTER_SH "uci -X show dhcp" | sed -n "s/^dhcp\.\(cfg[0-9a-f]*\)\.name='$1'\$/\1/p"; }

# the records on the router (files)
count() { $ROUTER_SH "ls $D 2>/dev/null | grep -c '^[0-9]\{8\}-[0-9a-f]\{32\}\.json\$'" || true; }

S=$(login limited)
V=$(login viewer)
X=$(login secrets)
[ "$S" != null ] && [ "$V" != null ] && [ "$X" != null ] || { echo "can't log in as limited, viewer and secrets, see plugin.sh" >&2; exit 1; }
call "$S" uci revert '{"config":"system"}'
call "$S" uci revert '{"config":"dhcp"}'
call "$S" uci get '{"config":"system","section":"@system[0]","option":"hostname"}'
ORIG=$(printf '%s' "$REPLY" | jq -r '.result[1].value')

# the router's own history and watch aside while this runs, put back at the end
$ROUTER_SH "[ ! -e $ASIDE ] || { echo '$ASIDE is there: a run that was stopped? move it back to $D first' >&2; exit 1; }
	[ ! -e $DRIFT_ASIDE ] || { echo '$DRIFT_ASIDE is there: a run that was stopped? move it back to $DRIFT first' >&2; exit 1; }
	[ ! -e $CONFIGS ] || { echo '$CONFIGS is there: a run that was stopped? copy its configs back to /etc/config first' >&2; exit 1; }
	[ ! -e $D ] || mv $D $ASIDE; [ ! -e $DRIFT ] || mv $DRIFT $DRIFT_ASIDE
	mkdir $CONFIGS; cp -p /etc/config/system /etc/config/dhcp $CONFIGS/"
restore() {
	trap - EXIT INT TERM HUP
	S=$(login limited)
	call "$S" sewr pending
	T=$(printf '%s' "$REPLY" | jq -r '.result[1] | select(.own) | .token // empty')
	[ -z "$T" ] || call "$S" sewr rollback "{\"token\":\"$T\"}"
	call "$S" uci revert '{"config":"system"}'
	call "$S" uci revert '{"config":"dhcp"}'
	$ROUTER_SH "uci -q delete dhcp.sewrhisttest; for s in \$(uci -X show dhcp | sed -n 's/^dhcp\.\(cfg[0-9a-f]*\)\.name=.sewr-hist-[a-z0-9-]*.\$/\1/p'); do uci delete dhcp.\$s; done; uci commit dhcp
		uci -q revert system
		uci set system.@system[0].hostname='$ORIG'; uci commit system
		chmod 700 $D 2>/dev/null; [ -d /var/run/rpcd/sewr-history ] || rm -f /var/run/rpcd/sewr-history
		mkdir -p /tmp/sewr-history-test-done && mv $D /tmp/sewr-history-test-done/run-$$ 2>/dev/null
		[ ! -e $DRIFT ] || mv $DRIFT /tmp/sewr-history-test-done/run-$$-drift
		[ ! -d $CONFIGS ] || { cp -p $CONFIGS/* /etc/config/; rm -rf $CONFIGS; }
		[ ! -e $ASIDE ] || mv $ASIDE $D; [ ! -e $DRIFT_ASIDE ] || mv $DRIFT_ASIDE $DRIFT" || true
	call "$S" session destroy
	[ "${1:-}" = done ] || { echo "stopped early; the history put back" >&2; exit 130; }
}
trap 'st=$?; [ $st -eq 0 ] || restore' EXIT
trap restore INT TERM HUP

echo "== the ACL: private-sewr-secret-history's read"
call "$V" sewr history; check 'a viewer (read sewr*) may not read it' '.error.code == -32002'
call "$X" sewr history; check 'read sewr* and private-sewr-secret*: empty' '.result[0] == 0 and .result[1].records == [] and .result[1].keep == {records: 20, bytes: 65536}'
call "$X" sewr apply '{"timeout":60}'; check '... and may not apply' '.error.code == -32002'

echo "== a config's views come from one text (history-views.uc on the router)"
$ROUTER_SH "mkdir -p /tmp/.uci; cat > /tmp/sewr-history-views.uc" < "$(dirname "$0")/history-views.uc"
OUT=$($ROUTER_SH "ucode /tmp/sewr-history-views.uc" 2>&1 || true)
printf '%s\n' "$OUT" | grep -v '^all passed$' | sed 's/^/  /'
expect 'views: all passed' '[ "$(printf "%s\n" "$OUT" | tail -n 1)" = "all passed" ]'

echo "== an apply confirmed through sewr is recorded"
hostname_set "$S" "${P}a"
apply "$S" terminal
expect 'nothing recorded before the confirm' '[ "$(count)" = 0 ]'
confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
call "$S" sewr history
check 'one record: login, client, the host name old and new' "(.result[1].records | length) == 1 and (.result[1].records[0] | .login == \"limited\" and .client == \"terminal\" and (.id | test(\"^00000001-$T\$\")) and (.time | type) == \"number\" and .changes == [{config: \"system\", section: .changes[0].section, type: \"system\", anonymous: true, op: \"changed\", options: {hostname: [\"$ORIG\", \"${P}a\"]}, after: .changes[0].after}] and .changes[0].after.hostname == \"${P}a\" and (.changes[0].section | test(\"^cfg[0-9a-f]{6}\$\")))"
SIZE=$($ROUTER_SH "wc -c < $D/00000001-$T.json" | tr -d ' ')
echo "     a host name change takes $SIZE bytes"
expect 'the record is 0600 in a 0700 directory, only root'"'"'s' '[ "$($ROUTER_SH "ls -ld /etc/sewr $D $D/00000001-$T.json" | awk "{ print \$1, \$3 }" | tr "\n" " ")" = "drwx------ root drwx------ root -rw------- root " ]'
expect 'what was kept until the confirm is gone' '! $ROUTER_SH "test -e /var/run/rpcd/sewr-history/pending.json"'
call "$S" sewr confirm "{\"token\":\"$T\"}"; check 'a confirm again answers how it ended' '.result[1].ended == "confirmed"'
expect '... and records nothing more' '[ "$(count)" = 1 ]'

echo "== rolled back: not recorded"
hostname_set "$S" "${P}b"
apply "$S" web
sleep 1
call "$S" sewr rollback "{\"token\":\"$T\"}"; check 'rolled back' '.result[1].ended == "rolled-back"'
expect 'not recorded' '[ "$(count)" = 1 ]'
call "$S" uci revert '{"config":"system"}'

echo "== confirmed with a plain uci confirm (as LuCI does): not recorded"
hostname_set "$S" "${P}c"
apply "$S" web
sleep 4
$ROUTER_SH "ubus call uci confirm '{\"ubus_rpc_session\":\"$S\"}'"
call "$S" sewr pending; check 'nothing waits' '.result[1].pending == false'
expect 'not recorded' '[ "$(count)" = 1 ]'
call "$S" uci get '{"config":"system","section":"@system[0]","option":"hostname"}'; check 'it was kept, though' ".result[1].value == \"${P}c\""

echo "== another session confirms it: recorded, as the applying login's"
R=$(login root)
hostname_set "$S" "${P}d"
apply "$S"
confirm "$R"; check 'root confirms limited'"'"'s apply' '.result[1].confirmed == true'
call "$S" sewr history
check 'recorded, the login the applying one, no client' "(.result[1].records | length) == 2 and .result[1].records[0].login == \"limited\" and .result[1].records[0].client == null and .result[1].records[0].changes[0].options.hostname == [\"${P}c\", \"${P}d\"]"

echo "== a client name that isn't one: recorded as null, never refused"
hostname_set "$S" "${P}e"
apply "$S" 'Not A Name'
check 'applied' '.result[1].token | test("^[0-9a-f]{32}$")'
confirm "$S"
call "$S" sewr history; check 'client null' '.result[1].records[0].client == null and (.result[1].records | length) == 3'

echo "== an anonymous section added, one changed: by the names the committed config gives them"
call "$S" uci add '{"config":"dhcp","type":"host","values":{"name":"sewr-hist-test","mac":"00:00:5e:00:53:01","ip":"192.168.1.201"}}'
apply "$S" web; confirm "$S"
NAME=$($ROUTER_SH "uci -X show dhcp" | sed -n 's/^dhcp\.\(cfg[0-9a-f]*\)\.name=.sewr-hist-test.$/\1/p')
call "$S" sewr history
check "added: $NAME, its options [null, value]" ".result[1].records[0].changes == [{config: \"dhcp\", section: \"$NAME\", type: \"host\", anonymous: true, op: \"added\", options: {name: [null, \"sewr-hist-test\"], mac: [null, \"00:00:5e:00:53:01\"], ip: [null, \"192.168.1.201\"]}}]"
call "$S" uci set "{\"config\":\"dhcp\",\"section\":\"$NAME\",\"values\":{\"ip\":\"192.168.1.202\"}}"
apply "$S" web; confirm "$S"
call "$S" sewr history
check "changed: $NAME, with every option it has now" ".result[1].records[0].changes == [{config: \"dhcp\", section: \"$NAME\", type: \"host\", anonymous: true, op: \"changed\", options: {ip: [\"192.168.1.201\", \"192.168.1.202\"]}, after: {name: \"sewr-hist-test\", mac: \"00:00:5e:00:53:01\", ip: \"192.168.1.202\"}}]"
call "$S" uci delete "{\"config\":\"dhcp\",\"section\":\"$NAME\"}"
apply "$S" web; confirm "$S"
call "$S" sewr history
check "removed: by its old name, every option it had [value, null]" ".result[1].records[0].changes == [{config: \"dhcp\", section: \"$NAME\", type: \"host\", anonymous: true, op: \"removed\", options: {name: [\"sewr-hist-test\", null], mac: [\"00:00:5e:00:53:01\", null], ip: [\"192.168.1.202\", null]}}]"
expect 'six records' '[ "$(count)" = 6 ]'

echo "== rpcd restarted while an apply waits: rpcd forgets it, it's never confirmed, nor recorded"
hostname_set "$S" "${P}f"
apply "$S" web
$ROUTER_SH "/etc/init.d/rpcd restart" >/dev/null 2>&1
sleep 3
S=$(login limited)
call "$S" sewr pending; check 'nothing waits after the restart' '.result[1].pending == false'
call "$S" sewr confirm "{\"token\":\"$T\"}"; check 'its confirm finds nothing' '.result[0] == 5 or .result[1].ended != "confirmed"'
expect 'not recorded' '[ "$(count)" = 6 ]'
hostname_set "$S" "${P}g"
apply "$S" web; confirm "$S"
call "$S" sewr history; check 'the next apply recorded alone, from the host name rpcd left' "(.result[1].records | length) == 7 and .result[1].records[0].changes[0].options.hostname == [\"${P}f\", \"${P}g\"]"

echo "== the history can't be written (its directory not only root's): the confirm still answers, nothing recorded, logged"
$ROUTER_SH "chmod 755 $D"
hostname_set "$S" "${P}h"
apply "$S" web; check 'applied' '.result[1].token | test("^[0-9a-f]{32}$")'
confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
expect 'not recorded' '[ "$(count)" = 7 ]'
expect 'logged' '$ROUTER_SH "logread | tail -n 20 | grep -q \"sewr: history: $D isn.t a directory only root may use\""'
$ROUTER_SH "chmod 700 $D"

echo "== the apply's state can't be kept until the confirm: the apply and the confirm still answer, nothing recorded"
$ROUTER_SH "rm -rf /var/run/rpcd/sewr-history && touch /var/run/rpcd/sewr-history"
hostname_set "$S" "${P}i"
apply "$S" web; check 'applied' '.result[1].token | test("^[0-9a-f]{32}$")'
confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
expect 'not recorded' '[ "$(count)" = 7 ]'
$ROUTER_SH "rm -f /var/run/rpcd/sewr-history"

echo "== rpcd applied other changes than were read while applying (its copies of the delta files differ): not recorded"
hostname_set "$S" "${P}k"
apply "$S" web
$ROUTER_SH "echo \"system.@system[0].description='sewr-hist-test'\" >> /var/run/rpcd/snapshot-delta/system"
confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
expect 'not recorded' '[ "$(count)" = 7 ]'
expect 'logged' '$ROUTER_SH "logread | tail -n 20 | grep -q \"sewr: history: what rpcd applied isn.t what was read\""'

echo "== rpcd applied onto another config than was read while applying (its copy of the file it rolls back to differs): not recorded"
hostname_set "$S" "${P}m"
apply "$S" web
expect 'rpcd keeps the base it rolls back to' '$ROUTER_SH "test -f /var/run/rpcd/snapshot-files/system"'
$ROUTER_SH "echo '# committed by something else' >> /var/run/rpcd/snapshot-files/system"
confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
expect 'not recorded' '[ "$(count)" = 7 ]'
expect 'logged' '$ROUTER_SH "logread | tail -n 20 | grep -q \"sewr: history: what rpcd applied onto isn.t what was read\""'

echo "== a temporary file left by a write cut short goes; a record that can't be parsed lists as unreadable"
$ROUTER_SH "printf x > $D/.00000099-$(printf '%032d' 9).json.sewr; printf '{ not json' > $D/00000008-$(printf '%032d' 8).json"
hostname_set "$S" "${P}j"
apply "$S" web; confirm "$S"
expect 'the leftover is gone' '! $ROUTER_SH "test -e $D/.00000099-$(printf "%032d" 9).json.sewr"'
call "$S" sewr history
check 'the newest is 00000009 (after the unreadable one), the unreadable one listed as such' "(.result[1].records[0].id | startswith(\"00000009-\")) and .result[1].records[1] == {id: \"00000008-$(printf '%032d' 8)\", error: \"unreadable\"}"

echo "== 25 applies recorded (and the unreadable record): the last 20 kept, at most 64 KiB"
i=0
while [ $i -lt 17 ]; do
	i=$((i + 1))
	hostname_set "$S" "${P}n$i"
	apply "$S" terminal; confirm "$S" >/dev/null 2>&1
done
call "$S" sewr history
check '20 records, newest first, the oldest gone' "(.result[1].records | length) == 20 and (.result[1].records[0].id | startswith(\"00000026-\")) and (.result[1].records[-1].id | startswith(\"00000007-\")) and .result[1].records[0].changes[0].options.hostname[1] == \"${P}n17\""
BYTES=$($ROUTER_SH "cat $D/*.json | wc -c" | tr -d ' ')
echo "     20 records take $BYTES bytes ($($ROUTER_SH "du -sk $D" | cut -f1) KiB on disk)"
expect 'under 64 KiB' '[ "$BYTES" -le 65536 ]'
expect 'only the records in the directory' '[ "$($ROUTER_SH "ls -A $D | wc -l" | tr -d " ")" = 20 ]'

echo "== the apply's state in RAM: only root's while it waits, dropped once it ended unrecorded"
PEND=/var/run/rpcd/sewr-history/pending.json
hostname_set "$S" "${P}r1"
apply "$S" web
expect 'kept while it waits, 0600 in a 0700 directory' '[ "$($ROUTER_SH "ls -ld /var/run/rpcd/sewr-history $PEND" | awk "{ print \$1, \$3 }" | tr "\n" " ")" = "drwx------ root -rw------- root " ]'
sleep 1
call "$S" sewr rollback "{\"token\":\"$T\"}"
expect 'dropped once rolled back' '! $ROUTER_SH "test -e $PEND"'
call "$S" uci revert '{"config":"system"}'
hostname_set "$S" "${P}r2"
apply "$S" web
sleep 4
$ROUTER_SH "ubus call uci confirm '{\"ubus_rpc_session\":\"$S\"}'"
call "$S" sewr pending
expect 'dropped once a plain uci confirm ended it (the next call finds nothing waits)' '! $ROUTER_SH "test -e $PEND"'

echo "== the apply's state broken while it waits: the confirm answers, nothing recorded, logged"
N=$(newest)
hostname_set "$S" "${P}r3"
apply "$S" web
$ROUTER_SH "printf '{ broken' > $PEND"
confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
expect 'not recorded' '[ "$(newest)" = "$N" ]'
expect 'logged' '$ROUTER_SH "logread | tail -n 20 | grep -q \"sewr: history: the apply.s state can.t be read\""'

echo "== uncommitted uci command line changes to a config the apply changes: not recorded (its view can't be had), logged"
$ROUTER_SH "uci set system.@system[0].description=sewr-hist-cli"
hostname_set "$S" "${P}r4"
apply "$S" web; check 'applied' '.result[1].token | test("^[0-9a-f]{32}$")'
confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
expect 'not recorded' '[ "$(newest)" = "$N" ]'
expect 'logged' '$ROUTER_SH "logread | tail -n 20 | grep -q \"sewr: history: .*/tmp/.uci/system has changes\""'
$ROUTER_SH "uci revert system"

echo "== an anonymous host before others removed, a later one changed, one added: named as the committed config names them"
$ROUTER_SH "uci add dhcp host >/dev/null; uci set dhcp.@host[-1].name=sewr-hist-x1; uci add dhcp host >/dev/null; uci set dhcp.@host[-1].name=sewr-hist-x2; uci commit dhcp"
X1=$(host_named sewr-hist-x1); X2=$(host_named sewr-hist-x2)
call "$S" uci delete "{\"config\":\"dhcp\",\"section\":\"$X1\"}"
call "$S" uci set "{\"config\":\"dhcp\",\"section\":\"$X2\",\"values\":{\"ip\":\"192.168.1.232\"}}"
call "$S" uci add '{"config":"dhcp","type":"host","values":{"name":"sewr-hist-x3"}}'
apply "$S" web; confirm "$S"
Y2=$(host_named sewr-hist-x2); Y3=$(host_named sewr-hist-x3)
expect "x2 renamed by the removal before it ($X2 → $Y2)" '[ -n "$Y2" ] && [ "$Y2" != "$X2" ]'
call "$S" sewr history
check 'the record: x2 changed and x3 added by their names now, x1 removed by its old one' "(.result[1].records[0].changes | sort_by(.op)) == [
	{config: \"dhcp\", section: \"$Y3\", type: \"host\", anonymous: true, op: \"added\", options: {name: [null, \"sewr-hist-x3\"]}},
	{config: \"dhcp\", section: \"$Y2\", type: \"host\", anonymous: true, op: \"changed\", options: {ip: [null, \"192.168.1.232\"]}, after: {name: \"sewr-hist-x2\", ip: \"192.168.1.232\"}},
	{config: \"dhcp\", section: \"$X1\", type: \"host\", anonymous: true, op: \"removed\", options: {name: [\"sewr-hist-x1\", null]}}]"

echo "== the config committed outside sewr while the apply waited: its sections can't be named for certain, so it isn't recorded"
$ROUTER_SH "uci set dhcp.sewrhisttest=host; uci set dhcp.sewrhisttest.name=sewr-hist-named; uci commit dhcp"
N=$(newest)
call "$S" uci set '{"config":"dhcp","section":"sewrhisttest","values":{"ip":"192.168.1.233"}}'
apply "$S" web
$ROUTER_SH "uci set dhcp.sewrhisttest.mac=00:00:5e:00:53:0b; uci commit dhcp"
confirm "$S"; check 'confirmed' '.result[1].confirmed == true'
expect 'not recorded' '[ "$(newest)" = "$N" ]'
expect 'logged' '$ROUTER_SH "logread | tail -n 20 | grep -q \"sewr: history: dhcp isn.t as the apply staged it\""'

echo "== a change too big to keep (over 16 KiB): who, when and the configs, not the changes"
BIG=$(head -c 17000 /dev/zero | tr '\0' a)
call "$S" uci set "{\"config\":\"dhcp\",\"section\":\"sewrhisttest\",\"values\":{\"x_note\":\"$BIG\"}}" 2>/dev/null
apply "$S" web; confirm "$S" 2>/dev/null
call "$S" sewr history 2>/dev/null
check 'too_big: no changes, the config' '.result[1].records[0] | .too_big == true and .changes == [] and .configs == ["dhcp"] and .login == "limited" and .client == "web"'

echo "== big records: fewer than 20 kept, at most 64 KiB of them"
i=0
while [ $i -lt 6 ]; do
	i=$((i + 1))
	V=$(head -c 7000 /dev/zero | tr '\0' "$i")
	call "$S" uci set "{\"config\":\"dhcp\",\"section\":\"sewrhisttest\",\"values\":{\"x_note\":\"$V\"}}" 2>/dev/null
	apply "$S" web 2>/dev/null; confirm "$S" 2>/dev/null
done
BYTES=$($ROUTER_SH "cat $D/*.json | wc -c" | tr -d ' ')
echo "     $(count) records take $BYTES bytes"
expect 'at most 64 KiB, fewer than 20 records' '[ "$BYTES" -le 65536 ] && [ "$(count)" -lt 20 ]'
call "$S" sewr history 2>/dev/null
check 'the newest is the last big one' '.result[1].records[0].changes[0].options.x_note[1] | startswith("666")'

echo "== more files than kept (a removal that failed): the newest 20 listed"
$ROUTER_SH "f=\$(ls $D | tail -n 1); i=70; while [ \$i -lt 95 ]; do cp $D/\$f $D/000000\$i-\$(printf '%032d' \$i).json; i=\$((i + 1)); done"
call "$S" sewr history 2>/dev/null
check '20 listed, the newest first' '(.result[1].records | length) == 20 and (.result[1].records[0].id | startswith("00000094-"))'

if [ "$SLOW" = --slow ]; then
	echo "== timed out: not recorded (about 35 s)"
	hostname_set "$S" "${P}t"
	N=$(newest)
	call "$S" sewr apply '{"timeout":30,"client":"web"}'
	sleep 35
	call "$S" sewr pending; check 'nothing waits' '.result[1].pending == false and .result[1].last.result == "timed-out"'
	expect 'not recorded' '[ "$(newest)" = "$N" ]'
	expect 'its state in RAM dropped' '! $ROUTER_SH "test -e $PEND"'
	call "$S" uci revert '{"config":"system"}'
fi

restore done
echo
[ "$fails" -eq 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
