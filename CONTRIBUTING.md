# Contributing

## Layout

```
sewr.mk        shared rules every package's Makefile includes (as LuCI's luci.mk)
packages/      the OpenWrt packages, one directory each, with its Makefile
  sewr/          the router side: rpcd plugins, ACLs; tests/ for them
  sewr-web/      packaging of the web UI built from ui/ (htdocs/ is built, git-ignored)
  sewr-theme-*/  a theme: src/NAME.css, built into htdocs/ (git-ignored)
  sewr-app-*/    a feature with a backend of its own: definition, plugin, ACL
  sewr-def-*/    definitions for another package's backend: definition, ACL
ui/            the clients, a pnpm workspace: core, web, tui, e2e
scripts/       build helpers (sewr-acl-groups.py, run by sewr.mk)
docs/          design and user docs (api.md: writing a client; packages.md: writing a package)
examples/      templates: packages/ for a feed of your own, client/ a client in Python
readmes/       a short README per package
```

What a package of each kind may ship, and how the build checks it, is in
`sewr.mk`'s header. How other packages add pages is
[docs/extensions.md](docs/extensions.md); how versions move is
[docs/versioning.md](docs/versioning.md).

## The clients

Node 22.18 or later and pnpm:

```sh
cd ui
pnpm install --frozen-lockfile
pnpm test         # core and terminal tests, no build step
pnpm typecheck
pnpm build:web    # → packages/sewr-web/htdocs/ui
pnpm build:themes # → packages/sewr-theme-*/htdocs/ui/themes
pnpm build:api    # → api/ext/format-2.json, api/theme.json, docs/api-reference.md (the tests check they are current)
```

[ui/README.md](ui/README.md) explains how the clients work, the theme
contract, and how to add a page.

## Building the packages: an OpenWrt SDK feed

The repository is an OpenWrt package feed: `packages/*/Makefile`, each
including `../../sewr.mk`, so the feed can have any name. The packages
are architecture-independent (`PKGARCH:=all`): one SDK, for example
x86-64's, builds them for every router. Their runtime dependencies are
`EXTRA_DEPENDS` only, so the SDK needs no other feed for them. The SDK
needs `python3` (the ACL group check, `scripts/sewr-acl-groups.py`); with
Node.js 22.18 or later on the `PATH` the build checks the definitions too
(`ui/tools/sewr-ext-check.ts`, which also checks the ACL groups), and
without it says they weren't.

The web files and themes are built on the host, not by the SDK: build
them in the feed's checkout before compiling `sewr-web` or a theme, or
its build stops and says so.

In the SDK's `feeds.conf`, one of:

```
src-git sewr https://github.com/mmmeon/sewr.git
src-link sewr /path/to/your/sewr
```

Then:

```sh
./scripts/feeds update sewr
pnpm -C feeds/sewr/ui install --frozen-lockfile
pnpm -C feeds/sewr/ui build:web
pnpm -C feeds/sewr/ui build:themes
./scripts/feeds install -p sewr -a
make defconfig
make package/sewr/compile package/sewr-web/compile package/sewr-theme-reference/compile
```

The `.apk` files land in `bin/packages/*/sewr/`. Another repository can
also carry this one as a git submodule inside its own feed: the packages'
paths are relative, so they build the same there.

## Publishing the apk repository

`.github/workflows/apk-repo.yml` builds every package with an OpenWrt SDK,
signs the index and publishes it to GitHub Pages
(`https://mmmeon.github.io/sewr/packages.adb`, the key at `sewr.pem`),
the repository [docs/install.md](docs/install.md) has users add. It runs
by hand from the Actions tab, when a release is ready.

Set up once:

```sh
openssl ecparam -name prime256v1 -genkey -noout -out sewr-apk-key.pem
gh secret set APK_SIGNING_KEY < sewr-apk-key.pem
```

then Settings, Pages, source "GitHub Actions". Keep `sewr-apk-key.pem`
somewhere private and out of the repository: it signs what routers install
as root (the plugins run inside rpcd). Changing it means every router
adds the new `sewr.pem`. The SDK's release is `SDK_URL` and `SDK_SHA256`
in the workflow.

### The website

The same workflow publishes `site/` as the site's root: a page in the
CSS starter's classless look (`site/index.html`, `site/css/`), the asciinema
player (`site/vendor/`), the terminal client's recording
(`site/casts/tui-demo.cast`, made by `site/casts/record.py`: re-run it when
the terminal client changes) and the web UI's demo. The demo is the web
UI with core's demo router in the page (the recordings `sewr --demo` uses,
nothing sent anywhere): `pnpm -C ui build:demo` builds it into `site/demo/`
(not committed; `ui/web/vite.demo.config.ts` and `ui/web/dev/demo-app.tsx`).
To look at the site: `pnpm -C ui build:demo`, then serve `site/` with any
static server.

