# Set up pstack in Codex

The skills are installed at `.agents/skills/`. Invoke `$setup-pstack` to review or change routing, then use `$poteto-mode` with a goal and an observable completion condition.

Routing lives in `.agents/pstack/models.json`. Each real route contains `model` and `reasoning_effort` separately. Validate against the actual live spawn schema. The `available_models` field is a saved snapshot, not a guarantee of access in later sessions. A missing routing file or missing role inherits the parent model and effort; never invent a fallback model ID.

`auto` and `inherit-parent` omit both overrides. For panels, each configured list entry is one seat. The cross-judge pool selects one judge. When unavailable, a different model can be replaced by an independent same-model reviewer with that limitation disclosed.

Budgets are small=medium, medium=high, large=xhigh, unlimited=max. Use only supported efforts. Routing changes are read at invocation time. Newly installed custom agent types may require a new chat for discovery; until then, use prompt-file fallbacks.

For ongoing work and Benny, read `$pstack-automations`. No schedule is enabled by installation alone. [Codex runtime mappings](../harness/codex.md) describe the tools.
