# W06 ready Creative → editable linked draft → reviewed dated outcome

Read-only reconciliation, 2026-12-11. Root-confirmed GitHub main is a413e2cab50e16c20556f728d0daa49d9783f949; local integrated candidate contains query127/erasure128 and W04 work. No remote refresh, runtime/test/DB/browser/provider action, source change or Git mutation in this audit. Diff against maina413 is empty for Publishing composition.ts, application/scheduling.ts, scheduling-composition.ts and infrastructure/pilot-publication-runtime.ts: the gaps below already exist on confirmed main, not introduced by W04. Open PR113/122 ownership remains root-confirmed, not newly fetched here.

## Existing finite scope and completed bindings

W06 is original Creative-C12, Publishing-P03–P09, Planning-P07/P13/P14. Its dependency is an existing exact ready Creative revision plus W04 account/grant readiness, not new slideshow/persona accounting. It is fourth in the finite backlog, ahead of W05.

Already present, do not rebuild:

- Real Creative ready-media/provenance/retention ports (`creative/infrastructure/{publishing-media,distribution-media,instagram-distribution-media}.ts`), registered generated-output capacity/terminal and merged124 deletion protections.
- Real manual scheduling service and mounted review/confirm/reschedule/cancel handlers (`publishing/application/scheduling.ts`, scheduling-composition.ts, scheduling-handlers.ts), exact media/account/campaign checks, immutable snapshot/review/command receipts, member authorization and account-currentness. Review creates a persisted placement and confirmation creates its real job atomically.
- Calendar/read/detail/draft-list/draft-edit APIs and mounted clients. Plain unscheduled caption drafts have real CAS/idempotency/audit behavior; they are not a placeholder CRUD project.
- Real capability-owned internal runner `/api/internal/jobs/publishing/run` and standalone publication-cli.ts. Default runtime dispatches persisted YouTube protocol1, TikTok Direct protocol2 and Instagram protocol3, including original terminal authority, actual finite publication hold, unknown lookup-only handling, revoked-authority reconciliation and retention cleanup. PR119 already bound it; stale “no production worker” statements are false.
- Canonical0007 +0015/0016 underpin scheduling/review authors;0029 is original Pilot post accounting;0032/0033 are provider-aware/Instagram protocols. No new migration is justified simply by beginning W06.

## Highest-priority concrete missing seam

**The retained editable media-linked draft cannot traverse the mounted default path.** `publishing/composition.ts:545` rejects any non-null creativeVersionId/mediaId before entering createDraft, with PROVIDER_UNAVAILABLE. Its editDraft rejects non-null refs. `application/draft-edit.ts` only permits exactly saved caption + null media refs and explicitly rejects any immutable review/job/history. `PlacementReviewRequest` has no existing-draft ID/version; `scheduling.ts:805` always allocates a new placement UUID. The actual SchedulePlacement client calls placements/review directly. Thus successful direct scheduling does not prove save→reopen/edit linked draft→review/confirm the same draft. This is concrete retained implementation incompleteness; no live provider or new format is needed to reproduce it. No test was executed in this read-only task.

Approved existing authority: original Publishing-P03 in the finite112; publishing technical-spec API rows51–53 require bounded creative-ref drafts, member CAS edits, then reviewed confirmation; original Creative-C12 requires exact ready revision→account/campaign→final result/reload. The existing media validation failure should be repaired through real same-AppTx ready-media/provenance validation, not removed or replaced with caller truth.

**Recommended next finite increment:** existing genuinely generated ready video → persist source-linked undated draft → list/detail/reload → edit its allowed caption/account/mode/campaign fields under real draft CAS → review that exact draft/version → confirm into dated placement/job → actual default worker → provider-controlled terminal outcome → detail/calendar reload. Keep unchanged original generation and distribution provenance; only permit caption/source changes already supported by the approved exact revision contract. If a new caption or unchanged-Custom source needs D7's separate distribution revision, stop that affected leaf at its honest boundary rather than inventing a zero-price generation receipt. Begin with the unchanged original generated caption/source to use the existing contract.

Before source edits, reproduce mounted POST with actual ready media returning503 and the inability to bind review to a saved draft. Design an explicit additive command/CAS shape preserving direct-review callers and permanent original receipts. Never reopen a reviewed/effect-marked placement for free editing; old jobs/reviews/snapshots remain immutable. Determine schema need from that design rather than allocate an index/table by habit.

## Verification and gates: implemented is not current accepted

