# Identity technical specification

Status: specification for independent review; implementation prohibited until coordinator GO. Canonical companion: amended [PRD](prd.md), current SHA-256 `e3112a20d99df2b2f77cfe80fa8196568eb1d673c492ca71740393c1d948129a`; original PRD independently accepted with no blockers at SHA-256 `1895f09b1361c2e522b9d877bb7d167d5d9ae97ff86ced3e2cd3279af77d74a3`, original review SHA-256 `f7ed6a8cfe2bef47bdaae55146220c4cd90c1ae06a865ca833eb523d04164962` at [PRD review](reviews/prd-review.md).

Author routing requested/accepted by coordinator: `gpt-6.1-sol`, medium. Runtime identity is not independently introspectable. This is new replacement-planner authorship following source inspection, not relabeled Luna material. Baseline `bc2f4426d7b55172766a30c00f1feadcfa938357`, domain branch `MichaelF/slowlane-identity`; latest backend program binding correction read. Source inspection evidence is recorded in the PRD. Additionally inspected migration `0000_create_users.sql`, `0001_sudden_salo.sql`, existing journal and `packages/env/src/server.ts`. No runtime, DB or rendered UI evidence exists yet.

## Authority and module boundaries

Clerk authenticates sessions and owns profile/security. PostgreSQL owns app users, canonical workspace IDs and membership. Do not use Clerk Organizations as tenant state or email as identity. Application use cases are in `apps/web/src/modules/identity/{domain,application,infrastructure,presentation}/`; HTTP adapters in `apps/web/src/app/api/identity/`. Client-safe identity components/hooks are in `modules/identity/client/`. The composition root wires dependencies, never browser input. Existing users module becomes compatibility-only.

Root has now assigned the shared foundation/config/migration/auth/client and narrowed UI paths below, conditional on accepted specification and independently reviewed plan. Domain-private paths remain assigned. Root conditional GO permits Luna high implementation after these gates without another permission request. Only one writer integrates migration metadata/shared UI at a time. Latest remote program autonomous authorization and durable-job defaults were re-read.

| Shared path | Proposed identity responsibility |
|---|---|
| `apps/web/src/lib/db/{index,schema}.ts` | One server-only client and schema aggregator |
| `apps/web/src/lib/auth/{actor,workspace}.ts` | Clerk actor and tenant authorization contracts |
| `apps/web/src/lib/api/{contracts,errors,route,validation}.ts` | Client-safe envelope/types; server-only guarded route/validation helpers |
| `apps/web/src/lib/audit.ts` | Transactional audit writer |
| `apps/web/src/components/providers/workspace-provider.tsx` | Actor-scoped workspace context |
| `apps/web/src/lib/client/api-fetch.ts` | Client authenticated fetch/error/context handling |
| `apps/web/src/components/fastlane/{app,settings}.tsx`, root layout | Slowlane shell selector/provider/auth only (exclude Home/Composer/Thread/sidebar credits); settings Account/Workspaces/Members/Activity/Language/Notifications/identity preferences only; surgical edits |
| Legacy users schema/database/repository/handler, `/api/users`, composition root | Single schema/client and secure compatibility disposition |
| `apps/web/drizzle.config.ts`, `drizzle/0002_identity_foundation.sql`, metadata | Schema aggregator and serialized 0002 integration |
| `packages/env/src/{server,server-env}.ts`, relevant example env documentation | Validate safe config names; never overwrite existing secret files |

Later domains import the contracts below, own their tables/use cases, and register schema exports through coordinator serialization. They must not copy Clerk resolution, construct a second DB client, or authorize workspace names/localStorage values.

## Shared contracts (version 1)

These are normative TypeScript shapes, not implementation. IDs are UUID strings at HTTP boundaries; server types are branded after validation. Timestamps are UTC ISO-8601 strings in DTOs. Domain code imports types explicitly; client-safe modules cannot transitively export server-only code.

```ts
// @/lib/api/contracts — client safe
export type Role = "owner" | "member";
export type ErrorCode = "UNAUTHENTICATED" | "NOT_FOUND" | "FORBIDDEN"
  | "VALIDATION_ERROR" | "CONFLICT" | "INVITATION_INVALID"
  | "RATE_LIMITED" | "PROVIDER_UNAVAILABLE" | "INTERNAL_ERROR";
export type ApiSuccess<T> = { data: T; meta: { requestId: string } };
export type ApiFailure = { error: {
  code: ErrorCode; message: string; requestId: string;
  fields?: Record<string, string>;
} };
export type ApiResult<T> = ApiSuccess<T> | ApiFailure;
export type Page<T> = { items: T[]; nextCursor: string | null };
export type WorkspaceSummary = {
  id: string; name: string; role: Role; joinedAt: string;
};
export type ActorDto = {
  id: string; displayName: string | null; imageUrl: string | null;
  email: string | null; timezone: string; region: string | null;
};
export type BootstrapDto = {
  actor: ActorDto; workspaces: WorkspaceSummary[];
  selectedWorkspaceId: string | null; preferenceVersion: number;
  nextWorkspaceCursor: string | null;
};
```

