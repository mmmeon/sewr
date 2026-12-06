# Procedures that span calls

What a client has to get right across several calls. Line references are
to `packages/sewr/root/usr/share/` (`rpcd/ucode/sewr` is the `sewr` object;
`sewr/rpcd/sewr-*` the others; `ucode/sewr/*.uc` the shared modules). rpcd
answers any request itself with TIMEOUT 30 s after it arrived (`rpcd -t`,
OpenWrt's default); every timing below stays inside that.

## Apply

Staging is OpenWrt's: `uci set`/`add`/`delete`/`order`/`revert` on the
caller's session (group `sewr-settings`). Staged changes belong to the
session and are lost when it ends. There's no plain `uci apply`, `confirm`
or `commit` in any sewr group: applying goes through `sewr`.

1. `sewr apply { timeout }` → `{ token, remaining, holdoff, boot_id }`. `timeout` is
   30–600 s, absent is 90; another value (0 included) is INVALID_ARGUMENT,
   never changed. NO_DATA: nothing staged; `{ refused: 'pending' }`: an
   apply already waits (anyone's).
2. Wait `holdoff` seconds (HOLDOFF = 4, `:65`): services reload first, so a
   confirm that arrives after it proves the router still answers with the
   new settings. A confirm within it answers `{ refused: 'holdoff', wait }`.
3. `sewr confirm { token }` → `{ confirmed: true }`. Before `remaining` runs
   out, or rpcd restores the old configuration (rollback) and the changes
   are staged again.
4. Or `sewr rollback { token }` → `{ ended: 'rolled-back' }`: only the
   applying session may undo (`{ refused: 'not_own' }` for others). A token
   other than the waiting apply's: `{ refused: 'pending' }`.

Then and at any time, `sewr pending` says what waits: `own`, `remaining`,
`holdoff`, `token` (only to sessions whose ACL grants `sewr confirm`), or
`foreign` (a plain `uci apply` nobody here can confirm), or, with nothing
waiting, `last: { result, own, age }`. A token whose apply has ended gets
`{ ended: RESULT }` from confirm and rollback (the last ENDED_KEEP = 16 are
remembered, `:68`).

- **One at a time.** Calls of this object run in order through a queue; a
  call that waited QUEUE_MAX = 25 s unrun answers busy, `{ refused: 'busy',
  what: 'queue' }`: nothing was done. Calls to rpcd's own objects give up
  after SUBCALL_TIMEOUT = 10 s.
- **TIMEOUT from apply, confirm or rollback doesn't mean nothing
  happened** (uncertain, api/README.md, Errors): rpcd may still carry the
  call out. Ask `pending` (or confirm again) before assuming either way.
  The next call reconciles an apply whose call timed out.
- **Other sessions.** Another session's apply shows in `pending` with its
  countdown. Any session granted `sewr confirm` may confirm it (as LuCI
  does); only its own session may roll it back. rpcd's login returns the
  applying session to the same user signing in during an apply.
- **LuCI.** The pending apply lives in LuCI's slot (the anonymous session's
  `rollback` value), so LuCI confirms sewr's applies and sewr shows LuCI's.
  LuCI's rollback is `luci.apply.rollback`, 90 s by default (`:182-185`).
- **Outside rollbacks.** While an outside tool's rollback blocks (its
  file in `/var/run/sewr/external`, below), apply answers `{ refused:
  'pending', external: TOOL }`, and `{ refused: 'busy', what: 'external'
  }` while a tool arms one. `pending` lists them in `external` in every
  variant (Outside rollbacks, below).
- **rpcd restarts** drop rpcd's rollback timer: the applied changes stay,
  and `pending` reports the apply as ended. So does a reboot while an
  apply waits. sewr tells you at the next sign-in (an apply left
  unconfirmed by a restart), but doesn't undo it: below.
