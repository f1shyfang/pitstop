# Remaining integration units after PR #119 (26 November 2026)

This report began as a source audit on 16 November and was updated for the merged PR #119. Its open units are source-audit findings, not completed acceptance. They remain in the original112-obligation scope except where the merge-scope section records a deferral. Instagram V3's registered26 schema and conditional runtime are now integrated, with15 actual-main native passes; the controlled realClerk browser now passes14 driven cases plus one nested assertion, and current26 legacy proof is separately qualified. See [browser bounds](verification/instagram-browser-main26/README.md) and [legacy qualifications](verification/instagram-v3-legacy-main26/README.md). See [the qualified runtime record](verification/instagram-runtime-main/README.md). Inbox remains gated under the explicit user decision; that decision does not defer Instagram.

## Merge scope for PR #119

New Billing integrations are deferred. Public Guido request admission and
new Meta campaign activation remain unavailable on the default runtime.
Commercial payments and supplier purchasing remain deferred. The Pilot
allowances, quota ledger, and settlement and recovery for already admitted
work stay in scope.

The release candidate includes the registered chain through
`0037_pilot_planning_campaign_recovery`. The later Guido worker and
cancellation work will be reviewed with its public admission and Billing
bindings. The Planning/Brand consumer remains tracked in PR #113. Broader
Creative cleanup, Intelligence research and invalidation, and live provider
acceptance remain open in their respective domain issues. PR #119 is a
partial delivery of the 112-obligation program.

## Free Pilot Creative action admission and settlement

The integration branch now wires configured image and video generation to
the original lifetime allowances of 50 `creative.static` and 10
`creative.video` units. Migration `0034_pilot_creative_actions` installs
admission, terminal settlement and output visibility together. The default
runner settles the original action and exact output bytes. Existing paid
quotes retain their original funding path. The controlled Studio browser run
verified a free video quote and approval with the mounted endpoints.

On17November the user explicitly chose to keep persona training gated until its
accounting rule is defined. Training produces a reusable model and has separate
approval from base generation; no static/video mapping or new allowance is
authorized. Technical training lifecycle work remains included. Existing base
generation,50static/10video limits and already-submitted obligations retain
their own rules. This decision does not defer other Creative families.

## Pilot status, remaining allowance and exhaustion UI

The real Pilot summary API exists at `/api/billing/workspaces/:workspaceId/pilot`. Brand already mounts `PilotStoragePanel`, which reads that API and displays storage and competitor status/remaining/recovery/enrollment. The adopted account menu and Settings Pilot page now read persisted status and ten feature rows, replacing the old sidebar placeholder. Broad Pilot-G02 coverage still requires reconciliation across actual mutation bindings, resource lifecycles and exhaustion. Existing owners and unpublished Planning/Brand work must be preserved.

These findings prevent a whole112-obligation acceptance claim even if the current Instagram and private-preview units pass. Commercial payments, supplier purchasing and advanced Identity remain deferred.

The presentation unit has22targeted component/shell passes, independent scoped source review and10portable passes (7overlap author callbacks), plus a realClerk mounted browser5focused pass atff6e4507. All1,331copied inputs stayed unchanged and fixtures were cleaned. It corroborates actual producer storage versus a second workspace and refresh/switch/reload behavior. Whole-repository lint, typecheck, tests and build subsequently passed at3e5c0ba1 with2,687passes,687gated skips and7TODOs; see `verification/pilot-usage-ui` and `verification/pilot-status-whole-quality` for exact scope and retained failures. Remaining quota is a persisted read model. The full Pilot-G02 lifecycle matrix remains open.

## Further default producer bindings confirmed by source audit

The usage summary recognizes the adopted Creative action bindings. Individual
Creative formats still require their configured provider and storage runtime.
PR #119 deferred new Guido requests. The follow-up below adds opt-in
admission and worker settlement. The usage summary regression verifies the
100-request lifetime allowance and confirms that reading the summary leaves
the ledger unchanged. Planning and Advertising have separate ten-campaign
bindings for verified inventory and local campaign mutations. Preserve the
Planning/Brand PR #113 recovery manifest and original submitted effects.

`advertising/application/server-composition.ts` creates its production composition with `unavailableCredentials`, `planning: unavailablePolicy` and `billing: unavailablePolicy`. New activation therefore lacks its concrete default dependencies. The separately verified original cancellation/configured-pause units do not certify this new-activation path. Existing Meta scope/app-review prerequisites remain real boundaries; no extra grant, OAuth scope, financial funding, provider capability or submission proof may be fabricated to satisfy it.

The missing Guido and Meta launch integrations are deferred from PR #119. Their follow-up still needs native and browser evidence through the default entry points.

