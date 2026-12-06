#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=sewr-theme-tacit
PKG_VERSION:=0.1.1
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

SEWR_TITLE:=Tacit look for sewr web
# the first sewr-web with the base.css and theme contract this theme is written for
SEWR_DEPENDS:=sewr-web (>=0.3.0)
define SEWR_DESCRIPTION
  Tacit's look (github.com/yegor256/tacit) for sewr's web UI, on its one
  column: Tacit's type, colours, buttons, fields and table rules, light
  and a dark scheme of the theme's own (/www/ui/themes/tacit.css). A
  trial of a classless stylesheet as a theme. Built from src/tacit.css
  by ui/ in the source repository.
endef

include ../../sewr.mk

$(eval $(call BuildPackage,$(PKG_NAME)))
