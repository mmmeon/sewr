#!/usr/bin/env python3
import sys, json, collections as C
sys.path.insert(0, 'docs/i18n-review/rf')
import ev
S = 'docs/i18n-review/'
P = json.load(open(S + 'rules-all.json'))
CF = json.load(open(S + 'changes-final.json'))
cnt = json.load(open(S + 'rf/counts.json'))
cov = cnt['covered']
HOW = {c['id']: c['how'] for c in CF}

def pats(ix):
    return sorted({P[i]['pattern'] for i in ix})

R = [
 dict(name='new-error', kind='error', precedence=1, ix=[0, 10, 11, 23, 69],
  match="t(…) anywhere in the arguments of a NewExpression whose callee name ends in `Error` (AdminError, BackupError, DefError, … and plain Error), or is `UpgradeRefused` (extends FirmwareError). Better than the name list: a class declared in the sources that extends one ending in `Error` (catalogue() reads every file once; `Unavailable` doesn't, so it stays out).",
  over="Every `new X(…)` in core, web and tui (20 classes, 371 places). No wrong kind. `new Unavailable(…)` (plugin-page.ts:142, a state) and `new Set(…)` don't match. Fragments built outside params (packages.other_packages) are swept, harmless."),
 dict(name='error-name', kind='error', precedence=7, ix=[1, 12, 14, 15, 19, 22, 27, 30, 33, 44, 58, 66, 68, 70, 73, 75, 79, 81, 82, 89],
  match="t(…) inside a declaration (function declaration, const/let declarator and its arrow, class method or field) whose name matches /(Error|Errors|ErrorText|Refusal|RefusedText|Problems)$/ or /(^|_)ERRORS$/ or /_ASKED_CHANGED$/ or is `errorText`; or an object property whose key matches /[a-z]Error$/ (saveError, stopError, infoError). Not a name /^on[A-Z]/ (an event handler: onChunkError).",
  over="Every declaration and property with such a name (219 changed messages, 230 places). Excluded: handlers (web/src/pwa.ts:53 onChunkError, whose `gone` is a console line). `*Refusal` added for services.ts orderRefusal (5, no wrong hit). No other wrong kind."),
 dict(name='validator', kind='error', precedence=6, ix=[2, 9, 21, 34, 42, 48],
  match="t(…) inside a declarator or function whose type annotation or return type mentions `Validator` (`: Validator`, `Record<…, Validator>`, returns Validator), a value cast `as Validator`, a function or const named /^validate/ or /Validators$/, or a property `validate` (as today).",
  over="All 98 typed places plus validate*/as. No wrong kind. zoneName and addressMatch (firewall.ts:157,167) have no type: the batch's call-site fix (declare `: Validator`) is kept, then this rule covers them."),
 dict(name='form-check', kind='error', precedence=9, ix=[3, 35, 37, 43, 49, 51],
  match="t(…) inside a function declaration or const arrow named /^check[A-Z]/ (not a getter or property of an object: FIRMWARE_WORDS.checkEarlier, checkAgain are button labels), or the value of an init property `check` or `checkRemove` (FormSection.check; not a getter: INCLUDE_WORDS.check is a button).",
  over="Every check* function (45) and check/checkRemove property. Excluded: getters in WORDS objects (checkEarlier, checkAgain, INCLUDE_WORDS.check). Left, harmless: fragments fed to oneOf in checkInput/checkAction (plugin-page.ts:1769,1983, already a leak) and the four `left` reasons assigned in checkExtensions (ext.ts:322-326, row values): they turn error though they are text; never hidden either way. Moving those four into a helper of their own (call site) makes them text."),
 dict(name='form-warning', kind='warning', precedence=10, ix=[16, 24, 36, 38, 45, 47, 50, 53, 54, 56, 63],
  match="t(…) inside a function named /^hint[A-Z]/ or /[a-z]Hint$/ or `removeNote`, or a const named /(^|_)RISK$/; or the value of a property `hint`, `warning`, `warnings`, `risk` (as today), `heldHint`, `removeNote`; or of a property `note` in an object literal that also has `option` (a Field).",
  over="All hint*/…Hint functions (59 places), RISK consts, removeNote/heldHint. `note` was the worst over-reach: limited to an object with `option` (Field), which leaves out StatusView/zoneForwardings/BandUse/plugin-page/graphs notes, the terminal's Entry notes, routing's aside notes and add.note (state-slot). No wrong kind left. keyHint is a call (the wrapper), never a declaration here."),
 dict(name='state-name', kind='state', precedence=8, ix=[8, 17, 29, 57, 64, 72, 78],
  match="t(…) inside a declaration named /^(NO|NOTHING)_[A-Z0-9_]+$/, /^no[A-Z]\\w*Text$/, /(^|_)READ_ONLY(_|$)/, /Withheld$/ or /Blocked$/; or the value of a property or getter `readOnly` or `noRead`.",
  over="31 NO_*/no*Text/READ_ONLY consts, 15 *Withheld/*Blocked places. Wrong kind at 8 NO_* and 3 *Blocked places, each settled by a protect() that wins (nearest marker): firmware.ts:230-233 NO_KEEP/NO_CONFIG/NO_PACKAGES/NO_ROM and views/firmware.ts:33 NO_SYSUPGRADE are thrown/shown as errors → protect(error); views/wireless.ts:95 NO_WIRELESS_CONFIG → protect(warning); external.ts:274-275 externalBlocked → protect(warning); health-page.ts:152 config_has_staged is its split-id. Two labels need a rename (call site), as protect() can't make text: views/health-page.ts:27 NO_FIX ('No fix offered:') and views/overview.ts:130 NO_SSID ('(no SSID)'), e.g. FIX_LABEL, SSID_MISSING."),
 dict(name='state-slot', kind='state', precedence=4, ix=[5, 20, 46, 52, 55, 60],
  match="t(…) inside a function whose return type is `Lock` / `Lock | undefined` or starts with `ApplyMessage`; the value of an init property `locked`; the value of a property `add` in an object that has `section` or `of` (RepeatedSection.parent.add: the string it returns), or of `note` directly inside a property `add`; `reason` beside a literal `status: 'unavailable'`. Wins over form-warning's `note` (nearer).",
  over="Lock (5 places), ApplyMessage (23), locked, parent.add (3), add.note (1), unavailable (3). Wrong: ApplyMessage's three risks (changes.ts:70,73,75) take protect(warning) as the batch proposed; load.ts:16 not_available is its split-id (state). `the_option` (firewall.ts:452, routes.ts:156) is a fragment of a lock reason, swept to state: harmless."),
 dict(name='outcome-shape', kind='error | warning | state (by the sibling)', precedence=3, ix=[7, 13, 25, 31, 32, 62, 65, 67, 71, 74, 77, 86, 90, 91, 92],
  match="t(…) in the value of a property `text`, `title`, `detail`, `lines` or `message` of an object literal with a literal sibling, first that applies: `ok: false` → error, `ok: true` → state; `error: true` or `refused: true` → error; `tone: 'warn'|'bad'|'ok'` → warning|error|state; `warn: true` or `notice: true` → warning; `bad: true` → error; a `severity` property → warning; `color: 'red'|'yellow'` (the terminal's Entry) → error|warning; a literal `state`: 'failed'|'error' → error, any other → state. Only literals count (a computed tone gives nothing).",
  over="147 changed messages. Wrong at 3 places, all with a protect() that wins: firewall-include.ts:201-202 `bad: true` drawn data-state=warn → protect(warning); session-job.ts:138 couldnt_stop in a tone 'warn' line → protect(error). Router notices with tone 'bad' that are risks (root password, initramfs) keep error by place, as core-b chose. Dropped from the colour proposal: the JSX <Text color> form (see dropped)."),
 dict(name='question-shape', kind='confirm | warning', precedence=2, ix=[4, 28, 59, 76, 85],
  match="In an object literal with a non-boolean `ask` (the views' questions, notice actions): `label` → confirm, `detail` → warning; `ask` and `confirm` themselves → confirm (as today). In an object literal with `onYes` (the terminal's Question): `text` and `yes` → confirm. In one with a boolean `ask` (PackageRisk, ActionRisk): `text` → warning (`refused: true` → error first, by outcome-shape). Inside a function returning `SaveQuestion`: what no nearer property claims → warning.",
  over="102 changed messages. Wrong at 6 places of a boolean-ask risk whose detail informs (packages.ts:331,366; services.ts:133,163,165×2) → protect(confirm), as the batches proposed. A notice action's label (router-notices.ts:168 'Seen') becomes confirm: it is the question's yes (notices.ts:18 'the action's label is its yes'), so kept confirm. tui/src/changes.tsx:93 makes sewr.core.common.revert confirm: a split-id (conflicts)."),
 dict(name='call-arg', kind='error | state', precedence=1, ix=[18, 80, 87],
  match="t(…) in the arguments (an arrow argument's body included) of a call to `failed` / `#failed` / `setProblem` / `unknown` (ext-check.ts: a definition fault) / `conflicts.push` → error; in the callback passed to `#act` (the views' action runner: its string is the success result) → state. Today's `rule(…)` → error and `confirmKey` / `hintParts` → confirm stay.",
  over="43 changed messages. `unknown(…)` (19 places) and `#act` (9) are new, from the uncovered changes. Wrong: admin.ts:501 options_of_set/removed, fragments built outside the result's params, swept to state: harmless."),
 dict(name='jsx-place', kind='confirm | text | error | warning | state', precedence=1, ix=[84, 88],
  match="At a JSX element, first that applies: a question box (ConfirmBox, SaveQuestion, or a literal class word `confirm` or literal role `alertdialog`) → confirm, its buttons and attributes included; a <button> or <a> elsewhere → text and stop (a box's kind doesn't reach a button); a literal class/role word error|alert → error, warn|warning|risk → warning (a class given as an expression counts for nothing); a literal data-state: warn → warning, bad → error, ok|empty → state, any other value (disabled, …) nothing; a data-state given as an expression → state (a run-time outcome); role=\"status\" → state. A t() in an attribute (aria-label, title) of an element is that element's label: only a question box gives it a kind.",
  over="All 23 changed JSX places, and every JSX place whose kind moves (checked against the current kinds: no message whose kind is right today moves, but for the two flagged below). Wrong: web/src/changes.tsx:303,306 (keep/undo buttons of the unconfirmed apply, not in a question box) → protect(confirm) as proposed; screens/system.tsx:58 restarting and tabs.tsx:58 has_errors → protect(state/error) as proposed; settings.tsx:144 common.saving in a busy button turns text there, the id stays state elsewhere. ConfirmBox's and changes.tsx:322's Cancel turn confirm: split-id (conflicts)."),
]
EXISTING = dict(name='existing (kept)', kind='as today', precedence=5, ix=[],
  match="Unchanged: sewr.client.* → error; property error|errors|refused|failure|failed|loadError → error; warning|warnings|risk|hint → warning (in form-warning); empty|loading|saving|checking → state; ask|confirm → confirm; rule(…) → error; confirmKey(…), hintParts(…) → confirm. Every property-name rule skips a table of words keyed by data values (extractor_fixes: words-table).",
  over="Checked by reproducing today's extractor on the same syntax trees: 0 differences over 4,966 places.")

