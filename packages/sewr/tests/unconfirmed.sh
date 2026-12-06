#!/bin/sh
# Checks the notice of an apply left unconfirmed by a restart
# (docs/external-tools.md, C; api/ubus/procedures.md, Apply): the note
# the sewr plugin writes in /etc/sewr/unconfirmed once rpcd has taken an
# apply through sewr and the apply has been answered (its fields and
# modes, no config text); none when rpcd's snapshot isn't the apply's (a
# plain uci apply, or a confirm and another apply, between rpcd's commit
# and the plugin's callback), when the directory can't be used, or
# without the uloop module; one for an apply whose call timed out, once
# the next call takes it in (and a note of one that ended first, nothing
# waiting or another apply waiting, goes at that call). Each ending removes it: sewr confirm and
# rollback, a plain uci confirm and rollback, another apply after a
# confirm (the new note stays, watched), and with --slow rpcd's timer
# and rpcd's quirk (a plain uci apply during the window: removed at the
# deadline). After each outcome of the watch's job (nothing waits, ours
# waits, another waits, no answer, a throw) a sewr confirm answers at
# once; a removal that fails is logged and the watch stops. The timer's
# callback throwing while a user's apply is mid-job, or the job
# throwing, leaves that apply's reply and the queue's order as they
# were; the note's code throwing leaves apply answering { token,
# remaining, holdoff, boot_id } and confirm working. When the plugin
# loads: a note of another boot becomes the notice (cause reboot, with
# the configs changed since), one whose token is in the history goes, an
# empty, cut short, other-format, linked or too big one goes with no
# notice and every sewr object still loads; an rpcd reload with the
# apply still waiting gives cause rpcd_restart, one after a LuCI-style
# confirm in the gap none; kill -9 of rpcd with a stand-in boot id gives
# cause reboot. sewr notices: the part for a sewr-settings reader without
# who applied, with it for the `secrets` login, for a login with only an
# app package's read group, absent for `noaccess`; a notice older than 30
# days is null; a reboot's apply within this boot's uptime (a clock not
# yet set by NTP) has no applied_age; boot_id. rpcd's open descriptors
# stay flat over 150 applies and their ticks. sysupgrade -b leaves the directory out; a
# sewr-backup restore (stand-ins for sysupgrade and reboot) clears it.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/unconfirmed.sh URL [--slow]
#
#   URL     e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#   --slow  also wait out two rollback timeouts (about 80 s more)
#
# It applies changes (the system host name, put back at the end),
# reloads rpcd several times and restarts it twice (kill -9; sessions
# go), stops rpcd for up to 12 s at a time, runs copies of the plugin
# outside rpcd (in /tmp/sewr-unconfirmed-test), adds a login of its own
# for a while (removed at the end), adds a line to /etc/sysupgrade.conf
# for one backup (put back), and moves the router's /etc/sewr/unconfirmed
# and its history aside while it runs (put back at the end): the dev
# container or a test router only, never a router in use. ROUTER_SH (a shell command on the
# router) is needed. Needs curl and jq, and the `limited`, `viewer`,
# `secrets` and `noaccess` logins plugin.sh describes (dev.sh up adds
# them); the root password in PASSWORD, empty by default.

set -eu
BASE=${1:?usage: $0 URL [--slow]}
URL=$BASE/ubus
SLOW=${2:-}
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
: "${ROUTER_SH:?a shell command on the router, e.g. podman exec -i sewr-dev sh -c}"
HERE=$(cd "$(dirname "$0")" && pwd)
D=/etc/sewr/unconfirmed
ASIDE=/tmp/sewr-unconfirmed-test-aside
T=/tmp/sewr-unconfirmed-test
PLUGIN=/usr/share/rpcd/ucode/sewr
MODS=/usr/share/ucode/sewr
SNAP=/var/run/rpcd/snapshot-files
HIST=/etc/sewr/history
OTHER_BOOT=00000000-1111-2222-3333-444444444444
TESTLOGIN=sewr-unconfirmed-test
P=sewr-unc-$$- # host names unique to this run
fails=0
LOCAL=$(mktemp -d)

call() {
	args=${4:-}
	[ -n "$args" ] || args='{}'
	REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
		curl -s "$URL" -H 'Content-Type: application/json' --data-binary @-)
	printf '  %-26s %s\n' "$2.$3" "$(printf '%s' "$REPLY" | tr '\n' ' ' | cut -c1-140)" >&2
}

check() {
	if printf '%s' "$REPLY" | jq -e "$2" >/dev/null 2>&1; then
		echo "ok   $1"
	else
		echo "FAIL $1: $(printf '%s' "$REPLY" | cut -c1-600)"
		fails=$((fails + 1))
	fi
}

expect() {
	if eval "$2"; then echo "ok   $1"; else echo "FAIL $1${3:+: $3}"; fails=$((fails + 1)); fi
}

on() { $ROUTER_SH "$1"; }

login() {
	call $ANON session login "$(jq -nc --arg u "$1" --arg p "$PASSWORD" '{username: $u, password: $p}')"
	printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session // "null"'
}
logins() {
	S=$(login limited); V=$(login viewer); X=$(login secrets); N=$(login noaccess); A=$(login $TESTLOGIN); R=$(login root)
	for s in "$S" "$V" "$X" "$N" "$A" "$R"; do
		[ "$s" != null ] || { echo "can't log in as limited, viewer, secrets, noaccess, $TESTLOGIN and root, see plugin.sh" >&2; exit 1; }
	done
}

case $(on 'ubus call system board' | jq -r .board_name) in
	sewr-dev-container) ;;
	*) echo 'ABORT: not the dev container (system board)' >&2; exit 2 ;;
esac

ORIG=$(on 'uci get system.@system[0].hostname')
BOOT=$(on 'cat /proc/sys/kernel/random/boot_id')

# the router's own directory, and its history (applies confirmed here
# are recorded), aside while this runs, put back at the end; a login with
# only an app package's read group (and sewr's, for notices)
on "[ ! -e $ASIDE ] || { echo '$ASIDE is there: a run that was stopped? move it back to $D and $HIST first' >&2; exit 1; }
	mkdir -p $ASIDE; [ ! -e $D ] && [ ! -L $D ] || mv $D $ASIDE/unconfirmed
	[ ! -e $HIST ] && [ ! -L $HIST ] || mv $HIST $ASIDE/history
	rm -rf $T; mkdir -p -m 700 $T
	uci -q delete rpcd.sewr_unconfirmed_test; uci set rpcd.sewr_unconfirmed_test=login
	uci set rpcd.sewr_unconfirmed_test.username=$TESTLOGIN; uci set rpcd.sewr_unconfirmed_test.password='\$p\$root'
	uci add_list rpcd.sewr_unconfirmed_test.read=sewr; uci add_list rpcd.sewr_unconfirmed_test.read=ddns-sewr; uci commit rpcd"
