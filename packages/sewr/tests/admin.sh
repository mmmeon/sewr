#!/bin/sh
# Checks what the Administration page added to the router side outside
# rpcd, through harness.uc, with every path the plugins read or write
# redirected into a directory of its own in /tmp: sewr-logins (rpcd's
# logins: its config and /etc/shadow are copies there; the hashes it makes
# checked against openssl passwd -1 here) and sewr-system's users and
# their passwords (/etc/passwd, /etc/shadow and /etc/shells copies there,
# passwd a stub that records what it was given), authorized keys and
# their options for dropbear and OpenSSH (both files, sshd and its
# config there), cert_paths and upload_cert (/etc/uhttpd-sewr there),
# HTTP authentication (/etc/httpd.conf there) and the cleanup of unused
# files (the UCI configs, staged changes and history there). Nothing of
# the router's own config, users, logins, keys or certificates is read or
# changed.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/admin.sh
#
# (-i: files go to the router on the command's standard input)
#
# Needs ucode on the router, openssl here (for the hashes and a test
# certificate). Removes its directory at the end.

set -eu
: "${ROUTER_SH:?a shell command on the router, e.g. podman exec CONTAINER sh -c}"
HERE=$(cd "$(dirname "$0")" && pwd)
PLUGINS=$HERE/../root/usr/share/sewr/rpcd
T=/tmp/sewr-admin-test.$$
LOCAL=$(mktemp -d)
fails=0
trap '$ROUTER_SH "rm -rf $T"; rm -rf "$LOCAL"' EXIT INT TERM

put() { $ROUTER_SH "cat > $2" < "$1"; }
on() { $ROUTER_SH "$1"; }

check() {
	if printf '%s' "$REPLY" | grep -q -- "$2"; then echo "ok   $1"; else echo "FAIL $1: $REPLY"; fails=$((fails + 1)); fi
}

on "mkdir -p $T/config $T/dropbear $T/staged/s1 $T/history && chmod 0700 $T"
put "$HERE/harness.uc" "$T/harness.uc"
sed -e "s|^const CONFDIR = null;|const CONFDIR = '$T/config';|" -e "s|^const SHADOW = '/etc/shadow';|const SHADOW = '$T/shadow';|" "$PLUGINS/sewr-logins" > "$LOCAL/logins.uc"
sed -e "s|^const KEYS_DIR = '/etc/dropbear';|const KEYS_DIR = '$T/dropbear';|" -e "s|^const CERT_PARENT = '/etc';|const CERT_PARENT = '$T';|" \
	-e "s|^const CONFDIR = null;|const CONFDIR = '$T/config';|" -e "s|^const SHADOW = '/etc/shadow';|const SHADOW = '$T/shadow';|" \
	-e "s|^const PASSWD_FILE = '/etc/passwd';|const PASSWD_FILE = '$T/passwd';|" -e "s|^const SHELLS = '/etc/shells';|const SHELLS = '$T/shells';|" \
	-e "s|^const PASSWD_USER = '/bin/busybox passwd';|const PASSWD_USER = '$T/passwd.sh';|" \
	-e "s|^const SSHD_BIN = '/usr/sbin/sshd';|const SSHD_BIN = '$T/sshd';|" -e "s|^const SSHD_CONFIG = '/etc/ssh/sshd_config';|const SSHD_CONFIG = '$T/sshd_config';|" \
	-e "s|^const SSH_DIR = '/root/.ssh';|const SSH_DIR = '$T/ssh';|" -e "s|^const VERSION_KEY = '/var/run/sewr-version.key';|const VERSION_KEY = '$T/version.key';|" \
	-e "s|^const HTTPD_CONF = '/etc/httpd.conf';|const HTTPD_CONF = '$T/httpd.conf';|" \
	-e "s|^const UHTTPD_STAGED = '/var/run/rpcd/uci-\*/uhttpd';|const UHTTPD_STAGED = '$T/staged/*/uhttpd';|" \
	-e "s|^const UHTTPD_SNAPSHOT = '/var/run/rpcd/snapshot-files/uhttpd';|const UHTTPD_SNAPSHOT = '$T/snapshot';|" \
	-e "s|^const HISTORY = '/etc/sewr/history/\*.json';|const HISTORY = '$T/history/*.json';|" "$PLUGINS/sewr-system" > "$LOCAL/system.uc"
