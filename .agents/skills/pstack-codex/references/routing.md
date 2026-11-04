# Routing configuration

The roles and defaults are stored in `.agents/pstack/models.json`. The JSON is the single source of model choices. No skill or guide supplies an independent model default. Validate chosen model IDs and efforts against the current live spawn tool. Missing configuration inherits the parent model and effort.

Budget mapping is small=medium, medium=high, large=xhigh, unlimited=max. Apply the requested effort as a separate field to real-model entries, including panels. Keep `auto` and `inherit-parent` unchanged. Validate against the live model/effort list before writing. Prefer the nearest supported effort at or below the requested target. Preserve role-specific choices and unknown unrelated config fields. Write atomically and rerun the routing validator.

A role value is either an object with `model` and `reasoning_effort`, an alias string, or a nonempty list of these. Panel length sets seat count. `arena cross-judge pool` is a preference pool for one judge, not an instruction to spawn all entries. Only the live tool establishes current availability. If model diversity is unavailable, keep independent reviewers with distinct briefs and disclose it.

Custom agent schema and inheritance were checked against [official Codex subagent documentation](https://learn.chatgpt.com/docs/agent-configuration/subagents). The current app tool schema governs automation behavior; see [official scheduled task documentation](https://learn.chatgpt.com/docs/automations?surface=app).

`feature` and `refactoring` are aliases for the shared `feature, refactoring` role. The helper accepts all three names. Other role names use their exact JSON keys.
