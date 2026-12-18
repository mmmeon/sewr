#!/usr/bin/env python3
# Build rules-final.json and changes-final.json from the evaluator (ev.py) and merged.json.
import sys, json, re, copy, collections as C
sys.path.insert(0, 'docs/i18n-review/rf')
import ev
S = 'docs/i18n-review/'
M = json.load(open(S + 'merged.json'))
PROPOSALS = json.load(open(S + 'rules-all.json'))

LABEL_RULE = {
    'new-error': 'new-error',
    'name:*Error': 'error-name', 'name:*Refusal': 'error-name', 'name:*Problems': 'error-name',
    'name:*_ASKED_CHANGED': 'error-name', 'prop:*Error': 'error-name',
    'type:Validator': 'validator', 'name:validate*': 'validator', 'as:Validator': 'validator',
    'name:*Validators': 'validator', 'prop:validate(existing)': 'validator',
    'name:check*': 'form-check', 'prop:check': 'form-check',
    'name:hint*': 'form-warning', 'name:*Hint': 'form-warning', 'prop:heldHint/removeNote': 'form-warning',
    'name:removeNote': 'form-warning', 'prop:note(Field)': 'form-warning', 'name:RISK': 'form-warning',
    'name:NO_*': 'state-name', 'name:*Withheld/*Blocked': 'state-name', 'prop:readOnly': 'state-name',
    'type:Lock': 'state-slot', 'prop:locked': 'state-slot', 'type:ApplyMessage': 'state-slot',
    'prop:parent.add': 'state-slot', 'prop:add.note': 'state-slot', 'shape:unavailable.reason': 'state-slot',
    'shape:ok=false': 'outcome-shape', 'shape:ok=true': 'outcome-shape', 'shape:error/refused=true': 'outcome-shape',
    'shape:tone=warn': 'outcome-shape', 'shape:tone=bad': 'outcome-shape', 'shape:tone=ok': 'outcome-shape',
    'shape:warn/notice': 'outcome-shape', 'shape:bad': 'outcome-shape', 'shape:severity': 'outcome-shape',
    'tui:color(prop)': 'outcome-shape', 'shape:state=': 'outcome-shape',
    'shape:question(onYes)': 'question-shape', 'shape:question(ask).label': 'question-shape',
    'shape:question(ask).detail': 'question-shape', 'shape:risk(ask:bool)': 'question-shape',
    'type:SaveQuestion': 'question-shape',
    'call:failed': 'call-arg', 'call:setProblem': 'call-arg', 'call:unknown': 'call-arg',
    'call:conflicts.push': 'call-arg', 'call:#act': 'call-arg',
    'jsx:question-box': 'jsx-place', 'jsx:question-button': 'jsx-place', 'jsx:button-stops': 'jsx-place',
    'jsx:class-error': 'jsx-place', 'jsx:class-warn': 'jsx-place', 'jsx:data-state=warn': 'jsx-place',
    'jsx:data-state=bad': 'jsx-place', 'jsx:data-state=ok': 'jsx-place', 'jsx:data-state=empty': 'jsx-place',
    'jsx:data-state={expr}': 'jsx-place', 'jsx:role-status': 'jsx-place',
    'prop:error(existing)': 'existing', 'prop:warning(existing)': 'existing', 'prop:state(existing)': 'existing',
    'prop:ask(existing)': 'existing', 'call:rule': 'existing', 'call:confirmKey': 'existing', 'id:sewr.client': 'existing',
}

def rule_of(lab):
    if lab is None: return None
    return LABEL_RULE.get(lab.replace('frag:', ''), '?' + lab)

# ---- evaluate every place -------------------------------------------------
places = C.defaultdict(list)
for x in ev.F:
    k, lab = ev.evaluate(x)
    ok, olab = ev.old_eval(x)
    places[x['id']].append(dict(at=x['at'], k=k, lab=lab, rule=rule_of(lab), old=ok, olab=olab))

def fix_for_text(pl):
    # which extractor fix turns a place the extractor makes protected into text
    o = pl['olab'] or ''
    if pl['lab'] == 'jsx:button-stops': return 'jsx-place (a button stops a box)'
    if 'class' in o: return 'jsx-place (literal class only)'
    if 'data-state' in o: return 'jsx-place (data-state by value)'
    if o.startswith('old:prop'): return 'words-table'
    return 'jsx-place'

