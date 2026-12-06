#!/usr/bin/env python3
"""A small client of sewr's API, with nothing of sewr's code: Python's
standard library and docs/api.md. Copy it and make it yours.

  sewr-example.py URL [info | status | pending | set-hostname NAME [--undo] [--timeout S]]

URL is the router's address, e.g. http://192.168.1.1. The login comes from
SEWR_USER and SEWR_PASSWORD, or is asked for. SEWR_CAFILE: a certificate to
trust for https. Exit status: 0 done, 1 failed, 2 usage, 3 refused or busy
(try again later), 4 the change was rolled back.
"""

import argparse
import getpass
import json
import os
import re
import ssl
import sys
import time
import urllib.error
import urllib.request

ANON = '0' * 32  # the session to log in with
EXIT_FAILED, EXIT_USAGE, EXIT_LATER, EXIT_ROLLED_BACK = 1, 2, 3, 4
STATUS = {2: 'INVALID_ARGUMENT', 4: 'NOT_FOUND', 5: 'NO_DATA', 6: 'PERMISSION_DENIED',
          7: 'TIMEOUT', 8: 'NOT_SUPPORTED', 9: 'UNKNOWN_ERROR'}


class UbusError(Exception):
    """A call that didn't answer with a result: kind 'status' (a ubus status),
    'rpc' (uhttpd's JSON-RPC error) or 'network' (no answer)."""

    def __init__(self, kind, code, what):
        self.kind, self.code = kind, code
        name = STATUS.get(code, code) if kind == 'status' else code
        super().__init__(f'{what}: {kind} {name}')

    @property
    def denied(self):  # no grant, or the session is gone
        return self.kind == 'rpc' and self.code == -32002

    @property
    def uncertain(self):  # the call may still be carried out
        return (self.kind == 'status' and self.code == 7) or self.kind == 'network'


class Router:
    def __init__(self, url, user, password, cafile=None):
        self.url = url.rstrip('/') + '/ubus'
        self.user, self.password = user, password
        self.context = ssl.create_default_context(cafile=cafile) if cafile else None
        self.sid = ANON
        self.token = None  # the token of this client's own apply
        self.warned = False  # warned of a session shared with another client

    def call(self, obj, method, args=None):
        """The data of an OK reply ({} when there's none), else UbusError."""
        body = json.dumps({'jsonrpc': '2.0', 'id': 1, 'method': 'call',
                           'params': [self.sid, obj, method, args or {}]}).encode()
        req = urllib.request.Request(self.url, body, {'Content-Type': 'application/json'})
        try:  # rpcd answers by itself after 30 s; wait a little longer
            with urllib.request.urlopen(req, timeout=40, context=self.context) as res:
                reply = json.load(res)
        except (urllib.error.URLError, OSError, ValueError) as e:
            raise UbusError('network', None, f'{obj} {method} ({e})') from e
        if 'error' in reply:
            raise UbusError('rpc', reply['error'].get('code'), f'{obj} {method}')
        status, *data = reply['result']
        if status != 0:
            raise UbusError('status', status, f'{obj} {method}')
        return data[0] if data else {}

    def login(self):
        self.sid = ANON
        # timeout: seconds without a call before rpcd ends the session
        data = self.call('session', 'login', {'username': self.user, 'password': self.password, 'timeout': 600})
        self.sid = data['ubus_rpc_session']

    def granted(self, obj, method):
        """Whether this login may call obj.method (an error means the session is gone)."""
        return self.call('session', 'access', {'scope': 'ubus', 'object': obj, 'function': method})['access']

    def call_busy(self, obj, method, args=None, tries=5):
        """call, again after a pause while it answers busy (nothing was done)."""
        for _ in range(tries - 1):
            data = self.call(obj, method, args)
            if refused(data) != 'busy':
                return data
            print(f'  {obj} {method}: busy ({data.get("what")}), trying again', file=sys.stderr)
            time.sleep(3)
        return self.call(obj, method, args)


def refused(data):
    return data.get('refused') if isinstance(data, dict) else None


