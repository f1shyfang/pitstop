# Deferred angle-list pagination in the campaign UI

29 October 2026. Read-only assessment preserved at root's instruction; **implementation is paused**. Base: `b2a12cbfded7f7d2fff3f112f4a73bb54c7acf69`. Root prioritized completing the in-progress native acceptance, essential checks, full-suite reserve and final evidence within the user's deadline of 05:51:58 UTC. No source GO is implied by this document.

Estimated bounded package: **20–30 minutes including source review, focused tests and a browser probe**; 15–25 minutes would cover only implementation/tests. Reassess at 30 minutes or before adding another production file. The full combined suite and final program receipt need their own remaining-time reserve.

## Useful outcome and exact source scope

The angle API already returns default-25 pages with `nextCursor`, signed audience/workspace scope and descending exact-timestamp/UUID ordering. `CampaignEditor` currently consumes only `items`, so older angles cannot be reached. Its successful manual-create path also refetches and replaces the first page.

Allow only:

1. `apps/web/src/components/fastlane/strategy.tsx` — CampaignEditor angle-list state and controls, including its existing post-create refresh.
2. `apps/web/src/components/fastlane/strategy.test.tsx` — focused component regressions using deferred responses.

No API, repository, schema, shared hook/client, owner contract or provider changes. No account/review/full-wizard acceptance is included. Stop and reassess if another UI lifecycle defect needs a wider repair.

## Required behavior

- Track the loaded angle rows, next cursor, request-in-flight state and scoped load error. Fetch the first page on the current audience scope, and show **Load more angles** only while a next cursor exists. Disable duplicate submissions while its request is active.
- Send the opaque cursor unchanged through URLSearchParams together with the current audience ID. Append the next page in server order, deduplicate by stable ID, and retain requested campaign-selection order separately. Do not sort or reconstruct selected IDs from visible rows.
- A failed next-page request preserves rows, cursor and selection. Show useful feedback and let the same control retry that cursor. Reaching the last page removes the control.
- Fence completions with current workspace generation, workspace ID, audience ID and campaign ID, plus a monotonically increasing request/refresh revision. Invalidate on scope change/unmount. A late success or failure from an obsolete scope must not replace rows, cursor, loading state or errors.
- Keep `angleIds` independent of pagination. Already selected IDs outside the first page remain selected and remain in save payloads; their checkboxes appear checked once their page is loaded. Preserve the existing deliberate selection clear when the user changes audience.
- Route successful manual-create refresh through the same scoped list logic. It must not discard already loaded older rows or selected IDs. A fresh first-page merge can prepend the new page and retain older loaded rows with ID deduplication, updating its next cursor consistently; subsequent duplicate pages must still advance correctly. Invalidate stale reads spanning the mutation. Do not change the manual POST/API contract.
- Use functional selection updates where this region appends IDs, so asynchronous creation cannot overwrite a newer selection. Do not change campaign saves, optimistic versions, server readiness rules or unrelated campaign loading.

## Required verification before acceptance

Component regressions must cover two-page visibility and final-page removal; repeated IDs and duplicate clicks; failed-page retry with identical cursor; delayed page two after audience/workspace change or unmount; selected older IDs retained in state and save payload; and post-create first-page refresh preserving loaded older rows/selections. Preserve existing Strategy tests. Independent source review checks cancellation/fences, request ordering and selection behavior. Run focused Strategy tests, type generation and TypeScript checks; root decides whether its already-required final build/full suite covers this source or needs repeating.

For actual browser proof, use the existing retained audience with more than 25 active angles, after independently checking its count. The final accepted campaign from the earlier first-step run is at step 2: clicking Back or the Angles progress control performs PATCH, so that must not be called a read-only setup. Root may explicitly authorize a fresh synthetic campaign POST and step-1 PATCH selecting known older IDs before a baseline; otherwise choose an already suitable step-1 draft. Do not fabricate a route/query flag to bypass persisted state.

Then the probe only opens the page and clicks Load more angles. Require the older exact rows and their checked state, no duplicate row controls, unchanged campaign IDs/version/ordered joins before/after the read-only portion, only GET pagination requests plus legitimate successful bootstrap, no provider/account actions or unexpected errors, and acknowledged cleanup. Persist source pins, actual API/page results and independent row proof. No whole-wizard, domain, Billing or live-auth acceptance follows.

## Independent review clarification

Independent Sol review passed the bounded plan at `ca8e685ef684735b41d1fa32df46a02d901f6201`; implementation remains paused. The actual component name in `strategy.tsx` is **Planner**, not CampaignEditor; the two-file path/region scope above is unchanged. Add a specific regression for successful manual-create refresh followed by an overlapping page containing only duplicate rows: the next cursor must still advance without losing loaded older rows or changing selected-ID order. This clarification does not authorize source work or expand acceptance.