ID_CONFLICT_HOW = {
    'sewr.core.common.cancel': ('split-id', 'text', "new id sewr.web.confirm.cancel (Cancel) at web/src/confirm.tsx:47 and web/src/changes.tsx:322: a question's no, confirm by rule jsx-place (question box); sewr.core.common.cancel stays text for the form buttons (core/src/page-actions.ts:15, views/admin.ts:98,355, views/logins.ts:20)"),
}

changes = copy.deepcopy(M['changes'])
covered = C.Counter(); n_protect = C.Counter(); other = C.Counter()
rule_ids = C.defaultdict(list)
for c in changes:
    i, a, to = c['id'], c['action'], c['to']
    orig = c['how']
    if i in ID_CONFLICT_HOW:
        c['action'], c['to'], c['how'] = ID_CONFLICT_HOW[i]
        other['split-id'] += 1
        continue
    if i == 'ui/core/src/views/firmware.ts:223':
        c['to'] = 'confirm'
        c['en'] = '(SHA-256 {hash}; now {version}.)'
        c['how'] = "put through t(): one message sewr.core.views.firmware.image_now '(SHA-256 {hash}; now {version}.)' wrapped protect(confirm) (it informs, as a question's detail; the question-shape rule would make it warning); the fallback 'unknown' a t() of its own in its params (text)"
        c['why'] = 'the end of the flash question\'s detail (conflict settled: confirm, not text)'
        other['leak'] += 1
        continue
    if a not in ('rekind-protected',) or i not in places:
        other[a if i in places or a != 'rekind-protected' else 'ext.d'] += 1
        continue
    pls = places[i]
    real = [p for p in pls if not (p['lab'] or '').startswith('frag:')] or pls
    kinds = {p['k'] for p in real if p['k'] not in ('text', 'ASIDE', 'FRAGMENT')}
    if (to == 'text' and not kinds) or kinds == {to}:
        if to == 'text':
            fixes = sorted({fix_for_text(p) for p in real if p['old'] != 'text'}) or ['jsx-place']
            name = fixes[0].split(' ')[0]
            c['how'] = 'rule: ' + fixes[0]
        else:
            name = next(p['rule'] for p in real if p['k'] == to)
            c['how'] = 'rule: ' + name
        covered[name] += 1; rule_ids[name].append(i)
        continue
    # not covered by a rule: a protect() where the rule doesn't give the kind
    if orig.startswith('call site') or orig.startswith('new id'):
        # a call-site change the batch chose (rename, a type, new id): kept
        other['call site'] += 1
        continue
    wrong = [p['at'] for p in real if p['k'] != to]
    right = [p['at'] for p in real if p['k'] == to]
    if to == 'text':
        c['how'] = orig
        other['call site'] += 1
        continue
    where = '' if not right else ' at ' + ', '.join(wrong)
    keep = re.match(r"^protect\('?\w+'?\)( at .*| in .*|\s*\(.*)?$", orig)
    if keep and orig.startswith(f'protect({to})') and not right:
        c['how'] = orig
    else:
        c['how'] = f'protect({to})' + where
    n_protect[to] += 1

# a conflict found here: common.revert is the terminal's question yes and a web button
changes.append({
    'id': 'sewr.core.common.revert', 'en': 'Revert', 'now': 'text', 'to': 'text', 'action': 'split-id',
    'how': "new id sewr.tui.changes.revert_yes for tui/src/changes.tsx:93 (the revert question's yes, confirm by rule question-shape); sewr.core.common.revert stays text for the web bar's buttons (web/src/changes.tsx:274,282)",
    'why': 'one id serves a question\'s yes (confirm) and a plain button (text)', 'confidence': 'high', 'batch': 'rules-final'})

json.dump(changes, open(S + 'changes-final.json', 'w'), indent=1, ensure_ascii=False)
print('covered', sum(covered.values()), dict(covered))
print('protect', sum(n_protect.values()), dict(n_protect))
print('other', dict(other))
json.dump({'covered': covered, 'protect': n_protect, 'other': other}, open(S + 'rf/counts.json', 'w'))
