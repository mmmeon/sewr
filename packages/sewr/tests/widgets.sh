#!/bin/sh
# Checks a package's page with step 6a's widgets end to end against a real
# rpcd: the fixture plugin (widgets-sewr.uc), its ACL and its definition
# (ui/core/test/fixtures/widgets.json), over uhttpd's /ubus, as the page
# calls them: a job read from an offset, a file written with its version, a
# file made on a click, a form's value of several lines through uci.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/widgets.sh URL
#
#   URL  e.g. http://127.0.0.1:8188
#
# It puts the three files in place for the run and, with KEEP=1, leaves
# them there for a look in a browser; the router's watch on the configs
# (drift) and the configs it changes are moved aside while it runs and
# put back at the end (with KEEP=1, by the next run without it). Dev
# container or test router only.
# Needs curl and jq; the root password in PASSWORD, empty by default.

set -eu
BASE=${1:?usage: $0 URL}
URL=$BASE/ubus
PASSWORD=${PASSWORD:-}
HERE=$(dirname "$0")
ROUTER_SH=${ROUTER_SH:?ROUTER_SH: how to run a shell on the router}
fails=0

router() { $ROUTER_SH "$1"; }

call() { # SID OBJECT METHOD [JSON]: REPLY holds the reply
	args=${4:-}
	[ -n "$args" ] || args='{}'
	REPLY=$(printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$args]}" |
		curl -s "$URL" -H 'Content-Type: application/json' --data-binary @-)
}

check() { # NAME JQ [VALUE]
	if printf '%s' "$REPLY" | jq -e --arg v "${3-}" "$2" >/dev/null 2>&1; then
		echo "ok   $1"
	else
		echo "FAIL $1: $(printf '%s' "$REPLY" | cut -c1-300)"
		fails=$((fails + 1))
	fi
}

setup() {
	# the router's watch on the configs (drift) and the configs this
	# changes (rpcd widgets) aside while this runs, put back whole at the end
	# (with KEEP=1 too, once a run without it removes the fixtures): the
	# applies here mark configs and the commands commit some, which writes
	# them again in uci's own form; the fixture's config comes and goes.
	# A run stopped, or one with KEEP=1, leaves /tmp/sewr-widgets-test-aside:
	# the next run stops at once, and puts everything back on its way out.
	router "[ ! -e /tmp/sewr-widgets-test-aside ] || { echo '/tmp/sewr-widgets-test-aside is there (a run stopped, or one with KEEP=1): putting the fixtures, configs and watch back; run again' >&2; exit 1; }
		mkdir /tmp/sewr-widgets-test-aside /tmp/sewr-widgets-test-aside/config; [ ! -e /etc/sewr/drift ] || mv /etc/sewr/drift /tmp/sewr-widgets-test-aside/drift
		for c in rpcd widgets; do if [ -e /etc/config/\$c ]; then cp -p /etc/config/\$c /tmp/sewr-widgets-test-aside/config/\$c; else : > /tmp/sewr-widgets-test-aside/config/\$c.none; fi; done"
	$ROUTER_SH 'cat > /usr/share/rpcd/ucode/widgets-sewr' < "$HERE/widgets-sewr.uc"
	$ROUTER_SH 'cat > /usr/share/rpcd/acl.d/widgets-sewr.json' < "$HERE/widgets-sewr.acl.json"
	$ROUTER_SH 'cat > /usr/share/sewr/ext.d/widgets.json' < "$HERE/../../../ui/core/test/fixtures/widgets.json"
	router "chmod 644 /usr/share/rpcd/ucode/widgets-sewr /usr/share/rpcd/acl.d/widgets-sewr.json /usr/share/sewr/ext.d/widgets.json
		rm -f /tmp/widgets-notes; rm -rf /tmp/widgets-sewr
		printf 'config main main\n\toption name fixture\n' > /etc/config/widgets
		uci -q delete rpcd.wreader; uci set rpcd.wreader=login; uci set rpcd.wreader.username=wreader; uci set rpcd.wreader.password='\$p\$root'
		uci add_list rpcd.wreader.read='sewr*'; uci add_list rpcd.wreader.read=widgets-sewr; uci commit rpcd
		/etc/init.d/rpcd restart" >/dev/null 2>&1
	sleep 2
}

# back: the configs and the watch as they were (setup), then rpcd again
back() {
	router "if [ -d /tmp/sewr-widgets-test-aside ]; then
			for c in rpcd widgets; do if [ -e /tmp/sewr-widgets-test-aside/config/\$c.none ]; then rm -f /etc/config/\$c; elif [ -e /tmp/sewr-widgets-test-aside/config/\$c ]; then cp -p /tmp/sewr-widgets-test-aside/config/\$c /etc/config/\$c; fi; done
			rm -rf /etc/sewr/drift; [ ! -e /tmp/sewr-widgets-test-aside/drift ] || mv /tmp/sewr-widgets-test-aside/drift /etc/sewr/drift; rm -rf /tmp/sewr-widgets-test-aside
		fi
		/etc/init.d/rpcd restart" >/dev/null 2>&1 || true
}

teardown() {
	[ -n "${KEEP:-}" ] && return
	router 'uci -q delete rpcd.wreader; uci commit rpcd
		rm -f /usr/share/rpcd/ucode/widgets-sewr /usr/share/rpcd/acl.d/widgets-sewr.json /usr/share/sewr/ext.d/widgets.json /etc/config/widgets /tmp/widgets-notes /tmp/widgets-notes.bin /tmp/widgets-notes.fails
		rm -rf /tmp/widgets-sewr' >/dev/null 2>&1
	back
}
trap teardown EXIT

