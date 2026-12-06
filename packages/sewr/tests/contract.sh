#!/bin/sh
# Runs plugin test scripts against a router (the dev container) with every
# /ubus call they make recorded, then checks each reply of a sewr* method
# against api/ubus/*.json (ui/tools/ubus-contract.ts): statuses the
# method lists, OK replies that fit its result schema, refusal codes it
# lists. Calls the scripts make through a harness on the router (not over
# /ubus) aren't seen.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/contract.sh URL [SCRIPT...]
#
#   SCRIPT  test scripts here to run (plugin.sh, monitor.sh, …); by default
#           every one that talks to URL. Each gets URL and the environment
#           (ROUTER_SH, HARNESS, SEQUENCE, SLOW) as it is. They change
#           things (applies, installs): the dev container only. A SCRIPT
#           with a / in it is that file (an app package's own test).
#   KEEP=DIR  keep the recordings in DIR (made if needed) instead of a
#           temporary directory; contract.sh DIR --check checks one again.
#   CONTRACT="FILE..."  check the calls of the objects these contract
#           files describe (an app's api/ID-sewr.json), instead of sewr's
#
# How: a stand-in `curl` first on PATH runs the real one and writes each
# request to URL/ubus and its reply to a file of its own (base64, one
# line), so calls in parallel don't mix. Needs node (>= 22.18).

set -u
HERE=$(cd "$(dirname "$0")" && pwd)
TOP=$HERE/../../..
URL=${1:?usage: $0 URL [SCRIPT...] (or $0 DIR --check)}
shift

# shellcheck disable=SC2086 # CONTRACT: a list of files
check() { node "$TOP/ui/tools/ubus-contract.ts" "$1" ${CONTRACT:+--contract $CONTRACT}; }

if [ "${1:-}" = --check ]; then
	check "$URL"
	exit $?
fi

REAL_CURL=$(command -v curl) || { echo 'needs curl' >&2; exit 2; }
WORK=$(mktemp -d)
REC=${KEEP:-$WORK/rec}
mkdir -p "$REC" "$WORK/bin"
trap 'rm -rf "$WORK"' EXIT INT TERM

# the stand-in: the real curl with the request's body taken from a file (so
# it can be kept), its output kept as well; recorded when the URL is /ubus
cat > "$WORK/bin/curl" <<EOF
#!/bin/sh
REAL=$REAL_CURL
REC=$REC
EOF
cat >> "$WORK/bin/curl" <<'EOF'
T=$(mktemp -d)
body= ubus=
n=0
for a in "$@"; do
	n=$((n + 1))
	case $a in */ubus) ubus=1 ;; esac
done
# refuse WHAT: a call to /ubus this can't record says so and isn't made
refuse() {
	[ -z "$ubus" ] || { echo "contract.sh's curl: $1 isn't recorded; give one body with -d, --data or --data-binary (alone, not in a group of short options)" >&2; rm -rf "$T"; exit 2; }
}
# body VALUE: keeps a body's value (@- read from stdin, @FILE, or the
# text itself) in $T/body; v: what curl gets instead (@- becomes the file).
# A second body (curl would join them with &) is refused.
nbody=0
body() {
	nbody=$((nbody + 1))
	[ $nbody -eq 1 ] || refuse 'a second body'
	v=$1
	case $1 in
		@-) cat > "$T/body"; v="@$T/body" ;;
		@*) cp "${1#@}" "$T/body" 2>/dev/null ;;
		*) printf '%s' "$1" > "$T/body" ;;
	esac
}
# rebuild the arguments: a body given with -d, -dX, --data(=), --data-binary(=),
# --data-raw(=), --data-ascii(=) or --json(=) is kept (one read from stdin
# goes through a file); the forms this can't read (short options grouped
# with d, a second body, forms, uploads, -G) are refused for /ubus. A call
# whose body isn't JSON-RPC is still made, and the checker leaves it out.
i=0 next=
for a in "$@"; do
	i=$((i + 1))
	if [ -n "$next" ]; then
		next=
		body "$a"; a=$v
	else
		case $a in
			-d|--data|--data-binary|--data-raw|--data-ascii|--json) next=1 ;;
			--data=*|--data-binary=*|--data-raw=*|--data-ascii=*|--json=*) body "${a#*=}"; a="${a%%=*}=$v" ;;
			-d?*) body "${a#-d}"; a="-d$v" ;;
			--data-urlencode*|-F|--form*|-T|--upload-file*|-G|--get) refuse "$a" ;;
			--*) ;;
			-*d*) refuse "$a" ;;
		esac
	fi
	set -- "$@" "$a"
done
shift "$n"
"$REAL" "$@" > "$T/out"
st=$?
cat "$T/out"
if [ -n "$ubus" ] && [ -s "$T/body" ]; then
	f="$REC/$(date +%s%N)-$$.rec"
	printf '%s %s\n' "$(base64 -w0 < "$T/body")" "$(base64 -w0 < "$T/out")" > "$f"
fi
rm -rf "$T"
exit $st
EOF
chmod 755 "$WORK/bin/curl"

if [ $# -eq 0 ]; then
	set -- plugin.sh history.sh drift.sh external.sh unconfirmed.sh backup.sh cron.sh diag.sh ext.sh firmware.sh monitor.sh packages.sh system.sh writes.sh devices.sh lists.sh widgets.sh wireguard.sh
fi
fails=0
for s in "$@"; do
	echo "== $s"
	case $s in */*) f=$s ;; *) f=$HERE/$s ;; esac
	if PATH="$WORK/bin:$PATH" sh "$f" "$URL" > "$WORK/out" 2>&1; then
		grep -E '^(all |FAIL)' "$WORK/out" | tail -n 3
	else
		echo "FAIL $s itself failed:"
		grep -E '^(FAIL|ABORT)' "$WORK/out" | head -n 10
		tail -n 3 "$WORK/out"
		fails=$((fails + 1))
	fi
done
echo "== the replies against ${CONTRACT:-api/ubus}"
check "$REC" || fails=$((fails + 1))
[ $fails -eq 0 ]
