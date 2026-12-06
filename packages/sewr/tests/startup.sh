#!/bin/sh
# Checks what the System, Startup and Scheduled tasks pages added to the
# router side, through harness.uc, with every path the plugins read or
# write redirected into a directory of its own in /tmp: sewr-system's leds
# (a fixture /sys/class/leds with a multicolour LED, and USB ports),
# rc_local and set_rc_local (/etc/rc.local there), startup, set_order and
# use_new_script (/etc/init.d, /etc/rc.d and /etc/sewr there, with
# fixture scripts), and sewr-cron's users,
# crontab and set_crontab for other users (/etc/passwd and /etc/crontabs
# there; /bin/true in place of the cron init script). Nothing of the
# router's own LEDs, rc.local, init scripts, crontabs or services is read
# or changed.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/startup.sh
#
# (-i: files go to the router on the command's standard input)
#
# Needs ucode on the router. Removes its directory at the end.

set -eu
: "${ROUTER_SH:?a shell command on the router, e.g. podman exec CONTAINER sh -c}"
HERE=$(cd "$(dirname "$0")" && pwd)
PLUGINS=$HERE/../root/usr/share/sewr/rpcd
T=/tmp/sewr-startup-test.$$
LOCAL=$(mktemp -d)
fails=0
trap '$ROUTER_SH "rm -rf $T"; rm -rf "$LOCAL"' EXIT INT TERM

put() { $ROUTER_SH "cat > $2" < "$1"; }
on() { $ROUTER_SH "$1"; }

check() {
	if printf '%s' "$REPLY" | grep -q -- "$2"; then echo "ok   $1"; else echo "FAIL $1: $REPLY"; fails=$((fails + 1)); fi
}

on "mkdir -p $T/init.d $T/rc.d $T/sewr $T/leds/rgb:status $T/leds/green:wan $T/usb/1-0:1.0/usb1-port1 $T/usb/1-0:1.0/usb1-port2 $T/crontabs && chmod 0700 $T $T/sewr"
on "printf '[none] timer heartbeat phy0rx\n' > $T/leds/rgb:status/trigger; echo 0 > $T/leds/rgb:status/brightness; echo 255 > $T/leds/rgb:status/max_brightness"
on "echo 'red green blue' > $T/leds/rgb:status/multi_index; echo '255 0 0' > $T/leds/rgb:status/multi_intensity"
on "printf 'none [netdev] timer\n' > $T/leds/green:wan/trigger; echo 1 > $T/leds/green:wan/brightness; echo 1 > $T/leds/green:wan/max_brightness"
put "$HERE/harness.uc" "$T/harness.uc"
sed -e "s|^const LEDS = '/sys/class/leds';|const LEDS = '$T/leds';|" -e "s|^const USB_DEVICES = '/sys/bus/usb/devices';|const USB_DEVICES = '$T/usb';|" \
	-e "s|^const RC_LOCAL = '/etc/rc.local';|const RC_LOCAL = '$T/rc.local';|" -e "s|^const INIT_D = '/etc/init.d';|const INIT_D = '$T/init.d';|" \
	-e "s|^const RC_D = '/etc/rc.d';|const RC_D = '$T/rc.d';|" -e "s|^const ORDER_DIR = '/etc/sewr';|const ORDER_DIR = '$T/sewr';|" "$PLUGINS/sewr-system" > "$LOCAL/system.uc"
sed -e "s|^const DIR = '/etc/crontabs';|const DIR = '$T/crontabs';|" -e "s|^const PASSWD = '/etc/passwd';|const PASSWD = '$T/passwd';|" \
	-e "s|^const CRON = '/etc/init.d/cron';|const CRON = '/bin/true';|" "$PLUGINS/sewr-cron" > "$LOCAL/cron.uc"
