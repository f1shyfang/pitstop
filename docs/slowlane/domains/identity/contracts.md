# Identity foundation contracts v1

Planning contract extracted from [technical specification](tech-spec.md). Status: APPROVED planning v1; no runtime exports exist yet. Independent specification gate PASS at exact spec SHA-256 `a3fcf77e76735912790816743a97cb70b44921b49c4cf5851413270e65c6a292`; final review SHA-256 `cff83664408e8b67925c77d09d3843aed601a0b0e889bf4fa84c08af906c11e1` at [specification review](reviews/tech-spec-review-final.md). The extracted contract content was independently checked consistent before this status-only update. Source branch `MichaelF/slowlane-identity`, dispatch baseline `bc2f4426d7b55172766a30c00f1feadcfa938357`. Root owns publication/integration. Later domains implement against these imports and must not duplicate auth/database/workspace context. Exact semantics and error/status details live in the specification.

## Client-safe types: `@/lib/api/contracts`

```ts
export type Role = "owner" | "member";
export type ErrorCode =
  | "UNAUTHENTICATED"
  | "NOT_FOUND"
  | "FORBIDDEN"
  | "VALIDATION_ERROR"
  | "CONFLICT"
  | "INVITATION_INVALID"
  | "RATE_LIMITED"
  | "PROVIDER_UNAVAILABLE"
  | "INTERNAL_ERROR";
export type ApiSuccess<T> = { data: T; meta: { requestId: string } };
export type ApiFailure = {
  error: {
    code: ErrorCode;
    message: string;
    requestId: string;
    fields?: Record<string, string>;
  };
};
export type ApiResult<T> = ApiSuccess<T> | ApiFailure;
export type Page<T> = { items: T[]; nextCursor: string | null };
export type WorkspaceSummary = {
  id: string;
  name: string;
  role: Role;
  joinedAt: string;
};
export type ActorDto = {
  id: string;
  displayName: string | null;
  imageUrl: string | null;
  email: string | null;
  timezone: string;
  region: string | null;
};
export type BootstrapDto = {
  actor: ActorDto;
  workspaces: WorkspaceSummary[];
  selectedWorkspaceId: string | null;
  preferenceVersion: number;
  nextWorkspaceCursor: string | null;
};
export type WorkspacePreferencesDto = {
  language: string;
  notificationEmailEnabled: boolean;
  failedPosts: boolean;
  disclosureReview: boolean;
  version: number;
};
export type MemberPreferencesDto = {
  readyToReview: boolean;
  dailyDigest: boolean;
  urgentDecisions: boolean;
  unfinishedWork: boolean;
  usageCap: boolean;
  socialAccounts: boolean;
  version: number;
};
```

UUID strings and ISO UTC timestamps cross HTTP; branded `UserId`/`WorkspaceId` server types import from `@/modules/identity/domain/ids`. Names/email are display data, never identity. Tenant key is database workspace UUID, never Clerk Organization or workspace name. No admin role. Exactly one owner derives from workspace owner pointer plus active membership. Tuple cursors preserve PostgreSQL's full six fractional timestamp digits; converting them through JavaScript `Date` would truncate to milliseconds and can repeat or skip tied rows.

## Server exports

All following modules import `server-only`; never import them from client code.

