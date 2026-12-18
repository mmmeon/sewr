#!/usr/bin/env python3
# Evaluate folded extractor rules against every t() place (rf/feat.json) and the merged changes.
import json, re, collections as C
S = 'docs/i18n-review/'
F = json.load(open(S + 'rf/feat.json'))
M = json.load(open(S + 'merged.json'))
CH = {c['id']: c for c in M['changes']}
PROT = {'warning', 'error', 'state', 'confirm'}
ASIDES = {'explain', 'hint', 'example', 'advice'}

def id_aside(i):
    s = i.split('.')
    return s[-2] if len(s) > 2 and s[-2] in ASIDES else None

NOW = {}
for x in F:
    k = id_aside(x['id']) or x['now']
    if x['id'] not in NOW or (NOW[x['id']] == 'text' and k != 'text'):
        NOW[x['id']] = k

def desired(i):
    c = CH.get(i)
    if not c:
        return NOW[i], None
    a = c['action']
    if a in ('rekind-protected', 'unhide'):
        return c['to'], c
    if a == 'rekind-aside':
        return 'aside', c
    return 'mixed', c

OPT = dict(
    jsx_fix=True,          # literal class/role only; data-state by value; buttons stop a box
    note_field=True,       # `note` only on a Field (not every note)
    tone_props=('text', 'title', 'detail', 'lines', 'message'),
    tables=True, add_state=True, role_status=True, warning_name=False, outcome=False, no_handlers=True, tui_jsx_color=False, ds_expr=True, attr_label=True, refusal=True, unknown_call=True, act_call=True, savequestion=True, hint_suffix=True,
)

def lit(v):
    return v not in (None, '?', 'fn')

def decl_name(el, ch=None, i=None):
    if el['t'] in ('var', 'cprop', 'method'):
        return el['name']
    if el['t'] == 'fn':
        # a function named by an object's property is that property's (the property rules)
        if ch is not None and i + 1 < len(ch) and ch[i + 1]['t'] == 'prop' and ch[i + 1]['key'] == el['name']:
            return None
        return el['name']
    return None

def in_table(ch, i):
    # an object of words keyed by data values: indexed ({…}[k]), `as const`, or a const typed Record<…>
    j = i + 1
    if j >= len(ch): return False
    e = ch[j]
    return e['t'] == 'index' or (e['t'] == 'as' and e['type'] == 'const') or (e['t'] == 'var' and e['type'].startswith('Record<'))

def is_confirm_box(e):
    if e['t'] != 'jsx': return False
    cls = e.get('cls') if isinstance(e.get('cls'), str) and not e['cls'].startswith('{') else ''
    return e['tag'] in ('ConfirmBox', 'SaveQuestion') or e.get('role') == 'alertdialog' or 'confirm' in cls.split()

TONE = {'warn': 'warning', 'bad': 'error', 'ok': 'state'}

def in_attr(ch, i):
    first = next((j for j, e in enumerate(ch) if e['t'] == 'jsx'), None)
    return first is not None and i >= first and bool(ch[first].get('attr'))

def r_jsx(el, ch, i):
    if el['t'] != 'jsx':
        return None
    if OPT['attr_label'] and OPT['jsx_fix'] and in_attr(ch, i) and not is_confirm_box(el):
        return None
    tag, cls, role, st = el['tag'], el.get('cls'), el.get('role'), el.get('state')
    if not OPT['jsx_fix']:
        src = str(cls or '') + ' ' + str(role or '')
        if tag in ('ConfirmBox', 'SaveQuestion'): return 'confirm', 'jsx:ConfirmBox'
        if re.search(r'\b(error|alert)\b', src): return 'error', 'jsx:class-error(old)'
        if re.search(r'\b(warn|warning|risk)\b', src): return 'warning', 'jsx:class-warn(old)'
        if st is not None: return 'state', 'jsx:data-state(old)'
        return None
    if is_confirm_box(el):
        return 'confirm', 'jsx:question-box'
    if tag in ('button', 'Button', 'a'):
        for e in ch[i + 1:]:
            if is_confirm_box(e):
                return 'confirm', 'jsx:question-button'
        return 'TEXT', 'jsx:button-stops'
    c = cls if isinstance(cls, str) and not cls.startswith('{') else ''
    r = role if isinstance(role, str) and not role.startswith('{') else ''
    w = c + ' ' + r
    if re.search(r'\b(error|alert)\b', w): return 'error', 'jsx:class-error'
    if re.search(r'\b(warn|warning|risk)\b', w): return 'warning', 'jsx:class-warn'
    if isinstance(st, str) and not st.startswith('{'):
        k = {'warn': 'warning', 'bad': 'error', 'ok': 'state', 'empty': 'state'}.get(st)
        if k: return k, 'jsx:data-state=' + st
    if OPT['ds_expr'] and isinstance(st, str) and st.startswith('{'):
        return 'state', 'jsx:data-state={expr}'
    if OPT['role_status'] and r == 'status': return 'state', 'jsx:role-status'
    if OPT['tui_jsx_color'] and tag == 'Text' and el.get('color') in ('red', 'yellow'):
        return {'red': 'error', 'yellow': 'warning'}[el['color']], 'tui:color'
    return None

