# sewr

A web and terminal client for OpenWrt that talks to the router over ubus:
uhttpd's `/ubus` JSON-RPC endpoint and rpcd's ACLs. The router renders no
pages; only uhttpd and rpcd run there.

```
client/  @sewr/api: ubus client, sessions, UCI staging, apply/rollback, uploads,
         jobs, typed calls from ../api/ubus (no deps; for other clients too)
core/    loaders, forms, controllers, view models, sewr's words (no deps but client/)
web/     Preact single-page app → ../packages/sewr-web/htdocs/ui (the sewr-web OpenWrt package)
tui/     Ink terminal client, bundled to tui/dist/sewr.mjs (npm `@sewr/tui`; tui/sea.ts: executables)
e2e/     browser smoke test and the client's end-to-end check
```

The router side (rpcd plugins and the ACL both clients use) is the sewr
package, `../packages/sewr/`. `sewr.json` in its ACL lists every ubus call
the clients make.

## Develop

Node ≥ 22.18 and pnpm.

```sh
pnpm install
pnpm test                 # core and terminal tests (node --test, no build step)
pnpm typecheck
pnpm e2e                  # browser smoke test against the dev container (see Testing)
pnpm dev                  # web UI on localhost:5173, /ubus proxied to the dev container on :8188
SEWR_TARGET=https://192.168.1.1 pnpm dev   # … or to a router
pnpm tui -k 192.168.1.1   # terminal client (-k: accept a self-signed certificate)
pnpm tui --demo           # … without a router (see The terminal client)
pnpm build:web            # → ../packages/sewr-web/htdocs/
pnpm build:themes         # → each theme package's htdocs/
```

The OpenWrt SDK packages the built files (see `../CONTRIBUTING.md`). The
dev container (`../dev.sh up`) links them in place; link again after
`pnpm build:web` (`../dev.sh reload`), since asset names change.

## Architecture

Both clients share everything but layout.

- **The protocol** is `client/` (`@sewr/api`, its own
  [README](client/README.md)): what any client needs to talk to sewr
  correctly, with nothing of sewr's UI. Core imports it by path
  (`core/src/client.ts`, so `tools/sewr-ext-check.ts` runs with nothing
  installed) and re-exports it; the web and terminal clients import both
  from `@sewr/core`. Core's `Changes` is the client's `StagedChanges` in
  sewr's words.
- **Controllers** (`core/src/controllers.ts`) hold what a page does:
  polling, access checks, loads, probing an unreachable router,
  confirmations. Each is a `Store` (`client/src/store.ts`) with `getState()`
  and `subscribe()`.
- **View models** (`core/src/views/`) hold what a page shows, every value
  already text. A screen only lays out its view model.
- **Hooks** are written once (`core/src/hooks.ts`) and bound to Preact
  (`web/src/hooks.ts`) or React (`tui/src/hooks.ts`).
- **Pages** come from core's catalog (`core/src/pages.ts`: path, title,
  group, the ACL the session needs). Each shell asks rpcd about every page
  at once and lists only those the session may open: one `session access`
  without a check hands out the session's whole ACL, which the client
  matches as rpcd does (`client/src/access.ts`, `aclAllows`); a check it
  can't answer the same (an rpcd that doesn't hand it out, a pattern with
  `[`) is asked of rpcd on its own, and fewer than `ACL_FROM` checks are
  asked one by one. `pnpm e2e:acl` holds its answers against rpcd's for
  every dev login.

