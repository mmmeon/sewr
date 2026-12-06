# Developer API: plan

Goal: other people can build on sewr without sewr's repository or its
maintainers. There are two audiences:

- **Client authors** write their own OpenWrt clients (apps, dashboards,
  scripts, other UIs) against the sewr backend.
- **Package authors** write OpenWrt packages that sewr's clients pick up:
  `sewr-def-*` (definitions over another package's backend), `sewr-app-*`
  (a feature with its own backend) and `sewr-theme-*` (a look for the web
  UI).

Both rely on the same router-side contract, and most of the groundwork
is shared. This is the plan; the steps at the end are the build order.

## Where things stand

### The router side

Every sewr feature is an rpcd plugin, so any client that can POST
JSON-RPC to uhttpd's `/ubus` can already call it. rpcd checks every call
against the ACL groups. sewr adds no server of its own, and nothing here
needs one.

sewr (`packages/sewr`) owns 11 ubus objects with 92 methods:

| Object | Methods | ACL groups |
|---|---|---|
| `sewr` | info, apply, pending, confirm, rollback, committed, history, drift, drift_seen | sewr, sewr-settings, private-sewr-secret-history |
| `sewr-ext` | list, get, guards | sewr |
| `sewr-system` | 11 (LEDs, cert, keys, password, rc.local) | sewr-settings, sewr-admin, private-sewr-secret-rclocal |
| `sewr-monitor` | 11 (stats, routes, dmesg, processes, kill, scan …) | sewr-monitor, private-sewr-watch-hosts, private-sewr-watch-processes, sewr-kill, sewr-scan |
| `sewr-packages` | 16 (with fetch, translations) | sewr-packages, private-sewr-secret-feeds, sewr-packages-untrusted |
| `sewr-backup` | 11 | sewr-backup, private-sewr-secret-backup |
| `sewr-firmware` | 6 | sewr-firmware |
| `sewr-logins` | 3 | sewr-logins |
| `sewr-cron` | 3 | private-sewr-secret-cron |
| `sewr-diag` | 2 | sewr-diag |
| `sewr-firewall` | 4 (custom rules' files, fw4's check) | sewr-settings |

App packages add objects of their own, named `ID-sewr`. sewr also uses
OpenWrt's own objects (`uci`, `network.interface`, `network.device`,
`iwinfo`, `system`, `rc`, `log`, `file`, `session`, `dhcp`). Settings are
staged as plain `uci set` and applied through `sewr.apply`, so the
configuration model is OpenWrt's UCI.

### The package side

- `docs/extensions.md` specifies definition format 2: slots, widgets,
  validators, guards, access and the `ID-sewr` naming. Clients leave out
  anything they don't recognise and say so; apk version floors handle
  compatibility.
- The theme contract (`ui/README.md`) lists the markup a theme may rely
  on. `ui/core/test/theme-contract.test.ts` fails when a listed name
  leaves the source.
- `sewr.mk` builds each kind of package and checks it at build time: def
  packages ship only definitions and ACLs, theme packages only their two
  files, and ACL group names follow the rules. The repository is an
  OpenWrt SDK feed.
- `docs/versioning.md` already counts the ubus API, ACL groups, `ext.d`
  and sewr-web's definition vocabulary as public interface.

### The clients' code

`@sewr/core` (`ui/core`, about 20 800 lines) is private. It ships
TypeScript source with no build, and `index.ts` re-exports 50 modules.
It has two layers:

- **the protocol** (`ubus.ts`, `errors.ts`, `uci.ts`, `changes.ts`,
  `upload.ts`, `job-log.ts`, `poller.ts`, `load.ts`): about 1 700 lines,
  no browser APIs, already used from Node by the terminal client
- **the app layer**: form state, edit lock, views, themes, page access,
  and the definition checker (`ext-check.ts`)

Since step 5 the protocol layer is `ui/client` (`@sewr/client`,
[its README](../ui/client/README.md)), which core imports and re-exports.

## Gaps

### Shared

1. **No written contract per method.** Arguments are declared in ucode
   only by type (`''`, `0`, `[]`), and results exist only in the code and
   in core's parsers.
2. **Three error conventions:**
   - a bare ubus status (`fail(req, status)`, about 90 places)
   - `{ refused: 'code' }` inside an OK reply
   - free text in `{ error: 'no ip command' }`
3. **No discovery call.** A client or package can't cheaply find out which
   sewr version, objects, definition format or widgets a router has. The
   version only comes back from `sewr-ext.list`.
4. **The test environment is private.** The dev container (`dev.sh`)
   lives in another, private repository, mixed in with LuCI theme work.
   `CONTRIBUTING.md` describes the container, but nobody can start one.

### Client authors