grep -q "'$T/config'" "$LOCAL/logins.uc" && grep -q "'$T/dropbear'" "$LOCAL/system.uc" && grep -q "'$T';" "$LOCAL/system.uc" || { echo "FAIL the paths weren't redirected"; exit 1; }
for c in CONFDIR SHADOW PASSWD_FILE SHELLS PASSWD_USER SSHD_BIN SSHD_CONFIG SSH_DIR VERSION_KEY HTTPD_CONF UHTTPD_STAGED UHTTPD_SNAPSHOT HISTORY; do
	grep -q "^const $c = '$T" "$LOCAL/system.uc" || { echo "FAIL $c wasn't redirected"; exit 1; }
done
put "$LOCAL/logins.uc" "$T/logins.uc"
put "$LOCAL/system.uc" "$T/system.uc"
on "ucode -c -o $T/x.bin $T/logins.uc && ucode -c -o $T/x.bin $T/system.uc" && echo "ok   both compile"

printf 'root:$1$abc$xyz:1::::::\nnobody:*:0::::::\ndaemon:!:0::::::\nalice:$5$s$h:1::::::\n' > "$LOCAL/shadow"
printf "config rpcd\n\toption timeout 30\n\nconfig login root\n\toption username 'root'\n\toption password '\$p\$root'\n\tlist read '*'\n\tlist write '*'\n" > "$LOCAL/rpcd"
put "$LOCAL/shadow" "$T/shadow"
put "$LOCAL/rpcd" "$T/config/rpcd"

# h PLUGIN METHOD JSON: REPLY holds the reply (the JSON goes through a file: no quoting on the way)
h() {
	printf '%s' "$3" > "$LOCAL/args.json"
	put "$LOCAL/args.json" "$T/args.json"
	REPLY=$(on "ucode -L /usr/share/ucode $T/harness.uc $T/$1.uc SID $2 \"\$(cat $T/args.json)\"" 2>&1 | tr '\n' ' ')
}

echo "== sewr-logins"
h logins list '{}'
check 'list: root as a system user'"'"'s password, no hash' '"password": "system", "user": "root"'
check 'list: only users with a password' '"users": \[ "root", "alice" \]'
check 'list: the ACL groups' '"groups": \['
h logins set '{"username":"bob","password":"hunter2 x","read":["sewr*"],"write":[]}'
check 'a new login with its own password' '"section": "cfg'
HASH=$(on "grep -o '\\\$1\\\$[^'\'']*' $T/config/rpcd")
SALT=$(printf '%s' "$HASH" | cut -d'$' -f3)
[ "$(openssl passwd -1 -salt "$SALT" 'hunter2 x')" = "$HASH" ] && echo "ok   its MD5-crypt hash is openssl's" || { echo "FAIL hash $HASH"; fails=$((fails + 1)); }
h logins list '{}'
check '... listed as its own, the hash not shown' '"username": "bob", "password": "own"'
printf '%s' "$REPLY" | grep -q '\$1\$' && { echo "FAIL list shows a hash"; fails=$((fails + 1)); } || echo "ok   no hash in the list"
h logins set '{"username":"bob","user":"root"}'; check 'a username twice: refused' '"refused": "exists"'
for bad in '{"username":"bad name","password":"x"}' '{"username":"c","user":"nobody"}' '{"username":"c","password":"a","user":"root"}' \
	'{"username":"c","password":"a\nb"}' '{"username":"c","password":"pw","read":["$(reboot)"]}' '{"username":"c"}'; do
	h logins set "$bad"; check "refused: $bad" 'status=2'
