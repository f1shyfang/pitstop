# Recover workspace language and notification preferences

Language and Notifications show a retry action on a failed initial read. A conflict, unreadable success or lost write response keeps the intended change visible while editing is blocked. The user can reload authoritative values and deliberately choose a new change. Reloading never sends a PATCH. Each deliberate write uses the most recently confirmed version for the affected workspace or member. A synchronous guard prevents overlapping requests.

The views discard late work across workspace, actor, session, generation or role changes. Owner-only notification controls remain restricted. Personal notification settings and workspace language retain their existing member permissions. When a personal preference version drops after leaving and rejoining, an explicit workspace refresh rechecks access.

## Verification

Six initial component cases failed on the old behavior. Two more reproduced the rejoin problem. The focused suite passed after each repair. With the integrated source at `84ec0af5d64c5a99960ffdb5ad09bdd1c73d9482` on `45877f44850536c7ffd919e5de580a5397e12a41`, route type generation, TypeScript and scoped Biome passed. All 89 tests in seven suites passed. Some existing workspace component tests emitted React act warnings. Independent review at `b74d3cf0a9caad2224622dcd3132ee78fbf3c96c` passed 37 cases including the workspace provider. The three changed source files have identical content at the integrated head. Counts overlap. The [evidence directory](evidence/w09-language-notifications-recovery) includes both failures and passing runs with source and log hashes.

These tests control preference transport and session state. They do not establish a signed-in browser journey or exercise a live notification service. No database schema or delivery behavior changes here. Downstream language consumers and any external delivery remain separate verification obligations.
