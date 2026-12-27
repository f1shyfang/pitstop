# Publishing scheduling

A member reviews a ready video's destination, caption, disclosures and time, then explicitly approves a frozen placement and sees durable scheduled work in Calendar.

For the distinct controlled Instagram owner-connection/new-copy journey, use
[the Instagram recipe](instagram-scheduling.md). The steps below describe the
existing YouTube populated profile.

## Sub-features

- `placement-options`: load eligible ready media, current accounts/modes and approved campaigns.
- `placement-review`: persist the immutable placement snapshot; edits invalidate it.
- `placement-confirm`: explicitly approve and atomically schedule one future job with media retention.
- `placement-calendar`: reload Calendar and inspect the scheduled placement.

## How to get to it (user POV)

- Open Studio → Library (`/studio/library`), open a saved creative and its ready video variant, then click `Schedule post`.
- After successful scheduling, click `Open Calendar`; Calendar is also reachable from Strategy.

## Driving it with Playwright

Preconditions: real Clerk test session, selected UI-created workspace, eligible connected account, ready approved video with immutable provenance/storage identity, and current Billing entitlement. When selecting a campaign, it must already have an approved immutable brief. Empty migrations supply none of these. Launch with `VERIFY_POPULATED_PRODUCERS=1` and drive with `VERIFY_FOCUS=studio,planning,publishing` as shown in SKILL.md. The helper supplies only synthetic external account/Billing/ready-media producer outputs; the browser must create the campaign, brief, approvals, placement and Publishing job.

- **Open.** In Library, open the card whose observed title is `Synthetic producer output <id>` from `producer-fixtures.json`. Click `page.getByRole('button', {name:'Schedule post', exact:true})`; scope later controls to `page.getByRole('dialog', {name:'Schedule post', exact:true})`. Require `Ready video` and real options from `/api/publishing/workspaces/:workspaceId/placements/options`.
- **Inputs.** Choose the fixture account in `Publishing account`, `youtube_shorts` in `Publishing mode`, and the UI-approved campaign in `Approved campaign (optional)`. Fill `Caption`; explicitly select `No, not made for kids` in `Made for kids`, choose the intended `Notify subscribers` setting, and check `I understand this post will be public.` and `AI-generated media`. The browser also verifies that omitting the audience choice blocks review. The latter's persisted disclosure value is `synthetic_media`. Fill `Local date and time` with an actual future time (the harness chooses one hour ahead), set `IANA time zone` to `UTC`, and capture the completed form.
- **Review and edit.** Click `Review schedule`; require `Review snapshot` and `Approve and schedule`. Edit Caption and require the approval control to disappear. Click `Review schedule` again; record the real `/placements/review` result and require the new frozen caption and selected campaign. Review alone must not create a Publishing approval or job. `Request fresh review` obtains a new snapshot without changing the form; use it after expiry or stale-reference rejection. Network retries must preserve their request key.
- **Confirm.** Click `Approve and schedule`; capture the actual `/placements/confirm` status/result and visible `Scheduled for …`. Do not substitute an API mutation or seed for this action. Scheduling rechecks current references, entitlement, media provenance and review validity before atomically committing approval, retention and future work.
- **Reloaded Calendar.** Click `Open Calendar`, require `/strategy/calendar`, select `UTC` in `Display timezone`, reload and select UTC again. Open the day button named by the scheduled `YYYY-MM-DD` (with optional `, Today` suffix), require its placement item and the `· scheduled` detail. Record read-only `/api/publishing/workspaces/:workspaceId/drafts` plus scoped SQL proof from the manifest-owned DB.
- **Persisted proof.** Require state `scheduled`, one approved Publishing review, one `ready` future job, matching placement revision and snapshot digest, an execution deadline and `member` required role, and one active Creative distribution retention. Capture these in `scheduled-database-proof.json` alongside screenshots/action records. A toast or HTTP 200 alone is insufficient.

- **Optional Calendar and schedule edits.** Launch a separate isolated instance with both `VERIFY_POPULATED_PRODUCERS=1` and `VERIFY_PUBLISHING_RESCHEDULE=1`, then drive with `VERIFY_FOCUS=studio,planning,publishing`. This enables `PUBLISHING_RESCHEDULE_ENABLED` only in the owned local server. After retaining the original job proof, exercise Previous month, Next month, Today and temporary Tokyo display. Open the scheduled placement in UTC through Manage schedule. Require a clock gap to block review and a repeated local time to require a choice of offset. Return to UTC for a new future review, confirm, reload and verify the saved time. Cancel the same placement and verify the cancelled state after reload. The single-placement profile does not exercise pagination past 50 rows.

## Gotchas

- The default empty run lacks account/media/entitlement prerequisites and must fail the dependent journey. Draft-only Studio evidence does not prove scheduling.
- Populated producers simulate external OAuth/account, purchase/entitlement and generation/storage outputs. They use production vault/hash/storage/entitlement contracts, but no real YouTube OAuth, payment, paid generation or object-store upload occurs. Standalone producer setup verifies the actual browser JWT with Clerk's Backend SDK and current session, then uses production `requireActor`, membership, generation and quota contracts. This setup authentication is distinct from normal Next request authentication. The synthetic paid catalog/credit lot does not prove free-pilot generation or production pricing. Browser scheduling separately uses normal Clerk request authentication. Only the fixed dummy R2 account host is intercepted in the browser. Isolated server SDK reads use the owned controlled HTTP transport; live R2 HTTPS/fetch is blocked. Application APIs remain real.
- Never seed the campaign, brief, campaign approval, placement, Publishing review or Publishing job under test. The seeded Creative generation job belongs to the explicitly disclosed external-producer baseline, not scheduled Publishing work.
- Editing any intent requires a new review. Do not force approval of an expired/stale snapshot or accept duplicate jobs after a retry.
- DST gaps are invalid; repeated local times require an explicit offset. The browser uses UTC for actual confirmation. Its DST assertions exercise the editor without submitting a DST time.
- This proof captures durable future work before testing a reschedule and cancellation. Workers are disabled, and no social publication or provider acceptance is claimed. Report omitted external flows as unverified.
- Prior disabled-control and unbound-adapter reports are historical failures. Current success requires a fresh retained result; this recipe alone makes no pass claim.
