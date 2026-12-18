# Versioning

## sewr and sewr-web: semver

`PKG_VERSION` in `packages/sewr/Makefile` (the router side) and
`packages/sewr-web/Makefile` (the web UI) follows [semver](https://semver.org/), each
package versioned on its own. `PKG_RELEASE` counts packaging-only changes
and goes back to 1 whenever `PKG_VERSION` changes. The package version
reads `X.Y.Z-rN`.

sewr's public interface, which its clients (the web UI, the
terminal client, other packages' definitions) rely on:

- the ubus API of its rpcd plugins (`sewr-*` objects, methods, arguments,
  results, error codes) and the ACL groups, which the terminal client and
  other tools call; `sewr-ext` among them, with the guard kinds and
  features it answers
- where other packages install their definitions (`/usr/share/sewr/ext.d`,
  docs/extensions.md), which sewr hands out without reading
- the files it keeps on the router (config, keep lists, its version file,
  and the note and notice of an apply left unconfirmed by a restart in
  `/etc/sewr/unconfirmed/`, whose format a later sewr still reads or
  drops)
- what outside tools write for it: the format of an outside rollback's
  file (`/var/run/sewr/external/TOOL.json`, its fields and their rules)
  and the helper `/usr/libexec/sewr/external-rollback`, its verbs,
  options and exit codes (docs/api.md, Outside rollbacks)

Choosing the bump:

- **major**: something that used this interface stops working, e.g. a
  removed or renamed method, a changed result shape, a guard kind dropped
  or changed in meaning, an ACL group removed (logins granted it lose
  what it gave), or a stored file that needs migrating
- **minor**: a new feature or page, a new method, a new optional argument
  or field, or a new guard kind or feature
- **patch**: a fix or a visual change that leaves the interface alone
- **`PKG_RELEASE` only**: the code is unchanged, only its packaging changed
  (Makefile, install scripts)

While a package is 0.x, breaking changes bump the minor and everything
else bumps the patch. sewr goes to 1.0.0 once the ubus API is meant
to stay stable for outside clients.

sewr-web's interface is what users see: its URL and the definitions it
renders (format 2: its slots, widgets, field types, formats, validators,
placeholders and the catalogue's names). The same bump rules apply to
it: a slot, widget or validator added is a minor version; one removed or
renamed, a major one.

sewr-web requires the lowest sewr that has what it calls
(`SEWR_DEPENDS:=sewr (>=X.Y.Z)`). Raise it when the web UI starts
using a new method or field, and release sewr first.

The clients, not sewr, read and check ext.d definitions: one format
number (`"sewr": 2`), and what else a definition needs is read from what
it uses. A client that doesn't know something a contribution uses (a
slot, a widget, a key in it) leaves that contribution out, says so, and
shows the rest; a new top-level key, or a change an older client would
misread rather than leave out, is a new format. A definition package
(`sewr-def-veth`, `sewr-app-ddns`, …) mustn't require sewr-web, since a router may run
only the terminal client, so it conflicts with the sewr-web releases
whose checker doesn't know everything it uses, and depends on the sewr
that has `sewr-ext` and the guards it names: `SEWR_DEPENDS:=sewr
(>=X.Y.Z), !sewr-web (<A.B.C)`. apk then installs it without sewr-web,
refuses it next to an older sewr-web, and refuses downgrading sewr-web
below A.B.C while it's installed. Raise A.B.C when a definition starts
using something new to the clients, X.Y.Z when it names a guard new to
sewr, and release sewr-web or sewr first. The SDK wants a version on
every dependency (`name (>=0)` when any version does). The terminal
client can't be held to a version by a package: it leaves out what it
doesn't know and says so, and compares the router's sewr version
(`sewr-ext list`) with the sewr floor of the sewr-web it was built with
(older: the router's sewr is too old) and with the sewr it was built with
(a later major, a later minor while sewr is 0.x: the terminal may be too
old for it).

What an older checker refuses rather than leaves out (a text input's
`type`, `validate`, `maxLength` and `placeholder` on an input) is not left
out by it: the whole definition is refused, and an older terminal client
loses all of the package's pages. A package that uses it needs the
`!sewr-web (<A.B.C)` floor of the release that has it.

A text's kind and parts (docs/extensions.md, Kinds of text) are of
both: a `kind` in a text is a key an older checker doesn't know, so it
leaves out what has it; parts, an array where it wants a string, and a
form field's placeholder in words, it refuses with the whole definition.
A package that uses either conflicts with the sewr-web releases before
the one that knows kinds, `!sewr-web (<0.3.1)`: sewr-app-ddns,
sewr-app-pbr, sewr-app-wireguard, sewr-app-nlbwmon, sewr-app-vnstat2 and
sewr-def-speedtest-monitor do.

A package whose page has an `upload` block (docs/extensions.md, An
upload block) has its plugin import `sewr.upload`, so it depends on the
sewr that installs `/usr/share/ucode/sewr/upload.uc` (every release has:
`sewr (>=0.1.0)`, raised if it starts using something the store added
later) and conflicts with the sewr-web releases before the one that knows
the block (`!sewr-web (<A.B.C)`). An older client leaves out the page with
the block rather than refusing the definition; an older terminal can't be
held off and says a newer one may show it.

A version is never reused: every build that goes to the feed has a higher
version than the last one, or routers won't upgrade to it. Tag the commit
that sets a release as `PKG/vX.Y.Z`, e.g. `sewr/v0.1.0`.

## Themes: sewr-theme-*

A theme package (`sewr-theme-reference`) follows the same semver rules; its
interface is its name (the choice users keep) and its look, so a visual
change is a patch. It requires the lowest sewr-web that loads themes at
runtime, `SEWR_DEPENDS:=sewr-web (>=X.Y.Z)`, raised when the theme starts relying on markup or a class a newer
sewr-web brings; release sewr-web first. sewr-web never depends on a
theme: without one it runs on base.css alone. The listing a theme
installs (`themes/NAME.json`: label, bg) is read by sewr-web, which
ignores what it doesn't know.

What a theme may rely on in sewr-web's markup is part of sewr-web's
interface (ui/README.md, "The theme contract": the regions, the role
classes, the `data-*` and aria hooks and the CSS variables); everything
else in `base.css` and the markup is internal. A change that makes a
listed name or variable go, change its meaning (a `data-state` value, an
element a listed class marks) or move out of the place the contract gives
it is breaking, so a major version of sewr-web (a minor one while it's
0.x); adding one is a minor version, and a theme that uses it raises its
`sewr-web (>=X.Y.Z)`. A fix or a restyle of base.css that leaves the
contract alone is a patch.

## Other packages

- `sewr-def-speedtest-monitor` follows the same semver rules and requires
  the lowest `speedtest-monitor` it works with.
- `sewr-app-wireguard` (WireGuard: its definition, its rpcd plugin and
  its group) follows the same semver rules. Its interface is the
  definition's id and the protocol it gives (`wireguard`), its ubus
  object `wireguard-sewr` (methods, arguments, replies) and its ACL group
  `wireguard-sewr`: a new method or reply field is a minor version, a
  removed or renamed one, or a grant moved from read to write, a major
  one. It depends on `wireguard-tools (>=0)` and on `sewr (>=X.Y.Z)`, and
  conflicts with `sewr-web (<A.B.C)`, the first sewr-web whose checker
  knows a protocol's `children`, `status` and `rowActions`, `generate` and
  `computed` fields and the `key32`, `ipprefix` and `mark` validators.
- `sewr-app-vnstat2`, `sewr-app-nlbwmon`, `sewr-app-ddns` and
  `sewr-app-pbr` are an ext.d definition, an ACL and a small plugin of
  their own object (`ID-sewr`: a row's name or a listed choice checked as
  data, the upstream tool called with fixed arguments) for upstream
  daemons. Their interface is the definition's id, its pages' addresses,
  their ACL group (`ID-sewr`) and that object's methods and replies; a
  change to what the page shows or a new method is a minor version, a
  removed grant or method, a renamed group or a moved page a major one.
  A definition that uses what a sewr-web release added (values or buttons
  per row, choices from a source, checks across fields) conflicts with the
  sewr-web releases before it, as any (above). The old `sewr-def-*`
  names have no upgrade path: remove and reinstall.

- `sewr-def-macvlan`, `sewr-def-veth` and `sewr-def-bonding` are data only
  (an ext.d definition, no ACL) for kinds of device netifd has, each
  depending on its kmod. Their interface is the definition's id and the
  device type's options, which are netifd's.
