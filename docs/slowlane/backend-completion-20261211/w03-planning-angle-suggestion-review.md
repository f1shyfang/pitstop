# Review of existing Planning angle suggestions

This covers Planning P06 from Strategy. The actor selects a current audience, reviews recent requests, opens a verified result, selects individual suggestions and checks which editable angles were saved. Nothing is added to a brief automatically.

## Availability and recovery

There is no funded producer for new angle suggestions in the retained Pilot contract. A request records an unavailable state with the audience identifier, input digest and context versions, using the ordinary Planning mutation receipt. This happens with Pilot admission both enabled and disabled. The request creates no chat thread, reservation, dispatch or model call. Manual angle entry remains available.

History shows the current actor's ten most recent requests for the selected active audience. Existing unclaimed requests can be cancelled under lock. A claimed operation or an unknown outcome remains available for reconciliation. There is no automatic retry of production work.

The client keeps command identifiers and selected indices in scoped session storage for exact recovery. It checks the stored command, the current actor and the active audience before using it. Read failures preserve the unresolved action. A contradictory reply, an expired retry window or missing verification requires review. A completed read for a different result cannot clear a pending selection.

## Selecting suggestions

Result lookup verifies the saved request, canonical audience and digest, matching operation and attempt, capture delivery, adapter and model, and the five validated suggestions. A result with inconsistent proof is unavailable. An exact saved selection is keyed to the original result indices. An existing identical angle can be linked without overwriting its origin. A conflicting name rolls back that command. Concurrent selections serialize and an exact retry returns the original identities after rename or archive.

## Verification

The [source manifest](evidence/w03-planning-angle-suggestion-review/source-sha256.json) pins ten files at `aa70d03b80197e63198995d9498eda3263fdb2af` against `7640a332f191b9ebe10b09b7fae7a2264e7af0f5`. The [archived runs](evidence/w03-planning-angle-suggestion-review/log-sha256.json) include the original failures, intermediate attempts, corrective tests and independent probes. Case counts overlap.

- Two targeted runtime cases and three mounted PostgreSQL route cases failed before the implementation. Two cancellation cases then reproduced incomplete handling. A first client filter found no tests and supplies no proof. The mounted Strategy test subsequently reproduced the missing control.
- The broader mounted run passed 19 of 22 cases on the first attempt. The remaining assertions required the actual distinct angle count, the mounted audit failure response and an authorized ownership transfer before membership removal. The final PostgreSQL 17 run passed all 24 cases. It covers both admission settings, the active audience, actor and workspace boundaries, claimed and uncertain work, concurrent acceptance, rollback and audit failure.
- Independent review caught an invalid audience association, an accepted-angle identity collision after editing and stale client recovery controls. Checked fixes include interrupted replies, switching sessions, failed reads, preserving other angle pages, removing withdrawn proof and rechecking accepted indices.
- Route generation, TypeScript and scoped Biome passed. The final portable run passed 215 tests across 24 suites. The independent rerun passed 129 tests including the 16 earlier probes, then six more focused cases.

The completed-result test supplies a controlled pending request with a model gateway and reservation substitute. It runs the real worker, persistence and acceptance workflow. This establishes recovery of an existing result under controlled prerequisites. Live suggestion generation, production funding, provider credentials and automatic campaign changes remain outside this evidence.
