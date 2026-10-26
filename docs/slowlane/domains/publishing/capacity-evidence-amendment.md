# Publishing capacity evidence amendment

## Scope

Publishing OAuth completion and disconnect must settle the actual Billing allocation under the same owner transaction that writes the Publishing account and audit record. Billing owns the allocation state machine; Publishing proves the persisted OAuth operation, provider result, selected account, and current connection state.

## Persisted proof

Migration `0013_publishing_capacity_evidence.sql` adds nullable proof fields to `publishing_connections_oauth`. New flows persist a distinct OAuth operation UUID, the real `allocationId` returned by Billing, a server-generated provider-result UUID, a digest over the verified account candidate facts, a verification timestamp, the selected account UUID, and a positive connection version. Existing rows remain unproven and fail closed. No synthetic values are backfilled.

`provider_result_id` is an internal identifier for the persisted verified response evidence. It is not a vendor payment receipt or provider request identifier. `provider_correlation_id` is separately reserved for an actual provider correlation value when an adapter supplies one. Tokens and refresh tokens remain only in the encrypted credential vault.

The generated `billing_workspace_key` is `workspace_id::text` and preserves Billing's text workspace key as a tenant-bound composite reference with `reservation_id`. Billing migration `0012_billing_resource_allocation_workspace_id_unique.sql` supplies the referenced `(workspace_id, id)` unique key. Its reviewed source is merged in this branch; applying either migration still requires the root migration gate.

## Owner settlement

The current-owner Billing path is used for attached, definite failure, and disconnect actions. It validates that the supplied operation/result/version fields match the locked OAuth flow and original allocation. Attached state requires the selected connected account and a current, unrevoked, unexpired encrypted credential. Definite failure requires an abandoned flow with persisted result evidence. Disconnect requires the same persisted account binding after the account is disabled.

Publishing writes its capacity settlement audit in the caller's AppTx and returns the actual audit event UUID. The OAuth callback's provider exchange and account discovery remain outside database transactions. Only verified response facts and encrypted credentials cross into the owner transaction.

## Verification status

This amendment describes a Publishing source change that is not yet through database execution review. Migration 0013 must not be applied until the root migration gate is granted. Advertising and Performance same-AppTx credential resolution and the Identity same-AppTx service facade remain separate integration gates.
