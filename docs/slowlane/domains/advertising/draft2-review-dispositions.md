# Draft2 code review dispositions

Review subject: remote Draft2 checkpoint `90203f8ca13b998fd7c0bee743c85b85de66be3f`. Independent review is in progress; these are interim dispositions for reproduced repository/UI findings, not a final review result.

| Finding | Disposition |
|---|---|
| Name-only campaign update could detach an account and clear budget | Fixed locally after Draft2: updates merge omitted fields from the locked current row; account detachment is explicit `accountId: null`. Clearing an existing budget across currency/account removal requires `acknowledgeBudgetClear`. Added PGlite coverage for name-only updates and old-account detachment. |
| Partial budget fields could violate the database consistency check | Fixed locally after Draft2: an unattached draft may omit every budget field; a budget requires account, mode and exact amount together. Tests cover unattached drafts and account attachment with no budget. |
| Child create omitted the expected campaign revision | Fixed locally after Draft2: ad-set/ad create and edit commands require `expectedRevision` while holding campaign lock; stale revision conflicts before mutation. |
| Arbitrary creative UUID could be persisted as if verified | Fixed locally after Draft2: any non-null `creativeReference` fails closed with an explicit Creative lookup dependency-unavailable error until Creative supplies its workspace/approval resolver. An empty reference remains valid for an incomplete offline draft. |
| Prior workspace campaign list could remain visible after a switch or failed request | Fixed locally after Draft2: settings component clears cached campaigns at each workspace generation and on every fetch failure. `useWorkspaceApi` rejects stale completions after actor/workspace generation changes. |
| Disconnected old account could block local edits or detachment | Fixed locally after Draft2: existing account rows are locked in canonical order but do not need to be connected for draft-local edit/detach; only a new account attachment requires connected state. |

Latest local evidence after these fixes: PGlite tests cover persistence, cross-parent rejection, revisioned edit/archive history and disconnected-account local recovery. Re-run Vitest and direct tsc before publishing the follow-up checkpoint. Native PostgreSQL locking/concurrency remains pending root's isolated run.

Separate activation findings from the `2f132f5` review remain open: expected fingerprint must bind objective, targeting/placements, creative content and dependencies; remote schedule must match the accepted effective local schedule; use kind-specific Meta fields; phase-aware statuses must accept only this operation's expected child status transitions; enforce global traversal request/deadline bounds; and canonicalize observed/expected identifiers. Activation endpoints remain disabled.
