# Brand integration checkpoint — upstream dependency

Status: implementation/review in progress; no final completion claim.

## Identity runtime blocker found in pinned draft

Pinned Identity `e835c14e1433015b1683f87c53844107c62e0c2b`, `apps/web/src/lib/jobs/service.ts`: `declare const capabilityTag: unique symbol` is erased from JavaScript, while both `requireServiceCapability` and `serviceCapabilityForCli` construct `{ purpose, [capabilityTag]: true }`. Their configured success path therefore references an undefined runtime binding. Proposed Identity-owned fix: initialize an actual module-private symbol, for example `const capabilityTag: unique symbol = Symbol("serviceCapability")`, and test successful configured bearer and CLI capability creation. Brand does not modify the shared Identity file.

Brand's real production runner now calls these shared APIs. The blocker must be fixed upstream before successful configured worker dispatch can be claimed; no local authentication replacement is permitted.

## Test evidence reported by root

Root reported a pinned native integration run of Identity e835c14 + Brand c2b0605 + Creative 30e45fe: Brand repository tests ran without reported failures; full combined suite had Creative failures and two Brand fake-timer unhandled rejections. This is root-reported evidence, not a native run performed by this cloud chat. Luna is fixing the Brand test handlers before independent re-review and a final native rerun.

## Local integration method

Identity runtime reference dependency files are materialized locally only for Brand compilation and testing. They remain Identity-owned and are excluded from Brand commits. Only Brand-owned source/API/docs and explicitly granted Brand UI regions are persisted on this branch. Native cloud PostgreSQL remains unavailable due the verified UID sandbox constraint; local evidence uses PGlite and deterministic transport/browser adapters with explicit scope.
