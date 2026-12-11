# Strategy Calendar review queue and actor timezone

Strategy Calendar shows current undated campaign reviews in a separate queue. Rows link to their exact Planning campaign, and approving a brief removes it from the queue. Planning uses a bounded, signed cursor scoped to the actor, workspace and view. Calendar pages use the immutable brief creation timestamp and ID. Home retains its full brief response and established order.

Dated placements use the actor's saved Identity timezone by default. The Calendar selector supports a temporary display timezone and an explicit save for Identity-supported zones. Saving uses the existing actor preference version. Preferred calendar reads validate that version and timezone, and dated requests from stale scopes cannot replace the current view. An unavailable queue or invalid actor timezone leaves the other source available.

The seven focused portable suites passed 91 tests, including stale and foreign scope, DST, exact queue paging and legacy caller behavior. Route type generation, TypeScript and the production build passed. A fresh isolated browser session submitted a real Planning review, opened the queued campaign from Calendar, saved and reloaded Australia/Sydney as the actor default, approved the exact brief, and verified its removal from the queue. The disposable development Clerk user, organization and app instance were cleaned up.

Browser proof used real development authentication and controlled external account, storage and generation prerequisites. Scheduled publishing, Analytics, Relay and other omitted journeys remain outside this focused browser run. The older Planning calendar endpoint and broader automation obligations remain open.

After PR133 merged, all 91 focused portable cases and full types passed again against current main. The scoped browser journey passed again on the 36-migration chain. The retained browser retry waited for the actual approval response and rendered approved state before reloading.

Initial hosted quality exposed a historical Identity fixture that pins the preference writer by SHA-256. The shared read now lives in Identity’s actor timezone module. The writer retains its original bytes. The focused rerun passed 71 cases, with the four historical native-only cases explicitly skipped.
