"""Optional isolated fixture wiring only; no application/approval authority."""
import hashlib
import json
import re
from pathlib import Path
import subprocess
from urllib.parse import urlparse, unquote

QUALIFICATION = 'CONTROLLED_FIXTURE_ONLY_NOT_REAL_META_LOGIN_APP_REVIEW_BUSINESS_VERIFICATION_OR_OPERATOR_APPROVAL'
PG_QUERY = "SELECT json_build_object('name',current_database(),'oid',(SELECT oid::text FROM pg_database WHERE datname=current_database()),'role',current_user,'address',host(inet_server_addr()),'port',inet_server_port(),'version',current_setting('server_version_num'),'directory',current_setting('data_directory'),'migrations',(SELECT count(*) FROM drizzle.__drizzle_migrations),'history',(SELECT json_agg(json_build_array(id,created_at,hash) ORDER BY id) FROM drizzle.__drizzle_migrations));"
HELPERS = ('controlled-meta.mjs', 'fixture-r2-state.mjs', 'fixture-r2-transport.mjs', 'fixture-r2-presigner.mjs', 'fixture-r2-network-guard.mjs', 'fixture-r2-browser.mjs', 'controlled-instagram-attestation.mjs', 'controlled-instagram-network.mjs', 'controlled-instagram-preload.mjs', 'controlled-instagram-browser-args.mjs')

# Reviewed through 0065_creative_deletion_join_planning. Keep both gates in sync.
MIGRATIONS = 52
JOURNAL_SHA256 = '722602089ed54dadf056447eb57c3b4fa9a321c66ba4ba4efd5f7e6f7ad19f3b'
HISTORY_SHA256 = '3a65317293fc4c627b548c2ffa06ab38dee4918db4ac4466d7ccb152a3d14273'


def reviewed_history(web):
    folder = web / 'drizzle'
    journal = (folder / 'meta/_journal.json').read_bytes()
    if hashlib.sha256(journal).hexdigest() != JOURNAL_SHA256:
        raise RuntimeError('Controlled Instagram requires the reviewed 52-entry journal')
    rows = []
    digest = hashlib.sha256()
    for entry in json.loads(journal)['entries']:
        sql = (folder / (entry['tag'] + '.sql')).read_bytes()
        sha = hashlib.sha256(sql).hexdigest()
        digest.update(f"{entry['when']}:{sha}\n".encode())
        rows.append([entry['idx'] + 1, entry['when'], sha])
    if digest.hexdigest() != HISTORY_SHA256:
        raise RuntimeError('Controlled Instagram migration SQL mismatch')
    return rows


def validate_controlled_instagram_opt_in(environ):
    if environ.get('VERIFY_POPULATED_PRODUCERS') != '1':
        raise RuntimeError('Controlled Instagram requires the explicit populated-producer opt-in')
    if environ.get('VERIFY_LIVE_RELAY') == '1' or environ.get('VERIFY_BRAND_REFRESH') == '1':
        raise RuntimeError('Controlled Instagram permits neither live Relay nor a started Brand worker')


def controlled_fixture_environment():
    fields = ('appReviewEvidenceSha256', 'businessVerificationEvidenceSha256', 'allowedDiscoveryUseEvidenceSha256', 'minimalAccountingRetentionEvidenceSha256', 'applicableAgreementsEvidenceSha256', 'licensingRetentionBackupPolicySha256', 'graphContractSha256')
    manifest = {'protocol': 'instagram_reviewed_use_v1', 'product': 'instagram_facebook_login_page_linked', 'appId': '123456', 'graphVersion': 'v27.0', 'reviewedAt': '2026-11-16T00:00:00.000Z'}
    manifest.update({field: hashlib.sha256(('verify-slowlane-controlled-fixture-only:' + field).encode()).hexdigest() for field in fields})
    return {'META_APP_ID': '123456', 'META_APP_SECRET': 'slowlane-browser-controlled-meta-secret', 'META_GRAPH_VERSION': 'v27.0', 'PUBLISHING_INSTAGRAM_REVIEWED_USE_JSON': json.dumps(manifest, separators=(',', ':'))}


