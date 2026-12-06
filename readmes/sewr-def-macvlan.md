# sewr-def-macvlan

MAC VLAN devices on sewr's Interfaces page: several devices with MAC addresses of their own on one device.

Source: [packages/sewr-def-macvlan](../packages/sewr-def-macvlan). Kind: definitions for another package (`sewr-def-*`: only ext.d definitions and ACLs). Version 0.1.6 (beta), MIT.

## What it has

- A definition only (`ext.d/macvlan.json`). What it writes is netifd's, so it needs no ACL of its own.

## Needs

`sewr`, kmod-macvlan.

Install: build and add `sewr-def-macvlan` ([docs/install.md](../docs/install.md)).
