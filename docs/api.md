# Writing a client for sewr

sewr's router side is a set of rpcd plugins. Anything that can POST JSON
to the router can use them: an app, a dashboard, a script, another UI.
This guide is for writing such a client in any language, without sewr's
code. It goes from the first call to the rules that bite.

Two things go with it:

- [examples/client](../examples/client): a small client in Python's
  standard library (sign in, status, a setting changed with rollback),
  written from this guide alone and tested against the dev container.
  Copy it.
- [api-reference.md](api-reference.md): every method, made from the
  contract files.

In TypeScript or JavaScript, [@sewr/client](../ui/client/README.md) is
the protocol layer of sewr's own clients, with the procedures below
built in.

## What sewr exposes

Every sewr feature is a ubus object served by rpcd, called through
uhttpd's `/ubus` with JSON-RPC 2.0, the way LuCI calls the router. rpcd
signs logins in and checks every call against their ACL groups. sewr
adds no server, port or daemon of its own.

What a client can rely on comes in three tiers:

| Tier | What | Promise |
|---|---|---|
| sewr's contract | the `sewr` and `sewr-*` objects, their ACL groups, the procedures that span calls (apply, uploads, jobs), the error convention, `sewr info` | described in [api/](../api), versioned by [versioning.md](versioning.md); each method marked stable or experimental |
| OpenWrt's own | `session`, `uci`, `system`, `network.interface`, `iwinfo`, `log`, `file` … | OpenWrt's: sewr only grants them. This guide says what sewr's clients rely on and the gotchas found |
| not API | sewr-web's and the terminal client's code, sewr's ucode modules, files on the router other than `ext.d` | may change in any release |

The contract's files:

