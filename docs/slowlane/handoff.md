# Resume pointer

Read program.md, domain-brief.md, ui-ownership.md and .slowlane/cloud-resolved.json. Goal remains active until all ten backend domains are implemented and meaningfully tested. User explicitly says keep managing cloud chats without waiting for further permission.

## Routing and current phase

Ten authoritative cloud workers on hostId durable, named Slowlane: <domain>, are active. PRD, spec and implementation-plan authors AND independent planning reviewers must be GPT-6.1 Sol medium. Implementation workers must be GPT-6 Luna high; code reviewers independent GPT-6.1 Sol medium. Earlier Luna planning drafts were superseded and rewritten by Sol. Root sent conditional GO to every domain after passing reviews. Identity implements shared foundation first; other domains can implement private modules/APIs/schema/tests against explicit ports, then align contracts. UI function-region ownership is granted in ui-ownership.md. No further blanket wait for root or user after reviewed plans.

All ten actual plan gates are now closed and all ten workers are implementing, reviewing or fixing. Performance and Provisioning received after-start catch-up plan reviews, amendments and independent PASS at b290670 and efdf2bb; do not claim those were preimplementation approvals. No domain is yet accepted complete. Poll exact worker handles for current evidence; do not restart active workers just because a snapshot times out. Root independent Sol program review found payment/dispatch/metric/retention/worker contract gaps; binding decisions are in program.md. Implementation obligations still require code and tests.

## Branches and integration

Root branch MichaelF/slowlane-backend pushed to https://github.com/f1shyfang/fastlane-proj . Cloud branches MichaelF/slowlane-<domain>. Fetch origin and inspect actual trees/commits; only integrate implementation after independent review plus meaningful evidence. Cloud workers are responsible for persisting and pushing their own domain artifacts. Root resolves shared file function-region merges and Drizzle journal/snapshot integration and re-reviews final code. Do not silently omit migrations.

## Verification setup

Local native PostgreSQL 18.6 test database: postgres://mf@localhost:5432/slowlane_backend_20261025 (localhost, task-owned isolated database). Baseline migrations 0000/0001 applied successfully; only users and migration ledger tables exist currently. Baseline tests passed: 6 env + 8 web tests. Existing Neon env files still target production; never migrate with default env. Explicitly set DATABASE_URL and DATABASE_URL_UNPOOLED to the local task DB for native verification. Root owns integrated native multi-connection DB tests and UI verification.

Cloud native PostgreSQL setup repeatedly fails because only UID 0 is mapped, user switching/chown/unprivileged namespaces are denied. Root told all workers to stop repeating those attempts and use PGlite/embedded tests where supported, plus produce real postgres.js/Drizzle integration tests runnable via TEST_DATABASE_URL. Root will run those on native PostgreSQL. Do not bypass sandbox limitations or mistake embedded/unit tests for native multi-connection proof.

## Chat cleanup and local files

Superseded local domain chats are stopped/archived. Ten empty ChatGPT creation placeholders and three completed cloud setup chats were audited/archived; all ten durable domain workers remained active afterward. Historical client IDs in cloud-threads.json are not coordination targets. No implementation GO should be sent to archived local chats.

Preserve unrelated auth screenshots, docs/verification/2026-10-25-deployed-auth.md and generated next-env.d.ts diff. Three untracked local domain PRDs (advertising/brand/creative) were produced by superseded local tasks; do not commit them over cloud-authoritative plans or delete without inspection. Root has not implemented backend code itself.

## Next actions

Current root verification worktree is detached at /tmp/slowlane-identity-e835c14, with real dependencies, containing draft Identity2fe6c95 plus Brandc2b0605 and Creative30e45fe. This is not accepted integration. Native Identity fixture fails before tests; two source findings remain at2fe (bootstrap preference concurrency and authorized empty member page). Identity is fixing/publishing. Planning70be09e native checkpoint executed two tests: one schema pass, concurrency failure because reserve().begin does not exist. Exact evidence and open obligations live in verification/native-checkpoints.md and root-review-ledger.md.

Update: combined verification worktree refreshed through Identity56194fa; old2fe findings closed. Native4/5pass with new fixtureenv-lifetime failure; root sent exact fix. Planning18d26e2 now2/2nativepass after correcting actual JSONB replay shape bug. Advertising6db41eb1/1nativepass (claims/lease/fence); Billing7ecb09d1/1nativepass (credit contention under stubauth). None imply domain completion. Second detached browser worktree /tmp/slowlane-identity-browser-c5ebf85 now includes Identity56194fa and root harness9776798, real deps, test-only restricted env. App wrapper exec session47916 owns127.0.0.1:3200; native test DB migrations applied. Temporary uncommitted next.config skipProxyUrlNormalize:true avoids proven Next/Clerk self-proxy; Identity cloud tasked final reviewed fix. Clerk setup/cleanup passed but backend journeys blocked on client-trust test email flow; member_e2e_harness updating +clerk_test addresses/code. Do not start competing port3200 server or expose restricted keys.

Reviewed signed-in test harness is committed under .slowlane/e2e-tools. Clerk TEST setup and cleanup passed; actual app journeys have not run. It forces127.0.0.1:3200 and local test_slowlane_backend_20261025, validates owned runner PID, and refuses arbitrary targets. Root still owns full signed-in persistence and native multiconnection verification. Do not substitute mocked browser fixture tests for those gates.

Monitor ten durable cloud handles; fetch reviewed branches; inspect/publish Identity's exact contracts.md early and relay to dependents. Confirm Billing adds purchase-payment contract separate from credits and Creative owns dispatch. Integrate reviewed planning/implementation in dependency order, run native DB tests and full lint/typecheck/test/build plus real UI journeys, fix through Luna workers/review Sol gates. Missing live external credentials block live proof only; build real configurable provider adapters and deterministic transport tests where protocols are known, report supplier identity/protocol gap honestly.
