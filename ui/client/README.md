# @sewr/client

A client for [sewr](https://github.com/mmmeon/sewr/blob/main/README.md)'s rpcd objects on OpenWrt, for anyone
building their own client (an app, a dashboard, a script) against a router
that runs the `sewr` package. It's the protocol layer of sewr's own web and
terminal clients: the same code, with nothing of their UI.

- calls over uhttpd's `/ubus` (JSON-RPC), one by one or batched, with the
  replies' errors told apart
- sessions: login, logout, `session access` checks
- UCI: reading, staging, and applying with rollback and confirmation, the
  way sewr does it (the procedure, with its retries)
- chunked uploads, package jobs and their output, polling
- typed calls of every `sewr*` method, generated from the contract
  ([`api/ubus/*.json`](https://github.com/mmmeon/sewr/blob/main/api/ubus))

No dependencies. ES modules, for browsers and Node 22.18 or later.

## Install

```sh
npm install @sewr/client
```

TypeScript finds the declarations through `exports` (`dist/index.d.ts`,
with declaration maps into the `src/` it ships). To try a change of your
own, build it from a checkout of sewr's repository instead:

```sh
cd sewr/ui
pnpm install
pnpm build:client          # writes ui/client/dist
cd client && npm pack      # sewr-client-0.1.0.tgz, to npm install in your project
```

## Quick start

```ts
import { isSessionGone, isUncertain, sewrApi, StagedChanges, Ubus, UbusError, Uci } from '@sewr/client';

const ubus = new Ubus({ url: 'https://192.168.1.1/ubus' });
await ubus.login('root', 'secret');            // throws UbusError: wrong password, no answer, …

// what this router's sewr has (any login may ask)
const api = sewrApi(ubus);
const info = await api.sewr.info();            // { version, api, objects, ext }

// a read
const stats = await api.monitor.stats();       // typed from api/ubus/sewr-monitor.json
const zones = await new Uci(ubus).sections('firewall', 'zone');

// stage a change: it belongs to this session until applied
const uci = new Uci(ubus);
await uci.set('system', '@system[0]', { hostname: 'gw' });

// apply it with rollback, and confirm once the router still answers
const changes = new StagedChanges(uci, { timeout: 90 });
changes.subscribe(s => console.log(s.apply.phase));
await changes.apply();                         // resolves when the apply has ended
const a = changes.state.apply;
if (a.phase === 'failed') console.error(a.reason, a.message);
else if (a.phase === 'rolled-back') console.error('rolled back:', a.reason);
```

`StagedChanges.apply()` does what [procedures.md](https://github.com/mmmeon/sewr/blob/main/api/ubus/procedures.md#apply)
asks of a client: it sends `sewr apply`, waits out the holdoff, confirms,
asks `sewr pending` when a reply is lost or the call timed out, and tells
how the apply ended from the router's answers only. With
`confirmBy: 'user'` it waits for your `confirm()` instead (after checking
the router still does what you need), and `rollback()` undoes it. With
`health` (a probe of your own, returning `{ checks: { id: boolean } }`
with what it can't tell for certain left out) it samples before applying
and after the holdoff, `healthGapMs` apart (5 s), each sample within
`healthSampleMs` (10 s), until a sample has every check that passed
before passing (then it confirms) or no sample can end in the window
(`healthWindowMs` after the holdoff, 40 s; 20 s before the rollback at the
latest). A check that never passed and failed with a certain answer in two
samples has stopped working: then it doesn't confirm by itself but waits
for `confirm()` or `rollback()`, with `state.apply.health` saying what
stopped, sampling on until shortly before the rollback and confirming by
itself if everything comes back (`healthMemory` keeps what passed before
by token until the apply ends; another client of the session that finds
it asks instead of confirming; one whose `mine()` says it applied it,
before a reload, samples it but confirms by itself only on a sample with
everything passing, and asks otherwise). With `client` (a short
lower-case name, e.g. your app's) the apply tells the router which client
made it, for its history of applies (`sewr history`); a router's sewr
from before the history refuses the argument, and the apply is sent again
without it. The same steps by hand are
`uci.apply(timeout, client?)`, `uci.confirm(token)`, `uci.rollback(token)` and
`uci.pending()`; then retrying, an uncertain TIMEOUT and another session's
apply are yours to handle.

### Errors

A call answers with its result or throws a `UbusError`. Tell them apart
without knowing the method ([api/README.md, Errors](https://github.com/mmmeon/sewr/blob/main/api/README.md#errors)):

```ts
try {
	const r = await api.cron.set_crontab({ user: 'root', text, version });
	if ('refused' in r) {
		// a rule said no, nothing was done; r.refused is one of this method's
		// codes (typed), or one a newer router added: show it as a refusal
		if (r.refused === 'conflict') { /* changed since it was read: read it again */ }
	} else {
		// done
	}
} catch (e) {
	if (isSessionGone(e)) { /* expired or ended: log in again */ }
	else if (isUncertain(e)) { /* TIMEOUT, but it may still happen: ask before assuming either way */ }
	else if (e instanceof UbusError && e.forbidden) { /* this login's ACL doesn't grant it */ }
	else if (e instanceof UbusError && e.unreachable) { /* no answer: the router or the network */ }
	else if (e instanceof UbusError && e.notFound) { /* no such object or method: an older sewr, a package not installed */ }
	else throw e;
}
```

- `UbusError`: `kind` (`status`, `rpc`, `http`, `network`, `protocol`),
  `code` (the ubus status or JSON-RPC code), `object`, `method`, `reason`
  (what kind and code don't say: `timeout`, `failed`, `not_json`,
  `not_jsonrpc`, `no_reply`, `malformed`, `login`, `queue`), `detail`
  (text that came from elsewhere: uhttpd's message, the HTTP status text,
  why fetch failed), and `hasStatus(n)`, `forbidden`, `notFound`,
  `unreachable`, `accessDenied`. `UbusStatus` names the statuses.
  `ubusErrorWords(e)` is the default English for its codes (what its
  message says after the call).
- `refusal(reply)` reads `{ refused }` from any reply; `isBusy` and
  `busyWhat` the busy one (`{ refused: 'busy', what }`: nothing was done,
  try again later).
- `ClientError`: what this library itself refuses or found wrong, with a
  `code` and the `params` a message about it needs:
  - `timeout_range` (`{ min, max }`): `apply`'s timeout isn't whole
    seconds from `min` to `max`; nothing sent.
  - `timeout_refused`: the router didn't take the timeout.
  - `busy`: the router's apply queue is busy.
  - `refused` (`{ refused }`, the router's code): the router refused the
    apply.
  - `malformed`: the apply's answer had no token.
  - `too_big`, `source_changed`, `not_taken`: an upload too big for the
    router, its file changed while it went, or a chunk the router didn't
    take.
  - `cancelled`: an upload cancelled (`UploadCancelled`).

  Messages are English, for logs: word the codes for people, and never
  match on a message. Both `reason`s are codes: a `UbusError`'s (above)
  and a failed apply's in `StagedChanges` (`{ phase: 'failed', reason,
  message }`, `reason` an `ApplyFailure` such as `busy` or `not-taken`,
  `message` its words). `StagedChanges` takes `say` (an `ApplyFailure`
  in words) and `errorText` (an error in words) for your own.

## What's in it

| | |
|---|---|
| `Ubus` | `call`, `batch` (several calls in one request, each answered on its own), `login`, `logout`, `with` (another timeout on the same session), `watch` (whether the router answers) |
| `checkAccess`, `ubusAccess`, `uciAccess`, `allowed` | what the session's ACLs grant, from rpcd's `session access`: from `ACL_FROM` checks on, from the session's whole ACL in one call (below) |
| `aclQuery`, `askOpen`, `accessQuery` | the same calls to send with others in one batch, and the answers from their replies |
| `parseAcl`, `aclAllows`, `Acl` | the session's whole ACL (`session access` without object and function) and a check answered from it as rpcd answers it |
| `Uci` | `section`, `sections`, `set` (`''` or `[]` removes), `add`, `delete`, `order`, `changes`, `revert`; `apply`, `pending`, `confirm`, `rollback` |
| `StagedChanges` | the session's staged changes and the apply procedure, as a store (`getState`, `subscribe`) |
| `uploadChunks`, `loadUploadInfo` | an upload to `sewr-backup`, `sewr-firmware` or `sewr-packages`, chunk by chunk ([procedures.md, Uploads](https://github.com/mmmeon/sewr/blob/main/api/ubus/procedures.md#uploads)) |
| `jobFrom`, `takeJobOutput`, `pollJob`, `JobOutput` | a package job's output by offset and generation ([Package jobs](https://github.com/mmmeon/sewr/blob/main/api/ubus/procedures.md#package-jobs)) |
| `Poller` | a load on an interval, one at a time, stopping when the session is gone |
| `sewrApi`, `sewrCall`, `Args`, `Reply`, `Refusal`, `isUncertain`, `API` | the typed calls (below) |

## Typed calls

`sewrApi(ubus)` has every `sewr*` object by its short name (`sewr`,
`backup`, `cron`, `diag`, `ext`, `firewall`, `firmware`, `logins`,
`monitor`, `packages`, `system`) and each method by its ubus name
(`api.backup.upload_info()`), so what you read in the contract is what you
type. Arguments are optional when the method requires none. The types
come from the schemas: `Args<'sewr-cron', 'crontab'>`, `Reply<…>` (the
result, refusals included as branches) and `Refusal<…>` (the method's
codes), with the schemas' descriptions, ACL groups, effects and stability
as doc comments. For a batch, `sewrCall('sewr', 'pending')` makes the call
and `ubus.batch([...])` answers each in order.

A reply's type is what this version of the contract sends; a newer router
may add members, which a client ignores, or a refusal code, which a client
shows as a refusal. `uci`, `session`, `network.*` and OpenWrt's other
objects aren't typed: they're OpenWrt's, not sewr's (call them with
`ubus.call`).

## The rules

The contract is [api/README.md](https://github.com/mmmeon/sewr/blob/main/api/README.md) (errors, discovery,
conventions, calls without a session) and
[api/ubus/procedures.md](https://github.com/mmmeon/sewr/blob/main/api/ubus/procedures.md) (what spans calls).
In short, and what this library does about each:

- Apply goes through `sewr apply` and a confirm after the holdoff, never a
  plain `uci apply`; another session's apply may be waiting. `StagedChanges`
  follows it.
- Staged changes belong to the session and go with it. Two clients of one
  login share them, and nothing stops them editing at once: that's yours.
- A TIMEOUT from a method that acts may still act (`isUncertain`): ask
  (`sewr pending`, `sewr-firmware status`, `sewr-packages job`) before
  retrying.
- Uploads: one chunk at a time, at most the router's `chunk` bytes, bound
  to the session (`uploadChunks`).
- Package jobs are polled with `offset` and `generation` (`takeJobOutput`).
- Check `sewr info`'s `api` against this library's `API`, and look for a
  method in `objects` (and `session access`) before calling it.
- A login's ACL is what it may do. Write access to `sewr*` groups amounts
  to root.
- `session access` without object and function hands out the session's
  whole ACL; `aclAllows` answers a check from it as rpcd does (fnmatch
  without flags: `*` and `?`, a backslash itself), and leaves to rpcd
  (undefined) a check that a pattern with `[` or a name outside ASCII may
  match, or that patterns alike up to their first wildcard may (rpcd may
  list such an object twice, and JSON keeps the last). `checkAccess` and
  `aclQuery` ask rpcd for those check by check, and for every check where
  rpcd doesn't hand out the ACL.

## Browsers and Node

- **In a browser on the router's own address** (a page under uhttpd's
  `/www`, as sewr-web is) `/ubus` is the same origin: `new Ubus({ url:
  '/ubus' })`.
- **In a browser on another origin**, uhttpd has to send CORS headers for
  `/ubus`: `uci set uhttpd.main.ubus_cors='1'; uci commit uhttpd; service
  uhttpd restart`. The session id travels in the request body, not in a
  cookie. A page served over HTTPS can't call a router over plain HTTP,
  and the browser has to accept the router's certificate first.
- **In Node** (22.18 or later) the global `fetch` is used. A router with a
  self-signed certificate: trust it with `NODE_EXTRA_CA_CERTS=router.pem`,
  or pass your own `fetch` to `new Ubus({ url, fetch })` (sewr's terminal
  client passes undici's with an agent that skips the check, on request).
- **TypeScript**: the declarations use the `fetch` types (`Response`,
  `RequestInit`): `"lib": ["dom"]`, or `@types/node`.

## Versions and stability

The version is `0.API.PATCH` while sewr is 0.x: the minor is the
contract's version (`API`, which `sewr info` answers as `api`), so 0.1.x
speaks api 1, the contract of sewr 0.1.0 and later until api 2.
`package.json`'s `sewr` field says so too. A patch release adds (a method
the contract gained, an option) and fixes, and doesn't break; the
library's own interface breaks only with a new api. Tying the version to
the contract rather than to sewr's package version means a sewr release
that only changes the router doesn't move the client, and a client
version says at once which routers it fits.

Within that, each method is `stable` or `experimental` in the contract
(its doc comment says "Experimental:" and why). An experimental method
may change in a minor version of sewr without a new api, so its types
may change in a patch release of the client: don't build on its details
without checking the router's `version`. sewr's own versioning rules are
[docs/versioning.md](https://github.com/mmmeon/sewr/blob/main/docs/versioning.md).

## Developing

The sources are `src/`; `pnpm -C ui build:client` builds `dist/` (not
part of `pnpm -C ui build`: sewr's web and terminal clients use the
sources through core, not the build). `contract.ts` is generated (`node
ui/tools/client-api.ts`, or `pnpm -C ui build:api`) and a test keeps it
current. Tests are `test/`, run with the rest by `pnpm -C ui test`;
`pnpm -C ui typecheck` checks them. `ui/e2e/client.ts` builds the package
and runs it from `dist/` against the dev container (an apply confirmed and
one undone, an upload, a job, every reply checked against the contract;
`ui/README.md`, End-to-end). sewr's core imports the sources by
path (`ui/core/src/client.ts`); the web build's first-load guard lists the
modules its first page may carry (`FIRST_LOAD_CLIENT` in
`ui/web/vite.config.ts`).
