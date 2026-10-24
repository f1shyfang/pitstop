# Root independent review ledger

## Identity draft e835c14

Independent GPT-6.1 Sol medium reviewer `identity_checkpoint_review`: NEEDS WORK. Eight additional verified source findings relayed to Identity coordinator for Luna correction and independent re-review: lazy DB client bypasses verified remote TLS validation; stale bootstrap/selection publishes previous actor context; roster read separated from membership check; rejected stale client requests escape isolation; JSON parser buffers before size bound; bootstrap returns obsolete repaired preference version; valid selected workspace beyond first page is lost; member/audit pagination truncates at100. Known service brand/runtime bug was separately already acknowledged by cloud reviewer and excluded from this list. Pinned tests/typecheck passed but do not clear these findings.

## Signed-in verification harness

Author: GPT-6 Luna high worker `native_e2e_harness`. Independent GPT-6.1 Sol medium reviewer `e2e_harness_review` initially required changes: missing mutation Origin/Fetch Metadata; unrestricted target origin; sensitive auth traces; no-op preference assertion; nonconvergent partial/404 cleanup. Luna fixed these and a subsequent absolute-runner-path ownership defect. Final Sol re-review: CLEAN, no remaining confirmed blockers. Reviewer reran harmless attestation check, accepting the owned wrapper and rejecting unrelated process.

Verified setup only: standalone Clerk TEST user/session/token creation and exact owned cleanup; isolated Playwright Clerk setup; runner guards; syntax checks. Full app/backend journeys have not run and are not counted passed. Private credentials, sessions, reports and dependencies are ignored. Exact local test origin is127.0.0.1:3200; wrapper forces task-owned PostgreSQL test database. Member invitation/acceptance coverage still needs safe integrated evidence.

## Cross-domain source conformance

Independent GPT-6.1 Sol medium reviewer `program_contract_review` found explicit Creative/Billing composition obligations at Creative30e45fe: supplied Identity AppTx cannot be replaced by raw unsafe client; bytequota service absent; media routes/runtime unreachable; concrete storage/probe/materializer absent; stranded finalize/cleanup needs durable reconciliation. Root assigned exact ownership and transaction-aware quota interfaces in program.md and relayed to both domain coordinators. These remain open until actual code and tests prove closure.
