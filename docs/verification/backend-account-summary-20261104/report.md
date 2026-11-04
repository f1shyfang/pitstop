# Account summary verification

Status: VERIFIED locally; published as PR76 (https://github.com/f1shyfang/fastlane-proj/pull/76). New-head CI/build remains pending.

## Result

The public account-list composition spread an internal repository row and returned modeCapabilities plus credentialKeyId/ExpiresAt/RevokedAt beyond AccountSummary. The correction explicitly projects id/provider/displayName/handle/status/grantedScopes/capabilities and declares Promise<AccountSummary[]>. This is vault metadata exposure, not evidence that token bytes were returned.

The production diff is confined to one existing composition function and its type import. Capability calculation, credential inputs, array shape, current-member admission, repository SQL and internal scheduling/Planning consumers are unchanged. Database constraints support the field-scoped provider/status type narrowing. A type annotation alone would not remove extra JavaScript properties; the explicit object projection fixes the runtime leak.

Pagination remains a separate planned increment requiring ConnectionsClient continuation behavior. No schema, UI, provider integration, new response contract or architecture was needed for this correction. The independent reviewer approved mechanical alignment with the existing AccountSummary type.

## Shipping and workflow

PR74 merged into main as 4505b6b5fbe47a12fa34990ef4e8c3329cc7d8f4 at 2026-11-04T12:37:13Z. The exact head 1832ff6f passed all three CI checks; quality passed 1,779 web tests and production build with 40 static pages. An independent reviewer personally reran eight bound list tests. Watcher and merge evidence are retained here. Copilot's quota prevented its automated review; that was not treated as approval. These checks validate #74, not the new projection correction.

This increment started at 1832ff6f and rebased onto 4505b6b5, including unrelated Relay #73 already on main. Publishing source/tests were identical before/after rebase. Baseline: 228 passed, 15 skipped, 4 TODOs is recorded separately. Independent test ownership used a separate sparse worktree. Existing linked dependencies/direct Node 24 avoided installs; original dirty checkout remained untouched. No native database was started this turn.

## Evidence

Root and the independent test worker each observed the actual populated GET fail on four extra properties before the fix (root-red.log, contract-red.log). The tests are ordered before the fix in commit history. Expanded old-code coverage produced one failure and three passes (contract-expanded-red.log); the leak assertion failed while existing behavior checks passed.

The independent final suite passed four cases (contract-green.log): exact seven-field/nested capability response; ready/unconfigured/expired/revoked/missing/mismatched credential/disabled/unsupported/insufficient-grant reasons; owner/member/anonymous/revoked admission and tenant isolation; no durable changes. An inbox fixture expectation was corrected to insufficient_grant when only video.publish was supplied; independent review confirmed this matches existing policy. No production policy changed for that correction.

The implementation worker passed 48 focused tests covering the new regression, existing bound routes, Planning account options and scheduling (fix-focused.log). Root Next type generation and TypeScript passed (root-types.log); full web Biome passed 959 files with727 existing warnings and 26 infos (root-lint.log). Generated next-env.d.ts was restored. Initial worker checks without generated route types could not resolve RouteContext; normal typegen resolved that prerequisite without source changes.

Independent gpt-6.1-sol exact source/test review passed 5a5399f7, including the 12-line source diff and 313-line bound regression suite. Root affected-suite verification passed 232 tests in 34 files, with 15 skipped and 4 TODOs (root-portable.log). Skips are not passes. Independent gpt-6.1-sol artifact audit passed with notes at 60f7d1ca. Retained logs are actual command output, with trailing whitespace trimmed only.

## Proof boundaries and remaining work

Portable tests exercise real PGlite/Drizzle and database-backed Identity admission with a stub only for external Clerk identity. Synthetic provider settings and key material do not invoke providers. No live authentication/browser/provider or deployment acceptance is claimed. No new native precision/concurrency proof is needed for response projection; skipped native tests are not passes.

The next PR's canonical CI/build is required before a later merge. Linked-dependency local production builds are not a verified gate. No raw conversation transcript artifact is available; source, retained logs and tool observations support decisions.tsv. The reviewer is independent of implementation and test authors, within the same OpenAI model family rather than a different provider.

Principles applied: Boundary Discipline keeps internal credential state behind the public DTO; Test Behavior, Not Implementation proves the observable response; Separate Before Serializing Shared State gives independent tests their own worktree; Prove It Works requires root reproduction and final regression gates.
