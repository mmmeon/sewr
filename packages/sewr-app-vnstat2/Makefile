#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=sewr-app-vnstat2
PKG_VERSION:=0.1.8
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

SEWR_TITLE:=vnStat on sewr
SEWR_DEPENDS:=sewr (>=0.1.0), !sewr-web (<0.3.1), vnstat2 (>=2.6)
define SEWR_DESCRIPTION
  vnStat 2's traffic history per interface (totals, hours, days, months, removing one)
  and which interfaces it monitors, as a sewr page (a definition in
  /usr/share/sewr/ext.d), its ACL group and its plugin, vnstat2-sewr.
endef

include ../../sewr.mk

$(eval $(call BuildPackage,$(PKG_NAME)))
