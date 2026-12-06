#
# Copyright (c) 2026 mmmeon. Licensed under the MIT License (see LICENSE).
#
# Shared rules for sewr's packages, as luci.mk is for LuCI's. A package
# (packages/NAME/Makefile, two levels below this file, as LuCI's apps are
# below luci.mk) sets its name and version and what it is, includes this,
# and builds:
#
#   include $(TOPDIR)/rules.mk
#
#   PKG_NAME:=sewr-example
#   PKG_VERSION:=0.1.0
#   PKG_RELEASE:=1
#
#   SEWR_TITLE:=Example on sewr
#   SEWR_DEPENDS:=sewr (>=0.0.0), example (>=1.0.0)
#   define SEWR_DESCRIPTION
#     What it adds, in a few lines.
#   endef
#
#   include ../../sewr.mk
#
#   $(eval $(call BuildPackage,$(PKG_NAME)))
#
# A package in another feed includes it from sewr's feed, added to the SDK
# as `sewr` (CONTRIBUTING.md), as outside LuCI apps include luci.mk:
#
#   include $(TOPDIR)/feeds/sewr/sewr.mk
#
# Every path here is this file's own (SEWR_MK_DIR) or the package's (./root,
# ./htdocs), so the rules and checks are the same either way.
#
# The name says what kind of package it is, as luci-app-/luci-mod- do:
#
#   sewr-def-NAME  definitions for another package's backend: only ext.d
#                  definitions (docs/extensions.md) and rpcd ACLs, which the
#                  build checks
#   sewr-app-NAME  a feature with its own backend (scripts, an rpcd plugin,
#                  config) as well as its definitions
#   sewr-theme-NAME  a look for the web UI: only htdocs/ui/themes/NAME.css
#                  and NAME.json, built on the host from its src/NAME.css
#                  (ui/tools/sewr-theme-build.ts; sewr's own: pnpm -C ui
#                  build:themes),
#                  which the build checks; installed in /www/ui/themes, its
#                  install and removal remaking themes/index.json. It
#                  depends on the sewr-web that loads themes, never the
#                  other way round; no rpcd reload
#
# (SEWR_TYPE: def, app, theme, or core for sewr and sewr-web). A def package
# depends on the backend's own package, never on a luci-app-*: one that
# needs logic of its own is an app. Every ACL group a def or app package
# defines is named ID-sewr, ID one of its own ext.d definitions' ids,
# which the build checks too, with its definitions (Sewr/check, whatever
# the package overrides).
#
# Everything under root/ is installed as it is, nothing is compiled, and
# rpcd reloads after an install and a removal, so ACLs and plugins take
# effect or go away (SEWR_RPCD_RELOAD:=0 for a package with neither),
# waiting while an apply waits for its confirmation: see Sewr/rpcd-reload.
# A package that does otherwise defines Build/Prepare, Build/Compile,
# Package/NAME/install, postinst or postrm after the include.

# this file's directory (the repository's top, the feed's when another
# feed includes it): scripts/ and ui/tools/ are below it
SEWR_MK_DIR:=$(abspath $(dir $(lastword $(MAKEFILE_LIST))))/

PKG_LICENSE?=MIT
SEWR_TYPE?=$(if $(filter sewr-def-%,$(PKG_NAME)),def,$(if $(filter sewr-app-%,$(PKG_NAME)),app,$(if $(filter sewr-theme-%,$(PKG_NAME)),theme,core)))
SEWR_RPCD_RELOAD?=$(if $(filter theme,$(SEWR_TYPE)),0,1)
SEWR_THEME:=$(patsubst sewr-theme-%,%,$(PKG_NAME))

include $(INCLUDE_DIR)/package.mk

define Package/$(PKG_NAME)
  SECTION:=admin
  CATEGORY:=Administration
  TITLE:=$(SEWR_TITLE)
  EXTRA_DEPENDS:=$(SEWR_DEPENDS)
  PKGARCH:=all
endef

define Package/$(PKG_NAME)/description
$(SEWR_DESCRIPTION)
endef

define Build/Compile
endef

ifeq ($(SEWR_TYPE),theme)
define Package/$(PKG_NAME)/install
	$(call Sewr/theme-only)
	$(INSTALL_DIR) $(1)/www/ui/themes
	$(CP) ./htdocs/ui/themes/$(SEWR_THEME).css ./htdocs/ui/themes/$(SEWR_THEME).json $(1)/www/ui/themes/
endef

define Package/$(PKG_NAME)/postinst
#!/bin/sh
$(Sewr/themes-index)
endef

