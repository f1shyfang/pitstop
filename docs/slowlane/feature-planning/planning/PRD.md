# Campaign Strategy & Planning PRD

Status: draft for independent review. Assignment: planning only, 26 October 2026.

## Source and intent

Primary published recovery source: a5c241ceba6356bc995dfdf9f15e3477ca0f8390, branch MichaelF/slowlane-recovery-integration. Published UI main source: 61486fb99e470f2a72a39458cdc6be040989d7d4. Default template source: eaae7b4b8094db91cfeb40950d5f0081ae82d206. Planning recovery head: fc38df12f8e94416da28f250dd8c30e0ff82cdc0; latest domain runtime: 4beeec16f079be8192dae406afc4a1ef4df40449. These sources differ; no implementation merge is authorized. New documents live on MichaelF/planning-artifacts-20261026. See coverage.md for actual source behavior and dependency ownership. Historical domain PRD supplies preserved journey requirements below; its greenfield assumptions and GO instructions do not apply.

Users are authenticated workspace members preparing marketing campaigns and owners approving exact briefs or changing autonomy policy. The problem is fragmented or unavailable planning journeys despite substantial existing persistence and UI. The goal is durable, tenant-safe preparation with honest dependency states and explicit human approval. No publication, generation of media, ad launch, purchase, outreach, or deployment is authorized by this assignment. Future implementation also must not interpret planning approval or autonomy settings as execution authority.

## Normative release criteria

Each C identifier is an independently verifiable acceptance criterion. The detailed journeys below elaborate these criteria.

| ID | Requirement and pass condition |
|---|---|
| C01 | Home and Strategy share the revisioned objective; presets and custom goal save/reload in a second authorized session; conflicts preserve unsaved input. |
| C02 | Intelligence-owned audience add/rename/archive uses stable IDs and current tenant authorization; historical snapshots remain intact; manual Planning angles retain names/descriptions and audience association. |
| C03 | Save/resume one partial campaign through five steps, all choices and captions; duplicate retries return one campaign; server enforces at least five distinct active complete angles and appropriate connected accounts for review. |
| C04 | Review captures immutable brief, owner explicitly approves exact current brief and campaign version; revise invalidates approval; archive is read-only. No draft/save/step confirmation means approval. |
| C05 | Calendar navigation, Today, key and day detail use authoritative Publishing dates and authenticated viewer’s persisted Identity timezone; undated review queue remains separate; unavailable differs from empty. Calendar client remains Publishing-owned. |
| C06 | Home new/recent/rename/link threads, composer intents, ordered messages and request status persist; membership protects copied URLs; Creative attachment/intents remain explicitly unavailable until owner contracts exist. |
| C07 | Relay chat/angle suggestions require real validated provider output and Billing authorization; suggestion acceptance creates editable selections retaining provider provenance, proposal acceptance creates one draft only. Cancel/retry/reload, unknown outcome and stale result races never create duplicate effects or fabricated success. |
| C08 | Post preferences persist all existing people/business-name/influencer/caption/text-style/AI-label controls. Relay policies cover seven existing places, enabled flag and daily limit 1–10 with version conflicts. Members may edit post preferences; only owners may alter approval/autonomy policy. Defaults disabled. Enabling requires authoritative compatible account status; unavailable leaves unchanged. These settings are preferences for downstream checks, never automatic publication permission or scheduled dispatch in this release. |
| C09 | Performance recommendation acceptance uses the existing supplied-AppTx contract, current membership, source/evidence/authorization version and stable request key; one unapproved draft and receipt commit atomically, with conflicting replay rejected. Performance owns recommendation creation, eligibility and evidence. |
| C10 | Every read/write/reference is tenant-authorized; members read/edit drafts, angles and chat; owners mutate Intelligence audiences, approve briefs and set policy. Foreign IDs disclose no data. Switch/signout clears stale responses; server checks current authority under transaction fence. |
| C11 | Loading/empty/unavailable/denied/validation/conflict/unknown/error states preserve input and offer safe recovery; keyboard controls and labels remain usable. Local-only drafts are not silently imported; fixture credits/accounts never authorize work. |
| C12 | Durable jobs recover from crash/lease expiry, isolate tenants and prevent starvation by unauthorized candidates. Revocation denies new dispatch but permits narrow verified terminal settlement of an already dispatched operation; no new spend/redispatch. |

## Outcomes and measurement

Release verification targets: 100% of C01–C12 mapped to automated or browser acceptance evidence; zero observed cross-tenant disclosures, duplicate drafts on exact replay, or approval bypasses in adversarial suites. Operational targets proposed for later owner ratification: 95% successful provider-independent draft saves under 2 seconds at 20 concurrent workspace users; 99% durable requests visible after reload within 2 seconds. Measure server latency and error counts without prompt content, segment provider unavailable separately, and record draft-to-review completion and abandonment with consent-safe aggregate counts. No baseline production measurements exist; these are targets, not claims.

