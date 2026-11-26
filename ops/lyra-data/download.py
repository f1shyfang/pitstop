#!/usr/bin/env python3
"""Download a pinned Lyra source snapshot, without credentials or mutable refs."""
import argparse
import hashlib
import json
from pathlib import Path
from urllib.request import Request, urlopen

COMMIT = 'cfd8cd45039d1f5982cb8af0d7569ffc9b12a414'
REPOSITORY = 'f1shyfang/lyra_hackathon'


def fetch(url):
    with urlopen(Request(url, headers={'User-Agent': 'Slowlane-Lyra-import'}), timeout=45) as response:
        return response.read()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--destination', type=Path, required=True)
    args = parser.parse_args()
    files = json.loads(fetch(f'https://api.github.com/repos/{REPOSITORY}/contents/data?ref={COMMIT}'))
    args.destination.mkdir(parents=True, exist_ok=True)
    for entry in files:
        if entry['type'] != 'file' or '/' in entry['name'] or not entry['name'].endswith('.csv'):
            raise ValueError('Unexpected source entry')
        data = fetch(f'https://raw.githubusercontent.com/{REPOSITORY}/{COMMIT}/{entry["path"]}')
        blob = hashlib.sha1(b'blob ' + str(len(data)).encode() + b'\0' + data).hexdigest()
        if len(data) != entry['size'] or blob != entry['sha']:
            raise ValueError('Source hash mismatch')
        path = args.destination / entry['name']
        if path.exists() and path.read_bytes() != data:
            raise ValueError('Local source changed; refusing replacement')
        if not path.exists():
            path.write_bytes(data)
            path.chmod(0o600)
    manifest = args.destination / 'manifest.json'
    manifest.write_text(json.dumps({'commit': COMMIT, 'files': files}, indent=2) + '\n')
    manifest.chmod(0o600)
    print(json.dumps({'commit': COMMIT, 'files': len(files), 'destination': str(args.destination)}))


if __name__ == '__main__':
    main()
