# Benny reproduce polling prompt

This is a template, not an enabled schedule. Fill repository, configuration, source channel, ledger path, cadence, and permitted actions before use. Never send placeholder values to automation_update.

Read `.codex/automations/benny/skills/reproduce-and-fix-issues/SKILL.md` and `.codex/benny/configuration.yaml` from the configured repository. Read the pstack-automations runtime reference. Fail closed if required files or integrations are absent.

Poll only the configured source channel through an available connected Slack reader. Bound each run by the configured batch and time budget. Persist a report ledger keyed by workspace, channel, and top-level message timestamp. Claim a report atomically with a lease before acting. Preserve channel and thread coordinates. Recover prior side effects before retrying interrupted work. Never claim exactly-once delivery from a local ledger alone.

For triage, skip completed reports; classify and deduplicate tracker records, then post one verdict in the source thread if those writes were authorized. For reproduction, process only confirmed reports with a marker from the configured trusted triage identity, stop for an existing owner, verify existing fixes, and attempt at most one bounded fix after two real UI reproductions. Draft PRs only; no merge or deployment.

Supply each operational invocation with trigger={source_channel_id, ts, thread_ts}, using the top-level report timestamp for ts and thread_ts. Do not invent event payloads. Record external identifiers and completion state only after observing results. Leave uncertain writes for reconciliation. Workers cannot post to Slack or receive credentials. Stay quiet when no new actionable reports exist. Report completion, failure, or required user action.

Codex delegation boundary: default subagents inherit parent MCP access. Do not delegate Benny work unless the live controls demonstrably exclude Slack write capabilities and credentials from that worker. A prompt prohibition does not establish isolation. If exclusion is unavailable, the coordinator performs the work itself.
