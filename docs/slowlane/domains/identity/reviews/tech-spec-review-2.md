# Independent amended PRD/specification review

PRD input SHA256 `e3112a20d99df2b2f77cfe80fa8196568eb1d673c492ca71740393c1d948129a`: PASS for amended scope. Scope aligns with root's surgical UI assignments, identity language/notification preference persistence and durable invitation delivery. This supersedes the original PRD scope where expressly amended.

Spec input SHA256 `84549e81a985e9f0fda13bdb30f1c03e37961c9bd525bca69f471c68ca6f0efe`: REQUEST CHANGES for one contract consistency finding below. Original SPEC-SOL-01 and SPEC-SOL-02 are resolved.

| Finding | Severity | Required disposition |
|---|---|---|
| SPEC-SOL-03 | Medium | Shared contracts export all-domain JobPurpose/ServiceCapability and withServiceWorkspaceMutation, but the later durable-runner section describes that same shared module as exporting identity.jobs.run-only capability and disclaims arbitrary workspace mutations. Define one consistent shared type and distinguish identity runner's required purpose check from generic service authorization. Each runner must require its expected purpose; an enabled different domain purpose must not satisfy identity delivery dispatch. |
| SPEC-SOL-04 | Low | Header canonical companion provenance still uses pre-amendment PRD hash only. Cite amended exact PRD hash as current, retaining original review history explicitly. |

Root program blob `de9a62c0801f9ed747a9b54c168ff790de28c823` and ui-ownership blob `06304896c0ab348ed4f305471357227f8c13b6cb` independently read. New runner protocol durably discovers/claims under workspace-first locks, fences dispatch with current initiator ownership, authenticates internal bearer calls, bounds batches/network/leases, marks ambiguous sends unknown, and permits matching lease-token-only late reconciliation without reactivating invitations or membership. Configurable real Clerk adapter plus deterministic tests remains required despite missing live credentials. Language/member/workspace notification preferences have explicit tenant scope/role/CAS/default/rejoin rules. Home/Composer/Thread/sidebar credits remain excluded; Performance consent remains outside identity authority.

Reviewer requested routing gpt-6.1-sol medium accepted per coordinator; underlying runtime cannot be independently attested. No runtime, production access, DB migration, provider sends or rendered UI verified. Reviewer authored no implementation plan. Await final corrected exact specification before plan gate; root conditional implementation GO still depends on accepted plan.
