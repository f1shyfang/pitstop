# Studio and Library

A member discovers creative formats, saves a draft when its real prerequisites are met, and finds persisted drafts through Library search and format filters.

## Sub-features

- `studio-discovery`: browse catalog and format entry points.
- `studio-draft`: save real creative inputs and reopen the draft.
- `library-search`: search and filter workspace drafts, including empty results.
- `studio-schedule`: open a saved ready-video variant and follow the separate Publishing scheduling journey.

## How to get to it (user POV)

- Sidebar `Studio` → `/studio`; choose `Browse configured formats` or a format card under Content formats.
- Open `/studio/create` and follow a format card's actual `/studio/create/:slug` link.
- Open Library through Studio's `Library ›` link, the Studio tabs, or `/studio/library`.

## Driving it with Playwright

Preconditions: real test session and selected UI-created workspace. The maintained executable journey uses AI Studio Images (`/studio/create/ai?tab=images`), whose prompt-only draft save works without a generation provider or media. Other modes may require verified media. Run the authenticated harness in SKILL.md for this journey. Generation additionally requires configured providers, a server quote and approved allowance; those are not default local seeds.

- **Discovery.** `await page.goto(baseURL + '/studio')`; click `page.getByRole('link', {name:'Browse configured formats', exact:true})`; require `/studio/create`. Snapshot catalog links, then click `page.locator('a.format-card[href="/studio/create/ai?tab=images"]')`; AI Studio Videos uses `?tab=videos`. A selector ending at `/ai` matches neither card. Repeat from its Content formats card on `/studio`.
- **Draft inputs.** For the AI Images builder, `await page.getByRole('textbox', {name:'Draft title', exact:true}).fill('Verification draft')`; fill the rendered `Script or prompt` textbox (AI modes use `Prompt`). Capture the actual supported-mode/media prerequisites before submitting. `await page.getByRole('button', {name:'Save draft', exact:true}).click()` when available. Require a saved draft identifier and successful real save response.
- **Library.** `await page.goto(baseURL + '/studio/library')`; `await page.getByRole('searchbox', {name:'Search the Library', exact:true}).fill('Verification draft')`. Wait for the real list request, then require `page.getByRole('button', {name:new RegExp(draftTitle)})`. The card name includes status, format, title and date; exact text matching on just the title fails. Open the card, reload Library and reopen it (the modal itself does not survive reload). Require the heading containing the title. Read `/api/workspaces/:workspaceId/creative/creatives/:id/variants` and compare `input.prompt` to the submitted prompt. Record the read-only creative response alongside screenshots.
- **Filters/empty.** Click the visible `Video`, `Slideshow` or `Image` format button matching the saved draft; verify it stays present. Search a unique absent term, require `No saved drafts`, clear search and require the draft again. Capture each action and request/result.
- **Library entries.** Repeat navigation via Studio's `Library ›` link and its Library tab, requiring the same workspace results. Keep route-level direct-navigation evidence separate.

## Gotchas

- Empty DB has no drafts, verified media, saved sets or provider quote. Search of an empty library is not a passing search-for-saved-draft journey.
- Some modes have different save actions or unavailable capabilities. Record the actual mode and requirement failure; don't silently swap to an easier format.
- `Save and generate` is a separate operation that may invoke paid providers. Do not treat it as a draft-only save.
- The older README's 46 fixture formats/24 saved posts are not a current workspace seed contract.
- Search is debounced. Wait for resulting network/UI state, not an arbitrary short sleep.

- The executable journey verifies AI-image draft persistence, not every format or actual generation. Never generalize it to custom uploads or media generation.

- The public variants GET exposes the saved prompt at `variants[].input.prompt`; the client's `StudioVariant` type calls that property `draftInput`. Use the observed wire shape for API evidence.

- `Schedule post` now opens a real scheduling form. A saved AI-image draft does not supply eligible ready video; the complete downstream proof uses the explicit synthetic external-producer baseline and [Publishing scheduling](publishing-scheduling.md). It does not certify video generation.


## Classified source-post library and company adaptation

This is separate from the saved Creative Library above. Sidebar `Datasets` opens `/datasets`, then `Classifications & posts`. It requires eligible corpus posts, an explicit Identity company-to-dataset binding, a real Brand Kit and separately configured pilot model manifests/allowances. Use the `VERIFY_LIVE_POST_LIBRARY=1` opt-in and operator setup described in `docs/post-library-evaluations.md`; default verification does not enable paid calls.

The real corpus journey is category filter → `Search posts and patterns` → `Search library` → `View breakdown` → `Draft for my company`. Select confirmed Brand Kit facts, supply message/takeaway/reader response, confirm the displayed structure and queue three alternatives. Run the separate social-post worker against the same owned database. Save edited text, validate that revision, accept, copy/download, reload, and reopen from `Saved drafts`. Check exact export bytes, observed counters versus model interpretations, and blocking findings independently. A saved empty draft or queued job is not successful generation. Missing/failed analysis must not hide eligible posts.

The PR109 native walkthrough retained actual 233-post corpus proof and a validated fictional Rust-eze adaptation. Its separate model-quality screens failed release thresholds; the successful browser journey does not certify classification/retrieval/drafting quality. See `docs/verification/post-library-pr109/` for versioned counts, gaps and failures. Retain evidence outside scratch and follow the parent skill’s cleanup rules.
