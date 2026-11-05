#!/usr/bin/env python3
"""Exact owned-process stop and zero-workspace session proof; no fixture writes."""
import argparse
import hashlib
import json
import os
import re
from pathlib import Path
import subprocess
import tempfile
import time
import urllib.parse
import control

HELPERS = ['.cursor/skills/verify-slowlane/scripts/' + name for name in
           ('identity-session-lifecycle.py', 'identity-session-bootstrap.mjs', 'control.py')]

def digest(data):
    return hashlib.sha256(data).hexdigest()


def private_write(path, value, exclusive=False):
    # Exclusive claims protect durable stop/proof evidence; later updates publish
    # atomically and fsync both bytes and parent directory.
    temporary = path if exclusive else path.with_name(path.name + '.atomic-tmp')
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as output:
        json.dump(value, output, indent=2)
        output.write('\n')
        output.flush()
        os.fsync(output.fileno())
    if not exclusive:
        os.replace(temporary, path)
    directory = os.open(path.parent, os.O_RDONLY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)


def read_state(manifest):
    state = json.loads(manifest.read_text())
    assert not state.get('cleaned')
    assert os.environ.get('IDENTITY_SESSION_EXPECTED_REVISION') == state['revision'], 'Unexpected source revision'
    assert subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=control.ROOT, text=True).strip() == state['revision'], 'Executing checkout revision changed'
    assert not state.get('live_relay') and not state.get('producer_fixtures') and not state.get('brand_refresh', {}).get('enabled'), 'Provider fixtures are forbidden'
    assert state.get('webpack_disk_cache') is False
    scratch = Path(state['scratch'])
    assert scratch.is_absolute() and scratch.parent.resolve() == Path(tempfile.gettempdir()).resolve() and scratch.name.startswith('slowlane-verify-') and not scratch.is_symlink()
    target = scratch / 'repo' / HELPERS[0]
    assert target.is_file() and not target.is_symlink() and target.resolve().is_relative_to((scratch / 'repo').resolve())
    parsed = urllib.parse.urlparse(state['database'])
    assert parsed.hostname == '127.0.0.1' and parsed.path == '/slowlane_verify' and not parsed.password
    assert urllib.parse.urlparse(state['url']).hostname == '127.0.0.1'
    return state


def tracked_hashes(state):
    repo = Path(state['scratch']) / 'repo'
    files = subprocess.check_output(['git', 'ls-files', '-z'], cwd=control.ROOT).decode().split('\0')
    return {name: digest((repo / name).read_bytes()) for name in files if name and (repo / name).is_file() and not name.startswith(('apps/web/public/', 'vods_to_process/'))}


def source_check(state, saved, composition=None):
    assert tracked_hashes(state) == saved['initialHashes'], 'Copied source changed'
    for name in HELPERS:
        assert name in saved['initialHashes'], 'Helper must be tracked and copied before launch'
        assert digest((control.ROOT / name).read_bytes()) == saved['initialHashes'][name], 'Executing helper differs from copied helper'


def pg_read(state, query):
    env = {key: value for key, value in os.environ.items() if key in {'PATH', 'HOME', 'TMPDIR', 'LANG', 'USER'}}
    env['PGOPTIONS'] = '-c default_transaction_read_only=on -c statement_timeout=10000'
    return subprocess.check_output([state['pgbin'] + '/psql', state['database'], '-XAt', '-v', 'ON_ERROR_STOP=1', '-c', query], text=True, timeout=15, env=env).strip()


def pg_attestation(state, stopped):
    facts = json.loads(pg_read(state, "SELECT json_build_object('dataDirectory',current_setting('data_directory'),'otherSessions',(SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()),'activeSessions',(SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND (state IS DISTINCT FROM 'idle' OR xact_start IS NOT NULL)))"))
    assert Path(facts['dataDirectory']).resolve() == (Path(state['scratch']) / 'pg').resolve(), 'Database is not the unchanged owned cluster'
    assert facts['otherSessions' if stopped else 'activeSessions'] == 0, 'Database sessions have not quiesced'
    return facts


def process_rows():
    output = subprocess.check_output(['ps', '-axo', 'pid=,ppid=,pgid='], text=True)
    return [dict(zip(('pid', 'ppid', 'pgid'), map(int, line.split()))) for line in output.splitlines() if line.strip()]


