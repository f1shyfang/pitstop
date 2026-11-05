#!/usr/bin/env python3
"""Pinned historical fixture and strict stopped-state owner-proof lifecycle."""
import argparse
import difflib
import hashlib
import json
import os
from pathlib import Path
import shutil
import signal
import subprocess
import tempfile
import time
import urllib.parse
import urllib.request

import control

RELATIVE = 'apps/web/src/lib/pilot-storage-composition.ts'
HISTORICAL = 'f7234fd22a49b04c0d1dac0c5101845afeca6333'
HELPERS = ['.cursor/skills/verify-slowlane/scripts/' + name for name in
           ('pilot-recovery-lifecycle.py', 'pilot-competitor-recovery.mjs', 'control.py')]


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
    assert os.environ.get('PILOT_RECOVERY_EXPECTED_REVISION') == state['revision'], 'Unexpected source revision'
    assert subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=control.ROOT, text=True).strip() == state['revision'], 'Executing checkout revision changed'
    assert not state.get('live_relay') and not state.get('producer_fixtures') and not state.get('brand_refresh', {}).get('enabled'), 'Provider fixtures are forbidden'
    assert state.get('webpack_disk_cache') is False
    scratch = Path(state['scratch'])
    assert scratch.is_absolute() and scratch.parent.resolve() == Path(tempfile.gettempdir()).resolve() and scratch.name.startswith('slowlane-verify-') and not scratch.is_symlink()
    target = scratch / 'repo' / RELATIVE
    assert target.is_file() and not target.is_symlink() and target.resolve().is_relative_to((scratch / 'repo').resolve())
    parsed = urllib.parse.urlparse(state['database'])
    assert parsed.hostname == '127.0.0.1' and parsed.path == '/slowlane_verify' and not parsed.password
    assert urllib.parse.urlparse(state['url']).hostname == '127.0.0.1'
    return state


def tracked_hashes(state):
    repo = Path(state['scratch']) / 'repo'
    files = subprocess.check_output(['git', 'ls-files', '-z'], cwd=control.ROOT).decode().split('\0')
    return {name: digest((repo / name).read_bytes()) for name in files if name and (repo / name).is_file() and not name.startswith(('apps/web/public/', 'vods_to_process/'))}


def source_check(state, saved, composition):
    expected = {**saved['initialHashes'], RELATIVE: saved[composition + 'Hash']}
    assert tracked_hashes(state) == expected, 'Copied source changed'
    for name in HELPERS:
        assert digest((control.ROOT / name).read_bytes()) == saved['initialHashes'][name], 'Executing helper differs from pinned copied helper'
    assert digest((control.ROOT / RELATIVE).read_bytes()) == saved['currentHash'], 'Current source changed'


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
    stop_path = manifest.parent / f'recovery-stop-{label}.json'
    stop = {'status': 'stop-prepared', 'revision': state['revision'], 'pid': state['pid'], 'started': state['started'], 'members': members, 'preStopPostgres': pre, 'compositionHash': saved[composition + 'Hash']}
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


