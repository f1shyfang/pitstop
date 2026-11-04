#!/usr/bin/env python3
"""Attested, one-file historical collector fixture for an owned recovery proof."""
import argparse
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


def digest(data):
    return hashlib.sha256(data).hexdigest()


def private_write(path, value, exclusive=False):
    flags = os.O_WRONLY | os.O_CREAT | (os.O_EXCL if exclusive else os.O_TRUNC)
    fd = os.open(path, flags, 0o600)
    with os.fdopen(fd, 'w') as output:
        json.dump(value, output, indent=2)
        output.write('\n')


def transition(manifest, phase):
    state = json.loads(manifest.read_text())
    assert os.environ.get('PILOT_RECOVERY_EXPECTED_REVISION') == state['revision'], 'Unexpected source revision'
    assert not state.get('live_relay') and not state.get('producer_fixtures') and not state.get('brand_refresh', {}).get('enabled'), 'Provider fixtures are forbidden'
    assert state.get('webpack_disk_cache') is False
    scratch = Path(state['scratch'])
    assert scratch.is_absolute() and scratch.parent.resolve() == Path(tempfile.gettempdir()).resolve() and scratch.name.startswith('slowlane-verify-') and not scratch.is_symlink()
    repo = scratch / 'repo'
    web = repo / 'apps/web'
    target = repo / RELATIVE
    assert target.is_file() and not target.is_symlink() and target.resolve().is_relative_to(repo.resolve())
    control.doctor(manifest)
    assert os.getpgid(state['pid']) == state['pid'], 'Next process group is not owned'
    parsed = urllib.parse.urlparse(state['database'])
    assert parsed.hostname == '127.0.0.1' and parsed.path == '/slowlane_verify' and not parsed.password
    data_dir = subprocess.check_output([state['pgbin'] + '/psql', state['database'], '-XAt', '-c', 'SHOW data_directory'], text=True).strip()
    assert Path(data_dir).resolve() == (scratch / 'pg').resolve(), 'Database is not the owned cluster'
    # Refuse a restart while any application transaction or query is outstanding.
    active = subprocess.check_output([state['pgbin'] + '/psql', state['database'], '-XAt', '-c', "SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND (state IS DISTINCT FROM 'idle' OR xact_start IS NOT NULL)"], text=True).strip()
    assert active == '0', 'Application database work must settle before restart'
    evidence = manifest.parent / 'recovery-lifecycle.json'
    files = subprocess.check_output(['git', 'ls-files', '-z'], cwd=control.ROOT).decode().split('\0')
    def hashes():
        return {name: digest((repo / name).read_bytes()) for name in files if name and (repo / name).is_file() and not name.startswith(('apps/web/public/', 'vods_to_process/'))}
    actual = hashes()
    historical = subprocess.check_output(['git', 'show', f'{HISTORICAL}:{RELATIVE}'], cwd=control.ROOT)
    if phase == 'historical':
        assert not evidence.exists(), 'Historical fixture already initialized'
        assert not (scratch / 'clerk-fixtures.json').exists(), 'Historical setup must precede auth fixtures'
        assert json.loads((manifest.parent / 'doctor.json').read_text())['workspace_count'] == 0
        current = (control.ROOT / RELATIVE).read_bytes()
        assert target.read_bytes() == current, 'Initial composition differs from approved source'
        saved = {'status': 'prepared', 'revision': state['revision'], 'historicalCommit': HISTORICAL, 'historicalHash': digest(historical), 'currentHash': digest(current), 'currentSource': current.decode(), 'initialHashes': actual, 'phases': []}
        replacement = historical
        private_write(evidence, saved, exclusive=True)
    else:
        saved = json.loads(evidence.read_text())
        assert saved['status'] == 'historical-ready' and saved['revision'] == state['revision']
        assert saved['historicalHash'] == digest(historical) and target.read_bytes() == historical
        assert actual == {**saved['initialHashes'], RELATIVE: saved['historicalHash']}, 'Other copied tracked source changed'
        replacement = saved['currentSource'].encode()
        assert digest(replacement) == saved['currentHash'] and replacement == (control.ROOT / RELATIVE).read_bytes(), 'Current source changed since setup'
    before = json.loads((manifest.parent / 'doctor.json').read_text())
    private_write(manifest.parent / f'recovery-{phase}-before-doctor.json', before, exclusive=True)
    # Only system basics and the two explicitly supplied TEST Clerk keys are inherited.
    env = {key: value for key, value in os.environ.items() if key in {'PATH', 'HOME', 'TMPDIR', 'LANG', 'USER', 'NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', 'CLERK_SECRET_KEY'}}
    assert env.get('CLERK_SECRET_KEY', '').startswith('sk_test_') and env.get('NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY', '').startswith('pk_test_'), 'Explicit TEST Clerk keys required'
    env.update(DATABASE_URL=state['database'], DATABASE_URL_UNPOOLED=state['database'], APP_ORIGIN=state['url'], CLERK_DISABLE_AUTO_PROXY='true', DATASETS_ENABLED='false', INVITATION_DELIVERY='disabled', DATASET_MAX_AI_CALLS='0', NEXT_TELEMETRY_DISABLED='1')
    node = os.environ['VERIFY_NODE']
    assert Path(node).is_absolute() and subprocess.check_output([node, '--version'], text=True).strip() == state['node_version']
    control.stop_owned_process({'pid': state['pid'], 'started': state['started']})
    assert not control.stamp(state['pid']), 'Owned Next process did not stop'
    listeners = subprocess.run(['lsof', '-nP', f"-iTCP:{state['port']}", '-sTCP:LISTEN', '-t'], capture_output=True, text=True)
    assert listeners.returncode == 1 and not listeners.stdout.strip(), 'Owned URL still has a listener'
    saved['status'] = f'{phase}-restarting'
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
        manifest_temp = manifest.with_name(manifest.name + '.restart-tmp')
        private_write(manifest_temp, state, exclusive=True)
        os.replace(manifest_temp, manifest)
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
            assert hashes() == expected, 'Unexpected tracked source mutation during restart'
            after = json.loads((manifest.parent / 'doctor.json').read_text())
            private_write(manifest.parent / f'recovery-{phase}-after-doctor.json', after, exclusive=True)
            saved['phases'].append({'phase': phase, 'compositionHash': digest(replacement), 'otherTrackedHashesUnchanged': True, 'before': before, 'after': after})
            saved['status'] = f'{phase}-ready'
            private_write(evidence, saved)
            return
        time.sleep(1)
    raise RuntimeError('Owned restart timed out; preserve fixture manifest for exact cleanup')


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('phase', choices=['historical', 'current'])
    parser.add_argument('manifest', type=Path)
    args = parser.parse_args()
    assert args.manifest.is_absolute()
    transition(args.manifest, args.phase)
