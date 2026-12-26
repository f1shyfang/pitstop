#!/usr/bin/env python3
"""Isolated local Slowlane lifecycle. Evidence is never removed by cleanup."""
import argparse
import hashlib
import json
import os
import secrets
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

from listener_owners import listener_owners
from process_stamp import linux_process_stamp

ROOT = Path(__file__).resolve().parents[4]

def run(args, **kwargs):
    return subprocess.run([str(x) for x in args], check=True, **kwargs)

def port():
    with socket.socket() as s:
        s.bind(('127.0.0.1', 0))
        return s.getsockname()[1]

def stamp(pid):
    if sys.platform.startswith('linux'):
        try:
            return linux_process_stamp(Path(f'/proc/{int(pid)}/stat').read_text(), Path('/proc/sys/kernel/random/boot_id').read_text())
        except FileNotFoundError:
            return ''
    result = subprocess.run(['ps', '-p', str(pid), '-o', 'lstart='], capture_output=True, text=True)
    return result.stdout.strip()

def save(path, state):
    path.write_text(json.dumps(state, indent=2) + '\n')

def cleanup(path):
    state = json.loads(path.read_text())
    # Stop local jobs even when fixture cleanup must be recovered separately.
    scheduler = state.get('brand_refresh', {}).get('scheduler')
    if scheduler:
        stop_owned_process(scheduler)
    scratch = Path(state['scratch'])
    if (scratch / 'clerk-fixtures.json').exists():
        raise RuntimeError('Pending Clerk fixtures: run authenticated.mjs with --cleanup-auth before local cleanup')
    pid = state.get('pid')
    if pid and stamp(pid) == state.get('started') and stamp(pid):
        try:
            os.killpg(pid, signal.SIGTERM)
        except (ProcessLookupError, PermissionError):
            if subprocess.run(['kill', '-0', str(pid)], capture_output=True).returncode == 0:
                os.kill(pid, signal.SIGTERM)
        for _ in range(50):
            if not stamp(pid):
                break
            time.sleep(.1)
        if stamp(pid):
            try:
                os.killpg(pid, signal.SIGKILL)
            except (ProcessLookupError, PermissionError):
                if subprocess.run(['kill', '-0', str(pid)], capture_output=True).returncode == 0:
                    os.kill(pid, signal.SIGKILL)
    if (scratch / 'pg' / 'postmaster.pid').exists():
        run([state['pgbin'] + '/pg_ctl', '-D', scratch / 'pg', '-m', 'fast', '-w', 'stop'], stdout=subprocess.DEVNULL)
    if scratch.exists():
        shutil.rmtree(scratch)
    state['cleaned'] = True
    save(path, state)
    print(f'Cleaned owned instance; evidence retained: {path.parent}')

