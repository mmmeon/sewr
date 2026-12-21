#!/bin/sh
# Checks sewr-app-owut (docs/notifications.md, "The firmware check") and
# sewr notices' upgrades and firmware parts, over uhttpd's /ubus and on
# the router: the grants (upgrades for sewr-packages' read, firmware for
# sewr-firmware's read, left out without; owut-sewr status for its read,
# set_check for its write); apk-upgradable's list as a count, mtime and
# hash; the cron check against saved owut output (owut/, next to this
# script: one real `owut dump -v -v` of 25.12.5 on x86/64, trimmed, and
# copies changed from it), never the real owut: what it keeps, a snapshot
# offered nothing, a newer series only when its profiles.json has the
# board, the packages that block an upgrade, those a feed of the router's
# own has reinstalled instead (dump-feed.json, index-feed.json: owut's -r,
# -I and the first-boot script, run with stand-ins), a failed run kept with the
# last good one, a run timed out, the file written by a rename, the run
# skipped while sewr's package job runs, the setting off removing the
# file; the opt-in's write (set and committed at once); the upgrade by
# owut (step 6) as sewr's package job: its grants (owut-sewr's write and
# sewr-firmware's upgrade), what the check refuses (another release,
# blocked, current), busy while another job runs, a stand-in owut run with
# the plain upgrade's arguments only, its output and end read through
# sewr-packages job, sewr-packages stop ending it, the runner refusing a
# job it wasn't given; the cron line added and removed.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/owut.sh URL
#
#   URL  e.g. http://127.0.0.1:8188 (a dev container with the packages
#        linked in, sewr-app-owut among them)
#
# It adds three logins of its own for a while (sewr-owut-r: owut-sewr's
# read; sewr-owut-w: its write too; sewr-owut-f: that, sewr-firmware's and
# sewr-packages' too), and puts attendedsysupgrade's
# config, /var/run/apk-upgradable and /var/run/sewr-owut.json back as they
# were; the first-boot script's test adds
# /etc/apk/repositories.d/sewr-owut-test.list for a moment (removed after,
# and by the cleanup). The check runs as a copy whose sewr.apk looks for the job in a
# directory of the test's, with stand-ins for owut and uclient-fetch.
# Only on the dev container (system board: sewr-dev-container). Needs
# curl and jq, and the `limited`, `viewer` and `noaccess` logins (dev.sh
# up adds them); the root password in PASSWORD, empty by default.

set -eu
URL=${1:?usage: $0 URL}/ubus
: "${ROUTER_SH:?ROUTER_SH: a shell command on the router}"
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
FIX=/opt/pkg/sewr/tests/owut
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

ROOT=$(login root)
[ "$ROOT" != null ] || { echo "can't log in as root" >&2; exit 1; }
call "$ROOT" system board
[ "$(printf '%s' "$REPLY" | jq -r '.result[1].board_name')" = sewr-dev-container ] || { echo "ABORT: not the dev container (system board)" >&2; exit 2; }
$ROUTER_SH "[ -f /usr/libexec/sewr-owut/check ] && [ -f $FIX/dump-25.12.5.json ]" || { echo "sewr-app-owut or the fixtures aren't linked in" >&2; exit 1; }

T=/tmp/sewr-owut-test
OUT=/var/run/sewr-owut.json
UPG=/var/run/apk-upgradable
$ROUTER_SH "[ ! -e $T ] || { echo '$T is there: a run that was stopped? see restore() in $0' >&2; exit 1; }
	set -e; mkdir -p $T/lib/sewr $T/run/sewr-packages; chmod 700 $T/run $T/run/sewr-packages
	[ ! -e $OUT ] || mv $OUT $T/saved-out; [ ! -e $UPG ] || mv $UPG $T/saved-upg
	# the config as it was, put back whole: a commit from the command line
	# writes it again without its comments, which the watch on the configs
	# would show as changed outside sewr
	if [ -e /etc/config/attendedsysupgrade ]; then cp -p /etc/config/attendedsysupgrade $T/saved-config; else : > $T/saved-config.none; fi
	uci -q delete attendedsysupgrade.client.login_check_for_upgrades || :; uci commit attendedsysupgrade
	cp /etc/crontabs/root $T/saved-crontab 2>/dev/null || :
	# sewr's package job as it was (the upgrades here leave theirs: a
	# stopped owut job the pages would say)
	mkdir $T/saved-job; for f in job status output pid cut; do [ ! -e /var/run/rpcd/sewr-packages/\$f ] || cp -p /var/run/rpcd/sewr-packages/\$f $T/saved-job/; done
	for n in r w f; do
		uci -q delete rpcd.sewr_owut_\$n || :; uci set rpcd.sewr_owut_\$n=login
		uci set rpcd.sewr_owut_\$n.username=sewr-owut-\$n; uci set rpcd.sewr_owut_\$n.password='\$p\$root'
		uci add_list rpcd.sewr_owut_\$n.read=sewr; uci add_list rpcd.sewr_owut_\$n.read=owut-sewr
	done
	uci add_list rpcd.sewr_owut_w.write=owut-sewr
	for g in owut-sewr sewr-firmware sewr-packages; do uci add_list rpcd.sewr_owut_f.read=\$g; uci add_list rpcd.sewr_owut_f.write=\$g; done
	uci commit rpcd
	cp /usr/share/ucode/sewr/common.uc $T/lib/sewr/
	sed -e \"s|'/var/run/rpcd'|'$T/run'|\" /usr/share/ucode/sewr/apk.uc > $T/lib/sewr/apk.uc
	printf '#!/bin/sh\n[ -z \"\$STUB_SLEEP\" ] || sleep \"\$STUB_SLEEP\"\n[ -z \"\$STUB_ERR\" ] || cat \"\$STUB_ERR\" >&2\n[ -z \"\$STUB_DUMP\" ] || cat \"\$STUB_DUMP\"\necho \"\$*\" > $T/owut-args\nexit \${STUB_RC:-0}\n' > $T/owut
	printf '#!/bin/sh\nwhile [ \$# -gt 1 ]; do [ \"\$1\" = -O ] && o=\$2; shift; done\necho \"\$1\" >> $T/fetched\ncase \"\$1\" in *other.example/*index.json) s=\$STUB_INDEX2;; *index.json) s=\$STUB_INDEX;; *) s=\$STUB_PROFILES;; esac\n[ -n \"\$s\" ] && cat \"\$s\" > \"\$o\"\n' > $T/fetch
	{ cat $T/owut; echo '# an owut with --repositories-mode'; } > $T/owut-feeds; mkdir $T/repos
	chmod 755 $T/owut $T/owut-feeds $T/fetch; echo generic > $T/board"