```ts
// @/lib/db (index.ts)
export function getDb(): AppDb;
export type AppDb = /* installed Drizzle aggregator database type */;
export type AppTx = /* AppDb transaction callback parameter, never any */;
// @/lib/db/schema — explicit schema reexports, coordinator integrates additions

// @/lib/auth/actor
export type Actor = Readonly<{userId:UserId;clerkUserId:string;
 sessionId:string; /* module-private brand */}>;
export function requireActor():Promise<Actor>;

// @/lib/auth/workspace
export type WorkspaceContext = Readonly<{workspaceId:WorkspaceId;actor:Actor;role:Role}>;
export function requireWorkspace(actor:Actor,id:string,
 required?:"member"|"owner"):Promise<WorkspaceContext>;
export function requireWorkspaceInTransaction(tx:AppTx,actor:Actor,id:string,
 required?:"member"|"owner"):Promise<WorkspaceContext>;
export function withWorkspaceMutation<T>(actor:Actor,id:string,
 required:"member"|"owner",run:(tx:AppTx,ctx:WorkspaceContext)=>Promise<T>):Promise<T>;
export function withWorkspaceMutationInDb<T>(db:AppDb,actor:Actor,id:string,
 required:"member"|"owner",run:(tx:AppTx,ctx:WorkspaceContext)=>Promise<T>):Promise<T>;

// @/lib/audit — server-only typed action registry; supplied tx required
export type AuditDomain = "identity"|"brand"|"intelligence"|"planning"|"creative"|
 "publishing"|"advertising"|"performance"|"billing"|"provisioning";
export type AuditMetadataRule = {kind:"boolean"}|
 {kind:"uuid"}|{kind:"integer";min:number;max:number}|
 {kind:"enum";values:readonly [string,...string[]]}|
 {kind:"fields";values:readonly [string,...string[]]};
export type AuditActionDefinition = {targetType:string;
 metadata:Readonly<Record<string,AuditMetadataRule>>};
export function registerAuditActions<const T extends Readonly<Record<string,AuditActionDefinition>>>(
 domain:AuditDomain,definitions:T):void; // same definitions are idempotent; conflicting registration rejected
export type AuditInput = {workspaceId:WorkspaceId;actorUserId:UserId|null;
 actorKind:"user"|"system";action:string;targetType:string;targetId:string; // opaque,1–120 chars,no controls
 metadata:Record<string,unknown>};
export function appendAudit(tx:AppTx,event:AuditInput):Promise<void>;

// @/lib/api/route
export function identityRoute<T>(handler:(request:Request)=>Promise<T>):
 (request:Request)=>Promise<Response>;
export function guardMutation(request:Request):void;
export function guardBinaryMutation(request:Request,options:{contentType:string;maxBytes:number}):void;
export function readBinaryBody(request:Request,options:{contentType:string;maxBytes:number}):Promise<Uint8Array>;
// @/lib/api/validation
export function readJson<T>(request:Request,schema:z.ZodType<T>):Promise<T>;

// @/modules/identity/application/preferences — authorized tx/context first
export function getWorkspacePreferences(tx:AppTx,
 workspaceId:WorkspaceId):Promise<WorkspacePreferencesDto>;
```

`requireActor` trusts verified Clerk subject only; unprovisioned subject requires POST `/api/identity/bootstrap` and no email linking. Every workspace operation server-checks current membership. Reads must also scope their resource query with workspace and membership in the same statement/transaction; an earlier `requireWorkspace` alone is insufficient for a later unsafe query. Mutations use withWorkspaceMutation to lock workspace then recheck membership/owner inside transaction. This protects removal/transfer races for all domains. Callback uses its supplied tx, never a separate client; external provider calls occur after commit. Audit inserts use same tx and action-specific safe metadata registry.

Lock order: workspace UUID ascending (single workspace initially), membership user UUID ascending, invitation UUID, business rows sorted ID, audit insert. Do not lock a job/business row and then workspace. Future composite tenant references require `(workspace_id,parent_id)` foreign keys, not bare parent UUID associations. Persist canonical workspace_id in every tenant table; scope ID lookups and pagination to it. No global actor/workspace cache.

## Trusted services: `@/lib/jobs/service`

```ts
export type JobPurpose = `${
  | "identity"
  | "brand"
  | "intelligence"
  | "planning"
  | "creative"
  | "publishing"
  | "advertising"
  | "performance"
  | "billing"
  | "provisioning"}.jobs.run`;
export type ServiceCapability = Readonly<{
  purpose: JobPurpose /* private brand */;
}>;
export function requireServiceCapability(
  request: Request,
  purpose: JobPurpose,
): ServiceCapability;
export function serviceCapabilityForCli(purpose: JobPurpose): ServiceCapability;
export type ServiceWorkspaceContext = Readonly<{
  workspaceId: WorkspaceId;
  initiatorUserId: UserId;
  role: Role;
  service: ServiceCapability;
}>;
export function withServiceWorkspaceMutation<T>(
  capability: ServiceCapability,
  job: { workspaceId: string; initiatorUserId: string },
  required: "member" | "owner",
  run: (tx: AppTx, ctx: ServiceWorkspaceContext) => Promise<T>,
): Promise<T>;
```

Capability is constructed server-side after constant-time configured bearer validation and enabled purpose allowlist (`INTERNAL_JOB_TOKEN`, `INTERNAL_JOB_SCOPES`); CLI uses trusted process configuration. Internal route accepts only bounded runner control (limit), never arbitrary workspace/user/provider command. Each domain owns PostgreSQL durable jobs/outboxes, leases/fences and handler. Load workspace/initiator IDs from persisted job, then current membership/required role is checked under the same workspace lock before dispatch. Do not fabricate Actor/session. Domain entitlement/consent checks belong inside that transaction; Performance owns consent generation. External dispatch occurs after commit; completion reconciles persisted lease/evidence through narrow domain helpers and cannot create arbitrary commands. No unauthenticated worker endpoints; no generic service bypass of membership.

Identity runner purpose `identity.jobs.run`, internal POST `/api/internal/jobs/identity-invitations/run` with `{limit?}`, max25/budget20s; CLI `identity:deliver-invitations --once --limit 10`. Lease30s/network10s. Expired started lease -> unknown, not blind resend; terminal invitation cannot resurrect on late delivery. Root configures actual scheduler and reports unavailable if none.