def no_listener(state):
    found = subprocess.run(['lsof', '-nP', f"-iTCP:{state['port']}", '-sTCP:LISTEN', '-t'], capture_output=True, text=True)
    assert found.returncode == 1 and not found.stdout.strip(), 'Owned port still has a listener'


def assert_stopped(state, stop):
    assert stop['status'] == 'stopped-attested' and stop['revision'] == state['revision']
    assert stop['pid'] == state['pid'] and stop['started'] == state['started']
    assert not control.stamp(state['pid']), 'Stopped Next identity is present or ambiguous'
    rows = process_rows()
    assert not any(row['pgid'] == state['pid'] for row in rows), 'Owned process group is still present'
    for member in stop['members']:
        assert not control.stamp(member['pid']), 'Previously owned child is present or PID reused; preserve state'
    no_listener(state)
    facts = pg_attestation(state, True)
    assert facts['dataDirectory'] == stop['postgres']['dataDirectory']
    return facts


def stop_server(manifest, state, label, saved, composition):
    source_check(state, saved, composition)
    control.doctor(manifest)
    assert control.stamp(state['pid']) == state['started'] and os.getpgid(state['pid']) == state['pid']
    pre = pg_attestation(state, False)  # Existing pre-stop idleness gate is mandatory.
    rows = process_rows()
    owned = {state['pid']}
    while True:
        added = {row['pid'] for row in rows if row['ppid'] in owned or row['pgid'] == state['pid']}
        if added.issubset(owned):
            break
        owned.update(added)
    members = [dict(row, started=control.stamp(row['pid'])) for row in rows if row['pid'] in owned]
    assert members and all(row['pgid'] == state['pid'] and row['started'] for row in members), 'Escaped or ambiguous owned child; refuse stop'
    stop_path = manifest.parent / 'session-stop.json'
    stop = {'status': 'stop-prepared', 'revision': state['revision'], 'pid': state['pid'], 'started': state['started'], 'members': members, 'preStopPostgres': pre, 'sourceManifestHash': digest(json.dumps(saved['initialHashes'], sort_keys=True).encode())}
    private_write(stop_path, stop, exclusive=True)
    control.stop_owned_process({'pid': state['pid'], 'started': state['started']})
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        if not any(row['pgid'] == state['pid'] for row in process_rows()) and all(not control.stamp(row['pid']) for row in members):
            break
        time.sleep(.1)
    stop.update(status='stopped-attested', postgres=pg_attestation(state, True))
    assert_stopped(state, stop)
    source_check(state, saved, composition)
    private_write(stop_path, stop)
    return stop


def zero_snapshot(state):
    # All relations are static or obtained from the owned schema catalog. Only
    # identity mapping/preferences and counts are read; no credential columns.
    required = ['identity_workspaces', 'identity_memberships', 'identity_workspace_preferences',
                'identity_member_preferences', 'identity_operations', 'identity_audit_events',
                'billing_pilot_grants', 'billing_pilot_actor_slots']
    tables = json.loads(pg_read(state, "SELECT coalesce(json_agg(DISTINCT table_name),'[]'::json) FROM information_schema.columns WHERE table_schema='public' AND table_name LIKE 'billing_pilot_%' AND column_name='workspace_id'"))
    counts = {}
    for table in sorted(set(required + tables)):
        assert table.replace('_', '').isalpha()
        counts[table] = int(pg_read(state, f'SELECT count(*) FROM "{table}"'))
    return {
        'actors': json.loads(pg_read(state, "SELECT coalesce(json_agg(t ORDER BY clerk_user_id),'[]'::json) FROM (SELECT id::text,clerk_user_id,email FROM users) t")),
        'preferences': json.loads(pg_read(state, "SELECT coalesce(json_agg(t ORDER BY user_id),'[]'::json) FROM (SELECT user_id::text,selected_workspace_id::text,version FROM identity_preferences) t")),
        'counts': counts,
    }


