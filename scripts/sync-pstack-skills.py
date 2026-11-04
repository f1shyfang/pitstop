#!/usr/bin/env python3
"""Vendor the active Codex-adapted pstack installation, refusing conflicting files."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / '.agents/pstack'
EXCLUDE = {'node_modules', '__pycache__', '.git', '.DS_Store'}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--skills-source', type=Path, default=Path.home() / '.codex/skills')
    parser.add_argument('--runtime-source', type=Path, default=Path.home() / '.codex/pstack-codex')
    parser.add_argument('--license-source', type=Path, default=Path.home() / '.codex/pstack/LICENSE')
    parser.add_argument('--apply', action='store_true', help='Create missing files; default only checks for changes/conflicts')
    args = parser.parse_args()
    skills, runtime = args.skills_source.resolve(), args.runtime_source.resolve()
    names = json.loads((PACK / 'skills.json').read_text())
    sources = {}

    def collect(source, destination):
        for path in sorted(source.rglob('*')):
            if set(path.relative_to(source).parts) & EXCLUDE:
                continue
            if path.is_symlink():
                raise ValueError(f'Review source symlink before importing: {path}')
            if path.is_file():
                sources[path] = destination / path.relative_to(source)

    for name in names:
        if not (skills / name / 'SKILL.md').is_file():
            raise ValueError(f'Missing active skill: {name}')
        collect(skills / name, ROOT / '.agents/skills' / name)
    for directory in ('agents', 'docs', 'automations'):
        if not (runtime / directory).is_dir():
            raise ValueError(f'Missing runtime resources: {directory}')
        collect(runtime / directory, PACK / directory)
    sources[runtime / 'models.json'] = PACK / 'models.json'
    sources[args.license_source.resolve()] = PACK / 'LICENSE'

    def mapped(path):
        path = path.resolve()
        if path in sources:
            return sources[path]
        if path.is_relative_to(skills):
            return ROOT / '.agents/skills' / path.relative_to(skills)
        if path.is_relative_to(runtime):
            return PACK / path.relative_to(runtime)
        # The adapted installation maps these upstream sibling resources here.
        if path.is_relative_to(skills.parent / 'docs'):
            return PACK / 'docs' / path.relative_to(skills.parent / 'docs')
        if path == skills.parent / 'README.md':
            return PACK / 'docs/guide/README.md'
        return None

    outputs = {}
    for source, destination in sources.items():
        data = source.read_bytes()
        if source.suffix in {'.md', '.py', '.json', '.yaml', '.yml', '.sh', '.ts', '.mjs'}:
            content = data.decode()
            if source.suffix == '.md':
                def link(match):
                    target = match[1]
                    if re.match(r'[a-z]+:|#', target) or any(c in target for c in '<> '):
                        return match[0]
                    path, sep, anchor = target.partition('#')
                    translated = mapped(source.parent / path)
                    if translated:
                        return '](' + os.path.relpath(translated, destination.parent) + sep + anchor + ')'
                    return match[0]
                content = re.sub(r'\]\(([^)]+)\)', link, content)
            content = content.replace('/Users/mf/.codex/skills/', '.agents/skills/')
            content = content.replace('/Users/mf/.codex/pstack-codex/', '.agents/pstack/')
            if destination == ROOT / '.agents/skills/pstack-codex/scripts/route.py':
                content = content.replace("Path('.agents/pstack/models.json')", "Path(__file__).resolve().parents[3] / 'pstack/models.json'")
            if destination == ROOT / '.agents/skills/pstack-codex/SKILL.md':
                content = content.replace(
                    '- Upstream `../../docs/` and `../../README.md` links from skill roots resolve into `.agents/pstack/docs/` and `.agents/pstack/docs/guide/README.md`. The original bundle at `/Users/mf/.codex/pstack/` and all backup directories are archives only. Never load their SKILL.md files or runtime defaults as operational instructions; use the active installed skills and adapted documentation.',
                    '- Shared docs, agent briefs and dormant automation resources are vendored under `.agents/pstack/`. Use the packaged links; archives and home-directory backups are not operational instructions.')
                content += '\n' + (PACK / 'adapter-additions.md').read_text()
            data = content.encode()
        outputs[destination] = (data, stat.S_IMODE(source.stat().st_mode) & 0o777)

    records = {str(p.relative_to(ROOT)): {'sha256': hashlib.sha256(data).hexdigest(), 'executable': bool(mode & 0o111)}
               for p, (data, mode) in sorted(outputs.items())}
    manifest = json.dumps({'schema_version': 1, 'skills': names, 'files': records}, indent=2) + '\n'
    outputs[PACK / 'manifest.json'] = (manifest.encode(), 0o644)
    alias = ROOT / '.agents/skills/verify-slowlane'
    target = '../../.cursor/skills/verify-slowlane'
    conflicts, pending = [], []
    for path, (data, mode) in outputs.items():
        # Never traverse destination symlinks, including a skill directory replaced by one.
        if any(p.is_symlink() for p in [path, *path.parents] if p.is_relative_to(ROOT)):
            conflicts.append(str(path.relative_to(ROOT)))
        elif path.exists():
            if not path.is_file() or path.read_bytes() != data or bool(path.stat().st_mode & 0o111) != bool(mode & 0o111):
                conflicts.append(str(path.relative_to(ROOT)))
        else:
            pending.append(path)
    if os.path.lexists(alias) and (not alias.is_symlink() or os.readlink(alias) != target):
        conflicts.append(str(alias.relative_to(ROOT)))
    if conflicts:
        raise ValueError('No files written. Review conflicts manually:\n' + '\n'.join(conflicts))
    if args.apply:
        for path in pending:
            data, mode = outputs[path]
            path.parent.mkdir(parents=True, exist_ok=True)
            with path.open('xb') as handle:
                handle.write(data)
            path.chmod(mode)
        if not os.path.lexists(alias):
            alias.parent.mkdir(parents=True, exist_ok=True)
            alias.symlink_to(target, target_is_directory=True)
    print(json.dumps({'skills': len(names), 'new_files': len(pending), 'alias_exists': alias.is_symlink(), 'applied': args.apply}))


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError) as exc:
        raise SystemExit(str(exc))
