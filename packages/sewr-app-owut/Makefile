#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=sewr-app-owut
PKG_VERSION:=0.1.7
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

SEWR_TITLE:=Firmware check and upgrade by owut on sewr
SEWR_DEPENDS:=sewr (>=0.1.5), !sewr-web (<0.1.0), owut (>=0)
define SEWR_DESCRIPTION
  A daily check for new firmware by owut (owut dump, under nice and a time
  limit, skipped while sewr's package job runs), kept in /var/run/sewr-owut.json
  for sewr's notices, once LuCI's attendedsysupgrade.client.login_check_for_upgrades
  is on; a card on the Overview, its ACL group and its plugin, owut-sewr.
  The Firmware page's upgrade to the newer release the check found: owut
  upgrade run as sewr's package job (/usr/libexec/sewr-owut/upgrade). Packages
  from the router's other feeds, which the sysupgrade server doesn't take, are
  left out of the image and reinstalled from those feeds after the first boot.
endef

include ../../sewr.mk

# The daily cron line: /etc/uci-defaults/90_sewr-app-owut adds it, run by
# default_postinst on a live install and on an upgrade (apk's post-upgrade
# is the postinst; pre-deinstall, the prerm, runs only on removal, so the
# line and the last check stay through an upgrade), and on an image's
# first boot (nothing touches the build host's crontab). The prerm removes
# it with the check's file; the postinst is sewr.mk's (rpcd reload).
define Package/$(PKG_NAME)/prerm
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || /usr/bin/ucode /usr/libexec/sewr-owut/check remove
exit 0
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