## Releasing the clients

`.github/workflows/release-clients.yml` releases the terminal client and
`@sewr/api`, each when its own tag is pushed. Raise the version in its
`package.json`, commit, then:

```sh
git tag tui/v0.1.3 && git push origin tui/v0.1.3   # ui/tui: npm and the executables
git tag api/v0.1.1 && git push origin api/v0.1.1   # ui/client: npm
```

It refuses a tag that isn't the `package.json`'s version, and runs the
typecheck, the tests and `pack:check` first. The executables get a build
attestation (`gh attestation verify`) and the npm packages provenance. Run
by hand from the Actions tab, it only builds and tests.

npm only gets the version staged. To put it live, approve it under Staged
Packages on npmjs.com, which asks for 2FA. The GitHub release is made once
npm has the version staged, and doesn't wait for the approval. If a job
fails, use "Re-run failed jobs", not all jobs: what is already staged or
released can't be made twice.

Set up once, on npmjs.com, in the settings of both `@sewr/tui` and
`@sewr/api`: a trusted publisher, GitHub Actions, repository `mmmeon/sewr`,
workflow `release-clients.yml`, with `npm publish` left unticked, so it can
only stage. There is no npm token. npm drops a new trusted publisher without
a successful publish within 2 days, so add each one just before that
package's release, and approve the release within that time. After the first release from it, set the package to disallow tokens.

## A package in another feed

[docs/packages.md](docs/packages.md) is the guide to writing one, with
templates in [examples/packages](examples/packages).

A `sewr-def-*`, `sewr-app-*` or `sewr-theme-*` package of your own can
live in a feed of your own and use sewr's rules (`sewr.mk`) from sewr's
feed, as outside LuCI apps use `luci.mk`. In the SDK's `feeds.conf`, sewr's
feed named `sewr`, and yours:

```
src-git sewr https://github.com/mmmeon/sewr.git
src-link myfeed /path/to/my-feed
```

The package's Makefile is a sewr package's (the top of `sewr.mk` shows
one), with this include line instead of `../../sewr.mk`:

```make
include $(TOPDIR)/feeds/sewr/sewr.mk
```

Then fetch both feeds, from the SDK's top:

```sh
./scripts/feeds update sewr myfeed
```

Two tools in sewr's feed, now in `feeds/sewr/`, check and build what a
package ships. Both run on Node.js 22.18 or later as they are, with
nothing installed. With `P=/path/to/my-feed`:

```sh
# a package's definitions (ext.d) and ACL groups, as the clients and sewr.mk see them
node feeds/sewr/ui/tools/sewr-ext-check.ts $P/sewr-def-foo
# the same alongside sewr's own packages, which finds a key one of them holds too
node feeds/sewr/ui/tools/sewr-ext-check.ts feeds/sewr/packages/* $P/sewr-def-foo
# a theme's two files from its src/NAME.css, checked against the theme contract
node feeds/sewr/ui/tools/sewr-theme-build.ts $P/sewr-theme-foo/src/foo.css \
	--label Foo --out $P/sewr-theme-foo/htdocs/ui/themes
```

`sewr-ext-check` exits 1 with a line for each problem, and prints a line
for each warning (a text without a translation key) without failing;
the build runs it too, on the package alone. `sewr-theme-build` warns
about selectors the contract doesn't list
([api/theme.json](api/theme.json)) and fails only without a `--bg`.
Then:

```sh
./scripts/feeds install -p myfeed sewr-def-foo
make defconfig
make package/sewr-def-foo/compile
```

## The dev container

The e2e tests, the recorded replies, the plugin tests and `pnpm dev` talk
to a dev container: an OpenWrt rootfs image (`openwrt/rootfs`, x86-64,
25.12) running uhttpd and rpcd, without LuCI, built from `dev/` by
`./dev.sh` with podman or docker. The first `up` builds the image, which
downloads the package lists (a few MB).

```sh
./dev.sh up                  # start it: http://127.0.0.1:8188/ui/, root, empty password
./dev.sh reload              # link the files again (new files, after pnpm build:web)
./dev.sh shell               # a shell in it; ./dev.sh logs follows its log
./dev.sh down                # remove it
./dev.sh up --pkg ../my-feed/sewr-def-foo   # also another package directory
./dev.sh pkg sewr-*.apk      # a clean container with built packages installed (root login only)
```

