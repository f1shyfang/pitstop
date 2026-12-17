# W08 | Recover a pending Planning handoff

The ordinary Analytics acceptance path already creates a Planning draft and stores the acknowledgment in one transaction. This change preserves it. The recovery path is for an accepted decision whose exact matching outbox row is still queued, or running with an expired lease, without an acknowledgment.

## Who can resume

A pending row does not establish authority to act on behalf of its proposer. The original proposer must be the current owner, with access to Analytics and the underlying evidence. Reads bind a review digest to that person, workspace, command, decision version, outbox identity, status, attempts, lease boundary and any matching receipt. The dashboard shows the proposed objective. The owner deliberately confirms the reviewed version through the existing decision PATCH, using `state: "resume"`, `expectedVersion` and `review`.

The write checks current access and locks the pending record. It compares the exact canonical request key, payload, evidence, authorization version and Planning receipt, including any competing key for the same recommendation. A live lease, an incompatible old payload, a changed command or an expired learning prevents a new draft. Planning uses the real caller and existing authorization and capacity checks. The draft, receipt, decision, acknowledgment and audit share one workspace transaction. Expiry during the Planning write rolls back the effect. A matching receipt can be acknowledged without creating a second draft.

An uncertain reply prompts a status read. Filter changes, competing writes and stale responses cannot substitute an older pending result for a fresh read. Failed readback stays explicit. The dashboard does not automatically redeliver pending work.

## Evidence and limits

At `1aea957fcde99ad796428e48e300affe4878d236` against `88a694bc93e53f80f4f0066b4706395eddc62d42`, route generation, TypeScript and scoped Biome passed with one warning. All 177 portable tests in 19 files and 29 PostgreSQL cases passed. The latter include fresh and repeated application of the 44-entry migration history. One early cleanup check observed a closing session. The repeated run on the same source passed and left no extra connections or private schemas.

Independent tests passed 70 client cases, six route cases and four selected synchronous controls. The synchronous filter excluded 27 unrelated cases. Earlier tests reproduced stale reads and overlapping actions. An older harness also delivered a pre-write snapshot to a request issued after the write. The corrected harness binds data when a request starts and reproduced five failures on the earlier implementation. The [evidence](evidence/w08-reviewed-pending-planning-handoff) includes the older harness and failed runs as well as the passing checks. Counts overlap.

The database cases use real Metrics, learning and proposal paths and control the pending outbox state directly. No current producer of that interrupted state is claimed. Historical rows with an incompatible key or payload remain ineligible. There is no service impersonation, automatic worker, scheduled job, provider activation or commercial flow. The older standalone repository fixture and signed-in browser are outside this proof.
