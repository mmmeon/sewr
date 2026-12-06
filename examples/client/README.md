# Example client

A small client of sewr's API in Python 3's standard library (`urllib`,
`json`), written from [docs/api.md](../../docs/api.md) alone: nothing of
sewr's code. About 400 lines, meant to be copied and made yours.

Give it an rpcd login of its own ([docs/api.md](../../docs/api.md#logins-and-acls)),
not root's that sewr-web or another client uses: while an apply waits,
rpcd hands the applying session to any login of the same user, and the
two clients then share it. The example notices when that happens, warns
on stderr and stays out of the other client's way.

```sh
export SEWR_USER=automation     # or asked for
export SEWR_PASSWORD=secret     # or asked for, unechoed
./sewr-example.py http://192.168.1.1                 # what this router's sewr has
./sewr-example.py http://192.168.1.1 status          # board, uptime, load, memory, traffic
./sewr-example.py http://192.168.1.1 pending         # whether an apply waits
./sewr-example.py http://192.168.1.1 set-hostname gw # change the host name with rollback
./sewr-example.py http://192.168.1.1 set-hostname gw2 --undo   # apply it, then roll it back
```

Exit status: 0 done, 1 failed, 2 usage, 3 refused or busy (try again
later), 4 the change was rolled back. For https with the router's own
certificate, `SEWR_CAFILE` names it (its name must match the address
you use).

What it shows:

- **Calling and errors** (`Router.call`, `UbusError`): one POST per call,
  `[0, data]` or a ubus status or uhttpd's JSON-RPC error, no answer
  counted as uncertain like a TIMEOUT.
- **Feature detection** (`show_status`): traffic only when `sewr info`
  lists `sewr-monitor` and `session access` says this login may call it.
- **Busy** (`call_busy`): called again after a pause; nothing was done.
- **The apply procedure** (`set_hostname`, `stage_and_apply`, `finish`),
  as `@sewr/client`'s `StagedChanges` does it: it won't touch an apply
  that waits or changes staged by another client of the login, checked
  before staging and again after every new sign-in (`may_apply`); stages,
  applies with rollback, waits out the holdoff, checks the router answers
  and confirms (or rolls back) with the token its apply gave. After a
  TIMEOUT from apply, which leaves it no token, it asks `sewr pending`
  until it answers (`lost_apply`): an apply there that's `own` is its own
  (nothing waited before, in this session), else
  `last` (only when `own`) or what's staged says how it went. A TIMEOUT
  from confirm or rollback is answered by calling again with the same
  token: the plugin says how that apply ended. A session that ended
  before the apply is signed in again and the change staged again; after
  the apply, the new session confirms with the same token. `not_own` and
  an apply that ended unrecorded are reported. It reverts staged changes
  only when they're exactly its own one change (`revert_mine`).
- **Signing out** (`sign_out`), except a session another client uses too:
  one with an apply of its own waiting or changes staged, which rpcd
  hands the same user signing in.

## Testing it

[test.sh](test.sh) runs every command against the dev container and
checks what each does: set-hostname through each outcome above (those a
router won't give on request by wrapping the one call function), and the
commands run while another client's apply of the same login waits (which
must survive them). It refuses any router but the dev container, and
puts the old host name back at the end, on a failure or Ctrl-C.
[quickstart.sh](quickstart.sh) runs the guide's curl quick start, its
commands as the guide has them. It refuses any router but the dev
container unless `TEST_ROUTER=1` (which lets it change and apply that
router's host name: a test router only, never one in use), and won't
start while an apply waits or changes are staged in its login's session
(exit 3: they may be another client's). At the end, on a failure or
Ctrl-C, it rolls back only its own apply and puts the old host name back,
unless another client's apply or changes are there by then. From sewr's
checkout:

```sh
./dev.sh up
examples/client/test.sh http://127.0.0.1:8188
examples/client/quickstart.sh http://127.0.0.1:8188
```

Both need curl and jq, test.sh python3 too.

MIT, as sewr is.