def stop_owned_process(owned):
    pid = owned.get('pid')
    if not pid or not owned.get('started') or stamp(pid) != owned['started']:
        return
    try:
        os.killpg(pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError):
        if subprocess.run(['kill', '-0', str(pid)], capture_output=True).returncode == 0:
            os.kill(pid, signal.SIGTERM)
    for _ in range(50):
        if not stamp(pid):
            return
        time.sleep(.1)
    if stamp(pid) == owned['started']:
        try:
            os.killpg(pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            if subprocess.run(['kill', '-0', str(pid)], capture_output=True).returncode == 0:
                os.kill(pid, signal.SIGKILL)

def doctor(path):
    state = json.loads(path.read_text())
    assert not state.get('cleaned'), 'Instance already cleaned'
    assert stamp(state['pid']) == state['started'], 'Owned Next process missing or replaced'
    refresh = state.get('brand_refresh', {})
    if refresh.get('enabled'):
        scheduler = refresh.get('scheduler') or {}
        assert scheduler.get('pid') and stamp(scheduler['pid']) == scheduler.get('started'), 'Owned local Brand scheduler missing or replaced'
        assert os.getpgid(scheduler['pid']) == scheduler['pid'], 'Brand scheduler process group is not owned by this run'
        assert refresh.get('schedule_mode') == 'isolated-local-periodic-runner', 'Unexpected Brand refresh mode'
    if sys.platform.startswith('linux'):
        listeners = subprocess.check_output(['ss', '-H', '-ltnp', 'sport', '=', f":{state['port']}"], text=True)
        owners = listener_owners(listeners)
    else:
        owners = subprocess.check_output(['lsof', '-nP', f"-iTCP:{state['port']}", '-sTCP:LISTEN', '-t'], text=True).split()
    assert owners and all(os.getpgid(int(pid)) == state['pid'] for pid in owners), 'Port is not owned by this run'
    with urllib.request.urlopen(state['url'], timeout=30) as response:
        assert response.status == 200
        assert b'Every good marketing campaign needs a pitstop' in response.read(), 'Wrong app or error page'
    sql = "select count(*) from drizzle.__drizzle_migrations; select count(*) from identity_workspaces;"
    result = subprocess.check_output([state['pgbin'] + '/psql', state['database'], '-Atc', sql], text=True).strip().splitlines()
    assert int(result[0]) == state['migrations'], 'Migrations incomplete'
    result = {'status': 'ready-public', 'url': state['url'], 'pid': state['pid'], 'revision': state['revision'], 'node': state['node_version'], 'migrations': int(result[0]), 'workspace_count': int(result[1]), 'authenticated': False, 'brand_refresh': {'enabled': bool(refresh.get('enabled')), 'schedule_mode': refresh.get('schedule_mode')}}
    save(path.parent / 'doctor.json', result)
    print(json.dumps(result))

def launch(path):
    assert not path.exists(), 'Use a fresh evidence directory for each run'
    verify_controlled_instagram = os.environ.get('VERIFY_CONTROLLED_INSTAGRAM') == '1'
    if verify_controlled_instagram:
        from controlled_instagram import validate_controlled_instagram_opt_in
        validate_controlled_instagram_opt_in(os.environ)
    if os.environ.get('VERIFY_PUBLISHING_RESCHEDULE') == '1':
        if os.environ.get('VERIFY_POPULATED_PRODUCERS') != '1' or any(
            os.environ.get(flag) == '1' for flag in (
                'VERIFY_CONTROLLED_INSTAGRAM', 'VERIFY_LIVE_RELAY', 'VERIFY_BRAND_REFRESH',
                'VERIFY_MULTI_MEMBER', 'VERIFY_PERFORMANCE_JOBS',
            )
        ):
            raise ValueError('Rescheduling requires a separate populated YouTube instance')
    if os.environ.get('VERIFY_PERFORMANCE_JOBS') == '1':
        if any(os.environ.get(flag) == '1' for flag in (
            'VERIFY_BRAND_REFRESH', 'VERIFY_POPULATED_PRODUCERS', 'VERIFY_LIVE_RELAY',
            'VERIFY_CONTROLLED_INSTAGRAM', 'VERIFY_MULTI_MEMBER',
        )):
            raise ValueError('Use a separate instance for the Performance worker check')
    path.parent.mkdir(parents=True, exist_ok=True)
    scratch = Path(tempfile.mkdtemp(prefix='slowlane-verify-'))
    pgbin = os.environ.get('VERIFY_PGBIN', '/opt/homebrew/opt/postgresql@17/bin')
    node = shutil.which(os.environ.get('VERIFY_NODE', 'node'))
    assert node, 'Node not found'
    verify_brand_refresh = os.environ.get('VERIFY_BRAND_REFRESH') == '1'
    verify_multi_member = os.environ.get('VERIFY_MULTI_MEMBER') == '1'
    state = {'scratch': str(scratch), 'pgbin': pgbin, 'revision': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip(), 'node_version': subprocess.check_output([node, '--version'], text=True).strip(), 'brand_refresh': {'enabled': verify_brand_refresh, 'schedule_mode': 'isolated-local-periodic-runner' if verify_brand_refresh else None}}
    save(path, state)
    try:
        # Copy current tracked bytes, including uncommitted tracked edits. No .env or .next.
        files = subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT).decode().split('\0')
        for name in filter(None, files):
            if name.startswith(('apps/web/public/', 'vods_to_process/')):
                continue
            source = ROOT / name
            if not source.is_file() or any(p in {'.env', '.env.local', 'node_modules', '.next'} for p in Path(name).parts):
                continue
            target = scratch / 'repo' / name
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
        repo = scratch / 'repo'
        scheduler_target = repo / '.cursor/skills/verify-slowlane/scripts/brand-refresh-scheduler.mjs'
        if verify_brand_refresh and not scheduler_target.is_file():
            raise RuntimeError('Brand scheduler helper is not tracked into the disposable checkout')
        for relative in ('node_modules', 'apps/web/node_modules', 'apps/web/public'):
            (repo / relative).symlink_to(ROOT / relative, target_is_directory=True)
        # Load only Clerk configuration. Never copy DB URLs, model keys, or provider credentials.
        env = {k: v for k, v in os.environ.items() if k in {'PATH', 'HOME', 'TMPDIR', 'LANG', 'USER'}}
        clerk_keys = ['NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'CLERK_SECRET_KEY', 'NEXT_PUBLIC_CLERK_SIGN_IN_URL', 'NEXT_PUBLIC_CLERK_SIGN_UP_URL', 'NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL', 'NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL']
        if os.environ.get('VERIFY_LIVE_RELAY') == '1':
            clerk_keys += ['OPENAI_API_KEY', 'CHAT_MODEL']
        js = 'try {process.loadEnvFile(process.argv[1])} catch(e) {if(e.code!=="ENOENT")throw e}; console.log(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k])=>'+json.dumps(clerk_keys)+'.includes(k)))))'
        env.update(json.loads(subprocess.check_output([node, '-e', js, str(ROOT / 'apps/web/.env.local')], text=True)))
        assert env.get('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY') and env.get('CLERK_SECRET_KEY'), 'Configure Clerk in apps/web/.env.local or the calling environment'
        pgport, webport = port(), port()
        while webport == pgport:
            webport = port()
        database = f'postgres://{os.environ["USER"]}@127.0.0.1:{pgport}/slowlane_verify'
        state.update(database=database, port=webport, url=f'http://127.0.0.1:{webport}', live_relay=bool(env.get('OPENAI_API_KEY')), producer_fixtures=os.environ.get('VERIFY_POPULATED_PRODUCERS') == '1')
        if verify_controlled_instagram:
            # Production OAuth permits plain HTTP only for literal localhost.
            # Keep the actual listener/DB on127.0.0.1 and reject nonlocal DNS.
            addresses = {entry[4][0] for entry in socket.getaddrinfo('localhost', webport, type=socket.SOCK_STREAM)}
            if not addresses or '127.0.0.1' not in addresses or not addresses <= {'127.0.0.1', '::1'}:
                raise RuntimeError('Controlled Instagram requires localhost to resolve only to the owned loopback listener')
            state['url'] = f'http://localhost:{webport}'
        save(path, state)
        with (path.parent / 'database.log').open('w') as log:
            run([pgbin + '/initdb', '-D', scratch / 'pg', '-A', 'trust', '--no-locale', '-E', 'UTF8'], stdout=log, stderr=log)
        run([pgbin + '/pg_ctl', '-D', scratch / 'pg', '-l', path.parent / 'postgres.log', '-o', f'-h 127.0.0.1 -p {pgport} -k {scratch}', '-w', 'start'], stdout=subprocess.DEVNULL)
        run([pgbin + '/createdb', '-h', '127.0.0.1', '-p', pgport, 'slowlane_verify'])
        env.update(DATABASE_URL=database, DATABASE_URL_UNPOOLED=database, APP_ORIGIN=state['url'], CLERK_DISABLE_AUTO_PROXY='true', DATASETS_ENABLED='false', INVITATION_DELIVERY='disabled', DATASET_MAX_AI_CALLS='0', NEXT_TELEMETRY_DISABLED='1')
        state['multi_member_verification'] = verify_multi_member
        if verify_multi_member:
            invitation_key = secrets.token_urlsafe(48)
            invitation_key_path = scratch / 'invitation-signing-key.txt'
            invitation_key_path.write_text(invitation_key)
            invitation_key_path.chmod(0o600)
            env.update(INVITATION_SIGNING_KEYS=json.dumps({'verify': invitation_key}), INVITATION_ACTIVE_KEY_ID='verify')
        if os.environ.get('VERIFY_PERFORMANCE_JOBS') == '1':
            job_token = secrets.token_urlsafe(48)
            token_path = scratch / 'performance-job-token'
            token_path.touch(mode=0o600, exist_ok=False)
            token_path.write_text(job_token)
            env.update(INTERNAL_JOB_TOKEN=job_token, INTERNAL_JOB_SCOPES='performance.jobs.run')
            state['performance_jobs'] = True
        if verify_brand_refresh:
            refresh_token = secrets.token_urlsafe(48)
            env.update(INTERNAL_JOB_TOKEN=refresh_token, INTERNAL_JOB_SCOPES='brand.jobs.run', BRAND_REFRESH_SCHEDULE_CONFIGURED='true')
        if state['producer_fixtures']:
            fixture_env = {
                'PUBLISHING_KEYRING_ACTIVE_ID': 'slowlane-verify-fixture-v1',
                'PUBLISHING_KEYRING_KEYS': '{"slowlane-verify-fixture-v1":"WlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlpaWlo="}',
                'GOOGLE_CLIENT_ID': 'slowlane-fixture-client-id',
                'GOOGLE_CLIENT_SECRET': 'slowlane-fixture-client-secret',
                'CREATIVE_MEDIA_STORAGE_PROVIDER': 'r2',
                'CREATIVE_MEDIA_R2_ACCOUNT_ID': '0' * 32,
                'CREATIVE_MEDIA_R2_BUCKET': 'slowlane-verify-fixture',
                'CREATIVE_MEDIA_R2_ACCESS_KEY_ID': 'slowlane-fixture-access',
                'CREATIVE_MEDIA_R2_SECRET_ACCESS_KEY': 'slowlane-fixture-secret',
                'CREATIVE_MEDIA_SESSION_SECRET': 'slowlane-fixture-session-secret-0123456789',
            }
            env.update(fixture_env)
            if os.environ.get('VERIFY_PUBLISHING_RESCHEDULE') == '1':
                env['PUBLISHING_RESCHEDULE_ENABLED'] = 'true'
                state['publishing_reschedule'] = True
            # Confirm's real private Pilot factory requires this purpose. No
            # runner/cron is started and the secret never enters evidence.
            publishing_token = refresh_token if verify_brand_refresh else secrets.token_urlsafe(48)
            publishing_token_path = scratch / 'publishing-factory-token.txt'
            publishing_token_path.write_text(publishing_token)
            publishing_token_path.chmod(0o600)
            env.update(INTERNAL_JOB_TOKEN=publishing_token, INTERNAL_JOB_SCOPES='publishing.jobs.run'+(',brand.jobs.run' if verify_brand_refresh else ''))
            state['publishing_factory_scope'] = {'purpose': 'publishing.jobs.run', 'worker_started': False, 'secret_persisted_in_evidence': False}
            state['synthetic_producer_environment'] = fixture_env
            save(path, state)
        web = repo / 'apps/web'
        # Verification scaffolding: avoid a multi-GB webpack disk cache on the disposable checkout.
        config_path = web / 'next.config.ts'
        config_source = config_path.read_text()
        marker = 'export default nextConfig;'
        assert marker in config_source, 'Review launcher cache scaffolding for the current Next config'
        alias_scaffold = ''
        if state['producer_fixtures']:
            actual_sdk = subprocess.check_output([node, '-e', "console.log(require.resolve('@aws-sdk/client-s3'))"], cwd=ROOT / 'apps/web', text=True).strip()
            wrapper = scratch / 'fixture-client-s3.mjs'
            transport = repo / '.cursor/skills/verify-slowlane/scripts/fixture-r2-transport.mjs'
            wrapper.write_text('import { S3Client as ActualS3Client } from '+json.dumps(actual_sdk)+';\nexport * from '+json.dumps(actual_sdk)+';\nimport { fixtureR2Transport } from '+json.dumps(str(transport))+';\nexport class S3Client extends ActualS3Client { constructor(config) { super({...config, requestHandler: fixtureR2Transport(config)}); } }\n')
            alias_scaffold = 'if (context.isServer) result.resolve.alias["@aws-sdk/client-s3$"] = '+json.dumps(str(wrapper))+'; '
            env['VERIFY_R2_OBJECTS_PATH'] = str(scratch / 'producer-r2-objects.json')
            env['NODE_OPTIONS'] = '--import='+str(repo / '.cursor/skills/verify-slowlane/scripts/fixture-r2-network-guard.mjs')
            state['controlled_r2_transport'] = {'enabled': True, 'wrapper': str(wrapper), 'object_manifest': env['VERIFY_R2_OBJECTS_PATH'], 'live_network_guard': True, 'actual_sdk_entry': actual_sdk, 'actual_sdk_entry_sha256': hashlib.sha256(Path(actual_sdk).read_bytes()).hexdigest(), 'wrapper_sha256': hashlib.sha256(wrapper.read_bytes()).hexdigest()}
            save(path, state)
        if verify_controlled_instagram:
            from controlled_instagram import prepare_controlled_instagram
            alias_scaffold += prepare_controlled_instagram(repo, scratch, web, node, state, path, env, actual_sdk, wrapper)
        scaffold = "const verificationWebpack = nextConfig.webpack;\nnextConfig.webpack = (config, context) => { const result = verificationWebpack ? verificationWebpack(config, context) : config; result.cache = false; "+alias_scaffold+"return result; };\n"
        if state['producer_fixtures']:
            # Next's default native externalization otherwise bypasses the
            # isolated SDK alias. Bundle this one package only in the owned copy.
            scaffold = "nextConfig.transpilePackages = [...new Set([...(nextConfig.transpilePackages ?? []), '@aws-sdk/client-s3'])];\n" + scaffold
        if verify_controlled_instagram:
            scaffold = "nextConfig.transpilePackages = [...new Set([...(nextConfig.transpilePackages ?? []), '@aws-sdk/s3-request-presigner'])];\n" + scaffold
        state['webpack_scaffold'] = scaffold
        config_path.write_text(config_source.replace(marker, scaffold + marker))
        state['webpack_disk_cache'] = False
        save(path, state)
        # Use the journal-aware production migrator without generating new migrations.
        migrate = "import postgres from 'postgres'; import {drizzle} from 'drizzle-orm/postgres-js'; import {migrate} from 'drizzle-orm/postgres-js/migrator'; const c=postgres(process.env.DATABASE_URL,{max:1}); try {await migrate(drizzle(c),{migrationsFolder:'drizzle'})} finally {await c.end()}"
        with (path.parent / 'migrate.log').open('w') as log:
            run([node, '--input-type=module', '-e', migrate], cwd=web, env=env, stdout=log, stderr=log)
        state['migrations'] = len(json.loads((web / 'drizzle/meta/_journal.json').read_text())['entries'])
        if verify_controlled_instagram:
            from controlled_instagram import activate_controlled_instagram_after_migration
            activate_controlled_instagram_after_migration(state, path, web, env)
            save(path, state)
        with (path.parent / 'next.log').open('w') as log:
            process = subprocess.Popen([node, str(ROOT / 'apps/web/node_modules/next/dist/bin/next'), 'dev', str(web), '--webpack', '--hostname', '127.0.0.1', '--port', str(webport)], cwd=web, env=env, stdout=log, stderr=log, start_new_session=True)
        state.update(pid=process.pid, started=stamp(process.pid))
        save(path, state)
        deadline = time.monotonic() + 300
        while time.monotonic() < deadline:
            if process.poll() is not None:
                raise RuntimeError('Next exited; inspect next.log')
            try:
                with urllib.request.urlopen(state['url'], timeout=5) as response:
                    ready = response.status == 200
            except (OSError, TimeoutError):
                ready = False
            if ready:
                if verify_brand_refresh:
                    scheduler_log = (path.parent / 'brand-refresh-scheduler.log').open('w')
                    try:
                        scheduler = subprocess.Popen(
                            [node, str(scheduler_target), str(repo / 'apps/web/scripts/brand-refresh-runner.mjs')],
                            cwd=repo,
                            env={**env, 'BRAND_REFRESH_RUNNER_URL': f"{state['url']}/api/internal/brand/refresh-jobs", 'INTERNAL_JOB_TOKEN': refresh_token},
                            stdout=scheduler_log,
                            stderr=subprocess.STDOUT,
                            start_new_session=True,
                        )
                    finally:
                        scheduler_log.close()
                    state['brand_refresh']['scheduler'] = {'pid': scheduler.pid, 'started': stamp(scheduler.pid)}
                    save(path, state)
                    time.sleep(.2)
                    if scheduler.poll() is not None:
                        raise RuntimeError('Owned Brand scheduler exited; inspect brand-refresh-scheduler.log')
                doctor(path)
                return
            time.sleep(1)
        raise RuntimeError('Next readiness timed out; inspect next.log')
    except BaseException:
        cleanup(path)
        raise

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=['launch', 'doctor', 'cleanup'])
    parser.add_argument('manifest', type=Path, help='Absolute path to retained evidence/run.json')
    args = parser.parse_args()
    assert args.manifest.is_absolute(), 'Manifest path must be absolute'
    {'launch': launch, 'doctor': doctor, 'cleanup': cleanup}[args.command](args.manifest)
