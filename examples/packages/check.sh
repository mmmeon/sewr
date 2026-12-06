#!/bin/sh
# Checks sewr packages as docs/packages.md tells their authors to: the
# three templates here by default, or any package directories (sewr-def-*,
# sewr-app-*, sewr-theme-*, in a feed of your own).
#
#   examples/packages/check.sh [--container] [--e2e] [DIR...]
#
# Always, with Node.js 22.18 or later and nothing installed:
#   - each def or app package's definitions and ACL groups
#     (ui/tools/sewr-ext-check.ts, as sewr.mk runs it), and all of them
#     alongside sewr's own packages (a key or file name two packages hold)
#   - a def package ships only ext.d definitions and rpcd ACLs, a theme
#     package only its two files (as sewr.mk's install refuses otherwise)
#   - an app's contract files (DIR/api/*.json) against the envelope, the
#     schema subset and its ACL file (ui/tools/ubus-contract.ts --lint)
#   - a theme's src/NAME.css built into DIR/htdocs/ui/themes
#     (ui/tools/sewr-theme-build.ts), compared with expected/NAME.json here
#     when there is one
#
# --container: then in a dev container of its own (./dev.sh up --pkg
# DIR... as NAME, default sewr-check, on PORT, default 8189: not your
# sewr-dev; started anew, and removed at the end unless KEEP_UP=1), with
# curl and jq:
#   - sewr-ext list has each definition without an error, and every guard
#     they name is present
#   - each app's tests (DIR/tests/*.sh) pass, every reply of its object
#     checked against its contract (packages/sewr/tests/contract.sh)
#   - each theme is in /www/ui/themes/index.json
# --e2e: and the web e2e smoke (pnpm -C ui e2e), which opens every page,
#   the packages' among them; needs pnpm -C ui build:web first.
#
# It changes only its own dev container. Exits 1 when anything fails.

set -u
HERE=$(cd "$(dirname "$0")" && pwd)
TOP=$(cd "$HERE/../.." && pwd)
# a container of its own, so an author's running sewr-dev is left alone
NAME=${NAME:-sewr-check}
PORT=${PORT:-8189}
URL=http://127.0.0.1:$PORT
ENGINE=${ENGINE:-$(command -v podman || command -v docker || :)}
container= e2e=
while [ $# -gt 0 ]; do
	case $1 in
		--container) container=1 ;;
		--e2e) container=1 e2e=1 ;;
		-*) sed -n '2,/^$/p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
		*) break ;;
	esac
	shift
done
[ $# -gt 0 ] || set -- "$HERE/sewr-def-example" "$HERE/sewr-app-example" "$HERE/sewr-theme-example"

fails=0
ok() { echo "ok   $1"; }
fail() { echo "FAIL $1"; fails=$((fails + 1)); }
# step DESCRIPTION COMMAND...: the command's output (its last 20 lines) shown, indented
step() {
	what=$1; shift
	if said=$("$@" 2>&1); then ok "$what"; else fail "$what"; fi
	[ -z "$said" ] || printf '%s\n' "$said" | tail -n 20 | sed 's/^/     /'
}

node -e 'process.features.typescript || process.exit(1)' 2>/dev/null || { echo 'needs Node.js 22.18 or later' >&2; exit 2; }

dirs=
for d; do
	[ -d "$d" ] || { echo "no directory $d" >&2; exit 2; }
	dirs="$dirs $(cd "$d" && pwd)"
done

echo "== each package"
defs=
for d in $dirs; do
	p=${d##*/}
	case $p in
		sewr-def-*|sewr-app-*)
			t=def; case $p in sewr-app-*) t=app ;; esac
			defs="$defs $d"
			step "$p: definitions and ACL groups" node "$TOP/ui/tools/sewr-ext-check.ts" --name "$p" --type $t "$d"
			if [ $t = def ]; then
				other=$(cd "$d/root" && find . ! -type d ! -path './usr/share/sewr/ext.d/*.json' ! -path './usr/share/rpcd/acl.d/*.json')
				if [ -z "$other" ]; then ok "$p: only definitions and ACLs"; else fail "$p: a def package ships only ext.d and acl.d files, not: $other"; fi
			fi
			# a contract api/OBJECT.json, its ACL file acl.d/OBJECT.json and
			# its plugin ucode/OBJECT, as the templates name them
			for c in "$d"/api/*.json; do
				[ -f "$c" ] || continue
				o=${c##*/}; o=${o%.json}
				set -- --lint "$c"
				acl=$d/root/usr/share/rpcd/acl.d/$o.json src=$d/root/usr/share/rpcd/ucode/$o
				if [ -f "$acl" ]; then set -- "$@" --acl "$acl"; else echo "warn $p: no ACL file named root/usr/share/rpcd/acl.d/$o.json: grants not checked"; fi
				if [ -f "$src" ]; then set -- "$@" --source "$src"; else echo "warn $p: no plugin named root/usr/share/rpcd/ucode/$o: methods not checked"; fi
				step "$p: ${c#"$d"/}" node "$TOP/ui/tools/ubus-contract.ts" "$@"
			done
			;;
		sewr-theme-*)
			n=${p#sewr-theme-}
			label=$n
			[ -f "$HERE/expected/$n.json" ] && label=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).label)' "$HERE/expected/$n.json")
			out=$d/htdocs/ui/themes
			step "$p: src/$n.css built" node "$TOP/ui/tools/sewr-theme-build.ts" "$d/src/$n.css" --label "$label" --out "$out"
			if [ -f "$out/$n.css" ] && [ -f "$out/$n.json" ] && cmp -s "$d/src/$n.css" "$out/$n.css"; then ok "$p: $n.css and $n.json"; else fail "$p: $n.css (as src/) and $n.json in htdocs/ui/themes"; fi
			if [ -f "$HERE/expected/$n.json" ]; then
				if cmp -s "$HERE/expected/$n.json" "$out/$n.json"; then ok "$p: $n.json as expected/$n.json"; else fail "$p: $n.json differs from expected/$n.json: $(cat "$out/$n.json")"; fi
			fi
			other=
			[ -d "$d/htdocs" ] && other=$(cd "$d/htdocs" && find . ! -type d ! -path "./ui/themes/$n.css" ! -path "./ui/themes/$n.json")
			if [ -z "$other" ]; then ok "$p: only its two files"; else fail "$p: a theme package ships only its two files, not: $other"; fi
			;;
		*) fail "$p: not a sewr-def-*, sewr-app-* or sewr-theme-* directory" ;;
	esac
