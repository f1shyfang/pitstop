#!/usr/bin/env python3
"""Validate pstack routing or resolve one role to Codex spawn arguments."""
import argparse
import json
from pathlib import Path

DEFAULT_CONFIG = Path(__file__).resolve().parents[3] / 'pstack/models.json'
ALIASES = {'auto', 'inherit-parent'}
ROLE_ALIASES = {'feature': 'feature, refactoring', 'refactoring': 'feature, refactoring'}
PANELS = {'arena runners', 'arena cross-judge pool', 'architect runners', 'interrogate reviewers'}


def resolve_entry(entry, available):
    if isinstance(entry, str) and entry in ALIASES:
        return {}
    if not isinstance(entry, dict) or set(entry) != {'model', 'reasoning_effort'}:
        raise ValueError('Each route must be an inheritance alias or a model/reasoning_effort object')
    model, effort = entry['model'], entry['reasoning_effort']
    if not isinstance(model, str) or model not in available:
        raise ValueError(f'Unrecognized model: {model!r}; refresh availability from the live tool')
    if not isinstance(effort, str) or effort not in available[model]:
        raise ValueError(f'Unsupported reasoning effort {effort!r} for {model}')
    return {'model': model, 'reasoning_effort': effort, 'fork_turns': 'none'}


def validate(config, live_models=None):
    if config.get('schema_version') != 1:
        raise ValueError('Unsupported routing schema')
    available = config.get('available_models')
    if not isinstance(available, dict) or not available:
        raise ValueError('Missing model availability snapshot')
    for model, efforts in available.items():
        if not isinstance(model, str) or not isinstance(efforts, list) or not efforts or not all(isinstance(e, str) for e in efforts):
            raise ValueError('Invalid availability snapshot')
    roles = config.get('roles')
    if not isinstance(roles, dict) or not roles:
        raise ValueError('Missing role map')
    missing = PANELS - set(roles)
    if missing:
        raise ValueError(f'Missing panel roles: {sorted(missing)}')
    for role, value in roles.items():
        if role in PANELS and (not isinstance(value, list) or not value):
            raise ValueError(f'{role} must be a nonempty panel list')
        if role not in PANELS and isinstance(value, list):
            raise ValueError(f'{role} is a single-agent role')
        for entry in value if isinstance(value, list) else [value]:
            resolve_entry(entry, available)
            if live_models is not None:
                resolve_entry(entry, live_models)
    return roles


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--config', type=Path, default=DEFAULT_CONFIG)
    parser.add_argument('--live-models', type=Path, help='JSON model-to-efforts map copied from the current live spawn schema; never infer it from saved configuration')
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument('--validate', action='store_true')
    action.add_argument('--role')
    args = parser.parse_args()
    try:
        config = json.loads(args.config.read_text())
        live_models = json.loads(args.live_models.read_text()) if args.live_models else None
        if live_models is not None and (not isinstance(live_models, dict) or not live_models):
            raise ValueError('Live model evidence must be a nonempty model-to-efforts map')
        roles = validate(config, live_models)
        if args.validate:
            print(json.dumps({'valid': True, 'roles': len(roles), 'validation_source': 'supplied live-tool evidence' if live_models is not None else 'saved snapshot only', 'availability_checked': config.get('availability_checked'), 'note': 'A file is captured evidence, not a live entitlement lookup'}))
        else:
            role = ROLE_ALIASES.get(args.role, args.role)
            if role not in roles:
                raise ValueError(f'Unknown role: {args.role}')
            value = roles[role]
            result = [resolve_entry(e, config['available_models']) for e in value] if isinstance(value, list) else resolve_entry(value, config['available_models'])
            print(json.dumps(result))
    except (OSError, ValueError, TypeError) as exc:
        parser.exit(2, f'Routing error: {exc}\n')


if __name__ == '__main__':
    main()
