#!/bin/sh
# Calls over uhttpd's /ubus the methods the other scripts check only
# through a harness on the router (admin.sh) or only as refused, so that
# contract.sh sees each answer OK at least once: sewr-logins list, set and
# remove (a login of its own, removed at the end), sewr-cron users,
# sewr-system rc_local and set_rc_local (the same text written back),
# set_key_options (on a key it adds and removes), cert_paths and
# upload_cert, sewr-packages feeds and set_feed (the same text written
# back), upload_info and start_untrusted (an upload that isn't a package:
# refused, nothing installed), and sewr-backup factory_reset where the
# router can't be reset (NOT_SUPPORTED: it runs nothing).
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/writes.sh URL
#
#   URL  e.g. http://127.0.0.1:8188 (the dev container)
#
# It runs only against the dev container (system board says
# sewr-dev-container): it writes root's authorized keys, rc.local, a
# feeds file and rpcd's logins, each put back as it was (interrupted too:
# its login and test key go). factory_reset is called only where
# reset_info says the router can't be reset. With ROUTER_SH it also
# removes the certificate files upload_cert wrote (and their directory,
# if it made it) and checks the files it put back.
#
# Needs curl, jq and openssl (a test certificate), and the `limited` login
# plugin.sh describes (write sewr* and private-sewr*), the root password in PASSWORD, empty
# by default.

set -eu
URL=${1:?usage: $0 URL}/ubus
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
fails=0
TMP=$(mktemp -d)
SEC= KEY_ADDED= CERT_DIR_MADE= S=null

# What this left on the router goes however the run ends: its login, the
# test key, the certificate directory if it made it. Interrupted: exit 130.
cleanup() {
	trap - EXIT INT TERM HUP
	[ -z "$KEY_ADDED" ] || call "$S" sewr-system remove_key "{\"key\":\"$KEY_ADDED\"}" 2>/dev/null || true
	[ -z "$SEC" ] || call "$S" sewr-logins remove "{\"section\":\"$SEC\"}" 2>/dev/null || true
	[ -z "$CERT_DIR_MADE" ] || $ROUTER_SH 'rm -rf /etc/uhttpd-sewr' || true
	[ "$S" = null ] || call "$S" session destroy 2>/dev/null || true
	rm -rf "$TMP"
}
trap cleanup EXIT
trap 'cleanup; exit 130' INT TERM HUP

call() {
	args=${4:-}
	[ -n "$args" ] || args='{}'
	printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" > "$TMP/req.json"
	REPLY=$(curl -s "$URL" -H 'Content-Type: application/json' --data-binary @"$TMP/req.json")
	printf '  %-28s %s\n' "$2.$3" "$(printf '%s' "$REPLY" | tr '\n' ' ' | cut -c1-110)" >&2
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
	call $ANON session login "$(jq -nc --arg u "$1" --arg p "$2" '{username: $u, password: $p}')"
	printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session // "null"'
}

S=$(login limited "$PASSWORD")
[ "$S" != null ] || { echo "can't log in as limited, see system.sh" >&2; exit 1; }
call "$S" system board
[ "$(printf '%s' "$REPLY" | jq -r '.result[1].board_name')" = sewr-dev-container ] || { echo "ABORT: not the dev container (system board)" >&2; exit 2; }

