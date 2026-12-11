# PR127 bounded ownership/rollback harness review

Read-only design/body/evidence review2026-12-11. Approve explicit90,000ms test budgets for the ownership-transfer/removal case and the existing byte-release rollback/confirmation-retry case only. Keep describe60s default, other cases, existing restart90s, CI step/job budgets, SQL15s/locks and all production worker/provider limits unchanged. Add only fixed content-free ownership phase timestamps. Final exact diff, affected local verification and new-head CI remain separate gates.

Actual run48760851906/job149900084167 reports12PASS/1ownership timeout60000ms,62013ms case wall. Ownership performs genuine capture/admission, creates successor workspace, changes real owner/removes requester, checks old caller404 then completes real default cleanup with deleted bytes and captured lifetime action. No unbounded loop/sleep is introduced. Logs do not show a failed product assertion; timeout alone does not prove exact hardware cause or exclude a product stall. Affected local verification remains needed.

Rollback/retry passed at61246ms wall in this same run, with actual controlled quota projection P0001 reached, receipt confirmation retained, reconstructed retry and exactoneDELETE/onebyte-release/lifetimeaction assertions. Prior hosted run passed at60779ms wall. Although wall includes hooks, this repeated near-budget result supports a finite per-case allowance for genuine multi-phase proof rather than waiting for another timeout. Restart already90s passed this run and its diagnostics reached terminal fault and reconstructed outbox completion. No general suite timeout waiver is justified.

Raw failure evidence SHA256 5a365974b5b248bd20d29364965d6da4fe9a25bec2dd074fb03e252421a1baee. Test source remains unchanged at design review; exact final diff/hash must be reviewed before commit. Keep hosted failure retained and require full current-head CI.

## Exact frozen diff — SOURCE PASS

Reviewed working-tree delta against5377cc36 in terminal-query-retention checkout. Source SHA2565d1f7ae553802a8efbfd9e1962b2ca2ee93c2afb512d6938f7aea95303d4910a. Exactly two inherited60s cases receive explicit90,000ms: ownership transfer/requester removal, and byte-release rollback/confirmation retry. Four fixed content-free ownership phase messages and two release-recovery messages report timestamps only. No original statement, fault, route, transfer, SQL assertion or financial/storage assertion is removed or weakened. Describe60s, existing restart90s, all other cases and production/SQL/worker limits remain unchanged.

Root reports affected ownership nativePASS37.84s. Requested C run rollback case after its serial final regression under existing lease. This is source approval for the bounded harness repair, not a completed new-head CI or whole-suite verification claim. Final committed-head integrity and fresh hosted CI remain required.
