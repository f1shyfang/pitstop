import json, urllib.request, urllib.error
from pathlib import Path
class NoRedirect(urllib.request.HTTPRedirectHandler):
 def redirect_request(self, req, fp, code, msg, headers, newurl): return None
opener=urllib.request.build_opener(NoRedirect)
checks=[('GET','/',200),('GET','/home',307),('GET','/settings/team',307),('GET','/api/chats?workspace=egress-release-check',401),('HEAD','/api/chats/00000000-0000-4000-8000-000000000001?workspace=egress-release-check',401)]
rows=[]
for method,path,expected in checks:
 request=urllib.request.Request('https://slowlane.michaelfeng.me'+path,method=method,headers={'User-Agent':'Mozilla/5.0 (Slowlane release verification)','Accept':'application/json' if path.startswith('/api/') else 'text/html'})
 try: response=opener.open(request,timeout=30)
 except urllib.error.HTTPError as error: response=error
 body=response.read()
 rows.append({'method':method,'path':path,'status':response.status,'expected':expected,'matches':response.status==expected,'location':response.headers.get('location'),'bytes':len(body),'vercelRequestId':response.headers.get('x-vercel-id'),'landingTitle': b'Slowlane' in body if path=='/' else None})
Path(__file__).with_name('public-smoke.json').write_text(json.dumps(rows,indent=2)+'\n')
print(json.dumps(rows,indent=2))
assert all(row['matches'] for row in rows)
assert rows[0]['landingTitle']