The web build puts what the first page needs in one chunk (`vite.config.ts`,
the `$initial` group); the build fails if it carries a core or client
module not in `FIRST_LOAD_CORE` or `FIRST_LOAD_CLIENT`, or exceeds
`FIRST_LOAD_JS_BUDGET`. What the admin Overview loads right after
sign-in, with no extensions (the session job, the tiles, Health's count,
the drift card, the theme: `web/dev/files.ts`, `AFTER_SIGN_IN`), has a
budget of its own, `AFTER_SIGN_IN_JS_BUDGET`, and the build fails over it
too: a page's export the session job or the Overview needs lives in a
module of its own (`package-job.ts`, `firmware-common.ts`), so the page's
chunk loads only when the page opens. The session job and all it imports
are one chunk (the `session-job` group), as every session loads them.
`node web/dev/size.ts` reports sizes, both budgets' included.
The search loads none of the forms: it reads the built-in forms'
sections, fields and help from an index the build makes from the forms
themselves (`web/dev/search-index.ts`, `virtual:sewr-search-index`:
core's `searchForms()` written out with the `t` calls that word it), and
a result's page loads when it's chosen, as navigation loads it. The
terminal reads `searchForms()` as it is; `core/test/search-index.test.ts`
holds the two the same, and the results, in English and another language.
`core/test/startup.test.ts` pins the startup requests, and those right
after sign-in: a load two parts ask for at once is shared while under
way (`core/src/shared-load.ts`: Health's count, the lists' upgrades;
nothing kept after it), and the calls made in the same moment go in one
request (the client's `merge`, `client/src/ubus.ts`, on in both clients:
the session's job, the login's preferences, `sewr notices`, a page's
loads; each call's failure its caller's). uhttpd before 2026-08 (OpenWrt
25.12 and older) leaves Nagle on, so every reply on a reused connection
ends about 40 ms late (the client's delayed ACK), and a browser opens six
connections to it at most: one request is one such wait. A call that
takes long on the router (`rc list`) or an action goes alone (core's
`apartCall`, `core/src/load.ts`), since uhttpd runs a batch's calls one
after the other.
A page opened again this session starts from its last data
(`core/src/page-cache.ts`: in memory only, one session's, by the
session's id and a key per loader; cleared on sign-out, expiry and a new
sign-in). A poll or load is kept when its page names it
(`usePoll`'s and `useLoad`'s `cache`, `{ session: ubus, key }`: the
Overview, Wireless clients, Routing, Startup; Health's check, by its
controller, its services' read taking 5 s more where one is down, and
no fix staged from the copy), a settings form always
(`settingsFormHook`, by its definition, or `cacheKey` for one made anew:
Wireless, Interfaces); a loader without a key isn't kept. The copy is
`stale` until the page's own first load answers: the web marks the page
or form `aria-busy` (dimmed), the terminal says it's loading; a poll's
`prev` is never the copy (rates, the tiles' and the signal chart's
samples wait for the poll's own), and a stale form takes no edits
(`settling`; FormState refuses them, and Save). A page's access answers
are kept the same way (`AccessController`, by its checks), so a revisit
isn't held behind its access check; asked again, the same answers change
nothing.
A page is laid out before its replies, not a whole-page "Loading…": a
screen draws its cards' headings at once, each `Pending`
(`web/src/parts.tsx`: `aria-busy`, "Loading…", a table's head as
`TableFrame` where it has one) or a `Card` of core's `PENDING` section
(`core/src/load.ts`), filled in place as its reply comes; a settings
form its sections' cards (`settings.tsx`); a page whose code, data or
access is on its way and has no layout of its own yet, `PagePending`,
its first card headed by the page's title (core's catalogue). The
terminal the same: `tui/src/parts.tsx`' `Pending` (the sections'
headings, each loading: Overview, Wireless clients, Routing) and a
form's sections' headings, its page's own lines and keys working
meanwhile; a list page keeps its "Loading…".
In the web those stages are seldom seen: a page opened while another
shows is drawn hidden, the other kept up (the menu's mark already on
the new one, a line at the window's top after 0.12 s), and shown in one
step once it's ready, or after 0.3 s as it is (`web/src/held-page.tsx`,
in the shell; what decides, `held-watch.ts`, loaded after the first
page). Ready: no card loading (a `.card` `aria-busy`, or a "Loading…"
marked `data-loading`: `Loading`, a block's; a page busy over its kept
copy has its data) and, if the page was left before in this tab, each
of its blocks then (a `.page`'s children: a card by its heading, a
note) there again, so one that only shows once a reply says so (the
Interfaces page's notes of what packages add) is waited for too
(`sewr-layout` in sessionStorage: a page's height, its cards' by
heading, its blocks; the last 40 pages). Shown before it's ready, the
page keeps those heights, its own and each loading card's, until it is,
so nothing under a card moves when its reply comes. "Loading…" shows
only after 0.3 s (`base.css`; at once on a page shown after its wait).
A search result's setting isn't held for: its page shows at once, to be
scrolled to. A screen's own loading text is `Loading` or carries
`data-loading`, or the page counts as ready without it.
The terminal does the same (`tui/src/held.tsx`): the next page drawn
out of sight (`display` none) and without keys, the last one kept up
(its keys none meanwhile either) until the next has no "Loading…" for
40 ms, or 0.3 s has gone by; no memory of a page's parts. Its
"Loading…" is `Loading`, which counts itself (a note whose text is
`LOADING()` is drawn as one: `noteLines`; one over a kept copy is
`stale` and doesn't count), a blank line for its first 0.3 s. The
tests set both waits to 0 (`tui/test/register.ts`; `held.test.tsx`
sets its own).
Before the app's script runs, the page is its layout, not a blank page:
the build writes the shell's frame and the sign-in page's into
`index.html` as templates (core's `shell-boot.ts`, `vite.config.ts`),
and an inline script after them, run once the stylesheets are in, puts
one in `#app`, `aria-busy` until the app has rendered. With a stored
session the shell's: the menu as the shell last listed it (`sewr.menu`:
the session's id, the groups' keys and titles, the pages' paths and
titles; written once the session's and the packages' pages are known,
gone at sign-out and expiry), the current page marked and its title on
`PagePending`'s card (a page not in it: no title), the search and menu
as the theme's switches say, `data-nav` measured as `nav-mode.ts` does;
else the sign-in page. Its words are the app's first render's English,
the menu's as listed. The app's first render is the same markup (the
shell shows the kept menu until its own is complete), so `render` takes
it over element for element: it reads the elements' attributes and makes
them the app's, which `hydrate` doesn't; `data-nav` it drops is set again
before the frame paints. Focus stays put (a skip link used before the
script keeps `main` focused). The script is inline, so not in
`FIRST_LOAD_JS_BUDGET`: some 2.7 kB of `index.html`'s 6.9 kB.
`core/test/shell-boot.test.ts`, and the e2e smoke: the sign-in page and
a deep page reloaded, no element of the frame replaced.
A page's code loads before it's opened: one `pointerover` and `focusin`
listener on the shell's layout (the nav's links, the search's results,
the dialog's too: `data-path`) starts the page's import, once
(core's `preload.ts`), only for a page `canRead` allows. Each screen's
import is a `retryable` (`pages.ts`, plugin pages' in `extensions.ts`),
so the navigation takes the one under way or done, and a preload that
failed shows nothing: the next hover or the opening asks again, under
another address, and reports as ever (`onChunkError`). A touch's pointer
doesn't preload (`pointerType`): its pointerover comes with the click,
so it would start the same load for nothing, and a delay a click
cancels would just be the click's. `core/test/preload.test.ts`; first
load +478 bytes.

### Settings, staging and applying

A settings page is a form definition in core (`core/src/system.ts` is a
simple one; `dhcp.ts`, `wireless.ts`, `interfaces.ts` and `firewall.ts`
show repeated sections, dependent fields, variants, locks and cross-row
checks) rendered by `web/src/settings.tsx` and `tui/src/form.tsx` through
`FormState`. Every keystroke works out the whole form's changes and
checks again, so a check that looks for its row's values on the other
rows finds them with `rowsBy` (the rows by key, made once for every row
checked), not a scan of the rows for each. Each row's view is made
anew every time and compared with its last as a whole (`same()`): one
that shows the same is the last object again, so the web's form draws
only the rows whose view, props or language changed (`SameRow` in
`web/src/form.tsx`, its handlers the same functions every time), and an
edit that changes another row's check (a duplicate MAC address) changes
that row's view without saying so.

- Save stages options (`uci set`). The bar applies everything staged with
  rollback through the rpcd plugin `sewr` (`apply`, `pending`, `confirm`,
  `rollback`); unconfirmed, rpcd restores the old configuration after 90 s.
  A reboot or an rpcd restart before then keeps the changes (rpcd's
  rollback is in RAM): the bar and the Reboot question say so, and the
  next sign-in shows a notice (`core/src/unconfirmed.ts`).
  There's no plain `uci commit`.
- The pending apply uses LuCI's slot, so LuCI and sewr see each other's.
- UCI names anonymous sections by position, so Save rereads what it
  changes and refuses on a difference, and staged configs are snapshotted
  (`core/src/snapshot.ts`) and checked again before applying.
- Before applying, the bar says what applying does to the client's
  connection, Wi-Fi and SSH (`core/src/apply-notes.ts`), and what the
  staged network, DHCP, firewall and Wi-Fi settings get wrong that the
  committed ones didn't (`core/src/preflight.ts`, against the plugin's
  `sewr committed`; without it, nothing). The checks cover settings in
  the forms sewr's pages write: sections edited elsewhere in other forms
  aren't checked. Up to three findings show in the bar (in the terminal,
  as many as the page's rows leave room for), all of them in its list
  (the terminal's `l`, the web's Review). Neither holds an apply; the web
  loads both only once something is staged, with the site, in one
  request.
- Applying samples what the session may read of the router's health
  (`core/src/health.ts`): each interface up with an IPv4 default route
  (`network.interface dump`, `network.device status`), DNS on the router
  (`sewr-diag`'s nslookup of `downloads.openwrt.org`: applying looks it
  up) and the core services procd runs (`rc list`: dnsmasq, odhcpd,
  dropbear, uhttpd, sysntpd, log).
  - Before applying, what the staged changes switch off on purpose is
    left out (`healthOff`, a fixed table): sysntpd with NTP off, or no
    server left while not serving time; dropbear, uhttpd and dnsmasq once
    every instance is off as its init script reads it (dropbear's
    `enable` 0, uhttpd's `enabled` 0, a dhcp `dnsmasq` section's
    `disabled` 1) or removed, or, the config unread, as soon as one is;
    an interface's route with `defaultroute` 0, `disabled` 1, `auto` 0,
    `proto` none, the interface removed, or its gateway removed while it
    stays static (or with the staged network config unread); the
    interface of a static
    route added, changed or removed that is or was an IPv4 default route
    (`0.0.0.0/0`, or `0.0.0.0` with netmask `0.0.0.0`); the interface of
    a WireGuard peer turned off, not routing its allowed IPs, removed, or
    whose allowed IPs change while they had `0.0.0.0/0`; the networks of
    a Wi-Fi uplink (STA) turned off, removed, made an access point or put
    on another network, or of its radio turned off. A network change to
    a section whose type can't be read (not added by the change, and in
    neither the staged nor the committed config) leaves out every route,
    unless it's one of the interface's own off switches above
    (`defaultroute`, `disabled`, `auto`, `proto`, a removed gateway: they
    name the interface by the section); removing such a section leaves
    out every route. So does a Wi-Fi section of a type that can't be read
    turned off, removed, or changed in `mode` or `network`.
  - After the plugin's holdoff (4 s) it samples, a sample at most 10 s
    (the reads, `rc list` and nslookup each in a request of its own), 5 s
    after the last one ended, while a sample can still end 40 s after the
    holdoff and 20 s before the rollback: with a quick router the last
    one starts about 35 s after applying. As soon as a sample has every
    check that passed before passing, it confirms (the web), or says what
    still works (the terminal).
  - A check that never passed in those samples and failed with a certain
    answer in two of them has stopped working: the web says what, with
    Keep anyway and Undo now, and the terminal beside its question, which
    still waits for `y`. Both sample on until 10 s and a sample before
    the rollback, saying what's back; the web confirms by itself once a
    sample has everything back, unless the user acted or the router says
    the apply no longer waits (sampling stops once this client sees the
    apply end).
  - Only what the router says for certain fails: an interface netifd
    brings up or that waits for its link, DNS refusing while dnsmasq
    restarts or before the uplinks are back, a timeout, a refusal or no
    access is uncertain and counts for nothing. A check that gets no
    certain answer holds the web's confirm until the samples end, without
    a claim. A sample the router doesn't answer, no check that passed
    before, or no time for a sample: it confirms as without the checks.
  - What passed before is kept in browser storage by the apply's token
    until it ends (and dropped at sign-out): another tab of the session
    never confirms that apply by itself, but asks; the tab that applied
    it, reloaded, finds its own mark (session storage) and samples it
    again, but confirms by itself only on a sample with everything that
    passed before passing (what it saw before the reload may have been
    bad, and the time left too short to tell): otherwise it asks, and
    samples on. With its mark but not what passed before (storage failed,
    or holds another apply's), it asks, unchecked. The probe loads with
    the notes, never on the first page load.
- Applies made and confirmed through the plugin are recorded on the
  router (`sewr history`, the `private-sewr-secret-history` group;
  procedures.md, History), with which client applied (`ChangesOptions`'
  `client`: `web`, `terminal`). The History page (`core/src/history.ts`,
  `views/history.ts`) lists them and stages one's reverse as ordinary
  changes, all or nothing, refusing where a change can't be put back
  exactly (a section removed, retyped or moved, or changed since: an
  anonymous one is found by its name, its place and type, and every
  option it had), then reads what it staged back. Staged wrong, or a
  call failing part way, it takes back only configs holding nothing but
  its own changes; any other (another tab's edits there, the link gone)
  is marked risky and said, never claimed clean.
- The Overview says which configs changed outside sewr's Apply
  (`core/src/drift.ts`, the plugin's `sewr drift`: the `sewr` group,
  names only; procedures.md, Drift): "Changed outside sewr's Apply" only
  for those the router says no apply through sewr may have changed, the
  others "Changed, maybe by sewr's Apply", each with why; a watch that
  stopped is said. Mark as seen (`drift_seen`, `sewr-settings` write),
  asked first, sends the key of what was shown and says what came of it;
  a conflict shows it again. Nothing is offered while an apply waits, nor
  while a config can't be read (said). Nothing is said with nothing to
  say, nor, never watched, unless the session may start watching. Its
  two access checks ride the shell's first request (`driftNeeds`); the
  Overview then asks `drift` once per visit, never polled, and again once
  an apply it followed has ended. The web's card is a chunk of its own
  (`web/src/drift.tsx`), after the System card; the terminal's lines
  take only rows the leases can spare, by priority, else they're one
  System fact (`s` asks, then Mark as seen).
- The Health page says what's wrong with the router as it is now, only
  where certain. `core/src/health-checks.ts` checks the settings, as
  committed (`sewr committed`), keeping to the forms sewr's pages write
  (`uci-forms.ts`' allowlist, and one for dropbear, uhttpd and the NTP
  section):
  - preflight's checks (a zone naming a network that isn't there left
    out: a factory config's wan6 on a router with one port);
  - a zone that masquerades with input ACCEPT, and a rule opening SSH's
    or uhttpd's port to one, where the server is set to listen on every
    address of a family the rule takes (uhttpd's `0.0.0.0:80` IPv4 only,
    `[::]:80` IPv6 only), unless a rule fw4 checks first may reject or
    drop it, a port forward from the zone may take it, a rule there isn't
    read, or an include is there; only where every zone is read, the
    zone's networks are in no other zone, each has a device, and no zone
    before it has a network on one of those devices (fw4 jumps to the
    first). `e2e/health-fw4.ts`, run by `preflight-fw4.sh`, checks every
    claim against fw4's own parse;
  - a zone that doesn't masquerade, with input ACCEPT and rules for DHCP
    (UDP 67) and DNS (UDP and TCP 53);
  - root's SSH password sign-in while root has a key whose first line
    has no options (`sewr-system keys`; dropbear takes a key's first
    line);
  - a radio on with a Wi-Fi network on and no country, no radio having
    one; under 1 MiB free on the root file system (`system info`).

  The Overview's count (`views/health-count.ts`) is these alone: one
  request (`sewr committed` of seven configs, `system info`,
  `sewr-system keys`), once its own data is in, once per visit and after
  an apply it followed, never polled; a chunk of its own on the web, a
  System fact in the terminal (`h` opens the page).

  `core/src/health-page.ts`, which only the page loads, adds the core
  services (`services.ts`' list): enabled, its config saying it runs
  (`health.ts`' off switches), not running in two `rc list` reads 5 s
  apart, no apply waiting (`sewr pending`) and the router up 2 minutes,
  each read a request of its own with `health.ts`' limit. And SSH's fix,
  a `uci set` staged for the bar, offered only where certainly safe
  (`fixWithheld`), never with changes staged in dropbear's config: root's
  password sign-in off once the log shows root signing in with one of
  its keys, none of root with a password, and every dropbear process
  that isn't one of procd's SSH servers one the log shows signing in: an
  open session, or one its server left when it restarted. The servers
  are the processes `sewr-monitor processes { services: true }` marks
  as the dropbear service's (procd's instances' main pids, asked by the
  plugin: procd's own `service list`, which no group in sewr's own ACL
  grants, would show every service's command line and environment; the
  Processes page's polls don't ask for them); a reply that says procd
  couldn't be asked (`services: false`), or an older sewr's (it refuses
  the argument: the list is read again without it, no marks), withholds
  the fix. So it needs the processes tier
  (`private-sewr-watch-processes`), the log and dropbear's write, not
  `*`. Dropbear's
  processes are told by their command line's program (its children run
  with fexecve: their kernel name is a number before Linux 6.14); one
  whose command line can't be read counts as a session.

  A guest zone's input ACCEPT has no fix (`GUEST_NO_FIX` says why to a
  login that may change the firewall): fw4 takes traffic into a zone by
  its devices, so clients of an address or subnet there that netifd
  doesn't show as the zone's, and router addresses netifd doesn't manage,
  can't be told, and an open flow outlasts input REJECT (fw4 accepts
  what's established first): an apply would confirm through it, and cut
  them off after.

  Staging reads the router again and refuses if the finding or its
  safety changed, then reads back that only the fix is staged. The
  page's access checks ride the shell's first request (`healthMore`); its
  reads for fixes come in a request of their own, only for findings with
  one.
- An outside tool's pending rollback (`core/src/external.ts`;
  docs/external-tools.md, A) shows in the web's bar (`web/src/outside.tsx`,
  in `session-job.tsx`'s chunk, not the first load) and on the
  terminal's notice line (`tui/src/outside.ts`, countdown first), as the
  router words it in durations, with no Confirm or Undo; while one
  blocks, Apply does nothing and says why (the web: `aria-disabled`,
  described by it; the terminal: in place of `a apply`), and an apply
  the router refuses for one ends as the failure `external`, not
  retried.
- On the web one tab of a login edits at a time (`core/src/edit-lock.ts`).
- When a session ends, the terminal keeps staged changes and restages them
  after sign-in (`core/src/restage.ts`).

`../packages/sewr/tests/plugin.sh URL` checks the plugin over /ubus (it
applies changes: dev container or test router only).

## The terminal client

Published on npm as `sewr` (`ui/tui`), with `@sewr/api` (`ui/client`);
`@sewr/core` stays private and goes in the bundle. `tui/build.ts` makes
one minified file with every dependency in it, `dist/sewr-main.mjs`, and
undici (only `-k` uses it) as `dist/undici.mjs` beside it, imported then.
The `sewr` command, `dist/sewr.mjs`, turns on Node's compile cache
(`module.enableCompileCache()`, quietly not where it can't) and then
imports the bundle, so the bundle's compiled code is kept in the temp dir
and the next start is some 25 ms quicker. The build compiles the
catalogue's ids away as the web's does (`web/dev/i18n.ts`, which it
imports; `docs/i18n.md`), and `tui/src/locale.ts`' `setLanguage` imports
their table, as `web/src/locale.ts`' does. `--single` makes the bundle
alone, undici in it and no compile cache, for `tui/sea.ts`, which builds
the release executables (Node single executable applications) from
official Node binaries at a pinned version. `pnpm pack:check` packs both packages, installs each
tarball into an empty directory and checks they run (and that the
client's types check from a consumer). Publishing is the maintainer's
step: `npm publish` in `tui/` and `client/` (each `prepack` builds).

Every web page, each a line in `tui/src/pages.ts`, plus package pages.
←→ pages, Tab groups, 1–9 a page of the group, `g` the page list, `q`
quits (asking first when something is staged, unsaved or under way). In
forms ↑↓ move, Enter edits, `s` saves, `R` resets, `n`/`d` add and remove
rows. In the bar `l` lists changes, `x` reverts, `a` applies, and `y`
keeps an apply. Key ownership is decided in `tui/src/keys.ts`;
`keys.test.tsx` checks no page's keys clash with the shell's. Forms and
lists share one engine, `tui/src/items.tsx`; charts are braille
(`tui/src/chart.tsx`).

`sewr --demo` runs it without a router, nothing sent anywhere: core's
demo router (`core/src/demo`) in the process, made of the replies
recorded from the dev container (`core/src/demo/recorded.json`, made by
`core/test/recorded/record.ts`; its `/dhcp` dhcp config entry is
hand-edited, see that file's header), their times moved once at the start as
if recorded a minute before, and `fake.ts`' uci in memory, which stages,
applies (committing), confirms and rolls back as the plugin does, its
settings starting as the recorded committed configs. Every other call
sewr's ACL, or a package's, grants only as write access (a reboot, a
flash, a restore, packages, services, diagnostics, cron, keys, logins, a
WireGuard key pair), and any command (`file exec`) nothing was recorded
for, fails with "not done, this is the demo: there's no router" (a
JSON-RPC error of the demo's own). A read nothing was recorded for, a
config too, answers uhttpd's "Object not found" with "not in the demo" as
its message: the code takes it as a missing object, and the pages' words
(`core/src/errors.ts`' `demoText`, used by `callError` and the like) say
"not in the demo" instead of blaming the router; a form of such a config
says "Not in the demo.". A guard the recordings don't answer true or
false is false, so what it guards is left out quietly. There's no
sign-in, and `DEMO` comes first in the header; `--demo` takes no host
and no `-k`. The bundle carries the recordings
brotli-compressed in place of `tui/src/demo-data.ts` (`build.ts`), so it
stays one file; only `--demo` imports `tui/src/demo.ts` and unpacks them.

ASCII mode draws with ASCII only, for a terminal that can't show the
rest: it's on where the locale (the first of `LC_ALL`, `LC_CTYPE` and
`LANG` that's set and not empty; none is C, so ASCII) isn't UTF-8, or
`TERM` is `linux` (the console) or `dumb`; `--ascii` and `--unicode` say
which instead (Windows: only `TERM` and the flags). Names shown as `???`
on a terminal that can show them: set `LANG=C.UTF-8` or pass `--unicode`. Every glyph the client draws is in one table,
`tui/src/glyphs.ts`, with its ASCII stand-in (`…` as `~`, `·` as `|`,
`→` as `>`, `›` as `>`, `↑/↓` as `^/v`, `▸`/`▾` as `+`/`-`, a chart's braille as a coarse
`. : | #` plot, curly quotes as `"`), and `glyphs.test.tsx` fails on a
character outside ASCII anywhere else in `tui/src`'s code. The swap is
`Glyphs` in `tui/src/ink-text.tsx`, around the whole app: it maps each
line Ink draws, once Ink has laid it out, wrapped and cut it, so text from
core and the router is covered too, core is the same in both modes, and
the frame is Unicode mode's cell for cell (each stand-in takes the
columns its character did; a Latin letter loses its accents, anything
else is a `?` a column). Borders are Ink's `classic`; a QR code is spaces
in inverse, a module two columns and a row (twice the room of the half
blocks).

## The web app

- **Service worker** (`web/src/sw.ts`): caches only the build's files,
  hash-checked, never `/ubus`. A page opened once works without the
  router. It needs a secure context, so a router's self-signed certificate
  disables it until the browser trusts the certificate. `sw.js` must always
  ship; to retire the worker, ship one that unregisters itself.
- **Missing chunks** after an upgrade reload the page at most once per
  10 minutes (`core/src/reload.ts`).
- **Themes** are separate packages (`sewr-theme-NAME`) found at runtime
  via `/www/ui/themes/index.json`; `web/src/base.css` alone is usable.
- **Accessibility**: skip link, landmarks, managed focus, announced
  countdowns; `web/dev/axe-check.js` runs axe-core on the page.

## The theme contract

A theme is a stylesheet over the markup, so this list is sewr-web's public
interface, versioned as [docs/versioning.md](../docs/versioning.md#themes-sewr-theme-)
says. Anything not listed is internal and may change in any release. The
names are listed once, in `tools/theme-contract.ts`; `api/theme.json` is
made from it (`node tools/theme-contract.ts`), and
`core/test/theme-contract.test.ts` fails when a listed name leaves the
source or the file isn't current. Start from
`../packages/sewr-theme-reference` (`src/NAME.css`, listed in
`web/dev/themes.ts`), sewr's recommended theme. `tools/sewr-theme-build.ts` writes a theme's
`NAME.css` and `NAME.json` from it, warning about selectors the contract
doesn't list; `pnpm build:themes` runs it for sewr's own, and one in
another feed is built the same way
([CONTRIBUTING.md](../CONTRIBUTING.md#a-package-in-another-feed)).

- **Regions.** `.layout` holds `.site-header` and `.main`, with `data-nav`
  (`rail`, `bar` or none: see Layout) and `data-page` (the path as one lower-case word:
  `network-wifi`, `overview`, `p-ID`). The sign-in page is
  `main.login.layout` with `.login-form`. Header: `.skip`, `.page-title`
  (the `h1`; base hides it, a theme shows it by resetting `position`,
  `width`, `height`, `overflow`, `clip-path` and `white-space`), `.brand`,
  `.menu-toggle` (a
  label holding a checkbox), `nav.menu` (its Search button `.search-open`,
  `.menu-group`, `.group-label`, `a[aria-current="page"]`), `.session`
  (`.session-user`), `.ext-notes`. Main: the banner `.offline.warning`,
  the notices `section.notices` (sticky at the top, `z-index: 2`; a header
  that opens over the page needs more), while there are any: a `details` whose
  `summary` is the most urgent's line (`span[data-state]`, and how many
  more), the same shut or open, holding that notice's detail and actions
  (a `div`) and the rest (`ul.items`, each `li` led by its line
  `p[data-state]`); with `--notices: toast` it's in `.notice-corner` (a
  manual popover in the window's lower corner, above the bar),
  `data-place="toast"`, under `ul.toasts` (each `button.toast[data-state]`
  a notice as it's raised, for a few seconds, opening the details),
  `main.page` with its `.card`s, and the bar `.changes` with `data-phase`. `.main` is a size container
  named `main`; use `@container main (…)`, not a viewport width (base has
  none).
- **Layout.** Base is one column: the header above the page in a few
  wrapping rows (the name; Search and the session; a row per group of
  pages), the menu always open (the skip link goes past it); its rules
  apply only while `.layout` has no `data-nav`, so a theme's sidebar or
  bar starts from nothing. A sidebar is a theme's (the
  reference theme's is the one to copy): give `.layout[data-nav="rail"]`
  a grid whose first column is the header. `nav-mode.ts` measures it on a
  copy with `data-nav="rail"` and sets `data-nav` on `.layout`: `rail`
  when its columns fit the width, `bar` when they don't, none when there's
  no grid. Size the sidebar by its own content, never the page's. In a
  bar, base works the `.menu-toggle` (shown, its checkbox out of sight,
  the menu shut until it's checked, focus shown); the theme lays the bar
  out. On paper a theme's layout is always `data-nav="bar"`, so its bar
  rules are its print layout; base hides the menu, the toggle and the
  notices' list on it.
  In a bar, and in a window under 53rem where the theme has no sidebar
  (no `data-nav` then), the login chooses the menu (sewr settings, Menu; core's
  `menu-groups.ts`), not the theme: `data-bar` on `.layout` is `both`,
  `sections` or `find`, and none for the Menu button (without a sidebar:
  the header as the theme has it). With it, base hides
  `.menu-toggle` and draws `nav.tab-bar` at the foot of the window from the
  theme's variables: a button for a section (`data-icon` its icon, a mask
  in the text's colour; `aria-current` the page's), each opening a
  `.tab-sheet` popover, and Find, which opens `.menu` itself as a sheet
  with its pages in a grid, `--search` and `--menu` then being `menu` and
  `list` whatever the theme sets. `--tab-bar` on `:root` is the bar's
  height (what else stays at the window's foot goes above it), `--keyboard`
  what a phone's keyboard covers while Find is open. A theme may restyle
  them; its own rules for `.menu` in a bar are for the Menu button.
  `--marker-y` and `--marker-h`, set on `.menu > ul`, place a marker over
  the current page's link; `data-placed` on it once it has been placed,
  so a transition slides it from page to page but not into its first
  place.
- **Role classes.** `.card`, `.card-part`, `.facts`, `.meter`, `.dot`,
  `.spinner`, `.controls`, `.actions`, `.fields`/`.field` (`.field-choices`,
  `.help`, `.field-error`), `.tabs`, `.chart` (`.chart-key`,
  `.chart-tip`, `.chart-fill`, `.chart-bars`), `.tiles` (`.tile`, a link
  where it has a chart on Graphs, with `data-state` `warning` or `problem`;
  `.tile-title`, `.tile-value`, `.sparkline`, `.tile-state`), `.flow-chart`
  (a sankey: `.flow-heads`, `.flow-plot` with `.flow-band` and `.flow-node`
  in its SVG and `.flow-label` over it), `.channel-bar` (`.bar`), `.bar-chart`
  (a package's bars by category: a list of rows, each a label, its `.bar`s
  and its values; `data-kind="parts"` when they're stacked), `.diag-output`, `.cron-command`,
  `table.stack`, `.table-scroll`, `ul.disclosures` (a list whose items
  are each a `<details>` or a line lined up with their summaries: the ACL
  groups on Logins), `button.link` (text in the accent; the tabs' buttons
  are `.link` too), `.secondary`, `.danger`;
  utilities `.muted`, `.error`, `.notice`, `.small`, `.mono`, `.sr-only`.
  The shared parts every page builds from, so one rule styles them all:
  - `ul.items`: a list of things (keys, logins, services, packages, a
    form's rows `li.row` with `.row-toggle`), a line between items; an
    item's `.item-head` is its name and, last, its buttons
    (`.item-actions`).
  - `.confirm`: a confirmation (`role="alertdialog"`), `data-state`
    `warn` or, for what can't be undone or cuts the router off, `bad`; in
    the bar `.changes .confirm`. With `--confirm: dialog` it's in
    `dialog.dialog.confirm-dialog` (modal, the role on the dialog), the
    bar's own excepted.
  - `dialog.dialog` (the search, a job's output) with its `.dialog-body`.
  - `search.search`: the search, the same markup wherever `--search`
    opens it: its label, the field, and `.search-results`, the listbox:
    a `.search-group` per kind (`data-kind` `page`, `section`, `field`;
    the kind of the best result first), headed by its `.group-label`, or for an empty field the one
    `.search-group.search-recent`, the pages opened from it last. An
    option (`aria-selected` on the chosen one, `data-kind` too) is its
    `.search-title`, the words found in a `mark`, then `.search-crumb`,
    where it is. One list without headings is `.search .group-label {
    display: none }`; it stays grouped by kind. Inline (`--search:
    inline`) it's in `nav.menu` in place of `.search-open`, its label
    out of sight, and what's under the field (the keys' line, the list,
    nothing found) is its `[popover]`, open while the field has focus;
    base anchors it under the field where the browser can. In the menu
    (`--search: menu`) it's there too, `data-place="menu"`, with no
    popover: while the field has a query the list is in the menu in place
    of `nav.menu > ul` (base hides that), a `.search-group` per page in
    the menu's order (`data-kind` `page`, its `.group-label` the page's
    title), the page first if it was found, then its sections and
    settings.
  - `.flow`: a column of blocks inside a card (a form that isn't a
    settings form, a filter).
- **Prose.** Text inside `.card`, `.card-part`, `.flow`, `.confirm` and
  `.dialog-body` is blocks `--flow` apart, and inside a list's item
  `--flow-tight` apart, whatever the blocks are (`p`, a list, a table,
  `.actions`); elements there keep no margins of their own. Those rules
  have no specificity (`:where`), so a theme's rule for an element wins;
  to change the rhythm, set the variables. Headings have `--text-h1`…
  `--text-h3` and `--flow` below them.
- **Hooks.** `data-state` (`bad`, `warn`, `ok`, `empty`, `disabled`; on
  `.dot` `up`, `down`, `warn`, `bad`; on `.confirm` `warn`, `bad`; on a
  package table's `tr` `bad`, `warn`: its row's state),
  `data-phase`, `data-label`, `data-removed`, `data-own`,
  `data-disabled`, `data-kind` (the search's groups and options), `data-place` (the search in the menu, the notices in their corner), `data-current` (the menu's group of the current page), `data-below` (on a package table's `tr` under a row, that row's confirmation and what its buttons say (reasons, busy, result): a theme's row hover covers both), `aria-current`, `aria-expanded`, `aria-selected`,
  `aria-invalid`, `aria-busy` (the sign-in button while signing in; `main.page` or `form.settings` showing this session's copy of its data, dimmed; a `.card` laid out before its reply), `aria-disabled` (the bar's Apply while an outside tool's rollback blocks it: it keeps focus, does nothing). On
  `<html>`: `data-darkmode` (`true`/`false`) and `data-theme` (unset for
  auto).
- **Variables.** Set (on `:root`: base works out its steps, `--flow`,
  `--rule` and `--tint` there, so a value set lower down doesn't reach them):
  - colours `--bg`, `--fg`, `--muted`, `--line`, `--control`, `--accent`,
    `--accent-fg`, `--panel`, `--success`, `--warning`, `--danger`,
    `--success-mark`, `--warning-mark`, `--danger-mark` (the states where
    they aren't text: a dot, the changes bar's edge and its confirmation's, an
    invalid field's border; each its text colour unless set, and 3:1 on
    `--bg` and `--panel` is enough for them),
    `--tint` (behind what's current: the menu's marker, a chosen result),
    `--series-1`…`--series-8`;
  - spacing `--space` (the unit; base's steps are its multiples, so it
    sets the density), `--pad` (the page's and the bars' edges, between cards; base
    doesn't pad a card, a theme that gives cards a background pads
    them by it),
    `--flow`, `--flow-tight`;
  - lines `--rule` (a divider, as a `border` value: `none` drops them),
    `--rule-head` and `--rule-row` (under a table's head, between its
    rows; each `--rule` unless set),
    `--edge` (the width of a state's edge and of focus rings), `--radius`
    (with `--control`, base's fields: a 1px edge in `--control`, corners
    `--radius`, on `--bg`, with no specificity, so a theme's rule for
    `input`, `select` or `textarea` wins);
  - type `--font-body`, `--font-mono`, `--font-size`, `--text-small`,
    `--text-mono`, `--text-h1`, `--text-h2`, `--text-h3`,
    `--current-weight` (the current page's link and the chosen tab: bold
    unless set), and the
    disclosures' (a row's, a details' summary) `--mark-closed`/`--mark-open` (strings, for `content`)
    and `--indent` (their width, and the indent of what's under a row);
  - widths `--page-max`, `--field-max`, `--measure` (a paragraph's
    lines, in the page and in the prose containers below), `--stack-label`,
    `--card-inset` (where a theme's padded card starts its text, its
    padding and edge: the notices, the offline banner and the changes bar
    start theirs there too, so their text lines up with the cards').

  Read: `--confirm-edge` (on `.confirm`: its state's mark, which base
  draws the changes bar's confirmation's top edge in; base draws no edge
  on other confirmations, and a theme that draws one reads it),
  `--marker-y`, `--marker-h`, `--value`, `--bar-height` (the
  changes bar's height, on `<html>` while it shows), `--header-height`
  (`.site-header`'s height, on `<html>`: for a bar that stays at the top,
  `[data-nav="bar"] .notices { top: var(--header-height, 0px) }` keeps the
  notices under it; a sidebar's is the window's).
- **Switches.** What a theme chooses that the markup or behaviour
  differs by, not only the layout: a variable on `:root` set to one of
  its values (`core/src/theme-switches.ts`, and `switches` in
  `api/theme.json`), read when it's used, so a media query may change it.
  The first value is base's and the default; an unknown one is taken as
  it, and `sewr-theme-build` warns. `--search` (where the search
  opens: `dialog`, or `inline`, a field in the menu with the results
  under it; in a bar, where the menu is shut, / and Ctrl+K open the
  dialog; or `menu`, the menu narrowed to the results, by page), `--menu` (`list`; `groups`, each `.menu-group` a `details` with the
  `.group-label` its `summary`, the current page's open; `flyout`, each
  group's `.group-label` a button opening its pages in a
  `.menu-flyout` popover, under it where the browser anchors one, ←/→
  between the buttons and ↓ into the pages; `data-current` on the group
  of the current page in any of them), `--chart` (how a chart over time is
  drawn: `line`, `area` or `bars`, when the chart allows it: a page or
  plugin says what its values are and which forms suit them, so a total
  stays bars and runs hours apart stay dots whatever the theme says; area
  and bars stack a chart's parts and put a pair's out side below zero;
  `.chart-fill` and `.chart-bars` are the shapes; a tile's `.sparkline`
  too), `--confirm` (`inline`, or `dialog`: a modal dialog), `--notices`
  (`list`, or `toast`: in the window's corner, each new one shown above
  them a while).
- **Selects.** Every choice is a native `select`. A theme styles the
  closed field as any control; the open list is the browser's, unless the
  theme opts in to `appearance: base-select` on `select` and
  `::picker(select)`, where the browser has it (inside `@supports`; the
  reference theme's last block is the one to copy, and leaves a touch
  screen its system picker). Then `::picker(select)`, `option`,
  `option:checked`, `option::checkmark` and `select::picker-icon` are the
  theme's to style; base has already made the list as wide as the field,
  hidden the tick and put an option's focus ring inside it. No markup
  changes with it.
- **Images.** A theme is its one stylesheet: no other file is installed
  with it. An icon or a drawn control is a `url("data:…")` in it (an SVG
  as a `mask-image` takes the theme's colours); any other `url()` has
  nothing to load. No web fonts: `--font-body` and `--font-mono` are
  system stacks.

## Adding a page

1. Put the ubus calls and parsing in `core/` as a `Loader`
   (`core/src/firmware.ts`, a page kept as code, is a small one) with an
   entry in `core/test/recorded/loads.ts`.
2. Time each call against a real router with curl; some objects reject the
   `ubus_rpc_session` argument uhttpd adds.
3. Add the calls to `../packages/sewr/root/usr/share/rpcd/acl.d/sewr.json`.
4. Put what it shows in a view model (`core/src/views/`) and behaviour in a
   controller, both tested.
5. Add it to `core/src/pages.ts` (calls beyond one UCI config in
   `core/src/page-access.ts`), then a screen in `web/src/screens/` with a
   line in `web/src/pages.ts`, and a view with a line in `tui/src/pages.ts`.

A page for another package's service ships in that package as a
definition instead: see [docs/extensions.md](../docs/extensions.md).
A built-in page the format can say is sewr's own definition
(`core/src/built-in-defs.ts`: the System log, Kernel log, Processes and Connections), which both shells show
with the package pages' screen at its path: it keeps its entry in
`core/src/pages.ts`, its calls go in `BUILT_IN_ACCESS`
(`core/src/page-access.ts`), and the web needs a `builtIn('/x')` line in
`web/src/pages.ts` (the terminal needs none); `built-in-defs.test.ts`
checks both.

## Testing

`pnpm test` runs core's tests, then the terminal's (`tui/test/`, against
core's fake router in a test terminal). Every page's loads also run
against replies recorded from the dev container
(`core/test/recorded.test.ts`, the replies in `core/src/demo/recorded.json`,
which the demo plays too); a new page needs an entry in `loads.ts`.
To record again (only reads, signs out at the end; anything identifying is
replaced), against a fresh container (`../dev.sh down; ../dev.sh up`)
seeded with the leases, static lease, crontab line, SSH key, log lines,
netifd and speedtest-monitor stand-ins the test expects:

```sh
ROUTER_SH='podman exec -i sewr-dev sh -c' core/test/recorded/seed.sh
node core/test/recorded/record.ts   # → core/src/demo/recorded.json
```

Scripts that talk to a router run without `--i-know` only against the dev
container (`../dev.sh up`, see `../CONTRIBUTING.md`). A non-localhost URL
is refused before anything is sent. On localhost they sign in and continue
only if `system board` reports the container's board name,
`sewr-dev-container`, which the container sets on every start
(`e2e/gate.ts`); they print the router's name and model at sign-in. They
default to the container's address, `http://127.0.0.1:8188`.

`pnpm e2e` drives the built web UI with the `agent-browser` CLI: signs in,
opens every page, changes and restores the host name through apply, signs
out. It clicks only Sign in, Save, Apply, OK and Sign out.

```sh
pnpm build:web && ../dev.sh reload   # the web files, linked into the container
pnpm e2e                             # against http://127.0.0.1:8188 (SEWR_URL for another)
ROUTER_SH='podman exec -i sewr-dev sh -c' pnpm e2e   # also checks with `uci get` in the container
AGENT_BROWSER_HEADED=1 pnpm e2e      # watch it
```

`pnpm e2e:startup` (the same browser, and `ROUTER_SH`, the dev
container's by default) puts a test init script in `/etc/init.d`,
changes its start order on the Startup page, checks its `START=` line and
links in the container, sets it back to the package's (the script byte
for byte as it was), changes network's order and checks that Save asks
first and that a submit while asked sends nothing, then removes the
script and puts the order's record back (on Ctrl-C too).

`pnpm e2e:packages` (the same browser and `ROUTER_SH`) puts a file in the
container's `/www` (not a package), a CGI script that only waits and,
where `/etc/config/luci` has none, `luci.main.lang de`; on the Packages
page it checks that a URL the router refuses is said in the field, that
an http URL is asked first (a submit while asked starts nothing, an edit
takes the question back), downloads the file from the router's own
uhttpd, sees it checked (not a package) and removes the upload (no file
left on the router); while the waiting download runs, focus is on its
Stop… and Upload and check is disabled with the reason, then the
download is stopped; luci-app-firewall's install asked with its German
translation ticked and simulated (nothing installed). Then it removes
all it put there (on Ctrl-C too), and puts the plugin's job files (the
last job and its output) back as they were before the run, removing the
uploads it left.

`pnpm e2e:backup` (the same browser and `ROUTER_SH`) makes a backup with
the installed packages' list on the Backup page, then puts a list in
`/etc/backup/installed_packages.txt` naming packages the router doesn't
have and checks they're offered (those added after the image ticked, the
image's own not), that Install ticked… asks first (focus on its Cancel),
that a tick changed under the question takes it back, and simulates the
install (its job on the card, focus back on the button, nothing
installed), then forgets the list (asked first; gone from the router,
the card with it, focus on the page); it uploads an archive with a file outside /etc, sees the
check list it and the restore's question name it, and cancels (nothing
restored). Then it puts the list back as it was (or removes it), the
plugin's job files too, and removes the uploads and backups it left (on
Ctrl-C too).

`pnpm e2e:firewall` (the same browser and `ROUTER_SH`) commits a test
custom rule (an nftables include and its file in `/etc/sewr/nftables`),
checks that a traffic rule's rarer fields are folded in groups and that
an error opens its group, then edits the include's file on the
Firewall page: Edit the file focuses its text, Check with fw4 checks it
(no file written in `/etc/sewr/nftables`; the container's nft can't: said
so), Stage the new file… asks with the text's size, its file and the
check (an edit under the question takes it back) and sets the row's file
to a new one in the form only (nothing staged on the router); leaving and
closing with the text edited ask first. It saves nothing, and puts
`/etc/config/firewall` and `/etc/sewr/nftables` back as they were (on
Ctrl-C too; `node e2e/firewall-fixture.ts restore` puts back a backup an
interrupted run left).

`pnpm e2e:tui` and `pnpm e2e:tui-forms` run the built terminal client
(`pnpm -C tui build`; they need `tmux`) in a tmux pane on a tmux server
of their own, type into it and read the screen back as text, at 80x24
and 120x40 (`SEWR_TUI_SIZES`). The shared pane is `e2e/pane.ts`.

- `e2e:tui` only reads: it signs in, goes through every page with →,
  shrinks the terminal, quits with `q` and checks sewr exited 0 and the
  terminal's modes (`stty -g`) are the ones it had. sewr runs with
  `--unicode`; `--ascii` runs it in ASCII mode instead, fails on a screen
  with anything outside ASCII, and keeps its screens as
  `ascii-COLSxROWS.txt`. Each size's screens,
  with times, counters, addresses and the router's name masked, are
  compared with `e2e/screenshots/tui/COLSxROWS.txt`; a change fails the
  run and writes the new ones. These reference screenshots aren't
  committed: make them with a first run, or `--update` (both sizes unless
  `SEWR_TUI_SIZES` says otherwise), look them over, and compare later
  runs against them.
- `e2e:tui-forms` changes settings through the forms and checks each
  change on the router with `ROUTER_SH` (`uci`, rpcd's staged changes,
  the crontab file), not by what sewr shows: the host name saved
  (staged, not committed), applied and kept (`y`), applied and undone
  (`u`: committed back, staged again), reverted (`x`) and put back; a
  DHCP static lease added (Enter on "+ Add a static lease"), its address
  changed and removed (`d`), each saved, applied and kept; a scheduled
  task added and removed in `/etc/crontabs/root`; a test init script's
  start order (a script it puts in `/etc/init.d`) changed and set back to
  the package's, the script and its links checked, and network's order
  asked first, n sending nothing; on the Packages page, an http URL asked
  first (n starts nothing), downloaded from the router's own uhttpd,
  checked and its upload removed, and luci-app-firewall's install asked
  below its row with its translation ticked, cancelled (the fixture is
  `e2e:packages`', the plugin's job files put back after); on the Backup
  page, a list's packages offered and their install simulated (asked
  first, n starting nothing), the list forgotten (n keeping it) and a checked archive's file outside /etc
  listed (`e2e:backup`'s fixture, put back after); on the Firewall page,
  a traffic rule's folded groups and a test include's file read in from
  a local file, checked and staged into the form (asked first, n leaving
  it), nothing staged on the router (`e2e:firewall`'s fixture, put back
  after); Save refusing an invalid host name and one changed
  on the router under an unsaved edit; a staged change staged again after
  rpcd drops the session, dropped by quitting (asked first), and nothing
  staged in a new sewr. `--only hostname,lease,cron,startup,packages,backup,firewall,refused,session`
  picks scenarios. Whatever happens, Ctrl-C too, it ends by waiting for a
  pending apply to end, removing the test script and the packages fixture, and writing back the
  system and dhcp configs, root's crontab and the start order's record
  (`/etc/sewr/startup-order.json`) it started with.

Both take `--demo`: they run `sewr --demo` instead, with no router or
container. `e2e:tui --demo` goes through every page, each with `DEMO`
first in the header, its screenshots `demo-COLSxROWS.txt`.
`e2e:tui-forms --demo` runs hostname, lease, cron and refused, each
change checked by what sewr shows instead of `ROUTER_SH` (the form, the
bar, the DHCP page's leases, the Backup page's file name, which is the
router's committed host name); adding a scheduled task must be refused in
the demo's words. refused's change on the router under an edit and
session and startup need a router: not run there.

```sh
pnpm -C tui build
pnpm e2e:tui --update     # the reference screenshots, both sizes
pnpm e2e:tui              # against them
pnpm e2e:tui --ascii --update   # ASCII mode's, then without --update against them
ROUTER_SH='podman exec -i sewr-dev sh -c' pnpm e2e:tui-forms
SEWR_TUI_SLOW=300 pnpm e2e:tui-forms --only lease   # watch: it prints the tmux attach line
pnpm e2e:tui --demo && pnpm e2e:tui-forms --demo    # no container
```

`tui/build.ts` takes `--plugin MODULE` (an esbuild plugin, its default
export; any number) and `--outfile FILE`, for a dev build beside the
usual one, such as one whose text carries the source that drew it:

```sh
pnpm -C tui build --plugin PATH/TO/plugin.ts --outfile tui/dist/sewr-dev.mjs
```

`pnpm e2e:outside` (needs `ROUTER_SH`) drives outside tools' rollbacks
through the web's bar with the helper on the router: a refusal naming
the tool, the armed line with Apply `aria-disabled` and applying
nothing, the countdown, restoring, an end, a failed run, a block
arriving while Apply has focus, the lock held; the status region's
words, axe where `/www/axe/axe.min.js` is there, screenshots into
`SEWR_SHOTS`. Dev container only.

`node e2e/client.ts` checks the built `@sewr/api` (it builds
`client/dist` first and imports it from there) with no browser: sign-in
and `sewr info`, an apply confirmed and one undone through
`StagedChanges` (the router's `uci get` agrees), a second apply refused
while one waits, a backup upload checked and discarded, a file past the
limit refused before sending, a package job read and sign-out. Every
`sewr*` reply is checked against `../api/ubus` (`tools/ubus-contract.ts`).
Dev container only (localhost and its board name; no `--i-know`); at the
end it reverts what it staged, rolls back an apply of its own, removes
its upload and puts the host name back.

```sh
SEWR_URL=http://127.0.0.1:8188 ROUTER_SH='podman exec -i sewr-dev sh -c' node e2e/client.ts
```

`pnpm e2e:acl` checks the client's answers from the session's whole ACL
(`aclAllows`) against rpcd's own, check by check, for each of the dev
container's logins: the checks every client asks at sign-in, those of
the definitions the router lists, and some names its patterns match or
don't. No browser; dev container only. `--record` also signs in as a
login it adds for the run with a group of odd patterns (`*`, `?`, `[…]`,
a backslash, patterns alike up to their wildcard in two files; through
`ROUTER_SH`, the dev container's by default, rpcd reloaded twice) and
writes `client/test/fixtures/acl-rpcd.json`, which
`client/test/access.test.ts` checks against.

## Router-side plugins and ACL groups

Plugins live in `../packages/sewr/root/usr/share/rpcd/ucode/`, share
`../packages/sewr/root/usr/share/ucode/sewr/common.uc`, read only fixed
files and run fixed commands through `file exec` (no shell). Each has its
own ACL group and a test under `../packages/sewr/tests/`. What each
method takes and answers is the contract in `../api/ubus`
([api/README.md](../api/README.md); the procedures, uploads, restore and
limits in `../api/ubus/procedures.md`).

Every reply follows one error convention (`../api/README.md`, Errors): a
ubus status for a bad or impossible call, `{ refused: CODE }` for a rule
(busy as `{ refused: 'busy', what }`), a failed part as `{ error: CODE,
detail? }`; core turns codes into words (the client's `refusal`, `isBusy`
and `isUncertain`, core's `partError`), and the pages show busy as busy,
not as an empty table. `sewr info` (the `sewr` group) says what the
router's sewr has: version, contract version, objects, guard kinds and
features (`../api/README.md`, Discovery).

Write access to `sewr*` is root-equivalent: it sets passwords and SSH
keys, restores backups, flashes firmware, controls init scripts, installs
packages, kills processes and creates logins.
`sewr-settings` alone already is (firewall, uhttpd and system configs).
Grant it only to logins that may be root. A `write 'sewr*'` login also gets
every future write group, so other packages name their groups outside
`sewr*`.

A group's read part holds what its page shows, its write part what
changes the router (as LuCI's). Read-only `sewr*` sees every page's state
(firmware, backup and diagnostics too) and reads every config the pages
show (Wi-Fi keys included), but never the password hash, backups,
crontabs or rc.local. Those, and what watches the LAN's users, are in
private groups that `sewr*` doesn't match: `private-sewr-watch-hosts`
(LAN devices and connections), `private-sewr-watch-processes` (command
lines), `private-sewr-secret-cron`, `private-sewr-secret-rclocal`,
`private-sewr-secret-feeds`, `private-sewr-secret-history` (the history
of applies, with the values changed) and
`private-sewr-secret-backup`, granted by tier with `private-sewr-watch*`
or `private-sewr-secret*` (their write parts, writing crontabs and
rc.local, are root-equivalent). A full admin has `write 'sewr*'` and
`write 'private-sewr*'`; [docs/api.md](../docs/api.md#logins-and-acls)
has the recipes. `sewr-scan` (a Wi-Fi scan, which can disconnect clients)
is write access.
