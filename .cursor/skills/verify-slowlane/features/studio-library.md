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

- **Private video preview (populated producers).** In Media, click the exact ready video's Preview button. Require the real protected preview route's302/no-store response to the owned R2 object, actual browser metadata and advancing playback. Anonymous requests must return401 without a redirect; the same media ID through the other UI-created workspace must return400/NOT_READY without a URL. Switch workspace, reload and require the video/preview to disappear, then switch back. The isolated R2 SDK transport serves actual immutable fixture bytes; no live R2 request or provider acceptance is claimed.
