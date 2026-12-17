# Decide a saved campaign proposal

A workspace member who asked for a campaign can inspect a proposal on the matching assistant reply. Reviewing requires current Planning read access. Accepting or rejecting requires current edit access and a command key. The workspace lock and the original actor apply to retries too.

## What the decision records

The message list and proposal detail use the same checks. The original question and reply must be unique, ordered and tied to the same request, thread and actor. The input digest covers the recorded intent and exact prompt using the writer's original format. Older prompts may predate optional Brand context. A supplied Brand snapshot must agree with the delivered attempt, workspace, revision and recomputed content hash. The completed non-Pilot request, its current attempt, operation, reservation and delivery records must also agree. An invalid source withholds the pointer and prevents a fresh decision.

A caller can accept the original or supply a complete replacement. Omitting a field from a replacement clears it. The objective allows up to 2,000 Unicode code points, and the ordered selection allows up to 50 distinct angles from one audience. Acceptance checks current references, allocates one campaign slot and writes a version-one editable draft. Rejection uses no slot. Neither action approves or schedules a campaign.

A permanent creation receipt preserves the original campaign ID and version independently of the proposal version. An identical authorized retry after a lost response can recover the original outcome even if the draft has since changed or been archived. A changed command cannot reuse the key. The decision, capacity change, campaign and audit are atomic.

## Verification and limits

The [evidence](evidence/w09-verified-campaign-proposals/) covers seven changed paths, including the native workflow. It retains the failed creation-receipt case against the existing database constraint, the earlier review failures on prompt and delivery provenance, and a case where both Brand copies agreed with each other but failed the recorded hash. No schema was changed here.

On `3ebd4ce317bd21866f2e97a86eb0c50f47b66c12` against `aed86862accbb3c9b70da4af7f08210b1f5197ea`, route generation, TypeScript, scoped Biome and 570 tests across 46 portable suites passed with one gated case. Independent review passed 41 committed and five additional checks. The native Brand selection passed one with 32 unselected. The overlapping full PostgreSQL pair passed 33 of 33 with the 47-entry journal. The historical Relay fixture passed 12 tests. A further run stopped at preflight with one extra session before any test ran. After a clean preflight the current companion suites passed four tests. The native runs finished with no extra sessions or private schemas. Counts overlap.

The mounted worker fixture simulates an already admitted legacy request and controls authentication, transport and financial evidence. The real worker writes its response and proposal. This does not establish a production legacy Billing binding, activate a provider or establish that general Pilot chat produces proposals. The separately versioned media-reference migration remains a prerequisite of this test tree.