used = set(i for r in R for i in r['ix'])
DROP = {
 26: ("`*Outcome` functions say successes as well as failures: 9 of 43 places (exit status 0, done, simulated, owut handed the image) aren't errors, and the name says nothing about the kind (rubric: an outcome is judged per t() call).", 'error'),
 61: ("`*Warning` names a function, not a slot: web/src/shell.tsx LeaveWarning holds the question, its button labels (Sign out, Leave the page) and its title, which would all turn warning; only core's leaveWarning (2 messages) is a warning.", 'warning'),
 40: ("Package definitions (ext.d), not a place kindAt reads: belongs to the ext.d kind format (out/extd.json `format`).", None),
 41: ("Package definitions (ext.d), as above.", None),
 6: ("Not a rule: the protect(kind, t(…)) marker itself, kept (read like aside(); nearest marker wins).", None),
 39: ("Not a rule: the protect() marker, as above.", None),
 83: ("Not a rule: the protect() marker, as above.", None),
}
missing = [i for i in range(len(P)) if i not in used and i not in DROP]
assert not missing, missing

rules = []
for r in R:
    covers = cov.get(r['name'], 0)
    rules.append(dict(name=r['name'], match=r['match'], kind=r['kind'], precedence=r['precedence'], covers=covers,
                      replaces=pats(r['ix']), overreach_checked=r['over']))
