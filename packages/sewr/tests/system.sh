#!/bin/sh
# Checks the sewr-system rpcd plugin (LEDs, the web server's certificate,
# dropbear's authorized keys, the root password; other users' passwords,
# OpenSSH's keys and HTTP authentication only as far as they change
# nothing, admin.sh has the rest) and its ACL over uhttpd's
# /ubus, as the System and Administration pages use them, injection
# attempts included.
#
#   ROUTER_SH='podman exec sewr-dev sh -c' packages/sewr/tests/system.sh URL
#
#   URL  e.g. http://127.0.0.1:8188 (a dev container with the packages linked in)
#
# Without ROUTER_SH (a shell command on the router) only what changes
# nothing runs: LEDs, the certificate, the ACL and refused arguments. With
# it, it also adds and removes keys and sets the root password: it keeps
# /etc/dropbear/authorized_keys and /etc/shadow first and puts them back at
# the end (or when stopped), so run it against the dev container or a test
# router only, never a router in use.
#
# Needs curl and jq, and the `limited` and `viewer` logins plugin.sh
# describes, plus `noaccess` with read on `sewr` only (the status
# pages); the root password in PASSWORD, empty by default.

set -eu
URL=${1:?usage: $0 URL}/ubus
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
fails=0

# call SID OBJECT METHOD [JSON]: REPLY holds the reply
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
		echo "FAIL $1: $(printf '%s' "$REPLY" | cut -c1-300)"
		fails=$((fails + 1))
	fi
}

expect() {
	if eval "$2"; then echo "ok   $1"; else echo "FAIL $1"; fails=$((fails + 1)); fi
}

# login USER [PASSWORD]: the session, or null
login() {
	call $ANON session login "$(jq -nc --arg u "$1" --arg p "${2-$PASSWORD}" '{username: $u, password: $p}')"
	printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session // "null"'
}

# a JSON string argument
arg() {
	jq -nc --arg v "$2" "{$1: \$v}"
}

S=$(login limited)
V=$(login viewer)
N=$(login noaccess)
[ "$S" != null ] && [ "$V" != null ] && [ "$N" != null ] || { echo "can't log in as limited, viewer and noaccess, see the header" >&2; exit 1; }

echo "== LEDs"
call "$S" sewr-system leds; check 'leds: a list of names with triggers' '.result[0] == 0 and (.result[1].leds | type) == "array" and all(.result[1].leds[]; (.name | test("^[A-Za-z0-9_.:+@-]+$")) and (.triggers | type) == "array")'
check '... each active trigger is one of its triggers' 'all(.result[1].leds[]; .active == null or (.active as $a | .triggers | index($a)) != null)'
call "$V" sewr-system leds; check 'leds: a read-only login may list them' '.result[0] == 0'
call "$N" sewr-system leds; check 'leds: a login without settings: denied' '.error.code == -32002'

echo "== the certificate"
call "$S" sewr-system cert; check 'cert: https, path, and DER or missing' '.result[0] == 0 and (.result[1] | has("https") and (has("der") or has("missing") or (has("path") | not)))'
call "$V" sewr-system cert; check 'cert: a read-only login may see it' '.result[0] == 0'
call "$N" sewr-system cert; check 'cert: a login without settings: denied' '.error.code == -32002'
if [ -n "${ROUTER_SH:-}" ]; then
	# staged in uci's own delta, never committed: the plugin's cursor sees
	# it. The delta may hold changes of others (uci-defaults that didn't
	# commit), so it's kept and put back rather than reverted.
	$ROUTER_SH 'rm -f /tmp/sewr-system-delta; [ ! -e /tmp/.uci/uhttpd ] || cp -a /tmp/.uci/uhttpd /tmp/sewr-system-delta
		uci set uhttpd.main.cert="$(uci get uhttpd.main.key)"'
	call "$S" sewr-system cert; check 'cert pointing at the private key: nothing of it returned' '.result[1] | has("der") | not'
	$ROUTER_SH 'uci set uhttpd.main.cert=/etc/shadow'
	call "$S" sewr-system cert; check 'cert pointing at /etc/shadow: nothing of it returned' '.result[1] | (has("der") | not) and .missing'
	$ROUTER_SH 'if [ -e /tmp/sewr-system-delta ]; then mv /tmp/sewr-system-delta /tmp/.uci/uhttpd; else uci revert uhttpd; fi'
