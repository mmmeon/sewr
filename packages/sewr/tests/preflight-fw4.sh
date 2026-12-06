#!/bin/sh
# Checks the clients' checks before applying (ui/core/src/preflight.ts)
# against fw4 itself: each firewall config of
# ui/core/test/fixtures/fw4-cases.ts, and each one the Firewall page
# writes (fw4-page-cases.ts), is read by the router's fw4 (its ucode
# module with its helpers loaded, and the router's running network state,
# from a directory of its own under /tmp: /etc/config isn't touched).
# Every zone preflight takes as on must be one fw4 keeps (and every zone
# fw4 keeps one preflight lists), every pair of port forwards preflight
# says conflict must be kept by fw4 with rules of both for the same
# traffic, and preflight's pairs must be the ones the case expects
# (ui/e2e/preflight-fw4.ts says what each means). Then the Health page's
# firewall claims, each config of ui/core/test/fixtures/health-fw4-cases.ts
# (ui/e2e/health-fw4.ts says what it checks). A case where fw4 disagrees
# fails.
#
#   ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/preflight-fw4.sh
#
# Needs node (>= 22.18) and the dev container: it refuses a router whose
# board name isn't sewr-dev-container (ui/e2e/gate.ts).

set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
: "${ROUTER_SH:?ROUTER_SH: how to run a shell on the dev container, e.g. podman exec -i sewr-dev sh -c}"
export ROUTER_SH
node "$HERE/../../../ui/e2e/preflight-fw4.ts"
exec node "$HERE/../../../ui/e2e/health-fw4.ts"