- `draft-edit-routes.integration.test.ts` uses PGlite and real mounted POST/PATCH/auth/tx: plain draft edit/replay, foreign/stale cases, audit rollback, and actual reviewed drafts rejected unchanged. Related draft-list/detail contracts cover read DTOs. They establish safe narrower behavior, not linked-draft readiness.
- `scheduling.test.ts` + `scheduling.postgres.integration.test.ts` cover existing direct review/confirm, timing/CAS/cancel history and races; actual native scheduling requires SLOWLANE_SCHEDULING_TEST_DATABASE_URL plus its explicit allocation guard.
- `pilot-publication.postgres.integration.test.ts` already exercises actual review/admission/default phases/public proof/settlement, permanent replay without configuration, unknown initialization, duplicate-risk consent, revoked original terminal, real quota boundary, DB budget and standalone CLI. It uses PILOT_CONNECTION_TEST_DATABASE_URL. Its shared seedPublicationCreative fixture explicitly seeds preverified existing Creative source facts: valid bounded consumer proof, not genuine generation→publication whole-workflow proof.
- `tiktok-publication.postgres.integration.test.ts` uses the same dedicated URL and registered0032. Instagram historical runtime evidence records15 actual native cases at registered26 with controlled Meta/R2; publishing32 mounted review records63 portable +7 injected controls, not native/browser. Instagram browser-main26 has14 driven cases plus nested assertion, real Clerk and actual services/decoder, but synthetic paid source prerequisite; no worker/live Graph publication, not free Pilot admission. Do not sum these as current acceptance.
- Current branded CI selects W04 OAuth routes/recovery/progress/Metrics and Creative terminal/deletion suites. It does **not** select the existing publication/TikTok/Instagram runtime native suites or native scheduling suite. Generic ci.yml runs tests but lacks their dedicated URL, so native cases can skip. W04's38 passing cases do not close this gate. A follow-on explicit required serial gate should reuse the existing exact target guards; inspect each suite's timeout/prefix/requirements before admission. No new guard bypass or fallback is proposed.

## Remaining W06 leaves, not silently waived

| Original scope | Current state and remaining boundary |
|---|---|
| P03 / C12 | Highest concrete seam above; direct reviewed scheduling exists but editable linked-draft lifecycle does not. |
| P04 | Manual review/confirm/reschedule/cancel implemented. Need full current exact fields, DST, batch/partial and race evidence; no blanket approval for all destinations. |
| P05 / Planning-P13 | Calendar exists; composition.ts:445 explicitly reports plannedDrafts unavailable and client renders that boundary. Undated Planning→Publishing queue integration remains real missing work, not a broken calendar parser. |
| P06/P07 | Default runner exists. Reverify controlled current due execution/processing/public/restart/unknown/partial-destination outcomes, then separately authorized actual providers. Never resend ambiguous originals. |
| P08 / Planning-P14 | Owner policy save/daily-limit rows exist. Their persistence does not establish independently approved automated placement bridge/disable semantics. Manual linked-draft completion is independent of enabling this; new recurring schedules are not authorized. Preserve PR122 general Relay ownership. |
| P09 | Platform-request persistence/audit exists in composition.ts. Need actual auth/error/reload acceptance; no outreach implied. |
| Review retention | expirePlacementReviews currently performs lazy released_at UPDATE from scheduling commands only. A durable abandoned-review cleanup requirement is retained by technical-spec39–41, but its actual Creative hold semantics need tracing/reproduction before calling this a leak; do not add a generic delete sweep. |

## Priority and operational limits

Complete W04 routing current native/hosted verification first; its pagination obligation remains unresolved. W03 approved365/earlier-license content and24-hour receipt retention remains unfinished and locally designable, with deployed retention/restore evidence separately external. Do not declare either complete or externally blocked merely to move on.

For the next whole product journey after those active gates, W06 linked-draft→review→dated outcome has higher finite-backlog priority and can use already implemented generated media; no reason to first implement new W05 formats/accounting. Keep Inbox gated pending its one-to-many accounting decision; retain LinkedIn outbound/new private sharing/Advertising activation, supplier/commercial/advanced Identity deferrals. Actual account grants/scopes, decoder/private storage and authorized provider publication are explicit operational prerequisites. Controlled transports prove integration boundaries, not live publication. PR113 Brand/Planning settlement and PR122 chat/Relay/context changes retain ownership and must not be overlaid as presumed W06 completion.