def show_info(r):
    i = r.call('sewr', 'info')
    print(f'sewr {i["version"]}, api {i["api"]}, definition format {i["ext"]["format"]}')
    print('objects:', ' '.join(i['objects']))
    return 0


def show_status(r):
    board, info = r.call('system', 'board'), r.call('system', 'info')
    mem = info['memory']
    print(f'{board["hostname"]}: {board.get("model", "?")}, {board["release"]["description"]}')
    print(f'up {info["uptime"] // 3600} h {info["uptime"] % 3600 // 60} min,'
          f' load {" ".join(f"{x / 65536:.2f}" for x in info["load"])},'
          f' memory {mem.get("available", mem["free"]) // 2**20} of {mem["total"] // 2**20} MiB available')
    # feature detection: the object is there (sewr info) and this login may call it
    if 'sewr-monitor' not in r.call('sewr', 'info')['objects'] or not r.granted('sewr-monitor', 'stats'):
        print('traffic: not granted (sewr-monitor)')
        return 0
    netdev = r.call('sewr-monitor', 'stats')['netdev']
    for line in netdev.splitlines()[2:]:  # /proc/net/dev: two header lines
        dev, counters = line.split(':', 1)
        c = counters.split()
        print(f'  {dev.strip():12} rx {int(c[0]) / 2**20:10.1f} MiB  tx {int(c[8]) / 2**20:10.1f} MiB')
    return 0


def describe_pending(p):
    if not p['pending']:
        last = p.get('last')
        return f'nothing waits (last apply: {last["result"]}, {last["age"]} s ago)' if last else 'nothing waits'
    if p.get('foreign'):
        return 'a plain uci apply waits, which nobody here can confirm'
    whose = "this session's" if p['own'] else "another session's"
    return f'{whose} apply waits: {p["remaining"]} s until it rolls back'


def show_pending(r):
    print(describe_pending(r.call_busy('sewr', 'pending')))
    return 0


def system_section(r):
    """The system config's section name and its hostname."""
    values = r.call('uci', 'get', {'config': 'system', 'type': 'system'})['values']
    name, section = next(iter(values.items()))
    return name, section.get('hostname')


SHARED = ('warning: this login\'s session has an apply waiting from another client (rpcd hands it '
          'to any login of the same user): give each client its own rpcd login')


def warn_shared(r):
    if not r.warned:
        r.warned = True
        print(SHARED, file=sys.stderr)


def may_apply(r):
    """None if nothing waits and nothing is staged in this session, else an exit
    status. An apply that waits isn't ours, even when it's this session's
    (own: true): rpcd hands the applying session to its user signing in."""
    p = r.call_busy('sewr', 'pending')
    if refused(p) or p['pending']:
        if p.get('own'):
            warn_shared(r)
        print(f'not now: {describe_pending(p) if not refused(p) else "busy"}')
        return EXIT_LATER
    if r.call('uci', 'changes').get('changes'):  # staged by another client of this login
        print('not now: this session has changes staged by another client')
        return EXIT_LATER
    return None


def mine(r, section, name):
    """this session's staged changes are exactly ours (one host name, nothing else)"""
    return r.call('uci', 'changes').get('changes') == {'system': [['set', section, 'hostname', name]]}


def revert_mine(r, section, name):
    """drop our change if it's all that's staged (never another client's):
    False if it's left staged, as rpcd refuses uci revert while any apply waits"""
    if not mine(r, section, name):
        return True
    try:
        r.call('uci', 'revert', {'config': 'system'})
        return True
    except UbusError as e:
        if e.kind == 'status' and e.code == 6:  # PERMISSION_DENIED: an apply waits
            print('  the change stays staged (uci revert is refused while an apply waits):'
                  ' revert it once that apply has ended', file=sys.stderr)
            return False
        raise