def validate_recorded_proof(proof, state, label):
    assert proof['status'] == 'verified-while-stopped' and proof['phase'] == label and proof['revision'] == state['revision']
    assert proof['assertions'] == ('original-owner-grant-baseline' if label == 'current' else 'accepted-recovery-lineage-and-reload')
    assert proof['freeze'] == {'page': 'about:blank', 'contexts': 1, 'pages': 1, 'dedicatedWorkers': 0, 'serviceWorkers': 0}
    surfaces = proof['surfaceObserver']
    assert surfaces['protocol'] == 'owned-dedicated-workers-v1'
    assert surfaces['startedBeforeNavigation'] is True and surfaces['discoveryHealthy'] is True
    counters = ('observerLosses', 'unsupportedTargetsSeen', 'workersSeen', 'workersClosed', 'dedicatedTargetsSeen', 'dedicatedTargetsClosed', 'livePageWorkers', 'liveServiceWorkers', 'liveDedicatedTargets', 'liveSharedServiceTargets', 'liveIframeTargets')
    assert all(type(surfaces[name]) is int and surfaces[name] >= 0 for name in counters)
    assert surfaces['observerLosses'] == 0 and surfaces['unsupportedTargetsSeen'] == 0
    assert 0 <= surfaces['workersSeen'] <= 256
    assert surfaces['workersSeen'] == surfaces['workersClosed'] == surfaces['dedicatedTargetsSeen'] == surfaces['dedicatedTargetsClosed']
    assert all(surfaces[name] == 0 for name in ('livePageWorkers', 'liveServiceWorkers', 'liveDedicatedTargets', 'liveSharedServiceTargets', 'liveIframeTargets'))
    assert surfaces['inventoryMatch'] is True
    requests = proof['requests']
    for entry in requests:
        assert entry.get('dispatchObserved') is True and entry['origin'] == state['url'] and not entry.get('invalidIntent')
        if entry['state'] == 'settled':
            assert isinstance(entry['status'], int) and entry['status'] < 500
        else:
            assert entry['method'] == 'POST' and entry['path'] == '/api/identity/bootstrap'
            assert entry['state'] == 'unobserved' and entry['status'] is None and entry['serverOutcome'] == 'unobserved'
            assert entry['transport'] == 'awaiting-finish' or (entry['transport'] == 'failed' and entry.get('failureKind') == 'document-cancellation')
    creates = [entry for entry in requests if entry['kind'] == 'workspace-create']
    recoveries = [entry for entry in requests if entry['kind'] == 'competitor-recovery']
    assert len(creates) == 1 and creates[0]['state'] == 'settled' and creates[0]['status'] == 200
    assert len(recoveries) == (0 if label == 'current' else 1)
    if recoveries:
        assert recoveries[0]['state'] == 'settled' and recoveries[0]['status'] == 200
    database = proof['database']
    identity = database['identity']
    assert identity['actorMapping'] == [{'id': proof['actorId'], 'clerk_user_id': proof['clerkUserId']}]
    assert len(identity['preferences']) == 1 and identity['preferences'][0]['user_id'] == proof['actorId'] and identity['preferences'][0]['selected_workspace_id'] == proof['workspaceId'] and identity['preferences'][0]['version'] >= 1
    assert identity['workspaces'] == [{'id': proof['workspaceId'], 'owner_user_id': proof['actorId']}]
    assert len(identity['actorGrants']) == len(identity['actorSlots']) == 1
    assert identity['actorGrants'][0]['id'] == identity['actorSlots'][0]['grant_id']
    assert identity['actorGrants'][0]['workspace_id'] == identity['actorSlots'][0]['workspace_id'] == proof['workspaceId']
    operations = database['identityOperations']
    assert len(operations) == (1 if label == 'current' else 2)
    for request, purpose in [(creates[0], 'workspace_create')] + ([(recoveries[0], 'pilot_competitor_recovery')] if recoveries else []):
        assert sum(op['purpose'] == purpose and op['operation_id'] == request['operationId'] and op['actor_user_id'] == proof['actorId'] and op['result_workspace_id'] == proof['workspaceId'] for op in operations) == 1


def verify_readback(manifest, state, label, saved):
    stop_path = manifest.parent / f'recovery-stop-{label}.json'
    stop = json.loads(stop_path.read_text())
    assert_stopped(state, stop)
    source_check(state, saved, 'historical' if label == 'current' else 'current')
    proof_path = manifest.parent / f'recovery-state-{label}.json'
    proof = json.loads(proof_path.read_text())
    validate_recorded_proof(proof, state, label)
    assert proof['stopSha256'] == digest(stop_path.read_bytes()), 'Readback does not bind exact stop attestation'
    assert proof['assertions'] == ('original-owner-grant-baseline' if label == 'current' else 'accepted-recovery-lineage-and-reload'), 'Wrong readback assertion gate'
    assert proof['database']['attestation']['otherSessions'] == 0
    assert proof['database']['attestation']['dataDirectory'] == stop['postgres']['dataDirectory']
    assert proof['database']['identity']['actorMapping'] == [{'id': proof['actorId'], 'clerk_user_id': proof['clerkUserId']}]
    assert proof['database']['identity']['preferences'][0]['selected_workspace_id'] == proof['workspaceId']
    return digest(proof_path.read_bytes())


