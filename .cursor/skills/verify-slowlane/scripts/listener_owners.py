import re


def listener_owners(output):
    owners = set()
    for line in output.splitlines():
        if not line.strip():
            continue
        pids = re.findall(r'\bpid=([1-9][0-9]*)\b', line)
        if not line.lstrip().startswith('LISTEN ') or not pids:
            raise RuntimeError('Listener ownership is unavailable')
        owners.update(map(int, pids))
    if not owners:
        raise RuntimeError('No listener found for the owned port')
    return sorted(owners)