5. **Multi-call procedures that a client has to get right**, explained only
   in prose written for sewr's developers:
   - apply: wait out the 4 s holdoff, then confirm; rollback comes after
     90 s, and another session may already have an apply pending
   - sessions: staged changes are lost when a session ends
   - uploads: chunks of at most 36 864 bytes, one at a time per plugin,
     bound to a session
   - package jobs: polled with `offset`/`generation`
   - editing: nothing on the router stops two clients of one login editing
     at once
6. **ACL descriptions name pages** ("Diagnostics page of sewr …") instead
   of capabilities.
7. **Sessions expire**, so automation has to store a password (the
   roadmap's long-lived tokens).
8. **Browser clients on another origin** need uhttpd's ubus CORS option.

Addressed in steps 3, 6 and 7: the ACL descriptions say what each group
grants (6); `docs/api.md` is the guide, with the procedures as rules
(5), sessions and stored passwords (7) and `ubus_cors` (8), and
`docs/api-reference.md` is generated from the contract
(`ui/tools/api-reference.ts`); `examples/client` is a client in Python's
standard library written from the guide alone, run against the dev
container by its `test.sh`, as the guide's curl quick start is by
`quickstart.sh`. Long-lived tokens (7) are still a later plan.

### Package authors

9. **`sewr.mk` only works inside sewr's feed.** Packages include it as
   `../../sewr.mk`.
10. **Themes can't be built outside sewr's repository.**
    `ui/web/dev/themes.ts` hardcodes the reference theme.
11. **No checker for authors.** The definition checker runs only in the
    clients at render time, so a mistake shows up as "left out" on a
    router. There's no JSON Schema for format 2 either.
12. **App backends start from nothing.** By design, an app's plugin is
    one self-contained file (each imported module leaks an fd on every
    rpcd reload, and sewr's ucode modules aren't public). Chunked
    uploads, deferred exec and the error convention all get copied by
    hand, with no template.
13. **The docs are a design spec.** `extensions.md` is 1 622 lines,
    including build notes and open questions. There's no walkthrough, and
    nothing marks which existing packages make good templates.

Addressed in steps 4, 6 and 7: `sewr.mk` is included from another feed
as `$(TOPDIR)/feeds/sewr/sewr.mk` (9); `ui/tools/sewr-theme-build.ts`
builds any theme (10); `ui/tools/sewr-ext-check.ts` and
`api/ext/format-2.json` check definitions (11);
`examples/packages/sewr-app-example` is the plugin template, with the
error convention, deferred exec, a contract and a test, and
`ubus-contract.ts --lint` checks an app's contract (12; chunked uploads
still have no template); `docs/packages.md` is the walkthrough, with the
templates in `examples/packages` checked by its `check.sh` (13). An SDK
build from an outside feed is verified (docs/packages.md, Building with
the SDK).

## Proposal

### Shared groundwork

**Keep ubus over HTTP.** No REST shim and no new daemon. ubus JSON-RPC
gives authentication, per-method ACLs, coexistence with LuCI, and costs
nothing on the router. An optional REST or SSE gateway could come later,
as a separate package.

**Three tiers:**

- **Contract:** the `sewr*` objects, their ACL groups, the apply, upload
  and job procedures, the error convention, discovery, the definition
  format, `ext.d`, the theme contract and `sewr.mk`'s package rules.
  Versioned by `versioning.md`'s rules; each part is marked `stable` or
  `experimental` until 1.0.0.
- **OpenWrt's (documented, not owned):** `uci` and the other OpenWrt
  objects, with the known gotchas.
- **Internal:** core's app layer and sewr's ucode modules.

**Schemas.** JSON Schema files under `api/`, the one source the docs,
types and checks come from:

- `api/ubus/<object>.json` for each `sewr*` object: per method, its
  arguments, result, ubus statuses, `refused` codes, ACL group and status
  (stable or experimental). App authors use the same format for their own
  objects.
- `api/ext/format-2.json` for definitions, kept in step with
  `ext-check.ts` by a test.
- `api/theme.json`: the theme contract's names, generated from the list
  the contract test already uses.

**One error convention**, documented for app plugins as well:

- a ubus status when the call itself was wrong or impossible
- OK plus `{ refused: '<code>' }` when a valid request is refused by a
  rule, with every code listed in the schema
- free-text `error` replies become codes. That's a breaking change, so it
  happens while sewr is 0.x.

**Discovery: `sewr.info`**, in the base `sewr` group, so any login can
call it. It returns `{ version, api, objects, ext: { format, slots,
widgets, validators } }`. The router knows the format through
`sewr-ext`. Widgets and validators are what the clients render, so the
web and terminal clients report their own with the same names. The
anonymous session doesn't get `sewr.info`.

