import { apartCall, onLocale, type Session, setAsides, Ubus } from '@sewr/core';
import { memoryAsides } from './asides.ts';
import { render } from 'ink';
import { parseArgs } from 'node:util';
import { App } from './app.tsx';
import { wantsAscii } from './glyphs.ts';
import { Glyphs, stylesShown } from './ink-text.tsx';
import { frame } from './frame.ts';
import { loadKeymap, setKeymap } from './keymap.ts';
import { passwordFrom } from './password-command.ts';
import { setChartForm } from './chart.tsx';
import { loadSettings } from './settings.ts';
import { goto, typing } from './keys.ts';
import { keyByKey } from './stdin.ts';

const usage = `usage: sewr [options] [host]
       sewr --demo [options]

  host                 router address or URL (default: $WRT_HOST or 192.168.1.1);
                       a bare address means https://
  -u, --user NAME      login user (default: root)
      --password-command CMD
                       sign in with the first line CMD prints (run by the
                       shell), e.g. 'pass show router' (default: the
                       password is asked for)
  -k, --insecure       accept the router's self-signed certificate
  -i, --interval SECS  refresh interval (default: 5)
      --demo           try sewr without a router: a made-up one in sewr
                       itself, from replies recorded from a test router;
                       settings apply in memory only, and what would act
                       on the world (reboot, flash, restore, install,
                       start or stop a service, diagnostics) is refused.
                       Nothing is sent anywhere. Takes no host, -k or
                       --password-command.
      --no-fullscreen  draw in the terminal's scrollback, left there on
                       quitting (default: the whole window, as vim does,
                       the scrollback as it was on quitting)
      --no-vim         no vim keys (h j k l move as the arrows do, gg
                       to the top, G to the bottom; g and a key to a page:
                       go overview, gi interfaces, gw wireless, gf firewall,
                       gd dhcp, gl log, gs system, gp packages, gh health,
                       gr routes, gc connections, g, (a comma) sewr
                       settings; not while typing)
      --keys FILE      keybindings (default: $XDG_CONFIG_HOME/sewr/keys.toml
                       or ~/.config/sewr/keys.toml, when there), TOML:
                         vim = true        # false: as --no-vim
                         [keys]
                         down = ["j", "J"]
                         home = []
                         [goto]
                         firewall = ["gf", "gF"]
                         "wireless/scan" = "gS"
                       actions: up, down, left, right, home, end, pageup,
                       pagedown, or one character (the app's key); goto
                       takes a page's path, its leading / left out
                       (overview: /); one given has these keys in place
                       of vim's
      --chart FORM     how charts over time are drawn: line, area or bars,
                       of the forms each chart allows (default: tui.toml's
                       chart = "...", beside keys.toml, else line)
      --ascii          draw with ASCII only
      --unicode        draw with Unicode whatever the terminal seems to take
                       (default: ASCII where TERM is linux or dumb, or the
                       locale isn't UTF-8: the first of LC_ALL, LC_CTYPE
                       and LANG that's set and not empty, none being C;
                       names shown as ??? where the terminal can show
                       them: set LANG=C.UTF-8 or pass --unicode)
  -h, --help
`;

const { values: opts, positionals } = parseArgs({
	allowPositionals: true,
	allowNegative: true,
	options: {
		user: { type: 'string', short: 'u', default: 'root' },
		'password-command': { type: 'string' },
		insecure: { type: 'boolean', short: 'k', default: false },
		interval: { type: 'string', short: 'i', default: '5' },
		ascii: { type: 'boolean', default: false },
		unicode: { type: 'boolean', default: false },
		demo: { type: 'boolean', default: false },
		fullscreen: { type: 'boolean', default: true },
		vim: { type: 'boolean', default: true },
		keys: { type: 'string' },
		chart: { type: 'string' },
		help: { type: 'boolean', short: 'h', default: false },
	},
});

