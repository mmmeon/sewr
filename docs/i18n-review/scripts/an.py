#!/usr/bin/env python3
import sys, json, collections as C
sys.path.insert(0, 'docs/i18n-review/rf')
import ev
from ev import F, CH, PROT, desired

def run(show=None, limit=40):
    res = []
    for x in F:
        k, lab = ev.evaluate(x)
        d, c = desired(x['id'])
        res.append((x, k, lab, d, c))
    # over-reach: rule gives protected kind != desired (desired protected or text)
    bad = C.defaultdict(list)
    good = C.Counter()
    for x, k, lab, d, c in res:
        if lab is None or k in ('ASIDE', 'FRAGMENT') or lab.startswith('frag:'):
            continue
        if d in ('aside', 'mixed'):
            continue
        how = (c or {}).get('how', '')
        if k == d:
            good[lab] += 1
        else:
            bad[lab].append((x, k, d, how))
    # coverage of changed ids
    byid = C.defaultdict(list)
    for x, k, lab, d, c in res:
        byid[x['id']].append((k, lab, x['at']))
    cov = C.Counter(); miss = []
    for i, c in CH.items():
        if i not in byid or c['action'] not in ('rekind-protected', 'unhide'):
            continue
        ks = {k for k, lab, at in byid[i] if k not in ('text', 'ASIDE', 'FRAGMENT')}
        to = c['to']
        if (to == 'text' and not ks) or ks == {to}:
            cov['covered'] += 1
        else:
            cov['not'] += 1; miss.append((i, to, ks, c['how'][:80], [a for k, l, a in byid[i]][:3]))
    # regressions: unchanged ids whose kind moves
    reg = []
    for i, lst in byid.items():
        if i in CH: continue
        ks = {k for k, lab, at in lst if k not in ('text', 'ASIDE', 'FRAGMENT') and not (lab or '').startswith('frag:')}
        want = ev.NOW[i]
        if want in ev.ASIDES: continue
        if (want == 'text' and ks) or (want != 'text' and ks != {want}):
            reg.append((i, want, ks, [(a, k, lab) for k, lab, a in lst][:4]))
    print('regressions (unchanged ids that move)', len(reg))
    for r in reg: print('   REG', r)
    print('coverage', dict(cov))
    print('right by rule', sorted(good.items(), key=lambda a: -a[1]))
    print('over-reach by rule', sorted(((l, len(v)) for l, v in bad.items()), key=lambda a: -a[1]))
    if show:
        for l, v in bad.items():
            if show == 'all' or l == show:
                print('\n##', l)
                for x, k, d, how in v[:limit]:
                    print(f"  {x['at']} {x['id']} gives {k} want {d} | {how[:70]} | {x['en'][:60]}")
    return res, bad, miss

if __name__ == '__main__':
    a = sys.argv[1:]
    res, bad, miss = run(a[0] if a else None, int(a[1]) if len(a) > 1 else 40)
    if a and a[0] == 'miss':
        for m in miss[:int(a[1]) if len(a) > 1 else 50]:
            print(m)