**Dev container in sewr.** Add a sewr-only `dev/` (Containerfile on
`openwrt/rootfs`) and `./dev.sh` (`up`, `reload`, `shell`, `logs`, `down`,
`pkg FILE`). It mounts any number of package directories, sewr's or an
outside author's (`./dev.sh up --pkg ../my-feed/sewr-def-foo`), links
their files into place and marks the container as a dev container. The
LuCI parts stay in the private repository, which then calls sewr's script.
The e2e tests, recorded replies and plugin tests all run against it.

### Client authors

**`docs/api.md`**, written for someone building a client:

- a curl quick start: login, a read, stage, apply, confirm
- the client rules (gap 5), each as a short state diagram plus "what to do
  when …"
- error handling
- ACL recipes, each a ready `/etc/config/rpcd` login: status-only,
  automation with one narrow write group, full admin; plus the "write
  `sewr*` is root-equivalent" warning and the CORS option
- the per-method reference, generated from the schemas

**`@sewr/client`**:

- Split core's protocol layer into `ui/client`: no dependencies, browser
  and Node, with typed wrappers per object generated from the schemas.
- `changes.ts` currently imports `access`, `reload` and `store`, which
  need untangling before the split.
- `@sewr/core` depends on it. sewr-web and the terminal client change only
  their imports. Check the first-load budget with `vite build`.
- Built as ESM with `.d.ts` files, packed and checked for npm (`pnpm -C ui
  pack:check`). Publishing it under `@sewr` needs
  the maintainer's go-ahead.

### Package authors

**An includable `sewr.mk`.** Packages in another feed write
`include $(TOPDIR)/feeds/sewr/sewr.mk`, with sewr's feed added to the SDK,
the way outside LuCI apps include `luci.mk`. The checks run the same.
sewr's own packages keep `../../sewr.mk`.

**`sewr-ext-check`**, a Node command built from `ext-check.ts` and the
definition schema. It checks `ext.d/*.json` with the clients' messages,
and the ACL rules as `scripts/sewr-acl-groups.py` does. `sewr.mk` runs it
when Node is there and says to install Node when it isn't (the ACL check
stays in Python). It's also the core of the definition schema's test.

**A standalone theme build.** `sewr-theme-build src/NAME.css --label
LABEL` writes `NAME.css` and `NAME.json`, checks the theme against
`api/theme.json` (warning about unknown contract classes) and needs
nothing else from sewr's repository. `ui/web/dev/themes.ts` uses it for
the reference theme.

**`docs/packages.md`**, a guide:

- the three kinds and when to use each
- a walkthrough per kind, from an empty directory to a package installed
  in the dev container
- the rules: naming, ACL groups, guards, floors and the fd-leak reason
  for one-file plugins
- for apps: a plugin skeleton with the error convention, deferred exec and
  chunked upload, copyable into one file; and how to write the schema for
  the app's own object

`extensions.md` stays the reference.

**Templates** under `examples/packages/`: `sewr-def-example`,
`sewr-app-example` (with plugin skeleton, schema and test script) and
`sewr-theme-example`. Each is tested in the dev container.

## Steps

Each step runs as one builder in its own worktree, followed by an
independent review, fixes, and a merge only when the review is clean.
Steps that need the dev container run one at a time.

1. **Dev container in sewr** (gap 4). Everything after verifies with it.
2. **Audit and ubus schemas** (gaps 1–2). For every `sewr*` method: its
   arguments, results and errors, written to `api/ubus/`, with a list of
   inconsistencies. Changes no router code, so it can run alongside step 1.
3. **Contract on the router.** The error convention, `sewr.info`, the ACL
   wording, the fixes from step 2's list, and schema checks in the plugin
   tests and in core's recorded-reply tests. A minor bump while 0.x, with
   sewr-web's floor raised.
4. **Package tooling.** The definition schema, `sewr-ext-check`, an
   includable `sewr.mk`, the standalone theme build and `api/theme.json`.
5. **`@sewr/client`.** Extract it, move core onto it, generate types.
   Full tests, e2e and the first-load budget.
6. **Guides.** `docs/api.md` and `docs/packages.md`, with the curl quick
   start and walkthroughs run against the dev container.
7. **Examples as tests.** An example client that uses no sewr code (Python
   standard library) under `examples/client/`, and the three templates in
   an outside feed layout (`examples/packages/`), built with `sewr.mk`'s
   include, checked and installed in the dev container. Both run as part
   of the e2e tests.
8. **Release** (maintainer's decision): sewr version bumps, pushing the
   repository, publishing `@sewr/client`.

Later, as separate plans:

- long-lived scoped tokens for automation
- an optional REST/SSE gateway package
- the 1.0.0 freeze