No raw Clerk object/session token or database row is an HTTP DTO. Roles derive from current workspace ownership and membership, not cached token metadata. Error statuses: 401 unauthenticated; 404 missing/inaccessible workspace or scoped resource; 403 active member lacks owner permission or origin/content-type fails (safe `FORBIDDEN`); 400 invalid JSON/validation; 409 stale version/state conflict; 422 invalid/expired/revoked/mismatched capability with common `INVITATION_INVALID`; 429 bounded throttle; 503 missing/failing required provider/DB; 500 unexpected failure. Requests never disclose whether an inaccessible tenant or email account exists. Transport details like unsupported media type use 415 plus `VALIDATION_ERROR`; oversize uses 413 plus same code. Unexpected DB errors are not exposed. The same request ID appears in sanitized logs, header `X-Request-Id` and envelope. It is generated server-side; caller IDs are not blindly trusted.

```ts
// @/lib/db — server-only
export function getDb(): AppDb;
export type AppDb = /* Drizzle database bound to schema aggregator */;
export type AppTx = /* transaction callback parameter of AppDb */;
// @/lib/auth/actor — server-only
export type Actor = Readonly<{
  userId: UserId; clerkUserId: string; sessionId: string;
  // module-private brand: not constructible by consumers
}>;
export function requireActor(): Promise<Actor>;
// @/lib/auth/workspace — server-only
export type WorkspaceContext = Readonly<{
  workspaceId: WorkspaceId; actor: Actor; role: Role;
}>;
export function requireWorkspace(actor: Actor, id: string,
  required?: "member" | "owner"): Promise<WorkspaceContext>;
export function withWorkspaceMutation<T>(actor: Actor, id: string,
  required: "member" | "owner",
  run: (tx: AppTx, ctx: WorkspaceContext) => Promise<T>): Promise<T>;
// @/lib/audit — server-only; tx is required, no implicit standalone commit
export type AuditInput = {
  workspaceId: WorkspaceId; actorUserId: UserId | null;
  actorKind: "user" | "system"; action: string;
  targetType: string; targetId: string; metadata: Record<string, unknown>;
};
export function appendAudit(tx: AppTx, event: AuditInput): Promise<void>;
// @/lib/api/route — server-only
export function identityRoute<T>(handler: (request: Request) => Promise<T>):
  (request: Request) => Promise<Response>;
export function guardMutation(request: Request): void;
// @/lib/api/validation — server-only
export function readJson<T>(request: Request, schema: z.ZodType<T>): Promise<T>;
```

`AppTx` is derived from installed Drizzle types, not `any`. Branded `UserId/WorkspaceId` are exported from `@/modules/identity/domain/ids` and their constructors are internal to validated repository/auth paths. `requireActor()` awaits Clerk `auth()`, requires a real session and subject, and resolves only by unique subject. If the subject is not provisioned it returns 409 `CONFLICT` with safe message "Initialize your account"; the client performs bootstrap then retries only the original safe read, never automatically repeats a mutation. An internal bootstrap-only provisioner authenticates with Clerk and atomically upserts the subject mapping. Provider profile lookup is needed on first provisioning/bootstrap and acceptance, not used as membership authority. Provider failure never creates an actor from untrusted email. It must not persist session IDs or tokens. Request-local deduplication is allowed; global actor/session/workspace caching is forbidden.

`requireWorkspace` is for safe reads, not a substitute for mutation authorization. The resource read itself joins/checks membership in the same SQL statement (or a read transaction with equivalent policy), scopes by both workspace ID and object ID, and applies no-store. `withWorkspaceMutation` starts a read-committed transaction, locks the workspace row `FOR UPDATE`, then re-reads actor membership/owner pointer inside that transaction before calling the callback. It rejects missing/access-equivalent rows with 404 and member owner-only requests with 403. Caller cannot supply a previously resolved context to bypass this check.

All workspace mutations, including later domains' writes, follow this lock protocol so removal and transfer serialize with in-flight writes. An operation already holding the lock may finish before removal; every request after committed removal is denied. Lock ordering is workspace UUID ascending if a future explicit multi-workspace operation is approved (none now), then membership user UUID ascending, invitation UUID, then business rows sorted by ID, then audit insert. Never lock invitation/business row first and then workspace. Bootstrap/create/preferences lock the actor's preference row and never acquire a workspace row while holding that row; workspace membership validation is a conditional query and selection remains non-authoritative. Workspace mutations do not update preferences inside their lock; fallback repairs them on next bootstrap. Retry deadlock/serialization failures at most twice only for database-only callbacks, never repeat provider effects.

Background jobs cannot construct `Actor`, pass fake request/session input or bypass workspace checks. Latest program requires this shared trusted service context for domain-owned PostgreSQL jobs. Public web requests cannot claim `actorKind: system`. Each domain owns its job schema/lease/handler and loads IDs from its persisted job, never from runner HTTP body.

```ts
// @/lib/jobs/service — server-only; private capability constructors
export type JobPurpose = `${"identity"|"brand"|"intelligence"|"planning"|
  "creative"|"publishing"|"advertising"|"performance"|"billing"|"provisioning"}.jobs.run`;
export type ServiceCapability = Readonly<{ purpose: JobPurpose; /* private brand */ }>;
export function requireServiceCapability(request: Request, purpose: JobPurpose): ServiceCapability;
export function serviceCapabilityForCli(purpose: JobPurpose): ServiceCapability;
export type ServiceWorkspaceContext = Readonly<{
  workspaceId: WorkspaceId; initiatorUserId: UserId; role: Role;
  service: ServiceCapability;
}>;
export function withServiceWorkspaceMutation<T>(capability: ServiceCapability,
  job: {workspaceId: string; initiatorUserId: string}, required: "member"|"owner",
  run: (tx: AppTx, ctx: ServiceWorkspaceContext) => Promise<T>): Promise<T>;
```

