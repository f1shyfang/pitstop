# Brand planning source and authority

Date: 26 October 2026 (Australia/Sydney). Assignment: planning only, PRD → independent review closure → specification → closure → implementation plan → closure. Historical GO/implementation instructions are evidence, not authorization. No application changes, deployments, production migrations, outreach, purchases, publication or ad spending are authorized.

## Source pins

- Repository: https://github.com/f1shyfang/fastlane-proj
- Published UI source baseline: `main`, **61486fb99e470f2a72a39458cdc6be040989d7d4**. New isolated planning branch: `MichaelF/brand-knowledge-planning-20261026`, based on this commit. No implementation lane reused.
- Repository default branch at inspection: `MichaelF/copy-webapp-template`, **eaae7b4b8094db91cfeb40950d5f0081ae82d206**. This older template lacks Brand and program documents; it is not silently treated as the product baseline.
- Published recovery integration evidence: `MichaelF/slowlane-recovery-integration`, **a5c241ceba6356bc995dfdf9f15e3477ca0f8390**. Inspected in a detached, separate evidence checkout; not merged into planning.
- Brand handoff: `MichaelF/slowlane-brand`, **91e1190b8a2fba9f8f786edbe67cf6d5ba767f54**. Last application source **6ef23b1ccb7881a88ee68d87336e3164ec075e59**. Later handoff/documentation is not a new runtime pass.
- Recovery documents pin Creative **6dc473882e8605fa31f29f0bbd729002d6bdd51e** and historical ready-association dependency **1b91bdcbd2ca62bc433fdd8b0cea11093eaeb7ea**. These are evidence pins, not automatic adoption choices.

## Evidence index

Paths below are relative to repository root; U means main baseline and R means recovery evidence pin above. Fetch exact commits, not a moving branch, to reproduce the inspection.

| Ref | Evidence read | Consequence |
| --- | --- | --- |
| E1 | U `apps/web/AGENTS.md`, `apps/web/PRODUCT.md` | Preserve Next/Clerk/Neon/Drizzle/design; installed Next guides before future code. Local fixture behavior is not backend integration. No root AGENTS.md found in inspected trees. |
| E2 | U `apps/web/src/components/fastlane/{brand.tsx,data.ts,app.tsx,ui.tsx}` | Profile field inventory, localStorage controls, route seams, fixture gaps. |
| E3 | R `docs/slowlane/{domain-brief.md,shared-contracts.md,program.md,ui-ownership.md,handoff.md}` | Ten modular domains, shared auth/transactions, migration ownership, per-function UI ownership. Historical implementation authorization does not apply to this assignment. |
| E4 | R `docs/slowlane/recovery/{2026-10-26-status.md,2026-10-26-verified.md,audit-identity-brand-creative.md,received/brand.md}` | No domain accepted complete. Latest bound native route, actual upload/storage/quota, signed-in UI and scheduler acceptance remain open. |
| E5 | R `docs/slowlane/domains/brand/{prd.md,tech-spec.md,implementation-plan.md,integration-blockers.md,implementation-status.md,creative-binding-review.md}` | Existing B1–B10 intent and source review history; do not rebuild reviewed adapter or claim historic tests are current. |
| E6 | R `apps/web/src/modules/brand/{domain/{model.ts,media.ts},application/{brand-service.ts,brand-media-service.ts,brand-repository.ts},presentation/{http.ts,runtime.ts},infrastructure/{schema.ts,media-schema.ts,refresh-jobs.ts,brand-refresh-runner.ts,safe-website-extractor.ts,creative-ready-association-adapter.ts},client/{brand-client.tsx,brand-workspace.tsx,media-upload-port.ts,creative-media-upload.ts}}`; `app/api/brand/` and internal runner routes; `drizzle/0003_brand.sql` | Existing server aggregate/revision/idempotency/ready-media/refresh candidate. Actual metadata extractor suggests only Name/What you do. Actual HTTP body cap 16 KiB. Workspace role member/owner, not invented editor/admin. |
| E7 | R `apps/web/src/modules/creative/infrastructure/brand-media.ts` | Published policy: past_ad video only; one logo/audio and other collections capped 50. Creative owns bytes/probe/private preview and general media UI. |
| E8 | GitHub issues read 26 October: #3 Brand integration acceptance; #17 Brand Kit Onboarding; #15 technical workflow epic; #18 industry safeguards; #21 MCP; #23 LinkedIn Outbound Generator | #3 acceptance still pending. #17 owns PDF/website onboarding and rich extraction; #23 has standalone manual context and separately gated Brand selection. No Brand Kit planning files were located in the inspected branches; its separate chat's unpublished documents were not available. This is a coordination limitation, not proof none exist. |
| E9 | Live browser read at `https://slowlane-zeta.vercel.app/brand`, navigation from home on 26 October | Brand Profile rendered all six groups, rules, promotion, pronunciation and website; tabs Profile/Products/Competitors/Demo videos/Photos and videos. Home shows Plan ended, 610 fixture credits. No live mutation performed. Deployment commit not exposed/verified; visual observation is corroboration, not SHA attestation. |

## Reconciliation and confidence

Main is a fixture replica; recovery is an unaccepted integration candidate. Source inspection establishes code presence, not test execution or production behavior. The latest appended handoff (E3, current-pointer section) supersedes the earlier recovery audit's failed-suite/browser-block snapshot: candidate source `0b206a24a726d2f8c66e98d4433f4cc810b239aa` and reviewed UI `1872ca5` report typecheck PASS and sequential Vitest 518 passed/69 skipped, zero failures. Signed-in browser remains blocked at first workspace creation by account-menu/button overlap (one setup pass, one failed, three unrun); it did not establish Brand journey acceptance. Billing 0012 remains unapplied. These are root-reported results, not rerun here. Historical 57 native Brand tests predate binding; 11 adapter/helper tests use fixtures; latest bound native/full suite, real upload/probe/storage/quota, authenticated workspace-switch journey, public-TLS extraction/scheduler remain unverified. Do not relabel skipped/killed runs as passes. New planning review applies only to these documents, not the implementation.

The current cloud conversation is the item-specific planning context. No tool was used to create or replace another cloud task. Reviewer agent IDs and actual review outputs are recorded in reviews/; model names are not inferred from historical prompt text. No cloud task-routing/status API was exposed in tool discovery.
