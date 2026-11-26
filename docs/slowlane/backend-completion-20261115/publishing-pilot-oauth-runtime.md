# Publishing pilot existing-account OAuth composition

The default Publishing connection routes now use the finite pilot connection factory. They do not adapt the commercial Billing port or create a paid subscription. The five-slot allowance, original reservation, allocation generation, usage and permanent effects remain Billing-owned.

This runtime requires the proposed `0026_pilot_publishing_connections` declarations. The SQL remains a noncanonical staging draft until canonical migration allocation, typed declarations and metadata are adopted together. The runtime unit alone is not deployment acceptance.

## Commands and durable outcomes

- Start requires `{mode:"connect",requestKey}` or `{mode:"refresh"|"restore",requestKey,connectionId,expectedAccountRevision}`. The current owner and Clerk session are checked inside the original transaction. Billing prepares the original hold before Publishing writes its flow and actual start audit; verification and commit share that exact transaction.
- The original authorization response is encrypted with AES-256-GCM, authenticated to workspace, actor, flow, provider, original session and retained key. Exact request replay precedes optional provider configuration checks. Changed commands or sessions conflict. Removed retained keys fail closed.
- Callback state is bound to its original actor, provider and session. A numeric flow CAS and one original exchange fence commit before provider HTTP. Current owner, original live allocation and session are checked again; the live signal/deadline gate runs after that final blocking authorization. The same deadline and signal reach the real HTTP transport.
- An ambiguous or interrupted submitted exchange remains held and cannot retry its code. Expiry and user denial cannot release an in-flight or unknown exchange. Verified nonsubmission, definite rejection and genuine empty discovery have closed negative results; these are not invented provider receipts.
- Selection requires an offered subject and exact flow revision. Targeted reconnect keeps the same account UUID and provider subject, checks the original account revision, binds the offered candidate vault outcome, revokes old/candidate credentials, writes the immutable result, then applies its once-only effect. Repeated refresh keeps the existing used slot. Failed refresh preserves the original account and slot.
- Disconnect requires its own request key and account revision. Exact local vault access is revoked before the account CAS and capacity release. Optional provider revocation follows commit and never determines local release. A retained result key authenticates permanent replay across key rotation, including opening-backed accounts without an OAuth flow.
- Restore keeps the same account UUID and allocation and creates the next generation within the same five-slot allowance. A failed restore releases that hold and leaves the account disabled.

The new `POST /api/publishing/oauth/:workspaceId/:flowId/cancel` accepts `expectedFlowRevision`. It closes only original pending or known selecting work, including during provider configuration outage; it revokes all candidate references before release. Unknown exchange cancellation remains unavailable.

The current client retains start request keys only in memory. A known selecting flow resumes through its `publishingFlow` URL in the original session. There is no pending-flow inventory/resume UI, durable client start-key recovery, or new-protocol expiry sweeper bound to the CLI/internal worker yet. Losing the start response, reloading without its key, or losing the original session can therefore leave a legitimate pending hold without a reachable user recovery path. The existing legacy OAuth maintenance does not establish pilot cleanup authority. A successor unit must bind a bounded pending/expiry reader and actual original-terminal cleanup proof, preserving unknown holds; this runtime unit does not complete whole-MVP connection acceptance.

`GET /api/publishing/workspaces/:workspaceId/connection-capacity` reads the actual opening. Its POST counterpart requires an explicit current-owner inventory review, operation ID, displayed snapshot sequence and disclosure version. Reads and connection attempts never automatically zero or replace an unavailable opening. The UI displays lower bounds and offers this explicit review, stable command keys, numeric revisions, targeted refresh/restore and cancellation.

## Required configuration and limits

Actual Publishing keyring configuration and retained keys are required; there is no built-in key. Provider OAuth credentials and a secure `APP_ORIGIN` are required for fresh authorization and dispatch. Existing provider configuration determines capability readiness. Local absence of these values establishes no fact about deployed environments.

Original negative cleanup after owner revocation uses the actual `publishing.jobs.run` server capability and persisted original binding. If that capability is unavailable, the original hold remains truthful. No supplier, payment, delivery or provider-spend receipt is fabricated. Private sharing, richer LinkedIn workflow, commercial purchasing and the separate post quota/worker composition remain outside this unit.

## Verification scope

The native route suite runs the canonical 18-entry migration prefix plus staged SQL in a random owned namespace on an identity-guarded, isolated PostgreSQL allocation. It uses real Identity actor lookup, membership/owner checks, AppTx, keyring encryption, vault, source recovery and Billing factory. Only Clerk transport, ephemeral controlled prerequisite keys and provider HTTP are test fixtures. It exercises actual default routes plus direct default-service deadline probes. This proves local integration; it does not prove live OAuth, provider permissions, deployed configuration, browser OAuth or production policy acceptance.

Native cases cover explicit opening recovery; encrypted permanent replay/key rotation; exact subject/revision selection; repeated refresh/disconnect/restore; unknown no retry; negative outcomes; cancellation/config outage; post-lock deadline nonsubmission; actual HTTP abort with held uncertainty; pilot revocation; parallel fifth/sixth requests; and owner/session changes. Client tests exercise stable retry keys, explicit opening review, member restrictions and selection/cancellation revisions. Retained original schema/DTO guard tests remain required.