`withServiceWorkspaceMutation` verifies opaque capability/purpose is enabled in server allowlist, validates IDs loaded from trusted persisted job, then uses the same workspace-first lock and current membership/role checks as user mutations. Its initiator is not a fabricated Clerk session. Removal/demotion after enqueue prevents dispatch; fence failure yields safe domain job terminal/reconcile state. Domain entitlement/consent/budget checks run inside this fence before durable dispatch; actual external network calls happen after commit, and completion uses lease-specific internal reconciliation that cannot create arbitrary new business commands. Domains may add reviewed narrow completion helpers, not fake Actor. Identity completion accepts persisted attempt ID/lease and provider result and can update delivery/audit only, never membership. The secret authenticates runner identity, not supplied tenant/job IDs; no unauthenticated worker route is permitted.

Audit actions are registered allowlists (`identity.workspace.created/renamed`, `identity.invitation.created/revoked/accepted`, `identity.invitation.delivery`, `identity.member.removed/left`, `identity.ownership.transferred`); domain extension uses prefixed registration. Metadata is strict action-specific schema, maximum serialized 2 KiB; no token/email/provider payload/credentials. Target IDs, changed field names, resulting state and provider outcome class suffice. `appendAudit` validates and inserts using supplied transaction and server time, not browser actor/time. Business modules use their own registered events and safe metadata.

## Data model and migration 0002

Existing users rows and UUIDs are preserved. `0002` drops `users_email_unique`, drops email NOT NULL, adds nullable `clerk_user_id varchar(255)` with unique constraint. Null subjects denote unclaimed legacy rows, never auth candidates. Email stays optional display/contact data, max 254, nonunique. A new Clerk subject always inserts its own new row using `INSERT ... ON CONFLICT (clerk_user_id) ... RETURNING`; a legacy same-email row remains untouched. Concurrent provisioning for one subject yields one row. Subsequent trusted Clerk email updates affect only the subject's row; missing/unverified primary email stores null. Do not use email upsert, synthetic address, duplicate-error fallback linking, or automatic legacy claims.

| Table | Columns and invariants |
|---|---|
| `users` | Existing UUID/timestamps; nullable nonunique email; nullable unique Clerk subject; nullable `display_name varchar(200)`, `image_url varchar(2048)`, `profile_synced_at timestamptz` |
| `identity_workspaces` | UUID PK; name varchar(80); nonnull `owner_user_id`; UTC created/updated timestamps; integer version >=1 |
| `identity_memberships` | UUID PK; workspace FK; user FK; unique `(workspace_id,user_id)`; joined_at UTC. Only active memberships are present; removal deletes row, audit retains opaque IDs |
| `identity_preferences` | user_id PK/FK; selected_workspace_id nullable FK with ON DELETE SET NULL; timezone varchar(64) default UTC; region char(2) nullable; version >=1; timestamps |
| `identity_invitations` | UUID PK; workspace FK; normalized email varchar(254); creator user FK; created/expires UTC; status pending/accepted/revoked/expired; accepted_user_id/time nullable; revoked_at nullable; nonce UUID; key_id varchar(32); token_hash bytea unique; delivery_status unavailable/pending/accepted/failed/unknown; timestamps |
| `identity_delivery_attempts` | UUID PK; workspace/invitation FKs; requested_by user FK; per-invite attempt_sequence; state queued/started/accepted/failed/unknown/cancelled; available_at, lease_expires_at, started/completed UTC; lease_token nullable UUID; provider_id optional bounded string; safe outcome_code; unique in-flight attempt per invite and unique (invitation_id,attempt_sequence) |
| `identity_workspace_preferences` | workspace_id PK/FK; language varchar(32) default English; notification_email_enabled/failed_posts/disclosure_review booleans default true; version >=1; timestamps |
| `identity_member_preferences` | composite workspace_id,user_id PK and FK to active membership ON DELETE CASCADE; ready_to_review/daily_digest/urgent_decisions/social_accounts booleans default true, unfinished_work/usage_cap booleans default false; version >=1; timestamps |
| `identity_audit_events` | UUID PK; workspace FK; nullable actor user FK; actor kind; allowlisted action/target type; opaque target ID; JSONB safe metadata; created_at UTC; index `(workspace_id,created_at,id)` |

Role is computed: an active membership is owner iff its user ID equals workspace.owner_user_id; otherwise member. No competing membership role column exists. A composite foreign key from `(identity_workspaces.id, owner_user_id)` to membership `(workspace_id,user_id)` is `DEFERRABLE INITIALLY DEFERRED`. Membership's workspace FK is also deferred for creation. This enforces exactly one nonnull active owner at commit and allows workspace + initial membership insertion in one transaction. Owner membership cannot be deleted without transfer. A transfer updates owner pointer/version after checking target active membership under workspace lock; old owner automatically becomes member. Raw SQL defines deferred constraints if installed Drizzle cannot express them; include named constraints and dedicated migration tests, document them beside schema and preserve them in future generated diff review. Do not silently omit them from snapshot-ledger documentation.

