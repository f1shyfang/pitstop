# W09 | Starting a campaign from an audience

Both Strategy buttons share one pending command for the current actor, session, workspace and membership. Clicking again cannot send another command while the first is in flight. Acknowledgement opens the returned campaign only on the original route and workspace generation. If the user navigates away and comes back, they can open the acknowledged campaign explicitly.

After an uncertain result the user can check saved campaigns and retry the identical audience ID with the original key. Preparing a separate campaign requires an explicit review of duplicate risk. It does not send a request. A missing device record cannot release the unresolved command. A replacement record is checked again immediately before dispatch and removal. The client rejects malformed markers, including non-UUID keys, arrays in place of IDs and unexpected properties.

The device marker holds the exact ID-only command, its key, time and any acknowledged ID. It contains no audience label or campaign text. The API still verifies the current membership and the existing receipt. The client stops replay at 23 hours from first intent and on a backwards clock. It does not assume a permanent receipt or infer success from a campaign name.

## Verification

The [evidence](evidence/w09-manual-campaign-start-recovery/) retains the failures and reruns. Counts below overlap.

- Four tests reproduced double clicks or lost responses across the two buttons. The first revision `0a0450b71ff148dfe398e067786190e2b8046ec9` passed 230 portable tests. Review then reproduced stale navigation after a round trip and the release of a command when its marker disappeared. Both the controlled component and the real workspace provider exposed the failures.
- On `2e43221c5eb1aa3dede03a614a2bde5416b50c81` the affected suites passed 240 cases. Ten further failures covered invalid device data and a restored device record overriding a memory-only retry. One additional invalid shape was already rejected. The Strategy fixture now issues UUIDs like the Planning client.
- On `e88ac16a3fbc2c206b41921b1986657f2fd521f8` route generation, TypeScript, scoped Biome and 251 portable tests across 14 suites passed. Independent review passed the 117 component cases and 18 additional controls. The separate filtered run excluded 96 inherited cases.
- The unchanged campaign server was exercised at `0a0450b71ff148dfe398e067786190e2b8046ec9` on PostgreSQL with the 46-entry journal. The focused pair passed with 22 unselected. All 24 cases passed, including receipt replay, capacity and audit rollback. One idle connection was still closing at the initial cleanup check. Rechecking found zero extra sessions and zero private schemas. A fresh full repeat passed all 24 with immediate clean teardown.

The mounted tests use controlled Clerk state and transport. The database tests use genuine local campaign persistence with controlled identity. Neither is a signed browser acceptance run. When device storage is unavailable, sending requires acknowledgement of page-memory-only recovery. A full reload can lose that recovery. The in-page registry holds up to 50 scopes and cannot coordinate simultaneous starts across tabs or devices. No automatic retries, schema changes or provider actions were introduced.
