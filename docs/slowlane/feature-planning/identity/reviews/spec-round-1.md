# Independent technical specification review — round 1

Reviewer: `/root/identity_spec_review`, independent of author `/root`. Inherited/default agent route, no explicit model/effort override supplied; underlying runtime model is not independently introspectable. Planning-only read-only source/document review, no database/provider/browser/API tests executed.

Reviewed technical-spec.md SHA-256: `1031db2ceb5febc5d4f1be51939e24ad163871085564db20d2f34381f0202871`.
Closed PRD SHA-256: `97880eed78f2fce6ace4f69c87089ba15f21b91b737a9e584cada72fd5888d8a`.

Read full actual specification, closed PRD R1–R13, coverage, PRD round-2 closure, shared-contracts, actual recovery actor/provider/API/client/auth/schema/audit code, pinned request-scope diff and relevant program/recovery contracts. Main baseline `61486fb99e470f2a72a39458cdc6be040989d7d4`; recovery `a5c241ceba6356bc995dfdf9f15e3477ca0f8390`.

Result: **CHANGES REQUIRED — 3 P2 findings**. No gate closure claimed.

## F1 — GET /me response silently breaks an existing consumer (P2)

S5 specifies GET `/me` -> `{actor,preferences:{selectedWorkspaceId,timezone,region,version}}`, but actual recovery `apps/web/src/app/api/identity/me/route.ts` returns `{actor,selectedWorkspaceId,preferenceVersion}` (timezone/region are actor fields). `modules/identity/client/settings.tsx` around lines 1100–1111 explicitly reads `r.preferenceVersion` after GET `/api/identity/me` and updates the local CAS version. The specification explicitly reconciles the intentional accepted-replay shape change but does not identify this separate GET-me DTO break. A selective implementation preserving the reviewed settings client would receive undefined and fail preference CAS saves.

Action: preserve the actual GET-me DTO, or mark a deliberate DTO migration with exact consumers/tests to update atomically. Document this in compatibility reconciliation and ensure the implementation plan includes route+client contract tests. Do not imply the nested shape is already implemented.

## F2 — Request-scope registry implementation attribution is inaccurate (P2)

S2/S8 describe a central registry tied to scope and say to preserve reviewed a2b09a8 lifecycle rather than obsolete hook cleanup. Actual `a2b09a857e7d58ed3b5f8afa7b432a9504ab04f4` and recovery `lib/client/api-fetch.ts` have a **per-hook useMemo scope object** `{key,controllers:Set}` and a **useEffect cleanup keyed by that object**, not a module-global/central registry. The a2 change fixed the old effect's eager abort of requests started by child effects; current cleanup is the approved behavior. The pinned integration prose's “central API request-scope registry” is broader terminology than the actual source. If interpreted literally, the spec directs an unnecessary architecture replacement while also saying preserve existing behavior.

Action: state exact source implementation (shared helper, per-hook stable scope object, cleanup on scope change/unmount), preserve the regression fix, and distinguish any genuinely new requirement (status comparison/already-aborted external signals) from existing code. A provider-global registry is optional only with separately justified semantics, not an asserted source fact.

## F3 — Acceptance page third-party prohibition conflicts with mandatory Clerk auth UI (P2)

S6 says the dedicated acceptance page has “no analytics/third-party content,” but the same paragraph requires Clerk modal sign-in, and root layout contains ClerkProvider. A working Clerk modal necessarily loads provider scripts/UI and may navigate to provider-controlled authentication. Literal prohibition makes the stated implementation impossible; dropping Clerk or silently relaxing the requirement would both violate the intended design. Fragment/no-referrer controls are good but do not resolve what auth scripts are permitted or when token removal occurs.

Action: explicitly allow only necessary configured Clerk authentication resources while prohibiting analytics/unrelated third-party content. Capture and erase the fragment before rendering/initializing the invitation auth UI where practical; never pass the workspace invitation token to Clerk redirect/public metadata/telemetry. Retain in-memory consent and reopen-email fallback, and include a rendered sign-in/sign-up/return path leak test. Do not claim the outer global ClerkProvider itself is absent unless the future implementation actually changes route layout.

## Full review scope and non-findings

All PRD criteria are traced. Reviewed tenant-scoped reads vs locked writes, current-owner role derivation, deferred owner/member constraints, legacy subject separation, supplied-AppTx/service purpose and terminal reconciliation, idempotent workspace create/version conflicts, invitation owner-only list/consent/expiry/replay/removed actor, durable queue leases/starvation/unknown/late result, keys/provider boundaries, preference mixed-field permissions/defaults/rejoin, audit receipts/safe metadata/pagination, client actor/workspace generation fencing, bounded CSRF validation/error/cache contracts, native-driver verification, schema/journal/root ownership, truthful rollout gates and planning-only stop. Existing API vs target changes are permitted when explicit and coordinated; historical provider/native test reports are not new proof. No additional actionable findings were identified in this round.