Profile projection source: bootstrap fetches the authenticated subject's Clerk Backend user, verifies subject equality, and upserts its nullable display_name/image_url plus email and profile_synced_at. Display name is trimmed nonempty Clerk fullName, else username, else null (never fixture Michael/email-as-name); image URL is a bounded HTTPS Clerk profile URL or null. Null/removed provider values clear the mirror on successful refresh, rather than preserve an obsolete name/email. The email mirror is the verified primary address only, otherwise null. No browser field can write these mirrors. First-provisioning/bootstrap provider failure returns 503, commits no fabricated profile/provisioning result, and shows retry; existing mirrors remain last-known display data and normal authenticated membership reads can use them until successful refresh. GET me uses these stored mirrors and is read-only. Active member roster joins current users mirrors; if a member has not bootstrapped recently its name can be stale and a null renders neutral "Member"/initial-less avatar, not an email-derived identity assertion. Audit actor name joins the actor's current/last-known mirror, explicitly a current display label, never a historical-name snapshot. Audit immutable actor user ID remains authoritative; null/system actor renders System, legacy or unavailable name renders Member. UI must not label a current name as the name at event time. No profile refresh grants membership or verifies an invitation: acceptance always uses freshly fetched Clerk verified email data.

Invitation indexes: unique pending `(workspace_id,normalized_email)` predicate `status='pending'`; expiry first materializes pending->expired under workspace lock before duplicate lookup/create. Unique in-flight attempt predicate `state IN ('queued','started')`. Check expiry = created + interval '14 days'; terminal timestamps/accepted actor consistent; no acceptance/role input column. At read, compute effective expired even before materialization. Reads do not need scheduled expiry jobs. State transitions under lock materialize it and append no invented user action.

No cascade deleting user/workspace domain data is introduced. Audit is append-only through application DB privileges where available; runtime has no audit update/delete API. Domain records must contain nonnull canonical workspace_id and use composite `(workspace_id,parent_id)` FKs/uniqueness for tenant-linked references rather than a parent UUID FK that permits cross-tenant attachment. Every repository read/write uses workspace predicates; tests cover guessed IDs. RLS is not a substitute for these checks and not claimed as installed in v1.

Schema aggregator `@/lib/db/schema` explicitly reexports users and identity schemas and later domain schemas; no dynamic filesystem imports/client reexports. Drizzle config points to this aggregator. Journal currently has idx 0/tag `0000_create_users` and idx 1/tag `0001_sudden_salo`; preserve both SQL and metadata. Generate `0002_identity_foundation`, snapshot 0002 with correct predecessor, journal idx 2/version 7/unique monotonic timestamp. Review generated SQL including nullable/nonunique-email change; no data deletion/backfill linking. Later reserved migrations 0003–0011 integrate in program order, each generated against latest integrated snapshot. Unimplemented domain exports are not pre-created; avoid empty placeholder migrations. A domain owns its SQL/schema; coordinator alone serializes shared journal/config/aggregator integration. Regenerate/reconcile snapshots after rebasing rather than concatenate conflicting metadata or reuse a prefix. Never run `push` or migration against production. Capture safe host/database/environment identification and explicit isolated ownership evidence before any DB connection/migration; do not output credentials. Roll forward fixes; do not rollback identity mapping by restoring email uniqueness against valid new rows.

## Database lifecycle and environment

`@/lib/db/index` imports `server-only`, lazily creates one postgres.js pool per Node process (development global singleton to avoid hot reload multiplication), wraps with Drizzle aggregator, and returns it through getDb. Use existing pooled `DATABASE_URL` for application; direct `DATABASE_URL_UNPOOLED ?? DATABASE_URL` only for CLI migration. No connection, env parse or network side effect during client import/build. Configure bounded connect/idle/statement/lock timeout and pool max (initial max 5/process; connect 10 s, idle 20 s, statement 10 s, lock 5 s); document serverless instance multiplication. No per-request client/end. Tests inject separate DB/pool with `end()` in suite teardown. Runtime does not run migrations on request/startup. Existing users database module reexports the same client for server compatibility and loses its separate pool. Tests requiring real PG use explicitly named isolated TEST_DATABASE_URL with verified identity; absent setup is a reported blocked test, not silent pass.

New server config names: `INTERNAL_JOB_TOKEN` >=32 random bytes for internal-runner bearer authentication, `INTERNAL_JOB_SCOPES` comma-separated registered JobPurpose allowlist (default none), `APP_ORIGIN` exact trusted HTTPS origin (localhost HTTP allowed only development), `INVITATION_DELIVERY=disabled|clerk`, `INVITATION_SIGNING_KEYS` JSON map of key IDs to >=32 random bytes encoded base64, `INVITATION_ACTIVE_KEY_ID`, `CLERK_WORKSPACE_INVITES_VERIFIED` boolean. Keep all signing secrets and Clerk secret keys server-only; inspect presence/names only. Existing Clerk `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` is browser public configuration, never use it as proof the secret backend works. Missing signing key blocks invite creation with provider/config unavailable and no pending record; disabled delivery with valid signing key can persist pending unavailable invite. Key rotation retains old verification keys through latest 14-day expiry; do not change existing tokens on resend.

## HTTP contract

All endpoints Node runtime, same-origin session-cookie auth; no public bearer/API credential contract yet. `identityRoute` applies exception mapping, envelope/requestId, no-store/private headers and `Vary: Cookie`, with no shared CDN caching. Authentication is explicit inside handler, regardless of middleware. Mutations call guard before DB work, accept only `application/json` (optional charset), require exact `Origin === APP_ORIGIN`, reject absent/null/multiple/mismatched origin, reject cross-site Sec-Fetch-Site, and expose no wildcard CORS. Trusted origin comes from configuration, not Host/X-Forwarded-Host. GET performs no mutation; use POST bootstrap below for subject provisioning/preference repair. Streaming body count limit 16 KiB applies regardless of Content-Length; strict Zod objects reject unknown keys. No raw JSON/provider exception logging.

