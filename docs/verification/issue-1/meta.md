# Advertising-A1 · Meta callback and exact reconnect

Partial evidence for [#428](https://github.com/f1shyfang/pitstop/issues/428) under #1, ADVERTISING-R9. Application source `15e891c239538d241191e8dbadada2243ed7f8e1`. The PR records the evidence-only head and local gate results. No live Meta requests, permission changes, publication, purchases or spend.

## Browser boundary

The controlled Instagram launch stopped at its 26-migration guard on the 52-entry journal. The guard stayed intact. Its driver uses the Publishing Instagram callback and professional-account picker. No protocol result from that recipe counts here.

A separate default launch used PostgreSQL 17.12, installed workspace dependency links and no Meta configuration. An early Doctor probe timed out during compilation. Initial Clerk attempts encountered server handshake and browser verification network failures. The successful run used the Cloud proxy for Next and Playwright with loopback excluded. Doctor passed before driving (52 migrations, zero workspaces) and after (one workspace).

A temporary extension of the authenticated driver used the real development Clerk form and test verification, observed seven application bootstrap responses (all 200), created and renamed a workspace in Settings, and checked its owner role via the workspace list. It opened `/settings/integrations/ad-account` and reloaded with that workspace selected.

- Both loads showed loading followed by configuration unavailable and the offline drafts message. Connect was disabled. Retry loading was absent in this state.
- On each load the workspace-scoped connection, account and pending reads returned HTTP 200 with `configuration: unavailable` and zero items. Scoped SQL found zero OAuth states, connections, candidate selections, accounts and vault rows. No browser page errors were recorded on the successful drive.
- The browser could not start OAuth, receive a callback, select or reconnect an account, reload connected data, disconnect or challenge a foreign owner. The component test uses simulated responses for controls such as deliberate retry, uncertain outcomes and member restrictions.
- Each provisioned Clerk organization and user was deleted before instance teardown. Both default instances and the rejected Instagram launch were cleaned. Raw logs, screenshots, ARIA and cleanup records stayed outside Git.

## Advertising protocol and storage

The dedicated [lifecycle suite](../../../apps/web/src/modules/advertising/infrastructure/meta-connection-lifecycle.postgres.integration.test.ts) passed 16/16 on a separate disposable PostgreSQL 16 container with vector and pgcrypto. The fixture applied and reran the journal. It exercises the Advertising OAuth service, signed state, store, vault and audit writes with fixture actors, an ephemeral key and synthetic Graph v26.0 responses. It calls the service callback directly. It cannot certify an HTTP round trip through Meta or a signed-in UI mutation.

| Check | Observed result |
| --- | --- |
| Callback | Unapproved start rejected. Wrong callback path and replay required restart. The valid state produced one connection, one pending choice, one credential and one completion audit. A deferred failure rolled them back together. |
| Authorization | Owner change and restoration, membership replacement and wrong session invalidated state before transport. Competing workspaces could not both claim the same provider subject. The losing conflict was sanitized. |
| Explicit selection | A different session failed. Repeating the same valid selection returned the same saved account ID. Replay after credential revocation failed. |
| Exact reconnect | Reconnecting the same subject and connection at revision 1 retained its ID, advanced to revision 2 and left one current and one revoked credential. The old choice failed and the replacement was selectable. Disconnect during exchange prevented completion and cleared the secret reference. |

### Failed connection summary readback

I repeated an extra service-level check in two fresh databases using an external copy of the suite setup and the unchanged production modules. After the initial callback, change only the synthetic `/me` ID for a reconnect to the saved ID at revision 1. The callback returned `CONFLICT` and connection, selector, credential and completion counts stayed unchanged. Restore the original subject and start a fresh reconnect. It returned the same connection. The account list was empty until explicit selection of the new pending choice.

Both runs returned the selected account ID and matching connection ID from the accounts list, but the revision 2 connection returned **zero saved accounts**. On the repeat, a direct count in `advertising_accounts` scoped to both workspace and connection was **one**. The repeat used a soft assertion for that mismatch so the remaining checks ran. A stale revision 1 start failed with `CONFLICT` and disconnect at revision 2 read back as disconnected. The count assertion failed. Check the correlated count in [the connection list](../../../apps/web/src/modules/advertising/infrastructure/meta-oauth-store.ts#L948) before acceptance. No application change is included.

### Deadline checks

The same native file ran with `PUBLISHING_CREDENTIAL_NATIVE_REQUIRED=true` and its dedicated test URL set. Blocked audit and deferred-trigger writes were cancelled. Late or lost commit acknowledgements did not replay writes. The session stayed reserved until settlement. A late rollback left no connection or vault entry. A late commit linked the sole connection to its credential. These are transaction guarantees only.

## Remaining approval and retest

An operator must designate a development Meta app approved for the confidential server-side code flow on Graph v26.0, its app ID and secret through secure configuration, and an exact registered HTTPS origin with `/api/advertising/oauth/meta/callback` (no query or fragment). The runtime also requires the matching redirect key, a session-binding secret of at least 32 characters, a usable credential keyring and explicit `META_ADS_CONFIDENTIAL_FLOW_APPROVED=true` following approval. No such target or approval was supplied.

Designate an authorized test user with existing `ads_read` and `ads_management` grants, a known eligible test ad account and expected provider subject, and a separate authorized foreign control. With separate permission for provider interaction, verify owner Connect, actual callback and recovery, explicitly choose the intended account, reload, reconnect the exact identity and revision, reject substitution and foreign access, and confirm disconnect and readback. Compare identifiers privately. Keep #428 open and preserve #1 deferrals.