### Guido runner and settlement

Migration `0038_pilot_planning_relay` adds immutable records for the original
request, gateway effects and observations. The internal route
`POST /api/planning/internal/run` uses its existing service capability to
take eligible Pilot work. It commits the original prepare and execute
effects before the corresponding gateway requests. Lost acknowledgements
are recovered through status or a permanent seal for the same preparation.
An unresolved operation continues to hold its original unit. A confirmed
completion consumes one unit. An expired worker claim with no prepare effect
can release the hold locally. The runner waits for a live worker's lease
before settling a saved completion independently, because the active worker
can still attach the answer.

Nine native cases exercised the registered migration and the controlled
prepared gateway, including mounted dispatch, settlement after database
contention, recovery before prepare, lost acknowledgements, funded retry,
and current-owner recovery. The cases used the saved message and retry
admission hooks in the fixture.

Migration `0039_pilot_planning_relay_cancellation` connects cancellation to
the existing Planning request endpoint. The command records a current
workspace member's intent against the original operation, returns a pending
receipt, and replays that receipt for the same key. The worker releases queued
work without a gateway call once it has ruled out a committed prepare. After
prepare, the original hold stays in place until the gateway confirms permanent
non-execution or a completion. A completion still consumes one unit and the
worker withholds its answer if cancellation preceded delivery. The
worker's automatic gateway recovery still requires the initiating member.

Four additional native cases covered queued cancellation, an active
pre-prepare claim, and lost acknowledgements for prepare and completion.
They used the mounted cancellation endpoint, the internal runner and the same
controlled gateway fixture.

After the initiator loses workspace access, the current workspace owner can
call `POST /api/planning/requests/:requestId/pilot-recovery?workspaceId=:workspaceId`.
The same-origin JSON request carries `expectedAttempt` from the request status
and `mode` of `status` or `seal`. Live leases and stale attempt numbers are
fenced. An unresolved read keeps the hold. A permanent non-execution receipt
releases it, and a completion consumes one unit. The response contains the
recovery status alone. The command uses the configured Planning runner scope
and requires the original gateway configuration for any gateway call.
Two native cases used the mounted route with controlled Clerk and gateway
transports, the saved admission fixture, and real ownership transfer and
membership removal. They verified original-only release and capture, including
a completed receipt replay after gateway configuration was removed.

Migration `0040_pilot_planning_relay_writing_language` binds the workspace's
writing language and preference version to the hashed prompt. A missing row
and a stored English preference have distinct receipts. New originals require
the current receipt. If it changes before prepare, the worker releases the
hold once it proves that prepare never started. A change between prepare and
execute blocks execution and leaves the hold for original reconciliation.
Originals admitted before the migration keep their recorded prompts.
Four PostgreSQL cases used the mounted Identity preference command, saved
Guido admission hooks, and the controlled gateway. They covered the outgoing
French prompt, stale admission and phase checks, and a pre-migration
original that retained its prompt through the upgrade.

Guido's Dataset adapter resolves the current Identity binding and the
actor's Dataset membership within the same application transaction. It uses
the Dataset keyword ranking and model eligibility rules to collect up to
five excerpts. Its receipt records the binding version, exact post revisions,
supporting evidence and recording permission versions, and excerpt hashes.
A current viewer can recheck that receipt against the same sources using
their own Dataset membership. A PostgreSQL test exercised the adapter with
real corpus admission, membership changes, recording permissions, revised
posts and workspace rebinding.

Migration `0041_pilot_planning_relay_dataset_lineage` binds direct Dataset
receipts and the source operations inherited through selected assistant
messages to each original. The private lineage stays in the hashed admission
intent. The gateway receives the excerpts needed for the prompt. Native
guards recheck source access at prepare, execute and answer insertion.
Thread history, incremental message polling and request polling enforce the
current viewer's access. A completion still consumes one unit if source
access is lost before the answer can be attached.

Recovery for protected prompts looks up the original preparation by status
and seals a recorded preparation by hash. If the gateway has no preparation
record and cannot supply a permanent seal, the hold remains unresolved.
Four additional PostgreSQL cases used the mounted Planning handlers, saved
admission hooks, actual Dataset permissions and a controlled gateway. They
covered inherited access, revocation before delivery, hash-only sealing and
an unresolved preparation. The native schema checks passed across all 34
registered migrations.