## Same-transaction service workspace authorization

`requireServiceWorkspaceInTransaction(tx, capability, job, required)` is the additive authorization handoff for an already-open `AppTx`. It verifies the runtime-branded service capability and currently enabled scope, locks the persisted job's workspace row first, then re-reads workspace ownership and the initiator's membership through that same transaction. It derives `owner` from the current workspace owner ID; other active members receive `member`. Missing workspace or membership is `NOT_FOUND`; an unmet owner requirement is `FORBIDDEN`.

The helper returns `ServiceWorkspaceContext` and never opens or commits a transaction. Its caller owns transaction lifetime and rollback. `withServiceWorkspaceMutation` continues to open a transaction and delegates to the helper. `tryWithServiceWorkspaceMutation` retains its `SKIP LOCKED` acquisition and returns `undefined` when it cannot acquire the workspace row. A handler must check the capability against its own expected `JobPurpose` before invoking a generic workspace handoff; a generic persisted workspace/initiator pair does not establish which domain queued the job.

## Audit append receipt

`appendAuditReturningId(tx, event)` applies the same registered action, actor/workspace ID, target type and ID, metadata schema, and serialized byte-limit validation as `appendAudit`. It inserts through the supplied `AppTx` and returns the database-generated audit-event UUID from `INSERT ... RETURNING id`. It creates no transaction or authorization context: callers pass their current `AppTx` and build the event from the already-authorized context. Invalid/unregistered actions continue to throw `Invalid audit event`. The existing `appendAudit(tx, event): Promise<void>` remains source-compatible and delegates to the returning API, discarding the UUID.

## Client exports

```ts
// @/components/providers/workspace-provider
export type WorkspaceState = {
  status: "loading" | "ready" | "signed_out" | "error";
  actor: ActorDto | null;
  workspaces: WorkspaceSummary[];
  selectedWorkspace: WorkspaceSummary | null;
  generation: number;
  selectWorkspace(id: string): Promise<void>;
  refresh(): Promise<void>;
  clear(): void;
};
export function WorkspaceProvider(props: {
  children: React.ReactNode;
}): React.ReactNode;
export function useWorkspace(): WorkspaceState;
// @/lib/client/api-fetch
export function apiFetch<T>(path: string, init?: RequestInit): Promise<T>;
export function useWorkspaceApi(): {
  request<T>(path: string, init?: RequestInit): Promise<T>;
};
```

apiFetch unwraps envelopes, same-origin `/api/` only, credentials same-origin/cache no-store, typed errors. Workspace request uses `:workspaceId` placeholder, captures actor/workspace/generation, aborts and rejects stale completion after switch/signout/loss. Workspace UI descendants key by that context; never update B from A's delayed result/toast. Selected workspace is actor preference in DB, validated every bootstrap; fallback earliest joined active workspace/UUID tie-break or null. No fixture localStorage workspace/member/profile state is imported.

Cookie mutations require configured exact Origin, same-origin Fetch Metadata and JSON, bounded16KiB strict objects; no wildcard CORS. Service route is explicit bearer-auth non-cookie exception. Standard envelopes and no-store/private headers apply everywhere. Error statuses follow spec:401 auth,404 inaccessible tenant/resource,403 role/origin,400 validation,409 state/version conflict,422 invitation-invalid,429 rate limit,503 provider/DB unavailable,500 unexpected; sanitized messages/logs.

## Migration and ownership

Identity owns 0002, common schema aggregator/client, auth/API/client foundation and shared journal integration. Preserve migrations0000/0001; 0002 nullable/nonunique email + unique nullable Clerk subject preserves untrusted legacy rows without claims. Owner/member schema uses deferred membership-owner FK. Later reservations0003–0011 generate against latest integrated schema/snapshot, serialized by root; do not copy conflicting journal entries or introduce placeholder domain schemas.

UI grant: app.tsx Slowlane shell selector/provider/auth only; Home/Composer/Thread belong Planning, sidebar credit indicators Billing. settings Account/Workspaces/Members/Activity/Language/Notifications only; preserve all other functions. Prefer extracted domain client components and thin surgical imports. Language and notification preference persistence is identity-owned; saving does not claim notification delivery. Profile/security use real configured Clerk; invitations use configurable Clerk transport with deterministic tests and separately blocked live verification.

Do not migrate existing production config. Native cloud PG is currently blocked by root-only UID mapping; PGlite, if used, is supplemental engine evidence and cannot prove native multi-connection races. Root's isolated native PG integration remains required. Live Clerk/provider and rendered browser evidence are not yet verified. Conditional implementation GO follows specification and plan review, Luna high implementation and independent Sol review; never claim unresolved live/native tests passed.
