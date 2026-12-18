# Extensions

How packages add to sewr: whole pages, and parts of the built-in pages (a
protocol on Interfaces, options on a Wi-Fi network, a card on the
Overview). This is format 2. It replaces pages.d, which became the `menu`
slot.

## Goals and rules

1. **Data, not code.** A package installs definitions; the clients render
   them. Nothing in a definition is run, rendered as HTML or followed as a
   link. The web would otherwise trust router code with the user's
   session, and the terminal runs on the user's own machine.
2. **Both clients.** The web and the terminal render everything a
   definition can say. A slot or widget only one client has isn't part of
   the format.
3. **A shared vocabulary, implemented once.** Packages compose screens
   from the clients' widgets. A new kind of widget is a client release,
   for every package. A check the browser makes as the user types is a
   validator (below), for a kind of value (an address, a port, a base64
   key), never for one package. Anything else particular to a package is
   its plugin's (rule 8).
4. **sewr uses it itself.** A screen with a slot builds its own parts
   through the slot API. sewr's built-ins (Interfaces' protocols, the
   Wi-Fi options) are TypeScript objects of the shape a checked definition
   becomes, plus code a definition can't have (cross-row checks, hints,
   computed choices; on sewr's own definitions, a source's rows from a
   reply and what a button's call came to, an `OutcomeAdapter`). Every slot ships with its package form, tested with
   a fixture package where no real package uses a part.
5. **Shown only when it works.** A contribution shows only when its
   guards hold: its backend is there (a netifd protocol handler, a ubus
   object, a file, a hostapd feature). Within it, each widget and button
   shows only when the session's ACL allows what it calls; fields that
   call nothing show whenever the contribution does. A page with nothing
   the session may use is left out of the navigation. A package installed
   without its backend shows nothing and breaks nothing.
6. **rpcd is the boundary.** The clients' checks are guardrails against
   careless definitions; what a session may do is what its ACL grants.
   Installing a package never widens an existing login's access, except a
   login granted `*`, which has everything anyway. rpcd matches grants by
   wildcard and may merge groups of one name across `acl.d` files
   (unverified), so every group a package's ACL files define is named
   `ID-sewr`, ID one of that package's own `ext.d` ids (`ddns-sewr`). apk
   refuses a package whose file another package owns (unless forced), so
   no two packages share a group. No group is `sewr*` (logins' `sewr*`
   grants would match it), `private-sewr*` (sewr's private tiers, which
   logins are granted by wildcard too: [api.md](api.md#logins-and-acls))
   or another package's (`luci-*`, `unauthenticated`). sewr.mk checks this at build. ubus objects named
   `sewr` or `sewr-*` are sewr's and no package's definition may call
   them; a package's own are named `ID-sewr`. The one exemption is sewr's
   own definitions, shipped in the client and never read from the router
   (no file in `ext.d` is one): they may call what the built-in pages they
   replace call, `sewr-monitor`'s `dmesg`, `processes` and `conntrack`
   (from a source or a button) and `kill` (from a button), and nothing
   else of sewr's. The checker takes the exemption as an argument the
   client passes when it checks its own, never from anything a definition
   says; their access is the built-in page's, as the code page's was.
   Their ids begin `sewr-`, and no package's id begins `sewr`.
7. **Stable and versioned.** One format number. Whatever else a
   definition needs is read from what it uses (the extensible sets under
   Checking): a client or router that doesn't know one leaves out what
   uses it, says which and that a newer one may know it, and shows the
   rest. Top-level keys are closed: a new one is a new format. Packages
   set floors with apk: a conflict with older sewr-web for what the
   clients check, a dependency on sewr for `sewr-ext` and the guards the
   router answers (`docs/versioning.md`).
8. **One line between sewr and packages.** Built in is what OpenWrt's
   images have from their default packages, plus sewr's own dependencies:
   netifd's protocols and those of the default packages (static, DHCP,
   DHCPv6, PPPoE, none), hostapd's options, busybox and the base system's
   tools. A variant that replaces a default package counts as it (a full
   wpad's EAP is built in, behind its `feature` answer). Anything that
   needs a non-default package is a package of its own, depending on it,
   as LuCI's luci-proto-* and luci-app-* are (WireGuard:
   `sewr-app-wireguard`, on wireguard-tools). What's specific to it lives
   in its definition and plugin, never in the clients: the plugin does
   what's particular (a file format, a key, a state worked out from a
   tool's output) and hands the clients plain values. So a package changes
   without a client release, sewr's own plugins call no optional tool, and
   the clients carry nothing for a package a router doesn't have. One bend,
   by the owner's decision: a `rate` has the client work out a counter's
   growth since the poll before, not only show a value: a chart's series
   and a tile's trend (per second, as Graphs does), a table column and a
   flow's value (per second, or a part of another counter's growth: %CPU,
   as Processes does), rows matched across polls by the fields the block
   names. A plugin stays one call, one reply, and keeps no poll for its
   callers.

## Terms

- **Definition**: one package's JSON file.
- **Slot**: a named place on a screen a definition adds to
  (`interfaces.proto`, `status.card`). The menu is a slot too.
- **Contribution**: one entry a definition puts in a slot.
- **Widget**: a kind of thing on a screen (a table, a form field, a file
  editor).
- **Source** and **action**: a read call (made on load and polls) and a
  call a button makes.
- **Guard**: what must be present for a contribution to show.

## Files and delivery

- A package installs `/usr/share/sewr/ext.d/NAME.json`, NAME its id (a-z
  first, then a-z 0-9 -, at most 32), usually the package name without
  `sewr-def-`/`sewr-app-`. It may install more than one file.
- The `sewr-ext` plugin is in the base `sewr` group (definitions are
  package files, no secret). Anyone signed in may call it, so every
  argument is checked against its character set and length first (a name
  against NAME, a config against UCI's, an object against ubus's, a key
  against its own).
  - `list` (`have`: at most 64 `{ name, key }` the client has): the index
    in name order (ucode's `sort`; the clients keep it), `{ name, key }`
    per file or `{ name, error }` for a refused one (`error` a code:
    `not_file`, `not_root`, `too_big`, …, api/ubus/sewr-ext.json), and
    sewr's version. Each file the client doesn't have by that key comes
    with its text. A malformed `have` is INVALID_ARGUMENT. A file must be
    regular, root-owned and world-readable, in a directory only root may
    change; links only into such directories. Other names are skipped. An
    ext.d that isn't such a directory is refused whole: `{ refused:
    'unsafe_dir', version }`, which the clients say.
  - `get` (`name`: a file's NAME.json, no other argument): `{ name, key,
    text }` of one file `list` would list, read the same way, or `{ name,
    error }` as `list` would say it (a file gone too). Any other name is
    INVALID_ARGUMENT. Clients use it for files a list sends as `{ name,
    key, more: true }` (Limits).
  - `guards` (`guards`: at most 256 `{ kind, value }`, no other argument,
    ever): `{ answers: [true | false | null] }` in the same order. `null`
    for a kind or feature it doesn't know, so an older sewr answers a newer
    guard per guard instead of failing the call.
- **Key.** A file's key is the generation with its size, inode, ctime and
  mtime, digits joined by `:`. The generation is the firmware revision
  (its number and its commit hash's first 12 hex digits as decimal, from
  `DISTRIB_REVISION`; `0:0` without one) and the size, inode and ctime of
  `/lib/apk/db/installed`: any install, removal or sysupgrade changes
  every key. Not mtime alone: one SDK's packages can carry the same fixed
  mtime (`SOURCE_DATE_EPOCH`) release after release, and files in `/rom`
  keep only that. Text and key are read together: stat, read, stat
  again; if the stats differ it's read once more, then answered as an
  error.
- **Version.** `/usr/share/sewr/version`, `X.Y.Z-rN`, written by
  `packages/sewr/Makefile`'s install (`dev` in the dev container).
- **Limits.** At most 64 files of 64 KiB each (4 MiB at most). A `list`
  reply carries at most 256 KiB of text, counted whether a file's text is
  sent or not, so which files come only by `get` doesn't depend on
  `have`. That keeps it well under ubus's 1 MiB message
  (`UBUS_MAX_MSGLEN`) on a router with 128 MB. Past the 256 KiB a file is
  `{ name, key, more: true }`, and the client fetches each with `get`, one
  call per request, in turn.
- **Caching.** Clients keep text with its key in memory for the run (a
  page load on the web), nowhere else. A file listed without text that
  the client doesn't have by that key (a reply crossing another) is an
  error for that file, and the client drops its copy.
- **At sign-in**, three requests:
  1. the startup request: the access checks, including `sewr-ext`'s
     methods;
  2. the follow-up request: `list`;
  3. once the checker has loaded (only when files are listed): every
     definition's guards and `session access` for every call of the menu
     and the cards.

  If `list` fails, what the run listed before stands. If `sewr-ext` isn't
  there (an older sewr) or the session may not call it, the clients show
  no additions; the terminal says so. For a login without `*` an older
  sewr's ACL doesn't grant `sewr-ext` either, so the terminal says both
  may be the cause.
- **Screens with slots** (Interfaces, Wireless, the Overview, the list
  screens) check again when they open and on every reload (a form's every
  load: open, its own Save, a revert, an apply or rollback, a retry),
  never on polls (but the Overview's one retry of a failed check: Step 5
  as built). A screen opened before the sign-in answers waits for them.
  Otherwise its first request is its own loads plus `list`, the guards of
  its contributions and `session access` for their calls (always asked
  again: a change of grants or a deferred rpcd reload changes answers
  without changing a file). One more request follows only if something
  changed: new text, or an answer that brings a contribution whose
  sources weren't loaded. Contributions' sources come in a request after
  the screen's own (Slots). What a screen finds is its own: the shell's
  list and menu stay until the shell asks again, and a new list from the
  shell replaces the screen's. Built-ins render at once.
- A form with unsaved edits keeps the contributions it was built with
  until it's saved or its edits are dropped; one without edits takes new
  ones at once.
- A package added over SSH shows on the next such screen opened, once
  rpcd has reloaded its ACL (sewr.mk defers that while an apply waits, up
  to 15 minutes; a reload reaches existing sessions). A protocol is
  offered once netifd lists its handler; an interface of it shows its
  fields before that.

## A definition

```
{
  "sewr": 2,                                the format
  "id": "speedtest-monitor",
  "guards": {                               named, used by contributions' "when"
    "monitor": { "file": "/usr/bin/speedtest-monitor" }
  },
  "inputs":  { … },
  "sources": { … },
  "actions": { … },
  "contribute": [
    { "slot": "menu", "when": ["monitor"], … },
    { "slot": "status.card", "when": ["monitor"], … }
  ]
}
```

Sources, actions and inputs are shared by the definition's
contributions. Their rules: read words for sources, buttons for the rest,
`readonlyExec`, the parameter limits, the forbidden objects, `session
access` before any call ([Reference](#reference-the-format-as-built)). A source keeps its
own `poll` and `then` wherever it's shown; a screen's own polls don't
make it again (except a protocol's `status`, made with Interfaces' live
state). A source with neither is made once when its screen opens, and
again when the screen is reloaded.

**Limits.**

| Per | Limit |
|---|---|
| definition | 16 contributions, 16 sources, 8 buttons, 4 inputs, 8 guards |
| page | 24 blocks; 8 form sections of 32 fields, 200 choices a field |
| card | 4 blocks |
| protocol, its child list, a `section.fields` | 32 fields, 32 choices a field |
| protocol | 4 row actions, 4 status blocks |
| button | 4 fields |

Every button counts against the 8, wherever it is (a field's Generate, a
row's). Names: `sub` and a card's `id` as a file's NAME; `proto` a-z or
0-9 first, then a-z 0-9 `_` `-`, at most 32. Other lengths are the
checker's (`ui/core/src/ext.ts`, `ui/core/src/plugin-page.ts`); a
definition with a text over one is refused, naming the limit.

**Checking.** A definition is refused (none of it shows), or a
contribution is left out (the rest shows).

- *Refused*, for a fault:
  - JSON that doesn't parse, a format other than 2, an id that isn't its
    file's name, a top-level key the client doesn't know;
  - names outside their character sets, counts and lengths over limits,
    two contributions of one key in one definition;
  - anything known but invalid, anywhere, used or not:
    - a forbidden object;
    - a source calling a method (or a `readonlyExec` command a
      subcommand) that names an effect (`set`, `start`, `reboot`, `down`,
      `state`, or a read verb with an effect after it: `get_and_reset`);
    - a command without `readonlyExec`;
    - a `then` that goes round; a `depends` on a missing field;
      `add.values` its fields don't take;
    - a `when`, `refresh` or `then` naming what the definition doesn't
      have;
    - a `{ "row" }`, `{ "parent" }` or `{ "field" }` naming what its form
      or button doesn't have (`.name` is the row's name), or used in a
      call to an object other than the definition's own;
    - a `unique` or `differsFrom` naming what isn't there;
    - a source with a form value used other than by a `computed` field
      (or as a value per row), or with a `poll` or `then`, or named in a
      `then` or `refresh`;
    - a call's whole `params` a placeholder;
    - a call's `types` naming what isn't a placeholder param at the top
      of its `params`, or an input a source sends as `int` with a choice
      or default that isn't one (What a plugin receives);
    - a panel field's default from a `secret` option;
    - a `status` source with a `poll` or `then`;
    - a text input without `validate`, or in a call to an object other
      than the definition's own (`file exec` included);
    - a page that uses a source taking a text input with no `default`
      but has no `input` block for it (in a tab too): it would wait
      forever;
    - `{ "upload": true }` in a source, in a call to an object other than
      the definition's own, or in a page's button other than an `actions`
      block's on a page with an `upload` block (on a built-in page's, a
      list's or a protocol's button, or a Generate, it's left out, not
      refused: see below); two `upload` blocks on a page;
    - `.name` of a section list without names;
    - `children` of a protocol that isn't a-z and 0-9 only (at most 16),
      or whose type would begin a built-in type of the network config
      (`switch`: `switch_vlan`, `switch_port`).
- *Left out*, for what the client doesn't know (a newer one may): a
  member of one of these sets anywhere in a contribution (a field, a
  column, a value, a block, a form section), or in a shared entry it uses
  directly or through another (a button's `refresh`, a source's `then`),
  leaves out that whole contribution, and only it. An unused shared entry
  with one changes nothing.
  - slots, blocks, field types, value formats, validators, `reply` kinds;
  - guard kinds and feature names;
  - placeholders in parameters and defaults: `{ "input" }`, `{ "row" }`,
    `{ "parent" }`, `{ "field" }` in calls, `{ "host": true }` as a panel
    field's default and in a button's call (in a source's: unknown),
    `{ "upload": true }` in a page's button's call (on a built-in page's,
    a list's or a protocol's button, or a Generate: unknown). Each
    is an object with that one key, which a client without it would send
    as a nested parameter (a key named `host` at the top level of a
    call's `params` is a parameter's name; the placeholder is only below
    the top level, as for `upload`; `{ "host": true }` or `{ "upload": true }`
    alone as the whole of the `params` is still refused);
  - param types (a call's `types` other than `int`);
  - a source's `parse.as`; read words (a method or `readonlyExec`
    subcommand that names no effect but isn't one this client knows as a
    read; one that names an effect is a fault);
  - enum values (`device`, `on`, a values block's `row`, a page's
    `group`);
  - keys in a contribution or in a shared entry (guard, source, action,
    input).

Either outcome is said with the file and why ("unknown widget `gauge`: a
newer sewr-web may know it"): on the browser's console, and on the
screen: a `menu` page at its address; anything else in one line where
the slot is ("An addition from wifi-eap.json isn't shown: …").

The format number goes past 2 for a new top-level key, or a change an
older client would misread rather than leave out.

**Guards** are answered by sewr (`sewr-ext guards`), not by the session's
calls: they say what's installed, which is no secret, so a package needs
no ACL grants for them. Clients send each distinct guard once, however
many definitions name it, at most 256 a call (more calls in the same
request if needed).

| Guard | Present when |
|---|---|
| `netifdProto` | netifd lists the protocol handler (`network get_proto_handlers`); on Interfaces, from the screen's own call |
| `ubus` | the object is registered |
| `file` | the path exists. Absolute, under `/usr/`, `/lib/`, `/bin/`, `/sbin/` or `/etc/init.d/`; letters, digits and `_ . + @ % : , = ~ -` only; no `.`, `..` or empty components. Others are refused by the clients and answered null by sewr |
| `uci` | `/etc/config/NAME` exists, NAME a UCI config name |
| `module` | the kernel module is loaded (`/proc/modules`), built in (the running kernel's `modules.builtin`) or loadable (`NAME.ko` in its directory, flat). Name a-z A-Z 0-9 `_ -`, at most 55, `-` and `_` equal; never a path. Absent only when all three could be read; otherwise unknown, since a built-in module leaves no other trace. A list over 256 KiB isn't read (unknown). Read on each call |
| `feature` | the build has it, from a fixed list: `hostapd:eap`, `hostapd:11r`, `hostapd:sae`, `hostapd:owe`, `wpa_supplicant:eap`, `wpa_supplicant:sae`, `wpa_supplicant:owe`. Asked as LuCI's `getFeatures` does (`hostapd -vNAME`): exit 0 has it, 1 hasn't; no program: absent; any other end: unknown, asked again. Answers are kept in memory while the program's inode and ctime stay |

Each answer is present, absent or unknown (a kind or feature the router's
sewr doesn't know, a value it won't check, a failed or disallowed call).
A contribution's `when` lists guard names.

- A package's contribution shows only when all are present. With one
  absent it's hidden silently, even if another is unknown. With one
  unknown it's left out and said ("needs a newer sewr on the router", or
  that it couldn't be checked).
- A built-in hides only on a definite absent and shows on unknown (rule
  8: absent is the rare case). The `netifdProto` a protocol's
  contribution implies is taken the same way, as its package is
  installed: its interfaces keep their fields when netifd doesn't answer.
- On Interfaces, "hides" applies to the protocol choice: a protocol is
  offered unless netifd answered without its handler (static and none
  have none: always offered). An interface already of it keeps its fields
  either way. A `netifdProto` guard named in `when` is answered by the
  screen's own `get_proto_handlers`.
- On Wireless, "hides" applies to fields and choices, from the screen's
  own `feature` answers, asked on every load. An encryption a build
  definitely lacks isn't offered for that mode, nor 802.11r, unless the
  network has it as loaded (then it's kept and shown). A new network
  starts with WPA2/WPA3 mixed, or WPA2 without SAE. Unknown offers all.

## Slots

Each slot names its screen, what a contribution gives, where it goes and
its key.

**Keys and conflicts.** Keys are read from every definition with `"sewr":
2` whose JSON parses, refused or not, but only from an element of
`contribute` that is an object whose `slot` and key members are strings
within their character sets (anything else holds no key). Where a key
needs the definition it uses the file's name, never its `id` (a refused
`a.json` claiming `"id": "ddns"` holds `a`'s keys). So both clients
resolve conflicts the same way, before guards and before checking for
unknowns:

- Of two contributions with one key in different definitions, the first
  file in index order wins; the other is left out with both packages
  named, never put in its place.
- A built-in always wins: a package can't replace `static`. A package's
  field for an option a built-in screen has, or its choice of a value a
  built-in has, is left out by itself, in any slot. So an option sewr adds
  later doesn't refuse packages that had it.
- A `section.fields` contribution holds a key per option and choice it
  adds (those left out by themselves hold none): of two sharing any one,
  the later file's is left out whole.

| Slot | Key | Order | `when` |
|---|---|---|---|
| `menu` | file name, and `sub` | `group` and `order` | optional |
| `interfaces.proto` | `proto` | built-ins (static, DHCP, DHCPv6, PPPoE, none), then by label | implies `netifdProto` of its `proto` |
| `section.fields` | catalogue entry and option; for choices, entry, field and value | at `after`, in index order, then as in the file | required |
| `status.card` | file name and card `id` | `order`; equals: built-ins, then index order, then as in the file | optional |
| `LIST.column` | file name and `id` | after the list's own columns, in index order, at most 4 a list | optional |
| `LIST.action` | file name and `action` | index order | optional |
| `page.action` | file name, `action` and `page` | index order | optional |
| `devices.type` | `type` | built-ins (802.1q, 802.1ad), then by label | required (its kernel module) |

**Sources.** A contribution's sources come in a request after the
screen's own, which renders without waiting, one request per controller
(Interfaces has two: its protocols and its list). They poll by their
`poll`, at most every 5 s (`SLOT_POLL_S`; the Overview's cards by its own
poll), and stop while the page is hidden or the router is away. A failure
says nothing of the router and signs nobody out. A protocol's `status` is
the exception: it rides on Interfaces' poll.

### `menu`: a page

`title`, `intro`, `group`, `order`, `blocks`, `form` ([Reference](#reference-the-format-as-built)).
The address is `#/p/ID`, or `#/p/ID/SUB` for more than one
page in a definition (`sub`; a page without one is `#/p/ID`, its key the
file name and an empty `sub`). A page loads, and asks access for, only
the shared entries its blocks and form name and those they name in turn.
A page whose title a built-in page has is left out: a newer sewr-web may
add a page of that title.

### `interfaces.proto`: a protocol

A protocol in Interfaces' protocol choice, with its fields in an
interface's editor. sewr's own (static, DHCP, DHCPv6, PPPoE, none: rule 8)
are built-ins through the same API.

```
{ "slot": "interfaces.proto",
  "proto": "gre", "label": "GRE tunnel",
  "device": "own",       "needs": runs on one (default); "own": makes its own
  "peer": false,         true: its peer hands out DNS and a default route (DHCP, PPPoE)
  "prefixes": false,     gets delegated IPv6 prefixes; absent: the built-in list decides
  "fields": [ … ],       options of the interface section
  "summary": [ … ],      the closed row's values (at most 4)
  "children": [ … ],     a section list shown in the interface's row (a tunnel's peers)
  "status": { … },       live state under each of its rows
  "rowActions": [ … ] }  buttons on its rows, its children's, or every interface's (an import)
```

`children`, `status` and `rowActions` are optional. A protocol has no
inputs: a source of its with `{ "input" }` is unknown and leaves it out.

