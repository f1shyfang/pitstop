---
name: setup-benny
description: Configure the dormant Benny Slack triage and reproduction pack for Codex scheduled workflows.
---
# Set up Benny on Codex

Read `$pstack-automations` at `.agents/skills/pstack-automations/SKILL.md` and its Benny reference. Use the current repository if the user chose it; otherwise resolve the target before copying project files. Merge this pack into `.codex/automations/benny/`; preserve destination-only files and inspect conflicts. Do not create Cursor settings or change unrelated Codex configuration.

Adapt `../../templates/configuration.example.yaml` outside the pack, for example at `.codex/benny/configuration.yaml`. Fill source channel, triage identity, tracker adapter, repository/default branch, control adapter, feature map, budgets, permitted writes, polling interval, and local timezone. Model roles come from pstack's Codex routing config, not Cursor's model picker. Check dependencies are readable from the scheduled runtime; for a standalone project checkout, vendor the required adapted skills under `.agents/skills/` or explicitly configure accessible local paths. Never assume user-scope files exist on a remote runner.

Check connected Slack read/thread-reply/attachment capabilities, tracker capabilities, GitHub draft PR access, and the configured UI control adapter. Missing capabilities leave the affected workflow disabled. Do not put credentials in YAML or prompts.

Use the two prompt templates as time-based polling workflows. No webhook is implied. Persist per-channel/thread state, verify trusted triage markers, and recover interrupted writes before retrying. Require before-and-after proof for one bounded fix and a draft PR only.

For creation or updates use the live Codex scheduling tools as specified by pstack-automations. Inspect existing automation TOMLs first; preserve fields and update matching IDs. Obtain any missing source, schedule, or external-action authorization. Preparing templates is authorized by installation; enabling jobs needs an actual configured recurring request. Test thread safety with an explicitly authorized harmless report before enabling normal traffic. Report configuration gaps directly.

Codex delegation boundary: default subagents inherit parent MCP access. Do not delegate Benny work unless the live controls demonstrably exclude Slack write capabilities and credentials from that worker. A prompt prohibition does not establish isolation. If exclusion is unavailable, the coordinator performs the work itself.
