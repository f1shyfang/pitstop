# Campaign Strategy, Planning and Relay PRD

Status: authored for independent review; implementation prohibited until root GO.
Author: GPT-6.1 Sol, medium reasoning, assigned planning author. Coordinator drafts were inputs; this document was substantively rewritten after independent repository inspection. Independent review is a separate gate.
Program date: 25 October 2026 Australia/Sydney. Repository: https://github.com/f1shyfang/fastlane-proj. Domain branch: `MichaelF/slowlane-planning`; source baseline: `bc2f4426d7b55172766a30c00f1feadcfa938357`.

## Outcome and evidence

Let a workspace retain its marketing objective, prepare a campaign brief, and resume a Relay conversation across reloads and devices. Planning approval authorizes a brief for downstream consideration; it never publishes content, launches ads, purchases anything, or generates media.

Independently read through the GitHub connector: `docs/slowlane/program.md`, `domain-brief.md`, `apps/web/AGENTS.md`, and full `apps/web/src/components/fastlane/{strategy,app}.tsx` at the baseline. Also read current program branch `program.md`, blob `9319c17382e5841f6e9fdd0fed10f8421b20394e`, including the binding Sol planning/Luna implementation correction. Findings below reflect code inspection, not browser verification. Next.js App Router, Clerk, Drizzle, PostgreSQL/Neon and the existing visual design remain authoritative. Before implementation, read the installed Next.js guides required by AGENTS.md.

The current Strategy stores the goal, audience labels and angle names in localStorage; angle descriptions are discarded. Five planner steps hold channel, format, pace and captions in component state, show a fixture TikTok account, and append duplicate-prone partial drafts. Campaigns always shows its first-campaign view. Calendar is an empty October 2026 fixture. Home displays a separate hardcoded goal, one welcome thread, local rename and disabled Send. Composer attachment selection stores only a filename. These are the concrete surfaces to connect.

## Scope and ownership

Planning owns the workspace objective; marketing angles; incomplete campaign drafts and versioned briefs; brief review/approval; the strategy calendar projection; persistent Relay threads, messages, provider requests and bounded draft-brief proposals. Intelligence owns audience records, including manual audience labels. Creative owns uploads, scripts and media generation. Publishing owns social account connectivity, schedules and publications; Advertising owns ad accounts and activation. Brand and Intelligence supply context, Billing supplies entitlements, and Identity supplies authenticated workspace access and shared infrastructure.

All persistent data is workspace scoped. Thread history is shared with authorized workspace members, with no public sharing. Capability names and role mappings remain Identity/root decisions: readers view; editors save drafts and chat; only explicitly authorized approvers approve briefs. A selected browser workspace or knowledge of a UUID confers no access.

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
| Calendar: previous/next/Today, Key, day drawer | Use current date in the workspace timezone. Render only authoritative dated Publishing items and a separate undated planning review queue, as defined below. Keep the Library deep link. Distinguish source unavailable from an empty successful read. |
| Home composer / new chat / recent thread / rename / copy link | Create and list durable threads, append ordered messages, resume at `/home/<threadId>` and rename persistently. Copied links require current membership. Static onboarding may explain the product but must not claim data migration or account restoration occurred. |
| Image / Video / Script / Campaign chips; attachment | Persist each selected intent with the user message. Campaign may produce a draft-brief proposal after actual provider success. Image/Video/Script show an explicit creative-handoff-unavailable state in this release; retain user text and intent, create no generation job, quote or media. Attachments require verified creative media references; until that contract exists, disable upload with a reason instead of treating a filename as uploaded. |

## Campaign and brief rules

A campaign starts as an incomplete `draft`. Draft saves preserve partial work and use optimistic concurrency; conflicts offer reload/reconcile without silently overwriting another editor. Readiness requires a nonempty objective, active workspace audience, at least five distinct active angles with names and descriptions, channel-appropriate connected accounts, format, pace and captions choice. Validate these on the server, not solely with disabled controls.

`draft → review` validates the current revision and captures an immutable brief containing objective/audience context, angle content and provenance, account references and all planner choices. `review → approved` requires an explicit authorized human acting on that exact revision. `review/approved → draft` is an explicit revision action that supersedes the previous brief and invalidates approval; snapshots remain available for history. Any active state can be archived; archived campaigns are read-only. General field PATCH cannot bypass transitions. External context changes do not rewrite historical briefs; current references are revalidated before review/approval and downstream domains validate their own execution prerequisites. No cross-domain transaction or execution permission is implied.

Other domains consume only an explicitly approved brief revision. A Relay proposal is never an approved brief: accepting it atomically creates one draft campaign. Repeating acceptance returns that same draft. Relay cannot directly modify an existing campaign or execute creative, publishing, advertising, billing or provisioning actions in this release.