`POST /api/identity/bootstrap` body `{}` provisions actor, repairs invalid selected preference and returns BootstrapDto. Reads use `GET /api/identity/me` -> ActorDto plus selected ID/version, and `GET /api/identity/workspaces` -> Page<WorkspaceSummary>. These actor-scoped routes never require selected workspace. Listing is bounded (100 per page maximum); bootstrap workspaces is initial page plus `nextWorkspaceCursor`. Frontend selector can fetch remaining pages and never treats page omission as membership absence; server fallback query uses all memberships. Bootstrap includes the selected summary in its initial workspaces array even when it falls outside that page; pagination deduplicates by ID.

| Method/path below `/api/identity` | Body/query | Result data / rule |
|---|---|---|
| PATCH `/me/preferences` | `{version, selectedWorkspaceId?, timezone?, region?}` | `{preferences:{selectedWorkspaceId,timezone,region,version}}`; CAS stale version 409; selected ID validated membership; null permitted only when no memberships |
| POST `/workspaces` | `{name, operationId}` UUID | `{workspace:WorkspaceSummary}` 201, creator owner; operationId idempotency persisted with actor and normalized payload hash |
| GET `/workspaces/:wid` | none | `{workspace:WorkspaceSummary,version}` |
| PATCH `/workspaces/:wid` | `{name,version}` | updated workspace/version; owner, version conflict 409 |
| GET `/workspaces/:wid/members` | cursor/limit | Page of `{id,userId,displayName,email,role,joinedAt}`; active members only |
| DELETE `/workspaces/:wid/members/:uid` | `{}` | `{removed:boolean}` owner removes nonowner; already absent neutral false |
| POST `/workspaces/:wid/leave` | `{}` | `{left:boolean}` current member; owner conflict; absent actor still 404 |
| POST `/workspaces/:wid/transfer` | `{targetUserId,version}` | `{workspaceId,ownerUserId,version}`; owner and target active, same target neutral no-op |
| GET `/workspaces/:wid/invitations` | cursor/limit | owner-only Page<InvitationDto>, no token/provider IDs |
| POST `/workspaces/:wid/invitations` | `{email}` | `{invitation:InvitationDto|null,outcome:"created"|"existing_pending"|"already_member"}`; 201 only created, otherwise 200 |
| POST `/workspaces/:wid/invitations/:iid/resend` | `{}` | `{invitation:InvitationDto}`; owner, pending/not expired only; cooldown 60s and max 5 attempts/invite/day; 429 Retry-After |
| POST `/workspaces/:wid/invitations/:iid/revoke` | `{}` | `{invitation:InvitationDto}` owner; accepted conflict, revoked replay neutral |
| POST `/invitations/accept` | `{token}` | `{workspaceId,outcome:"joined"|"already_member"|"already_accepted",membershipActive:boolean}`; actor verified-email capability, no existing workspace context |
| GET `/workspaces/:wid/audit` | cursor/limit, optional allowlisted action prefix | Page<{id,action,targetType,targetId,actor:{id,displayName}|null,actorKind,metadata,createdAt}> |

`InvitationDto={id,email,status,expiresAt,createdAt,deliveryStatus}` is owner-only; member roster exposes contact email only to active members, no provider metadata. Roster/actor names are trusted display projections escaped by React; no raw HTML. Workspace create operation id uses extra `identity_operations` table `(actor_user_id,operation_id)` unique, operation/type, payload_hash, result_workspace_id, created_at, no secret payload; retain for release lifetime. Same key/different payload 409; concurrent key returns same workspace; optional max workspace count belongs future entitlement contract, not hardcoded fixture. The table is part of 0002. Preferences version serializes concurrent tabs; frontend refetches on 409 instead of overwriting stale values.

Validation: UUID parse for all IDs, trim name 1–80 code points/no control characters; email trim/lower max254 and valid email; timezone allowlisted current UI mapping to IANA (`Australia/Sydney`, `Australia/Perth`, `Pacific/Auckland`, `Europe/London`, `America/New_York`, `America/Los_Angeles`, `UTC`); region nullable or UI-supported ISO country AU/NZ/GB/US/CA/SG/IN; token <=512 ASCII; version positive integer. Limit default25/max100; cursor follows the endpoint-specific immutable tuple rules below, validated before query. Cursor must not carry authority; workspace predicate always applies. GET pages return empty rather than fixture fill. Account deletion/classic API endpoints are not added.

Pagination is endpoint-specific. Cursor is bounded <=256 base64url JSON `{v:1,kind,t,id}`, strict kind and ISO timestamp/UUID validation; kind mismatch is 400. Workspace list orders membership `(joined_at ASC,workspace_id ASC)`, cursor `kind=workspaces`, SQL tuple `> (t,id)`. Members list orders `(joined_at ASC,membership.id ASC)`, kind=members, tuple `>`. Invitations order `(created_at DESC,invitation.id DESC)`, kind=invitations, tuple `<`. Audit orders `(created_at DESC,event.id DESC)`, kind=audit, tuple `<`. SQL always applies actor membership or authorized workspace predicates before cursor comparison. Fetch limit+1, return first limit and cursor from the last actual page item only if extra item exists. All tuple timestamps are immutable and UTC, tie-break UUID uses PostgreSQL native ordering consistently. Mutable names/status/owner roles do not reorder rows. Bootstrap uses workspace first-page cursor unmodified, then unions selected summary by ID into its returned workspaces array for display if outside that page; this extra summary does not advance cursor or consume a page slot. Next pages deduplicate by workspace ID client-side. Removed memberships between pages may disappear, concurrent inserts follow tuple semantics, and no total-snapshot guarantee is advertised. The authorized selected-summary query and fallback membership query cover all memberships, not just page one.