def r_call(el, ch, i):
    if el['t'] == 'call':
        n = el['name']; last = n.split('.')[-1]
        if last == 'rule' and '.' not in n: return 'error', 'call:rule'
        if n in ('confirmKey', 'hintParts'): return 'confirm', 'call:confirmKey'
        if last in ('failed', '#failed'): return 'error', 'call:failed'
        if n == 'setProblem': return 'error', 'call:setProblem'
        if OPT['unknown_call'] and n == 'unknown': return 'error', 'call:unknown'
        if OPT['act_call'] and last in ('#act', 'act'): return 'state', 'call:#act'
        if n.endswith('conflicts.push'): return 'error', 'call:conflicts.push'
    if el['t'] == 'new' and (el['name'].endswith('Error') or el['name'] == 'UpgradeRefused'):
        return 'error', 'new-error'
    return None

def note_is_field(el, ch, i):
    s = el['sib']
    return 'option' in s

def r_prop(el, ch, i):
    if el['t'] != 'prop':
        return None
    k, s = el['key'], el['sib']
    if OPT['tables'] and in_table(ch, i):
        return None
    if OPT['add_state'] and (k == 'add' and ('section' in s or 'of' in s)):
        return 'state', 'prop:parent.add'
    if OPT['add_state'] and k == 'note' and i + 1 < len(ch) and ch[i + 1]['t'] == 'prop' and ch[i + 1]['key'] == 'add':
        return 'state', 'prop:add.note'
    if 'onYes' in s and k in ('text', 'yes'): return 'confirm', 'shape:question(onYes)'
    if 'ask' in s and s['ask'] not in (True, False):
        if k == 'label': return 'confirm', 'shape:question(ask).label'
        if k == 'detail': return 'warning', 'shape:question(ask).detail'
    if k in OPT['tone_props']:
        if s.get('ok') is False: return 'error', 'shape:ok=false'
        if s.get('ok') is True: return 'state', 'shape:ok=true'
        if s.get('error') is True or s.get('refused') is True: return 'error', 'shape:error/refused=true'
        if s.get('tone') in TONE: return TONE[s['tone']], 'shape:tone=' + s['tone']
        if s.get('warn') is True or s.get('notice') is True: return 'warning', 'shape:warn/notice'
        if s.get('bad') is True: return 'error', 'shape:bad'
        if 'severity' in s: return 'warning', 'shape:severity'
        if s.get('color') in ('red', 'yellow'): return {'red': 'error', 'yellow': 'warning'}[s['color']], 'tui:color(prop)'
        if isinstance(s.get('state'), str) and lit(s['state']): return ('error' if s['state'] in ('failed', 'error') else 'state'), 'shape:state='
        if s.get('ask') in (True, False): return 'warning', 'shape:risk(ask:bool)'
    if k == 'reason' and s.get('status') == 'unavailable': return 'state', 'shape:unavailable.reason'
    if re.match(r'^(error|errors|refused|failure|failed|loadError)$', k): return 'error', 'prop:error(existing)'
    if k == 'validate': return 'error', 'prop:validate(existing)'
    if k in ('check', 'checkRemove') and el['kind'] == 'init': return 'error', 'prop:check'
    if re.search(r'[a-z]Error$', k): return 'error', 'prop:*Error'
    if re.match(r'^(warning|warnings|risk|hint)$', k): return 'warning', 'prop:warning(existing)'
    if k in ('heldHint', 'removeNote'): return 'warning', 'prop:heldHint/removeNote'
    if k == 'note':
        if not OPT['note_field'] or note_is_field(el, ch, i): return 'warning', 'prop:note(Field)'
    if re.match(r'^(empty|loading|saving|checking)$', k): return 'state', 'prop:state(existing)'
    if k == 'locked': return 'state', 'prop:locked'
    if k in ('readOnly', 'noRead'): return 'state', 'prop:readOnly'
    if k in ('ask', 'confirm'): return 'confirm', 'prop:ask(existing)'
    return None

ERR_NAME = re.compile(r'(Error|Errors|ErrorText|_ERRORS|RefusedText)$|^(ERRORS|errorText)$')

