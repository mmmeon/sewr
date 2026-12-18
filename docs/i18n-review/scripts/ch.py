import sys,json
F=json.load(open('docs/i18n-review/rf/feat.json'))
for q in sys.argv[1:]:
  for x in F:
    if x['at']==q or x['id']==q or x['id'].endswith('.'+q):
      print(x['at'],x['id'])
      for c in x['chain'][:7]: print('   ',json.dumps(c)[:220])