def lost_apply(r, sent, deadline, section, name):
    """apply's reply never came, so there's no token: ask sewr pending until it
    answers (as StagedChanges' #lost does): the apply's reply, or an exit status"""
    while True:
        try:
            p = r.call_busy('sewr', 'pending')
        except UbusError as e:
            if not e.uncertain or time.monotonic() > deadline + 30:
                raise
            p = {'refused': 'no answer'}
        if refused(p):  # busy, or no answer: not known yet
            if time.monotonic() > deadline + 30:
                print('the apply timed out, and how it went is unknown: unless confirmed,'
                      ' the router has put the old settings back by its own timer')
                return EXIT_FAILED
            time.sleep(2)
            continue
        if p['pending'] and p['own'] and p.get('token'):
            # nothing waited before (may_apply checked, in this session): it's ours
            return {'token': p['token'], 'holdoff': p['holdoff'], 'remaining': p['remaining']}
        # how ours ended, as StagedChanges reckons it: the plugin's record of
        # this session's last apply if it's recent, else what's staged
        last = p.get('last') or {}
        ended = last.get('result') if last.get('own') and last['age'] <= time.monotonic() - sent + 2 else None
        if ended in (None, 'not-applied'):
            ended = 'not-applied' if mine(r, section, name) else 'confirmed'
        print(f'the apply timed out; then: {ended}')
        if ended == 'confirmed':
            return 0
        if ended == 'not-applied':
            print('not applied: the change is still staged')
        revert_mine(r, section, name)
        return EXIT_ROLLED_BACK if ended in ('rolled-back', 'timed-out') else EXIT_FAILED


def stage_and_apply(r, name, timeout):
    """Stage the host name and apply it: the apply's reply, or an exit status."""
    for attempt in range(2):
        section, old = system_section(r)
        if old == name:
            print(f'the host name is {name} already')
            return 0
        r.call('uci', 'set', {'config': 'system', 'section': section, 'values': {'hostname': name}})
        sent = time.monotonic()
        try:
            a = r.call_busy('sewr', 'apply', {'timeout': timeout})
        except UbusError as e:
            if e.denied and attempt == 0 and not alive(r):
                # the session ended, and its staged changes with it: again, from
                # a new session, checked as the first one was
                print('  the session ended: logging in again, staging again', file=sys.stderr)
                r.login()
                if (later := may_apply(r)) is not None:
                    return later
                continue
            if not e.uncertain:
                raise
            return lost_apply(r, sent, sent + timeout, section, name)
        if refused(a) == 'pending':  # someone else's apply came first
            print(f'not applied: {describe_pending(r.call_busy("sewr", "pending"))}')
        if refused(a):
            print(f'refused: {refused(a)}')
            revert_mine(r, section, name)  # leave nothing of ours staged, if rpcd lets us
            return EXIT_LATER
        return a


def alive(r):
    try:
        r.granted('session', 'access')
        return True
    except UbusError as e:
        if e.denied:
            return False
        raise


def finish(r, token, how, deadline, section, name):
    """confirm or rollback with the token until the plugin says how it ended
    (as @sewr/client's StagedChanges does): confirmed, rolled-back,
    timed-out, not_own, kept (it stays), or unknown"""
    sid = r.sid
    while True:
        try:
            res = r.call_busy('sewr', how, {'token': token})
        except UbusError as e:
            if e.denied and not alive(r):
                # the apply goes on without the session: confirm from a new one,
                # with this token (never pending's: it may be another apply's)
                print('  the session ended: logging in again', file=sys.stderr)
                r.login()
                continue
            if e.kind == 'status' and e.code == 5:
                res = {'refused': 'none'}  # an unknown token, and nothing waits
            elif e.uncertain and time.monotonic() < deadline + 30:
                time.sleep(1)  # no word from the plugin: ask it again, same token
                continue
            else:
                raise
        code = refused(res)
        if code == 'holdoff':
            time.sleep(res['wait'])
            continue
        if code == 'not_own':
            return code
        ended = 'confirmed' if res.get('confirmed') else res.get('ended', code)
        if ended == 'ended':
            # a plain uci confirm or rollback outside sewr: a rollback's done;
            # whether a confirm's changes stayed isn't known
            return 'rolled-back' if how == 'rollback' else 'ended-elsewhere'
        if ended in ('none', 'pending', 'not-applied'):
            # ended with no record (LuCI confirmed it, rpcd restarted; with
            # another apply waiting, rpcd's timer rolled it back): the staged
            # changes tell, if this is still the session that applied
            if r.sid != sid:
                return 'unknown'
            back = mine(r, section, name)
            return ('rolled-back' if how == 'rollback' else 'timed-out') if back else 'kept'
        return ended