def validate_zero(database, actors):
    assert isinstance(actors, list) and len(actors) == 2
    assert len({a['userId'] for a in actors}) == len({a['actorId'] for a in actors}) == 2
    assert all(a['userId'] and a['actorId'] and a['email'].endswith('+clerk_test@example.com') for a in actors)
    assert len(database['actors']) == len(database['preferences']) == 2
    for actor in actors:
        assert [r for r in database['actors'] if r['clerk_user_id'] == actor['userId']] == [
            {'id': actor['actorId'], 'clerk_user_id': actor['userId'], 'email': actor['email'].lower()}]
        prefs = [p for p in database['preferences'] if p['user_id'] == actor['actorId']]
        assert len(prefs) == 1 and prefs[0]['selected_workspace_id'] is None and prefs[0]['version'] >= 1
    required = {'identity_workspaces', 'identity_memberships', 'identity_workspace_preferences',
                'identity_member_preferences', 'identity_operations', 'identity_audit_events',
                'billing_pilot_grants', 'billing_pilot_actor_slots'}
    assert required.issubset(database['counts'])
    assert all(type(n) is int and n == 0 for n in database['counts'].values())


def validate_protect(entry, proof):
    config = proof['protectConfiguration']
    assert config['protocol'] == 'owned-clerk-protect-v1'
    assert re.fullmatch(r'https://[a-z0-9.-]+\.clerk\.accounts\.dev', config['frontendOrigin'])
    assert re.fullmatch(r'[a-f0-9]{64}', config['publishableKeySha256'])
    instance = config['instanceId']
    assert re.fullmatch(r'ins_[A-Za-z0-9]+', instance)
    assert config['loader'] == {'target': 'head', 'type': 'script', 'attributes': {
        'src': 'https://cdn.protect.clerk.com/' + instance + '/c/{cid}/bootstrap.js?v={sdkver}', 'type': 'module'}}
    binding = entry['protect']
    assert binding['protocol'] == 'owned-clerk-protect-report-v1'
    assert binding['scheme'] == 'https:' and binding['port'] == ''
    assert all(binding[k] is False for k in ('hasCredentials', 'hasQuery', 'hasFragment'))
    cid = binding['cid']
    assert re.fullmatch(r'1-[a-z2-7]{26}-[a-z2-7]{26}', cid)
    assert entry['endpointCategory'] == 'owned-clerk-protect-report'
    assert entry['origin'] == 'external-auth' and entry['path'] == 'auth-request'
    assert entry['foreignOriginMatched'] is False and entry['method'] == 'POST'
    assert entry['externalOrigin'] == 'https://' + cid + '-p.client.protect.clerk.com'
    assert entry['externalPathSha256'] == digest(('/' + instance + '/c/' + cid + '/probe').encode())
    assert entry['state'] == 'settled' and type(entry['status']) is int and 200 <= entry['status'] < 300
    assert entry['transport'] == 'finished'
    loaders = proof['protectLoaders']
    assert isinstance(loaders, list) and 1 <= len(loaders) <= 64
    matches = [l for l in loaders if l['surface'] == entry['surface'] and l['cid'] == cid]
    assert matches
    for loader in matches:
        assert re.fullmatch(r'\d+\.\d+\.\d+', loader['sdkVersion'])
        assert loader['externalOrigin'] == 'https://cdn.protect.clerk.com'
        assert loader['externalPathSha256'] == digest(('/' + instance + '/c/' + cid + '/bootstrap.js').encode())
        assert loader['status'] == 200 and loader['transport'] == 'finished'


CACHE_ACTION_SOURCE_HASH = '0024a67c69cafa514a031efb6d02a84f943ad430820ccc67c2c7201c72d8665b'
CACHE_ACTION_WORKER = 'app/sign-in/[[...sign-in]]/page'


def cache_action_projection(manifest, action_id, source, source_hash, manifest_hash):
    assert isinstance(action_id, str) and re.fullmatch('[a-f0-9]{42}', action_id)
    assert source_hash == CACHE_ACTION_SOURCE_HASH
    assert re.fullmatch('[a-f0-9]{64}', manifest_hash)
    matches = [(key, value) for key, value in manifest.get('node', {}).items() if value.get('exportedName') == 'invalidateCacheAction']
    assert len(matches) == 1 and matches[0][0] == action_id
    assert matches[0][1]['filename'] == source
    assert CACHE_ACTION_WORKER in matches[0][1]['workers']
    assert action_id not in manifest.get('edge', {})
    assert not any(item.get('exportedName') == 'invalidateCacheAction' for item in manifest.get('edge', {}).values())
    return {'protocol': 'owned-clerk-cache-invalidation-v1', 'actionId': action_id,
            'source': source, 'sourceHash': source_hash, 'manifestHash': manifest_hash,
            'exportedName': 'invalidateCacheAction', 'worker': CACHE_ACTION_WORKER}


