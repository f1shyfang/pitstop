#!/usr/bin/env python3
"""Restore a snapshot into a new empty directory without modifying source paths."""
import argparse,hashlib,json,subprocess
from pathlib import Path,PurePosixPath
p=argparse.ArgumentParser();p.add_argument('--repo',type=Path,required=True);p.add_argument('--output',type=Path,required=True);p.add_argument('--source-root');a=p.parse_args()
folder=Path(__file__).resolve().parent;manifest=json.loads((folder/'manifest.json').read_text());out=a.output.resolve()
if out.exists() and any(out.iterdir()):raise SystemExit('Output must be a new or empty directory.')
out.mkdir(parents=True,exist_ok=True);count=0;redacted=0
reader=subprocess.Popen(['git','-C',str(a.repo),'cat-file','--batch'],stdin=subprocess.PIPE,stdout=subprocess.PIPE)
for entry in manifest['records']:
 if not entry['presentInLatestCapture'] or (a.source_root and entry['sourceRoot']!=a.source_root):continue
 rel=PurePosixPath(entry['path']);assert not rel.is_absolute() and '..' not in rel.parts
 version=next(v for v in reversed(entry['versions']) if v['sha256']==entry['currentSha256'] and v['mode']==entry['currentMode']);store=version['backedUp'];path=a.repo/store['path']
 data=path.read_bytes() if path.is_file() else None
 if data is None or hashlib.sha256(data).hexdigest()!=store['sha256']:
  reader.stdin.write((store['gitBlob']+'\n').encode());reader.stdin.flush()
  header=reader.stdout.readline().decode().split();assert header==[store['gitBlob'],'blob',str(store['bytes'])]
  data=reader.stdout.read(store['bytes']);assert reader.stdout.read(1)==b'\n'
 assert hashlib.sha256(data).hexdigest()==store['sha256'],str(rel)
 target=out/entry['sourceRoot']/rel
 if version['kind']=='symlink':target=Path(str(target)+'.symlink-target.txt')
 target.parent.mkdir(parents=True,exist_ok=True);assert not target.exists();target.write_bytes(data)
 if version['kind']=='file':target.chmod(version['mode']&0o777)
 count+=1;redacted+=bool(version['redactions'])
reader.stdin.close();assert reader.wait()==0
print(json.dumps({'restoredFiles':count,'sanitizedFiles':redacted,'output':str(out)}))
