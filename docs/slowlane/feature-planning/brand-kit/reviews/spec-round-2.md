# Independent technical specification review — round 2

Reviewer `/root/spec_review`, separate from author `/root`. Date: 26 October 2026. **NEEDS CHANGES — one narrow migration clarification.** Full revised specification and PRD consistency reviewed, not only round-1 edits. Review is planning evidence, not implementation approval or test execution. Model routing inherited, not independently provider-verified.

Final reviewed SHA-256:

- tech-spec.md `71ccb155b197b3a1cb03c603038853b85b4218f0a4351dcfede62aa7f4cc399a`
- prd.md `0a1e178c8d98543a97545644d5afa91db255e9a596516bb1eb1f1318325f9204`
- coverage.md `8e31e94f0d039c6ba2cd020579efd10b51a8bcc5c7188895d365f5932c1a6a5f`

Read revised tech-spec.md, spec-dispositions.md, closed PRD and coverage. Source evidence from round1 remains the same pinned Brand/Creative/Identity objects; no claim that a newly proposed API already exists.

## Finding disposition verification

| Finding | Independent verification |
|---|---|
| SPEC-R1-1 | Closed. Existing workspace media_links is explicitly sole authority for logo/general/demo. New kit refs are product-only and no existing media constraints are widened. Existing workspace mutations affect inheritance in place and /kit logo delegates into the same finalizer. |
| SPEC-R1-2 | Closed. DELETE /pronunciation now explicitly clears workspace text/audio/confirmation/link with expectedRevision, key, finalizer and history; existing set/removeAudio/confirm semantics remain distinct. |
| SPEC-R1-3 | Closed. Raw product-kit GET has no embedded resolving preview and succeeds for active authorized product in either selling mode. Preview/capture own mode conflict; archived/foreign requests404. |
| SPEC-R1-4 | Closed. Proposed Creative-owned withLockedKitReferences is marked unavailable until independently implemented/reviewed/bound. It locks globally sorted unique IDs once across chunks, validates each version/usage tuple, supports optional omission under retained locks and required fail without inspect-to-lock gap. Duplicate same tuples reject; shared IDs in different usages are checked separately. Bounded rollback/retry leaves no partial snapshot. |

## Full-artifact consistency

BK1–BK13 map to typed/provenanced fields, palette and legacy guidance, ordered tone, exact/expired promotion, name-bound pronunciation, bounded existing refresh, editable product identity and mode/archive rules, strict override/reset resolution, producer-authorized assets/demo limits, immutable schema2 captures, tenant/receipt concurrency and distinct history/adoption semantics. No other unresolved scope or contract contradiction found. The archived-product aggregate observation is addressed by active-state plus archive-command tombstone representation rather than loading lifetime archives into every raw revision.

Source-adoption distinctions, new-file/module seams, parent/tenant storage constraints, supplied AppTx and lock order, migration allocation and truthful baseline, parser bounds, cursors, error states, consumer compatibility, observability, erasure and coordinated writer rollout are concrete enough for implementation planning. Existing native/storage/authenticated UI gaps are preserved as required future acceptance. Text-only capture cannot silently omit media to evade the new producer gate. Separate LinkedIn manual-context MVP remains independent; PDF/broader onboarding remains explicitly deferred.

Plan obligations remain: enumerate both legacy repository mutation paths and all route call sites for a single finalizer; assign Creative-owned extension and existing shared UI regions; include native multi-session/barrier tests and combined source pins; do not imply current provider/runtime acceptance. These are implementation planning duties under the reviewed design, not unresolved specification findings.

## SPEC-R2-1 — Medium — Clarify legacy confirmation migration without unversioned raw mutation

The migration says old name-unbound confirmations are “set unconfirmed” while retaining old raw values in adoption baseline at the existing revision. This can be implemented as a persisted confirmation clear at the same aggregate revision, making current raw state differ from the recorded baseline and bypassing the single-change finalizer invariant.

Clarify that legacy fingerprints remain unchanged in raw baseline/current data but are effectively unconfirmed because schema-aware matching does not accept name-unbound fingerprints. New confirmation uses the new fingerprint and normal audited mutation/revision. If persisted clearing is intentionally required, it must be a separate ordinary finalized change after baseline, never an unversioned migration rewrite. Verify no unrelated value changes and one baseline/revision history relationship.

No implementation, migrations, provider calls, browser mutations or tests performed by this reviewer. Only review files written. Full revised review required after this clarification; gate remains open.