done
h logins set '{"section":"root","username":"root","write":[]}'; check 'the last administrator demoted: refused' '"refused": "last_admin"'
h logins remove '{"section":"root"}'; check 'the last administrator removed: refused' '"refused": "last_admin"'
h logins set '{"section":"root","username":"root","password":"","user":"","write":["sewr"],"force":true}'; check '... forced: done ('"''"' password and user: kept)' '"section": "root"'
REPLY=$(on "cat $T/config/rpcd" | tr '\n' ' ')
check 'read kept when not sent' "login 'root'.*list read '\*'"
check "... the password too" "login 'root'.*option password '\\\$p\\\$root'"
h logins set '{"section":"","username":"carol","password":""}'; check 'a new login: '"''"' section is none, '"''"' password none either: refused' 'status=2'
h logins remove '{"section":"nope"}'; check 'not there: NOT_FOUND' 'status=4'
h logins remove '{}'; check 'no section: INVALID_ARGUMENT' 'status=2'
h logins remove '{"section":"a b"}'; check 'not a section name: INVALID_ARGUMENT' 'status=2'
h logins set '{"section":"a;b","username":"x","user":"root"}'; check 'set: not a section name: INVALID_ARGUMENT' 'status=2'
h logins set '{"section":"nope","username":"x","user":"root"}'; check 'set: no such login: NOT_FOUND' 'status=4'
h logins remove '{"name":"root"}'; check 'name, the old name of section, is gone' 'status=2'

echo "== sewr-system: key options"
ED=AAAAC3NzaC1lZDI1NTE5AAAAIGWibj9byW3kP7wCRi9buIH4I4VXQCyPxOH5Y+zjydXG
printf '# a comment\nssh-ed25519 %s me@x\nfrom="1.2.3.4" ssh-ed25519 %s again\n' $ED $ED > "$LOCAL/keys"
put "$LOCAL/keys" "$T/dropbear/authorized_keys"
h system set_key_options "{\"key\":\"$ED\",\"options\":\"no-pty,command=\\\"echo \\\\\\\"hi\\\\\\\"\\\",permitopen=\\\"[::1]:*\\\"\"}"
check 'options set on both lines' '"lines": 2'
REPLY=$(on "cat $T/dropbear/authorized_keys" | tr '\n' '|')
check '... written as given, the comment kept' '^# a comment|no-pty,command="echo \\"hi\\"",permitopen="\[::1\]:\*" ssh-ed25519 [^ ]* me@x|'
for bad in 'from=\"1.2.3.4\"' 'no-pty,' 'no-pty ' 'command=\"a\",command=\"b\"' 'permitopen=\"x:99999\"' 'no-pty=\"1\"'; do
	h system set_key_options "{\"key\":\"$ED\",\"options\":\"$bad\"}"; check "refused: $bad" 'status=2'
done
h system set_key_options '{"key":"AAAA","options":""}'; check 'another key: NOT_FOUND' 'status=4'
h system set_key_options "{\"key\":\"$ED\",\"options\":\"\"}"; check 'options removed' '"lines": 2'

