#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=sewr-theme-vanilla
PKG_VERSION:=0.1.2
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

SEWR_TITLE:=Vanilla look for sewr web
# the first sewr-web with the base.css and theme contract this theme is written for
SEWR_DEPENDS:=sewr-web (>=0.3.0)
define SEWR_DESCRIPTION
  The look of Canonical's Vanilla framework
  (github.com/canonical/vanilla-framework) for sewr's web UI: its dark
  side navigation, type, colours, buttons, fields, tables, tabs and
  notifications, light and dark (/www/ui/themes/vanilla.css). A trial of
  a class-based design system as a theme; none of Vanilla's source is
  in it. Built from src/vanilla.css by ui/ in the source repository.
endef

include ../../sewr.mk

$(eval $(call BuildPackage,$(PKG_NAME)))
