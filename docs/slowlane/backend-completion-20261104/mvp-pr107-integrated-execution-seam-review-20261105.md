# PR107 integrated execution seam review

Verdict: PASS for the bounded integrated source delta at `672944195b44670913231d7b6cbcd6e24ef6869a`, contingent on successful current-head required CI. No substantive integration finding. This does not activate a provider or establish W01/browser or whole-backend acceptance.

Read-only checkout: `/Users/mf/dev/fastlane-grant-recovery-boundary-20261105`, clean worktree. Compared the actual eight-file delta against main `69e434034a358e8834270eb4891345c57155d3df`; inspected the legacy repository guards, embedded regression additions, native-suite registration and unchanged execution pins. No native/browser/provider/source/index effects or new tests were performed in this bounded review. Root retains the native lease.

## Merge and pins

The merge has parents `990a9eeb` and `69e43403`. Independently compared complete trees: HEAD and990a both `ca9baa918a8b84c92ea907ea01e48fa68754858f`; main69e and previously reviewed28ac both `38ed1c24e52a7d8c26f31af5e9c2b571d42d9736`. Thus the conflict resolutions introduce no additional tree change to the candidate and the main squash is exactly the reviewed foundation tree. Whitespace check passes.

Exact retained SHA256 pins independently verified:

- execution source `30a01c5fea22b0ee427325bb2b57a5e759acf40e0b1215ce0c11029ec557bc5d`;
- controlled execution tests `c67345acb27d863e534406eb5d9cdfa0057726d47f9f3bcf0c9cdeb10d7a9e34`;
- execution native tests `9193e3172d384200c2b03a9fd491d8cf8212b1665eaf62ed348f6067c5a01947`;
- canonical legacy-isolation native tests `a83dcb422463561ca0a56f33414ec01b561c3c73f14493a7eaaa1061fc7d484c`.

The source-only service review and my actual21-case execution native acceptance remain applicable to those identical files, with their explicit proof limits and first RED preserved. The root-reviewed11-case isolation file remains identical to its reviewed pin. The combined current-head64-native PASS,295 portable PASS/68 native SKIP, types PASS and six-schema/session cleanup are root-reported execution evidence, not newly run or independently observed database proof in this review.

## Integrated seams

Legacy discovery selects only accounting_protocol=legacy. Expiry queue/running branches are correctly parenthesized under that filter. Direct claim, terminal locking, revocation/failure/expiry/finalization and reconciliation mutation predicates also require legacy. Same-scope active pilot jobs return an explicit conflict before reuse/cancellation; direct user cancellation returns a deliberate unavailable error instead of claiming success or mutating pilot accounting. A different legacy scope remains supported. The legacy INSERT relies on canonical default legacy, while the new service uses canonical admission/authorization. Read-only status/history may still display pilot jobs; they do not acquire execution authority.

Producer privacy/competitor invalidation remains intentionally protocol-independent. Isolation must not remove cancellation/erasure effects from pilot rows. Embedded tests explicitly preserve this distinction and refuse pilot worker/provider/Billing dispatch, while canonical native tests use genuine admission and authorization rather than hand-inserted fake accounting families. The embedded fixture's marked pilot rows are explicitly only selector/mutation boundary tests and are not offered as canonical admission proof.

The fact-persistence extraction is unchanged from the reviewed source execution candidate. Legacy finish retains its fence/type/provider checks and legacy-only terminal UPDATE; pilot terminal accounting remains with the new service and real registered Billing verifier. No new production composition, default readiness flag, provider selector activation or schema migration is added by the eight-file delta.

The existing native CI step now names both exact new test paths: pilot-research-execution.postgres.integration.test.ts and legacy-research-protocol-isolation.postgres.integration.test.ts. They inherit required=true, exact database URL inputs, attested CI PostgreSQL address, serial file execution, existing canonical fixture/cleanup behavior and the preexisting five-minute step budget. Neither new suite silently skips when REQUIRED is set without its URL. Existing protocol/admission/Billing native suites remain in the command.

## Current CI observation and limits

Read-only connector observation for exact672944 head: quality CI41967224466 in_progress, native41967224528 in_progress, image41967224358 completed success. This is a point-in-time status, not a final merge gate or claim that pending jobs passed. Root should retain required current-head checks before merge.

The existing dispatch authority cutoff is acknowledged authorization COMMIT; cancellation after it may race actual HTTP. Unknown/lost authorization acknowledgment makes no HTTP, unknown provider outcome retains a hold, and recovery never resends. Retained private result handles and original-prefix reconciliation do not manufacture lost provider evidence. Live Tavily behavior, durable result recovery, default authenticated API/UI composition, broader privacy/retention readiness and downstream Planning activation remain outside this unit. The ownership-revocation native fixture proves a guarded SQL owner transfer plus old-member removal, not an HTTP Identity transfer journey. No W01 failed run is reclassified by this review.