def r_decl(el, ch, i):
    n = decl_name(el, ch, i)
    if n is None or (OPT['no_handlers'] and re.match(r'^on[A-Z]', n)):
        return None
    ty = el.get('ret', '') or el.get('type', '')
    if re.search(r'\bValidator\b', ty): return 'error', 'type:Validator'
    if re.match(r'^validate', n): return 'error', 'name:validate*'
    if re.match(r'^Lock( \| undefined)?$', ty): return 'state', 'type:Lock'
    if re.match(r'^ApplyMessage', ty): return 'state', 'type:ApplyMessage'
    if ERR_NAME.search(n): return 'error', 'name:*Error'
    if OPT['refusal'] and re.search(r'[a-z]Refusal$', n): return 'error', 'name:*Refusal'
    if OPT['savequestion'] and re.match(r'^SaveQuestion', ty): return 'warning', 'type:SaveQuestion'
    if OPT['hint_suffix'] and re.search(r'[a-z]Hint$', n): return 'warning', 'name:*Hint'
    if n.endswith('Problems'): return 'error', 'name:*Problems'
    if re.search(r'_ASKED_CHANGED$', n): return 'error', 'name:*_ASKED_CHANGED'
    if re.search(r'^(NO|NOTHING)_[A-Z0-9_]+$|^no[A-Z]\w*Text$|(^|_)READ_ONLY(_|$)|^(readOnly|noRead)$', n): return 'state', 'name:NO_*'
    if re.search(r'Withheld$|Blocked$', n): return 'state', 'name:*Withheld/*Blocked'
    if re.match(r'^check[A-Z]\w*$', n): return 'error', 'name:check*'
    if re.match(r'^hint[A-Z]\w*$', n): return 'warning', 'name:hint*'
    if n == 'removeNote': return 'warning', 'name:removeNote'
    if OPT['warning_name'] and re.search(r'[a-z]Warning$', n): return 'warning', 'name:*Warning'
    if re.search(r'(^|_)RISK$', n): return 'warning', 'name:RISK'
    if OPT['outcome'] and re.search(r'[a-z]Outcome$', n): return 'error', 'name:*Outcome'
    if n.endswith('Validators'): return 'error', 'name:*Validators'
    return None

def r_as(el, ch, i):
    if el['t'] == 'as' and re.search(r'\bValidator\b', el['type']):
        return 'error', 'as:Validator'

RULES = [r_jsx, r_call, r_prop, r_decl, r_as]

def evaluate(x, rules=None):
    rules = RULES if rules is None else rules
    ch = x['chain']
    frag = False
    for i, el in enumerate(ch):
        if el['t'] == 'call' and el['name'] in ('aside', 'keyHint'):
            return 'ASIDE', None
        if el['t'] == 'jsx' and el.get('aside') is not None:
            return 'ASIDE', None
        if el['t'] == 'call' and el['name'] == 't' and el['arg'] == 2:
            frag = True
        for f in rules:
            r = f(el, ch, i)
            if r:
                k, lab = r
                return ('text' if k == 'TEXT' else k), ('frag:' if frag else '') + lab
    if x['id'].startswith('sewr.client.'):
        return 'error', 'id:sewr.client'
    return 'text', None


# the extractor as it is (placeOf), on the same chains
def old_eval(x):
    for el in x['chain']:
        if el['t'] == 'call':
            n = el['name']
            if n == 'rule': return 'error', 'old:call:rule'
            if n in ('confirmKey', 'hintParts'): return 'confirm', 'old:call:confirmKey'
        elif el['t'] == 'jsx':
            tag = el['tag']
            src = str(el.get('cls') if el.get('cls') is not None else '') + ' ' + str(el.get('role') if el.get('role') is not None else '')
            if tag in ('ConfirmBox', 'SaveQuestion'): return 'confirm', 'old:jsx:ConfirmBox'
            if re.search(r'\b(error|alert)\b', src): return 'error', 'old:jsx:class-error'
            if re.search(r'\b(warn|warning|risk)\b', src): return 'warning', 'old:jsx:class-warn'
            if el.get('state') is not None: return 'state', 'old:jsx:data-state'
        elif el['t'] == 'prop':
            k = el['key']
            if re.match(r'^(error|errors|refused|failure|failed|loadError|validate)$', k): return 'error', 'old:prop:error'
            if re.match(r'^(warning|warnings|risk|hint)$', k): return 'warning', 'old:prop:warning'
            if re.match(r'^(empty|loading|saving|checking)$', k): return 'state', 'old:prop:state'
            if k in ('ask', 'confirm'): return 'confirm', 'old:prop:ask'
    if x['id'].startswith('sewr.client.'): return 'error', 'old:id'
    return 'text', None
