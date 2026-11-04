# Draft detail implementation

The draft detail route returns the authoritative saved caption, current revision, state, and update time to an authenticated workspace member. It preserves the existing PATCH behavior. A successful read does not claim that PATCH will be allowed.

## Throughput checkpoint

- **Blocking first steps.** Read the approved judgment and local route guidance; capture a real bound-route failure before implementation.
- **Independent workstreams.** The contract/privacy test is owned by the separate contract worker; route implementation and reload/review integration coverage are owned here.
- **Shared mutable state.** Keep production changes in the assigned route, contract, composition, repository, and handler files. Leave `draft-edit.ts`, schema, and auth runtime unchanged.
- **Smallest safe decomposition.** One owner handles this route feature because a single DTO and current-snapshot query connect all implementation files; one independent test owner covers privacy and error cases in a separate file.

## Decision and behavior

The API exposes exactly five fields: `id`, `state`, `revision`, `caption`, and `updatedAt`. A single workspace-scoped SELECT joins only the snapshot matching the placement's current revision and checks whether any snapshot history exists. The repository chooses the current snapshot caption when present. If the row has no snapshots, it accepts only the exact plain saved-draft payload shape with default draft flags. Old snapshot history without a current snapshot, malformed stored data, and unsupported states return a generic conflict.

The route uses the existing current-member workspace admission helper and the standard identity response envelope. It does not register or write audit events, modify records, invoke providers, provision users, or perform cleanup. Current snapshot-backed drafts and exact saved drafts with job-only history remain readable; PATCH continues to apply its own stricter write policy.

## Red evidence

Before adding GET, the bound POST→GET→PATCH→GET regression failed at the GET call with `TypeError: GET is not a function`. The captured run is in `reload-red.log`.

## Verification

- The new bound route suite passed all 3 cases: POST→GET→PATCH→GET, review→confirm→reschedule current snapshot read, and job-only-history read while PATCH remains denied.
- Focused Publishing routes passed: 5 files, 32 tests, including draft edit, route inventory, bound routes, reschedule, and draft detail.
- Next route type generation passed with a task-local placeholder `DATABASE_URL`; generated `next-env.d.ts` changes were restored.
- TypeScript `tsc --noEmit` passed.
- `git diff --check` passed.
- The worker did not locate Biome. Root subsequently used the existing root-level binary, corrected formatting in five files, and passed full web lint (945 files; 727 existing warnings, 26 infos). No dependency installation was attempted.

## Throughput status

The blocking baseline and implementation checks are complete. The independent contract suite and root-owned integration checks subsequently passed; see report.md. PR68 is merged and PR71 is draft, with its new-head CI/build pending.
