# Coverage and source inventory

Planning only, 26 October 2026 Australia/Sydney. Source access succeeded through git clone; GitHub contents probes for root AGENTS.md and PRODUCT.md on the default starter returned 404, not a repository permission failure.

## Immutable baseline

- Published `main`: `61486fb99e470f2a72a39458cdc6be040989d7d4`; planning branch starts here.
- Default `MichaelF/copy-webapp-template`: `eaae7b4b8094db91cfeb40950d5f0081ae82d206` (starter, not product baseline).
- Recovery evidence: `a5c241ceba6356bc995dfdf9f15e3477ca0f8390` on `MichaelF/slowlane-recovery-integration`. Copied evidence files preserve exact inspected bytes; this does not adopt their implementation.
- Creative branch recovery `02b8757b0320bf94a5392846c8d8b42bd92e85c5`; runtime checkpoint `94a0ce048925cbdde94adfa5bad26b75cca06cd3`. Billing facade is documented in recovery evidence; its reported reviewed producer pin is `c8ed3b58359211029aebaffe31629667dc2258cb`.
- No root AGENTS.md exists at product baseline. Read apps/web/AGENTS.md (read current Next guides before future code edits); no implementation code is written here. Read PRODUCT.md: preserve design, Clerk, browser fixture distinction, no fabricated external effects.
- Seed paths `docs/slowlane/domains/creative/linkedin-outbound-generator-prd.md` and `linkedin-outbound-generator-tech-spec.md` absent from fetched branch histories (`git log --all -- <paths>` empty). `git grep -i -E 'outbound|validation.cache|evaluation.trial|prospect'` over recovery src and Creative docs returned no matches. Absence applies to fetched published refs, not unseen chat drafts.
- Inspected actual UI source `apps/web/src/components/fastlane/{studio,data,app}.tsx` (data.ts), PRODUCT.md and committed studio-mobile.png. Screenshot shows older Senna naming; source/PRODUCT use Relay. Screenshot is historical rendered evidence, not current browser acceptance. No authenticated reference session or current runtime browser run is claimed.

## Exhaustive scoped checklist

All rows are inventoried, not implemented. PRD IDs define complete required behavior.

| Feature/subfeature | Existing behavior/evidence | Required delta / dependency | PRD |
|---|---|---|---|
| Entry, navigation, truthful availability | studio.tsx catalog, generic Builder, fixture credits and disabled plan-ended Generate; no outbound entry | Dedicated text-only route/entry; preserve visual language; frontend ownership assignment | A1,A10 |
| Prospect identity, context, provenance and brand versions | No scoped prospect model in inspected sources; Brand owns product knowledge | Manual prospect records and immutable context revisions; authorized Brand snapshot contract | A2,A3 |
| Generate, regenerate, edit, save, copy | Generic media/script flows; fixture localStorage library | Durable message revisions and explicit generation approval; no local fixture import | A4,A5 |
| Evaluation trials and rubric | No scoped trial engine | Offline model evaluation of exact message/context, no send or reply metrics | A6 |
| Validation/cache invalidation | No scoped validation cache | Deterministic validation and exact-version workspace cache; never authority cache | A7 |
| Concurrent edits, stale jobs/workspace responses | Shared contracts prescribe CAS/client generation fences | CAS, immutable run snapshot, stale result separation, durable idempotency | A3,A5,A8 |
| Quotes, reserve, settle, unknown outcomes | Recovery Billing registry only creative.static/video, intelligence.research, planning.relay; Creative default billing unavailable | Billing-owned new action and verifier integration; never misuse existing action | A4,A8,A9 |
| Deletion, cancellation, authorized recovery | Creative recovery open, durable worker/service principles prescribed | Tombstones, bounded payload purge, terminal financial reconciliation without resurrection | A9,A11 |
| Isolation, permissions, errors, measurements | Clerk in main; Identity foundation exists on recovery only | Current membership, owner deletion/recovery, sanitized failures/telemetry | A1,A10,A11,A12 |

## Ownership and admission

This separate item owns only its planning directory now. Proposed future implementation stays within Creative's bounded context with explicit owner allocation; no eleventh independent business domain. Ten domains retain ownership: Identity auth/workspaces; Brand knowledge and separate Brand Kit planning; Intelligence research; Planning briefs/Relay; Creative jobs/content; Publishing social connections and dispatch; Advertising spend; Performance delivery metrics; Billing entitlements/ledger; Provisioning supplied accounts. This item never modifies delivery, account provisioning, campaign orchestration or performance measurement. Migration numbers 0000–0011 immutable; Billing0012 and Publishing0013 reserved by latest program correction. Request a fresh number at implementation; do not reuse0006 or assume0014 free.

Recovery evidence explicitly denies broad Creative approval, reports unbound Billing/outputQuota and unreviewed staging. Reported native tests do not establish this item's acceptance. Integration must inspect/adopt reviewed dependencies first; historical GO grants no implementation permission here.
