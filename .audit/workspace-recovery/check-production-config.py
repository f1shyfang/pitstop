import subprocess, json, urllib.parse
base=['vercel','--scope','team_pd9HhgflntwKiC7xVcTl9olP','api']
def api(path):
 p=subprocess.run(base+[path,'--method','GET'],capture_output=True,text=True)
 if p.returncode: raise RuntimeError('Vercel config lookup failed')
 return json.loads(p.stdout)
envs=api('/v10/projects/prj_0WTrQdcPXWemKcLCQkbNLtZ6SsIc/env?teamId=team_pd9HhgflntwKiC7xVcTl9olP')['envs']
for key in ['DATABASE_URL','DATABASE_URL_UNPOOLED','APP_ORIGIN']:
 e=next(x for x in envs if x['key']==key and 'production' in x.get('target',[]))
 detail=api('/v1/projects/prj_0WTrQdcPXWemKcLCQkbNLtZ6SsIc/env/'+e['id']+'?teamId=team_pd9HhgflntwKiC7xVcTl9olP')
 if 'value' not in detail:
  print(json.dumps({'key':key,'configured':True,'readable':False})); continue
 v=detail['value']
 if key.startswith('DATABASE'):
  u=urllib.parse.urlsplit(v)
  print(json.dumps({'key':key,'hostname':u.hostname,'sslmode':urllib.parse.parse_qs(u.query).get('sslmode'),'present':bool(v)}))
 else: print(json.dumps({'key':key,'value':v}))