def read_cache_action_binding(state, action_id):
    web = Path(state['scratch']) / 'repo/apps/web'
    source = (web / 'node_modules/@clerk/nextjs/dist/esm/app-router/server-actions.js').resolve(strict=True)
    def limited(path, limit):
        with path.open('rb') as handle:
            value = handle.read(limit + 1)
        assert 0 < len(value) <= limit
        return value
    source_bytes = limited(source, 16384)
    manifest_bytes = limited(web / '.next/dev/server/server-reference-manifest.json', 1048576)
    manifest = json.loads(manifest_bytes)
    for item in manifest.get('node', {}).values():
        if item.get('exportedName') == 'invalidateCacheAction':
            item['filename'] = str((web / item['filename']).resolve(strict=True))
    return cache_action_projection(manifest, action_id, str(source), digest(source_bytes), digest(manifest_bytes))


def validate_cache_action(entry, state):
    assert entry['origin'] == state['url'] and entry['path'] == '/sign-in' and entry['method'] == 'POST'
    assert entry['endpointCategory'] == 'owned-clerk-cache-invalidation'
    assert entry['accept'] == entry['responseType'] == 'text/x-component'
    assert entry['state'] == 'settled' and entry['transport'] == 'finished'
    assert type(entry['status']) is int and 200 <= entry['status'] < 300
    assert entry['cacheAction'] == read_cache_action_binding(state, entry['actionId'])


def validate_proof(proof, state):
    assert proof['status'] == 'verified-while-stopped' and proof['revision'] == state['revision']
    assert proof['freeze'] == {'pages': 2, 'contexts': 2, 'page': 'about:blank', 'dedicatedWorkers': 0, 'serviceWorkers': 0}
    surfaces = proof['surfaceObserver']
    assert surfaces['protocol'] == 'owned-dedicated-workers-v1'
    assert surfaces['startedBeforeNavigation'] is True and surfaces['discoveryHealthy'] is True
    counts = ('observerLosses', 'unsupportedTargetsSeen', 'workersSeen', 'workersClosed', 'dedicatedTargetsSeen', 'dedicatedTargetsClosed', 'livePageWorkers', 'liveServiceWorkers', 'liveDedicatedTargets', 'liveSharedServiceTargets', 'liveIframeTargets')
    assert all(type(surfaces[k]) is int and surfaces[k] >= 0 for k in counts)
    assert surfaces['observerLosses'] == surfaces['unsupportedTargetsSeen'] == 0
    assert surfaces['workersSeen'] == surfaces['workersClosed'] == surfaces['dedicatedTargetsSeen'] == surfaces['dedicatedTargetsClosed']
    assert 0 <= surfaces['workersSeen'] <= 256
    assert all(surfaces[k] == 0 for k in ('livePageWorkers', 'liveServiceWorkers', 'liveDedicatedTargets', 'liveSharedServiceTargets', 'liveIframeTargets'))
    assert surfaces['inventoryMatch'] is True
    for entry in proof['requests']:
        assert entry['surface'] in ('signup-A', 'second-B')
        bootstrap = entry['origin'] == state['url'] and entry['method'] == 'POST' and entry['path'] == '/api/identity/bootstrap' and entry['validEmptyBody'] is True
        local_auth = entry['origin'] == state['url'] and entry['method'] == 'POST' and entry['path'] in ('/sign-in/client-trust', '/__clerk/v1/client')
        external_auth = entry['origin'] == 'external-auth' and entry['path'] == 'auth-request' and entry['foreignOriginMatched'] is True
        protect = entry.get('protect') is not None
        if protect:
            validate_protect(entry, proof)
        cache_action = entry.get('cacheAction') is not None
        if cache_action:
            validate_cache_action(entry, state)
        assert bootstrap or local_auth or external_auth or protect or cache_action
        if entry['state'] == 'settled':
            assert type(entry['status']) is int and 200 <= entry['status'] < 500
            assert entry['transport'] == 'finished' or (bootstrap and entry['status'] == 200)
        else:
            assert bootstrap and entry['state'] == 'unobserved' and entry['status'] is None
            assert entry['transport'] in ('awaiting-finish', 'document-cancellation')
    assert any(e['origin'] == state['url'] and e['path'] == '/api/identity/bootstrap' and e['status'] == 200 and e['state'] == 'settled' for e in proof['requests'])
    assert proof['authEffects'] and all(e['state'] == 'known' for e in proof['authEffects'])
    validate_zero(proof['database'], proof['actors'])


