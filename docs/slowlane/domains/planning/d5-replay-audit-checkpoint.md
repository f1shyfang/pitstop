# Planning D5 replay-audit correction checkpoint

Status: **DRAFT, source-only.** Owned branch baseline: `2adab7be2002a38595e62504972a364fd0ef061b`. Prepared implementation commit: `bb07d9eb2cd8569e2ce65410a1cb1ae6a52de02d`.

Implementation was assigned to **GPT-6 Luna / high**. Independent review was assigned to **GPT-6.1 Sol / medium**. Sol reviewed the earlier draft `e4bbe997066bd13db885dc530a673886418fd063` and found no functional blocker, requesting audit-wrapper formatting cleanup. The prepared commit above includes that cleanup; final review of this immutable commit is pending.

The implementation adds an internal per-dispatch callback that fires only after a new idempotency receipt is completed. The dispatcher uses that signal to append mutation audit events only for the first successful application. Exact replay results and stored receipts remain unchanged; identity and workspace authorization still run before dispatch.

Regression fixtures were authored for fresh versus replayed objective and campaign-create operations, including identical result DTOs and no wire-level `changed` property. Settings repository receipt completion uses the same callback contract.

**Verification:** tests were not run by the implementation worker. Root's prior scoped integrated-source results do not include this patch or its new fixtures. Root must run the Planning repository/settings regression suite and inspect the integrated diff before acceptance.