fi

echo "== the ACL"
call "$V" sewr-system keys; check 'keys: a read-only login may list them (public keys)' '.result[0] == 0'
call "$V" sewr-logins list; check 'logins list: a read-only login may list them (no password hashes, only their kind)' '.result[0] == 0 and all(.result[1].logins[]; .password | IN("system", "own", "none", "other"))'
call "$V" sewr-logins remove '{"section":"x"}'; check 'logins remove: a read-only login: denied' '.error.code == -32002'
call "$N" sewr-logins list; check 'logins list: a login without sewr-logins: denied' '.error.code == -32002'
call "$V" sewr-system add_key "$(arg line 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIPXcHI8SHcX7a96KdYs5MqrgBRDb8zTdRPnVRut37xIt x')"; check 'add_key: a read-only login: denied' '.error.code == -32002'
call "$V" sewr-system remove_key "$(arg key 'AAAA')"; check 'remove_key: a read-only login: denied' '.error.code == -32002'
call "$V" sewr-system set_password "$(arg password 'x')"; check 'set_password: a read-only login: denied' '.error.code == -32002'
call "$N" sewr-system keys; check 'keys: a login without sewr-admin: denied' '.error.code == -32002'
call "$V" sewr-system users; check 'users: a read-only login may list them (no hashes, only what each password is)' '.result[0] == 0 and all(.result[1].users[]; (.password | IN("set", "locked", "none", "empty")) and (keys - ["name", "uid", "gid", "home", "shell", "login", "password", "kind", "twice"] == []))'
call "$V" sewr-system web_auth; check 'web_auth: a read-only login may read it (no passwords)' '.result[0] == 0'
call "$V" sewr-system set_user_password '{"user":"x","password":"x"}'; check 'set_user_password: a read-only login: denied' '.error.code == -32002'
call "$V" sewr-system lock_user '{"user":"x"}'; check 'lock_user: a read-only login: denied' '.error.code == -32002'
call "$V" sewr-system write_web_auth '{"entries":[]}'; check 'write_web_auth: a read-only login: denied' '.error.code == -32002'
call "$N" sewr-system users; check 'users: a login without sewr-admin: denied' '.error.code == -32002'
call "$N" sewr-system web_auth; check 'web_auth: a login without sewr-admin: denied' '.error.code == -32002'
call $ANON sewr-system users; check 'users: not signed in: denied' '.error.code == -32002'
call $ANON sewr-system set_user_password '{"user":"x","password":"x"}'; check 'set_user_password: not signed in: denied' '.error.code == -32002'
call "$S" sewr-system users; check 'users: root is root, a system account is one' '(.result[1].users | map(select(.name == "root"))[0].kind) == "root" and (.result[1].users | map(select(.name == "daemon"))[0].kind) == "system"'
call "$S" sewr-system set_user_password '{"user":"root","password":"x"}'; check 'set_user_password: root: refused (set_password is root'"'"'s)' '.result[1] == {refused: "root"}'
call "$S" sewr-system set_user_password '{"user":"daemon","password":"x"}'; check 'set_user_password: a system account: refused' '.result[1] == {refused: "system"}'
call "$S" sewr-system lock_user '{"user":"$(reboot)"}'; check 'lock_user: not a name: INVALID_ARGUMENT' '.result == [2]'
call "$S" sewr-system web_auth '{"path":"/etc/shadow"}'; check 'web_auth: another file: refused' '.result[1] == {refused: "path"}'
call "$S" sewr-system keys '{"server":"openssh"}'; check 'keys: OpenSSH not installed: refused' '.result[1] == {refused: "not_installed"}'
call $ANON sewr-system keys; check 'keys: not signed in: denied' '.error.code == -32002'
call $ANON sewr-system set_password "$(arg password 'x')"; check 'set_password: not signed in: denied' '.error.code == -32002'
call "$V" system reboot; check 'reboot: a read-only login: denied' '.error.code == -32002'
call "$N" system reboot; check 'reboot: a login without sewr-reboot: denied' '.error.code == -32002'
call "$S" session access '{"scope":"ubus","object":"system","function":"reboot"}'; check 'reboot: granted to a login with write access' '.result[1].access == true'
call "$S" file write '{"path":"/etc/dropbear/authorized_keys","data":"x"}'; check 'no file write for the page' '.error.code == -32002'
call "$S" file exec '{"command":"/bin/busybox","params":["passwd"]}'; check 'no file exec for the page' '.error.code == -32002'

