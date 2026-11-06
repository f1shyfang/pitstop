---
name: setup-pstack
description: Configure pstack per-role Codex models and reasoning budgets. Use for setup-pstack or changes to pstack model routing.
---
# Configure pstack for Codex

Read `.agents/skills/pstack-codex/SKILL.md` and its routing reference. Load `.agents/pstack/models.json` as current state.

Read the live spawn tool's model and reasoning options. Treat its list as authoritative. Do not run a spawn simply to enumerate models, and do not treat the saved availability snapshot as current entitlement.

Apply model or budget changes the user already specified. If neither is specified, present the current choices and ask which budget or roles to change. Budgets are small=medium, medium=high, large=xhigh, unlimited=max. Models and efforts are separate values. Preserve explicit role choices, aliases, and panel lengths. Do not modify the parent model or global config.toml.

Validate every selected model and effort against the live options. Update availability_checked and available_models from that evidence. Save a backup, write atomically, and run `python3 .agents/skills/pstack-codex/scripts/route.py --validate`. Report the changed roles and budget. Skills read the routing file when invoked; new chats are only needed to discover newly added custom agent types.
