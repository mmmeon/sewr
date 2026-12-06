# The ACL groups a sewr def or app package defines (sewr.mk's Sewr/check,
# at its build's prepare step, where Node isn't: ui/tools/sewr-ext-check.ts
# checks the same where it is): each is named ID-sewr, ID one of the
# package's own ext.d definitions' ids, and none begins sewr, private-sewr
# or luci- (docs/extensions.md, rule 6). rpcd matches logins' grants by
# wildcard, so a sewr* group would reach every login granted sewr* (and a
# private-sewr* one every login granted one of sewr's private tiers) the
# moment the package is installed; apk refuses a second package owning a
# file another owns (ext.d/ID.json), so no two packages share a group.
#
#   python3 scripts/sewr-acl-groups.py PKG_NAME ROOT
#
# ROOT: the package's root/ (usr/share/sewr/ext.d, usr/share/rpcd/acl.d).
# Exits 1 with what's wrong.
import glob
import json
import os
import sys

pkg, root = sys.argv[1], sys.argv[2]
ids = {os.path.basename(f)[:-5] for f in glob.glob(os.path.join(root, 'usr/share/sewr/ext.d/*.json'))}
bad = []
for f in sorted(glob.glob(os.path.join(root, 'usr/share/rpcd/acl.d/*.json'))):
    name = os.path.basename(f)
    try:
        with open(f) as fh:
            acl = json.load(fh)
    except (OSError, ValueError) as e:
        sys.exit(f'{pkg}: {name}: not a JSON ACL file: {e}')
    if not isinstance(acl, dict):
        sys.exit(f'{pkg}: {name}: not an object of ACL groups')
    bad += [f'{name}: {g}' for g in acl if not (g.endswith('-sewr') and g[:-5] in ids and not g.startswith(('sewr', 'private-sewr', 'luci-')))]
if bad:
    sys.exit(f"{pkg}: an ACL group is named ID-sewr, ID one of the package's ext.d ids (not sewr*, private-sewr* or luci-*): " + ', '.join(bad))
