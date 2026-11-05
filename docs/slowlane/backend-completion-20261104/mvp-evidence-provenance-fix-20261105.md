# Truthful evidence detail provenance — 2026-11-05

Ready for Root review; no commit/push/PR. Checkout `/Users/mf/dev/fastlane-grant-recovery-boundary-20261105`, new branch `MichaelF/backend-evidence-provenance-20261105` from fetched origin/main **53ebf58a89e815904c9a847a945dd370862f09cb**. Initial requested3ea28 was stale; Root explicitly approved actual current main53eb. Existing #103 changes remain intact. Original research branch `MichaelF/backend-research-accounting-20261105` remains **cf59ee301d73921c36030b586dbad5eb4786dcb5**, clean before switch, unchanged ref.

Only two changed files:

- `apps/web/src/modules/intelligence/infrastructure/drizzle-repository.ts`: getEvidence retains legacy `verified` field as false. One explanatory comment; no SQL/query, auth, source data or provenance field changes.
- `apps/web/src/modules/intelligence/infrastructure/evidence-provenance.test.ts`: five focused controlled tests against actual repository mapping: Tavily customer source, Tavily trend source, Meta ad, manual evidence and missing/filtered-out evidence. Full-row equality proves origin/provider/version/reference/times/excerpt/external identity/revisions preserved; source row is not mutated, supplied executor used once, missing result still not_found.

## Grounding and compatibility

Approved PRD AC5/6 and technical spec state discovery excerpts are not verified reviews/analysis; origin is provenance rather than independent truth validation. Actual getEvidence previously returned verified=true for any provider-origin row. Manual create/correct already return false. Repository GET detail and POST/PATCH idempotency replay callers all use getEvidence, so this one projection fixes those paths consistently. Current Intelligence client has no verified flag consumer; repository-wide caller inspection found no current UI dependency on this content flag. ListEvidence never supplied verified, and stays unchanged. Provider/transport/billing proof verification terms elsewhere are unrelated and untouched.

Kept Boolean field instead of removing it to preserve the legacy DTO shape. Meta delivery provenance likewise does not verify ad claims. No new source_class, migration, manual UI, provider behavior, billing policy or requirement added.

## Red/green

- `/tmp/evidence-provenance-red-20261105.log`:3 failed/2 passed. Both Tavily cases and Meta exposed actual verified:true; manual and missing baseline passed.
- `/tmp/evidence-provenance-green-20261105.log`: **5/5 passed**,239ms after one mapping change.
- Biome test/source checks exit0: `/tmp/evidence-provenance-biome-test-20261105.log`, `/tmp/evidence-provenance-biome-source-20261105.log`. No source reformat beyond intended mapping/comment.
- Full app `tsc --noEmit --incremental false` exit0: `/tmp/evidence-provenance-types-final-20261105.log`. First attempt caught stale prior-branch `.next/types/validator.ts` importing the recovery route absent on current main; preserved `/tmp/evidence-provenance-types-20261105.log`. Canonical Next typegen succeeded using inert loopback port1 URL configuration (`/tmp/evidence-provenance-typegen-20261105.log`), no DB/server/provider activity. Automatically rewritten tracked next-env.d.ts restored to current-main original; no tracked generated diff.
- `git diff --check` passed.

No DB/embedded/native/browser/provider tests or effects. Tests prove DTO behavior through actual repository with controlled query rows, not authenticated live UI. Native verification is unnecessary for this read-projection-only change; no persistence change is claimed.

SHA256:
- repository `b1059e6621258dcfbbf289bae25145039c69a027366eae607643d9752857095f`
- focused test `e840dbe8dc64e5d407f98424407b5f82286366351bf002921673f773a4a35aaf`
