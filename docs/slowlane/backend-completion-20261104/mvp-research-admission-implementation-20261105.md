# Source research admission coordinator — frozen candidate

Checkout: `/Users/mf/dev/fastlane-grant-recovery-boundary-20261105`.
Branch: `MichaelF/backend-research-admission-20261105`, created from `bbea92ed2eb5c9465cea3cfec8c3a8a5c1fa7a17`; previous verifier branch preserved. Only two new leased files changed, untracked and uncommitted. No runtime, database, browser, auth or provider effects.

## Contract and ordering

`admitPilotSourceResearch` accepts the existing real AppTx, current WorkspaceContext, immutable validated keyring, real PilotResearchPorts, source command and ResearchConfig/revision snapshot. It supports only customer_sources and trend_sources. It revalidates ownership through the existing Identity checker and workspace lock. The permanent binding read checks retained-key coverage, all retained request digests, ambiguity, scrubbed state and command consistency. Exact replay reloads a content-free original status under workspace/actor/type/protocol checks before Billing prefix, active-grant or provider checks. It does not use TTL receipts or reusableActiveJob to decide acceptance.

New admission enters the real Billing admission scope before repository Intelligence state locking. It repeats permanent coverage/replay after the wait, then requires all unresolved operation scope keys to be retained and rejects any matching unresolved semantic scope across configured keys. Config/provider readiness and generation are validated only for new work. A new UUID and one-child source plan create the canonical intent. Only the original prepared reservation capability and its IDs are used. Job, operation, child, permanent binding and safe committed receipt are written in that order before Billing commit/hold/audit, followed by the existing queued audit. There are no producer writes after Billing commit. No transaction is opened or error swallowed here: the caller must supply the actual outer transaction and propagate errors for rollback.

Keyring identities are rederived from secrets after frozen-shape checks; a frozen same-ID replacement secret is rejected. Request keys and queries are validated by the existing bounded helpers. Raw client keys are not persisted; Billing and safe receipt use actor UUID plus request digest. The receipt's existing 24-hour projection is not a replay authority. Missing permanent binding for an unexpected Billing replay is fail-closed, not adopted.

## Verification

- Focused Vitest: 34/34 passed.
- Full web `tsc --noEmit --incremental false`: passed after final edits.
- Biome on both files: passed.
- Git diff and explicit new-file whitespace checks: passed.

Tests exercise the actual Identity owner checker over a controlled transaction adapter and the actual private prepared-capability scope implementation. They verify exact ordering, original capability identity, retained-key replay despite disabled readiness/invalid config/unavailable grant, repeated replay after Billing prefix, owner and membership rejection, missing retained keys, changed command, scrubbed/ambiguous/foreign bindings/status, unresolved scope rejection, invalid generation/config, unexpected Billing replay, invalid preparation, source-only dispatch, frozen-keyring forgery and error propagation at every write/audit stage. Failure tests assert no later action; they do not claim that a mock proves database rollback.

## Frozen SHA-256

- `apps/web/src/modules/intelligence/infrastructure/pilot-research-admission.ts`: `2c833a7a8806475c031ce9a945da0c1e654387b3bbdb39dec2d5f6dac9a7ee45`
- `apps/web/src/modules/intelligence/infrastructure/pilot-research-admission.test.ts`: `dcefc44b86c1bc41cd5a7405d560ab1df4b7c0dcc385e6c9eb1299fbf5eefc2c`

## Remaining gates

Independent exact-source review is required. Native SQL execution, deferred family guards, real rollback and concurrency/rotation races have not been exercised here. Actual route/runtime composition, provider dispatch and external readiness remain Root-owned integration work; this change intentionally does not bind default readiness or modify handlers, SQL, models, existing helpers or runtime composition. The caller must invoke the coordinator inside the actual transaction with genuine current context and the full server keyring.
