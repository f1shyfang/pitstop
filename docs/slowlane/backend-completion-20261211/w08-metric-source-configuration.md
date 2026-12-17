# Review and retry Analytics source changes

A source command can commit even when the response is lost. The owner can now retry that command with the same key, method, body and target. The controls show the requested provider, account or source and revision. A successful receipt records what happened to that request. The current state comes from a separate paged read and can be newer than the receipt.

## Behavior

- Members can inspect source status. Only a current owner can configure, verify or disable. A missing legacy configuration cannot be verified. A current owner can still disable it.
- A refused command allows a new decision after readback. An uncertain one preserves its exact retry while mounted. A new session, workspace or remount starts from a fresh read without automatically sending a write. A same-owner membership recheck can carry a short-lived, fixed Analytics denial notice. It contains no command body or result.
- Setup errors allow a deliberate refresh of the selected Meta account. A successful HTTP response can still report an unavailable account. The account ID, revision, availability and verification time must match the response contract before the control reports verification. Changing account or provider clears the feedback.
- Source IDs distinguish otherwise identical account labels. Without an exact source ID or receipt, the control checks the remaining pages before calling an account match unique. Conflicting rows, stale revisions and missing or failed reads stay unverified.

## Verification

Source `10ef4ef8b8af64e6fbe40387de1b9f629e575853`, based on `5f1a880b6bbb0ab486fcae52e0ef20bf190c08d0`. Generated route types, TypeScript and Biome passed. The 19 portable suites passed 204 cases. A separate guarded PostgreSQL run passed all 22 configuration cases after a fresh and repeated migration with the 45-entry journal. The schema was removed and the fixture returned to zero other clients and zero private namespaces.

Independent review passed 130 cases, including 34 additional controls, and nine more scope and matching checks. These counts overlap the portable suite. The checks exercise the real workspace provider, request hook and envelope parsing in jsdom with controlled authentication and HTTP responses. The PostgreSQL exercise verifies the existing configuration service separately. No live provider call, deployment, signed-in browser result or change to Advertising activation is claimed.

The [evidence package](evidence/w08-metric-source-configuration) includes three changed file hashes and 61 compressed log pairs. The first 24-case run had 12 failures. Focused cursor, receipt and selector probes also failed before repair and excluded unrelated tests. The first independent pass found a stuck Strict Mode read, setup and permission recovery problems and ambiguous labels. The next round first failed eight of 54 committed cases. One subsequent independent assertion used the earlier tense of a denial. After correcting it, seven of twelve additional probes still failed on Meta feedback and matching across pages. The final focused round reproduced ten failures in 70 cases before all 70 passed.


## Integrated Analytics access

The integrated source at `452858131d998c5ea97b725eb86ffecc86729546` against `28feea8f25bcffeedc2b62aead71a25228044304` keeps the same two Analytics files. A wider regression run found that a shared route test mounted Analytics without the Clerk context required by source controls. The failure reproduced on the source configuration branch. The test now supplies a signed-in session, asserts that the real Analytics sources region mounted and retains its checks that other routes never touch Support drafts. The eight route cases passed. The wider rerun passed 249 cases across 20 files, including those eight. Route type generation, TypeScript and scoped Biome passed.

The preceding integration on the 46-entry schema passed 29 native cases. Subsequent changes were confined to the route test, the unrelated Advertising test ordering and evidence. These results overlap the earlier checks.