The Guido follow-up mounts general chat through the existing send and retry
handlers. `PLANNING_RELAY_PILOT_ADMISSION_ENABLED=true` opts in to new work.
Admission also requires a configured prepared gateway, the Planning runner
scope, and an active Pilot grant. New admission holds one unit in the same
transaction as the request, original prompt and audit. Retry reuses the
original request, is limited to its initiating member, and requires permanent
non-execution evidence for a previously funded attempt. Send and retry keep
permanent acknowledgements. Missing configuration, unavailable inherited
sources and exhausted capacity can produce a saved unavailable send with no
hold. The test of the last unit used two mounted sends and recorded exactly
100 holds. It also checked recovery of a previously unfunded request and
release through mounted cancellation with no gateway calls.

Migration `0042_pilot_planning_relay_dataset_selection` connects explicit
Dataset search to the general chat send handler. An API caller can supply
`datasetQuery` with up to 2,000 UTF-16 code units after trimming. The request
and send key bind that query, and retry repeats it under current permissions.
When the Dataset is unavailable or no eligible source matches, the send is
recorded as unavailable and places no hold. A funded selection requires a
direct source receipt validated against the bound Dataset. The existing
lineage checks govern later execution and answer reads.

Migration `0043_pilot_planning_relay_brand_context` adds the existing
`brandRef` to opt-in Guido general chat. The request binds the expected
current Brand revision. Guido can use its text facts, rules, and active
product or service descriptions, with optional Dataset excerpts on the same
request. The prompt excludes media, provenance, and promotions. Later turns
inherit the revision of any Brand-derived answer in their selected history.
After a Brand edit, pending work is fenced and answers derived from the old
revision are withheld from thread history and request polling. Recovery
uses the original preparation hash or status without resending Brand text.

The worker can apply saved terminal evidence or settle a cancellation
with proof that preparation never started even when the request's next
gateway attempt is scheduled in the future. Dispatch and gateway
reconciliation still follow the saved schedule. The mounted regression
puts a request an hour ahead, verifies dispatch skips it, then verifies two
concurrent workers settle its cancellation once with no gateway calls.

Live gateway acceptance and the future proposal, attachment and export paths
remain open. The chat composer does not expose the Dataset query field yet.

### Planning campaign capacity

Migration `0036_pilot_planning_campaign_capacity` connects blank drafts,
selected-audience drafts and the Performance handoff to the ten-campaign
Planning allowance. Current workspace members retain their ability to create
and archive. Each successful transition commits its original request, audit and
capacity change together. Edits keep the occupied slot and archive releases it.
An exact retry replays the original result even at capacity. Revocation denies
new drafts and still allows the exact original archive.

Default enrollment now scans the workspace's actual Planning campaigns. A
205-row test crossed two pages, counted 11 occupied slots and excluded 194
archived campaigns. An inconsistent archive made the baseline unavailable.
Existing grants that recorded no Planning baseline can recover through
`POST /api/billing/workspaces/:workspaceId/pilot/planning-recovery`. The current
workspace owner sends a stable `operationId` UUID. Recovery records the current
inventory on the same grant and keeps every other meter's snapshot. Retrying the
same operation returns the original receipt. New drafts remain unavailable
until recovery succeeds. An uncounted legacy campaign can still be archived
before recovery without crediting a slot. An inconsistent archive blocks
recovery. Guido execution remains a separate binding.

The mounted PostgreSQL tests exercised the last-slot race, both original and
opening-inventory archives, member and Performance admission, audit rollback,
and replay. Recovery tests covered over-limit inventory, an empty workspace,
concurrent archive and an ambiguous legacy record. Native schema parity passed
for all 30 registered prefixes.

### Creative integration verification on 26 November

On PostgreSQL 17.12, the guarded CLI passed a fresh application and repeat,
and an upgrade from 26 to 27 entries preserved a seeded legacy paid quote and
all 26 preceding ledger hashes. The complete 233-table schema and all 27
historical snapshots passed native representable parity with zero failed
model statements or semantic differences. Guarded generation reported no
changes. The two cyclic job/action foreign keys remain initially deferred in
the registered SQL, with timing inventoried separately by native parity.

The default-runner case passed against the registered migration chain and
the integration source. One image and one video settled their original Pilot
actions and exact storage bytes with zero paid Billing rows. Clerk, provider,
storage and Sandbox transports were controlled. The fixture namespace was
removed and the database server stopped.

An authenticated development Clerk session created its workspace through the
UI, saved a Studio video draft and received an included one-video quote. Approval
returned a queued job and moved verified video usage from zero held to one held.
This run used controlled provider configuration and stopped before the worker.
An independent populated Studio run passed private preview and workspace isolation.

Two portable cases cover elapsed wall and monotonic time after dispatch
persistence. The native generated-output suite passed 17 cases, including a real
dispatch-intent commit whose acknowledgement was delayed past the original
deadline. The runner made no provider or storage calls and retained the original
holds for reconciliation.