echo "== sewr-logins: a login of its own, with the groups the rest needs"
USER_=sewr_writes PASS=$(head -c 12 /dev/urandom | base64 | tr -d '/+=')
call "$S" sewr-logins list; check 'list' '.result[0] == 0 and (.result[1].logins | length) > 0 and all(.result[1].logins[]; (.section | type) == "string")'
printf '%s' "$REPLY" | jq -e ".result[1].logins | all(.username != \"$USER_\")" >/dev/null || { echo "ABORT: a login $USER_ is there already" >&2; exit 2; }
GRANTS='["sewr","sewr-logins","private-sewr-secret-cron","sewr-admin","private-sewr-secret-rclocal","sewr-packages","private-sewr-secret-feeds","sewr-packages-untrusted","sewr-backup"]'
call "$S" sewr-logins set "$(jq -nc --arg u "$USER_" --arg p "$PASS" --argjson w "$GRANTS" '{username: $u, password: $p, read: ["sewr"], write: $w}')"
check 'set: a new login' '.result[0] == 0 and (.result[1].section | type) == "string"'
SEC=$(printf '%s' "$REPLY" | jq -r '.result[1].section // empty')
[ -n "$SEC" ] || { echo "ABORT: no login made" >&2; exit 2; }
call "$S" sewr-logins set "$(jq -nc --arg s "$SEC" --arg u "$USER_" '{section: $s, username: $u, password: ""}')"
check "set: changed, '' password and lists left out: kept" ".result[1] == {section: \"$SEC\"}"
W=$(login "$USER_" "$PASS")
[ "$W" != null ] || { echo "ABORT: can't sign in as $USER_" >&2; exit 2; }
call "$W" session access '{"scope":"ubus","object":"sewr-logins","function":"remove"}'; check '... its groups granted' '.result[1].access == true'

echo "== sewr-cron users"
call "$W" sewr-cron users; check 'users: root among them' '.result[0] == 0 and any(.result[1].users[]; .name == "root" and .uid == 0)'

echo "== sewr-system: rc.local, a key's options, certificate paths and an upload"
call "$W" sewr-system rc_local; check 'rc_local' '.result[0] == 0 and (.result[1].text | type) == "string"'
RC=$(printf '%s' "$REPLY" | jq -c '{text: .result[1].text, version: .result[1].version}')
call "$W" sewr-system set_rc_local "$RC"; check 'set_rc_local: the same text: not written' '.result[1].changed == false'
if [ -n "${ROUTER_SH:-}" ]; then
	KEYS_BEFORE=$($ROUTER_SH 'cat /etc/dropbear/authorized_keys 2>/dev/null; echo "[$?]"')
fi
K=AAAAC3NzaC1lZDI1NTE5AAAAIGWibj9byW3kP7wCRi9buIH4I4VXQCyPxOH5Y+zjydXG
KEY_ADDED=$K
call "$W" sewr-system add_key "$(jq -nc --arg l "ssh-ed25519 $K sewr-writes-test" '{line: $l}')"; check 'add_key: a test key' '.result[1] == {added: true}'
call "$W" sewr-system set_key_options "{\"key\":\"$K\",\"options\":\"no-pty,restrict\"}"; check 'set_key_options: one line' '.result[1] == {lines: 1}'
call "$W" sewr-system set_key_options "{\"key\":\"$K\",\"options\":\"no-pty,restrict\"}"; check '... again: no line changed' '.result[1] == {lines: 0}'
call "$W" sewr-system remove_key "{\"key\":\"$K\"}"; check '... the test key removed' '.result[1] == {removed: 1}'
printf '%s' "$REPLY" | jq -e '.result[1].removed' >/dev/null && KEY_ADDED=
if [ -n "${ROUTER_SH:-}" ]; then
	KEYS_AFTER=$($ROUTER_SH 'cat /etc/dropbear/authorized_keys 2>/dev/null; echo "[$?]"')
	# none before: the plugin made the file, now empty
	[ "$KEYS_BEFORE" = '[1]' ] && [ "$KEYS_AFTER" = '[0]' ] && $ROUTER_SH 'rm -f /etc/dropbear/authorized_keys' && KEYS_AFTER='[1]'
	expect '... authorized_keys as it was' '[ "$KEYS_AFTER" = "$KEYS_BEFORE" ]'
fi
if [ -n "${ROUTER_SH:-}" ] && ! $ROUTER_SH '[ -e /etc/uhttpd-sewr ]'; then
	CERT_DIR_MADE=1