Each of `packages/*` (and each `--pkg DIR`) is mounted read-only at
`/opt/pkg/NAME` and its `root/` and `htdocs/` files are linked into place
as the package would install them, so edits show on the next request;
`reload` after adding or removing a file, or changing an ACL or plugin
(rpcd reloads). `/etc/config` files are copied once and uci-defaults
scripts run once. `up` lists what the packages depend on that the image
hasn't (wireguard-tools, vnstat2…): their pages say it's missing. `NAME`,
`PORT`, `ENGINE` and `TAG` (the rootfs tag) override the defaults
(`sewr-dev`, 8188, podman else docker, `x86-64-25.12.5`).

The scripts that change things refuse anything but the dev container: it
answers `sewr-dev-container` as its board name
([ui/README.md](ui/README.md#testing)). `up` also adds the logins the
plugin tests sign in with (`limited`, `viewer`, `noaccess` and the `wg*`
ones). The script only acts on containers it started (label
`sewr.dev=1`).

`packages/sewr/tests/*.sh URL` check the plugins and ACLs over `/ubus`;
they apply changes, so run them against the container or a test router
only, never a router in use. Some also run a shell command on the router
(`ROUTER_SH`), some a plugin outside rpcd through `harness.uc`; each
script's header says what it needs (curl and jq, some bc or openssl).
With docker, write `docker exec` for `podman exec` in `ROUTER_SH`:

```sh
ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/plugin.sh http://127.0.0.1:8188
ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/ext.sh http://127.0.0.1:8188
```

`examples/packages/check.sh` checks the package templates (or any package
directories) as [docs/packages.md](docs/packages.md) tells authors to;
with `--container` it starts a dev container of its own (`sewr-check`,
port 8189) and runs the app template's test there, with `--e2e` the web
e2e smoke as well (after `pnpm build:web`). Run it after changing
`sewr.mk`, the tools in `ui/tools`, the definition checker or the
templates; there's no CI.

`examples/client/test.sh URL` runs the example client
([examples/client](examples/client)) against the container: each of its
commands, and a setting changed with rollback through every outcome
[docs/api.md](docs/api.md) names, the old host name put back after.
`examples/client/quickstart.sh URL` runs the guide's curl quick start
as written (a test checks the script still has the guide's commands).
Run both after changing `docs/api.md`, the example or the `sewr` object.
`ui/e2e/client.ts` does the same for the built TypeScript client,
`@sewr/api` ([ui/README.md](ui/README.md#testing)).

The terminal client has two: `pnpm e2e:tui` goes through every page in
a real terminal (tmux) and compares the screens with reference
screenshots in `ui/e2e/screenshots/tui/` (not committed: `--update`
writes them, at 80x24 and 120x40); `pnpm e2e:tui-forms` saves, applies,
keeps, undoes and reverts changes through the forms (host name, a DHCP
static lease, a scheduled task, refused saves, changes kept over a
session's end) and checks each on the router through `ROUTER_SH`,
putting everything back at the end. Both need `pnpm -C ui/tui build` and
`tmux`. The whole run against the container, after a change to the
clients or the plugins:

```sh
(cd ui && pnpm build:web && pnpm -C tui build) && ./dev.sh reload
ROUTER_SH='podman exec -i sewr-dev sh -c' pnpm -C ui e2e
pnpm -C ui e2e:tui
ROUTER_SH='podman exec -i sewr-dev sh -c' pnpm -C ui e2e:tui-forms
SEWR_URL=http://127.0.0.1:8188 ROUTER_SH='podman exec -i sewr-dev sh -c' node ui/e2e/client.ts
ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/contract.sh http://127.0.0.1:8188   # every plugin test, replies checked against api/ubus
ROUTER_SH='podman exec -i sewr-dev sh -c' packages/sewr/tests/preflight-fw4.sh   # the checks before applying against fw4 itself
examples/client/test.sh http://127.0.0.1:8188
examples/client/quickstart.sh http://127.0.0.1:8188
examples/packages/check.sh --container
```

## Commits and changes

- Conventional commits: `type(scope): summary`, scopes such as `ui`,
  `sewr`, `defs`, `docs`.
- A change to what a package installs raises its version as
  [docs/versioning.md](docs/versioning.md) says, and goes in
  [CHANGELOG.md](CHANGELOG.md).
- Run `pnpm test` and `pnpm typecheck` before sending a change; a change to
  a plugin or ACL also needs its `packages/sewr/tests` script.

By contributing you agree your contribution is licensed under the MIT
licence ([LICENSE](LICENSE)).
