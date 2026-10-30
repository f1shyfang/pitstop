# Independent PRD review — round 1

Reviewer: `/root/creative_prd_review`, independent subagent, not document author. Date: 26 October 2026 Australia/Sydney. Accepted task inheritance supplies runtime/model defaults; this report does not attest provider-internal model routing. Planning/source review only; no tests, provider requests, implementation, deployments or state-changing app actions.

## Exact reviewed inputs

SHA-256:

- README.md: `161d06403bbe3fa7cabade671d9a769e679c2f846eaa6e6a729031a4105f6689`
- coverage.md: `0b797d23776ec149af5a87d845cefdc0efcfb7d4ac872c5a4c730a4bec8654a3`
- prd.md v1: `6455ecf93e814e5b8e4b1fe007bfb8ee5dd925d1e107e3cce0c8de5737323203`

Reviewed full actual PRD and coverage against published main source `61486fb99e470f2a72a39458cdc6be040989d7d4` (`data.ts`, `studio.tsx`, `settings.tsx`, `app.tsx`, AGENTS/PRODUCT), and detached recovery source `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`: existing creative PRD, actual media-service/persona-service/decoder, shared contracts, program, ownership and supplied recovery audit/handoff. Captured UI evidence was supplied in inherited context; no live authenticated UI claim. Unreferenced staging is not independently recovered/reviewed.

## Findings — changes required

| ID | Severity | Evidence / impact | Required correction |
| --- | --- | --- | --- |
| PRD-R1-01 | High | PRD retention default says after last reference/no job hold queue deletion within 24h, without requiring archived/deletion-requested status. An active newly uploaded private media item with zero references therefore qualifies for deletion, contradicting durable Library ownership (AC08). | Require explicit archive/deletion eligibility plus no dependency holds before deletion; define treatment of archived creatives/media/sets and active unreferenced media. Clarify that merely removing the last set member does not delete an active media asset. |
| PRD-R1-02 | Medium | AC06 names a “no-charge Custom/slideshow action,” but only unchanged Custom is declared no-AI-charge in AC04. Existing slideshow product copy and recovery PRD describe Billing-priced saving/production; AC05 otherwise requires quoted reservation/settlement. The phrase can silently waive slideshow charges without an explicit policy decision. | Distinguish unchanged Custom no-AI path from slideshow rendering/production. Slideshow must follow a configured Billing quote/settlement action, which can be explicitly zero-price if authorized; never infer no-charge solely because no new images are generated. |
| PRD-R1-03 | Medium | AC07 names only MP3/WAV/M4A pronunciation audio; actual recovered `MediaInspection` and `sniffMime` support `audio/ogg` and `audio/webm`, and decoder maps Ogg/WebM Opus/Vorbis explicitly (`media-service.ts` ~31,179–182; `decoded-media-probe.ts` ~107–115). Current evidence is partial/unaccepted, but scope explicitly requires reconciliation of unfinished work rather than silent narrowing. | Preserve all five supported container families as planned target with codec/actual-decode capability validation, or document an explicit proposed decision and migration/legacy handling for Ogg/WebM. Do not imply existing code proves live decoding. |
| PRD-R1-04 | Low | AC07 unqualified “Positive dimensions/duration … required” conflicts with pronunciation audio (no image dimensions) and still images (no duration). Could lead to tests rejecting valid media. | Qualify positive dimensions for image/video, duration for audio/video, with context-specific bounds. |

## Completeness and scope observations

All 46 catalog names/slugs are accounted for, including two AI query modes; ownership explicitly excludes LinkedIn Outbound and preserves Brand/Planning/Identity boundaries. Unknown-state, current membership, narrow revoked reconciliation, exact-version references, immutable edits and honest unavailable format gates are represented. Per-format composition may be fulfilled only by an actual renderer or reasoned unavailable state; this review does not approve rendering feasibility or provider performance. Quantitative goals are planning targets, not measured results. New migration allocation and exact settings consumer contracts remain declared dependencies.

Result: **CHANGES REQUIRED — 4 unresolved findings**. Re-review revised artifacts in full, not just the edit diff, before PRD closure. No technical-spec gate is passed by this report.
