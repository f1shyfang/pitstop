# PR126 restart-case harness budget review — bounded design approval

Read-only review, 2026-12-11. Approve an explicit 90,000ms timeout only for “finishes outbox after terminal commit/restart without duplicate DELETE or action settlement”, with phase diagnostics. No production change, SQL/lock/worker timeout change, assertion removal or general suite timeout waiver is approved. Other cases and existing CI step/job budgets remain unchanged. Exact implementation diff and new-head CI remain separate gates.

The current case performs genuine capture/approval/default generation, deletion admission, a real cleanup/terminal transaction followed by injected finishWork failure, module reconstruction and a second real default runner pass. It asserts original terminal commit survived, outbox eventually finishes, exactly one DELETE, exactly one byte release, one lifetime action unit and no paid rows. There is no sleep or unbounded retry loop in the case.

Hosted CI run48755122651/job149880477205 reports 12 passed and this one 60,000ms timeout, with 64,221ms wall duration including surrounding work. The actual controlled finishWork P0001 was reached at09:41:24.113 after capture setup began09:40:35.961; substantial genuine work consumed roughly49s before restart assertions. No product assertion failure was reported. Adjacent image/video timings were around49s. These observations support a finite harness budget correction; they do not establish an exact hardware cause or prove a stalled product path.

C’s unmodified current33 targeted run passed 1/1 with12 not selected, 39.70s total (38.68s tests). This confirms the original fault/recovery assertions can complete on the actual implementation. It is not a substitute for final full hosted CI.

Evidence SHA256:
- pr126-second-native-ci-failure.json: 5f274a13e3195cd521d550319a1fac1bb3772be95c76996c06c69b394cefb5d4
- w03-retry-creative-restart-current33-unmodified.log: 3f9fb34f764a9d9331223eedf9ab23a70c0f0d713cd1e41c308c5371dade9dc8

The inspected body retained all genuine fault/restart/assertion operations and inherited the describe60s timeout. A later file hash changed concurrently outside this case; therefore this is a bounded design/body review, not an exact final-file attestation. Review the frozen final diff separately before commit.

## Exact diff review

Reviewed current working-tree delta against aaaf9704: only this case adds four fixed, content-free timestamped phase messages and explicit90,000ms test timeout. Every original body operation and assertion remains, the describe60s default remains and no other case or production file is part of this delta. Source SHA256 ccd611468c8aab9c05f8cf8efbe334c91a31432ad7a54a578b34945d5508e46b. SOURCE PASS for this bounded repair; new-head hosted CI is still required.
