---
name: pstack-codex
description: Codex runtime adapter for installed pstack skills, including per-role model routing, delegation, agent prompts, and scheduled workflows. Read when running pstack on Codex.
---
# pstack on Codex

This adapter replaces the upstream Cursor harness assumptions for this installation. Preserve each skill's engineering workflow, using the following Codex mechanics. User instructions and live tool contracts take precedence.

## Model routing

Read `.agents/pstack/models.json` before spawning pstack delegates. Resolve the role with `python3 .agents/skills/pstack-codex/scripts/route.py --role '<role>'`. Panel roles return a list; each entry is one seat. `auto` and `inherit-parent` omit both model and reasoning overrides. The JSON is pstack configuration read by skills, not an automatically loaded Codex setting. `$setup-pstack` edits it. Do not change the parent chat model or unrelated Codex defaults.

Model and effort are separate arguments. Use only models and efforts offered by the live spawn tool. The checked-in availability snapshot records installation-time support, not future entitlement. On rejection, retry that seat once with inherited model and effort, report the loss of diversity, and stop retrying if the fallback fails. Never fabricate a Claude/Grok slug or append effort or `-fast` to a Codex model ID. Do not raise the budget silently.

## Delegation

Use the exposed collaboration tools: `spawn_agent`, `send_message`, `followup_task`, `wait_agent`, and `interrupt_agent`. Upstream `Task`, `generalPurpose`, `readonly`, `run_in_background`, `environment`, and `subagent_type` are concepts, not valid Codex spawn arguments.

Use `fork_turns="none"` for explicit role models or reasoning, with a self-contained `message` naming the goal, exact scope, absolute file paths, assigned ownership, constraints, and expected evidence. With inheritance, omit model and reasoning; a full-history fork cannot carry overrides. Do not create user-owned chats for internal delegation. Respect the live concurrency limit and queue remaining seats. Spawning is asynchronous already. Stop or drain every started delegate before reporting completion.

For playbook helpers, select `agent_type="poteto_agent"` if the live tool lists it. Otherwise use `default` and explicitly require the delegate to read `.agents/pstack/agents/poteto-agent.md`. For comment review, use `comment_sicko` if listed, otherwise `default` with `.agents/pstack/agents/comment-sicko.md`. Never pass an unlisted custom type. Routed analysts and reviewers use `default` with their specialized briefs; `explorer` fits narrow codebase questions.

Read-only work means an explicit instruction against edits and external writes, not a `readonly` tool flag. Agents inherit permissions and MCP access. Editing delegates must be told they share the codebase, must not revert others, and own only named files. Alternative implementations need separate output directories or worktrees. On this computer, every newly created branch starts with `MichaelF/`.

Cross-judges prefer a model ID different from the parent. Different available Codex model IDs provide model diversity within OpenAI, not cross-provider validation. If only inheritance is available, independent same-model review is allowed but must be labeled. Do not claim a different provider ran.

## Harness equivalents

- Invoke installed skills as `$name` or read their absolute `SKILL.md`; upstream `/name` means the same skill, not a shell command.
- Use skill-creator for authoring, normal source cleanup for unavailable deslop, available CUA/browser tools for UI proof, and exec tools for CLI proof. Missing capabilities remain explicit verification gaps.
- Read/manage Codex chats with app thread tools. Do not search Cursor chat databases for Codex history. Messaging another user-owned chat still needs user authorization.
- Use a plan tool when exposed, otherwise a concise task checklist. Do not invent TodoWrite calls.
- Recurring work uses the schedule creation or update capability exposed by the current Codex session. Read `$pstack-automations` for scheduling and Benny. `/loop` means continued work within the current turn or an explicitly requested heartbeat; it does not create a scheduler by itself. Cursor webhooks and Bugbot have no automatic Codex equivalent. Use GitHub checks and review tools for the available evidence.
- Shared docs, agent briefs and dormant automation resources are vendored under `.agents/pstack/`. Use the packaged links; archives and home-directory backups are not operational instructions.

Read [references/routing.md](references/routing.md) when changing routing, and `$pstack-automations` for automation setup.

For a model audit, copy the current live spawn schema model-to-efforts map into a temporary JSON file and run `route.py --validate --live-models <path>`. Without that option, validation checks only the saved snapshot and cannot establish current availability. If routing or a role is missing, omit model and reasoning overrides and disclose inheritance.

## Repository integration

Paths beginning `.agents/` are relative to the repository root. Resolve them to absolute paths before passing them to a delegate or invoking a helper from another directory. Markdown links resolve relative to their containing file. The routing helper finds this repository's `.agents/pstack/models.json` relative to its own location; it never edits user-level settings. The imported routing choices are a snapshot of the existing installation, not newly selected defaults. Leave changes in model, budget or panel composition to the user.

The canonical Slowlane verification skill is `.cursor/skills/verify-slowlane/`; `.agents/skills/verify-slowlane` is a relative directory symlink to it. Read its feature map and use its existing launch, doctor, drive and cleanup commands. Preserve its consent boundaries, empty baseline, synthetic-producer disclosure and live-Relay opt-in. Installation does not authorize a live provider call or account mutation.

When upstream instructions mention `.cursor/skills/` as a discovery or output location, use `.agents/skills/` for new Codex skills, and search both locations for existing verification skills. Deduplicate by resolved path. Maintain the existing Slowlane skill in place. Do not generate a second copy or move its helpers: their root calculation and internal calls depend on its current location.

`AskQuestion` means an available user-input tool, or an ordinary question if no tool fits. Cursor `agent-transcripts` paths are not Codex chat history. Use available chat tools and user-provided artifacts; disclose a missing transcript rather than searching Cursor data. The packaged worktree audit still contains its upstream Cursor-history lookup and can fetch Git refs; do not run it as a read-only Codex history check. Browser/video recording, Origin CLI, external trackers, webhooks, Slack and scheduled automations require their actual available tools and configuration. No schedule, connector, custom agent type or webhook is activated by this package. Benny remains dormant supporting material; activate only after the user chooses its source, cadence, tracker and permitted writes.
