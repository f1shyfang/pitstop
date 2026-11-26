from pathlib import Path
import subprocess,os,json,hashlib,sys,shutil
root=Path('/home/micha/dev/fastlane-backend-acceptance-20261115');base=Path('/home/micha/.cache/slowlane-backend-acceptance-20261116');out=base/'evidence'/sys.argv[1]
assert not out.exists();out.mkdir()
env=dict(os.environ);env['PATH']=str(base/'node_modules/node/bin')+':'+str(base/'node_modules/.bin')+':'+env['PATH'];env.update(VERIFY_NODE=str(base/'node_modules/node/bin/node'),VERIFY_PGBIN=str(base/'pg-root/usr/lib/postgresql/17/bin'),VERIFY_POPULATED_PRODUCERS='1',VERIFY_CONTROLLED_INSTAGRAM='1',VERIFY_TOOLS_DIR=str(base/'browser-tools'),CHROMIUM_EXECUTABLE_PATH='/home/micha/.cache/ms-playwright/chromium-1254/chrome-linux64/chrome',VERIFY_FOCUS=sys.argv[2] if len(sys.argv)>2 else 'studio,planning,instagram')
control=root/'.cursor/skills/verify-slowlane/scripts/control.py';auth=root/'.cursor/skills/verify-slowlane/scripts/authenticated.mjs';node=env['VERIFY_NODE']
names=subprocess.check_output(['git','ls-files','-z','apps/web/src','apps/web/drizzle','.cursor/skills/verify-slowlane','apps/web/test-harness','packages','apps/web/package.json','apps/web/next.config.ts','apps/web/tsconfig.json','pnpm-lock.yaml','pnpm-workspace.yaml'],cwd=root).decode().split('\0');pins={n:hashlib.sha256((root/n).read_bytes()).hexdigest() for n in names if n and (root/n).is_file()};(out/'runtime-source-before.json').write_text(json.dumps(pins,indent=2)+'\n')
summary={'sourceCommit':subprocess.check_output(['git','rev-parse','HEAD'],cwd=root,text=True).strip(),'sourceCount':len(pins),'checks':{}}
def run(label,argv):
 with (out/(label+'.log')).open('w') as log:r=subprocess.run(argv,cwd=root,env=env,stdout=log,stderr=subprocess.STDOUT)
 summary['checks'][label]=r.returncode;(out/'runner-result.json').write_text(json.dumps(summary,indent=2)+'\n');print(json.dumps({label:r.returncode}),flush=True);return r.returncode

observer_path='apps/web/src/lib/api/route.ts'
observer_anchor='          errorClass: error instanceof Error ? error.name : "unknown",'
observer_replacement='          errorClass: error instanceof Error ? error.name : "unknown",\n          diagnosticChain: (() => {\n            try {\n              const observations = [];\n              let current: unknown = error;\n              for (let depth = 0; depth < 6 && current && typeof current === "object"; depth++) {\n                const value = current as Record<string, unknown>;\n                const where = typeof value.where === "string" ? /PL\\/pgSQL function ([a-zA-Z0-9_.]+)\\([^)]*\\) line (\\d+)/.exec(value.where) : null;\n                observations.push({\n                  name: typeof value.name === "string" && /^[A-Za-z0-9_]{1,80}$/.test(value.name) ? value.name : null,\n                  code: typeof value.code === "string" && /^[A-Z0-9_]{2,60}$/.test(value.code) ? value.code : null,\n                  constraint: typeof value.constraint_name === "string" && /^[a-zA-Z0-9_]{1,120}$/.test(value.constraint_name) ? value.constraint_name : null,\n                  function: where?.[1] ?? null,\n                  line: where?.[2] ?? null,\n                  label: typeof value.message === "string" && /^(?:instagram|publishing|creative|pilot)_[a-z_]{1,100}$/.test(value.message) ? value.message : null,\n                  frames: typeof value.stack === "string" ? value.stack.split("\\n").filter((line) => /^\\s*at /.test(line) && !/[?]|https?:|bearer/i.test(line)).slice(0, 3) : [],\n                });\n                current = value.cause;\n              }\n              return observations;\n            } catch { return [{ observerFailed: true }]; }\n          })(),'
def observed_route_bytes(original):
 source=original.decode();assert source.count(observer_anchor)==1
 return source.replace(observer_anchor,observer_replacement).encode()
def instrument_owned_copy():
 state=json.loads((out/'run.json').read_text());copy=Path(state['scratch'])/'repo';target=copy/observer_path
 original=(root/observer_path).read_bytes();assert target.read_bytes()==original
 changed=observed_route_bytes(original);target.write_bytes(changed)
 record={'scope':'DIAGNOSTIC ONLY: owned copied identityRoute console payload adds bounded error name/code/constraint/function/frames. No message/SQL/detail/parameters/tokens or response/control-flow changes. Not a clean byte-identical-source browser acceptance run.','path':observer_path,'originalSha256':hashlib.sha256(original).hexdigest(),'observedSha256':hashlib.sha256(changed).hexdigest()}
 (out/'owned-copy-error-observer.json').write_text(json.dumps(record,indent=2)+'\n');summary['ownedCopyInstrumentation']=record

def copy_pins():
 state=json.loads((out/'run.json').read_text());copy=Path(state['scratch'])/'repo';copied={}
 for n,h in pins.items():
  original=(root/n).read_bytes();actual=(copy/n).read_bytes();assert hashlib.sha256(original).hexdigest()==h,n
  if n=='apps/web/next.config.ts':
   marker='export default nextConfig;';expected=original.decode().replace(marker,state['webpack_scaffold']+marker).encode();assert actual==expected,n
  elif n==observer_path:assert actual==observed_route_bytes(original),n
  else:assert hashlib.sha256(actual).hexdigest()==h,n
  copied[n]={'source':h,'copy':hashlib.sha256(actual).hexdigest()}
 return copied
try:
 if run('launch',['python3',str(control),'launch',str(out/'run.json')])==0:
  instrument_owned_copy()
  (out/'runtime-source-copy.json').write_text(json.dumps(copy_pins(),indent=2)+'\n')
  run('drive',[node,str(auth),str(out/'run.json')])
  (out/'runtime-source-after.json').write_text(json.dumps(copy_pins(),indent=2)+'\n')
  summary['runtimeInputsUnchanged']=True
  state=json.loads((out/'run.json').read_text())
  if state.get('controlled_r2_transport'):
   transport=state['controlled_r2_transport']
   for source,target in [(transport['wrapper'],'controlled-r2-client.mjs.txt'),(transport['object_manifest'],'controlled-r2-objects.json'),(transport['object_manifest']+'.reads.jsonl','controlled-r2-reads.jsonl')]:
    if Path(source).is_file():shutil.copyfile(source,out/target)
   for label in ['clients','attempts','blocked']:
    source=Path(transport['object_manifest']+'.'+label+'.jsonl')
    if source.is_file():shutil.copyfile(source,out/('controlled-r2-'+label+'.jsonl'))
finally:
 if (out/'run.json').exists():
  state=json.loads((out/'run.json').read_text())
  if not state.get('cleaned'):
   if (Path(state['scratch'])/'clerk-fixtures.json').exists():run('cleanup-auth',[node,str(auth),str(out/'run.json'),'--cleanup-auth'])
   run('cleanup',['python3',str(control),'cleanup',str(out/'run.json')])
  state=json.loads((out/'run.json').read_text());summary['cleaned']=bool(state.get('cleaned')) and not Path(state['scratch']).exists()
 (out/'runner-result.json').write_text(json.dumps(summary,indent=2)+'\n');print(json.dumps(summary),flush=True)