grep -q "'$T/leds'" "$LOCAL/system.uc" && grep -q "'$T/usb'" "$LOCAL/system.uc" && grep -q "'$T/rc.local'" "$LOCAL/system.uc" \
	&& grep -q "'$T/init.d'" "$LOCAL/system.uc" && grep -q "'$T/rc.d'" "$LOCAL/system.uc" && grep -q "'$T/sewr'" "$LOCAL/system.uc" \
	&& grep -q "'$T/crontabs'" "$LOCAL/cron.uc" && grep -q "'$T/passwd'" "$LOCAL/cron.uc" && grep -q "'/bin/true'" "$LOCAL/cron.uc" \
	|| { echo "FAIL the paths weren't redirected"; exit 1; }
put "$LOCAL/system.uc" "$T/system.uc"
put "$LOCAL/cron.uc" "$T/cron.uc"
on "ucode -c -o $T/x.bin $T/system.uc && ucode -c -o $T/x.bin $T/cron.uc" && echo "ok   both compile"

# h PLUGIN METHOD JSON: REPLY holds the reply (the JSON goes through a file: no quoting on the way)
h() {
	printf '%s' "$3" > "$LOCAL/args.json"
	put "$LOCAL/args.json" "$T/args.json"
	REPLY=$(on "ucode -L /usr/share/ucode $T/harness.uc $T/$1.uc SID $2 \"\$(cat $T/args.json)\"" 2>&1 | tr '\n' ' ')
}
# the version the plugin gives a file's text (asked, not worked out here)
ver() { printf '%s' "$REPLY" | sed -n 's/.*"version": "\([^"]*\)".*/\1/p'; }

echo "== sewr-system: LEDs"
h system leds '{}'
check 'a multicolour LED: its colours in multi_index order, its maximum' '"name": "rgb:status", "triggers": \[ "none", "timer", "heartbeat", "phy0rx" \], "active": "none", "brightness": 0, "max_brightness": 255, "colors": \[ "red", "green", "blue" \]'
check 'a plain LED: no colours' '"name": "green:wan", "triggers": \[ "none", "netdev", "timer" \], "active": "netdev", "brightness": 1, "max_brightness": 1 }'
check 'the USB ports' '"usb_ports": \[ "usb1-port1", "usb1-port2" \]'

echo "== sewr-system: rc.local"
h system rc_local '{}'; check 'no file yet' '"text": "", "version": "0-811c9dc5", "exists": false, "max": 32768'
V=$(ver)
h system set_rc_local "{\"text\":\"# boot\\nlogger hi\\texit\\nexit 0\",\"version\":\"$V\"}"; check 'written, a line break added' '"changed": true'
REPLY=$(on "cat $T/rc.local; ls -l $T/rc.local" | tr '\n' '|'); check '... as sent, 0644' '^# boot|logger hi	exit|exit 0|-rw-r--r--'
h system set_rc_local "{\"text\":\"x\",\"version\":\"$V\"}"; check 'an old version: refused, conflict' '"refused": "conflict"'
h system rc_local '{}'; V=$(ver)
h system set_rc_local "{\"text\":\"echo \\u001b[1m\\nexit 0\\n\",\"version\":\"$V\"}"; check 'a new line with a control character: refused, invalid_line 1' '"refused": "invalid_line", "line": 1'
on "printf 'echo \\033[1m old\\nexit 0\\n' > $T/rc.local"
h system rc_local '{}'; V=$(ver)
h system set_rc_local "{\"text\":\"echo \\u001b[1m old\\nlogger new\\nexit 0\\n\",\"version\":\"$V\"}"; check '... one the file had: kept' '"changed": true'
h system set_rc_local '{"text":1,"version":""}'; check 'not a string: INVALID_ARGUMENT' 'status=2'
on "head -c 40000 /dev/zero | tr '\\0' x > $T/rc.local"
h system rc_local '{}'; check 'a file over the limit: refused, unreadable, with max' '"refused": "unreadable", "max": 32768'

