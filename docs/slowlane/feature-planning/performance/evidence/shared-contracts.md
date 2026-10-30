# Shared foundation contract (integration target)

Status: APPROVED planning v1. Root extracted these concrete interfaces from Identity's Sol-authored contract on 2026-10-25; Identity confirmed consistency with the independently approved spec and plan at 6615b8b. The full authority is domains/identity/contracts.md. Runtime exports are still being implemented; other domains should align adapters to these paths rather than duplicate authentication. This describes the integration target, not evidence that exports are implemented.

## Server

- `@/lib/db`: `getDb(): AppDb`, types `AppDb`, `AppTx`. `@/lib/db/schema` reexports integrated schemas.
- `@/modules/identity/domain/ids`: branded `UserId`, `WorkspaceId` (UUID strings over HTTP).
- `@/lib/auth/actor`: `requireActor(): Promise<Actor>`; Actor contains `userId`, `clerkUserId`, `sessionId`. Verified Clerk subject only; no email linking.
- `@/lib/auth/workspace`: `requireWorkspace(actor,id,required?:"member"|"owner"):Promise<WorkspaceContext>`; `withWorkspaceMutation<T>(actor,id,required,run:(tx:AppTx,ctx:WorkspaceContext)=>Promise<T>):Promise<T>`. Context contains workspaceId, actor and role. Membership/owner rechecked under workspace lock. Use supplied transaction; provider effects happen after commit.
- `@/lib/audit`: `appendAudit(tx,event)` with workspaceId, actorUserId, actorKind(user/system), action, targetType, targetId, validated safe metadata.
- `@/lib/api/route`: `identityRoute<T>(handler:(request:Request)=>Promise<T>):(request:Request)=>Promise<Response>`; `guardMutation(request):void`.
- `@/lib/api/validation`: `readJson<T>(request,schema:z.ZodType<T>):Promise<T>`.
- `@/modules/identity/application/preferences`: `getWorkspacePreferences(tx:AppTx,workspaceId:WorkspaceId):Promise<WorkspacePreferencesDto>` for persisted language and workspace notification defaults.

Reads must scope resource lookup and current membership atomically, not rely only on an earlier context check. Mutations acquire workspace lock before business/job rows. Canonical workspace UUID in every tenant table; composite workspace/parent foreign keys. No global actor/workspace cache.

## Jobs

`@/lib/jobs/service` exports `requireServiceCapability(request,purpose)`, `serviceCapabilityForCli(purpose)`, and `withServiceWorkspaceMutation(capability,{workspaceId,initiatorUserId},required,run)`. Purposes are `<domain>.jobs.run` for the ten domain slugs. Capabilities validated with configured bearer token and enabled purpose allowlist (`INTERNAL_JOB_TOKEN`, `INTERNAL_JOB_SCOPES`); no fabricated user sessions or blanket tenant bypass. Load tenant/initiator IDs from persisted jobs, recheck membership/role under workspace lock, then domain consent/entitlements. Each domain owns bounded PostgreSQL jobs/outboxes and lease/fencing/reconciliation. Internal routes accept bounded runner controls only.

## HTTP and frontend

- `@/lib/api/contracts`: `ApiSuccess<T>={data:T;meta:{requestId:string}}`; `ApiFailure={error:{code;message;requestId;fields?:Record<string,string>}}`; `Page<T>={items:T[];nextCursor:string|null}`.
- Error codes UNAUTHENTICATED, NOT_FOUND, FORBIDDEN, VALIDATION_ERROR, CONFLICT, INVITATION_INVALID, RATE_LIMITED, PROVIDER_UNAVAILABLE, INTERNAL_ERROR. Domain-specific errors must map consistently rather than leak internals.
- `@/components/providers/workspace-provider`: `WorkspaceProvider`, `useWorkspace()` returns status(loading/ready/signed_out/error), actor, workspaces, selectedWorkspace, generation, selectWorkspace(id), refresh(), clear().
- `@/lib/client/api-fetch`: `apiFetch<T>(path,init?):Promise<T>` unwraps envelope; `useWorkspaceApi()` returns `request<T>(path,init?):Promise<T>`, replacing `:workspaceId`. Same-origin /api only, credentials same-origin, no-store, typed errors. Captures actor/workspace/generation and aborts/rejects stale completion on workspace switch/signout.

Cookie mutation routes validate configured exact Origin, same-origin Fetch Metadata, JSON type and bounded strict bodies; trusted bearer-auth worker routes are explicit exceptions. No-store/private responses, sanitized errors. No importing fixture browser-storage data into workspace server records. Existing visual design stays intact; use assigned UI function regions.
