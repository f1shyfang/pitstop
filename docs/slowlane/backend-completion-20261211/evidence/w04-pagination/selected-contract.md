# Selected W04 account pagination contract

Root-selected coordinated API update supersedes the earlier legacy-array alternative: every mounted GET accounts returns data:{items:AccountSummary[],nextCursor:string|null}; no-query default25, explicit limit1..100, cursor continuation default25. No legacy unbounded branch. All actual browser collection consumers migrate together through ConnectionsClient; ExistingAccountSetup mounts it. Internal repository.listAccounts remains uncapped for same-AppTx scheduling; new page query is separate.

Canonical v1 base64url cursor binds current workspace and exact immutable(provider,created_at at microsecond resolution,id) ascending tuple. Strict bounded parameter/cursor parsing, SQL parameters and exact current membership; cursor grants no authority and needs no new signing secret. Include disabled/reconnect-required history. No filters, new sharing, provider calls, schema, financial mutations or public readiness flag.

UI Load more is bounded and explicit, UUID-deduplicated and retries the retained cursor; no auto-exhaustion. Scope/session/signout freshness fences cover page responses, actions, finally/error and resets. Mutations refresh/reset first page. Provider empty labels must not imply exhaustive absence while continuation exists. Existing account identity and original five-slot semantics unchanged.

RED uses real mounted accounts handler with PGlite-owned stored disabled history (no positive financial proof) to demonstrate ignored limit and old default array. C owns genuine native lifecycle RED independently. Source implementation follows only after coordinated GO.
