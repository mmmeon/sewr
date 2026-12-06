# sewr-app-example

A template `sewr-app-*` package: a **Clock** page in System that shows the
router's time and sets it now from the NTP servers of the system config
(busybox `ntpd -q`, once), which sewr's System page doesn't offer. It has
a backend of its own, the rpcd plugin `example-sewr`.

```
Makefile.example                            includes $(TOPDIR)/feeds/sewr/sewr.mk
root/usr/share/rpcd/ucode/example-sewr      the plugin: one self-contained ucode file
root/usr/share/rpcd/acl.d/example-sewr.json its ACL group: status read, sync write
root/usr/share/sewr/ext.d/example.json      the page (id example)
api/example-sewr.json                       the plugin's contract (sewr-ubus/1), not installed
tests/example-sewr.sh                       its test over /ubus, not installed
```

What the plugin shows:

- the error convention: ubus statuses for calls that are wrong or
  impossible (NOT_SUPPORTED, TIMEOUT, UNKNOWN_ERROR), `{ refused:
  'no_servers' }` for a rule, `{ refused: 'busy', what: 'command' }` while
  a sync runs;
- a command that takes seconds run through rpcd's `file exec`, deferred,
  on a ubus connection of the plugin's own, every error still answering;
- every value it hands a command checked first.

## Testing it

In sewr's checkout, with the package mounted in the dev container:

```sh
./dev.sh up --pkg path/to/sewr-app-example
ROUTER_SH='podman exec -i sewr-dev sh -c' sh path/to/sewr-app-example/tests/example-sewr.sh http://127.0.0.1:8188
# the same, every reply of example-sewr checked against the contract
ROUTER_SH='podman exec -i sewr-dev sh -c' CONTRACT=path/to/sewr-app-example/api/example-sewr.json \
	packages/sewr/tests/contract.sh http://127.0.0.1:8188 path/to/sewr-app-example/tests/example-sewr.sh
# the contract file itself, against the ACL file and the plugin's methods
node ui/tools/ubus-contract.ts --lint path/to/sewr-app-example/api/example-sewr.json \
	--acl path/to/sewr-app-example/root/usr/share/rpcd/acl.d/example-sewr.json \
	--source path/to/sewr-app-example/root/usr/share/rpcd/ucode/example-sewr
```

## Making your own from it

Copy the directory, then rename `Makefile.example` to `Makefile` (sewr's
feed keeps it out of the SDK's sight that way), then: the directory and `PKG_NAME`
(`sewr-app-NAME`), the definition's file and `"id"`, the ubus object, ACL
file and group and contract file (all `ID-sewr`), and the object's name in
the plugin, the definition, the ACL and the contract.
[docs/packages.md](../../../docs/packages.md) has the rest.
