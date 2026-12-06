#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=sewr-app-wireguard
PKG_VERSION:=0.1.6
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

SEWR_TITLE:=WireGuard on sewr
SEWR_DEPENDS:=sewr (>=0.1.0), !sewr-web (<0.1.0), wireguard-tools (>=0)
define SEWR_DESCRIPTION
  WireGuard on sewr's Interfaces page: the wireguard protocol with its
  keys, peers and tunnels' state, a peer's .conf to export and a .conf
  to import (a definition in /usr/share/sewr/ext.d), the wireguard-sewr
  rpcd plugin that runs wireguard-tools' wg for it, and its ACL group,
  wireguard-sewr.
endef

include ../../sewr.mk

$(eval $(call BuildPackage,$(PKG_NAME)))
