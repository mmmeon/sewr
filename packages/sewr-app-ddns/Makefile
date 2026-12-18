#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=sewr-app-ddns
PKG_VERSION:=0.1.7
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

SEWR_TITLE:=Dynamic DNS on sewr
SEWR_DEPENDS:=sewr (>=0.1.0), !sewr-web (<0.3.1), ddns-scripts (>=0)
define SEWR_DESCRIPTION
  ddns-scripts' services, each one's state and reload, and settings as a sewr page (a
  definition in /usr/share/sewr/ext.d), its ACL group and its plugin, ddns-sewr.
endef

include ../../sewr.mk

$(eval $(call BuildPackage,$(PKG_NAME)))
