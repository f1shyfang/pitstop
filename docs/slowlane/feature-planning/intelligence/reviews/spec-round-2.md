# Independent technical specification review — round 2

Reviewer: `/root/spec_reviewer`, independent subagent separate from author `/root`.
Date: 26 October 2026 Australia/Sydney. Planning-only full re-review; no code implementation, runtime tests, migration, provider call or live effect. Launch inherited routing; actual backend model/effort not introspected or certified.

Reviewed SHA-256:

- technical-spec.md v2: `708e811398644e79d3aed7570da40b7dda9bdbf66dcce1a305c7404c4bd82ad9`
- prd.md: `caadcb0d360200ab2552e60f369e070125f130b9f9e60fd2ec97b1cb01a00fe4`
- source-and-coverage.md: `b5600c5f5c49c131caae0473b6eb363e4d4099c030c1968d2d8dd065e59b36d7`

Read actual full revised specification, PRD, inventory, prior review and author spec-dispositions.md. Rechecked I actual runtime/provider-config/worker-runtime environment readers, evidence handler/manual creation contract, recovered Radar client and research-worker Billing lifecycle; R actual Identity service capability exports and Billing supplied-transaction proof/quote/settlement source from round 1 remain the comparison evidence.

## Verdict

**PASS — zero findings; zero unresolved findings after a full independent technical-specification re-review.** Implementation-plan authorship may begin. This closes the document design gate only; it does not admit the blocked implementation, approve producer amendments, certify runtime behavior or enable live research.

## Round 1 finding validation

| Finding | Independent disposition |
|---|---|
| INT-SPEC-01 | Closed. S3 now explicitly supplies kind plus constrained sourceClass, manual trend windows/limitations, immutable classification on correction and honest legacy defaults. S6 requires persistence/filter/invalid-origin tests. |
| INT-SPEC-02 | Closed. Radar/capabilities preserve the actual legacy client DTO and opt into v2; unsupported views reject; recovered and migrated callers are tested separately. One-target tightening also makes old multi-target refresh explicitly unavailable instead of partially dispatching a misleading scope. |
| INT-SPEC-03 | Closed. Exactly one target/provider call/job/reservation removes ambiguous aggregation. Separate explicit user commands expose separate jobs/cost outcomes. The prepared→sent transaction rechecks owner, cancel state, lease, inputs, config and reservation, defines the authorization linearization point, and forbids repeat dispatch after sent. Quote/proof producer approval remains correctly blocked. Tests cover stale legacy multi-input denial, separate known/unknown jobs and pre-send revoke/cancel/crash recovery. |
| INT-SPEC-04 | Closed. Exact META_AD_LIBRARY_ACCESS_TOKEN/TAVILY_API_KEY and nonsecret readers match source. Proposed shared validated config/fingerprint removes divergent capability/transport readiness; wrong-name/missing config tests are explicit. |

## Full-review checks

All PRD AC1–AC15 remain traced to concrete design sections and future proof. Reviewed tenant/owner/member authority, same-AppTx workspace/domain lock ordering, idempotent receipts and redaction-aware replay, current citation and opportunity version fences, manual trend/review provenance, bounded discovery, result versus settlement states, unknown usage without capture/release/repeat dispatch, narrow revoked-terminal reconciliation, consumer correction/redaction acknowledgements, tombstones/retention/backup limitations, client switch and stale-response isolation, endpoint compatibility, migration recovery manifests, observability, tests and staged rollout/kill switch.

The one-call design remains consistent with the PRD's explicit selected-competitor research journey: users select one competitor per command and may explicitly repeat for another; there is no hidden fan-out. No synthesis capability or provider success is invented. S1's prohibition of external network under locks applies to recovery lookups as well: implementation must stage any provider lookup outside the supplied transaction and fence its eventual settlement commit. Historical test results are not treated as current evidence.

Root-owned fresh/upgrade migration manifests, Billing discriminated proof amendment and approved catalog, Planning Strategy mount/invalidation consumer, backup restore suppression/retention, live provider rights/configuration and authenticated browser/native integration proof remain implementation/activation dependencies. Their absence is stated as blocked rather than replaced with fictional exports or passes. These are not waived review findings.

No new findings, rejections or deferrals of document defects. The author must still obtain an independent implementation-plan review and a final cross-document consistency review; this report grants no implementation authority.
