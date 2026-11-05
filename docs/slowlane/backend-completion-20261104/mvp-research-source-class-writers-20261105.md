# Source-class compatibility writers — frozen for review

Implemented only Intelligence repository and new focused controlled tests in `/Users/mf/dev/fastlane-grant-recovery-boundary-20261105` on `MichaelF/backend-research-source-class-writers-20261105`, based on `06ce2ff4ec18d14e7d602f8c7de3a8f9a5727296`. Worktree was clean before branching. Preserved `MichaelF/backend-evidence-provenance-20261105` at `f7fb2d7a37ac98297641fe36ebd9a9cc1dbdccbc`. Uncommitted; no push/PR.

Changes:
- Legacy manual create explicitly inserts manual_observation and returns public sourceClass. Manual correction locks the head and exact current revision, validates supported manual kind/class and retained manual origin with null provider/version, copies exact class, and rejects unknown/incompatible provenance. Extra owner input cannot change it. Existing stale-insight, generation and outbox ordering remains.
- Provider completion reads accepted job.type/provider under the existing job lock. Only accepted Tavily customer/trend→discovered_source or Meta competitor_ads→competitor_ad mappings are allowed; caller type and every result provider must agree before resource writes. Existing generation/config/target cancellation remains ahead of this validation.
- New and appended provider revisions explicitly insert derived class. Dedup checks head origin/kind and exact current revision class/origin/provider/version; unknown/mismatched rows are skipped without rewriting or association. Correct unchanged class can associate; changed same-class content appends before invalidation/outbox/observation. Customer/trend shared Tavily identities preserve original head.kind.
- Existing detail/list SQL selects exact current revision source_class AS "sourceClass". Radar selects the captured revision field using its existing bo.revision join. Manual mutation DTOs return sourceClass. Existing verified:false unchanged; no classification copy added to evidence head.

Verification:
- Before implementation, initial13 controlled regression assertions failed: `/tmp/mvp-research-source-class-writers-red-20261105.log`. Initial DTO expectation used snake_case; corrected to root's requested public sourceClass alias. Remaining red cases directly exercised missing write classification, unsafe unknown correction/dedup and accepted-provider disagreement.
- Final37/37 tests across evidence-source-class, existing evidence-provenance and existing research-terminal: `/tmp/mvp-research-source-class-writers-final-20261105.log`.
- Full app `tsc --noEmit` passed before final two tests and again after: `/tmp/mvp-research-source-class-writers-types-final-20261105.log`.
- Biome final formatting/check clean for both owned files; git diff --check clean.

Files/hashes:
- `apps/web/src/modules/intelligence/infrastructure/drizzle-repository.ts`: `527982f571e2e6f12b51aafa7124a59334978d5eab13b0bbfc2f9978cc6c315a`
- New `apps/web/src/modules/intelligence/infrastructure/evidence-source-class.test.ts`: `af5f1106c28b89aa0874708255449bc349ffa64b8dac54e27ac4ca210524a450`

Limits/integration: tests execute real repository methods using controlled SQL response rows and inspect emitted query/parameters/order; they do not execute PostgreSQL or prove new JOIN/trigger integration. Root must integrate canonical0023/models/guards before deploying writers; the branch alone intentionally references the future column. Existing native fixtures with raw revision INSERTs require explicit class once new-insert guards are installed. No database/browser/provider execution, schema/SQL/config/handler/UI changes, new pilot producer implementation, or new manual review UI in this lease. This is compatibility classification, not full pilot delivery/settlement proof. Source now frozen pending independent review.
