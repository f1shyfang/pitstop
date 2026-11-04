#!/usr/bin/env python3
"""Check the vendored package and verification entry points without live services."""
import ast
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]


def main():
    manifest = json.loads((ROOT / '.agents/pstack/manifest.json').read_text())
    failures = []
    for relative, record in manifest['files'].items():
        path = ROOT / relative
        if not path.is_file():
            failures.append(f'Missing resource: {relative}')
            continue
        if hashlib.sha256(path.read_bytes()).hexdigest() != record['sha256']:
            failures.append(f'Changed packaged resource (review and update manifest): {relative}')
        if bool(path.stat().st_mode & 0o111) != record['executable']:
            failures.append(f'Changed executable mode: {relative}')
    alias = ROOT / '.agents/skills/verify-slowlane'
    canonical = ROOT / '.cursor/skills/verify-slowlane'
    if not alias.is_symlink() or os.readlink(alias) != '../../.cursor/skills/verify-slowlane' or alias.resolve() != canonical:
        failures.append('Verification alias must resolve to the canonical Cursor skill')
    expected = set(manifest['skills']) | {'verify-slowlane'}
    actual = {p.name for p in (ROOT / '.agents/skills').iterdir() if (p / 'SKILL.md').is_file()}
    if not expected <= actual:
        failures.append(f'Missing discoverable skills: {sorted(expected - actual)}')
    for name in expected:
        path = ROOT / '.agents/skills' / name / 'SKILL.md'
        content = path.read_text()
        frontmatter = re.match(r'\A---\n(.*?)\n---', content, re.S)
        if not frontmatter or not re.search(r'^name: ' + re.escape(name) + r'\s*$', frontmatter[1], re.M) or not re.search(r'^description: \S', frontmatter[1], re.M):
            failures.append(f'Missing discovery metadata: {name}')
    # Check concrete Markdown resource links; "url" is an intentional citation template.
    markdown = list((ROOT / '.agents').rglob('*.md')) + list(canonical.rglob('*.md'))
    links = 0
    for path in markdown:
        for target in re.findall(r'\]\(([^)]+)\)', path.read_text()):
            if re.match(r'[a-z]+:|#', target) or any(c in target for c in '<> ') or target == 'url':
                continue
            if not (path.parent / target.partition('#')[0]).exists():
                failures.append(f'Broken link in {path.relative_to(ROOT)}: {target}')
            links += 1
    imports = 0
    for path in (ROOT / '.agents').rglob('*'):
        if not path.is_file() or path.suffix not in {'.ts', '.mjs', '.js'}:
            continue
        for target in re.findall(r'''(?:from\s*|import\s*\(|require\s*\()\s*['"](\.[^'"]+)['"]''', path.read_text()):
            resource = path.parent / target
            candidates = [resource, Path(str(resource) + '.ts'), Path(str(resource) + '.js'), resource / 'index.ts', resource / 'index.js']
            if not any(p.exists() for p in candidates):
                failures.append(f'Missing code import in {path.relative_to(ROOT)}: {target}')
            imports += 1
    scripts = canonical / 'scripts'
    ast.parse((scripts / 'control.py').read_text())
    node = os.environ.get('VERIFY_NODE', 'node')
    for path in scripts.glob('*.mjs'):
        subprocess.run([node, '--check', str(path)], check=True)
    subprocess.run(['python3', str(alias / 'scripts/control.py'), '--help'], check=True, stdout=subprocess.DEVNULL)
    subprocess.run(['python3', str(ROOT / '.agents/skills/pstack-codex/scripts/route.py'), '--validate'], check=True)
    # Verify both paths expose every recipe and script with identical bytes.
    for path in canonical.rglob('*'):
        if path.is_file() and '__pycache__' not in path.parts:
            relative = path.relative_to(canonical)
            if path.read_bytes() != (alias / relative).read_bytes():
                failures.append(f'Verification alias differs: {relative}')
    if failures:
        raise SystemExit('\n'.join(failures))
    print(json.dumps({'skills': len(expected), 'packaged_files': len(manifest['files']), 'resource_links': links, 'relative_code_imports': imports,
                      'verification_scripts': len(list(scripts.glob('*.py'))) + len(list(scripts.glob('*.mjs'))),
                      'feature_recipes': len([p for p in (canonical / 'features').glob('*.md') if p.name != 'README.md']), 'status': 'passed',
                      'scope': 'package structure, hashes, paths, syntax, lifecycle help and routing; no live app journeys'}))


if __name__ == '__main__':
    main()
