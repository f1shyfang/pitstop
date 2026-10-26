# OAuth callback registration amendment

Status: implementation amendment to the reviewed Publishing technical specification. Independent code review is pending.

## Reason

The integrated Next.js 16.4.2 App Router rejected the old tree because both `oauth/[workspaceId]/[flowId]` and `oauth/[workspaceId]/[provider]/callback` declare different names for the same dynamic segment. More importantly, the latter generated a different callback URI for every workspace, which cannot be registered as a provider redirect URI and made the path itself an untrusted workspace selector.

## Approved behavior retained

The reviewed specification requires a registered provider callback with no browser-supplied workspace authority: the persisted OAuth state supplies the workspace. Callback routing is now fixed per provider at `/api/publishing/connections/{provider}/callback` for TikTok, Instagram, YouTube, and LinkedIn. The URI no longer contains a workspace identifier and is generated from the configured `APP_ORIGIN`.

After Identity resolves the current actor, Publishing hashes the opaque state and uses that digest only to locate its persisted flow binding. The binding supplies the actor, workspace, and provider. Publishing rejects absent or mismatched bindings, then calls the owner-scoped transaction using that stored workspace and the current actor. The transaction re-reads the flow under its workspace scope and performs the existing one-time status/expiry claim before provider I/O. Denial follows the same lookup and current-owner check. Neither URL path nor query input can choose the workspace.

TikTok's registered callback must be static and match its configured redirect URI. The authorization request uses `client_key` as required by [TikTok Login Kit for Web](https://developers.tiktok.com/docs/en/login-kit-web?enter_method=left_navigation); token exchange already uses `client_key` and the same redirect URI.

No database schema or migration change is required. Existing account selection remains on `/api/publishing/oauth/{workspaceId}/{flowId}`; its URL is distinct from the static provider callback paths.

## Verification

- Next.js 16.4.2 `next dev` started and reached Ready with this route tree.
- Next's own `getSortedRoutes` sorter accepts the inventoried Publishing `route.ts` paths, including all four fixed provider callbacks beside the workspace-scoped status route.
- Focused OAuth connection and protocol plus route inventory suite: 3 files, 8 tests passed after moving state-to-workspace resolution behind an explicit dependency and removing the caller-selected workspace argument.
- TikTok authorization test asserts `client_key` is present and `client_id` is absent.

## Review status

Independent Sol 6.1 medium review is pending. This amendment does not claim OAuth end-to-end completion or provider registration/live-flow verification.