echo "== sewr-system: certificates"
h system cert_paths '{}'; check 'fresh paths' "\"cert\": \"$T/uhttpd-sewr/[0-9a-f]*.crt\""
REPLY=$(on "ls -ld $T/uhttpd-sewr" | tr '\n' ' '); check '... in a directory only root may use' '^drwx------'
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout "$LOCAL/k.pem" -out "$LOCAL/c.pem" -days 2 -subj /CN=test 2>/dev/null
json() { python3 -c 'import json,sys; print(json.dumps({"cert": open(sys.argv[1]).read() + sys.argv[3], "key": open(sys.argv[2]).read().replace("PRIVATE KEY", sys.argv[4])}))' "$@"; }
h system upload_cert "$(json "$LOCAL/c.pem" "$LOCAL/k.pem" '' 'PRIVATE KEY')"; check 'an upload written' '"key": "'"$T"'/uhttpd-sewr/'
REPLY=$(on "ls -l $T/uhttpd-sewr/*.key" | tr '\n' ' '); check '... its key 0600' '^-rw-------'
h system upload_cert "$(json "$LOCAL/c.pem" "$LOCAL/k.pem" '' 'ENCRYPTED PRIVATE KEY')"; check 'an encrypted key: refused' '"refused": "key"'
h system upload_cert "$(json "$LOCAL/k.pem" "$LOCAL/k.pem" '' 'PRIVATE KEY')"; check 'a key as the certificate: refused' '"refused": "cert"'
h system upload_cert "$(json "$LOCAL/c.pem" "$LOCAL/k.pem" 'junk' 'PRIVATE KEY')"; check 'something after the certificate: refused' '"refused": "cert"'
# the parent as /etc is on a router (0755: others may look, not change);
# writable by others, refused
on "chmod 755 $T"
h system cert_paths '{}'; check 'a parent like /etc (0755): taken' "\"cert\": \"$T/uhttpd-sewr/"
on "chmod 775 $T"
h system cert_paths '{}'; check 'a parent its group may change: refused' 'status=9'
on "chmod 700 $T"

echo "== sewr-system: other users' passwords"
printf 'root:x:0:0:root:/root:/bin/ash\ndaemon:*:1:1:daemon:/var:/bin/false\nlogd:x:0:0:logd:/var/run/logd:/bin/false\nbob:x:1000:1000:Bob:/home/bob:/bin/ash\ncarol:x:1001:1001::/home/carol:/bin/false\ndave:x:1002:1002::/:/bin/ash\ndave:x:1003:1003::/:/bin/ash\nsvc:x:32768:32768::/var:/bin/false\nnobody:*:65534:65534:nobody:/var:/bin/false\n' > "$LOCAL/passwd"
printf 'root:$1$abc$xyz:1::::::\nbob:$5$s$hashofbob:1::::::\ncarol:!$5$s$h:1::::::\ndave:*:1::::::\n' > "$LOCAL/shadow2"
printf '/bin/sh\n/bin/ash\n' > "$LOCAL/shells"
printf '#!/bin/sh\necho "$*" >> %s/passwd.log\ncat >> %s/passwd.in\n' "$T" "$T" > "$LOCAL/passwd.sh"
put "$LOCAL/passwd" "$T/passwd"; put "$LOCAL/shadow2" "$T/shadow"; put "$LOCAL/shells" "$T/shells"; put "$LOCAL/passwd.sh" "$T/passwd.sh"
on "chmod 700 $T/passwd.sh"
h system users '{}'
check 'users: root as root, its login shell' '"name": "root", "uid": 0, "gid": 0, "home": "/root", "shell": "/bin/ash", "login": true, "password": "set", "kind": "root"'
check '... a normal user' '"name": "bob", "uid": 1000, .*"password": "set", "kind": "user"'
check '... locked, no login shell' '"name": "carol", .*"login": false, "password": "locked", "kind": "user"'
check '... a name twice, the first' '"name": "dave", "uid": 1002, .*"password": "none", "kind": "user", "twice": true'
check '... uid 0 by another name' '"name": "logd", .*"kind": "root"'
check '... a system account' '"name": "nobody", .*"kind": "system"'
check '... a daemon account of user_add (uid 32768)' '"name": "svc", "uid": 32768, .*"kind": "system"'
printf '%s' "$REPLY" | grep -q 'hashofbob\|\$1\$\|\$5\$' && { echo "FAIL users shows a hash"; fails=$((fails + 1)); } || echo "ok   no hash in the list"
h system set_user_password '{"user":"bob","password":"new pw $(x) '"'"'"}'; check 'a normal user'"'"'s password set' '"set": true'
REPLY=$(on "cat $T/passwd.log $T/passwd.in" | tr '\n' '|')
check '... passwd given only the name, the password twice on its input' "^bob|new pw \\\$(x) '|new pw \\\$(x) '|\$"
for u in root logd daemon nobody; do
	h system set_user_password "{\"user\":\"$u\",\"password\":\"x\"}"; check "$u refused" '"refused": "\(root\|system\)"'
