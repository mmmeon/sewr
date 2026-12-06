# sewr-def-veth

Virtual Ethernet pairs on sewr's Interfaces page.

Source: [packages/sewr-def-veth](../packages/sewr-def-veth). Kind: definitions for another package (`sewr-def-*`: only ext.d definitions and ACLs). Version 0.1.6 (beta), MIT.

## What it has

- A definition only (`ext.d/veth.json`). What it writes is netifd's, so it needs no ACL of its own.

## Needs

`sewr`, kmod-veth.

Install: build and add `sewr-def-veth` ([docs/install.md](../docs/install.md)).
