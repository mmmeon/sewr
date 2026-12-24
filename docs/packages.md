# Writing packages for sewr

sewr's clients (the web UI and the terminal client) show what other
OpenWrt packages give them: a page, a protocol on Interfaces, a card on
the Overview, a look. This guide is for writing such a package in a feed
of your own, without changing sewr. It goes in the order you'd do it.

Three templates go with it, in an outside feed's layout, each checked and
run in the dev container: [examples/packages](../examples/packages). Copy
the one of your kind and rename its `Makefile.example` to `Makefile` (the
name keeps the SDK from offering the templates as packages of sewr's feed).

You need:

- sewr's repository checked out, for its tools and its dev container
  (`git clone`; below, commands without a path run from its top). In an
  OpenWrt SDK it's the feed `feeds/sewr`, with the same tools.
- Node.js 22.18 or later, to check what you write. Nothing to install:
  the tools run as they are.
- pnpm, to build sewr's web UI, which the dev container serves (and for
  the web e2e test).
- podman or docker, for the dev container ([CONTRIBUTING.md](../CONTRIBUTING.md#the-dev-container)).
- curl and jq, for an app's tests.

Once, in sewr's checkout, build the web UI: a checkout doesn't have it
(it's built, not kept in git), and without it the dev container serves
nothing at `/ui/`:

```sh
git clone https://github.com/mmmeon/sewr.git && cd sewr
pnpm -C ui install --frozen-lockfile
pnpm -C ui build:web       # → packages/sewr-web/htdocs/ui
pnpm -C ui build:themes    # sewr's own theme, reference (recommended: without one the UI is one plain column)
```

Again after updating the checkout.

## The three kinds

The package's name says its kind, as LuCI's `luci-app-`, `luci-proto-` do.
`sewr.mk`, which every package's Makefile includes, checks what each kind
ships when it builds.

| Kind | Use it for | It ships |
|---|---|---|
| `sewr-def-NAME` | pages or parts of pages over a backend another package has: its UCI config, its ubus object, a command run with read-only arguments | only definitions (`/usr/share/sewr/ext.d/*.json`) and rpcd ACLs (`/usr/share/rpcd/acl.d/*.json`) |
| `sewr-app-NAME` | the same, when it needs logic of its own: anything a definition can't say (a file format, a state worked out from a tool's output, a value checked before it reaches a command, a per-row button) | anything under `root/`: definitions and ACLs, and its own rpcd plugin, scripts, config |
| `sewr-theme-NAME` | a look for the web UI | only `/www/ui/themes/NAME.css` and `NAME.json`, built from its `src/NAME.css` |

A def package that would ship one script, even a tiny check, is an app.
A def package depends on the backend's own package, never on a
`luci-app-*`.

Names:

- A definition's **id** is its file's name (`ext.d/ID.json`): a-z first,
  then a-z, 0-9 and `-`, at most 32, never beginning `sewr` (sewr's own
  definitions' ids begin `sewr-`). Usually the package name without its
  prefix. Pages are at `#/p/ID`.
- Every **ACL group** a def or app package defines is `ID-sewr`, ID one of
  its own definitions' ids (`ddns-sewr`). Never `sewr…` (logins granted
  `sewr*` would get it on install) or `luci-…`.
- An app's **ubus object** is `ID-sewr` too. Objects named `sewr` or
  `sewr-*` are sewr's: no package's definition may call them.

## Setting up a feed

A feed is a directory of package directories. Each package has a
Makefile that includes sewr's rules from sewr's feed:

```make
include $(TOPDIR)/rules.mk

PKG_NAME:=sewr-def-foo
PKG_VERSION:=0.1.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

SEWR_TITLE:=Foo on sewr
SEWR_DEPENDS:=sewr (>=0.1.0), !sewr-web (<0.1.0), foo (>=0)
define SEWR_DESCRIPTION
  What it adds, in a few lines.
endef

include $(TOPDIR)/feeds/sewr/sewr.mk

$(eval $(call BuildPackage,$(PKG_NAME)))
```

Everything under the package's `root/` is installed as it is; nothing is
compiled. rpcd reloads after an install or removal, so ACLs and plugins
take effect (`SEWR_RPCD_RELOAD:=0` for a package with neither). The top of
[sewr.mk](../sewr.mk) says what else it does; [CONTRIBUTING.md](../CONTRIBUTING.md#a-package-in-another-feed)
says how to add both feeds to an SDK. `SEWR_DEPENDS` is under
[The rules that bite](#the-rules-that-bite).

## A definition package

The template: [sewr-def-example](../examples/packages/sewr-def-example), a
DNS aliases page over dnsmasq's CNAME records.

**1. The definition**, `root/usr/share/sewr/ext.d/ID.json`. Data only:
nothing in it is run, rendered as HTML or followed as a link. A page with
a form over a UCI config looks like this:

```json
{
	"sewr": 2,
	"id": "cname",
	"guards": {
		"dnsmasq": { "file": "/usr/sbin/dnsmasq" },
		"config": { "uci": "dhcp" }
	},
	"contribute": [
		{
			"slot": "menu",
			"when": ["dnsmasq", "config"],
			"title": "DNS aliases",
			"group": "Network",
			"blocks": [{ "type": "form" }],
			"form": {
				"config": "dhcp",
				"sections": [
					{ "title": "Aliases", "type": "cname", "add": { "label": "Add an alias" }, "remove": true,
					  "fields": [ { "option": "cname", "label": "Alias", "type": "text", "required": true, "validate": "hostname" }, … ] }
				]
			}
		}
	]
}
```

Save stages the changes; the bar applies them with rollback, as on
sewr's own pages. Besides forms, a page can show tables, values and
charts from **sources** (read calls: ubus methods, files, read-only
commands) and **buttons** (actions). Besides `menu`, a definition can add
to slots on sewr's own screens: a protocol on Interfaces, a kind of
device, options on a Wi-Fi network, a card on the Overview, a column or
a button on a built-in list, a button on a built-in page.

Where to look things up:

- the keys of pages, blocks, sources, buttons and forms, with an
  annotated example: [docs/extensions.md](extensions.md#reference-the-format-as-built)
- the slots, widgets and validators, guards, limits and how a client
  checks a definition: [docs/extensions.md](extensions.md) (the reference;
  its "as built" sections are implementation notes you can skip)
- the definition's JSON Schema, for an editor: [api/ext/format-2.json](../api/ext/format-2.json)
- sewr's own packages, all definitions: [packages](../packages)

**2. The ACL**, `root/usr/share/rpcd/acl.d/ID-sewr.json`: one group,
`ID-sewr`, granting what the definition calls. rpcd checks every call
against it; the clients show only what the session may use. A form over
a config needs `uci` access to it and sewr's apply. rpcd's `uci` grants
are per whole config: `cname-sewr` below may read and change all of
`/etc/config/dhcp` (DHCP and DNS settings too), not only the aliases, so
its description says so.

```json
{
	"cname-sewr": {
		"description": "DNS aliases (…): the dhcp config (read access); changing it, applied with rollback (write access). …",
		"read":  { "ubus": { "uci": [ "get", "changes" ], "sewr": [ "pending" ] }, "uci": [ "dhcp" ] },
		"write": { "ubus": { "uci": [ "set", "add", "delete", "order", "revert" ], "sewr": [ "apply", "confirm", "rollback" ] }, "uci": [ "dhcp" ] }
	}
}
```

A definition that only adds fields to sewr's own screens (a kind of
device, a protocol) may need no ACL of its own: what it writes, sewr's
screen's group already grants (`sewr-def-veth`).

**3. Check it.** The checker the clients run, the definition's schema
and the ACL group rule, as the build runs them:

```sh
node ui/tools/sewr-ext-check.ts ../my-feed/sewr-def-foo
# with sewr's own packages: a page key or file name another package has
node ui/tools/sewr-ext-check.ts packages/* ../my-feed/sewr-def-foo
```

It prints a line per problem, saying whether the client would refuse the
whole definition or leave out one contribution, and exits 1. A text
without a translation key, or a key that doesn't begin with the
definition's id, is a warning: a line too, but the check passes.

**4. Run it in the dev container:**

```sh
./dev.sh up --pkg ../my-feed/sewr-def-foo
```

Open `http://127.0.0.1:8188/ui/` (root, empty password): the page is in
its group of the menu, at `#/p/ID`. The package's `root/` files are
linked into place, so an edit to the definition shows on the next page
load; `./dev.sh reload` after adding or removing a file or changing an
ACL. `up` says which of the package's dependencies the image hasn't; its
pages then stay hidden by their guards (`./dev.sh shell`, then `apk add`
the backend, to see them).

**5. Build it** with the SDK, as for sewr's own packages
([CONTRIBUTING.md](../CONTRIBUTING.md#a-package-in-another-feed)). The
`.apk` files land under the SDK's top, in `bin/packages/ARCH/FEED/`:
sewr's in `.../sewr/`, yours in your feed's. `./dev.sh pkg` installs
built packages into a clean container, as on a router; it has no sewr,
so pass sewr's packages too (from sewr's checkout, `SDK` the SDK's top):

```sh
./dev.sh pkg $SDK/bin/packages/*/sewr/sewr-[0-9]*.apk $SDK/bin/packages/*/sewr/sewr-web-*.apk \
	$SDK/bin/packages/*/myfeed/sewr-def-foo-*.apk
```

## An app package

The template: [sewr-app-example](../examples/packages/sewr-app-example), a
Clock page that sets the router's clock from its NTP servers now, with
its own rpcd plugin, `example-sewr`.

**1. The plugin**, `root/usr/share/rpcd/ucode/ID-sewr`: a ucode script
returning its object's methods. rpcd loads every file in that directory.

```js
'use strict';

import { readfile } from 'fs';

const STATUS_INVALID_ARGUMENT = 2;
const NAME = /^[A-Za-z0-9_]{1,64}$/;

function fail(req, status) {
	req.reply(null, status);
	return null;
}

function get_thing(req) {
	const name = req.args.name;
	if (type(name) != 'string' || !match(name, NAME))
		return fail(req, STATUS_INVALID_ARGUMENT);
	// … read, work out, answer plain values
	return { name, state: 'up' };
}

return {
	'foo-sewr': {
		get_thing: { args: { name: '', ubus_rpc_session: '' }, call: get_thing },
	},
};
```

- **One self-contained file.** Import ucode's C modules (`fs`, `uci`,
  `ubus`, `log`) but no other `.uc` file. Every rpcd reload leaks a file
  descriptor per plugin file and per imported ucode module, and rpcd stops
  loading plugins at 1024 ([rpcd-fd-leak.md](rpcd-fd-leak.md)); each
  package install reloads rpcd. sewr's own modules aren't an interface
  either: copy what you need. ucode has fixed the leak, but no OpenWrt
  release has that ucode yet; until sewr's oldest supported release does,
  a plugin too big for one file splits as
  [below](#a-plugin-in-several-files).
- **Declare each argument's type by what is sent**: `""` for strings (`[]`
  for lists), and `0` only for a param a definition's `types` marks `int`;
  rpcd refuses any other type
  ([What a plugin receives](extensions.md#what-a-plugin-receives)).
- **Declare `ubus_rpc_session`** on every method: uhttpd adds it to every
  call, and a ucode method refuses an argument it doesn't declare.
- **Check every value as data** before it's in a path or a command, and
  run commands with a fixed argument vector, never through a shell. Your
  object's ACL is the only thing between a login and what it runs.
- **Hand the clients plain values.** What's particular to your backend
  (a file format, a state worked out from a tool's output, an age) is
  worked out here, never in a definition.
- **Something slow** (seconds) runs through rpcd's `file exec`, deferred:
  the method returns `req.defer()` and answers from the callback. `file`
  is rpcd's own object, so the call goes on a ubus connection of the
  plugin's own (`connect()` at load), with `defer`: a plain call from
  inside rpcd would wait for rpcd, which is waiting for the plugin. Guard
  the call and the callback with `try`, so that an error still answers
  (UNKNOWN_ERROR) and clears your busy flag. The template's `sync` does
  all of it, with busy while one runs. rpcd answers any call itself after
  30 s.

Read-only methods that a definition's sources call must be named with a
read word (`get`, `list`, `status`, `info`, `dump`, `show`, `read`,
`stat`, `query`, `count`, `lookup`…, alone or followed by `_` or a
capital: `get_service`); anything else only a button may call
([docs/extensions.md](extensions.md#whats-checked)).

**2. Its answers follow sewr's error convention**
([api/README.md](../api/README.md#errors)), so the clients tell outcomes
apart without knowing your method:

- a ubus status when the call itself is wrong or impossible:
  INVALID_ARGUMENT (2), NOT_FOUND (4), NOT_SUPPORTED (8), TIMEOUT (7),
  UNKNOWN_ERROR (9). Never PERMISSION_DENIED: that's rpcd's.
- `{ "refused": "code", …details }` in an OK reply when a valid request
  is declined by a rule (nothing done): a short lower-case code, never a
  sentence. The clients say "The router refused it (code)".
- `{ "refused": "busy", "what": "command" }` (or `job`, `session`,
  `limit`, `queue`) for what goes away by itself.
- anything else is the result.

**3. The ACL**: the group `ID-sewr` grants your object's read methods
for `read` and the rest for `write`, plus whatever else the definition
calls (above). Say in its description what each grant allows, in terms
of capabilities, and when a write grant amounts to root.

**4. The definition** calls your object like any other
(`"object": "foo-sewr"`). A call that carries a form value (`{ "row" }`,
`{ "parent" }`, `{ "field" }`: a row's button, a value per row, a
`computed` field's source) or a value the router listed as an input's
choice goes only to the definition's own object, never to `file exec` or
another object, and your plugin checks that value as data
([extensions.md](extensions.md), "Form values in calls").

**5. The contract**, `api/ID-sewr.json` in the package's sources (not
installed): your object's methods in sewr's `sewr-ubus/1` envelope, the
format sewr describes its own objects in
([api/README.md](../api/README.md#the-envelope)): per method its
arguments and result as JSON Schema, the statuses and `refused` codes it
answers, its ACL group and whether it's stable. Start from the template's
[example-sewr.json](../examples/packages/sewr-app-example/api/example-sewr.json).
Check the file, its groups against your ACL file and its methods and
arguments against your plugin:

```sh
P=../my-feed/sewr-app-foo
node ui/tools/ubus-contract.ts --lint $P/api/foo-sewr.json \
	--acl $P/root/usr/share/rpcd/acl.d/foo-sewr.json --source $P/root/usr/share/rpcd/ucode/foo-sewr
```

The plugin is read as text: it finds methods written `name: { args: {
… }, … }`, as the template writes them.

**6. Test it over /ubus**, as a client calls it. The template's
[tests/example-sewr.sh](../examples/packages/sewr-app-example/tests/example-sewr.sh)
is a shell script with curl and jq in the style of sewr's own
(`packages/sewr/tests`): it signs in, calls each method, checks each
reply with jq, and checks what a login granted only read access may
call. Run it in the dev container through `contract.sh`, which records
every call and checks each reply of your object against your contract:

```sh
./dev.sh up --pkg ../my-feed/sewr-app-foo
ROUTER_SH='podman exec -i sewr-dev sh -c' CONTRACT=../my-feed/sewr-app-foo/api/foo-sewr.json \
	packages/sewr/tests/contract.sh http://127.0.0.1:8188 ../my-feed/sewr-app-foo/tests/foo.sh
```

`./dev.sh reload` after changing the plugin or the ACL (rpcd reloads). A
plugin that doesn't compile is missing from `ubus list`, and rpcd logs
nothing: run it with ucode to see why (`./dev.sh shell`, then
`ucode /usr/share/rpcd/ucode/foo-sewr`, which says nothing when it
compiles).

Then check the definition, run it and build it as a def package (steps
3–5 above).

Not in the template yet: chunked uploads (a file sent in pieces, as
sewr's firmware and backup pages do). [api/ubus/procedures.md](../api/ubus/procedures.md)
describes sewr's.

### A plugin in several files

Only while the leak is on routers
([rpcd-fd-leak.md](rpcd-fd-leak.md#status): fixed by ucode 1dd1f88 of
2026-10-16, in snapshots, in no release yet). Once sewr's oldest
supported OpenWrt release has that ucode, plain `import`s of your own
modules are fine and this goes.

rpcd holds open the files it compiles and the `.uc` modules they import,
not a file a plugin reads. So the plugin stays the one file rpcd loads,
and it reads its parts as text and compiles them from strings, as sewr's
own plugin does:

```js
import { readfile } from 'fs';

// outside /usr/share/rpcd/ucode, where rpcd would load each as a plugin
const PARTS = '/usr/share/foo-sewr';
const loaded = {};

// a part, once: a script that returns what it gives
function part(name) {
	if (!match(name, /^[a-z]+$/))
		die(sprintf('not a part: %s', name));
	if (loaded[name] == null) {
		const path = sprintf('%s/%s.uc', PARTS, name);
		const src = readfile(path);
		if (src == null)
			die(sprintf('can\'t read %s', path));
		loaded[name] = call(loadstring(src), null, proto({ part }, global));
	}
	return loaded[name];
}

const peers = part('peers');
```

A part is a script ending in `return { … }`:

```js
import { stat } from 'fs';

const keys = part('keys');   // another part

function list() { … }

return { list };
```

- A part imports ucode's C modules as the plugin does, and gets another
  part with `part()`, never with `import`: that's the leak again.
- Nothing rewrites `export`: a part returns its names. (sewr's loader
  rewrites its own modules' `import` and `export` lines so its tests can
  import them as they are; that's a page of code you don't need.)
- `ucode -c` on a part checks its syntax, as on sewr's own. A part that
  fails at load takes the plugin with it (it's missing from `ubus
  list`) unless the plugin wraps `part()` in `try`.
- Install the parts with the package (`root/usr/share/foo-sewr/`); they
  are read at each rpcd start and reload, so keep them small.

The other way needs nothing on the router: keep several source files and
have the package's Makefile join them into the one plugin file.

## A theme package

The template: [sewr-theme-example](../examples/packages/sewr-theme-example).

**1. The stylesheet**, `src/NAME.css`. It loads after sewr-web's
`base.css`, which lays everything out on the browser's system colours; a
theme only restyles. It may rely only on the names the **theme contract**
lists: regions, role classes, `data-*` and aria hooks, and the CSS
variables (`--bg`, `--fg`, `--accent`, …)
([ui/README.md](../ui/README.md#the-theme-contract); the list as JSON:
[api/theme.json](../api/theme.json)). Anything else in the markup may
change in any sewr-web release.

Light and dark are two rules, each at the start of a line, each setting
`--bg` (the build reads them for the browser's bar colour: a `#hex` or
a colour function, `rgb()`, `hsl()`, `hwb()`, `lab()`, `lch()`,
`oklab()`, `oklch()`, `color()`, `color-mix()` or a relative colour, with
brackets two deep at most, but nothing with `var()` or `currentColor`,
which the bar can't resolve; anything else builds
with a warning and leaves the bar sewr's):

```css
:root {
	--bg: #fbf8f1;
	--fg: #2b2620;
	…
}
:root[data-darkmode="true"] {
	--bg: #1f1c18;
	--fg: #e8e0d2;
	…
}
```

Keep text at WCAG AA (4.5:1) against `--bg` and `--panel`, and form
controls' borders (`--control`) at 3:1.

**2. Build its two files**, before the package (the SDK's build doesn't
make them):

```sh
node ui/tools/sewr-theme-build.ts ../my-feed/sewr-theme-foo/src/foo.css \
	--label Foo --out ../my-feed/sewr-theme-foo/htdocs/ui/themes
```

It writes `foo.css` and `foo.json` (`{ label, bg: { light, dark } }`),
warns about selectors the contract doesn't list, and fails without either
`--bg`. Keep `htdocs/` out of git.

**3. Run it:** `./dev.sh up --pkg ../my-feed/sewr-theme-foo`, then pick it
under Look on System → sewr settings. An edit shows after building again and reloading the
page (the web UI may show its cached copy once); `./dev.sh reload`
remakes the list of themes after adding one.

### A look from a design system or component kit

Port the look, not the code: a theme is CSS over sewr-web's markup, so
what carries over from a kit is its values and habits (palette, spacing
unit, rules, type, markers), written against the contract. sewr tried
the other ways in; none is a theme:

| Way in | Tried with | Verdict |
|---|---|---|
| CSS only | Tacit, Vanilla, SRCL | The way: each became a theme (SRCL's is Sacred) |
| Web components | Carbon | No |
| Headless behaviour | React Aria | No, not for a select alone; a select's open list is CSS (`appearance: base-select`, see Selects in the contract) |
| A full React kit | Astryx | No: a second web UI, too big for a router (its look alone, in CSS, is [sewr-theme-astryx](../packages/sewr-theme-astryx)) |

Its fonts don't come along (no web fonts: pick the nearest system
stack). What its components draw with extra markup is redone as CSS on
sewr's markup, and most of it can be. Tacit and Vanilla are classless
sheets; [sewr-theme-sacred](../packages/sewr-theme-sacred) is a
component kit's look,
[SRCL](https://github.com/internet-development/www-sacred)'s (MIT), a
terminal's:

- **A character grid.** Monospace for everything (`--font-body:
  var(--font-mono)`), one line's height as the unit (`--space` a quarter
  of it, `--pad` and `--flow` one), widths in `ch`, `--radius: 0`, and
  buttons and fields two lines tall.
- **Frames with titles.** A card framed by an `--edge` border, its `h2`
  set into the top edge: a negative top margin of the card's padding
  plus half a line and half the edge, `width: fit-content`,
  `margin-inline: auto`, `--bg` behind it. Not every card has an `h2`,
  so the rule is `.card > h2:first-child`.
- **Drawn controls.** Checkboxes and radios with `appearance: none`, a
  character in their `::before` when checked (`╳`, `●`); a `.spinner`
  (an empty `span`) a braille dot stepping round through `content` in
  keyframes, in place of base's ring (Chromium animates `content`; check
  other browsers).
- **A highlight for what's current.** `--tint` opaque, behind the
  menu's current link (the marker, under the links' text), the chosen
  tab, the chosen search result; with `--fg` on it at AA (base sets a
  chosen result's grey text back to the text's colour).
- **A terminal's colours.** Choose from the 16 ANSI colours, the
  256-colour cube and the grey ramp, as SRCL does, and still check AA:
  SRCL's own light greys are too faint for a field's edge.

## The rules that bite

- **ACL groups are `ID-sewr`**, ID one of the package's own definition
  ids, and the build fails otherwise. Installing a package must never
  widen what an existing login may do: a group named `sewr-…` would reach
  every login granted `sewr*`. An administrator grants yours per login
  (`list read 'foo-sewr'`); root has it anyway.
- **Guards: shown only when the backend is there.** Give every
  contribution a `when` naming guards for what it needs: a `file`, a
  `uci` config, a `ubus` object, a kernel `module`, a netifd protocol
  handler. With one absent the contribution is hidden, silently; a
  package installed without its backend shows nothing and breaks
  nothing. Guards need no ACL grant.
- **Floors with apk.** A def or app package depends on the sewr that has
  what the router answers (`sewr-ext`, the guard kinds it names) and
  conflicts with the sewr-web releases whose checker doesn't know
  everything it uses. Never depend on sewr-web: a router may run only
  the terminal client.

  ```make
  SEWR_DEPENDS:=sewr (>=0.1.0), !sewr-web (<0.1.0), foo (>=0)
  ```

  Raise the sewr-web floor when you start using a slot, widget, key or
  validator a later sewr-web added, the sewr floor when you name a guard
  kind or feature a later sewr added. Every dependency needs a version
  (`(>=0)` for any). A theme depends on `sewr-web (>=X)`, the first that
  has every contract name it uses. How sewr's versions move:
  [versioning.md](versioning.md).
- **A client leaves out what it doesn't know**, and says so: an older
  sewr-web shows the rest of your definition and a line for what's
  missing. A fault (a name out of its character set, a limit passed, a
  call to `sewr*`) refuses the whole definition. `sewr-ext-check` tells
  you both before a router does.
- **Labels and translation.** Every label, help and message, in a
  definition or a plugin's reply (`notes`, `error`), choice and `map`
  labels included, may be a string or `{ "text": "…", "key": "foo.run" }`
  (a key: at most 64 of a-z 0-9 `.` `_` `-`, your definition's id, a dot
  and a name of its own). Translation isn't built yet; clients show
  `text` (every release: no floor needed). Keys now save a pass later,
  and give a tab an address that no language changes (`?tab=foo.history`).
  `sewr-ext-check` warns on each text without one. Keep column labels short (about 10 characters):
  narrow screens show rows as label: value lines.
- **Page titles**: a page whose title a built-in page has is left out.
- **Plugins are one file** (the fd leak, above), and nothing in a
  definition is code.
- **rpcd's `file exec` answers `code: 0` for a command a signal ended**
  (busybox `ntpd -q` giving up, a `timeout`): it reports exit statuses
  only. Don't take 0 as success from such a command; the template's
  `sync` reads ntpd's output instead.

## Run every check

[examples/packages/check.sh](../examples/packages/check.sh) runs all of
the above on package directories: the definitions and ACLs, alone and
with sewr's packages; what a def or theme package may ship; an app's
contract files; a theme's build; and with `--container`, in the dev
container, the definitions listed and their guards present, each app's
`tests/*.sh` with its replies checked against its contract, each theme in
the list of themes. `--e2e` adds the web smoke test, which opens every
page, yours among them (`pnpm -C ui install` and `pnpm -C ui build:web`
first).

```sh
examples/packages/check.sh --container ../my-feed/sewr-def-foo ../my-feed/sewr-app-foo
```

It starts a dev container of its own, `sewr-check` on port 8189, so a
`sewr-dev` you have running is left alone; `NAME` and `PORT` choose
another. It's removed at the end unless `KEEP_UP=1`.

## Building with the SDK

Building works as for sewr's own packages: add sewr's feed as `sewr` and
yours, `./scripts/feeds install`, `make package/NAME/compile`
([CONTRIBUTING.md](../CONTRIBUTING.md#a-package-in-another-feed)). With
both feeds as `src-link` lines nothing else is needed: no default feeds,
no network. Verified with the x86-64 25.12 SDK, building sewr, sewr-web and
the three templates from a copy of `examples/packages` and installing the
`.apk` files with `./dev.sh pkg`. What bites:

- `./scripts/feeds install -p sewr -a` installs sewr's own packages only:
  the templates' `Makefile.example` is invisible to the feed scan, so a
  copy of yours keeps a template's name without being shadowed (as long as
  its Makefile is named `Makefile`).
- The SDK image has no Node, so the build doesn't run `sewr-ext-check`:
  it prints `NAME: definitions not checked: install Node.js 22.18 or later
  for sewr-ext-check` and checks only the ACL group names (in Python),
  failing on a bad one. Run `sewr-ext-check` yourself before building.
- A theme's `htdocs/ui/themes/` files are built beforehand with
  `sewr-theme-build` (Node, on your machine); the build fails without
  them. sewr-web's files likewise: `pnpm -C ui build:web` in sewr's
  checkout.

The build refuses a def or theme package that ships anything else.
