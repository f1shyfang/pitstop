# Advertising coverage and source ledger
Published default: `eaae7b4b8094db91cfeb40950d5f0081ae82d206` (`MichaelF/copy-webapp-template`). This is a template with Users only; requested PRODUCT/program/AGENTS absent. Secondary published recovery source: `a5c241ceba6356bc995dfdf9f15e3477ca0f8390` (`MichaelF/slowlane-recovery-integration`), inspected through exact Git objects, not assumed merged/deployed. Planning branch starts from default; no implementation imports.
Read secondary apps/web/AGENTS.md (Next documentation before coding), PRODUCT.md, domain-brief.md, program.md, shared-contracts.md, ui-ownership.md, advertising PRD/spec/amendments, recovery/received/advertising.md and actual domain/operations/activation/UI source. UI evidence is source inspection, not browser execution.

|Coverage|Existing recovery behavior/evidence|Planned requirement|
|---|---|---|
|Accounts discovery/select/reconnect/disconnect|meta-oauth.ts/store/credentials exist; handoff says lifecycle wrappers missing|R1|
|Campaign/ad set/ad incomplete drafts and archive|domain/advertising.ts, presentation/routes.ts, campaign API hierarchy|R2|
|Budgets, schedule, targeting, creative, destination|money/schedule validation and paid-advertising-settings.tsx|R3|
|Paused creation review/confirmation|operations.ts kind=create_paused; durable repositories/runner|R4|
|Separate owner activation|activation.ts + amendment; HTTP/UX incomplete in handoff|R5|
|Pause active remote campaign|No pause operation kind in operations.ts; prior PRD excludes it|R6 new scope|
|Cancel queued/partial/remote work|No cancel operation kind; cannot assume remote effects undone|R7 new scope|
|Outcome reconciliation, revoked initiator terminal path|runner/repositories; recovery flags credential/terminal fences unreviewed|R8|
|Reachability/loading/errors/permissions|settings component exists, narrow entry patch not browser proof|R9|
|Metrics/audit/outcomes|performance-lookup.ts; Performance owns aggregates|R10|

Identity owns actor/workspace/AppTx and service capability; Publishing owns vault; Creative owns immutable ready assets; Planning owns overarching campaign; Performance owns metrics; Billing owns explicit policy (no invented ad credits). Brand Kit and LinkedIn Outbound remain separate. Recovery holds, missing live credentials, native migration verification and frontend integration are dependencies, never completion evidence. Ten-domain ownership follows program/ui-ownership; new assignment is planning-only and supersedes historical GO for these artifacts.

Additional published UI baseline inspected per user steering: `origin/main` at `61486fb99e470f2a72a39458cdc6be040989d7d4`. Actual `apps/web/src/components/fastlane/settings.tsx` lines893–902 is Meta placeholder/See plans, line940 links ad-account; `strategy.tsx` line391 Paid ads/Both, line401 static TikTok and line456 Save draft; `app.tsx` lines399–401 static spend/no ads. PRODUCT.md and AGENTS.md match recovery versions (no diff). This UI baseline has no production paid launch proof; recovery components are additional unaccepted source. PRD requirements remain unchanged; no fact asserted as live behavior.
