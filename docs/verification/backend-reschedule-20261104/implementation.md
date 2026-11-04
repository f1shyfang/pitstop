# Publishing reschedule implementation

The time-only reschedule command stops the old schedule when its transaction commits. The caller receives a new `draft` revision and must show that snapshot for explicit confirmation before the replacement job can be scheduled.

## Request and route

`POST /api/publishing/workspaces/[workspaceId]/placements/reschedule/review` accepts `requestKey`, `placementId`, `expectedRevision`, `localDateTime`, `timeZone`, and optional `chosenOffset`. The strict body cannot change content, account, media, provider options, or execution mode.

The application command is `createSchedulingService(...).reviewReschedule(tx, context, input)`. The public composition is `reviewPlacementReschedule(workspaceId, input)`. The result uses `PlacementRescheduleReviewResult` and always has state `draft`.

## Author and delivery history

Every new review snapshot stores `review_author_user_id`. The column stays outside the content digest. The migration backfills revision 1 from `publishing_placements.created_by` and leaves higher legacy revisions null. Confirmation uses the stored author when present. It falls back to the placement creator only for a null revision 1 author.

The private job classifier checks every placement job and requires matching immutable snapshots and approval records for historical jobs. Only pristine jobs completed with reason `rescheduled_before_claim` count as safe history. Operation headers, attempts, allowance reservations, settlements, and job-linked evidence inbox rows block the revised workflow. Pending reschedule drafts require a stored author, a null approval pointer, the exact reschedule reason, no current job, and at least one proven retired job.

The old durable distribution hold, the superseded temporary review hold, the new snapshot, the new temporary hold, the placement update, the command receipt, and the audit event share the caller transaction. The new review expiry and schedule window are checked after any distribution release. Pending draft cancellation releases only its temporary hold and does not call the durable distribution release.

## Rollout

The route is disabled unless `PUBLISHING_RESCHEDULE_ENABLED=true`. The default is disabled. Apply the additive migration and deploy author-aware confirmation and cancellation to every serving command instance before enabling the route.

If higher revisions exist, a rollback must keep the author-aware confirmation and cancellation behavior or fail closed for those revisions. This implementation does not apply a production migration or enable the route.

## Verification

The test added for rescheduling failed before the application command existed. Its baseline result was `expected undefined to be type of 'function'`.

The focused owned suite passed with 49 tests across scheduling PGlite, route boundary, composition guard, and route inventory. The full Publishing portable suite passed with 179 tests, 8 skipped, and 4 todo. It used no native scheduling database.

Route type generation passed with a closed-port loopback `DATABASE_URL`. TypeScript passed with `tsc --noEmit`. Biome passed on the nine changed TypeScript files.

Native claim races and the author migration backfill test are owned by the native worker. The production build and CI results are recorded by the parent integration work.