## Calendar contract and placement

The calendar contains dates only when Publishing provides an authoritative, workspace-authorized item with a stable ID, scheduled UTC instant, status, title, account reference and safe deep link. Publishing owns the meaning and freshness of scheduled/draft/needs-you states. Planning maps the instant to the workspace timezone for month/day display and preserves source provenance. A dated draft or needs-you item must still have an owner-supplied instant; Planning does not assign an arbitrary date from campaign pace, creation date or review state.

Planning campaigns needing review appear in a separately labeled undated queue, outside day cells. They move into dated calendar representation only through a real Publishing item; the projection deduplicates by source and source item ID, not by title. Advertising placements are excluded until Advertising supplies an agreed authoritative dated read contract. If Publishing is unavailable, show the undated queue and an availability notice without claiming nothing is scheduled. Requests are bounded to a single selected month with pagination; timezone changes recompute placement from the authoritative instant. Clock and DST boundaries must be verified.

## Persistent Relay and honest availability

Sending a message durably records the user text, intent and any validated attachment references before asynchronous work. Provider absence does not discard that message. Each request exposes pending/running/succeeded/failed/unavailable/cancelled status, actionable safe errors and explicit retry where safe. Generated assistant content exists only after a real validated response; UI status is not an assistant answer. Requests, message order and proposals survive reloads.

Configured text and angle providers, model choice, credentials, entitlement semantics and durable worker execution are not verified. They are explicit integration dependencies. No fire-and-forget request handler may claim durable execution. Recoverable jobs need exclusive claims and bounded leases; ambiguous potentially charged provider outcomes must not be blindly replayed. Cancelled or stale work cannot later overwrite messages/proposals. Current authorization is checked before provider execution or proposal acceptance. Model output is untrusted, bounded data rather than executable instructions, and only minimum authorized context is sent.

Billing status must come from Billing. Existing Plan ended/610-credit fixtures cannot govern access or represent real balances. Provider-independent persistence may be complete while live generation acceptance remains blocked; the final evidence report must separate those outcomes.

## Acceptance and evidence required after root GO

| Requirement | Minimum verifiable evidence |
|---|---|
| Durable journeys | Through the actual Strategy and Home UI, save and reload objective, audience-linked angles/descriptions, all campaign fields and step, a brief revision, thread title and ordered messages; verify a second authenticated session sees the same authorized state. |
| Access and isolation | Two workspaces with readers/editors/approvers; anonymous, foreign-resource, revoked-member and insufficient-capability requests fail for every owned read/write and referenced owner record. Thread links remain protected. Workspace switch clears old UI state. |
| Invariants and races | Server rejects fewer than five distinct active angles, invalid accounts/audiences and forbidden transitions. Concurrent saves conflict; repeated create/save/send/proposal acceptance produces one logical result. Old approval cannot approve a revised brief. Snapshots survive source rename/archive. |
| Calendar | Owner-supplied items place correctly across month, local midnight and DST boundaries. Undated campaigns never occupy a day. Empty successful source, source failure and undated queue are visibly distinct. No scheduling mutation occurs. |
| Relay safety | Without providers, user messages/intents persist and unavailable states are honest. With an authorized configured test adapter, validate response schema, error/retry, lease recovery, cancellation and stale-result races. No verification publishes, spends or generates paid media. Test adapters never count as live provider proof. |
| Integration quality | Existing visual design and keyboard composer behavior remain usable; loading, error, conflict and retry states are visible. Required typecheck/lint/build and meaningful domain plus isolated PostgreSQL integration tests pass. Record actual evidence and remaining blocks rather than marking all acceptance complete. |

## Delivery constraints and unresolved prerequisites

Owned destinations: `docs/slowlane/domains/planning/`, `apps/web/src/modules/planning/`, and `apps/web/src/app/api/planning/`. Migration reservation `0005` only; Drizzle journal/shared source changes are serialized by root. Shared `strategy.tsx`/`app.tsx` integration needs explicit ownership assignment. No code implementation, branch switch, migration or live external effect before root GO.

Root must finalize Identity actor/workspace/capability/error/database/client contracts; Intelligence audience lifecycle; Brand context snapshots; Publishing/Advertising account validation and Publishing calendar DTO; Creative attachment and approved-brief intake; Billing entitlement behavior; and durable worker ownership. Missing dependencies yield explicit unavailable states, without creating parallel domain ownership.

The Mac integration database is not accessible here. No isolated cloud PostgreSQL/Neon test database has been verified. Provisioning or verification of one is required before migrations or database acceptance; current production configuration must not be migrated and secrets must not be printed. Exact real provider configuration is also unresolved. Existing localStorage is neither trusted nor silently imported: absent an explicitly assigned validated import flow, explain that earlier local-only drafts are not synchronized.