done

if [ -n "$defs" ]; then
	echo "== alongside sewr's own packages"
	# shellcheck disable=SC2086 # the directories: no blanks (dev.sh refuses them too)
	step "the definitions with sewr's" node "$TOP/ui/tools/sewr-ext-check.ts" "$TOP"/packages/* $defs
fi

[ -n "$container" ] || { [ $fails -eq 0 ] && echo "all passed" || echo "$fails failed"; [ $fails -eq 0 ]; exit; }

echo "== in the dev container ($NAME, $URL)"
set --
for d in $dirs; do set -- "$@" --pkg "$d"; done
[ -n "${KEEP_UP:-}" ] || trap 'NAME=$NAME "$TOP/dev.sh" down >/dev/null' EXIT
NAME=$NAME PORT=$PORT "$TOP/dev.sh" up "$@" >/dev/null || { echo "ABORT: ./dev.sh up failed" >&2; exit 1; }
ROUTER_SH="$ENGINE exec -i $NAME sh -c"
export ROUTER_SH

# rpc SID OBJECT METHOD [JSON]: the reply's data, or nothing
rpc() {
	a=${4:-}
	[ -n "$a" ] || a='{}'
	printf '%s' "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"call\",\"params\":[\"$1\",\"$2\",\"$3\",$a]}" |
		curl -s "$URL/ubus" -H 'Content-Type: application/json' --data-binary @- | jq -c '.result[1] // empty'
}
S=$(rpc 00000000000000000000000000000000 session login '{"username":"root","password":""}' | jq -r .ubus_rpc_session)
[ -n "$S" ] || { echo "ABORT: can't log in as root" >&2; exit 1; }
LIST=$(rpc "$S" sewr-ext list)

for d in $defs; do
	p=${d##*/}
	for f in "$d"/root/usr/share/sewr/ext.d/*.json; do
		[ -f "$f" ] || continue
		n=${f##*/}
		if printf '%s' "$LIST" | jq -e --arg n "$n" '.files[] | select(.name == $n) | has("key") and (has("error") | not)' >/dev/null; then
			ok "$p: sewr-ext list has $n"
		else
			fail "$p: sewr-ext list: $(printf '%s' "$LIST" | jq -c --arg n "$n" '[.files[] | select(.name == $n)]')"
		fi
		g=$(jq -c '{ guards: [.guards // {} | to_entries[] | .value | to_entries[0] | { kind: .key, value }] }' "$f")
		if [ "$(printf '%s' "$g" | jq '.guards | length')" -gt 0 ]; then
			a=$(rpc "$S" sewr-ext guards "$g")
			if printf '%s' "$a" | jq -e '.answers | length > 0 and all(. == true)' >/dev/null; then
				ok "$p: every guard of $n present"
			else
				fail "$p: guards of $n: $g → $a"
			fi
		fi
	done
done

for d in $dirs; do
	p=${d##*/}
	case $p in sewr-app-*) ;; *) continue ;; esac
	for t in "$d"/tests/*.sh; do
		[ -f "$t" ] || continue
		c=$(ls "$d"/api/*.json 2>/dev/null | tr '\n' ' ')
		if [ -n "$c" ]; then
			step "$p: ${t#"$d"/}, replies checked against its contract" env KEEP= CONTRACT="$c" sh "$TOP/packages/sewr/tests/contract.sh" "$URL" "$t"
		else
			echo "warn $p: no api/*.json: its replies aren't checked against a contract"
			step "$p: ${t#"$d"/}" sh "$t" "$URL"
		fi
	done
done

IDX=$(curl -s "$URL/ui/themes/index.json")
for d in $dirs; do
	p=${d##*/}
	case $p in sewr-theme-*) ;; *) continue ;; esac
	n=${p#sewr-theme-}
	if printf '%s' "$IDX" | jq -e --arg n "$n" 'has($n)' >/dev/null 2>&1; then ok "$p: in themes/index.json"; else fail "$p: not in themes/index.json: $IDX"; fi
done

if [ -n "$e2e" ]; then
	if [ -f "$TOP/packages/sewr-web/htdocs/ui/index.html" ]; then
		step "the web e2e smoke, with the packages" env SEWR_URL="$URL" pnpm -s -C "$TOP/ui" e2e
	else
		fail "the web e2e smoke: build the web UI first (pnpm -C ui build:web)"
	fi
fi

[ $fails -eq 0 ] && echo "all passed" || echo "$fails failed"
[ $fails -eq 0 ]
