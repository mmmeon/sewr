#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=sewr-theme-reference
PKG_VERSION:=0.1.6
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

SEWR_TITLE:=Reference theme for sewr web
# the first sewr-web with the base.css and theme contract this theme is written for
SEWR_DEPENDS:=sewr-web (>=0.3.0)
define SEWR_DESCRIPTION
  sewr's recommended look for its web UI: the sidebar (a bar on narrow
  screens), sewr's own palette, light and dark, and its radii, weights and
  tints (/www/ui/themes/reference.css). Without a theme the web UI is one
  plain column on the browser's system colours. Built from
  src/reference.css by ui/ in the source repository.
endef

include ../../sewr.mk

$(eval $(call BuildPackage,$(PKG_NAME)))