done
h system set_user_password '{"user":"dave","password":"x"}'; check 'a name twice: refused' '"refused": "twice"'
h system set_user_password '{"user":"nosuch","password":"x"}'; check 'no such user: NOT_FOUND' 'status=4'
for bad in '{"user":"-d","password":"x"}' '{"user":"bob'"'"';reboot","password":"x"}' '{"user":"bob","password":""}' '{"user":"bob","password":"a\nb"}' '{"password":"x"}'; do
	h system set_user_password "$bad"; check "refused: $bad" 'status=2'
done
h system lock_user '{"user":"bob"}'; check 'lock: a user with a password' '"locked": true'
h system lock_user '{"user":"carol"}'; check '... one locked already: nothing run' '"locked": false'
h system lock_user '{"user":"root"}'; check '... root: refused' '"refused": "root"'
REPLY=$(on "cat $T/passwd.log" | tr '\n' '|'); check 'passwd ran twice: set, and -l for bob' '^bob|-l bob|$'

echo "== sewr-system: OpenSSH's keys and options"
h system keys '{"server":"openssh"}'; check 'no sshd: refused' '"refused": "not_installed"'
h system keys '{"server":"other"}'; check 'another server: INVALID_ARGUMENT' 'status=2'
on "touch $T/sshd"
h system keys '{"server":"openssh"}'; check 'sshd there: none yet, environment= off by default' '"keys": \[ \], "other": 0, "server": "openssh", "servers": \[ \("dropbear", \)\?"openssh" \], "environment": false'
h system add_key "{\"server\":\"openssh\",\"line\":\"ssh-ed25519 $ED me@x\"}"; check 'a key added to root'"'"'s .ssh' '"added": true'
REPLY=$(on "ls -ld $T/ssh; ls -l $T/ssh/authorized_keys" | tr '\n' ' '); check '... its directory 0700, the file 0600' '^drwx------.*-rw------- '
h system set_key_options "{\"server\":\"openssh\",\"key\":\"$ED\",\"options\":\"restrict,pty,no-user-rc,from=\\\"10.0.0.0/8,!10.1.*,*.lan,fd00::/8\\\",environment=\\\"LANG=C x\\\",expiry-time=\\\"20301231\\\",expiry-time=\\\"203012312359Z\\\",permitlisten=\\\"8080\\\",permitlisten=\\\"localhost:*\\\",permitopen=\\\"[::1]:22\\\",command=\\\"echo \\\\\\\"hi\\\\\\\"\\\",cert-authority,principals=\\\"a,b\\\",tunnel=\\\"any\\\",No-Agent-Forwarding\"}"
check 'OpenSSH'"'"'s options set' '"lines": 1'
REPLY=$(on "cat $T/ssh/authorized_keys"); check '... written as given' '^restrict,pty,no-user-rc,from="10.0.0.0/8,!10.1.\*,\*.lan,fd00::/8",environment="LANG=C x".*No-Agent-Forwarding ssh-ed25519 '
for bad in 'from=\"10.0.0.0/33\"' 'from=\"1.2.3.4/x\"' 'from=\"a b\"' 'environment=\"LA-NG=C\"' 'environment=\"LANG\"' 'expiry-time=\"20301301\"' 'expiry-time=\"2030123\"' \
	'permitlisten=\"host:0\"' 'permitlisten=\"[::1]\"' 'from=\"a\",from=\"b\"' 'tunnel=\"x\"' 'no-restrict' 'user-rc=\"1\"' 'command=\"a\\\\\\\"\"' 'unknown' 'from=\"x\",'; do
	h system set_key_options "{\"server\":\"openssh\",\"key\":\"$ED\",\"options\":\"$bad\"}"; check "OpenSSH refuses: $bad" 'status=2'