def transition(manifest, phase):
    state = read_state(manifest)
    scratch = Path(state['scratch'])
    web = scratch / 'repo/apps/web'
    target = scratch / 'repo' / RELATIVE
    evidence = manifest.parent / 'recovery-lifecycle.json'
    proof_hash = None
    if phase == 'historical':
        assert not evidence.exists() and not (scratch / 'clerk-fixtures.json').exists()
        control.doctor(manifest)
        assert json.loads((manifest.parent / 'doctor.json').read_text())['workspace_count'] == 0
        current = (control.ROOT / RELATIVE).read_bytes()
        historical = subprocess.check_output(['git', 'show', f'{HISTORICAL}:{RELATIVE}'], cwd=control.ROOT)
        assert target.read_bytes() == current
        saved = {'status': 'prepared', 'revision': state['revision'], 'historicalCommit': HISTORICAL, 'historicalHash': digest(historical), 'currentHash': digest(current), 'currentSource': current.decode(), 'historicalFixtureDiff': ''.join(difflib.unified_diff(current.decode().splitlines(keepends=True), historical.decode().splitlines(keepends=True), fromfile='current-composition', tofile='historical-composition')), 'initialHashes': tracked_hashes(state), 'phases': []}
        private_write(evidence, saved, exclusive=True)
        before = stop_server(manifest, state, 'historical', saved, 'current')
        replacement = historical
    else:
        saved = json.loads(evidence.read_text())
        assert saved['revision'] == state['revision']
        if phase in ('stop-current', 'stop-final'):
            label = phase.removeprefix('stop-')
            assert saved['status'] == ('historical-ready' if label == 'current' else 'current-ready')
            stop_server(manifest, state, label, saved, 'historical' if label == 'current' else 'current')
            saved['status'] = label + '-stopped'
            private_write(evidence, saved)
            return
        if phase == 'cleanup-stopped':
            assert saved['status'] == 'final-stopped'
            proof_hash = verify_readback(manifest, state, 'final', saved)
            assert not (scratch / 'clerk-fixtures.json').exists(), 'Exact Clerk cleanup must precede local cleanup'
            private_write(manifest.parent / 'recovery-stopped-cleanup-attestation.json', {'status': 'stopped-state-attested', 'revision': state['revision'], 'stateProofHash': proof_hash, 'runningDoctor': 'not-applicable-server-stopped'}, exclusive=True)
            control.cleanup(manifest)
            return
        assert phase == 'current' and saved['status'] == 'current-stopped'
        proof_hash = verify_readback(manifest, state, 'current', saved)
        fixtures = json.loads((scratch / 'clerk-fixtures.json').read_text())
        proof = json.loads((manifest.parent / 'recovery-state-current.json').read_text())
        assert fixtures['userId'] == proof['clerkUserId'] and fixtures['sessionId'], 'Exact genuine session fixture must survive restart'
        before = json.loads((manifest.parent / 'recovery-stop-current.json').read_text())
        replacement = saved['currentSource'].encode()
    env = {key: value for key, value in os.environ.items() if key in {'PATH', 'HOME', 'TMPDIR', 'LANG', 'USER', 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'CLERK_SECRET_KEY'}}
    assert env.get('CLERK_SECRET_KEY', '').startswith('sk_test_') and env.get('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', '').startswith('pk_test_')
    env.update(DATABASE_URL=state['database'], DATABASE_URL_UNPOOLED=state['database'], APP_ORIGIN=state['url'], CLERK_DISABLE_AUTO_PROXY='true', DATASETS_ENABLED='false', INVITATION_DELIVERY='disabled', DATASET_MAX_AI_CALLS='0', NEXT_TELEMETRY_DISABLED='1')
    node = os.environ['VERIFY_NODE']
    assert Path(node).is_absolute() and subprocess.check_output([node, '--version'], text=True).strip() == state['node_version']
    saved['status'] = phase + '-restarting'
    private_write(evidence, saved)
    target.write_bytes(replacement)
    compiled = web / '.next'
    assert not compiled.is_symlink()
    if compiled.exists():
        shutil.rmtree(compiled)
    log_path = manifest.parent / f'next-recovery-{phase}.log'
    with os.fdopen(os.open(log_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as log:
        process = subprocess.Popen([node, str(control.ROOT / 'apps/web/node_modules/next/dist/bin/next'), 'dev', str(web), '--webpack', '--hostname', '127.0.0.1', '--port', str(state['port'])], cwd=web, env=env, stdout=log, stderr=log, start_new_session=True)
    try:
        spawned = {'pid': process.pid, 'started': control.stamp(process.pid)}
        assert spawned['started'], 'New owned Next process has no start identity'
        state.update(spawned)
        private_write(manifest, state)
    except BaseException:
        # Until publication, normal cleanup still knows only the stopped old PID.
        # The Popen handle and fresh start identity own this process, never a name match.
        if process.poll() is None:
            # An unreaped live Popen child cannot have its PID reused. It was
            # created with start_new_session=True, so its group is ours as well.
            assert os.getpgid(process.pid) == process.pid
            os.killpg(process.pid, signal.SIGTERM)
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                os.killpg(process.pid, signal.SIGKILL)
                process.wait(timeout=10)
        raise
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        assert process.poll() is None, 'Owned Next restart failed; preserve fixtures and inspect log'
        try:
            with urllib.request.urlopen(state['url'], timeout=5) as response:
                ready = response.status == 200
        except (OSError, TimeoutError):
            ready = False
        if ready:
            control.doctor(manifest)
            expected = {**saved['initialHashes'], RELATIVE: digest(replacement)}
            assert tracked_hashes(state) == expected, 'Unexpected tracked source mutation during restart'
            after = json.loads((manifest.parent / 'doctor.json').read_text())
            private_write(manifest.parent / f'recovery-{phase}-after-doctor.json', after, exclusive=True)
            saved['phases'].append({'phase': phase, 'compositionHash': digest(replacement), 'otherTrackedHashesUnchanged': True, 'before': before, 'after': after, 'stateProofHash': proof_hash})
            saved['status'] = f'{phase}-ready'
            private_write(evidence, saved)
            return
        time.sleep(1)
    raise RuntimeError('Owned restart timed out; preserve fixture manifest for exact cleanup')


if __name__ == '__main__':
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument('phase', choices=['historical', 'stop-current', 'current', 'stop-final', 'cleanup-stopped'])
    parser.add_argument('manifest', type=Path)
    args = parser.parse_args()
    assert args.manifest.is_absolute()
    transition(args.manifest, args.phase)