restore() {
	trap - EXIT INT TERM HUP
	$ROUTER_SH "rm -f $OUT $UPG; [ ! -e $T/saved-out ] || mv $T/saved-out $OUT; [ ! -e $T/saved-upg ] || mv $T/saved-upg $UPG
		uci -q revert attendedsysupgrade
		if [ -f $T/saved-config ]; then cp -p $T/saved-config /etc/config/attendedsysupgrade; elif [ -f $T/saved-config.none ]; then rm -f /etc/config/attendedsysupgrade; fi
		if [ -f $T/saved-crontab ]; then cp $T/saved-crontab /etc/crontabs/root; fi
		if [ -d $T/saved-job ]; then for f in job status output pid cut; do rm -f /var/run/rpcd/sewr-packages/\$f; [ ! -e $T/saved-job/\$f ] || cp -p $T/saved-job/\$f /var/run/rpcd/sewr-packages/; done; fi
		[ ! -e $T/owut.real ] || mv $T/owut.real /usr/bin/owut
		[ ! -e $T/ssd.real ] || mv $T/ssd.real /sbin/start-stop-daemon
		pkill -f $T/upgraded; rm -f /etc/apk/repositories.d/sewr-owut-test.list
		[ -n \"\$(cat $T/jobpid 2>/dev/null)\" ] && kill \$(cat $T/jobpid) 2>/dev/null
		uci -q delete rpcd.sewr_owut_r; uci -q delete rpcd.sewr_owut_w; uci -q delete rpcd.sewr_owut_f; uci commit rpcd; rm -rf $T" || true
}
trap restore EXIT INT TERM HUP

S=$(login limited)
V=$(login viewer)
N=$(login noaccess)
RD=$(login sewr-owut-r)
WR=$(login sewr-owut-w)
FW=$(login sewr-owut-f)
for s in "$S" "$V" "$N" "$RD" "$WR" "$FW"; do [ "$s" != null ] || { echo "can't log in as limited, viewer, noaccess and the test's logins" >&2; exit 1; }; done

# --- sewr notices: upgrades (apk-upgradable's list)

call "$V" sewr notices
check 'upgrades: no list: null (sewr-packages read)' '.result[1] | has("upgrades") and .upgrades == null'
$ROUTER_SH "printf 'luci-base 26.1 26.2\nuhttpd 1 2\nbad line here too\n' > $UPG"
call "$V" sewr notices
check 'upgrades: the list counted (its lines only)' '.result[1].upgrades | .count == 2 and (.mtime | type) == "number" and (.hash | test("^[0-9a-f]{8}$"))'
H1=$(printf '%s' "$REPLY" | jq -r '.result[1].upgrades.hash')
$ROUTER_SH "printf 'luci-base 26.1 26.3\nuhttpd 1 2\n' > $UPG"
call "$V" sewr notices
check 'upgrades: another set, another hash' ".result[1].upgrades.hash != \"$H1\""
call "$N" sewr notices
check 'upgrades and firmware: left out without the grants' '.result[1] | (has("upgrades") or has("firmware")) | not'

# --- sewr notices: firmware, owut-sewr's grants

call "$V" sewr notices
check 'firmware: installed, nothing checked, the setting unset' '.result[1].firmware == { "check": null, "enabled": null }'
call "$V" owut-sewr status
check 'status: refused without owut-sewr read' '.result[0] == 6 or .error.code != null'
call "$RD" owut-sewr status
check 'status: owut-sewr read, unset' '.result[0] == 0 and .result[1] == { "enabled": null, "setting": "unset", "configured": {} }'
call "$RD" owut-sewr set_check '{"enabled":false}'
check 'set_check: refused without owut-sewr write' '.result[0] == 6 or .error.code != null'
call "$RD" sewr notices
check 'firmware: left out without sewr-firmware read' '.result[1] | has("firmware") | not'

# --- the check, as cron runs it: the copy, owut and uclient-fetch stand-ins

# runcheck DUMP [PROFILES] [VAR=VALUE...]: the check with owut answering DUMP (a fixture's name, or '')
runcheck() {
	d=$1 p=${2:-}; shift; [ $# -eq 0 ] || shift
	$ROUTER_SH "rm -f $T/fetched; env SEWR_OWUT_OUT=$T/out.json SEWR_OWUT_OWUT=$T/owut SEWR_OWUT_FETCH=$T/fetch SEWR_OWUT_BOARD=$T/board SEWR_OWUT_REPOS=$T/repos \
		STUB_DUMP=${d:+$FIX/$d} STUB_PROFILES=${p:+$FIX/$p} $* ucode -L '$T/lib/*.uc' /usr/libexec/sewr-owut/check"
	REPLY=$($ROUTER_SH "cat $T/out.json 2>/dev/null || echo null")
	printf '  %-26s %s\n' "check" "$(printf '%s' "$REPLY" | tr '\n' ' ' | cut -c1-110)" >&2
}

$ROUTER_SH "uci -q delete attendedsysupgrade.client.login_check_for_upgrades; uci commit attendedsysupgrade; echo '{}' > $T/out.json"
runcheck dump-25.12.5.json
check 'setting unset: no run, the file removed' '. == null'
expect 'setting unset: owut not run' "! $ROUTER_SH '[ -e $T/owut-args ]'"
$ROUTER_SH "uci set attendedsysupgrade.client.login_check_for_upgrades=1; uci commit attendedsysupgrade"

runcheck dump-25.12.5.json
check 'a release: installed, newest on the branch, every branch latest' '.installed == "25.12.5" and .newest == "25.12.6" and .branch == "25.12" and .snapshot == false and .latest["24.10"] == "24.10.8" and .latest["25.12"] == "25.12.6" and (.latest | has("SNAPSHOT") | not)'
check 'a release: not blocked, nothing missing, no newer series, when it ran' '.blocked == false and .missing == [] and (has("series") | not) and (.ran | type) == "number" and .target == "x86/64" and .profile == "generic" and (has("failed") | not)'
expect 'owut run as dump -v -v' "$ROUTER_SH '[ \"\$(cat $T/owut-args)\" = \"dump -v -v\" ]'"
expect 'no temporary files left' "$ROUTER_SH '[ -z \"\$(ls $T | grep -E \"^out.json.\")\" ]'"

runcheck dump-blocked.json
check 'blocked: top-level and default packages with no new version (not kernel, not a dependency)' '.blocked == true and .missing == ["owut","uhttpd"] and .reinstall == []'
expect 'no other feed: no index fetched' "! $ROUTER_SH '[ -e $T/fetched ]'"

# packages from the router's other feeds (dump-feed: 18 top-level ones
# with no build, sewr as a dependency, and luci-app-elsewhere, which no
# feed has): reinstalled after the upgrade, not missing
FEED=https://feed.example/packages.adb OTHER=https://other.example/x/packages.adb
FEEDPKGS='["blocky","librespeed-curl","luci-app-apk-upgradable","luci-app-speedtest-monitor","luci-theme-minimal","sewr-app-ddns","sewr-app-nlbwmon","sewr-app-owut","sewr-app-pbr","sewr-app-vnstat2","sewr-app-wireguard","sewr-def-bonding","sewr-def-macvlan","sewr-def-speedtest-monitor","sewr-def-veth","sewr-theme-reference","sewr-theme-sacred","sewr-web"]'
$ROUTER_SH "printf 'https://downloads.openwrt.org/releases/25.12.5/packages/x86_64/base/packages.adb\n' > $T/repos/distfeeds.list
	printf '# a comment\n$FEED\n\n' > $T/repos/custom.list; printf 'ftp://x/packages.adb\n' > $T/repos/notes.txt"
runcheck dump-feed.json '' STUB_INDEX=$FIX/index-feed.json
check 'feed: its top-level packages reinstalled from it, the one no feed has still missing' ".blocked == true and .missing == [\"luci-app-elsewhere\"] and ([.reinstall[].name] == $FEEDPKGS) and ([.reinstall[].feed] | unique) == [\"$FEED\"]"
expect 'feed: its index.json read (owut'"'"'s replace), not distfeeds'"'"' nor a file not .list' "$ROUTER_SH '[ \"\$(cat $T/fetched)\" = https://feed.example/index.json ]'"
expect 'an owut without --repositories-mode: dumped as before' "$ROUTER_SH '[ \"\$(cat $T/owut-args)\" = \"dump -v -v\" ]'"
$ROUTER_SH "printf '$OTHER\n' > $T/repos/z-other.list; printf '{\"packages\":{\"luci-app-elsewhere\":\"1\",\"blocky\":\"2\"}}' > $T/index-other.json"
runcheck dump-feed.json '' STUB_INDEX=$FIX/index-feed.json STUB_INDEX2=$T/index-other.json SEWR_OWUT_OWUT=$T/owut-feeds
check 'two feeds: every package in one, not blocked; a name in both from the first' ".blocked == false and .missing == [] and (.reinstall | length) == 19 and (.reinstall[] | select(.name == \"luci-app-elsewhere\") | .feed) == \"$OTHER\" and (.reinstall[] | select(.name == \"blocky\") | .feed) == \"$FEED\""
expect 'an owut with --repositories-mode: dumped with its feed lookup off' "$ROUTER_SH '[ \"\$(cat $T/owut-args)\" = \"dump --repositories-mode disable -v -v\" ]'"
runcheck dump-feed.json '' STUB_INDEX2=$T/index-other.json
check 'a feed whose index can'"'"'t be read: its packages missing (blocked), the other feed'"'"'s still reinstalled' '.blocked == true and (.missing | length) == 17 and ([.reinstall[].name] == ["blocky","luci-app-elsewhere"])'
$ROUTER_SH "printf 'https://bad.example/a b/packages.adb\nhttps://q.example/\$(reboot)/packages.adb\n' > $T/repos/custom.list; rm $T/repos/z-other.list"
runcheck dump-feed.json '' STUB_INDEX=$FIX/index-feed.json
check 'a feed URL not of the plain shape: not read, its packages missing' '.blocked == true and .reinstall == [] and (.missing | length) == 19'
expect 'a feed URL not of the plain shape: nothing fetched' "! $ROUTER_SH '[ -e $T/fetched ]'"
$ROUTER_SH "rm -f $T/repos/*"

runcheck dump-snapshot.json
check 'a snapshot: no newer series offered, nothing fetched' '.snapshot == true and .installed == "SNAPSHOT" and (has("series") | not)'
expect 'a snapshot: no profiles.json fetched' "! $ROUTER_SH '[ -e $T/fetched ]'"

runcheck dump-24.10.5.json profiles-board.json
check 'an older series: 25.12.6 offered, the board in its profiles.json' '.newest == "24.10.8" and .series == { "branch": "25.12", "version": "25.12.6", "board": true }'
expect 'its profiles.json from the download server owut names' "$ROUTER_SH 'grep -qx https://downloads.openwrt.org/releases/25.12.6/targets/x86/64/profiles.json $T/fetched'"
$ROUTER_SH "echo vendor,other > $T/board"
runcheck dump-24.10.5.json profiles-noboard.json
check 'the board under another profile name (its supported devices): offered' '.series.board == true'
$ROUTER_SH "echo generic > $T/board"
runcheck dump-24.10.5.json profiles-noboard.json
check 'the board not in the newer series: none offered' 'has("series") | not'
runcheck dump-24.10.5.json ''
check 'profiles.json unreadable: offered with board null (clients offer nothing)' '.series == { "branch": "25.12", "version": "25.12.6", "board": null }'

# a failed run keeps the last good one
runcheck dump-25.12.5.json
runcheck '' '' STUB_RC=1 STUB_ERR=$FIX/dump-error.txt
check 'failed: owut'"'"'s ERROR line and when, the last good check kept' '(.failed | startswith("owut: ERROR: File system type")) and (.failed_at | type) == "number" and .newest == "25.12.6"'
check 'failed: failed_since, the first failure'"'"'s time' '.failed_since == .failed_at'
FS=$(printf '%s' "$REPLY" | jq -r .failed_since)
sleep 1
runcheck '' '' STUB_RC=0
check 'exit 0 with no JSON: failed (only the JSON counts)' '.failed == "owut gave no JSON"'
check 'a failure after a failure: failed_since kept' ".failed_since == $FS and .failed_at > $FS"
runcheck '' '' STUB_SLEEP=5 SEWR_OWUT_LIMIT=1
check 'over the time limit: failed, timed out' '.failed == "timed out after 1 s"'
runcheck '' '' STUB_RC=137
check 'owut killed otherwise (137): said so, not timed out' '.failed == "owut was killed (SIGKILL: out of memory, most likely)"'
expect 'over the time limit: owut killed, nothing of the check left' "! $ROUTER_SH 'pgrep -f \"$T/[o]wut dump\" >/dev/null || pgrep -f \"[n]ice -n 19\" >/dev/null'"
runcheck dump-25.12.5.json
check 'a good run again: failed and failed_since gone' '(has("failed") or has("failed_since")) | not'

# written by a rename: a reader holding the old file still sees it whole
$ROUTER_SH "exec 3< $T/out.json; ino=\$(ls -i $T/out.json | cut -d' ' -f1)
	env SEWR_OWUT_OUT=$T/out.json SEWR_OWUT_OWUT=$T/owut SEWR_OWUT_FETCH=$T/fetch SEWR_OWUT_BOARD=$T/board SEWR_OWUT_REPOS=$T/repos STUB_DUMP=$FIX/dump-blocked.json ucode -L '$T/lib/*.uc' /usr/libexec/sewr-owut/check
	[ \"\$(ls -i $T/out.json | cut -d' ' -f1)\" != \"\$ino\" ] && grep -q '\"blocked\": *false' <&3" && R=1 || R=0
expect 'atomic: a new file renamed over the old (the old one whole to its reader)' '[ $R = 1 ]'

# skipped while sewr's package job runs (its runner: the job's id on its command line)
J=0123456789abcdef0123456789abcdef
$ROUTER_SH "printf '{\"id\":\"$J\",\"action\":\"upgrade_all\",\"started\":%s}\n' \$(date +%s) > $T/run/sewr-packages/job
	sh -c 'sleep 30; :' /usr/libexec/sewr/apk-job $J </dev/null >/dev/null 2>&1 & echo \$! > $T/run/sewr-packages/pid; echo \$! > $T/jobpid
	rm -f $T/owut-args; cp $T/out.json $T/before.json"
runcheck dump-25.12.5.json
expect 'a package job running: skipped, owut not run, the file as it was' "$ROUTER_SH '[ ! -e $T/owut-args ] && cmp -s $T/out.json $T/before.json'"
$ROUTER_SH "kill \$(cat $T/jobpid); rm -f $T/jobpid $T/run/sewr-packages/job $T/run/sewr-packages/pid"
# another check running (its lock, its pid alive): skipped; a stale lock: run
$ROUTER_SH "mkdir $T/out.json.lock; sleep 30 </dev/null >/dev/null 2>&1 & echo \$! > $T/out.json.lock/pid; echo \$! > $T/jobpid; rm -f $T/owut-args"
runcheck dump-25.12.5.json
expect 'another check running: skipped' "! $ROUTER_SH '[ -e $T/owut-args ]'"
$ROUTER_SH "kill \$(cat $T/jobpid); rm -f $T/jobpid"
runcheck dump-25.12.5.json
expect 'a stale lock: run, the lock gone after' "$ROUTER_SH '[ -e $T/owut-args ] && [ ! -e $T/out.json.lock ]'"
# a lock with no pid yet (a check between its lock and its pid): skipped;
# one with none long after (it died there): run
$ROUTER_SH "mkdir $T/out.json.lock; rm -f $T/owut-args"
runcheck dump-25.12.5.json
expect 'a lock with no pid yet: skipped, the lock kept' "$ROUTER_SH '[ ! -e $T/owut-args ] && [ -d $T/out.json.lock ]'"
$ROUTER_SH "touch -d '2000-01-01 00:00' $T/out.json.lock"
runcheck dump-25.12.5.json
expect 'a lock with no pid long after: run, the lock gone after' "$ROUTER_SH '[ -e $T/owut-args ] && [ ! -e $T/out.json.lock ]'"

# --- sewr notices reads the check (its fields checked)

$ROUTER_SH "env SEWR_OWUT_OUT=$OUT SEWR_OWUT_OWUT=$T/owut SEWR_OWUT_FETCH=$T/fetch SEWR_OWUT_BOARD=$T/board SEWR_OWUT_REPOS=$T/repos STUB_DUMP=$FIX/dump-blocked.json ucode -L '$T/lib/*.uc' /usr/libexec/sewr-owut/check"
call "$V" sewr notices
check 'firmware: the check as written, enabled' '.result[1].firmware | .enabled == true and .check.newest == "25.12.6" and .check.blocked == true and .check.missing == ["owut","uhttpd"]'
$ROUTER_SH "printf '{\"ran\":1,\"newest\":\"25.12.6; rm -rf /\",\"installed\":\"25.12.5\",\"failed\":\"x\\\\u001b[31m\",\"failed_at\":5,\"latest\":{\"25.12\":\"<b>\"}}' > $OUT"
call "$V" sewr notices
check 'firmware: what isn'"'"'t a version or a plain line left out' '.result[1].firmware.check == { "ran": 1, "installed": "25.12.5", "latest": {} }'
call "$RD" owut-sewr status
check 'status: the card'"'"'s flat fields' '.result[0] == 0 and .result[1].enabled == true and .result[1].installed == "25.12.5" and (.result[1].checked | test("^[0-9]+ days ago$"))'

# --- the opt-in's write

call "$WR" owut-sewr set_check '{"enabled":"yes"}'
check 'set_check: not a boolean, INVALID_ARGUMENT' '.result[0] == 2'
call "$WR" owut-sewr set_check '{"enabled":false}'
check 'set_check false: answered' '.result[0] == 0 and .result[1] == { "enabled": false }'
expect 'set_check false: committed 0, the file removed' "$ROUTER_SH '[ \"\$(uci -q get attendedsysupgrade.client.login_check_for_upgrades)\" = 0 ] && [ ! -e $OUT ] && [ -z \"\$(uci changes attendedsysupgrade)\" ]'"
call "$V" sewr notices
check 'firmware: enabled false' '.result[1].firmware.enabled == false'
# turned on without start-stop-daemon: NOT_SUPPORTED, the setting as it was
$ROUTER_SH "mv /sbin/start-stop-daemon $T/ssd.real"
call "$WR" owut-sewr set_check '{"enabled":true}'
$ROUTER_SH "mv $T/ssd.real /sbin/start-stop-daemon"
check 'set_check true without start-stop-daemon: NOT_SUPPORTED' '.result[0] == 8'
expect 'set_check true without start-stop-daemon: the setting still 0' "$ROUTER_SH '[ \"\$(uci -q get attendedsysupgrade.client.login_check_for_upgrades)\" = 0 ]'"
# turned on, the first check starts: owut's stand-in in its place for
# this one (the real one put back by restore() too)
$ROUTER_SH "mv /usr/bin/owut $T/owut.real && cp $T/owut /usr/bin/owut && rm -f $T/owut-args"
call "$WR" owut-sewr set_check '{"enabled":true}'
check 'set_check true: answered, the first check started' '.result[0] == 0 and .result[1] == { "enabled": true, "started": true }'
sleep 2
expect 'set_check true: committed 1, the first check run' "$ROUTER_SH '[ \"\$(uci -q get attendedsysupgrade.client.login_check_for_upgrades)\" = 1 ] && [ -e $T/owut-args ] && [ -e $OUT ]'"
$ROUTER_SH "mv $T/owut.real /usr/bin/owut"

# --- the upgrade by owut, as sewr's package job

# a stand-in owut in /usr/bin/owut (rpcd's runner runs that one): its
# arguments kept, owut's lines printed, held while $T/hold (before its
# check line) or $T/hold2 (after it) is there; $T/installing: its last
# line too; $T/takes: sysupgrade takes the image (a stand-in upgraded
# runs a while; $T/takes-late: 2 s after owut ends); $T/term-over: the check line said as SIGTERM comes (owut
# handing over as stop checks)
$ROUTER_SH "cat > $T/owut-up; printf '#!/bin/sh\nsleep 6\n' > $T/upgraded; chmod 755 $T/upgraded" <<EOF
#!/bin/sh
echo "\$*" > $T/up-args
echo "Status:   queued"
over() { echo "  Checks complete, image is valid."; [ ! -e $T/takes ] || { $T/upgraded </dev/null >/dev/null 2>&1 & }; }
trap '[ ! -e $T/term-over ] || over; exit 143' TERM
while [ -e $T/hold ]; do sleep 1 & wait \$!; done
over
while [ -e $T/hold2 ]; do sleep 1 & wait \$!; done
[ ! -e $T/installing ] || echo "Installing /tmp/firmware.bin and rebooting..."
[ ! -e $T/takes-late ] || { sh -c "sleep 2; exec $T/upgraded" </dev/null >/dev/null 2>&1 & }
exit \$(cat $T/up-rc 2>/dev/null || echo 0)
EOF
$ROUTER_SH "chmod 755 $T/owut-up
	[ -e $T/owut.real ] || mv /usr/bin/owut $T/owut.real; cp $T/owut-up /usr/bin/owut
	printf '{\"ran\":%s,\"installed\":\"25.12.5\",\"newest\":\"25.12.6\",\"branch\":\"25.12\",\"snapshot\":false,\"blocked\":false,\"missing\":[]}\n' \$(date +%s) > $OUT"
# jobwait: sewr-packages job asked (as FW) until the job isn't running, at most 20 s
jobwait() {
	i=0
	while :; do
		call "$FW" sewr-packages job
		printf '%s' "$REPLY" | jq -e '.result[1].job.running == false' >/dev/null 2>&1 && return 0
		i=$((i + 1)); [ $i -lt 40 ] || return 1
		sleep 0.5
	done
}

call "$RD" owut-sewr upgrade '{"version":"25.12.6"}'
check 'upgrade: refused without owut-sewr write' '.result[0] == 6 or .error.code != null'
call "$WR" owut-sewr upgrade '{"version":"25.12.6"}'
check 'upgrade: owut-sewr write without sewr-firmware'"'"'s upgrade, PERMISSION_DENIED' '.result[0] == 6'
call "$FW" owut-sewr upgrade '{"version":"25.12.6; reboot"}'
check 'upgrade: not a release'"'"'s version, INVALID_ARGUMENT' '.result[0] == 2'
call "$FW" owut-sewr upgrade '{"version":"25.12.7"}'
check 'upgrade: not the check'"'"'s newest, changed (with it)' '.result[1] == { "refused": "changed", "newest": "25.12.6" }'
$ROUTER_SH "sed -i 's/\"blocked\":false,\"missing\":\[\]/\"blocked\":true,\"missing\":[\"owut\",\"uhttpd\"]/' $OUT"
call "$FW" owut-sewr upgrade '{"version":"25.12.6"}'
check 'upgrade: owut'"'"'s checks would block it, refused with the missing packages' '.result[1] == { "refused": "blocked", "missing": ["owut","uhttpd"] }'
$ROUTER_SH "sed -i 's/\"blocked\":true,\"missing\":\[\"owut\",\"uhttpd\"\]/\"blocked\":false,\"missing\":[]/; s/\"installed\":\"25.12.5\"/\"installed\":\"25.12.6\"/' $OUT"
call "$FW" owut-sewr upgrade '{"version":"25.12.6"}'
check 'upgrade: what runs already, current' '.result[1] == { "refused": "current" }'
$ROUTER_SH "sed -i 's/\"installed\":\"25.12.6\"/\"installed\":\"25.12.5\"/' $OUT"
call "$RD" owut-sewr status
check 'status: snapshot said, for the Firmware page' '.result[1].snapshot == false and .result[1].newest == "25.12.6"'

# another job running (apk's, as sewr-packages has it): busy, with that job
J2=fedcba9876543210fedcba9876543210
$ROUTER_SH "[ -d /var/run/rpcd/sewr-packages ] || { mkdir -p /var/run/rpcd/sewr-packages; chmod 700 /var/run/rpcd/sewr-packages; }
	printf '{\"id\":\"$J2\",\"action\":\"update\",\"started\":%s}\n' \$(date +%s) > /var/run/rpcd/sewr-packages/job
	sh -c 'sleep 30; :' /usr/libexec/sewr/apk-job $J2 </dev/null >/dev/null 2>&1 & echo \$! > /var/run/rpcd/sewr-packages/pid; echo \$! > $T/jobpid
	rm -f /var/run/rpcd/sewr-packages/status"
call "$FW" owut-sewr upgrade '{"version":"25.12.6"}'
check 'upgrade: another job running, busy with it' '.result[1].refused == "busy" and .result[1].what == "job" and .result[1].job.id == "'$J2'" and .result[1].job.running == true'
$ROUTER_SH "kill \$(cat $T/jobpid); rm -f $T/jobpid"

# the upgrade: the job's file, the runner, the plain upgrade's arguments;
# owut's last line said but nothing took the image: not flashing
$ROUTER_SH "rm -f $T/up-args $T/up-rc; touch $T/installing"
call "$FW" owut-sewr upgrade '{"version":"25.12.6"}'
check 'upgrade: started, the job owut_upgrade to that version' '.result[0] == 0 and .result[1].started == true and .result[1].job.action == "owut_upgrade" and .result[1].job.name == "25.12.6"'
jobwait
check 'upgrade: the job ended by itself, owut'"'"'s exit status' '.result[1].job | .action == "owut_upgrade" and .running == false and .code == 0'
check 'upgrade: its output through sewr-packages job, the command first' '.result[1].output | startswith("$ owut upgrade -v -V 25.12.6\n") and contains("Checks complete, image is valid.")'
check 'upgrade: owut said Installing, nothing took it: handover_failed, not flashing' '.result[1].job.code == 0 and .result[1].job.handover_failed == true and (.result[1].job | has("flashing") | not)'
expect 'upgrade: owut run with the plain upgrade'"'"'s arguments only' "$ROUTER_SH '[ \"\$(cat $T/up-args)\" = \"upgrade -v -V 25.12.6\" ]'"
# sysupgrade took it (upgraded runs as owut ends): flashing
$ROUTER_SH "touch $T/takes"
call "$FW" owut-sewr upgrade '{"version":"25.12.6"}'
jobwait
check 'upgrade: owut ended 0 with upgraded running, flashing said' '.result[1].job.code == 0 and .result[1].job.flashing == true and (.result[1].job | has("handover_failed") | not)'
$ROUTER_SH "pkill -f $T/upgraded; echo 1 > $T/up-rc"
call "$FW" owut-sewr upgrade '{"version":"25.12.6"}'
jobwait
check 'upgrade: owut failing after its hand-over, upgraded running: its exit status, flashing said' '.result[1].job.code == 1 and .result[1].job.running == false and .result[1].job.flashing == true'
$ROUTER_SH "pkill -f $T/upgraded; rm -f $T/takes $T/up-rc; touch $T/takes-late"
# upgraded starting a moment after owut ended: flashing all the same
call "$FW" owut-sewr upgrade '{"version":"25.12.6"}'
jobwait
check 'upgrade: upgraded 2 s after owut ended, flashing said' '.result[1].job.code == 0 and .result[1].job.flashing == true'
$ROUTER_SH "pkill -f $T/upgraded; rm -f $T/takes-late $T/installing"

# upgrade's options: packages added and removed, a root size
$ROUTER_SH "rm -f $T/up-args $T/up-rc; uci -q delete attendedsysupgrade.owut.add; uci -q delete attendedsysupgrade.owut.remove; uci commit attendedsysupgrade"
for a in '"add":"luci"' '"add":["bad name"]' '"add":["luci","luci"]' '"add":["luci"],"remove":["luci"]' '"remove":["-v"]' '"rootfs_size":0' '"rootfs_size":"512"' '"add":[1]'; do
	call "$FW" owut-sewr upgrade "{\"version\":\"25.12.6\",$a}"
	check "upgrade: {$a}: INVALID_ARGUMENT" '.result[0] == 2'
done
call "$FW" owut-sewr upgrade '{"version":"25.12.6","remove":["sewr-test-none"]}'
check 'upgrade: removing a package that is not installed: refused, not_installed (owut would fail its build)' '.result[1] == { "refused": "not_installed", "names": ["sewr-test-none"] }'
$ROUTER_SH "uci set attendedsysupgrade.owut.add='luci-app-x curl'; uci commit attendedsysupgrade"
call "$RD" owut-sewr status
check 'status: the owut section'"'"'s options, as owut splits them' '.result[1].configured == { "add": ["luci-app-x", "curl"] }'
call "$FW" owut-sewr upgrade '{"version":"25.12.6","add":["luci"]}'
check 'upgrade: add set in the owut section too: refused, configured (owut takes it once)' '.result[1] == { "refused": "configured", "option": "add", "value": ["luci-app-x", "curl"] }'
$ROUTER_SH "uci -q delete attendedsysupgrade.owut.add; uci commit attendedsysupgrade"
# set as owut's storex sees it (truthy), with no name left of it
$ROUTER_SH "uci set attendedsysupgrade.owut.add=','; uci add_list attendedsysupgrade.owut.remove=''; uci commit attendedsysupgrade"
call "$RD" owut-sewr status
check 'status: add "," and a list remove with an empty entry: both set, with no names' '.result[1].configured == { "add": [], "remove": [] }'
call "$FW" owut-sewr upgrade '{"version":"25.12.6","add":["luci"]}'
check 'upgrade: add set to nothing but a separator in the owut section: refused, configured' '.result[1].refused == "configured" and .result[1].option == "add"'
$ROUTER_SH "uci -q delete attendedsysupgrade.owut.add; uci -q delete attendedsysupgrade.owut.remove; uci commit attendedsysupgrade"
# the check's packages from other feeds: said by status and sewr notices;
# they go into owut's -r, so a remove in the owut section is refused
$ROUTER_SH "cp $OUT $T/out.before-reinstall"
$ROUTER_SH "cat $T/out.before-reinstall" | jq -c --arg f "$FEED" '.reinstall = [{name: "blocky", feed: $f}, {name: "sewr-web", feed: $f}, {name: "bad name", feed: $f}, {name: "x", feed: "https://x.example/a'"'"'b/packages.adb"}]' |
	$ROUTER_SH "cat > $OUT"
call "$RD" owut-sewr status
check 'status: the packages to reinstall and their feeds, as lines (names apk takes)' ".result[1].reinstall == \"blocky sewr-web\" and .result[1].reinstall_feeds == \"$FEED\""
call "$V" sewr notices
check 'firmware: the packages to reinstall passed on (names and plain feed URLs only)' ".result[1].firmware.check.reinstall == [{\"name\":\"blocky\",\"feed\":\"$FEED\"},{\"name\":\"sewr-web\",\"feed\":\"$FEED\"}]"
$ROUTER_SH "uci set attendedsysupgrade.owut.remove='x'; uci commit attendedsysupgrade"
call "$FW" owut-sewr upgrade '{"version":"25.12.6"}'
check 'upgrade: packages to reinstall and a remove in the owut section: refused, configured' '.result[1] == { "refused": "configured", "option": "remove", "value": ["x"] }'
$ROUTER_SH "uci -q delete attendedsysupgrade.owut.remove; uci commit attendedsysupgrade; mv $T/out.before-reinstall $OUT"
call "$FW" owut-sewr upgrade '{"version":"25.12.6","rootfs_size":512}'
check 'upgrade: a root size, the check older than the image type: refused, unchecked' '.result[1] == { "refused": "unchecked" }'
$ROUTER_SH "sed -i 's/\"missing\":\[\]/\"missing\":[],\"sutype\":\"sysupgrade\",\"fstype\":\"squashfs\"/' $OUT"
call "$FW" owut-sewr upgrade '{"version":"25.12.6","rootfs_size":512}'
check 'upgrade: a root size for a raw flash layout: refused, no_rootfs_size' '.result[1] == { "refused": "no_rootfs_size", "sutype": "sysupgrade" }'
$ROUTER_SH "sed -i 's/\"sutype\":\"sysupgrade\"/\"sutype\":\"combined\",\"rootfs_max\":512/' $OUT"
call "$RD" owut-sewr status
check 'status: the image type, root file system, the server'"'"'s largest root size' '.result[1].sutype == "combined" and .result[1].fstype == "squashfs" and .result[1].rootfs_max == 512'
call "$FW" owut-sewr upgrade '{"version":"25.12.6","rootfs_size":513}'
check 'upgrade: over the server'"'"'s largest root size: refused, rootfs_size_max' '.result[1] == { "refused": "rootfs_size_max", "max": 512 }'
# blocked by packages it removes: no longer blocked
$ROUTER_SH "sed -i 's/\"blocked\":false,\"missing\":\[\]/\"blocked\":true,\"missing\":[\"owut\",\"uhttpd\"]/' $OUT"
call "$FW" owut-sewr upgrade '{"version":"25.12.6","remove":["uhttpd"]}'
check 'upgrade: blocked, one of the two missing removed: still blocked, by the other' '.result[1] == { "refused": "blocked", "missing": ["owut"] }'
call "$FW" owut-sewr upgrade '{"version":"25.12.6","add":["luci","curl"],"remove":["owut","uhttpd"],"rootfs_size":512}'
check 'upgrade: every missing package removed, packages added, a root size: started' '.result[1].started == true and .result[1].job.action == "owut_upgrade"'
jobwait
check 'upgrade: its output, the command with the options first' '.result[1].output | startswith("$ owut upgrade -v -V 25.12.6 -a luci,curl -r owut,uhttpd -S 512\n")'
expect 'upgrade: owut run with -a, -r and -S as one argument each' "$ROUTER_SH '[ \"\$(cat $T/up-args)\" = \"upgrade -v -V 25.12.6 -a luci,curl -r owut,uhttpd -S 512\" ]'"
$ROUTER_SH "sed -i 's/\"blocked\":true,\"missing\":\[\"owut\",\"uhttpd\"\]/\"blocked\":false,\"missing\":[]/' $OUT"
# held after its check line: stop refused (sysupgrade flashes outside the job)
$ROUTER_SH "rm -f $T/up-rc; touch $T/hold2"
call "$FW" owut-sewr upgrade '{"version":"25.12.6"}'
sleep 2
call "$FW" sewr-packages stop
check 'upgrade handed over: stop refused, flashing' '.result[1].refused == "flashing" and .result[1].job.running == true'
$ROUTER_SH "rm -f $T/hold2"
jobwait

# owut handing over as stop sends its signal (the check line said on
# SIGTERM, sysupgrade taking it): the runner says flashing, not stopped
$ROUTER_SH "touch $T/hold $T/term-over $T/takes"
call "$FW" owut-sewr upgrade '{"version":"25.12.6"}'
sleep 2
call "$FW" sewr-packages stop
jobwait
check 'upgrade: handed over as stop came, the runner says flashing, not stopped' '.result[1].job.flashing == true and (.result[1].job | has("stopped") | not)'
$ROUTER_SH "pkill -f $T/upgraded; rm -f $T/hold $T/term-over $T/takes"

# held: running (another start busy), then sewr-packages stop ends it
$ROUTER_SH "rm -f $T/up-rc; touch $T/hold"
call "$FW" owut-sewr upgrade '{"version":"25.12.6"}'
sleep 1
call "$FW" sewr-packages job
check 'upgrade: running while owut runs (its runner the job'"'"'s)' '.result[1].job.running == true and .result[1].job.action == "owut_upgrade"'
call "$FW" sewr-packages start '{"action":"update"}'
check 'upgrade running: an apk job is busy' '.result[1].refused == "busy" and .result[1].job.action == "owut_upgrade"'
call "$FW" sewr-packages stop
check 'upgrade: sewr-packages stop ends it, the reply the runner'"'"'s end' '.result[1].stopped == true and .result[1].job.running == false and .result[1].job.stopped == true'
jobwait
check 'upgrade: stopped, owut gone' '.result[1].job.stopped == true'
expect 'upgrade: no owut left running' "! $ROUTER_SH 'pgrep -f \"/usr/bin/owut upgrade\" >/dev/null'"
$ROUTER_SH "rm -f $T/hold"

# the runner runs only the job owut-sewr wrote
expect 'runner: a job it wasn'"'"'t given, exit 2, owut not run' "$ROUTER_SH 'rm -f $T/up-args; ucode /usr/libexec/sewr-owut/upgrade 0123456789abcdef0123456789abcdef 25.12.6 >/dev/null 2>&1; [ \$? = 2 ] && [ ! -e $T/up-args ]'"
# the runner reads the options again: a job file with ones owut-sewr doesn't take
J3=00112233445566778899aabbccddeeff
expect 'runner: a job whose options it does not take, exit 2, owut not run' "$ROUTER_SH 'rm -f $T/up-args; cp /var/run/rpcd/sewr-packages/job $T/job.saved; printf \"{\\\"id\\\":\\\"$J3\\\",\\\"action\\\":\\\"owut_upgrade\\\",\\\"name\\\":\\\"25.12.6\\\",\\\"started\\\":1,\\\"owut\\\":{\\\"add\\\":[\\\"a b\\\"]}}\" > /var/run/rpcd/sewr-packages/job; ucode /usr/libexec/sewr-owut/upgrade $J3 25.12.6 >/dev/null 2>&1; rc=\$?; mv $T/job.saved /var/run/rpcd/sewr-packages/job; [ \$rc = 2 ] && [ ! -e $T/up-args ]'"

# packages from other feeds, the runner run as rpcd's (the test's job
# directory, check, feeds and installed packages): owut with
# --repositories-mode disable, them in -r after the job's own, and -I a
# first-boot script that reinstalls them; each entry checked again
J4=44444444444444444444444444444444
$ROUTER_SH "cat > $T/owut-ri; chmod 755 $T/owut-ri" <<EOF
#!/bin/sh
# an owut with --repositories-mode
echo "\$*" > $T/ri-args
while [ \$# -gt 0 ]; do [ "\$1" = -I ] && { cp "\$2" $T/ri-script; ls -l "\$2" | cut -c1-10 > $T/ri-mode; }; shift; done
echo "Status:   queued"
EOF
printf '%s' "$FEEDPKGS" | jq -c --arg f "$FEED" '{ reinstall: (map({ name: ., feed: $f }) + [{ name: "bad name", feed: $f }, { name: "not-installed", feed: $f }, { name: "unlisted", feed: "https://unlisted.example/packages.adb" }, { name: "blocky", feed: $f }]) }' |
	$ROUTER_SH "cat > $T/ri-check.json"
$ROUTER_SH "mkdir -p $T/pk; for n in $(printf '%s' "$FEEDPKGS" | jq -r 'join(" ")') unlisted uhttpd; do : > $T/pk/\$n.list; done
	printf '$FEED\n' > $T/repos/custom.list
	printf '{\"id\":\"$J4\",\"action\":\"owut_upgrade\",\"name\":\"25.12.6\",\"started\":1,\"owut\":{\"remove\":[\"uhttpd\",\"blocky\"]}}\n' > $T/run/sewr-packages/job"
runner() {
	$ROUTER_SH "rm -f $T/ri-args $T/ri-script $T/run/sewr-packages/status; env SEWR_OWUT_OWUT=${RI_OWUT:-$T/owut-ri} SEWR_OWUT_OUT=$T/ri-check.json SEWR_OWUT_REPOS=$T/repos SEWR_OWUT_PACKAGES=$T/pk \
		ucode -L '$T/lib/*.uc' /usr/libexec/sewr-owut/upgrade $J4 25.12.6 > $T/ri-out 2>&1; echo \$? > $T/ri-rc"
}
runner
RPKGS=$(printf '%s' "$FEEDPKGS" | jq -r 'map(select(. != "blocky")) | join(",")')
RNAMES=$(printf '%s' "$FEEDPKGS" | jq -r 'map(select(. != "blocky")) | join(" ")')
RCMD="upgrade -v -V 25.12.6 --repositories-mode disable -r uhttpd,blocky,$RPKGS -I $T/run/sewr-packages/owut-reinstall.sh"
expect 'reinstall: the command said first, as run' "$ROUTER_SH '[ \"\$(sed -n 1p $T/ri-out)\" = \"\\\$ owut $RCMD\" ] && [ \"\$(cat $T/ri-args)\" = \"$RCMD\" ] && [ \"\$(cat $T/ri-rc)\" = 0 ]'"
expect 'reinstall: its status written (owut ended 0)' "$ROUTER_SH 'grep -q \"\\\"code\\\": *0\" $T/run/sewr-packages/status'"
expect 'reinstall: the script root'"'"'s only' "$ROUTER_SH '[ \"\$(cat $T/ri-mode)\" = -rw------- ]'"
expect 'reinstall: the script names the feed and the packages, single-quoted, nothing else of the list' "$ROUTER_SH 'grep -qxF \"'\"'\"' sewr-owut-reinstall '\"'\"'$FEED'\"'\"' '\"'\"'$RNAMES'\"'\"' </dev/null >/dev/null 2>&1 &\" $T/ri-script && ! grep -qE \"bad name|not-installed|unlisted\" $T/ri-script && [ \"\$(tail -n1 $T/ri-script)\" = \"exit 0\" ] && sh -n $T/ri-script'"
# the script as uci-defaults runs it (sourced in a subshell, deleted if
# that ends 0), with stand-ins for setsid, uclient-fetch, apk and logger
$ROUTER_SH "mkdir -p $T/sb; for c in uclient-fetch apk logger; do printf '#!/bin/sh\necho \"%s \$*\" >> $T/sb.log\n' \$c > $T/sb/\$c; done
	printf '#!/bin/sh\nexec \"\$@\"\n' > $T/sb/setsid; chmod 755 $T/sb/*
	printf '$FEED\n' > /etc/apk/repositories.d/sewr-owut-test.list
	cd $T && PATH=$T/sb:\$PATH sh -c '( . ./ri-script ) && echo ok' > $T/sb.rc; sleep 2"
expect 'first boot: the uci-defaults script ends 0 at once (so it is deleted)' "$ROUTER_SH '[ \"\$(cat $T/sb.rc)\" = ok ]'"
expect 'first boot: the feed asked, then apk update and apk add by name, logged' "$ROUTER_SH 'grep -qxF \"uclient-fetch -q -T 15 -O /dev/null $FEED\" $T/sb.log && [ \"\$(grep ^apk $T/sb.log)\" = \"\$(printf \"apk update\\napk add -- $RNAMES\")\" ] && grep -q \"^logger -t sewr-owut-reinstall -p daemon.info reinstalled: \" $T/sb.log'"
$ROUTER_SH "rm -f /etc/apk/repositories.d/sewr-owut-test.list $T/sb.log; cd $T && PATH=$T/sb:\$PATH sh -c '( . ./ri-script ) && echo ok' > $T/sb.rc; sleep 2"
expect 'first boot: the feed not listed any more, logged, nothing installed' "$ROUTER_SH '! grep -q ^apk $T/sb.log && grep -q \"daemon.err $FEED is not in /etc/apk/repositories.d\" $T/sb.log'"
# an owut without --repositories-mode: not passed; no feed listed: nothing reinstalled, no -I
$ROUTER_SH "grep -v repositories-mode $T/owut-ri > $T/owut-old; chmod 755 $T/owut-old"
RI_OWUT=$T/owut-old; runner; RI_OWUT=
expect 'reinstall: an owut without --repositories-mode, the option left out' "$ROUTER_SH '[ \"\$(cat $T/ri-args)\" = \"upgrade -v -V 25.12.6 -r uhttpd,blocky,$RPKGS -I $T/run/sewr-packages/owut-reinstall.sh\" ]'"
$ROUTER_SH "rm $T/repos/custom.list"
runner
expect 'reinstall: the feed no longer listed, nothing reinstalled, no script' "$ROUTER_SH '[ \"\$(cat $T/ri-args)\" = \"upgrade -v -V 25.12.6 --repositories-mode disable -r uhttpd,blocky\" ] && [ ! -e $T/run/sewr-packages/owut-reinstall.sh ]'"
# more than 64: refused
$ROUTER_SH "printf '$FEED\n' > $T/repos/custom.list; i=0; l=; while [ \$i -lt 65 ]; do : > $T/pk/p\$i.list; l=\"\$l{\\\"name\\\":\\\"p\$i\\\",\\\"feed\\\":\\\"$FEED\\\"},\"; i=\$((i+1)); done; printf '{\"reinstall\":[%s{}]}' \"\$l\" > $T/ri-check.json"
runner
expect 'reinstall: more than 64, refused (exit 2), owut not run' "$ROUTER_SH '[ \"\$(cat $T/ri-rc)\" = 2 ] && [ ! -e $T/ri-args ]'"
$ROUTER_SH "rm -f $T/run/sewr-packages/job $T/run/sewr-packages/status"
$ROUTER_SH "mv $T/owut.real /usr/bin/owut"

# --- the cron line

# a crontab with blank lines, comments and other jobs: kept byte for byte
$ROUTER_SH "printf '# m h dom mon dow command\n\n17 * * * * /usr/bin/other\n\n\n5 3 * * * /usr/bin/another  # spaced\n' > $T/crontab; cp $T/crontab $T/crontab.orig"
$ROUTER_SH "SEWR_OWUT_CRONTAB=$T/crontab ucode /usr/libexec/sewr-owut/check install; SEWR_OWUT_CRONTAB=$T/crontab ucode /usr/libexec/sewr-owut/check install"
expect 'install: one daily line added, twice the same' "$ROUTER_SH '[ \"\$(grep -c sewr-owut/check $T/crontab)\" = 1 ] && grep -q \"^41 4 \\* \\* \\* /usr/libexec/sewr-owut/check\$\" $T/crontab'"
expect 'install: everything else byte for byte (blank lines too)' "$ROUTER_SH 'grep -v sewr-owut/check $T/crontab | cmp -s - $T/crontab.orig'"
$ROUTER_SH "SEWR_OWUT_CRONTAB=$T/crontab SEWR_OWUT_OUT=$T/out.json ucode /usr/libexec/sewr-owut/check remove"
expect 'remove: the line and the check'"'"'s file gone, the crontab as it was' "$ROUTER_SH 'cmp -s $T/crontab $T/crontab.orig && [ ! -e $T/out.json ]'"
# no newline at the end: kept so on removal, one added before the line
$ROUTER_SH "printf '17 * * * * /usr/bin/other' > $T/crontab; SEWR_OWUT_CRONTAB=$T/crontab ucode /usr/libexec/sewr-owut/check install"
expect 'install: a last line without its newline gets one before ours' "$ROUTER_SH '[ \"\$(sed -n 1p $T/crontab)\" = \"17 * * * * /usr/bin/other\" ] && [ \"\$(wc -l < $T/crontab)\" = 2 ]'"
# can't be written: exit 1, the crontab untouched
$ROUTER_SH "mkdir -p $T/ro; printf 'x\n' > $T/ro/crontab; mkdir $T/ro/crontab.sewr-owut"
expect 'install: a crontab that can'"'"'t be written, exit 1' "! $ROUTER_SH 'SEWR_OWUT_CRONTAB=$T/ro/crontab ucode /usr/libexec/sewr-owut/check install' && $ROUTER_SH '[ \"\$(cat $T/ro/crontab)\" = x ]'"

# the package's scripts: uci-defaults (first boot, and default_postinst) adds the line
UD=/opt/pkg/sewr-app-owut/root/etc/uci-defaults/90_sewr-app-owut
$ROUTER_SH "printf '17 * * * * /usr/bin/other\n' > $T/crontab; SEWR_OWUT_CRONTAB=$T/crontab sh $UD"
expect 'uci-defaults: the daily line installed' "$ROUTER_SH 'grep -q \"^41 4 .*sewr-owut/check\$\" $T/crontab && grep -q other $T/crontab'"
expect 'uci-defaults: install failing, it fails (kept for the next boot)' "! $ROUTER_SH 'SEWR_OWUT_CRONTAB=$T/ro/crontab sh $UD'"
# the prerm (as the Makefile has it) in an image build (IPKG_INSTROOT): the host's crontab untouched
$ROUTER_SH "sed -n '/^define Package\/\$(PKG_NAME)\/prerm/,/^endef/p' /opt/pkg/sewr-app-owut/Makefile | sed '1d;\$d' | sed 's/\\\$\\\$/\$/g' > $T/prerm
	cp /etc/crontabs/root $T/host-crontab 2>/dev/null || : > $T/host-crontab
	grep -q sewr-owut/check /etc/crontabs/root 2>/dev/null || echo '41 4 * * * /usr/libexec/sewr-owut/check' >> /etc/crontabs/root; cp /etc/crontabs/root $T/host-before"
expect 'prerm with IPKG_INSTROOT set: the running system'"'"'s crontab untouched' "$ROUTER_SH 'mkdir -p $T/instroot && IPKG_INSTROOT=$T/instroot sh $T/prerm && cmp -s /etc/crontabs/root $T/host-before && grep -q IPKG_INSTROOT $T/prerm'"
$ROUTER_SH "cp $T/host-crontab /etc/crontabs/root"
expect 'no postinst of its own (sewr.mk'"'"'s rpcd reload only; uci-defaults adds the line)' "! grep -q 'Package/\$(PKG_NAME)/postinst' $(dirname "$0")/../../sewr-app-owut/Makefile"

[ "$fails" -eq 0 ] && echo 'all ok' || echo "$fails failed"
[ "$fails" -eq 0 ]
