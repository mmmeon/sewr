# Audit of sewr's ubus API

What writing `api/ubus/*.json` turned up: inconsistencies an outside client
would trip on, sorted by how much they'd bite. Each has where (paths under
`packages/sewr/root/usr/share/`: `rpcd/ucode/sewr` is the `sewr` object,
`sewr/rpcd/sewr-*` the others, `rpcd/acl.d/sewr.json` the ACL; `C/` is
`ui/core/src/`), what's inconsistent, a proposed fix, and whether the fix
is breaking (`docs/versioning.md`: a minor version while sewr is 0.x).
Step 3a (the error convention, api/README.md "Errors") fixes A-1 to A-7,
A-17, A-22 and A-23; step 3b the names and shapes, A-8 to A-14 and A-16
to A-24. Each says where, under **Status**.

Core's line references (`C/…`) come from a read of the parsers against the
plugins; the ones quoted were checked, the rest are as found.

## A-1. Refusals come in some twenty shapes

**Where.** Valid requests refused by a rule answer an OK reply with a flag
of their own instead of one convention:

- `{ refused: 'code' }`: `sewr-monitor:270-286` (kill), `sewr-logins:319,
  326, 363`, `sewr-system:309, 311` (upload_cert)
- `{ refused: true }` (A-4), `{ not_installed: true }`, `{ required_by }`,
  `{ unchecked }`, `{ incomplete, size, total }`, `{ invalid: true }`,
  `{ untrusted }`: `sewr-packages:801-810, 835-842`
- `{ started: false, unchecked | changed | no_backup | force_refused |
  invalid, forceable }`: `sewr-firmware:372-380, 502-505, 522-526`
- `{ restored: false, unchecked }`: `sewr-backup:513`
- `{ too_big }`, `{ no_room, needed, available, reserve[, tmp] }`:
  `ucode/sewr/upload.uc:106, 129`, `sewr-firmware:135, 451`,
  `sewr-packages:552`, `sewr-backup:385`
- `{ conflict: true }`, `{ invalid: LINE }`: `ucode/sewr/common.uc:123,
  126` (set_rc_local, set_keep, set_crontab, set_feed)
- `{ confirmed: false, wait }`: `rpcd/ucode/sewr:343`; `{ wait: s }`:
  `sewr-monitor:343`

A client has to know every flag of every method; nothing tells a refusal
from a result generically. `invalid` alone means three things: a line
number (`common.uc:126`), a bare flag (`sewr-packages:808`,
`sewr-firmware:378`) and a free-text reason (`sewr-backup:319-348`).

