"""Pure launcher tests. No launch, PostgreSQL, Next, browser or provider calls."""
import ast
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import shutil
import subprocess
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parent
SCRIPTS=ROOT
spec=importlib.util.spec_from_file_location('controlled_instagram',SCRIPTS/'controlled_instagram.py');helper=importlib.util.module_from_spec(spec);spec.loader.exec_module(helper)

class FoldDisabledProfiles(ast.NodeTransformer):
    opt_ins = {
        ast.dump(ast.parse(f"os.environ.get('{flag}') == '1'", mode='eval').body)
        for flag in ('VERIFY_PERFORMANCE_JOBS', 'VERIFY_PUBLISHING_RESCHEDULE')
    }

    def visit_If(self,node):
        # Only omit code behind a literal opt-in, never its default path.
        if not node.orelse and ast.dump(node.test) in self.opt_ins:
            return []
        if isinstance(node.test,ast.Name) and node.test.id=='verify_controlled_instagram':return []
        return self.generic_visit(node)
    def visit_Assign(self,node):
        if len(node.targets)==1 and isinstance(node.targets[0],ast.Name) and node.targets[0].id=='verify_controlled_instagram':return []
        return self.generic_visit(node)

class LauncherTests(unittest.TestCase):
    def test_default_control_program_and_exact_cleanup_doctor_are_unchanged(self):
        before=(ROOT/'instagram/control-default-before.py.txt').read_text();after=(SCRIPTS/'control.py').read_text();a,b=ast.parse(before),ast.parse(after)
        self.assertEqual(ast.dump(a,include_attributes=False),ast.dump(FoldDisabledProfiles().visit(b),include_attributes=False))
        for name in ('cleanup','doctor','run','port','stamp','stop_owned_process'):
            x=next(n for n in a.body if isinstance(n,ast.FunctionDef) and n.name==name);y=next(n for n in ast.parse(after).body if isinstance(n,ast.FunctionDef) and n.name==name)
            self.assertEqual(ast.get_source_segment(before,x),ast.get_source_segment(after,y))
    def test_performance_worker_refuses_combined_profiles_before_creating_fixtures(self):
        import control
        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / 'run.json'
            for flag in ('VERIFY_LIVE_RELAY', 'VERIFY_BRAND_REFRESH', 'VERIFY_POPULATED_PRODUCERS',
                         'VERIFY_MULTI_MEMBER', 'VERIFY_CONTROLLED_INSTAGRAM'):
                env = {'VERIFY_PERFORMANCE_JOBS': '1', flag: '1'}
                if flag == 'VERIFY_CONTROLLED_INSTAGRAM':
                    env['VERIFY_POPULATED_PRODUCERS'] = '1'
                with self.subTest(flag=flag), patch.dict(os.environ, env, clear=True):
                    with self.assertRaisesRegex(ValueError, 'separate instance'):
                        control.launch(manifest)
                    self.assertFalse(manifest.exists())

    def test_rescheduling_requires_isolated_youtube_before_provisioning(self):
        import control
        with tempfile.TemporaryDirectory() as tmp:
            manifest = Path(tmp) / 'run.json'
            for flag in (None, 'VERIFY_CONTROLLED_INSTAGRAM', 'VERIFY_LIVE_RELAY',
                         'VERIFY_BRAND_REFRESH', 'VERIFY_MULTI_MEMBER', 'VERIFY_PERFORMANCE_JOBS'):
                env = {'VERIFY_PUBLISHING_RESCHEDULE': '1'}
                if flag:
                    env.update({'VERIFY_POPULATED_PRODUCERS': '1', flag: '1'})
                with self.subTest(flag=flag), patch.dict(os.environ, env, clear=True):
                    with self.assertRaisesRegex(ValueError, 'separate populated YouTube'):
                        control.launch(manifest)
                    self.assertFalse(manifest.exists())

    def test_explicit_producer_required_and_live_relay_worker_rejected(self):
        for env in ({},{'VERIFY_POPULATED_PRODUCERS':'0'},{'VERIFY_POPULATED_PRODUCERS':'1','VERIFY_LIVE_RELAY':'1'},{'VERIFY_POPULATED_PRODUCERS':'1','VERIFY_BRAND_REFRESH':'1'}):
            with self.assertRaises(RuntimeError):helper.validate_controlled_instagram_opt_in(env)
        helper.validate_controlled_instagram_opt_in({'VERIFY_POPULATED_PRODUCERS':'1'})
    def test_fixture_use_contains_only_explicit_dummy_evidence_and_no_live_keys(self):
        env=helper.controlled_fixture_environment();use=json.loads(env['PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON']);self.assertEqual(set(env),{'META_APP_ID','META_APP_SECRET','META_GRAPH_VERSION','PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON'});self.assertEqual(len(use),12);self.assertEqual(use['graphVersion'],'v27.0');self.assertIn('NOT_REAL_META_LOGIN_APP_REVIEW',helper.QUALIFICATION)
    def test_migration_activation_rejects_before_psql_and_preserves_preload_on_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            web=Path(tmp)/'repo/apps/web';(web/'drizzle/meta').mkdir(parents=True);(web/'drizzle/meta/_journal.json').write_text(json.dumps({'entries':[{'tag':'wrong'}]*26}))
            env={'NODE_OPTIONS':'original-r2-guard'}
            with patch.object(helper.subprocess,'check_output',side_effect=AssertionError('no native invocation')):
                with self.assertRaises(RuntimeError):helper.activate_controlled_instagram_after_migration({'migrations':25},Path(tmp)/'run.json',web,env)
                with self.assertRaises(RuntimeError):helper.activate_controlled_instagram_after_migration({'migrations':26},Path(tmp)/'run.json',web,env)
            self.assertEqual(env,{'NODE_OPTIONS':'original-r2-guard'})

    def test_reviewed_sources_and_applied_history(self):
        source = ROOT.parents[3] / 'apps/web'
        baseline = json.loads((source / 'drizzle-native-baseline.json').read_text())
        expected = [[i, row['when'], row['sha256']]
                    for i, row in enumerate(baseline['canonicalSql'], 1)]
        self.assertEqual(helper.reviewed_history(source), expected)
        with tempfile.TemporaryDirectory() as tmp:
            web = Path(tmp) / 'repo/apps/web'
            shutil.copytree(source / 'drizzle', web / 'drizzle',
                            ignore=shutil.ignore_patterns('*snapshot.json'))
            state = dict(migrations=52, scratch=tmp, pgbin=tmp,
                         database='postgresql://owner@127.0.0.1:55401/slowlane_verify',
                         controlled_meta_transport={'helper_directory': tmp})
            actual = dict(name='slowlane_verify', role='owner', oid='123', version='170012',
                          address='127.0.0.1', port=55401, directory=str(Path(tmp)/'pg'),
                          migrations=52, history=expected)
            def activate():
                helper.activate_controlled_instagram_after_migration(
                    state, Path(tmp)/'run.json', web, env)
            env = {'NODE_OPTIONS': 'original-r2-guard'}
            for change in [dict(history=expected[::-1]), dict(directory=tmp), dict(migrations=26)]:
                with patch.object(helper.subprocess, 'check_output', return_value=json.dumps(actual | change)):
                    with self.assertRaisesRegex(RuntimeError, 'identity mismatch'):
                        activate()
            with patch.object(helper.subprocess, 'check_output', return_value=json.dumps(actual)):
                activate()
            self.assertTrue(state['controlled_meta_transport']['ready_after_migration'])
            env = {'NODE_OPTIONS': 'original-r2-guard'}
            journal = web / 'drizzle/meta/_journal.json'
            original = journal.read_bytes()
            changed = json.loads(original)
            changed['entries'][10]['tag'] = 'foreign'
            journal.write_text(json.dumps(changed))
            with patch.object(helper.subprocess, 'check_output', side_effect=AssertionError):
                with self.assertRaisesRegex(RuntimeError, 'journal'):
                    activate()
                journal.write_bytes(original)
                (web / 'drizzle/0000_create_users.sql').write_text('-- changed')
                with self.assertRaisesRegex(RuntimeError, 'SQL mismatch'):
                    activate()
            self.assertEqual(env, {'NODE_OPTIONS': 'original-r2-guard'})

    def test_python_and_node_fixture_contracts_match(self):
        node=os.environ.get('VERIFY_NODE','node');module=(SCRIPTS/'instagram/controlled-instagram-attestation.mjs').as_uri();meta=(SCRIPTS/'instagram/controlled-meta.mjs').as_uri()
        code='import {controlledPgQuery,controlledFixtureUse,controlledFixtureQualification} from '+json.dumps(module)+'; import {fixtureMeta} from '+json.dumps(meta)+';console.log(JSON.stringify({query:controlledPgQuery,use:controlledFixtureUse(),qualification:controlledFixtureQualification,appId:fixtureMeta.appId,appSecret:fixtureMeta.appSecret,version:fixtureMeta.version}));'
        value=json.loads(subprocess.check_output([node,'--input-type=module','-e',code],text=True));expected=helper.controlled_fixture_environment();self.assertEqual(value['query'],helper.PG_QUERY);self.assertEqual(value['use'],json.loads(expected['PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON']));self.assertEqual(value['qualification'],helper.QUALIFICATION);self.assertEqual(value['appId'],expected['META_APP_ID']);self.assertEqual(value['appSecret'],expected['META_APP_SECRET']);self.assertEqual(value['version'],expected['META_GRAPH_VERSION'])
    def test_generated_pair_uses_real_sdk_presigner_unchanged_before_migration(self):
        node=os.environ.get('VERIFY_NODE','node');package=Path(os.environ.get('VERIFY_CONTROLLED_APP_PACKAGE',str(ROOT.parents[3]/'apps/web/package.json')));actual_web=package.parent
        actual_sdk=subprocess.check_output([node,'-e',"console.log(require.resolve('@aws-sdk/client-s3'))"],cwd=actual_web,text=True).strip()
        with tempfile.TemporaryDirectory() as tmp:
            scratch=Path(tmp)/'slowlane-verify-unit';repo=scratch/'repo';web=repo/'apps/web';folder=repo/'.cursor/skills/verify-slowlane/scripts/instagram';folder.mkdir(parents=True);web.mkdir(parents=True);(web/'node_modules').symlink_to(actual_web/'node_modules',target_is_directory=True);shutil.copyfile(package,web/'package.json')
            shutil.copytree(actual_web/'drizzle', web/'drizzle', ignore=shutil.ignore_patterns('*snapshot.json'))
            for name in helper.HELPERS:shutil.copyfile(SCRIPTS/'instagram'/name,folder/name)
            state={'scratch':str(scratch),'producer_fixtures':True,'live_relay':False,'brand_refresh':{'enabled':False},'synthetic_producer_environment':{'GOOGLE_CLIENT_ID':'dummy','GOOGLE_CLIENT_SECRET':'dummy'},'controlled_r2_transport':{}}
            env={**os.environ,'GOOGLE_CLIENT_ID':'dummy','GOOGLE_CLIENT_SECRET':'dummy','NODE_OPTIONS':'original-r2-guard'};wrapper=scratch/'fixture-client-s3.mjs';manifest=Path(tmp)/'run.json'
            alias=helper.prepare_controlled_instagram(repo,scratch,web,node,state,manifest,env,actual_sdk,wrapper)
            self.assertIn('context.isServer',alias);self.assertIn('@aws-sdk/s3-request-presigner$',alias);self.assertEqual(env['NODE_OPTIONS'],'original-r2-guard');self.assertNotIn('VERIFY_CONTROLLED_INSTAGRAM_MANIFEST',env);self.assertFalse(state['controlled_meta_transport']['ready_after_migration']);self.assertNotIn('GOOGLE_CLIENT_ID',env)
            objects=scratch/'producer-r2-objects.json';objects.write_text('[]');(scratch/'producer-fixtures').mkdir();runtime_env={**os.environ,'VERIFY_R2_OBJECTS_PATH':str(objects)};runtime_env.pop('NODE_OPTIONS',None)
            js="""import assert from 'node:assert/strict';import {randomUUID} from 'node:crypto';
const [clientModule,signed,actual,transport]=await Promise.all([import(process.argv[1]),import(process.argv[2]),import(process.argv[3]),import(process.argv[4])]);
const client=new clientModule.S3Client({endpoint:'https://'+'0'.repeat(32)+'.r2.cloudflarestorage.com',region:'auto',forcePathStyle:true,maxAttempts:1,credentials:{accessKeyId:'slowlane-fixture-access',secretAccessKey:'slowlane-fixture-secret'}});
try{const key='creative/private/'+randomUUID()+'/uploads/'+randomUUID(),bucket='slowlane-verify-fixture';const opened=await client.send(new clientModule.CreateMultipartUploadCommand({Bucket:bucket,Key:key,ContentType:'application/octet-stream',Metadata:{workspace:key.split('/')[2],upload:key.split('/')[4],context:'library'}}));
const command=new clientModule.UploadPartCommand({Bucket:bucket,Key:key,UploadId:opened.UploadId,PartNumber:1,ContentLength:1}),options={expiresIn:60,signingDate:new Date()};const expected=await actual.getSignedUrl(client,command,options),url=await signed.getSignedUrl(client,command,options);assert.equal(url===expected,true,'actual SDK URL unchanged');const response=await transport.fixtureR2PresignedPut(url,{method:'PUT',body:new Blob([Buffer.from('x')])});assert.equal(response.status,200);console.log(JSON.stringify({actualSdk:true,actualSignerUrlUnchanged:true,registeredPartHttpStatus:response.status}));}finally{client.destroy();}
"""
            result=json.loads(subprocess.check_output([node,'--input-type=module','-e',js,wrapper.as_uri(),Path(state['controlled_r2_transport']['presigner_wrapper']).as_uri(),Path(state['controlled_r2_transport']['actual_presigner_entry']).as_uri(),(folder/'fixture-r2-transport.mjs').as_uri()],cwd=web,env=runtime_env,text=True));self.assertEqual(result,{'actualSdk':True,'actualSignerUrlUnchanged':True,'registeredPartHttpStatus':200})

if __name__=='__main__':unittest.main()