The dispatch receipt now commits with the submitting state. A new claim
recovers old queued jobs with a matching dispatch receipt into reconciliation,
including after membership revocation. Local cancellation cannot close those
jobs, and the runner checks the original provider before polling. Pilot
action and generated-storage projection writes keep the last stored timestamp
when the clock runs behind, while advancing the version and applying the
original ledger transition. The native regression covers both storage hold
and release with a persisted timestamp ahead of the database clock.

An isolated Pilot lifecycle proof generated an image and a video, then used the
actual R2 SDK adapter with controlled transport and the original terminal
settlement. The image delete acknowledgement released exactly its stored bytes.
An unacknowledged video delete retained the charged bytes. Both lifetime units
remained used. The test provisioned maintenance work and exercised the receipt
and settlement code directly. The default cleanup worker rejected a captured
job at its failed-output-only state check. Explicit retention-aware deletion
admission and the captured-job cleanup worker path remain open, along with
broader Creative family and legacy runtime acceptance.

The isolated last-slot run exercised the mounted quote and approval handlers
through all 50 static and 10 video holds. Each final pair produced one queued
job and one `RATE_LIMITED` response. Each winner replayed its original job
and both meters matched their exact limits. The test logged zero additional
provider, storage or decoder calls during approval. An earlier run timed out
and a subsequent run saw an unexpected pre-limit conflict. The conflict did
not recur in the instrumented run and its cause remains unconfirmed.

## Local Advertising campaign capacity

Migration `0035_pilot_advertising_campaign_capacity` connects the mounted
owner draft and archive commands to the existing ten-campaign allowance.
A normal edit or local cancellation keeps the original occupied slot. An
archive with a verified original lifecycle releases it. Replaying either
command returns the stored outcome. The Billing summary reports the local
mutation binding when the grant's inventory is verified. Established grants
whose inventory was previously unavailable still need a verified recovery path.

The registered PostgreSQL suite passed five cases, including concurrent
admission at the tenth slot, durable replay, rollback, revocation and owner
transfer. New schema application and rerun passed. An upgrade from 27 to 28
preserved an existing draft and all preceding migration ledger rows. The full
235-table schema and all 28 registered prefixes passed representable parity.

The PostgreSQL clock regression reproduced a draft failure when the prior
usage timestamp was ahead of the database clock. Holding, capturing and
releasing Advertising capacity now preserve the stored timestamp in that
case. The native scenario creates a draft and archives it, returning to
zero used and zero held.

The isolated Clerk browser created a local draft in Paid Advertising settings
and archived it. The mounted Pilot API reported 10, then 9, then 10 remaining,
and the campaign remained archived after reload. Provider configuration was
omitted and the development Clerk and local fixtures were removed. Account
authority, paid Planning references, and Meta activation remain separate
unfinished dependencies.

## Remaining Intelligence default research and invalidation

Root's current source audit distinguishes the working conditional Pilot source
composition from the older unavailable branches. `pilot-research-composition.ts`
binds customer-source and trend-source discovery to the actual lifetime20 research
policy. Its configured public-source policy/provider prerequisites remain real.
The other default branches still report `analysisReady: false`, `billingReady:
false` and `privacyReady: false` in `infrastructure/runtime.ts`;
`worker-runtime.ts` returns null for its legacy Billing and invalidation-consumer
factories. This leaves competitor-ad research/analysis/default recovery and
delivery of Planning invalidation outbox events unfinished. Manual evidence
correction/redaction does persist its own mutation/outbox; it is not described
as wholly unavailable.

The existing policy explicitly defines20 lifetime research operations, ten
competitor capacity, up to ten distinct current competitors per ad operation,
and analysis bounded by ten evidence IDs,8,192 actual input tokens, one completion,
2,048 output tokens and ten insights. No new accounting rule or allowance is
needed. The existing research plan supports bounded competitor children, while
its retained command helper currently accepts a single competitor and the
default execution service admits only the two source-search types. Do not count
a ten-target operation as ten arbitrary new units or bypass original-prefix
uncertainty with an unbound legacy adapter.

Root owns the separate external Intelligence successor; canonical source/schema
remain unchanged pending genuine proofs. Migration owns the actual same-AppTx
Planning invalidation consumer and source-lineage revocation receipt, coordinated
with Root's dispatcher. No fake ACK or implicit data sharing is authorized.
Creative currently rejects brief/inspiration adapters and has no authoritative
Intelligence lineage; it must not claim a consumer until an actual consuming
producer and lineage exist. These retained journeys remain included work.
