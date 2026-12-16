# Platform request receipts

Publishing P09 covers the member's request to record interest in a platform. The Integrations form says **Platform request saved. Nothing was sent.** Saving this record creates no provider connection, publishing capability or account slot and sends no external request.

## Saving a request

The request carries a command UUID, a supported request category and 1–1,000 trimmed detail characters. The Other category requires a name of 1–100 characters on the keyed form. The server rejects additional properties and invalid control characters. The existing unkeyed API still accepts its earlier shape, including Other without a name. It has no exact retry guarantee.

The workspace transaction checks current membership for new and repeated commands. A digest binds the normalized request to its workspace, author and key. The existing command table stores the keyed receipt and the optional name. The request table holds the details. A replay checks the receipt against the original row. Competing intents with the same key cannot both commit. The request, command and audit event commit together.

The recent list returns at most five requests by the current member in this workspace, ordered by creation time and ID. A summary includes the request ID, category, creation time and unsent status. The list omits free text, other names and command keys. A history item alone cannot prove that an uncertain save succeeded.

## Recovery

An uncertain response keeps the submitted body and key for deliberate retry. Closing the form keeps the request on the same page. A normal focus or network refresh can transfer it to the immediately following workspace read for the same member, workspace, role and authenticated session. A later response from the old view cannot report success or discard a new attempt.

The page can recover a command for up to 15 minutes. An expired or unverified transfer retires the private command. A warning survives subsequent automatic refreshes in the same scope. The member can also stop retrying and review recent requests. A deliberate new save can create a duplicate. A full reload discards page memory. No request is automatically submitted and no draft text goes into browser storage.

## Verification

The [source manifest](evidence/w06-platform-request-receipts/source-sha256.json) covers eleven files at `f586f6d0303a191b78749591bb21bc9a973dfbd9` against `3ef877d7448e3c7ac936dd0914ac30564b8926c9`. The [run archive](evidence/w06-platform-request-receipts/log-sha256.json) contains failures, fixes and independent probes. Totals overlap.

- Six route cases failed before the implementation. A later history assertion exposed a local timezone assumption in the fixture. Giving the fixture an explicit UTC timestamp restored deterministic ordering and instant comparisons. All six route cases passed.
- Two initial form tests failed on restoring an uncertain save and rejecting an unverified success reply. The filter left 128 other tests unselected. Real workspace provider tests with controlled authentication and transport then caught lost recovery on focus and reconnection. Three more cases reproduced a lost warning after a second refresh. All 185 focused client cases passed. Independent review repeated 45 recovery probes on the final client.
- Route generation, TypeScript and scoped Biome passed with five string-formatting suggestions. The final portable run passed 334 tests across 20 suites.
- An initial PostgreSQL 17 filter selected one case and left 37 unselected. The full 45-entry migration run passed all 38 cases across three suites. Actual member requests exercised concurrent retries, a single winning intent on conflicting payloads, reload, workspace isolation and membership removal. This uses the existing tables without a migration.

Browser login, real OAuth and external delivery are outside these tests. LinkedIn is only an interest category. The separate outbound workstream remains deferred.