done
for bad in 'from=\"1.2.3.4\"' 'no-user-rc' 'pty' 'environment=\"A=b\"' 'permitlisten=\"80\"'; do
	h system set_key_options "{\"key\":\"$ED\",\"options\":\"$bad\"}"; check "dropbear refuses OpenSSH's: $bad" 'status=2'
done
h system keys '{"server":"openssh"}'; check 'listed with its options' '"options": "restrict,pty,no-user-rc'
h system remove_key "{\"server\":\"openssh\",\"key\":\"$ED\"}"; check 'removed from it' '"removed": 1'
h system keys '{}'; check "dropbear's file untouched" "\"server\": \"dropbear\", \"servers\": \[ \(\"dropbear\", \)\?\"openssh\" \]"
on "ln -sf $T/dropbear/authorized_keys $T/ssh/authorized_keys"
h system set_key_options "{\"server\":\"openssh\",\"key\":\"$ED\",\"options\":\"from=\\\"1.2.3.4\\\"\"}"; check "OpenSSH's file linked to dropbear's: OpenSSH-only options refused" 'status=2'
h system set_key_options "{\"server\":\"openssh\",\"key\":\"$ED\",\"options\":\"no-pty\"}"; check '... dropbear'"'"'s taken' '"lines": 2'
on "rm $T/ssh/authorized_keys"
on "mv $T/dropbear/authorized_keys $T/dropbear/ak.bak; ln -s ../dropbear/authorized_keys $T/ssh/authorized_keys"
h system set_key_options "{\"server\":\"openssh\",\"key\":\"$ED\",\"options\":\"from=\\\"1.2.3.4\\\"\"}"; check "OpenSSH's file a dangling link to dropbear's: OpenSSH-only options refused" 'status=2'
on "rm $T/ssh/authorized_keys; mv $T/dropbear/ak.bak $T/dropbear/authorized_keys"
printf 'PermitUserEnvironment yes\nAuthorizedKeysFile .ssh/authorized_keys .ssh/authorized_keys2\nMatch user x\n\tAuthorizedKeysFile /etc/x\n' > "$LOCAL/sshd_config"; put "$LOCAL/sshd_config" "$T/sshd_config"
h system keys '{"server":"openssh"}'; check 'sshd_config: environment= taken, the default file listed (Match blocks not read)' '"environment": true'
printf '# AuthorizedKeysFile .ssh/authorized_keys\nauthorizedkeysfile /etc/ssh/keys/%%u\n' > "$LOCAL/sshd_config"; put "$LOCAL/sshd_config" "$T/sshd_config"
h system keys '{"server":"openssh"}'; check 'sshd_config: another file: refused' '"refused": "other_file"'
h system add_key "{\"server\":\"openssh\",\"line\":\"ssh-ed25519 $ED\"}"; check '... adding too' '"refused": "other_file"'