## Supported journeys

| Surface and action | Required behavior |
|---|---|
| Strategy: Change goal, preset/free text, Save goal; Home goal | Save one validated, revisioned workspace objective; both surfaces read it. Presets must use actual brand context rather than fixture business names. |
| Your avatars: add, rename, remove, Done | Use stable Intelligence audience IDs, never label/index URLs. Persist through the audience owner interface; removal archives without destroying historical brief snapshots. If the contract is unavailable, expose that condition and preserve existing drafts. |
| Audience planner: write, remove, confirm angles; Back | Save stable angle IDs, names and descriptions, selection and current step. Confirming Angles requires at least five distinct active selected angles; an incomplete draft can still be saved. Renaming an audience never loses its angles. |
| Suggest 5 angles | Persist a real request and show its status. A successful configured provider yields five editable name/description suggestions with generated provenance; user acceptance saves them. Entitlement denial, unavailable configuration and failure remain distinct. No canned success. |
| Where it runs / Accounts | Persist organic/paid/both intent and typed account references. Only real accessible account options from owners appear. No-connected and unavailable differ. Missing/disconnected accounts allow draft saving but block review readiness. Both requires valid accounts for both channels. |
| Format and pace / Review / Save draft | Persist mix/video/slideshow, daily/twice daily/three weekly, spoken captions, objective and audience context, full angles and account selections. Review displays every persisted choice. Save updates one campaign; retry does not append another. Saved campaigns appear in the list and resume by stable ID. Pace is planning intent, not a schedule. |
| Explicit brief review and approval additions | Submit a valid draft for review, view an immutable brief revision, explicitly approve it, revise or archive. Root must assign shared UI editing before these controls are implemented. Existing step Confirm only advances a step; Save draft never means approval. |
| Calendar: previous/next/Today, Key, day drawer | Use current date in the authenticated viewer’s persisted Identity timezone. Render only authoritative dated Publishing items and a separate undated planning review queue, as defined below. Keep the Library deep link. Distinguish source unavailable from an empty successful read. |
| Home composer / new chat / recent thread / rename / copy link | Create and list durable threads, append ordered messages, resume at `/home/<threadId>` and rename persistently. Copied links require current membership. Static onboarding may explain the product but must not claim data migration or account restoration occurred. |
| Image / Video / Script / Campaign chips; attachment | Persist each selected intent with the user message. Campaign may produce a draft-brief proposal after actual provider success. Image/Video/Script show an explicit creative-handoff-unavailable state in this release; retain user text and intent, create no generation job, quote or media. Attachments require verified creative media references; until that contract exists, disable upload with a reason instead of treating a filename as uploaded. |

## Campaign and brief rules

A campaign starts as an incomplete `draft`. Draft saves preserve partial work and use optimistic concurrency; conflicts offer reload/reconcile without silently overwriting another editor. Readiness requires a nonempty objective, active workspace audience, at least five distinct active angles with names and descriptions, channel-appropriate connected accounts, format, pace and captions choice. Validate these on the server, not solely with disabled controls.

`draft → review` validates the current revision and captures an immutable brief containing objective/audience context, angle content and provenance, account references and all planner choices. `review → approved` requires an explicit authorized human acting on that exact revision. `review/approved → draft` is an explicit revision action that supersedes the previous brief and invalidates approval; snapshots remain available for history. Any active state can be archived; archived campaigns are read-only. General field PATCH cannot bypass transitions. External context changes do not rewrite historical briefs; current references are revalidated before review/approval and downstream domains validate their own execution prerequisites. No cross-domain transaction or execution permission is implied.

Other domains consume only an explicitly approved brief revision. A Relay proposal is never an approved brief: accepting it atomically creates one draft campaign. Repeating acceptance returns that same draft. Relay cannot directly modify an existing campaign or execute creative, publishing, advertising, billing or provisioning actions in this release.

## Calendar contract and placement

The calendar contains dates only when Publishing provides an authoritative, workspace-authorized item with a stable ID, scheduled UTC instant, status, title, account reference and safe deep link. Publishing owns the meaning and freshness of scheduled/draft/needs-you states. Planning maps the instant to the authenticated viewer’s persisted Identity timezone for month/day display and preserves source provenance. A dated draft or needs-you item must still have an owner-supplied instant; Planning does not assign an arbitrary date from campaign pace, creation date or review state.

Planning campaigns needing review appear in a separately labeled undated queue, outside day cells. They move into dated calendar representation only through a real Publishing item; the projection deduplicates by source and source item ID, not by title. Advertising placements are excluded until Advertising supplies an agreed authoritative dated read contract. If Publishing is unavailable, show the undated queue and an availability notice without claiming nothing is scheduled. Requests are bounded to a single selected month with pagination; timezone changes recompute placement from the authoritative instant. Clock and DST boundaries must be verified.