K1=AAAAC3NzaC1lZDI1NTE5AAAAIGWibj9byW3kP7wCRi9buIH4I4VXQCyPxOH5Y+zjydXG
K2=AAAAB3NzaC1yc2EAAAADAQABAAABAQCy0N4edZoiv7DkiqKZZgMgn6QiJXyH1wvHY1BALzSu/EoiC3CjbRfgIlaTJ31aWMpNBETg8B+DeNA7bZpVgxs9q4gqr16TD04rwh0hhLx75IP+FMX22nAFu8SGgDxwnM0z0/qJcSQc8p1e+a0oTokf+kwXOJ05yCc/vH+d/Ez0aWJJWbmdxdLPabDIcCNbVs8VkcZF5QgtGIqMI+h3cFW9euB0reFC+vBO9kGPPcKUFzeWs9+0mmejP2EPeYkAc1TlS8CgEZ/2TCH03OUPssD2ATdxFWpuoibMfD4zREQ8mshgis0/oiy8mC89dZOdpUWra5p7xhACYapvDNoFhN5Z
K3=AAAAC3NzaC1lZDI1NTE5AAAAIPXcHI8SHcX7a96KdYs5MqrgBRDb8zTdRPnVRut37xIt
K4=AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBCur3P6YiXJT5+q3Ad/hSn6vETvbM+xTF6xIcVVKDchTWeiV2KcMegjOo9Whu4Qe7b0qXPT33IlEoL7n11njRcY=

echo "== keys: refused before anything is written"
# each a key line as a JSON string: options, several keys, odd characters,
# wrong types and blobs
for k in \
	"\"command=\\\"touch /tmp/sewr-system-pwned1\\\" ssh-ed25519 $K3 x\"" \
	"\"no-pty ssh-ed25519 $K3\"" \
	"\"from=\\\"10.0.0.1\\\",no-agent-forwarding ssh-ed25519 $K3\"" \
	"\"environment=\\\"LD_PRELOAD=/tmp/x\\\" ssh-ed25519 $K3\"" \
	"\"ssh-ed25519 $K3 a\\nssh-rsa $K2 b\"" \
	"\"ssh-ed25519 $K3\\nssh-ed25519 $K1\"" \
	"\"ssh-ed25519 $K3 a ssh-rsa $K2 b\"" \
	"\"ssh-ed25519 $K3 a\\rcommand=x ssh-rsa $K2\"" \
	"\"ssh-ed25519 $K3 tab\\there\"" \
	"\"ssh-ed25519 $K3 bell\\u0007\"" \
	"\"ssh-ed25519\\t$K3\"" \
	"\"ssh-rsa $K3 wrong type for the blob\"" \
	"\"ssh-ed25519 $K2 wrong type for the blob\"" \
	"\"ssh-dss $K3\"" \
	"\"ssh-ed25519 not-base64!\"" \
	"\"ssh-ed25519 ${K3}A\"" \
	"\"ssh-ed25519 ${K3}AAAA trailing bytes\"" \
	"\"ssh-ed25519 ${K3%????} cut short\"" \
	"\"ssh-ed25519 AAAA\"" \
	"\"ssh-ed25519\"" \
	'""' '" "' '"\n"' \
	"\"\$(touch /tmp/sewr-system-pwned2)\"" \
	"\"ssh-ed25519 $K3 \$(touch /tmp/sewr-system-pwned3)\\n\$(reboot)\"" \
	"\"ssh-ed25519 $K3 $(printf 'x%.0s' $(seq 1 9000))\""
