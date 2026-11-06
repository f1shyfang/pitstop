# Benny for Codex

This is a dormant pack for Slack report triage and bounded repro/fix workflows. Read `$pstack-automations` at `.agents/skills/pstack-automations/SKILL.md`, then `skills/setup-benny/SKILL.md` here.

Install into the user's chosen repository at `.codex/automations/benny/`, preserving destination-only files and reviewing conflicts. Keep user-owned secret-free configuration at `.codex/benny/` and secrets in the environment or a secret manager. The upstream source is preserved at `/Users/mf/.codex/pstack/automations/benny/`.

Setting up this pack does not enable schedules, authorize Slack posts, or authorize tracker writes. Obtain the user's intended source channel, tracker, control adapter, feature map, schedule, and permitted external actions before enabling work. Never infer those values from examples. The coordinator alone may post, only to the immutable original Slack thread, when authorized. Delegates only return findings. No merges or deploys.
