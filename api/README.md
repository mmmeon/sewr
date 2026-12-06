# sewr's API contract

Machine-readable descriptions of what sewr's rpcd objects take and answer,
for client authors and for package authors who write their own `ID-sewr`
object, and what a package gives the clients. Steps 2 and 4 of
`docs/developer-api.md`.

- `ubus/<object>.json`: one file per ubus object, in the envelope below
- `ubus/envelope.schema.json`: the envelope as JSON Schema (draft 2020-12)
- `ubus/procedures.md`: what spans several calls (apply, uploads, jobs,
  backup, firmware), with timings and the constants they come from
- `AUDIT.md`: inconsistencies found while writing these, with proposed fixes
- `ext/format-2.json`: the schema of a definition file (`ext.d`), generated
  from the clients' checker; [ext/README.md](ext/README.md) says how the
  two differ
- `theme.json`: the theme contract's names (classes, attributes,
  `data-state` values, variables), generated from the list
  `ui/tools/theme-contract.ts` holds; `ui/tools/sewr-theme-build.ts`
  checks a theme against it

`ui/core/test/api-schema.test.ts` keeps the files in step with the plugins
(method and argument names and types, ACL grants) and checks the replies
recorded from a dev container against them. The recordings cover 25 of
the 87 methods, reads only (what the pages load when they open); the
other methods' result schemas are checked against the code by reading
it, not by a test. `ui/tools/client-api.ts` makes `@sewr/client`'s
types from these files (`ui/client/src/contract.ts`, kept current by
`ui/client/test/api.test.ts`).

## Calling a method

Every method is a ubus call over uhttpd's `/ubus` (JSON-RPC 2.0):

```
{"jsonrpc":"2.0","id":1,"method":"call","params":[SESSION,"sewr-cron","crontab",{"user":"root"}]}
```

The JSON-RPC `result` is `[status]` or `[0, data]`. `data` is what a file
here calls `result`; `status` is a ubus status (below).

## The envelope

```jsonc
{
  "format": "sewr-ubus/1",
  "object": "sewr-cron",               // the ubus object
  "package": "sewr",                   // the OpenWrt package that installs it
  "source": "packages/…/sewr-cron",    // optional: where the plugin is
  "description": "…",
  "see": ["procedures.md#…"],          // optional
  "$defs": { "name": { /* JSON Schema */ } },   // shared by the methods
  "methods": {
    "crontab": {
      "description": "…",
      "acl": [{ "group": "private-sewr-secret-cron", "access": "read" }],
      "stability": "stable",           // or "experimental" with
      "stability_note": "…",           // a one-line reason (required then)
      "effects": ["reads-secrets"],    // optional, see below
      "args": { /* JSON Schema of the call's arguments */ },
      "result": { /* JSON Schema of data in [0, data] */ },
      "statuses": [{ "status": 4, "name": "NOT_FOUND", "when": "…" }],
      "refused": [{ "code": "…", "when": "…" }],
      "errors": [{ "at": "/error", "when": "…" }],
      "notes": ["…"],
      "see": ["procedures.md#…"]
    }
  }
}
```

- **args**: an object schema whose `properties` are exactly the arguments
  the method declares (an rpcd ucode plugin refuses anything else) and
  `additionalProperties: false`. `required` lists what the method can't do
  without. An argument added by the transport carries `"x-injected"`:
  `ubus_rpc_session` is `"x-injected": "uhttpd"` (uhttpd puts the caller's
  session there); clients never send it, and every method of a ucode plugin
  that's called over HTTP has to declare it.
- **result**: the reply's `data`. Variants are `anyOf` branches, each with a
  `title` naming the outcome. Result schemas are closed
  (`additionalProperties: false`) to say exactly what this version sends;
  a client must still ignore members it doesn't know, since a minor version
  may add some (`docs/versioning.md`).