rules.append(dict(name=EXISTING['name'], match=EXISTING['match'], kind=EXISTING['kind'], precedence=EXISTING['precedence'],
                  covers=0, replaces=[], overreach_checked=EXISTING['over']))
dropped = []
for i, (why, k) in DROP.items():
    ids = [x for x in P[i]['ids'] if HOW.get(x, '').startswith('protect(')] if k else []
    dropped.append(dict(pattern=P[i]['pattern'], batch=P[i]['batch'], why=why, ids_to_protect=ids))
dropped.append(dict(pattern="the terminal's JSX <Text color=\"red\"|\"yellow\"> (the JSX half of the colour proposal; the Entry `color` property is kept in outcome-shape)",
                    batch='web-tui-client', why="One right hit (tui/src/form.tsx:412 unsaved_edits) against one wrong (shell.tsx:770 'DEMO', a yellow badge): a colour on a Text is styling, not a slot.",
                    ids_to_protect=['sewr.tui.form.unsaved_edits']))

fixes = [
 dict(name='jsx-literal-class', what="The class/role match reads only literal attribute values (a string, or a template without expressions); `class={n.warn ? 'notice' : 'muted'}` or `class={said?.error ? 'error' : undefined}` gives nothing (web/src/changes.tsx:263,294: changes.open, kept_elsewhere). The word match stays \\b-based, so `field-error` still counts.", where='ui/web/dev/i18n.ts placeOf, attrText'),
 dict(name='jsx-data-state', what="data-state by value: a literal warn → warning, bad → error, ok|empty → state, any other literal (disabled: cron.task_off) nothing; an expression → state (it is a run-time outcome; settings.tsx:115-116 stay state).", where='ui/web/dev/i18n.ts placeOf'),
 dict(name='jsx-button-stops', what="A <button> or <a> stops the walk: its text is `text`, so a box's kind doesn't sweep Retry, Reload, Try again, Open, History's row buttons; inside a question box (ConfirmBox, SaveQuestion, class word `confirm`, role alertdialog) it is `confirm` (a confirmation's keys). The question box is tested before class and data-state, so ConfirmBox's data-state no longer makes its question state.", where='ui/web/dev/i18n.ts placeOf'),
 dict(name='jsx-attribute-label', what="A t() in an attribute (aria-label, title) is that element's label: it takes a kind only from a question box (screens/firmware.tsx:229 'Checks' inside role=status stays text).", where='ui/web/dev/i18n.ts placeOf'),
 dict(name='words-table', what="The property-name rules skip an object literal that is a table of words keyed by data values: one indexed at once (`({…})[k]`), one cast `as const`, or a const typed `Record<…>` (backup.ts INVALID.empty, views/admin.ts userPasswordText's empty/locked, views/health-page.ts SEVERITY_SAID.warning).", where='ui/web/dev/i18n.ts placeOf (Property branch)'),
 dict(name='note-is-field', what="The `note` property rule (now in form-warning) reads only a Field's note (an object with `option`).", where='ui/web/dev/i18n.ts placeOf'),
 dict(name='protect-marker', what="Read `protect(kind, …)` as a protected place, like aside() for wrappers (only when imported from core/src/locale.ts: backup.ts:64 and views/plugin-page.ts:750 have local functions named protect). Nearest marker wins over any rule farther out; an aside() always wins.", where='core/src/locale.ts (new), ui/web/dev/i18n.ts placeOf and tNames-like import check'),
]

