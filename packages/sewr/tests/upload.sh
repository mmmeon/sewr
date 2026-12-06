#!/bin/sh
# Checks a package's upload block (step 7's) end to end against a real
# rpcd: the fixture plugin (upload-sewr.uc, with sewr.upload's store), its
# ACL and its definition (ui/core/test/fixtures/upload.json), over
# uhttpd's /ubus, as the client calls them (client's uploadChunks, core's
# PageUpload): a file in chunks, check_upload passing and failing, the
# button that takes the upload's id, discard, another session's upload,
# chunks refused, and what a login with only read may do.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/upload.sh URL
#
#   URL  e.g. http://127.0.0.1:8188
#
# It puts the three files in place for the run and, with KEEP=1, leaves
# them there for a look in a browser. Dev container or test router only.
# Needs curl, jq, base64 and dd; the root password in PASSWORD, empty by
# default.

set -eu
BASE=${1:?usage: $0 URL}
URL=$BASE/ubus
PASSWORD=${PASSWORD:-}
ANON=00000000000000000000000000000000
HERE=$(dirname "$0")
ROUTER_SH=${ROUTER_SH:?ROUTER_SH: how to run a shell on the router}
CHUNK=36864
W=/var/run/rpcd/upload-sewr
fails=0
TMP=$(mktemp -d)

router() { $ROUTER_SH "$1"; }

call() { # SID OBJECT METHOD [JSON | @FILE]: REPLY holds the reply
	args=${4:-}
	[ -n "$args" ] || args='{}'
	if [ "${args#@}" != "$args" ]; then
		REPLY=$( (printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\","; cat "${args#@}"; printf ']}') |
			curl -s "$URL" -H 'Content-Type: application/json' --data-binary @-)
	else
		REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
			curl -s "$URL" -H 'Content-Type: application/json' --data-binary @-)
	fi
}

check() { # NAME JQ [VALUE]
	if printf '%s' "$REPLY" | jq -e --arg v "${3-}" "$2" >/dev/null 2>&1; then
		echo "ok   $1"
	else
		echo "FAIL $1: $(printf '%s' "$REPLY" | cut -c1-300)"
		fails=$((fails + 1))
	fi
}

login() { # USER: its session, or null
	call $ANON session login "$(jq -nc --arg u "$1" --arg p "$PASSWORD" '{username: $u, password: $p}')"
	printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session // "null"'
}

# chunk SID FILE OFFSET [ID]: the chunk of FILE at OFFSET sent as the
# client sends it (the first with the file's size); REPLY its reply
chunk() {
	size=$(wc -c < "$2")
	data=$(dd if="$2" bs=$CHUNK skip=$(($3 / CHUNK)) count=1 2>/dev/null | base64 | tr -d '\n')
	if [ "$3" = 0 ]; then
		printf '{"offset":0,"size":%s,"data":"%s"}' "$size" "$data" > "$TMP/chunk.json"
	else
		printf '{"id":"%s","offset":%s,"data":"%s"}' "${4:-}" "$3" "$data" > "$TMP/chunk.json"
	fi
	call "$1" upload-sewr upload "@$TMP/chunk.json"
}

# upload SID FILE: every chunk, stopped at the first not taken (as
# uploadChunks: the reply's received must be the chunk's end); UP holds
# the id, SENT the chunks taken, REPLY the last reply
upload() {
	size=$(wc -c < "$2")
	off=0 UP= SENT=0
	while [ $off -lt "$size" ]; do
		chunk "$1" "$2" $off "$UP"
		end=$((off + CHUNK)); [ $end -le "$size" ] || end=$size
		printf '%s' "$REPLY" | jq -e --argjson e $end '.result[1].received == $e and (.result[1].id | type == "string")' >/dev/null 2>&1 || return 0
		UP=$(printf '%s' "$REPLY" | jq -r '.result[1].id')
		SENT=$((SENT + 1))
		off=$end
	done
}

