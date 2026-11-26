# Publishing32 UI successor — scoped proposal

Status: new unmounted display component only; frozen32 dispatch/accounting/SQL/Creative/auth/OAuth/cancel files are unchanged. No mounted or browser acceptance. This follows the current root assignment after pushed `d0843ddc`.

## Actual UI gaps

`client/calendar-client.tsx` renders each day's time/status and `PublicationDelivery`. No Publishing TSX caller submits `/placements/reschedule/review` or `/placements/cancel`. The native-backed commands exist, including explicit TikTok consent, but users cannot open a saved placement and complete those actions.

`infrastructure/pilot-publication-recovery.ts` returns only `externalId`. Its `accountingPending` requires a final outcome and a held reservation, so a nonterminal multi-ID anomaly is invisible as accounting attention. `client/publication-delivery.tsx` cannot display every durable public ID. `canResume` lacks a protocol condition: TikTok can be offered a YouTube upload-continuation action which the actual server later rejects. Late-evidence lookup recognizes only V1; V2 unknown-init late receipt reachability needs a native reproduction before a core repair.

## Small server contracts needed after core lease

1. Add a current-member placement edit-context GET, scoped by workspace and placement, with private/no-store responses. Return actual current placement revision; immutable reviewed caption/mode/disclosures/timezone/offset; original account ID and **current** revision; exact media/version ID and authorized preview reference; actual approved duration; and allowed cancel/reschedule actions/reasons. A raw account or media locator is not authority. Local cancellation must remain available when optional provider/storage configuration is absent. Preview or new-review failures must not suppress known-unused cancellation.
2. The existing reschedule POST already accepts a new `tiktokDirectConsent`. It remains a fresh reviewed revision followed by the existing confirm CAS. Its current shape changes time, not caption/disclosures/interaction fields. The UI must preserve those material fields and require explicit fresh consent matching them. Changed creator settings that cannot represent the original snapshot require safe cancellation followed by a new placement; the client must not silently rewrite the snapshot or precheck agreement.
3. Add an operation/version-scoped public-evidence page to authenticated delivery reads. Derive distinct decimal IDs from **all** original V2 immutable status outcomes and validated late inbox observations, including historical anomaly receipts. Keep lossless strings. Page at100 IDs using a validated workspace/operation/version-scoped keyset cursor; cursor possession conveys no authority. Never truncate history to the latest receipt or let a later single-ID result clear an anomaly. A separate `cardinalityAttention` comes from the exact same durable facts as the workspace admission fence; `reservationState` comes from the actual original reservation. Do not relabel an already captured reservation as held.
4. Derive `canResume` only for the supported V1 exact resume proof. TikTok actions are read-only original-publish-ID observations, plus narrowly authorized local recovery of an actual late V2 session receipt. Unknown initialization without such evidence offers no retry/create/reset action.

Proposed read-only page DTO: `tiktok_public_evidence_view_v1`, operationId, version, publicIds[0..100], cardinalityAttention, reservationState(held|captured|released), hasMore. Cursor stays in the parent paging response. `client/tiktok-public-evidence.tsx` validates this display DTO and renders all supplied IDs and truthful accounting, with an explicit more-results action. It has no network, provider URL, publishing, grant or quota authority and is not mounted yet.

## Mount/control flow

Calendar opens a placement editor keyed by actual actor/workspace/generation/placement/revision. Load the context; display the approved private preview/caption/labels/account/time. For TikTok, use `TikTokDirectReview` with actual current account revision, actual duration and exact media key. User choices start unselected. Fetch fresh creator details, choose current public privacy/interactions and reaffirm terms. Explain that material fields remain fixed for rescheduling. Validate date/time/fold selection with existing time handling.

Submit one stable requestKey per exact reschedule intent. Render returned review digest/revision and complete the existing confirm with a separate stable key. Permanent replay precedes optional provider configuration on the server. Save no provider state/token/creator session binding in localStorage. Lost response reloads context instead of guessing success. Cancellation uses expectedRevision, preserves its own request key on transport failure, then reloads calendar/context.

All async results, loaded media/creator data, dialogs, request keys and public-ID pages clear synchronously on actor/workspace/generation/placement changes. Public evidence pages also reset on operation/version change. The new pure display keeps no private async state; the authenticated parent owns this boundary.

