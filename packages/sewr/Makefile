#
# This is free software, licensed under the MIT License.
#

include $(TOPDIR)/rules.mk

PKG_NAME:=sewr
PKG_VERSION:=0.1.8
PKG_RELEASE:=1
PKG_LICENSE:=MIT
PKG_LICENSE_FILES:=LICENSE

SEWR_TITLE:=sewr rpcd plugins and ACLs
SEWR_DEPENDS:=rpcd (>=0), rpcd-mod-file (>=0), rpcd-mod-iwinfo (>=0), rpcd-mod-ucode (>=0), ucode (>=0), ucode-mod-fs (>=0), ucode-mod-ubus (>=0), ucode-mod-uci (>=0), ucode-mod-log (>=0), uhttpd (>=0), uhttpd-mod-ubus (>=0)
define SEWR_DESCRIPTION
  The ubus API the sewr clients (the web UI in the sewr-web package and
  the terminal client) use over uhttpd's /ubus: rpcd ucode plugins for
  applying settings with LuCI-style rollback, diagnostics, system,
  backup, scheduled tasks, packages, firmware and monitoring, their ACL
  groups, and the definitions other packages add in /usr/share/sewr/ext.d
  (extensions).
endef

include ../../sewr.mk

define Package/sewr/install
	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d $(1)/usr/share/rpcd/ucode $(1)/usr/share/ucode/sewr $(1)/usr/libexec/sewr $(1)/usr/share/sewr/ext.d $(1)/usr/share/sewr/rpcd $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) ./root/usr/share/rpcd/acl.d/sewr.json $(1)/usr/share/rpcd/acl.d/
	$(INSTALL_DATA) ./root/usr/share/rpcd/ucode/sewr $(1)/usr/share/rpcd/ucode/
	$(INSTALL_DATA) ./root/usr/share/sewr/rpcd/sewr-diag $(1)/usr/share/sewr/rpcd/
	$(INSTALL_DATA) ./root/usr/share/sewr/rpcd/sewr-system $(1)/usr/share/sewr/rpcd/
	$(INSTALL_DATA) ./root/usr/share/sewr/rpcd/sewr-logins $(1)/usr/share/sewr/rpcd/
	$(INSTALL_DATA) ./root/usr/share/sewr/rpcd/sewr-backup $(1)/usr/share/sewr/rpcd/
	$(INSTALL_DATA) ./root/usr/share/sewr/rpcd/sewr-cron $(1)/usr/share/sewr/rpcd/
	$(INSTALL_DATA) ./root/usr/share/sewr/rpcd/sewr-packages $(1)/usr/share/sewr/rpcd/
	$(INSTALL_DATA) ./root/usr/share/sewr/rpcd/sewr-firmware $(1)/usr/share/sewr/rpcd/
	$(INSTALL_DATA) ./root/usr/share/sewr/rpcd/sewr-monitor $(1)/usr/share/sewr/rpcd/
	$(INSTALL_DATA) ./root/usr/share/sewr/rpcd/sewr-ext $(1)/usr/share/sewr/rpcd/
	$(INSTALL_DATA) ./root/usr/share/sewr/rpcd/sewr-firewall $(1)/usr/share/sewr/rpcd/
	$(INSTALL_DATA) ./root/usr/share/sewr/fw4-check.uc $(1)/usr/share/sewr/
	$(INSTALL_DATA) ./root/usr/share/ucode/sewr/common.uc $(1)/usr/share/ucode/sewr/
	$(INSTALL_DATA) ./root/usr/share/ucode/sewr/md5crypt.uc $(1)/usr/share/ucode/sewr/
	$(INSTALL_DATA) ./root/usr/share/ucode/sewr/ext.uc $(1)/usr/share/ucode/sewr/
	$(INSTALL_DATA) ./root/usr/share/ucode/sewr/apk.uc $(1)/usr/share/ucode/sewr/
	$(INSTALL_DATA) ./root/usr/share/ucode/sewr/upload.uc $(1)/usr/share/ucode/sewr/
	$(INSTALL_DATA) ./root/usr/share/ucode/sewr/archive.uc $(1)/usr/share/ucode/sewr/
	$(INSTALL_DATA) ./root/usr/share/ucode/sewr/history.uc $(1)/usr/share/ucode/sewr/
	$(INSTALL_DATA) ./root/usr/share/ucode/sewr/drift.uc $(1)/usr/share/ucode/sewr/
	$(INSTALL_DATA) ./root/usr/share/ucode/sewr/prefs.uc $(1)/usr/share/ucode/sewr/
	$(INSTALL_DATA) ./root/usr/share/ucode/sewr/external.uc $(1)/usr/share/ucode/sewr/
	$(INSTALL_DATA) ./root/usr/share/ucode/sewr/unconfirmed.uc $(1)/usr/share/ucode/sewr/
	$(INSTALL_BIN) ./root/usr/libexec/sewr/apk-job $(1)/usr/libexec/sewr/
	$(INSTALL_BIN) ./root/usr/libexec/sewr/external-rollback $(1)/usr/libexec/sewr/
	# kept across upgrades: the HTTPS certificates the Administration page
	# adds (sewr-system), the logins' preferences (sewr prefs), the custom
	# rules' files the Firewall page writes (sewr-firewall)
	$(INSTALL_DATA) ./root/lib/upgrade/keep.d/sewr $(1)/lib/upgrade/keep.d/
	# left out of backups and kept settings: the note of an apply left
	# unconfirmed (sysupgrade sources /lib/upgrade/*.sh)
	$(INSTALL_DATA) ./root/lib/upgrade/sewr.sh $(1)/lib/upgrade/
	# the version sewr-ext list hands the clients (root/'s says dev, for
	# the dev container, which links root/ as it is)
	echo '$(PKG_VERSION)-r$(PKG_RELEASE)' > $(1)/usr/share/sewr/version
	chmod 0644 $(1)/usr/share/sewr/version
endef

$(eval $(call BuildPackage,$(PKG_NAME)))