setup() {
	# another plugin with the object (a stub of a visual check), or a
	# definition of the id that isn't this run's: not this test's to replace
	router "ubus list upload-sewr >/dev/null 2>&1 || [ -e /usr/share/sewr/ext.d/upload.json ]" && {
		echo "upload-sewr or ext.d/upload.json is there already (another plugin's, or a KEEP=1 run's): remove it first" >&2
		KEEP=1; exit 1
	}
	$ROUTER_SH 'cat > /usr/share/rpcd/ucode/upload-sewr' < "$HERE/upload-sewr.uc"
	$ROUTER_SH 'cat > /usr/share/rpcd/acl.d/upload-sewr.json' < "$HERE/upload-sewr.acl.json"
	$ROUTER_SH 'cat > /usr/share/sewr/ext.d/upload.json' < "$HERE/../../../ui/core/test/fixtures/upload.json"
	router "chmod 644 /usr/share/rpcd/ucode/upload-sewr /usr/share/rpcd/acl.d/upload-sewr.json /usr/share/sewr/ext.d/upload.json
		rm -rf $W
		uci -q delete rpcd.ureader; uci set rpcd.ureader=login; uci set rpcd.ureader.username=ureader; uci set rpcd.ureader.password='\$p\$root'
		uci add_list rpcd.ureader.read='sewr*'; uci add_list rpcd.ureader.read=upload-sewr; uci commit rpcd
		/etc/init.d/rpcd restart" >/dev/null 2>&1
	sleep 2
}

teardown() {
	rm -rf "$TMP"
	[ -n "${KEEP:-}" ] && return
	router "uci -q delete rpcd.ureader; uci commit rpcd
		rm -f /usr/share/rpcd/ucode/upload-sewr /usr/share/rpcd/acl.d/upload-sewr.json /usr/share/sewr/ext.d/upload.json
		rm -rf $W; /etc/init.d/rpcd restart" >/dev/null 2>&1
}
trap 'st=$?; teardown; exit $st' EXIT
trap 'exit 130' INT TERM HUP

# the files: a database of three chunks and a bit (the check passes it),
# one that isn't (it fails it), one of a chunk and a bit
{ printf 'SEWRDB1\n'; i=0; while [ $i -lt 4000 ]; do printf 'row %05d of the fixture database\n' $i; i=$((i + 1)); done; } > "$TMP/good.db"
GOOD=$(wc -c < "$TMP/good.db")
{ printf 'not a database\n'; head -c 40000 /dev/zero | tr '\0' x; } > "$TMP/bad.db"
BAD=$(wc -c < "$TMP/bad.db")
head -c 300000 /dev/zero > "$TMP/big.db"
[ "$GOOD" -gt $((3 * CHUNK)) ] && [ "$GOOD" -lt $((4 * CHUNK)) ] || { echo "the fixture file isn't of 4 chunks ($GOOD)" >&2; exit 1; }

setup
S=$(login root)
S2=$(login root)
R=$(login ureader)
[ "$S" != null ] && [ "$S2" != null ] && [ "$R" != null ] || { echo "can't log in as root (twice) and ureader" >&2; exit 1; }

echo "== the file reaches the clients"
call "$S" sewr-ext list
check 'handed out, no file-level error' '[.result[1].files[] | select(.name == "upload.json") | select(.error == null)] | length == 1'

echo "== upload_info, as the client reads it"
call "$S" upload-sewr upload_info
check 'max, chunk (CHUNK), idle; nothing there' ".result[0] == 0 and .result[1].max == 262144 and .result[1].chunk == $CHUNK and .result[1].idle == 600 and .result[1].upload == null and .result[1].other_upload == null"
check 'reserve and mem_available, as Packages'\'' say them' '(.result[1].reserve | type == "number") and (.result[1].mem_available | type == "number")'