- **The slot's options**, shown as below. "A given protocol" is any a
  built-in or definition gives.

  | Option | Shown |
  |---|---|
  | `proto`, `auto` | always (`disabled` kept, not shown) |
  | `device` | the protocol `needs` one (sewr's choice of bridges and ports) |
  | `peerdns`, `defaultroute` | a `peer` |
  | `dns` | static, or a `peer` with `peerdns` off |
  | `metric` | static or a `peer` |
  | `dns_metric`, `dns_search` | static or a `peer`, or a given protocol where it's set |
  | `ip4table`, `ip6table`, `force_link` | a given protocol |
  | `sourcefilter` | DHCPv6, PPP and mobile protocols (LuCI's `has_sourcefilter` list) |
  | `ip6prefix`, `ip6assign` | static, or a given protocol where it's set |
  | `ip6hint`, `ip6class` | `ip6assign` set |
  | `ip6ifaceid`, `ip6weight` | `ip6assign` set, or where it's set |
  | `delegate` | `prefixes`, or `ip6prefix` set, or `delegate` off |

  A protocol's field for one of these is left out silently (not the
  protocol), so a slot option added later refuses no package; its
  `summary` may still name it. With `device: own` the protocol may have
  its own `device` field (a modem's `/dev/cdc-wdm0`). A field's `depends`
  may name the protocol's own fields and the slot's options (`disabled`
  too); anything else is a fault. A field's `choicesFrom` reads a source
  the screen loads.
- **A protocol's own fields** show only while it's chosen, whatever other
  protocols name the same option (static's `ipaddr` is a list, gre's one
  endpoint). The form holds them by protocol and option (`form.ts`,
  `variants`). On a switch, a field's value is, in order:
  1. the current non-empty value, if the new protocol has a field for the
     option of the same type and the value passes its checks as a new
     value would (a `device` of `br-lan` isn't kept for a modem's device
     choice; never a `secret` field's into one that isn't);
  2. what that protocol's field had earlier in this edit (a switch back
     finds its values);
  3. what the file has, read through the new field, only if no protocol
     the row has had in this edit (the loaded one included) showed a field
     for the option (so static's addresses or a PPPoE password never reach
     another protocol through one in between);
  4. its default.

  The slot's own field a protocol's replaced (`device`) is held the same
  way. Save stages only the chosen protocol's fields and the slot's,
  compared with the file (read through the fields shown now), and removes
  the old protocol's options that weren't kept, as LuCI does. A field the
  switch brought is checked as a new value (an error blocks Save).
- `prefixes` true gives the interface `delegate` and makes it a source
  other interfaces' `ip6class` can name; false says it gets none; absent,
  the built-in list of protocols that get prefixes (`3g`, `qmi`, `6in4`,
  …) decides.
- An interface whose protocol no definition gives (none installed,
  guarded out, refused) shows its protocol by name and keeps its options.
  It can't be switched to another protocol.
- **`children`**: at most one section list, shown in the interface's row
  while the protocol is chosen: a section list (fields, `rowTitle`,
  `summary`, add, remove) of type `PROTO_INTERFACE` (WireGuard's peers of
  `wg0`: `wireguard_wg0`), at most 48 characters. So no two protocols'
  types meet and none is a built-in type (the naming rule under
  Checking). Rows can be added once the interface is saved (its name
  makes their type).
  - Removing an interface removes its sections of every child type a
    definition gives (every definition not refused, shown or not, as the
    list says at the removal), whatever its protocol now. With or without
    a list, it also takes its own protocol's `PROTO_NAME` rows, as edited
    and as loaded, unless that protocol is a built-in: such rows mean
    nothing without it, even with the package gone.
  - An interface switched to another protocol and saved earlier, removed
    while the list isn't known, leaves its old peers. A switch leaves
    child rows in the config, unshown.
  - Save stages rows shown in a parent's row before the parent's removal.
    Undoing the removal restores what it took (not earlier removals).
    After a Save that stopped part way, Undo or Discard doesn't restore
    rows whose removal is already staged: the changes bar shows and
    reverts those.
  - A child row whose interface has another protocol now, new or edited,
    is neither checked nor staged, and is back on a switch back. A removed
    saved row is never held. Saving with the interface switched drops
    held work; the Protocol field says so ("Unsaved changes to its peers
    are dropped if you save with this protocol.").
- **`status`**: `{ "source", "rows", "match", "blocks" }`. A source the
  screen makes with its live state, in the same request and poll, and at
  once when a row is switched to the protocol, while a row of it is shown
  and the session may call it. `rows` names the list in the reply,
  `match` the member that is an interface's name. The matched element is
  shown under its row in at most 4 `values` (`items`) and `table`
  (`rows`, `columns`, `empty`) blocks reading that element (a table's
  `rows` a list in it: a tunnel's `peers`). The element is read raw
  (scalars; a list of them joined), not through `parse`. A null value
  shows its `empty` text ("no handshake yet"); an item's `sub` follows the
  value after ` · `. A value that isn't one line of plain text shows as
  "(not plain text)". No element (or no `rows`): the protocol isn't
  running there (or isn't applied yet). A failed call says why. A source
  with a `poll`, `then` or form value is a fault, and so is a row
  button's `needs` or `busyWhile` on it: it has no rows outside the poll.
- **`rowActions`**: at most 4 `{ "action", "on" }` (Buttons that use a
  reply). An unknown `on` leaves the protocol out.
  - `rows`: its own rows (a modem's reconnect), with or without a reply.
    Values as for `all`.
  - `children`: its child rows (needs a child list), with or without a
    reply. A `fill` fills that row's fields and is offered on rows saved
    or not. Otherwise the action reads the config as the session has it,
    staged changes included (rpcd's `uci get` with the caller's
    `ubus_rpc_session`), so it's offered only where the row and its parent
    have no unsaved edits (else "save first"). A row is named by its
    options (a peer by its public key, its interface by `{ "parent":
    ".name" }`); `.name` only of a named section, as an unnamed one's
    name changes on commit. Of two sections with that key, it takes the
    enabled one first, else the first.
  - `all`: every interface's row, while the protocol is offered, `reply:
    fill` only, switching the row to the protocol: an import (a `.conf`).
    Its `values` are the protocol's own fields only; its `children` become
    new child rows (a new interface takes none until saved, and says how
    many it left). What the protocol has no option for goes in `notes`, by
    line. Offered only where the session may save the network config.
  - Form values: on `children`, `{ "row" }` is the child row's stored
    fields, `{ "parent" }` the interface's fields, the slot's options and
    `.name`; on `all` and `rows`, `{ "row" }` is the interface's, no `{
    "parent" }`. `open` is unknown here.

### Buttons that use a reply

A button (an action) may say what its reply does, in `reply`.

- `fill`: the reply's `values` (`{ OPTION: value }`) become edits in the
  form, as the user's would, and its `children` (a protocol's button) new
  child rows. It reads nothing from the config, so it's offered on rows
  saved or not. Each value is checked by its field (type, choices,
  bounds, validator; a list at most 64 entries). A value that fails, or
  names an option outside the fields it may fill, is dropped and said.
  Checks across rows (`unique`, `differsFrom`) apply as to any edit and
  block Save until resolved. A row button's `fill` says what it did: the
  protocol switched to, the fields set, those kept with their values (a
  secret's by label only), the rows added beside those there were, how
  many a check across rows flags, and those left out. A field's Generate
  says nothing. Nothing is staged until Save.
- `show`: the reply's `text` in a panel that opens on a click, also as a
  QR code (a text too long for one says so; block characters in the
  terminal) and as a download named `name`; the web can copy it. A
  `secret` button (only for `show`: its text holds a key) says so, and the
  terminal never draws its text. Neither client keeps it once the panel
  closes.
- `file`: the reply's `text`, or its bytes as base64 in `data`, saved as
  a file named `name` (the `download` block).
- Every reply may have `notes` (lines said) and `error` (a message, or a
  list, one per line of an import; then nothing else is used). Messages
  may be `{ text, key }` or `{ text, key, args }`: the message's code and
  the named values its words need (Labels and translation).
- A reply may instead be a refusal, the error convention's
  (`../api/README.md`, Errors): `{ refused: CODE, … }`, nothing done.
  Clients say `{ refused: 'busy' }` as busy (try again) and any other code
  as "refused (CODE)", never as done, for every button (a plain one, one
  with `reply` or fields, a file block's `write`). Every reply is read the
  same way: `error` first, then a refusal, then the rest. An addition to
  format 2, with a caveat for older clients: a client from before it
  reads a refusal as an empty reply, and for a plain button (a page's or
  a row's, without `reply` or fields) it also read any reply without a
  non-zero `code` as done, `error` included. A plugin that refuses should
  send `{ refused: CODE, error: TEXT }`: older clients say the text for a
  button with `reply` or fields and for a file's write, this one for
  every button; for a plain button only a non-zero `code` failed in older
  ones.
- `fields`: at most 4 `text`, `list` or `textarea` fields, with
  validators, in a panel before the call, passed as `{ "field": NAME }`.
  - A default is a value, `{ "row": OPTION }` (a field of that row, never
    a secret's) or `{ "host": true }` (the router's address as the client
    reaches it). A `{ "row": KEY }` default that fails its key's type
    starts empty.
  - A `list` field is typed on one line (entries split by commas or
    spaces) and sent as a list.
  - A `textarea` with `file` also takes a file (the web's picker; in the
    terminal a path the user types, never one a definition gives, a
    regular file only, at most 32 KiB read) and is emptied once a `fill`
    took effect. With `binary` it takes the bytes as base64 (at most 24
    KiB). Otherwise text: UTF-8 (else refused), CR LF and CR made LF, a
    leading byte order mark dropped, then printable (tab and newline the
    only control characters), at most 32 KiB. The call is refused before
    sending if its JSON passes 60 KiB (uhttpd takes 64 KiB a request;
    both in bytes).
  - A panel's own button is the action's label without its `…`. A button
    without fields calls at once. Enter in a field runs the panel.
  - A panel's call answers only that panel: once it's closed, the answer
    does nothing, even if it's opened again. A panel whose row is removed
    or gone after a load closes and keeps nothing, and a `fill` still out
    takes nothing.
- **Plain text.** A child row's title or summary value that isn't one
  line of plain text shows as "(not plain text)". C1 controls count as
  control characters in a definition's text (`BAD_TEXT`), a reply's values
  and messages, a status value and a child row's title or summary; other
  checks (exec arguments, Admin, Cron, Backup and System validators) stay
  C0-only. Router values and reply text use `shownLine`, which lets ZWNJ
  and ZWJ through (Persian names, emoji sequences); an option's name in a
  reply uses the stricter `plainLine`.

**Form values in calls.** `{ "row": OPTION }` and `{ "parent": OPTION }`
put a form value into a call's parameters (a row action's, a `computed`
field's source); `{ "field": NAME }` a panel field's (it must name one of
the button's fields; a source never takes it). Such a call goes only to
the definition's own object (`ID-sewr`), never to `file exec` or another
object, whatever the value (a key, a pasted `.conf`): its plugin checks it
as data. A package with several ids has an object for each (one plugin may
register them all). A source taking one is used only by a `computed`
field or as a value per row (Rows, choices and checks as built), and has
no `poll` or `then`; a page, `then`, `refresh`, `needs` or `busyWhile`
naming it is a fault. A value the router lists as an input's choice also
goes only to `ID-sewr`. `{ "host": true }` in a button's call (page,
panel, row, a `download`'s, a file's write) is sent without `[ ]`, to the
definition's own object only; in a source or a Generate it's unknown.
`{ "upload": true }` is the id of the upload the page's `upload` block
holds once the router's check passed (An upload block, under the
Reference): only an `actions` block's button on such a page, to the
definition's own object, which looks the upload up by it for the caller's
session.

### WireGuard: `sewr-app-wireguard`

WireGuard needs wireguard-tools, which isn't a default package, so it's a
package (rule 8): the first user of `children`, `status` and
`rowActions`.

- **The package**: id `wireguard`; depends on sewr and wireguard-tools,
  conflicts with older sewr-web. Plugin
  `/usr/share/rpcd/ucode/wireguard-sewr` (one self-contained file), object
  and ACL group `wireguard-sewr` (rule 6; read: `get_public_key`,
  `status`, `parse_conf`; write: the three generates and `export_peer`).
  What it needs from sewr is copied in from `sewr.common` (`fail`,
  `private_dir`, `deferred`). Calls to rpcd's own objects are deferred, on
  a ubus connection of its own (a plain one from inside rpcd blocks until
  it times out). Its contribution has a `file` guard on `/usr/bin/wg`
  besides the implied `netifdProto`: without wg it's hidden, and an
  interface of it shows by name.
- **The plugin** never puts keys on a command line, in a shell's parser
  or in the log. Its methods reply as `fill` and `show` take them:
  - write: `generate_key` (`{ values: { private_key } }`, an interface's,
    whose public key is `computed`), `generate_pair` (`{ values: {
    public_key, private_key } }`, a peer's), `generate_psk` (`{ values: {
    preshared_key } }`).
  - read: `get_public_key`; `status`, which also gives each peer's
    `title` (its description, else "Peer" and its key's first 8
    characters; the latter also as a message, `title_message`: `{ text,
    key: "wireguard.status.peer", args: { key } }`, from 0.1.6), handshake
    age and whether it's recent (within 180 s), worked out on the router.
  - read: `parse_conf` (answers only with what the caller sent): `{ text
    }` → `{ values, children, notes, error? }`, wg-quick's format read
    strictly; what netifd has no option for goes in `notes`, by line;
    each peer gets `route_allowed_ips` on.
  - Every error and note is a message with a code and its values
    (`{ text, key: "wireguard.conf.not_port", args: { line: 3, value: "0"
    } }`), from 0.1.6: `wireguard.conf.*` for a .conf read (the line in
    `args.line`; the value in `value`; `not_port`, `not_mtu` and
    `not_keepalive` with their bounds, `min` and `max`; `too_long`'s
    `max` in bytes), `wireguard.export.*` for a peer's .conf; `text` is
    the English sentence 0.1.4 sent, which clients show.
  - write: `export_peer` (it hands out private keys): `{ interface,
    public_key, endpoint, addresses, dns, allowed }` → `{ text, name,
    notes }` or `{ error }`, a peer's `.conf`. It reads the config as the
    caller's session has it: rpcd's `uci get` with the caller's session,
    which gives its staged changes and never root's in `/tmp/.uci`, and
    refuses a caller who may not read `network`. The interface must have
    protocol `wireguard`; the peer is found only among its
    `wireguard_INTERFACE` sections, by public key. A wrong list entry is
    named in the error; an `endpoint` may come in `[ ]`.
- **The definition**: protocol `wireguard` (`device: own`, not a `peer`,
  `prefixes` false). Fields: private key (`secret`, Generate by
  `generate_key`), public key (`computed` by `get_public_key`), port,
  addresses, MTU, mark, no host routes; summary: addresses, port. A child
  list (`wireguard_` and the interface) with the peer fields: Generate by
  `generate_pair` on the public key and `generate_psk` on the preshared
  key; public key `unique` among the interface's peers; private key
  `differsFrom` the interface's; `rowTitle` the description, else "Peer"
  and the key's first 8 characters. `status` from `status` (`interfaces`,
  matched by `name`: public key, port, a table of `peers` by `title`).
  Row actions: Export (`on: children`, `show`, `secret`, with endpoint,
  addresses, DNS and allowed IPs fields) and Import (`on: all`, `fill` by
  `parse_conf`, a `textarea` with `file`). 5 buttons in all.
- **Behaviour**: Export works from the config as saved or staged, so a
  peer or interface with unsaved edits says "save first". Import takes at
  most 32 KiB. WireGuard is offered when netifd doesn't answer, as every
  protocol is. Without the package, a `wireguard` interface shows by name
  and keeps its options, and removing it takes its peers.
- **Logins**: a login with `sewr*` and not `*` doesn't get WireGuard.
  Export needs `wireguard-sewr`'s write access. It's granted as any
  package's group (rule 6).
- **What `sewr-settings` gives**: its read access includes the secrets in
  the configs it names (Wi-Fi keys, RADIUS secrets, WireGuard private and
  preshared keys, all in `network` or `wireless`): rpcd's uci access is
  per config (`uci get` hands out the whole config), and `secret` only
  masks a field on screen. Its write access is effectively root: `uhttpd`
  is one of those configs, and its `home`, `cgi_prefix` and `interpreter`
  choose what the web server, running as root, executes. So a status-only
  login is granted `sewr` and `sewr-monitor` (graphs, routes, the kernel
  log, no config), never `sewr*`, which matches `sewr-settings` too. With
  `sewr` alone a login gets access group `sewr` only: `uci get` is refused
  for every config, and `file read` of `/etc/config/wireless` is refused
  (status 6). `sewr-monitor` grants only that object's ubus calls, no
  `uci` or `file`.

### `section.fields`: options on a built-in section

Fields and choices added to a section another screen edits, one the
catalogue (below) lists.

```
{ "slot": "section.fields", "when": ["radius"],
  "screen": "wireless.networks",          a catalogue entry
  "after": "encryption",                  a field the entry lists; else at the section's end
  "choices": { "encryption": [["wpa3-192", "WPA3-EAP 192-bit", "WPA3-192"]] },
  "fields": [ … ] }
```

- `screen`, `after`: an entry this client doesn't have, or an `after` it
  doesn't list, leaves the contribution out. `when` is required: absent
  or empty is a fault.
- `fields`: options the screen doesn't have (one it has is left out by
  itself). A field's `depends` may name the entry's listed fields and the
  contribution's own; anything else is a fault. Options that pass raw
  text into a daemon's configuration (the entry lists them) are refused.
  `generate`, `computed`, `unique`, `differsFrom` and `choicesFrom` work
  as on a protocol; a `textarea` is unknown (a daemon's option is a
  line).
- `choices`: more choices for a select or list the entry lists as taking
  them (one that takes none: unknown): value, label, and a short form for
  the row's summary (default: the value). A value the screen has is left
  out by itself. Choices are offered whenever the contribution shows, so
  a package can't offer one for one mode only (an access point's EAP
  needs hostapd's, a client's wpa_supplicant's); a built-in can. A value
  no choice has any more (package removed) shows as itself and is kept
  until changed.
- Save writes only changed options of the fields it shows, so a
  contribution's options stay in the config, unshown, while it's gone.

### `status.card`: a card on the Overview

`{ "slot": "status.card", "id", "title", "order"?, "blocks" }`: up to 4
blocks of `text`, `values`, `table`, `chart`, `tile` or `bars` under a heading
(tiles next to each other side by side). `order` is
0 to 99 (none: 50); the built-in cards count as one, at 50 (Step 5 as
built). An `input`, `actions`, `form` block, any of the newer blocks
(`tabs`, `log`, `download`, `qr`, `file`), or a table with `rowValues` or
`rowActions` leaves the card out. A source's `{ "input" }` takes that
input's `default`. A table without `limit` shows 10 rows.

### `LIST.column`: a column on a built-in list

```
{ "slot": "LIST.column", "when"?, "id", "source", "match", "by"?, "label",
  "field", "format"?, "map"?, "prefix"?, "empty"?, "sub"? }
```

LIST is one of the lists below. `match` is the list's key, `by` its field
in the source's rows (default: the key's name). MACs compare
case-insensitively; of two rows with one value the first counts. The
value is an item, so what isn't plain text says so. A `match` the client
doesn't know leaves it out. At most 4 columns a list (`LIST_COLUMNS`); the
rest are said. A cell shows `…` until its source answers, `–` if it
failed, with why in a line under the list.

| List | Keys (`match`) | Where |
|---|---|---|
| `interfaces` | `interface` | Interfaces (as lines in a row) |
| `wireless.clients` | `mac` | Wireless clients |
| `dhcp.leases` | `mac`, `ip` | the DHCP page's leases (not the Overview's) |
| `services` | `service` (the init script) | Startup (as lines in a row on the web) |
| `routes` | `target`, `interface`, `table` | Routes' "Routes now" (columns only) |
| `connections` | `source`, `destination` | Connections (columns only) |

A built-in page sewr serves as a definition keeps its list's slot: its
table names the slot it carries (Reference, A list's column slot), and
packages' columns draw there as on the list.

### `LIST.action`: a button per row

`{ "slot": "LIST.action", "when"?, "action" }`, on every list above but
`routes` and `connections` (unknown there).

- Its call has at least one `{ "row": KEY }` (unless it opens a page), so
  it goes to the definition's own object. `file` as its object is a
  fault, `{ "parent" }` a fault; a key the client doesn't know leaves it
  out. `reply: fill` and `file` are unknown here, and so is a `confirm`
  naming a field (a table's row's only).
- It calls a ubus method, never `file exec`: rpcd's exec ACL can grant a
  command line per row only with a wildcard, which lets any argument
  through. So a package with row actions is a `sewr-app-*` with its own
  plugin, which takes the value as data and checks it.
- Key types: a MAC, an IP address, a name (`rowKeyError`), checked when
  the call is made; what fails isn't sent and is said.
- On the web a table gets an Actions column and the pressed button opens
  in a row under it; in the terminal the row opens with Enter. Wireless
  clients and DHCP become rows that open; other lists stay tables.

### `page.action`: a button on a built-in page

`{ "slot": "page.action", "when"?, "page", "action" }`, `page` a built-in
page's path (`/firmware`; one the client doesn't know leaves it out). No
`{ "row" }`, no `fill`. With no row it may run `file exec`, as a page's
`actions` block. The web draws it above the screen, in the shell. In the
terminal `B` (`SHELL_KEYS.buttons`; on System `b`) opens the buttons in the
page's place; Escape goes back, the page stays mounted.

### Opening a page

`"open": "SUB"` in place of an action's `call` (`""`: the page without a
`sub`) opens one of the definition's own `menu` pages (else a fault). No
`reply`, `fields`, `secret` or `exit`. It's navigation inside sewr, not a
link. It's offered only if the session may see that page (a page of text
alone isn't), and gives a page no access of its own: two pages can't keep
each other visible. `open` on a protocol's `rowActions` is unknown.

### `devices.type`: a kind of network device

```
{ "slot": "devices.type", "when", "type", "label", "on"?, "peer"?,
  "fields"?, "summary"? }
```

- `on`: `base` (one device, `ifname`, the slot's required choice), `ports`
  (several, `ports`, a list) or `none` (default). `when` is required: a
  type needs its module (`module` guard).
- The slot's options (`DEVICE_SLOT_OPTIONS`): `name`, `type`, `ifname`,
  `ports`, `macaddr`, `mtu`, and what netifd reads of every device and a
  bridge's port (`protocols.ts`' `DEVICE_OPTIONS` and `PORT_OPTIONS`:
  `ipv6`, `mtu6`, `txqueuelen`, `rpfilter`, `learning`, `isolate`, …),
  shown for every type a definition gives. A type's field for one is left
  out by itself, but `ifname` on a type that isn't `base` is a fault. A field
  with a source or a button is unknown. `bridge`, `8021q` and `8021ad`
  are built-in keys.
- `"peer": OPTION` names a text field that is a second device (a veth's
  other end): its name is held as a device's, and what runs on it blocks
  the row's removal and a rename. `"within": "ports"` on a select makes
  its choices the row's ports as edited; one a change of ports leaves
  behind is refused.
- **The section**: Devices on Interfaces, after Bridges: every `device`
  section with a `type` other than `bridge`. One with no type (a port's
  settings, as LuCI writes them) is Port settings', a section of its own. A type no
  definition gives (LuCI's `vrf`, a package removed or guarded out) shows
  as "vrf, set up in LuCI", name and type read-only, every option kept
  through Save, removable. A type guarded out while a row of it is on
  screen turns that row read-only at the next load.
- **Fixed once saved**: type, name, `ifname` and a VLAN's `vid` (as
  LuCI): the same name mustn't come to mean another VLAN.
- **With the rest of the page**: a device, saved or not, is offered to an
  interface and as a bridge's or bond's port (a bridge is no port).
  Nothing has a port another has; an interface can't use a bond's port; a
  name is checked against bridges, devices and netifd's. A device can't
  go while an interface, a device built on it or a holder's port uses it,
  as edited. A VLAN's device and ID together are unique.
- **Chains**: a device stands on its base and ports, and a VLAN no row
  names on its device (`eth0.2` on `eth0`). What stands on a row isn't
  offered to it. A new port of a device (a bond) that's under an interface
  or other holder through a chain is refused; an interface can't move onto
  a VLAN of a bond's port. A bridge's ports keep their own rule (a VLAN on
  a bridge's port can work). Only what an edit changes is checked. The
  note before applying walks the same chain from the page's device.
- No type to offer: `add.note` says so in place of the button.

## The catalogue

What `section.fields` can reach. The names are the clients' interface:
renaming one is a major change of sewr-web (`docs/versioning.md`), and the
terminal says what it can't find. An entry is added with its first user
(rule 4).

| Entry | Section | Fields to name (`after`, `depends`) | Takes choices | Raw options refused |
|---|---|---|---|---|
| `wireless.networks` | `wireless`, `wifi-iface` | `device`, `mode`, `ssid`, `network`, `encryption`, `key`, `hidden`, `isolate`, `disabled` | `encryption` | `hostapd_options`, `hostapd_bss_options` (the only two whose entries go into hostapd's file as whole lines in OpenWrt 25.12's wifi-scripts, both the ucode and the shell readers) |

## Widgets

The vocabulary. Keys of the newer ones are below.

**Blocks** (a page's or card's content): `text`, `input`, `values`,
`table`, `chart`, `actions`, `form` ([Reference](#reference-the-format-as-built)), and:

| Block | What |
|---|---|
| `tabs` | blocks per tab |
| `log` | a job's output as it comes (as on the Packages page) |
| `download` | a file a source or action makes (a backup, an export) |
| `qr` | text as a QR code: SVG on the web, block characters in the terminal |
| `file` | a file's content, read and written through the package's plugin, never rpcd's file write; its own Save writes at once, outside the form's staged apply with rollback, and says so |

- **`tabs`**: `{ "type": "tabs", "title"?, "tabs": [{ "label", "blocks"
  }] }`, at most 8 tabs; their blocks count against the page's 24. Tabs
  in a tab are unknown. The form may go in a tab (new in sewr-web 0.3.0:
  an older client leaves it out, so a package that puts it in one
  conflicts with `!sewr-web (<0.3.0)`): its edits last while
  another tab is chosen, and its Save and the bar stay the page's. A tab with nothing for the session isn't offered, nor a
  page whose tabs hold only text. Every source loads whatever tab is
  chosen; a file block's edits and a job's output survive a change of tab.
  A page's first `tabs` block works as a built-in page's tabs: in the web's
  address (`?tab=`: the key of the tab's label when it has one, e.g.
  `?tab=speedtest-monitor.history`, else the tab's place from 1, e.g.
  `?tab=2`; a key of digits only, or one an earlier tab has, is its place
  too; never its label's text, which a language changes)
  and on the terminal's tab line (`t`/`T`); a search result for the form
  opens its tab. A later `tabs` block keeps its own choice (a select line
  in the terminal).
- **`log`**: `{ "type": "log", "title"?, "source", "empty"? }`. Its
  source has `parse: { "as": "job" }` and goes only to the definition's
  own object. The reply is `sewr-packages`' `job`: `{ job: { id, running,
  code?, title? } | null, output, offset, next, size, generation }`;
  `running` must be a boolean and `id` a plain line, else there's no job.
  The client adds `id`, `offset` and `generation` to the call, so
  `params` may not name them. It's read every second while the job runs,
  and at once while there's more (only if the last answer moved the
  offset), never while hidden or the router is away, in requests of its
  own. Its `poll` is how often it looks for a job started elsewhere; a
  button starts one with `refresh`. It has one row while a job runs, so
  `busyWhile` and `needs` work, and a change of job or of running loads
  its `then`. Start and Stop are ordinary buttons. The client keeps the
  output's last 256 KiB (`LOG_KEEP`, cut at a line start) and says when
  the start went. `\r\n` ends a line, a line written over shows its last
  state, what isn't plain becomes `�`. A failed read says so; an
  `optional` source's failure is no data. The terminal shows the last 12
  lines, with a button for earlier ones.
- **`download`**: `{ "type": "download", "title"?, "label"?, "source" |
  "action", "name"?, "note"?, "secret"? }`. Made on a click, never with
  the page's loads. A source has `parse: { "as": "file" }` (own object, no
  `poll` or `then`); an action has `reply: "file"`, with `confirm`,
  `needs`, `busyWhile`, `refresh` and `{ "host": true }` as on a page. A
  panel on it is unknown, and so is a `file` reply on a row's button or
  in an `actions` block. The reply: `text` or `data` (base64), `name`,
  `notes`, `error`; at most 1 MiB (`FILE_MAX`). Bytes are saved as they
  came, as `application/octet-stream`. The name: the reply's if it passes
  `fileName` (letters, digits, `. _ -` and spaces, no `/`, no leading `.`,
  at most 64), else the block's (held to the same), else `ID.bin`. The web
  saves at once. The terminal holds it until Save or Close, then saves it
  mode 0600, refusing a link and asking before replacing a file. `secret`
  says the file holds a secret.
- **`qr`**: `{ "type": "qr", "title"?, "source", "field", "row"?,
  "where"?, "empty"?, "note"? }`: a row's value, chosen as a `values`
  block's, at most 1024 characters. Text that isn't plain is said, not
  encoded.
- **`file`**: `{ "type": "file", "title"?, "read", "write", "note"? }`.
  - `read` names a source with `parse: { "as": "file" }`, loaded with the
    page. Reply: `{ text, version?, notes?, error? }`, the text as a
    textarea's (32 KiB, plain, line ends LF, a byte order mark dropped).
    Text that isn't, or that came through `U+FFFD`, is said and not
    offered, so Save can't clobber it. A source with an `{ "input" }` is
    refused (edits held across another choice would go to the wrong
    file). With `optional`, only an object or method not found before
    anything loaded is an empty file.
  - `write` names a button calling the definition's own object, with no
    reply and no panel, in no `actions` block; its `params` may not name
    `text` or `version`. The client sends `{ ...params, text, version? }`.
    Reply: `{ version?, notes? }`, `{ conflict: true }` or `{ refused:
    'conflict' }` (the plugin compares versions; the second is the error
    convention's, api/README.md), another `{ refused: CODE }` (busy
    included: said, nothing saved) or `{ error }`. A conflict keeps the
    text; "Drop
    the edits" loads again. The reply's version is used for the next
    write. A write without `version` means no file was there when read:
    a plugin that keeps versions refuses it (`conflict`) if one is there
    now. A plugin should return the new `version`, or a later Save can be
    a false conflict. Text with `U+FFFD` typed in is refused at Save. A
    blob string ends at NUL, so a file with one is the plugin's to refuse.
  - A load leaves edits alone; what's typed during a save stays. A failed
    read is said; a text already loaded stays with its version, "Load it
    again" is offered, and there's no Save until a read answers. A session
    without the write sees it read-only, and is told. `confirm`, `done`,
    `needs`, `busyWhile`, `refresh` as a button's.
  - The web has a textarea and a file picker. The terminal draws the
    lines (24, then a button) and replaces them from a typed local path.
- `needs`, `busyWhile`, `readOnlyUnless` and `choicesFrom` on a `parse:
  file` source are refused: it has no rows.

**Form fields**: `text`, `number`, `select`, `flag`, `list`, with
`secret`, `depends`, validators, `choicesFrom`, and:

| Field | What |
|---|---|
| `textarea` | several lines (keys, certificates), in a button's panel or a page's form; with `file`, a file read into it; with `binary` too, its bytes as base64 |
| `generate` | a button by a field: an action with `reply: fill`, filling that field and the others it names (a key pair) |
| `computed` | read-only, with a `name`, not an option: worked out from another field by a source |

- **`textarea` in a form**: a page's form only (unknown in a protocol or
  `section.fields`). `raw`, checked as a panel's text (32 KiB, printable);
  a value as loaded isn't checked. Not in a `rowTitle` or `summary`. A
  `fill` takes its lines. Save refuses a section whose values as JSON pass
  60 KiB, saying what each field passed (`tooLongToSend`). The change list
  says "N lines". The terminal shows a line count, never the text; Enter
  asks a local path.
- **`binary`**: `"binary": true` beside `"file": true`, in a panel or a
  form: the file's bytes as base64. At most 24 KiB (`BINARY_MAX`), so the
  base64 fits 32 KiB. A key of its own, not `"file": "binary"`, which an
  older checker would refuse.
- **`generate`**: an action's id. The action must reply with `fill` and
  have no panel fields; its call may take only the row's own fields (`{
  "row" }`). `needs`, `refresh`, `busyWhile`, `confirm`, `done`,
  `unavailable` and `exit` on it are unknown. The reply may fill any field
  of the row, each checked; a failure is said at the field ("Can't
  generate: …").
- **`computed`**: `{ "type": "computed", "name", "label", "source",
  "value", "help"?, "depends"? }`, shown as `.NAME`. The source must take
  exactly one `{ "row": OPTION }`, a stored field of the same list. Its
  value is the reply's `value` (first row, as `parse` makes it), which
  must be a line of plain text passing that field's validator (a key's
  public key is a key), else it's said it couldn't be worked out. Asked at
  once for the loaded value, and for an edit once it passes its validator
  and has stayed unchanged 500 ms; never on a poll, never if the screen
  goes first. The value is shown, never loaded or written. On a page its
  source isn't one of the page's loads, and no block or `needs` may name
  it.

**Section lists**: rows of a section type, add, remove, sort, `named`,
`rowTitle`, `summary`, and:

- `unique`: no other row of the list (a child list: of the same parent's
  children; a protocol's: of its other interfaces; a section's: of the
  section's rows) has the value ("Already in another row of this list").
  On a named page section: unknown.
- `differsFrom: { "parent": OPTION }`: not the parent row's value. Where a
  row has no parent (a protocol, `section.fields`, a `devices.type`),
  `{ "field": OPTION }`: not another field's (its own, or one `depends`
  may name). On a page's form: unknown.
- A field hidden by `depends` never blocks Save through `unique` or
  `differsFrom`.
- `rowTitle` with several options: the first non-empty is taken, each cut
  to `max` characters with a `label` before it ("Peer abcd1234…"); never
  a `secret` option.
- On a child list: `named`, `sortable` and `.name`. A name is refused if
  any section of the network config has it. A move goes past another
  interface's rows, never swapping with them.
- Other checks across rows stay built-in code. Reading a file into rows
  is the package's plugin's (rule 8), through Buttons that use a reply.
- Per-row values and buttons, choices from a source and checks across
  fields: Rows, choices and checks as built.

**Values**: formats `text`, `number`, `bps`, `bytes-rate`, `ms`, `bytes`, `time`,
`time-ms`, `ago`, `seconds`, `percent`, `url`, `priority`, `message`,
and `map`; `state` (yes or no, as a
word and a mark: a recent handshake); `signal` (dBm; 0, which a driver
gives for none, shows `–`; a chart's domain goes below 0 for it). An item
may have `empty` and `sub`. An age or state over time is worked out by the
package's plugin, never against the browser's clock, except `ago`: seconds
before the reply, drawn as a time on the client's clock (Reference).

## Validators

The only client code a definition names: core's `validators` (`host`,
`port`, `ipaddr`, …), in a field's or a text input's `validate`. One is added only for a
check the browser must make as the user types, for a kind of value, not a
package (rules 3 and 8). Among them: `ipprefix` (an IPv4 or IPv6 address
or network), `mark` (a firewall mark, `0x` and up to 8 hex digits),
`key32` (32 bytes as base64: 44 characters, `=` last, the character
before it one of the 16 that leave the padding bits zero), `netdev` (a
Linux device name).

Adding one is a client release; packages using it conflict with older
sewr-web (`!sewr-web (<X)`).

## The terminal and versions

The terminal isn't an apk package on the router, so no floor stops an old
terminal from meeting a new definition. It leaves out what uses what it
doesn't know, shows the rest, and says "a newer sewr terminal is needed
for PAGE". It reads sewr's version from `sewr-ext list`:

- older than the sewr floor of the sewr-web it was built with
  (`SEWR_DEPENDS` in `packages/sewr-web/Makefile`, a constant at build):
  the router's sewr is too old;
- a later major than the sewr it was built with (`PKG_VERSION` in
  `packages/sewr/Makefile`; a later minor while sewr is 0.x): the
  terminal may be too old;
- `dev`: nothing;
- no `sewr-ext`: the router's sewr has no extensions; denied: the account
  may not list them.

The web's floor is an apk conflict.

## Packages

- `sewr-def-*`: definitions and ACLs only, over another package's backend
  (`ext.d/*.json`, `acl.d/*.json`). A package that ships any plugin, even
  one that only checks a value and calls the backend's tools, is an app.
- `sewr-app-*`: also its own backend: scripts, and a ucode plugin in
  `/usr/share/rpcd/ucode`, one self-contained file importing no other
  `.uc` (sewr's modules aren't an interface between packages). Every rpcd
  reload leaks a descriptor per plugin file and per imported module
  (`docs/rpcd-fd-leak.md`), so one file keeps that to one.
- `sewr-theme-*`: themes (`docs/versioning.md`).

sewr.mk checks the group names of rule 6 for def and app packages at build
(`Sewr/check`: `ui/tools/sewr-ext-check.ts` where Node is, else
`scripts/sewr-acl-groups.py`): every ACL group is `ID-sewr`, ID one of
the package's ext.d files, none begins `sewr` or `luci-`, and an ACL file
that isn't a JSON object fails the build. It's a
prepare hook (`Hooks/Prepare/Pre`), so a package's own `Build/Prepare` or
`Package/NAME/install` doesn't drop it.

## Labels and translation

Translation isn't built, but format 2 takes it: every label, help and
message, a definition's or a plugin reply's (`notes`, `error`, an
import's `why`), may be a string or `{ "text": "…", "key":
"speedtest-monitor.run" }` (both required; a definition's may also say
its `kind`, Kinds of text below; another key in it is unknown). `key` is
at most 64 of a-z 0-9 `.` `_` `-`: by convention the definition's id, a
dot and a name of its own (sewr's own definitions' begin `sewr.`), which
`sewr-ext-check` warns about otherwise. A client shows `text`. A later
`sewr-i18n-LANG` package maps keys to text, with no new format. A reply's
message may also have `args`, an object of named strings and numbers its
key's words put in (`{ "line": 3, "value": "0" }` for "Line {line}:
ListenPort “{value}” …"): a plugin sends what its sentence needs as
values, never pieces of English, and `text` the whole English sentence,
which every client shows until it has words for the key (one from before
`args` ignores them).

- **Choice and `map` labels too.** A choice's label (`[value, label]`
  in an input's or a field's `choices` and a least's `values`, a slot's
  `[value, label, short]`) and each label of a `map` (`labels`,
  `splitLabels`, `exit`) take `{ text, key }` as any label does. Not
  new: every client since 0.1.0 checks them as labels, so no floor is
  needed. A form field's `default` and a state's `ok`, `warning` and
  `problem` lists are values, not text: a key there isn't asked for. A
  form field's `placeholder` written as a string is a value too: make it
  an example of a value (`eth0.2`) and put its words in `help`. One that
  has to be words is `{ "text": "Phone", "key": "wireguard.phone" }`,
  an example (Kinds of text, below), which needs the floor there.
- **Each place its own key.** A translation will word a text where the
  checker reads it, by its key, so one English text may have a key per
  place. Keys are a flat namespace: no key is also the start of another
  (`foo.end.label` and `foo.end.confirm`, not `foo.end` and
  `foo.end.confirm`). A tab's id is its label's key (`tabs`, above).
- **`sewr-ext-check` warns** on each text without a key (but one
  without a letter: a number, a time, a sign, which a locale formats)
  and each key that doesn't begin with the definition's id and a dot: a
  line each (`FILE: PLACE: text without a translation key (warning:
  write { "text": …, "key": "ID.…" })`, `FILE: PLACE: key “K” doesn't
  begin with “ID.” (warning)`), on stderr after the problems, counted
  in its last line, never failing the check or the build. sewr's own
  packages and the examples have a key on every text with a letter.

The plan for it, and for the wording around it, is in [i18n.md](i18n.md).

### Kinds of text

What a text is decides whether a user may hide it, as sewr's own texts
do (i18n.md, Kinds of text): sewr's settings page has a switch for each
of the four asides, `explain` (what something is or does), `hint` (how
to use the UI, a value's syntax), `example` (a sample value) and
`advice` (what one may want to do), all off until turned on. The others
are never hidden: `warning` (a risk, what can't be undone), `error`,
`state` (what is so now: nothing to show, read-only, done) and `confirm`
(a question); `text` is anything else.

Each place has a kind, so most texts need none:

| Place | Kind |
|---|---|
| `intro`, `help` (a field's, a section's, a protocol's children's, a named list's, a panel field's), a block's `note` | `explain` |
| `empty` of a block, a list section or a protocol's children; `readOnlyNote`; a button's `done` and `unavailable` | `state` |
| a button's `confirm` | `confirm` |
| a button's `exit` labels; a check's `message` | `error`; `warning` for a check of `level` `hint` (said where a warning is, not blocking) |
| a `placeholder` (an input's, a filter's, a named list's, a panel field's; a form field's in words) | `example` |
| a text block's `text`; labels, titles, choices, `map` values, a column's or a value's `empty` | `text` |

- **A text of another kind than its place's says so**: `{ "text": "At
  least 5 minutes in all.", "key": "ddns.at_least_5_minutes_in_all",
  "kind": "hint" }`. The key is required with a kind, as it is in `{
  text, key }`. A label, a title, a choice, a `map` value and a check's
  message are shown whatever their kind.
- **A text that mixes kinds is parts**, said one after another (joined
  as the UI's language joins sentences) with the hidden ones left out:
  an array of 1 to 4 `{ text, key, kind }`, each part with its own key,
  one without a kind of its place's. Only where a text may be several
  sentences: `help`, `note`, `intro`, a block's, a list's or children's
  `empty`, `confirm`, a text block's `text` and `readOnlyNote`; at most
  the place's length in all, with a space between. A help that warns:

  ```json
  "help": [
  	{ "text": "One file per period.", "key": "nlbwmon.one_file_per_period" },
  	{ "text": "The default under /var is in RAM: emptied on reboot.", "key": "nlbwmon.the_default_under_var_is_ram", "kind": "warning" },
  	{ "text": "A path on flash or USB storage keeps the history.", "key": "nlbwmon.a_path_on_flash_or_usb", "kind": "advice" }
  ]
  ```

  and a question naming its risk: `"confirm": [{ "text": "Stop pbr?",
  "key": "pbr.stop_pbr" }, { "text": "Its policies no longer apply: …",
  "key": "pbr.its_policies_no_longer_apply", "kind": "warning" }]`.
- **Hidden** is left out where the clients draw it: a help or a note
  hidden takes no room, a text block made an explanation isn't drawn, a
  card of hidden text isn't shown. A read-only section says so
  (`readOnlyNote`) whether its help is shown or not. Put what must stay
  in a protected part: an `empty` made only advice would leave nothing
  saying there's nothing, a `confirm` made an aside no question.
- **`sewr-ext-check`** refuses an unknown kind (the clients leave out
  what has it) and warns on a kind the place has anyway, on a text a
  user may hide all of where the place's kind is never hidden (an
  `empty`, a `confirm`, a `done` … of asides only), on parts that are
  one, and on a key that parts of different kinds share.
- **A floor**: a client from before kinds leaves out what has a `kind`
  (an unknown key in a text) and refuses the whole definition for parts
  or a form field's placeholder in words (not the string it wants), so
  a package that uses them conflicts with the sewr-web releases before
  kinds, `!sewr-web (<0.3.1)` ([versioning.md](versioning.md)). An
  older terminal can't be held off: it leaves out what has a `kind`,
  and refuses a definition with parts.

## Built-ins and first users

| What | Slot | Whose |
|---|---|---|
| ddns, nlbwmon, pbr, vnstat2 and speedtest-monitor pages | `menu` | `sewr-app-ddns`, `-nlbwmon`, `-pbr`, `-vnstat2`, `sewr-def-speedtest-monitor` |
| static, DHCP, DHCPv6, PPPoE, none | `interfaces.proto` | built in |
| WireGuard: protocol, peers, tunnels' state, keys, `.conf` import and export | `interfaces.proto` with `children`, `status`, `rowActions` | `sewr-app-wireguard` |
| VLAN devices (802.1q, 802.1ad; `8021q` is in the default kernel) | `devices.type` | built in |
| MAC VLAN, Virtual Ethernet and bonded devices (`kmod-macvlan`, `kmod-veth`, `kmod-bonding` aren't default) | `devices.type` | `sewr-def-macvlan`, `-veth`, `-bonding` |
| EAP (an access point's RADIUS servers, a client's credentials) and 802.11r (on PSK and SAE, not EAP), by `feature` answers | `section.fields` | built in |
| speedtest-monitor's latest results on the Overview | `status.card` | `sewr-def-speedtest-monitor` |
| System log (logd's `log read`) | `menu`, at the built-in page's path | built in: sewr's own definition (`core/src/built-in-defs.ts`, step 8 item 9) |
| Kernel log (`sewr-monitor dmesg`, read by the `dmesgRows` adapter) | `menu`, at the built-in page's path | built in: sewr's own definition (`core/src/built-in-defs.ts`, step 8 item 9) |
| Processes (`sewr-monitor processes` read by `processRows`; `kill`'s pid an int by its call's `types`) | `menu`, at the built-in page's path | built in: sewr's own definition (`core/src/built-in-defs.ts`, step 8 item 9) |
| Connections (`sewr-monitor conntrack` read by `conntrackRows`, names from the DHCP leases joined, the packages' `connections.column`) | `menu`, at the built-in page's path | built in: sewr's own definition (`core/src/built-in-defs.ts`, step 8 item 9) |

Stays code: the shell and sign-in, the apply bar and rollback, the
built-in screens' layout and own choices (Wireless hiding SAE and OWE
where the build lacks them), the Overview's own cards, bridges, Firmware,
Backup, Packages, Diagnostics, Graphs and the channel scan.

## Coverage against LuCI

| LuCI | Here |
|---|---|
| luci-app-* with a page (ddns, pbr, nlbwmon, vnstat2, sqm, mwan3, upnp, adblock, …) | `menu` |
| luci-proto-* (~30) | `interfaces.proto`, with `children`, `status` and `rowActions` for peers, live state or config files; batman-adv's are protocols too (`batadv`, `batadv_hardif`, `batadv_vlan`). The packages feed's `proto-bonding` isn't taken up: bonds are netifd devices |
| device types on LuCI's Devices tab (VLAN, MAC VLAN, Virtual Ethernet, bonding) | `devices.type`; VRF a package's when one wants it. A port's own options (MAC address on a typeless `device`) and a bridge's VLANs stay LuCI's |
| mobile protocols (3G, QMI, MBIM, NCM) | `interfaces.proto` (`device: own`, its own `device` field with `choicesFrom` a source listing modems) |
| luci-proto-openconnect, openvpn, vpnc, sstp | `interfaces.proto`; certificates and config files through a button's panel or `menu` with `file` |
| luci-app-openvpn (instances, the `.ovpn` editor, start/stop) | `menu`: a section list with `file`, a `textarea` taking a file, row buttons |
| ModemManager's panel | `menu` or `status.card`: `mmcli` values through the package's plugin |
| `view/status/include/*.js` (Overview additions) | `status.card` |
| options added to Wi-Fi by other packages | `section.fields`; to interfaces and DHCP once they have catalogue entries |
| luci-app-wol, buttons on leases or clients | `dhcp.leases` and `wireless.clients` `LIST.action` |
| luci-theme-* | `sewr-theme-*` |
| luci-i18n-* | labels with keys, later |

Not covered, on purpose: a package's own JavaScript (LuCI's custom
widgets, maps, terminals). Those wait for a widget the clients add.

## Reference: the format as built

What the clients accept today, in one place: the rules other sections
refer to. A package installs a JSON definition as
`/usr/share/sewr/ext.d/NAME.json` and its own rpcd ACL file. A definition
contributes to slots, named places on sewr's screens (`ui/core/src/slots.ts`):

| Slot | Adds |
|---|---|
| `menu` | a page |
| `interfaces.proto` | a protocol on Interfaces |
| `devices.type` | a kind of device on Interfaces |
| `section.fields` | options on a Wi-Fi network |
| `status.card` | a card on the Overview |
| `LIST.column`, `LIST.action` | a column or per-row button on a built-in list |
| `page.action` | a button above a built-in page |

A page is `#/p/NAME` (others of the definition `#/p/NAME/SUB`, by `sub`)
and shows for sessions that may use something on it, once its guards hold.
It goes in Plugins unless its `group` is Status, Network, System or
Services, ordered by `order` (0–99; built-in pages count as 50, as do
pages without one; ties keep built-ins first, then package pages by file
name).

Every group a package's ACL files define is `ID-sewr`, ID one of its own
definitions' ids (sewr-def-speedtest-monitor's is
`speedtest-monitor-sewr`); none begins `sewr` or `luci-`. `sewr.mk` checks
this at build (`Sewr/check`). A `sewr-…` group would reach every login
with `read 'sewr*'` or `write 'sewr*'` on install; installing a package must
not widen existing logins. apk won't install two packages owning the same
`ext.d/ID.json`, so no two share a group. An administrator grants the group
per login (`list read 'speedtest-monitor-sewr'`, `list write` for buttons
and settings); root (`*`) has it anyway. ubus objects named `sewr` or
`sewr-*` are sewr's and no package's definition may call them (sewr's
own, shipped in the client, may call a few: rule 6); a package's own are
`ID-sewr`.

A definition is data only: nothing in it is rendered as HTML, followed as
a link or run as code (a script would have the user's whole session). In
outline:

```
{
  "sewr": 2,                       the format
  "id": "NAME",                     the file's name: a-z first, then a-z 0-9 -, at most 32
  "guards": { "monitor": { "file": "/usr/bin/speedtest-monitor" } },  what must be installed, by name: see Guards
  "inputs": { "range": { "label": "Period", "choices": [["86400", "24 hours"], ["604800", "7 days"]], "default": "604800" },
              "host": { "label": "Host", "type": "text", "validate": "host" } },   a select, or typed: see A text input
  "sources": {
    "history": {
      "object": "file", "method": "exec",
      "params": { "command": "/usr/bin/speedtest-monitor", "params": ["history", { "input": "range" }] },
      "parse": { "as": "tsv", "from": "stdout" },      or { "as": "json", "path": ["key", …] }
      "readonlyExec": true, "optional": false, "poll": 5, "then": ["another source"]
    }
  },
  "actions": {
    "run": { "label": "Run test", "call": { "object": …, "method": …, "params": …, "types": { "pid": "int" } },
             "confirm": "asked first", "needs": ["source"], "unavailable": "why not",
             "busyWhile": { "source": "status", "since": "started", "maxSeconds": 1800 }, "exit": { "1": "what exit status 1 means" }, "done": "said after", "refresh": ["source"] }
  },
  "contribute": [                  at most 16
    { "slot": "menu", "when": ["monitor"],      when: the guards that must hold (optional for a page)
      "sub": "logs",                            optional: a second page of the definition, at #/p/NAME/SUB
      "title": "Speed test", "intro": "plain text",
      "group": "Services", "order": 10,          optional: where the navigation lists it (Plugins by default)
      "blocks": [ { "type": "text" | "input" | "values" | "table" | "chart" | "actions" | "form" | "tabs" | "log" | "download" | "qr" | "file", … } ],
      "form": { "config": "uci-config", "sections": [ { "title": …, "section": "name or @type[0]", "fields": [ … ] },
                                                    { "title": …, "type": "a section type", "fields": [ … ], …: see The form } ] } }
  ]
}
```

Inputs, sources and buttons are shared by a definition's contributions. A
page loads and checks access for only those its blocks and form name, and
those they name in turn (`then`, `needs`, `busyWhile`, `refresh`). Any
label, help or message may be a string or `{ "text": "…", "key":
"speedtest.run" }` (`key`: at most 64 of a-z 0-9 `.` `_` `-`, for later
translation); the text is shown. It may say its `kind`, and a help, a
note, an intro, an empty, a confirm, a text block's text or a
readOnlyNote may be parts of different kinds (Kinds of text).

- **Sources** are ubus calls made when the page opens (one request for
  all), on `poll` (3–3600 s, while visible), when an input they take
  changes, after a button naming them, and when a source listing them in
  `then` changes. A reply becomes rows:
  - `json` takes the value at `path` (an array: a row per element; an
    object: one row; scalars only, an array of scalars as space-separated
    text), from the reply or from JSON text in its `from` key (`stdout`).
    A `*` in the path (at most two) steps into every element or value; rows
    below inherit that element's scalars (vnstat's `["interfaces", "*",
    "traffic", "day"]`). A trailing `*` takes an object keyed by name as
    rows, as an array (the names aren't kept: a row has only what its
    value holds). `columnsAt` names columns for array rows (nlbw's
    `{ "columns": […], "data": [[…], …] }`; not with `*`). Missing or
    unparseable JSON is an error.
  - `tsv` takes text from `from` (`stdout` of file exec, `data` of file
    read), tab-separated, columns from `columns` or a `# a b c` line (an
    invalid name is skipped in place).
  - At most 10000 rows (the newest) and 1 KiB per value. `optional`: a
    failure means no data, not an error. A reply to an outdated request is
    dropped; a poll waits for the previous one.
- **Widgets**: `values` (one row, `first` or `last`, as label: value),
  `table` (`where`, `latestBy`, `newestFirst`, `limit` with "show more";
  what the user may choose, each opt-in: `filter`, `sort` and `least`,
  and totals per group, `groupBy`, below; a row's `state`, below; a
  column's `rate` across polls, by `rateBy`, below),
  `chart` (lines over time: `x` in epoch seconds, `series` of fields
  (a series' `rate`: a counter's growth per second, below),
  split by `splitBy`, at most 8 lines, over `span` seconds or an input's
  choice; `keep`, a window of polls kept in the client, below; what the values are, which decides how it may be drawn:
  `measure` `level` (a value sampled, the default: `line`, `area` or
  `bars`), `total` (an amount per bucket: `bars`, or `area` when its
  `shape` is `parts`) or `event` (separate runs: `dots`), `shape`
  `separate` (the default), `parts` (of one whole: stacked when filled)
  or `pair` (two series, in and out: the second below zero when
  filled), and `forms`, those of the measure's it allows, the first the
  default; a theme or the terminal's setting picks among them, a form
  the measure doesn't fit leaves the page out), `tile` (as the
  Overview's own: a `title`, a row's `value` (`field`, `format`, `map`,
  `prefix`) by `row` and `where`; `trend`, that field (or `field`) over
  `x` from the tile's source or its own `source`, `where`, `span`, `keep`
  and `rate` as a chart's, drawn by `measure` and `forms` as a chart's of one line;
  `state`, a field of the row: a value in `problem` a problem, in
  `warning` a warning, and with `ok` any value not in it a warning, shown
  by `map`), `flow` (rows as flows, a sankey: `value` a field and its
  `format`, `views` (1 to 3, a select when there are more) each a `label`
  and 2 or 3 `columns` of a `field`, its `label`, maybe a `lookup` (below:
  the name in place of the value) and maybe `empty` (the step's label for
  a row without the field, else "–"; new in sewr-web 0.3.0: an older
  client doesn't know it, leaves out the page with it, saying a newer
  client may know it, and shows the definition's other pages, so a
  package that uses it conflicts with `!sewr-web (<0.3.0)`); each column's `top`
  (1 to 7, default 5) labels kept by value, the rest as Other; colours by
  the first column; the flows as a table too; its value a `rate` across
  polls, by `rateBy`, below; not on a card), `bars` (a
  bar per category, a field not time: below), `actions`, `input` (a select of an input's choices, or a text input's field), `text`,
  `form` (where the form goes), `tabs`, `log` (a job's output, source
  `parse: { "as": "job" }`), `download` (a file from a source,
  `parse: { "as": "file" }`, or a button, `reply: "file"`), `qr` (a row's
  value), `file` (a plugin's file read and written with its own Save, at
  once) and `upload` (a file sent to the plugin and checked there: below;
  not on a card). Keys and replies are under Widgets. A value has a
  `format` (`text`, `number`, `bps`: bits a second, `bytes-rate`: bytes a
  second as Connections draws them, "1.20 MiB/s", `ms`, `bytes`, `time`, `time-ms`, `ago`,
  `seconds`, `percent`, `state`, `signal`: dBm, `url`: password masked,
  `priority`, `message`: below),
  optional `map`, `prefix`, `sub` (a smaller second line) and `empty`; a
  `values` item or a table's column also `lookup` (below). Keep column
  labels short (about 10 characters): narrow screens show rows as label:
  value lines.
- **An age, `ago`**: a number of seconds before the reply the row came in
  (an age, as of the poll), drawn as a time on the client's clock: when
  that reply arrived less the seconds: the time of day if that falls on
  the local day the reply came (as `time-ms`), else the text `time` has. So times
  are right where the router's clock isn't yet (no real-time clock, no NTP
  yet), as the Kernel log's. The input is the age itself, one field: a
  plugin with seconds since boot hands its uptime less them. The reply's
  time is taken as it arrives (each row stamped when its reply becomes
  rows) and kept with the row, so a row shows the same time however often
  it's drawn; the next poll's rows have that poll's, on a page, a card and
  a list's column alike (a card's or a column's source whose reply is as
  before but shows a later time takes the new rows too). The rows' keys
  (which row is which as they come again, and a source's `then`) use the
  time shown, not the age, which grows with every poll. A reply is stamped
  when the whole request it came in returns, so a source batched with a
  slow call is late by that call's delay (unverified on a router; the
  Kernel log polls alone). Anything but a number shows as it is. A table sorts it as the time shown (newest first at
  first) and the filter matches the time's text; grouped, a group's row
  shows the age its rows share (none where they differ: an age isn't of a
  summed format), at their reply's time. A `where`, a `state`, a `least`
  and a row's values in a call take the seconds as they came. A lookup
  takes only a value of format `text`, so an `ago` value isn't looked up,
  and a value found is drawn as text: a source's age as a lookup's
  `value` shows the seconds. Allowed where a value is a row's as its reply
  came: a `values` item, a table's column, a `sub`, a row's value, a
  tile's `value` without a `trend`, a `LIST.column`, a card's; refused
  where it isn't: a `chart`'s or a `flow`'s format, a tile's with a
  `trend` (drawn in its value's format), a protocol's `status` (drawn with
  the interfaces' state).
- **Log formats**: general to any package that shows log lines, none
  one package's (core's `format-value.ts` and `syslog.ts`).
  - `time-ms`: a time in milliseconds since the epoch (logd's), drawn as
    the time of day if it falls on the local day its row's reply came,
    else as `time` draws seconds (date and time); sorts as a time. Allowed wherever `time` is (a
    chart's, a flow's, a tile's trend, a protocol's status; not bars,
    which are of an amount).
  - `priority`: a syslog priority (facility × 8 + severity, a whole
    number 0 to 1023), drawn as logread prints it, `daemon.info`: the
    facilities by syslog.h's names (`kern`, `user`, `mail`, `daemon`,
    `auth`, `syslog`, `lpr`, `news`, `uucp`, `cron`, `authpriv`, `ftp`,
    `local0` to `local7`, and `mark` for 24, as glibc's and musl's
    facility names have it; any other facility, with no name, is shown as
    the number, as the built-in log does: `12.notice`), the severities by logread's (`emerg`,
    `alert`, `crit`, `err`, `warn`, `notice`, `info`, `debug`: `warn` and
    `err`, not `warning` and `error`). Anything else shows as it is. A
    field a table's column (or a column's second line) draws as
    `priority` is a priority field: its `least` and its row `state` take
    severity names, not the values as they came (below), so one list
    covers every facility. A table sorts it by severity, most severe first
    at first (the facility not compared, ties as listed); the filter
    matches the text drawn (`kern.`). A `where`, a tile's `state` and a
    row's values in a call take the number as it came.
  - `message`: any text, drawn as the built-in log draws a message (core's
    `replacedLine`): each character that isn't plain text, a control
    character (C0 but tab and line feed, DEL, C1), a bidirectional mark,
    embedding, override or isolate, and the invisible ones (zero width
    space, word joiner, the invisible operators, BOM) and the line and
    paragraph separators (U+2028, U+2029), as �, so the rest can be read.
    It lets through exactly the characters `text` does, apart from the
    ones a log line never needs, which are also each a �: the Hangul
    fillers (U+115F, U+1160, U+3164, U+FFA0), U+180E, U+206A to U+206F,
    U+FFF9 to U+FFFB, soft hyphen (U+00AD) and U+034F; and a lone
    surrogate. Variation selectors, tags, ZWJ and ZWNJ stay (parts of
    emoji and of names). On one line: a line
    break becomes a space (a CR before it a �), as the terminal's log
    draws a kernel message's continuation lines (the web's log keeps them
    as lines: a table cell is one line in both clients). Where `text`
    shows "(not plain text)" for such a value, a `message` shows it so.
    Sorted and filtered by the text drawn.
- **A table's filter and sort**: done in the client, over the rows the
  source gave (after `where`, `latestBy` and `newestFirst`, before
  `limit`), never sent to the router.
  - `"filter": true` or `{ "placeholder"?, "fields"? }`: a typed filter,
    matching the text each column shows (its value as formatted and
    mapped, and its `sub`), in any case. With `fields` (1 to 16, each
    once), only the text drawn of those fields: each must be one a column
    draws as its value or its `sub` (else a fault: there'd be no text of it
    to match). A column whose value's field is listed matches that line (a
    name looked up and the value it was found for too); its `sub`'s field
    listed, its second line; neither, the column isn't matched. A
    column's `empty` text counts as that column's drawn text: matched
    whenever a listed field of that column is empty, as it is without
    `fields`. A
    package's slot columns are never matched, with or without `fields`.
    An older client leaves out the page using `fields` (an unknown key of
    `filter`'s object), not the definition. The System log's
    `{ "fields": ["msg", "priority"] }` matches the message and the level
    (`daemon.info`), not the Time column.
  - `"sort": true` or `{ "field", "descending"? }`: the user sorts by a
    column, a click on its heading in the web (its first way, the other,
    then as listed; a select where the table stacks), `S` in the terminal
    (the table the cursor is in, else the first that sorts: each column in
    turn, then as listed) and `D` the other way. With `field` (one of the
    columns') it starts sorted by that column, else as the source has the
    rows. A column of a number format (`number`, `bytes`, `bps`, `bytes-rate`, `ms`,
    `time`, `time-ms`, `ago`: by its time, `seconds`, `percent`,
    `signal`; `priority`: by its severity, most severe first) sorts by
    value, largest first at first; any other by the text shown, A to Z,
    digits in order. Empty values go last either way; ties keep the
    source's order. A number shown the same as another's (0.2% and 0.4%,
    both 0%) is a tie too, unless a `map` names either value or it shows as
    no plain text; `number` and `priority` compare in full, a time by the
    second it shows.
  - `"least": { "field", "label", "values": [[value, label], …], "default"? }`:
    a select (`label`) of the field's least value shown, a least severity:
    `values` least first, 2 to 16, each once; a row whose value isn't
    among them counts as the least (shown only at the first). `default`
    (one of them) is chosen at first, else the first. On a priority field
    (Log formats) the values are severity names, least severe first
    (`[["debug", "All"], ["warn", "Warnings and worse"], ["err", "Errors
    and worse"]]`; a subset, each once), and a row's severity is compared
    in syslog's order: `err` shows crit, alert and emerg of every facility
    too, and a severity between two values counts as the lesser; one below
    the first, or a value that isn't a priority, counts as the first.
  - What's left out is said ("3 of 120 rows"), and a table the filter
    empties says "Nothing matches." with its controls still there. The
    choice lasts while the page is open. Values per row are asked for the
    first 32 rows as filtered and sorted. On a `status.card` each of the
    three is unknown (a card has nothing to choose): the card is left out.
  - `false` for `filter` or `sort` is the same as leaving it out.
- **A table's totals per group**: `"groupBy": { "field", "label", "sum"?:
  [field, …], "count"?, "grouped"? }`, a choice the user turns on and off
  (`label`, "Per host": a checkbox in the web, a flag in the terminal; on
  at first with `"grouped": true`), done in the client as Connections'
  totals per host.
  - Grouped, the table shows a row per value of `field` (one of the
    columns'; rows without it are one group), in the order each first
    came. Each field in `sum` (one of the columns', of a summed format:
    `number`, `bytes`, `bps`, `bytes-rate` or `seconds`, without a `map`; not `field`;
    each once; nor may a column's `sub` of that field be of another
    format) is the sum of the group's values that are numbers, none
    if none is. Any other column, its `sub` too, shows the value all the
    group's rows have, else nothing (not its `sub` as the value, not its
    `empty` text). `count` (a label) adds a column after
    the table's own: the rows in each group. At least one of `sum` and
    `count`.
  - Grouping comes after the least and the filter, so the totals are of
    the rows that match, and before the sort and `limit`: the sort orders
    the groups (the count column sorts too), "show more" shows more
    groups, and what's left out is still said in rows. A sort by the count
    is dropped when the rows are shown again.
  - A group's row has no values or buttons per row (`rowValues`,
    `rowActions`): their columns are left out and nothing is asked while
    grouped. Turning grouping off asks the values of the rows shown again.
  - On a `status.card` it's unknown (a card has nothing to choose): the
    card is left out.
- **A table row's state**: `"state": { "field", "problem"?, "warning"?,
  "ok"? }` on a `table`, a page's or a card's: a tile's `state` without
  its `map`, by the row's field, matched as a tile's (core's
  `severityOf`, one code for both): a value in `problem` (a list of
  values, at most 32, as a tile's) makes the row a problem, in `warning` a
  warning, and with `ok` any value not in it a warning; a row without the
  field, or with a value in none of the lists, is in none. The web draws
  the whole row in the theme's tone (`tr[data-state]` `bad` or `warn`,
  the text in `--danger` or `--warning`; the built-in log colours less:
  a warning's severity cell only, an error's severity and message), its
  first cell
  saying "Problem:" or "Warning:" to a screen reader; the terminal in
  red or yellow, with a mark before the first cell that doesn't need the
  colour (`✗` a problem, `!` a warning, as Health's; a space for the
  rest, so the cells line up). On a priority field (Log formats) the lists
  are severity names, matched by the row's severity whatever its facility
  (`"problem": ["err", "crit", "alert", "emerg"], "warning": ["warn"]`); a
  value that isn't a priority is in none (with `ok`, none either).
  Grouped (`groupBy`), a group's row is in
  the state of the value all its rows have when the field is a column's
  (or a column's second-line field), else none; a field `groupBy.sum`
  sums isn't one (its row holds the sum), so the checker refuses a
  `state.field` that is in the `sum`. In place of the lists, `"atLeast":
  { "warning"?, "problem"? }` matches a number: at least `problem` (a
  number, within ±1e15) a problem, else at least `warning` a warning,
  anything else (not a number, none) in none; at least one of the two,
  `problem` not under `warning`, and no `ok`, `warning` or `problem` list
  beside it (a fault), nor on a priority field. A rate's state (below)
  takes it, as Processes' CPU at 50 % or more: `"state": { "field": "cpu",
  "atLeast": { "warning": 50 } }`; on a card's table too. A tile's
  `state` has no `atLeast` (an unknown key: no first user). An older
  client leaves out the page or card with a `state` (an unknown key), and
  with an `atLeast` the same, so a package using either conflicts with
  older sewr-web (Versioning).
- **A list's column slot (sewr's own only)**: `"slot": { "name", "keys"
  }` on a page's `table` in one of sewr's own definitions (step 8 item 1)
  names the public `LIST.column` slot the table carries, so packages'
  columns on the built-in list it replaces stay (`"slot": { "name":
  "connections.column", "keys": { "source": "src", "destination": "dst" }
  }`). `keys` gives each of the list's keys (the `match` a package's
  column names) as the row's field that holds it.
  - **A package's** table naming a slot is a fault (the definition
    refused), not left out: a slot is sewr's public API, which no
    package's page provides, in this format or a later one (as a
    built-in's calls, rule 6). The schema has no `slot`.
  - **Checked** when the built-ins are (`checkBuiltIns`, which throws: sewr's
    fault): `name` a list's column slot (`LIST.column`, not
    `LIST.action`), `keys` exactly the list's keys, each a field a column
    of the table draws; one table a page carries a slot, one page a slot.
  - **Rows** match as on the code page: each key the row's field as the
    source handed it (a name looked up and a rate are fields of their
    own), compared as `LIST.column` compares (a MAC without case, the
    first row of a value); the cell as there (`…` loading, `–` failed or
    none, the column's `empty`), what's said (a failed source, a column
    past 4) under the table.
  - **Placement**: after the table's columns and its values per row,
    before its buttons, in index order, at most 4 (`LIST_COLUMNS`), as on
    the list. The sort, the filter, a `least`, a row's `state` and
    rates are the table's own columns' (a package's column is text,
    neither sorted nor filtered by, as on the code page's list); "show
    more" shows more rows with their cells. Grouped (`groupBy`) none: a
    group's row is many of the list's rows, as it has no values or
    buttons per row. Loaded only when the router lists a column for the
    slot and the table is shown, as on a code page (`slottedTable`,
    `ListExtras`); the packages' sources are loaded and polled all the
    same while the table is grouped, which draws none of their columns.
    What's said under the table (a failed source, a column past 4) is
    there whatever the table shows: no rows, a filter that matches
    nothing, its own source loading or failed.
- **A confirmation that names the row**: a table row's button's
  `"confirm": { "text", "key", "field" }` in place of the plain text
  asks `text` as it would, and its confirming button says the row's
  `field` after the button's label: End's, on dropbear's row, is "End
  dropbear" (web: the button and the question's name; terminal: what `y`
  does). The value is drawn as the table's first column of that field
  draws it (its `format`, `map`, a name looked up; not its `sub` or
  `empty`), else as text, one plain line as a cell is, cut to 48
  characters with "…". Empty (or spaces), missing or not one plain line,
  the button is the plain label. `key` is the text's translation key, as
  `{ text, key }`'s; all three are required. Only on a button whose call
  takes the row (`{ "row" }`): used by an `actions` block, a download or a
  file block, it's a fault, nothing to name (checked where the page uses
  the button, so an unused button isn't refused). On a list's row, a
  protocol's `rowActions` (every `on`, a fill button and a child's
  `{ "parent" }` button too), `LIST.action` (an `open` button too),
  `page.action` and a form field's `generate` (which leaves out any
  `confirm`) it's unknown (the page or contribution left out): no first
  user, and their buttons are drawn by other code. An older client leaves
  out the pages using it (it reads the object as `{ text, key }`, and
  `field` is an unknown key), so a package using it conflicts with older
  sewr-web (Versioning).
- **Bars by category**: `{ "type": "bars", "title"?, "source", "where"?,
  "category": FIELD, "labels"?, "series": [{ "field", "label" }, …],
  "format"?, "shape"?, "order"?, "top"?, "note"? }`, a bar per category
  (storage per mount, networks per channel, traffic per host), as the
  channel scan's busy channels are drawn: horizontal, its label, its bar
  and its values beside it. A block of its own, not a `chart` with
  another kind of `x`, where an `x` an older client can't read would
  refuse the whole definition. An older client leaves out the whole
  contribution (the page, or the card) that has a `bars` block, not just
  the block: an older terminal loses that page. So a package using it
  conflicts with older sewr-web (`!sewr-web (<this release)`, Versioning).
  - `category` is each row's field (a value that isn't plain text shown
    as such, none as –), `labels` a name for a value of it. Rows of one
    category are summed in a summed format (`number`, `bytes`, `bps`,
    `bytes-rate`, `seconds`); in `percent` or `ms`, where a sum is no value, the last
    row's value is the category's. `series` (1 to 6, each field once, not the
    category's) are the bar's parts, each a number of 0 or more, else
    none; a row with none of them is left out.
  - `format` is an amount: `number` (the default), `bytes`, `bps`,
    `bytes-rate`, `seconds`, `ms` or `percent`; another known format is refused (a
    `time` or `signal` isn't a length from 0). A whole bar is the longest
    value (stacked: the largest total), or 100 for percents while none is
    over.
  - `shape`: `separate` (the default), a bar a series one under another;
    `parts`, stacked into one bar, of one whole. `order`: `value` (the
    default), the largest first; `source`, as the rows first give each
    category (channels in order). `top` (1 to 24, default 10): the
    categories kept, the largest by total; of a summed format the rest
    are one bar, Other, last (a category called Other joins it); of
    `percent` or `ms` the rest are left out, and the block says
    `… N more` (both clients).
  - Colours by series (`--series-1` on), never by rank; a legend over it
    when there are several. Values as text beside each bar (a series' by
    its label when there are several), and each row's label says it all
    to screen readers (the web's list items; the terminal's lines are
    text anyway). The terminal draws a line a series under each label,
    or stacked one line of whole cells a series each.
  - On a `status.card` too: it has nothing to choose.
- **A window of polls kept in the client**: `"keep": true` on a `chart`
  or a tile's `trend` keeps each poll's rows of its source in the client,
  so a source that gives only the value now (a counter, a queue's length)
  draws a live line, as Graphs keeps its window (`views/graphs.ts`). A
  series' `"rate": true` draws a counter as its growth per second:
  `{ "field": "rx_bytes", "label": "In", "rate": true, "scale": 8 }`.
  This is the bend to rule 8 (Goals and rules): the client works out a
  value (a difference over time, as Graphs does), not only shows one.
  - Only a source with `poll` is kept (else refused: `….keep: source X has
    no poll`). Each answer adds its rows (those `where` keeps, the newest
    64 of each line, 256 in all), stamped with their own `x` where it's a
    number there (a plugin that samples on its own, or gives its recent
    history on every poll) and with when the client got the answer (a clock
    that only goes forward, so a time step doesn't drop samples) where it
    isn't. A row no newer than the last of its line (`splitBy`'s value), or
    older than the window's span, adds nothing, so a history given again
    adds only what's new; one stamped on arrival and within half a poll of
    its line's last (a refresh right after a poll) is skipped. A failed
    load adds nothing.
  - The window is the chart's `span` (or its input's largest choice), at
    most 3600 s (more is refused, naming the `span`), 600 when it says
    none; at most 10000 rows, only the fields the chart reads. Another call
    (an input it takes changed) starts it over, as does a clock that went
    back past it. It lasts while the page is open (a card's while the
    Overview is): leaving drops it, and nothing is stored, on the client or
    the router. Unlike Graphs' it isn't shared between pages or begun from
    the router's own samples: a plugin that has some gives them with their
    `x`.
  - The line breaks where two rows are more than three of the source's
    polls apart (a card's polls are at least the Overview's 5 s), or of the
    typical spacing of the rows' own `x` where that is slower (as Graphs
    widens its poll to its history's interval): the page hidden, the
    router away, loads that failed. Nothing is drawn across.
    Until there's a line the chart says "Nothing to chart yet: the line is
    drawn from each poll while this is open."
  - `rate` (a `chart`'s series, or a tile's `trend`; also without `keep`,
    over a source's own history of counters): the difference between a row
    and the one before it of its line (per `splitBy` value: one counter an
    interface or a peer), by `x`, over the seconds between them. None for
    a line's first row, for a counter that went back (reset, or a 32-bit
    counter's wrap), for rows of one time, or, kept, across a gap. Unlike
    Graphs, a 32-bit wrap isn't counted through: Graphs tells a wrap from
    a restart by the packet counter beside the bytes (a wrap leaves it
    alone), and a series has one field, and no width is known for it, so
    adding 2^32 would draw a spike for every reset: no point rather than a
    negative spike or a guess. The value is per second in
    the counter's own unit (bytes a second for a byte counter), times
    `scale` (over 0, at most 1000000; only with `rate`): `8` makes bytes
    bits for `format: "bps"`. The client multiplies by nothing else.
  - A tile whose `trend` has `rate` shows as its value the rate at its last
    row, in the value's `format` (none, `–`, at first or after a reset or a
    gap); its `trend.field` is then the value's (another is refused), and
    the value has no `map` (refused, naming `value.map`).
  - On a `status.card` too, polled by the Overview.
  - An older client doesn't know `keep`, `rate` or `scale` (keys of a
    chart, a series, a trend): it leaves out the contribution with them
    (the page, or the card), not the whole definition, saying a newer client
    may know them; an older terminal loses that page. A package using them
    conflicts with older sewr-web (`!sewr-web (<this release)`,
    Versioning), as with bars.
- **Rates across polls**: a table column's or a flow's value may be a
  counter's growth since the poll before, worked out in the client (the
  bend to rule 8: Goals and rules), as Processes' %CPU and Connections'
  bytes a second are: `{ "label": "CPU", "field": "cpu", "format":
  "percent", "rate": { "of": "ticks", "per": "cpu_total", "scale": 100 }
  }` with the table's `"rateBy": ["pid", "start"]`; a flow's `"value":
  "rate", "format": "bytes-rate", "rate": { "of": "bytes", "fromZero":
  true }, "rateBy": ["proto", "src", "sport", "dst", "dport"]`.
  - `rate`: `of`, the counter (a field of the row); `scale` (over 0, at
    most 1000000), the value times it; `per` (optional), another counter
    of the row the first is a part of (the CPUs' total ticks): the value
    is `of`'s growth over `per`'s, at most 1 (times `scale`: 100 for a
    percent), not per second, so a plugin that hands both needs keep
    nothing. Without `per` it's per second, over the time between the two
    polls: each poll's time is halfway between its request going out and
    its reply coming back, on the page's clock, so a source batched with
    slower calls (the first load, a page shown again) and the same source
    polled alone agree within half the other calls' time.
  - `fromZero` (`true`; per second only, not with `per`): a row whose key
    the poll before (of the same call) hadn't at all counts its counter
    from 0, all it carried since: a connection that began since the poll
    before, as the built-in Connections counts it. Not a key two rows had
    (none can be told apart), and nothing at first (no poll before).
  - The rate goes into the row in the column's `field` (the flow's
    `value`), not a counter it's worked out from, in place of any value the
    source gave it. So the table's sort (by value, as any number), its
    filter (the text drawn), a state's `atLeast` and a group's sum
    (`groupBy.sum`: the rows' rates added, of a summed format; none where
    no row has one) take it as any value, and so do the buttons and values
    per row. A field is one rate on a table (two columns of it alike).
  - `rateBy` (1 to 8 fields, each once, on the block): a row is the poll
    before's row whose `rateBy` fields are all the same. None (the field
    left out: `–`, last in a sort) for a row new since the poll before
    (the first poll's every row; unless `fromZero`), a key two rows have
    in either poll, a counter that isn't a number or went back (a reset, a
    32-bit wrap; as a chart's, not counted through), no time between the
    polls, or a `per` that didn't grow. A flow leaves those rows out, and
    while no row has one says why: "Shown from the next poll: a rate takes
    two." before there's been a poll before, "No row has a rate since the
    poll before." after (a counter the plugin can't read, conntrack's
    accounting off). The web keys a table's rows by `rateBy` where it has
    no buttons or values per row (those key them by their call), so a row
    keeps its element as its counters grow.
  - The poll before is kept per page, per source, in the client: the rows
    of the source's last poll, with the call they were asked with.
    Another call (an input it takes changed, a text input settled to
    another text) starts over: the first answer to it has no rates, never
    one across two queries. A failed load keeps the poll before (the next
    rate is over the whole interval; an `optional` source's failure is no
    rows, so the poll after it has none); leaving the page drops it. Nothing
    is kept on the router: a plugin stays one call, one reply.
  - A load under half the source's `poll` after the poll kept (a
    button's `refresh`, a `then`, the terminal's `r`) is too soon for a
    rate of its own (a %CPU over a third of a second jumps about): the
    poll kept stays the one the next is rated against, and the new rows
    show its rates (a row new since none, `fromZero` ones too: it has
    none until the next poll, which counts it from 0 over the whole
    interval since the poll kept). The next poll's rate is over the time
    since that poll.
  - The two times are as far apart as the polls were: after the page was
    hidden, or the router out of reach, the rate is the average over the
    whole gap. They're the client's clock (as an `ago`'s): a step of it
    forward between two polls gives one wrong rate (too low), a step back
    none (no time between them), the polls after it right again.
  - Checked: `format` one of `number`, `bps`, `bytes-rate`, `bytes`,
    `percent` (an amount; `bytes` only with `per`: a rate a second in
    bytes is `bytes-rate`, which says "/s"), no `map`, no `lookup` (a
    lookup is of text); the block's source has a `poll`; `rateBy` there
    exactly when a rate is; no `rateBy` field, `of` or `per` a rate's
    field; `per` not `of`; `fromZero` not with `per`; and the rate's field
    is never matched as one value (`where`, `latestBy`, a `least`'s or
    `groupBy`'s field, a state's lists: a state on it takes `atLeast`).
    Each a fault. `rate` is a table column's only: on a `values` item, a
    tile or other slots' items it's an unknown key (left out).
  - Not on a card's table (left out: "a card's table has no rates"; no
    first user, and a card would keep the poll before per card), as a flow
    isn't on a card.
  - An older client doesn't know `rate`, `rateBy`, `fromZero` or the
    format `bytes-rate` (keys of a column, a table, a flow; a format): it
    leaves out the page with them, saying a newer client may know them; an
    older terminal loses that page. A package using them conflicts with
    older sewr-web (`!sewr-web (<this release)`, Versioning), as with a
    kept chart.
- **A text input**: `"inputs": { "host": { "label": "Host", "type":
  "text", "validate": "host", "placeholder"?, "default"?, "maxLength"? } }`,
  shown by an `input` block as a field (the web's text box; the terminal's
  field, typed as a table's filter is) and sent as `{ "input": "host" }`
  as a select's choice is. `type` is `select` (the default: `choices`,
  `default`, `choicesFrom` as before) or `text`.
  - `validate` is required, one of core's validators (Validators): a
    definition has no pattern of its own (rules 1 and 3). One the client
    doesn't know leaves out what uses the input. `maxLength` 1–256
    (256 by default); the value is one line of plain text, sent trimmed.
    `default`, if any, is such a line that passes; without one the field
    starts empty. No `required`: an empty text is simply not asked.
  - A source taking it is asked once the text passes and has stayed
    unchanged 500 ms (as `computed`), and again on each such change (only
    the sources taking it). Until then, and whenever the text settles
    empty or wrong, it isn't called: its block says "Type Host above to see
    this." (a button's `needs` on it is unmet), and a wrong text says why
    at the field once it has settled ("Not a host name or IP address").
    While a new text settles, the rows of the last stay; an answer for a
    text since emptied is dropped. Its `poll`, a button's `refresh` and
    `r` ask with the text as settled, or not at all without one.
  - A call with it goes only to the definition's own object (`ID-sewr`),
    which checks it as data, as a form's values: never `file exec` (rpcd
    runs argv without a shell, but a typed `-o FILE` is still an option to
    the command) nor another object. Its access is asked once, without
    the text. It's no chart's `span`, no `job` or `file` source's, and no
    `choicesFrom` source's; on a `status.card` (nothing to type in) a
    source taking one leaves the card out, and in other slots it's an
    input as any (left out).
  - A page that uses a source taking a text input with no `default` must
    have an `input` block for it (in a tab too), or the definition is
    refused: without a field the source would wait forever.
  - The text lasts while the page is open, across its tabs, as a select's
    choice does; leaving the page drops it.
  - Older clients don't leave the input out: they refuse the whole
    definition (an input's `type` and its keys `validate`, `maxLength` and
    `placeholder` are faults to them, not unknown things), so an older
    terminal client loses all of the package's pages. A package that uses text inputs therefore needs the
    `!sewr-web (<this release)` conflict floor (Versioning), as any
    definition that uses what an older checker refuses.
- **An upload block**: `{ "type": "upload", "title"?, "accept"?, "note"?
  }` on a page sends a file to the definition's own object in chunks, as
  Firmware, Packages and Backup take theirs (`api/ubus/procedures.md`,
  Uploads), and has it checked there; a button takes the upload's id as
  `{ "upload": true }`:
  `"restore": { "label": "Restore", "call": { "object": "ID-sewr",
  "method": "restore", "params": { "id": { "upload": true } } } }`.
  - The plugin has the four methods by these names, with sewr's
    `sewr.upload` store (`packages/sewr/root/usr/share/ucode/sewr/upload.uc`;
    `import * as upload from 'sewr.upload'`, as sewr-backup does):
    `upload_info` (`store.info(req)`), `upload` (`parse` and `add`),
    `check_upload { id }` (its own check of `store.own(req)`, after
    `store.incomplete`) and `discard { id }`. The store's `max` is the
    plugin's limit, `room` its RAM check every chunk, `dir`/`path` where
    the file goes (a root-only directory of its own), `idle` how long an
    untouched upload stays. Uploads are bound to the session that started
    them; the object keeps one at a time, so a page has at most one
    `upload` block (more: refused). The plugin's duties:
    - `check_upload` sets the upload's checked state only on a pass and
      answers `{ "valid": true, "notes"? }` (as sewr-firmware and
      sewr-packages answer theirs); a failed check leaves it unchecked and
      answers `valid: false` with its `notes`, or `error`.
    - The button's method (the one that consumes the id) takes the id and
      uses only an upload `store.own` hands it, checked since its last
      chunk: an unchecked or foreign one is refused with `{ "refused":
      "unchecked" }` (as `docs/api.md` has it), nothing done.
    - `discard { id }` goes through the store's `own`, so one session can't
      discard another's upload.
  - The calls go only to `ID-sewr`, never sewr's objects. The block shows
    only to a session that may call all four (asked with the page's other
    calls); without them, the buttons that take its id aren't shown either.
  - The web picks a file (`accept`: 1 to 8 endings, `.db`, `.tar.gz`,
    offered to the picker; a hint, the plugin's check decides) and reads it
    a chunk at a time as it goes; the terminal takes a typed local path, as
    a `file` block's "From a local file", unlike which it refuses a link
    (that one follows links): a regular file, never a link (its last part
    not followed), read a chunk at a time, never whole.
  - Limits: the plugin's `max` (`upload_info`), capped by the client at 32
    MiB (as Packages'); a larger file is said too big before anything is
    sent. The RAM (`room`) is the plugin's to check; its refusal (`no_room`,
    `too_big`) is said and the upload is gone. Progress is shown ("Uploading…
    40% (1.2 MiB)"); Cancel stops between chunks and removes what came
    (`discard`), as does leaving the page while it goes.
  - After the last chunk the client calls `check_upload { id }`. Only a
    reply that is an object with `valid: true` passes: "It passed the
    router's check.", then its `notes` (a text or a list), and the buttons
    that take the id are on. Anything else fails and the buttons stay off:
    a reply that isn't an object or has no `valid`, `valid: false` (said
    with its `notes`), an `error` (a text or a list) or any `refused`
    (a string or not; busy as a button's), said as a button's is. Until then they're off,
    saying "Upload a file and let the router check it first." (as `needs`,
    with `unavailable` said too when what it needs is missing). Check again
    asks once more; Remove it discards the upload.
  - On opening the page (and on `r`) `upload_info` says what's there, in
    the words of Firmware and Packages: this session's upload from an
    earlier visit ("A file you uploaded earlier (2.0 MiB) is still on the
    router.", or incomplete), with Check it (a whole one) and Remove it;
    another session's ("Another session has a file uploaded on the router
    (2.0 MiB); uploading one replaces it."). A new upload replaces either.
    After a button that takes the id ran, `upload_info` is asked again: an
    upload the button used up (or that went idle) is let go.
  - Not on a `status.card` (nothing to send from): the card is left out.
    `{ "upload": true }` on a built-in page's, a list's or a protocol's
    button, or a Generate, leaves that contribution out (not refused: this
    client has no upload to give it; an older client doesn't know the
    placeholder and sends it as plain data, which is harmless, as the
    method's `own()` needs a string); in a source, to another object, in a
    row's, a download's or a file's button, or on a page without an upload
    block, it's refused. At the top level of
    `params` a key named `upload` is a parameter's name, as `host`;
    `true` alone as the whole of the `params` is still refused.
  - An older client leaves out the page with the block (a block type it
    doesn't know: checked against the checker before step 7), saying a
    newer client may show it; the rest of the definition shows. It would
    take `{ "upload": true }` in a button elsewhere as plain data, but one
    in a place that is refused here never makes a valid definition; in a
    place that is left out here (a list's, a protocol's or a built-in
    page's button, a Generate) it is sent as plain data, harmless: `own()`
    needs a string. A
    package using the block depends on a `sewr` with `sewr.upload` and
    conflicts with older sewr-web (`!sewr-web (<this release)`, Versioning).
  - Known limits: rpcd serves one call at a time per plugin, so the
    package's own sources (and its polls) wait while a chunk is stored, as
    while a command runs; a 32 MiB file is about 900 calls. One upload per
    object: two tabs or two pages of the definition replace each other's.
- **A value looked up from another source**: `"lookup": { "source",
  "key", "value", "type"? }` on a `values` item or a table's column (a page's or a
  card's), or a flow's column, names the value from another source's rows, as Connections
  names addresses from the DHCP leases: `{ "label": "Host", "field":
  "addr", "lookup": { "source": "leases", "key": "ip", "value":
  "hostname" } }`. Done in the client; no DNS.
  - The row of `source` whose `key` field is the value, exactly (no case
    folding, one field), gives its `value` field. With `"type": "mac"`
    (optional; the only type) the two are compared without case, as
    `LIST.column` matches a MAC. Rows whose key or value is empty (or
    only spaces) or not one plain line are skipped, and so are those whose
    value is `*` (dnsmasq's placeholder for no name); of two rows with
    one key the first wins.
  - Found, it's the main line and the value (as its `format` and
    `prefix` say) the second, unless the item has a `sub` of its own,
    which takes the second line instead (a table's filter still matches
    the value). Not found, or while `source` has never loaded (it is
    loading, or its first load failed) or the session may not call it,
    the value shows as it would without `lookup`; after a failed reload
    the names it last loaded stay (a source's rows are kept on an error).
  - Only a value of format `text` without a `map` (a map names the value
    already). `source` is one of the definition's, of rows (not a `job` or
    a `file`), taking no row's or form's value; it loads with the page or
    card, as one of its sources (counted, polled and access-checked as
    any).
  - A table's filter matches the name found as well as the value, and
    its sort orders by the text shown (the name, else the value).
    Grouped by the field (`groupBy`), each group shows its value's name;
    another looked-up column shows the name its rows share, else nothing.
  - On a flow's column (`{ "field": "src", "label": "Host", "lookup": {
    … } }`), the name found is the step's label in place of the value, as
    the built-in Connections names its flows' hosts (the name alone; the
    address isn't shown beside it, a node may be several). So the columns'
    top and Other are by name, and two values of one name are one node,
    their values added; none found, the value as it is. Checked as a
    table column's (a path step is text, never mapped), and not on the
    flow's rate field (its `value`: a fault). A reload of its source
    renames the flow and keeps its rates and its poll before.
  - Not on a `sub`, a value per row (`rowValues`), a tile or other slots'
    items: there `lookup` is a key this client doesn't know (left out).
    An older client doesn't know it on a flow's column either: it leaves
    out the page with it, saying a newer client may know it, and shows the
    definition's other pages.
- **Buttons** make one fixed call each, after `confirm` if given (on a
  table's row, one naming the row: A confirmation that names the row). They're
  disabled while a `needs` source has no data or a `busyWhile` source has
  a row. With `since` (epoch seconds) and `maxSeconds`, an older row no
  longer blocks them: the page says the run may have died uncleanly and
  re-enables them. A file exec's exit status is described by `exit`, or the
  first line of stderr.
- **The form** is the settings form layer (Save stages, the bar applies
  with rollback): single UCI sections of one config. Field types `text`,
  `number` (`min`, `max`), `select`, `flag`, `list` (with `choices`: a
  checkbox each), `textarea` (`file`: read from a file; `binary`: bytes as
  base64) and `computed` (as a protocol's); a text's `generate`; core's
  named validators (`host`, `port`, `portrange`, `url`, `abspath`,
  `ipaddr`, …); `default`, `placeholder`, `help`, `required`, `depends` (a
  list of sets, `{ "option": "value" | ["values"] | { "not": ["values"] }
  }`), `clearWhenHidden`, `secret` (masked until shown, never a title or
  summary; the value still reaches the browser, as UCI read access gives
  it). `choicesFrom` adds choices from a source's rows, following reloads.
  A section's `readOnlyUnless` makes it read-only while a source has no
  data, `readOnlyNote` saying why. A section with `type` instead of
  `section` is every section of that type, as rows, with these optional
  keys (every option named must be one of its fields):

  ```
  { "title": "Policies", "type": "policy",
    "rowTitle": { "option": "name", "fallback": "Unnamed policy" },  see below
    "summary": [ { "option": "src_addr", "label": "from" }, "interface" ],  a closed row's line, at most 4 values (a choice by its label, a flag on by its field's)
    "add": { "label": "Add a policy", "values": { "enabled": "1", "proto": ["tcp", "udp"] } },  rows can be added, starting with these values
    "named": { "label": "Name", "placeholder": "e.g. myddns_ipv4", "help": … },  the sections have names (titled by them); a new row asks for one
    "remove": true, "sortable": true,  rows can be removed, moved up and down (both false by default; the order is the file's: pbr's matters)
    "empty": "No policies.",
    "fields": [ … ] }
  ```

  A row's title is its `rowTitle` option; if empty, a named section's name;
  else the fallback ("Unnamed" by default). An anonymous section's UCI name
  is never shown. Without `named`, new rows are anonymous. `add.values` must
  be values the fields accept. A type is listed once, not also as one of its
  sections; a section the form has by name is left out of its type's list.
  A read-only list can't be added to, removed from or reordered.
- **Per row, choices and checks**: a `table` block and a list take
  `rowValues` (at most 4 values, each a column's keys and a `source` whose
  call takes the row's values, `{ "row": FIELD }`: a table row's field, a
  list's saved option or `.name` of a named list) and `rowActions` (at most
  4 buttons, each a call taking the row's values). Both call only the
  definition's own object (`ID-sewr`), which checks the value as data.
  They're asked for the first 32 rows, in a request after the page's,
  never for a value that isn't one plain line. A table shows the values as
  extra columns and its buttons per row; a list shows them after a saved
  row's summary and its buttons when open. A select's `choicesFrom` takes
  `suffix` (only values ending in it, cut off) and `typed` (a text field
  while the source gives none); an input takes `choicesFrom` too (own
  choices first; calls only to `ID-sewr`). A section's `checks` compare
  number fields with each other or a number, in units a select names
  (`{ "at": "force_interval", "left": { "option": "force_interval", "unit":
  "force_unit", "empty": 72 }, "op": ">=", "right": { "option":
  "check_interval", "unit": "check_unit" }, "units": { "minutes": 60,
  "hours": 3600 }, "message": "…" }`), as an error (Save refuses a changed
  row) or a `hint`.

### What a plugin receives

A call's `params` are sent as the definition writes them (a string, a
number, `true`, a list), each placeholder replaced by its value as a
string, whatever it looks like: `{ "row" }`, `{ "parent" }`, a panel's
`{ "field" }` (a `list` field or a list option: a list of strings), an
`{ "input" }`, `{ "host": true }` and `{ "upload": true }`. A call's
`types` says otherwise, by param:

```
"call": { "object": "tasks-sewr", "method": "end",
          "params": { "pid": { "row": "pid" }, "start": { "row": "start" } },
          "types": { "pid": "int" } }
```

- `types` is a key of a source and of a button's `call`, beside
  `params`. It names params at the top of `params` (as rpcd types a
  plugin's arguments), each one whose value is a `row`, `parent`, `field`
  or `input` placeholder: a fixed value is sent as written, `host` and
  `upload` are strings. Not an object, a name that isn't such a param, or
  a type that isn't a string: a fault.
- `"int"`, the only type: a 32-bit integer (int32, -2147483648 to
  2147483647), as JSON writes it: digits, a leading `-`, no leading
  zero, `+`, space, fraction or exponent. So `pid` `"1503"` goes as
  `1503`, `start` `"3000000000"` as `"3000000000"` (`start` isn't in its
  `types`).
- A value that isn't one (`"n/a"`, `"007"`, `"1.5"`, a counter past
  2^31, a list) is never sent, and the call isn't made, rather than sent
  as the string a plugin declaring an int would refuse. Why is said: a
  value per row draws `–` in its row and is said as a failed call is
  (below); a row's button is offered off with the reason under the row,
  once however many of its buttons it holds off ("pid “n/a” isn't a
  whole number from -2147483648 to 2147483647: not sent"), a panel
  says it in the panel, a Generate or a computed field as its failure.
- A panel field a call's `types` mark `int`, optional and left empty,
  leaves its param out of the call rather than blocking it. A required
  one stays required.
- An input a source sends as `int` offers only those: a select's own
  choices and a text input's default must be (a fault), its choices from
  a source that aren't are left out, and a text that isn't says so under
  the input ("Not a whole number from -2147483648 to 2147483647"), as one
  its validator refuses, and isn't sent.
- A type this client doesn't know (a later one) leaves out what uses the
  call (rule 7: "unknown param type"). A client older than `types`
  doesn't know the key: it leaves out the contribution using the source
  or button ("unknown key “types”: a newer sewr-web may know it") and
  shows the rest, rather than sending the value as a string. A package
  that needs it on every client sets a floor with apk (a conflict with
  older sewr-web).

A failed call is said: a value per row that fails (a plugin refusing it,
`INVALID_ARGUMENT`) draws `–` in its row, and the failure is said once a
page, in a source error's words after the values' labels ("Today, This
month: Can't load this: …"), under the first table shown asking that
source, else under the form for a list's.

Writing a plugin: rpcd checks every argument of a ucode plugin's method
against the type its `args` declare, one type an argument, and refuses
a mismatch (`INVALID_ARGUMENT`). As tested in the dev container: `""` takes
only a string, `0` only an int32 (it refuses `"443"`, `5000000000` and
`1.5`), `0.5` only a double; an argument not declared is refused; a
`null` default makes the whole plugin fail to register; no declaration
takes a 64-bit integer (a default past int32, `5000000000`, still declares
an int32 and refuses `5000000000`). So declare `""` for every param a definition
sends as a string (`[]` for a list) and `0` for one its `types` mark `int`. A large
counter (bytes, a `time-ms` stamp, clock ticks past 2^31) stays a string:
declare `""` and convert it in the plugin. The packages here send only
strings (names, keys, a select's choice: each declared `""`); sewr's own
Processes sends kill's `pid` as an int (sewr-monitor declares `pid: 0`)
and `start` as a string (`""`).

### What's checked

`ui/core/src/ext.ts` (the definition and contributions),
`ui/core/src/plugin-page.ts` (widgets), `ui/core/src/ext-check.ts` (how). Each
outcome is reported with the file and reason on the browser console, at
the page's address and in the terminal's page list (`g`):

- A definition is **refused** (nothing shown) for a fault.
- A contribution is **left out** (the rest shown) for something this
  client doesn't know and a newer one may: a slot, widget, field type,
  format, validator, enum value (a values block's `row`, a page's
  `group`), `parse.as`, param type (`types`), placeholder (`{ "input" }`; form values `row`,
  `parent`, `field`; a button's `host` and `upload`), guard kind or feature, method or
  subcommand it doesn't know as a read (one that names an effect is a
  fault), or key, anywhere in the contribution or a shared entry it uses.
  Unknowns in unused shared entries change nothing. A definition's
  top-level keys are closed: an unknown one is a newer format, refused.

Faults:

- the file: at most 64 KiB, JSON, the format, the id equal to its file
  name; text without control characters, bidi marks and overrides (U+200E/F,
  U+061C, U+202A–E, U+2066–9) or invisible characters (zero-width, U+FEFF),
  within lengths; names from fixed character sets, never `__proto__`,
  `constructor` or other object property names; bounded counts (16
  contributions, 16 sources, 8 buttons, 4 inputs, 8 guards; a page's 24
  blocks, 8 form sections of 32 fields, 4 summary values, 16 entries in a
  starting list value); no `then` cycle; `when`, `then`, `needs` and
  `refresh` naming only what exists; no two contributions with one key
  (two pages without `sub`, or with the same one);
- keys: each contribution's key in its slot (a page's: file name and `sub`)
  is read from every format-2 definition that parses, refused or not, from
  the file name, never the id, before guards and unknowns. Of two
  contributions with one key in different definitions, the first file's is
  kept and the other left out, naming both; a built-in's key always wins. A
  page titled like a built-in page is left out;
- calls: object and method names from ubus's characters; never `session`,
  `uci` (the form does that, with rollback), `rpc-sys` or sewr's plugins;
  parameters plain JSON (4 levels, 2 KiB, no `ubus_rpc_session`), with
  `{ "input": ID }` the only placeholder, once per call, sources only;
  `types` naming placeholder params at the top of `params` (What a
  plugin receives);
  rpcd's `file` only for read, stat, list and exec (buttons: exec), with
  absolute paths without `.`, `..`, empty names, spaces or glob characters
  (rpcd matches file exec against the space-joined command line, so `*`
  could match elsewhere), arguments without control characters, no `env`.
  A source calls only reading methods by name: `get`, `list`, `status`,
  `info`, `dump`, `show`, `read`, `stat`, `board`, `query`, `history`,
  `count`, `lookup`, alone or followed by `_` or a capital (`get_status`,
  `getFeatures`), and a few others (`assoclist`, `ipv4leases`, `devices`,
  …). Anything else only a button may call. A source runs a command only
  with `"readonlyExec": true`, and only with a read word as first argument
  (`history`, not `start`) or an output format option (`--json`, `--xml`,
  `-c json|csv|tsv` for nlbw only), then only bare words; after `-c json`
  (nlbw) also `-g` and `-o` with column names. This is a guardrail against
  careless definitions. The boundary is rpcd's exec ACL, which should grant
  exact command lines, and the command must treat its arguments as data.

### Guards

Guards say what must be installed for a contribution to show, named in
the definition's `guards` (at most 8), each `{ KIND: value }`; a
contribution's `when` lists those that must hold:

| Kind | Present when |
|---|---|
| `file` | the path exists: absolute, under `/usr/`, `/lib/`, `/bin/`, `/sbin/` or `/etc/init.d/`, of letters, digits and `_.+@%:,=~-` only, no `.`, `..` or empty names |
| `uci` | `/etc/config/NAME` exists |
| `ubus` | the object is registered |
| `netifdProto` | netifd lists the protocol handler |
| `module` | the kernel module (by name, never a path) is loaded, built in or available; unknown where that can't be told |
| `feature` | the build has it: `hostapd:eap`, `hostapd:11r`, `hostapd:sae`, `hostapd:owe`, `wpa_supplicant:eap`, `wpa_supplicant:sae`, `wpa_supplicant:owe` |

sewr answers guards (`sewr-ext guards`), not the session's own calls: what's
installed is no secret. A contribution shows when all its guards are
present; an absent one hides it silently; one the router's sewr doesn't
know, or that couldn't be asked, leaves it out with a notice. The
`sewr-def-*` packages guard on what their apk dependency installs.

### Access

A session sees what its ACL allows. Before anything is called, rpcd's
`session access` answers for every call of every page; for `file` calls
also the path, as rpcd checks it (`read` for read, `list` for stat and
list, `exec` for the command or command line). A widget whose source the
session can't call isn't shown, nor a button it can't press, nor the form
without read access to the config (read-only without write access to it
and the apply calls). An input offers only choices it may call. A page
with nothing allowed is left out of the navigation; opened by address it
says so. rpcd checks every call again.

At sign-in this costs no extra requests beyond the shell's three: access
checks (with `sewr-ext`'s methods), the list alongside the staged changes
(`ui/core/src/startup.ts`), then, once the checker has loaded, every distinct
guard (at most 256 per call) and every page's access checks, in one
(`ui/core/src/views/ext-list.ts`). If the list fails, what was listed earlier
in the run stands. If `sewr-ext` is missing or not allowed, no package
page shows. The terminal says so in its page list, and also when the
router's sewr is older than sewr-web's `SEWR_DEPENDS` floor or a later
major (a later minor while 0.x) than it was built with (`ui/tui/sewr-floor.ts`).
The checker and package pages' code load only once the router lists a
definition (`ui/web/src/extensions.ts`), outside the main bundle.

### The `sewr-ext` plugin

`packages/sewr/root/usr/share/sewr/rpcd/sewr-ext`, compiled by the
`sewr` loader; methods `list`, `get` and `guards`, in the base `sewr` group
(definitions are package files, not secrets). It hands out files as text
and parses nothing:

- names matching `NAME.json` in name order, at most 64, each at most 64
  KiB, each with a key (generation, firmware revision, apk database size,
  inode and ctime, and the file's size, inode, ctime and mtime: an install,
  removal or sysupgrade changes every key), plus sewr's version
  (`/usr/share/sewr/version`, from `packages/sewr/Makefile`; `dev` in the
  dev container);
- a file's text only when the caller doesn't have it by that key (`have`);
  clients keep texts with keys in memory for the run only;
- only regular files owned by root, writable by no one else and readable
  by all, in a root-only directory. A symlink is followed only into a
  root-only directory (the dev container links files from a mount); others
  are listed with an error, other names as skipped;
- at most 256 KiB of text per reply: further files are listed as `more`
  and fetched by `name` with `get`, one request at a time, before any is
  checked (a key other than the list's relists; a failed part leaves
  what's shown);
- `guards` takes at most 256 and answers each true, false, or null for an
  unknown kind, feature or value, so an older sewr answers a newer guard
  per guard.

`packages/sewr/tests/ext.sh URL` checks both and the ACL (with `ROUTER_SH`, also keys as
files change, every refusal and bound) and sewr-def-speedtest-monitor's
group.

### Packages using it

**sewr-def-speedtest-monitor** reuses the package's own backend; sewr adds
no method. Sources: `speedtest-monitor history SECONDS` via file exec (the
history file, tab-separated, a `#` line naming columns),
`/var/run/speedtest-monitor/status` (the running test's phase, method and
start, polled every 5 s), a file stat of each client (`librespeed-curl`,
`iperf3`), the LibreSpeed server list (`/var/run/librespeed-curl/servers.tsv`)
and `network.interface dump`. Buttons run `speedtest-monitor start
librespeed|iperf3` and `speedtest-monitor servers`. The history argument is
an input choice; the script refuses anything but digits before its shell
arithmetic, where a name would be evaluated as a root shell variable. A
running status older than 30 minutes no longer blocks buttons. The page has
the running test, latest result per method, throughput and latency charts
over 24 hours to 90 days, the history (20 runs, more on request) and the
settings; server URLs show with passwords masked. Group
`speedtest-monitor-sewr` (beside LuCI's, unchanged) grants results, status,
clients and reading the config as read; running a test, the server list and
writing the config as write. Writing the config is root-equivalent: the
history file's path is where every run writes as root. Missing: CPU-limited
and failed-run marks on charts, dashed iperf3 lines, "Everything kept" (a
long history could exceed 256 KiB), greying out a scheduled method whose
client isn't installed, disabling the iperf3 button when its server is
chosen but unset.

**sewr-def-macvlan, sewr-def-veth, sewr-def-bonding** are definitions only,
no ACL: device kinds on Interfaces (`devices.type`,
`ui/core/src/device-slot.ts`), each depending on its kmod and guarding on its
module. VLANs are built in (Interfaces checks the same guard for `8021q`).
`ROUTER_SH=… packages/sewr/tests/devices.sh URL` (test container only) and
`ui/e2e/devices.ts` check them. The e2e runs after `KEEP=1 devices.sh`, whose
stand-ins (`network.device` among them) stay in place, so give it a
container of its own: a fresh `./dev.sh up` before, and down (or up
again) after. It doesn't work where netifd runs (`ui/core/test/recorded/seed.sh`
starts it): the stand-ins can't take netifd's objects.

**sewr-app-vnstat2, sewr-app-nlbwmon**: a definition, an ACL group and a
small plugin each (`vnstat2-sewr`, `nlbwmon-sewr`); both pages in Status.

- vnStat: `vnstat --json` with fixed arguments (`f 1` totals; `h 48`,
  `d 31`, `m 12`), through `vnstat2-sewr get_traffic`: totals per
  interface, hourly and daily charts, days and months (charts need
  vnStat ≥ 2.6 for `timestamp`; the package depends on `vnstat2
  (>=2.6)`). Its form is the monitored interfaces. Each row has
  today's and this month's traffic (`get_interface`) and Remove history
  (`remove_interface`: `vnstat --remove -i IF --force`, confirmed, write).
- nlbwmon: `nlbw -c json` grouped by family, by family,mac,ip and by
  layer7, through `nlbwmon-sewr get_period` for the current or a past
  period (`get_periods`, from `nlbw -c list`), a button for `nlbw -c
  commit` (write) and the settings.
- Missing: vnstati images; nlbwmon host names, pie charts, the period as
  separate fields (one raw `database_interval`), the protocol mapping file,
  database backup and restore.

**sewr-app-ddns, sewr-app-pbr**: a definition, an ACL group and a small
plugin each (`ddns-sewr`, `pbr-sewr`), in Services. Neither needs LuCI's
apps (`luci.ddns` and `luci.pbr` belong to them). They read rpcd's `rc
list` (enabled, running), ddns-scripts' status files (`file list
/var/run/ddns`: NAME.update is the last update) and pbr's procd data
(`service list`: uplinks, errors, warnings). Buttons run the init scripts
with fixed arguments (`/etc/init.d/ddns start|restart|stop`,
`/etc/init.d/pbr start|reload|restart|stop`), each command line granted
separately, not via `rc init`. `service list` exposes every procd service's
command line and environment, so pbr's status is write access; a read-only
pbr login sees only whether pbr starts at boot (pbr's one-shot procd
instance would always show as not running). Read access to either config
exposes its secrets (ddns provider passwords; the form masks them).

- ddns: each saved service shows its registered address (NAME.ip),
  running state and last update (`get_service`, read) and has Reload
  (`reload_service`: `dynamic_dns_lucihelper.sh -S NAME -- start`, write).
  The provider is a choice of /usr/share/ddns/default's NAME.json files
  (typed where they can't be listed). Intervals are checked across fields
  (at least 5 minutes in all; force at least check, or 0; in their units).
- pbr: resolver sets offered by what the router has (`get_resolvers`:
  dnsmasq's compile options, nft, ipset, AdGuard Home), typed where that
  can't be asked.
- Defaults are declared only where the daemons fall back themselves (a
  value equal to the default isn't written): none for ddns networks or
  pbr's globals.
- Missing: copying a field's value to another (here a ddns service's event
  network is its own field, with help to keep it equal to `ip_network`), a
  non-default status directory, the log viewer.

Package pages show in both clients; the terminal renders their blocks and
forms with the settings form's view, `secret` fields masked.

### More slots

**Columns and buttons on a list** (`ui/core/src/list-slot.ts`,
`ui/core/src/views/list-extras.ts`): a column
(`LIST.column`: `id`, `source`, `match` (one of the list's keys), `by` (its
field in the source's rows) and a value's keys) or a per-row button
(`LIST.action`: `action`, with `{ "row": KEY }` in its call, type-checked
before the call, a method of the definition's own object, never `file
exec`). Lists: `interfaces` (`interface`), `wireless.clients` (`mac`),
`dhcp.leases` (`mac`, `ip`), `services` (`service`), and for columns only
`routes` (`target`, `interface`, `table`) and `connections` (`source`,
`destination`). `page.action` (`page`: its path, `action`) is a button
above a built-in page; the terminal opens those with `B`. A button may open
one of the definition's pages (`"open": "SUB"` instead of `call`). A page's
button in an `actions` block may have `reply: show` or `fill` (into the
form's named sections) and a panel of `fields`. Nothing loads on a screen
with nothing for it.

**Options on a Wi-Fi network** (`section.fields`,
`ui/core/src/section-slot.ts`, catalogue `ui/core/src/catalogue.ts`) add fields and
choices to a section another screen edits:

```
{ "slot": "section.fields", "when": ["daemon"],
  "screen": "wireless.networks", "after": "isolate",
  "choices": { "encryption": [["wpa3-192", "WPA3-EAP 192-bit", "WPA3-192"]] },
  "fields": [ { "option": "ieee80211k", "label": "Neighbour reports", "type": "flag" } ] }
```

`when` is required. `after` is a catalogue field (`device`, `mode`, `ssid`,
`network`, `encryption`, `key`, `hidden`, `isolate`, `disabled`), else the
field goes at the end. A field's `depends` may name those and the
contribution's own; a field may have `generate`, be `computed`, and have
`unique`, `differsFrom: { "field": OPTION }` and `choicesFrom`. Only
`encryption` takes choices, offered whenever the contribution shows. An
option or choice the screen already has (sewr's EAP and 802.11r too) is
dropped; between two packages, the first file's wins and the other is left
out. `hostapd_options` and `hostapd_bss_options` (raw hostapd lines) are
refused. Save writes only changed options of shown fields, so a removed
contribution's options stay in the config.

**A protocol on Interfaces** (`interfaces.proto`, `ui/core/src/proto-slot.ts`)
is a protocol choice with its own fields, shown while it's chosen:

```
{ "slot": "interfaces.proto", "when": ["handler"],
  "proto": "gre", "label": "GRE tunnel",       proto: a-z or 0-9 first, then a-z 0-9 _ -, at most 32
  "device": "own",                             "needs" (default): runs on a bridge or port sewr offers; "own": makes its own
  "peer": false,                               its peer hands out DNS servers and a default route (DHCP, PPPoE)
  "prefixes": false,                           gets delegated IPv6 prefixes (absent: sewr's list of such protocols decides)
  "fields": [ … ],                             the form's fields (as a page's), options of the interface section; at most 32
  "summary": ["peeraddr"],                     the closed row's values after the label, at most 4
  "children": [ { "title": …, "fields": [ … ], "rowTitle": …, "summary": …, "add": …, "remove": true, "empty": … } ],
  "status": { "source": "ID", "rows": "interfaces", "match": "name", "blocks": [ values and table blocks ] },
  "rowActions": [ { "action": "ID", "on": "children" | "all" } ] }
```

sewr's own protocols (static, DHCP, DHCPv6, PPPoE, none;
`builtInProtocols` in `ui/core/src/interfaces.ts`) can't be replaced; package
protocols follow them, by label. Options every interface has (device, DNS,
routes, IPv6, boot) are the slot's: such fields are left out (except
`device` with `device: own`). A protocol is offered unless netifd answered
without its handler. An interface whose protocol no definition gives shows
it by name, keeps its options, and is switched in LuCI. `choicesFrom` reads
a source the screen loads. `unique` holds among the protocol's interfaces;
`differsFrom: { "field": OPTION }` against another field of the row. Each
protocol's fields hold their own values (the form's `variants`); a switch
keeps a value only for a same-type field that accepts it, and Save removes
the old protocol's other options. Interfaces rechecks the list with each
form load, in the same request (`ui/core/src/views/ext-recheck.ts`), so a
package installed since sign-in shows; one left out is said above the form.
What the session may call of a protocol (buttons, computed fields, status)
follows that check's `session access` answers.

A protocol may also have (sewr-app-wireguard uses each; `generate` and
`computed` work on a page's form too):

- **fields**: `"generate": "ACTION"` on a text field adds a button whose
  action replies with `fill` (`{ values: { OPTION: value } }`, each value
  checked; a key pair fills two fields). A `computed` field,
  `{ "type": "computed", "name": …, "label": …, "source": "ID", "value":
  "FIELD" }`, is read-only and never written: the source's reply's FIELD,
  the source taking one row field (`{ "row": OPTION }`), asked when the
  row loads and once that field validates and settles.
- **`children`**: one section list in the interface's row, of type
  `PROTO_INTERFACE` (`wireguard_wg0`: proto a-z and 0-9 only, not
  `switch`), like a page's list (fields, `rowTitle`, `summary`, `add`,
  `remove`, `empty`). `rowTitle` may take `options`, first non-empty wins
  (`{ "option": "public_key", "max": 8, "label": "Peer" }`: "Peer
  abcd1234…"). A field may be `unique` within the interface or
  `differsFrom: { "parent": OPTION }`. Rows are added once the interface
  is saved; removing an interface removes its rows of every child type any
  definition gives, undo restores them; a protocol switch leaves them
  unshown. In the form they're one section of every protocol's rows
  (`childSection` in `ui/core/src/interfaces.ts`) at a fixed place.
  A child list may also have `named` (a new row asks for a section name not
  in the network config; its buttons may send `.name`) and `sortable` (rows
  move among their interface's). `unique` also works on a page's list, not
  on a named section.
- **`status`**: a source (no `poll`, `then` or form value) loaded with the
  live state where a row has the protocol and the session may; the element
  of its reply's `rows` list whose `match` is the interface name, shown
  under the row in up to 4 `values` and `table` blocks (a table's `rows`: a
  list in the element). A value may define `empty` (what null means) and
  be a `state` (yes/no with a mark).
- **`rowActions`**: up to 4 buttons, `on` the protocol's rows (`rows`), its
  child rows, or every interface's row (`all`: `fill` only, while the
  protocol is offered, switching the row to it: an import). They take
  `reply` or none and a page's `needs`, `busyWhile`, `confirm` (one
  naming a field is unknown), `done`, `exit`, `refresh`, `unavailable`. A
  button may have a panel of up to 4 `fields` (`text`, `list`,
  `textarea`; a textarea with `file` takes a file:
  the web's picker, a local path in the terminal; defaults a value,
  `{ "row": OPTION }` (never a secret's) or `{ "host": true }`), asked
  before its call. `fill` puts `values` and `children` into the form as
  checked edits and says what it did; `show` shows `text` (copy, download as
  `name`, QR code; `secret`: never drawn in the terminal) until the panel
  closes; `notes` and `error` are said. A `show` on child rows reads the
  config as the session has it, so it says "save first" while the row or
  its interface has unsaved edits.
- **Form values in calls**: `{ "row": OPTION }`, `{ "parent": OPTION }`
  (`.name`: the section's name) and `{ "field": NAME }` go only to the
  definition's own object (`ID-sewr`); a source taking one is only a
  computed field's. Validators `key32`, `ipprefix` and `mark` exist for
  this.

## Implementation notes

Where each part lives in `ui/core/src` and what the code decides beyond
the spec above. Built in six steps: 1 format, loader and `menu`; 2
`interfaces.proto`; 3 WireGuard; 4 `section.fields`; 5 `status.card`; 6
the widgets (6a), lists, page buttons and navigation (6b), `get` and
`devices.type` (6c).

### Step 1 as built

- **Slot API** (`slots.ts`): a slot is `{ key(file, raw), check(raw, at,
  { file, id, shared }), uses(value), whenRequired?, builtIns?: string[],
  compare?(a, b), checks?, secrets? }`, registered in `SLOTS`. `key` reads
  the key from the raw element; `check` turns it into what the screen uses,
  refusing faults (`DefError`) and noting unknowns (`unknown()`,
  `ext-check.ts`); `uses` names the shared entries it uses, through which
  an entry's unknowns leave it out. `builtIns` are keys only; the screen
  gives their values. `checks` is for a slot that asks rpcd about fewer
  calls than it uses (a card: only the default input's). `secrets` gives a
  contribution's secret options, marked as soon as a list is in, so the
  change list never shows one.
- A screen gets its parts with `slotContributions(slot, ext, guardAnswers,
  builtIns)` (`ext.ts`; `builtIns`: `{ key, value, guards? }`): built-ins
  (hidden only on a definite absent), then the packages' that show, sorted
  by `compare`, and those left out with why. It throws if the built-ins
  given aren't the slot's keys, in order. A slot's `key` may return a list
  (`section.fields`: `ENTRY\nOPTION`, `ENTRY\nFIELD=VALUE`), each held as
  a key. Names the checker and a page share live in small modules
  (`protocols.ts`, `catalogue.ts`) so the checker doesn't load a screen's
  code; tests hold them to the screens'.
- `menu` has no built-ins; its pages come from `views/ext-list.ts`, which
  also keeps the checked definitions (`ext`) and guard answers for other
  screens.
- Each `ext.d` package names a `file` guard on its backend (ddns
  `/etc/init.d/ddns`, nlbwmon `/usr/sbin/nlbw`, pbr `/etc/init.d/pbr`,
  speedtest-monitor `/usr/bin/speedtest-monitor`, vnstat2
  `/usr/bin/vnstat`), which its apk dependency installs.
- The terminal's floor and version: `ui/tui/sewr-floor.ts` reads
  `SEWR_DEPENDS` and `PKG_VERSION`, made `__SEWR_FLOOR__` and
  `__SEWR_VERSION__` by `tui/build.ts` (`tui/test/register.ts` for tests).
- Tests: `core/test/ext.test.ts` registers fixture slots for keys,
  built-ins and guards.

### Step 2 as built

- **Slot** (`proto-slot.ts`): `protoSlot`, keyed by `proto`; built-ins
  `interfaces.ts`' `builtInProtocols`, objects of the `Protocol` shape
  (`proto`, `label`, `device`, `peer`, `prefixes`, `fields`, a `summary`
  function) with `offered` (static and none always). A package's value is
  a `Protocol` made from the page form's fields (`plugin-page.ts`'s
  `formField`, `formFieldDef`).
- **Form**: `interfaceForm(protocols)` (`interfaceSettings` is it with the
  built-ins). The slot's options are the section's fields, their
  `depends` made from the protocols' `needs`, `peer`, `prefixes`. Each
  protocol's fields are the section's `variants` (`form.ts`: `rowFields`,
  `variantSwitch`; an `EditRow` keeps the others' values in `held`), each
  placed by `variants.after` so rows and staged changes keep one order.
  `FormState.redefine(def)` takes another definition at once without
  edits, else once they're saved or dropped. The form is redefined only
  for other protocols (by proto, file and key), not for another answer.
  An interface of a package's protocol shows by name until the check's
  answers are in.
- **Checking again** (`views/ext-recheck.ts`): a screen's `SlotCheck(ubus,
  slots, shared)` takes the shell's list (`ExtShared`: the list,
  `undefined` until the sign-in's answers, `null` for none; the texts;
  the sign-in's access answers), adds its calls to the screen's own
  request and takes the replies. The checker loads only when a file is
  listed (`recheckExtList`). Each load has its own calls (`ask()`), so
  overlapping loads never read each other's; the latest asked that
  answered wins. A contribution keeps its calls' access checks
  (`Contribution.checks`, alternatives: `may` takes any one whole).
  `slotParts(slot, list, newer, builtIns, local)` gives a screen its
  parts. Interfaces' hook is `views/interfaces.ts`' `interfacesFormHook`.
  A contribution left out is a line above the form and on the web's
  console; a refused definition is the shell's to say.
- `ExtShared.failed` takes an extensions module that didn't load (tried
  again with the next list); the web treats it as a page chunk (reload,
  or a banner with Reload). A `/p/` address after the checker failed
  shows `LoadFailed`.
- Tests: `core/test/fixtures/gre.json` through `ext.d` in
  `core/test/proto.test.ts` and the terminal's Interfaces test.

### Step 3 as built

- WireGuard's spec is above. `packages/sewr/tests/wireguard.sh` checks the
  plugin over /ubus, with `tests/wg-stub.uc` for wg. `parse_conf` and
  `export_peer` read addresses with ucode's `iptoarr`.
- **Child list**: checked as a page's section list (`formList`), keys
  `title`, `help`, `fields`, `rowTitle`, `summary`, `add`, `remove`,
  `empty`, `named`, `sortable`. In the form it's one section,
  `childSection` in `interfaces.ts`, always present (its place never
  changes on a redefine), loading every `PROTO_X` section, each row's
  fields its protocol's (`variants` with a `key`: the type's PROTO),
  shown in its interface's row (`parent.view`, `shown` for the clients).
  A child section's `named` may be a function of the row (`namedOf`).
  Rows of a protocol no definition gives are loaded, never shown or
  written. A redefine keeps each row's type. `RepeatedSection.parent.held`
  holds a hidden child row's edits.
- **Removal**: `protoAlong` gives the protocols with children of every
  definition not refused; `interfaceForm` asks it at each removal, so a
  form still on the built-ins takes the peers too.
- **Live poll**: `statusCalls`, `loadInterfacesLive` ask each protocol's
  status in netifd's request while a row as edited has it and the session
  may; the screens ask again at once when that set changes.
- **Panels** (`views/panels.ts`, `ActionPanels`, both clients): one path
  for a protocol's, a list's and a page's buttons. A fill's flagged count
  is the added rows Save would refuse.
- **Access**: a protocol's calls are asked in Interfaces' own check, not
  at sign-in; the form context's `may()` reads the screen's answers, and
  the form checks again when they change. The form loads again when the
  shell's list changes. `InterfacesForm.protocols` is what the form
  adopted (`protocolsOf(form.def)`), so Import isn't offered ahead of it.
- Tests: `core/test/wireguard.test.ts` (the package's own definition
  against a fake plugin), `proto.test.ts`, `qr.test.ts`, `reply.test.ts`,
  the terminal's Interfaces tests.

### Step 4 as built

- **Slot** (`section-slot.ts`; catalogue and part shape in
  `catalogue.ts`): `sectionSlot`, `whenRequired`. A part is a
  `SectionPart`: `screen`, `after`, `fields`, `choices` by field (`{ value,
  label, short, offered? }`). `Slot.builtIns` names the two built-in
  parts, `wireless.networks/eap` and `/11r`. Collisions with the screen
  are `CatalogueEntry.options` and `.choices` (every option and value the
  screen has), dropped from the checked value alone. The hook is
  `views/wireless.ts`' `wirelessFormHook`; `wirelessForm(parts, more)` the
  form. Section fields call nothing, so access answers don't recheck it.
- **Feature answers aren't guards of the built-ins.**
  `loadWirelessContext` asks all seven features in the context's first
  request, every load (`parseFeatures`: booleans only), so they arrive
  with the form. `lacks()` is true only for a definite false for the
  mode's program. Before the sign-in's answers, on an older sewr, for a
  login that may not ask, on a failed call: everything is offered.
- **A hidden choice or field never changes a value.** A loaded value
  stays among the choices with its label (`before` in the
  `ChoiceContext`), and Save writes only what changed. Moving a network
  to a mode whose program definitely lacks its encryption is an error at
  the field (`checkNetwork`). A new row whose encryption stopped being
  offered keeps it, and Save refuses it ("Not one of the choices").
  `Field.offered(ctx)` (802.11r's flag: off only while not on as loaded)
  also holds back its edit (`offeredValues`, in `checkForm` and
  `formChanges`). A saved EAP network on a build without EAP keeps its
  fields.
- **A new network**: `add.values` may be a function of the context;
  `startingEncryption` is `sae-mixed` unless `hostapd:sae` is definitely
  absent, then `psk2`: the strongest that doesn't strand WPA2-only
  devices. Flipped to a client whose wpa_supplicant lacks SAE, Save says
  it isn't one of the choices.
- **Readers**: OpenWrt 25.12's wifi-scripts has two readers of the
  wireless config: the ucode one (`files-ucode`, `usr/share/ucode/wifi/*.uc`,
  schema in `usr/share/schema`), the default (`WIFI_SCRIPTS_UCODE`), and
  `files/lib/netifd/hostapd.sh`. An option sewr writes must work on ucode
  first, hostapd.sh second.
- **EAP**: choices WPA3-EAP (`wpa3`), mixed (`wpa3-mixed`), WPA2-EAP
  (`wpa2`). Saved `wpa` and `wpa-mixed` keep a name in the summary but
  aren't offered; `wpa3-192` isn't (its feature isn't in the list).
  `wpa3-mixed` isn't offered to a client: neither reader handles
  `eap-eap2` for a station, so it would be an open network; a client that
  takes it is refused.
  - Access point: `auth_server`, `auth_port`, `auth_secret`,
    `acct_server`, `acct_port`, `acct_secret`, `nasid`. Servers are
    addresses (`ipaddr`): both readers write them straight to
    `auth_server_addr=`. A saved host name stays through other edits.
  - Client: `eap_type` (PEAP, TTLS, TLS), `auth`, `identity`,
    `anonymous_identity`, `password`, `ca_cert`, `client_cert`,
    `private_key`, `private_key_passwd`; files as paths on the router.
  - The client key has two names: `supplicant.uc` reads `private_key` and
    `private_key_passwd`, hostapd.sh `priv_key` and `priv_key_pwd`.
    `Field.alias` writes both and reads either (ucode's first); both
    passwords are secrets.
  - Inner methods (`auth`): PEAP MSCHAPv2, GTC, MD5; TTLS PAP, CHAP,
    MSCHAP, MSCHAPv2; default MSCHAPV2. `EAP-*` values aren't offered
    (`supplicant.uc` writes `phase2="auth=VALUE"` verbatim, so ucode ignores
    them). A saved other value stays, labelled.
  - A client's password can't be 64 hex digits: `supplicant.uc` always
    quotes `key`, and wpa_supplicant refuses a 64-character passphrase.
    Every `key` is one line.
  - Required (`checkNetwork`, not `Field.required`, so a loaded network
    isn't flagged for what it was saved without, only once it needs it or
    empties it): an access point needs a server and its secret, an
    accounting server its secret; TLS `identity`, `client_cert`,
    `private_key`; PEAP and TTLS `identity`, `password`.
  - Older names `server`, `port`, and `key` as a RADIUS secret count for
    nothing in the checks. An EAP access point that stops being one loses
    `server`, `port`, and `key` if that hides it (`Field.clearWhen`); the
    old `key` is refused as a new password until another is typed. All
    EAP fields are `clearWhenHidden` (an `auth_server` left on a PSK
    network turns on hostapd's MAC checks), except `nasid` and 802.11r's.
    Left in the file, not shown: DAE, `ownip`, `ca_cert_usesystem`, the
    subject and domain matches, `dynamic_vlan`.
- **802.11r**: `ieee80211r`, `mobility_domain`, `nasid`, `ft_over_ds`,
  `reassociation_deadline`, on an access point with PSK2 or SAE. Not on
  EAP: `ap.uc` derives the FT key from `auth_secret` after it was renamed,
  so the key would be an md5 of the mobility domain alone. A saved EAP
  network with it shows the flag so it can be turned off; a change that
  puts it in force on EAP is refused at the flag. `nasid` is at most 48
  bytes while it's on. Left to the readers' defaults:
  `ft_psk_generate_local`, `r0kh`, `r1kh`, `r1_key_holder`, `pmk_r1_push`.
- **6 GHz**: on a radio known to be 6 GHz, an access point isn't offered
  `psk2`, `psk-mixed`, `psk`, `wpa2`, `wpa-mixed`, `wpa` or `none` (hostapd
  refuses WPA-PSK and optional MFP there). A saved value stays. A change
  that brings a network to it is refused at the encryption, or for a
  radio's band change on the radio's Band field (`checkRadio`), naming the
  network. Clients aren't filtered.
- **Values in a daemon's file**: built-in text fields refuse control
  characters. `"` is refused only in a client's values (hostapd.sh writes
  them between `"` raw).
- **Plain text**: `shownFields` labels a value that isn't plain `(not
  plain text)`, and so do the network's summary and the terminal's
  fields. The check is `shownLine`.
- **Plugin**: `feature` doesn't take a failed `popen` or a killed run as
  absent.
- Tests: `core/test/section-fields.test.ts` (`fixtures/wifi-roaming.json`),
  `wireless.test.ts`, the terminal's Wireless tests;
  `packages/sewr/tests/ext.sh` has a stub hostapd.
- **Caveats**: no EAP or 802.11r network has been brought up with real
  hostapd or wpa_supplicant; options are read from wifi-scripts' source.
  A loaded WEP network runs open on ucode (no WEP case in `iface.uc`) and
  shows as WEP here. A saved host name as a RADIUS server blocks adding
  another, with a clear message. An edit made while features were unknown
  is dropped silently if a load finds them absent. A saved row with only
  `priv_key` shows a key while ucode runs without one. A `wpa2` row with a
  hand-set `ieee80211w` 2 is refused on 6 GHz (use `wpa3`). Disabled
  networks follow the same rules as enabled ones.

### Step 5 as built

- **Slot** (`status-slot.ts`): `statusSlot`, keyed `FILE/ID`, `compare` by
  `order`. A part is a `StatusCard`: `id`, `title`, `order`, `blocks`, the
  `sources` it uses with their `then`, and `inputs` (each its default).
  Blocks go through the page's `block()`. The built-in is one key,
  `overview`: the Overview's own cards stay code; a card under 50 goes
  above them, the rest below.
- **speedtest-monitor's card** is a second contribution in
  `speedtest-monitor.json`, under the same group, which has an exact row
  for the card's call: whoever may read the page gets the card. One table
  of each method's newest run, from its own source `latest`
  (`speedtest-monitor latest`, speedtest-monitor ≥ 1.1.0: the header and
  each method's newest line), `poll: 60`.
- **First request**: `OverviewLoader` takes `extra` (a `SlotCheck`); its
  first load, and one after `again()` (the terminal's r), carries the
  check's calls after its own; polls don't, except one retry. The batch's
  reply comes whole, so a slow `list` holds up the built-in cards. So the
  check is bounded: a failed try leaves one more load to carry it, then
  it's dropped until the next open or `again()`. A try fails when the
  batch gets no answer, when `system board` or `info` fails, or when the
  follow-up request rejects; not on a `list` that isn't ok, a refused
  `session access` in the batch, or an empty list. Each open or reload is
  a generation. `views/ext-recheck.ts` is in `FIRST_LOAD_CORE` for this.
- **Sign-in asks a card's calls** with the menu's (`loadExtList`): the
  Overview is the page sign-in opens and waits on those answers.
- **Sources** (`views/status-cards.ts`, `StatusCards`; generalised as
  `views/slot-sources.ts`): one controller for every card, loaded only
  when the list has a `status.card` (`overviewCardsHook`), started once the
  Overview's own load is whole. All sources go in one request, each once.
  Polls: one request per distinct interval (`PollChains`), each its
  interval after its last load ended, at least the Overview's 5 s (3 or 4
  is taken as 5). Hidden tab or router away: no request; back, what's
  polled, lost or refused loads at once in one request. A new list that
  changes neither calls nor parsing restarts nothing.
- **A card says nothing of the router**: its client is `ubus.with({
  quiet: true })`, with no watchers, so a slow package command doesn't
  mark the router away. The Overview's own polls do that; a card then
  stops asking through `reachable`.
- **What a card says**: while loading, its heading and "Loading…" per
  block. A failed source: "Can't load this: …" at the block, over the
  last rows; `optional`: no data. A block the session may not call isn't
  there; a card left with none of its source blocks isn't either (rule 5).
  What's left out is a line under the cards and on the web's console.
- **A card never signs anyone out.** uhttpd's access denied (`-32002`) is
  both a dead session and a live session's ACL miss: the block stays, with
  its rows, saying so, and is asked again on coming back. The Overview's
  own poll finds a session gone. Status 6 (rpcd's own refusal, by path) in
  a live session drops that block; polls leave it; a reload, a changed
  list or coming back ask again.
- **Terminal**: cards are counted in lines (`cardLines`) and take what's
  left after the facts, Interfaces and Wireless (leases keep 4 rows); cut
  short, "… n more". A table is a row a line, cells cut at 38 columns; a
  chart is 4 rows high.
- **Plain text everywhere**: `cellText` gives `(not plain text)` for what
  `shownLine` refuses, looking at the raw value. Source and call errors
  (`sourceErrorText`, `pluginCallError`), stderr lines (`execOutcome`) and
  notes are held the same way.
- Web: `blocks.tsx` draws rows for pages and `overview-cards.tsx`.
- Tests: `core/test/status-cards.test.ts` (`fixtures/card.json` and the
  real definition), `tui/test/overview-cards.test.tsx`;
  `packages/sewr/tests/ext.sh` runs `latest` through rpcd.
- **Known limits**: `optional` doesn't soften a refused source. The web's
  Overview has no reload, so a refused source stays gone until reopened, a
  new list comes or the router's back. A live session's `-32002` on a
  ubus object is asked again each poll until the next check hides it. A
  lost answer on a source without a poll stays said until the router
  comes back, the tab is shown again or the page reopens.

### Review fixes as built

- **Terminal text**: `tui/src/ink-text.tsx` is the terminal's one `Text`.
  Every string goes through `shownLine`, a line at a time, or is drawn as
  `(not plain text)` (Ink keeps SGR and OSC: an SSID with `ESC ] 52` would
  write the clipboard). `tui/test/plain.test.tsx` fails if a file imports
  Ink's own `Text`. It's display only. `wrapText` holds the whole text
  first; table widths go by what's drawn. A log's message isn't held
  whole: `logLines` replaces each non-plain character with `�`, in both
  clients. The web draws a built-in page's title as it is; core holds a
  package's list and child-row titles for both clients. `startup.ts`'s one
  `console.warn` prints printable ASCII only.
- **`HeldList`** (both shells): while a package's page has unsaved edits a
  new list waits (the latest) until they're saved, dropped or the page is
  left.
- **Definitions**: refused files are ordered by their cut name; a
  contribution to an unknown slot is in the list's notes;
  `recheckExtList` doesn't recheck the same files (`Extensions.files`); the
  web lists refused definitions under the menu, as the terminal's page
  list does, notes bounded to a third of its rows.
- **speedtest-monitor**: `history SECONDS capped` prints at most the
  newest 200 KiB of rows (`HISTORY_MAX`; rpcd's `file exec` answers
  nothing past 256 KiB). Only sewr's definition passes `capped`.
- **After a job**: `loadAfterJob` asks on a quiet client with a 6 s
  timeout, three more tries 2 s apart, the last with the usual 20 s (a
  post-install reload loses a request under way).
- **Router**: `sewr` depends on `rpcd-mod-iwinfo`. Reloads after an
  install wait 3 s in the background, so a transaction reloads once. `uci
  rename` isn't in `sewr-settings`.
- **Known limits**: a protocol switch whose `delete` fails after its
  `set` landed leaves the old options (the reload sees the new protocol).
  A `textarea` without `file` is path-only in the terminal. An archive
  with a link `etc/x` then a directory `etc/x/` passes the backup check.
  Stop on the Packages page kills the job's process group, which can
  include a post-install's reload waiter: rpcd then reloads only with the
  next package. A package more than 3 s after the last reloads again.
  `KEEP` covers what's asked for by name; `apk del` can also purge
  `sewr-web` installed only as a dependency. `netifdProto` can hold rpcd
  for up to 10 s with netifd hung.

### Step 6 as built

**6a, widgets** (spec under Widgets). `core/test/fixtures/widgets.json`
with `packages/sewr/tests/widgets-sewr.uc` and its ACL is their user.

- `client/src/jobs.ts` is the job poller, shared with Packages; then
  core's `logText` and `appendLog` (so `role="log"` announces only what's
  new; a text under 128 characters whose last line changed starts over).
- `save-file.ts` saves on the web (panels and backups too); `saveAsked`
  (`files.ts`) in the terminal.
- `qr-code.tsx` draws the SVG: a path of numbers and fixed colours, none
  of the text. The terminal sizes it with `qrLines`.
- `generate` and `computed` on a page's form: `withCalls`, `fieldCalls`.
- Tests: `core/test/widgets.test.ts`, `tui/test/widgets.test.tsx`,
  `packages/sewr/tests/widgets.sh` (`KEEP=1` leaves the fixture),
  `ui/e2e/widgets.ts`.
- **Known limits**: a file block's unsaved edits go with the page, without
  a word, and `HeldList` doesn't wait for them; sources in a hidden tab
  still load and poll; on a first load a passing `notFound` while rpcd
  reloads reads as an empty file on an `optional` source; the terminal
  can't edit a textarea or file block in place; a card's `input` stays
  refused.

**6b, lists, page buttons and navigation** (spec under Slots).
`core/test/fixtures/lists.json` and `rows.json` with
`packages/sewr/tests/lists-sewr.uc` and its ACL are their user.

- `views/slot-hook.ts` (first load: `hasSlots`, two hooks) loads
  `views/list-extras.ts` and the web's `list-extras.tsx` only when the
  list names something for the screen. `slot-key.ts` is separate so the
  service worker's bundle builds.
- Interfaces takes its list slots in its own check. Other list screens
  check again, in a request of their own, only if the list they were given
  has something for them; a package added over SSH shows there after the
  shell's next list.
- The web draws page buttons in the shell (`PageExtras`).
- Row buttons: `needs`, `busyWhile`, `unavailable`, `confirm`, `done`,
  `exit`, `refresh` as a page's. Without a reply or fields there's no
  panel: the button says the outcome; for a list row gone since, under the
  list for about 30 s or until the next press. A plain reply's `error` is
  said. Whether it can be pressed is asked again at the press and at the
  call. A press carries its row's key, not its place; a row gone makes no
  call (`ROW_GONE`) and closes its panel. A call that went through loads
  its `refresh` and the list. A button without a reply needs its row saved.
  A row without a name says "save first" for `.name`, also on a `fill`.
- A page's `actions` block buttons take `show`, `fill` and `fields` as a
  row's. A `fill` needs a `section` in the form (else a fault): each value
  goes to the first named section with that option, as an edit; offered
  only with the form's write access. `file` there is unknown.
- A button with neither `call` nor `open` is unknown (so a later
  alternative to `call` refuses nothing).
- Tests: `core/test/lists.test.ts`, `tui/test/lists.test.tsx`,
  `packages/sewr/tests/lists.sh` (stand-ins for iwinfo and netifd's dump),
  `ui/e2e/lists.ts`.
- **Known limits**: a busy panelled page button says `ACTION_BUSY` twice;
  a cell's `–` doesn't tell a failed row from a missing one (the line
  under the list does).

**6c, `get` and `devices.type`**.

- **`get`** lifts `list`'s 256 KiB, a limit sewr chose under ubus's 1 MiB
  message. It hands out nothing `list` doesn't: no other path, no name
  `list` skips or leaves out (the 65th). It's in the base `sewr` group's
  read beside `list`, not among the sign-in's checks: it's called only
  when a list says `more`.
- A file is the unit: at most 64 KiB, it fits a reply; `read_still` reads
  it under one stat, so no offsets or checksums are needed.
- **Client** (`views/ext-list.ts`, in the checker's chunk): fetches what
  isn't held by its key before checking, one `get` per request, awaited.
  Each `ExtFiles` runs its loads in turn (`inTurn`): the shell's and a
  screen's meet at sign-in, and the second finds what the first got.
- **A file that changes**: a key other than the list's, or an `error`,
  means the list is out of date, so it's listed again (an install changes
  every key, so nothing of two generations shows). At most 3 lists
  (`EXT_TRIES`), then what still moves is refused by itself (`changing
  while it was read`).
- **A part that fails** rejects the load, as a failed list: what's shown
  stands. It's not refused, since an unread file can't hold its keys and
  a later file's contribution would take its place. What came stays in
  `ExtFiles`. Both shells say it (`EXT_LOAD_FAILED`, the web's with Try
  now) and retry every 30 s (`EXT_RETRY_MS`; on the web not while hidden,
  once on return).
- **A file the router won't give**: `{ error }` from `get` is listed
  again once; the same words for the same key refuse that file alone.
- **A login rpcd refuses**: uhttpd answers an ACL miss as a session gone
  (-32002), so the client asks `session access`: a live session without
  `get` has that file refused by itself; a session gone is signed out; a
  live session with `get` is a failed load.
- **`module` guard**: `/sys/module/NAME` isn't used (a built-in module
  without parameters has none), nor `/proc/config.gz` (it needs a
  `CONFIG_` name per module, and gunzip).
- **Built in, or a package** (rule 8): VLANs are built in (`8021q.ko` is
  in `modules.builtin`; netifd has `8021q` and `8021ad`). MAC VLAN, Virtual
  Ethernet and bonding are packages: netifd has all three, but each needs
  a non-default kmod. `sewr-def-macvlan`, `-veth`, `-bonding`: a
  definition each, no ACL (they write `network`, which `sewr-settings`
  grants), `SEWR_RPCD_RELOAD:=0`. Interfaces asks the `8021q` guard in its
  own context, one call more in its request.
- **Options** are from netifd as `openwrt-25.12` pins it (device types
  `8021q`, `8021ad`, `macvlan`, `veth`, `bonding`, their options, values
  and defaults) and LuCI's `tools/network.js`; `core/test/interfaces.test.ts`
  pins each definition's options, values and `depends`. A macvlan's `mode`
  is required (else the kernel's default holds). A field's default shows
  what happens: a bond's `monitor_interval`, `min_links` and
  `packets_per_port` say 0, as netifd writes 0, `resend_igmp`,
  `num_peer_notif` and `lp_interval` 1, `ad_actor_sys_prio` 65535, and
  `dynamic_lb` and `use_carrier` are off, as netifd writes them unset
  (not the kernel's defaults, which are on); `arp_all_targets` is off
  too, which is also the kernel's. A bond's options show
  only for the policies and link monitoring netifd writes them for
  (bonding.c's `system_bonding_set_device`: `arp_validate` below 802.3ad,
  `updelay` and `downdelay` with MII and a monitor interval above 0). VLANs' priority maps
  (`ingress_qos_mapping`, `egress_qos_mapping`) are core's, on both VLAN
  types. What every device takes besides (IPv6, its MTU, the queue,
  ARP and neighbour timers, a bridge port's settings:
  `core/src/device-options.ts`) is the slot's (`DEVICE_SLOT_OPTIONS`): a
  type's field for one is left out.
- Tests: `core/test/ext-parts.test.ts`, `core/test/interfaces.test.ts`'
  devices, `tui/test/network.test.tsx`'s Devices,
  `packages/sewr/tests/ext.sh` (`get`, `module`),
  `packages/sewr/tests/devices.sh` (the real definitions and twelve
  30 KiB ones; `KEEP=1` for `ui/e2e/devices.ts`).
  `plugin-packages.test.ts` holds every package's dependencies to the
  constraint syntax the SDK requires.
- **Caveats**: no device has been made by netifd in the test container
  (no netifd, the host's kernel). `modules.builtin` was seen on x86-64
  only; a target without it makes every absent module unknown, so a
  package is said rather than hidden.
- **Known limits**: `unique` (`acrossRows`) isn't gated by what an edit
  changes: two rows saved with one value refuse an edit of something else
  on them until one is fixed; Interfaces reads `device` sections twice in
  its request; the sign-in's menu waits for every `get`.

### Rows, choices and checks as built

Added to format 2 without a new format (rule 7): every new key is in a
contribution or a shared entry, so a client that doesn't know it leaves
out what uses it ("unknown key “rowValues”: a newer sewr-web may know
it"). Users: `sewr-app-ddns`, `-vnstat2`, `-nlbwmon`, `-pbr`, and
`core/test/fixtures/perrow.json` for the rest.

- **Values per row**: a page's `table` and a form's section list (`type`)
  take `"rowValues": [{ "source", "label", "field", "format"?, "map"?,
  "prefix"?, "empty"?, "sub"? }]` (at most 4; keys as a table column's).
  - The source's call takes the row's values, `{ "row": X }`, at least one
    and nothing else (`{ "parent" }`, `{ "field" }`: a fault; an input:
    unknown). In a table X is a field of the table source's rows; in a list
    a stored field, or `.name` when the list is `named`. So it goes only
    to `ID-sewr`; no `poll`, `then` or other use (a block naming it is a
    fault).
  - The value is the first row of its answer. A list's are of its saved
    rows as saved (never edits), a table's of its rows as loaded; the first
    32 of each (`ROW_CALLS`, the rest said). Each distinct call once, in
    one request after the page's own: a table's when its source has loaded
    (open, poll, after a button), a list's when the form has loaded (and
    after Save or apply); all again on r.
  - A row value that's empty or not one plain line of at most 256
    characters is never asked: `–`. While asked: `…`; failed: `–` with why
    (the web's title, the terminal's open row), and the failure said once
    a page, under the first table shown asking that source, else under
    the form for a list's (What a plugin receives, which also says the
    JSON type each value is sent as).
    A session that may not make the call doesn't see the value. A table
    shows them as columns after its own, a list after its summary.
- **Buttons per row**: `"rowActions": [ID]` (at most 4) on the same two.
  Each call takes the row's values as a value does (`open`: a fault;
  `reply`, panel, `{ "host" }`: unknown). Such a button is a row's only:
  in an `actions` block, as a Generate or a file's Save it's a fault.
  `confirm` (a table's may name the row: step 8 item 4), `done`, `exit`,
  `needs`, `busyWhile`, `unavailable`, `refresh` as a page's; one at a
  time across the page; what it says shows on its row, then its
  `refresh` and the row's values load again. A table's button says it
  under the table instead (after the button and the row, as its confirm
  names it) while no row any table or list shows makes the call (the row went with the list
  loaded again, or the filter or grouping hides it), under the first
  table that has the button when several do, until the next button.
  A list's are on saved rows
  only: the call reads the committed config, as the daemon does. Web: a
  table's in an Actions column, a list's above its opened row's fields;
  terminal: both in the opened row.
- **A failing source, said once**: a page whose blocks draw one source
  says what's wrong with it once, at the first block shown that draws it
  (in a tabs block, the tab chosen): the error ("Can't load this: …") over
  the rows last loaded, or, for a source the router hasn't got (a rows
  adapter's `Unavailable`), a muted "Not shown: …" in place of the rows,
  its other blocks not drawn. The other blocks draw the rows last loaded,
  or with none "Not loaded: see above." (each client draws its blocks in
  one column, so the first is above them).
- **Choices from a source**: a field's `choicesFrom` takes `suffix` (1 to
  16 of letters, digits, `_ . + -`: only values ending in it, with it cut:
  `duckdns.org.json`) and `typed` (select only): while the source gives no
  choices (not loaded, failed, not allowed, empty) the select is a text
  field and its own `choices` aren't offered (`Field.typed`). An input
  takes `choicesFrom` (`source`, `value`, `label`, `suffix`): its own
  choices first, then the source's rows, at most 64, plain lines only. The
  source has rows and takes no input. A call taking the input goes only to
  `ID-sewr` (else a fault), so rpcd's grant is one method, not an exec
  pattern with a wildcard; a chart's `span` can't take it. The input's
  source loads with the page; a choice the source drops gives way to the
  input's first.
- **Checks across fields**: a form section's `"checks"` (at most 8): `{
  "at", "left", "op", "right", "units"?, "when"?, "level"?, "message" }`.
  `op`: `>=`, `>`, `<=`, `<`, `==`, `!=`. `level`: `error` (default: Save
  refuses the row) or `hint` (said only). An operand is `{ "option",
  "unit"?, "empty"? }` (a number field's value; `unit` a select of fixed
  choices, each one of the check's `units`: `{ NAME: seconds }`; `empty`:
  what an unset option stands for, else the field's `default`) or `{
  "value", "unit"? }`; at least one option. It's evaluated on the row as
  edited, only for a row that changes, and skipped while `at` is hidden,
  `when` (a `depends`) doesn't hold, a value isn't a number, or a unit
  isn't one the check has. An unknown `op` or `level` leaves it out.
- **Plugins** (`packages/sewr/tests/defs.sh` runs them against
  stand-ins). Names are checked before use, every program is a constant,
  NOT_FOUND where the tool fails (so a choice falls back to the input's
  own):
  - `ddns-sewr get_service { service }` → `{ service, address, running,
    updated? }` from the status directory's NAME.ip, NAME.pid (and /proc),
    NAME.update (read); `reload_service { service }` → `{ code }`,
    `dynamic_dns_lucihelper.sh -S NAME -- start` for a `service` section
    (write).
  - `vnstat2-sewr get_traffic { period, count }` → vnstat's JSON from
    `vnstat --json P N` (`f`, `h`, `d` or `m`; 1 to 50); an empty
    database (no interface added yet, a fresh install) is `{ interfaces:
    [] }`, no database directory (vnstatd never started) the same with
    `missing: "database"`: the tables' `empty` texts, not an error (read).
  - `vnstat2-sewr get_interface { interface }` → `{ interface, today_rx,
    today_tx, month_rx, month_tx }` from `vnstat --json d|m 1 -i IF`
    (read); `remove_interface { interface }` → `{ code, stderr }`, `vnstat
    --remove -i IF --force` (write). vnstat runs through rpcd's `file
    exec` (sewr.common's `exec` and `deferred`: no shell, rpcd not held
    meanwhile); a run that takes over 28 s (14 s each for
    `get_interface`'s two, so a request never passes 28 s; rpcd kills a
    run at its exec timeout, 30 s), that can't be run, or that says more than file exec
    hands back (256 KiB, else NOT_SUPPORTED; `count` stops at 50 so the
    reply fits: about 150 bytes an entry, 32 interfaces) is NOT_FOUND.
  - `nlbwmon-sewr get_periods` → `{ periods: [{ period }] }` from `nlbw -c
    list`, newest first; `get_period { period, group, order }` → nlbw's
    JSON (`-c json -g G [-o O] [-t P]`, `''` the current period) (read).
    nlbwmon not running (no instance of procd's `nlbwmon` service running,
    or no `/var/run/nlbwmon.sock`: a socket a crash left behind doesn't
    count; an nlbwmon started by hand outside procd shows as not running
    too) is no periods and no
    rows (`{ columns: [], data: [] }`), each with `missing: "daemon"`, not
    an error; the first table's `empty` says to start it.
  - `pbr-sewr get_resolvers` → `{ resolvers: [{ value, label }] }`:
    `none`, and dnsmasq's nft set or ipset by its compile options with nft
    or ipset present, AdGuard Home with ipset (read).
- Tests: `core/test/per-row.test.ts`, `core/test/plugin-packages.test.ts`
  (against the replies `defs.sh` records), `tui/test/per-row.test.tsx`.
- **Caveats**: the plugins ran only against stand-ins, not through rpcd; the
  output formats of `nlbw -c list`, `vnstat --json d|m 1 -i`, vnstat's
  "Database is empty." and "Unable to open database directory" (seen in
  the dev container, vnStat 2.13) and
  `--remove`, and that the lucihelper backgrounds the updater, aren't
  checked against real daemons.
- **Known limits**: an nlbwmon, ddns or pbr plugin's command holds rpcd
  while it runs (nlbwmon: one nlbw run per table and period, with no
  limit); vnstat2's don't (one vnstat run per traffic table or chart and
  two per row, through rpcd's `file exec`, deferred), but each request may take
  up to 28 s before the call fails (`get_interface`: 14 s for each of its
  two runs), and a traffic reply is at most 256
  KiB (`count` 1 to 50); vnstat2's ACL group still grants the four
  `vnstat --json` command lines definitions before 0.1.7 ran (file
  exec), until the next breaking release (docs/known-issues.md): its
  plugin passes no session, so needs no grant; a table row's
  button confirmed without naming its row (closed by step 8 item 4; a
  list row's, a protocol's `rowActions` and `LIST.action` rows still confirm
  without naming); a list's values follow saved
  rows, not edits; a table's values are asked again on every load of its
  source; a row button's row is asked twice when its `refresh` reloads the
  table; ddns providers come from `/usr/share/ddns/default` only (one only
  in `custom` is kept as saved, typed only while the list can't be read);
  nlbwmon's current period is also listed by its date.

## Planned: step 7, more widgets (all items built)

What the built-in pages draw in code that a definition can't say yet,
each in both clients (rule 2), for every package (rule 3). Items 1–6
extend a block or input that exists; 7 is a new block on parts already
built. With 1–3, System log, Kernel log, Processes and Connections should
be expressible as definitions, a test of rule 4 (how far it holds: Rule 4
test as built, below); each item is done when
its fixture package (`ui/core/test/fixtures/ext-schema/`) renders in both
clients and the Reference above says it.

Stays code regardless: Health (its checks and staged fixes), Firmware,
Backup, Packages, Startup, Cron, History and the config pages, which call
sewr's own objects or stage settings with rollback (rule 6, not a missing
widget).

1. **Filter and sort on `table`**: built, as the Reference says (A
   table's filter and sort): `filter`, `sort` and `least`, opt-in, the
   choice the page's (core's `PluginPageData.tableChoice`, by the table's
   place), the rows by `tableShown` (`views/plugin-page.ts`); fixture
   `ui/core/test/fixtures/tables.json`. The terminal's sort keys are `S`
   and `D`, not Processes' `s`: a page's form saves with `s` and the
   changes bar has `o`. The filter's `fields` came after step 8 item 9
   (the System log's, the owner's decision): matched in core's
   `matching`/`columnText`, so neither client changed; tests
   `core/test/tables.test.ts` (a second line's field, a name looked up,
   the checker's faults and an unknown key left out), the System log's.
2. **A value looked up from another source**: built, as the Reference
   says (A value looked up from another source): `lookup` on a `values`
   item or a table's column, a page's or a card's, the name shown with the
   value as its second line as Connections does (`views/connections.ts`),
   the value alone when there's no name. The name goes into the row in a
   field of its own (`lookedUp`, `ui/core/src/lookup.ts`), so item 1's
   filter and sort and item 3's groups take it unchanged. Format `text`
   only: a lookup on a number would sort by name, not number. The names
   come from any source of rows the definition has (its plugin's list of
   leases, peers or hosts); fixture `ui/core/test/fixtures/lookups.json`.
3. **Totals per group on `table`**: built, as the Reference says (A
   table's totals per group): `groupBy`, a choice the user toggles as
   Connections' terminal does (on at first with `grouped`), the sums
   listed (`sum`) rather than every number column (a PID or a port is a
   number too), grouping after item 1's least and filter and before its
   sort; the rows by `groupRows` (`views/plugin-page.ts`); fixture
   `ui/core/test/fixtures/tables.json` (Flows).
4. **Bars by category**: built, as the Reference says (Bars by
   category): a block of its own, `"type": "bars"`, rather than a
   `chart` mode (an older client leaves out the contribution with a block
   type it doesn't know, with a `!sewr-web (<this release)` conflict floor
   on the package; an object `x` would be a fault to it, refusing the
   definition), with
   `category`, `series` (stacked with `"shape": "parts"`), `order`
   (`value` or `source`) and `top` with the rest as Other, as `flow`'s.
   Laid out once in core (`core/src/bars.ts`, `pluginBars` in
   `views/plugin-page.ts`), drawn as the scan's channel bars: HTML bars
   on the web (`web/src/bars.tsx`, `.bar-chart` in the theme contract),
   block lines in the terminal (`tui/src/bars.tsx`); on a card too.
   Fixture `ui/core/test/fixtures/bars.json`.
5. **A text `input`**: built, as the Reference says (A text input):
   `"type": "text"` with a required named `validate`, `maxLength` (at
   most 256), `placeholder` and `default`; its calls only to `ID-sewr`
   (never `file exec`: a typed argument may be read as an option), asked
   once the text passes and has settled 500 ms (core's
   `PluginPageData.setInput`, `INPUT_SETTLE_MS`), its source saying what
   it waits for otherwise (`SourceState.waiting`); not on a card. Fixture
   `ui/core/test/fixtures/inputs.json`.
6. **A window of polls kept in the client**: built, as the Reference
   says (A window of polls kept in the client): `keep` on a `chart` or a
   tile's `trend` (the reader, not the source: its `span` is the window,
   and a `values` or `table` block on the source still sees one poll),
   only of a polled source, at most an hour; a series' `rate` (and
   `scale`) worked out in the client, per `splitBy` line, none at first,
   after a counter went back or across a gap. Rule 8 bends here by the
   owner's decision. Kept per page (core's `PollWindow`, `core/src/kept.ts`;
   `PluginPageData.kept`) and per card (`StatusCards`), dropped on
   leaving, not shared as Graphs' window is. The rows go through
   `chartSeries` as a source's do, so both clients draw them unchanged,
   with the window's gap. Fixture `ui/core/test/fixtures/kept.json`.
7. **An `upload` block**: built, as the Reference says (An upload
   block): `{ "type": "upload", "title"?, "accept"?, "note"? }` on a page
   (at most one; not on a card), its calls the plugin's four methods of
   `sewr.upload` on `ID-sewr` by their names, shown only with all four
   granted; after the last chunk `check_upload`, its notes or refusal said
   as a button's; `{ "upload": true }` only in an `actions` block's button
   on that page, to `ID-sewr`, off until the check passed (`UPLOAD_FIRST`,
   as `needs`). Limits the plugin's `max` capped at 32 MiB by the client,
   `room` the plugin's; Cancel discards; an earlier visit's or another
   session's upload said as Firmware and Packages say it. Core's
   `PageUpload` (`core/src/views/plugin-upload.ts`, `PluginPageData.upload`,
   its state `upload`), drawn by `UploadBlock` (`web/src/widgets.tsx`) and
   the terminal's lines (a typed path, `tui/src/files.ts` `uploadFile`: no
   link, read a chunk at a time). Fixture `ui/core/test/fixtures/upload.json`
   with a stand-in plugin (`core/test/upload-plugin.ts`); no package uses
   it yet and no router-side fixture plugin exists (a real one would run
   in the dev container with `packages/sewr/tests/` as sewr's uploads do).
   For files past a `textarea`'s 32 KiB (24 KiB as bytes): a vnstat or
   nlbwmon database to restore (their export is a `download` already),
   blocklists, modem firmware, openvpn and CA bundles.

### Rule 4 test as built

The four pages written as definitions, as close as the format comes:
`ui/core/test/fixtures/rule4-syslog.json`, `rule4-kernel-log.json`,
`rule4-processes.json` and `rule4-connections.json`, with stand-in
replies (`core/test/rule4.test.ts`, `tui/test/rule4.test.tsx`); no
plugin exists for them. Each passes the checker and the schema and calls
nothing of sewr's. Titles differ from the built-ins' (Syslog, Kernel
messages, Tasks, Conntrack): a package's page can't take one. It holds for
the tables (step 7's items 1–3 do what they were for); what's left is
below, each gap (a) a missing widget or option, with the smallest addition
that would close it, (b) rule 6 or 8: sewr's own object, or the plugin's
job, or (c) a difference not worth closing. These are the input to step
8, below; a gap it has closed says so (the fixtures have what closed it).

**System log**: logd's `log read { lines: 250, stream: false }`, called
directly (no plugin), every 5 s, newest first, a typed filter over the
level and the message, the least severity. The level is the reply's syslog `priority`
(facility × 8 + severity), drawn by the format `priority` as logread does
(step 8 item 5; before it, a `map` of 32 named four facilities).

- (a) No least severity: `least` compares whole values, and a severity is
  the priority's low three bits. Smallest: a format `priority`, shown as
  logread does (`daemon.info`), whose `least` compares its severity
  (`values` severities, `debug` to `emerg`). Closed by step 8 item 5: the
  fixture's `least` on `priority`, the built-in's four choices (`debug`,
  `notice`, `warn`, `err`), crit and worse under errors.
- (a) No time: logd's `time` is in milliseconds, `time` takes seconds, so
  the column is left out. Smallest: a format `time-ms`. Closed by step 8
  item 5: the fixture's Time column, `"format": "time-ms"`.
- (a) No tones (errors red, warnings yellow), here or in any table.
  Smallest: a table's `state`, as a tile's (`field`, `problem`,
  `warning`), marking the row. Closed by step 8 item 2: the fixture's
  `state` on `priority`, err and worse a problem, warn a warning, of the
  four facilities its map has: partly closed (kern, user, daemon and
  authpriv). `state` matches exact values, at most 32 per list, so err
  and worse across all 24 syslog facilities can't be written; cron.err
  (`priority: 75`) gets no tone, where the built-in (`priority & 7`,
  `core/src/log.ts`) does. Closed by step 8 item 5: a `state` on a
  priority field matches by severity name, so the fixture's
  `"problem": ["err", "crit", "alert", "emerg"], "warning": ["warn"]`
  covers every facility (cron.err a problem).
- (a) A message with a control character shows whole as "(not plain
  text)", where the built-in replaces each such character with �.
  Smallest: a format `message` drawn as the log is (`replacedLine`).
  Closed by step 8 item 5: the fixture's Message column, `"format":
  "message"`; (c) on one line, a line break a space, as the terminal's
  log, where the web's keeps the lines.
- A package plugin could reshape `log read` today (severity, seconds):
  the (a)s only spare a plugin for a base object.
- (c) `time-ms` draws the time of day for a line of the local day its
  reply came, else date and time, as the built-in did (`time` is always
  both); "3 of 250 rows" for "3 of 250 lines, newest first", and no count
  at all with no filter, where the built-in said "250 lines, newest
  first"; the first 50 rows then "Show more", where the built-in listed
  all 250; the terminal draws a table with the fields, not the newest
  lines that fit with `e`, and with no `sort` in the fixture it offers no
  `S`/`D`; the whole row in its tone, where the built-in colours the
  severity cell for a warning and severity plus message for an error.
- (a) The built-in's filter matches only the message or the facility;
  a table's filter matched the text drawn in any column, so a short
  needle, a digit ("1", "20") or ":", matched nearly every line through
  its Time. Closed by the owner's decision, a table filter's `fields`:
  the fixture's `"filter": { "placeholder": "Filter", "fields": ["msg",
  "priority"] }` matches the message and the level as drawn
  (`daemon.info`: the facility and the severity), not the time. (c) The
  level's severity text (`warn`) matches too, where the built-in matched
  the facility alone.

**Kernel log**: the plugin's `get_lines` every 10 s, the note as a `text`
block, newest first, the filter, the least severity, the seconds since
boot as the level's second line.

- (b) The built-in calls `sewr-monitor dmesg` (rule 6). `file exec
  /bin/dmesg -r` fails `readonlyExec` (`-r` is no read word or format
  option) and isn't tab-separated, and `/dev/kmsg` gives a record a read,
  not a file `file read` takes whole. `file exec /bin/dmesg` with params
  `["read"]` passes the checker; if busybox `dmesg` ignores the operand
  that gives plain lines without severity, a degraded route, unverified on
  a router. The plugin runs dmesg and hands rows: the age, the boot
  seconds, `facility.severity`, a message's continuation lines joined, and
  the severity banded (debug and info as `debug`, `notice`, `warn`, err to
  emerg as `err`): a value not among the least's `values` counts as the
  least, so a four-value `least` on the banded field matches the
  built-in's, `crit` shown under "Errors and worse". Closed by step 8
  item 5: the plugin hands dmesg's raw syslog priority (`<n>`), the
  fixture's Level is a `priority`, and its `least` and `state` go by
  severity name, as the System log's (no band).
- (a) The times are the router's clock; the built-in's are the client's
  `Date.now()` less each line's age, right before NTP on a router without
  a real-time clock. Smallest: a format `ago` (seconds since boot, or
  seconds ago, as of the poll) that the client turns into a time. Closed
  by step 8 item 3: the plugin's `ago` (its uptime less the line's boot
  seconds), `"format": "ago"`, and the built-in's note.
- (a) Tones, as the System log's. Closed by step 8 item 2: `state` on
  the banded field, `err` a problem, `warn` a warning; by item 5 on the
  priority, `err`, `crit`, `alert` and `emerg` a problem.
- (a) A message with a control character shows whole as "(not plain
  text)", where the built-in replaces each such character with �. Closed
  by step 8 item 5: the fixture's Message column, `"format": "message"`.
- (c) The whole row in its tone, where the built-in colours the severity
  cell for a warning and severity plus message for an error.

**Processes**: the plugin's `get_processes` and `get_counts` every 5 s;
the counts as `values`, the note as `text`; PID, User, State, Memory, CPU
and Command (`[name]` for a kernel thread; a second line on rpcd's and
pid 1's row says why there is no kill: "(answers sewr: not killed from
here)", "(pid 1: not killed from here)"), filtered, sorted by CPU first or by any column;
kernel threads hidden at first by a `least` on the plugin's `kind`
(`thread`, `process`: "Kernel threads: Shown | Hidden"); End (TERM) and
Kill (KILL) per row, confirmed, to the plugin's `kill { pid, start,
signal }`, shown only with its grant.

- (b) The built-in calls `sewr-monitor processes` and `kill` (rule 6);
  `/proc` isn't rows through `file`. The plugin lists them, with the
  owner, the name, the masked command line, `kind`, and refuses pid 1,
  kernel threads, rpcd and, unforced, the daemons the router runs on.
- (a) %CPU over the last interval: the built-in works it out from two
  polls in the client; in the fixture the plugin does (its last sample
  kept, or busybox top's). Decided: the client, a `rate` across polls
  (step 8 item 6). Closed by step 8 item 6: the plugin hands `ticks` and
  `cpu_total`, the CPU column is `"rate": { "of": "ticks", "per":
  "cpu_total", "scale": 100 }` by `"rateBy": ["pid", "start"]`; (c) none
  on the first poll (the built-in shows none either), and a process new
  since the poll before none (as the built-in).
- (b) End and Kill aren't offered on a row whose `{ "row": "start" }` is
  empty: the plugin leaves `start` empty on pid 1, kernel threads and
  rpcd, and can say why in the Command column's `note`. A third action,
  Force end, with its own `confirm` and `{ "row": "force_start" }`, a
  field the plugin sets only on critical rows, is the built-in's strong
  question.
- (a) A row's `confirm` doesn't name the process (a known limit of step
  6's row buttons), nor does the strong one differ by row but by button.
  Smallest: a `confirm` that says a field of the row after it. Closed by
  step 8 item 4: End's and Kill's `confirm` is `{ "text", "key", "field":
  "who" }` (the plugin's display field, name and pid), so their confirming
  buttons say "End dnsmasq (1503)" and "Kill dnsmasq (1503)", as the
  built-in's aria-label does. The strong question stays the Force end route above.
- (c) The question doesn't name the process, only its confirming button
  does ("Send TERM to this process?", where the built-in asks "Send TERM
  to dnsmasq (1503)?"); the button says name and pid.
- (a) CPU at 50 % or more (of all cores) marked: tones, as the System
  log's. Step 8 item 2: the plugin's `busy` (`1` at 50 % or more) and
  `"state": { "field": "busy", "warning": ["1"] }`. Closed by step 8 item
  6 for any definition, sewr's own too: `"state": { "field": "cpu",
  "atLeast": { "warning": 50 } }` on the rate; (c) the whole row marked,
  where the built-in colours the CPU cell.
- (c) TERM then KILL as two buttons, not one that becomes the other; a
  `percent` rounds (61 %, not 61.2%); ties as the source lists them, not
  by memory then pid; the filter matches a PID as text, not exactly, and
  not the kernel's name for it (`comm`) unless a column shows it; memory 0
  shows "0 B", not "–";
  kernel threads a select, and "2 of 3 rows", not a checkbox and `T`; the
  counts a call apart from the list; kill's `pid` sent as an int by its
  call's `"types": { "pid": "int" }` (What a plugin receives), `start` as
  text.

**Connections**: the plugin's `get_connections` and `get_counts` every
20 s, names from the leases (the fixture: `luci-rpc getDHCPLeases`, optional, every 20 s); the counts as
`values`, the note as `text`; where traffic goes (`flow`, by service and
by uplink); per host (a second table on the source, grouped at first,
sent, received and total summed, the count, most traffic first, 25 then
"show more"); the list: protocol with IPv6 its second line, From and To
named from the leases, the port, the port forward's LAN host named, the
state, sent and received; filtered, sorted, 300 then "show more".

- (b) The built-in calls `sewr-monitor conntrack` (rule 6).
  `/proc/net/nf_conntrack` is a file, but not rows (`key=value` words),
  and reading it is the plugin's: it hands rows with the service by port,
  the uplink (the interface a masqueraded address is of), `unreplied` as a
  state, the bytes both ways and their total.
- (a) Where traffic goes is bytes since each connection began, not a
  second since the poll before. Smallest: a `flow`'s `rate`, by a key
  field across polls, as a kept chart's series; or the plugin keeps the
  table before (decided: the client, step 8 item 6). Closed by step 8
  item 6: the flow's `"rate": { "of": "bytes", "fromZero": true }` in
  `bytes-rate` (bytes a second, "1.20 MiB/s", as the built-in's) by
  `"rateBy": ["proto", "src", "sport", "dst", "dport"]`; a connection new
  since the poll before counts all it carried (`fromZero`), as the
  built-in's.
- (a) The flows' hosts are addresses: a `lookup` names only a `values`
  item or a table's column. Smallest: `lookup` on a flow's column (or the
  plugin names them, reading the leases too). Closed by step 8 item 7: the
  flow's Host and Destination columns look names up from the leases
  source, the name alone as the built-in's, folded by name.
- (a)/(b) No Protocol or State select in the table: `least` orders
  values, it doesn't pick one. Today an `input` whose choice goes as a
  param to the polled `get_connections` does it (as speedtest's `range`),
  the plugin filtering, so for all three blocks; the table's own: a
  `pick`, `[{ "field", "label" }]`, a select of the values the rows have,
  "All" first.
- (b) The names are the plugin's: it reads the leases (dnsmasq's file,
  odhcpd's `dhcp ipv4leases`), as for flows. `luci-rpc getDHCPLeases`
  (rpcd-mod-luci, only where LuCI is installed: rule 8) is in the
  fixture as a stand-in for that; a lookup takes one source, and the file
  is space-separated, not `tsv`. Without it the addresses show as they
  are.
- (a) Packages' columns on the list (`connections.column`, a public
  slot) can't be had: replacing the built-in by a definition would take
  them from the packages that use it. Smallest: a column slot on a
  definition's table. Closed by step 8 item 8: sewr's own definition's
  table names the slot it carries (`"slot": { "name":
  "connections.column", "keys": { "source": "src", "destination": "dst"
  } }`), and the packages' columns draw there as on the list.
- (c) A filter per table, not one for the page (the input route above
  filters the source, so all three); per host a second table
  whose grouping can be turned off; the source port left out and the LAN
  host a column of its own (a found name takes the value's line, and a
  `sub` of its own would replace it); sent and received as two columns;
  the tracked count as values, not a sentence; "show more" for "narrow
  the filter"; the terminal's blocks on one page for `H`, `F` and `v`;
  per host, ties as the source lists them, not by connection count;
  cells cut at 1024 characters (`MAX.cell`); a state with "(no reply)" one
  `unreplied` state, losing e.g. `syn sent`. `lookupMap` takes the first
  row of a key, and the built-in's lease names keep the last (odhcpd over
  dnsmasq): item 9's leases source must order its rows, or hand one row per
  address, so the name it means comes first.

## Planned: step 8, the four built-in pages as definitions

Decided by the owner (2026-11-26), from the Rule 4 test above: System log,
Kernel log, Processes and Connections are replaced by definitions sewr
ships itself, so the format carries what they need. That is the (a) gaps
above, closed in both clients (rule 2) for every package (rule 3), and
two rule changes. Each widget item is done when a fixture renders it in
both clients, the Reference says it and the schema checks it; item 9
when the four code pages are gone.

Decided with it:

- **Rates in tables: the client works them out**, as the built-ins do
  today (`core/src/processes.ts` `parseProcesses`, `views/connections.ts`
  `connectionFlows`), not the plugin. A plugin stays one call, one reply:
  one that kept the poll before would share it among viewers (two polling
  every 20 s give it 10 s intervals) and keep state in `/tmp` or a daemon.
  Rule 8's bend widens from a chart's and a tile's `rate` to a table's
  column and a flow's value (item 6); rule 8 is reworded with it (done).
- **A definition reads logd's `log read` itself**: logd is the base
  system (rule 8), and the formats it needs (item 5) are syslog's and
  milliseconds', general to any package that shows log lines, not one
  package's. A plugin would only rename fields.
- **Built-ins may call sewr's own objects** (item 1).

Not planned: a table's `pick` (a select of the values present). An
`input` whose choice goes to the polled source does it today (Rule 4 test,
Connections), for every block on it.

1. **Built-in definitions and rule 6**: built, as rule 6 says. sewr's
   own definitions are TypeScript objects of a definition's JSON shape in
   core (`core/src/built-in-defs.ts`, `BUILT_IN_DEFINITIONS`, each with
   the built-in page's path it is; item 9 adds them: System log, Kernel log, Processes and Connections), checked by
   `checkBuiltIns` with `checkDefinition(file, json, { builtIn: true })`;
   `checkExtensions` never passes it, so the same JSON from `ext.d` is
   refused. The exemption is `BUILT_IN_CALLS` (`plugin-page.ts`):
   `sewr-monitor`'s `dmesg`, `processes` and `conntrack` from a source or
   a button, `kill` from a button, a row's values (`{ "row" }`) as their
   params (kill's pid an int by its call's `types`, start a string, as
   rpcd takes them: What a plugin receives); nothing else of sewr's, and no `ID-sewr`
   object, upload block, guard, sub or page it opens (that address and
   object are a package's); a panel's, a parent's, the address, the upload
   or a typed input are refused as "a built-in's call takes only a row's
   values". Its id begins `sewr-` (`BUILT_IN_PREFIX`, `ext.ts`), and the
   checker refuses a package's id beginning `sewr` (its `ID-sewr` group
   couldn't anyway: rule 6), so no package's page takes a built-in's id. A
   definition that doesn't pass, or whose page is left out, is sewr's
   fault: `checkBuiltIns` throws. Its page takes the built-in page's path
   and group, its title must be the page's, and `withBuiltIns` puts it on
   the page's entry in the catalogue (`definition`), so the navigation
   keeps the place, the title and the needs (the code page's access); its
   calls for the sign-in to ask are `builtInChecks`. A package's page with
   a built-in title is still left out (the clash rule, unchanged). The
   shells take it since item 9's System log (below), the checker kept out
   of the web's main bundle. Test
   `core/test/built-in-defs.test.ts`, with the rule 4 kernel log fixture
   calling `sewr-monitor dmesg` and a processes page with a kill button.

   **Adapters.** The exempted reads don't hand rows: `dmesg` gives
   `{ text, uptime }`, `conntrack` `{ text, count, limit, max }`,
   `processes` the stat fields and a `users` list. Rather than change the
   plugin (a router release and a floor bump, and the code pages and
   Health read them as they are), a built-in carries code a definition
   can't have (rule 4), beside its JSON by key in its
   `BUILT_IN_DEFINITIONS` entry: `rows`, by source id, a `RowsAdapter`
   (`(reply) => Row[]`, string values as a parse's) in place of the
   source's `parse`. `checkBuiltIns` sets them on copies of the page's
   sources; `replyRows` applies a source's wherever a reply becomes rows
   (`sourceReply`, a log's job, a computed field), holding them to what a
   parse gives (`MAX.rows`, `MAX.cell`). Core's parsers do the reading:
   `dmesgRows` (`parseDmesg`: ago, boot, level, severity, the raw
   priority, msg), `processRows` (`parseProcesses`, without %CPU, item 6's
   rate) and `conntrackRows` (`parseConntrack`), each saying a busy or
   failed reply as the code page does. A second hook, `params` (a
   `ParamsAdapter` typing a button's params once the values were in),
   sent kill's `pid` as a number and `start` as a string until a call's
   `types` could say it (What a plugin receives): removed, nothing uses it.
   `rows` isn't a key of the JSON, which stays checkable as it is (a source's
   `rows` is an unknown key, so the page is left out), and
   `checkExtensions` gives a package's none.
2. **A table row's state**: built, as the Reference says (A table row's
   state): `"state": { "field", "problem"?, "warning"?, "ok"? }` on a
   `table`, a page's or a card's, a tile's without its `map` (a row says
   no text of its state). One checker for both (`stateDef` in
   `plugin-page.ts`, the table's `RowStateDef`) and one matcher
   (`severityOf`, which `pluginTile` now uses; `rowSeverity` a row's):
   lists of values as a tile's, not a single value, and no threshold, as
   a tile has none. The web: `tr[data-state]` `bad` or `warn` (states
   the theme contract has; base.css colours the row `--danger` or
   `--warning`, the whole row, where the built-in log colours the
   severity cell for a warning and severity plus message for an error) and a screen reader's "Problem:" or
   "Warning:" in the first cell (`web/src/blocks.tsx`, a page's table and
   a card's alike). The terminal: the row's cells red or yellow, and `✗`
   or `!` before the first cell (`stateMark`, `tui/src/table.tsx`), as
   Health marks a finding, on a page's table (`plugin-page.tsx`) and a
   card's (`overview-cards.tsx`). Grouped, a group's row is marked by the
   value its rows share where the field is a column's. A protocol's
   status table (`interfaces.proto`'s `status.blocks`) has no `state`:
   none of the four pages needs it. Fixtures: `rule4-syslog.json`
   (`priority`), `rule4-kernel-log.json` (`priority`) and
   `rule4-processes.json` (`busy`); tests `core/test/tables.test.ts`,
   `rule4.test.ts`, `tui/test/rule4.test.tsx` and
   `overview-cards.test.tsx`.

   **Processes' CPU mark**: settled by item 6, a threshold. %CPU is a
   column's rate, which goes into the row in its own field (`cpu`), and a
   row's `state` takes `"atLeast": { "warning": 50 }` in place of its
   lists, so `"state": { "field": "cpu", "atLeast": { "warning": 50 } }`
   marks the row at 50 % or more of all cores, for sewr's own definition
   and a package's alike; no adapter keeps a poll, and the plugin hands no
   `busy`. (Before item 6 the fixture had the plugin's `busy`, `1` at 50 %
   or more, matched as a value.)
3. **A format `ago`**: built, as the Reference says (An age, `ago`).
   The input is seconds ago, one field: self-contained, where boot
   seconds would need a second field (the uptime) named beside it, and a
   plugin or adapter works out `uptime - boot` itself. Drawn as
   `kmsg.ts` does, the reply's arrival less the age, in `time`'s text
   (`formatValue(v, 'ago', map, at)`, `agoTime`). The arrival is the
   row's: `replyRows(s, reply, at = Date.now())` stamps each row it makes
   (a reply becomes rows as it arrives: a page's load, a log's job, a
   card's or a list column's source, a row's value), held in a WeakMap
   apart from the row's values (`replyAt`, `stampReply`,
   `format-value.ts`), so a source's `then` key, `where` and calls see the
   row as it came; a copy keeps it (`sameReply`: `lookedUp`'s row with a
   name found, `groupRows`' group, from its first row, all of one reply).
   `cellText` passes it, so both clients draw it with no code of their
   own; a tile's value too. Kept windows hold a poll's rows as they came,
   stamps with them, but only charts and a tile's trend keep one, and
   those refuse `ago` (`rowlessFormat`, as do a flow and a protocol's
   status, whose values aren't a row's as its reply came: the status is
   made with the interfaces' state, never through `replyRows`); the
   schema says it (`rowlessFormat`, the `statusItem` def a status's, a tile with
   a `trend`). Keys: a row's age grows every poll, so the table's row keys
   (`rowKeys`, the web's elements), a source's key (its `then`) and a
   card's or a column's unchanged check take an `ago` field (those any
   block on the source draws as one: `agoFields`, collected once per
   source) by its time shown, the reply's less the age to the second
   (`keyedRows`, `agoKey`); so the same lines a poll on key the same, and a
   changed time doesn't. A card's or column's reply as before with a later
   time shown is changed, and takes the new rows and their stamp. The clock
   is the page's (`opts.now`, as `PluginPageData`'s, and `SlotSources`'s),
   else the client's. A reply is stamped when its whole batch returns, so
   an `ago` source batched with slow calls is late by their delay (not
   verified on a router; the Kernel log polls alone, so isn't affected). Sorted by its time (`agoTime`, newest first at first: as a
   `time`), not by the seconds; the filter matches the text drawn. The
   Kernel log: `dmesgRows` hands `ago` (the uptime less `boot`, 0 for a
   line without one or no uptime, as the code page showed the reply's
   time) and `boot`, no `time`; the rule 4 fixture's column is `ago`
   and its note the built-in's. Tests `core/test/ago.test.ts` (a given
   reply time: the time right, the same row the same text ten minutes on,
   sort, filter, lookups, groups, a tile, a huge age as it is, row and
   source keys by the time shown), `core/test/rule4.test.ts` (the Kernel
   log's times on redraws, with an injected page clock, and the next poll's
   own: the only test of the next poll), `tui/test/rule4.test.tsx` (the
   times unchanged after the table is worked out again, by the least
   severity chosen: a redraw only), `status-cards.test.ts` (a card's
   reply as before with a later time shown takes the new rows),
   `built-in-defs.test.ts` (`dmesgRows`' ages against `parseDmesg`'s times)
   and the schema's parity cases.
4. **A confirmation that names the row**: built, as the Reference says
   (A confirmation that names the row): `"confirm": { "text", "key",
   "field" }` on a table row's button, its confirming button the label and
   the row's value ("End dropbear"); the question is `text` as written.
   - **Shape**: the existing `confirm` (a text, or `{ text, key }`)
     extended with `field`, not a placeholder in the text: no templating
     language to check or escape, no value spliced into the text, and a
     translation of `text` never has to keep a placeholder. The
     composition is fixed, label then value, as the built-in Processes'
     ("End dnsmasq", `killQuestion`'s `label`); a button's label is an
     imperative, so that holds in most languages better than a value
     spliced into a question. The plain `confirm` is unchanged.
   - **Where**: a page's `table` row's buttons only (core's
     `rowButtonsView`, which both clients' row buttons draw: the web's
     `PerRowButtons`, the terminal's `perRow`; one code, as a table's
     columns are there to draw the value by). A card's table has no row
     buttons. A list's row (a form's type section), a protocol's
     `rowActions` and `LIST.action` leave it out as unknown: none of the
     four pages needs them, their buttons are drawn by other code (the
     panels', `RowButtons`), and a list row has saved options, not columns
     to draw a value by. A button whose call takes no `{ "row" }` has no
     row: a fault where an `actions` block, a download or a file block
     uses it (`checkPage`, not `checkAction`, which doesn't know where the
     button is used: a protocol's child button taking only `{ "parent" }`,
     a fill button, a `LIST.action` `open` button and `page.action`'s are
     left out, not refused). A form field's `generate` is left out too:
     it has no confirm of any kind (`pageKeys`), so none that names a
     row.
   - **Formatted, not raw**: as the table draws the field
     (`confirmValue`: `cellText` of the first column of the field, without
     its `sub` and `empty`), else as a `text` cell: the name the user sees
     on the row (a name looked up for an address, a `map`'s label, an
     `ago`'s time), not a value they may not recognise. Through the
     cells' checks (`shownLine`), cut to `CONFIRM_VALUE_MAX` (48)
     graphemes (`Intl.Segmenter`, as the terminal's glyphs: a letter with its
     accents, an emoji sequence, one) with "…"; empty, spaces, missing or
     not one plain line: the plain label.
   - **Older clients** leave out the pages using it, not refuse the
     definition: `key` is required, so an older `text()` takes the object
     as `{ text, key }` and `field` is an unknown key (versioning rule 7).
     Without a required `key` it would find `key` missing and refuse the
     whole definition, and the terminal client would lose all of the
     package's pages. A sibling key (`confirmField`) would be left out
     everywhere, but splits one question over two keys. The floor a
     package sets is as for any new key (docs/versioning.md).
   - Fixture: `rule4-processes.json`'s End and Kill, by the plugin's
     `who`, a display field (name and pid: "dnsmasq (1503)", as the
     built-in's `aria-label`), as a name alone doesn't tell apart the
     several dropbear, sh or udhcpc. Tests `core/test/per-row.test.ts` (the
     checker; the value by a column's format, map and lookup, as text,
     the fallbacks, the cut), `core/test/rule4.test.ts`,
     `tui/test/rule4.test.tsx` (`y` says "End dnsmasq (1503)") and the schema's
     parity cases. The strong confirmation for critical processes stays
     the Force end route (Rule 4 test, Processes).
5. **Log formats**: built, as the Reference says (Log formats): three
   formats, `time-ms`, `priority` and `message`, general to any package
   (syslog's, milliseconds', any text).
   - **`time-ms`**: `time`'s drawing of `n / 1000` (one too big for a
     date as it is), in `NUMERIC` so it sorts as a time; since item 9's
     System log, a time on the local day of its row's reply (`replyAt`)
     as the time of day (`toLocaleTimeString`), as the built-in log did.
     `time` stays date and time always (vnstat's midnights would read
     "12:00:00 AM"). Format lists:
     `rowlessFormat` (and the schema's) refuses only `ago`, so a chart, a
     kept window, a flow, a tile's trend and a protocol's status take
     `time-ms` as they take `time`; `BAR_FORMATS` (amounts) refuses both.
   - **`priority`**: core's `syslog.ts` (the built-in log's `SEVERITIES`
     and `facilityName`, moved out of `log.ts`, which re-exports them, so
     the format and the built-in name alike): `priorityText`, a whole
     number 0 to 1023 (LOG_FACMASK's 128 facilities, 0 to 127) as
     `facility.severity`, else as it is. Names as logread prints them
     (`getcodetext` takes musl's first: `warn`, `err`), so what's drawn,
     a least's values and a state's lists are one vocabulary, the
     built-in's; facility 24 is `mark` (glibc's and musl's facilitynames);
     12 to 15 and past 24, which have no name, as the number, as the
     built-in does. No `map` needed.
     - A priority field is one a table's column, or a column's `sub`,
       draws as `priority` (`priorityField`); the checker marks the
       table's `least` and `state` on it (`priority: true`, not a JSON key).
     - **Checker**: a least's values on it must be severity names, least
       severe first (strictly, so each once), any subset; a state's
       `problem`, `warning` and `ok` severity names. Anything else is a
       fault (the definition refused, not left out: syslog's severities
       never grow, so no newer name an older client could leave out). The
       schema can't relate a least's field to a column's format, so it's
       in `x-checker-only`; the schema's descriptions say it.
     - **Least**: by `severityRank` (debug 0 to emerg 7) in `matching`: a
       row shows when its severity is at least the chosen one's, so a
       severity between two values counts as the lesser; below the first,
       or not a priority, as the first (shown only there), as any least's.
     - **State**: `severityOf` matches the row's severity name, not the
       value, so a list covers every facility (cron.err a problem);
       a value that isn't a priority is in none. A group's row as before.
       A tile's `state` isn't changed (no first user; it matches values as
       they came).
     - **Sort** by severity, most severe first at first ("most severe
       first" in the sort's words), the facility not compared; the filter
       matches the text drawn.
   - **`message`**: `messageLine`, `replacedLine` on one line.
     - **Characters**: `replacedLine`'s, so the built-in's: everything in
       `BAD_TEXT` (C0 but tab and line feed, DEL, C1; ALM, ZWSP, LRM, RLM;
       the embeddings and overrides; U+2028 and U+2029; word joiner, the
       invisible operators and the isolates; BOM) each a �, ZWJ and ZWNJ
       kept, as `shownLine` keeps them. `BAD_TEXT` has U+2028 and U+2029
       too, so a `text` value holding one shows "(not plain text)"
       (nothing in a definition or a reply relied on them), and a message
       turns each into � (not a line break: the two clients agree).
       Beyond `BAD_TEXT`, `replacedLine` also replaces the clearly
       invisible characters a log line never needs, each a �: the Hangul
       fillers (U+115F, U+1160, U+3164, U+FFA0), U+180E, U+206A to U+206F,
       U+FFF9 to U+FFFB, soft hyphen and U+034F; and a lone surrogate (a
       cut at 1024 can split a pair, as can the reply). Variation
       selectors, tags, ZWJ and ZWNJ stay, which emoji need. Nothing more
       is claimed: a message lets through exactly the characters `text`
       does, bar these. Bidi marks are replaced, not kept: they're what lets a
       value read other than it is, which the safe-text rules exist to
       stop; a message keeps its other text where a name is refused whole.
     - **Lines**: one; each line break a space after the replacement (a
       CRLF's CR a �), as the terminal's built-in log (which now calls
       `messageLine`). A
       table cell is one line in both clients (the terminal's table, the
       web's stacked label: value), so the web's log keeping the lines is
       a (c) difference.
     - `cellText` (so tables, values, cards, a `LIST.column`) draws it
       whatever came, where it says "(not plain text)" for any other
       format; a protocol's status takes the string as it came for it, a list
       joined, drawn and cut to 1024 as a cell has it
       (`valueFor`, `views/interfaces.ts`). A row button's confirm naming
       the field still takes only a plain value (its value checked as it
       came, then drawn). A tab stays, as in any cell.
   - **Clients**: nothing of their own: both draw `cellText`, `rowSeverity`
     and the least's choices from core.
   - **Older clients** don't know the format, so `oneOf` leaves the
     contribution out (the page, card or column), saying the format, and
     shows the rest (versioning rule 7); its `least` and `state` are then
     never matched as plain values. A package using one conflicts with
     older sewr-web, as for any new format (docs/versioning.md, unchanged).
   - Fixtures: `rule4-syslog.json` without its facility `map`: Time
     (`time-ms`), Level (`priority`), Message (`message`), the least of
     the built-in's four and `state` by severity; `rule4-kernel-log.json`
     the same, on the plugin's raw `priority` (no band), Message
     `message`. Tests
     `core/test/log-formats.test.ts` (each format's drawing and its
     fallbacks, the characters against literal text and the built-in's
     path, least, state, sort, filter, groups, a protocol's status), `core/test/rule4.test.ts`,
     `tui/test/rule4.test.tsx` (times, cron.err marked, � and the space,
     errors and worse chosen) and the schema's parity cases.
6. **Rates across polls**: built, as the Reference says (Rates across
   polls): a table column's `"rate": { "of", "per"?, "scale"?,
   "fromZero"? }` and a flow's (its `value` the field the rate goes in),
   rows matched by the block's `"rateBy": [field, …]` (1 to 8). Core's
   `parseProcesses` and `connectionFlows` logic made general
   (`core/src/rates.ts`, `ratedRows`, `rateBetween`, `keptRates`).
   - **Shape**: the rate is an object naming its counter, not `"rate":
     true` on the counter's own column as a chart's series has it, because
     the rate goes into the row in a field of its own (the column's
     `field`): the sort, the filter, a state, a group's sum and the
     values and buttons per row take it as any value, and a column of the
     raw counter (Sent beside a rate of it) keeps its own. `rateBy` is the
     block's, as a chart's `splitBy` is: one key for all its rates.
   - **%CPU** is `per`: `of`'s growth over another counter's growth of the
     same row, at most 1, times `scale` (`{ "of": "ticks", "per":
     "cpu_total", "scale": 100 }`), as `parseProcesses` works it out
     (Δticks / ΔcpuTotal × 100, capped at 100), not per second, and none
     for a process new since, as there. So `processRows` hands `ticks` and
     `cpu_total` (the CPUs' total, read with them, on every row) and keeps
     nothing: no adapter state.
   - **New connections**: `fromZero` (opt-in, per second only) counts a
     row whose key the poll before hadn't at all from 0, as
     `connectionFlows` does (`grew = bytes(c)` with none before), so a
     short connection between two 20 s polls shows. Only with a poll
     before of the same call, and not for a key two rows had there. Not
     with `per`: a part's whole before (the CPUs' ticks at the poll
     before) isn't the new row's to read, so that would need a field
     across rows; %CPU keeps `parseProcesses`' rule.
   - **Per second** over the two polls' times, each halfway between its
     request going out and its reply coming back on the page's clock
     (`opts.now`, else `Date.now()`): a source's call in a batch is read
     somewhere in it, so the middle is off by at most half the other
     calls' time, where the reply's arrival (item 3's stamp, every reply
     of a batch stamped when the whole came) was late by all of it. The
     first load and a page shown again batch every source, a poll is one
     source alone, so a rate across the two was up to 2× off. The time is
     the poll's, kept with it in `#polls` (`Polled.at`), not a row's: an
     `ago` keeps item 3's arrival stamp (`replyAt`), which item 3 settled
     (a time shown as when the reply came, the same across the page's
     sources). A test's clock gives the interval. A chart's kept window
     keeps its own monotonic clock; a rate takes the page's, as an `ago`
     does, so a step of the wall clock between two polls gives one wrong
     rate forward (too low) and none back (no time between them). After a
     hide or an outage the two polls are that far apart, the rate the
     average over the gap. Connections: `conntrackRows` hands `bytes`
     (both ways, as `connectionFlows` adds them), the flow's `rate` of it,
     `fromZero`, in `bytes-rate`.
   - **`bytes-rate`**: a format drawing bytes a second as the built-in's
     `formatRate` does ("1.20 MiB/s"), allowed where `bps` is (a value, a
     number sort, a group's sum, bars, a rate). `bytes` is refused as a
     rate's format unless the rate has `per` (a ratio, not per second):
     without it, it would draw a per-second value with no "/s".
   - **None** for a row new since the poll before (unless `fromZero`), two
     rows of one key in either poll, a counter that went back or isn't a
     number, no time between the polls, a `per` that didn't grow; the
     field is left out of the row (a source's own value of it too), so it
     draws `–` and sorts last.
   - **Where the poll before is kept**: per page, per source
     (`PluginPageData`'s `#polls`, only for a source a table or a flow with
     `rateBy` reads): the call (as `PollWindow` keys a kept window), the
     poll the rates are of and the poll before it when it was of the same
     call, each its rows and time. Another call (an input changed, a text
     settled) starts over, so no rate is across two queries; a failed load
     keeps it; leaving drops it (the page's data goes).
   - **Off-cycle loads** (End's and Kill's `refresh`, a `then`, the
     terminal's `r`): a load under half the source's `poll` after the poll
     kept is held apart (`soon`), the poll kept as it was, so the next
     poll is rated against it, never across a third of a second. Its rows
     show the kept poll's rates by key (`keptRates`; a row new since none,
     a `fromZero` row too: it has none until the next on-cycle poll, which
     counts it from 0 over the whole interval since the poll kept), so a
     %CPU doesn't blank or flicker after End. A load at an earlier
     time than the poll kept (the clock gone back) moves on, with no rate.
   - **Drawn**: the rates are worked out per block when drawn
     (`PluginPageData.rated`, cached by the source's rows, so the same rows
     give the same list and `lookedUp`'s cache holds): `looked` does it for
     a table (so `tableOf` and the web's `TableView` take it unchanged, and
     a row's values per row), and both clients passed a flow's rows through
     `rated` (`FlowBlock`, the terminal's flow lines); since item 7 they
     pass them through `looked`, which rates first. Rows not the
     source's as last loaded have none. `ratedSince(list)` says whether a
     list `rated` gave had a poll before, so `pluginFlow`'s `empty` is
     "Shown from the next poll: a rate takes two." only before one, and
     "No row has a rate since the poll before." after (a counter that never
     parses, conntrack's accounting off, used to say "the next poll"
     forever). Not on a card (left out): no first user, and the
     Overview's `SlotSources` skip a reply as before, which a rate
     couldn't.
   - **The table**: sort by value (a rate's format is a number's), filter
     by the text drawn, `groupBy.sum` adds the rows' rates (none if none
     has one), a rate's field never `where`, `latestBy`, a `least`'s or
     `groupBy`'s field or a state's lists (a fault: it's never one value as
     it came); a `lookup` takes text, so not a rate. `rowKeys` keys a
     table with rates by its `rateBy` (`keyOf`, the rates' key) where no
     call per row binds it, so a row keeps its element as its counters
     grow.
   - **The CPU state** (item 2's open note): a row state's `atLeast`, a
     threshold of numbers in place of the lists (Reference, A table row's
     state), on a page's table and a card's; not a tile's (no first user),
     nor on a field drawn as a priority. The smallest that works for
     packages too: a derived field would need a second rule to make it,
     and the adapter keeping the poll before would be sewr's alone.
   - **Older clients** leave out the page with `rate`, `rateBy`,
     `fromZero`, `atLeast` or the format `bytes-rate` (unknown keys of a
     column, a table or flow, a state; an unknown format), not the
     definition (versioning rule 7); no new floor rule
     (docs/versioning.md, unchanged).
   - Fixtures: `rule4-processes.json` (CPU `rate` of `ticks` per
     `cpu_total`, `rateBy` pid and start, the state `atLeast` 50),
     `rule4-connections.json` (the flow bytes a second in `bytes-rate`,
     `fromZero`, `rateBy` the tuple). Tests `core/test/rates.test.ts` (the
     rows: first poll, a reset, a new row, `fromZero`, a reused pid, two of
     one key, per, scale, `keptRates`; a page with an injected clock whose
     counters grow with it: the next poll's rates, sort, filter, state,
     groups, the flow; an input change; a batched poll and one alone, each
     call taking the clock's time; off-cycle loads and a clock gone back;
     the flow's two empty texts; a failed load; the checker, a card, a
     tile), `core/test/rule4.test.ts` and `tui/test/rule4.test.tsx` (CPU
     none, then by two polls a poll apart, the busy row marked; the flow
     from the second poll, a new connection all it carried, drawn in B/s),
     `built-in-defs.test.ts` (`processRows`' rate against
     `parseProcesses`' %CPU) and the schema's parity cases.
7. **A lookup on a flow's column**: built, as the Reference says (A value
   looked up from another source): a flow view's column takes `lookup`,
   so the flows' hosts show names.
   - **Shape**: the table's, `{ "source", "key", "value", "type"? }`,
     checked by the same `lookup` (a source of rows taking no row's or
     form's value; a path step is text, so as a column of format text) and
     matched by the same `lookupMap` (`"type": "mac"` without case; empty,
     not one plain line or `*` skipped; the first row of a key wins). One
     fault of its own: not on the column of the flow's rate field (a
     lookup is of text). The lookup's source loads with the page
     (`pageUses`), with no `poll` asked of it, as a table's.
   - **Drawn**: the name alone, in place of the value, as the built-in's
     `connectionFlows` (`host(a) = names.get(a) ?? a`); a flow's label is
     one line with no second, and a node may stand for several values, so
     no address beside it. None found (not in the source, the source not
     loaded, failed or not the session's): the value as it is.
   - **Folding and one name**: the path holds the name before
     `flowLayout` folds, so each column's top and Other are by name, and
     two addresses of one name are one node, their rates added, as the
     built-in's (which groups by name the same way).
   - **Rows**: `PluginPageData.looked` takes a flow (`LookingBlock`), its
     rows rated first (`rated`), then named (`lookedUp`, over
     `lookingItems`' columns of every view, one list per block); both
     clients pass a flow's rows through it (`FlowBlock`, the terminal's
     flow lines) where they passed `rated`. A copy the names make keeps
     `ratedSince` (`sameSince`, `rates.ts`), so the flow's empty text is
     as before. The lookup's source reloading changes only the names: the
     rated rows are the flow's source's (cached by them), and `#polls` is
     the flow's source's alone, so the rates and the poll before stay.
     `ago` and the shown-time keys are untouched (a flow takes no `ago`;
     a copy keeps its reply's stamp).
   - **Older clients** leave out the page with it: `lookup` is an unknown
     key of a flow's column (versioning rule 7); no new floor rule.
   - Fixture: `rule4-connections.json`'s flow names Host (both views) and
     Destination from the leases source the tables use. Tests
     `core/test/flow-lookups.test.ts` (the name in place of the address,
     two of one name one node, the top kept by name, by MAC, the source
     failed then reloaded and renamed with the rates and poll kept, the
     empty text, the checker), `core/test/rule4.test.ts` (named, and the
     addresses without luci-rpc or its access), `tui/test/rule4.test.tsx`
     and the schema's parity cases.
8. **Packages' columns on a definition's table**: built, as the
   Reference says (A list's column slot): a `table` of sewr's own names
   the public `LIST.column` slot it carries, `"slot": { "name":
   "connections.column", "keys": { "source": "src", "destination": "dst"
   } }`, so the packages that add columns to the built-in Connections
   list keep them once it's a definition (item 9); their rows' values
   reach those columns as they do now.
   - **Key**: an object naming the slot and, for each of the list's keys,
     the row's field holding it, not the slot's name alone: the adapter's
     rows (`conntrackRows`) hand `src` and `dst`, as the plugin and
     parseConntrack name them, and the list's keys are `source` and
     `destination`; renaming the fields in the adapter for the slot would
     tie the rows to it. Built-in only, through the `builtIn` exemption
     (`Shared.builtIn`): a package's is a fault, as a built-in's calls
     are (rule 6), since no format version will give a package's page a
     slot. The schema is unchanged (no package-facing key); a parity case
     says the package's refused.
   - **Rows match the slot's contract**: `checkBuiltIns` throws for a
     slot that isn't a list's column slot, `keys` other than exactly the
     list's (`LISTS`, `list-slot.ts`), a key's field no column of the
     table draws, two tables of a page with one or two pages with one
     slot. What a key's field holds is the adapter's, so the test holds
     `conntrackRows`' `src` and `dst` to the code page's
     (`connectionKeys(connectionRows(parseConntrack(…)))`), IPv6 too.
     A key's value is the field as the source handed it (a lookup's name
     and a rate are fields of their own: `slotRowKeys`).
   - **Placement and behaviour**: the shells take the page's slot table
     (`slottedTable`: none while it isn't shown) and core's `ListExtras`
     with `{ column: NAME }`, as a code page's list
     (`useExtras`, the same check, sources, cells and notes); the web's
     `TableView` (`slot`, after the row values, before the buttons) and the
     terminal's table lines (headings, cells and an opened row's lines) draw
     the columns, what's said under the table. Not while grouped
     (`slotColumnsOn`), not sorted or filtered by, as on the code page.
   - **`LIST.action`**: not carried. Of the four pages only Connections
     has a list slot, and `connections.action` doesn't exist (a connection
     isn't a row a call can name: its keys are `value`s); the logs and
     Processes have none. `"name"` of an action slot is a fault, so a
     later page with one (DHCP leases, Startup: Second rule 4 test as
     built) adds it with its buttons' rows.
   - **Rule 7**: nothing changes for packages: `connections.column`
     contributions are checked, keyed and drawn as before.
   - Tests `core/test/slot-columns.test.ts` (a test built-in Connections
     naming `connections.column`; a package's two columns through
     `checkExtensions` and `ListExtras`; their values in the table's rows,
     filtered, sorted, a name looked up; none grouped; the checker's
     refusals and throws; the keys against `connectionKeys`),
     `tui/test/slot-columns.test.tsx` (the column after the table's own,
     none grouped) and the schema's parity case.
9. **Replace the four pages.** One at a time, System log first (no
   plugin), then Kernel log, Processes, Connections; each its built-in
   definition (item 1), its code view and screens removed, its e2e tests
   passing against the definition. The (c) differences in the Rule 4 test
   are accepted unless the owner names one; the terminal keeps what its
   keys did where a definition's page has the same (filter, sort, "show
   more").

   **System log**: built. `SYSTEM_LOG` in `BUILT_IN_DEFINITIONS`
   (`core/src/built-in-defs.ts`), id `sewr-syslog`, is the rule 4 fixture
   (`rule4-syslog.json`) with the page's title: logd's `log read { lines:
   250, stream: false }` every 5 s, no plugin and no adapter, newest
   first, Time (`time-ms`), Level (`priority`), Message (`message`), the
   filter (the message and the level: `fields`), the code page's four
   least severities, `state` by severity.
   Its path, group and access (no needs, as the code page had) are
   `/log`'s in `PAGES`.
   - **The shells**: each checks the built-ins once a run, not per sign-in
     (nothing per router feeds in), asks their calls with the sign-in's
     page checks, and shows the page with the package pages' screen at the
     built-in path; the navigation entry, its place, title, needs, goto
     key (`gl`) and a package's `page.action` buttons above it are the
     code page's. A screen takes `builtInAnswers(page, access)`: the
     session's answers for its own calls only, with a key, so the shells
     hand it the same map while other answers come and go (a new map would
     start its data anew).
     - The web: `web/src/built-ins.tsx`, a chunk of its own (with the
       checker), runs `checkBuiltIns` when it first loads and has
       `builtInScreen(path, Screen)`. `pages.ts`'s `builtIn('/log')`
       entry loads it (retried as a page's chunk is) only when such a page
       opens; its load failing fails that page's as any page's chunk does.
       The startup's first request doesn't wait for it: it asks core's
       `BUILT_IN_ACCESS` (`page-access.ts`, in the main bundle), the
       built-ins' calls written out, which `built-in-defs.test.ts` keeps
       equal to `builtInChecks(checkBuiltIns())`; the same test holds
       every path in `BUILT_IN_DEFINITIONS` to a `builtIn(...)` entry in
       `web/src/pages.ts` (read as text: it imports preact). The main
       bundle (`index-*.js`) is 140,100 bytes, 50.65 kB gzipped (139.72
       kB before item 9: the loader). Its budget
       (`FIRST_LOAD_JS_BUDGET` in `web/vite.config.ts`) didn't catch
       that: the guard measured in `generateBundle`, before Vite's own
       post plugins fill in the preload map (`__vite__mapDeps`, the
       chunks' names) and the dynamic imports' lists, about 4.4 kB, so it
       saw 135,724 bytes for the same file, and the main bundle had been
       over the 136,000 budget since before item 9. By the owner's
       decision the guard now measures the files as written
       (`writeBundle`) and the budget is 141,000.
     - The terminal: `tui/src/pages.ts` checks them at start
       (`builtInPages`, `BUILT_IN_CHECKS`, in the shell's `checks`); the
       shell draws `PluginPageView` for a page `builtInPages` has, each
       source polled at the larger of its `poll` and `-i`
       (`builtInPolled`, as the code pages' `pollInterval`: `sewr -i 60`
       polls the System log every minute); a package's page keeps its
       own polls.
   - **Removed**: `LogLoader` and `LOG_POLL_MS` (core), the web's
     `screens/log.tsx`, the terminal's `LogView`. **Kept** for the Kernel
     log (until it's replaced) and Health: `log.ts`'s `LogEntry`, `Log`,
     `parseLog` (Health reads logd's lines with it), `atLeast`;
     `views/log.ts` (`logLines`, `logView`, `LOG_LEVELS`), the web's
     `log-view.tsx`, the terminal's `LogLines` (all but `LogEntry` and
     `parseLog` gone with the Kernel log's code page, below).
   - **(c) differences**: those listed (Rule 4 test, System log) are
     accepted. Beside them: the code page's footer (the requests' timing,
     `statsText`) isn't shown; the first 50 rows show, then "Show more",
     where the code page listed all 250; with no filter there's no count,
     where it said "250 lines, newest first"; the terminal's page is the
     table's lines from the top, with its filter field and Severity
     choice, where `e` cycled the least and the newest lines that fit were
     drawn oldest first, as logread; the definition has no `sort`, so the
     terminal offers no `S`/`D`; `r` reloads, as before. Today's lines
     show as a time of day, others as date and time, as on the code page
     (`time-ms` since this item; `time` is unchanged). The filter
     matched the Time column's text too, so a short needle ("1", "20",
     ":") matched nearly every line; closed by the owner's decision, a
     table filter's `fields` (Reference: A table's filter and sort):
     `SYSTEM_LOG`'s and the fixture's `"fields": ["msg", "priority"]`,
     the message and the level as the code page's, not the time. The
     placeholder stayed "Filter" (it never said what's matched); it is
     "message or level" since, the field's label being Filter already
     (the Kernel log's too).
   - Tests: `core/test/system-log.test.ts` (the definition is the
     fixture at the page's place, title and access; its call and params,
     the poll; newest first, levels, times, today's as a time of day; �
     and a line break as a space, joiners kept; the filter
     case-insensitive and trimmed over the level and the message, "1" and
     a line's time no longer every line; the least, the tones; none, a
     failure, the session gone, no grant), `built-in-defs.test.ts` (with `BUILT_IN_ACCESS` and the web's
     `builtIn` entries), `log-formats.test.ts` (`time-ms` today and
     another day), `core/test/recorded.test.ts` (the recorded `log read`
     through the definition), `tui/test/tui.test.tsx` (the shell asks
     `log read` at sign-in and draws the page's rows and Severity; polled
     at 5 s, or at `-i` when longer); the fixture's tests
     (`rule4.test.ts`, `tui/test/rule4.test.tsx`) cover the same JSON.
     The web's e2e (`e2e/smoke.ts`) opens every page by the navigation,
     and for `/log` waits for a table row or "No lines.", so a page with
     its title alone fails (passed against the container);
     `e2e/tui.ts` keeps System log among the live pages.

   **Kernel log**: built. `KERNEL_LOG` in `BUILT_IN_DEFINITIONS`, id
   `sewr-kernel-log`, is the rule 4 fixture (`rule4-kernel-log.json`)
   with `sewr-monitor dmesg` in place of the package's call (rule 6's
   exemption), the page's title and the filter's `fields`: the call every
   10 s, its reply read by the `dmesgRows` adapter (`rows: { lines }`:
   `parseDmesg`, as the code page read it), the note as a `text` block,
   newest first, Time (`ago`: this client's clock when the reply came
   less each line's age), Level (`priority`, the seconds since boot as
   its second line, `boot +`), Message (`message`), the filter (the
   message and the level, `"fields": ["msg", "priority"]`, as the System
   log's: not the time), the code page's four least severities, `state`
   by severity, "No lines." Its path, group and access
   (`kernelLogNeeds`: `sewr-monitor dmesg`, as the code page had, so it's
   left out of the navigation without that grant) are `/kernel-log`'s in
   `PAGES`; `BUILT_IN_ACCESS` has `sewr-monitor dmesg`, the web's page map
   `builtIn('/kernel-log')`. The shells' wiring is the System log's: the
   terminal's `-i` polls it at the larger of 10 s and `-i`
   (`builtInPolled`, as `pollInterval('kernelLog')` did), and the web
   loads it with the built-ins chunk.
   - **Removed**: `KernelLogLoader` (`kmsg.ts`), `views/log.ts` whole
     (`logLines`, `logView`, `LOG_LEVELS`, `KERNEL_LOG_NOTE`,
     `KERNEL_LOG_POLL_MS`) and `MIN_POLL_MS.kernelLog`, `log.ts`'s `Log`
     and `atLeast`; the web's `screens/kernel-log.tsx` and `log-view.tsx`
     and base.css's `.log` rules; the terminal's `log.tsx`. **Kept**:
     `parseDmesg` and `KernelLogEntry` (`dmesgRows` reads with them),
     `log.ts`'s `LogEntry` and `parseLog` (Health), `messageLine`
     (`format-value.ts`: the `message` format's), `pollInterval` (Connections, Routing).
   - **Theme contract**: `.log`, `.sev` and `data-severity` were the
     code log pages' markup alone, so they leave the contract
     (`tools/theme-contract.ts`, `api/theme.json`, the README), and the
     reference and sacred themes' rule muting `.log time, .log .sev` goes.
     Breaking for a theme that styled them (docs/versioning.md: a minor
     version of sewr-web while it's 0.x); the log pages' rows are a
     package table's now, `tr[data-state]` `bad` or `warn`.
   - **Differences from the code page**, each user-visible; those the
     Rule 4 test lists (Kernel log) are accepted, and these beside them:
     - *The seconds since boot*: a second line under the level, `boot +
       12.500001` (all its digits), where the code page had `[12.5]`
       before the level and the six-digit value as the time's tooltip on
       the web; in the terminal the second line shows only in an opened
       row (`▸`), where every line had `[12.5]`.
     - *A message's continuation lines*: on one line after a space
       (`message`), where the web's code page kept their line breaks
       (`pre-wrap`); the terminal joined them before too. A message is
       cut at 1,024 characters (a cell's most), where the code page kept
       it whole (a kernel line is rarely near it).
     - *Rows and counts*: the first 50 rows, then "Show more", where the
       code page listed every line of the 64 KiB (hundreds); no count with
       no filter or least ("120 lines, newest first" before), "3 of 120
       rows" with one; the requests' timing footer (`statsText`) is gone;
       none is "No lines.", where it said "0 lines, newest first".
     - *The filter*: the level as drawn (`kern.warn`: facility and
       severity) and the message, where the code page matched the
       facility alone, so "warn" now matches every warning's level (the
       System log's (c), accepted). The terminal has the filter field
       now, where its code page had none.
     - *Tones*: the whole row, with `✗` or `!` before it in the terminal,
       where the code page coloured the level for a warning and the level
       and message for an error (Rule 4's (c), accepted).
     - *The terminal's keys*: the page is the table's lines from the top
       (newest first) with its filter field and Severity choice, where
       `e` cycled the least and the newest lines that fit were drawn
       oldest first; no `S`/`D` (no `sort`); `r` reloads, as before. Its
       heading said the least ("Kernel log (All; e to change)").
     - *Why not*: a red alert above the last rows, where the code page
       showed a muted "Not shown: …" replacing them; a transient busy
       keeps the old lines with a red line above.
     - *The note*: its own card.
     - *A forbidden call*: "not allowed for this account", where it said
       "no permission".
     - *The web's `<time datetime>`*: gone (the time is the cell's text).
     - *Errors*: "Can't load this: the router can't read it (…)" in
       place of "Not shown: the router can't read it (…)."; the same
       reasons (the plugin's error and detail, no dmesg command, busy, a
       router without the call: "not available on this router"); the
       session gone ends it, as before.
     - *Sorting* is unchanged: the reply's order reversed (`newestFirst`),
       as the code page; a line without a boot stamp, or a reply without
       the uptime, takes the reply's time, as there.
   - Tests: `core/test/kernel-log.test.ts` (the definition is the fixture
     with the call, title and fields, at the page's place, title and
     access; the adapter, the poll and `-i`; the call; newest first, the
     levels and boot seconds; each time the reply's less its age, one
     without a stamp the reply's; � and a continuation line as a space;
     the filter over the level and the message, not the time or the boot
     seconds; the least, the tones; none, the plugin's errors, busy, a
     router without dmesg, the session gone, no grant),
     `built-in-defs.test.ts` (both paths; `BUILT_IN_ACCESS` and the web's
     `builtIn` entries), `core/test/recorded.test.ts` (the recorded
     `sewr-monitor dmesg`, which the container can't read, through the
     definition: the code page's reason), `tui/test/tui.test.tsx` (the
     shell asks `sewr-monitor dmesg` at sign-in and draws the note, the
     lines newest first and Severity; polled at 10 s, or at `-i` when
     longer), `tui/test/demo.test.tsx` (the recordings have `sewr-monitor
     dmesg`, and `--demo`'s Kernel log says the recorded reason through
     the definition). The code page's tests (`KernelLogLoader`'s,
     `logLines`'s) are gone with it; `parseDmesg`'s stay
     (`monitor.test.ts`). The web's e2e (`e2e/smoke.ts`) waits on
     `/kernel-log` for a table row, "No lines.", or the plugin's "the
     router can't read it" (the dev container's dmesg isn't allowed): the
     smoke asks `sewr-monitor dmesg` with its own session first, and if
     that is an error requires exactly the text the page would show
     (`sourceErrorText` of `dmesgRows`'s error) and lets that one string
     through, else requires a row or "No lines." and allows no error; `e2e/tui.ts` keeps Kernel log among the live
     pages; `packages/sewr/tests/monitor.sh` tests the plugin's `dmesg`
     itself, unchanged. Both e2e suites passed against the container.

   **Processes**: built. `PROCESSES` in `BUILT_IN_DEFINITIONS`, id
   `sewr-processes`, is the rule 4 fixture (`rule4-processes.json`) with
   `sewr-monitor processes` (no params: the page's polls never ask procd's
   marks, as the code page's didn't) in place of the package's two calls,
   every 5 s, read by `processRows`; the page's title; the counts from the
   rows; the filter's `fields`; `limit` 500; and the force buttons. Values
   (Processes, Kernel threads, Listed: all or first 1024), the note,
   then the table: PID, User, State, Memory (`bytes`), CPU (`percent`, a
   `rate` of `ticks` per `cpu_total`, scale 100, by `"rateBy": ["pid",
   "start"]`) and Command (rpcd's "(answers sewr: not killed from here)" and pid 1's "(pid 1: not killed from here)" its second line), by CPU
   first, the filter over `command`, `user` and `pid`, kernel threads
   hidden at first (`least` on `kind`, "Kernel threads: Shown | Hidden"),
   the row marked at 50 % or more (`atLeast`), "No processes.". Its path,
   group and access (`processesNeeds`: `sewr-monitor processes` to read,
   `kill` to write) are `/processes`' in `PAGES`; `BUILT_IN_ACCESS` has both
   (`builtInChecks` now lists each call once: the four buttons make one),
   the web's page map `builtIn('/processes')`. The terminal polls it at the
   larger of 5 s and `-i` (`builtInPolled`). The main bundle
   (`index-*.js`, as written) is 139,874 bytes, under the 141,000 budget
   (the code page's chunk gone from its preload map).
   - **The adapter** (`processRows`, with tests against `parseProcesses`)
     now hands, beside the stat fields, `ticks` and `cpu_total`: `command`
     (the command line, or `[name]` for a kernel thread, as the code page
     drew it), `note` (why there's no kill: on rpcd itself, rpcd itself and pid 1, "(answers sewr: not killed from here)" and
     "(pid 1: not killed from here)"; a kernel thread's `[name]` already
     says it), `rss` left out
     for 0 (drawn "–", as there), `who` (name and pid, what the confirms
     name), the counts on every row (`total`, `threads`, `truncated` 0 or
     1, for the values block on the same source: one call, as the code page
     counted its list), and the buttons' start: `kill_start` (the
     process's start) where the code page offered a kill, left out on pid
     1, kernel threads and rpcd itself (so End and Kill aren't offered:
     a row button whose value is empty isn't), and on what the router runs
     on (`CRITICAL_PROCESSES`, kept in `processes.ts`), which take
     `force_start` instead. `start` itself stays on every row: it is the
     rate's key with the pid, so a reused pid starts over, as in
     `parseProcesses` (an empty `start`, as the brief and the Rule 4 note
     had it, would have keyed those rows' rates by the pid alone).
   - **Kill**: End (TERM) and Kill (KILL) to `sewr-monitor kill { pid,
     start: { "row": "kill_start" }, signal }` with `"types": { "pid": "int" }`
     (pid an int, start a string, as rpcd takes them: What a plugin
     receives; first typed by a `killParams` adapter); Force end and
     Force kill the same with `force_start` and `"force": true`. Each asks
     first naming the row (`"field": "who"`: "End dnsmasq (1503)"), says
     "TERM sent." or "KILL sent." on the row, and loads the list again
     (`refresh`; item 6 keeps the rates across that load). A row gone
     with that load takes nothing said with it (see *After a kill*).
   - **The strong confirmation**: the code page asked strongly (the web's
     confirm `data-state="bad"`, the terminal's red box) and forced the kill
     for the six daemons, each with its own words. The format has no strong
     confirm, so it's the Rule 4 route: on those rows Force end and Force
     kill in place of End and Kill, their question the code page's warning
     made one text for all six ("The router depends on this process.
     Sessions using it end; procd restarts supervised daemons. If uhttpd
     doesn't come back, only SSH helps.", step 10's wording; it named what
     each daemon does), the button saying it's forced.
     The two are also asked strongly: a built-in's `strong` (action ids,
     beside `params`; `checkBuiltIns` sets `strong` on those buttons), which
     `actionQuestion` carries to both clients (the web's `ConfirmBox
     strong` in the danger style, the terminal's red box).
   - **Removed**: `ProcessLoader`, `killRisk`, `killProcess`, `Signal`,
     `KillRisk` and the critical texts (core's `processes.ts`),
     `views/processes.ts` whole (`processesView`, `processRow`,
     `killQuestion`, `ProcessKills`, `PROCESSES_POLL_MS`, the sorts and
     columns); the web's `screens/processes.tsx` and base.css's
     `.processes` and `td.cmd` rules; the terminal's `processes.tsx`.
     **Kept**: `parseProcesses`, `Process` and `ProcessList` (Health reads
     the SSH sessions with them; `processRows` too; its `prev` is the
     tests' measure of the rate), `CRITICAL_PROCESSES`.
   - **Theme contract**: unchanged. The code page's hooks (`.processes`,
     `tr[data-kernel]`, `td.cmd`) were never in it; base.css's rules for
     them go, and no theme used them.
   - **Differences from the code page**, each user-visible; those the
     Rule 4 test lists (Processes) are accepted, and these beside them.
     *Regressions*, flagged for the owner, each with the smallest fix:
     - *Kill errors* (fixed): a built-in's `outcome` (action ids, beside
       `params`: `(reply or error) => { ok, message } | undefined`,
       applied in `runRow` before `execOutcome` and in its catch after the
       session-gone check; `undefined` is as any button's) tells the four
       kill buttons' answers apart as the code page did, without naming the
       process (its row, or the table's line, does): NOT_FOUND "Already
       ended"; `changed` "Already ended, and its pid is another process's
       now"; busy "Another kill is still running: try again"; and `kernel`,
       `thread` and `critical` (a pid reused since the poll: the plugin
       checks those before `changed`) each in its own words. Any other
       refusal is as a button's. `execOutcome` itself says
       a reply's `detail` after its error when that is one plain line
       ("failed: kill: (1503) - No such process", "exec_failed: status 7"),
       for every button.
     - *The strong look* (fixed): Force end and Force kill are asked
       strongly (see above): the web's red box and danger-style confirming
       button, the terminal's red box.
     - *The questions*: the six daemons' own words are one text; it names
       "sewr" in both clients (the code page said "this page" on the web);
       Kill's ends "A service procd watches may be started again." as the
       code page's did. The question names no process (Rule 4's (c)); the
       confirming button says name and pid ("End dnsmasq (1503)", the code
       page's "End dnsmasq"). The web's confirm button is no longer the
       danger style for End and Kill either (a package page's row button).
     - *End, then Kill*: four buttons, two on a row (End and Kill, or Force
       end and Force kill), where one button became Kill once TERM was
       sent (Rule 4's (c)). The web's buttons are `secondary` buttons in
       the row's actions, where End was a link in its own column.
     - *After a kill* (fixed): the list is loaded again, so an ended
       process goes at once (the code page waited for the next poll), and
       its row's "TERM sent." went with it. Now, for any table's row
       button, `PluginPageData.tableSaid(block)` keeps what the last row
       call said (`rowResult`, with its button and the row as its confirm
       names it) once no row the table shows makes that call (gone, or
       hidden by the filter or grouping), and both clients draw it under
       the table, always the button and the row first ("End dnsmasq
       (1503): TERM sent.", as the code page's "TERM sent to dnsmasq
       (1503)."; "End dnsmasq (1503): Already ended"; an error's own
       "End: " not said twice) until the next button, a row's or the
       page's.
       When several tables (or a table and a form list) have the button,
       none says it while one draws a row making the call, else only the
       first table does. Known gap: a row past a table's limit (the
       clients' "Show more", not known to core) counts as drawn, so what
       its button said is said nowhere.
     - *The terminal's open row* (fixed, found with the above): the
       terminal keyed a table's rows by their place, so when the ended
       process's row went, the next process's row was open in its place,
       its End under the cursor; pressed again with y typed at once, the
       question's guard said "press y again" (a y within 500 ms of the
       question showing isn't taken: by design). A table's rows are keyed
       as the web's (`rowKeys`: their buttons' or values' call, their
       rates' fields, their group) where they have such a key, else by
       place still (a row whose values change with each poll would
       otherwise close every poll). A question whose row has gone is
       taken back in the terminal too, as the web takes it away (it
       stayed asked at first).
     - *Why not*: the terminal's opened row said why pid 1, a kernel
       thread or rpcd can't be killed; now the row's note says it for
       pid 1 and rpcd, under its Command in both clients: "(pid 1: not
       killed from here)", "(answers sewr: not killed from here)" (at
       first only rpcd's "(answers sewr)"); a kernel thread's `[name]`
       marks it already, so it has no note.
     - *Counts*: values (Processes 52, Kernel threads 30, Listed all), not
       "52 processes, 30 of them kernel threads"; "More processes than the
       router lists…" is Listed "first 1024" (step 10's wording); with
       kernel threads hidden the table says "22 of 52 rows"; the requests'
       timing footer (`statsText`) is gone.
     - *The note*: "every 5 s while it's shown" is left out (the terminal's
       `-i` changes it), the rest as before.
     - *Rows*: the first 500, then "Show more", where the code page listed
       every one the plugin did (up to 1,024; a router has far fewer).
     - *`-i`*: the terminal polls at the larger of 5 s and `-i`, where the
       code page polled at `-i` alone (`sewr -i 2` polled every 2 s).
     - *The terminal's keys*: `S`/`D` sort by any column, where `s` cycled
       CPU, memory and pid; the Kernel threads choice, where `T` toggled
       them; the filter field and `r` as before. The placeholder is
       "command, user or pid" (it was "command, name, user or pid"; the web's
       "Filter").
     - *The filter*: the command, user and pid as text, case-insensitive,
       so "30" matches 300 and 1303, where a pid matched whole; the
       kernel's name (`comm`) only as the command shows it (Rule 4's (c)).
     - *Sort*: ties as the plugin lists them, not by memory then pid;
       every column sorts (the web by its heading, where a select had CPU,
       memory and pid).
     - *%CPU*: rounded ("61 %", not "61.2%"); at 50 % or more the whole row
       marked (`tr[data-state=warn]`, `!` in the terminal), not the CPU
       cell (Rule 4's (c)).
     - *Kernel threads*: a choice, "Shown" or "Hidden", not a checkbox;
       their rows and `[name]` no longer muted; the command no longer in
       the mono font.
     - *Errors loading*: "Can't load this: …" (the plugin's error, busy,
       a router without the call: "not available on this router"), the
       session gone ends it, as before.
   - Tests: `core/test/processes-page.test.ts` (the definition is the
     fixture with the call, title, counts' source, fields, limit and force
     buttons, at the page's place, title and access; the poll and `-i`;
     the call without params; the counts; the cells; %CPU against
     `parseProcesses` over two polls, none from the first, the busy row
     marked; sort; kernel threads hidden then shown; the filter; End and
     Kill offered, Force end and Force kill for uhttpd, none for pid 1,
     rpcd or a kernel thread, none without kill's grant; the questions;
     the kill's exact params; what came of a kill, the regressions above
     as they are; what came of a kill whose row went, said at the table,
     named, until the next button, and of one the filter hides; none, the
     errors, the session gone),
     `built-in-defs.test.ts` (`processRows`' fields, `BUILT_IN_ACCESS`, the
     web's `builtIn` entries), `core/test/recorded.test.ts` (the recorded
     `sewr-monitor processes`, two polls, through the definition: the
     rows, who may be killed and how, %CPU from the second),
     `tui/test/monitoring.test.tsx` (the counts, threads hidden, the
     filter, End asked naming the process and sent; what came of it under
     the list once the process is gone, the next row not opened in its
     place; Force end for uhttpd, sent forced; none for pid 1 or rpcd;
     none without kill's grant),
     `tui/test/tui.test.tsx` (polled at 5 s, or at `-i` when longer),
     `tui/test/demo.test.tsx` (the recorded polls through the definition;
     End refused by the demo). The code page's tests (`processesView`,
     `ProcessKills`, `killQuestion`, `killRisk`, `killProcess`,
     `ProcessLoader`) are gone with it; `parseProcesses`' stay
     (`monitor.test.ts`). The web's e2e (`e2e/smoke.ts`) requires a table
     row on `/processes` (the container reads `/proc`: no probe);
     `e2e/tui.ts` keeps Processes among the live pages;
     `packages/sewr/tests/monitor.sh` tests the plugin's `processes` and
     `kill`, unchanged. Both e2e suites passed against the container.

   **Connections**: built. `CONNECTIONS` in `BUILT_IN_DEFINITIONS`, id
   `sewr-connections`, is the rule 4 fixture (`rule4-connections.json`)
   with sewr's own calls in place of the package's and luci-rpc's, the
   page's title, the uplinks named, the counts from the rows, the list's
   IPv6 said only where it is, the filter's `fields` and the slot:
   `sewr-monitor conntrack` every 20 s, read by `conntrackRows`; the DHCP
   leases from odhcpd (`dhcp ipv4leases`, `odhcpdLeaseRows`) and dnsmasq's
   file (`file read /tmp/dhcp.leases`, `leaseFileRows`), the interfaces'
   addresses (`network.interface dump`, `uplinkRows`), each optional, the
   code page's four calls; the three loaded again after the conntrack in
   one request (its `then`: see *Requests*). Values (Tracked, At most,
   Listed) from the counts' row (`"where": { "kind": ["counts"] }`), the
   note, where traffic goes (the flow: `"rate": { "of":
   "bytes", "fromZero": true }` in `bytes-rate` by `"rateBy": ["proto",
   "src", "sport", "dst", "dport"]`, By service and By uplink, Host and
   Destination named from the leases, Uplink from the interfaces), Per
   host (`groupBy` on `src`, grouped at first, Sent, Received and Total
   summed, the Connections counted, by Total, 25 then "Show more"), and
   the list (Protocol with IPv6 its second line, From, To and Forwarded
   named, Port, State, Sent, Received; 300 then "Show more"), its filter
   over `proto`, `src`, `dst`, `dport`, `nat_dst` and `state`, carrying
   the packages' columns (`"slot": { "name": "connections.column", "keys":
   { "source": "src", "destination": "dst" } }`), "None." for none. Its
   path, group and access (`connectionsNeeds`: `sewr-monitor conntrack`)
   are `/connections`' in `PAGES`; `BUILT_IN_ACCESS` has its five checks
   (conntrack, `dhcp ipv4leases`, `network.interface dump`, `file read`
   and the file's read of `/tmp/dhcp.leases`: the sewr group grants the
   last four), the web's page map `builtIn('/connections')`. The terminal
   polls the conntrack at the larger of 20 s and `-i` (`builtInPolled`, as
   `pollInterval('connections')` did), the other three after it. The flow
   and both tables take the connections' rows (`"where": { "kind":
   ["connection"] }`). The main bundle (`index-*.js`, as
   written) is 139,828 bytes, under the 141,000 budget.
   - **The names, one source of two calls** (`joined`, a built-in's only):
     no call hands both lease lists, and a `lookup` takes one source. A
     `BuiltInDefinition`'s `joined` (by source id, beside `rows`) names
     sources whose rows a lookup of it reads after its own, as one source's:
     `{ leases: ['lease_file'] }`. `checkBuiltIns` sets `joined` on the
     page's copy of the source and adds the joined source, which no block
     names, to the page's sources from the checked definition's
     (`checkDefinition` hands a built-in's `sources`, `Definition.sources`),
     so it is access-checked, loaded and polled with the page; it throws
     for a source the page doesn't have, one not of rows or itself.
     `PluginPageData.looked` reads a lookup's source through
     `#lookupRows`: the source's rows then the joined ones' (each only
     with the session's access and once loaded; none while none has rows),
     the same list while none changed, so `lookedUp`'s cache holds. Not a
     key of the JSON, which stays the fixture's shape.
   - **The winner** is the code page's: `lookupMap` takes the first row of
     an address, the code page's `parseLeases` the last (dnsmasq's file
     line by line, then odhcpd's over it). So odhcpd's rows come first
     (`leases`, joined by `lease_file`), and each adapter hands one row an
     address, its last (`lastByIp`), as `byIP.set` kept it. Tested against
     `parseLeases` (both, the file alone, odhcpd alone, neither).
   - **The adapters**: `conntrackRows` now hands beside its fields
     `kind` ("connection"), `ipv6` ("IPv6" on an IPv6 connection only), `state` as the code page
     said it (`stateLabel`'s "time wait", "(no reply)" after it when
     unreplied, so `syn sent (no reply)` is kept, where the Rule 4 note had
     one `unreplied` state), `uplink` (the address it was masqueraded to,
     or "not translated", as `connectionFlows`), and after the
     connections one row (`kind` "counts", last: `replyRows` keeps the
     last `MAX.rows`) of the reply's `count`, `limit`, `listed` and
     `cut` (the reply's `max`, only when the router cut the table: Listed
     shows the number handed over, "first 256 KiB" under it, formatted
     from whatever limit the router sends; step 10) for the values block
     on the same source, there
     with no connection too. `{ missing: true }` (no `nf_conntrack`) it
     throws as an `Unavailable` (see *No connection tracking*). `uplinkRows` is `interfaceAddresses`
     (loopback's left out, the last interface of an address) as rows.
   - **Removed**: `views/connections.ts` whole (`connectionsView`,
     `connectionRows`, `connectionFlows`, `hostRows`, `connectionKeys`,
     `CONNECTIONS_LIST`, `CONNECTIONS_POLL_MS`, `CONNECTION_ROWS`,
     `HOST_ROWS`, `stateLabel`, the columns), `MIN_POLL_MS.connections`;
     core's `conntrack.ts`' `loadConnections`, `Connections`, `leaseNames`,
     `hostTotals`, `filterConnections`, `connectionKey` and
     `formatEndpoint`; the web's `screens/connections.tsx`; the terminal's
     `connections.tsx`. **Kept**: `parseConntrack`, `parseConntrackLine`,
     `Connection`, `serviceOf`, `interfaceAddresses` (the adapters read
     with them), `parseLeases` and `leaseCalls` (Clients, the Overview,
     DHCP, Routing, Firewall), `pollInterval` (Routing).
   - **Theme contract**: unchanged. The code page drew with `.controls`,
     `td.addr`, `table.stack` and `[data-state=empty]`, all still used by
     other pages.
   - **Differences from the code page**, each user-visible; those the
     Rule 4 test lists (Connections) are accepted, and these beside them.
     *Regressions*, flagged for the owner, each with the smallest fix:
     - *No connection tracking* (fixed): a router without `nf_conntrack`
       (the dev container) got the red alert "Can't load this: no
       connection tracking (nf_conntrack) on this router" four times (the
       values, the flow, both tables), where the code page said it once
       as a muted note. A rows adapter may now throw an `Unavailable`
       (core's `plugin-page.ts`): `sourceReply` keeps it as the source's
       `unavailable` (no rows, no error), and `PluginPageData.blockSource`
       has the page's first block shown that draws the source say
       `unavailableText` ("Not shown: no connection tracking
       (nf_conntrack) on this router.", `p.muted` on the web, dim in the
       terminal) and the others not drawn at all. One that then fails to load keeps its
       `unavailable`; the first block says the error over the note.
     - *One error, four times* (fixed, every page): a source that failed
       was said by each block drawing it. `blockSource` gives its error
       to the first block shown that draws it (in a tabs block, of the tab
       chosen) only; the others draw the rows last loaded, or with none
       say `SAID_ABOVE` ("Not loaded: see above.") muted. Both clients
       draw a page's blocks through it (the Overview's cards, each on its
       own, are as they were).
     - *The Protocol and State selects* (regression; "Not planned: a
       table's `pick`" above): gone. The list's filter matches the
       protocol and the state as drawn instead ("udp", "no reply", "time
       wait"), which the code page's text filter didn't. Smallest fix: the
       `pick` the plan left out.
     - *The counts with no connection at all* (fixed): the values were
       on the connections' rows, so with none they said "Nothing to
       show.", where the code page said "The kernel tracks 0 connections
       (at most 16384)." (the page's own connection is tracked, so a
       router rarely shows it). `where` tests a value against a list (a
       missing field as ""), so the counts are a row of their own, always,
       with `kind` "counts", the connections' with `kind` "connection";
       the values block takes the one, the flow and both tables the
       other.
     - *One filter, three blocks* (Rule 4's (c), accepted): the filter is
       the list's; where traffic goes and Per host are of every
       connection, where the code page's filter (and selects) narrowed all
       three. The filter doesn't match the source port (not drawn) or the
       masqueraded address, which the code page's did.
     - *The list*: From and To are the name with the address under it,
       without the port (Rule 4's (c)), where the code page had "laptop
       192.168.1.100:5000" on one line; the destination port its own
       column; the port forward's LAN host its own column, Forwarded,
       named, where it was "forwarded to …" under To; IPv6 the protocol's
       second line, where "(IPv6)" followed it; Sent and Received two
       columns, where Traffic was "↑ 2.00 KiB · ↓ 4.00 KiB"; a UDP flow
       without a reply "(no reply)", where it was "– (no reply)"; every
       column sorts (as listed at first); the heading is "Connections" and
       a filter says "3 of 12 rows", where it said "12 connections" or "3
       of 12 connections"; past 300 "Show more", where it said "N more not
       listed: narrow the filter."; a filter leaving none "Nothing
       matches.", where it said "None.".
     - *Per host*: a table that can be turned off ("Per host", grouped at
       first: off, each connection with its host's name) and sorted by any
       column, where it was its own list; Total a column of its own (it was
       the order), Connections the last column; ties as the conntrack
       lists them, not by count; a host without accounting "–", where it
       was "0 B"; its heading "Host", where it was "Host (opened them)";
       past 25 "Show more", where it said "N more hosts with less
       traffic.".
     - *Where traffic goes*: the flow's own card; its note always says what
       an uplink is (the code page said it in the By uplink view only) and
       no longer "every 20 s while it's shown"; with none moving "Nothing
       to show.", where it said "None."; a rate is rounded to whole bytes a
       second; the poll's time is halfway through its request (item 6),
       not when the reply came; two connections of one key (ICMP without
       ports) have none, where the code page rated the last; a connection
       the code page's filter left out is in it.
     - *Counts and note*: values (Tracked 1234, At most 16384, Listed
       1234, or 1400 with "first 256 KiB" under it when cut) and a note card, where one muted line said "The
       kernel tracks 1234 connections (at most 16384). Every 20 s while
       it's shown. Bytes are …"; "every 20 s" is left out (the terminal's
       `-i` changes it); the requests' timing footer (`statsText`) is gone.
     - *Names*: an address odhcpd leases without a name, which dnsmasq's
       file names, shows that name, where the code page's merged lease had
       none. The leases are asked only with the session's access to them
       (the sewr group's), where the code page asked and let a refusal go;
       either way no names.
     - *The terminal*: the page is the blocks from the top (values, note,
       the flow with its View field, Per host, the list with its filter
       field), where `H` and `F` switched among the list, per host and the
       flow and `v` the flow's view; `S`/`D` sort; `r` reloads, as before.
       A name stands alone on the line, its address in the opened row,
       where the line had both with the port; the list isn't cut to the
       window's height ("N more").
     - *Errors loading*: "Can't load this: …" once, on the counts (the
       plugin's error "the router can't read it (…)", busy, a router
       without the call: "not available on this router"), where a busy
       reply was read as an empty table; the session gone ends it, as
       before.
     - *Requests* (fixed, mostly): the first load asks the four calls in
       one request, as the code page. Each source polled on its own (four
       requests every 20 s, where the code page made one); now only the
       conntrack polls, and its `then` loads the other three in one
       request after it: two requests every 20 s. A `then` goes only when
       the source's rows changed, which a table with a connection does
       with every poll (its timeouts); with none, the names aren't needed
       and the interfaces stay as last loaded.
   - Tests: `core/test/connections-page.test.ts` (the definition is the
     fixture with the calls, title, uplinks, counts, IPv6, fields and
     slot, at the page's place, title and access; the polls and `-i`; one
     request at first, then two a poll (the conntrack, then the other
     three), one timer; the counts and the cut; the names' winner against
     `parseLeases` (odhcpd alone too, and an address it leases twice: its
     last), odhcpd's unnamed lease, without the leases' grant; the
     flow from two polls by service and by uplink, named, a new connection
     all it carried, nothing before the second; per host grouped, summed,
     counted, named; the list's cells and slot keys; the filter by
     address, name, port, forward, protocol and state; none with the
     counts; no `nf_conntrack` said once, muted, the other blocks not
     drawn; an error said once, the others "see above"; the session
     gone), `plugin-page.test.ts` (a failing source said once a page, by
     the first block shown, the tab chosen's), `built-in-defs.test.ts`
     (`conntrackRows`' fields, the counts' row, `Unavailable`,
     a `joined` refused for a source the page hasn't, not of rows or
     itself, `BUILT_IN_ACCESS`, the web's `builtIn` entries),
     `slot-columns.test.ts` (the keys against `parseConntrack`'s, the
     code page's `connectionKeys` gone), `monitor.test.ts` (`serviceOf`,
     `interfaceAddresses`), `core/test/recorded.test.ts` (the recorded
     calls through the definition: no conntrack in the container, the
     code page's reason; the file's names; the interfaces),
     `tui/test/monitoring.test.tsx` (the counts, per host and the list
     named, the flow's next poll), `tui/test/tui.test.tsx` (polled at 20
     s, or at `-i` when longer), `tui/test/demo.test.tsx` (the recorded
     calls; the reason through the definition). The code page's tests
     (`connectionsView`'s, `hostTotals`, `filterConnections`,
     `loadConnections`, `formatEndpoint`) are gone with it;
     `parseConntrack`'s stay. The web's e2e (`e2e/smoke.ts`) asks
     `sewr-monitor conntrack` with its own session first, as for the
     Kernel log (`monitorError`), and requires on `/connections` exactly
     the page's one muted note and no alert if the router hasn't got it
     (the container has no `nf_conntrack`), the one alert if that is an
     error, else a table row or "None."; `e2e/lists.ts` stands in one
     connection for the container's `{ missing: true }` (or an error) and
     requires the package column's own failure ("Broken: Can't load
     this", as a slot column says it under the table); `e2e/tui.ts`' live
     pages are unchanged. Both e2e suites passed against the container.

## Step 9, a second rule 4 test

### Second rule 4 test as built

Decided by the owner (2026-11-26), after step 8: the first test (Rule 4
test as built) on six more built-in pages, to find what keeps them code
now that a built-in definition may call sewr's own objects (step 8 item
1). Written as definitions, as close as the format comes:
`ui/core/test/fixtures/rule4-routing.json`, `rule4-dhcp-leases.json`,
`rule4-startup.json`, `rule4-cron.json`, `rule4-diagnostics.json` and
`rule4-scan.json`, with stand-in replies (`core/test/rule4.test.ts`,
`tui/test/rule4.test.tsx`). Each passes the checker and the schema as a
package's. Titles differ from the built-ins' (Kernel routes, Leases, Init
scripts, Cron, Ping and trace, Nearby networks): a package's page can't
take one. Out of scope: the config pages and History (both blocked on
staging), Graphs and Wireless clients (windows shared with the Overview,
kept per row), and Health, Firmware, Backup, Packages, Admin and Logins,
kept code on purpose. Nothing is built from it until the owner picks; its gaps are
the input to a later step. Each gap is (a) a missing widget or option,
with the smallest addition that would close it, (b) rule 6 or 8: sewr's
own call, or the plugin's job, or (c) a difference not worth closing.

**What "sewr's own calls" comes to.** The exemption (`BUILT_IN_CALLS`) is
a closed list, the four first pages' `sewr-monitor` calls; a built-in's
call with a row's values goes only to those. So the base system's calls
are in the fixtures as they are (`dhcp ipv4leases`, `iwinfo devices`), and
each call of sewr's is a stand-in plugin's (`rule4-PAGE-sewr`) handing the
rows a built-in's adapter would make from it (core's parsers, as step 8's
`dmesgRows`). The test copies each fixture as a built-in with the real
call and has it refused: `sewr-monitor routes`, `policy`, `neighbours`
and `scan`, `sewr-system rc_local` and `set_rc_local`, `sewr-cron users`
and `crontab`, `sewr-diag tools` and `run`, and `rc init` with a row's
values (rpcd's own object, not sewr's). For Routing's three, Channel
scan's `scan`, Cron's `users` and `crontab`, Diagnostics' `tools` and `rc
init` that is (b): an entry in `BUILT_IN_CALLS` (each source's method on
its `read`, each button's on its `button`: an exempted source skips the
read-word check) and, for a reply that isn't rows, a `RowsAdapter`, as
step 8 did. It's the same for every page, so it isn't repeated under
each. Three calls it doesn't cover, gaps of their own:

- (a) rc.local: a `file` block reads and writes only the definition's own
  object (`ID-sewr`), and a built-in has none. Smallest: a built-in's
  file block may name a pair of exempted calls (`sewr-system rc_local`
  and `set_rc_local`).
- (a) Diagnostics' run and Cron's Add: a built-in's call to sewr's own
  takes only a row's values, not a panel's field or an input. Smallest:
  it may take those too (checked by the plugin as data, as a package's).
- (b) Diagnostics' reply (`stdout`, `stderr`, `code`) isn't rows: it
  needs an adapter for a button's reply (what `show` shows, as step 8's
  `OutcomeAdapter` says what a call came to), not a `RowsAdapter`.

**Routing**: the stand-in's routes, policy and neighbours every 10 s and
odhcpd's leases (optional), in one request; IPv4 and IPv6 routes as two
tables (`where` on the family), the default route said by a `map`; the
rules and the other tables (`where` on a row's `kind`), a part that failed
as a `values` item; the neighbours with where they came from, a name
looked up by address, failed and incomplete a problem, stale, delay and
probe a warning.

- (a) A neighbour is named by its MAC, else its address; a `lookup` takes
  one key. Smallest: `lookup` a list, the first found. The fixture looks
  up the address only.
- (b) odhcpd hands a MAC without colons (`aabbcc000001`), which `"type":
  "mac"` doesn't fold, and dnsmasq's lease file (the default DHCP server)
  is space-separated, not `tsv`, so a package reads neither as the
  built-in does: on a dnsmasq router the neighbours have no names. For
  sewr's own, step 8's adapters close both: `odhcpdLeaseRows` (the MAC
  normalised), `leaseFileRows`, and `joined` (odhcpd's first), as
  Connections has them; the first test filed the same gap there as (b).
- (a) Without the hosts grant the built-in says why the neighbours aren't
  shown; a definition's block the session can't load just isn't there.
  Smallest: a `text` block's `unless` naming a source the session may not
  call.
- (b) Sorting neighbours (family, device, address) and IPv6's hidden
  routes are the adapter's, as `parseRoutes6` does now.
- (c) The truncation notes (the tables, policy, neighbours longer than
  the router hands over) and the count of hidden IPv6 routes in the note
  are the adapter's to hand as rows, not drawn here. A host without a name shows its address again, not `–`; the
  reachable state isn't green (a row's `state` has no good tone); a rule
  that's detached isn't greyed; no heading over several blocks (Policy
  routing, Neighbours: a text line instead); "Static routes are set on the
  Routes page" without the link; the footer's load times.

**DHCP leases** (the DHCP page's active leases; its form is a config page,
out of scope): odhcpd's `dhcp ipv4leases` itself every 10 s, every
interface's (`["device", "*", "leases"]`); Host, Address, MAC, Expires
(`seconds`, `-1` mapped to never), named hosts first by name.

- (a) Make static: the built-in's row button adds a static lease to the
  page's form (or opens the one there is), staged and applied with
  rollback. No button stages anything; a definition may not call `uci`.
  Smallest: a row button's `add` into a form's typed section, with
  values from the row (`{ "row" }`), and "Edit" in its place where a row
  of the section has the key already. Staging is the largest gap of the
  six, as expected; it needs the DHCP form as a definition first.
- (b) dnsmasq's file and odhcpd's MAC, as Routing's: a package reads
  only odhcpd's leases, so on a dnsmasq router the table is empty. For
  sewr's own, the adapters read both and normalise the MAC (an adapter
  of the file with its expiry, which `leaseFileRows` leaves out).
- (a) One table over two sources (odhcpd's, then dnsmasq's): `joined`
  feeds only lookups. Smallest: a table's `joined` sources, the first row
  of a key winning.
- (a) Packages' buttons on the list (`dhcp.leases.action`) can't be had;
  its columns can (step 8 item 8's `slot`, sewr's own only). Smallest: a
  table's `slot` carrying a `LIST.action` too.
- (c) Ties as the source lists them, not by address; the expiry counted
  from the reply, not from the file's epoch.

**Startup**: the stand-in's list (once, again after a button), a row a
script: name, running (`map`), at boot, start and stop order, sorted by
name or by any column; per row Start, Stop, Enable and Disable to the
stand-in's `init`, each offered only where the plugin fills its field
(`can_stop`, as Processes' `start`), Stop and Disable asked first naming
the script; `/etc/rc.local` as a `file` block, read and written back with
its version.

- (b) `rc list` itself can't be read: its reply is an object keyed by
  script name, and a trailing `*` drops the names. The adapter's, as step
  8's (`parseServices`); without one, a `json` parse's `key` (`"key":
  "name"`) would do.
- (b) Which buttons a row has by its state (running: restart, reload,
  stop; stopped: start; enable or disable): the adapter's, filling a field
  per button (`can_stop`), as Processes' `start` decides End and Kill.
- (a) At most 4 buttons a row; the built-in has six (start, stop, restart,
  reload, enable, disable), at most four shown on one row. The fixture
  leaves out Restart and Reload. Smallest: 6 in `rowActions`.
- (b) Asked first only where it matters, and strongly where it can cut
  the page off (uhttpd, rpcd, network, firewall, dropbear, boot scripts):
  the question differs by script and action, and `rc list` has no field
  to ask it by. The adapter's to hand (`actionRisk`'s text per button as
  a field).
- (a) The format can't ask by that field. Smallest: a `confirm` whose
  text is a row's field, asked only when it's filled, and a `strongField`.
- (b) `rc init` with a row's values: rpcd's object, refused to a built-in
  as above; the exemption would name it.
- (a) Packages' columns and buttons on the list (`services.column`,
  `services.action`), as DHCP's: the table's `slot`, and one carrying a
  `LIST.action`.
- (a) `rc init` and `set_rc_local` have 30 s on the code page; a button's
  call has the client's 20 s. Diagnostics' `timeout` closes it.
- (c) The order a select (By name, By start order), here a column's sort;
  a call that gets no answer (uhttpd restarting under it) counted as done
  (an outcome adapter, built-ins only); rc.local's line checks and the
  note on commands after `exit` the plugin's refusal (`invalid_line`),
  not as typed; running isn't green (a map, no good tone).

**Cron**: whose crontab an input (root, and the router's users by
`choicesFrom`); the stand-in's tasks for it, a row a task: when in words,
the schedule under it, the command, on or off; Turn off or on (each
offered by its field) and Remove (asked, naming the command) per row; a
new task from a panel; the lines kept as they are said.

- (a) A button takes no input: Add can't send the chosen user, so its
  panel asks the user again (root by default); the row buttons take the
  row's `user`. Smallest: `{ "input" }` in a button's call (to the
  definition's own object, as a source's).
- (a) No Edit: a table row's button has no panel (a protocol's has).
  Smallest: `fields` on a table's row button, defaults from the row.
- (a) The schedule as five fields with presets and an error per field as
  typed (`cronFieldError`), and "Runs every 5 minutes" as it's typed. A
  panel has at most 4 fields and no select, so the schedule is one text
  field, checked only by the plugin. Smallest: a validator `cron` (five
  fields, busybox crond's rules: rule 3, a kind of value), and 6 panel
  fields if the five are kept apart.
- (b) Reading the crontab into rows, describing a schedule, and writing
  one change back (the line and its text sent, so the plugin refuses it
  if the file changed) are the plugin's: `sewr-cron` reads and writes the
  whole file with a version, the page parses it (`parseCrontab`).
- (a) `set_crontab` has 30 s on the code page, a button 20 s:
  Diagnostics' `timeout`.
- (c) "Cron didn't restart" said by the plugin's `notes`; a turned-off
  task's row not greyed; the user's label (uid 0, no crontab yet) the
  plugin's.

**Diagnostics**: the stand-in's tools (those the router has, with what
each does); a button per tool, each asking the target (`validate: host`)
in a panel and showing the output (`reply: show`).

- (a) A run's output: `show` is a text in a panel with a QR code, a copy
  and a download, made for a key, not preformatted output with its exit
  code and time. Smallest: `show`'s `"as": "output"` (lines, monospaced,
  no QR code), with `code` said as a file exec's `exit` is.
- (a) A run takes up to rpcd's 30 s (traceroute); a button's call has the
  client's 20 s. Smallest: an action's `timeout` (seconds, at most 45, as
  the built-ins' longest). It also gives Startup's and Cron's writes the
  30 s their code pages allow.
- (a) The tool a select and the target typed beside it: a button takes no
  input (Cron's gap), so a button per tool. Each is offered whether or not
  the router has the tool (the plugin refuses it). Smallest: as Cron's,
  `{ "input" }` in a button's call; then `needs` per tool, or a select's
  `choicesFrom` alone (an input needs a choice of its own today).
- (c) The target checked per tool's family (an IPv6 address for the IPv4
  tool) by the plugin, not as typed; the seconds counted while it runs;
  the per-tool help in the table, not under the select; the read-only
notice (the sewr-diag write grant missing: here the buttons just aren't
shown) and "The output was cut short." (the plugin's `notes`).
- A run as a job (`log` block, sewr-packages' job protocol) would show
  the output as it comes and needs no timeout, at the plugin's cost: the
  route if Diagnostics is ever replaced.

**Channel scan**: `iwinfo devices` itself, a table of interfaces with
Scan per row to the stand-in's `scan`; the stand-in's last scan (when,
through which interface, how many) as `values`, busy channels as `bars`
per band (`where` on band, in channel order), the networks seen (hidden
as `(hidden)`, the mode and width as second lines, `signal`).

- (a) A scan only when asked: a source loads with the page, and a scan
  disconnects a radio's clients. The fixture's scan is a row button (one
  per interface, since a button takes no input) and the results a source
  of the stand-in's last scan, which the plugin keeps (`sewr-monitor
  scan` replies with the results and keeps none). Smallest: a button's
  `reply: "rows"` into a named source (its rows until the next), on an
  `actions` block's button with the interface an input (Cron's `{
  "input" }` gap first), or else a reply on a row's button, which a
  page's row may not have today. So the plugin stays one call, one reply.
- (a) The scan's timeout, as Diagnostics' (20 s or more on 5 GHz).
- (a) The radio's own channel marked among the bars. It comes from a
  second call, `iwinfo info { device }`, with the scan, which a built-in
  can't send an interface to (a row's value only to sewr's own; a
  package's only to `ID-sewr`). Smallest: the adapter hands it in the
  scan's rows (`own_channel`), and a `bars` block's `mark` (a field of
  the rows naming the category to draw as the built-in's `data-own`).
- (a) The strongest signal beside each channel's count: a series is a
  length from 0. Smallest: a `bars` block's `noteField` per category (a
  field, drawn after the values; the block's `note` is its text under it).
- (a) 5 GHz has 25 channels, `top` at most 24: the last is Other. Smallest:
  `top` up to 32.
- (b) A channel's count over every channel a wide network covers
  (`channelUse`), the bands seen, and the order by frequency then signal
  are the adapter's.
- (c) Before any scan the values, bars and table say they're empty,
  where the built-in shows nothing; a band the scan didn't see shows its empty block, where the
  built-in leaves it out; a hidden network with a mode shows the mode as
  its name (a cell's second line takes the first when the value is
  empty; the plugin can send `(hidden)`); the signal's tone; the interface
  a table, not a select beside the button; the 30 s interval said as the
  plugin's refusal text.

**Largest.** Staging (Make static): its addition needs another page,
the DHCP form, as a definition first, and no button may touch UCI
meanwhile. Next, the calls and replies of sewr's own (the exemption and
adapters, as step 8, and the three they don't cover: a built-in's file
block, a panel's field or input in its call, a button's reply adapter),
then a button's input and a row button's panel (Cron, Diagnostics, and
Channel scan's interface), and a button's reply as rows (Channel scan).
The lease file is closed for sewr's own by step 8's adapters; only DHCP
leases' one table over two sources is new.

## Open questions

- **Access checks at scale**: 64 definitions can mean hundreds of
  `session access` calls in sign-in request 3. Fine in one batch, or worth
  a `sewr-ext` method that asks them in the plugin for the caller's
  session? To be measured on a real router.