def verify(manifest, state, saved):
    source_check(state, saved)
    stop_path = manifest.parent / 'session-stop.json'
    stop = json.loads(stop_path.read_text())
    assert_stopped(state, stop)
    proof_path = manifest.parent / 'session-state.json'
    proof = json.loads(proof_path.read_text())
    validate_proof(proof, state)
    config_path = manifest.parent / 'protect-configuration.json'
    assert config_path.stat().st_mode & 0o777 == 0o600
    assert proof['protectConfiguration'] == json.loads(config_path.read_text())
    fixture_path = Path(state['scratch']) / 'clerk-fixtures.json'
    if fixture_path.exists():
        fixtures = json.loads(fixture_path.read_text())
        assert [{key: a[key] for key in ('userId', 'actorId', 'email')} for a in fixtures['actors']] == proof['actors']
        for actor in fixtures['actors']:
            assert actor['sessions']
            if actor['organizationId']:
                assert actor['organizationOwnerId'] == actor['userId']
                if actor['purpose'] == 'signup-A':
                    assert actor.get('organizationTaskObserved') is True
            else:
                assert actor['purpose'] == 'signup-A' and actor['organizationOwnerId'] is None
                assert not any(e['actor'] == actor['purpose'] and e['kind'] == 'create-owned-organization' for e in fixtures['authEffects'])
        assert all(e['state'] == 'known' for e in fixtures['authEffects'])
    else:
        assert saved.get('verifiedProofHash') == digest(proof_path.read_bytes()), 'Missing previously verified fixture ownership'
    assert proof['stopSha256'] == digest(stop_path.read_bytes())
    actual = zero_snapshot(state)
    validate_zero(actual, proof['actors'])
    assert actual == proof['database'], 'Stopped exact state changed'
    assert_stopped(state, stop)
    source_check(state, saved)
    return digest(proof_path.read_bytes())


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('phase', choices=['init', 'stop', 'verify', 'cleanup'])
    parser.add_argument('manifest', type=Path)
    args = parser.parse_args()
    assert args.manifest.is_absolute()
    state = read_state(args.manifest)
    evidence = args.manifest.parent / 'session-lifecycle.json'
    fixtures = Path(state['scratch']) / 'clerk-fixtures.json'
    if args.phase == 'init':
        assert not evidence.exists() and not fixtures.exists()
        control.doctor(args.manifest)
        pg_attestation(state, False)
        initial = zero_snapshot(state)
        assert initial['actors'] == initial['preferences'] == [] and all(n == 0 for n in initial['counts'].values())
        saved = {'status': 'ready', 'revision': state['revision'], 'initialHashes': tracked_hashes(state)}
        source_check(state, saved)
        private_write(evidence, saved, exclusive=True)
        return
    saved = json.loads(evidence.read_text())
    assert saved['revision'] == state['revision']
    if args.phase == 'stop':
        assert saved['status'] == 'ready'
        stop_server(args.manifest, state, 'final', saved, None)
        saved['status'] = 'stopped'
        private_write(evidence, saved)
        return
    assert saved['status'] == 'stopped'
    proof_hash = verify(args.manifest, state, saved)
    if args.phase == 'verify':
        saved['verifiedProofHash'] = proof_hash
        private_write(evidence, saved)
        return
    if args.phase == 'cleanup':
        assert saved.get('verifiedProofHash') == proof_hash
        assert not fixtures.exists(), 'Exact Clerk cleanup must precede local teardown'
        private_write(args.manifest.parent / 'session-stopped-cleanup-attestation.json',
                      {'status': 'stopped-state-attested', 'revision': state['revision'], 'proofSha256': proof_hash}, exclusive=True)
        control.cleanup(args.manifest)


if __name__ == '__main__':
    main()