fi
call "$W" sewr-system cert_paths; check 'cert_paths: two fresh paths' '.result[0] == 0 and (.result[1].cert | endswith(".crt")) and (.result[1].key | endswith(".key"))'
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj /CN=sewr-writes -days 1 \
	-keyout "$TMP/k.pem" -out "$TMP/c.pem" 2>/dev/null
call "$W" sewr-system upload_cert "$(jq -nc --rawfile c "$TMP/c.pem" --rawfile k "$TMP/k.pem" '{cert: $c, key: $k}')"
check 'upload_cert: written, where said' '.result[0] == 0 and (.result[1].cert | endswith(".crt")) and (.result[1].key | endswith(".key"))'
if [ -n "${ROUTER_SH:-}" ] && printf '%s' "$REPLY" | jq -e '.result[1].cert' >/dev/null; then
	CRT=$(printf '%s' "$REPLY" | jq -r '.result[1].cert') KEY=$(printf '%s' "$REPLY" | jq -r '.result[1].key')
	expect '... the key root'"'"'s only' '[ "$($ROUTER_SH "ls -l $KEY" | cut -c1-10)" = "-rw-------" ]'
	$ROUTER_SH "rm -f '$CRT' '$KEY'"
fi

echo "== sewr-packages: feeds, an upload that isn't a package"
call "$W" sewr-packages feeds; check 'feeds' '.result[0] == 0 and any(.result[1].files[]; .id == "customfeeds")'
FEED=$(printf '%s' "$REPLY" | jq -c '.result[1].files[] | select(.id == "customfeeds") | {id, text, version}')
call "$W" sewr-packages set_feed "$FEED"; check 'set_feed: the same text: not written' '.result[1].changed == false'
call "$W" sewr-packages upload_info; check 'upload_info' '.result[0] == 0 and .result[1].max == 33554432 and .result[1].chunk == 36864'
call "$W" sewr-packages upload '{"offset":0,"size":7,"data":"bm90IGFwaw=="}'; check 'a 7-byte upload' '.result[1].received == 7'
U=$(printf '%s' "$REPLY" | jq -r '.result[1].id // empty')
call "$W" sewr-packages check_upload "{\"id\":\"$U\"}"; check '... checked: not a package' '.result[1].valid == false'
call "$W" sewr-packages start_untrusted "{\"upload\":\"$U\"}"; check 'start_untrusted: refused, invalid (nothing installed)' '.result[1] == {refused: "invalid"}'
call "$W" sewr-packages discard "{\"id\":\"$U\"}"; check '... discarded' '.result[1] == {discarded: true}'

echo "== sewr-backup factory_reset, only where it can't run"
call "$W" sewr-backup reset_info
if printf '%s' "$REPLY" | jq -e '.result[1].supported == false' >/dev/null; then
	HOST=$(printf '%s' "$REPLY" | jq -r '.result[1].hostname')
	call "$W" sewr-backup factory_reset "$(jq -nc --arg h "$HOST" '{hostname: $h}')"; check 'factory_reset: not supported here' '.result == [8]'
else
	echo "skip factory_reset: this router could be reset"
fi

echo "== the login removed"
call "$W" session destroy
call "$S" sewr-logins remove "{\"section\":\"$SEC\"}"; check 'remove: its own login' '.result[1] == {removed: true}'
printf '%s' "$REPLY" | jq -e '.result[1].removed' >/dev/null && SEC=
call "$S" sewr-logins list; check '... gone from the list' ".result[1].logins | all(.username != \"$USER_\")"
if [ -n "$CERT_DIR_MADE" ]; then
	$ROUTER_SH 'rm -rf /etc/uhttpd-sewr'
	CERT_DIR_MADE=
	expect 'the certificate directory it made: gone' '! $ROUTER_SH "[ -e /etc/uhttpd-sewr ]"'
fi
[ $fails -eq 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