- **statuses**: each non-zero ubus status the method itself can answer, and
  when; `"uncertain": true` on a TIMEOUT after which rpcd may still carry
  the call out (Errors, below). The statuses every method can answer (below) are repeated only
  where the method has a cause of its own for one (a missing argument it
  checks itself, a timeout of a call it makes).
- **refused**: each `{ "refused": code }` the method can answer inside an OK
  reply: a valid request refused by a rule (busy included). `code` is the
  value of `refused`: a short lower-case string (Errors, below).
- **errors**: each place in the result (`at`, a JSON pointer; `*` for every
  item of a list) that can carry free text for a person to read, and when.
  Free text isn't a contract: don't match on it.
- **acl**: the groups that grant the method, with `read` or `write` access
  (rpcd's ACL sections). A login needs one of them. As in LuCI, `read`
  is what shows state and `write` what changes the router; methods that
  watch the LAN's users or read secrets are in `private-sewr-watch-*` and
  `private-sewr-secret-*` groups, which a `sewr*` grant doesn't match
  ([docs/api.md](../docs/api.md#logins-and-acls)).
- **stability**: `stable` (meant to stay; a change follows
  `docs/versioning.md`) or `experimental` (expected to change, with why).
  While the package is 0.x both may change in a minor version; stable ones
  only for a reason AUDIT.md gives.
- **effects** (optional): `changes` (changes the router's configuration,
  files or processes at once, with no rollback; temporary upload files
  and the plugin's own state don't count), `rollback` (changes the router
  at once, restored after a timeout unless confirmed), `root-equivalent` (the grant amounts to root), `reboots`,
  `flashes` (writes firmware), `holds-rpcd` (rpcd answers nothing else while
  it runs), `disconnects-clients` (Wi-Fi clients drop), `reads-secrets`
  (the reply can hold passwords, keys or tokens), `long-running` (starts
  something that outlives the call).
- **notes**: side effects and anything a client needs that the schemas
  can't say.

### Schemas: the subset used

The schemas use a subset of JSON Schema 2020-12 so a small validator
(`ui/tools/json-schema.ts`, no dependencies) can check them:
`type` (one or a list), `enum`, `const`, `properties`, `required`,
`additionalProperties`, `patternProperties`, `propertyNames`,
`minProperties`, `maxProperties`, `prefixItems`, `items`, `minItems`,
`maxItems`, `minimum`, `maximum`, `exclusiveMinimum`, `exclusiveMaximum`,
`minLength`, `maxLength`, `pattern`, `anyOf`, `oneOf`, `allOf`, `not`,
`if`/`then`/`else` and `$ref` to `#/$defs/…` in the same file. `title`,
`description`, `default`, `examples`, `$comment` and `x-…` keys are
annotations. Lengths count UTF-16 code units in the validator and bytes on
the router; the limits given are the router's, in bytes.

### For app authors

Any JSON Schema 2020-12 validator reads these files (`envelope.schema.json`
for the envelope, a method's `args` and `result` with the object file as
the root for `$ref`s); sewr's own, for the subset above, is
`ui/tools/json-schema.ts`. Use the same format for your own `ID-sewr`
object: `api/ID-sewr.json` in your package's sources (not installed),
`"package"` your package. The envelope schema is general: nothing in it
is sewr's. Follow the error convention below (Errors).

`node ui/tools/ubus-contract.ts --lint FILE --acl ACL_FILE --source PLUGIN`
holds such a file to most of the rules sewr's are held to: its name, the
envelope, the schema subset, `$ref`s and patterns, status names, the
`refused` codes against the results, the session argument, its ACL
file's grants both ways, and the methods and arguments the plugin
declares. What it doesn't check is the replies: `contract.sh` (below)
with `CONTRACT=FILE` checks those live
([docs/packages.md](../docs/packages.md#an-app-package); the template
`examples/packages/sewr-app-example` has a contract, a test and an ACL
to start from).

## Errors

Every `sewr*` method answers in one of five ways, and an app's `ID-sewr`
object should too. A client tells them apart without knowing the method:

1. **A ubus status** (`[status]`, no data): the call itself was wrong or
   impossible. INVALID_ARGUMENT (2) for an argument that's missing,
   malformed or out of range; NOT_FOUND (4) for a thing the call names that
   isn't there or isn't the caller's (an upload, a backup, a process);
   NO_DATA (5) for nothing to act on; NOT_SUPPORTED (8) for what this
   router can't do at all (no such tool); TIMEOUT (7) for a call that ran
   out of time; UNKNOWN_ERROR (9) for a failure on the router (a command
   or a write that failed; it's logged). sewr's plugins never answer
   PERMISSION_DENIED (6) themselves: that's rpcd's ACL refusal (over HTTP,
   uhttpd's `-32002`). Each method lists its own in `statuses`.
2. **A refusal**, `{ "refused": "<code>", …details }` in an OK reply: the
   request was valid and the router declined it by a rule (the file
   changed since it was read, a confirmation that doesn't match, an image
   not checked yet). Nothing was done. `refused` is a short code from the
   method's `refused` list, never a sentence; the other members are
   structured details listed in the result schema (`wait`, `line`, `max`,
   …). A client that doesn't know a code shows it as a refusal and moves
   on; it never parses text to learn why. A read may refuse too:
   `{ "refused": "unreadable", "max": … }` from `sewr-backup keep`,
   `sewr-cron crontab` and `sewr-system rc_local` (not a file, or longer
   than `max`). One exception to "nothing was done": an upload chunk
   refused as `too_big` or `no_room` deletes the upload it belonged to
   (start again from offset 0).
3. **Busy**, `{ "refused": "busy", "what": "<what>" }`: a refusal that goes
   away by itself. Nothing was done; try again later. `what` says what's
   in the way: `command` (this object runs another of its commands),
   `job` (a package job runs; the reply has it as `job`), `session` (this
   session's last one still runs), `limit` (as many run or wait as the
   object allows), `queue` (the call waited too long behind others and
   wasn't run), `external` (`sewr apply`: an outside tool is arming a
   rollback; procedures.md, Outside rollbacks). Every busy answer has
   this shape, whatever the method.
4. **Uncertain**: TIMEOUT from a method whose `statuses` entry for it has
   `"uncertain": true`: its work can still start or end after rpcd's 30 s
   (`sewr apply`, `confirm`, `rollback`; `sewr-backup restore`,
   `factory_reset`; `sewr-firmware upgrade` and an image's first chunk;
   `sewr-packages start`, `start_untrusted`, `stop`; `sewr-monitor kill`,
   `scan`; `sewr-cron set_crontab`). rpcd may still carry the call out
   after it answered: ask before assuming either way (each entry says
   what to ask: `sewr pending`, `sewr-firmware status`, `sewr-packages
   job`, …). A TIMEOUT from another method came from a read, a check or
   work that ends with the call: try again if you need its answer.
5. **A result**: anything else. A result may hold a part that couldn't
   be had, as `{ "error": "<code>", "detail"?: "…" }` in that part's place
   (one of `sewr-monitor policy`'s two command runs, one `ext.d` file of
   `sewr-ext list`). `error` is a code from the method's schema, `detail`
   text for a person.

Text for people rides only in members a client never has to parse:
`detail`, `output` (a command's output), `messages`, `stdout`, `stderr`;
each method lists them under `errors`. Don't match on them.

A router that can't run anything more until it restarts answers the
methods that would act with a refusal before anything else is checked
but the arguments: `{ "refused": "restarting", "rebooting": true | false }`
(`sewr-backup`, after a restore or a reset) and `{ "refused": "upgrading" }`
(`sewr-firmware`, while an upgrade runs).

An app plugin follows the same: statuses for bad calls, `{ refused }`
with its own codes for rules, busy as above, every code listed in its
schema's `refused`.

## Discovery: `sewr info`

Any signed-in login (the `sewr` ACL group; not the anonymous session) can
ask what this router's sewr has, in one cheap call:

```
{ "version": "0.1.7-r1", "api": 1,
  "objects": ["sewr", "sewr-backup", …, "wireguard-sewr"],
  "ext": { "format": 2, "guards": ["netifdProto", …], "features": ["hostapd:sae", …] } }
```

- `version`: sewr's package version (`dev` in the dev container; null if
  unreadable).
- `api`: the contract's version. `api` is 1: the error convention above.
  It's raised only by a change an existing client would misread (a
  method, argument or reply member removed, renamed or changed in
  meaning: what `docs/versioning.md` calls major, a minor while sewr is
  0.x). Additions don't raise it: look for a method in `objects` (and
  ACL access with `session access`), and ignore members you don't know.
  The constant is `API` in `rpcd/ucode/sewr`; a test holds this paragraph
  to it.
- `objects`: the sewr objects ubus has right now, sorted: `sewr`,
  `sewr-*`, and packages' `ID-sewr`. A part that failed to load is
  missing, so this is what's callable, not what's installed.
- `ext`: what the router knows of definitions: the `format` its `ext.d`
  is specified for, the guard `kinds` `sewr-ext guards` answers and the
  `features` a feature guard may name (`ucode/sewr/ext.uc`).

What's not there, by design: slots, widgets, validators, field types and
formats. The router hands out `ext.d` files without reading them; each
client (sewr-web, the terminal client) checks definitions against its
own vocabulary and reports its own. A package that needs a slot or widget
pins the clients with apk floors (`docs/versioning.md`), not the router.

## What every method can answer

Besides each method's own `statuses`:

| Status | Name | When |
|---|---|---|
| 2 | INVALID_ARGUMENT | an argument the method doesn't declare, or of another type than declared (rpcd's ucode bridge checks both before the plugin runs). Integer arguments are 32-bit: a JSON number past 2^31-1 arrives as INT64, which rpcd refuses for an integer argument |
| 7 | TIMEOUT | rpcd's own 30 s limit per request (`rpcd -t`) ran out |
| 9 | UNKNOWN_ERROR | the plugin threw (it's logged) |

and, from uhttpd, JSON-RPC errors instead of a result: `-32002` (access
denied: the session has no grant, or has expired), `-32000` (object not
found: the plugin isn't loaded), `-32601` (method not found).

ubus statuses: 1 INVALID_COMMAND, 2 INVALID_ARGUMENT, 3 METHOD_NOT_FOUND,
4 NOT_FOUND, 5 NO_DATA, 6 PERMISSION_DENIED, 7 TIMEOUT, 8 NOT_SUPPORTED,
9 UNKNOWN_ERROR, 10 CONNECTION_FAILED.

## Conventions and what's unverified

- Numbers are integers unless a schema says `number`. Times are the
  router's clock in epoch seconds (`now`, `since`, `started`, `ended`,
  `updated`) or seconds from now (`remaining`, `holdoff`, `wait`, `age`).
  A reply with an absolute time has `now` beside it, the router's clock
  as it answered (`sewr-firmware info`, `upgrade`, `status`; every
  `sewr-packages` reply with a job or the lists): compare with that, never
  with the client's clock. `sewr pending` gives only durations (rpcd's
  timer is monotonic). `sewr-monitor processes`' `start` is clock ticks
  since boot, an identity `kill` takes back, not a time.
- `size` is a whole thing's bytes (a file, an archive, an image, a
  package installed, a job's output); bytes so far are `received` (an
  upload) and the offset to ask for next is `next` (`backup_read`,
  packages `job`).
- An optional string argument sent as `''` is taken as absent (a new
  login's `section`, its `password` or `user` kept, cron's `user` root,
  packages `start`'s `name` and `upload`, `job`'s `id`). A required one
  missing is INVALID_ARGUMENT, whatever the method.
- An argument with a `default` in its schema may be left out; it's taken
  as that value.
- A list is a JSON array of objects (`[{ name, … }]`), never a map whose
  keys are names or numbers (`processes`' `users`, `helpers`' `modules`,
  firmware `check_upload`'s `tests`).
- A `version` of a text file is `LENGTH-FNV1A` (`46-e382b5ce`,
  `common.uc` `version()`): send it back unchanged to write the file.
- Ids handed out by the plugins (uploads, backups, jobs, apply tokens) are
  32 lower-case hex digits. `boot_id` (`sewr apply`, `sewr notices`) is
  the router's boot id, a UUID (null if unreadable): another one means
  the router restarted in between.
- **Null members arrive as null.** rpcd's ucode bridge sends a member set
  to `null` as `null`, in an object as in a list (checked on the dev
  container, OpenWrt 25.12, with a test plugin answering `{ a: 1, b: null,
  c: [1, null] }`). So a member the code always sets is required in the
  schemas, nullable where it may be null (an LED without a readable
  brightness, an unknown version); only members the code sometimes leaves
  out are optional.
- **No object returned is NO_DATA.** A ucode method returning null, or
  anything but an object, reaches the client as status NO_DATA (5) (the
  same check). No sewr method does that any more (`tables`, `helpers`
  answer `{ missing: true }`).

## Calls without a session

uhttpd adds the caller's session (`ubus_rpc_session`) to every call; a
call made otherwise (the `ubus` command on the router, another rpcd
plugin) has none, and its ACL is the caller's own business (root's). The
methods that act for a session refuse such a call with INVALID_ARGUMENT:
`sewr apply` (it applies the session's staged changes), `sewr-diag run`
(one run per session) and every upload (`upload`: an upload belongs to
the session that started it, so none can start; `check_upload`,
`discard`, `restore`, `upgrade` and `start`'s `install_file` then find
none: NOT_FOUND). The other methods answer as they would over HTTP.

## Checks a schema can't carry

The schemas say types, names, lengths and patterns. What else holds:

- rpcd checks argument names and types before the plugin runs: an
  argument the method doesn't declare, or of another type, is
  INVALID_ARGUMENT, whatever the schema's `additionalProperties`. Integer
  arguments are 32-bit (a number past 2^31-1 arrives as INT64, which rpcd
  refuses), which is why `kill`'s `start` is a string of digits.
- Byte limits are the router's: `maxLength` in the schemas counts UTF-16
  code units in the validator, bytes on the router. Text past a limit in
  bytes but under it in characters is refused.
- A first upload chunk's `size` must be at least its data's bytes, and
  every later chunk's `offset` the upload's `received`: the schemas only
  say both are integers.
- A confirmation's host name (`sewr-backup restore`, `factory_reset`,
  `sewr-firmware upgrade`) is the router's at the time of the call; read
  it from `sewr-backup reset_info` or `sewr-firmware info` right before
  (there's no object-wide way to ask, and it may change with an apply).
- Which arguments go together: packages `start`'s `name`, `names` and
  `upload` per action, logins `set`'s `password` or `user` (not both, one
  of them for a new login), backup `restore` only for an upload
  `check_upload` found valid since its last chunk. Each schema's
  descriptions and `statuses` say so in words.
- Versions of text files (`LENGTH-FNV1A`) and ids (32 hex digits) are
  opaque: send back what the router gave, never one made up.

## Checking the contract live

`packages/sewr/tests/contract.sh URL [SCRIPT...]` runs the plugin test
scripts against the dev container with every `/ubus` call recorded (a
stand-in `curl` first on PATH), then checks each `sewr*` reply with
`ui/tools/ubus-contract.ts`: a status the method lists (or one every
method can answer), an OK reply that fits its result schema, arguments it
took that fit its args, and refusal codes it lists. It prints how often
each method answered and fails on any mismatch. `writes.sh` calls over
`/ubus` what the other scripts check only through a harness on the
router, so every method but `sewr-backup factory_reset` (NOT_SUPPORTED in
the dev container, which has no overlay to erase) answers OK at least
once. Calls the scripts make through a harness on the router aren't over
`/ubus` and aren't checked.
