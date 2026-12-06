# sewr-app-wireguard

WireGuard on sewr's Interfaces page.

Source: [packages/sewr-app-wireguard](../packages/sewr-app-wireguard). Kind: a feature with its own backend (`sewr-app-*`: a definition, an rpcd plugin and its ACL group). Version 0.1.6 (beta), MIT.

## What it has

- The `wireguard` protocol: an interface's keys (made on the router), port, addresses, MTU, its peers in its row, a peer's `.conf` to export and a `.conf` to import.
- Each tunnel's state (handshakes, traffic, endpoints) in the live state.
- The `wireguard-sewr` rpcd plugin, which runs wireguard-tools' `wg`, and its ACL group.

## Needs

`sewr`, wireguard-tools.

## Notes

Tested with a stand-in `wg` in a dev container (`packages/sewr/tests/wireguard.sh`), not yet with a real tunnel.

Install: build and add `sewr-app-wireguard` ([docs/install.md](../docs/install.md)).
