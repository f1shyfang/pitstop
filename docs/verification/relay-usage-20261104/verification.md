# Relay allowance and remaining usage

Predicate: the authorized 233-post library has a persistent 250-call lifetime ceiling, existing consumption is preserved, and signed-in main Relay chat shows the same effective remaining allowance enforced by the server. Reopening chats and checking usage must not spend AI calls.

The operator raised only the approved X post library ledger from 25 to 250, preserving 24 calls used, and production DATASET_MAX_AI_CALLS from 100 to 250. Existing models remain gpt-6-luna (answer falls back to classification model) and text-embedding-3-small. No credentials, retry policies, token limits, model selections, provider budgets or automatic renewal were changed. Other existing workspace ledger limits remain unchanged.

This is a strict shared call ceiling, not measured dollar spend or a provider billing limit. Every attempted paid library request is reserved atomically before dispatch, including routing, synthesis and embeddings. The lower of the configured environment ceiling and workspace ledger is enforced. Existing concurrent-final-reservation and exhausted-budget regression coverage remains in place. This change does not claim that other OpenAI clients or projects are governed by this library ledger.

The new private/no-store usage API authenticates the Clerk user, selects the same first authorized corpus as the Relay backend, rechecks its consumer membership and returns only that library's counters and display name. Disabled or absent libraries return null; internal failures return a generic unavailable response. The browser hides stale counters after an account change, refreshes after a reply, on focus and every visible minute, and cancels obsolete reads. It displays remaining/total calls, shared scope, variable calls per response, no automatic reset, and an exhausted/low-allowance message. No paid model is called by this endpoint.

Local verification: 54 focused chat, history, orchestration, allowance API and component tests passed; 13 embedded-PostgreSQL dataset answer/cap tests passed; web TypeScript and changed-file formatting pass. Tests cover anonymous access, outsider scope, effective lower environment cap, no-spend reads, refresh after a reply, account changes, exhausted states and honest read failures.

Production UI and model verification follows the release; results are recorded in the ignored test-harness artifacts alongside the screenshot, without credentials.
