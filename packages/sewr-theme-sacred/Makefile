#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=sewr-theme-sacred
PKG_VERSION:=0.1.1
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

SEWR_TITLE:=SRCL's terminal look for sewr web
# the first sewr-web with the base.css and theme contract this theme is written for
SEWR_DEPENDS:=sewr-web (>=0.3.0)
define SEWR_DESCRIPTION
  SRCL's look (github.com/internet-development/www-sacred) for sewr's
  web UI: monospace on a character grid, cards framed with their titles
  in the frame, inverse buttons, the ANSI palette, light and dark
  (/www/ui/themes/sacred.css). A trial of a component kit's look as a
  theme, in system fonts. Built from src/sacred.css by ui/ in the source
  repository.
endef

include ../../sewr.mk

$(eval $(call BuildPackage,$(PKG_NAME)))
