# sewr

The terminal client of [sewr](https://github.com/mmmeon/sewr), a web and
terminal client for OpenWrt over ubus. It has every page sewr's web UI has,
and talks to the router the same way: uhttpd's `/ubus`, with rpcd's logins
and ACLs.

```sh
npx @sewr/tui -k 192.168.1.1
```

or `npm install -g @sewr/tui`, then `sewr -k ROUTER`. Node 22.18 or later. The
package is one bundled file with nothing to install besides (undici, which
only `-k` uses, is a second file beside it, loaded only then). It keeps
its compiled code in the temp dir (Node's compile cache), for a quicker
start; `NODE_DISABLE_COMPILE_CACHE=1` turns that off.

The router needs the `sewr` package (OpenWrt 25.12 or newer): see
[docs/install.md](https://github.com/mmmeon/sewr/blob/main/docs/install.md).

- `-k` accepts the router's self-signed certificate.
- `-u NAME` logs in as another user than root.
- `--password-command CMD` signs in with the first line CMD prints, as
  `--password-command 'pass show router'`, instead of asking. The shell runs
  it once, at startup: a session that ends later asks for the password.
- `--demo` tries it without a router: a made-up one, from replies recorded
  from a test router. Nothing is sent anywhere.
- It takes the whole terminal window, as vim does; `--no-fullscreen` draws
  in the scrollback instead.
- Vim's keys move as the arrows do (h j k l, `gg` to the top, `G` to the
  bottom), and `g` with a key goes to a page (`gi` Interfaces, `gf`
  Firewall, `go` Overview…), except while typing; `--no-vim` turns them off. Keybindings can
  be changed in `~/.config/sewr/keys.toml` (`sewr --help` says how):

  ```toml
  vim = true          # false: no vim keys, as --no-vim
  [keys]
  down = ["j", "J"]   # up, down, left, right, home, end, pageup, pagedown:
  pagedown = "f"      #   a key, a sequence ("gg"), or a list of them
  home = []           # none: gg taken away
  q = "w"             # one character: the app's own key, by w too

  [goto]              # g and a key to a page (the page list shows them)
  firewall = ["gf", "gF"]
  "wireless/scan" = "gS"   # the page's path, quoted with a / in it
  ```
- `sewr --help` lists the rest.

Executables that don't need Node (Linux, macOS and Windows, x64 and arm64)
are on the project's releases page.

MIT license.
