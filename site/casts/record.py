#!/usr/bin/env python3
"""Record sewr's terminal client in demo mode as an asciinema v2 cast.

Regenerate (from anywhere; build the client first if the UI changed):
    pnpm -C ui/tui build && python3 site/casts/record.py
Writes site/casts/tui-demo.cast. Needs only Python 3 and Node; nothing sent
anywhere (--demo is a fake router in the process). Edit STEPS to change the story.
Play: asciinema-player on the cast, or `asciinema play site/casts/tui-demo.cast`.
"""
import fcntl, json, os, pty, re, select, struct, sys, termios, time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(HERE))
OUT = os.path.join(HERE, 'tui-demo.cast')
BUNDLE = os.path.join(ROOT, 'ui', 'tui', 'dist', 'sewr.mjs')
COLS, ROWS = 100, 30

# (keys, pause after in seconds). Keys are sent as typed; named: <enter> <esc> <tab> <right> <left> <down> <up>
STEPS = [
    ('', 4.0),                                   # Overview
    ('g', 2.5), ('<down>', 0.6), ('<down>', 0.6), ('<esc>', 1.0),   # the page list, then back
    ('3', 3.5),                                  # Wireless clients
    ('2', 5.0),                                  # Graphs
    ('gl', 3.0), ('<down>', 0.5), ('<down>', 0.5), ('<down>', 0.6), ('<up>', 2.0),   # System log
    ('gi', 3.5),                                 # Interfaces
    ('gd', 3.5),                                 # DHCP
    ('gf', 3.0),                                 # Firewall: edit SYN-flood rate
    ('<down>', 0.5), ('<down>', 0.5), ('<down>', 0.5), ('<down>', 0.7),
    ('<enter>', 1.2), ('\x15', 0.6), ('4', 0.4), ('0', 0.8), ('<enter>', 1.2),
    ('s', 4.0),                                  # staged: the changes bar shows
    ('x', 3.0), ('y', 2.5),                      # revert it, not apply
    ('q', 1.0),                                  # quit
]

KEYS = {'<enter>': '\r', '<esc>': '\x1b', '<tab>': '\t', '<right>': '\x1b[C', '<left>': '\x1b[D',
        '<down>': '\x1b[B', '<up>': '\x1b[A'}

def expand(keys):
    return re.sub(r'<\w+>', lambda m: KEYS[m.group(0)], keys)

def screen(events):
    # tiny emulator for what Ink emits (erase line, cursor up, newline): the current frame
    lines, r = [''], 0
    for _, _, d in events:
        for tok in re.findall(r'\x1b\[[0-9;?]*[A-Za-z]|\n|\r|[^\x1b\n\r]+', d):
            if tok == '\x1b[2K': lines[r] = ''
            elif tok == '\x1b[1A': r = max(0, r - 1)
            elif tok == '\n':
                r += 1
                while len(lines) <= r: lines.append('')
            elif tok.startswith('\x1b') or tok == '\r': pass
            else: lines[r] += tok
    return '\n'.join(l.rstrip() for l in lines).strip('\n')

def run(steps, probe=False):
    env = dict(os.environ, TERM='xterm-256color', LANG='C.UTF-8', COLUMNS=str(COLS), LINES=str(ROWS))
    for k in ('LC_ALL', 'NO_COLOR'):
        env.pop(k, None)
    env['HOME'] = '/tmp/sewr-cast-home'  # keeps the compile cache and config out of the real home
    os.makedirs(env['HOME'], exist_ok=True)
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir('/')
        os.execvpe('node', ['node', BUNDLE, '--demo'], env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack('HHHH', ROWS, COLS, 0, 0))
    t0 = time.monotonic()
    events, status = [], None

    def pump(seconds):
        nonlocal status
        end = time.monotonic() + seconds
        got = b''
        while True:
            left = end - time.monotonic()
            if left <= 0:
                break
            r, _, _ = select.select([fd], [], [], left)
            if r:
                try:
                    d = os.read(fd, 65536)
                except OSError:
                    break
                if not d:
                    break
                got += d
                events.append([round(time.monotonic() - t0, 6), 'o', d.decode('utf-8', 'replace')])
        return got

    pump(0.3)
    for keys, pause in steps:
        for ch in re.findall(r'<\w+>|.', keys):
            os.write(fd, expand(ch).encode())
            pump(0.08)  # a sequence like gf must come quickly, or g opens the page list
        pump(pause)
        if probe and (keys, pause) == steps[-1]:
            print('=== after %r' % keys)
            print(screen(events))
    pump(1.0)
    for _ in range(30):
        p, st = os.waitpid(pid, os.WNOHANG)
        if p:
            status = os.waitstatus_to_exitcode(st)
            break
        pump(0.1)
    else:
        os.kill(pid, 9)  # the script did not quit the client
        os.waitpid(pid, 0)
    return events, status

def main():
    probe = '--probe' in sys.argv
    events, status = run(STEPS, probe)
    if probe:
        print('exit', status)
        return
    header = {'version': 2, 'width': COLS, 'height': ROWS, 'timestamp': int(time.time()),
              'title': 'sewr terminal client (demo)', 'env': {'TERM': 'xterm-256color', 'SHELL': '/bin/sh'}}
    with open(OUT, 'w') as f:
        f.write(json.dumps(header) + '\n')
        for e in events:
            f.write(json.dumps(e, ensure_ascii=False) + '\n')
    print('wrote', OUT, 'exit', status, 'duration', events[-1][0], 'events', len(events))
    if status != 0:
        sys.exit(1)

if __name__ == '__main__':
    main()
