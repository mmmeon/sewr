{%
// fw4's ruleset as `fw4 print` makes it, from the firewall config with a
// session's staged changes: sewr-firewall's check runs it as
//   ucode -T -S fw4-check.uc SAVE_DIR OUTPUT [EDITED]
// SAVE_DIR is rpcd's directory of the session's changes (it may not be
// there: nothing staged), OUTPUT where the ruleset goes. fw4 makes its uci
// cursor with no arguments; here that cursor gets SAVE_DIR for its changes.
// EDITED, a JSON file { section, path, type, position, chain, enabled }:
// one include as the page edits it, in place of that section's options
// (an empty one unset), or with no section a new include after the others
// (said in fw4's warnings as @include[new]); whether the rendered ruleset
// includes its file goes to stdout ("included" or "left out").
// fw4's warnings go to stderr ("[!] ..."), as fw4 check prints them.
let uci = require("uci"), fs = require("fs");
let save = ARGV[0], out = ARGV[1];
if (type(save) != "string" || type(out) != "string")
	die("usage: fw4-check.uc SAVE_DIR OUTPUT [EDITED]");
let edited = ARGV[2] ? json(fs.readfile(ARGV[2]) ?? "null") : null;
if (ARGV[2] && type(edited?.path) != "string")
	die(`can't read ${ARGV[2]}`);
let cursor = uci.cursor;
uci.cursor = (...args) => length(args) ? cursor(...args) : cursor(null, save);
let fw4 = require("fw4");
// a section's options with the edited include's in place
function as_edited(data) {
	let x = { ...data };
	for (let k in [ "path", "type", "position", "chain", "enabled" ]) {
		if (edited[k] != "")
			x[k] = edited[k];
		else
			delete x[k];
	}
	return x;
}
if (edited) {
	fw4.sewr_parse_include = fw4.parse_include;
	fw4.parse_include = function(data) {
		return this.sewr_parse_include(edited.section != "" && data[".name"] == edited.section ? as_edited(data) : data);
	};
	fw4.sewr_section_id = fw4.section_id;
	fw4.section_id = function(sid) {
		return sid == "sewr_edited" ? "@include[new]" : this.sewr_section_id(sid);
	};
}
fw4.load(false);
if (edited && edited.section == "")
	fw4.parse_include(as_edited({ ".name": "sewr_edited", ".type": "include" }));
let ruleset = render("/usr/share/firewall4/templates/ruleset.uc", { fw4, type, exists, length, include });
if (fs.writefile(out, ruleset) == null)
	die(`can't write ${out}`);
// (in the ruleset as rendered: a chain the template never makes leaves it out too)
if (edited)
	print(index(ruleset, sprintf('include "%s"', edited.path)) >= 0 ? "included\n" : "left out\n");
%}
