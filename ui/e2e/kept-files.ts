// Files and directories an e2e run may change on the router, kept before
// it and put back after (admin-fixture.ts, firewall-fixture.ts): copied
// into a directory of the router's own (kept), so any run's clean-up, or
// the fixture's command line, finds them. A backup an earlier run left is
// refused, never reused. Putting back is atomic per file and directory: a
// file whose content, mode or owner differ is written beside it from the
// saved copy (cp -p) and moved over it; a directory is swapped in whole
// from a copy extracted beside it, so a failing tar never leaves it gone.
// A file or directory the run made is removed. Symbolic links are refused:
// what they point to isn't the fixture's to save or put back.

import type { RouterShell } from './startup-script.ts';

export interface KeptFiles {
	kept: string;      // the directory on the router the copies go to
	files: string[];
	dirs: string[];
	// a file's copy fixed before it goes back, as a shell command on $saved
	// writing $new (/etc/shadow: root's line as it is now)
	fix?: Record<string, string>;
	restore: string;   // how to put an earlier run's backup back (said when refusing)
	discard: string;   // how to drop it
}

// Refuses to start over a backup an earlier run left (kept/.saved): it
// says where, how old, and how to restore or discard it.
export function keepFiles(router: RouterShell, k: KeptFiles): void {
	const left = router(`[ -e ${k.kept}/.saved ] && { t=$(cat ${k.kept}/.saved); [ -n "$t" ] && echo $(( $(date +%s) - t )) || echo unknown; } || true`).trim();
	if (left) {
		const age = left === 'unknown' ? 'of unknown age' : `${Math.round(Number(left) / 60)} min old`;
		throw new Error(`an earlier run's backup is on the router at ${k.kept} (${age}): put it back with \`${k.restore}\`, or discard it with \`${k.discard}\`, then run again`);
	}
	const files = k.files.join(' '), dirs = k.dirs.join(' ');
	router(`for x in ${files} ${dirs}; do if [ -L $x ]; then echo "$x is a symbolic link: the fixture saves and puts back only files and directories; check it by hand" >&2; exit 1; fi; done`);
	// (its marker, with the time, written last: a save cut short has none, nothing was changed yet, and it's made again)
	router(`rm -rf ${k.kept} && mkdir -p ${k.kept}/files ${k.kept}/dirs && chmod 700 ${k.kept}`
		+ ` && for f in ${files}; do if [ -e $f ]; then mkdir -p ${k.kept}/files$(dirname $f) && cp -p $f ${k.kept}/files$f || exit 1; fi; done`
		+ ` && for d in ${dirs}; do if [ -d $d ]; then tar -C / -cf ${k.kept}/dirs/$(echo $d | tr / _).tar ${'${d#/}'} || exit 1; fi; done && date +%s > ${k.kept}/.saved`);
}

// Everything as it was before the run; true if anything had to be put
// back, undefined if there was no backup. Any step that fails is said
// (thrown), and the backup is then kept.
export function putBackFiles(router: RouterShell, k: KeptFiles): boolean | undefined {
	const fixes = Object.entries(k.fix ?? {}).map(([f, cmd]) => `; if [ $f = ${f} ]; then ${cmd} || { fail "$f (fixing)"; rm -f $new; continue; }; fi`).join('');
	const out = router(`[ -e ${k.kept}/.saved ] || { echo none; exit 0; }; changed=no; failed=''`
		+ `; fail() { failed="$failed; $1"; }`
		// (mode, owner and group: no stat on the router)
		+ `; meta() { ls -ldn "$1" | awk '{print $1, $3, $4}'; }`
		// (a directory's files, modes and owners, by their sums: no diff on the router)
		+ `; sums() { [ -d "$1" ] && cd "$1" && find . -exec ls -ldn {} + | awk '{print $1, $3, $4, $NF}' | sort && find . -type f -exec md5sum {} + | sort; }`
		+ `; for f in ${k.files.join(' ')}; do saved=${k.kept}/files$f; new=$f.sewr-e2e-new`
		+ `; if [ -e $saved ]; then rm -f $new; cp -p $saved $new || { fail "$f (copying)"; rm -f $new; continue; }`
		+ fixes
		+ `; if [ -e $f ] && cmp -s $f $new && [ "$(meta $f)" = "$(meta $new)" ]; then rm -f $new; else mv $new $f && changed=yes || { fail $f; rm -f $new; }; fi`
		+ `; elif [ -e $f ]; then rm -f $f && changed=yes || fail $f; fi; done`
		+ `; for d in ${k.dirs.join(' ')}; do t=${k.kept}/dirs/$(echo $d | tr / _).tar; new=$(dirname $d)/.sewr-e2e-new; old=$d.sewr-e2e-old`
		+ `; if [ -e $t ]; then rm -rf $new; mkdir -p $new && tar -C $new -xf $t || { fail "$d (extracting)"; rm -rf $new; continue; }`
		+ `; if [ "$(sums $new$d)" != "$(sums $d)" ]; then rm -rf $old; if { [ ! -e $d ] || mv $d $old; } && mv $new$d $d; then changed=yes; rm -rf $old`
		+ `; else if [ -e $d ] || [ ! -e $old ] || mv $old $d; then fail $d; else fail "$d (it's gone: the old one is left at $old)"; fi; fi; fi; rm -rf $new`
		+ `; elif [ -e $d ]; then rm -rf $d && changed=yes || fail $d; fi; done`
		+ `; if [ -n "$failed" ]; then echo "failed$failed"; else rm -rf ${k.kept}; echo $changed; fi`).trim();
	if (out.startsWith('failed')) throw new Error(`couldn't put back ${out.slice(8)}: the backup is kept at ${k.kept}`);
	return out === 'none' ? undefined : out === 'yes';
}