## Acceptance before mounting

Rendered tests: reload context; initial unselected consent; creator expiry; account/media/revision changes; delayed workspace-switch responses; no cancel while content exists; date-time fold/gap; exact command-key reuse; changed intent gets a new key; successful reschedule requires fresh confirm; no old private IDs after replacement; multiple IDs stay strings; partial pages say more exists; no retry/reset controls on uncertainty.

Native mounted routes: context foreign/missing-session/current-member denial; creator-read-only cancel/reschedule and original release; unknown initialized cancel denial; late V2 positive recovery reachability without new init; separate historical/current IDs; multiple-ID fence and reservation truth after later observations; provider-config outage replay/local cleanup. Browser: saved placement reopen from Calendar, real Clerk workspace switching, authorized preview and controlled creator transport; no live publication.

## Exact late-V2 producer and expected recovery probe

The real producer is the sole public `writePostOutcomeInTransaction(tx, genuinePublishingJobsCapability, originalClaimedOperation, originalPhase, actualKnownOutcome)` entry, which delegates V2 to `writeTikTokPostOutcomeInTransaction`. When the exact original phase no longer owns a live job lease/fence/version, a known session/public/cardinality result is appended to `publishing_evidence_inbox`; it is not applied to the old fence. The entry checks genuine capability before reads/writes. No browser or proposed display component writes this envelope.

For a lost initialization acknowledgement the actual producer envelope is:

```ts
{
  protocol: "pilot_publication_late_v2",
  operationId: originalOperation.id,
  phaseId: originalInitializePhase.id,
  outcome: {
    kind: "session",
    sealedSession: Buffer.from(actualSealedLocator).toString("hex"),
    sessionKeyId: originalRetainedKeyId,
    providerReceipt: {
      protocol: "tiktok_direct_session_v1",
      publishId: actualInitializeResponse.publish_id,
      sourceTokenDigest: originalInitializePhase.fetch_token_hash,
      sourceExpiresAtMs: originalInitializePhase.fetch_expires_at_epoch_ms,
    },
  },
}
```

Inbox workspace/job/fence are the same original workspace/job/phase fence, independently checked by the SQL late guard. `actualSealedLocator` must come from the actual server keyring/AAD-bound `sealTikTokPublicationLocator` after a genuine controlled init response; declaring a plaintext publish ID is insufficient. Neither the original bearer token nor rendered media URL is returned in this envelope/DTO.

Concrete native probe: use real review/confirm and creator phase; pause the controlled provider's first init acknowledgement after actual request dispatch; expire that actual job lease using the test-owned connection; let the real worker observe the expired original and enter `attention/unknown_create_no_safe_lookup`; then resolve the original controlled init with its known publish ID. The actual completion path should append the immutable late-V2 session receipt and keep original held1 with init count1. Current delivery/recheck only search late-V1, and default discovery excludes this attention+initialize cohort; assert current GET canRecheck=false/POST409 as the suspected red. Test harness expiry is a controlled crash simulation, not permission to clear production leases.

Expected repaired public contract: current original member or current owner requests the existing exact operation/version `recheck`; server validates that the known original V2 receipt belongs to this operation/phase/fence and queues `lookup_only`. Worker claims a **fresh** fence and `recover` phase referencing that exact immutable evidence ID. Recovery performs no new initialization, upload, creator query or media-token mint. It compares the whole original known result and binds the same encrypted locator/publish ID while preserving original held1. Any owner adoption is observe-only. A later explicitly authorized status check uses only that exact original publish ID. `canResume` remains false for V2. Stale receipt substitution, foreign operation, changed token digest/expiry/key/phase/fence and blind unknown init without a known receipt all fail closed.

For late public evidence, use the actual status receipt from the original `probe/verify` phase, with all real string publicIds, exact original publishId, remoteId/evidenceHash for a single public result, or `kind:unknown,reason:public_cardinality_unavailable` plus the complete actual receipt for an anomaly. The SQL late/recover matrix already declares the anomaly form, while `assertTikTokPhaseOutcome` currently excludes unknown from recover; verify this exact producer/DTO mismatch independently before changing it. The display projection must read the immutable late anomaly even before local recovery, so it never hides known IDs or reopens workspace admission.
