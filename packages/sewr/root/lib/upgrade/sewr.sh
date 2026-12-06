# sewr: the note of an apply left unconfirmed (/etc/sewr/unconfirmed,
# rpcd/ucode/sewr and ucode/sewr/unconfirmed.uc) is this boot's: carried
# by a backup or kept settings, it would give a wrong notice after a
# restore or an upgrade. sysupgrade sources this before it lists what to
# keep (-b, -c, -o and a firmware upgrade keeping settings) and runs the
# list through each function in sysupgrade_init_conffiles.
sewr_unconfirmed_out() {
	sed -i -e '\#^/*etc/sewr/unconfirmed/#d' -e '\#^/*etc/sewr/unconfirmed$#d' "$1"
}
sysupgrade_init_conffiles="$sysupgrade_init_conffiles sewr_unconfirmed_out"