setup
call 00000000000000000000000000000000 session login "{\"username\":\"root\",\"password\":\"$PASSWORD\"}"
S=$(printf '%s' "$REPLY" | jq -r '.result[1].ubus_rpc_session')
[ "$S" != null ] || { echo "can't log in" >&2; exit 1; }

echo "== the file reaches the clients (the checker's verdict is theirs: core's tests)"
call "$S" sewr-ext list
check 'handed out, no file-level error' '[.result[1].files[] | select(.name == "widgets.json") | select(.error == null)] | length == 1'

echo "== a job"
call "$S" widgets-sewr get_job '{"id":"","offset":0,"generation":0}'
check 'none yet' '.result[1].job == null'
call "$S" widgets-sewr run
check 'started' '.result[1].started == true'
sleep 2
call "$S" widgets-sewr get_job '{"id":"","offset":0,"generation":0}'
check 'running, with output' '.result[1].job.running == true and (.result[1].output | contains("line 1"))'
ID=$(printf '%s' "$REPLY" | jq -r '.result[1].job.id')
NEXT=$(printf '%s' "$REPLY" | jq -r '.result[1].next')
call "$S" widgets-sewr run
check 'a second start: busy' '.result[1].busy == true'
sleep 6
call "$S" widgets-sewr get_job "{\"id\":\"$ID\",\"offset\":$NEXT,\"generation\":0}"
check 'from the offset; ended with its code' ".result[1].offset == $NEXT and .result[1].job.running == false and .result[1].job.code == 0 and (.result[1].output | contains(\"line 1\\n\") | not)"

echo "== a file block's read and write"
call "$S" widgets-sewr read_notes
check 'empty at first' '.result[1].text == ""'
V=$(printf '%s' "$REPLY" | jq -r '.result[1].version')
call "$S" widgets-sewr write_notes "{\"text\":\"one\\ntwo\\n\",\"version\":\"$V\"}"
check 'written' '.result[1].version != null'
call "$S" widgets-sewr write_notes "{\"text\":\"late\\n\",\"version\":\"$V\"}"
check 'an old version: a conflict, nothing written' '.result[1].conflict == true'
call "$S" widgets-sewr read_notes
check 'as written' '.result[1].text == "one\ntwo\n"'

echo "== a file on a click"
call "$S" widgets-sewr get_report
check 'text, and a name the client won'\''t take' '.result[1].text == "exported\ntext\n"'
call "$S" widgets-sewr make_backup '{"address":"192.0.2.1"}'
check 'base64, its name from the call' '.result[1].data == "AAEC/wA=" and .result[1].name == "backup-192.0.2.1.bin"'

echo "== a form's value of several lines"
call "$S" uci set '{"config":"widgets","section":"main","values":{"motd":"line one\nline two\n"}}'
check 'staged' '.result[0] == 0'
call "$S" uci get '{"config":"widgets","section":"main","option":"motd"}'
check 'read back as it was' '.result[1].value == "line one\nline two\n"'
call "$S" uci revert '{"config":"widgets"}'

echo "== a value of several lines through apply and confirm, then apply and rollback"
call "$S" uci set '{"config":"widgets","section":"main","values":{"motd":"keep one\nkeep two\n"}}'
call "$S" sewr apply '{"timeout":30}'
check 'applied' '.result[0] == 0'
TOKEN=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
sleep 4
call "$S" sewr confirm "{\"token\":\"$TOKEN\"}"
check 'applied and confirmed' '.result == [0, {"confirmed": true}]'
# (uci prints a line end after the value)
REPLY=$(router "uci -q get widgets.main.motd" | jq -Rs .); check 'confirmed, read by uci as written' '. == "keep one\nkeep two\n\n"'
call "$S" uci set '{"config":"widgets","section":"main","values":{"motd":"changed\nagain\n"}}'
call "$S" sewr apply '{"timeout":30}'
check 'applied, waiting for its confirm' '.result[0] == 0 and (.result[1].token | length) > 0'
TOKEN=$(printf '%s' "$REPLY" | jq -r '.result[1].token')
sleep 1
REPLY=$(router "uci -q get widgets.main.motd" | jq -Rs .); check 'applied: the new value in the file' '. == "changed\nagain\n\n"'
call "$S" sewr rollback "{\"token\":\"$TOKEN\"}"
check 'rolled back' '.result[0] == 0'
sleep 1
REPLY=$(router "uci -q get widgets.main.motd" | jq -Rs .); check 'rolled back: the old lines' '. == "keep one\nkeep two\n\n"'

echo "== NUL bytes"
call "$S" widgets-sewr put_binary '{"data":"AAH/AAA="}'
check 'a binary file'\''s base64: every byte reaches the plugin' '.result[1].length == 5 and .result[1].stored == 5'
router 'printf "a\000b" > /tmp/widgets-notes'
call "$S" widgets-sewr read_notes
check 'a file with a NUL: refused by the plugin, never a part of it' '.result[1].error == "Not a text file"'

echo "== rpcd's own word"
call 00000000000000000000000000000000 widgets-sewr read_notes
check 'not signed in: denied' '.error.code == -32002'

[ "$fails" = 0 ] && echo "all passed" || { echo "$fails failed"; exit 1; }
