#!/bin/sh
# Checks the sewr-ext rpcd plugin (the definitions other packages add,
# /usr/share/sewr/ext.d/NAME.json, and the guards they name) and its ACL
# over uhttpd's /ubus: who may list them and ask the guards, the reply's
# bounds and keys (a file's text only when the caller doesn't have it by
# its key), each kind of guard, and, where sewr-def-speedtest-monitor is
# installed, its speedtest-monitor-sewr group: installing the package
# gives existing logins nothing (the group isn't named sewr*); granted,
# results read-only for read access, runs and settings for write access;
# the history's argument only a number.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/ext.sh URL
#
#   URL  e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#
# Without ROUTER_SH it only reads (no test is run: runs make real
# traffic). With it, it also puts files of its own into ext.d (names
# starting zz-test-, removed at the end) to check the keys (a file
# touched, apk's database touched) and what the plugin refuses: names
# that aren't NAME.json, a file over 64 KiB, a directory, a link to a
# device, to a file only root may read or into a directory others may
# write, a file others may write, more than 64 definitions; what's past
# 256 KiB of text coming through `get`, a file at a time; and the
# directory itself writable by others (put back at the end).
#
# Needs curl and jq, and the `limited`, `viewer` and `noaccess` logins
# system.sh describes; the root password in PASSWORD, empty by default.
# For the speed test group also `stviewer` (read 'sewr*' and read
# 'speedtest-monitor-sewr') and `stadmin` (read and write both); without
# them that part is skipped.

set -eu
URL=${1:?usage: $0 URL}/ubus
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
DIR=/usr/share/sewr/ext.d
fails=0

call() {
	args=${4:-}
	[ -n "$args" ] || args='{}'
	REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
		curl -s -m 30 "$URL" -H 'Content-Type: application/json' --data-binary @-)
	printf '  %-26s %7s B  %s\n' "$2.$3" "$(printf '%s' "$REPLY" | wc -c)" "$(printf '%s' "$REPLY" | tr '\n' ' ' | cut -c1-100)" >&2
}

check() {
	if printf '%s' "$REPLY" | jq -e "$2" >/dev/null 2>&1; then
		echo "ok   $1"
	else
		echo "FAIL $1: $(printf '%s' "$REPLY" | cut -c1-300)"
		fails=$((fails + 1))
	fi
}

# config_back: speedtest-monitor's config as it was before the history
# checks set history_path (copied back whole; removed if it wasn't there)
config_back() {
	[ -n "${ROUTER_SH:-}" ] || return 0
	$ROUTER_SH 'if [ -e /tmp/zz-test-config ]; then mv /tmp/zz-test-config /etc/config/speedtest-monitor
		elif [ -e /tmp/zz-test-config.none ]; then rm -f /etc/config/speedtest-monitor /tmp/zz-test-config.none; fi' || true
}

login() {
	call $ANON session login "$(jq -nc --arg u "$1" --arg p "$PASSWORD" '{username: $u, password: $p}')"
	printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session // "null"'
}

access() { # SID SCOPE OBJECT FUNCTION
	call "$1" session access "$(jq -nc --arg s "$2" --arg o "$3" --arg f "$4" '{scope: $s, object: $o, function: $f}')"
}

R=$(login root)
S=$(login limited)
V=$(login viewer)
N=$(login noaccess)
[ "$R" != null ] && [ "$S" != null ] && [ "$V" != null ] && [ "$N" != null ] || { echo "can't log in as root, limited, viewer and noaccess, see system.sh" >&2; exit 1; }