Legacy `POST /api/users` is retired with 410 and standard `VALIDATION_ERROR` message "Use identity bootstrap" after authentication and origin guard; signed out 401. Never invoke old arbitrary-email createUser composition. No in-repository live caller was found in inspected foundation; implementation must run repository search before removal and migrate any caller found. Legacy unit tests change to assert the insecure behavior is unreachable; private create-email service is removed or inaccessible from HTTP. Identity bootstrap is the only provisioning path.

## Invitation security and delivery state machine

Generate token `v1.<keyId>.<invitationUUID>.<secret>` where secret is base64url HMAC-SHA256(signing key, `slowlane-invite-v1|invitationId|nonce`). Store SHA256 of full token, never raw token. Server can reconstruct only with signing key for resend; constant-time hash comparison after bounded parse. A compromised DB alone cannot mint the capability; key+DB compromise remains secret-compromise incident. Tokens are delivered in `APP_ORIGIN/invitations/accept#token=...`, not query/path. Acceptance page has no analytics/third-party assets, `Referrer-Policy:no-referrer`, captures token in in-memory state, immediately clears fragment with history.replaceState, and sends only JSON POST. Never persist token in local/session storage. If signed out, ask sign-in in-page through Clerk modal and keep page memory; if full redirect is required, recipient must reopen original email after sign-in. Do not smuggle token into Clerk public metadata or return token in owner API/list/audit/error logs. Email template escapes workspace name.

Create invite under workspace lock: expire matching pending row if due; check membership by trusted subject-backed verified contact projection only for neutral already-member outcome (never legacy rows), else create pending record + queued attempt/audit. Persisted expired cleanup is bookkeeping; terminal invitation cannot be revived. Commit before provider call. Attempt processor claims queued->started under same lock, confirms pending/unexpired and explicit throttle, then releases all locks for network. If delivery disabled, mark unavailable without send. Signing unavailable blocks creation as above. The persisted attempts are the durable outbox. Creation/resend returns committed queued/unavailable status; a bounded authenticated internal scheduler/CLI runner processes attempts independently of the browser/HTTP lifetime using the protocol below. A started attempt with expired 30s lease becomes unknown, never blindly resent; owner explicit resend creates a new attempt with warning it may duplicate a prior email. Network timeout 10s; no automatic non-idempotent retry. Durable queued work resumes after restart; ambiguous started work requires reconciliation/explicit resend.

Configured adapter choice is Clerk Backend `invitations.createInvitation({emailAddress,redirectUrl,expiresInDays,ignoreExisting:true,notify:true})`. It sends auth invitation email; this NEVER creates Slowlane membership. DB explicit acceptance still required after sign-in for existing and new users. Set provider expiry to remaining whole days rounded up and <=14; app expiry is authoritative to the instant. Do not store workspace invitation tokens in publicMetadata. Return provider request acceptance only after verified nonempty provider invitation ID. Missing/invalid response/failure is failed, ambiguous timeout unknown. Clerk authentication/profile SDK capabilities remain independently required.

This adapter is disabled unless a controlled real Clerk test proves its redirect fragment preservation, existing-user flow, verified-email data and sign-in/signup consent behavior with installed Clerk 7.9.19; config alone is not evidence. If Clerk invitation behavior cannot support this release contract, mark delivery unavailable and request a reviewed transactional-email adapter amendment; do not silently use a different provider or claim live completion. Known docs support ignoreExisting and notify; exact installed behavior remains a verification blocker. Clerk-side invitations may remain valid after app revocation but can never grant app membership; provider revocation may be best-effort cleanup and is never the security boundary.

Completion reacquires workspace then invite then attempt locks. Record the attempt's verified outcome regardless of invite terminal state; only update latest aggregate delivery status if this is the latest attempt (by monotonically assigned invitation attempt_sequence). Append safe delivery audit for an actual outcome transition. Never update invite status, expiry, accepted user, membership or owner from delivery callback. If accepted/revoked/expired during send, UI shows terminal status plus late delivery result; a late email's capability is invalid. Before send cancellation can stop queued attempts; once network started a race may still send one email, disclosed as external limitation. Do not hold locks around provider calls or pretend database rollback retracts email.

Acceptance: verify Clerk current user/verified email freshly before transaction, then workspace lock -> invitation lock -> verify token hash/key, terminal status and server now. Pending+matching verified address inserts membership ON CONFLICT DO NOTHING, updates accepted actor/time and appends one acceptance audit atomically. Existing membership role never changes. Same accepted actor replay validates token and current verified email; returns already_accepted with actual membershipActive and never reinserts removed membership. Another actor or invalid/expired/revoked invite gets uniform invalid result. At now>=expiresAt materialize expiry and refuse. Accepted status is permanent even after expiry, same actor replay remains idempotent but requires token+verified matching address. Revoke pending marks revoked; accepted yields conflict; already revoked neutral. Transfer/removal/leave and accept share workspace serialization, so a target removed before transfer cannot be promoted; an accepted actor removed afterward remains removed. No acceptance path trusts email to claim legacy user rows.