const interval = Number(opts.interval);
// (the demo has no router: no host, no certificate to accept, no sign-in)
if (opts.help || positionals.length > (opts.demo ? 0 : 1) || (opts.demo && (opts.insecure || opts['password-command'] !== undefined)) || !(interval >= 1) || (opts.ascii && opts.unicode)) {
	process.stderr.write(usage);
	process.exit(opts.help ? 0 : 2);
}

// the keys that stand for others (keymap.ts): a file that's wrong stops here
let keymap;
try {
	keymap = loadKeymap({ noVim: !opts.vim, file: opts.keys, env: process.env });
} catch (e) {
	process.stderr.write(`sewr: ${(e as Error).message}\n`);
	process.exit(2);
}

// the settings (settings.ts): tui.toml, a flag over it; a file that's wrong stops here
try {
	setChartForm(loadSettings({ env: process.env, chart: opts.chart }).chart);
} catch (e) {
	process.stderr.write(`sewr: ${(e as Error).message}\n`);
	process.exit(2);
}

// key input needs raw mode, which only a terminal has
if (!process.stdin.isTTY) {
	process.stderr.write('sewr: stdin is not a terminal\n');
	process.exit(2);
}

// the password, from the command given: one that fails stops here
let password: string | undefined;
if (opts['password-command'] !== undefined) {
	try {
		password = passwordFrom(opts['password-command']);
	} catch (e) {
		process.stderr.write(`sewr: ${(e as Error).message}\n`);
		process.exit(2);
	}
}

// the router: the one given, or the demo's in the process (demo.ts, loaded
// only then), signed in already
let origin: string, ubus: Ubus, session: Session | undefined;
if (opts.demo) {
	const { DEMO_ORIGIN, startDemo } = await import('./demo.ts');
	origin = DEMO_ORIGIN;
	({ ubus, session } = await startDemo(opts.user));
} else {
	const host = positionals[0] ?? process.env.WRT_HOST ?? '192.168.1.1';
	origin = /^https?:\/\//.test(host) ? host : `https://${host}`;
	// -k: undici's own fetch with an agent that skips certificate checks
	// (Node's global fetch can't take a dispatcher from a different undici
	// version); loaded only then, a chunk of its own, as undici is a third
	// of the bundle
	let fetch: ((input: string, init: RequestInit) => Promise<Response>) | undefined;
	if (opts.insecure) {
		const { Agent, fetch: undiciFetch } = await import('undici');
		const dispatcher = new Agent({ connect: { rejectUnauthorized: false } });
		fetch = (input, init) => undiciFetch(input, { ...(init as object), dispatcher }) as unknown as Promise<Response>;
	}
	ubus = new Ubus({ url: new URL('/ubus', origin).href, ...(fetch && { fetch }), merge: { apart: apartCall } });
}

// ASCII mode (glyphs.ts): asked for, or what the terminal seems to take
const ascii = opts.ascii || (!opts.unicode && wantsAscii(process.env));
const styled = !ascii || stylesShown();

// Ctrl-C is the app's: it asks before dropping what quitting drops; the
// keys one at a time (stdin.ts: several in one read aren't lost)
frame.spare = opts.fullscreen ? 0 : 1;
setKeymap(keymap);
// the kinds of aside shown before the router says the login's (none)
setAsides(memoryAsides.get() ?? []);
const tree = () => <Glyphs ascii={ascii} styled={styled}><App ubus={ubus} origin={origin} user={opts.user} password={password} intervalMs={interval * 1000} session={session} demo={opts.demo} /></Glyphs>;
const app = render(tree(), { exitOnCtrlC: false, stdin: keyByKey(process.stdin, { map: keymap, typing, onGoto: goto }), alternateScreen: opts.fullscreen });
// another language (core's setLocale): everything worded again
onLocale(() => app.rerender(tree()));
// ended: what's still under way (a request, a loop's sleep) doesn't keep it running
app.waitUntilExit().then(() => process.exit(0), () => process.exit(1));
