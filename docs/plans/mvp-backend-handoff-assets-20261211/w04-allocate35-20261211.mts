import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import postgres from '/Users/mf/.codex/worktrees/existing-account-workflow-20261211/fastlane-proj/apps/web/node_modules/postgres/src/index.js';
import {nativeAllocationForUrl,assertNativeDatabaseIdentity} from '/Users/mf/.codex/worktrees/existing-account-workflow-20261211/fastlane-proj/apps/web/src/test/native-database-allocation.ts';
const root='/Users/mf/.codex/verification/backend-planning-20261211';
const url='postgresql://backend_test@127.0.0.1:55486/test_creative_final_20261211';
const allocation=nativeAllocationForUrl(url);assert(allocation);
const admin=postgres(url,{max:1,prepare:false});
const entries=[];
try {
 const [identity]=await admin`SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
 assertNativeDatabaseIdentity(allocation,identity);assert.equal(identity.oid,'620256');
 const sessions=await admin`SELECT pid FROM pg_stat_activity WHERE backend_type='client backend' AND pid<>pg_backend_pid()`;assert.equal(sessions.length,0);
 const namespaces=await admin`SELECT nspname FROM pg_namespace WHERE nspname LIKE 'research_foundation_%' OR nspname LIKE 'creative_deletion_%'`;assert.equal(namespaces.length,0);
 for(const database of ['test_w04_routing_canonical_20261211','test_w04_routing_model_20261211']){
  assert.equal((await admin`SELECT oid FROM pg_database WHERE datname=${database}`).length,0,'fresh database required');
  await admin.unsafe(`CREATE DATABASE "${database}" OWNER backend_test`);
  const [row]=await admin`SELECT oid::text FROM pg_database WHERE datname=${database}`;
  entries.push({...identity,database,oid:row.oid});
 }
 const p=root+'/allocation17.json';const manifest=JSON.parse(await readFile(p,'utf8'));for(const e of entries){assert(!manifest.allocations.some((a:any)=>a.database===e.database));manifest.allocations.push(e);}await writeFile(p,JSON.stringify(manifest,null,2)+'\n');
} finally {await admin.end({timeout:5});}
for(const entry of entries){
 const sql=postgres(`postgresql://backend_test@127.0.0.1:55486/${entry.database}`,{max:1,prepare:false});
 try {
  const [actual]=await sql`SELECT current_setting('data_directory') AS directory,current_setting('server_version_num') AS version,current_database() AS database,current_user AS role,host(inet_server_addr()) AS address,inet_server_port() AS port,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS oid`;
  assertNativeDatabaseIdentity(entry,actual);
  await sql`CREATE EXTENSION pgcrypto`;await sql`CREATE EXTENSION vector`;
  const exts=await sql`SELECT extname,extversion FROM pg_extension WHERE extname IN('vector','pgcrypto') ORDER BY extname`;assert.deepEqual(Array.from(exts),[{extname:'pgcrypto',extversion:'1.3'},{extname:'vector',extversion:'0.8.7'}]);
 }finally{await sql.end({timeout:5});}
}
await writeFile(root+'/w04-schema-allocation35.json',JSON.stringify(entries,null,2)+'\n');
console.log(JSON.stringify(entries));