echo "== a file in chunks"
chunk "$S" "$TMP/good.db" 0
check 'the first chunk: an id, received its bytes, the max' ".result[0] == 0 and (.result[1].id | test(\"^[0-9a-f]{32}\$\")) and .result[1].received == $CHUNK and .result[1].max == 262144"
UP=$(printf '%s' "$REPLY" | jq -r '.result[1].id')
call "$S" upload-sewr check_upload "{\"id\":\"$UP\"}"
check 'checked part way: refused, incomplete' ".result[1].refused == \"incomplete\" and .result[1].received == $CHUNK and .result[1].size == $GOOD"
call "$S" upload-sewr upload_info
check 'upload_info: this session'\''s, part way, unchecked' ".result[1].upload == {\"id\":\"$UP\",\"received\":$CHUNK,\"size\":$GOOD,\"checked\":false}"
chunk "$S" "$TMP/good.db" $((2 * CHUNK)) "$UP"
check 'a chunk out of order (a gap): INVALID_ARGUMENT' '.result == [2]'
chunk "$S" "$TMP/good.db" 0
check 'offset 0 again: a new upload, another id' ".result[0] == 0 and .result[1].id != \"$UP\" and .result[1].received == $CHUNK"
OLD=$UP; UP=$(printf '%s' "$REPLY" | jq -r '.result[1].id')
chunk "$S" "$TMP/good.db" $CHUNK "$OLD"
check 'a chunk to the replaced upload'\''s id: NOT_FOUND' '.result == [4]'
chunk "$S" "$TMP/good.db" $CHUNK "$UP"
check 'the second chunk' ".result[1].id == \"$UP\" and .result[1].received == $((2 * CHUNK))"
chunk "$S" "$TMP/good.db" $CHUNK "$UP"
check 'the same chunk again (behind the end): INVALID_ARGUMENT' '.result == [2]'
chunk "$S" "$TMP/good.db" $((2 * CHUNK)) "$UP"
chunk "$S" "$TMP/good.db" $((3 * CHUNK)) "$UP"
check 'the last, short chunk: received the whole file' ".result[1].id == \"$UP\" and .result[1].received == $GOOD"
REPLY=$(router "ls -ldn $W $W/upload" | awk '{ print $1, $3, $5 }' | jq -Rs .)
check 'on the router: in a directory of root'\''s alone, 0600, whole' "(split(\"\n\") | .[0] | startswith(\"drwx------ 0 \")) and (split(\"\n\") | .[1] == \"-rw------- 0 $GOOD\")"
REPLY=$($ROUTER_SH "cmp -s $W/upload - && echo same" < "$TMP/good.db" | jq -Rs .); check 'byte for byte as sent' '. == "same\n"'

echo "== the button before the check"
call "$S" upload-sewr restore "{\"id\":\"$UP\"}"
check 'restore an unchecked upload: refused unchecked, nothing done' '.result[1] == {"refused":"unchecked"}'

echo "== check_upload passing"
call "$S" upload-sewr check_upload "{\"id\":\"$UP\"}"
check 'valid: true, with its notes' ".result[0] == 0 and .result[1].valid == true and .result[1].size == $GOOD and .result[1].notes == [\"4000 rows\"]"
call "$S" upload-sewr upload_info
check 'upload_info: checked' ".result[1].upload == {\"id\":\"$UP\",\"received\":$GOOD,\"size\":$GOOD,\"checked\":true}"

echo "== another session's upload"
call "$S2" upload-sewr upload_info
check 'upload_info: another session'\''s, its bytes; none of this one'\''s' ".result[1].upload == null and .result[1].other_upload == {\"received\":$GOOD}"
call "$S2" upload-sewr check_upload "{\"id\":\"$UP\"}"
check 'checking it by its id: NOT_FOUND' '.result == [4]'
call "$S2" upload-sewr discard "{\"id\":\"$UP\"}"
check 'discarding it by its id: NOT_FOUND' '.result == [4]'
chunk "$S2" "$TMP/good.db" $GOOD "$UP"
check 'adding to it: NOT_FOUND' '.result == [4]'
call "$S2" upload-sewr restore "{\"id\":\"$UP\"}"
check 'the button with its id: refused, nothing done' '.result[1].error != null'
call "$S" upload-sewr upload_info
check 'still there, still checked, for its own session' ".result[1].upload.id == \"$UP\" and .result[1].upload.checked == true"

echo "== the button after the check uses it up"
call "$S" upload-sewr restore "{\"id\":\"$UP\"}"
check 'restored' '.result[1].notes == ["Restored."]'
call "$S" upload-sewr status
check 'status: the database is the file' ".result[1].database == $GOOD"
call "$S" upload-sewr upload_info
check 'upload_info: gone' '.result[1].upload == null and .result[1].other_upload == null'
call "$S" upload-sewr restore "{\"id\":\"$UP\"}"
check 'the same id again: refused' '.result[1].error != null'

echo "== check_upload failing"
upload "$S" "$TMP/bad.db"
check 'a file of two chunks' "$([ "$SENT" = 2 ] && echo true || echo false) and .result[1].received == $BAD"
call "$S" upload-sewr check_upload "{\"id\":\"$UP\"}"
check 'valid: false, with its notes' '.result[0] == 0 and .result[1].valid == false and (.result[1].notes | length) == 1'
call "$S" upload-sewr upload_info
check 'upload_info: unchecked' ".result[1].upload.id == \"$UP\" and .result[1].upload.checked == false"
call "$S" upload-sewr import "{\"id\":\"$UP\",\"name\":\"blocked\"}"
check 'the button: refused unchecked' '.result[1] == {"refused":"unchecked"}'

