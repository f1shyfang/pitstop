# Backend rescheduling verification

Status: integration gates in progress; no final acceptance yet.

PR66 merged into main as `89d5a92b356bcafd37a068b9a8741f00f1e7d32c` after independent review and green CI. This increment adds time-only rescheduling that retires the old job immediately and requires fresh review and confirmation before a replacement job exists.

## Rollout contract

1. Apply additive migration `0016_publishing_review_authors.sql` before deploying the new application.
2. Deploy author-aware confirmation to every serving instance.
3. Only then set `PUBLISHING_RESCHEDULE_ENABLED=true`. It defaults off and gates new reschedule review requests only.
4. After revised drafts exist, rollback must retain author-aware confirmation/cancellation or fail closed for those drafts. Disabling new reviews does not disable completion or cancellation of existing drafts.

This work does not deploy or migrate a live database. The caller must display the returned complete snapshot and obtain consent before calling ordinary confirmation; rescheduling immediately invalidates the previous schedule. No UI or provider delivery is added.

## Evidence boundaries

Canonical migrations were applied to a dedicated local PostgreSQL database. Native tests use independent connections and observed lock contention, while portable tests exercise application transactions and route/composition contracts. Mocked identity context does not establish live Clerk/browser authorization. No live provider posting or production acceptance is claimed.

Implementation and independent review use separate subagents; the reviewer is `gpt-6.1-sol` at medium reasoning. Architecture candidates and judge share the same model family, so this is independent perspective, not provider diversity. The earlier cloud dispatch never returned a task ID; no cloud output is accepted as evidence and no duplicate task was launched.

The designed high-rigor playbook is in `plan.md`, architecture in `judgment.md`, and append-only decisions in `decisions.tsv`. Evidence comes from source, command logs, and tool observations; a raw conversation transcript is not included. The user's original dirty checkout was preserved.
