# Specification round 1 dispositions

All three confirmed and fixed; no rejected findings.

- F1: S5 GET /me now preserves actual `{actor,selectedWorkspaceId,preferenceVersion}`; timezone/region stay on actor. Compatibility text requires route/client CAS contract proof; no accidental nested DTO migration.
- F2: S2/S8 now state per-hook stable useMemo scope/controller Set and effect cleanup. a2b09a8 child-effect fix preserved; status and already-aborted signal clauses clearly target hardening. No module-global/provider-global registry source claim remains.
- F3: S6 allows necessary Clerk auth scripts/UI, acknowledges outer ClerkProvider, excludes unrelated third-party/analytics, and requires fragment capture/erase before invitation auth initialization where practical. No capability forwarded to provider props/redirects/metadata/telemetry; rendered sign-in/up/return network leak check required.

Additional read-only backlog evidence persisted in backlog-evidence.md and linked by spec. #2/#1 add no product requirements beyond closed PRD; #17/#23 corroborate separate ownership. Current PRD and its reviewed coverage bytes remain unchanged.

Next: full independent revised specification review.