**Status.** Done. The versioned whole-file writes (`set_rc_local`,
`set_keep`, `set_crontab`, `set_feed`, through `common.uc` `update_text`)
refuse as `{ refused: 'conflict' }` and `{ refused: 'invalid_line', line
}` ("feat(sewr): version-checked files refuse as conflict, invalid_line,
unreadable"). `sewr.confirm` within the holdoff is `{ refused: 'holdoff',
wait }` ("feat(sewr): refusals instead of PERMISSION_DENIED and the
queue's TIMEOUT"); `sewr-monitor scan`'s wait is `{ refused: 'interval',
wait }` ("feat(sewr-monitor): codes for failed parts, refusals for scan,
missing files as { missing }"). Uploads (`upload.uc`, all three objects):
`{ refused: 'too_big', max }`, `{ refused: 'no_room', needed, available,
reserve[, tmp] }`; `sewr-backup`: `backup`'s `{ refused: 'too_big', size,
max }`, `restore`'s `{ refused: 'unchecked' }`, and the archive's refused
entries renamed `rejected` so `refused` means only the code
("feat(sewr-backup): refusals, busy and restarting as refusals, codes for
archives"). `sewr-firmware`: `upgrade` refuses as `{ refused: CODE }`
(hostname, unchecked, image_changed, no_backup, force_refused, invalid
with forceable, timeout) without `started: false`; `check` as `{ refused:
'incomplete', size, total }` ("feat(sewr-firmware): refusals for upgrade,
check and the latch; the revalidation's timeout as one"). `sewr-packages`:
`start` refuses as kept (with kept), not_installed, required (with
required_by), incomplete, unchecked, invalid, untrusted; `check_upload` as
incomplete ("feat(sewr-packages): refusals for start and uploads, busy
with what").

**Fix.** One shape: `{ refused: '<code>', …details }` in an OK reply for
every rule refusal (`conflict`, `invalid_line` with `line`, `unchecked`,
`incomplete`, `too_big`, `no_room`, `holdoff` with `wait`, `interval` with
`wait`, …), each code listed in the method's `refused`. Keep the result
members only for results. **Breaking.**

## A-2. Statuses that mean a rule, not a bad call

**Where.**

- INVALID_ARGUMENT for a host name that isn't the router's:
  `sewr-backup:508-509` (restore), `:558-559` (factory_reset),
  `sewr-firmware:496-497` (upgrade). The same status says the arguments
  were malformed (`sewr-firmware:489-490`): core shows every
  INVALID_ARGUMENT from upgrade as "That isn't the router's name"
  (`C/firmware.ts:232`).
- INVALID_ARGUMENT for an interface iwinfo doesn't list
  (`sewr-monitor:353-354`), after the name passed its check.
- PERMISSION_DENIED for "another apply waits" (`rpcd/ucode/sewr:396-397`,
  `:334-335`) and "another session's apply" (`:338-339`), which a client
  can't tell from an ACL refusal without knowing the method.
- NOT_FOUND for "this router hasn't the tool" (`sewr-diag:162-163`), while
  rpcd and uhttpd use not-found for a missing object or method; core's
  `adminError` reads status 4 as "the sewr package is older"
  (`C/admin.ts:43-44`).
- TIMEOUT from `apply`, `confirm` and `rollback` means "rpcd may still
  carry it out" (`rpcd/ucode/sewr:103, 352-353, 414`); core treats it as a
  plain failure (`C/uci.ts:168-170, 197-199`). From firmware `upgrade`'s
  revalidation it means "nothing was flashed" (`sewr-firmware:337-338,
  514-515`), and core shows "may be upgrading" (`C/firmware.ts:231`).

**Status.** Done. `sewr`: "another apply waits" is `{ refused: 'pending'
}`, another session's undo `{ refused: 'not_own' }`; a call the queue left
unrun is busy, not TIMEOUT; TIMEOUT from apply, confirm and rollback is
marked uncertain in the schema, and core asks pending after it (it did
already, `C/changes.ts` `passing`) ("feat(sewr): refusals instead of
PERMISSION_DENIED and the queue's TIMEOUT"). `sewr-diag`: a missing tool
is NOT_SUPPORTED, not NOT_FOUND ("feat(sewr-diag): NOT_SUPPORTED for a
missing tool, busy as a refusal"). `sewr-monitor scan`: an interface
iwinfo doesn't list is `{ refused: 'not_listed' }` ("feat(sewr-monitor):
codes for failed parts, refusals for scan, missing files as { missing }").
`sewr-backup restore` and `factory_reset`: another host name is `{
refused: 'hostname' }`; their TIMEOUT is marked uncertain
("feat(sewr-backup): refusals, busy and restarting as refusals, codes for
archives"). `sewr-firmware upgrade`: another name is `{ refused:
'hostname' }`, so core no longer reads every INVALID_ARGUMENT as a wrong
name; the revalidation's timeout is `{ refused: 'timeout' }` (nothing
flashed) and only rpcd's own TIMEOUT is uncertain ("feat(sewr-firmware):
refusals for upgrade, check and the latch; the revalidation's timeout as
one"). `sewr pending` answering busy (the queue) throws in core as a
TIMEOUT would, so every loop asks again; sync and apply's busy path retry
a few times; tests per consumer ("fix(ui): a busy sewr pending is asked
again, never read as nothing pending").

**Fix.** `{ refused: 'hostname' }`, `{ refused: 'not_listed' }`,
`{ refused: 'pending' }` / `'not_own'`, `{ refused: 'no_tool' }`; for the
apply TIMEOUT, document it (done in procedures.md) and have core ask
`pending`; for upgrade, answer `{ started: false, refused: 'timeout' }`
when nothing was flashed. **Breaking** (statuses become replies).

## A-3. Free text where a client needs a code

**Where.**

- `sewr-monitor`: `kill`'s `{ killed: false, error }` (`:295-296`);
  `policy`'s and `neighbours`' `{ error }` per part (`:419-425, 438-441`),
  with the fixed `'no ip command'` among command output; `conntrack`'s
  `{ error: 'no connection tracking …' }` (`:455`); `dmesg`'s `{ error }`
  (`:513, 517`). A page has to compare the text to say "install ip-full"
  or "no conntrack".
- `sewr-backup`: `restore_check`'s and `backup`'s `invalid` (`:319-348`:
  not gzip, not tar, too slow, too long, unreadable entry, empty, not
  busybox tar) and `refused[].why` (`:199-277`), a fixed set of phrases
  used as codes.
- `sewr-ext`: each file's `error` (`:124-166, 203, 246, 248`) and the
  directory's (`:194, 243`).
- Command output: `restore`/`factory_reset` `output`, firmware `failed.output`.

**Status.** Done. `sewr-monitor`: a part that couldn't be had (policy's
rules and routes, neighbours' ip, dmesg, a failed kill) is `{ error: CODE,
detail? }` with CODE one of no_command, failed, too_long, exec_failed,
plugin_error, and the text in `detail`; no conntrack is `{ missing: true
}` ("feat(sewr-monitor): codes for failed parts, refusals for scan,
missing files as { missing }"). `sewr-ext`: each file's `error` is a code
(not_file, unsafe_link, not_root, not_readable, too_big, unreadable,
changing, too_many, not_there, unsafe_dir), which core says in words
("feat(sewr-ext): codes for refused files, ext.d refused as a whole").
`sewr-backup`: `invalid` is a code (not_gzip, not_busybox_tar, too_slow,
too_long, not_tar with tar's message in `detail`, unreadable_entry,
empty), each rejected entry's `why` a code ("feat(sewr-backup): refusals,
busy and restarting as refusals, codes for archives"). Command output
stays free text in `output`, `detail`, `messages`, listed under each
method's `errors`.

**Fix.** A code next to the text: `{ error: 'no_ip', detail }`,
`{ invalid: 'not_gzip' }`, `why: 'absolute'`, `{ name, error: 'not_root',
detail }`. Command output stays free text under `output`/`detail`.
**Breaking** (`error`/`invalid`/`why` change type or value);
non-breaking if the code goes into a new member instead.

## A-4. `refused: true`

**Where.** `sewr-packages:801, 842` (start's remove of sewr, sewr-web or
apk): a boolean, where every other `refused` is a code string.

**Status.** Done. `{ refused: 'kept', kept? }`; the envelope takes only
string codes now ("feat(sewr-packages): refusals for start and uploads,
busy with what").

**Fix.** `{ refused: 'kept', kept }`. **Breaking.**

## A-5. Busy answers: three shapes, and some read as success

**Where.**

- `{ busy: true }`: backup and firmware (one command at a time,
  `sewr-backup:367 …`, `sewr-firmware:428 …`), diag (`sewr-diag:164-165`),
  monitor kill and scan (`:288, 340`) and the shared runs of dmesg, ip
  neigh and ip rule (`:244`), packages queries (`sewr-packages:312`).
- `{ busy: true, job }`: packages when a job runs (`:688, 818, 870, 939,
  984`); `start` can answer either shape (`:818` and, through remove's
  query, `:312`).
- Latches: `{ restarting: true, rebooting }` (`sewr-backup:184`),
  `{ upgrading: true }` (`sewr-firmware:148`), checked at different points
  (`factory_reset` checks the name before `restarting`, `:556-561`;
  `restore` after, `:503-509`; backup `discard` never).
- Core reads monitor's `{ busy: true }` from `policy` and `neighbours` as an
  empty answer ("no answer", "ip neigh failed") (`C/netstate.ts:228-240, 263-271`), and backup
  `discard`'s `{ busy: true }` as done (`C/backup.ts:183-189`): the upload
  stays on the router.

**Status.** Done. `sewr-diag` answers `{ refused: 'busy', what: 'session'
| 'limit' }` ("feat(sewr-diag): NOT_SUPPORTED for a missing tool, busy as
a refusal"). `sewr-monitor`: kill and scan answer busy with what: command,
the shared runs of dmesg, ip neigh and ip rule what: limit; core reads
busy from policy and neighbours as busy (the section unavailable for now),
not as an empty answer, with a failing test first ("feat(sewr-monitor):
codes for failed parts, refusals for scan, missing files as { missing }").
`sewr-backup`: busy is `{ refused: 'busy', what: 'command' }`; the latch
is `{ refused: 'restarting', rebooting }`, checked right after the
arguments in every method that acts (backup, upload, discard,
restore_check, restore, factory_reset, set_keep); core's
`discardBackupUpload` throws on busy instead of reading it as done
("feat(sewr-backup): refusals, busy and restarting as refusals, codes for
archives"). `sewr-firmware`: busy is `{ refused: 'busy', what: 'command'
}`, the latch `{ refused: 'upgrading' }`, checked right after the
arguments ("feat(sewr-firmware): refusals for upgrade, check and the
latch; the revalidation's timeout as one"). `sewr-packages`: `{ refused:
'busy', what: 'limit' }` for queries, `what: 'job'` with the job for a
running job ("feat(sewr-packages): refusals for start and uploads, busy
with what").

**Fix.** Router: `{ busy: '<what>' }` (`'command'`, `'job'` with `job`,
`'queries'`, `'session'`), and the latches as `{ refused: 'restarting' }` /
`'upgrading'` checked first everywhere. **Breaking.** Core: handle busy in
`parsePolicy`, `parseNeighbours` and `discardBackupUpload`
(**non-breaking**, client only).

## A-6. Methods that return no object

**Where.** `sewr-monitor tables` returns `bounded()`, null without
`/etc/iproute2/rt_tables` (`:390-393`); `helpers` returns null without fw4
(`:401-403`). rpcd then answers with a status of its own (assumed
NO_DATA; not checked on a router). Core already tolerates a failure for
`tables` (`C/routes.ts:55`).

**Status.** Done: `tables`, `helpers` (and `conntrack`, A-3) answer `{
missing: true }` without their file. Checked on the dev container: a ucode
method returning null (or a string) reaches the client as NO_DATA, so the
status was what the schemas assumed ("feat(sewr-monitor): codes for failed
parts, refusals for scan, missing files as { missing }").

**Fix.** `{ text: null, truncated: false }` or `{ missing: true }`.
**Breaking** for a client that relies on the status.

## A-7. A refused ext.d reads as "no extensions"

**Where.** When ext.d isn't a directory only root may change, `list`
answers `{ files: [], skipped: [], version, error }`
(`sewr-ext:193-194`); core never reads `error` and shows nothing
(`C/startup.ts:85-97`).

**Status.** Done: `list` answers `{ refused: 'unsafe_dir', version }`;
core loads such a list and says in its notes that the router hands out no
definitions, with failing tests first ("feat(sewr-ext): codes for refused
files, ext.d refused as a whole").

**Fix.** Core: say so. With A-3, `error: 'not_root'`. **Non-breaking**
(client).

## A-8. Empty string versus absent

**Where.** rpcd's ucode bridge leaves out arguments not sent, so a method
can tell `''` from absent, and they differ by method:

- `sewr-logins set`: `name: ''` is a new login (`:300`), but `password: ''`
  or `user: ''` is INVALID_ARGUMENT (`:307-312`): a client must leave them
  out to keep the password.
- `sewr-cron crontab`/`set_crontab`: `user: ''` is root (`:156-158`).
- `sewr-packages start`: `name: ''` is none (`:783`); `job`: `id: ''` is
  any (`:654`).

A required argument left out isn't uniform either. Most methods answer
INVALID_ARGUMENT from their own type check (e.g. `sewr-backup:405, 432,
465, 476`; `sewr-packages:930-931, 977-978`), but:

- `sewr confirm`/`rollback` without `token` go on with a null token and
  answer NO_DATA (nothing waits) or PERMISSION_DENIED (an apply waits)
  (`rpcd/ucode/sewr:329-335`);
- `sewr-logins remove` (and `set` with a bad `name`) answer NOT_FOUND
  (`sewr-logins:280, 360-361`).

Each method's `statuses` in `api/ubus/*.json` now says which.

**Status.** Done. Every optional string argument takes `''` as absent:
`sewr-logins set`'s `section`, `password` and `user` (`''` password or
user keeps what the login has) ("feat(sewr-logins): section for name, ''
as absent, INVALID_ARGUMENT for a missing section; core sends only the
lists it changed"); cron's `user`, packages `start`'s `name` and `upload`
and `job`'s `id` did already. A required argument missing is
INVALID_ARGUMENT everywhere: `sewr confirm` and `rollback` without a token
("feat(sewr): apply refuses a timeout out of range, confirm and rollback a
missing token, as INVALID_ARGUMENT"), `sewr-logins remove` without a
section (and `set` or `remove` with one that isn't a UCI name; NOT_FOUND
stays for a well-formed section that isn't a login) ("feat(sewr-logins):
section for name, '' as absent, INVALID_ARGUMENT for a missing section;
core sends only the lists it changed"). Core no longer sends `read` and
`write` a change left as they were (A-22). api/README.md, Conventions,
says it ("docs(api): conventions, calls without a session, checks a schema
can't carry").

**Fix.** Treat `''` as absent for every optional string argument
(**non-breaking**: it only accepts more), and answer INVALID_ARGUMENT for
a missing required argument everywhere (**breaking** for `confirm`,
`rollback` and logins `remove`, which answer other statuses today).

## A-9. `changed` means four things

**Where.** "the file was written" (boolean, `common.uc:128, 131`), "lines
changed" (a count, `sewr-system:530`), "always true"
(`sewr-system:368`, set_password), "the image changed since its check"
(`sewr-firmware:522`, a refusal).

**Status.** Done. `changed` means only "the file was written" (the
version-checked writes). `set_key_options` answers `{ lines }`,
`set_password` `{ set: true }` ("feat(sewr-system): add_key takes line and
refuses exists, set_key_options counts lines, set_password answers set");
firmware's was `{ refused: 'image_changed' }` since 3a.

**Fix.** `set_key_options` → `{ lines }`, `set_password` → `{}` or
`{ set: true }`, firmware → `{ refused: 'image_changed' }` (A-1).
**Breaking.**

## A-10. Argument names that mean different things

**Where.**

- `key` is a whole `type base64 comment` line in `sewr-system add_key`
  (`:550-555`) and only the base64 part in `remove_key` and
  `set_key_options` (`:572, 507`).
- `id` is an upload in `sewr-packages start` (`:783`) and a job in `job`
  (`:654`), on the same object.
- `set_feed` takes `file` (`sewr-packages:513`) for what `feeds` returns as
  `id` (`:505-507`).
- `name` is a UCI section in `sewr-logins` (`:280-282`), a package in
  `sewr-packages`, a file in `sewr-ext`; `username` is the login's name.

**Status.** Done; the old names are dropped, not aliased (nothing is
released, and core moved in the same commits): `add_key { line }`
("feat(sewr-system): add_key takes line and refuses exists,
set_key_options counts lines, set_password answers set"); `sewr-logins`
`section` in `list`, `set` (argument and reply) and `remove`
("feat(sewr-logins): section for name, '' as absent, INVALID_ARGUMENT for
a missing section; core sends only the lists it changed"); `start { upload
}` and `set_feed { id }` ("feat(sewr-packages): start takes upload,
start_untrusted only its own arguments, set_feed id, stop refuses
starting; core follows a start TIMEOUT with job"). `name` stays a package
in `sewr-packages` and a file in `sewr-ext`: one meaning per object.

**Fix.** `add_key { line }`, `start { upload }`, `set_feed { id }`,
`sewr-logins { section }`; accepting both names for a release is
**non-breaking**, dropping the old one **breaking**.

## A-11. Three upload protocols that differ

**Where.**

- backup's `upload` takes no `size` (`sewr-backup:658`, `upload.uc`
  without `announce`); firmware's and packages' require it on the first
  chunk (`sewr-firmware:618`, `sewr-packages:1146`). So backup can't refuse
  a too-big file before its last chunk, and its uploads have `total: null`.
- State after a reload: firmware `info` (`:402-418`), packages
  `upload_info` (`:854-861`), backup nothing.
- Names: `check` / `check_upload` / `restore_check`; `discard` /
  `backup_discard` (a backup, not an upload); `info` / `upload_info`.
- `start_untrusted` declares all of `start`'s arguments
  (`sewr-packages:1117`) but takes only `install_file` (`:790`).

**Status.** Done ("feat(sewr): one upload protocol and size as a whole
file's bytes"): one protocol on the three objects. Every first chunk takes
`size` (backup's too: **breaking**), so backup refuses a too-big file at
once and its uploads have a size; each object has `upload_info` (`{ max,
chunk, idle, upload?, other_upload? }`, firmware and packages adding
`reserve`, `mem_available`), `upload`, `check_upload` (firmware's `check`
and backup's `restore_check` renamed) and `discard`; firmware `info` keeps
only the router's facts. Backup's `backup_discard` stays: it's the
download's, not an upload's. `start_untrusted` takes only `{ upload,
simulate?, overwrite? }` (no action: it's install_file)
("feat(sewr-packages): start takes upload, start_untrusted only its own
arguments, set_feed id, stop refuses starting; core follows a start
TIMEOUT with job"). New methods, and the renamed ones, take the grants
their objects' others have (`upload_info` in `sewr-backup` and
`sewr-firmware` write, as their `upload`): no grant changed.

**Fix.** An optional `size` on backup's first chunk (**non-breaking**); an
`upload_info` on backup (**non-breaking**); aliases with one naming scheme
(**non-breaking**; removing the old names **breaking**).

## A-12. `size` means four things

**Where.** Bytes stored so far (upload replies, `upload.uc:121, 144`), the
chunk's bytes (`sewr-backup backup_read`, `:424`), the archive's or image's
bytes (`restore_check`, firmware `check`), bytes installed (packages
`list`/`info`), and the whole file's bytes as an argument (upload's first
chunk).

**Status.** Done ("feat(sewr): one upload protocol and size as a whole
file's bytes"): `size` is a whole thing's bytes. Uploads say bytes so far
as `received` (`{ id, received, max }`, `upload_info`'s `upload: { id,
received, size, checked }`, `other_upload: { received }`, `{ refused:
'incomplete', received, size }`); `backup_read` answers `{ data, offset,
next, size, end }`, `size` the backup's, as packages `job`. **Breaking.**

**Fix.** `backup_read` → `{ data, offset, length, end }` (or `next`, as
packages `job` has). **Breaking.**

## A-13. Unknowns in the contract, and stale recordings

**Where.**

- Members set to `null` (`sewr-system leds` `active`/`brightness`,
  `:133-147`; `sewr-ext list` `version`, `:115`; firmware and packages
  `mem_available`; packages `job: null`, `:659`; `check_upload` `sha256`,
  `:970`; firmware `md5`, `:361`): whether rpcd's bridge sends a null
  member or drops it isn't verified. The schemas list them as optional and
  nullable.
- `ui/core/test/recorded/recorded.json` predates `sewr-firmware status`'s
  `now` (`:581`) and `leds`' `usb_ports`, `brightness`, `max_brightness`
  (`sewr-system:146-161`); the API test lists both as stale.

**Status.** Done. Checked on the dev container: a null member arrives as
null, so members the code always sets are required (nullable) in the
schemas (leds' active, brightness, max_brightness; sewr-ext list's
version; firmware and packages mem_available; firmware md5; packages
check_upload sha256 and lists.updated; monitor routes' ipv4, ipv6 and
neighbours' arp); `packages/sewr/tests/contract.sh` checks live replies
against the schemas ("test(sewr): contract.sh checks live replies against
api/ubus, nulls settled"). The recordings are re-recorded in "test(ui):
re-record the dev container's replies".

**Fix.** Check on the dev container (one call each), drop nulls or keep
them, write it in api/README.md; re-record. **Non-breaking.**

## A-14. Arguments declared with a default but required

**Where.** `sewr-firmware upgrade` declares `keep: false, force: false`
(`:639`) but answers INVALID_ARGUMENT unless both are sent (`:489`), while
`sewr-packages start` defaults the same kind of flags (`:784-786`) and
`sewr-monitor kill` takes `force` absent (`:267`). The `args` table only
gives types, not defaults.

**Status.** Done, differently: `force` defaults to false when left out;
`keep` stays required (INVALID_ARGUMENT when absent), as the schema now
says: absent meaning false would erase the settings, the opposite of
sysupgrade's own default ("feat(sewr-firmware): keep and force default to
false, tests as a list, now on info and the upgrade's answer; core reads
forceable from a refusal", "fix(sewr-firmware): keep is required again,
an absent one mustn't erase the settings").

**Fix.** Default both to false. **Non-breaking.**

## A-15. Reads granted only as write

**Where** (`rpcd/acl.d/sewr.json`). Deliberate and explained in the
descriptions: `sewr-logins list` (`:74`), `sewr-cron users`/`crontab`
(`:111`), `sewr-rclocal rc_local` (`:119`), `sewr-processes` (`:157`),
`sewr-hosts` (`:172`), packages `feeds` (`:132`). Not explained, and
harmless to read: `sewr-diag tools` (`:53`), backup `reset_info` and
`keep` (`:82`), firmware `info` and `status` (`:90`), packages
`upload_info` (`:132`). Also surprising: `sewr-system cert` is in
`sewr-settings` (`:29`) though only Administration uses it; `sewr pending`
needs `sewr-settings` read (`:26`), so a status-only login can't see that
an apply waits; `pending` itself writes the anonymous session (it records
how an unasked apply ended, `rpcd/ucode/sewr:292-314`).

**Fix.** Move the unexplained ones to read grants of the same groups
(**non-breaking** for existing logins; it widens what read-only logins
of those groups get); say why for the rest.

**Status.** Done, by the maintainer's decision (read = view, write =
change, as in LuCI): `sewr-diag tools`, backup `reset_info` and
`upload_info`, firmware `info`, `status` and `upload_info`, packages
`upload_info` are read grants of their groups. The sensitive reads moved
to private groups that `sewr*` doesn't match, read and write split:
`private-sewr-watch-hosts`, `private-sewr-watch-processes`,
`private-sewr-secret-cron`, `private-sewr-secret-rclocal` and
`private-sewr-secret-backup` (backup, backup_read, backup_discard, keep;
set_keep write), and `private-sewr-secret-feeds` (packages `feeds` read,
`set_feed` write). `sewr-logins list` is `sewr-logins`' read (usernames
and groups, never passwords). Breaking (groups renamed). Left as they
were: `sewr-system cert` in `sewr-settings`, `sewr pending` needing
`sewr-settings`.

## A-16. ACL descriptions name pages

**Where.** Every description starts with a page: "Status pages of sewr"
(`:3`, `:145`), "Settings pages" (`:22`), "Interfaces page" (`:42`),
"Diagnostics page" (`:50`), "Administration page" (`:58`, `:71`), "Backup
page" (`:79`), "Firmware page" (`:87`), "Startup page" (`:95`, `:116`),
"Scheduled tasks page" (`:108`), "Packages page" (`:124`, `:137`),
"Processes page" (`:153`, `:161`), "Routes and Connections pages"
(`:169`), "Channel scan page" (`:177`), "System page" (`:185`). An
outside client has no such pages; LuCI shows the text when granting.

**Status.** Done: every description leads with what the group grants
("docs(acl): group descriptions say what they grant, not which page uses
it"). Descriptions only: no grant changed.

**Fix.** Lead with the capability ("Run ping, traceroute and nslookup
from the router …"). **Non-breaking.**

## A-17. Reading a version-checked file fails in three ways

**Where.** `rc_local` answers `{ unreadable: true }` (`sewr-system:171`);
`feeds` lists a file `{ id, path, unreadable: true }`
(`sewr-packages:505`); `keep` and `crontab` answer UNKNOWN_ERROR
(`sewr-backup:609-610`, `sewr-cron:187-188`). `rc_local` and `feeds` give
`max`; `keep` (16 KiB) and `crontab` (32 KiB) don't.

**Status.** Done: `rc_local`, `keep` and `crontab` answer `{ refused:
'unreadable', max }` (keep and crontab no longer UNKNOWN_ERROR) and send
`max` with the text; a feeds file is `{ id, path, error: 'unreadable' }`,
a failed part. Core says it rather than showing an empty file to save
over, with failing tests first ("feat(sewr): version-checked files refuse
as conflict, invalid_line, unreadable").

**Fix.** `{ refused: 'unreadable' }` everywhere (**breaking** for keep and
crontab), and `max` on keep and crontab (**non-breaking**).

## A-18. Maps where lists are used elsewhere

**Where.** `processes` `users` is `{ uid: name }` (`sewr-monitor:225-233`)
while `sewr-cron users` is `[{ name, uid }]`; `helpers` `modules`
(`sewr-monitor:404-406`) and firmware `tests` (`sewr-firmware:345-348`) are
`{ name: bool }`. Keys that are numbers as strings or free names make
schemas and typed clients clumsier.

**Status.** Done. `processes`' `users` is `[{ uid, name }]`, `helpers`'
`modules` `[{ name, loaded }]` ("feat(sewr-monitor): processes' users and
helpers' modules as lists; processes' start said to be an identity, not a
clock"); firmware `check_upload`'s `tests` `[{ name, passed }]`
("feat(sewr-firmware): keep and force default to false, tests as a list,
now on info and the upgrade's answer; core reads forceable from a
refusal"). **Breaking.**

**Fix.** Lists of `{ name, … }`. **Breaking.**

## A-19. Times and clocks

**Where.** Router clock in epoch seconds: packages `lists.now`, `job.now`,
firmware `status.now`, `since`, `started`, `ended`, `updated`. Firmware
`info` has no `now` though `upgrade`'s `since` and `status.failed.since`
need the router's clock to compare. `sewr pending` gives only durations
(monotonic). `processes` `start` is clock ticks since boot as digits.

**Status.** Done. `now` on firmware `info` and `upgrade`'s answer
("feat(sewr-firmware): keep and force default to false, tests as a list,
now on info and the upgrade's answer; core reads forceable from a
refusal"), and beside every job a `sewr-packages` reply carries (start,
stop, busy) ("feat(sewr-packages): now beside every job a reply carries;
core times the job by it"). `processes`' `start` is said to be an identity
(ticks since boot), not a time ("feat(sewr-monitor): processes' users and
helpers' modules as lists; processes' start said to be an identity, not a
clock"); `sewr pending` keeps durations. api/README.md, Conventions, says
when to use `now` ("docs(api): conventions, calls without a session,
checks a schema can't carry").

**Fix.** `now` on firmware `info` and wherever an absolute time is
returned. **Non-breaking.**

## A-20. `apply`'s timeout is silently changed

**Where.** `rpcd/ucode/sewr:388`: 0 or absent → 90, under 30 → 30, over
600 → 600. The reply's `remaining` shows the effective value.

**Status.** Done: a timeout outside 30-600 (0 included) is
INVALID_ARGUMENT, not changed; absent is 90. Core refuses one before
sending ("feat(sewr): apply refuses a timeout out of range, confirm and
rollback a missing token, as INVALID_ARGUMENT"). **Breaking** (a client
sending 0 or 1000).

**Fix.** Document (done); or refuse out of range. Refusing is
**breaking**.

## A-21. Calls without a session

**Where.** `sewr apply` (`rpcd/ucode/sewr:389-390`) and `sewr-diag run`
(`sewr-diag:156`) answer INVALID_ARGUMENT without `ubus_rpc_session`
(e.g. the `ubus` command on the router); the upload stores bind to `''`
then (`common.uc:236`), so all session-less callers share one.

**Status.** Done. No upload starts without a session (INVALID_ARGUMENT),
and none is the session-less caller's ("feat(sewr): one upload protocol
and size as a whole file's bytes"); api/README.md, "Calls without a
session", lists what refuses such a call ("docs(api): conventions, calls
without a session, checks a schema can't carry").

**Fix.** Document; refuse uploads without a session. **Non-breaking**
(nothing outside uhttpd uses them).

## A-22. What core misreads or never meets

**Where.**

- `sewr-backup restore`: core's last branch reads `files`/`refused`/
  `invalid`, which `restore` never sends (`C/backup.ts:228`).
- `sewr-backup backup` can answer `{ id, size, invalid }`
  (`sewr-backup:387-397`): core takes it as a backup and leaves `invalid` to its caller (`C/backup.ts:93-94`).
- `sewr-cron set_crontab`: UNKNOWN_ERROR can come after the file was
  written (a throw in the restart's callback, `common.uc:155-156`); core
  says "it's as it was" (`C/cron.ts:240`).
- `sewr-packages start` could answer `{ started: true, job: null }`
  (`:714, 725`); core then says it didn't start.
- Core ignores `chunk` and `max` from the uploads (`C/upload.ts:13` has
  its own 36 KiB), firmware's `forceable` on a refusal, packages
  `job.size`: harmless while they match.
- `sewr-logins set`: core always sends `read` and `write`
  (`C/logins.ts:136`), so "absent keeps them" is unused.

**Status.** Done. `sewr-cron set_crontab`'s UNKNOWN_ERROR is said
as "may have been written or not; load it again", not "as it was"
("feat(sewr): version-checked files refuse as conflict, invalid_line,
unreadable"). `sewr-backup`: core's `restore` no longer reads
files/refused/invalid it never gets (an unknown refusal is said as one); a
backup with `invalid` keeps it as `info.invalid`, said in words; busy from
`discard` isn't taken as done ("feat(sewr-backup): refusals, busy and
restarting as refusals, codes for archives"). `sewr-packages start`'s `{
started: true, job: null }` is read as started, and core asks `job` for it
("feat(sewr-packages): refusals for start and uploads, busy with what").
Step 3b did the rest: core uploads in the router's `chunk` (at most its
own 36 KiB) and refuses a file over its `max` before sending ("feat(sewr):
one upload protocol and size as a whole file's bytes"); firmware's
`forceable` on an `invalid` refusal says whether force would do
("feat(sewr-firmware): keep and force default to false, tests as a list,
now on info and the upgrade's answer; core reads forceable from a
refusal"); logins send only the lists a change touched
("feat(sewr-logins): section for name, '' as absent, INVALID_ARGUMENT for
a missing section; core sends only the lists it changed"). Packages
`job.size` was read already (job-log.ts's `more`: ask again at once while
`next < size`). Core follows a TIMEOUT from `start` and `start_untrusted`
(uncertain) with `job`, as it does an unreachable router
("feat(sewr-packages): start takes upload, start_untrusted only its own
arguments, set_feed id, stop refuses starting; core follows a start
TIMEOUT with job").

**Fix.** Core only. **Non-breaking.**

## A-23. Comments that don't match the code

**Where.** `sewr-system:596-597`: `cert`'s reply comment sits above
`rc_local`. `sewr-monitor:490`: kill's comment says `{ killed: true }`;
it also sends `pid` and `signal` (`:296`). `sewr-backup:654`:
`{ restarting }` (it's `{ restarting, rebooting }`). `sewr-packages:1081`
leaves out that `job` may be absent rather than null.

**Status.** Done. `sewr-system`: `cert`'s comment is above `cert` again
("feat(sewr): version-checked files refuse as conflict, invalid_line,
unreadable"); `sewr-monitor kill`'s says `{ killed: true, pid, signal }`
("feat(sewr-monitor): codes for failed parts, refusals for scan, missing
files as { missing }"); `sewr-backup`'s say `{ refused: 'restarting',
rebooting }` ("feat(sewr-backup): refusals, busy and restarting as
refusals, codes for archives"); `sewr-packages start`'s says `job` may be
null ("feat(sewr-packages): refusals for start and uploads, busy with
what"). Each method comment that lists replies now points at its
`api/ubus/*.json`.

**Fix.** Point the comments at `api/ubus/*.json`. **Non-breaking.**

## A-24. Checks a schema can't carry

Not inconsistencies, but worth knowing:

- rpcd checks argument types and names before the plugin runs; integer
  arguments are 32-bit, which is why `kill`'s `start` is a string.
- Byte limits are the router's; JSON Schema's lengths count characters.
- The host name a confirmation needs comes from `reset_info`
  (backup) or `info` (firmware); there's no object-wide way to ask.

**Status.** Done: api/README.md, "Checks a schema can't carry"
("docs(api): conventions, calls without a session, checks a schema can't
carry").