conflicts = [
 dict(id='sewr.core.common.cancel', decision="split-id. The id is a form button in core (page-actions CANCEL, admin USER_WORDS/OPTIONS_WORDS, LOGIN_WORDS): text. ConfirmBox's Cancel (web/src/confirm.tsx:47) and the apply-anyway question's Cancel (web/src/changes.tsx:322) move to a new id, sewr.web.confirm.cancel, which jsx-place makes confirm (a question's no). The terminal's question no is already its own id (tui keys.cancel, confirmKey)."),
 dict(id='sewr.core.common.leave', decision="confirm, one id: both places answer a question (web/src/shell.tsx:864 in LeaveWarning's role=alertdialog box; tui/src/shell.tsx:526 the ask's yes). Covered by jsx-place and question-shape; no split."),
 dict(id='sewr.web.shell.stay', decision="confirm, one id: only used as the leave question's no (web/src/shell.tsx:863). Covered by jsx-place."),
 dict(id='ui/core/src/views/firmware.ts:223', decision="confirm (core-a), not text (views-system): the end of the flash question's detail, '(SHA-256 {hash}; now {version}.)', is one message that informs, so protect(confirm) around its t() (inside `detail` the question-shape rule would make it warning). The fallback 'unknown' becomes a t() of its own passed in the params (text)."),
 dict(id='sewr.core.common.revert', decision="found here: split-id. A plain button in the web bar (web/src/changes.tsx:274,282: text) and the terminal's revert question's yes (tui/src/changes.tsx:93, confirm by question-shape). New id sewr.tui.changes.revert_yes for the terminal's place. Added to changes-final.json."),
 dict(id='sewr.core.router-notices.seen', decision="confirm by question-shape (the notice action's label is its question's yes, notices.ts:18); no batch listed it. Owner may prefer a split-id as for revert if the Seen button reads as a plain button."),
 dict(id='sewr.core.views.firewall-include.include_words.checking', decision="kept the batch's call-site rename (busy label → text). Owner: other busy labels said through `saving`/`checking`/`loading` properties (common.saving, common.checking) stay state by today's rule, so busy labels are split between text and state."),
]

