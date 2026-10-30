# GitHub backlog snapshot

Read via GitHub connector 2026-10-26; all 23 issues returned, no pagination remainder. Mutable issue evidence, not source commit authority.

- #23: PRD: LinkedIn Outbound Generator
- #22: [P3] Instagram Automation
- #21: [P2] MCP for External Agents
- #20: [P2] Launch Video Generator
- #19: [P1] Relay Prompt Suggestions
- #18: [P1] Industry Profiles and PR Safeguards
- #17: [P1] Brand Kit Onboarding
- #16: [P1] Technical Social Post Generator
- #15: [Epic] Technical content workflow for Fastlane
- #14: Set up GitHub Issues and Fastlane delivery project
- #13: [Verification] Pass integrated quality checks and authenticated UI journeys
- #12: [Verification] Prove integrated migration and Drizzle schema parity
- #11: [provisioning] Complete backend integration and acceptance
- #10: [billing] Complete backend integration and acceptance
- #9: [performance] Complete backend integration and acceptance
- #8: [advertising] Complete backend integration and acceptance
- #7: [publishing] Complete backend integration and acceptance
- #6: [creative] Complete backend integration and acceptance
- #5: [planning] Complete backend integration and acceptance
- #4: [intelligence] Complete backend integration and acceptance
- #3: [brand] Complete backend integration and acceptance
- #2: [identity] Complete backend integration and acceptance
- #1: [Epic] Deliver and verify the Slowlane backend

## Performance #9 acceptance

Parent: #1

Scope: Performance, attribution, and optimisation.

Reviewed plans and implementation belong to the existing `MichaelF/slowlane-performance` domain branch. Read its `docs/slowlane/domains/performance/` records and the [program contracts](https://github.com/f1shyfang/fastlane-proj/blob/MichaelF/slowlane-backend/docs/slowlane/program.md) before changing code. Coordinate with the existing domain owner; this issue does not authorize duplicate implementation.

Acceptance:
- [ ] Verify authorized ingestion, real metric coverage, consent/retention fences, and transactional recommendation delivery.
- [ ] Independent source review is closed against an exact commit.
- [ ] Native PostgreSQL evidence covers transaction/serialization/concurrency behavior where applicable.
- [ ] Existing UI actions use persistent backend state with authenticated workspace access and cross-workspace isolation.
- [ ] Final integration commit, meaningful test commands/results, and remaining provider limitations are linked here.

Status: acceptance pending; reconcile current branch evidence before assigning a delivery status. Local program evidence is the source of truth, not inferred worker activity. Missing provider credentials must remain visible and must never be replaced with fabricated success.