- [api/ubus/*.json](../api/ubus): one per object: per method its
  arguments and result as JSON Schema, the statuses and refusals it
  answers, its ACL groups, its stability ([the envelope](../api/README.md#the-envelope))
- [api/ubus/procedures.md](../api/ubus/procedures.md): what spans several
  calls, with every timing and limit
- [api/README.md](../api/README.md): the conventions (errors, times,
  sizes, ids, nulls) and the checks a schema can't carry
- [api-reference.md](api-reference.md): the same files as one page to
  read

Apps (`sewr-app-*` packages) add objects of their own, named `ID-sewr`
(`wireguard-sewr`), described the same way in their own sources.

## Calling a method

One call is one POST to `http(s)://ROUTER/ubus`:

```json
{"jsonrpc": "2.0", "id": 1, "method": "call",
 "params": ["SESSION", "sewr-cron", "crontab", {"user": "root"}]}
```

- `SESSION` is the session id from signing in (below), or
  `00000000000000000000000000000000`, the anonymous session, which may
  only sign in.
- The reply's `result` is `[0, data]` (OK, with the method's result),
  `[0]` (OK, nothing more) or `[status]`, a ubus status. uhttpd answers
  `error` instead of `result` when the call never reached the method
  ([Errors](#errors)).
- uhttpd adds `ubus_rpc_session` to the arguments of every call; never
  send it.
- A POST may carry a JSON array of calls (a batch); each is answered on
  its own, in order.
- rpcd answers any call itself with TIMEOUT after 30 s. Give the HTTP
  request a little longer (35–40 s), and treat no answer at all like
  that TIMEOUT.
- uhttpd takes requests up to 64 KiB, which is why uploads go in chunks.

Signing in is `session login` on the anonymous session:

```json
{"jsonrpc": "2.0", "id": 1, "method": "call",
 "params": ["00000000000000000000000000000000", "session", "login",
            {"username": "root", "password": "secret", "timeout": 600}]}
```

Its data has the session id as `ubus_rpc_session`, with `timeout`,
`expires` and the login's ACLs. A wrong user or password answers `[6]`
(PERMISSION_DENIED). Any call with a session that has ended is uhttpd's
`-32002` (access denied).

## Quick start: curl and jq

The steps of a client, by hand: sign in, ask what the router has, read,
stage a change, apply it with rollback, confirm it; then a change rolled
back. [examples/client/quickstart.sh](../examples/client/quickstart.sh)
runs exactly these commands, with checks between them. They change the
router's host name (and put it back): use a test router or the dev
container (`./dev.sh up`: `http://127.0.0.1:8188`, root, empty password).

A helper for one call, and where the router is:

```sh
R=http://192.168.1.1
LOGIN=root PASSWORD=secret
# call SESSION OBJECT METHOD ARGS: one ubus call; prints uhttpd's JSON-RPC reply
call() {
	jq -nc --arg s "$1" --arg o "$2" --arg m "$3" --argjson a "$4" \
		'{jsonrpc: "2.0", id: 1, method: "call", params: [$s, $o, $m, $a]}' |
	curl -s "$R/ubus" -H 'Content-Type: application/json' -d @-
}
```

Sign in, and ask what this router's sewr has (any login may):

```sh
S=$(call 00000000000000000000000000000000 session login \
	"$(jq -nc --arg u "$LOGIN" --arg p "$PASSWORD" '{username: $u, password: $p}')" |
	jq -r '.result[1].ubus_rpc_session')
call "$S" sewr info '{}' | jq -c '.result'
# [0,{"version":"0.1.7-r1","api":1,"objects":["sewr","sewr-backup",…],"ext":{…}}]
```

Check that nothing waits and nothing is staged. While an apply waits,
rpcd hands its user's applying session to any login of the same user,
so this session may be another client's: if an apply waits or changes
are staged, stop here, and don't sign the session out (it would sign
that client out, staged changes and all).

```sh
call "$S" sewr pending '{}' | jq -c '.result[1].pending'
# false
call "$S" uci changes '{}' | jq -c '.result[1].changes'
# {}
```

Read: the board, and the system config through OpenWrt's `uci` object.

```sh
call "$S" system board '{}' | jq -c '.result[1] | {hostname, model}'
SEC=$(call "$S" uci get '{"config":"system","type":"system"}' | jq -r '.result[1].values | keys[0]')
OLD=$(call "$S" uci get "{\"config\":\"system\",\"section\":\"$SEC\",\"option\":\"hostname\"}" | jq -r '.result[1].value')
echo "$SEC $OLD"
```

Stage a change. It belongs to this session, and nothing on the router
changes until it's applied:

```sh
call "$S" uci set "{\"config\":\"system\",\"section\":\"$SEC\",\"values\":{\"hostname\":\"gw-test\"}}" | jq -c '.result'
# [0]
call "$S" uci changes '{}' | jq -c '.result[1].changes'
# {"system":[["set","cfg01e48a","hostname","gw-test"]]}
```

Apply it with rollback after 60 s, wait out the holdoff, check the router
still answers, and confirm:

```sh
A=$(call "$S" sewr apply '{"timeout":60}' | jq -c '.result')
echo "$A"
# [0,{"token":"…","remaining":60,"holdoff":4,"boot_id":"…"}]
TOKEN=$(echo "$A" | jq -r '.[1].token')
sleep "$(echo "$A" | jq '.[1].holdoff')"
call "$S" uci get "{\"config\":\"system\",\"section\":\"$SEC\",\"option\":\"hostname\"}" | jq -r '.result[1].value'
# gw-test
call "$S" sewr confirm "{\"token\":\"$TOKEN\"}" | jq -c '.result'
# [0,{"confirmed":true}]
```

Without the confirm, rpcd would put the old configuration back after
60 s. A rollback does it at once:

```sh
call "$S" uci set "{\"config\":\"system\",\"section\":\"$SEC\",\"values\":{\"hostname\":\"gw-undo\"}}" | jq -c '.result'
A=$(call "$S" sewr apply '{"timeout":60}' | jq -c '.result')
TOKEN=$(echo "$A" | jq -r '.[1].token')
call "$S" sewr rollback "{\"token\":\"$TOKEN\"}" | jq -c '.result'
# [0,{"ended":"rolled-back"}]
call "$S" sewr pending '{}' | jq -c '.result'
# [0,{"pending":false,"last":{"result":"rolled-back","own":true,"age":0}}]
call "$S" uci get "{\"config\":\"system\",\"section\":\"$SEC\",\"option\":\"hostname\"}" | jq -r '.result[1].value'
# gw-undo
```

The router's configuration is back as it was, and the change is staged
again in the session (that's what this session's `uci get` shows), to
edit and apply once more, or to drop. Here the session is the script's
own and holds only its change; in a client, revert only what you staged
yourself (`StagedChanges` never reverts by itself). rpcd refuses `uci
revert` (PERMISSION_DENIED) while any apply waits, anyone's:

```sh
call "$S" uci revert '{"config":"system"}' | jq -c '.result'
# [0]
call "$S" uci get "{\"config\":\"system\",\"section\":\"$SEC\",\"option\":\"hostname\"}" | jq -r '.result[1].value'
# gw-test
```

Sign out, unless an apply of this session waits (`sewr pending` shows
`own: true`: the session is then another client's too):

```sh
call "$S" session destroy '{}' | jq -c '.result'
# [0]
```

(The script then puts the old host name back the same way.)

## The rules

What a client has to get right across calls. Each is a short state
description, then what to do when something else happens.
[procedures.md](../api/ubus/procedures.md) has the details and the
constants.

### Applying settings

Settings are OpenWrt's UCI configs, staged with `uci set`, `add`,
`delete`, `order` and `revert` on the session, and applied through
`sewr apply`. sewr grants no plain `uci apply`, `commit` or `confirm`:
every change is applied with rollback.

```
 staged ──apply──▶ waiting ──holdoff (4 s)──▶ confirmable ──confirm──▶ confirmed
   ▲                                              │
   │                                              ├──rollback──▶ rolled-back
   └──────── staged again ◀───────────────────────┴──remaining runs out──▶ timed-out
```

- `sewr apply { timeout }` (30–600 s, default 90) answers
  `{ token, remaining, holdoff, boot_id }`. The changes are live now.
  `boot_id` is the router's boot (null if unreadable): `sewr notices`
  answering another one later means the router restarted since.
- Wait `holdoff` seconds: services reload first. Then make sure your
  client still reaches the router and it does what you need (a call
  that goes through the new settings), and `sewr confirm { token }`.
- `sewr rollback { token }` undoes it now. Only the applying session
  may.
- If neither comes before `remaining` runs out, rpcd restores the old
  configuration (`timed-out`), and the changes are staged again in the
  session.
- One apply waits at a time on the whole router, anyone's: LuCI's too
  (they share rpcd's slot, so LuCI and sewr see and confirm each other's).
- `sewr pending` says what waits: `{ pending: true, own, remaining,
  holdoff, token? }` (`token` only to logins that may confirm), `{
  pending: true, foreign: true }` (a plain `uci apply` nobody here can
  confirm), or `{ pending: false, last?: { result, own, age } }`.
- `sewr committed { configs: [...] }` gives configs as committed
  (`/etc/config`, without anyone's staged changes), the way `uci get`
  gives a whole config: `{ configs: { network: { lan: {...} } } }`. `uci
  get` can't: rpcd shows a session its own staged changes on top. A config
  the session may not read is left out. sewr's clients compare it with
  the staged configs before applying (what the changes bring).

What to do when. `StagedChanges` in
[ui/client/src/changes.ts](../ui/client/src/changes.ts) (`@sewr/client`)
does all of this and is the reference; the example client does it too.

| You get | It means | Do |
|---|---|---|
| apply: NO_DATA (5) | nothing staged in this session | nothing to apply; if you staged, the session changed (below) |
| apply: `{ refused: "pending" }` | another apply waits, anyone's | nothing was done. Show `sewr pending`'s countdown; try again when it has ended. Don't confirm it for them. Your changes stay staged: rpcd refuses `uci revert` (PERMISSION_DENIED) while any apply waits, so revert them, if you must, once it has ended |
| apply: `{ refused: "pending", external: TOOL }` | an outside tool's rollback is pending (below, Outside rollbacks) | nothing was done. Show `sewr pending`'s `external` entry; try again once it no longer blocks. sewr can't confirm or undo it (`StagedChanges` reports `external`, a failure) |
| any of them: `{ refused: "busy", what: "queue" }` | the call waited 25 s behind others and never ran | nothing was done: call again |
| apply: `{ refused: "busy", what: "external" }` | an outside tool is arming its rollback right now | nothing was done: ask `sewr pending` in a moment; it will most likely list the tool |
| apply: TIMEOUT (7), or no answer | uncertain: rpcd may have carried it out, and you have no token | ask `sewr pending`. `pending: true, own: true`: that's yours (provided nothing waited when you applied: check first): take its `token` and `holdoff` and go on as if apply had answered. Otherwise `last`, only if `last.own` and its `age` is no older than your call, says how yours ended; `not-applied`, or no such `last`: look at `uci changes`, still staged means it wasn't applied |
| confirm: `{ refused: "holdoff", wait }` | too early | wait `wait` seconds and confirm again |
| confirm, rollback: `{ confirmed: true }` or `{ ended: RESULT }` | the plugin's word on this token's apply: `confirmed`, `rolled-back`, `timed-out`, `not-applied`, `ended` (a plain uci confirm or rollback outside sewr) | that's the outcome. `timed-out` and `rolled-back` mean the changes are staged again. `not-applied`: `uci changes` tells (staged again: not applied; not: it was). `ended`: a rollback is done; for a confirm it isn't known whether the changes stayed (`StagedChanges` reports `ended-elsewhere`, a failure) |
| confirm, rollback: TIMEOUT (7), or no answer | uncertain: it may have happened | call again with the same token. The plugin remembers the last 16 applies that ended, by token, and answers `{ ended }` for them. Don't read `sewr pending`'s `last` for it: that's the newest apply on the router, maybe not yours |
| confirm, rollback: NO_DATA (5) | an unknown token, and nothing waits: it ended with no record (LuCI confirmed it, or rpcd restarted, which keeps the changes) | `uci changes` tells: staged again, it was rolled back; not, it stays |
| confirm, rollback: `{ refused: "pending" }` | another apply waits now, not this token's | yours ended unrecorded, most likely by rpcd's timer: its changes are staged again (`uci changes`; if they aren't, it stayed) |
| rollback: `{ refused: "not_own" }` | another session's apply | only it may undo it; it rolls back by itself unless someone confirms |
| `-32002` with your session gone (below) | the session ended (its timeout) | sign in again. Before an apply: the staged changes went with it, stage them again. After: the apply goes on; confirm with the token you have, from the new session. The plugin answers `{ confirmed }`, `{ ended }` or `{ refused: "pending" }` as above; use `sewr pending` only to check that its token is still yours (the new session sees `own: false`) |
| `sewr pending` shows `own: false` | another session applied | show it with its countdown; never confirm it unasked. A person may decide to keep it: any login granted `sewr confirm` may |

Two more things to know:

- **A login during an apply gets the applying session.** While an apply
  waits, rpcd's `session login` for the user who made it returns that
  same session, staged changes and all: `own` is then true for an apply
  your client didn't make. So check `sewr pending` and `uci changes`
  before you apply, and again after every new sign-in (a session that
  ended, then signing in again, may hand you another client's), and then
  confirm only the token your apply gave (or, after an apply TIMEOUT,
  the one `pending` shows as `own`: with nothing waiting before, in the
  same session, it's yours). Don't sign such a session out: `session
  destroy` ends it for the other client too, and its staged changes with
  it. Before signing out, ask `sewr pending`: `own: true` (or changes in
  `uci changes` you didn't stage) means leave it. That check can't see
  a shared session with nothing waiting or staged; signing that out is
  harmless to its changes but signs the other client out too.
  **Give every client its own rpcd login** (below), one per client that
  may run at the same time, and never share root's with sewr-web or
  another client: then none of this can happen.
- **An rpcd restart or reload drops the rollback timer**: the applied
  changes stay, and `pending` reports the apply as ended (confirm
  answers NO_DATA). There's nothing left to confirm. Installing a
  package reloads rpcd. A reboot while an apply waits keeps it too.
  sewr restores nothing, but `sewr notices` then has `unconfirmed_apply`
  for logins granted `sewr pending`: `{ token, cause: "reboot" |
  "rpcd_restart", configs, changed, applied_age?, login?, client? }`
  (`changed`: those of its configs not as it left them; `login` and
  `client` only with `sewr history`'s grant), until a newer one or 30
  days. Show it as a warning, dismissed per login by
  `unconfirmed:<token>`. A `reboot` one may be wrong when LuCI or a plain
  `uci confirm` ended the apply within a second or two before the
  reboot, or a power loss came right after a `sewr confirm` or
  `rollback`, before the note's removal reached flash (an fsync, not
  waited for: 4 to 7 ms measured in the dev container, not on flash); say so.

### Changes made outside sewr

sewr watches each config's size and SHA-256 and says which changed other
than by an apply through sewr (the Overview's "Changed outside sewr's
Apply: firewall, dhcp").
[procedures.md](../api/ubus/procedures.md#drift) has how.

- `sewr drift` (the `sewr` group: names only) answers `{ watching:
  false }` (never watched), `{ watching: false, stopped: true }` (it
  stopped: say so), or `{ watching: true, since, key, added, changed,
  removed, unsure, unreadable }`. Show `added`, `changed` and `removed`
  but not in `unsure` as changed outside sewr's apply; those in `unsure`
  only as changed, maybe by sewr's apply (one confirmed by LuCI, rolled
  back, or that couldn't be checked). Never more than that: sewr can't
  say who changed a config. UNKNOWN_ERROR: it can't compare (no
  `sha256sum`); claim nothing.
- `sewr drift_seen { key }` (`sewr-settings` write) watches every config
  as it is now, given the `key` of the reply you showed. `{ refused:
  "conflict" }`: something changed since; ask `drift` again and show it.
  `{ refused: "pending" }`: an apply waits; try once it has ended.
- Never watched: say nothing, or offer to start (`drift_seen { key: ""
  }`); an apply through sewr confirmed through sewr starts it too.
  Stopped: only `drift_seen { key: "" }` starts it again. Nothing is
  written on a read.

### Outside rollbacks

A router may also be deployed from a tool of its own (a deploy or
configuration-management tool) that applies with a rollback of its own:
it snapshots files, applies, and puts them back unless it confirms
within a window. While that window is open, a sewr apply would be undone
by the tool's restore, so the tool writes a file saying so, and sewr
shows it and refuses its applies. sewr never confirms or undoes it: the
tool owns its timer. [procedures.md](../api/ubus/procedures.md#outside-rollbacks)
has every rule.

**For clients.** `sewr pending` carries, in every variant, while there
are any:

- `external`: up to 8 entries, those that block first. A rollback:
  `{ tool, label?, id, state, age, remaining?, remaining_max?, after?,
  overdue?, ignored?, blocks, configs, other_files? }`. `state` is
  `armed`, `waiting` or `restoring` (pending) or `confirmed`,
  `restored`, `failed`, `cleared` (how it ended). `remaining`: seconds to
  the rollback, once the tool knows it; until then `after` (it fires that
  many seconds after the tool's apply finishes) and `remaining_max` (it
  fires by then at the latest). `overdue`: the tool is past its latest
  and hasn't said how it ended. `ignored`: it no longer counts (`overdue`
  for good, or an end over 10 minutes ago); `failed` counts until the
  tool clears it (the router may be half restored). Or a file that can't
  be shown: `{ tool, error, blocks }`, `error` one of `invalid`,
  `not_trusted`, `too_big`, `stale` (another boot's).
- `external_more` (not listed), `external_unnamed` (files whose name isn't
  a tool's), or `external_error: "not_trusted"` (the directory isn't only
  root's: everything in it is ignored).

Show `label` (or `tool`) as text. While an entry has `blocks: true`,
`sewr apply` and `drift_seen` answer `{ refused: "pending", external:
TOOL }`: say Apply is blocked and by what instead of offering it.
`sewr notices` has the same list as `external` for logins granted
`sewr pending`, so a client learns of one within its minute's poll.

**For tool authors.** Run on the router as root. Use the helper, one
line per step; it fills in the boot id and times and checks the file by
the rules sewr reads it with:

```
/usr/libexec/sewr/external-rollback set TOOL ID STATE [--deadline T] [--latest T] [--after S] [--label TEXT] [--configs "a b"] [--other-files N]
/usr/libexec/sewr/external-rollback end TOOL ID confirmed|restored|failed|cleared
```

`TOOL` is your tool's name (`^[a-z0-9][a-z0-9-]{0,31}$`), `ID` your run's
(`^[A-Za-z0-9._-]{1,64}$`). `T` is an uptime (`cut -d. -f1 /proc/uptime`)
or `+N`, N seconds from now; never the clock.

1. Before taking your snapshot: `set TOOL ID armed --latest +L` (L: when
   your rollback fires at the latest if nothing else happens). It takes
   the lock sewr's apply holds, asks rpcd whether an apply waits, writes
   the file and lets go. Take the snapshot only once it exits 0.
2. Applying: `set TOOL ID waiting --latest +L --after S` (L: your
   watchdog's bound, its longest wait for the apply to finish plus S,
   added up yourself: `+N` takes one number; S: the delay it waits once
   your apply finishes), then `set
   TOOL ID waiting --deadline +S` once the apply has finished. What a
   call doesn't give is kept from the run's file.
3. `set TOOL ID restoring` while you restore; then `end TOOL ID
   confirmed`, `restored`, `failed` (the restore failed) or `cleared`
   (dropped by hand). Or remove the file.

| Exit | Means |
|---|---|
| 0 | written |
| 1 | failed: not run as root, the directory isn't only root's or its lock can't be used, the uptime or boot id can't be read, the write failed, or rpcd gave no answer (not armed) |
| 2 | a wrong call: nothing written (the message says why) |
| 3 | busy, not armed: an apply waits in rpcd (sewr's, LuCI's or a plain `uci apply`), or the lock is held (sewr is applying, or another tool arms). Don't snapshot; try again later |
| 4 | no file of this tool with this ID: every run begins with `set … armed` |

Writing the file yourself: `/var/run/sewr/external/TOOL.json`, root's,
mode 0644 (never group- or world-writable), at most 4096 bytes, written
whole through a temporary file `.TOOL.json.XXXXXX` in the same directory
renamed over it, in directories `/var/run/sewr` and
`/var/run/sewr/external` that are root's, 0700. The fields are in
[external-tools.md](external-tools.md#the-file). Arm only under the lock,
taken without waiting and only around the probe and the write, as one
command, e.g. `flock -n /var/run/sewr/external/.lock -c 'PROBE && WRITE'`.
Never keep it in a descriptor of your shell (`exec 9>…; flock -n 9`):
whatever you start afterwards (a service restart) inherits that
descriptor and holds the lock for good, and every sewr apply answers
busy. The probe asks rpcd: `ubus -S
call uci apply '{"ubus_rpc_session":"00000000000000000000000000000000","rollback":true,"timeout":30}'`
exits 6 (PERMISSION_DENIED) while an apply waits and 5 (NO_DATA) when
none does (without `-S`, and with stderr not a terminal, `ubus` exits
250 and 251 instead); anything else is no answer, not "none". When
nothing waits, that call makes rpcd remove and make again its empty
snapshot directories, and applies nothing.

LuCI's applies and a plain `uci apply` don't read these files: an apply
made with them during your window is neither refused nor warned about.

### Uploads

`sewr-backup`, `sewr-firmware` and `sewr-packages` take files the same
way, base64 in chunks, with four methods:

```
 none ──upload (offset 0, size)──▶ partial ──upload (offset = received)…──▶ complete
                                                                              │
                     used by restore / upgrade / start ◀──check_upload────────┘
                     or discard; untouched for `idle` s: removed
```

1. `upload_info` gives `max` (bytes of a file), `chunk` (bytes of one
   chunk's data, 36 864), `idle` and the upload there is: yours (`upload:
   { id, received, size, checked }`) or another session's
   (`other_upload: { received }`).
2. The first chunk: `{ offset: 0, size: WHOLE_FILE_BYTES, data }`, no
   `id`. Its reply's `id` names the upload. It replaces any upload the
   object has, anyone's.
3. Each next chunk: `{ id, offset: RECEIVED, data }`, `offset` the last
   reply's `received`. One at a time: send the next after the reply.
4. `check_upload { id }` once `received` is `size`. Any later chunk
   clears the check.
5. Use it (each object's own method), or `discard { id }`.

What to do when:

| You get | It means | Do |
|---|---|---|
| `{ refused: "too_big", max }` | the file is over `max` | nothing kept; it can't be sent |
| `{ refused: "no_room", needed, available, reserve }` | the router's RAM (or firmware's /tmp) is short | the upload is gone: free memory or give up |
| NOT_FOUND (4) on a chunk | the upload was replaced (another upload started, anyone's) or removed (idle, rpcd reload) | start again from offset 0 |
| INVALID_ARGUMENT (2) on a chunk | the offset isn't `received`, or past `size` | ask `upload_info` for `received` and go on from there |
| `{ refused: "incomplete", received, size }` from check_upload | not all there | send the rest |
| `{ refused: "unchecked" }` from the use | not checked since its last chunk | `check_upload` first |
| `{ refused: "not_kept", paths }` from `sewr-backup restore` | a file outside /etc the check let in (`kept`) is no longer covered by the router's keep list (/etc/sysupgrade.conf, /lib/upgrade/keep.d) | nothing was restored and the check is cleared: list the paths again and `check_upload`, or restore with `sysupgrade -r` |
| `{ refused: "busy", what: "job", job }` (`sewr-packages` upload, check_upload, discard) | a package job runs | nothing was done: wait for the job to end |
| `-32002`, session gone | uploads belong to the session that started them | sign in again and start from 0 |

An upload is bound to its session: only that session can add to it,
check, use or discard it.

`sewr-backup` restores files under etc/, and files or symlinks outside it
as `sysupgrade -r` does, but says them first. The router's live keep list
covers some: `/etc/sysupgrade.conf` and `/lib/upgrade/keep.d/*` as
`sysupgrade -b` reads them (a path, a directory and everything under it,
or a shell glob; `#` lines and blank lines skipped), and installed
packages' settings files, matched as text, never a list inside the
archive. `check_upload` lists those in `kept` (show them before
restoring). Any other file outside etc/ is listed in `outside`, with
whether the router has it and the package it belongs to; `restore` writes
them only when its `outside` argument is exactly those paths, as shown
and confirmed (else `refused: "outside"`, and the page checks again).
Restore reads the keep list and the router's symlinks again (`not_kept`,
`unchecked`).

`check_upload` refuses the rest, each entry with a code in `rejected`: a
directory entry outside etc/ (`outside_etc`); a path under /proc, /sys,
/dev, /tmp or /var, or that the router's own symlinks lead there
(`volatile`); a file or link where the router has a directory
(`is_directory`; also one the archive made a directory earlier); a path under a file, the router's or an earlier entry's (`not_directory`); a path through
a symlink of the router that leads nowhere (`dead_link`); overlay/ and the package databases, which
`sysupgrade -o -b` leaves out (`left_out`); and a path under, or named
like, a symlink of the archive (`under_symlink`).

### Package jobs

An action on packages can outlast rpcd's 30 s, so `sewr-packages start`
starts a job and answers at once:

```
 start ──▶ running ──▶ ended: code (apk's exit status) | lost | locked | stopped
             │
             └──job { id, offset, generation } every second, output as it comes
```

- `start { action, … }` → `{ started: true, job }` (`job` may be null:
  ask `job`). One job at a time: `{ refused: "busy", what: "job", job }`
  while one runs.
- Poll `job { id, offset, generation }` every second while
  `job.running`, and at once while `next < size`. Send back the reply's
  `job.id`, `next` as `offset` and `generation`. Output past 1 MiB is
  cut to its last 256 KiB, which raises `generation`; a stale offset is
  answered from 0, so append only what `offset` says.
- `stop` ends it (`{ refused: "starting" }` in its first seconds: try
  again).

TIMEOUT from `start` or `stop` is uncertain: ask `job`. A job other than
the last one you saw is this start's.

### Two clients of one login

Nothing on the router stops two clients editing at once. Staged changes
belong to the session, and a session is shared by every client that
uses its id (browser tabs) and by the same user signing in while an
apply waits (above). So:

- Before staging, look at `uci changes`: changes you didn't stage are
  someone else's, and `sewr apply` would apply them too.
- Keep one editor per session in your client (sewr-web locks across tabs).
- Re-read what you edit before writing a file through sewr
  (`set_crontab`, `set_rc_local`, `set_keep`, `set_feed` take the
  `version` you read and refuse `{ refused: "conflict" }` when it has
  changed meanwhile).

## Errors

Every sewr method answers in one of five ways; a client tells them apart
without knowing the method ([api/README.md](../api/README.md#errors)):

| Answer | Shape | Means | Do |
|---|---|---|---|
| a ubus status | `[status]` | the call was wrong or impossible: INVALID_ARGUMENT (2), NOT_FOUND (4), NO_DATA (5), NOT_SUPPORTED (8), UNKNOWN_ERROR (9) | a bug in the call, or something not there; the method's `statuses` say when |
| a refusal | `[0, { "refused": "code", … }]` | valid, but a rule said no; nothing was done | show it by its code. An unknown code is still a refusal: show the code, never parse text |
| busy | `[0, { "refused": "busy", "what": … }]` | nothing was done; it goes away by itself (`what`: `command`, `job`, `session`, `limit`, `queue`) | try again later |
| uncertain | `[7]` from a method that marks TIMEOUT `uncertain` | it may still happen | ask before assuming either way: each method says what to ask |
| a result | `[0, data]` | done; a part that couldn't be had is `{ "error": "code", "detail"?: "…" }` in its place | use it; show such parts as missing |

TIMEOUT from any other method came from a read or a check that ends with
the call: try again if you need its answer. Members for people
(`detail`, `output`, `messages`, `stdout`, `stderr`) are never something
to match on.

uhttpd answers some calls itself, with a JSON-RPC `error` instead of a
`result`:

| Code | Means |
|---|---|
| `-32002` | access denied: the login isn't granted this method, or the session has ended |
| `-32000` | object not found: no such ubus object (a package not installed, a plugin that failed to load) |
| `-32601` | method not found |
| `-32700`, `-32600`, `-32602` | the request wasn't JSON, JSON-RPC or valid parameters: a bug in the client |

To tell an ended session from a missing grant, ask `session access`
(granted to every sewr login):

```json
["SESSION", "session", "access", {"scope": "ubus", "object": "sewr-cron", "function": "crontab"}]
```

`{ "access": false }` is a missing grant; `-32002` for this call too means
the session is gone: sign in again.

Without `object` and `function`, `session access` answers the session's
whole ACL instead, as `session login` hands it out (`acls`): by scope,
each object's pattern with its functions' patterns, which rpcd matches
with `fnmatch` (`*`, `?`, `[…]`; a backslash is itself):

```json
["SESSION", "session", "access", {}]
{"access-group": {"sewr": ["read"], "sewr-monitor": ["read"]},
 "ubus": {"session": ["access", "destroy"], "sewr-monitor": ["stats", "history"]},
 "uci": {"system": ["read"]}, "file": {"/tmp/dhcp.leases": ["read"]}}
```

A client that answers its checks from it must match as rpcd does; sewr's
clients ask rpcd for a check a pattern with `[` may match. rpcd lists a
scope's objects by what comes before their first wildcard, so two
patterns alike up to there (`dup*`, `dup?`) can list one of them twice,
`"dup*": [...], "dup?": [...], "dup*": [...]`, and a JSON parser keeps
only the last: don't deny from the ACL a check such a pattern may match.

## Logins and ACLs

rpcd's logins live in `/etc/config/rpcd`, one `login` section each: a
username, a password and the ACL groups it may `read` and `write`, as
glob patterns. rpcd reads them at every sign-in, so `uci commit rpcd` is
enough. The groups are defined in `/usr/share/rpcd/acl.d/*.json`; sewr's
in `sewr.json`, each with a description of what it grants. A method's
groups are in its contract (`acl`) and [the reference](api-reference.md).

Give every client its own login: a dashboard, each script, each person;
one per client that runs at once (a cron job and the same script run by
hand share one too).
Besides granting each only what it needs, it keeps their sessions apart:
while an apply waits, rpcd hands the applying session to any login of
the same user, so two clients sharing root's login (your script and
sewr-web, say) can end up in one session, with each other's staged
changes and apply ([Applying settings](#applying-settings)).

The password is a system user's (`$p$root`: root's from /etc/shadow) or
the login's own as an MD5-crypt hash (`uhttpd -m 'the password'` prints
one). sewr's web UI edits logins too (System, Administration; the
`sewr-logins` group).

Add a login by editing `/etc/config/rpcd` with a stanza below, or with
`uci` on the router. Single quotes keep the shell off the `$` in a
password value:

```sh
uci add rpcd login
uci set rpcd.@login[-1].username='dashboard'
uci set rpcd.@login[-1].password="$(uhttpd -m 'its password')"   # or '$p$root'
uci add_list rpcd.@login[-1].read='sewr'
uci add_list rpcd.@login[-1].read='sewr-monitor'
uci commit rpcd
```

**Status only**, for a dashboard: the board, interfaces, Wi-Fi clients,
leases, the log and which configs changed outside sewr (`sewr`: names,
no values), live traffic, load, memory, routes and the kernel log
(`sewr-monitor`). It changes nothing and reads no secrets.

```
config login
	option username 'dashboard'
	option password '$1$…'
	list read 'sewr'
	list read 'sewr-monitor'
```

**Automation with one narrow write group**: a script that restarts the
WAN interface when it stops answering. `sewr-interfaces` grants only
`network.interface up` and `down`:

```
config login
	option username 'wan-watch'
	option password '$1$…'
	list read 'sewr'
	list write 'sewr-interfaces'
```

Others of this kind: `sewr-diag` (running ping, traceroute, nslookup
from the router), `sewr-reboot`, `sewr-scan` (a Wi-Fi scan; it drops clients on
some drivers).

To change one config with rollback and nothing else, define a group of
your own, named outside `sewr*`, `private-sewr*` and `*-sewr` so no
wildcard login picks it up, in the shape [packages.md](packages.md#a-definition-package)
shows: `uci` read and write on that config, plus `sewr` `pending`,
`apply`, `confirm` and `rollback`. rpcd grants `uci` per whole config.
For example `/usr/share/rpcd/acl.d/dhcp-edit.json`:

```json
{
	"dhcp-edit": {
		"description": "The dhcp config (DHCP and DNS settings): read it, and change it applied with rollback",
		"read":  { "ubus": { "uci": [ "get", "changes" ], "sewr": [ "pending" ] }, "uci": [ "dhcp" ] },
		"write": { "ubus": { "uci": [ "set", "add", "delete", "order", "revert" ], "sewr": [ "apply", "confirm", "rollback" ] }, "uci": [ "dhcp" ] }
	}
}
```

granted with `list read 'dhcp-edit'` and `list write 'dhcp-edit'`
(plus `list read 'sewr'` for `sewr info` and `session access`). rpcd
reads `acl.d` only when it starts or reloads (`/etc/init.d/rpcd
reload`), and a reload drops a waiting apply's rollback timer and the
plugins' uploads: do it when nothing waits. Files under `/usr/share`
aren't kept across a firmware upgrade: list the file in
`/etc/sysupgrade.conf`, or ship it in a package of your own.

**Read and write.** As in LuCI, a group's read part holds what its
page shows and its write part what changes the router; a login granted
a group's write part gets its read part too. So `list read 'sewr*'`
shows every page's state (the firmware and backup pages' facts, the
diagnostics tools, the package lists) and changes nothing.

**Private groups.** What watches the LAN's users or reads secrets is in
groups whose names don't start with `sewr`, so `sewr*` never matches
them, and whose names say the kind, so a wildcard picks a tier:

| Group | Read | Write |
|---|---|---|
| `private-sewr-watch-hosts` | the neighbour and connection tables (every device on the LAN and whom it talks to) | |
| `private-sewr-watch-processes` | every process's command line (programs' options can hold secrets; masked best effort), and, when asked, which are procd services' main processes (the Health page's SSH fix needs it) | |
| `private-sewr-secret-cron` | the crontabs and their users | writing a crontab (root-equivalent) |
| `private-sewr-secret-rclocal` | `/etc/rc.local` | writing it (root-equivalent) |
| `private-sewr-secret-backup` | making and downloading a backup (password hashes, keys), the list of files it keeps | changing that list |
| `private-sewr-secret-feeds` | the package feeds (URLs can hold credentials) | editing a feed (root-equivalent with `sewr-packages` write) |
| `private-sewr-secret-history` | the history of applies (each changed value, secrets included) | |

rpcd has no negation (no "`sewr*` but not this one"): a tier is a name
prefix. For finer tiers, define groups of your own in `acl.d`, as the
`dhcp-edit` example above does.

**A viewer**: every page's state, nothing private, nothing changed:

```
config login
	option username 'viewer'
	option password '$1$…'
	list read 'sewr*'
```

**A trusted viewer** adds the LAN's hosts and the processes
(`list read 'private-sewr-watch*'`) and/or the secrets
(`list read 'private-sewr-secret*'`: crontabs, rc.local, backups, package feeds,
the history of applies).

**Full administration**: what sewr-web's every page needs, packages'
groups included:

```
config login
	option username 'admin'
	option password '$p$root'
	list write 'sewr*'
	list write 'private-sewr*'
	list write '*-sewr'
```

(`'*'` for both grants everything, LuCI's groups too, as root has.)

**Write access to `sewr*` is root-equivalent.** `sewr-settings` alone
writes the firewall, uhttpd's and the system config; others set root's
password and SSH keys, run commands from cron, install packages, restore
backups and flash firmware. Each group's description says when its write
grant amounts to root. Grant write on `sewr*`, or `sewr-settings`, only to
a login that may be root; a wildcard also takes in every group a later
sewr adds.

**Odd ones.** `sewr-scan` is write because a scan drops Wi-Fi clients
on some drivers. `sewr-logins` `list` (usernames and groups, never
passwords) is `sewr-logins`' read, so `read 'sewr*'` shows who may do
what. `sewr pending` needs `sewr-settings` read ([AUDIT.md,
A-15](../api/AUDIT.md#a-15-reads-granted-only-as-write)).

**What a login may do, and what the router has.** `sewr info`'s `objects`
lists the sewr objects ubus has right now (an app's `ID-sewr` included;
a plugin that failed to load is missing). `session access` says whether
this login may call a method. Ask both before showing a feature, and
leave out what isn't there:

```json
["SESSION", "sewr", "info", {}]
["SESSION", "session", "access", {"scope": "ubus", "object": "sewr-monitor", "function": "stats"}]
```

## Browser clients on another origin

A page served from the router (`/www`) calls `/ubus` as it is. A page
from elsewhere (your own host, `localhost` while developing) is another
origin, and the browser asks uhttpd for CORS headers, which it sends only
with `ubus_cors` on:

```sh
uci set uhttpd.main.ubus_cors='1'
uci commit uhttpd
/etc/init.d/uhttpd restart
```

uhttpd then allows any origin. The session id travels in the request
body, never in a cookie, so another site can't use a session it doesn't
have; it can still try passwords, as anything on the network can. A
page served over https can't call a router over plain http (mixed
content), and browsers may restrict a public page calling an address on
the LAN.

## Sessions

- `session login`'s `timeout` is how long a session lives without a
  call, in seconds (rpcd's default: 300). Every call through `/ubus`
  starts that count again; sewr's own clients ask for 3600.
- A client that sits idle and must stay signed in calls something cheap
  before it runs out (`session access`, as above).
- `session destroy` signs out. Staged changes go with the session. Its
  upload can't be reached any more and is removed when it's been idle
  `idle` seconds, or replaced by the next upload.
- A session ends with an rpcd restart, and with a firmware upgrade or a
  restore (the router restarts): sign in again.

Automation has to keep a password today: rpcd's sessions are made by
`session login` and end after their timeout. Give it a login of its own
with only the groups it needs (above), keep the password in a file only
it can read, and sign in at the start of each run. Long-lived tokens
scoped to a few groups are a later plan.

## Versions and stability

`sewr info` (any login) answers `{ version, api, objects, ext }`:

- `version`: the sewr package's (`0.1.7-r1`; `dev` in the dev
  container).
- `api`: the contract's version, now 1. It's raised only by a change an
  existing client would misread: a method, argument or reply member
  removed, renamed or changed in meaning. Check it at sign-in, and stop
  (or warn) on one you don't know.
- Additions don't raise it: a new method shows in `objects` and
  `session access`, and a reply may gain members. Ignore members you
  don't know, and treat an unknown `refused` code as a refusal.

Each method is `stable` (meant to stay; a change follows the rules
below) or `experimental` (expected to change, with why) in its contract.
sewr follows semver ([versioning.md](versioning.md)): a removed or
renamed method, a changed result, an ACL group removed is a major
version, a new method or optional member a minor one. While sewr is 0.x,
breaking changes come in a minor version, stable methods only for a
reason [AUDIT.md](../api/AUDIT.md) gives. 1.0.0 comes once the API is
meant to stay stable for outside clients.

## Reference

[api-reference.md](api-reference.md) lists every method of every sewr
object: its ACL groups, stability, arguments, result, statuses, refusals
and notes. It's made from [api/ubus](../api/ubus) by
`ui/tools/api-reference.ts`, and a test keeps it current.