# a reply within the plugin's bounds: files with a key of digits, text only within the sizes
BOUNDS='.result[0] == 0 and (.result[1].files | length) <= 65 and ([.result[1].files[].text // "" | length] | add // 0) <= 262144
	and ([.result[1].files[].text // "" | length] | max // 0) <= 65536 and (.result[1].skipped | length) <= 16
	and all(.result[1].files[]; has("error") or (.key | test("^[0-9]+(:[0-9]+)+$")))
	and (.result[1].version | test("^([0-9]+[.][0-9]+[.][0-9]+-r[0-9]+|dev)$"))'

echo "== the ACL"
call "$V" sewr-ext list; check 'list: a read-only login' "$BOUNDS"
call "$N" sewr-ext list; check 'list: a login with the status group only (definitions are package files)' "$BOUNDS"
call "$S" sewr-ext list; check 'list: a write login' "$BOUNDS"
call $ANON sewr-ext list; check 'list: not signed in: denied' '.error.code == -32002'
call "$V" sewr-ext list '{"dir":"/etc"}'; check 'list: no other arguments (no other directory)' '.result == [2]'
call "$N" sewr-ext guards '{"guards":[{"kind":"uci","value":"network"}]}'; check 'guards: a login with the status group only' '.result[1].answers == [true]'
call $ANON sewr-ext guards '{"guards":[]}'; check 'guards: not signed in: denied' '.error.code == -32002'
call "$V" sewr-ext guards '{"guards":[],"session":"x"}'; check 'guards: no other arguments' '.result == [2]'
call "$V" sewr-ext nosuch; check 'no other method' '.error != null or .result == [3]'

echo "== keys"
call "$V" sewr-ext list
LIST=$REPLY
HAVE=$(printf '%s' "$LIST" | jq -c '{have: [.result[1].files[] | select(has("key")) | {name, key}]}')
call "$V" sewr-ext list "$HAVE"
check 'what the caller has by its key: the key only, no text' "(.result[1].files | length) == ($(printf '%s' "$LIST" | jq '.result[1].files | length'))
	and all(.result[1].files[]; has(\"error\") or (has(\"text\") | not))"
WRONG=$(printf '%s' "$HAVE" | jq -c '.have |= map(.key = "1:2")')
call "$V" sewr-ext list "$WRONG"; check 'by another key: the text' 'all(.result[1].files[]; has("error") or has("text") or .more == true)'
for h in '{"have":"x"}' '{"have":[{"name":"../x.json","key":"1"}]}' '{"have":[{"name":"a.json","key":"1:x"}]}' '{"have":[{"name":"a.json"}]}' "{\"have\":$(jq -nc '[range(65) | {name: "a.json", key: "1"}]')}"; do
	call "$V" sewr-ext list "$h"; check "have refused: $(printf '%s' "$h" | cut -c1-50)" '.result == [2] or .error != null'
done

echo "== guards"
G='{"guards":[{"kind":"file","value":"/sbin/procd"},{"kind":"file","value":"/usr/bin/zz-none"},{"kind":"uci","value":"network"},{"kind":"uci","value":"zz-none"},
	{"kind":"ubus","value":"session"},{"kind":"ubus","value":"zz.none"},{"kind":"feature","value":"hostapd:zz"},{"kind":"zzKind","value":"x"},
	{"kind":"file","value":"/etc/shadow"},{"kind":"file","value":"/usr/../etc/shadow"},{"kind":"file","value":"/usr/bin/a b"},{"kind":"file","value":"/usr/bin/*"},
	{"kind":"uci","value":"../shadow"},{"kind":"ubus","value":"a b"},{"kind":"netifdProto","value":"-x"},{"kind":"file"},5,{"kind":"file","value":"/etc/init.d/rpcd"}]}'
call "$V" sewr-ext guards "$G"
check 'each answered in order: present, absent, unknown kinds and features, values it won'"'"'t check' \
	'.result[1].answers == [true, false, true, false, true, false, null, null, null, null, null, null, null, null, null, null, null, true]'
call "$V" sewr-ext guards '{"guards":[{"kind":"netifdProto","value":"static"}]}'
check 'netifdProto: answered (null without netifd, as in the dev container)' '.result[1].answers | length == 1 and (.[0] == true or .[0] == null)'
call "$V" sewr-ext guards '{"guards":[{"kind":"feature","value":"hostapd:eap"},{"kind":"feature","value":"hostapd:eap"},{"kind":"feature","value":"wpa_supplicant:sae"}]}'
check 'feature: true or false (false without the program), the same twice' '(.result[1].answers | length == 3) and (.result[1].answers | all(type == "boolean")) and .result[1].answers[0] == .result[1].answers[1]'
call "$V" sewr-ext guards "{\"guards\":$(jq -nc '[range(257) | {kind: "uci", value: "network"}]')}"; check 'more than 256: refused' '.result == [2]'
call "$V" sewr-ext guards "{\"guards\":$(jq -nc '[range(256) | {kind: "uci", value: "network"}]')}"; check '256: answered' '.result[1].answers | length == 256'
call "$V" sewr-ext guards '{"guards":"x"}'; check 'not a list: refused' '.result == [2] or .error != null'

call "$R" sewr-ext list
if printf '%s' "$REPLY" | jq -e '.result[1].files[] | select(.name == "speedtest-monitor.json")' >/dev/null 2>&1; then
	echo "== sewr-def-speedtest-monitor's page and group"
	check 'its definition is listed as text' '.result[1].files[] | select(.name == "speedtest-monitor.json") | .text | fromjson | .id == "speedtest-monitor" and .sewr == 2'
	H='/usr/bin/speedtest-monitor history 604800'
	# installing the package widened no login: its group isn't sewr*
	access "$V" file "$H" exec; check 'viewer (read sewr*): no history' '.result[1].access == false'
	access "$V" uci speedtest-monitor read; check 'viewer: no settings' '.result[1].access == false'
	access "$S" file '/usr/bin/speedtest-monitor start librespeed' exec; check 'limited (write sewr*): no run' '.result[1].access == false'
	access "$S" file '/usr/bin/speedtest-monitor latest' exec; check 'limited: no latest results' '.result[1].access == false'
	access "$S" uci speedtest-monitor write; check 'limited: no settings' '.result[1].access == false'
	call "$S" file exec '{"command":"/usr/bin/speedtest-monitor","params":["history","604800"]}'; check 'limited: no file exec at all' '.error.code == -32002'

	call $ANON session login "$(jq -nc --arg p "$PASSWORD" '{username: "stviewer", password: $p}')"; SV=$(printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session // "null"')
	call $ANON session login "$(jq -nc --arg p "$PASSWORD" '{username: "stadmin", password: $p}')"; SA=$(printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session // "null"')
	if [ "$SV" = null ] || [ "$SA" = null ]; then
		echo "-- no stviewer and stadmin logins: the granted group not checked"
	else
		access "$SV" file "$H" exec; check 'granted read: the history' '.result[1].access == true'
		access "$SV" file '/usr/bin/speedtest-monitor latest' exec; check 'granted read: the latest results (the Overview card)' '.result[1].access == true'
		access "$SV" file /var/run/speedtest-monitor/status read; check 'granted read: the running test' '.result[1].access == true'
		access "$SV" file /usr/bin/iperf3 list; check 'granted read: whether a client is installed' '.result[1].access == true'
		access "$SV" uci speedtest-monitor read; check 'granted read: the settings, read' '.result[1].access == true'
		access "$SV" uci speedtest-monitor write; check 'granted read: the settings, not written' '.result[1].access == false'
		access "$SV" file '/usr/bin/speedtest-monitor start librespeed' exec; check 'granted read: no run' '.result[1].access == false'
		access "$SV" file '/usr/bin/speedtest-monitor servers' exec; check 'granted read: no server list download' '.result[1].access == false'
		access "$SV" file '/usr/bin/speedtest-monitor run librespeed' exec; check 'granted read: no foreground run' '.result[1].access == false'
		access "$SV" file /etc/shadow read; check 'granted read: no other file' '.result[1].access == false'
		call "$SV" file exec '{"command":"/usr/bin/speedtest-monitor","params":["history","604800"]}'
		check 'granted read: history runs' '.result[0] == 0 and .result[1].code == 0'
		call "$SV" file exec '{"command":"/usr/bin/speedtest-monitor","params":["latest"]}'
		check 'granted read: latest runs' '.result[0] == 0 and .result[1].code == 0'
		if [ -n "${ROUTER_SH:-}" ]; then
			# a method's newest line each, by the method's first run; a history of two methods
			# (the config itself kept as it was: a commit from the command line
			# writes it again without its comments, which the watch on the
			# configs would show as changed outside sewr)
			$ROUTER_SH 'if [ -e /etc/config/speedtest-monitor ]; then cp -p /etc/config/speedtest-monitor /tmp/zz-test-config; else : > /tmp/zz-test-config.none; fi'
			trap config_back EXIT
			$ROUTER_SH 'h=/tmp/zz-test-history; printf "# ts method status\n1\ta\told\n2\tb\tok\n3\ta\tnew\n" > $h; uci set speedtest-monitor.main.history_path=$h; uci commit speedtest-monitor'
			call "$SV" file exec '{"command":"/usr/bin/speedtest-monitor","params":["latest"]}'
			check 'latest: the header, then the newest line of each method' '.result[1].stdout == "# ts method status\n3\ta\tnew\n2\tb\tok\n"'
			$ROUTER_SH 'printf "# ts method status\n" > /tmp/zz-test-history'
			call "$SV" file exec '{"command":"/usr/bin/speedtest-monitor","params":["latest"]}'
			check 'latest: a header alone: the header' '.result[1].code == 0 and .result[1].stdout == "# ts method status\n"'
			$ROUTER_SH 'printf "# ts method status\ngarbage\n\n5\t\tno method\n4\ta\tok\n" > /tmp/zz-test-history'
			call "$SV" file exec '{"command":"/usr/bin/speedtest-monitor","params":["latest"]}'
			check 'latest: a line without a method is no method of its own' '.result[1].code == 0 and .result[1].stdout == "# ts method status\n4\ta\tok\n"'
			# past rpcd's limit: capped holds the newest rows, plain use all of them
			$ROUTER_SH 'awk "BEGIN { print \"# ts name\"; for (i = 1; i <= 9000; i++) printf \"%d\t%0140d\n\", 2000000000 + i, i }" > /tmp/zz-test-history'
			call "$SV" file exec '{"command":"/usr/bin/speedtest-monitor","params":["history","604800","capped"]}'
			check 'history capped: under the limit, whole rows, the newest last' '.result[1].code == 0 and (.result[1].stdout | length) <= 205000 and (.result[1].stdout | length) > 200000 and (.result[1].stdout | startswith("# ts name\n")) and (.result[1].stdout | endswith("0009000\n")) and (.result[1].stdout | split("\n") | .[1:-1] | all(length == 151))'
			REPLY=$($ROUTER_SH '/usr/bin/speedtest-monitor history 604800 | wc -l'); check 'history without capped: every row' '. == 9001'
			REPLY=$($ROUTER_SH '/usr/bin/speedtest-monitor history | wc -l'); check 'history without seconds: every row' '. == 9001'
			call "$SV" file exec '{"command":"/usr/bin/speedtest-monitor","params":["history","604800","other"]}'
			check 'history: another third argument is refused' '.result[1].code == 2'
			$ROUTER_SH 'rm -f /tmp/zz-test-history'
			call "$SV" file exec '{"command":"/usr/bin/speedtest-monitor","params":["latest"]}'
			check 'latest: no history yet: nothing, and no failure' '.result[1].code == 0 and ((.result[1].stdout // "") == "")'
			config_back; trap - EXIT
		fi
		# the argument goes into shell arithmetic: only digits (a name there
		# would be a variable of the root shell, an assignment sets one)
		for a in 'PATH=/tmp' 'x' '1+1' '-1' '' '0x10' 'a[1]' '1 '; do
			call "$SV" file exec "$(jq -nc --arg a "$a" '{command: "/usr/bin/speedtest-monitor", params: ["history", $a]}')"
			check "history '$a': refused before any arithmetic" '.result[0] == 0 and .result[1].code == 2 and ((.result[1].stdout // "") == "")'
		done
		# leading zeros: digits, but ash's arithmetic reads them as octal (08 an error)
		for a in 08 0010 0; do
			call "$SV" file exec "$(jq -nc --arg a "$a" '{command: "/usr/bin/speedtest-monitor", params: ["history", $a]}')"
			check "history $a: taken as decimal seconds" '.result[0] == 0 and .result[1].code == 0 and (.result[1].stdout | startswith("#"))'
		done
		call "$SV" file exec '{"command":"/usr/bin/speedtest-monitor","params":["start","librespeed"]}'
		check 'granted read: a run is refused by rpcd (nothing starts)' '.result == [6]'
		call "$SV" file exec '{"command":"/usr/bin/speedtest-monitor","params":["cron"]}'
		check 'granted read: other commands of the script refused' '.result == [6]'
		access "$SA" file '/usr/bin/speedtest-monitor start librespeed' exec; check 'granted write: may run a test' '.result[1].access == true'
		access "$SA" file '/usr/bin/speedtest-monitor start iperf3' exec; check 'granted write: may run an iperf3 test' '.result[1].access == true'
		access "$SA" file '/usr/bin/speedtest-monitor start x' exec; check 'granted write: only the two methods' '.result[1].access == false'
		access "$SA" uci speedtest-monitor write; check 'granted write: may change the settings' '.result[1].access == true'
		access "$SA" file '/usr/bin/speedtest-monitor scheduled' exec; check 'granted write: not the scheduled run' '.result[1].access == false'
	fi
	call "$N" file exec "{\"command\":\"/usr/bin/speedtest-monitor\",\"params\":[\"history\",\"604800\"]}"
	check 'noaccess: no history' '.error.code == -32002'
	call $ANON file exec "{\"command\":\"/usr/bin/speedtest-monitor\",\"params\":[\"history\",\"604800\"]}"
	check 'not signed in: no history' '.error.code == -32002'
else
	echo "-- sewr-def-speedtest-monitor's page isn't installed: its group not checked"
fi

if [ -n "${ROUTER_SH:-}" ]; then
	# the program's own answer: 0 has it, 1 hasn't; any other end says nothing
	# of the build (a stub where there's no hostapd, the dev container)
	if $ROUTER_SH '[ ! -e /usr/sbin/hostapd ]'; then
		$ROUTER_SH 'printf "#!/bin/sh\ncase \$1 in -vsae) exit 0;; -veap) exit 1;; -vowe) kill -9 \$\$;; esac\nexit 1\n" > /usr/sbin/hostapd; chmod +x /usr/sbin/hostapd'
		call "$V" sewr-ext guards '{"guards":[{"kind":"feature","value":"hostapd:sae"},{"kind":"feature","value":"hostapd:eap"},{"kind":"feature","value":"hostapd:owe"}]}'
		check 'feature: has it, hasn'"'"'t, and a run that says nothing is unknown' '.result[1].answers == [true, false, null]'
		$ROUTER_SH 'rm -f /usr/sbin/hostapd'
	fi
	echo "== module: a kernel module, built in, loaded or there to load"
	# a container runs the host's kernel, which has no directory here: what
	# it can't tell is unknown, and a link makes the image's its own
	REL=$($ROUTER_SH 'cat /proc/sys/kernel/osrelease')
	if $ROUTER_SH "[ -e /lib/modules/$REL/.sewr-test ]"; then
		echo "FAIL devices.sh's stand-ins are on the router (KEEP=1): run it without KEEP first" >&2
		exit 1
	fi
	mods='{"guards":[{"kind":"module","value":"8021q"},{"kind":"module","value":"zz_no_such"},{"kind":"module","value":"zz_test_ko"},{"kind":"module","value":"zz-test-ko"}]}'
	if $ROUTER_SH "[ ! -e /lib/modules/$REL ]"; then
		call "$V" sewr-ext guards "$mods"
		check 'no directory of the running kernel: nothing can be told of what isn'"'"'t loaded' '.result[1].answers == [null, null, null, null]'
		$ROUTER_SH "ln -s \$(ls -d /lib/modules/*/ | head -1) /lib/modules/$REL; printf x > /lib/modules/$REL/zz_test_ko.ko"
		call "$V" sewr-ext guards "$mods"
		check 'built in, absent, there to load, and - and _ the same' '.result[1].answers == [true, false, true, true]'
		LOADED=$($ROUTER_SH "while read -r m rest; do grep -q \"\$m.ko\" /lib/modules/$REL/modules.builtin || { [ -e /lib/modules/$REL/\$m.ko ] || { echo \$m; break; }; }; done < /proc/modules")
		if [ -n "$LOADED" ]; then
			call "$V" sewr-ext guards "{\"guards\":[{\"kind\":\"module\",\"value\":\"$LOADED\"}]}"
			check "loaded, in neither list ($LOADED)" '.result[1].answers == [true]'
		fi
		$ROUTER_SH "mv /lib/modules/$REL/modules.builtin /tmp/zz-test-builtin"
		call "$V" sewr-ext guards "$mods"
		check 'no list of what'"'"'s built in: only what'"'"'s there is told, and absent never' '.result[1].answers == [null, null, true, true]'
		$ROUTER_SH "head -c 300000 /dev/zero | tr '\\0' x > /lib/modules/$REL/modules.builtin"
		call "$V" sewr-ext guards "$mods"
		check 'a list larger than any of ours: not read to a false answer' '.result[1].answers == [null, null, true, true]'
		$ROUTER_SH "mv /tmp/zz-test-builtin /lib/modules/$REL/modules.builtin; rm -f /lib/modules/$REL/zz_test_ko.ko /lib/modules/$REL"
	else
		call "$V" sewr-ext guards "$mods"
		check 'a real kernel: 8021q answered, the made-up one absent' '(.result[1].answers[0] | type) == "boolean" and .result[1].answers[1] == false'
	fi
	for v in '../../etc/passwd' 'a/b' 'a.ko' '' 'a b' '$(id)' "$(printf 'x%.0s' $(seq 1 60))"; do
		call "$V" sewr-ext guards "$(jq -nc --arg v "$v" '{guards: [{kind: "module", value: $v}]}')"
		check "module '$(printf %.20s "$v")': not a module's name: unknown" '.result[1].answers == [null]'
	done
	echo "== a login with list but not get"
	$ROUTER_SH "cat > /usr/share/rpcd/acl.d/zz-test-sewr.json" <<'ACL'
{ "zz-test-sewr": { "description": "ext.sh's", "read": { "ubus": { "session": [ "access" ], "sewr-ext": [ "list" ] } } } }
ACL
	$ROUTER_SH "chmod 644 /usr/share/rpcd/acl.d/zz-test-sewr.json
		uci -q delete rpcd.zzlist; uci set rpcd.zzlist=login; uci set rpcd.zzlist.username=zzlist; uci set rpcd.zzlist.password='\$p\$root'
		uci add_list rpcd.zzlist.read=zz-test-sewr; uci commit rpcd; /etc/init.d/rpcd restart" >/dev/null 2>&1
	sleep 2
	# the sessions went with the restart
	R=$(login root); S=$(login limited); V=$(login viewer); N=$(login noaccess)
	L=$(login zzlist)
	call "$L" sewr-ext list; check 'list: answered' '.result[0] == 0'
	call "$L" sewr-ext get '{"name":"speedtest-monitor.json"}'; check 'get: uhttpd says what it says of a session gone (so the client asks)' '.error.code == -32002'
	access "$L" ubus sewr-ext get; check 'and session access tells them apart: the session lives, without get' '.result[1].access == false'
	$ROUTER_SH "rm -f /usr/share/rpcd/acl.d/zz-test-sewr.json; uci -q delete rpcd.zzlist; uci commit rpcd; /etc/init.d/rpcd restart" >/dev/null 2>&1
	sleep 2
	R=$(login root); S=$(login limited); V=$(login viewer); N=$(login noaccess)

	echo "== what the plugin refuses (files of its own in $DIR)"
	cleanup() {
		config_back
		$ROUTER_SH "rm -rf $DIR/zz-test-* $DIR/ZZ-TEST.json $DIR/.zz-test.json /usr/share/zz-test-priv /usr/share/zz-test-anc /tmp/zz-test-pub; chmod 0755 $DIR" || true
	}
	trap cleanup EXIT
	$ROUTER_SH "
		set -e
		page() { printf '{\"sewr\":2,\"id\":\"%s\",\"contribute\":[{\"slot\":\"menu\",\"title\":\"T\",\"blocks\":[{\"type\":\"text\",\"text\":\"%s\"}]}]}' \"\$1\" \"\${2:-x}\" > $DIR/\$1.json; }
		page zz-test-ok
		printf x > $DIR/ZZ-TEST.json
		printf x > $DIR/zz-test-a.txt
		printf x > $DIR/.zz-test.json
		page zz-test-big \$(head -c 70000 /dev/zero | tr '\\0' a)
		mkdir $DIR/zz-test-dir.json
		ln -s /dev/zero $DIR/zz-test-dev.json
		mkdir -m 0755 /usr/share/zz-test-priv
		printf secret > /usr/share/zz-test-priv/secret; chmod 0600 /usr/share/zz-test-priv/secret
		ln -s /usr/share/zz-test-priv/secret $DIR/zz-test-secret.json
		mkdir -m 0777 /usr/share/zz-test-anc; mkdir -m 0755 /usr/share/zz-test-anc/sub
		page zz-test-ok3; mv $DIR/zz-test-ok3.json /usr/share/zz-test-anc/sub/def.json; chmod 0644 /usr/share/zz-test-anc/sub/def.json
		ln -s /usr/share/zz-test-anc/sub/def.json $DIR/zz-test-anc.json
		mkdir -m 0777 /tmp/zz-test-pub
		page zz-test-ok2; mv $DIR/zz-test-ok2.json /tmp/zz-test-pub/def.json; chmod 0644 /tmp/zz-test-pub/def.json
		ln -s /tmp/zz-test-pub/def.json $DIR/zz-test-pub.json
		ln -s /tmp/zz-test-pub $DIR/zz-test-pubdir.json
		page zz-test-writable; chmod 0666 $DIR/zz-test-writable.json
	"
	call "$V" sewr-ext list
	check 'a valid definition: its text' '.result[1].files[] | select(.name == "zz-test-ok.json") | .text | fromjson | .id == "zz-test-ok"'
	check 'names that are not NAME.json: skipped, hidden files not even listed' '(.result[1].skipped | index("ZZ-TEST.json") != null) and (.result[1].skipped | index("zz-test-a.txt") != null)
		and (.result[1].skipped | index(".zz-test.json") == null) and ([.result[1].files[].name] | index(".zz-test.json") == null)'
	check 'over 64 KiB: refused, no text' '.result[1].files[] | select(.name == "zz-test-big.json") | .error == "too_big" and (has("text") | not)'
	check 'a directory: refused' '.result[1].files[] | select(.name == "zz-test-dir.json") | .error == "not_file"'
	check 'a link to a device: refused' '.result[1].files[] | select(.name == "zz-test-dev.json") | .error == "not_file"'
	check 'a link to a file only root may read: refused, not read' '.result[1].files[] | select(.name == "zz-test-secret.json") | .error == "not_readable" and (has("text") | not)'
	check 'a file others may change: refused' '.result[1].files[] | select(.name == "zz-test-writable.json") | .error == "not_root"'
	check 'a link into a directory others may write (it could be swapped): refused, not read' '.result[1].files[] | select(.name == "zz-test-pub.json") | .error == "unsafe_link" and (has("text") | not)'
	check 'a link to a directory: refused' '.result[1].files[] | select(.name == "zz-test-pubdir.json") | .error == "not_file"'
	check 'a link under a directory others may write, further up: refused, not read' '.result[1].files[] | select(.name == "zz-test-anc.json") | .error == "unsafe_link" and (has("text") | not)'
	check 'bounds' "$BOUNDS"

	echo "== keys as files change"
	call "$V" sewr-ext list
	K1=$(printf '%s' "$REPLY" | jq -r '.result[1].files[] | select(.name == "zz-test-ok.json") | .key')
	OTHER=$(printf '%s' "$REPLY" | jq -c '[.result[1].files[] | select(has("key") and .name != "zz-test-ok.json") | {name, key}]')
	$ROUTER_SH "sleep 1; printf '{}' >> $DIR/zz-test-ok.json"
	call "$V" sewr-ext list "{\"have\":[{\"name\":\"zz-test-ok.json\",\"key\":\"$K1\"}]}"
	check 'a file changed: another key, and its text' ".result[1].files[] | select(.name == \"zz-test-ok.json\") | .key != \"$K1\" and (.text | endswith(\"{}\"))"
	check 'the others keep theirs' "[.result[1].files[] | select(has(\"key\") and .name != \"zz-test-ok.json\") | {name, key}] == $OTHER"
	$ROUTER_SH "touch /lib/apk/db/installed"
	call "$V" sewr-ext list
	check "apk's database changed (an install, a removal): every key changes" "[.result[1].files[] | select(has(\"key\") and .name != \"zz-test-ok.json\") | {name, key}] as \$n | ($OTHER | length) > 0 and all(\$n[]; . as \$f | $OTHER | all(.name != \$f.name or .key != \$f.key))"

	$ROUTER_SH "
		set -e
		rm -rf $DIR/zz-test-*
		i=10
		while [ \$i -lt 20 ]; do
			printf '{\"sewr\":2,\"id\":\"zz-test-%s\",\"text\":\"%s\"}' \$i \$(head -c 30000 /dev/zero | tr '\\0' a) > $DIR/zz-test-\$i.json
			i=\$((i + 1))
		done
	"
	call "$V" sewr-ext list
	check '10 definitions of 30 KiB: at most 256 KiB of text in a reply' "$BOUNDS"
	check 'past 256 KiB: listed with a key and no text, each to be got alone' '[.result[1].files[] | select(.more == true)] as $m | ($m | length) > 0 and all($m[]; (has("text") | not) and (.key | test("^[0-9]+(:[0-9]+)+$")) and (has("error") | not))'
	HAVE=$(printf '%s' "$REPLY" | jq -c '{have: [.result[1].files[] | select(has("key")) | {name, key}]}')
	FIRST=$(printf '%s' "$REPLY" | jq -r '[.result[1].files[] | select(.more == true)][0] | .name, .key')
	NAME=${FIRST%%
*}; KEY=${FIRST#*
}
	call "$V" sewr-ext list "$HAVE"
	check 'the same files past the limit when the caller has every one' '[.result[1].files[] | select(.more == true)] | length > 0'
	check 'and no text at all' '[.result[1].files[] | select(has("text"))] | length == 0'

	echo "== get: a definition past the limit, one at a time"
	call "$V" sewr-ext get "{\"name\":\"$NAME\"}"
	check 'get: the file whole, with the key the list gave' ".result[0] == 0 and .result[1].name == \"$NAME\" and .result[1].key == \"$KEY\" and (.result[1].text | fromjson | .id | startswith(\"zz-test-\"))"
	check 'get: a part stays within a file' '(.result[1].text | length) <= 65536'
	call "$N" sewr-ext get "{\"name\":\"$NAME\"}"; check 'get: the status group is enough, as for list' '.result[0] == 0 and .result[1].key != null'
	call "$S" sewr-ext get "{\"name\":\"$NAME\"}"; check 'get: a write login' '.result[0] == 0'
	call $ANON sewr-ext get "{\"name\":\"$NAME\"}"; check 'get: refused without signing in' '.error.code == -32002'
	access "$V" ubus sewr-ext get; check 'access: granted beside list' '.result[1].access == true'
	$ROUTER_SH "sleep 1; printf ' ' >> $DIR/$NAME"
	call "$V" sewr-ext get "{\"name\":\"$NAME\"}"
	check 'get: a file changed since the list: its new key, which the client sees differs' ".result[1].key != \"$KEY\" and (.result[1].text | endswith(\" \"))"
	$ROUTER_SH "chmod 0666 $DIR/$NAME"
	call "$V" sewr-ext get "{\"name\":\"$NAME\"}"; check 'get: the same checks as list: a file others may change' '.result[1].error == "not_root" and (.result[1] | has("text") | not)'
	$ROUTER_SH "chmod 0644 $DIR/$NAME; mv $DIR/$NAME /tmp/zz-test-moved"
	call "$V" sewr-ext get "{\"name\":\"$NAME\"}"; check 'get: a file gone: said in the reply (NOT_FOUND would read as no plugin)' '.result[0] == 0 and .result[1].error == "not_there"'
	$ROUTER_SH "mv /tmp/zz-test-moved $DIR/$NAME"
	for a in '{}' '{"name":"../../../etc/shadow"}' '{"name":"a"}' '{"name":"A.json"}' '{"name":5}' '{"name":"a/b.json"}'; do
		call "$V" sewr-ext get "$a"; check "get $a: not a name: INVALID_ARGUMENT" '.result == [2]'
	done
	$ROUTER_SH "printf x > $DIR/ZZ-TEST.json"
	call "$V" sewr-ext get '{"name":"ZZ-TEST.json"}'; check 'get: a name list skips isn'"'"'t got' '.result == [2]'
	$ROUTER_SH "rm -f $DIR/ZZ-TEST.json"
	$ROUTER_SH "ln -s /dev/zero $DIR/zz-test-dev.json"
	call "$V" sewr-ext get '{"name":"zz-test-dev.json"}'; check 'get: a link to a device isn'"'"'t read' '.result[1].error == "not_file"'
	$ROUTER_SH "rm -f $DIR/zz-test-dev.json"

	$ROUTER_SH "
		set -e
		rm -rf $DIR/zz-test-*
		i=100
		while [ \$i -lt 166 ]; do
			printf '{}' > $DIR/zz-test-\$i.json
			i=\$((i + 1))
		done
	"
	call "$V" sewr-ext list
	check 'past 64 definitions: left out, said so' '(.result[1].files | length) == 65 and .result[1].files[-1].error == "too_many"'
	LAST=$(printf '%s' "$REPLY" | jq -r '.result[1].files[-1].name')
	call "$V" sewr-ext get "{\"name\":\"$LAST\"}"; check 'get: the 65th, which list leaves out, isn'"'"'t got either' '.result[1].error == "too_many"'

	$ROUTER_SH "rm -rf $DIR/zz-test-*; chmod 0757 $DIR"
	call "$V" sewr-ext list
	check 'a directory others may change: refused, unsafe_dir, nothing listed, the version said' '.result[1].refused == "unsafe_dir" and (.result[1] | has("files") | not) and (.result[1].version | type) == "string"'
	call "$V" sewr-ext get '{"name":"speedtest-monitor.json"}'
	check 'a directory others may change: nothing got' '.result[1].error == "unsafe_dir" and (.result[1] | has("text") | not)'
	$ROUTER_SH "chmod 0755 $DIR"
	call "$V" sewr-ext list; check 'and back' "$BOUNDS"
fi

echo
[ $fails -eq 0 ] && echo "all ok" || { echo "$fails failed"; exit 1; }