echo "== sewr-system: the start order"
# fixtures: a procd-style script (enabled), one disabled, one with STOP
# only, one setting START twice, one with START too far down, one with
# START=$x, a link, one others may write, and a .apk-new beside one
script() { on "printf '#!/bin/sh /etc/rc.common\n%b' '$2' > $T/init.d/$1 && chmod 0755 $T/init.d/$1"; }
script svc 'START=50 # boot order\nSTOP=10\nUSE_PROCD=1\nstart_service() { :; }\n'
script off 'START=60\n'
script stoponly 'STOP=90\n'
script twice 'START=30\nfoo() { START=40; }\n'
script far '\n\n\n\n\n\n\n\n\n\n\nSTART=20\n'
script expr 'START=${X:-50}\n'
script lowone 'START=05\n'
on "ln -s svc $T/init.d/alias; printf '#!/bin/sh /etc/rc.common\nSTART=70\n' > $T/init.d/open && chmod 0757 $T/init.d/open"
on "cd $T/rc.d && ln -s ../init.d/svc S50svc && ln -s ../init.d/svc K10svc && ln -s ../init.d/svc S70svc && ln -s ../init.d/lowone S05lowone"
h system startup '{}'
check 'a plain script: both lines can change' '"svc": { "start_line": true, "stop_line": true }'
check 'STOP only' '"stoponly": { "start_line": false, "stop_line": true }'
check 'START set twice, too far down, or not a number: not changed' '"expr": { "start_line": false, "stop_line": false }, "far": { "start_line": false, "stop_line": false }.*"twice": { "start_line": false'
REPLY=$(printf '%s' "$REPLY" | grep -c '"alias"\|"open"' || true); check 'a link and a script others may write: not listed' '^0$'
h system set_order '{"name":"svc","start":75}'
check 'START changed on an enabled script: still enabled, the numbers before kept' '"changed": true, "enabled": true, "package": { "start": 50 }'
REPLY=$(on "head -2 $T/init.d/svc | tail -1; ls -l $T/init.d/svc | cut -c1-10; ls $T/rc.d | tr '\n' ' '; cat $T/sewr/startup-order.json; ls -a $T/init.d | grep -c sewr || true" | tr '\n' '|')
check '... the line (its comment kept), 0755, every S##svc link moved to S75 (the stray S70 too), K10 left, recorded' '^START=75 # boot order|-rwxr-xr-x|K10svc S05lowone S75svc { "svc": { "start": "50", "hash": "[0-9a-f]\{32\}" } }|0|$'
h system set_order '{"name":"svc","start":75}'; check 'the same number again: unchanged' '"changed": false, "enabled": true }'
h system set_order '{"name":"svc","stop":5}'; check 'STOP to 5: two digits' '"changed": true'
REPLY=$(on "sed -n 3p $T/init.d/svc; ls $T/rc.d | tr '\n' ' '" | tr '\n' '|'); check '... STOP=05, K05svc' '^STOP=05|K05svc S05lowone S75svc $'
h system startup '{}'; check 'startup: the numbers before both changes' '"svc": { "start_line": true, "stop_line": true, "package": { "start": 50, "stop": 10 } }'
h system set_order '{"name":"svc","start":50,"stop":10}'; check 'back to the numbers before: no package order left' '"changed": true, "enabled": true }'
REPLY=$(on "printf '#!/bin/sh /etc/rc.common\nSTART=50 # boot order\nSTOP=10\nUSE_PROCD=1\nstart_service() { :; }\n' | cmp - $T/init.d/svc && echo same; ls $T/rc.d | tr '\n' ' '; ls $T/sewr | wc -l" | tr '\n' '|')
check '... the script byte for byte as it was, its links back, the record gone' '^same|K10svc S05lowone S50svc 0|$'
h system set_order '{"name":"off","start":65}'; check 'a disabled script: changed, not enabled' '"changed": true, "enabled": false'
REPLY=$(on "ls $T/rc.d | grep -c off || true"); check '... no link made' '^0$'
h system set_order '{"name":"lowone","start":7}'; check 'START=05 to 7: written 07' '"changed": true, "enabled": true'
REPLY=$(on "ls $T/rc.d | tr '\n' ' '"); check '... S07lowone' 'S07lowone'
h system set_order '{"name":"lowone","start":5}'; check '... and back: as it was written (05)' '"changed": true, "enabled": true }'
REPLY=$(on "sed -n 2p $T/init.d/lowone"); check '... START=05' '^START=05$'
h system set_order '{"name":"stoponly","start":20}'; check 'START on a script without one: refused, unsupported' '"refused": "unsupported", "option": "START"'
h system set_order '{"name":"twice","start":35}'; check 'START set twice: refused' '"refused": "unsupported", "option": "START"'
h system set_order '{"name":"far","start":35}'; check 'START after the lines rpcd reads: refused' '"refused": "unsupported"'
h system set_order '{"name":"expr","start":35}'; check 'START=${X:-50}: refused' '"refused": "unsupported"'
h system set_order '{"name":"alias","start":35}'; check 'a link: refused, not_script' '"refused": "not_script"'
h system set_order '{"name":"open","start":35}'; check 'a script others may write: refused, not_script' '"refused": "not_script"'
h system set_order '{"name":"ghost","start":35}'; check 'no such script: NOT_FOUND' 'status=4'
for bad in '{"name":"svc"}' '{"name":"svc","start":8}' '{"name":"svc","start":9}' '{"name":"svc","start":100}' '{"name":"svc","start":-1}' \
	'{"name":"svc","start":"50"}' '{"name":"../svc","start":50}' '{"name":"..","start":50}' '{"name":"svc","start":50.5}'; do
	h system set_order "$bad"; check "$bad: INVALID_ARGUMENT" 'status=2'
