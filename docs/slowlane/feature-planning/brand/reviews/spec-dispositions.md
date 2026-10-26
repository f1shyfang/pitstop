# Specification findings and dispositions

Round1 `/root/spec_reviewer` [report](spec-round-1.md): 2 P2 findings, both confirmed; no rejections.

| Finding | Verification | Resolution |
| --- | --- | --- |
| SPEC-1 durable job recovery coupled to runner | Existing runtime makes extraction undefined if capability config is missing; job GET/apply/dismiss routes all gate on extraction. | Explicit proposed composition separates always-constructed DB job store from health-aware admission and runner. Replays precede health check after authorization; read/apply/dismiss remain available during outage. Exact interfaces/routes and outage regression acceptance added. |
| SPEC-2 health/timestamps deferred design | Existing job GET lacks timestamps, runtime tests token configuration only. | Concrete Brand-owned singleton purpose/config/runSequence/timestamp/outcome schema, runner-auth start/completion CAS, DB-clock5min freshness, enabled default/empty-queue bootstrap, stale/config/future/crash behavior and browser job timestamp/delay DTO specified. Forward migration/env/operations enablement and explicit tests added. |

Initial spec SHA256 `0f348165360a2f2d27ff33df0fca00ea0fcde973f8852189c87e58a14e91ef4d`, local authoring commit `bb57032ed2a083aff7ad8f44c5a999ce3cda7764`. Exact reviewed bytes retained in versions/spec-round-1.md. Round2 must re-review full revised specification/PRD/coverage/evidence.

## Plan round1 reopened specification correction

PLAN-3 confirmed: actual `client/creative-media-upload.ts:17` exports `createBrandMediaUploadPort`, imported by `brand-workspace.tsx`. The spec had incorrectly named an existing factory `createCreativeMediaUploadPort`. Correct the documentary name only; no runtime rename. Preserve the prior approved spec in versions/spec-round-2.md and obtain full independent specification review of the corrected bytes before plan closure.
