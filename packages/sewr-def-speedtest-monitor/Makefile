#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=sewr-def-speedtest-monitor
PKG_VERSION:=0.1.8
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

SEWR_TITLE:=Speed test on sewr
SEWR_DEPENDS:=sewr (>=0.1.0), !sewr-web (<0.3.1), speedtest-monitor (>=1.1.0)
define SEWR_DESCRIPTION
  speedtest-monitor's results, runs and settings as a sewr page, its
  latest results as a card on the Overview (a definition in
  /usr/share/sewr/ext.d) and its ACL group, speedtest-monitor-sewr.
endef

include ../../sewr.mk

$(eval $(call BuildPackage,$(PKG_NAME)))