done
REPLY=$(on "sed -n 2p $T/init.d/svc"); check '... the script untouched' '^START=50 # boot order$'

on "cp $T/sewr/startup-order.json $T/rec.keep"
restore_record() { on "cp $T/rec.keep $T/sewr/startup-order.json && chmod 0600 $T/sewr/startup-order.json"; }
# START=5 as rc.common's enable writes it (S5one): moved, no second link
script one 'START=5\n'
on "cd $T/rc.d && ln -s ../init.d/one S5one"
h system startup '{}'; check 'a one-digit START=5: listed, changeable' '"one": { "start_line": true, "stop_line": false }'
h system set_order '{"name":"one","start":7}'; check 'START=5 enabled, to 7' '"changed": true, "enabled": true, "package": { "start": 5 }'
REPLY=$(on "ls $T/rc.d | grep '^[SK][0-9]*one$' | tr '\n' ' '"); check '... exactly one S link, S07one (no S5one left)' '^S07one $'
h system set_order '{"name":"one","start":5}'; check '... and back: as written (5)' '"changed": true, "enabled": true }'
REPLY=$(on "ls $T/rc.d | grep '^[SK][0-9]*one$' | tr '\n' ' '; sed -n 2p $T/init.d/one" | tr '\n' '|'); check '... S5one only (as written); START=5 as it was' '^S5one START=5|$'
on "rm -f $T/rc.d/S5one $T/rc.d/S07one $T/init.d/one"; restore_record

# a script over the 1 MiB read limit is listed, not changed; one of 140 KB is
on "{ printf '#!/bin/sh /etc/rc.common\nSTART=20\n'; head -c 1100000 /dev/zero | tr '\0' '#'; } > $T/init.d/big && chmod 0755 $T/init.d/big"
on "{ printf '#!/bin/sh /etc/rc.common\nSTART=21\n'; head -c 140000 /dev/zero | tr '\0' '#'; } > $T/init.d/mid && chmod 0755 $T/init.d/mid"
h system startup '{}'; check 'a script over 1 MiB: listed, no lines' '"big": { "start_line": false, "stop_line": false }'
check '... one of 140 KB: its lines can change' '"mid": { "start_line": true, "stop_line": false }'
h system set_order '{"name":"big","start":30}'; check '... set_order on the big one: refused, too_big' '"refused": "too_big"'
h system set_order '{"name":"mid","start":31}'; check '... on the 140 KB one: changed' '"changed": true, "enabled": false'
on "rm -f $T/init.d/big $T/init.d/mid"
restore_record

