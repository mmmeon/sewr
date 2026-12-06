# Outside tools and applies across a restart

Status: design, reviewed (findings folded in); A1 (A's router side) is
built, the rest is not. Two features to build and two rejected: (A) an
outside tool's own pending rollback shown as pending in sewr; (C) a
notice when a restart kept a sewr apply that was never confirmed; (B,
rejected) the values an outside tool changed; and, rejected after three
designs, restoring a cut off sewr apply at boot. The decisions taken are
recorded at the end with their reasons.

## Why

Some routers are also deployed from a configuration-management tool (an
IaC tool such as Ansible or pyinfra, or a deploy tool). sewr sees such a
deploy only afterwards, as config names on the Overview's "Changed
outside sewr's apply" line (`sewr drift`, names only). Such a tool may
apply with a rollback of its own: it snapshots the files, applies, and
puts them back unless it confirms within a window. While that window is
open, `sewr pending` says nothing waits, the web bar and the terminal
show nothing, and a sewr apply made meanwhile can be undone by the
tool's restore without anyone being told.

sewr's own applies have the opposite gap. rpcd keeps an apply's rollback
timer in memory and its copy of the old config files in RAM, so a reboot
or an rpcd restart while an apply waits for its confirm keeps the change
(docs/known-issues.md, "Applying changes"; api/ubus/procedures.md,
"rpcd restarts"). The case that matters is a user who loses access after
an apply and power-cycles the router inside the window: the change that
locked them out stays.

## What was read, and what was tried

From the sources of the versions sewr runs on: rpcd 2026.06.04 (`uci.c`,
`main.c`, `session.c`, `file.c`), ubus 2026.06.28 (`cli.c`,
`ubusd_event.c`), ucode 2026.01.16 (`lib/fs.c`, `lib/ubus.c`), OpenWrt
25.12.5's base files (init scripts, `sysupgrade`, preinit). procd's
source wasn't at hand; what's said of it comes from its binary's strings
and `/etc/inittab`, and says so.

**rpcd's apply** (`uci.c`):

- `uci apply { rollback: true, timeout }` with nothing waiting: removes
  `/var/run/rpcd/snapshot-files/` and `snapshot-delta/`, makes them again
  (0700), and for each non-empty delta file of the session, one config
  after another, copies `/etc/config/NAME` into `snapshot-files/` and the
  delta into `snapshot-delta/`, commits it and sends `config.change` for
  it to procd. A config with no file yet gets an empty copy. Then it
  remembers the session (`apply_sid`) and starts a uloop timer, both in
  rpcd's memory only.
- While an apply waits, `uci apply { rollback: true }` answers
  PERMISSION_DENIED before touching anything (sewr's probe).
- **A plain `uci apply` without rollback while one waits removes both
  snapshot directories, commits nothing and answers OK**; the waiting
  apply goes on waiting, and its rollback (timer or `uci rollback`) then
  restores nothing. Tried in the container (below).
- `uci confirm` (the applying session only): removes both directories,
  cancels the timer, clears `apply_sid`. It touches no session: sewr's
  or LuCI's slot stays until they clear it. No event.
- `uci rollback` and the timer copy every file in `snapshot-files/` back
  over `/etc/config/` and commit it, **one config after another**, then
  remove both directories. A power loss part-way leaves some configs old
  and some new.
- `uci commit` and `revert` answer PERMISSION_DENIED while an apply
  waits. libuci keeps an existing config file's mode on commit (tried:
  a 0640 `system` stays 0640).

**An rpcd restart or reload** (`main.c`, `session.c`): a restart is a new
process; at start it removes every session save dir but not the
snapshot directories, and every session (the anonymous one with LuCI's
slot included) is gone. A reload (SIGHUP) re-executes rpcd under the
same pid; the sessions are saved and read back, except the anonymous
one. Either way `apply_sid` and the timer are gone: nothing rolls the
apply back any more, and the plugins are loaded again from the top.

**What can be observed:** the probe (`uci apply` for the anonymous
session with `rollback: true`) answers PERMISSION_DENIED if and only if
an apply waits; with nothing waiting it also removes and makes again
(empty) both snapshot directories. The directory `snapshot-files/` is
removed and made again by every apply, so its inode number names the
apply: it stays the
same while one apply waits and is new for the next (tmpfs numbers inodes
from an increasing counter; tried below). Whether an apply that ended
was confirmed or rolled back leaves no trace.

**ucode and tools:** ucode's `fs` has `rename`, `lock` and `open` with
an `e` flag (O_CLOEXEC; without it a file descriptor survives rpcd's
re-exec on reload), but no `fsync` and no `statvfs`. busybox has `fsync`
(`/bin/fsync`, files and directories) and `flock` (`/usr/bin/flock`); its
`sync` has no `-f`. rpcd-mod-file's `file exec` runs a command without
blocking rpcd, and without an ACL check for a call from inside rpcd (no
session). The ubus command line's exit status depends on its stderr
(`cli.c`): with `-S`, or with stderr a terminal, it's the call's status
(6 for PERMISSION_DENIED, 5 for NO_DATA); otherwise the status negated,
as a byte (250, 251). Shell steps use `-S`.
`ucode-mod-uloop` is required by netifd, so every router has it.

**Boot order** (25.12.5): `sysfixtime` and `urngd` 00 (sysfixtime sets
the clock to the newest file under `/etc` when it's behind, and reads
the RTC when there is one), `nvram` 02 on Broadcom targets only (nvram
state, no `/etc/config`), `boot` 10 (makes `/var/run`, runs `wifi
config`, uci-defaults and `reload_config`, which records each config's
checksum), `system` 10, `fstab` and `sysctl` 11, `log` and `rpcd` 12,
`firewall`, `dnsmasq`, `dropbear` 19, `network` 20, `uhttpd` 50, `done` 95
(which, on the first boot after a flash, moves a RAM overlay to flash
and removes `/sysupgrade.tgz`). The root and overlay (extroot included)
are mounted in preinit, and preinit extracts a kept-settings archive
(`/sysupgrade.tgz`) before any init script. `/etc/inittab` runs `rcS K
shutdown` at shutdown; procd's strings order "- shutdown -" before
"- SIGTERM processes -" and "- SIGKILL processes -". rpcd's init script
has no `STOP`, so no `K` script stops it.

**sysupgrade** (`/sbin/sysupgrade`): `-c` archives every file under
`/overlay/upper/etc` that differs from `/rom`, and `-o` every file under
`/overlay/upper` not owned by a package, so a file under `/etc/sewr` goes
into either backup. The file list goes through
`run_hooks "$CONFFILES" $sysupgrade_init_conffiles` after the scripts in
`/lib/upgrade/*.sh` are included, so a package's script there can append
a function that edits the list (tried below).

**Experiments,** in a dev container of its own (OpenWrt 25.12.5 rootfs,
rpcd, the packages linked in; a laptop's overlayfs, not flash):

| Question | Result |
|---|---|
| Do uloop timers fire inside an rpcd ucode plugin? | Yes: `uloop.init()` returned true in the plugin, a 1 s `uloop.timer` ticked once a second with `ubus call` to the plugin answering meanwhile. |
| Can the timer probe rpcd? | Yes, deferred: `ubus.defer('uci', 'apply', …)` from the timer answered 5 (NO_DATA) with nothing waiting, 6 while an apply waited, 5 after `uci confirm`. |
| Does the plugin start again on a reload? | Yes: after `/etc/init.d/rpcd reload` the pid stayed 584, the plugin's top level ran again and its timer started from 1. |
| Is the snapshot directory's inode the apply's identity? | 37908000 before, 37908039 while apply 1 waited (the same a second later), gone after its confirm, 37908046 for apply 2. But the container's `/var/run` (`/var` → `/tmp`) is on its overlayfs, not a tmpfs as on a router, so this doesn't prove tmpfs's numbering; C pairs the inode with the delta files. |
| What does an exception in a plugin's uloop timer do? | Without a handler, rpcd exited (no pid, not back 7 s later). With `uloop.guard(handler)` the handler got "tick threw", rpcd kept pid 454, the throwing timer stopped while another timer went on (5 ticks), and a waiting apply still waited (`ubus -S` probe: 6). |
| Is `uloop.guard()` per VM, across `require` handles? | Yes: a handler set through one handle caught a throw from a timer made through another; rpcd kept its pid, the throwing timer stopped, the other timer went on (the same run as the row above). A handler that throws ended rpcd. |
| The ubus command line's exit status? | With `-S`: 6 while an apply waited, 5 with none; without `-S` and stderr redirected: 251. |
| A plain `uci apply` while one waits? | Answered 0, removed `snapshot-files/`, the probe still answered PERMISSION_DENIED, and the waiting apply's `uci rollback` then answered 0 and left its change in place. |
| What do `fsync` and `sync` cost? | `fsync` of two config files and their directory: 0–20 ms; `sync`: 10–40 ms. The same through `file exec` from the plugin: 9–22 ms, rpcd answering meanwhile. Not flash. |
| Does a sysupgrade hook keep a file out of backups? | Yes: with a test directory under `/etc/sewr/` listed in `sysupgrade.conf`, `sysupgrade -b` archived it; with a `/lib/upgrade/` script appending a `sed` of the list to `sysupgrade_init_conffiles`, it didn't. |
| Does libuci keep a config's mode? | Yes (above). |

Not tried, for want of hardware or procd's source: real flash timings, a
power cut, a JFFS2 overlay filled up, procd's shutdown timeout and
respawn limit (open questions).

## A. Outside rollbacks shown as pending

### The problem

An outside tool's pending rollback is invisible to sewr: nothing in the
bar, nothing in `sewr pending`, and a sewr apply can be made on top of
it and then undone by the tool's restore. The tool should be able to say
"my rollback of these configs fires at this time", and sewr should show
it with a countdown, refuse its own applies meanwhile, and never act on
it.

### The file

A tool that has a rollback pending keeps one file,
`/var/run/sewr/external/TOOL.json`, where `TOOL` is its name,
`^[a-z0-9][a-z0-9-]{0,31}$`. RAM, so it never outlives a boot. The tool
writes it whole each time (a temporary file `.TOOL.json.XXXXXX` in the
same directory, then a rename; sewr ignores names starting with a dot)
and may delete it at any time.

```jsonc
{
  "format": 1,
  "tool": "deploy",                      // = the file's name
  "label": "Deploy tool",                // optional, shown
  "id": "20261201-1205",                 // the tool's run
  "boot_id": "6f1c…",                    // /proc/sys/kernel/random/boot_id
  "state": "waiting",
  "since": 5123,                         // uptime when it entered this state
  "deadline": null,                      // uptime the rollback fires at, if known
  "latest": 6023,                        // uptime it fires by at the latest
  "after": 90,                           // optional: "fires 90 s after the apply finishes"
  "configs": ["firewall", "network"],    // the UCI configs it restores
  "other_files": 1                       // optional: other files it restores, a count
}
```

| Field | Type | Required | Meaning |
|---|---|---|---|
| `format` | integer, 1 | yes | |
| `tool` | string, the name pattern | yes | must equal the file's name |
| `label` | string, 1–48 bytes, no control or bidi characters | no | what the clients show; the name when absent |
| `id` | string, `^[A-Za-z0-9._-]{1,64}$` | yes | the tool's own id of the run |
| `boot_id` | string, the kernel's 36-character UUID | yes | the boot the times count in |
| `state` | `armed`, `waiting`, `restoring`, `confirmed`, `restored`, `failed`, `cleared` | yes | below |
| `since` | integer ≥ 0, uptime seconds | yes | when it entered `state`; one in the future is taken as now |
| `deadline` | integer or null, uptime seconds, ≤ `latest` | while armed, waiting | when the rollback fires, once known |
| `latest` | integer, uptime seconds, ≤ now + 86400 when read | while armed, waiting, restoring | when it fires by at the latest; past the cap the file is `invalid` |
| `after` | integer 0–86400 | no | seconds the rollback waits once its trigger happens, shown while `deadline` is null |
| `configs` | array of 0–16 unique config names (`^[A-Za-z0-9_-]{1,64}$`) | yes | what it restores in `/etc/config` |
| `other_files` | integer ≥ 0 | no | how many files outside `/etc/config` it restores |

States: `armed` (the tool is about to snapshot and apply), `waiting`
(applied; the rollback fires unless confirmed), `restoring`, and the
ends: `confirmed`, `restored`, `failed` (the restore failed: the router
is in neither state), `cleared` (dropped by hand). A tool may go from
any state to any end, or delete the file.

**Times are uptime, not the clock:** `cut -d. -f1 /proc/uptime`, seconds
since boot, which no NTP step moves and which is there before the clock
is set. sewr reads `/proc/uptime` too, and replies with durations
(seconds from now, seconds since), never uptimes. `boot_id` ties the
numbers to a boot.

**A deadline not known up front.** Tools often fire a fixed time after
the apply *finishes*, which isn't known when they arm. They write
`deadline: null` with `latest` (the bound their own watchdog enforces,
e.g. its longest wait for the apply to finish plus the delay) and
`after` (the delay), and write the file again with `deadline` once the
apply has finished. sewr shows "rolls back 90 s after its apply
finishes, by 15:20 at the latest" (with the day when it isn't today)
until then, a countdown after.

### The order a tool must keep

1. Under the lock (below), check that rpcd waits for no apply and that no
   sewr apply is being made, and write the file with `armed`. Only then
   take the snapshot. Otherwise a sewr apply that lands between the
   snapshot and the file is undone by the tool's restore.
2. Snapshot, apply, write `waiting` (with `deadline` once known).
3. Write an end state, or delete the file.

The helper (below) does step 1 as one short step. A tool must not arm
while rpcd waits: its restore would run under rpcd's, and rpcd would
later put its own snapshot back over it. LuCI's applies and plain `uci
apply` don't read this file: an apply made with them during a tool's
window is neither refused nor warned about.

### Who may write it, and what sewr checks

Only root. sewr checks, on every read, with `lstat` (never following a
link):

- `/var/run/sewr` and `/var/run/sewr/external` are directories owned by
  root and writable by no one else (`mode & 0022 == 0`). Otherwise the
  whole directory is ignored, logged once per plugin load (rpcd's start
  or reload), and `pending` says `external_error: 'not_trusted'`.
- Each `*.json` file whose name matches the tool pattern: a regular
  file, owned by root, not group- or world-writable (else `not_trusted`),
  at most 4 KiB (else `too_big`). Up to 64 are opened (in name order);
  more are counted. A `*.json` whose name doesn't match the pattern is
  counted (`external_unnamed`), never opened, never named.
- Its content against the table. Unknown keys are ignored; a wrong type,
  a missing field, a `tool` other than the name, `latest` past its cap
  or another `format` make it `invalid`. A `boot_id` that is a boot id
  but not this boot's makes it `stale`, whatever else it says (one that
  isn't a boot id at all makes it `invalid`).

Nothing in the file is executed, used as a path or passed to a shell;
the label is text, which the clients render as text. A root process can
write anything anyway; the checks are for a non-root process that must
not be able to plant one (or block sewr's applies with one), and for a
tool's bug.

**What refuses sewr's apply.** Every trusted file (root's, the checks
above) whose `state` is `armed`, `waiting` or `restoring` and whose
`latest` is an integer within its cap and not 600 s past (below),
whatever its `format` and whatever else is wrong with it, and whichever
of the 64 it is. A later format, or a file past the eighth, still holds
sewr back; an untrusted file never does (a non-root writer mustn't be
able to block applies), and neither does a stale one, one whose name
isn't a tool's, or one whose `state` or `latest` can't be read.

**Stale and overdue.** With the current boot's `boot_id` and uptime
`now`:

- another `boot_id`: stale: listed as `error: 'stale'`, never blocks,
  logged.
- `armed`, `waiting` or `restoring` and `now > latest + 60`: overdue.
  The tool said it would be done by then and hasn't said how it ended:
  its watchdog may have died. Shown as a warning, still refusing sewr's
  applies until `latest + 600` (OVERDUE_MAX), then `ignored: 'overdue'`
  (logged): still listed, no longer blocking, so a tool that died can't
  block sewr for good.
- an end state: shown as the last result for 10 minutes after `since`
  (ENDED_SHOW), then `ignored: 'ended'`; `failed` counts until the tool
  rewrites or deletes the file, since the router may be half restored.

Stale and ignored files stay listed (with `blocks: false`), after the
others, within the eight shown, so a client can say why something it saw
went away; it shows them as it likes, or not at all.

### What sewr answers

`sewr pending` (group `sewr-settings`, read) gains, in every variant
(`waiting`, `foreign`, `none`), when any file is there:

```jsonc
"external": {
  "type": "array", "maxItems": 8,
  "items": { "anyOf": [
    { "title": "rollback", "type": "object", "additionalProperties": false,
      "required": ["tool", "id", "state", "age", "blocks", "configs"],
      "properties": {
        "tool":     { "$ref": "#/$defs/tool_name" },
        "label":    { "type": "string", "maxLength": 48 },
        "id":       { "type": "string", "pattern": "^[A-Za-z0-9._-]{1,64}$" },
        "state":    { "enum": ["armed", "waiting", "restoring", "confirmed", "restored", "failed", "cleared"] },
        "age":      { "type": "integer", "minimum": 0, "description": "Seconds in this state." },
        "remaining":     { "type": "integer", "minimum": 0, "description": "Seconds to the deadline, once known." },
        "remaining_max": { "type": "integer", "minimum": 0, "description": "Seconds until it fires at the latest." },
        "after":    { "type": "integer", "minimum": 0, "maximum": 86400, "description": "While the deadline isn't known." },
        "overdue":  { "const": true },
        "ignored":  { "enum": ["overdue", "ended"] },
        "blocks":   { "type": "boolean", "description": "It refuses sewr's applies now." },
        "configs":  { "$ref": "#/$defs/config_names" },
        "other_files": { "type": "integer", "minimum": 0 }
      } },
    { "title": "unreadable", "type": "object", "additionalProperties": false,
      "required": ["tool", "error", "blocks"],
      "properties": {
        "tool":   { "$ref": "#/$defs/tool_name" },
        "error":  { "enum": ["invalid", "not_trusted", "too_big", "stale"] },
        "blocks": { "type": "boolean" }
      } }
  ] }
},
"external_more":     { "type": "integer", "minimum": 1, "description": "Files past the eighth entry (or the 64th file), not listed." },
"external_unnamed":  { "type": "integer", "minimum": 1, "description": "*.json files whose name isn't a tool's: counted, not named." },
"external_error":    { "const": "not_trusted" }
```

`tool_name` is a new `$def` (`^[a-z0-9][a-z0-9-]{0,31}$`); a file whose
name doesn't match is never named, only counted. `config_names` is the
existing one. Entries that block come first, then those that count, then
the stale and ignored, each by name, so the eight shown include the
blocking ones. The reading happens in `pending`'s queued call (a
directory listing and small files). `pending` never makes the directory.

`sewr notices` gains a part `external`, the same array (`[]` with none,
`null` when the directory isn't trusted), for a session
granted `sewr pending` (`NOTICE_GRANTS` entry `['external', 'sewr',
'pending']`), so a client learns of an outside rollback within its
minute's poll and then asks `pending` as often as during its own
applies.

`sewr apply` and `sewr drift_seen` refuse while a file blocks:
`{ refused: 'pending', external: 'TOOL' }` (`pending_refused` gains the
optional `external`; the code stays `pending`, so older clients
understand it). Every apply is refused, not only one touching the same
configs: the tool may restore files that aren't configs, reload services
or reboot.

### Against a race with sewr's own apply

Both sides take one lock, `/var/run/sewr/external/.lock` (flock,
exclusive, never waited for):

- sewr's `apply`, in this order: makes `/var/run/sewr` and
  `/var/run/sewr/external` where they're missing (0700, root's: else a
  tool could make the directory, lock, probe and arm between sewr finding
  none and sewr's `uci apply` landing); checks both are only root's (if
  not, it takes no lock and every file is ignored); opens the lock with
  `fs.open(path, 'ae')` (append, so never truncated; O_CLOEXEC, so a
  reload's re-exec of rpcd doesn't inherit it and hold it for good),
  only if `lstat` finds a regular file or nothing; locks it exclusive,
  non-blocking (held: busy, logged once per plugin load; a lock that
  can't be used, being no regular file or failing to open or lock for
  another reason, is logged and the apply goes on without it, as for an
  untrusted directory, so a broken lock never blocks every apply); asks rpcd whether an apply waits; reads the files; sends
  `uci apply`; and unlocks explicitly once rpcd has answered, and on
  every other way the call ends, an exception included. Held by a tool:
  `{ refused: 'busy', what: 'external' }`, a new `what` (the `busy`
  `$def` of `sewr.json` becomes an `enum` of `queue` and `external`;
  api/README.md's list of `what` values gains it: "an outside tool is
  arming a rollback").
- The helper's `set … armed` takes it the same way, probes rpcd, writes
  the file and lets go, in one process that ends at once: no file
  descriptor passes to anything the tool keeps running.
- The probe is `uci apply` with `ubus_rpc_session` the anonymous
  session's id (`00000000000000000000000000000000`; without it rpcd
  answers INVALID_ARGUMENT), `rollback: true`, `timeout: 30`:
  PERMISSION_DENIED (6) while an apply waits, NO_DATA (5) when none
  does; anything else is no answer and is never read as none. From the
  command line it's `ubus -S call uci apply …`: without `-S` the exit
  status is the negated status (250, 251) only when stderr isn't a
  terminal, and the plain one otherwise (ubus `cli.c`, `ubus_cli_error`).
  When nothing waits, rpcd removes and makes again its (unused) snapshot
  directories; it applies nothing.

### Showing it

- **Web bar:** the same bar as a pending apply, without Confirm or Undo:
  "Deploy tool will roll back firewall, network in 0:42 unless it
  confirms. sewr can't confirm or undo it." While `deadline` is null:
  "… rolls back 90 s after its apply finishes, by 15:20 at the latest."
  `restoring`: "Deploy tool is rolling back firewall, network." Ends, for
  ENDED_SHOW: "Deploy tool kept its changes" / "rolled back its changes
  to …" (info); `failed` (bad, until gone): "Deploy tool's rollback
  failed: firewall, network may be half restored. Check with the tool."
  Overdue (warn): "Deploy tool's rollback was due 3 minutes ago and
  hasn't said how it ended." The staged-changes bar says applying is
  blocked and by what, instead of offering Apply.
- **Terminal:** the same text on the notice line, with the countdown.
- **`sewr pending` over ubus** for scripts.

`label` is shown when present, else the name; clock times only when the
router's clock is set (`notices.clock_set`), else only the countdown.

**As built (A2, the clients).** Core's `external.ts` reads `pending`'s
part again (a tool name that isn't one is counted, not named; a label
the router's check would refuse, or over 48 bytes, gives way to the
name), words each entry and asks the router. The web's bar shows the
lines (`web/src/outside.tsx`, loaded with the session's code,
`session-job.tsx`'s chunk, not the first load); the terminal raises each
as a notice (`external:TOOL:RUN`, `tui/src/outside.ts`), its countdown
first ("0:42  Deploy tool will roll back …") so a narrow row never cuts
it off. While one blocks, the web's Apply stays but does nothing
(`aria-disabled`, described by "Applying is blocked: Deploy tool's
rollback is pending, which sewr can't confirm or undo.", said beside
it), and the terminal's bar says it instead of `a apply`. Countdowns
run from the reply's durations, as m:ss (h:mm:ss from an hour), and
don't rise between replies of the same run in the same state by a
second or two (rounding, the reply's time on the way); a reply more
than 5 seconds over what the last predicted is taken as the tool
giving it more time, and shown. Where the
design left it open, the clients say less rather than more:

- `armed` reads as `waiting` (the file's own times); a countdown that
  reaches zero before the next reply says the rollback "is due now,
  unless it has confirmed", never that it fired.
- Overdue says "it was due over a minute ago": the router says it's
  overdue, not by how much.
- A clock time ("by 15:20 at the latest") is this client's clock plus
  `remaining_max`, with the day ("by Dec 2 00:10 at the latest") when
  that falls on another date than today, whatever `notices.clock_set` says: the router's clock
  takes no part in it, so its being unset doesn't make the time wrong
  (a departure from "Showing it" above).
- `cleared` reads "Deploy tool's rollback was dropped by hand."; an end
  shows while `age` is at most ENDED_SHOW, counted on from the reply, as
  the router does.
- Not shown: stale, ignored (overdue or ended), and unreadable entries
  that don't block, names that aren't a tool's, and `external_unnamed`
  (never blocking, never named). An unreadable one that blocks is ("An
  outside tool (NAME) has a rollback pending that sewr can't read…"),
  and so are `external_more` ("N more outside rollbacks aren't listed")
  and `external_error` (the directory ignored: a rollback may be pending
  unseen).
- Asked: `pending` once at sign-in only for a session without `sewr
  notices`; otherwise when the notices' minute shows other than what's
  shown (an ignored entry left behind asks nothing), and at once after
  an apply refused for one. Then, while the user is there (as the
  notices): every 2 s while one fires within 30 s, restores or is
  overdue; every 15 s while one is pending further off (the countdown
  runs in the client meanwhile); every 60 s while only an end, a failure
  or a warning shows, and only without `sewr notices` (its minute does
  that otherwise); not at all once nothing shows. After a failed
  request, backing off as the shell's probe does (3 s, doubling, up to
  15 s). A router whose sewr predates A1 shows nothing and is asked
  nothing more.
- An apply refused with `external` (or busy with `what: 'external'`)
  ends as `StagedChanges`' failure `external`: "Not applied: an outside
  tool (deploy) has a rollback of its own pending, which sewr can't
  confirm or undo. Try again once it has ended." (the name only when
  it's a tool's; none while one arms). It isn't retried or followed.
  Seen refused so on the Overview names the tool too.
- The web says the lines in a status region that's in the bar from the
  session's start (empty), each line only when it's new or its
  countdown's step changes (seconds near the end, then each minute up to
  ten, five minutes up to an hour, half hours past it), and what blocks
  Apply when that changes.
- The terminal's notice for a run, dismissed, stays hidden while that
  run is shown, and shows again for the next run.

### The helper

```
/usr/libexec/sewr/external-rollback set TOOL ID STATE [--deadline T] [--latest T] [--after S] [--label TEXT] [--configs "a b"] [--other-files N]
/usr/libexec/sewr/external-rollback end TOOL ID confirmed|restored|failed|cleared
```

`T` is an uptime, or `+N` for N seconds from now. It fills in `boot_id`
and `since`, makes the directory if needed (0700, root's), checks what it
writes against the rules sewr reads with (the same module,
`sewr.external`), and writes atomically. `set … armed` takes the lock,
probes rpcd, writes, lets go. Every other call needs the file of the
same tool, run and boot, so a run must begin with `set … armed`: that
enforces the order above. What a call doesn't give is kept from the
run's file. A shell tool adds one line per step.

| Exit | Means |
|---|---|
| 0 | written |
| 1 | failed: not root, the directory isn't only root's or its lock can't be used, the uptime or boot id can't be read, the write failed, or rpcd gave no answer (not armed) |
| 2 | a wrong call (usage, or a value the rules refuse): nothing written |
| 3 | busy: an apply waits in rpcd, or the lock is held: not armed |
| 4 | no file of this tool with this ID (`set … waiting`, `restoring` or `end` without `set … armed`) |

As built, the helper is a ucode script, not a shell one: it asks rpcd
through ucode's ubus module, which hands it the status itself (so no
`ubus` command line and no exit-status convention to get wrong), and
makes the JSON with ucode's encoder (`%J`), never by hand; so it needs
neither `ubus -S` nor jshn.

### Fitting a typical tool

A tool whose watchdog fires a fixed time S after its apply finishes (or
after a longest wait M if it never does), counting in `/proc/uptime`:

| Its step | The file |
|---|---|
| about to snapshot | `set … armed --latest +L` (L: its expiry if nothing else happens) |
| applying, watchdog started | `set … waiting --latest +L --after S` (L = M + S, added up by the tool: `+N` takes one number) |
| the apply finished | `set … waiting --deadline +S` |
| confirmed | `end … confirmed` |
| restored by its watchdog or by hand | `set … restoring`, then `end … restored` or `end … failed` |
| dropped by hand | `end … cleared` |
| restored by its boot script | nothing: the file went with the reboot (`end` exits 4 then, which a boot script may ignore) |

sewr reads nothing of the tool's own state.

### Left out

Confirming or undoing an outside rollback from sewr (the tool owns its
timer); a ubus method for tools to write the file (they run on the
router as root); labelling drift by tool, managed configs, deploys in
History (separate ideas); reconciling two outside tools.

### Tests (dev container)

- `packages/sewr/tests/external.sh` over `/ubus`, with `ROUTER_SH`
  writing fixtures: none; `waiting` with and without a deadline
  (`remaining` vs `remaining_max`); every end state, ENDED_SHOW passing;
  `failed` staying; overdue, past OVERDUE_MAX ignored; another
  `boot_id`; `since` in the future; `latest` past its cap; invalid JSON,
  a missing field, a `tool` other than the name, a control character in
  the label, `format: 2` (listed unreadable, still blocking); a symlink,
  a file owned by `nobody`, group-writable, over 4 KiB (not blocking);
  the directory group-writable or a symlink; nine and 65 files (eight
  listed, the blocking ones first, `external_more`; a blocking ninth
  still refuses).
- `apply` and `drift_seen` refused with `external` while one blocks,
  allowed otherwise; the lock held by a test process: `apply` busy with
  `what: 'external'`; the lock free once `apply` has answered; the lock
  close-on-exec (a child of a process holding it doesn't have it). No
  test-only hook in the shipped plugin: a test that needs a delay runs a
  test copy of the plugin, or a stub in front of it.
- The helper: each verb, `+N` times, exit 3 while a sewr apply waits or
  with the lock held, exit 4 without `armed` first, exit 1 when rpcd
  can't be asked, its files read back by `pending`; two `armed` at once;
  the helper racing a sewr apply (never both).
- A shell stand-in for the typical tool driving the helper through a
  confirmed run and a restored one, `pending` read at each step.
- The contract: `api/ubus/sewr.json` (`tool_name`, `busy`,
  `pending_refused`, `pending`, `notices`), README's `what` list,
  `api-schema.test.ts`'s recorded replies; the clients against recorded
  replies (each state, overdue, unreadable, blocked Apply).

## B. Values an outside tool changed (rejected)

The idea: where a tool keeps a snapshot of the configs as they were,
sewr shows each changed option's old and new value, behind
`private-sewr-secret-history` and masked as History. **Not built.** It
would work only while the tool's rollback is pending, since the tool
drops its snapshot when it confirms: a window of minutes during which
the person deploying already has the tool's own diff on screen. It would
also add a second readable copy of the configs' secrets for that window
and a second path to values behind the history group. The better
alternative, if values are wanted: a deploy recorded in History when the
tool confirms (the tool hands sewr a record of what it changed, shown
next to sewr's own applies, lasting, under the same group and masking).

## C. A notice when a restart keeps an unconfirmed apply

### The problem

A reboot, or an rpcd restart or reload, while a sewr apply waits for its
confirm keeps the change, and nothing tells anyone: after a reboot the
sessions, the staged changes and rpcd's record of the apply are gone,
and `pending` just says nothing waits. The common case is a user who
lost access after an apply and power-cycled the router: when they get
back in, the change that locked them out is still there and sewr says
nothing about it.

Decided: sewr doesn't restore anything; it tells the user afterwards.
After a reboot (or an rpcd restart) inside a sewr apply's window, the
next sign-in shows which apply was left unconfirmed, which configs it
changed, and whether they are still as it left them. The History page
can't undo it (the apply wasn't recorded); the user changes the
settings back. The worst outcome of any bug in C is a wrong or missing
notice, and C must never make a real apply or confirm fail, slow down
or lose its reply.

### Cost against benefit

The notice needs one small file on flash per apply, written after rpcd
takes a sewr apply and removed when the apply ends, and a 1 Hz job in
the plugin while it exists, to see LuCI's and plain confirms. That is
the part every earlier design of C shared and every review found a new
way to get wrong; here a mistake costs a wrong or missing notice, so the
design keeps only what makes the notice right in the common cases and
says plainly what it can't know. What it buys: the user who
power-cycled, or whose router crashed, learns that the change survived
and what it was, instead of guessing. What it doesn't: getting them back
in. That stays the job of rpcd's rollback while the router keeps
running, and of another way in (SSH, failsafe) when it doesn't.

### C0 first: guarding rpcd's main loop

Independent of C, and needed today. All of sewr's plugins (`sewr` and
the `sewr-*` objects it loads) run in one ucode VM in rpcd, and several
already run uloop timers through `common.repeat()` (sewr-monitor,
sewr-packages, sewr-backup, sewr-firmware). None sets a handler, so an
exception in a timer callback ends rpcd's main loop: rpcd exits, every
session is gone and rpcd's own rollback of a waiting apply with it.
sewr-packages' 5 s tick has no `try`, so a bug there would do that now.
Some ubus callbacks fall back the same way: a deferred call's data
callback, and its reply callback when the call couldn't be sent (ucode
calls it at once). A deferred call's ordinary reply callback goes to no
handler: ucode drops what it throws, unlogged, and rpcd goes on (tried
in the container).

C0: at the plugin's load, `uloop.guard(handler)` and `ubus.guard(handler)`,
once for the VM. The handler logs inside its own `try` and never throws:
a handler that throws ends rpcd as if there were none. With the guard
alone, a throw in a `repeat()` tick would stop that timer for good (its
tick never returned true): sewr-packages' 5 s tick, say, would no longer
cut a running job's output (sewr-monitor's sampling catches its own). So
`repeat()` catches a tick's throw itself: logged (a line at most every
10 minutes per timer, with a count of those not logged) and the timer
armed again; after 10 throws in a row it stops, logged, until a call
starts it again. The guard stays the last line of defence, for
callbacks outside `repeat()`.

Tried in the container: with a handler set through one `require('uloop')`
handle, a timer made through another handle threw on its second tick;
the handler got it, rpcd kept its pid, the throwing timer stopped and the
other kept ticking (5 ticks). With a handler that itself throws, rpcd
exited. Without a handler, rpcd exited (earlier experiment). The guard
is per VM; each rpcd ucode script outside sewr's VM needs its own.

Test: `packages/sewr/tests/guard.sh`, with a test-only part loaded into
sewr's VM: a `repeat()` tick that throws, one that always throws, a bare
uloop timer and a ubus data callback that throw no longer kill rpcd
(same pid, a waiting apply still waits, the session and the sewr objects
still there); the first timer goes on, the second stops after 10 throws
in a row and gets 10 again when started again, and the log lines are
counted.

### The mechanism, in short

1. When rpcd has taken a sewr apply, the plugin notes the apply's
   identity in the `uci apply` callback, answers the apply, and only then
   writes a marker file `/etc/sewr/unconfirmed/pending.json` (the token,
   the boot id, when, which configs and their digests as applied, the
   identity).
2. While it exists, a 1 Hz timer (`common.repeat()`) queues a job that
   checks whether the apply still waits, comparing with what the plugin
   kept in RAM, and removes the file once it has ended.
3. `sewr confirm` and `sewr rollback` remove it after they've answered.
4. When the plugin loads after a reboot, a marker becomes the notice;
   after an rpcd restart or reload, a marker becomes it only if rpcd's
   snapshot shows the apply was still waiting.
5. Nothing runs before rpcd, nothing at shutdown, no copy of any config,
   no restore.

### What it does in each case

| How the apply ends | The marker | Notice |
|---|---|---|
| `sewr confirm`, `sewr rollback` | removed right after the reply | none |
| LuCI's confirm, a plain `uci confirm`, `uci rollback`, rpcd's timer | removed by the next job: a second or two, more while rpcd is busy | none; a reboot inside that gap gives a wrong one |
| a plain `uci apply` during the window (rpcd quirk) | rpcd's timer still fires at the deadline (it restores nothing, but ends the wait), so the next job removes it then | as for a reboot, while kept |
| rpcd restarted or reloaded while it waits | becomes the notice when the plugin loads, if the snapshot is still the apply's | "rpcd restarted…" |
| rpcd restarted or reloaded after it ended (the gap) | dropped at load: the snapshot is gone or another apply's | none |
| a reboot (orderly or not), a crash, a power loss | kept | "…left unconfirmed…" |

LuCI's own applies and plain `uci apply` with rollback get no marker and
no notice.

### The marker

`/etc/sewr/unconfirmed/` (0700, root's), one file `pending.json` (0600),
written as a temporary file and renamed into place:

| Field | Type | Used by |
|---|---|---|
| `format` | 1 | the load step |
| `token` | 32 hex | the removal (token-checked), History check, the notice's key |
| `boot_id` | UUID string | the load step: reboot or not |
| `applied` | integer, epoch seconds | the notice's time |
| `clock_set` | boolean | whether `applied` means anything |
| `snapshot_ino` | integer | the load step after an rpcd restart |
| `deltas` | `{ NAME: sha256 }` | likewise |
| `configs` | `{ NAME: sha256 }` | the notice: which configs, and whether still as applied |
| `login`, `client` | strings | the notice (login from what `history_prepare` already fetched) |

No config text, no secrets: digests only, as the drift watch already
keeps on flash. About 600 bytes.

**Digests only at write and load.** The only hasher is busybox
`sha256sum`, run synchronously inside rpcd; so it runs once when the
marker is written (after the apply's reply) and once at load, never per
tick. The tick compares against what the plugin keeps in RAM for the
apply: the inode, the delta files' texts and the deadline. A tick only
ever runs in the process that wrote the marker; a new process (after a
restart or reload) handles a marker at load and doesn't watch it.

**Its identity** (the inode with the delta files) is what lets the job
tell "our apply still waits" from "another apply waits now", and what
keeps sewr from writing a marker for an apply that isn't the one it
sent: both would otherwise give wrong notices about the wrong apply. The
inode alone isn't enough off tmpfs (the experiment ran on the
container's overlayfs, where numbers can be reused), so the deltas go
with it.

### Writing it

In `sewr apply`'s job:

1. In the callback of the `uci apply` call (status 0), before anything
   else yields, inside its own `try` (logged; a throw only means no
   marker): `lstat` `snapshot-files/` and `deltas(SNAPSHOT_DELTA)` into
   locals, and check them with `same(…, d)` against the session's delta
   files read before applying. Nothing else here: no hashing, no flash.
2. The apply goes on as now (the slot, the reply).
3. After the reply, as `history_record` runs after confirm's (`done(…,
   after)`), in a `try` that logs: if step 1 held, remove an older
   `pending.json` (its apply has ended: rpcd waits for this one now),
   hash the applied configs and the deltas (`sewr.drift`'s `digests()`),
   write the file, keep the identity in RAM and start the timer. Then
   `fsync` the file and the directory with `common.exec(ubus,
   '/bin/fsync', …)` and no reply, not waited for.

So the apply's reply goes out as fast as now, and nothing in the
marker code can answer it; the next call queued behind the apply (the
client's first `pending`, say) waits for the note to be written (as
built: 3 to 5 ms after the apply, against 0 to 1 ms without the note,
measured in the dev container, not on flash; "As built (C1)"). A write that fails (flash full or read-only) is
logged and leaves no marker.

**An apply whose call timed out** and that `current()` later adopts as
the slot (`carried_out()` already compared its deltas) gets its marker
there, by the same after-step, with the inode read at that moment.
Until then (the next sewr call), a reboot gives no notice.

### The job

The timer is `common.repeat(1000, tick)`. `tick()`, inside its own `try`
that logs (as sewr-monitor's `add_sample` is), only pushes a job onto
the plugin's queue, calls `next()` and returns false; the timer is armed
again when that job finishes, however it finishes (its reply re-arms
while the apply is watched), so there is never more than one job
outstanding and ticks never overlap. The job's work runs as the job's
`run`, which `next()` already runs under `guard()` with the job's own
reply: an exception there answers only the tick's job, never a user's
call. A job that waited QUEUE_MAX unrun is dropped; the timer is armed
again.

Each job decides afresh:

1. `lstat` `snapshot-files/` (a), the probe (deferred), `lstat` again
   (b), and `deltas(SNAPSHOT_DELTA)`. Status 5 means nothing waits, 6
   means an apply waits, anything else is no answer.
2. 5: the apply has ended; remove the marker. 6 with a and b the kept
   inode and the delta texts the kept ones: it still waits; nothing. 6
   with another inode or other deltas: another apply waits, ours has
   ended; remove. 6 with the directory gone (ours confirmed between the
   probe and an `lstat`), or no answer: nothing this tick.
3. Past the kept deadline + 35 s: the apply has ended (rpcd's timer
   fired at the deadline); remove the marker and stop, whatever the
   answer.

Removing is `unlink` of `pending.json` if it still has the token (ENOENT
is success), then an `fsync` of the directory through `common.exec` with
no reply, not waited for. **The watch stops once the apply is known to
have ended, at the deadline + 35 s at the latest (the marker removed
then too), whether the unlink worked or not:** a failed unlink (flash gone read-only) is logged, and nothing
probes at 1 Hz for ever (a probe with nothing waiting removes and remakes
rpcd's snapshot directories).

### Confirm and rollback through sewr

After `sewr confirm` or `sewr rollback` has answered OK (the after-step,
in a `try` that logs): if the watched token is this one, stop the watch
and remove the marker as above. Nothing before the rpcd call, so neither
gets slower and neither can fail because of the marker; one that times
out or fails leaves the marker to the job. A reboot between the unlink
and its reaching flash gives a wrong notice.

### When the plugin loads

At rpcd's start, restart or reload, the whole step in a `try` that logs
(an exception at a script's top level makes rpcd skip the script, which
would take every sewr object with it):

- `pending.json` unreadable, unparsable (empty or cut short by a power
  loss), or of another `format`: removed, logged, no notice.
- Of another boot: the router went down while sewr last saw the apply
  waiting. If its token is in History, sewr confirmed it and only the
  unlink was lost: dropped, logged (cheap, and rarely catches anything).
  Otherwise it becomes the notice, `cause: 'reboot'`.
- Of this boot: rpcd restarted or reloaded. rpcd's start and its SIGHUP
  re-exec never touch `snapshot-files/` or `snapshot-delta/`, and the
  plugins load before rpcd's loop runs, so the snapshot is as rpcd left
  it. Still the marked inode and delta digests: the apply was waiting
  when rpcd went, and nothing rolls it back now; the notice, `cause:
  'rpcd_restart'`. Missing or different: it had ended; dropped, no
  notice. (This matters: package installs reload rpcd.)

The notice is the marker renamed to `/etc/sewr/unconfirmed/notice.json`
with `cause` and `changed` (the configs whose digest now differs from
the marked one, or that are gone) added. It replaces an older notice and
stays until a newer one replaces it or it is 30 days old (by its mtime,
when the clock is set); an apply doesn't remove it. No separate load
script and nothing at START=09: nothing has to happen before rpcd,
because nothing is restored.

### The notice

`sewr notices` gains the part `unconfirmed_apply`, for a session granted
`sewr pending` (`NOTICE_GRANTS` entry `['unconfirmed_apply', 'sewr',
'pending']`). `sewr pending` is granted by `sewr-settings`' read and by
the read groups of the app packages (ddns, nlbwmon, vnstat2, pbr,
speedtest-monitor): their logins see the part too, which is intended,
since they apply through sewr as well. The config names it shows are no
more than `sewr drift` shows to the base `sewr` group.

```jsonc
"unconfirmed_apply": {
  "description": "A sewr apply that a reboot or an rpcd restart left unconfirmed, its changes kept. null: none (or older than 30 days).",
  "anyOf": [ { "type": "null" }, {
    "type": "object", "additionalProperties": false,
    "required": ["token", "cause", "configs", "changed"],
    "properties": {
      "token":   { "$ref": "#/$defs/token", "description": "The apply's; dead by now (nothing can confirm it), for the dismissal key." },
      "cause":   { "enum": ["reboot", "rpcd_restart"] },
      "applied_age": { "type": "integer", "minimum": 0, "description": "Seconds since the apply, when the clock was set then and is now." },
      "configs": { "$ref": "#/$defs/config_names" },
      "changed": { "$ref": "#/$defs/config_names", "description": "Of configs, those not as applied when the notice was made." },
      "login":   { "type": "string", "description": "Only for a session granted sewr history." },
      "client":  { "type": "string", "description": "Likewise." }
    } } ] }
```

The token goes to anyone granted `pending`, where `pending` itself shows
a live token only to callers who may confirm: this one is dead (rpcd no
longer waits for it), so it grants nothing. Who applied is History's
information, so `login` and `client` are added only for a session
granted `sewr history` (`private-sewr-secret-history` read, a second
access check).

`sewr notices` also gains `boot_id` at its top level, and `sewr apply`'s
reply `boot_id` (null when `/proc/sys/kernel/random/boot_id` can't be
read), so a client that applied can say "the router restarted" when it
comes back. No `uptime`: nothing needs it.

The clients show it as a warn notice, dismissed per login as
docs/notifications.md describes, with the key `unconfirmed:<token>`:

- reboot: "The router restarted while an apply made with sewr (network,
  firewall, 14:02) was waiting for its confirm. Its changes were kept:
  check them, and change them back if they're wrong. If it was confirmed
  in LuCI or another tool in the last seconds before, ignore this."
  When `changed` isn't empty: "…firewall has changed since." When the
  time isn't known: no time.
- rpcd_restart: "rpcd restarted while an apply made with sewr (network)
  was waiting for its confirm. Nothing rolls it back now: its changes
  stay. Check them…" (no hedge: the snapshot showed it still waiting).

The apply bar and the Reboot question say the truth: the bar, "If the
router restarts before you confirm, these changes are kept."; Reboot,
while an apply waits, "The waiting apply's changes will be kept: confirm
or undo it first."

known-issues.md's first "Applying changes" bullet keeps its first
sentences and gains: "sewr tells you at the next sign-in (an apply left
unconfirmed by a restart), but doesn't undo it." procedures.md's "rpcd
restarts" bullet says the same.

### What remains of the earlier pieces

| Piece | Now |
|---|---|
| A copy of rpcd's snapshot on flash | Gone. With it: secrets on flash, most of the flash writes, the free-space check, every restore step. |
| The marker | One ~600-byte file, written once and removed once per apply, both after the reply. |
| fsyncs | Two, through `common.exec` with no reply, never waited for. |
| The timer, the queue, the guard, dynamic uloop | Kept, on `common.repeat()`; the guard is C0. |
| The identity (inode and deltas) | Kept: RAM for the tick, digests in the marker for the load step. |
| A shell step at START=09, the shutdown `settle` step, the separate load script | Gone. |
| The sysupgrade hook | Kept, two lines, low urgency: a marker carried by a backup gives a wrong notice. |
| `sewr-backup` | Restore clears the whole `/etc/sewr/unconfirmed/` after extracting; reset needs nothing. |
| The clock veto, `ended` file, boot flag, `failed/` | Gone. History is checked once, at load. |

### What remains

**A wrong notice:**

- a LuCI or plain confirm, `uci rollback` or rpcd's timer, then within a
  second or two (more while rpcd is busy) a reboot or power loss; the
  notice says so;
- a power loss before the unlink of a `sewr confirm` or `sewr rollback`
  reached flash;
- rpcd stopped, or dead after procd's respawn limit, with a marker:
  nothing ends it, and a later reboot gives a notice for an apply that
  may have been confirmed meanwhile;
- LuCI's settings restore (`sysupgrade -r`) of an archive made without
  the hook bringing a marker back.

**A missing notice:**

- the marker couldn't be written (flash full or read-only, no uloop
  module), or the power went in the milliseconds before its fsync;
- an apply whose call timed out, until the next sewr call adopts it;
- the session staged more between the plugin reading its deltas and rpcd
  applying them, so step 1's comparison refuses sewr's own apply;
- rpcd's quirk (a plain `uci apply`) between rpcd's commit and step 1;
- rpcd reloaded between taking the apply and the marker being written;
- a firmware upgrade during the window: the hook leaves the marker out,
  the change is kept;
- LuCI's own applies.

**Neither:** an edit back to exactly the applied value reads as
unchanged.

### What sewr answers

- `sewr apply`: `boot_id` added.
- `sewr notices`: `boot_id` and the part `unconfirmed_apply`.
- No new method, no new ACL group, no new state in `pending`.
- Files: `/etc/sewr/unconfirmed/` joins sewr's on-router interface
  (docs/versioning.md).
- Docs to update with C1: api/ubus/sewr.json, procedures.md,
  known-issues.md, docs/notifications.md ("What the router is asked",
  its table), and the `sewr` ACL group's description string (which lists
  what `sewr notices` holds).

### As built (C1)

Where C1 differs from the text above, or settles what it left open
(each the reading that does less, or that keeps a fault away from a
call's reply):

- **Only rpcd's own copy of the plugin notes an apply or runs the load
  step** (`IN_RPCD`: the process is `rpcd`; otherwise it says so in the
  log once, at load). A copy a test or a tool runs outside rpcd (the
  tests' harness does, with applies of its own) holds no apply of rpcd's
  and would misjudge a note at its load.
- **After the reply**: `serial()` hands each call's body its own `later`,
  whose steps run, each in a `try` that logs, once that call has
  answered and before the next one starts (nothing once it has
  answered), rather than `done(…, after)`: apply's note, the note of an
  adopted apply (adopted inside `current()`, whose caller answers later),
  the removal after `confirm` and `rollback`, and the removal for a slot
  or an apply in progress `current()` records as ended. The reply goes
  first, but the next call waits for these: in the dev container a
  `pending` queued behind an apply answered 3 to 5 ms after the apply,
  against 0 to 1 ms without the note (15 runs each; the container's
  overlayfs, not flash: JFFS2 or UBIFS may take longer).
- **Confirm and rollback** stop the watch if it's this token's, and
  remove the note if the note has this token, watched or not (a note an
  earlier rpcd process wrote, say); also when they answer `{ ended }` for
  the token (it ended before).
- **Past the deadline + 35 s the apply has ended** (rpcd's own timer, in
  this process, fired at the deadline), so the note goes then, seen by
  the tick or by the job. A watch that stops early (3 of its jobs in a
  row threw, each logged by `guard()`, or `tick()` itself threw) leaves a
  one-shot timer at that time whose callback removes the note itself
  (token-checked), as the tick does past the deadline: not through a
  job, which the queue drops unrun after QUEUE_MAX behind a long call.
  The timer cancels itself as it fires, so ucode frees it. Without
  that, a note outliving its apply turned a planned reboot weeks later
  into "changes were kept".
- **No note** without the uloop module (nothing would remove it), when
  the boot id can't be read, or when the configs can't be hashed. An
  adopted apply's note has no `login` or `client`, and its watch runs
  QUEUE_MAX + SUBCALL_TIMEOUT longer (rpcd's timer counts from when it
  got the apply).
- **The note's `configs`** map a config that couldn't be hashed (or
  wasn't there) to null; such a config is never in `changed`. When the
  configs can't be hashed at load, `changed` is empty (logged).
- **At load**, an unreadable boot id drops the note; a notice that can't
  be written is logged and the note goes all the same. The 30 days count
  from the notice's mtime and from the apply's time, each only while the
  clock (and that time) is past 2020.
- **The fsync** of the note and of its removal is as designed: busybox's
  `/bin/fsync` through `common.exec` (`file exec`), no reply, not waited
  for; 4 to 7 ms for the file and its directory, `file exec` included,
  measured in the dev container (not on flash). A `/bin/fsync` that
  isn't there (file exec answers NOT_FOUND) is logged once per load. Its child ending once uncovered a bug of main's in
  `sewr.drift`: rpcd's uloop installs its SIGCHLD handler without
  SA_RESTART, so any child of rpcd's ending while `sha256sum` hashes
  interrupts the pipe read, ucode's `read('all')` returns what it had,
  `sha256sum` still exits 0, and `digests()` dropped the lost configs as
  unreadable. `digests()` now hashes in-process with ucode's digest
  module where the router has it, and otherwise reads `sha256sum` again
  when fewer lines than files come back (3 times; still short with exit
  0, it fails instead of answering).
- **`applied_age` after a reboot** is left out while the apply is
  younger than this boot (`now - applied` less than the uptime), which a
  true clock never gives for an apply of another boot. Most routers have
  no RTC: at boot the clock is set from the newest file under /etc,
  about when the note was written, so before NTP syncs the age would be
  about the uptime and a client would show the boot as the apply's time.
  Once NTP has set the clock the age is there; a client works the time
  out again when it first comes or moves by more than about 2 minutes
  (As built (C2)).
- **`boot_id`** is optional in apply's reply and in notices' (a sewr from
  before it leaves it out); this sewr always sends it, null when
  unreadable.
- **What a user sees**: the router reports the notice from this release
  (`sewr notices`); the clients show it from their next release, so
  known-issues.md says so rather than "sewr tells you at the next
  sign-in".
- **The sysupgrade hook** is `/lib/upgrade/sewr.sh`; `sewr-backup restore`
  clears `/etc/sewr/unconfirmed` once `sysupgrade -r` has run, whether
  it succeeded, failed part-way or outlasted the call to file exec
  (rpcd still runs it), before the reboot; not when it never ran.

### Tests (dev container)

`packages/sewr/tests/unconfirmed.sh` over `/ubus` and `ROUTER_SH`, the
throwing cases with test copies of the plugin:

- the marker: written after `sewr apply`'s reply (fields, modes); none
  when a plain `uci apply` removed the snapshot first, or a LuCI-style
  confirm and a new apply come between rpcd's commit and the callback (a
  pause there); none, logged, when the directory can't be written; none
  with uloop hidden (logged, everything else working); one for an apply
  whose call timed out, once adopted; a note of such an apply that
  ended before the next call (nothing waits, or another apply does)
  goes at that call.
- each ending removes it: `sewr confirm`, `sewr rollback`, a plain `uci
  confirm`, `uci rollback`, the timer (`--slow`), another apply after a
  confirm, rpcd's quirk (removed at the deadline).
- the unlink fails (a read-only directory): logged, and the timer stops.
- after each tick outcome (5, 6 same, 6 other, no answer, a throw), a
  `sewr confirm` answers at once.
- **the timer's callback throws while a user's apply is mid-job:** that
  apply's reply and the queue's order unchanged.
- **the marker code throws:** `apply` still replies `{ token, remaining,
  holdoff }` and `confirm` works.
- a tick interleaved with the next apply: the new marker stays and is
  watched.
- load: a marker of another boot (a fixture) becomes `notice.json`,
  `cause: 'reboot'`, the right `changed`; one whose token is in History
  is dropped; an empty, truncated, wrong-format or unreadable marker is
  removed with no notice, and every sewr object still registers; a
  reload with the apply still waiting gives `rpcd_restart`; a reload
  after a LuCI-style confirm in the gap gives none; a notice older than
  30 days is null.
- `notices`: the part for a `sewr-settings` reader without `login`; with
  it for the `secrets` login; for a login with only an app package's
  read group; absent for `noaccess`.
- the sysupgrade hook with `sysupgrade -b`; `sewr-backup restore` of an
  archive carrying `/etc/sewr/unconfirmed/`.
- `contract.sh` validates the new fields; the existing apply, queue and
  history tests pass unchanged.

A real power cut needs a test router; in the container, `kill -9` of
rpcd after an apply and a stand-in boot id show the load step.

### As built (C2)

The clients (core's `unconfirmed.ts`, raised by `RouterNotices` from each
`sewr notices` reply; the web and the terminal draw it as any notice).
Where C2 reads the text above, each the reading that claims less:

- **The words.** reboot: "The router restarted while an apply made with
  sewr (network, firewall, 14:02) was waiting for its confirm. Its
  changes were kept." as the notice's title (the line), then as its
  detail "Check them, and change them back if they're wrong. firewall
  has changed since. It was made by root with the web page. If it was
  confirmed or undone in the last seconds before the restart (in sewr,
  LuCI or another tool, or by its own countdown running out), ignore
  this." rpcd_restart: "rpcd restarted
  while an apply made with sewr (network) was waiting for its confirm.
  Nothing rolls it back now: its changes stay." then "Check them, and
  change them back if they're wrong." with the changed and who
  sentences, no hedge. The hedge says "confirmed or undone" and names
  sewr too, so it holds for LuCI's or a plain confirm, `uci rollback`,
  and sewr's own confirm or rollback followed by a power loss (As built
  (C1)); it names rpcd's timer too ("its own countdown running out"),
  the likeliest of them: a user told the old settings come back after
  the countdown waits about that long, then power-cycles, and the
  restart can land in the second or two before the note is removed.
- **Configs**: in the router's order, four at most (three and "N more
  configs"); none the client can read, no parentheses for them, and the
  detail says "Check the router's settings, and change back what's
  wrong." instead of "Check them…". The
  changed ones likewise ("a and b have changed since"), only those also
  in `configs`.
- **The time**: this client's clock less `applied_age`, as the outside
  rollbacks' line shows a clock time: the time of day, with the day
  (`formatWhen`) when it wasn't today. No `applied_age`, no time. It's
  worked out when the first `applied_age` of the token comes (after a
  reboot the router sends none until NTP has set its clock: As built
  (C1)) and again when a reply's estimate is more than 120 s from it
  (the clock corrected); a reply off by less (its rounding, its time on
  the way) never changes the words, which would make the notice new and
  say it again. At midnight the words gain the day; the notice stays the same
  one (`sameAs`: the token, the cause and the time worked out), so it
  isn't new and isn't said again.
- **Who**: "It was made by LOGIN with CLIENT." in the detail, the client
  named as History names it (web: "the web page", terminal: "the
  terminal", else as sent); either alone said alone; neither, nothing.
- **The router's text, checked again**: the token 32 hex and a cause
  the client knows, else no notice; configs and changed by the config
  name pattern, deduplicated, at most 64; the login plain text by
  `shownLine` (no control, C1, bidirectional or invisible characters,
  one line), without a tab, the line and paragraph separators or the
  zero-width joiners, at most 64 bytes of UTF-8; the client by apply's
  pattern (`^[a-z][a-z0-9-]{0,31}$`). One that fails is left out, never
  shown. The web draws it as text (Preact), the terminal as Ink text.
- **The notice**: id and kind `unconfirmed`, warn, until dismissed with
  the key `unconfirmed:<token>` (the login's dismissals, on the router);
  raised while the part is there, cleared once it's null or one the
  client can't read. No action: the apply isn't in History, and the
  configs' pages differ. Not in `NOTICE_KINDS`: it can be dismissed, not
  turned off. Its place is any warning's (after the bad ones, by when
  each was raised).
- **The bar**: "If the router restarts before you confirm, these
  changes are kept." on this session's own apply while the user is asked
  (the terminal's question, the web's Keep), "…before this page confirms
  / before sewr confirms" where the client confirms by itself; as a
  quieter aside after the countdown's sentence. It isn't in what the
  live region says (an `unsaid` aside), which says the bar again at each
  step of the countdown; the terminal leaves it out first where the
  bar's message (with what stopped working, when that's a warning) has
  more rows than the bar may take, before the other asides. Another session's
  apply, the offer to keep one, and signing out or quitting (the timer
  does run then) say nothing of a restart.
- **The Reboot question**, while an apply is under way, in place of
  "after the restart nothing undoes it, so its changes stay.": this
  session's waiting apply, "The waiting apply's changes will be kept:
  confirm or undo it first."; another session's (this one has no Undo
  for it), "…will be kept: wait for it to be confirmed or undone
  first."; one still being applied, "The changes being applied will be
  kept: let the apply finish, then confirm or undo it first."
- **Other words that implied a restart undoes it**, corrected: the bar
  past the deadline without an answer ("…so it puts the old settings
  back, unless it restarted meanwhile: then the applied changes stay."),
  the sign-in after a session ended during an apply ("…unless it's
  confirmed in time (if the router or rpcd restarted meanwhile, the
  applied changes stay instead)."), and the terminal's note after signing
  in again (the same parenthesis), which is raised only once the first
  `pending` after signing in shows the old session's apply still
  waiting: a new session id comes almost only after a reboot or an rpcd
  restart, which ended the apply and kept its changes, the case the
  unconfirmed notice says. Left as they are: killing rpcd on
  Processes (already says it loses the apply's rollback), the apply
  notes (about losing the connection). rpcd's reload and restart on
  Startup, which end the rollback too, now add the Reboot question's
  sentence while an apply is under way.
- **"The router restarted" from `boot_id`: not built.** The text names
  it (`boot_id` "so a client that applied can say 'the router
  restarted'", and C2's entry in "Order of work") without saying where
  or in what words or what the client then does. rpcd's sessions don't
  survive a reboot or an rpcd restart, so the client that applied is
  signed out by either, and the notice at its next sign-in says it; the
  session's end now says a restart keeps the changes. The clients don't
  read `boot_id`.
- **Versions.** A sewr 0.1.5 without C1 was already published, so C1
  could not ship under that version: apk wouldn't upgrade routers that
  have it. The release that carries this is sewr 0.1.6, and sewr-web
  0.2.0 with `SEWR_DEPENDS:=sewr (>=0.1.6)`. The terminal's floor is read
  from that `SEWR_DEPENDS` (`ui/tui/sewr-floor.ts`), so a terminal built
  from it tells a router with 0.1.5 that its sewr is "older than this
  terminal needs". A sewr without the part shows no notice and is asked
  nothing more.
- **The first load**: the bar's and the Reboot question's words only
  (`unconfirmed.ts` is in the session-job chunk): 136,277 to 136,606
  bytes as the guard measures it, then 136,775 with the review's fixes
  (the live region's burst, `sameAs`), the budget (138,000) unchanged.

Tests: `core/test/unconfirmed.test.ts` (parse, hostile names, the words
for both causes with and without `changed`, `applied_age`, `login`,
`client`, the day, dismissal per token and a new token shown, its place
among warnings, the requests: only `sewr notices`, as many with the part
as without, and an older router), `core/test/views.test.ts` and
`system.test.ts` (the bar, its live region, the session's end, the
Reboot question), `tui/test/unconfirmed.test.tsx` (the row and the list,
d, hostile names never reaching the terminal, an older router asked the
same), `tui/test/tui.test.tsx`; in the dev container `pnpm
e2e:unconfirmed` (signed in first: the alert says the root password's
notice, the most urgent; then a note of another boot and an rpcd
reload, as `unconfirmed.sh` does; the notice's words once the page's
next `sewr notices` brings it, said exactly once by the status region
and not again over 70 s in which `sewr notices` was asked at least
once, dismissed into root's preferences; the Reboot question while another session's apply
waits; the bar's words while this page's apply waits, then Undo now),
the router put back on every exit.

## Not built: restoring at boot

Three rounds of design tried to undo, at the next boot, a sewr apply
that a reboot cut off: copy rpcd's snapshot to flash, end the copy when
the apply ends, restore early at boot. Each review found a new way for
the copy to outlive a confirmed apply (a hand-off between processes, an
ending interleaving with the next apply, a busy rpcd at shutdown, an
exception in the watcher), and with a restore every remaining one is a
wrong restore of confirmed config on a router, with no one there. rpcd's
own rollback isn't crash-safe either (it writes configs in place,
unsynced, one after another), so a restore would also have to finish
half-done rollbacks. The owner decided against it. What a future attempt
would have to solve:

- ending the marker durably and at once after every kind of confirm,
  LuCI's and plain `uci confirm` included, which rpcd doesn't announce;
- an orderly shutdown's settle step within procd's unknown time budget,
  and power cuts at every step;
- telling, at boot and without a trusted clock, a marker of the last
  window from one that outlived it;
- rpcd's partial rollbacks, the plain-`uci apply` quirk, a full JFFS2
  overlay, settings archives and restores carrying the copy;
- secrets in the flash copy.

The facts learned for it are under "What was read, and what was tried".

## Order of work

sewr is 0.1.5. While it's 0.x, additions are patch releases; every step
below only adds (C changes no reply's meaning and no config), so each is
a patch. sewr's steps are released before the sewr-web steps that use
them, which raise `SEWR_DEPENDS`.

1. **A1, router side** (sewr, patch). `sewr.external` (reading, checks,
   blocking rule); `pending.external`, `notices.external`; `apply` and
   `drift_seen`'s refusal; the lock and `busy` `what: 'external'`; the
   helper; `api/ubus/sewr.json`, api/README.md, procedures.md ("Outside
   rollbacks"), docs/api.md (the contract for tool authors);
   `tests/external.sh`.
2. **A2, clients** (sewr-web, patch). The bar, the notice line, the
   blocked Apply.
3. **C0, the guard** (sewr, patch). `uloop.guard()` and `ubus.guard()`
   with a handler that never throws, set once per VM (at the plugin's
   load, and by `repeat()` and `plugin()`), and `repeat()` catching a
   tick's throw itself (logged, the timer goes on; stopped after 10 in a
   row); it protects rpcd from the existing `repeat()` timers today,
   whatever becomes of C. Test: `packages/sewr/tests/guard.sh`.
4. **C1, router side** (sewr, patch). The identity in `apply`'s
   callback, the marker after the reply (and on adoption), its removal
   after `confirm` and `rollback`, the timer's job on `common.repeat()`,
   the load step and `notice.json`, `notices.unconfirmed_apply` and
   `boot_id`, the sysupgrade hook, `sewr-backup restore`'s clearing;
   the docs listed under "What sewr answers"; `tests/unconfirmed.sh`.
   One reviewable step; if it must be split, the sysupgrade hook and the
   `sewr-backup` change go second.
5. **C2, clients** (sewr-web, patch, raising `SEWR_DEPENDS` to C1's
   sewr). The notice, "the router restarted", the bar's and the Reboot
   question's wording.

A and C don't depend on each other; A is smaller and carries no risk to
configs, so it goes first.

## Open questions

With nothing restored, the hardware questions of the restoring design
(procd's shutdown order and time budget, early boot, fsync timing as a
safety margin, a full JFFS2) no longer bear on C. What remains:

1. **`sysupgrade -c` and `-o`.** That the hook keeps the marker out of
   their archives as it does for `-b`. Settle: a test router with an
   overlay. Low stakes: a wrong notice.
2. **How often the notice is wrong.** How often a LuCI or plain confirm
   comes within a second or two of a reboot in practice, which decides
   whether the reboot notice's hedge is needed. (After an rpcd restart
   the snapshot settles it.) Settle: logs from test routers once C1 runs.
3. **procd's respawn limit for rpcd** (a residual): after how many
   crashes a router's procd stops restarting rpcd. Settle: procd's
   source. C0 makes crashes from sewr's timers unlikely.

## Decisions

- **Build A, including the apply refusal and the helper.** It closes the
  gap where sewr applies on top of a deploy's rollback, carries no risk
  to configs, and a tool needs a line per step. Any apply is refused
  (the tool may restore more than configs); a file 10 minutes past its
  own `latest` stops blocking, so a dead tool can't hold sewr for good.
- **Don't build B.** It works only during the tool's window, when its own
  diff is on screen, and adds a second copy of secrets. A deploy recorded
  in History when the tool confirms is the better build, if values are
  wanted.
- **C is a notice only** (the owner's decision): sewr never restores at
  boot; after a reboot or an rpcd restart inside a sewr apply's window
  it tells the next user that the apply's changes were kept. A bug then
  costs a wrong or missing notice, never config. Restoring was designed
  three times and dropped ("Not built: restoring at boot").
- **No resident process, nothing before rpcd, nothing at shutdown.** The
  marker is written after the apply's reply, ended by a job the timer
  queues in the plugin's queue, and turned into the notice when the
  plugin loads (after an rpcd restart only if rpcd's snapshot shows the
  apply still waiting).
- **C never touches a real call's reply.** The identity is read in a
  `try`; hashing, flash writes and removals run after the reply; the
  timer's callback only queues a job; fsyncs go through `common.exec`
  with no reply.
- **The guard first (C0),** because the existing timers can kill rpcd
  today.
- **The marker's ending isn't waited for on flash.** Losing it costs a
  wrong notice, which the reboot notice's wording admits.
- **An apply adopted after a timed-out call gets a marker too,** so the
  apply most likely to be stuck isn't the one without a notice.
- **notice.json lasts until replaced or 30 days old;** dismissal is per
  login, as other notices.
- **LuCI's own applies stay uncovered.**