# counts
ch = CF
hc = C.Counter()
for c in ch:
    h = c['how']
    hc['rule' if h.startswith('rule: ') else 'protect' if h.startswith('protect(') else 'other'] += 1
pk = C.Counter(c['how'][8:c['how'].index(')')] for c in ch if c['how'].startswith('protect(') and c['action'] == 'rekind-protected')
inplace = C.Counter()
for c in ch:
    inplace[c['action']] += 1
counts = dict(
    changes=len(ch),
    by_action=dict(inplace),
    rekind_protected_in_tree=sum(1 for c in ch if c['action'] == 'rekind-protected' and c['id'] in ev.NOW),
    covered_by_rule=sum(cov.values()), covered_by_rule_per_rule=cov,
    need_protect=sum(pk.values()), need_protect_by_kind=dict(pk),
    protect_overriding_a_rule=None,
    call_site_kept=cnt['other'].get('call site', 0),
    other_actions=sum(v for k, v in cnt['other'].items() if k != 'call site'),
    how_prefix=dict(hc),
    note="covered_by_rule counts rekind-protected changes in ui/{core,web,tui}/src (not demo) whose every place gets the `to` kind from the final rules (to=text: no place protected). need_protect counts changes whose how is protect(…) (some at one place only, where a rule gives another kind). Other actions: new ids for asides, splits, split-ids, leaks, literals, ext.d, kept call-site changes.",
)
# protect overriding a rule: changes with protect whose places get a protected kind from a rule
ov = 0
for c in ch:
    if not c['how'].startswith('protect(') or c['id'] not in ev.NOW: continue
    for x in ev.F:
        if x['id'] == c['id']:
            k, lab = ev.evaluate(x)
            if lab and not lab.startswith('frag:') and k not in ('text', 'ASIDE') and k != c['to']:
                ov += 1; break
counts['protect_overriding_a_rule'] = ov

out = dict(rules=rules, dropped=dropped, extractor_fixes=fixes, conflicts=conflicts, counts=counts,
           precedence="Markers first: aside()/keyHint and protect() always win (nearest marker). Otherwise the nearest ancestor of the t() call that any rule reads decides, as placeOf does now; one ancestor is one kind of node, so at most these orders matter: at a JSX element jsx-place's own order; at a property question-shape > outcome-shape > state-slot > the property-name rules (existing, error-name, form-check, form-warning, state-name); at a declaration validator > state-slot (Lock, ApplyMessage) > error-name > state-name > form-check > form-warning > question-shape (SaveQuestion); at a call call-arg / new-error. sewr.client.* last. A t() in another's params is part of that message (unchanged).")
json.dump(out, open(S + 'rules-final.json', 'w'), indent=1, ensure_ascii=False)
print(json.dumps(counts, indent=1))
print([ (r['name'], r['covers']) for r in rules])