def set_hostname(r, name, undo=False, timeout=60):
    if not re.fullmatch(r'[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?', name):
        print(f'not a host name: {name}', file=sys.stderr)
        return EXIT_USAGE
    if (later := may_apply(r)) is not None:
        return later
    a = stage_and_apply(r, name, timeout)
    if not isinstance(a, dict):
        return a
    r.token = a['token']
    print(f'applied; {"undoing" if undo else "confirming"} after {a["holdoff"]} s,'
          f' else it rolls back in {a["remaining"]} s')
    time.sleep(a['holdoff'])
    # the router still answers, with the new settings: it does what we need
    print(f'the router answers, its host name {system_section(r)[1]}')
    section = system_section(r)[0]
    ended = finish(r, a['token'], 'rollback' if undo else 'confirm', time.monotonic() + a['remaining'], section, name)
    print(f'apply: {ended}')
    if ended in ('rolled-back', 'timed-out'):
        revert_mine(r, section, name)  # staged again by the rollback: drop it
    if ended == 'not_own':
        print("another session's apply: only it may undo it; it rolls back by itself unless confirmed")
        return EXIT_LATER
    if ended in (('rolled-back',) if undo else ('confirmed', 'kept')):
        return 0
    return EXIT_ROLLED_BACK if ended in ('rolled-back', 'timed-out') else EXIT_FAILED


def main(argv):
    ap = argparse.ArgumentParser(description='A small client of sewr\'s API (docs/api.md).')
    ap.add_argument('url', help='the router, e.g. http://192.168.1.1')
    sub = ap.add_subparsers(dest='command')
    sub.add_parser('info', help='what this router\'s sewr has (the default)')
    sub.add_parser('status', help='the board, uptime, load, memory and traffic')
    sub.add_parser('pending', help='whether an apply waits for confirmation')
    sh = sub.add_parser('set-hostname', help='change the host name with rollback')
    sh.add_argument('name')
    sh.add_argument('--undo', action='store_true', help='roll it back instead of confirming')
    sh.add_argument('--timeout', type=int, default=60, help='seconds until rollback (30-600)')
    opts = ap.parse_args(argv)
    user = os.environ.get('SEWR_USER') or input('user: ')
    password = os.environ.get('SEWR_PASSWORD')
    if password is None:
        password = getpass.getpass('password: ')
    r = Router(opts.url, user, password, os.environ.get('SEWR_CAFILE'))
    try:
        r.login()
    except UbusError as e:
        wrong = e.denied or (e.kind == 'status' and e.code == 6)
        print(f'login failed: {"wrong user or password" if wrong else e}', file=sys.stderr)
        return EXIT_FAILED
    try:
        if opts.command == 'set-hostname':
            return set_hostname(r, opts.name, opts.undo, opts.timeout)
        return {'status': show_status, 'pending': show_pending}.get(opts.command, show_info)(r)
    except UbusError as e:
        why = 'not granted to this login' if e.denied and alive(r) else 'the session ended' if e.denied else ''
        print(f'failed: {e}{f" ({why})" if why else ""}', file=sys.stderr)
        return EXIT_FAILED
    finally:
        sign_out(r)


def sign_out(r):
    """session destroy, unless another client uses the session too: while an
    apply waits, rpcd's login hands its user the applying session, staged
    changes and all, and destroying it would lose them"""
    try:
        p = r.call('sewr', 'pending')
        if refused(p) or p.get('pending') and p.get('own') or r.call('uci', 'changes').get('changes'):
            if p.get('own') and p.get('token') != r.token:
                warn_shared(r)
            return
    except UbusError as e:
        if not e.denied:  # denied: not granted (nor apply), or the session's gone
            return
    try:
        r.call('session', 'destroy')
    except UbusError:
        pass


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