echo "== a refused chunk after a pass; the other button"
upload "$S" "$TMP/good.db"
call "$S" upload-sewr check_upload "{\"id\":\"$UP\"}"
check 'passed' '.result[1].valid == true'
chunk "$S" "$TMP/good.db" $GOOD "$UP"
check 'a chunk past the size it announced: INVALID_ARGUMENT' '.result == [2]'
call "$S" upload-sewr upload_info
check 'a refused chunk leaves the check as it was' '.result[1].upload.checked == true'
call "$S" upload-sewr import "{\"id\":\"$UP\",\"name\":\"blocked\"}"
check 'import: done, used up' '.result[1].done == true'

echo "== discard"
upload "$S" "$TMP/good.db"
call "$S" upload-sewr discard "{\"id\":\"$UP\"}"
check 'discarded' '.result[1] == {"discarded":true}'
call "$S" upload-sewr upload_info
check 'upload_info: nothing' '.result[1].upload == null and .result[1].other_upload == null'
REPLY=$(router "ls -A $W" | jq -Rs .); check 'the file gone from the router' '. == "database\n"'
call "$S" upload-sewr discard "{\"id\":\"$UP\"}"
check 'again: NOT_FOUND' '.result == [4]'
chunk "$S" "$TMP/bad.db" 0
UP=$(printf '%s' "$REPLY" | jq -r '.result[1].id')
call "$S" upload-sewr discard "{\"id\":\"$UP\"}"
check 'an incomplete one (a cancel part way): discarded' '.result[1] == {"discarded":true}'

echo "== a new upload replaces another session's"
upload "$S2" "$TMP/bad.db"
OTHER=$UP
upload "$S" "$TMP/good.db"
call "$S2" upload-sewr upload_info
check 'the first session'\''s is gone; the second'\''s said as another'\''s' ".result[1].upload == null and .result[1].other_upload == {\"received\":$GOOD}"
call "$S2" upload-sewr check_upload "{\"id\":\"$OTHER\"}"
check 'checking the replaced one: NOT_FOUND' '.result == [4]'

echo "== too big, a chunk that isn't one"
chunk "$S" "$TMP/big.db" 0
check 'size past max: refused too_big, with the max' '.result[1] == {"refused":"too_big","max":262144}'
call "$S" upload-sewr upload_info
check 'and the upload that was there is gone' '.result[1].upload == null and .result[1].other_upload == null'
call "$S" upload-sewr upload '{"offset":0,"size":4,"data":"AAAAAAAA"}'
check 'more bytes than the size it says: INVALID_ARGUMENT' '.result == [2]'
call "$S" upload-sewr upload '{"offset":0,"size":4,"data":"not base64!"}'
check 'not base64: INVALID_ARGUMENT' '.result == [2]'
call "$S" upload-sewr upload '{"offset":0,"data":"AAAA"}'
check 'the first chunk without a size: INVALID_ARGUMENT' '.result == [2]'
dd if=/dev/zero bs=$((CHUNK + 3)) count=1 2>/dev/null | base64 | tr -d '\n' > "$TMP/over"
printf '{"offset":0,"size":%s,"data":"%s"}' $((CHUNK + 3)) "$(cat "$TMP/over")" > "$TMP/chunk.json"
call "$S" upload-sewr upload "@$TMP/chunk.json"
check 'a chunk past CHUNK bytes: INVALID_ARGUMENT' '.result == [2]'
# (the ubus command says INVALID_ARGUMENT with its usage, and exits 254)
REPLY=$(router "ubus call upload-sewr upload '{\"offset\":0,\"size\":3,\"data\":\"AAAA\"}' 2>&1 | head -1; ubus call upload-sewr upload_info" | jq -Rs .)
check 'no session (the ubus command): INVALID_ARGUMENT, none started' 'contains("(Invalid argument)") and (contains("\"upload\"") | not)'

echo "== a login with read alone (ureader: read upload-sewr)"
call "$R" upload-sewr upload_info
check 'upload_info: granted' '.result[0] == 0 and .result[1].max == 262144'
call "$R" upload-sewr upload '{"offset":0,"size":3,"data":"AAAA"}'
check 'upload: denied' '.error.code == -32002'
for m in check_upload discard restore; do
	call "$R" upload-sewr $m '{"id":"x"}'
	check "$m: denied" '.error.code == -32002'
done
call "$R" session access '{"scope":"ubus","object":"upload-sewr","function":"upload"}'
check 'session access says so (as the client asks before showing the block)' '.result[1].access == false'
call $ANON upload-sewr upload_info
check 'not signed in: denied' '.error.code == -32002'

[ "$fails" = 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