echo "== sewr-system: HTTP authentication"
printf '/cgi-bin/x:admin:$p$bob\n/secret:alice:$1$abc$xyzhash\nI:index.php\n/plain:p:hunter2\n/open:u:\n/nobody:n:$p$nosuch\n' > "$LOCAL/httpd.conf"
put "$LOCAL/httpd.conf" "$T/httpd.conf"
printf "config uhttpd 'main'\n\tlist listen_http '80'\n\tlist httpauth 'a'\n" > "$LOCAL/uhttpd"; put "$LOCAL/uhttpd" "$T/config/uhttpd"
h system web_auth '{}'
check 'web_auth: /etc/httpd.conf without a config option' "\"path\": \"$T/httpd.conf\", \"version\": \"[0-9a-f]\{16\}\", \"exists\": true"
check '... a system user'"'"'s password and its state' '"path": "/cgi-bin/x", "user": "admin", "password": "system", "system_user": "bob", "state": "set"'
check '... a hash, a plain one, none, a missing user' '"password": "hash" .*"password": "plain" .*"password": "none" .*"system_user": "nosuch", "state": "missing"'
check '... the other lines counted, httpauth sections' '"other": 1, "httpauth": 1'
printf '%s' "$REPLY" | grep -q 'hunter2\|xyzhash' && { echo "FAIL web_auth shows a password"; fails=$((fails + 1)); } || echo "ok   no password or hash in it"
VER=$(printf '%s' "$REPLY" | sed -n 's/.*"version": "\([^"]*\)".*/\1/p')
h system web_auth '{}'; VER2=$(printf '%s' "$REPLY" | sed -n 's/.*"version": "\([^"]*\)".*/\1/p')
[ "$VER" = "$VER2" ] && echo "ok   the version is the same on the next call" || { echo "FAIL version $VER, then $VER2"; fails=$((fails + 1)); }
REPLY=$(on "ls -l $T/version.key" | tr '\n' ' '); check '... its key 0600' '^-rw------- '
for p in /etc/shadow "$T/shadow" ../x "$T/uhttpd-sewr/../shadow"; do
	h system web_auth "{\"path\":\"$p\"}"; check "web_auth: $p refused" '"refused": "path"'
done
h system write_web_auth "{\"from\":\"$T/httpd.conf\",\"version\":\"$VER\",\"entries\":[{\"path\":\"/secret\",\"user\":\"alice\",\"keep\":1},{\"path\":\"/cgi-bin/new\",\"user\":\"eve\",\"password\":\"pass word\"},{\"path\":\"/ui\",\"user\":\"bob\",\"system\":\"bob\"}]}"
check 'write_web_auth: a new file' "\"path\": \"$T/uhttpd-sewr/[0-9a-f]*\.conf\""
NEW=$(printf '%s' "$REPLY" | sed -n 's/.*"path": "\([^"]*\)".*/\1/p')
REPLY=$(on "cat $NEW" | tr '\n' '|'); check '... the other lines, a kept hash, a new one, a system user' '^I:index.php|/secret:alice:\$1\$abc\$xyzhash|/cgi-bin/new:eve:\$1\$[^|]*|/ui:bob:\$p\$bob|$'
HASH=$(on "sed -n 's|^/cgi-bin/new:eve:||p' $NEW"); SALT=$(printf '%s' "$HASH" | cut -d'$' -f3)
[ "$(openssl passwd -1 -salt "$SALT" 'pass word')" = "$HASH" ] && echo "ok   its MD5-crypt hash is openssl's" || { echo "FAIL hash $HASH"; fails=$((fails + 1)); }
REPLY=$(on "ls -l $NEW" | tr '\n' ' '); check '... 0600' '^-rw------- '
h system web_auth "{\"path\":\"$NEW\"}"; check "web_auth reads sewr's own" '"entries": \[ { "path": "/secret"'
h system write_web_auth "{\"from\":\"$T/httpd.conf\",\"version\":\"1-00000000\",\"entries\":[]}"; check 'another version: refused' '"refused": "conflict"'
h system write_web_auth '{"from":"/etc/shadow","entries":[]}'; check 'from another file: refused' '"refused": "path"'
h system write_web_auth '{"entries":[{"path":"/x","user":"u","system":"carol"}]}'; check 'a locked system user: refused' '"refused": "system_user", "user": "carol"'
h system write_web_auth '{"entries":[{"path":"/x","user":"u","system":"root"}]}'; check 'root (uid 0): refused' '"refused": "root_user", "user": "root"'
h system write_web_auth '{"entries":[{"path":"/x","user":"u","system":"logd"}]}'; check '... under another name too' '"refused": "root_user", "user": "logd"'
pws() { for i in $(seq "$1"); do printf '{"path":"/p%s","user":"u","password":"p"},' "$i"; done; }
FIVE=$(pws 5); FOUR=$(pws 4)
h system write_web_auth "{\"entries\":[${FIVE%,}]}"; check 'five new passwords: refused' '"refused": "too_many_passwords", "max": 4'
h system write_web_auth "{\"entries\":[${FOUR%,}]}"; check '... four: done' '"path": "'
h system write_web_auth '{"entries":[{"path":"/x","user":"u","system":"dave"}]}'; check 'one without a password: refused' '"refused": "system_user", "user": "dave"'
LONG=$(printf '/%0600d' 0)
for bad in '{"entries":[{"path":"x","user":"u","password":"p"}]}' '{"entries":[{"path":"/a:b","user":"u","password":"p"}]}' '{"entries":[{"path":"/a","user":"u:v","password":"p"}]}' \
	'{"entries":[{"path":"/a","user":"","password":"p"}]}' '{"entries":[{"path":"/a","user":"u"}]}' '{"entries":[{"path":"/a","user":"u","password":"p","system":"bob"}]}' \
	'{"entries":[{"path":"/a","user":"u","keep":0}]}' '{"entries":[{"path":"/a\nb","user":"u","password":"p"}]}' "{\"entries\":[{\"path\":\"$LONG\",\"user\":\"u\",\"password\":\"p\"}]}"; do
	h system write_web_auth "$bad"; check "write_web_auth refuses: $(printf '%.60s' "$bad")" 'status=2'
