# sewr-theme-example

A template `sewr-theme-*` package: a warm paper look for sewr's web UI,
light and dark, written against the theme contract only.

```
Makefile.example includes $(TOPDIR)/feeds/sewr/sewr.mk
src/example.css  the theme
htdocs/          built from src/ (git-ignored): what the package installs
```

Build its two files before the package (from sewr's checkout or
`feeds/sewr`):

```sh
node ui/tools/sewr-theme-build.ts path/to/sewr-theme-example/src/example.css \
	--label Example --out path/to/sewr-theme-example/htdocs/ui/themes
./dev.sh up --pkg path/to/sewr-theme-example     # then Look in the header menu
```

## Making your own from it

Copy the directory, then rename `Makefile.example` to `Makefile` (sewr's
feed keeps it out of the SDK's sight that way), and the directory and `PKG_NAME`
(`sewr-theme-NAME`) and `src/example.css` to `src/NAME.css`; build with
your `--label`. Keep the two `--bg` rules at the start of a line.
[docs/packages.md](../../../docs/packages.md) has the rest.