def prepare_controlled_instagram(repo, scratch, web, node, state, path, env, actual_sdk, wrapper):
    """Generate owned aliases; install NO Meta preload before migration."""
    repo, scratch, web, path = (Path(p).resolve() for p in (repo, scratch, web, path))
    assert web == scratch / 'repo/apps/web' and repo == scratch / 'repo'
    assert state['producer_fixtures'] is True and state['live_relay'] is False
    assert not state.get('brand_refresh', {}).get('enabled')
    reviewed_history(web)  # Refuse unreviewed SQL before the migrator runs.
    folder = repo / '.cursor/skills/verify-slowlane/scripts/instagram'
    pins = {}
    for name in HELPERS:
        file = folder / name
        if not file.is_file():
            raise RuntimeError('Controlled Instagram helper is not tracked into the owned copy: ' + name)
        pins[name] = hashlib.sha256(file.read_bytes()).hexdigest()
    fixture = controlled_fixture_environment()
    env.update(fixture)
    # Optional IG setup must not accidentally offer a synthetic YouTube path.
    for name in ('GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET'):
        env.pop(name, None)
        state['synthetic_producer_environment'].pop(name, None)
    state['synthetic_producer_environment'].update(fixture)
    actual_presigner = subprocess.check_output([node, '-e', "console.log(require.resolve('@aws-sdk/s3-request-presigner'))"], cwd=web, text=True).strip()
    transport, presigner = folder / 'fixture-r2-transport.mjs', folder / 'fixture-r2-presigner.mjs'
    wrapper = Path(wrapper)
    wrapper.write_text('import { S3Client as ActualS3Client } from '+json.dumps(actual_sdk)+';\nexport * from '+json.dumps(actual_sdk)+';\nimport { fixtureR2Transport } from '+json.dumps(str(transport))+';\nexport class S3Client extends ActualS3Client { constructor(config) { super({...config, requestHandler: fixtureR2Transport(config)}); } }\n')
    signed_wrapper = scratch / 'fixture-s3-presigner.mjs'
    signed_wrapper.write_text('import { getSignedUrl as actualGetSignedUrl } from '+json.dumps(actual_presigner)+';\nexport * from '+json.dumps(actual_presigner)+';\nimport { UploadPartCommand } from '+json.dumps(actual_sdk)+';\nimport { fixtureR2GetSignedUrl } from '+json.dumps(str(presigner))+';\nexport const getSignedUrl = fixtureR2GetSignedUrl(actualGetSignedUrl, UploadPartCommand);\n')
    state['controlled_r2_transport'].update(wrapper_sha256=hashlib.sha256(wrapper.read_bytes()).hexdigest(), actual_presigner_entry=actual_presigner, actual_presigner_entry_sha256=hashlib.sha256(Path(actual_presigner).read_bytes()).hexdigest(), presigner_wrapper=str(signed_wrapper), presigner_wrapper_sha256=hashlib.sha256(signed_wrapper.read_bytes()).hexdigest(), browser_module=str(folder / 'fixture-r2-browser.mjs'), dynamic_committed_object_manifest=True)
    state['controlled_meta_transport'] = {'enabled': True, 'forbids_publication': True, 'ready_after_migration': False, 'qualification': QUALIFICATION, 'worker_started': False, 'content_fetch_endpoint_approved': False, 'owned_web_root': str(web), 'run_manifest': str(path), 'helper_directory': str(folder), 'helper_sha256': pins, 'browser_args_module': str(folder / 'controlled-instagram-browser-args.mjs')}
    return 'if (context.isServer) result.resolve.alias["@aws-sdk/s3-request-presigner$"] = '+json.dumps(str(signed_wrapper))+'; '


def activate_controlled_instagram_after_migration(state, path, web, env):
    """Read-only real identity check after the actual complete migrator."""
    path, web = Path(path).resolve(), Path(web).resolve()
    if state['migrations'] != MIGRATIONS:
        raise RuntimeError('Controlled Instagram requires 52 migrations')
    expected = reviewed_history(web)
    parsed = urlparse(state['database'])
    if parsed.scheme not in ('postgres', 'postgresql') or parsed.hostname != '127.0.0.1' or parsed.password or parsed.query or parsed.fragment:
        raise RuntimeError('Owned loopback database required')
    psql = str(Path(state['pgbin']).resolve() / 'psql')
    actual = json.loads(subprocess.check_output([psql, '-X', state['database'], '-v', 'ON_ERROR_STOP=1', '-Atc', PG_QUERY], cwd=web, env=env, text=True, timeout=10).strip())
    if (
        actual['name'] != parsed.path.lstrip('/')
        or actual['role'] != unquote(parsed.username or '')
        or actual['address'] != '127.0.0.1'
        or actual['port'] != parsed.port
        or not str(actual['oid']).isdigit()
        or not re.fullmatch(r'17[0-9]{4}', str(actual['version']))
        or Path(actual['directory']).resolve() != (Path(state['scratch']) / 'pg').resolve()
        or actual['migrations'] != MIGRATIONS
        or actual.get('history') != expected
    ):
        raise RuntimeError('Owned controlled Instagram PostgreSQL identity mismatch')
    meta = state['controlled_meta_transport']
    meta.update(ready_after_migration=True, postgres_identity={key: actual[key] for key in ('name', 'oid', 'role', 'address', 'port', 'version', 'directory')}, migrations=MIGRATIONS, actual_psql=psql, query_sha256=hashlib.sha256(PG_QUERY.encode()).hexdigest())
    env['VERIFY_CONTROLLED_INSTAGRAM'] = '1'
    env['VERIFY_CONTROLLED_INSTAGRAM_MANIFEST'] = str(path)
    # New Node processes load the matching R2 guard FIRST from this preload.
    # The original producer path/pre-migration NODE_OPTIONS remains unchanged.
    env['NODE_OPTIONS'] = '--import='+(Path(meta['helper_directory']) / 'controlled-instagram-preload.mjs').as_uri()
