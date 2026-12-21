# Notifications

Status: design (reviewed twice; findings folded in); steps 1 to 6 built. Web and
terminal share one system of alerts, the counterpart of LuCI's
`ui.addNotification` and header indicators: what needs the user's
attention, shown on every page, each with what to do about it.

## Why

Each client has its own ad-hoc lines today: the terminal shell's one
`notice` string (restage, rollback, a missing go-to) beside its reach and
extension-retry lines (tui/src/shell.tsx), the web shell's separate
banners (offline, extension load failed, a new version of the page, part
of it not loaded, edited in another tab; web/src/shell.tsx). Conditions
sewr already detects show on one page only (a package job, Health's
findings, drift, upgrades on the Overview), or nowhere a user would see
them in time (a job that ends while another page is shown,
`sewrVersionNote` inside the terminal's page list). LuCI raises some of
these on every page; sewr should too, the same way in both clients.

## Model (core)

```ts
type Tone = 'bad' | 'warn' | 'running' | 'ok' | 'info';   // in this order of urgency

interface Notice {
  id: string;            // stable: raising it again updates it, doesn't add one
  tone: Tone;
  title: string;         // one line: "3 package upgrades available"
  detail?: string;       // more, shown when opened
  progress?: string;     // a running task's newest line (apk's output)
  actions?: NoticeAction[];
  lasts: 'until-gone' | 'until-dismissed' | { ms: number };
  dismissKey?: string;   // what a dismissal covers ("upgrades:<set hash>")
  raised: number;        // time: newer first within a tone
}
```

```ts
interface NoticeAction {
  label: string;
  go?: { path: string; query?: Record<string, string> };  // open a page (and what it's opened for)
  run?: string;          // a source's own action by name (Stop, Seen, Try now, Output)
  ask?: Question;        // asked first, as the shell asks (keys.ts Question)
}
```

Urgency is the tone, ties broken by `raised`; there's no separate order.
An action that changes the router either asks first (`ask`) or goes to
the page that does it with what it asks there: "Upgrade all" opens
Packages with the upgrade-all question already asked (its system-package
and strong confirmations, core/src/packages.ts), never runs from the
notice.

`Notices` is a core `Store`: `raise`, `clear(id)`, `dismiss(id)`, the
sorted list, and `fresh` (all but info raised since last read, for what's
announced). Sources raise and clear by id; they never render.

**Dismissals** and the kinds turned off are the login's, on the router
(`sewr prefs`, core/src/prefs.ts: `dismissed`, the dismissKeys, newest
last, at most 150; `notices_off`, the kinds), so a notice dismissed in
the web stays dismissed in the terminal. Both clients read them at
sign-in and with `sewr notices` each minute, and write a key at a time
from a fresh read. Neither client keeps them itself: on a router whose
sewr keeps no preferences (an older one) they last as long as the tab or
the terminal runs. What an earlier version kept (the web's
`sewr.dismissed` in localStorage, removed once copied; the terminal's
`~/.local/state/sewr/dismissed.json`, read, never written) is put in
the account's record the first time it's read. A
kind turned off is stored per kind, not per `dismissKey`: the web turns
kinds off and forgets dismissals on its sewr settings page (System →
sewr settings), where `NOTICE_KINDS` (core/src/router-notices.ts) lists
the kinds that may be; the terminal follows the account.

## Sources

### Gating

Every source has `needs`, as pages do (AccessCheck), checked once per
session with `allowed(access, …)`; a source whose grant is missing is
skipped, never polled, never an error. A session without the packages
grant has no job or upgrades notice. Sources run only while the shell's
`Live` says the router answers and the session is signed in. The table's
`needs` column says which grant each notice takes.

### Polling only while the user is there

rpcd renews a session's timeout on every call it checks, so a poll kept
up forever would keep an open client signed in forever. Polls (the
minute's call, a job's) run only while the client is in use: the window
or terminal has focus, and the user pressed a key, clicked or scrolled
within the session's idle time (rpcd's timeout; the Administration
page's idle setting). Past that they stop until the next input, so a
client left open ends its session as it does now, and the sign-in screen
says why. A job still running when polls stop is caught up on the next
input.

**Changed (review fixes):** a job running or expected is polled whether
the user is there or not (the session can't expire under it then, and
owut's upgrade would otherwise hand over unwatched: a user back after it
got "session expired" instead of the wait for the restart). With no
job, polls stop as above.

### What the router is asked, and how often

One router-side call, `sewr.notices` (in the `sewr` package), answers
the cheap checks at once:

| Part | Only for a session with |
|---|---|
| root has a password (yes/no; never what's in /etc/shadow) | admin (the grant that may set it) |
| rootfs is initramfs | firmware |
| the package job: running, its id, when it ended (not its output) | packages |
| apk-upgradable's count and mtime, when installed | packages |
| sewr-app-owut's check (its file), when installed | firmware |
| an apply through sewr a reboot or rpcd restart left unconfirmed: its token, cause, configs and those changed since (who made it only with History's grant too) | `sewr pending` (settings' read, the app packages' reads) |
| the clock is set (year > 2020, or NTP synced) | the `sewr` read grant |
| a reboot is pending | the `sewr` read grant |
| this boot's id (another than an apply's: the router restarted) | the `sewr` read grant |

rpcd grants whole calls, not parts of a reply: `notices` joins the `sewr`
read group (packages/sewr/root/usr/share/rpcd/acl.d/sewr.json, its
description saying what it reads), and the plugin asks rpcd (`session
access`, for the caller's `ubus_rpc_session`) about each part's grant,
leaving a part out (missing, not false) when the session hasn't it.

**Reboot pending** is a marker, `/tmp/sewr/reboot-needed` (gone on
reboot by itself, being in /tmp): written by sewr's package job when apk
replaced the kernel or a kmod (`kernel`, `kmod-*` installed before and
after it at another version; one newly installed loads now, and isn't), and by sewr-app-owut's upgrade if it ever stops short of
rebooting. Nothing else writes it.

The shell calls it every 60 s while polling (above), on sign-in, after an
apply, and when the client regains focus: one call a minute per client
in use, instead of one per source.

**The package job** is polled fast (1 s, `JobWatch` as now) only while
one runs or is expected (`expect`/`expectNext` after Packages starts
one, or `sewr.notices` says one runs); then back to the minute. One
`JobWatch` for the session, owned by the shell and handed to Packages in
its props (as `ext` is), so the page and the notice never poll twice; on
sign-in after the session ended the shell makes a new one (a watch is
stopped for good, core/src/packages.ts).

**As built (step 3).** Core's `SessionJob` (core/src/session-job.ts)
and `UserActivity` (core/src/activity.ts). Until `sewr.notices` (step 4)
there is no minute's check: the job is asked for on sign-in, when the
user comes back (focus regained, input after the idle time) and when
Packages is opened, and polled each second only while one runs or is
expected. The idle time is the session's timeout less a minute (at least
30 s): the last poll, which renews rpcd's timer, comes before rpcd's own
expiry, so a client left open ends its session about when it would
without polls. The terminal has no focus signal: only keys count there.
The web loads all of it (and the output's dialog) lazily, once the
session's access is known. The notice: running (`…`, the newest output
line as progress; Output, Stop apk asked strongly with Packages' own
question, Packages), ended (ok/warn/bad by its exit status; Output,
Packages; `dismissKey` `job:<id>`; only for a job seen running or
expected here, so an old job raises nothing at sign-in). Output: a dialog
over the page in the web (job-output.tsx's view), in the `!` list's rows
in the terminal. Packages shows the job's status line, how it ended in a
sentence under it, Output and Stop; given no watch (the page on its own,
or the web before the job's code could be loaded), it makes its own,
stopped once the shell's comes.

Health's count stays as it is (after sign-in and applies, not polled);
drift stays the Overview's check, raising its notice when it runs.

**As built (step 4).** `sewr notices` in the `sewr` package (0.1.5;
api/ubus/sewr.json): `clock_set` (the clock past 2020; no NTP state is
read: an unsynced clock past 2020 counts as set) and `reboot_pending`
for every caller, `root_password` (the root line's field empty or not,
nothing else of /etc/shadow), `initramfs` (the last mount on / is
rootfs, tmpfs or ramfs) and `job` (`{ id, running, ended? }` or null:
sewr.apk's `job_state`, moved there from sewr-packages) each only after
rpcd's `session access` says the caller may call sewr-system
`set_password`, sewr-firmware `info` or sewr-packages `job` (the three
asked at once; not queued behind the sewr object's other calls). apk-job
writes `/tmp/sewr/reboot-needed` (only into a /tmp/sewr only root may
use, the file made anew) when the installed
database after apk has a `kernel` or `kmod-*` package that was there
before at another version (review fixes: not one newly installed; not
for a simulation; however apk ended);
packages/sewr/tests/notices.sh checks all of it on the dev container.
Core's `RouterNotices` (core/src/router-notices.ts) is the shells'
source: started per session where the grants allow (`noticesNeeds` in
the first access checks), it asks on sign-in, each minute while
`UserActivity` says the user's there, when the user comes back, and when
an apply ends; method not found (an older sewr) turns it off for the
session. Its job part asks the shell's `SessionJob` again when it
differs from what the watch knows, so a job started elsewhere is polled
fast. Health's count is loaded by it on sign-in and after applies, and
every load (the Overview's too) raises or clears the notice
(`onHealthCount`); drift is still only read by the Overview, each read
and Seen raising or clearing the notice (`onDrift`), whose Seen asks
first and calls `drift_seen` with the key read. The web loads it in the
job's chunk (`startRouterNotices`, its own listeners for the user's
activity); the first load's budget stays 136,000 bytes.

**As built (step 5).** `sewr notices` (still 0.1.5) has two more parts:
`upgrades` for sewr-packages' read (`{ count, mtime, hash }` of
`/var/run/apk-upgradable`, its lines only; `hash` FNV-1a of them; null
without the file, which apk-upgradable keeps only while its check is
on) and `firmware` for sewr-firmware's read (`{ check, enabled }`, null
without sewr-app-owut; `check` the cron's file with each field checked,
`enabled` LuCI's setting, null while unset). Core's
`core/src/update-notices.ts` makes the notices; `RouterNotices` raises
them from each minute's reply. Upgrades: from the part when there
(`dismissKey` `upgrades:<hash>`); with the part null, from
`sewr-packages upgradable` (asked on sign-in and after applies, and
every load of it, the Overview's too, through `onUpgradeCount`) while
the lists are under a day old (`upgrades:l<hash>` of names and
versions). Actions Packages and Upgrade all (offered where the session
may start a job): Packages opened with `?upgrade=all` picks every
upgrade that goes together and asks Packages' own question
(`upgradeAllAsked`: upgrading many's when the page's question has none,
a simulation too), never starting before Yes; the web drops the query
from the address once asked. A notice action may now be an `href` (the
release notes): a link in the web's list, left out of the terminal's
(its URL is in the detail). The opt-in is asked only of a session that
may call `owut-sewr set_check` (in the first access checks); Yes or No
calls it and asks `sewr notices` again; the firmware notices then come
with the next minute's reply, once the first check has run. Once answered, the web's sewr settings
page (Firmware check) turns it on or off with the same call, where the
session may; changing it there clears the opt-in notice.

**sewr-app-owut** (0.1.5, depends on owut): `/usr/libexec/sewr-owut/check`
(ucode), added to root's crontab daily at 04:41 by
`/etc/uci-defaults/90_sewr-app-owut` (`check install`): on an image's
first boot, and through default_postinst on every live install and
upgrade (failing, it exits 1 and so stays to run again on the next
boot), so nothing runs against a build host's crontab. Only lines
naming the script change; the rest of the crontab is kept byte for byte.
The prerm removes the line and the file (`check remove`); apk upgrades
run post-upgrade (the postinst, with PKG_UPGRADE=1) and not
pre-deinstall (OpenWrt's package-pack.mk), so an upgrade keeps the line
and the last check. It runs only with `login_check_for_upgrades` 1 (else removes the file);
skips while sewr's package job runs (sewr.apk's `job_state`) or another
check holds its lock (a directory with its pid, taken over when that pid
is gone, or when none was written twice the limit after); runs `owut
dump -v -v` under `nice -n 19` with a 600 s limit, in a process group
of its own (`setsid`): TERM to the group past it, KILL 5 s later, and
KILL to what's left once owut ended; the shell waits with a foreground
`sleep 1` at a time, so nothing is left sleeping; a run killed otherwise
(exit 137, the OOM killer most likely) is said as such, not as timed
out; writes `/var/run/sewr-owut.json` through a
temporary file and a rename: `ran`, `installed` (build.from.version),
`newest` (build.to.version, owut's version_to), `branch`, `snapshot`,
`latest` (release.branches[].latest, releases only), `series`,
`blocked` and `missing`, `target`, `profile`. A failed run (owut's exit
status, its last ERROR line; no JSON; timed out) keeps the last good
fields and adds `failed` and `failed_at`. **Blocked** is what `owut
check` counts as missing: installed packages, top-level or default, with
no version in `newest` (kernel, libc and libgcc never; `-v -v` gives
packageDB with those flags); removed or replaced defaults only warn in
owut, so they don't block here. **The board in a newer series:** owut's
dump only knows the router's own branch's profiles.json (it fetches the
one for `version_to`), so the check reads, for the newest series after
the router's (and the one before it if the board isn't in that one),
`<url.upstream>/releases/<latest>/targets/<device.target>/profiles.json`
(the same file owut reads, from the download server owut names), with
uclient-fetch under nice and the same limit: the board is in it when
owut's `device.platform` (already mapped from the board name) is a
profile, or the board name (/tmp/sysinfo/board_name) is among a
profile's `supported_devices`. `series.board` null (unreadable) offers
nothing. The plugin `owut-sewr` has `status` (read: the setting and the
check flattened, for the Overview's Firmware check card) and
`set_check { enabled }` (write: set and committed at once, the client
section made if missing; on, the first check started by
`start-stop-daemon -b` with its own pid file, out of rpcd's session,
`started` saying whether it did; NOT_SUPPORTED and nothing changed
without start-stop-daemon, ucode or the check; off, the file removed). The card shows the last good check's age. Notices: "New firmware X available." (info, until
dismissed, `firmware:X`; Firmware, Release notes), "New firmware release
series: X." (info, the same key form), "Firmware X: owut's checks would
block the upgrade." (warn, `firmware-blocked:X`, the missing packages in
its detail), none for a snapshot or with the setting off; and "Firmware
check failing: WHY" (warn, Firmware) when the failures have gone on about
three days (three daily runs): since the last good check, or, with none
yet, since the first failure (`failed_since`, which the check keeps
through failures in a row and drops on success), so a moment's DNS or
WAN error right after the opt-in says nothing. Its `dismissKey` is
`firmware-failed:<day the failures began>`, so a dismissal holds while
the same failure goes on; or "Firmware check hasn't run for N days." when the last good one is over a
week old by the router's clock (`sewr notices`' `now`) whatever the cause (a lost cron line; `firmware-failed:stale-<day>`).
An upstream URL owut gives that isn't plain https is logged and the
newer series isn't checked.
packages/sewr/tests/owut.sh checks the grants, the check against saved
owut output (packages/sewr/tests/owut/: one real dump of 25.12.5 on
x86/64, trimmed, and copies changed from it), the lock, the job skip,
the atomic write, failures, the opt-in's write and the cron line. The
web loads all of it in the job's chunk; the first load is 134,040 bytes
(budget 136,000, unchanged).

**As built (step 6).** `owut-sewr upgrade { version }` (sewr-app-owut's
write, still 0.1.5) runs `owut upgrade -v -V VERSION` as sewr's package
job: the same files under /var/run/rpcd/sewr-packages (JOB, PID, OUTPUT,
STATUS), action `owut_upgrade`, name the version, one at a time with
apk's (busy either way), started by `start-stop-daemon -b` with its own
runner, `/usr/libexec/sewr-owut/upgrade`, which runs only the job the
plugin wrote and passes owut nothing else; sewr.apk's `runner_pid` takes
either runner (`OWUT_RUNNER`), so `sewr-packages job` reads it, `stop`
ends it and the daily check skips while it runs. VERSION must be the
last check's `newest`, newer than `installed`, and not `blocked`
(refused `changed` with the newest, `current`, `blocked` with the
missing packages, `unchecked` for none or a snapshot), and the caller's
session must also have sewr-firmware's `upgrade` (asked of rpcd's
`session access`, else PERMISSION_DENIED): the ACL group can only be
`owut-sewr` (rule 6), and flashing is flashing. `status` says `snapshot`
too. The clients: core's `views/firmware-owut.ts` (`loadOwutStatus`,
undefined when there's no owut-sewr, as for root's session on a router
without the package; `owutOffer`; `startOwutUpgrade`; `OwutUpgrade`).
The Firmware page shows an "Upgrade by owut" card (web) or lines (terminal)
only where `owut-sewr status` answers: the check's verdict and age, the
release notes, Upgrade to X… asked strongly (built with the installed
packages, settings kept, Stop until it's checked, unapplied changes
lost), or, blocked, owut's reasons (the missing packages) and no button.
The job is the session's (`SessionJob`, or the page's own watch without
it): title, output as it comes (the web inline, the terminal its last
eight lines with Output for the rest), Stop owut asked strongly (STOP_OWUT)
until owut prints "Checks complete, image is valid." (or "Installing …
and rebooting"); from then the page goes into the existing wait
(`UpgradeWatch`, `Started.by: 'owut'`: sewr-firmware's status never says
it's upgrading, so the router may answer 90 s instead of 15 before the
wait says it may not have started, and the words say the packages come
back with owut's image). An owut that ends by itself says why (exit
status, nothing to upgrade, stopped), nothing flashed. The job's notice
says it (its page Firmware, Stop owut); the new firmware notice has
Upgrade… first for a session that may (`owutGrant`: owut-sewr upgrade,
sewr-firmware upgrade, sewr-packages job; never for a blocked release),
which opens Firmware with `?owut=upgrade` and asks there. Only the plain
upgrade was built at first; owut's options (packages added or removed, a
root size, the owut section's own shown) are on the page since ROADMAP
§11's UI pass, asked about with the upgrade. Not built: the reboot
marker for an owut upgrade that stops short of rebooting (nothing can
tell that from here).

**Changed (review fixes): the hand-over.** owut (its source, 2026)
prints "Checks complete, image is valid." and then calls sysupgrade at
once (`ubus file exec`, nothing checked of its answer), printing
"Installing … and rebooting..." only once that call returned, whatever
it answered; sysupgrade has procd run `upgraded`, which ends every
process, most likely owut before its last line. So: Stop is refused from
the check line on (sewr.apk's `OWUT_HANDED_OVER`, the clients'
`owutHandedOver`/`jobStoppable`: the same pattern, both lines), as
killing owut then may leave a flash under way; `sewr-packages stop`
also checks the tail again after its signal and answers `refused:
flashing` when owut handed over meanwhile. Whether sysupgrade took the
image is the runner's to say: it outlives the stop's SIGTERM (a handler)
and writes STATUS itself for owut's jobs (stop writes none for them):
`flashing` only when the check line was printed and a process named
`upgraded` runs as owut ends; `handover_failed` when owut said
Installing but nothing runs it; `stopped` when the signal ended owut
before its check line. The page's wait starts on the check line while
the job runs, on a lost job (sysupgrade ended the runner), or on
flashing; a job that then ends otherwise drops the wait with its
outcome ("sysupgrade didn't take it" for handover_failed). The runner
looks for `upgraded` every 0.5 s for 5 s after a hand-over before it
says handover_failed (procd may start it a moment late). Stop's reply
for owut's job waits up to 2 s for the runner's STATUS and says what it
wrote (stopped, flashing as refused, or ended), else whether owut had
handed over. A runner that hangs (it waits for owut, which the signal
ends) is only ever seen as `lost` once its process is gone: stop writes
no STATUS for owut's jobs, and nothing else ends them. A running job
keeps an idle session's polls going for at most 30 min past the last
input (`JOB_KEEPALIVE_MS`), then the idle pause applies.

**Changed: packages from other feeds (sewr-app-owut 0.1.7, sewr 0.1.9,
sewr-web 0.3.3).** owut (late 2026) adds the router's other feeds (each
line of `/etc/apk/repositories.d/*.list` but distfeeds.list that starts
with http) to the build request, and OpenWrt's sysupgrade server
refuses any ("Repository not allowed", 400): no image can be built for
a router with a custom feed. So the check dumps with
`--repositories-mode disable` where owut has the option (only OpenWrt's
versions count, as for the image), and an installed top-level or
default package with no version there that one of those feeds has (its
`index.json`, owut's `replace(url, "packages.adb", "index.json")`; at
most 8 feeds, each URL a plain `https?://host[:port]/path/packages.adb`)
goes into `reinstall: [{ name, feed }]` (at most 64), not `missing`:
it doesn't block. A feed whose index can't be read adds nothing, so its
packages stay missing. The upgrade's runner runs owut with
`--repositories-mode disable` (where it has it), adds those packages to
`-r` after the job's own (one `-r`: owut takes it once), and passes `-I`
a first-boot script it writes to `owut-reinstall.sh` in the jobs'
root-only directory (0600). The set is the check's, each entry checked
again at run time: a name apk takes, installed, not in the job's
remove, its feed still listed. The script holds only names and feed URLs
(owut sends it to the server, which builds it in as
`/etc/uci-defaults/99-asu-defaults`), all single-quoted and of the
check's shapes. It starts a job of its own (`setsid`, fds to
/dev/null) and ends 0, so uci-defaults deletes it. The job gives up if
a feed isn't in `/etc/apk/repositories.d` any more. Otherwise it asks
each feed's `packages.adb` (uclient-fetch, 15 s) every 30 s, up to 120
times (about an hour), and once they answer runs `apk update && apk add
-- NAMES`, by name only. It logs to syslog as `sewr-owut-reinstall`.
The feeds' lines and keys must survive the flash (`/etc/sysupgrade.conf`
or a package's conffiles): the script doesn't make them. `owut-sewr
status` says `reinstall` and `reinstall_feeds` (names, URLs, each a
line), and the Overview's card a row for it. `upgrade` is refused
`configured` when the owut section sets `remove` and there are packages
to reinstall. `sewr notices` passes `reinstall` on, the firmware notice
says the packages are left out and reinstalled after the restart, and
the Firmware page says it in its verdict and its question. The
question then drops "(sewr included)", since sewr and sewr-web come
from such a feed too. Until the job has run, the router has none of
them, the web UI included. A feed whose name only DNS served by one of
them resolves never answers, and the job gives up after the hour.

packages/sewr/tests/owut.sh checks the call's
grants, refusals, busy, the stand-in owut's arguments, output, exit
status and stop; the first load was 134,354 bytes then (budget 136,000; 138,000 since A2, below).
It also checks how the check sorts packages from other feeds (two
feeds, an index that can't be read, URLs not of the plain shape), the
runner's command line and script (from the test's check, feeds and
installed packages, with an owut with and without the option, more than
64 refused), and the script as uci-defaults runs it, with stand-ins for
setsid, uclient-fetch, apk and logger.

### The notices

| Notice | From | Needs | Tone, lasts | Action | LuCI's |
|---|---|---|---|---|---|
| Package job running | `JobWatch` | packages | running, until gone | Output, Stop (asked), Packages | none (the page only) |
| Package job ended | `JobWatch` | packages | ok/warn/bad, until dismissed or Packages opened | Output, Packages | none |
| Package upgrades available | `sewr.notices` (apk-upgradable) or the lists sewr read | packages | info, until dismissed (this set) | Packages, Upgrade all (on Packages, asked there) | luci-app-apk-upgradable |
| New firmware available | `sewr.notices` (sewr-app-owut) | firmware | info, until dismissed (this release) | Firmware, release notes | attendedsysupgrade |
| Firmware upgrade blocked (owut's checks) | `sewr.notices` (sewr-app-owut) | firmware | warn, until dismissed (this release) | Firmware | none |
| Check for new firmware? (the opt-in, once) | setting unset (sewr-app-owut) | firmware, write | info, until answered | Yes / No: sewr-app-owut's call, saved at once | attendedsysupgrade's modal |
| Root has no password | `sewr.notices` | admin | bad, until gone | Administration | header banner, every page |
| Running from initramfs | `sewr.notices` | firmware | bad, until gone | Firmware | header banner |
| Reboot needed | `sewr.notices` | sewr | warn, until gone | System (reboot) | none |
| Clock not set | `sewr.notices` | sewr | warn, until gone | System (time) | none |
| Health problems / warnings | `loadHealthCount` | Health's | bad/warn, until gone | Health | none |
| Configs changed outside sewr | `DriftCheck` | sewr-settings read | warn, until gone (Seen clears it) | Overview, Seen | none |
| Can't reach the router / answers again | `Reachability` | none | warn until back; ok 5 s | Try now | reconnect modal |
| Rolled back / restaged / restage failed | restage | none | warn, until dismissed | Changes (web); the bar's list (terminal, when changes were staged again) | rollback notification |
| Extension load failed | startup | none | warn, until gone | Try now | none |
| Extensions not allowed / missing | ext list | none | info, until gone | Packages | none |
| sewr's packages differ in version | `sewrVersionNote` | none | warn, until dismissed (this pair) | Packages | none |
| New version of this page / part not loaded (web) | web shell | none | warn, until gone | Reload | none |
| Edited in another tab (web) | edit lock | none | warn, until gone | Edit here | none |
| An outside tool's rollback (terminal, `external:TOOL:RUN`; the web's bar shows it) | `ExternalRollbacks` (`sewr pending`, told by `sewr.notices`' `external`) | sewr pending | warn while pending or overdue, running while it restores, info for an end (10 min), bad for a failure; until gone (a dismissal lasts for that run) | none (sewr can't confirm or undo it) | none |
| An apply through sewr a reboot or rpcd restart left unconfirmed (`unconfirmed`) | `sewr.notices`' `unconfirmed_apply` (core's unconfirmed.ts) | sewr pending (who applied only with sewr history's grant) | warn, until dismissed (that apply: `unconfirmed:<token>`) | none (nothing can confirm or undo it now) | none |

The opt-in's Yes and No don't stage: `attendedsysupgrade` isn't a config
sewr's bar applies, so sewr-app-owut has a call that sets and commits
`login_check_for_upgrades` at once (and runs the first check on Yes);
only a session that may write it (sewr-app-owut's write grant) is asked.
The web's sewr settings page has the same switch afterwards.

**Outside rollbacks** (docs/external-tools.md, A, "Showing it"; how
often `pending` is asked is there, "As built (A2)"): the web shows them
in the pending-changes bar (its lines; Apply described by "Applying is
blocked…" and doing nothing), not in the notices; the terminal on the
notice line, one notice per entry and run (`external:TOOL:RUN`), its
countdown first and raised again each second with the time it was first
raised (so it keeps its place), and the bar's blocked line. Its source
is core's `ExternalRollbacks` (external.ts), in the web's
`session-job.tsx` chunk with `startRouterNotices`, which now starts for
a session that may ask `sewr pending` even without the notices, Health
or drift grants, and so adds its activity listeners (keys, pointer,
focus) for such a session too. The first load's budget was raised to
138,000 bytes for A2 (the bar's blocked Apply and live region, and the
apply refusal naming the tool): 136,277 as the build's guard measures
it, 140,320 bytes as the index file ships (the preload map is put in
after the guard).

**An apply left unconfirmed by a restart** (docs/external-tools.md, C,
"The notice"; its words and what was read into them under "As built
(C2)"): raised from each `sewr notices` reply that has the part, so it
asks nothing more, and cleared once the part is null (or one this
client can't read). Its kind is `unconfirmed`, not in `NOTICE_KINDS`
(it can't be turned off, only dismissed for that apply); a later apply
left unconfirmed has another token and shows again. The configs and who
applied are the router's text, checked again in core as an outside
tool's label is. The time of the apply is this client's clock less the
router's `applied_age`, worked out when it first comes and again when a
reply moves it by more than 2 minutes (the router's clock set by NTP
since; a reply a few seconds off never changes the words, which would
make it new and say it again), with the day when it wasn't today. A router whose sewr predates it sends no
part: nothing shows. It's in the web's `session-job.tsx` chunk with
the other router notices; the first load grew only by the bar's and the
Reboot question's new words (136,606 bytes as the guard measures it,
136,775 with the review's fixes; budget 138,000, unchanged).

**Stays where it is:** the session ending (the sign-in screen says why),
staged changes, the bar's findings and apply notes (the bar, where Apply
is; LuCI's "Unsaved changes" indicator), form notices (the form), one-off
results (a reboot asked for, "no changes to apply"), and low flash (a
Health finding already, `flash-low`; it raises Health's notice).

## Showing them

The line (the terminal's row, the web's summary) shows the most urgent
`bad`, `warn` or `running` notice; `info` ones (upgrades, new firmware) only count. The count is all
notices, `info` included.

**Terminal.** One row above the keys line on every page, in place of the
`notice`, reach and extension-retry rows the shell has now (it counts one
row where it counted up to three; tui/src/shell.tsx `used`): the notice
in its tone's colour, `…` while running, its progress after it, `· n
more` at the end, cut to the row (the reach text wraps today; it won't).
No row when there's nothing to show.

`!` (a shell key, in `SHELL_KEYS`; no page, the bar or a question takes
it) opens the list in the page's rows, as `L` opens the bar's: each
notice with its detail and actions; Enter runs the action under the
cursor, `d` dismisses, Esc or `!` closes. A job's output opens from its
notice. While a question or a field has the keys, `!` is theirs (typed,
or nothing), as every shell key is. The page list's notes (versions,
extensions) move here.

**Web.** Under the header on every page while there are notices, a
`<details>` whose summary is the most urgent notice's line and how many
more (the count when all are info), the same shut or open; open, that
notice's detail and actions, then the rest with their lines, each with
dismiss; Escape shuts it, focus back on the summary. Two live regions:
`role=status` for `warn`, `role=alert` for `bad`, announcing a notice
when it's raised (`fresh`), never its progress, so a job's output isn't
read line by line, and emptied once that notice is gone. Notices raised
together (sign-in's, from one `sewr notices` reply) are collected until
the next frame and the most urgent of them said, so a later warning
never cuts off a bad one's alert. The
shell's existing banners and their own `role=status` go. A job's Output
opens in a dialog over the page (the same output view Packages has,
web/src/job-output.tsx), from the notice or the list.

**Packages.** The job keeps a one-line status on the page (title, how it
ended, Output); the output opens from that line or the notice.

## Settings

- Online firmware check: asked once (the opt-in notice), then on the
  sewr settings page (the web's and the terminal's); stored on the router
  in uci (both clients and LuCI agree), with its interval; the router's
  cron does the checking.
- Watching the configs for changes outside sewr's Apply: started on the
  sewr settings page (the web's and the terminal's); the Overview says
  only what changed, or that a watch stopped (Start watching then).
- Package upgrades: apk-upgradable's check when installed; otherwise the
  upgrades sewr reads when the lists are fresh.
- Per notice kind: shown, list only, or off (a dismissal for good).

## Order of work

1. **Store and terminal, no new polling.** Core `Notices`; the terminal
   line and list (`!`); the existing terminal lines moved in: notice
   (rollback, restage, go-to), reach, extension retry, the page list's
   notes. Dismissal storage. Nothing new asked of the router.
2. **Web on the same store.** The notices' details, two live regions; its
   banners moved in (offline, extension, reload, part not loaded, edit
   lock).
3. **The package job.** `JobWatch` to the shell, two speeds, handed to
   Packages; the job notice; Packages' one-line status.
4. **`sewr.notices`** (router side, the `sewr` package; its ACL entry and
   per-part grants): root password, initramfs, clock, reboot pending
   (and the package job writing the marker), the job's state for the
   minute poll; polling only while in use; Health's count and drift as
   notices.
5. **Upgrades and firmware.** apk-upgradable's file; `sewr-app-owut`
   (its cron check, the opt-in) and the firmware notices.
6. **Firmware upgrade by owut.** The Firmware page runs `owut upgrade`
   as a job, sewr-app-owut's call.

1–2 change nothing on the router and poll nothing new; 3 polls fast only
while a job runs (and the user is there); 4 adds one call a minute per
client in use.

## The firmware check

By owut (OpenWrt's upgrade tool, in the feeds from 24.10; it builds an
image with the installed packages on the sysupgrade server), wrapped by a
package of its own, `sewr-app-owut` (depends on `owut`), as the other
`sewr-app-*` wrap theirs. Without it there's no firmware notice and the
Firmware page is as now.

- **The check:** the package's cron runs `owut dump` (daily, and once
  when turned on) and keeps what sewr needs of its JSON in
  `/var/run/sewr-owut.json`: installed version, the newest on the
  router's branch (owut's `version_to`), the newest of every branch
  (`release.branches[].latest`), whether owut's checks block the upgrade
  and why (missing packages, changed defaults), when it ran. Its exit
  status says nothing (0 when its checks fail): only the JSON counts.
- **The notices:** `sewr.notices` reads that file. A newer release on the
  branch: "New firmware 25.12.6" (info, until dismissed for that
  version). A newer release series (as LuCI's alert offers: its stable
  after old stable), only when the board is in it: info too. Blocked:
  warn, with owut's reasons. A snapshot is never offered one (as LuCI).
  Release notes: `https://openwrt.org/releases/<branch>/notes-<version>`.
- **The setting** is LuCI's, `attendedsysupgrade.client.login_check_for_upgrades`
  (owut shares attendedsysupgrade-common's config), so turning it on or
  off in one turns it in both; unset, the opt-in notice asks.
- **Cost and care:** `dump` downloads and parses package indexes and asks
  the sysupgrade server, megabytes of memory on a small router: once a
  day by cron (`/etc/cron.d`-style entry the package installs and its
  prerm removes), never per page view. The cron script skips the run
  while an apk job holds sewr's job lock (packages/sewr's apk-job), runs
  owut at low priority (`nice`) under a time limit, writes the file
  atomically (a temporary file, then a rename), and records a failed run
  ("failed: why", when) so a stale or broken check shows as such.
  initramfs is `sewr.notices`' to say; owut refuses there.
- **Later, the upgrade itself:** the Firmware page shows owut's check and
  runs `owut upgrade` as a job (output as it comes, Stop), into the
  page's existing wait for the reboot. A step of its own, after the
  notices.

## Desktop notifications

Off until turned on from the list, and only for what's worth an
interruption: a job that ends (or fails), the router lost or back; never
`info`.

- Web: the Notification API through the service worker (web/src/sw.ts,
  which only caches the app's files today: new code there, a message to
  show one and a `notificationclick` that focuses the tab), while a tab
  is open (nothing polls with none open). Service workers and
  notifications need HTTPS or localhost; on a plain-http router the
  setting says so instead of asking. Each carries a `tag` of the router
  and the notice's `dismissKey`, so the same event from several tabs is
  one notification.
- Terminal: the bell, and OSC 9 / OSC 777 where the terminal takes them;
  rung by the client that has focus, if any (another terminal on the
  same router doesn't ring too).