# a record only holds while the script is as sewr wrote it
script hand 'START=40\n'
h system set_order '{"name":"hand","start":41}'; check 'a record for hand: START=40 before' '"package": { "start": 40 }'
on "sed -i 's/START=41/START=44/' $T/init.d/hand"
h system startup '{}'; check 'the script edited by hand: no package order shown' '"hand": { "start_line": true, "stop_line": false }'
h system set_order '{"name":"hand","start":45}'; check '... set_order starts from the new text: its own 44 is the number before' '"changed": true, "enabled": false, "package": { "start": 44 }'
on "printf '{\"hand\":{\"start\":\"x\",\"stop\":\"123\",\"hash\":\"nothex\"},\"../x\":{\"start\":\"1\"}}' > $T/sewr/startup-order.json"
h system startup '{}'; check 'a record with values not numbers: ignored' '"hand": { "start_line": true, "stop_line": false }'
on "rm -f $T/init.d/hand"; restore_record

# the record's directory must be root's alone
script dir 'START=60\n'
on "chmod 0755 $T/sewr"
h system set_order '{"name":"dir","start":61}'; check 'the record directory open to others: nothing written, UNKNOWN_ERROR' 'status=9'
REPLY=$(on "sed -n 2p $T/init.d/dir; cmp -s $T/rec.keep $T/sewr/startup-order.json && echo same" | tr '\n' '|'); check '... the script untouched, the record too' '^START=60|same|$'
on "chmod 0700 $T/sewr; rm -f $T/init.d/dir"