## Frontend contracts and UI integration

### Durable invitation runner and service capability

Shared server module `@/lib/jobs/service` exports opaque `ServiceCapability` with the registered JobPurpose union defined above; `requireServiceCapability(request,purpose)` constant-time compares `Authorization: Bearer <INTERNAL_JOB_TOKEN>` with configured secret, rejects missing/disabled/wrong credentials (401) and never accepts user cookies as service identity. It returns an internally branded capability that cannot be deserialized from JSON. Each runner must check its own expected purpose; identity runInvitationDeliveries requires purpose `identity.jobs.run` specifically. Shared withServiceWorkspaceMutation checks a valid enabled registered purpose and applies membership fences; no service grants unrestricted workspace writes. `@/modules/identity/application/run-deliveries` exports `runInvitationDeliveries(capability,{limit: number, budgetMs: number}): Promise<{claimed:number,accepted:number,failed:number,unknown:number,cancelled:number,remaining:boolean}>`; clamp limit 1–25 and budget <=20s, default limit10. No request workspace/invitation/user/provider payload is accepted. HTTP `POST /api/internal/jobs/identity-invitations/run` is root-assigned shared API, Node runtime/no-store, service bearer authentication and 1 KiB strict JSON `{limit?}`; this is an explicit non-cookie internal endpoint exception to browser Origin guard, with no CORS. CLI `identity:deliver-invitations --once --limit 10` invokes `serviceCapabilityForCli("identity.jobs.run")` and the same service factory through server-only process configuration without printing token; reads required config, bounded run and clean DB shutdown. Scheduler periodically invokes the internal route or CLI; deployment scheduling is root-owned and must be reported unconfigured if absent. Provide exact run command in implementation evidence.

Runner candidate discovery selects queued due attempts or expired started leases ordered `(available_at,id)`, bounded by limit, without row locks. For each candidate, lock workspace first (FOR UPDATE SKIP LOCKED), then invitation, then attempt; another runner must recheck state under lock. Claim queued -> started with fresh lease_token/30s expiry. Verify persisted requested_by is still an active owner at dispatch, invite pending/unexpired and not cancelled; otherwise cancel attempt with safe reason, leaving pending invitation available for current owner explicit resend. No service may grant membership or extend expiry. Queued disabled-provider attempts remain unavailable/queued until configured and a bounded runner is invoked; already terminal invites cancel queued work. Started expired leases become unknown with audit, not resend. Commit lease before network, send at most once per lease, then reopen same lock order and finalize only if lease_token and started state still match. If late completion arrives after lease marked unknown, persist a separate verified late outcome for that exact attempt under lock (unknown -> accepted/failed allowed only with matching lease token and no replacement side effect), without changing membership/invite terminal state or overwriting a newer attempt's aggregate status. Duplicate completion with same outcome is no-op. Unknown provider acceptance remains unknown without evidence; no fake receipt. Multiple runners/restarts cannot simultaneously claim one attempt. Use provider idempotency if verified supported; Clerk adapter currently lacks an attested idempotency contract, so ambiguous retries stay manual. Test worker crash before claim, after claim/before send, after send/before DB result, lease expiry/concurrent workers/late result and owner permission loss. There is no at-least-once-send promise for ambiguous outcomes, only durable truthful state.

### Writing language and notification preference amendment

Root assigns these existing settings to identity persistence. Add client-safe `WorkspacePreferencesDto={language:string,notificationEmailEnabled:boolean,failedPosts:boolean,disclosureReview:boolean,version:number}` and `MemberPreferencesDto={readyToReview:boolean,dailyDigest:boolean,urgentDecisions:boolean,unfinishedWork:boolean,usageCap:boolean,socialAccounts:boolean,version:number}` in contracts. GET `/api/identity/workspaces/:wid/preferences` returns `{workspace:WorkspacePreferencesDto,member:MemberPreferencesDto}` with active membership; absent rows project documented defaults, no GET writes. PATCH same path accepts strict `{workspaceVersion?,memberVersion?,language?,notificationEmailEnabled?,failedPosts?,disclosureReview?,personal?:Partial<...personal boolean fields>}`. Language may be changed by any active member; workspace notification toggles require current owner; personal fields only affect authenticated actor's membership. Mixed requests requiring owner fail atomically for members. If updating workspace fields require workspaceVersion (default projected version 1); personal fields require memberVersion. Lock workspace and reauthorize then preference rows in fixed workspace-before-member order; upsert missing row and CAS versions atomically, 409 on conflict. Insert defaults when workspace/membership is created so normal paths have rows; migrated absent rows still follow the safe default/CAS contract. Member removal deletes personal preference row via composite membership FK; rejoin begins defaults, never inherits another actor's preference. Add safe audit action `identity.preferences.updated` recording field names/scope only, no content or email recipients.

