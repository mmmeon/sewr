#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=sewr-theme-astryx
PKG_VERSION:=0.1.0
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

SEWR_TITLE:=Astryx look for sewr web
# the first sewr-web that keeps the reference theme when none is chosen: an
# older one takes the first by name, which would be this one
SEWR_DEPENDS:=sewr-web (>=0.3.2)
define SEWR_DESCRIPTION
  The look of Astryx, Meta's design system (github.com/meta/astryx), in
  its Neutral theme, for sewr's web UI: a grey navigation beside a raised
  page, a near-black accent, round bordered cards, pale status fills,
  light and dark (/www/ui/themes/astryx.css). Written for sewr's markup,
  in system fonts; none of Astryx's source is in it. Built from
  src/astryx.css by ui/ in the source repository.
endef

include ../../sewr.mk

$(eval $(call BuildPackage,$(PKG_NAME)))
