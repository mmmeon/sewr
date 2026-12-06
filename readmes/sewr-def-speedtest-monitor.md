# sewr-def-speedtest-monitor

A Speed test page and an Overview card for speedtest-monitor.

Source: [packages/sewr-def-speedtest-monitor](../packages/sewr-def-speedtest-monitor). Kind: definitions for another package (`sewr-def-*`: only ext.d definitions and ACLs). Version 0.1.7 (beta), MIT.

## What it has

- speedtest-monitor's latest results, throughput and latency charts per method, history, Run now, and its settings with rollback.
- Its latest results as a card on the Overview.
- A definition and the `speedtest-monitor-sewr` ACL group, which calls `/usr/bin/speedtest-monitor` exactly.

## Needs

`sewr`, speedtest-monitor 1.1.0 or later. speedtest-monitor itself isn't in this repository: it comes from another feed, which has to be configured too.

Install: build and add `sewr-def-speedtest-monitor` ([docs/install.md](../docs/install.md)).
