# Independent cross-judge: existing-grant competitor recovery

## Verdict

Choose **candidate 1 as the base**, with the bounded grafts and corrections below. Retain its single evidence chain, closed current-observation protocol, derived per-meter applicability, and existing opening-backed allocation identity. Reject candidate 2's dedicated recovery pointer/backing/proof family for this MVP. It is viable, but its smaller impact on header selection comes at a larger enduring cost across births, archive preparation, proof construction, SQL verification, schema mirrors and readers. This is a design verdict, **not implementation GO or evidence of passing runtime acceptance**.

I read both complete design files, the full architecture grounding, repository/web AGENTS, the local architect/arena skills, the Codex adapter and architect red flags. I checked the relevant live source read-only. Only this judgment file was written. No source, database, provider or external-account mutation occurred.

Both candidates ran OpenAI Sol 6.1 with different reasoning efforts. This is an independent same-provider/same-model cross-review, not cross-provider or different-model validation. Independence does not establish implementation correctness.

## Current source reconciliation

The inspected worktree is `/Users/mf/dev/fastlane-cancel-native-20261104`, HEAD `a97803dcef3860725b3f29cc55fc5678c49d7289`, integrating main `972bbe41`. Both candidate designs name earlier inspected pins; their migration-collision discussion must be updated. The current journal now orders `0020_generated_output_terminal` followed by `0021_pilot_competitor_archive_lineage`. The latter was renamed without content changes in the integration. Do not keep describing the number collision as unresolved, reserve a number on the old chain, or edit an applied migration. The new recovery migration must follow the actual current journal and preserve canonical SQL/schema parity.

The supplied grounding remains substantively applicable: enrollment returns the matching grant before recollecting; there is no existing recovery command; v1 evidence is original-cutover evidence; capacity projection validation uses global latest; storage arithmetic includes generated-output allocations. No design candidate is already implementable merely by calling the installed collector.

## Rubric scoring

Scores are architectural completeness/fit out of five, not test results.

| Criterion | Candidate 1 | Candidate 2 | Judgment |
| --- | --- | --- | --- |
| Truthful current observation, no historical fiction | 5 | 5 | Both preserve enrollment history, explicitly observe current inventory, accept truthful over-limit occupancy, distinguish archived observations, and invent no create requests or lifetime usage. |
| Single Billing authority, narrow deep API, opaque AppTx | 4.5 | 4.5 | Both expose one owner command and preserve private transaction-bound scan authority. Scanner extraction/new internal modules are implementation choices, not prerequisites. Neither may turn AppTx into an escape-hatch cast or confer authority with a brand alone. |
| Same grant/slot, unrelated pointers/versions, future storage/terminal under retries/races/revoke | 4 | 4 | Candidate 1 explicitly repairs the load-bearing global-latest problem; candidate 2 avoids it by leaving the chain untouched. Both specify future storage and terminal proof, but neither explicitly closes the revoke test matrix. Both need that finite acceptance addition. |
| Smallest coherent immutable forward SQL, no drift | 4 | 3 | Candidate 1 changes shared applicability and closed protocol validation, but reuses existing birth/proof identity. Candidate 2 adds two tables, usage pointer, generation fields/backing, proof encoding and ordinary archive branches. Its semantic isolation is real, but it is not the smaller complete system change. |
| Finite observable native failure/COMMIT acceptance | 4.5 | 5 | Both require atomic failure and post-COMMIT response. Candidate 2 more clearly covers operational rollback after acceptance and owner UI evidence. Neither has executed these gates. |

## Source feasibility and structural tradeoff

### Candidate 1's central change is coherent, provided it is complete

`apps/web/src/modules/billing/infrastructure/pilot-schema.sql:531` selects the globally latest header. At `:558`, pointer adoption requires global sequence old+1 and global predecessor=old pointer. A competitor-only successor cannot work with either rule left intact. Candidate 1 correctly replaces both with latest applicable snapshot and previous applicable snapshot while retaining immediate global chaining in the header validator. Applicability derived from snapshot presence avoids another synchronized meter list. For old five-meter v1 histories, this query yields the same effective latest header, so the old behavior has a clear compatibility argument.

The candidate must preserve the distinction between acceptance and later live updates: adoption is snapshot-exact; a subsequent same-pointer update checks live allocation sums, not historical accepted counts. Existing initial placeholder and unavailable conservative-bound branches must retain their meaning. The generated-output sum in `pilot-schema.sql:588` onward stays in the shared arithmetic path. Changing lookup alone, dropping successor checks, or refreshing all usage rows is not this design.

The change reaches every capacity meter's pointer guard. That is the main accepted risk, and it requires native same-grant future storage and terminal tests, including other unavailable capacity rows and unchanged original storage pointer. It does not require building generic reconciliation UI or exposing arbitrary meter/protocol choices.

### Reuse is material, not merely nominal

The generation-1 birth validator at `pilot-schema.sql:1203` already binds `opening_capacity` to the exact immutable entry, quantity/classification/resource and header birth operation. It does not require that entry's backing kind be `precutover_inventory`. A new closed current-observation entry branch can therefore reuse that exact birth family once entry/header completeness validation is extended.