done
h system write_web_auth '{"entries":[]}'; check 'none: an empty file (no authentication)' '"path": "'
EMPTY=$(printf '%s' "$REPLY" | sed -n 's/.*"path": "\([^"]*\)".*/\1/p')
REPLY=$(on "wc -c < $EMPTY"); check '... empty' '^0$'

echo "== sewr-system: unused files in /etc/uhttpd-sewr"
OLD=$T/uhttpd-sewr
on "for n in a b c d e; do f=$OLD/\$(printf '%032d' 0 | sed s/0/\$n/g).conf; : > \$f; touch -d '2020-01-01' \$f; done; touch -d '2020-01-01' $NEW"
A=$(printf '%032d' 0 | tr 0 a); B=$(printf '%032d' 0 | tr 0 b); C=$(printf '%032d' 0 | tr 0 c); D=$(printf '%032d' 0 | tr 0 d)
printf "config uhttpd 'main'\n\tlist listen_http '80'\n\toption config '$OLD/$A.conf'\n" > "$LOCAL/uhttpd"; put "$LOCAL/uhttpd" "$T/config/uhttpd"
printf "uhttpd.main.config='$OLD/$B.conf'\n" > "$LOCAL/staged"; put "$LOCAL/staged" "$T/staged/s1/uhttpd"
printf "{\"configs\":{\"uhttpd\":\"$OLD/$C.conf\"}}" > "$LOCAL/h.json"; put "$LOCAL/h.json" "$T/history/1.json"
printf "config uhttpd 'main'\n\toption config '$OLD/$D.conf'\n" > "$LOCAL/snap"; put "$LOCAL/snap" "$T/snapshot"
h system cert_paths '{}'
REPLY=$(on "ls $OLD" | tr '\n' ' ')
check 'kept: committed, staged, history, snapshot' "$A.conf $B.conf $C.conf $D.conf"
printf '%s' "$REPLY" | grep -q "eeeeeeee\|$(basename "$NEW")" && { echo "FAIL an unused old file was kept: $REPLY"; fails=$((fails + 1)); } || echo "ok   unused old ones removed"
on "dd if=/dev/zero bs=1024 count=300 2>/dev/null > $T/history/2.json"
on "touch -d '2020-01-01' $OLD/$A.conf"
printf "config uhttpd 'main'\n" > "$LOCAL/uhttpd"; put "$LOCAL/uhttpd" "$T/config/uhttpd"
h system cert_paths '{}'
REPLY=$(on "ls $OLD" | tr '\n' ' '); check 'a history file too big to read whole: none removed' "$A.conf"
on "rm $T/history/2.json"

[ $fails -eq 0 ] && echo "all checks passed" || { echo "$fails checks failed"; exit 1; }
