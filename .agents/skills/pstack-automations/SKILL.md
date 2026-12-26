---
name: pstack-automations
description: Adapt and configure pstack recurring work and Benny triage/reproduction workflows using Codex desktop automations. Use for pstack automation setup or scheduling.
---
# pstack automations on Codex

Read `.agents/skills/pstack-codex/SKILL.md`. Find the live Codex schedule creation or update tool and follow its current schema. If it is unavailable, report that scheduling is blocked. Templates and local files alone do not register or activate jobs.

For thread follow-ups, monitors, or continuing this task later, use a heartbeat by default. Use standalone cron only when the user asks for separate project jobs/new tasks per run, resolving the project ID with list_projects. Respect the live tool schema. Do not create a cron workaround for a heartbeat.

Inspect `$CODEX_HOME/automations/*/automation.toml` (default `~/.codex`) for matching existing names and prompts before creating a schedule. Update an existing match by ID with its full fields, preserving settings the user did not change. Do not handwrite scheduler TOMLs. Save cohesive prompts in plain language; keep raw scheduler directives out of user-facing prose. Resolve cadence, timezone, source, project, and authorized external actions from the user's request or existing configuration. Ask only for missing choices necessary to activate the job.

A recurring prompt should identify the goal, operational instruction/config paths available to the runtime, a bounded batch/time budget, persistent progress/deduplication state, and what counts as completion or failure. Stay quiet when state is unchanged or non-actionable; notify on meaningful change, completion, failure, or required input. Do not put credentials in the prompt. Scope approval to the requested work.

Benny is prepared at `.agents/pstack/automations/benny/`. Read [references/benny.md](references/benny.md) and its setup file for Slack workflows. Preparing the pack does not select a Slack channel, authorize messages or tracker writes, or activate jobs. Codex schedules provide time triggers; use polling with durable state rather than claiming Cursor Slack event/webhook support.

`make-bot-ui` requires a separately configured real webhook service. Do not assume the Codex scheduler provides generic webhooks. Never manufacture an endpoint or reuse a Cursor API URL.