The capacity-effect proof at `pilot-schema.sql:1436` onward already includes backing, opening header and entry ordinal. The no-current-effect archive branch at `:1373` already permits an opening-backed used generation with real predecessor/current resource versions; current domain row, committed receipt and audit are separately checked. Eager active births avoid the repository's lazy no-allocation fallback, which deliberately filters `precutover_inventory` at `pilot-repository.ts:801`. Do not widen that fallback to make recovery work.

Candidate 2 changes all those identity surfaces: backing unions at `pilot-ports.ts:188` and `:237`, generation selection/prepared view around `pilot-repository.ts:718`, SQL backing checks/birth logic and effect-proof JSON. Its design acknowledges that work accurately. Keeping storage's latest-header guard untouched is an advantage, but not enough to outweigh another durable evidence authority and proof representation for a one-shot capability that can use existing immutable entry identity.

### Candidate 2 has a concrete sketch mismatch

Its proposed Identity purpose `pilot.competitor-current-inventory-recovery` exceeds the existing `identity_operations.purpose varchar(32)` at `modules/identity/infrastructure/schema.ts:280`. Candidate 1's `pilot_competitor_recovery` fits. Use a short closed purpose and extend the existing purpose check/canonical hash verifier; do not widen the column solely to preserve a sketch name. Candidate 2's recovery table being called a “header” in one invariant is also a prose inconsistency to remove if retained as an alternative.

## Grafts and required corrections

1. **Graft candidate 2's explicit first-archive observation binding.** For a recovery-backed-by-opening entry, require the immutable entry's observed source version to be no greater than the actual previous resource version; current version must equal previous+1 and retain ordinary real receipt/current row/audit checks. Candidate 1 says existing archive works after edits, which is broadly feasible, but the current no-effect SQL branch does not itself compare entry `source_version`. Preserve ordinary v1 proof bytes; using the same opening identity does not require a new recovery proof family. Test immediate archive and edited-then-archive. Do not treat a caller-declared predecessor as source evidence.
2. **Graft candidate 2's post-acceptance operational rollback rule.** Disable the new action or roll forward fixes while keeping readers/writers compatible with accepted current-observation evidence. Do not revert to a binary that cannot understand the new protocol, erase evidence, or undo occupancy as compensation.
3. **Graft candidate 2's concrete owner-journey gate.** One isolated browser/native path must show explicit owner action, observation wording, pending/retry, committed result, refresh and unchanged historical receipt after later archive. Read-only GET must not collect. No provider is required. This complements SQL evidence rather than replacing it.
4. **Add the missing revoke conservation gate to the base.** On the recovered same grant, prove revoke does not erase the slot or evidence, new admission remains denied, and already-authorized storage/generated-output work can follow existing settle/release rules exactly once with original bytes and credits. Include recovery versus revoke ordering through the grant fence. Do not invent a new commercial or advanced Identity policy: preserve existing distinction between new growth and existing-effect completion. Explicitly state whether a first recovery on an already-revoked grant is allowed as occupancy recognition or rejected; choose consistently with existing policy, and verify no admission is enabled. Exact authorized replay should remain historical and cannot reopen growth.
5. **Refresh migration/source pins and separate proposed work from existing facts.** The actual ordered chain is now resolved. Clean-install and representative upgrade tests remain necessary; integration is not native execution evidence.

## What to subtract or leave optional

Do not graft candidate 2's dedicated usage pointer, recovery tables, generation backing or new effect-proof family into the chosen header model. Combining both would create two acceptance authorities.

Do not make a new SQL source function, fingerprint-v2 redesign, private scanner extraction, import-lint framework, or unrelated ownership cleanup an automatic recovery requirement. Essential requirements are exact current source coverage/version/classification/fingerprint agreement, one Billing authority, finite exhausted scan, and truthful closed provenance. Reusing existing bounded scanner mechanics and existing source fingerprinting with verified parity is preferable where it meets those requirements. A new fingerprint or source function is justified only by demonstrated inability to validate parity/completeness safely with the existing representation. Existing v1 hash bytes must stay unchanged. Intelligence remains owner of source semantics even if Billing SQL verifies them.

The existing issuer already proposes/enforces 10,000 entries and a 10-second deadline (`pilot-repository.ts:1513-1521`). Reuse those server-owned mechanics when practical; benchmark and document actual native fit. These constants are existing implementation context and candidate proposals, not newly negotiated product acceptance requirements. Never turn exceeding a budget into verified zero or silently partial evidence.

Keep eligibility narrow to the requested storage-only missing-binding cohort with no prior competitor accounting lineage. Do not add requirements to commercial/supplier/advanced Identity systems. Existing safety policy checks can remain, but they do not authorize building those deferred systems.

## Verification status and stop condition

Read-only source inspection supports candidate 1's structural feasibility; it does not prove SQL validity, race freedom, migration upgrades or native owner reachability. Both candidates correctly disclose this limitation. No acceptance tests were run in this cross-review.

The finite implementation proof must establish: one real committed current observation on the original grant; unchanged grant/slot/history and every unrelated usage field at acceptance; ordinary later storage plus integrated generated-output terminal settlement; version-bound competitor continuation; exact replay and bounded races; zero/over-limit behavior; failure after evidence/birth/projection and at actual deferred COMMIT; and revoke conservation. Run one complete passing set and stop unless a subsequent change/failure creates a new concern. A mocked pre-commit success is not COMMIT evidence.

The architecture can now be synthesized around candidate 1 with these grafts. This judgment grants no implementation or external-write authorization.