echo "== sewr-system: the package's new script"
h system set_order '{"name":"svc","start":80}'
on "printf '#!/bin/sh /etc/rc.common\n# new\nSTART=55\nSTOP=10\nUSE_PROCD=1\n' > $T/init.d/svc.apk-new && chmod 0755 $T/init.d/svc.apk-new"
h system startup '{}'; check 'startup: a new script waits, the .apk-new itself not listed' '"svc": { "start_line": true, "stop_line": true, "package": { "start": 50 }, "pending": true }'
REPLY=$(printf '%s' "$REPLY" | grep -c 'apk-new' || true); check '...' '^0$'
h system set_order '{"name":"svc.apk-new","start":40}'; check 'set_order on the .apk-new: refused, held' '"refused": "held"'
h system use_new_script '{"name":"off"}'; check 'use_new_script without a .apk-new: NOT_FOUND' 'status=4'
h system use_new_script '{"name":"svc","keep_order":true}'
check 'use_new_script keeping the order: START=80 written into the new one' '"enabled": true, "kept": true, "replaced": "[^"]*/sewr/init.d-replaced/svc", "start": 80, "stop": 10'
REPLY=$(on "sed -n 2,3p $T/init.d/svc; ls $T/init.d | grep -c apk-new || true; ls $T/rc.d | tr '\n' ' '; cat $T/sewr/startup-order.json" | tr '\n' '|')
check '... the new text, the .apk-new gone, the links where they were, its own number recorded' '^# new|START=80|0|K10svc S05lowone S80svc { "off": { "start": "60", "hash": "[0-9a-f]\{32\}" }, "svc": { "hash": "[0-9a-f]\{32\}", "start": "55" } }|$'
on "printf '#!/bin/sh /etc/rc.common\n# newer\nSTART=60\nSTOP=10\n' > $T/init.d/svc.apk-new && chmod 0755 $T/init.d/svc.apk-new"
h system use_new_script '{"name":"svc"}'; check "use_new_script with the package's order" '"enabled": true, "kept": false, "replaced": "[^"]*/init.d-replaced/svc", "start": 60, "stop": 10'
REPLY=$(on "ls $T/rc.d | tr '\n' ' '; cat $T/sewr/startup-order.json" | tr '\n' '|'); check "... S60svc, svc's record gone" '^K10svc S05lowone S60svc { "off": { "start": "60", "hash": "[0-9a-f]\{32\}" } }|$'
on "printf '#!/bin/sh /etc/rc.common\nSTART=\${S:-1}\n' > $T/init.d/svc.apk-new && chmod 0755 $T/init.d/svc.apk-new"
h system set_order '{"name":"svc","start":61}'
h system use_new_script '{"name":"svc","keep_order":true}'; check "keeping the order where the new one's START can't change: refused, nothing moved" '"refused": "unsupported", "option": "START"'
REPLY=$(on "sed -n 3p $T/init.d/svc; ls $T/init.d | grep -c apk-new" | tr '\n' '|'); check '...' '^START=61|1|$'
on "chmod 0777 $T/init.d/svc.apk-new"
h system use_new_script '{"name":"svc"}'; check 'a .apk-new others may write: refused, not_script' '"refused": "not_script"'
h system use_new_script '{"name":"svc","keep_order":1}'; check 'keep_order not a boolean: INVALID_ARGUMENT' 'status=2'
REPLY=$(on "ls -ld $T/sewr/init.d-replaced | cut -c1-10; ls -l $T/sewr/init.d-replaced/svc | cut -c1-10; sed -n 2p $T/sewr/init.d-replaced/svc" | tr '\n' '|'); check 'the replaced script kept: root-only directory, 0600, the text it had (the earlier new script)' '^drwx------|-rw-------|# new|$'
# an enabled script whose START isn't plain, taking the package's order: refused
script plain 'START=50\n'
script nonplain 'START=${X:-50}\n'
on "cd $T/rc.d && ln -s ../init.d/nonplain S50nonplain && ln -s ../init.d/plain S50plain"
on "printf '#!/bin/sh /etc/rc.common\nSTART=60\n' > $T/init.d/nonplain.apk-new && chmod 0755 $T/init.d/nonplain.apk-new"
on "printf '#!/bin/sh /etc/rc.common\nSTART=\${S:-60}\n' > $T/init.d/plain.apk-new && chmod 0755 $T/init.d/plain.apk-new"
h system use_new_script '{"name":"nonplain"}'; check 'enabled, its START not plain, the package taken: refused, unsupported' '"refused": "unsupported", "option": "START"'
h system use_new_script '{"name":"plain"}'; check 'enabled, the new one'"'"'s START not plain: refused, unsupported' '"refused": "unsupported", "option": "START"'
h system use_new_script '{"name":"nonplain","keep_order":true}'; check 'the same keeping the order (the old START not plain, enabled): refused, unsupported' '"refused": "unsupported", "option": "START"'
REPLY=$(on "ls $T/init.d | grep -c apk-new; ls $T/rc.d | grep -c 'nonplain\|plain'" | tr '\n' '|'); check '... nothing moved' '^3|2|$'
on "rm -f $T/rc.d/S50nonplain"
h system use_new_script '{"name":"nonplain"}'; check 'the same, disabled: put in place' '"enabled": false, "kept": false, "replaced"'
on "rm -f $T/rc.d/S50plain $T/init.d/plain* $T/init.d/nonplain*; rm -f $T/sewr/startup-order.json"
# no /etc/sewr yet: made 0700 for the copy
script fresh 'START=50\n'
on "printf '#!/bin/sh /etc/rc.common\nSTART=60\n' > $T/init.d/fresh.apk-new && chmod 0755 $T/init.d/fresh.apk-new; rm -rf $T/sewr"
h system use_new_script '{"name":"fresh","keep_order":true}'; check 'no record directory yet: made, use_new_script works' '"kept": true, "replaced": "[^"]*/init.d-replaced/fresh", "start": 50'
REPLY=$(on "ls -ld $T/sewr | cut -c1-10; ls -l $T/sewr/init.d-replaced/fresh | cut -c1-10; ls -A $T/init.d | grep -c 'fresh.apk-new\|sewr-new' || true" | tr '\n' '|'); check '... 0700, the copy 0600, no .apk-new or temporary file left' '^drwx------|-rw-------|0|$'
h system set_order '{"name":".x","start":50}'; check 'a name starting with a dot: INVALID_ARGUMENT' 'status=2'
h system use_new_script '{"name":".x"}'; check '... for use_new_script too' 'status=2'
on "rm -f $T/init.d/fresh"

