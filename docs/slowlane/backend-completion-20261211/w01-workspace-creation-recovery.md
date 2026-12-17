# Recover workspace creation in Settings

A lost response can hide a successful workspace creation. Starting again with a different operation can occupy the second permanent Pilot workspace slot. Settings now offers an explicit replay of the original operation after a remount in the same browser session. The server remains authoritative for access, slots and grants.

The marker contains a protocol version, operation ID, hash of the trimmed and NFC-normalized name, and the workspace ID once acknowledged. It is scoped to the actor and session. The name itself stays out of storage. A confirmed workspace can be selected only after a fresh membership read. A delayed result cannot retire a newer observed marker. Changing the intended workspace requires a deliberate separate action. Storage failure is visible, and continuing without storage only supports recovery while that page stays open.

## Verification

The initial regressions cover lost responses, refresh remounts, a superseded selection and a late name fingerprint failure. Independent tests on `b8f99da6184c18333c8679bdce84773be9bb790d` passed 42 cases including 11 additional probes. The four client files stayed identical through `3807c11804a813759dfdb6e1a0ea35f90d70370b`. At that commit route generation, TypeScript, scoped Biome, 98 portable cases across eight files and seven native cases across two files passed. Run counts overlap.

PostgreSQL 17 ran on new isolated allocations with the 44 registered migrations at `88a694bc93e53f80f4f0066b4706395eddc62d42`, including a second migration pass. The first runner stopped after checking the wrong empty-table name. The next run reproduced an outdated expectation in the workspace test. The current connection collector verifies an empty inventory. The corrected test verifies the stored opening snapshot, usage and public summary for both new workspaces. Concurrent identical commands, canonically equivalent names at capacity, changed input, a denied third workspace, membership removal, grant revocation, competing final-slot writers and late rollback are covered. Final allocation OID 12090493 had no remaining test clients or private schemas after the run.

## Home and Settings together

The Home integration initially supplied a non-UUID as a successful workspace ID. This exposed a second problem. An invalid reply showed raw validation details and left the creation unresolved. The success fixture now supplies a workspace UUID and clears its own device marker between cases. A separate invalid-response case verifies that the user gets a retry instruction, no selection or refresh runs, and remounting retains the original operation. The same response check applies when only page memory is available.

On `0c9180fd26d8eaf05a0e72762ef0db0eaca8a073`, route generation, TypeScript, scoped Biome and 151 tests in 11 files passed. The earlier combined run and this one both emitted 12 React warnings about updates outside `act`. The independent review passed 72 cases and eight additional controls without those warnings. Its first additional test used the remount button label on the original page and was corrected. No application change was needed for that fixture.

The native suite ran again at `a26425372e2dbe356d15e98646dac10eef5c3be1` after all 46 migrations and a second migration pass. Seven PostgreSQL cases passed. Cleanup found no extra sessions or private schemas on the test allocation with OID 18842871. The Identity server, database suites, authentication, Billing and migration sources are identical on the later Home and Settings correction. Counts overlap.

[Source hashes and test logs](evidence/w01-workspace-creation-recovery) include the earlier failures. Authentication and UI transport are controlled. These checks do not establish a signed-in browser session, atomic storage across windows, or recovery after session storage is cleared. No invitation, advanced role, commercial payment or entitlement policy changes are included.
