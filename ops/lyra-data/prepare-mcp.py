#!/usr/bin/env python3
"""Prepare bounded client-loaded SQL packets for the scoped Supabase connector."""
import importlib.util
import json
from pathlib import Path

root=Path(__file__).resolve().parents[2]
spec=importlib.util.spec_from_file_location('lyra_import',Path(__file__).with_name('import.py'))
module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
files,summary=module.prepare(root/'.dataset-storage/lyra-source')
q=module.quote
out=root/'.dataset-storage/lyra-supabase-ops'
out.mkdir(parents=True,exist_ok=True)
packets=[]
commit=q(summary['commit'])
packets.append("INSERT INTO lyra_import.imports(commit_sha,repository) VALUES("+commit+",'https://github.com/f1shyfang/lyra_hackathon') ON CONFLICT DO NOTHING;")
for f in files:
 p=q(f['path'])
 statements=["INSERT INTO lyra_import.files VALUES("+','.join([commit,p,q(f['company']),q(f['kind']),q(f['variant']),q(f['blob']),q(f['sha256']),q(json.dumps(f['headers']))+'::jsonb',str(len(f['rows'])),"''"])+") ON CONFLICT DO NOTHING;"]
 for n,start in enumerate(range(0,len(f['original']),100000)):
  statements.append("INSERT INTO lyra_import.file_chunks VALUES("+','.join([commit,p,str(n),q(f['original'][start:start+100000])])+") ON CONFLICT DO NOTHING;")
 for start in range(0,len(f['rows']),100):
  rows=[{'n':n+1,'data':r} for n,r in enumerate(f['rows'][start:start+100],start=start)]
  payload=q(json.dumps(rows,ensure_ascii=False))+'::jsonb'
  statements.append("WITH incoming AS (SELECT x.n,x.data FROM jsonb_to_recordset("+payload+") x(n integer,data jsonb)) INSERT INTO lyra_import.source_rows SELECT "+commit+","+p+",n,data FROM incoming ON CONFLICT(commit_sha,path,row_number) DO UPDATE SET data=CASE WHEN lyra_import.source_rows.data=EXCLUDED.data THEN EXCLUDED.data ELSE NULL END;")
 statements.append("UPDATE lyra_import.files f SET original_csv=(SELECT string_agg(content,'' ORDER BY chunk_number) FROM lyra_import.file_chunks c WHERE c.commit_sha=f.commit_sha AND c.path=f.path) WHERE f.commit_sha="+commit+" AND f.path="+p+"; DO $v$ BEGIN IF NOT EXISTS(SELECT 1 FROM lyra_import.files WHERE commit_sha="+commit+" AND path="+p+" AND sha256="+q(f['sha256'])+" AND md5(original_csv)="+q(__import__('hashlib').md5(f['original'].encode()).hexdigest())+" AND row_count=(SELECT count(*) FROM lyra_import.source_rows WHERE commit_sha="+commit+" AND path="+p+")) THEN RAISE EXCEPTION 'Source file verification failed'; END IF; END $v$;")
 packet=''
 for sql in statements:
  if packet and len(packet)+len(sql)>1000000:
   packets.append(packet);packet=''
  packet+=sql+'\n'
 if packet:packets.append(packet)
for n,sql in enumerate(packets):
 (out/f'raw-{n:03}.json').write_text(json.dumps({'query':"BEGIN; SET LOCAL standard_conforming_strings=on; "+sql+" COMMIT;"}))
(out/'raw-plan.json').write_text(json.dumps({**summary,'packets':len(packets)},indent=2))
print(json.dumps({**summary,'packets':len(packets),'maximumPacketChars':max(map(len,packets))}))
