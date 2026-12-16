# Default Inbox gate — Nov16 user decision

The user explicitly chose to keep Inbox gated until its accounting rule is defined. The research companions record that answered decision; Instagram remains included. No original50-unit/public-only accounting rule changed.

Existing scheduling options and review already denied Inbox. The broader audit found a real public-readiness inconsistency: mounted `GET /accounts` returned `tiktok_inbox` as ready after a genuine OAuth `video.upload` grant. The exact native assertion failed before the fix. A narrow shared capability projection now turns otherwise-ready Inbox into unavailable/unsupported, preserving existing prerequisite reason precedence and Direct behavior.

The same two native cases pass after the correction. One obtains a genuine `user.info.basic` + `video.publish` token with no `video.upload`; Direct is ready. The second obtains all three scopes and proves Inbox stays gated despite actual provider upload capability. Both perform actual mounted OAuth discovery/selection and default account/options/review/confirm routes; denied attempts leave zero new post holds, jobs, operations or content calls. Final regression: **2 native +4 existing account-summary cases pass, zero skips**. Full TypeScript and three-file Biome checks pass.

The default mode admission and strict Direct snapshot checks are separately source-audited; this is not a claimed native worker run or full Direct publication on24. Root owns independent review and later25 acceptance. All provider HTTP is controlled; schema/model/journal, leased scheduling code and commercial/supplier/advanced-Identity deferrals were unchanged.

`receipt.json` pins source and evidence boundaries. Raw RED, GREEN and final-six logs plus the exact invocation are retained here and in the persistent cache. Two earlier fixture-construction errors are retained in the cache and explicitly excluded from product findings.
