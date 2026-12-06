#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=sewr-def-macvlan
PKG_VERSION:=0.1.6
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

SEWR_TITLE:=MAC VLAN on sewr
SEWR_DEPENDS:=sewr (>=0.1.0), !sewr-web (<0.1.0), kmod-macvlan (>=0)
SEWR_RPCD_RELOAD:=0
define SEWR_DESCRIPTION
  MAC VLAN devices on Interfaces: several devices with MAC addresses of
  their own on one device (a definition in /usr/share/sewr/ext.d). What it
  writes is netifd's; it needs no ACL of its own.
endef

include ../../sewr.mk

$(eval $(call BuildPackage,$(PKG_NAME)))