Writing language accepts exactly the UI languages English/Arabic/Chinese/Dutch/French/German/Hindi/Indonesian/Italian/Japanese/Korean/Portuguese/Spanish/Thai/Turkish/Vietnamese. Later creative/planning consumers read shared `getWorkspacePreferences(tx,workspaceId)` from `@/modules/identity/application/preferences` after using authorized context; return WorkspacePreferencesDto, no independent auth bypass or duplicate storage. Notification switches save intent: workspace master switch and workspace failed/disclosure flags; personal flags apply only to that member in that workspace. Add UI explanatory copy that email delivery is unavailable until a configured event consumer/adapter is integrated; never promise send/schedule/cancel pending business notifications. The privacy/attribution toggle is outside this assignment and stays untouched. Browser notifications setting is device local and disabled/unavailable until a real browser notification consumer exists; no permission prompt triggered by saving email preferences. Defaults mirror the current UI, but persisted preferences are explicitly distinguished from active delivery. Deterministic tests cover owner/member mixed-field atomicity, per-workspace/per-member isolation, defaults/CAS/rejoin and UI success/error persistence. No business notification queue is fabricated in this domain.

```ts
// @/components/providers/workspace-provider — client only
export type WorkspaceState = {
  status: "loading"|"ready"|"signed_out"|"error";
  actor: ActorDto|null; workspaces: WorkspaceSummary[];
  selectedWorkspace: WorkspaceSummary|null; generation: number;
  selectWorkspace(id: string): Promise<void>;
  refresh(): Promise<void>;
  clear(): void;
};
export function WorkspaceProvider(props: {children: React.ReactNode}): React.ReactNode;
export function useWorkspace(): WorkspaceState;
// @/lib/client/api-fetch — client only
export function apiFetch<T>(path: string, init?: RequestInit): Promise<T>;
export function useWorkspaceApi(): {
  request<T>(path: string, init?: RequestInit): Promise<T>;
};
```

`apiFetch` accepts relative `/api/` same-origin paths only, credentials same-origin, cache no-store, JSON/Accept headers, parses envelope and throws typed `ApiClientError(code,status,requestId,fields)` on failure; redacts bodies/tokens in logs. GET and empty-body methods set headers appropriately; DELETE uses JSON `{}`. It never adds caller actor ID or trusts role. `useWorkspaceApi.request` substitutes/validates selected UUID path through an explicit `:workspaceId` placeholder; captures actor ID, workspace ID and generation at dispatch; uses shared AbortController registry and rejects `StaleContextError` if any changed before resolution, including successful mutations. No automatic cross-context retry. Actor bootstrap uses apiFetch outside selected-workspace context.

WorkspaceProvider keyed by Clerk user ID waits for Clerk loaded/sign-in, POSTs bootstrap, renders loading/empty/error states. Selection first clears old tenant state/aborts/increments generation and suspends workspace UI, PATCHes server preference with version, then installs returned selected authorized summary (fetch if not on initial page) and new generation; on failure refetch canonical selection and show error. All descendant workspace components key by actor+workspace+generation. Pending A results, errors and toasts are discarded after switch. No workspace/member/profile server data or selection uses `useStored`; old fixture localStorage keys are ignored/removed for identity and never migrated into authoritative data. Device theme remains local. Clerk user change/signout clears provider/cache before exposing next actor. On 401 clear and show sign-in; 404 workspace access loss clears tenant data and refreshes actor/workspaces; 403 owner denial refreshes role and shows permission error. Focus/reconnect refreshes membership; server authorization is immediate even if displayed role is stale between refreshes.

Integrate selector, create/rename workspaces, member list/owner actions, invite consent screen, safe identity activity pagination, timezone/region, actual shell actor/avatar (Home greeting is excluded and handed to root). Use Clerk UserProfile modal/embedded supported UI for name/email/photo/password/security; no custom password handling. Both signout entry points await real `useClerk().signOut`, clear local context immediately, and handle errors without claiming signout success. Actual Clerk capability controls password/session display. Preserve visual shell and accessible controls; labels/counts/timestamps are actual records. Assigned Language/Notifications persist preferences according to the amendment below; preference saved does not mean email sent/scheduled. Deferred settings follow PRD disposition; do not edit other settings sections. Business surface integration stays with its assigned owner.

## Verification and gate requirements

Before coding, read installed Next.js guides required by AGENTS.md. Current official docs checked via Context7: Clerk backend auth/currentUser/createInvitation + useClerk signOut; Next.js 16.0.3 awaited route params/cookies; Drizzle transactions and migration generation. Primary sources: `https://github.com/clerk/clerk-docs` (backend invitation and Next.js docs), `https://github.com/vercel/next.js/tree/v16.0.3/docs`, `https://github.com/drizzle-team/drizzle-orm-docs`. Docs inform API choices; installed package types/guides and controlled live behavior must confirm them before implementation claims.

Meaningful tests: pure validation/error/token matching; API actor/membership/owner and origin/body guards; real isolated PostgreSQL migration from fixture 0001 including preserved email collision and null/unverified actor; concurrent subject provisioning/create idempotency/last-owner transfer-removal/accept-revoke-expiry; rollback audit atomicity/deferred owner FK; tenant child-reference isolation; provider disabled/failed/unknown/late completion/resend ordering; pagination/version conflicts; frontend delayed response switching/signout/second actor; rendered desktop/mobile account/workspace/member/activity/error/empty/unavailable flows. Run repository lint/typecheck/test/build with installed tooling after changes. Clerk profile/security/signout and both new/existing recipient live invitation flow require a controlled configured development Clerk tenant and owned test recipients; do not send to real unrelated people or spend money. No such provider test, safe cloud DB, rendered browser or shared assignment currently verified. Report blocked checks separately; mocks do not satisfy live provider acceptance.

Independent specification review must pass before implementation plan authoring. Plan then goes to coordinator for GO. This specification neither grants GO nor authorizes production access/migration/provider sends.