echo "== sewr-cron: users and their crontabs"
printf 'root:x:0:0:root:/root:/bin/ash\ndaemon:*:1:1:daemon:/var:/bin/false\nnobody:*:65534:65534:nobody:/var:/bin/false\nbad/name:x:5:5::/:/bin/false\nroot:x:9:9:dup:/:/bin/sh\n' > "$LOCAL/passwd"
put "$LOCAL/passwd" "$T/passwd"
on "printf '0 4 * * * date\n' > $T/crontabs/root; : > $T/crontabs/olduser"
h cron users '{}'
check 'the users, which have a crontab' '"users": \[ { "name": "root", "uid": 0, "crontab": true }, { "name": "daemon", "uid": 1, "crontab": false }, { "name": "nobody", "uid": 65534, "crontab": false } \]'
check '... and crontab files with no such user' '"unknown": \[ "olduser" \]'
h cron crontab '{}'; check "root's by default" '"text": "0 4 \* \* \* date\\n"'
h cron crontab '{"user":"nobody"}'; check "nobody's: none yet" '"exists": false'
V=$(ver)
h cron set_crontab "{\"user\":\"nobody\",\"text\":\"*/5 * * * * /usr/bin/true\",\"version\":\"$V\"}"; check "nobody's written, cron restarted" '"changed": true, "version": "[^"]*", "restarted": true'
REPLY=$(on "cat $T/crontabs/nobody; ls -l $T/crontabs/nobody; cat $T/crontabs/root" | tr '\n' '|'); check '... 0600, the root crontab untouched' '^\*/5 \* \* \* \* /usr/bin/true|-rw-------.*|0 4 \* \* \* date|$'
h cron set_crontab "{\"user\":\"nobody\",\"text\":\"@reboot x\",\"version\":\"$(ver)\"}"
h cron crontab '{"user":"nobody"}'; V=$(ver)
h cron set_crontab "{\"user\":\"nobody\",\"text\":\"@reboot x\",\"version\":\"$V\"}"; check "a line crond wouldn't read: refused for another user too" '"refused": "invalid_line", "line": 1'
h cron crontab '{"user":"olduser"}'; check 'a crontab file with no user: read (to empty it)' '"exists": true'
for bad in '"ghost"' '"../root"' '"root/x"' '"."' '".."' '"a b"' '"bad/name"'; do
	h cron crontab "{\"user\":$bad}"; check "user $bad: refused" 'status=[24]'
done
h cron set_crontab '{"user":"ghost","text":"","version":"0-811c9dc5"}'; check 'writing for no such user: NOT_FOUND, nothing made' 'status=4'
REPLY=$(on "ls $T/crontabs | tr '\n' ' '"); check '... no file for it' '^nobody olduser root $'
h cron crontab '{"user":1}'; check 'a user not a string: INVALID_ARGUMENT' 'status=2'
on "head -c 40000 /dev/zero | tr '\\0' x > $T/crontabs/olduser"
h cron crontab '{"user":"olduser"}'; check 'a crontab over the limit: refused, unreadable, with max' '"refused": "unreadable", "max": 32768 } status=0'
h cron crontab '{}'; check "a crontab read says its max" '"exists": true, "max": 32768'

[ $fails -eq 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
