# sewr-def-bonding

Bonded devices on sewr's Interfaces page: ports joined into one link, by a policy.

Source: [packages/sewr-def-bonding](../packages/sewr-def-bonding). Kind: definitions for another package (`sewr-def-*`: only ext.d definitions and ACLs). Version 0.1.6 (beta), MIT.

## What it has

- A definition only (`ext.d/bonding.json`). What it writes is netifd's, so it needs no ACL of its own.

## Needs

`sewr`, kmod-bonding.

Install: build and add `sewr-def-bonding` ([docs/install.md](../docs/install.md)).