do
	call "$S" sewr-system add_key "{\"line\":$k}"
	check "add_key $(printf '%s' "$k" | cut -c1-50): INVALID_ARGUMENT" '.result == [2]'
done
call "$S" sewr-system add_key '{"line":["ssh-ed25519","x"]}'; check 'add_key: not a string' '.result == [2]'
call "$S" sewr-system add_key "{\"key\":\"ssh-ed25519 $K3\"}"; check 'add_key: key, the old name of line, is gone' '.result == [2]'
call "$S" sewr-system add_key "{\"line\":\"ssh-ed25519 $K3\",\"options\":\"no-pty\"}"; check 'add_key: an argument it does not take' '.result == [2]'
for k in '""' '"../../etc/shadow"' '"AAAA BBBB"' '"AAAA\nBBBB"' '"*"'; do
	call "$S" sewr-system remove_key "{\"key\":$k}"
	check "remove_key $k: INVALID_ARGUMENT" '.result == [2]'
done

if [ -z "${ROUTER_SH:-}" ]; then
	echo "(no ROUTER_SH: key and password changes not checked)"
else
	$ROUTER_SH "ubus call session list '{\"ubus_rpc_session\":\"$S\"}' >/dev/null 2>&1" ||
		{ echo "ROUTER_SH doesn't reach the router at $URL (no session $S there)" >&2; exit 1; }
	AK=/etc/dropbear/authorized_keys
	# kept, and put back however the run ends
	$ROUTER_SH "rm -rf /tmp/sewr-system-keep; mkdir -p /tmp/sewr-system-keep; cp -a /etc/shadow /tmp/sewr-system-keep/; [ ! -e $AK ] || cp -a $AK /tmp/sewr-system-keep/"
	restore() {
		$ROUTER_SH "cp -a /tmp/sewr-system-keep/shadow /etc/shadow; rm -f $AK /tmp/sewr-system-target; [ ! -e /tmp/sewr-system-keep/authorized_keys ] || cp -a /tmp/sewr-system-keep/authorized_keys $AK; rm -rf /tmp/sewr-system-keep"
	}
	trap 'st=$?; restore; exit $st' EXIT
	trap 'exit 130' INT TERM HUP
	file() {
		$ROUTER_SH "cat $AK"
	}

	echo "== keys: listing what's there, lines it can't read kept"
	$ROUTER_SH "printf '%s\n' '# keys for the test' '' 'command=\"echo hi\",no-pty ssh-ed25519 $K1 with options' 'not a key at all' 'ssh-rsa $K2 k2@host' > $AK; chmod 600 $AK"
	BEFORE=$(file)
	call "$S" sewr-system keys
	check 'keys: the two keys, the options line with its options' ".result[1].keys == [
		{line: 3, type: \"ssh-ed25519\", key: \"$K1\", comment: \"with options\", options: \"command=\\\"echo hi\\\",no-pty\"},
		{line: 5, type: \"ssh-rsa\", key: \"$K2\", comment: \"k2@host\"}]"
	check '... and two other lines (a comment, one it cannot read)' '.result[1].other == 2'

	echo "== keys: adding"
	call "$S" sewr-system add_key "$(arg line "  ssh-ed25519   $K3   laptop ü  ")"; check 'add: a key with extra spaces and a unicode comment' '.result[1] == {added: true}'
	expect '... appended as one normalised line, the rest unchanged' '[ "$(file)" = "$BEFORE
ssh-ed25519 $K3 laptop ü" ]'
	call "$S" sewr-system add_key "$(arg line "ssh-ed25519 $K3 again")"; check 'add the same key again: refused as exists' '.result[1] == {refused: "exists"}'
	call "$S" sewr-system add_key "$(arg line "ssh-ed25519 $K1")"; check 'add a key that has a line with options: exists' '.result[1].refused == "exists"'
	call "$S" sewr-system add_key "$(arg line "ecdsa-sha2-nistp256 $K4")"; check 'add an ECDSA key without a comment' '.result[1].added'
	call "$S" sewr-system add_key "$(arg line "ssh-ed25519 $K3")"; check 'a NUL ends the string before the plugin sees it: still the same key' '.result[1].refused == "exists"'
	call "$S" sewr-system add_key "{\"line\":\"ssh-ed25519 $K3 x\\u0000\\ncommand=y ssh-rsa $K2\"}"; check '... what follows a NUL never arrives' '.result[1].refused == "exists"'
	expect 'file mode 0600, no temporary file left' '[ "$($ROUTER_SH "ls -l $AK | cut -c1-10; ls -a /etc/dropbear | grep -c sewr || true" | tr "\n" " ")" = "-rw------- 0 " ]'
	call "$S" sewr-system keys; check 'listed: four keys now' '(.result[1].keys | map(.key)) == ["'"$K1"'", "'"$K2"'", "'"$K3"'", "'"$K4"'"] and .result[1].other == 2'

	echo "== keys: removing"
	call "$S" sewr-system remove_key "$(arg key "$K3")"; check 'remove the new key' '.result[1] == {removed: 1}'
	call "$S" sewr-system remove_key "$(arg key "$K3")"; check 'remove it again: NOT_FOUND' '.result == [4]'
	call "$S" sewr-system remove_key "$(arg key "$K1")"; check 'remove the key with options' '.result[1] == {removed: 1}'
	call "$S" sewr-system remove_key "$(arg key "$K4")"; check 'remove the ECDSA key' '.result[1] == {removed: 1}'
	expect 'the comment, the blank line, the line it cannot read and the RSA key stay as they were' '[ "$(file)" = "# keys for the test

not a key at all
ssh-rsa $K2 k2@host" ]'

	echo "== keys: a symlinked file, no file"
	$ROUTER_SH "cp $AK /tmp/sewr-system-target; rm $AK; ln -s /tmp/sewr-system-target $AK"
	call "$S" sewr-system add_key "$(arg line "ssh-ed25519 $K3 via link")"; check 'add through a symlink' '.result[1].added'
	expect '... the link stays, its target has the key' '[ "$($ROUTER_SH "readlink $AK; tail -n 1 /tmp/sewr-system-target")" = "/tmp/sewr-system-target
ssh-ed25519 $K3 via link" ]'
	$ROUTER_SH "rm -f $AK /tmp/sewr-system-target"
	call "$S" sewr-system keys; check 'no file: no keys' '.result[1].keys == [] and .result[1].other == 0 and .result[1].server == "dropbear"'
	call "$S" sewr-system add_key "$(arg line "ssh-ed25519 $K3 first")"; check 'no file: the first key makes it' '.result[1].added'
	expect '... with only that line, mode 0600' '[ "$($ROUTER_SH "cat $AK; ls -l $AK | cut -c1-10")" = "ssh-ed25519 $K3 first
-rw-------" ]'
	PWNED=$($ROUTER_SH 'ls /tmp/sewr-system-pwned* 2>/dev/null | wc -l')
	expect 'none of the injected commands ran' '[ "$PWNED" = 0 ]'

	echo "== the root password: refused"
	SHADOW=$($ROUTER_SH 'grep ^root: /etc/shadow')
	for p in '""' '"a\nb"' '"a\rb"' '"tab\there"' '"del\u007f"' '"esc\u001b[1m"' \
		"\"$(printf 'x%.0s' $(seq 1 128))\"" "\"$(printf 'ü%.0s' $(seq 1 64))\"" "\"$(printf 'x%.0s' $(seq 1 5000))\""; do
		call "$S" sewr-system set_password "{\"password\":$p}"
		check "set_password $(printf '%s' "$p" | cut -c1-30): INVALID_ARGUMENT" '.result == [2]'
	done
	call "$S" sewr-system set_password '{"password":["a","a"]}'; check 'set_password: not a string' '.result == [2]'
	call "$S" sewr-system set_password '{"password":"x","username":"daemon"}'; check 'set_password: no other user' '.result == [2]'
	expect '... root password unchanged' '[ "$($ROUTER_SH "grep ^root: /etc/shadow")" = "$SHADOW" ]'

	echo "== the root password: set, then signed in with"
	# password_check WORD: set it, sign in with it, not with a prefix
	password_check() {
		call "$S" sewr-system set_password "$(arg password "$1")"
		check "set $(printf '%s' "$1" | cut -c1-40)" '.result[1] == {set: true}'
		L=$(login root "$1"); expect '... signs in' '[ "$L" != null ]'
		[ "$L" = null ] || call "$L" session destroy
		L=$(login root "${1%?}"); expect '... one character less does not' '[ "$L" = null ]'
	}
	password_check 'a:b:c'
	password_check "\$(touch /tmp/sewr-system-pwned4); \`touch /tmp/sewr-system-pwned5\` | reboot & 'q' \"d\" \\"
	password_check '-h'
	password_check '  spaces kept  '
	password_check 'übergrößenträger ✓ 密码'
	password_check "$(printf 'x%.0s' $(seq 1 127))"
	password_check "$(printf 'ü%.0s' $(seq 1 63))x"
	call "$S" sewr-system set_password '{"password":"abc\u0000def"}'; check 'a NUL: only what comes before it arrives' '.result[1].set'
	L=$(login root abc); expect '... so the password is abc' '[ "$L" != null ]'
	[ "$L" = null ] || call "$L" session destroy
	PWNED=$($ROUTER_SH 'ls /tmp/sewr-system-pwned* 2>/dev/null | wc -l')
	expect 'none of the injected commands ran' '[ "$PWNED" = 0 ]'
	# many in a row, refused and set ones: rpcd keeps its stdin and leaks
	# no descriptors (a pipe left open would hand the password to children)
	FDS=$($ROUTER_SH 'ls /proc/$(pidof rpcd)/fd | wc -l')
	i=0
	while [ $i -lt 200 ]; do
		i=$((i + 1))
		if [ $((i % 2)) = 0 ]; then a=$(arg password "pw-$i"); else a='{"password":"bad\nline"}'; fi
		call "$S" sewr-system set_password "$a" 2>/dev/null
	done
	check '200 calls: the last one set' '.result[1] == {set: true}'
	L=$(login root pw-200); expect '... and signs in' '[ "$L" != null ]'
	[ "$L" = null ] || call "$L" session destroy
	expect "rpcd's stdin is still /dev/null" '[ "$($ROUTER_SH "readlink /proc/\$(pidof rpcd)/fd/0")" = /dev/null ]'
	expect "rpcd has as many descriptors as before ($FDS)" '[ "$($ROUTER_SH "ls /proc/\$(pidof rpcd)/fd | wc -l")" = "$FDS" ]'
	expect 'no passwd left running' '! $ROUTER_SH "pidof passwd busybox-passwd" >/dev/null 2>&1'
	expect 'the password never reached the log' '! $ROUTER_SH "logread" | grep -q -e übergrößen -e "a:b:c" -e "spaces kept"'

	restore
	trap - EXIT INT TERM HUP
	L=$(login root "$PASSWORD"); expect 'shadow and keys put back: root signs in as before' '[ "$L" != null ]'
	[ "$L" = null ] || call "$L" session destroy
fi

call "$S" session destroy
call "$V" session destroy
call "$N" session destroy
[ $fails -eq 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