- **Left unconfirmed by a restart.** Once rpcd has taken a sewr apply,
  and after apply's reply, the plugin writes a note of it,
  `/etc/sewr/unconfirmed/pending.json` (0600 in a 0700 directory: the
  token, the boot id, when, rpcd's snapshot directory's inode and its
  delta files' digests, each config's digest as applied, the login and
  client; no config text). `sewr confirm` and `rollback` remove it once
  answered; a 1 s timer in the plugin removes it once the apply has
  ended otherwise (LuCI's confirm, a plain `uci confirm` or `rollback`,
  rpcd's timer: a second or two later, more while rpcd is busy), and
  at the latest at the deadline plus 35 s. Its writing and removal are
  fsynced through rpcd's `file exec`, not waited for. When the plugin loads, a note of
  another boot (not in the history), or of this boot while rpcd's
  snapshot is still the apply's, becomes `notice.json` and `sewr
  notices`' `unconfirmed_apply` (`cause` `reboot` or `rpcd_restart`;
  `changed`: configs not as applied by then), kept until a newer one or
  30 days (from the notice, or from the apply). Its `applied_age` is
  there only while the clock is set, and for a `reboot` only once the
  apply is older than this boot: most routers have no RTC, and until NTP
  syncs the clock starts from the newest file under /etc (about when the
  note was written), so the age would be about the uptime. A wrong `reboot` notice
  comes from a reboot within that second or two after LuCI's or a plain
  confirm, or a power loss after `sewr confirm` or `rollback` before the
  note's removal reached flash (the fsync took 4 to 7 ms through
  `file exec` measured in the dev container, not on flash); LuCI's own applies get none, nor
  an apply whose call timed out until the next sewr call takes it in
  (docs/external-tools.md, C, "What remains"). `apply` and `notices` carry
  `boot_id`: another one means the router restarted. The directory stays
  out of backups and kept settings (`/lib/upgrade/sewr.sh`), and
  `sewr-backup restore` clears it.
- **Two clients of one login** share the session and its staged changes;
  nothing on the router stops them editing at once.
- **Before applying**, `sewr committed { configs }` gives configs as
  committed (`/etc/config`, or the runtime overlay `/var/run/uci/NAME`
  where there is one, as `uci get` reads it; read from a copy under a name
  no change file has, so neither a session's staged changes nor the uci
  command line's in `/tmp/.uci` are on it), to compare with `uci get`'s
  staged view. A config the session may not read is left out; one that
  couldn't be read has `{ error, detail }` in its place, and when none
  can be read the call answers UNKNOWN_ERROR (both logged).

## History

`sewr history` (group `private-sewr-secret-history`, read) lists the
applies made with `sewr apply` and confirmed with `sewr confirm`, newest
first: `time` (confirmed, the router's clock), `login` (the applying
session's username), `client` (what apply's `client` said: `web`,
`terminal`) and `changes`, each section's options as `[ old, new ]`
(null: not there), secrets included.

- **What's recorded.** `apply` reads, before rpcd commits, each staged
  config as committed and as its apply will commit it, both from one read
  of the config file (the runtime overlay where there is one) and the
  session's delta file, with a uci cursor of its own; and the login. It
  keeps that in RAM (`/var/run/rpcd/sewr-history`, only root's) under the
  apply's token, with the config files' and the delta files' texts it
  read, and drops it once the apply has ended unrecorded (rolled back,
  timed out, ended outside sewr, rpcd waiting for nothing or for another
  apply). Only when this plugin's own `uci confirm` of that apply
  succeeds is the record written, and only if rpcd's copies of what it
  applied, read just before the confirm, compared with those texts, are
  the same: the delta files it applied (`/var/run/rpcd/snapshot-delta/`;
  else the session staged more while the apply was being read, which the
  record would lack) and the config files it applied them onto, which it
  rolls back to (`/var/run/rpcd/snapshot-files/`; else something else
  committed the config in between, and the record's old values, and an
  undo of it, would be wrong). A config that, once confirmed, isn't
  exactly the staged view (committed by something else while the apply
  waited) leaves it unrecorded too, as does a config with uncommitted
  changes of the uci command line (`/tmp/.uci/NAME`, which any uci cursor
  applies and rpcd's apply doesn't), or with a runtime overlay
  (`/var/run/uci/NAME`: rpcd snapshots `/etc/config`'s file, which isn't
  what's read). An apply rolled back, timed out,
  confirmed by LuCI or a plain `uci confirm`, or whose confirm timed out
  and was carried out later, isn't recorded; nor one made otherwise than
  through `sewr apply`. A failure (flash full or read-only, a config that
  couldn't be read) is logged and leaves that apply unrecorded: apply and
  confirm answer as they would without it, and the record is written
  after confirm has answered.
- **Where.** `/etc/sewr/history/NNNNNNNN-TOKEN.json` (only root's), one
  file per apply, written once through a temporary file renamed into
  place; the oldest go while there are more than 20 or they hold more
  than 64 KiB (`keep`; the newest stays); at most 20 are listed. A record
  over 16 KiB, or of an apply that changed more than 16 configs or whose
  state kept in RAM until the confirm (its configs and texts as JSON)
  would take more than 256 KiB, keeps who, when and the configs
  (`too_big`), not the changes. A file that can't be
  parsed lists as `{ id, error: 'unreadable' }`. sewr lists the
  directory in no keep list, so a firmware upgrade and sewr's backups
  (`sysupgrade -b`) leave it out; but a sysupgrade or backup with `-c`
  or `-o`, or `/etc/sewr` in `/etc/sysupgrade.conf`, carries it, and with
  it the values the applies changed, secrets included.
- **Section names.** An anonymous section is named by libuci from its
  place among the config's sections and its type (`cfgNNHHHH`), not its
  options: a section added or removed before it renames it. A record
  names each section as the committed config does once confirmed, matched
  by place against the staged view, and only if the committed config is
  then exactly the staged one; otherwise the apply isn't recorded
  (`section` null is left for a record that has it). An anonymous
  section the apply changed also has `after`, every option it had then.
- **Undo** is the client's: it stages the reverse as ordinary `uci`
  calls (so `sewr-settings` write, the checks before applying and the
  rollback apply as to any change) and refuses unless every change can be
  reversed exactly: no removed, retyped or moved section, no section of
  unknown name, and each section still as the apply left it (the options
  it set, and for an anonymous one all its options, by the same name and
  no other section like it). sewr's clients do that on the History page,
  then read back what they staged; staged wrong, or a call failing part
  way, they take it back only in configs holding nothing but its own
  changes (re-read first), and say where part of it may remain.

## Drift

`sewr drift` (group `sewr`, read) says which configs differ from what
sewr watches, by name: `added`, `changed`, `removed`, and of those
`unsure`. `sewr drift_seen` (group `sewr-settings`, write) watches them
as they are now. Names only, never values.

- **What's watched.** Each config's size and SHA-256 (busybox
  `/usr/bin/sha256sum`, one run for all of them: about a millisecond, and
  about 3 ms for a whole `drift` call, in the dev container on a laptop;
  a router takes longer), as rpcd shows the config: its runtime overlay
  (`/var/run/uci/NAME`) where there is one, else `/etc/config/NAME`. An
  overlay gone after a reboot shows as a change. Never a config's text:
  no second copy of the configs' secrets is kept. `luci` and `ucitrack`
  (LuCI's own preferences and its old reload table) and `rpcd` (logins,
  which sewr's Logins page writes at once, without an apply) aren't
  watched. A config that can't be hashed, or is over 1 MiB (a link's
  target counted), is `unreadable`: neither changed nor not. If `sha256sum` can't be run at all, `drift` answers
  UNKNOWN_ERROR: nothing is claimed.
- **When the watch moves.** Only three things write it:
  - `drift_seen`: every config as it is now (below).
  - `confirm`: an apply made with `sewr apply` and confirmed with `sewr
    confirm` whose history checks all pass (History, above: the delta
    files rpcd applied and the files it applied them onto are the ones
    read while applying; not one prepared without its texts, too_big).
    Then each of its configs whose file is now exactly what libuci's
    commit makes of that base and delta (made again in RAM, with a cursor
    of its own; not with the uci command line's uncommitted changes to
    it, nor a runtime overlay), and whose base's digest was the watched
    one, is watched from its new digest. Where nothing was ever watched
    (no `/etc/sewr/drift`), such an apply starts the watch: every config
    as it is then, if every config of the apply passed. This is after
    confirm has answered, and a failure is logged: it never fails or
    holds the confirm.
  - `apply`: while something is watched, the apply's configs are marked
    (`unsure`) before rpcd commits: those staged when the apply was read,
    those staged right before `uci apply` is sent (the session may have
    staged more meanwhile), and the configs rpcd applied (its copies of
    the delta files) again once it has answered, and before a confirm.
    Two gaps remain: a config staged between that last read and rpcd's
    commit is marked only once rpcd answers (a reboot in between leaves
    it unmarked), and if the apply's reply is lost before rpcd carries it
    out, such a config is marked only at a confirm through sewr. The
    apply may stay without sewr seeing it confirmed: LuCI's confirm, a
    plain `uci confirm`, an rpcd restart, a reboot while it waits, a
    confirm whose reply was lost. The confirm above takes a config's mark
    off when it moves it; `drift_seen` takes them all off. The apply goes
    on either way.
- **The watch stops** when a mark can't be written (or `sewr.drift`
  can't run to write it): the digests are removed, and `drift` answers `{
  watching: false, stopped: true }` until `drift_seen { key: "" }` starts
  it again. A confirm never starts a stopped watch: it would take in,
  unseen, a change made outside sewr before it. A digests file that
  can't be read counts as stopped too.
- **What a listed config means.** Not in `unsure`: it was changed other
  than by an apply through sewr (LuCI, the command line, a package's
  scripts, a restored backup). In `unsure`: an apply through sewr may
  have changed it, so it's only said to have changed. An apply rolled
  back puts the file back, so nothing shows, but its mark stays until
  `drift_seen` (a change after it is `unsure`). So does a config changed
  outside sewr and then by an apply through sewr before anyone saw it:
  it stays listed, as `unsure`.
- **`drift_seen { key }`** takes `key` from the `drift` reply that was
  shown. It's refused `conflict` unless everything is as that reply saw
  it: what's watched and the marks unchanged, every config's digest the
  same (what each `drift` reply saw is kept in RAM,
  `/var/run/rpcd/sewr-drift`, only root's, the newest 4; none after a
  reboot). So a change made after the reply was shown is never taken
  unseen: ask `drift` again and show it. `pending` while any apply waits
  (its configs may yet go back). With nothing watched, `key: ""` starts
  watching. A TIMEOUT is uncertain: it may still be carried out; ask
  `drift` (watching, nothing listed: it was).
- **Where.** `/etc/sewr/drift/base.json` (`{ format, id, since, configs:
  { NAME: { size, sha256 } } }`) and `/etc/sewr/drift/unsure.json` (the
  marks), only root's (0600 in 0700 directories), each written whole
  through a temporary file renamed into place, with no fsync (ucode has
  none): a power cut right after one may lose it (Known issues). A read
  never writes flash. sewr lists the directory in no keep list, so a
  firmware upgrade and sewr's backups leave it out; one with
  sysupgrade's `-c` or `-o`, or `/etc/sewr` in `/etc/sysupgrade.conf`,
  carries it (digests only). A backup restored through sewr shows as
  changes outside sewr's apply.

## Outside rollbacks

An outside tool (a deploy or configuration tool on the router) whose own
rollback is pending says so in a file, and sewr shows it, refuses its
own applies while it blocks, and never confirms or undoes it
(docs/external-tools.md, A; docs/api.md, "Outside rollbacks", for tool
authors). `ucode/sewr/external.uc` reads the files;
`/usr/libexec/sewr/external-rollback` writes them.

- **Where.** `/var/run/sewr/external/TOOL.json`, `TOOL` matching
  `^[a-z0-9][a-z0-9-]{0,31}$`; RAM, gone on reboot. Names starting with a
  dot (the lock, a tool's temporary files) and names other than `*.json`
  are never read.
- **Trust.** On every read, with `lstat`: `/var/run/sewr` and
  `/var/run/sewr/external` must be directories owned by root and not
  group- or world-writable, else every file is ignored and `pending`
  answers `external_error: "not_trusted"` (logged). Each file must be a
  regular file (not a link), root's, not group- or world-writable
  (`not_trusted`), at most FILE_MAX = 4096 bytes (`too_big`). A `*.json`
  whose name isn't a tool's is counted (`external_unnamed`), never opened
  or named. Up to OPEN_MAX = 64 files are opened, in name order; the rest
  are counted in `external_more`.
- **Content.** The table in docs/external-tools.md: `format` 1, `tool`
  the file's name, `id`, `boot_id`, `state`, `since`, `deadline` (armed,
  waiting), `latest` (armed, waiting, restoring; at most now + 86400),
  `configs` (0–16 config names), optional `label` (1–48 bytes of UTF-8
  text, no control or bidi characters), `after`, `other_files`. Unknown
  keys are ignored; anything else wrong makes it `invalid`. A file whose
  `boot_id` is another boot's is `stale`, whatever else it says. Times
  are uptime seconds (`/proc/uptime`); replies carry durations only.
- **What blocks.** A file that passes the trust checks, isn't stale, has
  `state` armed, waiting or restoring and `latest` an integer within its
  cap, and isn't OVERDUE_MAX = 600 s past `latest`, whatever else is
  wrong with it (a later `format` included). Untrusted, too big, stale or
  unreadable state or `latest`: never.
- **Overdue and ended.** More than OVERDUE = 60 s past `latest` with no end
  written: `overdue` (still blocking); 600 s past: `ignored: "overdue"`,
  no longer blocking (logged). An end other than `failed`: shown for
  ENDED_SHOW = 600 s after `since`, then `ignored: "ended"`; `failed`
  stays until the tool rewrites or removes the file.
- **The reply.** `pending` (every variant) and `notices.external` (for a
  session granted `sewr pending`) carry at most SHOW_MAX = 8 entries:
  those that block first, then those that count, then the stale and
  ignored, each by name. `pending` adds `external` only while some file
  is there; `notices.external` is `[]` then, `null` when the directory
  isn't trusted.
- **Refusals.** `sewr apply` and `sewr drift_seen` answer `{ refused:
  "pending", external: TOOL }` while a file blocks (TOOL: the first by
  name). Every apply is refused: the tool may restore more than configs.
  If `/proc/uptime` or the boot id can't be read while files are there,
  both answer UNKNOWN_ERROR (logged): nothing is applied on a check that
  couldn't be made.
- **The lock.** `/var/run/sewr/external/.lock`, flock, exclusive, never
  waited for. `sewr apply`, in this order: makes the directories (0700,
  root's) where they're missing; checks they're only root's (if not, it
  takes no lock, and every file is ignored); opens the lock for appending,
  close-on-exec (an rpcd reload's re-exec doesn't inherit it), only a
  regular file; locks it (held: `{ refused: "busy", what: "external" }`,
  logged once per plugin load; a lock that can't be used, no regular file
  or one that fails to open or lock for another reason, is logged and the
  apply goes on without it, as for an untrusted directory);
  asks rpcd whether an apply waits; reads the files; sends `uci apply`;
  lets go once rpcd has answered, and on every other way the call ends
  (a reply, or an error the queue's guard catches). The helper's `set …
  armed` takes the same lock, asks rpcd and writes its file in one
  process that ends at once.
- **Not covered.** LuCI's applies and a plain `uci apply` don't read
  these files: an apply made with them during a tool's window is neither
  refused nor warned about.

## Uploads

`sewr-backup`, `sewr-firmware` and `sewr-packages` take uploads the same
way, with the same four methods (`ucode/sewr/upload.uc`):

- `upload_info` → `{ max, chunk, idle, upload?, other_upload? }`: the
  limits, and the upload there is: the caller's `{ id, received, size,
  checked }`, or another session's `{ received }` (a new upload replaces
  it). Firmware and packages add `reserve` and `mem_available` (the RAM).
- `upload { id?, offset, size?, data }` → `{ id, received, max }`: a chunk.
- `check_upload { id }`: the object's check of it.
- `discard { id }` → `{ discarded: true }`.

1. The first chunk has `offset: 0`, `size` (the whole file's bytes, at
   least this chunk's) and no `id`. It replaces any upload the object has,
   anyone's. The reply's `id` names the new upload. `size` past the
   object's `max`: `{ refused: 'too_big', max }`, nothing kept.
2. Every next chunk sends that `id` and `offset` equal to the bytes there
   so far (the last reply's `received`). Anything else is
   INVALID_ARGUMENT (not at the end, past `size`) or NOT_FOUND (another
   session's, or replaced). Past the RAM the object keeps free: `{
   refused: 'no_room', needed, available, reserve }` (firmware's /tmp
   check adds `tmp: true`), and the upload is gone.
3. `data` is base64 of 1 to `chunk` bytes (CHUNK = 36864, `upload.uc:33`,
   `:38-43`): uhttpd takes requests up to 64 KiB.
4. One chunk at a time: rpcd serves one call at a time per plugin, and the
   upload only grows at its end.
5. Check it (`check_upload`): until `received` is `size` it answers `{
   refused: 'incomplete', received, size }`. Any later chunk clears the
   check; restore, upgrade and install only take an upload checked since
   its last chunk.
6. Discard what won't be used (`discard`), or it's removed after `idle`
   seconds untouched.

| | backup | firmware | packages |
|---|---|---|---|
| `max` bytes | 2 MiB (`UPLOAD_MAX`, sewr-backup) | 128 MiB (`UPLOAD_MAX`, sewr-firmware; a settings backup: 2 MiB, `CONFIG_MAX`) | 32 MiB (`UPLOAD_MAX`, sewr.apk) |
| `idle` until removed | 300 s (`IDLE_MAX`, sewr-backup) | 600 s (`IDLE_MAX`, sewr-firmware) | 600 s (`IDLE_MAX`, sewr-packages) |
| RAM left free (MemAvailable, every chunk) | – | 12 MiB (`RESERVE`; a settings backup reserves the rest plus its full size, for sysupgrade's copy, and an image upload the copy of the settings backup there) | 8 MiB (`RESERVE`) |
| /tmp left free (first chunk, `df`) | – | 4 MiB (`TMP_RESERVE`) | – |

`sewr-packages fetch { url, http? }` makes an upload another way: the
router downloads the URL (a job, below) into a file of its own, and once
the job ends whole that file is the caller's upload, by the id `fetch`
answered with, `received` equal to `size`: the same `check_upload`, the
same `install_file` and its signature rule. A download replaces the
upload there is, anyone's, as a first chunk does; while it runs, a first
chunk is refused (busy, `what: 'job'`). It keeps at most `limit`
bytes (32 MiB, or less when RAM has less to spare beyond `reserve`);
past that, or failed or stopped, it leaves nothing.

Uploads are bound to the session that started them: only it can add to,
check, use or discard one. A call without a session (not through uhttpd:
the `ubus` command on the router) can't start one: INVALID_ARGUMENT. An
rpcd restart or reload removes them.

`size` means a whole thing's bytes everywhere (a file, an archive, an
image, a package installed, a job's output); bytes so far are `received`
(an upload) or `next` (a download's or a job's next offset).

## Package jobs

An action can outlast rpcd's 30 s, so `sewr-packages start` launches a
detached runner and answers `{ started: true, job }` at once.

1. `start { action, name | names | upload, simulate?, overwrite?,
   dependents? }` (`upload`: install_file's upload, by its id;
   `start_untrusted { upload, simulate?, overwrite? }` is install_file with
   `--allow-untrusted`). One job at a time: while one runs, `{ refused:
   'busy', what: 'job', job }`. `job` may be null in `{ started: true, job
   }` when the runner's file isn't read back yet: ask `job`. TIMEOUT is
   uncertain: the job may still start, so ask `job` (a job other than the
   last one seen is this start's).
2. Poll `job { id, offset, generation }` every second while
   `job.running`, and at once while `next < size`. Send back the reply's
   `job.id`, `next` as `offset` and `generation`.
   - At most OUTPUT_CHUNK = 64 KiB per reply, in whole UTF-8 characters
     (`OUTPUT_CHUNK`, sewr-packages).
   - Output over OUTPUT_MAX = 1 MiB is cut to its last OUTPUT_KEEP =
     256 KiB from a line start (`:133-134`, `:624-641`), checked every 5 s
     by a timer (`:646`) and on each `job` call. Each cut adds one to
     `generation`; an offset of another generation, or of another job, is
     answered from 0 (`:668-670`).
3. The job ends with `running: false` and `code` (apk's exit status), or
   `lost` (the runner ended without saying), `locked` (exit 99: another apk
   holds the database), `stopped` (code null).
4. `stop` sends SIGTERM to the runner's process group (NO_DATA: none
   runs). `{ refused: 'starting', job, now }`: no pid yet (START_GRACE =
   10 s, `:136`), try again.
5. A download (`fetch { url, http? }` → `{ started: true, job, upload: {
   id }, limit }`) is a job too, `action: 'fetch'`, with `url` (masked),
   `http`, `limit`, and at its end `size` (whole), `too_big` or `empty`;
   `code` is uclient-fetch's (4 no connection, 5 a certificate the router
   doesn't trust, 8 an HTTP error). Only https unless `http: true`; never
   a URL with a user name or password. Once it ended whole, `upload_info`
   has the upload; check and install it as an uploaded one.

An install takes `names` too (`start { action: 'install', names }`): a
package and the translations LuCI offers with it (`translations { name
}` lists the candidates; which go is the client's, as LuCI's package
manager picks them), in one apk add.

Queries (`list`, `upgradable`, `search`, `info`, and remove's dependency
check) run one at a time: the same query shares one run (up to
QUERY_SHARE_MAX = 8 callers, `:138`), up to QUERY_WAIT_MAX = 3 others wait
(`:137`), more answer busy (`what: 'limit'`).

## Definitions

`sewr-ext list { have }` hands out every `ext.d` file with its key, and
its text unless `have` lists it by that key. Past 256 KiB of text in one
reply (TOTAL_MAX, `sewr-ext:80`), files come as `{ name, key, more: true }`:
fetch each with `get { name }`, one request at a time. A key from `get`
other than `list`'s says the file changed: list again. At most 64 files
(`:81`) of 64 KiB (`:79`); `have` at most 64 entries (`:83`); `guards` at
most 256 per call (`:84`).

## Backup

1. `backup` → `{ id, size, files, rejected, valid }`: `sysupgrade -b` into
   a root-only directory, then its listing (`backup { packages: true }`:
   `sysupgrade -k -b`, which adds etc/backup/installed_packages.txt; `{
   refused: 'no_packages' }` without a package database). One command of this object
   runs at a time (busy, `what: 'command'`). There is one backup at a
   time: while another session's isn't read to the end, discarded or
   expired, `backup` answers busy, `what: 'session'`; a session's own is
   replaced.
2. `backup_read { id, offset }` → `{ data, offset, next, size, end }`
   from offset 0, then each reply's `next`, until `end` (`next` is `size`,
   the backup's bytes): CHUNK_OUT = 256 KiB per call (sewr-backup).
   The backup is removed after the last chunk.
3. A download stopped part way: `backup_discard { id }`. Otherwise it goes
   after IDLE_MAX = 300 s untouched.

Restore:

1. Upload (above), at most 2 MiB.
2. `check_upload { id }`: busybox `tar -tvzf` and `-tzf`, each with
   LIST_WAIT = 8 s, tried twice (`list`).
   A file outside etc/ that the router's live keep list
   (/etc/sysupgrade.conf and /lib/upgrade/keep.d/*, never the archive's
   own) or an installed package's settings file covers is listed in
   `kept`; any other in `outside`, with whether the router has it and the
   installed package whose file it is. A directory entry outside etc/ is
   rejected (`outside_etc`), and so is a path under /proc, /sys, /dev,
   /tmp or /var, or that the router's own symlinks lead there
   (`volatile`). A file or link with the name of an earlier symlink of the
   archive is rejected like one under it (`under_symlink`), as is one
   where the router has a directory, or the archive made one earlier
   (`is_directory`), one under a file, the router's or an earlier
   entry's (`not_directory`), one through a router symlink that leads
   nowhere (`dead_link`) and one under
   overlay/ or a package database (`left_out`: `sysupgrade -o -b` leaves
   them out).
3. `reset_info` gives the host name; the user types it.
4. `restore { id, hostname, outside? }` → `{ restored: true, rebooting:
   true }`, then the router reboots (`{ refused: 'hostname' }` for another
   name, `{ refused: 'unchecked' }` without a valid check since the last
   chunk, `{ refused: 'not_kept', paths }` when the keep list, read again,
   no longer covers a `kept` path: check again; `{ refused: 'unchecked' }`
   too when the router's symlinks, looked at again, now lead a path of the
   archive into a volatile directory or nowhere, or a file of it is now
   a directory; `{ refused: 'outside', paths }`
   unless `outside` is exactly the paths of the check's `outside` files,
   the user's confirmation of them: the check stands). No
   answer, or TIMEOUT (uncertain), means it's restarting. From then on
   every call that would run something answers `{ refused: 'restarting',
   rebooting }` before anything else but its arguments is checked
   (`rebooting: false`: the reboot failed, restart the router).

Factory reset: `reset_info` (`supported`), then `factory_reset { hostname }`
→ `{ reset: true }` or no answer (`{ refused: 'hostname' }` for another
name).

The packages' list: after a restore of a backup made with `packages`
(or a flash with -k), `package_list` → `{ exists, time, packages: [{
name, from, installed }] }`. Nothing reinstalls on its
own: what's missing is installed by name through sewr-packages (Package
jobs). `forget_package_list { time }` removes the list (only a regular
file root owns, and only the one with that time) → `{ removed }`, and the
offer with it.

Raw flash: `flash_list` → `{ partitions: [{ index, name, size, erasesize,
readable, mounted? }] }` (none without /proc/mtd), then `flash_read {
index, offset }` → `{ data, offset, next, size, end }` from offset 0, each
reply's `next`, until `end`, as `backup_read` (256 KiB a call, read from
the device each time: nothing is kept on the router between calls, and
there's nothing to discard).

## Firmware

1. `info`: `supported`, `hostname`, `upgrading`, `now`, `packages` and
   `rom` (what -k and -u need); `upload_info`: the limits, the RAM, the
   upload there is, and `config`, the settings backup's.
2. Upload (above).
3. `check_upload { id }` → the verdict (validate_firmware_image, sha256, md5,
   messages). Compare `sha256` with the file sent and with the download
   page's. Offer "keep settings" only when `allow_backup`, "force" only
   for a failed but `forceable` image; with keep, the packages' list
   (`packages`, -k) where `info.packages`, and leaving out unchanged
   files (`unchanged`, -u) where `info.rom`.
4. Another router's settings instead (optional, `allow_backup` only):
   `config_upload` (as an upload, at most 2 MiB; RAM reserved for the
   rest plus its full size, and /tmp for twice the file, as sysupgrade
   copies it), then `check_config { id }` → the
   listing as Backup's `check_upload` gives it, and for a valid one
   `settings`: its host name, board, MAC addresses, the network devices
   it names that this router hasn't, swconfig switches, radios' paths
   and its LAN address. Say all of it before flashing: those settings
   come up on this hardware as they are. `discard_config { id }` drops it.
   For a flash `check_config` also refuses an `etc/passwd`, `etc/group`
   or `etc/shadow` that isn't a regular file (`not_regular`: the new
   image's preinit appends to them through a symlink).
5. `upgrade { id, hostname, keep, force?, packages?, unchanged?, config?,
   outside? }` (`keep` required: left out it would erase the settings;
   the rest absent are false or none; `packages` and `unchanged` with
   `keep` only, `config` with `keep: false`, and `outside` the paths of
   the settings backup's `outside`, exactly): revalidates (same size,
   sha256 and verdict as the check; the settings backup's check again, as
   Backup's restore does) and starts `sysupgrade [-n | -k -u | -f CONFIG]
   [--force] IMAGE`, answering `{ started: true, keep, force, config,
   since, now }` at once. A refusal (`hostname`, `unchecked`,
   `image_changed`, `no_backup`, `force_refused`, `invalid`, `timeout`:
   the revalidation didn't answer; `no_packages`, `no_rom`,
   `config_gone`, `config_unchecked`, `not_kept`, `outside`) flashed
   nothing; TIMEOUT (rpcd's 30 s) is uncertain: ask `status`.
6. Poll `status`. From the start everything that would act answers
   `{ refused: 'upgrading' }`
   until sysupgrade fails, or until HANDOVER_WAIT = 120 s after its command
   ended (rpcd kills it at 30 s) with no stage-two process and no sysupgrade
   running: then nothing was flashed, and
   `status.failed` says how, with `since` equal to the attempt's. Compare
   `since` with the upgrade's answer, and use `status.now` (the router's
   clock) rather than the client's. Otherwise the router goes away and
   comes back; without kept settings at its default address, with a
   settings backup at that backup's LAN address (`settings.lan`).

The upgrade's latch survives an rpcd restart (a marker file naming the
image and the settings backup); on load the plugin removes every other
file in its directory.

## Other limits

- `sewr-diag run`: one run per session (else busy, `what: 'session'`),
  RUNNING_MAX = 4 in all (`what: 'limit'`), output cut at 16 KiB per
  stream; ping 5 echoes within 10 s, traceroute 20 hops.
- `sewr-monitor scan`: one at a time, the next 30 s after the last ended
  (SCAN_INTERVAL): busy (`what: 'command'`) or `{ refused: 'interval',
  wait: s }`. rpcd answers nothing else while it scans.
- `sewr-monitor kill`: one at a time (busy, `what: 'command'`).
- `sewr-monitor dmesg`, `neighbours`, `policy`: one run of each command at
  a time; up to WAIT_MAX = 8 callers share it, more answer busy (`what:
  'limit'`).