restore() {
	trap - EXIT INT TERM HUP
	on "kill -CONT \$(pidof rpcd) 2>/dev/null
		[ ! -f $T/sysupgrade.conf ] || cp $T/sysupgrade.conf /etc/sysupgrade.conf
		uci -q delete rpcd.sewr_unconfirmed_test; uci commit rpcd" || true
	S2=$(login limited)
	call "$S2" sewr pending
	TK=$(printf '%s' "$REPLY" | jq -r '.result[1] | select(.own) | .token // empty')
	[ -z "$TK" ] || call "$S2" sewr rollback "{\"token\":\"$TK\"}"
	on "ubus call uci rollback '{\"ubus_rpc_session\":\"$S2\"}' >/dev/null 2>&1
		for s in $S2 ${R:-x}; do ubus call uci revert '{\"ubus_rpc_session\":\"'\$s'\",\"config\":\"system\"}' >/dev/null 2>&1; done
		uci -q revert system
		if [ \"\$(uci get system.@system[0].hostname)\" != '$ORIG' ]; then uci set system.@system[0].hostname='$ORIG'; uci commit system; reload_config; fi
		rm -rf $D $T $HIST
		[ ! -e $ASIDE/unconfirmed ] || mv $ASIDE/unconfirmed $D
		[ ! -e $ASIDE/history ] || mv $ASIDE/history $HIST; rmdir $ASIDE
		/etc/init.d/rpcd reload" >/dev/null 2>&1 || true
	rm -rf "$LOCAL"
	[ "${1:-}" = done ] || { echo "stopped early; $D put back" >&2; exit 130; }
}
trap 'st=$?; [ $st -eq 0 ] || restore' EXIT
trap restore INT TERM HUP

# the system log's lines since this run's start with TEXT in them
MARK=unconfirmed.sh-$$-$(date +%s)
on "logger -t sewr-test $MARK"
logged() { on "logread | sed -n '/$MARK/,\$p' | grep -c -F '$1'" || :; }

logins

# what the plugin copies run: the driver, sequence.uc; the copies of the
# plugin, noted as rpcd's own would (IN_RPCD) and with a _state method
# (the watch), made by setup.sh below on the router; and the scripts the
# driver's sh steps run
on "cat > $T/run.uc" < "$HERE/unconfirmed-run.uc"
on "cat > $T/sequence.uc" < "$HERE/sequence.uc"
{
	printf 'T=%s\nPLUGIN=%s\nMODS=%s\nS=%s\nR=%s\nANON=%s\nSNAP=%s\n' "$T" "$PLUGIN" "$MODS" "$S" "$R" "$ANON" "$SNAP"
	cat <<'EOF'
set -e
sed -e 's|^const IN_RPCD = (() => {$|const IN_RPCD = true; const IN_RPCD_REAL = (() => {|' \
	-e 's/^const methods = {$/&\n\t_state: { args: { ubus_rpc_session: "" }, call: () => ({ watch: watch?.token ?? null, queued: watch_queued }) },/' \
	$PLUGIN > $T/base.uc
grep -q '^const IN_RPCD = true;' $T/base.uc && grep -q '_state:' $T/base.uc
# throwing: in the identity's try, the note (after the reply), the
# watch's job (under guard), the timer's tick (in its try)
sed '/^function unconfirmed_identity/,/^}/ s/^\ttry {$/&\n\t\tdie("test: identity throws");/' $T/base.uc > $T/identity-throws.uc
sed '/^function unconfirmed_note(/,/^}/ s/^\tif (!IN_RPCD)$/\tdie("test: note throws");\n&/' $T/base.uc > $T/note-throws.uc
sed '/^function unconfirmed_check(/,/^}/ s/^\tconst w = watch;$/\tdie("test: check throws");\n&/' $T/base.uc > $T/check-throws.uc
sed '/^function unconfirmed_tick(/,/^}/ s/^\ttry {$/&\n\t\tdie("test: tick throws");/' $T/base.uc > $T/tick-throws.uc
# no uloop module, as the note sees it
sed "s/require('uloop')/require('uloop_hidden_by_the_test')/" $T/base.uc > $T/nouloop.uc
# the module's write() throws; its removal fails
mkdir -p $T/mods/sewr $T/nounlink/sewr
cp $MODS/*.uc $T/mods/sewr/; cp $MODS/*.uc $T/nounlink/sewr/
sed -i 's/^function write(m) {$/&\n\tdie("test: write throws");/' $T/mods/sewr/unconfirmed.uc
sed -i 's/^\tif (unlink(MARKER) || !lstat(MARKER))$/\tif (false)/' $T/nounlink/sewr/unconfirmed.uc
grep -q 'test: write throws' $T/mods/sewr/unconfirmed.uc && grep -q '^.if (false)$' $T/nounlink/sewr/unconfirmed.uc
sed "s|^const MODULES = '/usr/share/ucode/sewr';|const MODULES = '$T/mods/sewr';|" $T/base.uc > $T/write-throws.uc
sed "s|^const MODULES = '/usr/share/ucode/sewr';|const MODULES = '$T/nounlink/sewr';|" $T/base.uc > $T/nounlink.uc
# busybox's fsync not there
sed "s|^const FSYNC = '/bin/fsync';\$|const FSYNC = '/bin/fsync-sewr-missing';|" $T/base.uc > $T/nofsync.uc
grep -q 'fsync-sewr-missing' $T/nofsync.uc
# a pause right before the uci apply callback reads the identity:
# whatever $T/pause.sh does then
sed "s|^\(\t*\)const ident = status ? null : unconfirmed_identity(d);\$|\1system('sh $T/pause.sh');\n&|" $T/base.uc > $T/pause.uc
: > $T/pause.sh
# rpcd stopped for $2 s right before the apply's uci apply (the call
# times out after 10 s; rpcd carries it out once it runs again)
stall() {
	sed "s|call('uci', 'apply', { ubus_rpc_session: sid,|system('sh $T/stop.sh $2') \|\| &|" $1
}
printf '%s\n' 'kill -STOP $(pidof rpcd); (sleep $1; kill -CONT $(pidof rpcd)) >/dev/null 2>&1 &' > $T/stop.sh
stall $T/base.uc 12 > $T/stall.uc
# a watch from the start, of an apply that isn't there (ticks while the
# user's apply is mid-job), with rpcd stopped 3 s in that apply
fake() {
	sed 's/^return objects;$/watch = { token: "ffffffffffffffffffffffffffffffff", ino: -1, deltas: {}, until: mono() + 60 }; watch_timer = sewr("common").repeat(1000, unconfirmed_tick, "test"); watch_timer();\n&/' $1
}
fake $T/tick-throws.uc > $T/x.uc; stall $T/x.uc 3 > $T/fake-tick-throws.uc
fake $T/check-throws.uc > $T/x.uc; stall $T/x.uc 3 > $T/fake-check-throws.uc
# a watch that ends 5 s after an apply of 30 s (WATCH_MARGIN -25): seen
# by the tick, or (the tick's own check taken out) by the job; and the
# job or the tick throwing in such a watch
early() { sed 's/^const WATCH_MARGIN = 35;$/const WATCH_MARGIN = -25;/' $1; }
early $T/base.uc > $T/until-tick.uc
early $T/base.uc | sed '/^function unconfirmed_tick(/,/^}/ s/^\t\tif (mono() > w.until) {$/\t\tif (false) {/' > $T/until-check.uc
early $T/check-throws.uc > $T/until-check-throws.uc
early $T/tick-throws.uc > $T/until-tick-throws.uc
grep -q 'WATCH_MARGIN = -25' $T/until-tick.uc && grep -q '^\t\tif (false) {$' $T/until-check.uc
# the job throwing in such a watch, with a call that holds the queue 12 s
# (_hold) and QUEUE_MAX 3: a job queued behind that call is dropped unrun
sed -e 's/^const QUEUE_MAX = 25;$/const QUEUE_MAX = 3;/' \
	-e 's/^const methods = {$/&\n\t_hold: { args: { ubus_rpc_session: "" }, call: req => serial(req, reply => require("uloop").timer(12000, () => reply({ held: true }))) },/' \
	$T/until-check-throws.uc > $T/hold-expire.uc
grep -q '^const QUEUE_MAX = 3;$' $T/hold-expire.uc && grep -q '_hold:' $T/hold-expire.uc
for f in identity-throws note-throws check-throws tick-throws nouloop pause stall fake-tick-throws fake-check-throws until-tick until-check until-check-throws until-tick-throws hold-expire nofsync; do
	! cmp -s $T/base.uc $T/$f.uc || { echo "the copy $f.uc didn't change" >&2; exit 1; }
done
grep -q "stop.sh 3" $T/fake-tick-throws.uc && grep -q 'watch_timer();$' $T/fake-check-throws.uc && grep -q 'pause.sh' $T/pause.uc
# the driver's sh steps: a plain uci confirm of S's apply (LuCI's); then
# also R's apply with rollback; the snapshot directory's inode
printf '%s\n' "ubus call uci confirm '{\"ubus_rpc_session\":\"$S\"}' >/dev/null 2>&1" > $T/confirm.sh
printf '%s\n' "sh $T/confirm.sh" "ubus call uci apply '{\"ubus_rpc_session\":\"$R\",\"rollback\":true,\"timeout\":60}'" > $T/other.sh
printf '%s\n' "ls -di $SNAP | cut -d' ' -f1 > $T/ino\$1" > $T/ino.sh
printf '%s\n' "[ ! -e /etc/sewr/unconfirmed/pending.json ] || touch $T/had\$1" > $T/had.sh
EOF
} | on "cat > $T/setup.sh"
on "sh $T/setup.sh" || { echo "ABORT: the plugin copies couldn't be made" >&2; exit 1; }

# run COPY STEPS: the driver's output lines in OUT
run() {
	printf '%s' "$2" | on "cat > $T/steps.json"
	OUT=$(on "ucode $T/run.uc $T/$1 $S \"\$(cat $T/steps.json)\" 2>&1" || :)
	printf '%s\n' "$OUT" | cut -c1-160 | sed "s/^/  ${1%.uc}: /" >&2
}
# line NAME: the reply of the call NAME in OUT (REPLY); nth N: the Nth line
line() { REPLY=$(printf '%s\n' "$OUT" | grep '^{' | jq -c "select(.name == \"$1\")" 2>/dev/null | head -n 1); }
state() { REPLY=$(printf '%s\n' "$OUT" | grep '^{ *"state"' | sed -n "${1}p"); }
# the calls' names in the order they replied
order() { printf '%s\n' "$OUT" | grep '^{' | jq -r 'select(.name) | .name' | tr '\n' ' '; }

host() { call "$1" uci set "{\"config\":\"system\",\"section\":\"@system[0]\",\"values\":{\"hostname\":\"$P$2\"}}"; }
# apply [TIMEOUT]: S's staged changes; TK: the token
apply() {
	call "$S" sewr apply "{\"timeout\":${1:-90},\"client\":\"terminal\"}"
	TK=$(printf '%s' "$REPLY" | jq -r '.result[1].token // empty')
}
marker() { on "cat $D/pending.json 2>/dev/null" || :; }
# gone SECS: the note is gone within SECS (polled every 0.2 s)
gone() { on "i=0; while [ -e $D/pending.json ] && [ \$i -lt $1 ]; do sleep 1; i=\$((i + 1)); done; [ ! -e $D/pending.json ]"; }
no_marker() { on "[ ! -e $D/pending.json ]"; }
# notice_token: notice.json's token on the router
notice_token() { on "jsonfilter -i $D/notice.json -e @.token" 2>/dev/null || :; }
# ino: the inode of rpcd's snapshot directory
ino() { on "ls -di $SNAP" | cut -d' ' -f1; }
has_marker() { on "i=0; while [ ! -e $D/pending.json ] && [ \$i -lt 2 ]; do sleep 1; i=\$((i + 1)); done; [ -e $D/pending.json ]"; }
rpcd_ubus() { on "ubus -S call uci $1 '$2'" >/dev/null 2>&1 || :; }
objects() { on "ubus list" | grep -c -x -e sewr -e 'sewr-[a-z]*' || :; }
reload() {
	on "/etc/init.d/rpcd reload; sleep 1; i=0; until ubus list sewr >/dev/null 2>&1 || [ \$i -ge 10 ]; do sleep 1; i=\$((i + 1)); done"
}
notice() { call "$1" sewr notices; }
NOTICE='.result[1].unconfirmed_apply'
OBJECTS=$(objects)

echo "== the note, written once apply has answered"
host "$S" a1; apply
check 'apply: token, remaining, holdoff and boot_id, this boot'"'"'s' ".result[0] == 0 and (.result[1] | keys) == [\"boot_id\",\"holdoff\",\"remaining\",\"token\"] and .result[1].boot_id == \"$BOOT\""
expect 'the note is there' has_marker
M=$(marker)
NOW=$(on 'date +%s')
INO=$(ino)
SUMS=$(on "sha256sum /var/run/rpcd/snapshot-delta/system /etc/config/system" | awk '{ print $1 }' | tr '\n' ' ')
REPLY=$M
check 'its fields: format, token, boot, when, the snapshot'"'"'s inode, login, client' ".format == 1 and .token == \"$TK\" and .boot_id == \"$BOOT\" and .clock_set == true and (.applied - $NOW | fabs) < 10 and .snapshot_ino == $INO and .login == \"limited\" and .client == \"terminal\""
check '... the delta file'"'"'s and the config'"'"'s digests as applied' ".deltas == {system: \"$(echo $SUMS | cut -d' ' -f1)\"} and .configs == {system: \"$(echo $SUMS | cut -d' ' -f2)\"}"
check '... nothing else' '(keys - ["format","token","boot_id","applied","clock_set","snapshot_ino","deltas","configs","login","client"]) == []'
expect '... no config text (the host name isn'"'"'t in it)' "! printf '%s' \"\$M\" | grep -q '${P}a1'"
expect 'the directory 0700 and the note 0600, root'"'"'s' "[ \"\$(on 'ls -ld $D $D/pending.json' | awk '{ print \$1, \$3 }' | tr '\n' ' ')\" = 'drwx------ root -rw------- root ' ]"
call "$S" sewr pending; check 'pending as before: own, the token' ".result[1].own == true and .result[1].token == \"$TK\""
sleep 4
call "$S" sewr confirm "{\"token\":\"$TK\"}"; check 'sewr confirm: confirmed' '.result[1] == {confirmed: true}'
expect '... and the note is gone at once' 'gone 1'

echo "== each ending removes it"
host "$S" b1; apply
expect 'a note first' has_marker
call "$S" sewr rollback "{\"token\":\"$TK\"}"; check 'sewr rollback: rolled back' '.result[1] == {ended: "rolled-back"}'
expect '... the note gone at once' 'gone 1'
host "$S" b2; apply; expect 'a note first' has_marker
rpcd_ubus confirm "{\"ubus_rpc_session\":\"$S\"}"
expect 'a plain uci confirm (as LuCI'"'"'s): gone within 5 s' 'gone 5'
host "$S" b3; apply; expect 'a note first' has_marker
rpcd_ubus rollback "{\"ubus_rpc_session\":\"$S\"}"
expect 'a plain uci rollback: gone within 5 s' 'gone 5'
call "$S" sewr pending
host "$S" b4; apply; T1=$TK; expect 'a note first' has_marker
# confirmed outside sewr, then at once another apply through sewr: its
# note replaces the first, and it's watched
rpcd_ubus confirm "{\"ubus_rpc_session\":\"$S\"}"
host "$S" b5; apply; T2=$TK
sleep 3
REPLY=$(marker); check 'another apply right after a confirm: its note stays (3 s on, its ticks seeing it wait)' ".token == \"$T2\" and .token != \"$T1\""
rpcd_ubus confirm "{\"ubus_rpc_session\":\"$S\"}"
expect '... and is watched: a plain confirm of it removes it' 'gone 5'
call "$S" sewr pending
if [ "$SLOW" = --slow ]; then
	host "$S" b6; apply 30; expect 'a note first' has_marker
	expect 'rpcd'"'"'s timer: gone by the deadline and a few seconds' 'sleep 30; gone 8'
	call "$S" sewr pending
	call "$S" uci revert '{"config":"system"}'
	host "$S" b7; apply 30; expect 'a note first' has_marker
	# rpcd's quirk: a plain uci apply removes the snapshot; the apply still
	# waits, and its timer, at the deadline, ends it (restoring nothing)
	rpcd_ubus apply "{\"ubus_rpc_session\":\"$ANON\",\"rollback\":false}"
	sleep 5
	expect 'rpcd'"'"'s quirk (a plain uci apply): the note stays while the apply waits' 'has_marker'
	expect '... and goes at the deadline' 'sleep 25; gone 8'
	call "$S" sewr pending
fi

echo "== no note"
# a plain uci apply removes the snapshot between rpcd's commit and the callback
printf '%s\n' "ubus call uci apply '{\"ubus_rpc_session\":\"$ANON\",\"rollback\":false}' >/dev/null 2>&1" | on "cat > $T/pause.sh"
host "$S" c1; run pause.uc '[["call", "a", "apply", {"timeout": 60}], ["wait"]]'
line a; check 'a plain uci apply before the callback: apply answers as ever' '.status == 0 and (.data | keys) == ["boot_id","holdoff","remaining","token"]'
expect '... no note, logged' "no_marker && [ \"\$(logged 'snapshot isn')\" -ge 1 ]"
rpcd_ubus rollback "{\"ubus_rpc_session\":\"$S\"}"
call "$S" sewr pending; call "$S" uci revert '{"config":"system"}'
# a confirm (LuCI's) and another session's apply, in that gap
printf '%s\n' "ubus call uci confirm '{\"ubus_rpc_session\":\"$S\"}' >/dev/null 2>&1
	ubus call uci set '{\"ubus_rpc_session\":\"$R\",\"config\":\"system\",\"section\":\"@system[0]\",\"values\":{\"hostname\":\"${P}c2r\"}}'
	ubus call uci apply '{\"ubus_rpc_session\":\"$R\",\"rollback\":true,\"timeout\":60}'" | on "cat > $T/pause.sh"
host "$S" c2; run pause.uc '[["call", "a", "apply", {"timeout": 60}], ["wait"]]'
line a; check 'a confirm and another apply before the callback: apply answers' '.status == 0 and (.data | has("token"))'
expect '... no note' 'no_marker'
rpcd_ubus rollback "{\"ubus_rpc_session\":\"$R\"}"
call "$S" sewr pending; call "$S" uci revert '{"config":"system"}'
on "printf '' > $T/pause.sh"
# the directory: a file there, then one other users may use
on "rm -rf $D; touch $D"
host "$S" c3; apply
check 'the directory a file: apply answers' '.result[0] == 0 and (.result[1] | has("token"))'
expect '... no note (logged), the file left alone' "on '[ -f $D ] && [ ! -s $D ]' && [ \"\$(logged 'a directory only root may use')\" -ge 1 ]"
call "$S" sewr rollback "{\"token\":\"$TK\"}"; check '... and rollback works' '.result[1] == {ended: "rolled-back"}'
on "rm -f $D; mkdir -m 755 $D"
host "$S" c4; apply
check 'the directory 0755: apply answers' '.result[0] == 0 and (.result[1] | has("token"))'
expect '... no note' "[ -z \"\$(on 'ls -A $D')\" ]"
call "$S" sewr rollback "{\"token\":\"$TK\"}"
on "rm -rf $D"
host "$S" c5; run nouloop.uc '[["call", "a", "apply", {"timeout": 60}], ["wait"], ["call", "r", "rollback", {"token": "$token"}], ["wait"]]'
line a; check 'no uloop module: apply answers' '.status == 0 and (.data | keys) == ["boot_id","holdoff","remaining","token"]'
line r; check '... rollback too' '.data == {ended: "rolled-back"}'
expect '... no note, logged' "no_marker && [ \"\$(logged 'no uloop module: no note')\" -ge 1 ]"

echo "== the note's code throwing"
for c in identity note write; do
	host "$S" "d$c"; run $c-throws.uc '[["call", "a", "apply", {"timeout": 60}], ["call", "p", "pending", {}], ["wait"], ["sleep", 4300], ["call", "c", "confirm", {"token": "$token"}], ["wait"]]'
	ORDER=$(order)
	expect "$c throws: apply answers first, then the pending queued behind it" '[ "$ORDER" = "a p c " ]' "$ORDER"
	line a; check "$c throws: apply still answers { token, remaining, holdoff, boot_id }" '.status == 0 and (.data | keys) == ["boot_id","holdoff","remaining","token"] and .data.remaining == 60 and .data.holdoff == 4'
	TK=$(printf '%s' "$REPLY" | jq -r .data.token)
	line p; check "... pending as ever: this apply, own" ".status == 0 and .data.own == true and .data.token == \"$TK\""
	line c; check "... and confirm works" '.status == 0 and .data == {confirmed: true}'
	expect "... no note, the throw logged" "no_marker && [ \"\$(logged 'test: $c throws')\" -ge 1 ]"
done

echo "== an apply whose call timed out, taken in by the next call"
host "$S" e1; run stall.uc '[["call", "a", "apply", {"timeout": 90}], ["wait"]]'
line a; check 'apply: TIMEOUT (rpcd stopped)' '.status == 7'
sleep 3
expect '... no note yet' 'no_marker'
call "$S" sewr pending; TK=$(printf '%s' "$REPLY" | jq -r '.result[1].token // empty')
check 'pending takes it in: own, its token' '.result[1].own == true and (.result[1].token | length) == 32'
expect '... and the note is written once pending has answered' 'has_marker'
REPLY=$(marker); check '... with its token and identity' ".token == \"$TK\" and .snapshot_ino == $(ino) and .deltas.system != null"
sleep 4
call "$S" sewr confirm "{\"token\":\"$TK\"}"; check '... confirmed' '.result[1] == {confirmed: true}'
expect '... the note gone' 'gone 1'

echo "== the watch's job: after each outcome a sewr confirm answers at once"
host "$S" f1; run base.uc '[["call", "a", "apply", {"timeout": 60}], ["wait"], ["sleep", 6000], ["state"], ["call", "c", "confirm", {"token": "$token"}], ["wait"], ["state"]]'
state 1; check 'ours still waits: watched' '.state.watch | type == "string"'
line c; check '... confirm answers at once' '.data == {confirmed: true} and .ms < 1000'
state 2; check '... and the watch has stopped' '.state.watch == null'
expect '... the note gone' 'no_marker'
host "$S" f2; run base.uc "[[\"call\", \"a\", \"apply\", {\"timeout\": 60}], [\"wait\"], [\"sleep\", 1500], [\"state\"],
	[\"sh\", \"sh $T/confirm.sh\"], [\"sleep\", 2500], [\"state\"], [\"call\", \"c\", \"confirm\", {\"token\": \"\$token\"}], [\"wait\"]]"
state 1; check 'watched first' '.state.watch | type == "string"'
state 2; check 'nothing waits (a plain confirm): the watch stops' '.state.watch == null'
expect '... the note gone' 'no_marker'
line c; check '... confirm answers at once' '.status == 0 and (.data | has("ended")) and .ms < 1000'
host "$S" f3; host "$R" f3r; run base.uc "[[\"call\", \"a\", \"apply\", {\"timeout\": 60}], [\"wait\"], [\"sleep\", 1500], [\"state\"],
	[\"sh\", \"sh $T/other.sh\"], [\"sleep\", 2500], [\"state\"], [\"call\", \"c\", \"confirm\", {\"token\": \"\$token\"}], [\"wait\"]]"
state 1; check 'watched first' '.state.watch | type == "string"'
state 2; check 'another apply waits: the watch stops' '.state.watch == null'
expect '... the note gone' 'no_marker'
line c; check '... confirm answers at once' '.ms < 1000'
rpcd_ubus rollback "{\"ubus_rpc_session\":\"$R\"}"
call "$S" sewr pending; call "$S" uci revert '{"config":"system"}'
host "$S" f4; run base.uc "[[\"call\", \"a\", \"apply\", {\"timeout\": 90}], [\"wait\"], [\"sleep\", 1200],
	[\"sh\", \"sh $T/stop.sh 12\"], [\"sleep\", 13000], [\"state\"],
	[\"call\", \"c\", \"confirm\", {\"token\": \"\$token\"}], [\"wait\"]]"
state 1; check 'no answer (rpcd stopped 12 s): still watched' '.state.watch | type == "string"'
line c; check '... confirm answers at once' '.data == {confirmed: true} and .ms < 1500'
expect '... the note gone' 'no_marker'
host "$S" f5; run check-throws.uc '[["call", "a", "apply", {"timeout": 60}], ["wait"], ["state"], ["sleep", 5000], ["state"], ["call", "c", "confirm", {"token": "$token"}], ["wait"]]'
state 1; check 'watched first' '.state.watch | type == "string"'
state 2; check 'the job throws: the watch stops after 3 in a row' '.state.watch == null and .state.queued == false'
line c; check '... confirm answers at once' '.data == {confirmed: true} and .ms < 1000'
expect '... 3 throws logged, and the stop' "[ \"\$(logged 'test: check throws')\" = 3 ] && [ \"\$(logged 'failed 3 times in a row')\" = 1 ]"
expect '... the note gone (confirm)' 'no_marker'

echo "== the timer while a user's apply is mid-job"
host "$S" g1; run fake-tick-throws.uc '[["call", "a", "apply", {"timeout": 60}], ["sleep", 1500], ["call", "p", "pending", {}], ["wait"]]'
ORDER=$(order)
expect 'the tick throws: apply answers first, pending after it' '[ "$ORDER" = "a p " ]' "$ORDER"
line a; check '... apply as ever' '.status == 0 and (.data | keys) == ["boot_id","holdoff","remaining","token"]'
TK=$(printf '%s' "$REPLY" | jq -r .data.token)
line p; check '... pending as ever: this apply, own' ".status == 0 and .data.own == true and .data.token == \"$TK\""
expect '... the tick'"'"'s throw logged, the watch stopped' "[ \"\$(logged 'test: tick throws')\" -ge 1 ] && [ \"\$(logged 'the watch stops, the note goes at its deadline')\" -ge 1 ]"
call "$S" sewr rollback "{\"token\":\"$TK\"}"; check '... rollback' '.result[1] == {ended: "rolled-back"}'
host "$S" g2; run fake-check-throws.uc '[["call", "a", "apply", {"timeout": 60}], ["sleep", 1500], ["call", "p", "pending", {}], ["wait"]]'
ORDER=$(order)
expect 'the job throws (queued between them): apply first, pending after' '[ "$ORDER" = "a p " ]' "$ORDER"
line a; check '... apply as ever' '.status == 0 and (.data | keys) == ["boot_id","holdoff","remaining","token"]'
TK=$(printf '%s' "$REPLY" | jq -r .data.token)
line p; check '... pending as ever' ".status == 0 and .data.own == true and .data.token == \"$TK\""
call "$S" sewr rollback "{\"token\":\"$TK\"}"; check '... rollback' '.result[1] == {ended: "rolled-back"}'
on "rm -f $D/pending.json"

echo "== the removal fails"
host "$S" h1; run nounlink.uc '[["call", "a", "apply", {"timeout": 60}], ["wait"], ["state"], ["sleep", 4300], ["call", "c", "confirm", {"token": "$token"}], ["wait"], ["state"]]'
state 1; check 'watched first' '.state.watch | type == "string"'
line c; check 'sewr confirm answers' '.data == {confirmed: true}'
state 2; check '... the watch stops' '.state.watch == null'
expect '... the note left, logged' "has_marker && [ \"\$(logged 'remove $D/pending.json (flash')\" = 1 ]"
host "$S" h2; run nounlink.uc "[[\"call\", \"a\", \"apply\", {\"timeout\": 60}], [\"wait\"], [\"sleep\", 1500], [\"state\"],
	[\"sh\", \"sh $T/confirm.sh\"], [\"sleep\", 2500], [\"state\"],
	[\"sh\", \"sh $T/ino.sh 1\"], [\"sleep\", 3000], [\"sh\", \"sh $T/ino.sh 2\"]]"
state 1; check 'watched first' '.state.watch | type == "string"'
state 2; check 'the job finds it ended, can'"'"'t remove it: the watch stops all the same' '.state.watch == null'
expect '... logged' "[ \"\$(logged 'remove $D/pending.json (flash')\" = 2 ]"
expect '... and nothing probes rpcd any more (its snapshot directory stays as it is)' "on 'cmp -s $T/ino1 $T/ino2'"
on "rm -f $D/pending.json"
call "$S" sewr pending

echo "== no fsync: said once"
host "$S" n1; run nofsync.uc '[["call", "a", "apply", {"timeout": 60}], ["wait"], ["sleep", 4300], ["call", "c", "confirm", {"token": "$token"}], ["wait"], ["sleep", 1000]]'
line c; check 'no /bin/fsync: apply and confirm answer' '.status == 0 and .data == {confirmed: true}'
expect '... the note gone' 'no_marker'
expect '... the missing fsync logged once, for the note'"'"'s two syncs' "[ \"\$(logged 'fsync-sewr-missing')\" = 1 ]"

echo "== a note whose watch ends early goes all the same"
# copies whose watch ends 5 s after the apply (WATCH_MARGIN -25, the
# timeout 30), while rpcd still waits: past its until the apply has ended
# for certain in a real rpcd (its timer fired), so the note goes
n0=$(logged 'past its deadline: its note goes')
host "$S" l1; run until-tick.uc "[[\"call\", \"a\", \"apply\", {\"timeout\": 30}], [\"wait\"], [\"state\"], [\"sleep\", 9500], [\"state\"]]"
line a; TK=$(printf '%s' "$REPLY" | jq -r .data.token)
state 1; check 'watched first' '.state.watch | type == "string"'
state 2; check 'past its until (the tick sees it): the watch stops' '.state.watch == null'
expect '... and the note goes' "no_marker && [ \"\$(logged 'past its deadline: its note goes')\" -gt $n0 ]"
call "$S" sewr rollback "{\"token\":\"$TK\"}"
n0=$(logged 'past its deadline: its note goes')
host "$S" l2; run until-check.uc "[[\"call\", \"a\", \"apply\", {\"timeout\": 30}], [\"wait\"], [\"state\"], [\"sleep\", 9500], [\"state\"]]"
line a; TK=$(printf '%s' "$REPLY" | jq -r .data.token)
state 1; check 'watched first' '.state.watch | type == "string"'
state 2; check 'past its until (the job sees it): the watch stops' '.state.watch == null'
expect '... and the note goes' "no_marker && [ \"\$(logged 'past its deadline: its note goes')\" -gt $n0 ]"
call "$S" sewr rollback "{\"token\":\"$TK\"}"
n0=$(logged 'its note goes at its deadline')
host "$S" l3; run until-check-throws.uc "[[\"call\", \"a\", \"apply\", {\"timeout\": 30}], [\"wait\"], [\"sleep\", 4500], [\"state\"], [\"sh\", \"sh $T/had.sh 1\"], [\"sleep\", 4000]]"
line a; TK=$(printf '%s' "$REPLY" | jq -r .data.token)
state 1; check 'the job threw 3 times: the watch stops' '.state.watch == null'
expect '... the note still there then' "on '[ -e $T/had1 ]'"
expect '... and gone at its until (a one-shot timer)' "no_marker && [ \"\$(logged 'its note goes at its deadline')\" -gt $n0 ]"
call "$S" sewr rollback "{\"token\":\"$TK\"}"
# the same with a call holding the queue (12 s; QUEUE_MAX 3 in the copy)
# when the one-shot timer fires: the note goes then all the same, not
# through a job the queue would drop
host "$S" l3h; run hold-expire.uc "[[\"call\", \"a\", \"apply\", {\"timeout\": 30}], [\"wait\"], [\"sleep\", 4500], [\"state\"], [\"sh\", \"sh $T/had.sh 5\"],
	[\"call\", \"h\", \"_hold\", {}], [\"sleep\", 6500], [\"sh\", \"sh $T/had.sh 4\"], [\"wait\"]]"
line a; TK=$(printf '%s' "$REPLY" | jq -r .data.token)
state 1; check 'the job threw 3 times: the watch stops' '.state.watch == null'
expect '... the note still there then' "on '[ -e $T/had5 ]'"
line h; check '... then a call holds the queue 12 s' '.status == 0 and .data == {held: true} and .ms >= 11000'
expect '... the note gone at its until, while that call held the queue' "on '[ ! -e $T/had4 ]'"
expect '... and still gone after it' 'no_marker'
call "$S" sewr rollback "{\"token\":\"$TK\"}"
host "$S" l4; run until-tick-throws.uc "[[\"call\", \"a\", \"apply\", {\"timeout\": 30}], [\"wait\"], [\"sleep\", 2500], [\"state\"], [\"sh\", \"sh $T/had.sh 2\"], [\"sleep\", 6000]]"
line a; TK=$(printf '%s' "$REPLY" | jq -r .data.token)
state 1; check 'the tick threw: the watch stops' '.state.watch == null'
expect '... the note still there then' "on '[ -e $T/had2 ]'"
expect '... and gone at its until' 'no_marker'
call "$S" sewr rollback "{\"token\":\"$TK\"}"
# the job throws (the watch stops at once, its until far off), the apply
# ends outside sewr; the next call records the slot as ended: the note goes
host "$S" l5; run check-throws.uc "[[\"call\", \"a\", \"apply\", {\"timeout\": 120}], [\"wait\"], [\"sleep\", 4500], [\"state\"],
	[\"sh\", \"sh $T/confirm.sh\"], [\"sh\", \"sh $T/had.sh 3\"], [\"call\", \"p\", \"pending\", {}], [\"wait\"]]"
state 1; check 'the job threw 3 times: the watch stops' '.state.watch == null'
expect '... the note still there after the plain confirm' "on '[ -e $T/had3 ]'"
line p; check 'the next call (pending) records it ended' '.status == 0 and .data.pending == false'
expect '... and the note goes once it has answered' 'no_marker'
call "$S" sewr pending

# an apply whose call timed out, never taken in (it ended outside sewr
# first): the next call records it not-applied; a note with its token
# (planted: sewr writes none for it) goes too
host "$S" l6; run stall.uc '[["call", "a", "apply", {"timeout": 90}], ["wait"]]'
sleep 3
TA6=$(on "ubus call session get '{\"ubus_rpc_session\":\"$ANON\",\"keys\":[\"sewr-applying\"]}'" | jq -r '.values["sewr-applying"].token // empty')
expect 'an apply whose call timed out, kept apart' '[ ${#TA6} = 32 ]' "$TA6"
rpcd_ubus confirm "{\"ubus_rpc_session\":\"$S\"}"
on "mkdir -p -m 700 $D; printf '{\"token\":\"$TA6\"}' > $D/pending.json"
call "$S" sewr pending; check 'the next call: nothing waits' '.result[1].pending == false'
expect '... recorded not-applied, and the note with its token gone' 'no_marker'
# the same, but another session's apply waits by the next call (rpcd
# carried this one out, a plain confirm ended it, then root applied):
# recorded not-applied while rpcd waits; its note goes too
host "$S" l7; host "$R" l7r; run stall.uc '[["call", "a", "apply", {"timeout": 90}], ["wait"]]'
sleep 3
TA7=$(on "ubus call session get '{\"ubus_rpc_session\":\"$ANON\",\"keys\":[\"sewr-applying\"]}'" | jq -r '.values["sewr-applying"].token // empty')
expect 'an apply whose call timed out, kept apart' '[ ${#TA7} = 32 ]' "$TA7"
on "printf '{\"token\":\"$TA7\"}' > $D/pending.json; sh $T/other.sh >/dev/null 2>&1"
call "$S" sewr pending; check 'the next call: another apply waits, not this one' '.result[1].pending == true and .result[1].own != true'
expect '... recorded not-applied, and the note with its token gone' 'no_marker'
rpcd_ubus rollback "{\"ubus_rpc_session\":\"$R\"}"
call "$S" sewr pending; call "$S" uci revert '{"config":"system"}'

echo "== when the plugin loads"
NETSUM=0000000000000000000000000000000000000000000000000000000000000000
SYSSUM=$(on 'sha256sum /etc/config/system' | cut -d' ' -f1)
TA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa1 TB=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa2 TC=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa3
# fx TOKEN BOOT [JQ]: a note, as the plugin writes it, into $D (applied
# 100 s before this boot began, as an apply of another boot is with a true
# clock)
UP=$(on 'cut -d. -f1 /proc/uptime')
fx() {
	jq -nc --arg t "$1" --arg b "$2" --arg sys "$SYSSUM" --arg net "$NETSUM" --argjson now "$(on 'date +%s')" --argjson up "$(on 'cut -d. -f1 /proc/uptime')" \
		"{format: 1, token: \$t, boot_id: \$b, applied: (\$now - \$up - 100), clock_set: true, snapshot_ino: 1,
		  deltas: {system: \$net}, configs: {network: \$net, sewrtestgone: \$net, system: \$sys}, login: \"limited\", client: \"web\"} | ${3:-.}" |
		on "mkdir -p -m 700 $D; cat > $D/pending.json; chmod 600 $D/pending.json"
}
fx $TA $OTHER_BOOT
reload
expect 'a note of another boot: made the notice' "on '[ ! -e $D/pending.json ] && [ -f $D/notice.json ]'"
REPLY=$(on "cat $D/notice.json"); check '... notice.json: cause reboot, changed the configs not as applied' ".token == \"$TA\" and .cause == \"reboot\" and .changed == [\"network\",\"sewrtestgone\"]"
notice "$V"; check 'notices for a sewr-settings reader: the part, without who' "$NOTICE == {token: \"$TA\", cause: \"reboot\", configs: [\"network\",\"sewrtestgone\",\"system\"], changed: [\"network\",\"sewrtestgone\"], applied_age: $NOTICE.applied_age} and ($NOTICE.applied_age >= $UP + 100 and $NOTICE.applied_age < $UP + 200)"
check '... and this boot'"'"'s id' ".result[1].boot_id == \"$BOOT\""
notice "$X"; check 'for the secrets login: who too' "$NOTICE.login == \"limited\" and $NOTICE.client == \"web\""
notice "$A"; check 'for a login with only an app package'"'"'s read group: the part' "$NOTICE.token == \"$TA\" and ($NOTICE | has(\"login\") | not)"
notice "$N"; check 'for noaccess: no part' '.result[0] == 0 and (.result[1] | has("unconfirmed_apply") | not) and (.result[1].boot_id | length) == 36'
on "touch -d '2025-01-01 00:00' $D/notice.json"
notice "$V"; check 'a notice older than 30 days: null' "$NOTICE == null"
on "touch $D/notice.json"
on "mkdir -p -m 700 $HIST; touch $HIST/00000000-$TB.json"
fx $TB $OTHER_BOOT
reload
expect 'another boot'"'"'s note whose token is in the history: dropped, the notice as it was' "on '[ ! -e $D/pending.json ]' && [ \"\$(notice_token)\" = $TA ] && [ \"\$(logged 'confirmed through sewr (in the history): removed')\" = 1 ]"
on "rm -f $HIST/00000000-$TB.json"
fx $TC "$BOOT"
reload
expect 'a note of this boot whose snapshot isn'"'"'t the apply'"'"'s: dropped, no notice' "on '[ ! -e $D/pending.json ]' && [ \"\$(notice_token)\" = $TA ] && [ \"\$(logged 'had ended before rpcd restarted')\" -ge 1 ]"
n=0
for bad in empty truncated format2 link big; do
	case $bad in
		empty) on "printf '' > $D/pending.json" ;;
		truncated) fx $TC $OTHER_BOOT; on "head -c 60 $D/pending.json > $D/x; mv $D/x $D/pending.json" ;;
		format2) fx $TC $OTHER_BOOT '.format = 2' ;;
		link) fx $TC $OTHER_BOOT; on "mv $D/pending.json $T/linked.json; ln -s $T/linked.json $D/pending.json" ;;
		big) fx $TC $OTHER_BOOT ".pad = \"$(head -c 9000 /dev/zero | tr '\0' x)\"" ;;
	esac
	reload
	n=$((n + 1))
	expect "an $bad note: removed, logged, no notice, every sewr object loaded" "on '[ ! -e $D/pending.json ] && [ ! -L $D/pending.json ]' && [ \"\$(notice_token)\" = $TA ] && [ \"\$(logged 'not a note sewr wrote')\" = $n ] && [ \"\$(objects)\" = $OBJECTS ]"
done

# the apply 31 days old, its notice just made: null while the clock was
# set then; with clock_set false its time means nothing, and it shows
TD=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa4
fx $TD $OTHER_BOOT '.applied = ($now - 31 * 86400)'
reload
expect 'a note of an apply 31 days old: made the notice' "[ \"\$(notice_token)\" = $TD ]"
notice "$V"; check '... null: the apply is older than 30 days' "$NOTICE == null"
fx $TD $OTHER_BOOT '.applied = ($now - 31 * 86400) | .clock_set = false'
reload
notice "$V"; check '... the same with the clock unset when applied: the notice, no age' "$NOTICE.token == \"$TD\" and ($NOTICE | has(\"applied_age\") | not)"
# a reboot's apply younger than this boot: the clock wasn't true (no RTC,
# set from the newest file under /etc until NTP syncs), so no age
TE=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa5
fx $TE $OTHER_BOOT '.applied = ($now - 100)'
reload
expect 'a note of another boot applied within this boot'"'"'s uptime: made the notice' "[ \"\$(notice_token)\" = $TE ]"
notice "$V"; check '... the notice, no age (the clock before NTP)' "$NOTICE.token == \"$TE\" and $NOTICE.cause == \"reboot\" and ($NOTICE | has(\"applied_age\") | not)"

echo "== rpcd reloaded while an apply waits, and after one ended"
host "$S" i1; apply 120; expect 'a note first' has_marker
reload
REPLY=$(on "cat $D/notice.json"); check 'a reload with the apply waiting: cause rpcd_restart, its token, nothing changed since' ".token == \"$TK\" and .cause == \"rpcd_restart\" and .changed == []"
expect '... the note gone' 'no_marker'
notice "$X"; check '... notices has it, with who' "$NOTICE.token == \"$TK\" and $NOTICE.cause == \"rpcd_restart\" and $NOTICE.login == \"limited\" and $NOTICE.client == \"terminal\""
call "$S" sewr pending; check '... and pending: nothing waits any more' '.result[1].pending == false'
TI=$TK
host "$S" i2; apply 120; expect 'a note first' has_marker
on "ubus call uci confirm '{\"ubus_rpc_session\":\"$S\"}'; /etc/init.d/rpcd reload"
sleep 2
expect 'a reload right after a LuCI-style confirm: no notice (the last one stays), no note' "[ \"\$(notice_token)\" = $TI ] && no_marker"

echo "== rpcd killed, the boot id a stand-in (a reboot as the load step sees it)"
host "$S" j1; apply 120; expect 'a note first' has_marker
on "kill -9 \$(pidof rpcd); sed -i 's/\"boot_id\": *\"[^\"]*\"/\"boot_id\": \"$OTHER_BOOT\"/' $D/pending.json
	sleep 1; i=0; until ubus list sewr >/dev/null 2>&1 || [ \$i -ge 30 ]; do sleep 1; i=\$((i + 1)); done
	ubus list sewr >/dev/null 2>&1 || /etc/init.d/rpcd start; sleep 1"
REPLY=$(on "cat $D/notice.json"); check 'after kill -9: cause reboot, its token' ".token == \"$TK\" and .cause == \"reboot\""
logins
notice "$V"; check '... in notices' "$NOTICE.token == \"$TK\" and $NOTICE.cause == \"reboot\""
call "$S" uci revert '{"config":"system"}'

echo "== rpcd's descriptors over 150 applies and their ticks"
FD0=$(on 'ls /proc/$(pidof rpcd)/fd | wc -l')
i=0
while [ $i -lt 150 ]; do
	host "$S" "k$i" 2>/dev/null; apply 30 2>/dev/null
	[ $((i % 10)) -ne 0 ] || sleep 1.3
	call "$S" sewr rollback "{\"token\":\"$TK\"}" 2>/dev/null
	i=$((i + 1))
done
FD1=$(on 'ls /proc/$(pidof rpcd)/fd | wc -l')
expect "rpcd's open descriptors flat ($FD0, then $FD1)" '[ "$FD1" -le $((FD0 + 2)) ]'
expect '... no note left' 'no_marker'
call "$S" uci revert '{"config":"system"}'

echo "== backups and restores"
expect 'the sysupgrade hook is installed' "on '[ -f /lib/upgrade/sewr.sh ]'"
fx $TC $OTHER_BOOT
on "cp /etc/sysupgrade.conf $T/sysupgrade.conf; echo /etc/sewr/ >> /etc/sysupgrade.conf"
LIST=$(on "sysupgrade -l 2>/dev/null; sysupgrade -b $T/b.tgz >/dev/null 2>&1; tar -tzf $T/b.tgz" || :)
on "cp $T/sysupgrade.conf /etc/sysupgrade.conf"
expect 'sysupgrade -b with /etc/sewr/ kept: its other files in, /etc/sewr/unconfirmed out' "printf '%s\n' \"\$LIST\" | grep -q 'etc/sewr/' && ! printf '%s\n' \"\$LIST\" | grep -q 'etc/sewr/unconfirmed'"
on "rm -f $D/pending.json"
DR=$T/restore
on "set -e
	mkdir -p $DR/root $DR/run $DR/src/etc/sewr/unconfirmed; chmod 700 $DR/run
	echo '{}' > $DR/src/etc/sewr/unconfirmed/pending.json; echo '{}' > $DR/src/etc/sewr/unconfirmed/notice.json
	echo test > $DR/src/etc/sewr-unconfirmed-test
	tar -C $DR/src -czf $DR/a.tgz etc
	printf '%s\n' '#!/bin/sh' '[ \"\$1\" != -r ] || tar -C $DR/root -xzf \"\$2\"' > $DR/sysupgrade
	printf '%s\n' '#!/bin/sh' 'echo reboot >> $DR/log' > $DR/reboot
	chmod 755 $DR/sysupgrade $DR/reboot
	sed -e \"s|^const RUN_DIR = .*|const RUN_DIR = '$DR/run';|\" -e \"s|^const SYSUPGRADE = .*|const SYSUPGRADE = '$DR/sysupgrade';|\" \
		-e \"s|^const REBOOT = .*|const REBOOT = '$DR/reboot';|\" -e \"s|^const UNCONFIRMED = .*|const UNCONFIRMED = '$DR/root/etc/sewr/unconfirmed';|\" \
		/usr/share/sewr/rpcd/sewr-backup > $DR/plugin.uc
	[ \"\$(grep -c \"^const .* = '$DR/\" $DR/plugin.uc)\" = 4 ]"
on "cat $DR/a.tgz" > "$LOCAL/a.tgz"
A64=$(base64 < "$LOCAL/a.tgz" | tr -d '\n'); ASZ=$(wc -c < "$LOCAL/a.tgz" | tr -d ' ')
HOST=$(on 'cat /proc/sys/kernel/hostname')
OUT=$(on "ucode $T/sequence.uc $DR/plugin.uc dry-sid '[[\"upload\", {\"offset\": 0, \"size\": $ASZ, \"data\": \"$A64\"}], [\"check_upload\", {\"id\": \"\$id\"}], [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\"}]]' 2>&1" || :)
printf '%s\n' "$OUT" | cut -c1-150 | sed 's/^/  restore: /' >&2
REPLY=$(printf '%s\n' "$OUT" | grep '^{' | sed -n 3p)
check 'sewr-backup restore of an archive carrying /etc/sewr/unconfirmed: restored' '.data == {restored: true, rebooting: true}'
expect '... its files written, /etc/sewr/unconfirmed cleared before the reboot' "on '[ -f $DR/root/etc/sewr-unconfirmed-test ] && [ ! -e $DR/root/etc/sewr/unconfirmed ] && [ -f $DR/log ]'"
# sysupgrade -r that extracts, then fails (exit 1), or is still running
# when the call to file exec gives up (TIMEOUT: 2 s in this copy, sleep 4)
on "set -e
	printf '%s\n' '#!/bin/sh' '[ \"\$1\" != -r ] || tar -C $DR/root -xzf \"\$2\"' 'exit 1' > $DR/sysupgrade-fails
	printf '%s\n' '#!/bin/sh' '[ \"\$1\" != -r ] || tar -C $DR/root -xzf \"\$2\"' 'sleep 4' > $DR/sysupgrade-slow
	chmod 755 $DR/sysupgrade-fails $DR/sysupgrade-slow
	sed \"s|^const SYSUPGRADE = .*|const SYSUPGRADE = '$DR/sysupgrade-fails';|\" $DR/plugin.uc > $DR/fails.uc
	sed -e \"s|^const SYSUPGRADE = .*|const SYSUPGRADE = '$DR/sysupgrade-slow';|\" -e 's/^const ubus = connect(null, 28);\$/const ubus = connect(null, 2);/' $DR/plugin.uc > $DR/slow.uc
	grep -q \"^const SYSUPGRADE = '$DR/sysupgrade-fails';\" $DR/fails.uc && grep -q '^const ubus = connect(null, 2);' $DR/slow.uc"
for c in fails slow; do
	on "rm -rf $DR/root $DR/log $DR/run/sewr-backup; mkdir $DR/root"
	OUT=$(on "ucode $T/sequence.uc $DR/$c.uc dry-sid '[[\"upload\", {\"offset\": 0, \"size\": $ASZ, \"data\": \"$A64\"}], [\"check_upload\", {\"id\": \"\$id\"}], [\"restore\", {\"id\": \"\$id\", \"hostname\": \"$HOST\"}]]' 2>&1" || :)
	printf '%s\n' "$OUT" | cut -c1-150 | sed "s/^/  restore $c: /" >&2
	REPLY=$(printf '%s\n' "$OUT" | grep '^{' | sed -n 3p)
	check "sysupgrade -r $c after extracting: not restored, failed" '.data.restored == false and .data.failed == true'
	expect "... its files written, /etc/sewr/unconfirmed cleared all the same, no reboot" "on 'sleep 3; [ -f $DR/root/etc/sewr-unconfirmed-test ] && [ ! -e $DR/root/etc/sewr/unconfirmed ] && [ ! -e $DR/log ]'"
done

restore done
echo
[ $fails -eq 0 ] && echo "all passed" || echo "$fails failed"
[ $fails -eq 0 ]