## Persistent Relay and honest availability

Sending a message durably records the user text, intent and any validated attachment references before asynchronous work. Provider absence does not discard that message. Each request exposes pending/running/succeeded/failed/unavailable/denied/cancelled status, actionable safe errors and explicit retry where safe. Generated assistant content exists only after a real validated response; UI status is not an assistant answer. Requests, message order and proposals survive reloads.

Configured text and angle providers, model choice, credentials, entitlement semantics and durable worker execution are not verified. They are explicit integration dependencies. No fire-and-forget request handler may claim durable execution. Recoverable jobs need exclusive claims and bounded leases; ambiguous potentially charged provider outcomes must not be blindly replayed. Cancelled or stale work cannot later overwrite messages/proposals. An ambiguous outcome is displayed as “Outcome unknown — reconciling” (safe code OUTCOME_UNKNOWN), including after cancellation if an external effect may already exist. Retry/redispatch is blocked until authoritative reconciliation proves no execution; a failure or expired lease alone is insufficient. Denied means current entitlement or permission rejects execution, distinct from configuration unavailable. Current authorization is checked before provider execution or proposal acceptance. Model output is untrusted, bounded data rather than executable instructions, and only minimum authorized context is sent.

Billing status must come from Billing. Existing Plan ended/610-credit fixtures cannot govern access or represent real balances. Provider-independent persistence may be complete while live generation acceptance remains blocked; the final evidence report must separate those outcomes.

## Acceptance and evidence required after root GO

| Requirement | Minimum verifiable evidence |
|---|---|
| Durable journeys | Through the actual Strategy and Home UI, save and reload objective, audience-linked angles/descriptions, all campaign fields and step, a brief revision, thread title and ordered messages; verify a second authenticated session sees the same authorized state. |
| Access and isolation | Two workspaces with members and owners; anonymous, foreign-resource, revoked-member and insufficient-capability requests fail for every owned read/write and referenced owner record. Thread links remain protected. Workspace switch clears old UI state. |
| Invariants and races | Server rejects fewer than five distinct active angles, invalid accounts/audiences and forbidden transitions. Concurrent saves conflict; repeated create/save/send/proposal acceptance produces one logical result. Old approval cannot approve a revised brief. Snapshots survive source rename/archive. |
| Calendar | Owner-supplied items place correctly across month, local midnight and DST boundaries. Undated campaigns never occupy a day. Empty successful source, source failure and undated queue are visibly distinct. No scheduling mutation occurs. |
| Relay safety | Without providers, user messages/intents persist and unavailable states are honest. With an authorized configured test adapter, validate response schema, error/retry, lease recovery, cancellation and stale-result races. No verification publishes, spends or generates paid media. Test adapters never count as live provider proof. |
| Integration quality | Existing visual design and keyboard composer behavior remain usable; loading, error, conflict and retry states are visible. Required typecheck/lint/build and meaningful domain plus isolated PostgreSQL integration tests pass. Record actual evidence and remaining blocks rather than marking all acceptance complete. |


## Dependencies, assumptions and limits

Identity member/owner is the actual role model: members read and edit Planning drafts/angles/preferences/chat; owners alone mutate Intelligence audiences, approve briefs, and alter autonomy policies. Audience owner restrictions apply to add/rename/archive even when initiated in Planning. There is no reader/editor/approver custom-role extension. C08 policy authorization is a required tightening of current member-level routing. No new custom role system.

Brand Kit and LinkedIn Outbound Generator are separate planning chats/workstreams. Consume Brand authorized summary only; do not redesign Brand or implement outreach. Intelligence owns audience persistence. Creative owns uploads/media/jobs; Publishing owns Calendar and account/schedule/publication authority; Advertising owns paid accounts and execution; Billing owns entitlements/reservations; Performance owns recommendations; Provisioning owns supplied accounts. Existing ports are design evidence, not proof of bound production composition. See coverage for exact unavailable routes.

Provider configuration and isolated native DB are not verified. Provider absence must not block manual draft CRUD. Existing legacy tables need root-owned forward migration decisions; 0005 is historical and must not be edited. No production database operation is authorized. Runtime/browser observations have not been executed in this planning assignment: UI evidence is source inspection, not rendered acceptance. The user/coordinator confirms this chat is the dedicated cloud executor for this item; no replacement cloud chat is required or created. Independent subagents provide review evidence.

Calendar timezone decision: use Identity’s existing actor timezone preference (validated IANA zone; absent preference defaults UTC), returned as authoritative viewer timezone. No workspace timezone field is introduced. Date ranges, Today, headers and day drawers all use this same zone; device timezone is not authoritative. Workspace isolation remains independent of display timezone.
