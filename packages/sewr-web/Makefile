#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=sewr-web
PKG_VERSION:=0.3.1
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

SEWR_TITLE:=sewr web /ui/
SEWR_DEPENDS:=sewr (>=0.1.7), uhttpd (>=0)
# web files only: no ACLs or plugins of its own
SEWR_RPCD_RELOAD:=0
define SEWR_DESCRIPTION
  A single-page web UI at /ui/ that talks to the router over ubus
  (uhttpd's /ubus and the rpcd plugins of sewr), without LuCI's
  server-side page rendering. Status pages (live graphs, routes and
  neighbours, connections, processes, kernel log, channel scan), and
  settings for interfaces, wireless, DHCP/DNS, firewall, routes, system,
  administration, backup, startup, scheduled tasks and packages, applied
  with LuCI-style rollback, plus firmware upgrade, and pages other
  packages add. Built from ui/ in the source repository.
endef

include ../../sewr.mk

# the web files are built on the host (ui/: pnpm build:web, before the
# SDK build), the SDK only packages them
define Build/Prepare
	@[ -f ./htdocs/ui/index.html ] || { echo "sewr-web: htdocs/ui/ missing, build it with: pnpm -C ui build:web" >&2; exit 1; }
	$(call Build/Prepare/Default)
endef

define Package/sewr-web/install
	$(INSTALL_DIR) $(1)/www/ui
	$(CP) ./htdocs/ui/* $(1)/www/ui/
	# the themes' index, for the sewr-theme-* packages' install scripts
	$(INSTALL_DIR) $(1)/usr/libexec/sewr-web
	$(INSTALL_BIN) ./files/themes-index $(1)/usr/libexec/sewr-web/
endef

# the themes' index, whichever of sewr-web and the themes comes first
define Package/sewr-web/postinst
#!/bin/sh
sh "$${IPKG_INSTROOT}/usr/libexec/sewr-web/themes-index" "$${IPKG_INSTROOT}"
exit 0
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