define Package/$(PKG_NAME)/postrm
#!/bin/sh
$(Sewr/themes-index)
endef
else
define Package/$(PKG_NAME)/install
	$(if $(filter def,$(SEWR_TYPE)),$(call Sewr/def-only))
	$(INSTALL_DIR) $(1)/
	$(CP) ./root/* $(1)/
endef
endif

# a def package that ships anything else is an app
define Sewr/def-only
@other=$$$$(cd ./root && find . ! -type d ! -path './usr/share/sewr/ext.d/*.json' ! -path './usr/share/rpcd/acl.d/*.json'); \
	[ -z "$$$$other" ] || { echo "$(PKG_NAME): a sewr-def package has only ext.d definitions and rpcd ACLs; name it sewr-app-* to ship:" $$$$other >&2; exit 1; }
endef

# Every ACL group a def or app package defines is named ID-sewr, ID one
# of its own ext.d definitions' ids, and none begins sewr or luci-
# (scripts/sewr-acl-groups.py says why); and its definitions are what the
# clients accept and show whole. Checked as the build prepares, a hook
# that a package's own Build/Prepare or Package/NAME/install doesn't
# replace: by sewr-ext-check (ui/tools/), both, where Node 22.18 or later
# is on PATH; without it the ACL groups only, by the Python script, and
# a line saying the definitions weren't checked.
define Sewr/check
@if node -e 'process.features.typescript || process.exit(1)' 2>/dev/null; then \
	node $(SEWR_MK_DIR)ui/tools/sewr-ext-check.ts --name $(PKG_NAME) --type $(SEWR_TYPE) .; \
else \
	echo "$(PKG_NAME): definitions not checked: install Node.js 22.18 or later for sewr-ext-check" >&2; \
	python3 $(SEWR_MK_DIR)scripts/sewr-acl-groups.py $(PKG_NAME) ./root; \
fi
endef
ifneq ($(filter def app,$(SEWR_TYPE)),)
Hooks/Prepare/Pre += Sewr/check
endif

# a theme package ships its theme's two files, built on the host from its
# src/ (ui/tools/sewr-theme-build.ts; sewr's own: pnpm -C ui
# build:themes), and nothing else
define Sewr/theme-only
@d=./htdocs/ui/themes; [ -f $$$$d/$(SEWR_THEME).css ] && [ -f $$$$d/$(SEWR_THEME).json ] || { echo "$(PKG_NAME): htdocs/ui/themes/$(SEWR_THEME).css or .json missing, build them with: node $(SEWR_MK_DIR)ui/tools/sewr-theme-build.ts src/$(SEWR_THEME).css --label LABEL --out htdocs/ui/themes (sewr's own: pnpm -C ui build:themes)" >&2; exit 1; }; \
	other=$$$$(cd ./htdocs && find . ! -type d ! -path './ui/themes/$(SEWR_THEME).css' ! -path './ui/themes/$(SEWR_THEME).json'); \
	[ -z "$$$$other" ] || { echo "$(PKG_NAME): a sewr-theme package has only its theme's stylesheet and listing:" $$$$other >&2; exit 1; }
endef

# The web UI finds the installed themes in /www/ui/themes/index.json, which
# sewr-web's themes-index (packages/sewr-web/files/) makes anew from their listings
# on every theme package's install and removal (in an image too, under
# IPKG_INSTROOT); with sewr-web gone first, nothing is left to list for.
define Sewr/themes-index
s="$${IPKG_INSTROOT}/usr/libexec/sewr-web/themes-index"
[ -f "$$s" ] && sh "$$s" "$${IPKG_INSTROOT}"
exit 0
endef

# New ACLs and ubus objects (ucode plugins) take effect, or go away, when
# rpcd reloads. A reload forgets the rollback timer of an apply waiting for
# confirmation, leaving those changes in place unconfirmed, and clears
# rpcd's anonymous session, where sewr's plugin records how applies ended.
# So while an apply waits (uci apply for the anonymous session answers
# "permission denied", exit code 250), the reload waits in the background:
# until nothing waits, then 10 s more for clients to learn how it ended.
# rpcd's timer ends every apply, so the wait ends; as a safeguard it gives
# up (and doesn't reload) after 15 minutes on the same apply. A later
# install or removal of any sewr package replaces a wait that's still
# running, and with no apply waiting the reload still waits 3 s for that
# (each reload leaks rpcd's descriptors), so a transaction of several
# reloads once. LuCI's own postinst
# reloads rpcd at once: an apply waiting from LuCI is lost the same way.
define Sewr/rpcd-reload
[ -n "$${IPKG_INSTROOT}" ] || {
	script=/var/run/sewr-rpcd-reload
	pid=$$(cat $$script.pid 2>/dev/null)
	[ -n "$$pid" ] && grep -qs "$$script" /proc/$$pid/cmdline && kill $$pid
	cat > $$script <<'EOF'
waiting() {
	ubus call uci apply '{"ubus_rpc_session":"00000000000000000000000000000000","rollback":true,"timeout":30}' >/dev/null 2>&1
	[ $$? -eq 250 ]
}
[ "$$1" = check ] && { waiting; exit; }
slot() {
	ubus call session get '{"ubus_rpc_session":"00000000000000000000000000000000","keys":["rollback"]}' 2>/dev/null |
		jsonfilter -q -e '@.values.rollback.token'
}
echo $$$$ > /var/run/sewr-rpcd-reload.pid
# the next package of a transaction replaces this one before it reloads
sleep 3
n=0 token=$$(slot)
# a new apply during the 10 s: wait for that one too
while waiting; do
	while waiting; do
		sleep 5
		t=$$(slot)
		if [ "$$t" != "$$token" ]; then token=$$t n=0; else n=$$((n + 1)); fi
		[ $$n -lt 180 ] || {
			logger -t sewr "rpcd not reloaded: an apply has waited 15 minutes; run /etc/init.d/rpcd reload"
			rm -f /var/run/sewr-rpcd-reload.pid /var/run/sewr-rpcd-reload
			exit 0
		}
	done
	sleep 10
done
rm -f /var/run/sewr-rpcd-reload.pid /var/run/sewr-rpcd-reload
/etc/init.d/rpcd reload
EOF
	sh $$script check && echo "sewr: an apply is waiting for confirmation; rpcd reloads once it's over"
	sh $$script </dev/null >/dev/null 2>&1 &
}
endef

ifeq ($(SEWR_RPCD_RELOAD),1)
define Package/$(PKG_NAME)/postinst
#!/bin/sh
$(Sewr/rpcd-reload)
endef

define Package/$(PKG_NAME)/postrm
#!/bin/sh
$(Sewr/rpcd-reload)
endef
endif
