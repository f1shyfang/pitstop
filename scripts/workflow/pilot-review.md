# Technical content pilot review

[Product epic #15](https://github.com/f1shyfang/pitstop/issues/15) remains open. **Brand-only and retrieval remain off.** No live providers, embeddings, paid generation or external publishing were used. Staging and release still require separate authorization.

## Integrated changes

The [merged plan](pilots.json) records the review base, exact heads, ordered merge commits and the product tree verified by local CI. The [checkpoint](checkpoint.json) retains the original receipts and records each verified replacement of a tracked file. Follow [the reproduction instructions](README.md#check-the-merged-tree) in a full clone.

Before integration, all nine original heads reproduced [the draft checkpoint](https://github.com/f1shyfang/pitstop/tree/149fcbedb4946be7cfb15b1c949a171c8b99ee41/scripts/workflow) at main `12bfbcbf` and tree `bd93cd38`. The 49 intervening main commits through `129947c6` included the Brand expiry fixture (#265) and chat history and media changes (#318 and #313). The remaining replacements came from #267, #269, #268, #270 and #266. The shared Brand client retains the editable profile and the development-only PDF controls. While verification ran, [#243](https://github.com/f1shyfang/pitstop/pull/243) added typed grant, model and superseded-run contracts, application ports and [production decisions](../../docs/social-production-decisions.md). Its approval register is empty. The checkpoint pins its exact upstream Social contract blob. The pilots do not change the reserved contracts, migration history or lockfile.

| PR | Result of integration review |
| --- | --- |
| #267 | Reconciled #316 with the shared PostgreSQL 18 diagnostic ordering. The scratch model retains the statement equality check and reports the ordering adjustment. |
| #269 | Industry defaults and claim advisories remain editable and session scoped. |
| #268 | Corrected the tally when an edit matches another offered value. Accounted for Next.js loopback URL normalization while checking the actual Host, port, origin and workspace. |
| #270 | Broke equal-overlap ties by exact occurrence ID. Reversing Unicode IDs no longer changes the score. Both platforms remain on hold. |
| #275 | Bound credit settlement to the exact request and accepted quote. Confirmation rechecks earlier conflicts even when starting a separate draft. The worker remains private and unscheduled. |
| #278 | Controlled HTTP exercises repeat ticks, lost responses, revoked grants and cancellation. No live account or scheduler was involved. |
| #271 | Only approved Brand facts and review drafts are available in memory. Scheduling and publishing are rejected. |
| #272 | Rendered and decoded the silent 12-second example offline. The example uses fictional claims. |
| #266 | Bound consent checks to the saved brief revision and confirmed context. The disabled rehearsal checks the subject again and audits operations and allocations. |

## Local integration evidence

The nine merges took main from [`073e9078`](https://github.com/f1shyfang/pitstop/commit/073e90787bd170d97749f951bd917aa548916d08) to [`6cbbe299`](https://github.com/f1shyfang/pitstop/commit/6cbbe2999450dd29eb15f9ad944f81f5bc02e8ab). Each first parent, second parent and resulting tree matched the local sequence. The reviewed product tree is `92c10653ce615c6ce8bf992ac7b986c03a9d2e61`. Node 24.22.1 and pnpm 12.14.0 ran the frozen installation. Counts below overlap.

- All three single-worker web shards passed on the updated base with separate PostgreSQL 18 databases. The totals were 5,753 passed, 1,098 skipped and two to-dos. Shard 3 used a memory-backed checkout of the same Git tree. The broader suite includes opt-in database and browser tests. A skip supplies no readiness evidence.
- All 403 focused tests ran without skips. Social workflows accounted for 83, private outbound for 78 (26 native), Brand and Studio for 167, and the app, chat and pilot guards for 75. The disabled fixture used simulated identity. A separate offline preflight rejected a missing stage host, a spend cap and a non-private evidence location.
- PostgreSQL 18.7 with vector 1.0.0 and pgcrypto 1.4 passed fresh and repeat migration, catalog parity across 289 tables, two negative controls and all 49 historical prefixes. No statements failed and no semantic differences remained. The journal SHA-256 was `d670d97dd06b849047dee76ee329aefe4a1620a034db5e31e28a4f76d7116740`. A fresh database contained zero rollout rows and false defaults for both modes.
- Synthetic dataset and social CLI rehearsals exercised missing costs, coverage and quality scoring. Neither platform has held-out acceptance. The six in-memory MCP tests and six offline renderer tests passed, including decoding 288 frames of silent 1080p video.
- All five controlled Instagram worker scenarios passed together after early media preparation failures under load. Tests kept their original timeouts and assertions. No Meta requests were made.
- The shared packages passed 109 tests with six skips. Two setup hooks initially timed out under load. The same workspace command passed on one CPU. The frozen install, project sync simulation, both TypeScript checks and the production build passed. Lint passed with warnings. The chat tests still emitted a timer warning.
- The Linux AMD64 dataset worker built locally with the checked-in Dockerfile before #243. Docker Desktop was then paused. For the updated tree, rootless Buildah used a temporary Dockerfile that precreated the fonts directory and ran APT as the single mapped container user. Image inspection confirmed the `node` user and worker command. No image was published or worker started.
- The 20 workflow tests include rejection of unexpected merges, reserved edits, evidence changes and successor drift. Both checkpoint commands reproduced byte-identical reports across two runs.

The local candidate before #243 was `503046942c4e76dd70a88e353fecb267616e41c9`. One media test reported an unhandled stale-lease rejection under load. The unchanged file passed three times on fresh databases. The dependency scan hit the checkout deadline on disk and passed in a separate memory-backed checkout. Both affected shards then passed in full. After #243, ten local schema checks also covered owner fields, model identities and obsolete draft data. Database migration and parity inputs were identical across these two candidates.

## Historical draft evidence

| Draft | Checked locally |
| --- | --- |
| [#266](https://github.com/f1shyfang/pitstop/pull/266) | A simulated actor read the exact X subject twice. The test observed no rollout rows, model calls, quotes, holds or ledger changes. Missing configuration and revoked write access blocked the rehearsal. |
| [#267](https://github.com/f1shyfang/pitstop/pull/267) | PostgreSQL 18.7 with pgvector and pgcrypto passed fresh and repeat migration, a 289-table model comparison, two negative controls and the 49-prefix history audit. |
| [#268](https://github.com/f1shyfang/pitstop/pull/268) | 126 tests exercised Brand review, local PDF extraction, corrections and permission checks. This development path requires isolated Linux tools and a specific loopback workspace. |
| [#269](https://github.com/f1shyfang/pitstop/pull/269) | 160 tests covered session-scoped profile guidance and advisory review in Studio. Reload clears the guidance. |
| [#270](https://github.com/f1shyfang/pitstop/pull/270) | 15 dataset tests passed. Both platforms remain on hold even with perfect synthetic inputs. No live quality or cost claim follows. |
| [#271](https://github.com/f1shyfang/pitstop/pull/271) | Six MCP protocol tests used in-memory sessions and storage. No network listener or installed integration. |
| [#272](https://github.com/f1shyfang/pitstop/pull/272) | Six Node tests and visual review covered the 12-second silent 1080p example. |
| [#275](https://github.com/f1shyfang/pitstop/pull/275) | 77 private outbound tests included 25 native cases with fixture credits. Only saved work can resume. No app route, scheduler or live model. |
| [#278](https://github.com/f1shyfang/pitstop/pull/278) | 149 portable tests plus five controlled PostgreSQL 17 scenarios across local runs. Invoked worker ticks directly with simulated HTTP. Lost responses, revocation and cancellation produced no duplicate publication. |

On main `12bfbcbf` the combined product tree `bd93cd38` passed a frozen install, lint, TypeScript, production build and 256 focused web tests with no skips. The focused run used separate loopback databases for social and private outbound. The 108 runnable shared-package tests passed across runs. The dataset infrastructure suite needed one worker after a setup timeout. The dataset worker build used a temporary Dockerfile with the local CA mounted during installation, merged copy layers and an explicit pnpm application directory. Its output stayed local. The PostgreSQL history run passed from scratch after freeing disk space.

Counts overlap with broader CI. These results cover local behavior only. For each separately gated product decision, record who owns it and what evidence they reviewed.

## Decisions requiring people

| Decision | Evidence to collect before making it |
| --- | --- |
| X Brand-only | Use the [disabled rehearsal](staging.md#signed-in-rehearsal-with-both-modes-off) first. Record identity, subject, access and read-only evidence privately. A separate decision covers approved calls, spend, settlement, export and rollback. |
| X retrieval | Confirm recording permissions, reconciled cost, two or more eligible examples and quality approval. Repeat with its own budget and prove source revocation and rollback. |
| PDF and website extraction | Have authorized owners correct suggestions against the source. Ask an independent reviewer to count accepted fields, corrections and rewrites. Record unsupported documents and failures too. |
| Industry guidance and Guido | Ask the author to set a default voice, review a questionable claim and change task with an unsent draft. Observe unwanted insertions, lost edits and confusing advisories. Test sending only in a separately authorized session. |
| Private outbound | Use fictional prospects until data rights and permission checks are reviewed. Require a private host, approved pricing and independent evaluation before considering live execution. Never send messages from the rehearsal. |
| Free generator | Compare a sample-only experience with a capped signed-in trial using static examples. Ask what the visitor expects to save and who should fund usage. Require product, Billing and abuse-prevention decisions on eligibility, caps and retention before providing access. |
| Launch clip | Show the single silent concept privately to intended viewers. Ask which feature changed, what they would do next and whether they would use this format for their own release. The illustrated claim is fictional. |
| MCP | Review workspace authorization, allowed facts and draft visibility with owners. Keep scheduling and publishing unavailable. Durable writes need replay protection and a transaction that checks current permissions. |
| Instagram | Ask which reviewed tasks users would delegate and what must stop unattended execution. Verify cancellation, reauthorization and duplicate prevention with controlled providers before considering any live channel. |

Record dates, sample sizes, disconfirming feedback and named decision owners outside Git. Never infer demand, data rights, rollout permission or product quality from synthetic results.
