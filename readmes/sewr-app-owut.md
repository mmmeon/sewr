# sewr-app-owut

New firmware notices for sewr, by owut (OpenWrt's upgrade tool).

Source: [packages/sewr-app-owut](../packages/sewr-app-owut). Kind: a feature with its own backend (`sewr-app-*`: a definition, an rpcd plugin and its ACL group, a cron check). Version 0.1.7 (beta), MIT.

## What it has

- A daily check by cron (`owut dump`, at low priority under a time limit, skipped while sewr's package job runs), once LuCI's `attendedsysupgrade.client.login_check_for_upgrades` is on: what it found in `/var/run/sewr-owut.json`, which `sewr notices` reads for the clients' firmware notices (new firmware on the branch, a newer release series that has the board, an upgrade owut's checks would block).
- The opt-in notice's call (`owut-sewr set_check`), also sewr settings' Firmware check switch in the web: the setting saved at once, the first check started when turned on.
- A Firmware check card on the Overview, and the `owut-sewr` plugin and its ACL group.
- The Firmware page's upgrade by owut. Packages from the router's other feeds (a custom feed in `/etc/apk/repositories.d`) are left out of the image, since OpenWrt's sysupgrade server refuses other feeds ("Repository not allowed"). A first-boot script reinstalls them by name from their feed once it answers. The feed's line and key must survive the flash, for example through `/etc/sysupgrade.conf`, and the feed must publish an `index.json` next to its `packages.adb`, as owut reads it.

## Needs

`sewr` 0.1.5 or later, owut. The notices say the packages to reinstall from sewr 0.1.9 and sewr-web 0.3.3 on.

## Notes

The cron line is added on install and removed before removal (`/usr/libexec/sewr-owut/check install|remove`). Tested on the dev container against saved owut output (`packages/sewr/tests/owut.sh`).

Install: build and add `sewr-app-owut` ([docs/install.md](../docs/install.md)).
